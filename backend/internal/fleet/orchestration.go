package fleet

import (
	"context"

	"token-factory/internal/domain"
	"token-factory/internal/v21"
)

// CreateOperation creates a parent operation with one child per node target
// (queued) in a single atomic commit. generations maps nodeID -> desired
// generation (defaults to the node's current binding generation, else 0).
func (s *Service) CreateOperation(kind, desiredVersion, deadline, actorID string, targets []TargetRef) (*Operation, error) {
	if s.ops == nil {
		return nil, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "OperationsAdapter 首期关闭，能力不可用"}
	}
	now := s.now()
	var out *Operation
	err := s.store.Update(func(st *state) error {
		if !s.actorAuthorized(actorID, "operation.create") {
			return &AgentError{Code: v21.CodeForbidden, Message: "无运维任务发起权限"}
		}
		id := idAlloc(st, "op")
		op := &Operation{ID: id, Kind: kind, DesiredVersion: desiredVersion, Deadline: deadline, Status: v21.OpQueued, CreatedAt: now, UpdatedAt: now, ActorID: actorID}
		for _, t := range targets {
			gen := s.bindingGeneration(st, t.ID)
			childID := idAlloc(st, "opc")
			c := &ChildTask{ID: childID, OperationID: id, Target: t.ID, Step: kind, DesiredGeneration: gen, Attempt: 1, Deadline: deadline, Status: v21.OpQueued, UpdatedAt: now}
			c.ExternalRef = StepKeyOf(c)
			st.Children[childID] = c
			st.ChildOrder[id] = append(st.ChildOrder[id], childID)
			op.Children = append(op.Children, c)
		}
		st.Operations = append(st.Operations, op)
		out = op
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
	var out *Operation
	err := s.store.Update(func(st *state) error {
		found := false
		for _, op := range st.Operations {
			if op.ID != id {
				continue
			}
			found = true
			op.Status = v21.OpRunning
			op.UpdatedAt = s.now()
			for _, c := range op.Children {
				if c.Status == v21.OpQueued {
					c.Status = v21.OpRunning
					c.UpdatedAt = s.now()
				}
			}
			out = cloneOp(op)
		}
		if !found {
			return &AgentError{Code: v21.CodeNotFound, Message: "任务不存在: " + id}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// GetOperation returns a parent operation (with children attached).
func (s *Service) GetOperation(id string) *Operation {
	var out *Operation
	s.store.View(func(st *state) {
		for _, op := range st.Operations {
			if op.ID == id {
				cp := *op
				cp.Children = append([]*ChildTask{}, op.Children...)
				out = &cp
				return
			}
		}
	})
	return out
}

// ListOperations returns parent operations (children attached), newest first.
func (s *Service) ListOperations() []*Operation {
	var out []*Operation
	s.store.View(func(st *state) {
		for i := len(st.Operations) - 1; i >= 0; i-- {
			cp := *st.Operations[i]
			cp.Children = append([]*ChildTask{}, st.Operations[i].Children...)
			out = append(out, &cp)
		}
	})
	if out == nil {
		out = []*Operation{}
	}
	return out
}

// RunOperation transitions queued children to running and executes them through
// the external ops adapter, reusing each child's original step key. It re-verifies
// the actor's permission first (撤权暂停新增动作).
func (s *Service) RunOperation(id string) (*Operation, error) {
	if s.ops == nil {
		return nil, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "OperationsAdapter 首期关闭，能力不可用"}
	}
	// 1) Re-verify the initiating permission before starting any new action.
	var actorID string
	var jobs []ExternalJob
	s.store.View(func(st *state) {
		for _, op := range st.Operations {
			if op.ID == id {
				actorID = op.ActorID
				for _, c := range op.Children {
					if c.Status == v21.OpQueued {
						jobs = append(jobs, ExternalJob{StepKey: StepKeyOf(c), Kind: op.Kind, Target: c.Target, Step: c.Step, DesiredGeneration: c.DesiredGeneration})
					}
				}
				return
			}
		}
	})
	if actorID == "" {
		return nil, &AgentError{Code: v21.CodeNotFound, Message: "任务不存在: " + id}
	}
	if !s.actorAuthorized(actorID, "operation.execute") {
		_ = s.store.Update(func(st *state) error {
			markOp(st, id, v21.OpFailed, v21.CodeForbidden, "发起权限已撤销")
			return nil
		})
		return s.GetOperation(id), &AgentError{Code: v21.CodeForbidden, Message: "发起权限已撤销，暂停新增动作"}
	}

	// 2) Mark queued -> running (commit), then execute outside the lock so a crash
	// window exists between the external call and the result commit.
	_ = s.store.Update(func(st *state) error {
		for _, op := range st.Operations {
			if op.ID == id {
				op.Status = v21.OpRunning
				op.UpdatedAt = s.now()
				for _, c := range op.Children {
					if c.Status == v21.OpQueued {
						c.Status = v21.OpRunning
						c.UpdatedAt = s.now()
					}
				}
			}
		}
		return nil
	})

	// 3) Execute externally; collect receipts.
	type receipt struct {
		key string
		rc  ExternalReceipt
		err error
	}
	var receipts []receipt
	for _, j := range jobs {
		rc, err := s.ops.Execute(j)
		receipts = append(receipts, receipt{key: j.StepKey, rc: rc, err: err})
	}

	// 4) Commit results back.
	now := s.now()
	_ = s.store.Update(func(st *state) error {
		byKey := map[string]receipt{}
		for _, r := range receipts {
			byKey[r.key] = r
		}
		for _, op := range st.Operations {
			if op.ID != id {
				continue
			}
			for _, c := range op.Children {
				r, ok := byKey[StepKeyOf(c)]
				if !ok || c.Status != v21.OpRunning {
					continue
				}
				if r.err != nil {
					c.Status = v21.OpReconcile // 外部不可达且无证据 → 待核对
					c.ErrorCode = v21.CodeAdapterUnavailable
				} else if !r.rc.Executed {
					c.Status = v21.OpReconcile
				} else if r.rc.OK {
					c.Status = v21.OpSucceeded
				} else {
					c.Status = v21.OpFailed
					c.ErrorCode = r.rc.ErrorCode
				}
				c.UpdatedAt = now
			}
			recomputeOpStatus(st, id)
		}
		return nil
	})
	return s.GetOperation(id), nil
}

// RetryOperation re-runs failed/reconcile children, reusing the ORIGINAL step key
// and incrementing the attempt counter (重试沿用原键).
func (s *Service) RetryOperation(id string) (*Operation, error) {
	if s.ops == nil {
		return nil, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "OperationsAdapter 首期关闭，能力不可用"}
	}
	now := s.now()
	var jobs []ExternalJob
	_ = s.store.Update(func(st *state) error {
		for _, op := range st.Operations {
			if op.ID != id {
				continue
			}
			for _, c := range op.Children {
				if c.Status == v21.OpFailed || c.Status == v21.OpReconcile {
					c.Attempt++
					c.Status = v21.OpRunning
					c.ErrorCode = ""
					c.UpdatedAt = now
					jobs = append(jobs, ExternalJob{StepKey: StepKeyOf(c), Kind: op.Kind, Target: c.Target, Step: c.Step, DesiredGeneration: c.DesiredGeneration})
				}
			}
			op.UpdatedAt = now
			recomputeOpStatus(st, id)
		}
		return nil
	})
	for _, j := range jobs {
		rc, err := s.ops.Execute(j)
		_ = s.store.Update(func(st *state) error {
			for _, op := range st.Operations {
				if op.ID != id {
					continue
				}
				for _, c := range op.Children {
					if c.Status == v21.OpRunning && StepKeyOf(c) == j.StepKey {
						if err != nil {
							c.Status = v21.OpReconcile
							c.ErrorCode = v21.CodeAdapterUnavailable
						} else if rc.OK {
							c.Status = v21.OpSucceeded
						} else {
							c.Status = v21.OpFailed
							c.ErrorCode = rc.ErrorCode
						}
						c.UpdatedAt = now
					}
				}
				recomputeOpStatus(st, id)
			}
			return nil
		})
	}
	return s.GetOperation(id), nil
}

// CancelOperation cancels only not-yet-started (queued) children. Already-executed
// steps must be compensated or taken over manually (已执行步骤须补偿或人工接管).
func (s *Service) CancelOperation(id string) (*Operation, error) {
	var out *Operation
	err := s.store.Update(func(st *state) error {
		found := false
		for _, op := range st.Operations {
			if op.ID != id {
				continue
			}
			found = true
			now := s.now()
			for _, c := range op.Children {
				if c.Status == v21.OpQueued {
					c.Status = v21.OpCancelled
					c.UpdatedAt = now
				}
			}
			recomputeOpStatus(st, id)
			out = cloneOp(op)
		}
		if !found {
			return &AgentError{Code: v21.CodeNotFound, Message: "任务不存在: " + id}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ReconcileOperation replays a posibly-crashed operation against the surviving
// external receipts (进程崩溃先查外部回执). For each running/queued child it
// queries the external platform by step key: executed => 补记 (succeeded/failed),
// no evidence => leave/re-mark reconcile (无证据不释放). It never fabricates a
// release where there is no receipt.
func (s *Service) ReconcileOperation(id string) (*Operation, error) {
	if s.ops == nil {
		return nil, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "OperationsAdapter 首期关闭，能力不可用"}
	}
	now := s.now()
	var out *Operation
	err := s.store.Update(func(st *state) error {
		found := false
		for _, op := range st.Operations {
			if op.ID != id {
				continue
			}
			found = true
			for _, c := range op.Children {
				if c.Status == v21.OpQueued || c.Status == v21.OpRunning {
					rc, ok := s.ops.QueryReceipt(StepKeyOf(c))
					if !ok || !rc.Executed {
						// no evidence: do NOT release; mark reconcile (待核对).
						if c.Status != v21.OpQueued {
							c.Status = v21.OpReconcile
							c.ErrorCode = ""
							c.UpdatedAt = now
						}
						continue
					}
					if rc.OK {
						c.Status = v21.OpSucceeded
					} else {
						c.Status = v21.OpFailed
						c.ErrorCode = rc.ErrorCode
					}
					c.UpdatedAt = now
				}
			}
			recomputeOpStatus(st, id)
			out = cloneOp(op)
		}
		if !found {
			return &AgentError{Code: v21.CodeNotFound, Message: "任务不存在: " + id}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// markOp sets the parent status/error directly.
func markOp(st *state, id, status, code, msg string) {
	for _, op := range st.Operations {
		if op.ID == id {
			op.Status = status
			op.ErrorCode = code
			op.UpdatedAt = msg
			return
		}
	}
}

// cloneOp returns a shallow copy with its own children slice.
func cloneOp(op *Operation) *Operation {
	cp := *op
	cp.Children = append([]*ChildTask{}, op.Children...)
	return &cp
}

// recomputeOpStatus derives the parent status from the child multiset. Priority:
// running > reconcile > failed (partial when mixed with success) > cancelled >
// succeeded.
func recomputeOpStatus(st *state, id string) {
	for _, op := range st.Operations {
		if id != "" && op.ID != id {
			continue
		}
		var running, reconcile, failed, succeeded, cancelled int
		for _, c := range op.Children {
			switch c.Status {
			case v21.OpRunning:
				running++
			case v21.OpReconcile:
				reconcile++
			case v21.OpFailed:
				failed++
			case v21.OpSucceeded:
				succeeded++
			case v21.OpCancelled:
				cancelled++
			}
		}
		switch {
		case running > 0:
			op.Status = v21.OpRunning
		case reconcile > 0:
			op.Status = v21.OpReconcile
		case failed > 0:
			if succeeded > 0 {
				op.Status = v21.OpPartial
			} else {
				op.Status = v21.OpFailed
			}
		case cancelled > 0:
			op.Status = v21.OpCancelled
		default:
			op.Status = v21.OpSucceeded
		}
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
