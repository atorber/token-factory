package fleet

import (
	"context"

	"token-factory/internal/domain"
	"token-factory/internal/v21"
)

// CreateOpReq describes a parent operation creation request (supports multi-step
// templates, explicit reason, and async queued acceptance).
type CreateOpReq struct {
	Kind           string      `json:"kind"`
	DesiredVersion string      `json:"desiredVersion,omitempty"`
	Deadline       string      `json:"deadline,omitempty"`
	ActorID        string      `json:"actorId"`
	Targets        []TargetRef `json:"targetRefs"`
	Steps          []string    `json:"steps,omitempty"`
	Reason         string      `json:"reason,omitempty"`
	Async          bool        `json:"async,omitempty"`
}

// OperationSummary is a read-only summary exposed to clusters (V21-19 preview)
// and integration callers without exposing internal pointers.
type OperationSummary struct {
	ID         string   `json:"id"`
	Kind       string   `json:"kind"`
	Status     string   `json:"status"`
	Targets    []string `json:"targets"`
	Step       string   `json:"step,omitempty"`
	NextAction string   `json:"nextAction,omitempty"`
	ErrorCode  string   `json:"errorCode,omitempty"`
	UpdatedAt  string   `json:"updatedAt"`
}

// CreateOperation creates a parent operation with one child per node target
// (queued) in a single atomic commit.
func (s *Service) CreateOperation(kind, desiredVersion, deadline, actorID string, targets []TargetRef) (*Operation, error) {
	return s.CreateOperationWithOptions(CreateOpReq{
		Kind:           kind,
		DesiredVersion: desiredVersion,
		Deadline:       deadline,
		ActorID:        actorID,
		Targets:        targets,
	})
}

// CreateOperationWithOptions creates a parent operation and its per-node child
// tasks (queued) atomically, recording initial timelines and an OperationQueued
// event. Multi-step templates create one child per (target, step).
func (s *Service) CreateOperationWithOptions(req CreateOpReq) (*Operation, error) {
	if s.ops == nil {
		return nil, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "OperationsAdapter 首期关闭，能力不可用"}
	}
	if req.Kind == "" || len(req.Targets) == 0 {
		return nil, &AgentError{Code: v21.CodeInvalidArgument, Message: "kind 与 targetRefs 必填"}
	}
	steps := req.Steps
	if len(steps) == 0 {
		steps = []string{req.Kind}
	}
	now := s.now()
	var out *Operation
	err := s.store.Update(func(st *state) error {
		if !s.actorAuthorized(req.ActorID, "operation.create") {
			return &AgentError{Code: v21.CodeForbidden, Message: "无运维任务发起权限"}
		}
		id := idAlloc(st, "op")
		targetsCopy := make([]TargetRef, len(req.Targets))
		copy(targetsCopy, req.Targets)
		op := &Operation{
			ID:             id,
			TaskID:         id,
			FactoryID:      s.factoryID,
			Revision:       1,
			Kind:           req.Kind,
			TargetRefs:     targetsCopy,
			DesiredVersion: req.DesiredVersion,
			Step:           steps[0],
			Attempt:        1,
			Deadline:       req.Deadline,
			Status:         v21.OpQueued,
			NextAction:     "run",
			Reason:         req.Reason,
			Async:          req.Async,
			CreatedAt:      now,
			UpdatedAt:      now,
			ActorID:        req.ActorID,
			Timeline: []StepEvent{{
				At:      now,
				Status:  v21.OpQueued,
				Step:    steps[0],
				Attempt: 1,
				Message: "任务已受理并排队",
			}},
		}
		for _, t := range targetsCopy {
			gen := s.bindingGeneration(st, t.ID)
			for _, stepName := range steps {
				childID := idAlloc(st, "opc")
				c := &ChildTask{
					ID:                childID,
					OperationID:       id,
					Target:            t.ID,
					Step:              stepName,
					DesiredGeneration: gen,
					Attempt:           1,
					Deadline:          req.Deadline,
					Status:            v21.OpQueued,
					NextAction:        "run",
					UpdatedAt:         now,
				}
				c.ExternalRef = StepKeyOf(c)
				c.Timeline = append(c.Timeline, StepEvent{
					At:          now,
					Status:      v21.OpQueued,
					Step:        stepName,
					Attempt:     1,
					ExternalRef: c.ExternalRef,
					Message:     "子任务已排队",
				})
				st.Children[childID] = c
				st.ChildOrder[id] = append(st.ChildOrder[id], childID)
				op.Children = append(op.Children, c)
			}
		}
		if len(op.Children) > 0 {
			op.ExternalRef = op.Children[0].ExternalRef
		}
		st.Operations = append(st.Operations, op)
		appendEvent(st, s.factoryID, "OperationQueued", op.ID, op.Revision, req.ActorID, req.Reason, now, map[string]any{
			"kind":        op.Kind,
			"targetCount": len(targetsCopy),
			"childCount":  len(op.Children),
			"async":       req.Async,
		})
		out = cloneOp(op)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Service) bindingGeneration(st *state, nodeID string) int {
	if b := st.Bindings[nodeID]; b != nil {
		return b.Generation
	}
	return 0
}

// StartOperation marks queued children running WITHOUT external execution. It is
// the observable "start" step that crash-recovery tests use to inject a crash
// between execution start and the result commit (V21-24).
func (s *Service) StartOperation(id string) (*Operation, error) {
	now := s.now()
	var out *Operation
	err := s.store.Update(func(st *state) error {
		op := findOp(st, id)
		if op == nil {
			return &AgentError{Code: v21.CodeNotFound, Message: "任务不存在: " + id}
		}
		changed := false
		for _, c := range op.Children {
			if c.Status == v21.OpQueued {
				c.Status = v21.OpRunning
				c.StartedAt = now
				c.NextAction = "wait"
				c.UpdatedAt = now
				c.Timeline = append(c.Timeline, StepEvent{
					At:          now,
					Status:      v21.OpRunning,
					Step:        c.Step,
					Attempt:     c.Attempt,
					ExternalRef: c.ExternalRef,
					Message:     "子任务开始执行",
				})
				changed = true
			}
		}
		if changed {
			op.Revision++
			op.UpdatedAt = now
			op.Timeline = append(op.Timeline, StepEvent{
				At:      now,
				Status:  v21.OpRunning,
				Step:    op.Step,
				Attempt: op.Attempt,
				Message: "任务开始执行",
			})
			recomputeOpStatus(st, id)
			appendEvent(st, s.factoryID, "OperationRunning", op.ID, op.Revision, op.ActorID, "", now, map[string]any{
				"kind": op.Kind,
			})
		}
		out = cloneOp(op)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// GetOperation returns a deep-enough copy of a parent operation (with children,
// timelines, and receipts attached).
func (s *Service) GetOperation(id string) *Operation {
	var out *Operation
	s.store.View(func(st *state) {
		if op := findOp(st, id); op != nil {
			out = cloneOp(op)
		}
	})
	return out
}

// ListOperations returns parent operations (children attached), newest first.
func (s *Service) ListOperations() []*Operation {
	var out []*Operation
	s.store.View(func(st *state) {
		for i := len(st.Operations) - 1; i >= 0; i-- {
			out = append(out, cloneOp(st.Operations[i]))
		}
	})
	if out == nil {
		out = []*Operation{}
	}
	return out
}

// ListOperationEvents returns sanitized events for one operation (or all if id=="").
func (s *Service) ListOperationEvents(id string) []TaskEvent {
	var out []TaskEvent
	s.store.View(func(st *state) {
		for _, e := range st.Events {
			if id == "" || e.AggregateID == id {
				out = append(out, e)
			}
		}
	})
	if out == nil {
		out = []TaskEvent{}
	}
	return out
}

// ActiveOperationsForNodes returns non-terminal operations affecting any of the
// specified node IDs (implements clusters.OperationProbe for V21-19 impact preview).
func (s *Service) ActiveOperationsForNodes(nodeIDs []string) []OperationSummary {
	targetSet := stringSet(nodeIDs)
	var out []OperationSummary
	s.store.View(func(st *state) {
		for _, op := range st.Operations {
			switch op.Status {
			case v21.OpSucceeded, v21.OpCancelled:
				continue
			}
			var matched []string
			seen := map[string]bool{}
			for _, c := range op.Children {
				if c.Status == v21.OpSucceeded || c.Status == v21.OpCancelled {
					continue
				}
				if len(targetSet) == 0 || targetSet[c.Target] {
					if !seen[c.Target] {
						seen[c.Target] = true
						matched = append(matched, c.Target)
					}
				}
			}
			if len(matched) == 0 {
				continue
			}
			out = append(out, OperationSummary{
				ID:         op.ID,
				Kind:       op.Kind,
				Status:     op.Status,
				Targets:    matched,
				Step:       op.Step,
				NextAction: op.NextAction,
				ErrorCode:  op.ErrorCode,
				UpdatedAt:  op.UpdatedAt,
			})
		}
	})
	if out == nil {
		out = []OperationSummary{}
	}
	return out
}

// RunOperation transitions queued children to running and executes them through
// the external ops adapter, reusing each child's original step key. It re-verifies
// the actor's permission first (撤权暂停新增动作) and checks external receipts
// before invoking Execute (idempotent crash safety).
func (s *Service) RunOperation(id string) (*Operation, error) {
	if s.ops == nil {
		return nil, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "OperationsAdapter 首期关闭，能力不可用"}
	}
	// 1) Re-verify the initiating permission before starting any new action.
	var actorID string
	var candidates []ExternalJob
	s.store.View(func(st *state) {
		op := findOp(st, id)
		if op == nil {
			return
		}
		actorID = op.ActorID
		for _, c := range op.Children {
			if c.Status == v21.OpQueued {
				candidates = append(candidates, ExternalJob{
					StepKey:           StepKeyOf(c),
					Kind:              op.Kind,
					Target:            c.Target,
					Step:              c.Step,
					DesiredGeneration: c.DesiredGeneration,
				})
			}
		}
	})
	if actorID == "" {
		return nil, &AgentError{Code: v21.CodeNotFound, Message: "任务不存在: " + id}
	}
	if !s.actorAuthorized(actorID, "operation.create") {
		now := s.now()
		_ = s.store.Update(func(st *state) error {
			markOpPausedAuth(st, s.factoryID, id, v21.CodeForbidden, "发起权限已撤销，暂停新增动作", now)
			return nil
		})
		return s.GetOperation(id), &AgentError{Code: v21.CodeForbidden, Message: "发起权限已撤销，暂停新增动作"}
	}

	// 2) Mark queued -> running (commit) before external calls so no write lock is
	// held across external I/O and a crash window is observable.
	now := s.now()
	_ = s.store.Update(func(st *state) error {
		op := findOp(st, id)
		if op == nil {
			return nil
		}
		changed := false
		for _, c := range op.Children {
			if c.Status == v21.OpQueued {
				c.Status = v21.OpRunning
				if c.StartedAt == "" {
					c.StartedAt = now
				}
				c.NextAction = "wait"
				c.ErrorCode = ""
				c.ErrorMessage = ""
				c.UpdatedAt = now
				c.Timeline = append(c.Timeline, StepEvent{
					At:          now,
					Status:      v21.OpRunning,
					Step:        c.Step,
					Attempt:     c.Attempt,
					ExternalRef: c.ExternalRef,
					Message:     "子任务开始执行",
				})
				changed = true
			}
		}
		if changed {
			op.Status = v21.OpRunning
			op.NextAction = "wait"
			op.UpdatedAt = now
			op.Revision++
			op.Timeline = append(op.Timeline, StepEvent{
				At:      now,
				Status:  v21.OpRunning,
				Step:    op.Step,
				Attempt: op.Attempt,
				Message: "任务开始执行",
			})
			appendEvent(st, s.factoryID, "OperationRunning", op.ID, op.Revision, op.ActorID, "", now, map[string]any{
				"kind": op.Kind,
			})
		}
		return nil
	})

	// 3) Check external receipt first (idempotency); execute only if not already executed.
	type receipt struct {
		key string
		rc  ExternalReceipt
		err error
	}
	var receipts []receipt
	for _, j := range candidates {
		if existing, ok := s.ops.QueryReceipt(j.StepKey); ok && existing.Executed {
			receipts = append(receipts, receipt{key: j.StepKey, rc: existing})
			continue
		}
		rc, err := s.ops.Execute(j)
		receipts = append(receipts, receipt{key: j.StepKey, rc: rc, err: err})
	}

	// 4) Commit results back and reflect task effects onto node bindings.
	commitAt := s.now()
	_ = s.store.Update(func(st *state) error {
		op := findOp(st, id)
		if op == nil {
			return nil
		}
		byKey := map[string]receipt{}
		for _, r := range receipts {
			byKey[r.key] = r
		}
		for _, c := range op.Children {
			r, ok := byKey[StepKeyOf(c)]
			if !ok || c.Status != v21.OpRunning {
				continue
			}
			s.applyExternalResult(st, op, c, r.rc, r.err, commitAt)
		}
		op.Revision++
		op.UpdatedAt = commitAt
		recomputeOpStatus(st, id)
		op.Timeline = append(op.Timeline, StepEvent{
			At:        commitAt,
			Status:    op.Status,
			Step:      op.Step,
			Attempt:   op.Attempt,
			ErrorCode: op.ErrorCode,
			Message:   "执行周期完成: " + op.Status,
		})
		appendEvent(st, s.factoryID, opEventType(op.Status), op.ID, op.Revision, op.ActorID, op.Reason, commitAt, map[string]any{
			"kind":       op.Kind,
			"status":     op.Status,
			"errorCode":  op.ErrorCode,
			"nextAction": op.NextAction,
		})
		return nil
	})
	return s.GetOperation(id), nil
}

// applyExternalResult maps one external execution outcome (or query result) onto
// a child task, checking receipt evidence before releasing/retrying.
func (s *Service) applyExternalResult(st *state, op *Operation, c *ChildTask, rc ExternalReceipt, err error, now string) {
	if err != nil {
		// On transport error, probe external receipts before deciding.
		if qrc, ok := s.ops.QueryReceipt(StepKeyOf(c)); ok {
			rc = qrc
			err = nil
		}
	}
	if err != nil {
		c.Status = v21.OpReconcile
		c.ErrorCode = v21.CodeAdapterUnavailable
		c.ErrorMessage = "外部执行不可达且无回执证据，转待核对不释放"
		c.NextAction = "reconcile"
		c.UpdatedAt = now
		c.Timeline = append(c.Timeline, StepEvent{
			At:          now,
			Status:      v21.OpReconcile,
			Step:        c.Step,
			Attempt:     c.Attempt,
			ErrorCode:   c.ErrorCode,
			ExternalRef: c.ExternalRef,
			Message:     c.ErrorMessage,
		})
		return
	}
	if !rc.Executed {
		if rc.StepKey != "" {
			// Explicit evidence that external platform did NOT execute this step.
			c.Receipt = toDesensitizedReceipt(rc)
			c.Status = v21.OpFailed
			c.ErrorCode = "NOT_EXECUTED"
			c.ErrorMessage = "外部确认未执行，可沿用原步骤键重试"
			c.NextAction = "retry"
		} else {
			c.Status = v21.OpReconcile
			c.ErrorCode = ""
			c.ErrorMessage = "无执行回执证据，转待核对不释放"
			c.NextAction = "reconcile"
		}
		c.UpdatedAt = now
		c.Timeline = append(c.Timeline, StepEvent{
			At:          now,
			Status:      c.Status,
			Step:        c.Step,
			Attempt:     c.Attempt,
			ErrorCode:   c.ErrorCode,
			ExternalRef: c.ExternalRef,
			Message:     c.ErrorMessage,
		})
		return
	}
	c.Receipt = toDesensitizedReceipt(rc)
	c.CompletedAt = now
	c.UpdatedAt = now
	if rc.OK {
		c.Status = v21.OpSucceeded
		c.ErrorCode = ""
		c.ErrorMessage = ""
		c.NextAction = "none"
		c.Timeline = append(c.Timeline, StepEvent{
			At:          now,
			Status:      v21.OpSucceeded,
			Step:        c.Step,
			Attempt:     c.Attempt,
			ExternalRef: c.ExternalRef,
			Message:     "外部回执确认成功",
		})
		s.reflectNodeEffect(st, op, c, now)
	} else {
		c.Status = v21.OpFailed
		c.ErrorCode = rc.ErrorCode
		c.ErrorMessage = "外部步骤执行失败，可单独重试"
		c.NextAction = "retry"
		c.Timeline = append(c.Timeline, StepEvent{
			At:          now,
			Status:      v21.OpFailed,
			Step:        c.Step,
			Attempt:     c.Attempt,
			ErrorCode:   c.ErrorCode,
			ExternalRef: c.ExternalRef,
			Message:     c.ErrorMessage,
		})
	}
}

// reflectNodeEffect projects a succeeded operation step onto the node binding's
// scheduling/takeover axis and audit trail without revoking TakeoverManaged on
// isolate/cordon (so join/takeover tests stay valid while state reflects truth).
func (s *Service) reflectNodeEffect(st *state, op *Operation, c *ChildTask, now string) {
	b := st.Bindings[c.Target]
	if b == nil {
		return
	}
	switch op.Kind {
	case "isolate":
		b.SchedState = v21.SchedIsolated
		b.UpdatedAt = now
		b.Revision++
		b.Audit = append(b.Audit, AuditNote{At: now, Generation: b.Generation, Kind: "op_isolate", Message: "运维任务隔离完成: " + op.ID})
		appendEvent(st, s.factoryID, v21.EventNodeIsolated, c.Target, b.Revision, op.ActorID, op.Reason, now, map[string]any{
			"nodeId":      c.Target,
			"reason":      op.Reason,
			"generation":  b.Generation,
			"operationId": op.ID,
		})
	case "cordon":
		b.SchedState = v21.SchedCordoned
		b.UpdatedAt = now
		b.Revision++
		b.Audit = append(b.Audit, AuditNote{At: now, Generation: b.Generation, Kind: "op_cordon", Message: "运维任务封锁完成: " + op.ID})
	case "recover", "unisolate", "uncordon":
		b.SchedState = v21.SchedEnabled
		b.UpdatedAt = now
		b.Revision++
		b.Audit = append(b.Audit, AuditNote{At: now, Generation: b.Generation, Kind: "op_recover", Message: "运维任务恢复可调度: " + op.ID})
	case "revoke":
		b.State = v21.TakeoverRevoked
		b.cert.Revoked = true
		b.Health = v21.HealthUnknown
		b.SchedState = v21.SchedDisabled
		b.UpdatedAt = now
		b.Revision++
		b.Audit = append(b.Audit, AuditNote{At: now, Generation: b.Generation, Kind: "revoke", Message: "运维任务注销 Agent: " + op.ID})
		appendEvent(st, s.factoryID, v21.EventAgentRevoked, c.Target, b.Revision, op.ActorID, op.Reason, now, map[string]any{
			"nodeId":      c.Target,
			"generation":  b.Generation,
			"reason":      op.Reason,
			"operationId": op.ID,
		})
	default:
		b.Audit = append(b.Audit, AuditNote{At: now, Generation: b.Generation, Kind: "op_" + op.Kind, Message: "运维任务完成: " + op.ID})
	}
}

// RetryOperation re-runs failed children (and reconciles pending-reconcile
// children against external receipts first), reusing the ORIGINAL step key.
// Already-succeeded children are never re-executed.
func (s *Service) RetryOperation(id string) (*Operation, error) {
	return s.RetryOperationFiltered(id, "", nil, nil)
}

// RetryOperationFiltered retries selected failed/reconcile children (or all
// failed/reconcile children if childIDs and targets are empty). It:
//   - re-checks actor authorization (撤权暂停新增动作),
//   - never re-runs succeeded/cancelled/running children,
//   - queries external receipts BEFORE re-sending any reconcile step (confirmed
//     executed → 补记 without re-executing; confirmed not-executed → re-send;
//     no evidence → stay reconcile),
//   - always reuses the ORIGINAL step key.
func (s *Service) RetryOperationFiltered(id, actorID string, childIDs, targets []string) (*Operation, error) {
	if s.ops == nil {
		return nil, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "OperationsAdapter 首期关闭，能力不可用"}
	}
	childFilter := stringSet(childIDs)
	targetFilter := stringSet(targets)
	matches := func(c *ChildTask) bool {
		if len(childFilter) > 0 && !childFilter[c.ID] {
			return false
		}
		if len(targetFilter) > 0 && !targetFilter[c.Target] {
			return false
		}
		return true
	}

	var checkActor string
	var exists bool
	var toProbe []struct {
		childID string
		job     ExternalJob
		status  string
	}
	s.store.View(func(st *state) {
		op := findOp(st, id)
		if op == nil {
			return
		}
		exists = true
		checkActor = actorID
		if checkActor == "" {
			checkActor = op.ActorID
		}
		for _, c := range op.Children {
			if !matches(c) {
				continue
			}
			if c.Status == v21.OpFailed || c.Status == v21.OpReconcile {
				toProbe = append(toProbe, struct {
					childID string
					job     ExternalJob
					status  string
				}{
					childID: c.ID,
					job: ExternalJob{
						StepKey:           StepKeyOf(c),
						Kind:              op.Kind,
						Target:            c.Target,
						Step:              c.Step,
						DesiredGeneration: c.DesiredGeneration,
					},
					status: c.Status,
				})
			}
		}
	})
	if !exists {
		return nil, &AgentError{Code: v21.CodeNotFound, Message: "任务不存在: " + id}
	}
	if !s.actorAuthorized(checkActor, "operation.retry") {
		now := s.now()
		_ = s.store.Update(func(st *state) error {
			markOpPausedAuth(st, s.factoryID, id, v21.CodeForbidden, "重试权限已撤销，暂停新增动作", now)
			return nil
		})
		return s.GetOperation(id), &AgentError{Code: v21.CodeForbidden, Message: "重试权限已撤销，暂停新增动作"}
	}

	now := s.now()
	var jobs []ExternalJob
	// 1) For each candidate, query external receipt first BEFORE deciding to re-send.
	_ = s.store.Update(func(st *state) error {
		op := findOp(st, id)
		if op == nil {
			return nil
		}
		for _, cand := range toProbe {
			c := st.Children[cand.childID]
			if c == nil {
				continue
			}
			qrc, hasReceipt := s.ops.QueryReceipt(cand.job.StepKey)
			if cand.status == v21.OpReconcile {
				if hasReceipt && qrc.Executed {
					// Already executed externally → record without re-executing (幂等补记).
					s.applyExternalResult(st, op, c, qrc, nil, now)
					continue
				}
				if !hasReceipt {
					// No evidence → stay pending reconcile, do NOT blindly re-send or release.
					c.NextAction = "reconcile"
					c.ErrorMessage = "无外部回执证据，保持待核对，禁止盲目重发"
					c.UpdatedAt = now
					c.Timeline = append(c.Timeline, StepEvent{
						At:          now,
						Status:      v21.OpReconcile,
						Step:        c.Step,
						Attempt:     c.Attempt,
						ExternalRef: c.ExternalRef,
						Message:     c.ErrorMessage,
					})
					continue
				}
				// hasReceipt && !qrc.Executed → confirmed NOT executed, safe to re-send!
			} else if hasReceipt && qrc.Executed && qrc.OK {
				// Failed locally earlier, but external later succeeded → record instead of re-executing.
				s.applyExternalResult(st, op, c, qrc, nil, now)
				continue
			}
			c.Attempt++
			c.Status = v21.OpRunning
			c.ErrorCode = ""
			c.ErrorMessage = ""
			c.NextAction = "wait"
			c.UpdatedAt = now
			c.Timeline = append(c.Timeline, StepEvent{
				At:          now,
				Status:      v21.OpRunning,
				Step:        c.Step,
				Attempt:     c.Attempt,
				ExternalRef: c.ExternalRef,
				Message:     "沿用原步骤键重试",
			})
			jobs = append(jobs, cand.job)
		}
		op.Revision++
		op.UpdatedAt = now
		recomputeOpStatus(st, id)
		return nil
	})

	// 2) Execute confirmed-retryable jobs outside the write lock.
	for _, j := range jobs {
		rc, err := s.ops.Execute(j)
		commitAt := s.now()
		_ = s.store.Update(func(st *state) error {
			op := findOp(st, id)
			if op == nil {
				return nil
			}
			for _, c := range op.Children {
				if c.Status == v21.OpRunning && StepKeyOf(c) == j.StepKey {
					s.applyExternalResult(st, op, c, rc, err, commitAt)
				}
			}
			op.Revision++
			op.UpdatedAt = commitAt
			recomputeOpStatus(st, id)
			return nil
		})
	}

	// 3) Emit retry summary event.
	evtAt := s.now()
	_ = s.store.Update(func(st *state) error {
		op := findOp(st, id)
		if op == nil {
			return nil
		}
		op.Timeline = append(op.Timeline, StepEvent{
			At:        evtAt,
			Status:    op.Status,
			Step:      op.Step,
			Attempt:   op.Attempt,
			ErrorCode: op.ErrorCode,
			Message:   "重试处理完成: " + op.Status,
		})
		appendEvent(st, s.factoryID, "OperationRetried", op.ID, op.Revision, checkActor, op.Reason, evtAt, map[string]any{
			"status":      op.Status,
			"retriedJobs": len(jobs),
			"errorCode":   op.ErrorCode,
		})
		return nil
	})
	return s.GetOperation(id), nil
}

// CancelOperation cancels only not-yet-started (queued) children. Already-executed
// steps must be compensated or taken over manually (已执行步骤须补偿或人工接管).
func (s *Service) CancelOperation(id string) (*Operation, error) {
	return s.CancelOperationFiltered(id, "", nil, nil)
}

// CancelOperationFiltered cancels matching queued children only. If matching
// children exist but none are queued, it returns INVALID_ARGUMENT without
// altering started/completed steps.
func (s *Service) CancelOperationFiltered(id, actorID string, childIDs, targets []string) (*Operation, error) {
	childFilter := stringSet(childIDs)
	targetFilter := stringSet(targets)
	matches := func(c *ChildTask) bool {
		if len(childFilter) > 0 && !childFilter[c.ID] {
			return false
		}
		if len(targetFilter) > 0 && !targetFilter[c.Target] {
			return false
		}
		return true
	}

	var out *Operation
	err := s.store.Update(func(st *state) error {
		op := findOp(st, id)
		if op == nil {
			return &AgentError{Code: v21.CodeNotFound, Message: "任务不存在: " + id}
		}
		now := s.now()
		cancelledCount := 0
		nonQueuedCount := 0
		for _, c := range op.Children {
			if !matches(c) {
				continue
			}
			if c.Status == v21.OpQueued {
				c.Status = v21.OpCancelled
				c.CompletedAt = now
				c.NextAction = "none"
				c.ErrorMessage = "未开始步骤已取消"
				c.UpdatedAt = now
				c.Timeline = append(c.Timeline, StepEvent{
					At:          now,
					Status:      v21.OpCancelled,
					Step:        c.Step,
					Attempt:     c.Attempt,
					ExternalRef: c.ExternalRef,
					Message:     "未开始步骤已取消",
				})
				cancelledCount++
			} else {
				nonQueuedCount++
				if c.Status == v21.OpRunning || c.Status == v21.OpSucceeded {
					c.NextAction = "compensate"
				}
			}
		}
		if cancelledCount == 0 && nonQueuedCount > 0 {
			return &AgentError{Code: v21.CodeInvalidArgument, Message: "仅未开始步骤可取消，已执行或执行中步骤须补偿或人工接管"}
		}
		op.Revision++
		op.UpdatedAt = now
		recomputeOpStatus(st, id)
		op.Timeline = append(op.Timeline, StepEvent{
			At:      now,
			Status:  op.Status,
			Step:    op.Step,
			Attempt: op.Attempt,
			Message: "取消操作完成",
		})
		appendEvent(st, s.factoryID, "OperationCancelled", op.ID, op.Revision, actorID, op.Reason, now, map[string]any{
			"cancelledCount": cancelledCount,
			"skippedStarted": nonQueuedCount,
			"status":         op.Status,
		})
		out = cloneOp(op)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ReconcileOperation replays a possibly-crashed operation against the surviving
// external receipts (进程崩溃先查外部回执). For each queued/running/reconcile
// child it queries the external platform by step key:
//   - executed => 补记 (succeeded/failed),
//   - confirmed not executed => mark failed/NOT_EXECUTED with nextAction="retry",
//   - no evidence => keep/mark reconcile (无证据不释放).
// Already-succeeded and cancelled children are never mutated.
func (s *Service) ReconcileOperation(id string) (*Operation, error) {
	if s.ops == nil {
		return nil, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "OperationsAdapter 首期关闭，能力不可用"}
	}
	now := s.now()
	var out *Operation
	err := s.store.Update(func(st *state) error {
		op := findOp(st, id)
		if op == nil {
			return &AgentError{Code: v21.CodeNotFound, Message: "任务不存在: " + id}
		}
		reconciledCount := 0
		for _, c := range op.Children {
			if c.Status == v21.OpQueued || c.Status == v21.OpRunning || c.Status == v21.OpReconcile {
				rc, ok := s.ops.QueryReceipt(StepKeyOf(c))
				if !ok {
					// no evidence: do NOT release; mark running/reconcile as pending_reconcile.
					if c.Status != v21.OpQueued {
						c.Status = v21.OpReconcile
						c.ErrorCode = ""
						c.ErrorMessage = "无外部回执证据，保持待核对不释放"
						c.NextAction = "reconcile"
						c.UpdatedAt = now
						c.Timeline = append(c.Timeline, StepEvent{
							At:          now,
							Status:      v21.OpReconcile,
							Step:        c.Step,
							Attempt:     c.Attempt,
							ExternalRef: c.ExternalRef,
							Message:     c.ErrorMessage,
						})
					}
					continue
				}
				if !rc.Executed {
					c.Receipt = toDesensitizedReceipt(rc)
					if c.Status != v21.OpQueued {
						c.Status = v21.OpFailed
						c.ErrorCode = "NOT_EXECUTED"
						c.ErrorMessage = "核对确认外部未执行，可安全重试"
						c.NextAction = "retry"
						c.UpdatedAt = now
						c.Timeline = append(c.Timeline, StepEvent{
							At:          now,
							Status:      v21.OpFailed,
							Step:        c.Step,
							Attempt:     c.Attempt,
							ErrorCode:   c.ErrorCode,
							ExternalRef: c.ExternalRef,
							Message:     c.ErrorMessage,
						})
					}
					reconciledCount++
					continue
				}
				s.applyExternalResult(st, op, c, rc, nil, now)
				reconciledCount++
			}
		}
		op.Revision++
		op.UpdatedAt = now
		recomputeOpStatus(st, id)
		op.Timeline = append(op.Timeline, StepEvent{
			At:        now,
			Status:    op.Status,
			Step:      op.Step,
			Attempt:   op.Attempt,
			ErrorCode: op.ErrorCode,
			Message:   "对账核对完成: " + op.Status,
		})
		appendEvent(st, s.factoryID, "OperationReconciled", op.ID, op.Revision, op.ActorID, op.Reason, now, map[string]any{
			"status":          op.Status,
			"reconciledCount": reconciledCount,
			"nextAction":      op.NextAction,
		})
		out = cloneOp(op)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func findOp(st *state, id string) *Operation {
	for _, op := range st.Operations {
		if op.ID == id {
			return op
		}
	}
	return nil
}

// markOpPausedAuth records an authorization revocation pause on queued actions
// without corrupting UpdatedAt or cancelling already-succeeded steps.
func markOpPausedAuth(st *state, factoryID, id, code, msg, now string) {
	op := findOp(st, id)
	if op == nil {
		return
	}
	succeeded := 0
	for _, c := range op.Children {
		if c.Status == v21.OpSucceeded {
			succeeded++
		}
		if c.Status == v21.OpQueued {
			c.ErrorCode = code
			c.ErrorMessage = msg
			c.NextAction = "reauthorize"
			c.UpdatedAt = now
			c.Timeline = append(c.Timeline, StepEvent{
				At:          now,
				Status:      c.Status,
				Step:        c.Step,
				Attempt:     c.Attempt,
				ErrorCode:   code,
				ExternalRef: c.ExternalRef,
				Message:     msg,
			})
		}
	}
	if succeeded > 0 {
		op.Status = v21.OpPartial
	} else {
		op.Status = v21.OpFailed
	}
	op.ErrorCode = code
	op.ErrorMessage = msg
	op.NextAction = "reauthorize"
	op.UpdatedAt = now
	op.Revision++
	op.Timeline = append(op.Timeline, StepEvent{
		At:        now,
		Status:    op.Status,
		Step:      op.Step,
		Attempt:   op.Attempt,
		ErrorCode: code,
		Message:   msg,
	})
	appendEvent(st, factoryID, "OperationAuthPaused", op.ID, op.Revision, op.ActorID, msg, now, map[string]any{
		"status":    op.Status,
		"errorCode": code,
	})
}

// cloneOp returns a deep copy of an operation including children, timelines, and receipts.
func cloneOp(op *Operation) *Operation {
	cp := *op
	if op.TargetRefs != nil {
		cp.TargetRefs = append([]TargetRef{}, op.TargetRefs...)
	}
	if op.Timeline != nil {
		cp.Timeline = append([]StepEvent{}, op.Timeline...)
	}
	if op.Children != nil {
		cp.Children = make([]*ChildTask, len(op.Children))
		for i, c := range op.Children {
			cc := *c
			if c.Timeline != nil {
				cc.Timeline = append([]StepEvent{}, c.Timeline...)
			}
			if c.Receipt != nil {
				rc := *c.Receipt
				cc.Receipt = &rc
			}
			cp.Children[i] = &cc
		}
	}
	return &cp
}

func opEventType(status string) string {
	switch status {
	case v21.OpSucceeded:
		return "OperationSucceeded"
	case v21.OpFailed:
		return "OperationFailed"
	case v21.OpPartial:
		return "OperationPartial"
	case v21.OpReconcile:
		return "OperationReconcile"
	case v21.OpCancelled:
		return "OperationCancelled"
	case v21.OpRunning:
		return "OperationRunning"
	default:
		return "OperationQueued"
	}
}

// recomputeOpStatus derives the parent status and summary fields from the child
// multiset. Priority: running > reconcile > queued (running if mixed with done) >
// failed (partial when mixed with success) > cancelled (partial when mixed with
// success) > succeeded.
func recomputeOpStatus(st *state, id string) {
	for _, op := range st.Operations {
		if id != "" && op.ID != id {
			continue
		}
		var queued, running, reconcile, failed, succeeded, cancelled int
		maxAttempt := op.Attempt
		if maxAttempt < 1 {
			maxAttempt = 1
		}
		activeStep := op.Step
		activeRef := op.ExternalRef
		firstErr := ""
		for _, c := range op.Children {
			if c.Attempt > maxAttempt {
				maxAttempt = c.Attempt
			}
			switch c.Status {
			case v21.OpQueued:
				queued++
				if activeStep == "" {
					activeStep = c.Step
					activeRef = c.ExternalRef
				}
			case v21.OpRunning:
				running++
				activeStep = c.Step
				activeRef = c.ExternalRef
			case v21.OpReconcile:
				reconcile++
				activeStep = c.Step
				activeRef = c.ExternalRef
				if firstErr == "" && c.ErrorCode != "" {
					firstErr = c.ErrorCode
				}
			case v21.OpFailed:
				failed++
				if firstErr == "" && c.ErrorCode != "" {
					firstErr = c.ErrorCode
				}
			case v21.OpSucceeded:
				succeeded++
			case v21.OpCancelled:
				cancelled++
			}
		}
		switch {
		case running > 0:
			op.Status = v21.OpRunning
			op.NextAction = "wait"
			op.ErrorCode = firstErr
		case reconcile > 0:
			op.Status = v21.OpReconcile
			op.NextAction = "reconcile"
			op.ErrorCode = firstErr
		case queued > 0:
			if succeeded > 0 || failed > 0 || cancelled > 0 {
				op.Status = v21.OpRunning
			} else {
				op.Status = v21.OpQueued
			}
			op.NextAction = "run"
			op.ErrorCode = firstErr
		case failed > 0:
			if succeeded > 0 {
				op.Status = v21.OpPartial
			} else {
				op.Status = v21.OpFailed
			}
			op.NextAction = "retry"
			op.ErrorCode = firstErr
		case cancelled > 0:
			if succeeded > 0 {
				op.Status = v21.OpPartial
				op.NextAction = "none"
			} else {
				op.Status = v21.OpCancelled
				op.NextAction = "none"
			}
			op.ErrorCode = ""
		default:
			op.Status = v21.OpSucceeded
			op.NextAction = "none"
			op.ErrorCode = ""
			op.ErrorMessage = ""
		}
		op.Attempt = maxAttempt
		op.Step = activeStep
		op.ExternalRef = activeRef
		op.TaskID = op.ID
	}
}

// actorAuthorized re-checks the initiator's permission for a queued execution
// (撤权暂停新增动作). A nil authorizer (unit tests / closed ops) is permissive.
func (s *Service) actorAuthorized(subject, action string) bool {
	if s.authz == nil {
		return true
	}
	err := s.authz.Authorize(context.Background(), subject, action, domain.Scope{FactoryID: s.factoryID}, nil)
	return err == nil
}
