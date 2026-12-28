package batch

import (
	"net/http"
	"strings"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ---- POST /api/v2/batches ----

func (s *Service) handleSubmit(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "batch.write", factoryScope())
	if !ok {
		return
	}
	var req struct {
		TenantID     string `json:"tenantId"`
		ProjectID    string `json:"projectId"`
		InputFileRef string `json:"inputFileRef"`
		WindowEnd    string `json:"windowEnd"`
		Reason       string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.TenantID) == "" || strings.TrimSpace(req.InputFileRef) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "tenantId、inputFileRef 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, ok := writeParams(w, r)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)

	in := platform.BatchSubmitInput{TenantID: req.TenantID, ProjectID: req.ProjectID, InputFileRef: req.InputFileRef, WindowEnd: req.WindowEnd}

	// idempotent by business key: a repeated submission reuses the task.
	var existing string
	s.db.ReadM3(func(st domain.M3State) {
		for _, t := range st.BatchTasks {
			if t.BusinessKey == businessKeyOf(in) {
				existing = t.ID
			}
		}
	})
	if existing != "" {
		writeJSON(w, http.StatusAccepted, map[string]string{"taskId": existing, "status": taskQueued})
		return
	}

	task, err := s.createTask(r.Context(), in, subject, traceID, idemKey)
	if err != nil {
		if isIdempotencyConflict(err) {
			writeAPIError(w, http.StatusConflict, CodeIdempotencyConflict, "幂等键内容冲突", newTrace(), false, nil)
		} else {
			writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTrace(), true, nil)
		}
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"taskId": task.ID, "status": taskQueued})
}

// ---- GET /api/v2/batches ----

func (s *Service) handleList(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "batch.read", factoryScope()); !ok {
		return
	}
	status := r.URL.Query().Get("status")
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var all []domain.BatchTask
	s.db.ReadM3(func(st domain.M3State) {
		all = make([]domain.BatchTask, 0, len(st.BatchTasks))
		for _, t := range st.BatchTasks {
			if status != "" && t.Status != status {
				continue
			}
			all = append(all, t)
		}
	})
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(t domain.BatchTask) string { return t.CreatedAt },
		func(t domain.BatchTask) string { return t.ID })
	writeList(w, page, next)
}

// ---- POST /api/v2/batches/{id}/retry ----

func (s *Service) handleRetry(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "batch.write", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	reason := strings.TrimSpace(r.URL.Query().Get("reason"))
	if reason == "" {
		var body struct {
			Reason string `json:"reason"`
		}
		if err := decodeStrict(r, &body); err != nil || strings.TrimSpace(body.Reason) == "" {
			writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
			return
		}
		reason = strings.TrimSpace(body.Reason)
	}
	if err := s.RetryFailed(r.Context(), id, subject, reason); err != nil {
		writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTrace(), true, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"taskId": id, "retried": "true"})
}

// ---- POST /api/v2/batches/{id}/cancel ----

func (s *Service) handleCancel(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "batch.write", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req struct {
		Reason string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil || strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	if err := s.Cancel(r.Context(), id, subject, req.Reason); err != nil {
		writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTrace(), true, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"taskId": id, "status": taskCancelled})
}

// ---- GET /api/v2/batches/{id}/rows ----

func (s *Service) handleRows(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "batch.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	// Result rows are permission-scoped to the task's tenant/project (T12).
	var task domain.BatchTask
	var all []domain.BatchRow
	s.db.ReadM3(func(st domain.M3State) {
		for _, t := range st.BatchTasks {
			if t.ID == id {
				task = t
				break
			}
		}
		if task.ID == "" {
			return
		}
		all = make([]domain.BatchRow, 0, len(st.BatchRows))
		for _, row := range st.BatchRows {
			if row.BatchTaskID == id {
				all = append(all, row)
			}
		}
	})
	if task.ID == "" {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "任务不存在", newTrace(), false, nil)
		return
	}
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(row domain.BatchRow) string { return row.CreatedAt },
		func(row domain.BatchRow) string { return row.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/batches/{id}/output ----

func (s *Service) handleOutput(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "batch.read", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")

	var task domain.BatchTask
	var output domain.BatchOutput
	s.db.ReadM3(func(st domain.M3State) {
		for _, t := range st.BatchTasks {
			if t.ID == id {
				task = t
			}
		}
		for _, o := range st.BatchOutputs {
			if o.BatchTaskID == id {
				output = o
			}
		}
	})
	if task.ID == "" || output.FileRef == "" {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "结果文件不存在", newTrace(), false, nil)
		return
	}
	// 同项目/授权判定：冻结在结果文件归属租户/项目范围内；跨租户/未授权拒绝。
	scope := domain.Scope{FactoryID: factoryID, TenantID: output.TenantID, ProjectID: output.ProjectID}
	if s.authz.Authorize(r.Context(), subject, "batch.read", scope, nil) != nil && !subjectIn(subject, output.AllowedSubjectIDs) {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "无权限下载该结果文件", newTrace(), false, nil)
		return
	}
	s.mu.Lock()
	data, ok := s.objects[output.FileRef]
	s.mu.Unlock()
	if !ok {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "结果文件不存在", newTrace(), false, nil)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(data)
}

func subjectIn(subject string, allowed []string) bool {
	for _, s := range allowed {
		if s == subject {
			return true
		}
	}
	return false
}
