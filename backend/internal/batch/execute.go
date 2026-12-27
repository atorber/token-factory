package batch

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// MockRowRunner is the default row runner: it synthesizes a per-row usage +
// charge and result, keyed by the row idempotency key, so completed-row charges
// are exercised without the real inference stack.
type MockRowRunner struct{}

func (MockRowRunner) RunRow(_ context.Context, in RowInput) (RowOutput, error) {
	now := domain.NowTimeStr()
	key := in.Row.IdempotencyKey
	usage := &domain.Usage{
		Metadata:     domain.Metadata{ID: auth.RandomID("usage"), CreatedAt: now, UpdatedAt: now},
		UsageKey:     "mock-" + key,
		RequestID:    "req-" + key,
		AttemptNo:    1,
		InputTokens:  10,
		OutputTokens: 5,
		Source:       "measured",
		RecordedAt:   now,
	}
	charge := &domain.Charge{
		Metadata:    domain.Metadata{ID: auth.RandomID("chg"), CreatedAt: now, UpdatedAt: now},
		BusinessKey: "chg-" + key,
		RequestID:   "req-" + key,
		Amount:      "1",
		Currency:    "CNY",
		Status:      "posted",
	}
	return RowOutput{
		RequestID: "req-" + key,
		Usage:     usage,
		Charge:    charge,
		Output:    []byte(`{"row":"` + key + `"}`),
	}, nil
}

// defaultRowSource expands a JSON-array input file ref; otherwise one row.
func defaultRowSource(in platform.BatchSubmitInput, taskID string) ([]string, error) {
	if in.InputFileRef == "" {
		return []string{"row-1"}, nil
	}
	var arr []string
	if err := json.Unmarshal([]byte(in.InputFileRef), &arr); err == nil && len(arr) > 0 {
		return arr, nil
	}
	return []string{"row-1"}, nil
}

func businessKeyOf(in platform.BatchSubmitInput) string {
	raw, _ := json.Marshal([]string{in.TenantID, in.ProjectID, in.InputFileRef, in.WindowEnd})
	sum := sha256.Sum256(raw)
	return "batch-" + hex.EncodeToString(sum[:8])
}

// Submit queues a batch task + rows (checkpoints) and returns the task id. It is
// idempotent on the derived business key (重新提交返回原任务).
func (s *Service) Submit(ctx context.Context, in platform.BatchSubmitInput) (string, error) {
	now := s.nowStr()
	bkey := businessKeyOf(in)

	// idempotent submit: existing task with the same business key returns its id.
	var existing string
	s.db.ReadM3(func(st domain.M3State) {
		for _, t := range st.BatchTasks {
			if t.BusinessKey == bkey {
				existing = t.ID
			}
		}
	})
	if existing != "" {
		return existing, nil
	}

	task, err := s.createTask(ctx, in, "", "", bkey)
	if err != nil {
		return "", err
	}
	_ = now
	return task.ID, nil
}

func (s *Service) rowSource() RowSource {
	if s.rowSrc == nil {
		return defaultRowSource
	}
	return s.rowSrc
}

// createTask builds the BatchTask + row checkpoints in one commit (commitKey
// carries the idempotency key).
func (s *Service) createTask(ctx context.Context, in platform.BatchSubmitInput, actor, traceID, commitKey string) (domain.BatchTask, error) {
	now := s.nowStr()
	bkey := businessKeyOf(in)
	rowKeys, err := s.rowSource()(in, "")
	if err != nil {
		return domain.BatchTask{}, err
	}
	task := domain.BatchTask{
		Metadata:     metadataOf(auth.RandomID("bt"), 1, actor, now),
		BusinessKey:  bkey,
		TenantID:     in.TenantID,
		ProjectID:    in.ProjectID,
		InputFileRef: in.InputFileRef,
		TotalRows:    len(rowKeys),
		Status:       taskQueued,
	}
	op := platform.Operation{Scope: "batch:submit", Key: commitKey, PayloadDigest: fmt.Sprintf("%x", []byte(bkey))}
	res, err := s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: op,
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			m.BatchTasks = append(m.BatchTasks, task)
			for i, k := range rowKeys {
				m.BatchRows = append(m.BatchRows, domain.BatchRow{
					Metadata:       metadataOf(auth.RandomID("brow"), 1, actor, now),
					BatchTaskID:    task.ID,
					RowNo:          i + 1,
					IdempotencyKey: k,
					Status:         rowPending,
				})
			}
			appendAudit(tx.Identity(), now, actor, "batch.write", task.ID, "", traceID, nil, task)
			return platform.Result{Status: http.StatusAccepted, Body: marshalBody(map[string]string{"taskId": task.ID, "status": taskQueued})}, nil
		},
	}})
	if err != nil {
		return domain.BatchTask{}, err
	}
	_ = res
	return task, nil
}

// Run executes pending rows (checkpoint resume: succeeded rows are reused, only
// pending rows run), finalizing the task and writing the result file. It is the
// self-contained executor integration's worker drives.
func (s *Service) Run(ctx context.Context, taskID string) error {
	now := s.nowStr()
	task, rows := s.readTask(taskID)
	if task.ID == "" {
		return errors.New("task not found")
	}
	if task.Status == taskCancelled || task.Status == taskCompleted || task.Status == taskPartialFailed {
		return nil
	}

	// mark running
	if err := s.setTaskStatus(ctx, taskID, taskRunning); err != nil {
		return err
	}

	done, failed := 0, 0
	cancelled := false
	for _, row := range rows {
		if row.Status != rowPending {
			if row.Status == rowSucceeded {
				done++
			}
			if row.Status == rowFailed {
				failed++
			}
			continue
		}
		out, err := s.runner.RunRow(ctx, RowInput{TaskID: taskID, Row: row, TenantID: task.TenantID, ProjectID: task.ProjectID})
		if errors.Is(err, ErrCancel) {
			// stop here: cancel remaining (incl. this) not-yet-run rows.
			s.cancelRemaining(ctx, taskID, row.RowNo)
			cancelled = true
			break
		}
		if err != nil || out.Error != "" {
			reason := out.Error
			if err != nil {
				reason = err.Error()
			}
			s.finishRow(ctx, row, rowFailed, reason, nil, nil, "")
			failed++
			continue
		}
		s.finishRow(ctx, row, rowSucceeded, "", out.Usage, out.Charge, out.RequestID)
		done++
	}

	status := taskCompleted
	if cancelled {
		status = taskCancelled
	} else if failed > 0 {
		status = taskPartialFailed
	}
	s.finalize(ctx, taskID, status, done, failed)
	_ = now
	return nil
}

func (s *Service) readTask(taskID string) (domain.BatchTask, []domain.BatchRow) {
	var task domain.BatchTask
	var rows []domain.BatchRow
	s.db.ReadM3(func(st domain.M3State) {
		for _, t := range st.BatchTasks {
			if t.ID == taskID {
				task = t
			}
		}
		for _, r := range st.BatchRows {
			if r.BatchTaskID == taskID {
				rows = append(rows, r)
			}
		}
	})
	return task, rows
}

func (s *Service) setTaskStatus(ctx context.Context, taskID, status string) error {
	now := s.nowStr()
	_, err := s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: platform.Operation{Scope: "batch:status", Key: "status:" + taskID + ":" + status, PayloadDigest: fmt.Sprintf("%x", []byte(status))},
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			for i := range m.BatchTasks {
				if m.BatchTasks[i].ID == taskID {
					m.BatchTasks[i].Status = status
					m.BatchTasks[i].UpdatedAt = now
				}
			}
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]string{"taskId": taskID, "status": status})}, nil
		},
	}})
	return err
}

// finishRow persists one row outcome idempotently (checkpoint) plus its usage
// and charge (completed-row charge retention).
func (s *Service) finishRow(ctx context.Context, row domain.BatchRow, status, reason string, usage *domain.Usage, charge *domain.Charge, requestID string) error {
	now := s.nowStr()
	key := fmt.Sprintf("row:%s:%d:%d:%s", row.BatchTaskID, row.RowNo, row.RetryCount, row.IdempotencyKey)
	_, err := s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: platform.Operation{Scope: "batch:row", Key: key, PayloadDigest: fmt.Sprintf("%x", []byte(status))},
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			for i := range m.BatchRows {
				r := &m.BatchRows[i]
				if r.BatchTaskID == row.BatchTaskID && r.RowNo == row.RowNo {
					r.Status = status
					r.FailureReason = reason
					r.UpdatedAt = now
					if status == rowSucceeded {
						r.RequestID = requestID
					}
				}
			}
			if usage != nil {
				m.Usages = append(m.Usages, *usage)
			}
			if charge != nil {
				m.Charges = append(m.Charges, *charge)
			}
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]int{"rowNo": row.RowNo})}, nil
		},
	}})
	return err
}

func (s *Service) cancelRemaining(ctx context.Context, taskID string, fromRow int) {
	now := s.nowStr()
	_, _ = s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: platform.Operation{Scope: "batch:row", Key: fmt.Sprintf("cancel:%s:%d", taskID, fromRow), PayloadDigest: fmt.Sprintf("%x", []byte("cancel"))},
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			cnt := 0
			for i := range m.BatchRows {
				r := &m.BatchRows[i]
				if r.BatchTaskID == taskID && r.Status == rowPending && r.RowNo >= fromRow {
					r.Status = rowCancelled
					r.UpdatedAt = now
					cnt++
				}
			}
			for i := range m.BatchTasks {
				if m.BatchTasks[i].ID == taskID {
					m.BatchTasks[i].Status = taskCancelled
					m.BatchTasks[i].UpdatedAt = now
				}
			}
			tx.Emit(event(map[string]int{"remainingRows": cnt}, "BatchCancelled", taskID+"-"+auth.RandomID("beevt"), now, newTrace()))
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]int{"remainingRows": cnt})}, nil
		},
	}})
}

// finalize sets the terminal status, writes the result file, records the
// permission-guarded BatchOutput and emits the completion event.
func (s *Service) finalize(ctx context.Context, taskID, status string, done, failed int) {
	now := s.nowStr()
	var fileRef string
	_, _ = s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: platform.Operation{Scope: "batch:status", Key: "final:" + taskID + ":" + status, PayloadDigest: fmt.Sprintf("%x", []byte(status))},
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			var tenant string
			for i := range m.BatchTasks {
				if m.BatchTasks[i].ID == taskID {
					tenant = m.BatchTasks[i].TenantID
					m.BatchTasks[i].Status = status
					m.BatchTasks[i].DoneRows = done
					m.BatchTasks[i].FailedRows = failed
					m.BatchTasks[i].UpdatedAt = now
					if status == taskCompleted || status == taskPartialFailed {
						m.BatchTasks[i].OutputFileRef = "batch:" + taskID + ".json"
					}
				}
			}
			if status == taskCompleted || status == taskPartialFailed {
				fileRef = "batch:" + taskID + ".json"
				m.BatchOutputs = append(m.BatchOutputs, domain.BatchOutput{
					Metadata:          metadataOf(auth.RandomID("bout"), 1, "", now),
					BatchTaskID:       taskID,
					FileRef:           fileRef,
					TenantID:          tenant,
					AllowedSubjectIDs: []string{tenant},
					Status:            "ready",
				})
			}
			if status == taskCompleted {
				tx.Emit(event(map[string]int{"doneRows": done}, "BatchCompleted", taskID+"-"+auth.RandomID("beevt"), now, newTrace()))
			} else if status == taskPartialFailed {
				tx.Emit(event(map[string]int{"doneRows": done, "failedRows": failed}, "BatchPartialFailed", taskID+"-"+auth.RandomID("beevt"), now, newTrace()))
			}
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]string{"taskId": taskID, "status": status})}, nil
		},
	}})

	// write result file if completed (content = succeeded rows summary).
	if status == taskCompleted || status == taskPartialFailed {
		var payloads []string
		s.db.ReadM3(func(st domain.M3State) {
			for _, r := range st.BatchRows {
				if r.BatchTaskID == taskID && r.Status == rowSucceeded {
					payloads = append(payloads, r.RequestID)
				}
			}
		})
		data, _ := json.Marshal(map[string]any{"taskId": taskID, "status": status, "results": payloads})
		s.putObject("batch:"+taskID+".json", data)
	}
}

// RetryFailed resets failed rows to pending (increment retryCount), leaving
// succeeded rows untouched (成功行不重跑).
func (s *Service) RetryFailed(ctx context.Context, taskID, actorID, reason string) error {
	now := s.nowStr()
	_, err := s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: platform.Operation{Scope: "batch:retry", Key: "retry:" + taskID + ":" + reason, PayloadDigest: fmt.Sprintf("%x", []byte(reason))},
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			for i := range m.BatchRows {
				r := &m.BatchRows[i]
				if r.BatchTaskID == taskID && r.Status == rowFailed {
					r.Status = rowPending
					r.RetryCount++
					r.UpdatedAt = now
				}
			}
			for i := range m.BatchTasks {
				if m.BatchTasks[i].ID == taskID && (m.BatchTasks[i].Status == taskPartialFailed) {
					m.BatchTasks[i].Status = taskQueued
					m.BatchTasks[i].UpdatedAt = now
				}
			}
			appendAudit(tx.Identity(), now, actorID, "batch.write", taskID, reason, "", nil, map[string]string{"taskId": taskID})
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]string{"taskId": taskID})}, nil
		},
	}})
	return err
}

// Cancel stops only not-yet-run rows (completed rows keep charges); no-op on an
// already cancelled task, error on a completed one.
func (s *Service) Cancel(ctx context.Context, taskID, actorID, reason string) error {
	now := s.nowStr()
	_, err := s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: platform.Operation{Scope: "batch:cancel", Key: "cancelop:" + taskID + ":" + reason, PayloadDigest: fmt.Sprintf("%x", []byte(reason))},
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			var task *domain.BatchTask
			for i := range m.BatchTasks {
				if m.BatchTasks[i].ID == taskID {
					task = &m.BatchTasks[i]
				}
			}
			if task == nil {
				return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "任务不存在", "", false, nil))}, nil
			}
			if task.Status == taskCancelled {
				return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]string{"taskId": taskID})}, nil
			}
			if task.Status == taskCompleted {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeInvalidArgument, "已完成任务不可取消", "", false, nil))}, nil
			}
			cnt := 0
			for i := range m.BatchRows {
				r := &m.BatchRows[i]
				if r.BatchTaskID == taskID && r.Status == rowPending {
					r.Status = rowCancelled
					r.UpdatedAt = now
					cnt++
				}
			}
			task.Status = taskCancelled
			task.UpdatedAt = now
			appendAudit(tx.Identity(), now, actorID, "batch.write", taskID, reason, "", nil, map[string]string{"taskId": taskID})
			tx.Emit(event(map[string]int{"remainingRows": cnt}, "BatchCancelled", taskID+"-"+auth.RandomID("beevt"), now, newTrace()))
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]int{"remainingRows": cnt})}, nil
		},
	}})
	return err
}
