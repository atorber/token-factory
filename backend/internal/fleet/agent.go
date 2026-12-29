package fleet

import (
	"fmt"
	"time"

	"token-factory/internal/v21"
)

// AgentTransport is the outbound, mutually-authenticated agent channel port
// (05-architecture §2 持续管理). In the mock slice the "channel" is the Service's
// own identity/liveness rules; fault injection (失联/乱序/重连/过时代次) is
// expressed by which calls a test drives — a dropped heartbeat models loss, a
// stale generation models out-of-order delivery — so no separate transport object
// is needed. Service satisfies this interface.
type AgentTransport interface {
	Heartbeat(nodeID string, hb Heartbeat) error
	Pull(nodeID string, pr PullRequest) ([]*ChildTask, error)
	Report(nodeID string, rr ReportResult) error
}

var _ AgentTransport = (*Service)(nil)

// RegisterBinding records one effective agent binding (initial or post-bootstrap).
// Duplicate registration is idempotent: at most one valid binding per node
// (V21-05). A re-takeover that must revoke the old identity uses ReTakeover.
func (s *Service) RegisterBinding(nodeID, fingerprint, version string) (*Binding, error) {
	return s.registerAgentInternal(nodeID, fingerprint, version)
}

// GetBinding returns the current binding for a node (nil if none).
func (s *Service) GetBinding(nodeID string) *Binding {
	var b *Binding
	s.store.View(func(st *state) { b = st.Bindings[nodeID] })
	return b
}

// NodeManaged reports whether the node holds a valid managed agent (used by the
// clusters track as a join precondition).
func (s *Service) NodeManaged(nodeID string) bool {
	b := s.GetBinding(nodeID)
	return b != nil && b.effective()
}

// NodeHealth returns the health axis of a node's binding (unknown if none).
func (s *Service) NodeHealth(nodeID string) string {
	b := s.GetBinding(nodeID)
	if b == nil {
		return v21.HealthUnknown
	}
	return b.Health
}

// NodeSchedState returns the scheduling axis of a node's binding.
func (s *Service) NodeSchedState(nodeID string) string {
	b := s.GetBinding(nodeID)
	if b == nil {
		return v21.SchedDisabled
	}
	if b.SchedState != "" {
		return b.SchedState
	}
	if b.effective() && b.Health == v21.HealthHealthy {
		return v21.SchedEnabled
	}
	return v21.SchedDisabled
}

// RevokeAgent idempotently revokes a node's agent binding (satisfies
// clusters.AgentRevoker for V21-20 decommission).
func (s *Service) RevokeAgent(nodeID, reason string) error {
	b := s.GetBinding(nodeID)
	if b == nil || b.State == v21.TakeoverRevoked {
		return nil
	}
	return s.Revoke(nodeID, reason)
}

// Heartbeat applies a liveness pulse with generation/sequence rules:
//   - a stale (older) generation is audit-only and MUST NOT change current state;
//   - an out-of-order (older) sequence is audit-only;
//   - a matching generation updates lastSeen/lastSeq, resets the missed counter
//     and clears a lost/unknown liveness back to healthy (reconnect);
//   - a revoked binding rejects immediately (revocation is immediate).
func (s *Service) Heartbeat(nodeID string, hb Heartbeat) error {
	now := s.now()
	var recovered bool
	err := s.store.Update(func(st *state) error {
		b := st.Bindings[nodeID]
		if b == nil {
			return &AgentError{Code: v21.CodeNotFound, Message: "节点未纳管: " + nodeID}
		}
		if b.cert.Revoked || b.State == v21.TakeoverRevoked {
			b.Audit = append(b.Audit, AuditNote{At: now, Generation: hb.Generation, Seq: hb.Seq, Kind: "reject", Message: "身份已撤销，即时拒绝"})
			return &AgentError{Code: v21.CodeNotEligible, Message: "身份已撤销"}
		}
		if hb.Generation < b.Generation {
			b.Audit = append(b.Audit, AuditNote{At: now, Generation: hb.Generation, Seq: hb.Seq, Kind: "stale_generation", Message: "过时代次，仅留审计"})
			return nil // audit only, no state change
		}
		if hb.Generation > b.Generation {
			b.Audit = append(b.Audit, AuditNote{At: now, Generation: hb.Generation, Seq: hb.Seq, Kind: "future_generation", Message: "未知代次，仅留审计"})
			return &AgentError{Code: v21.CodeNotEligible, Message: "未知代次"}
		}
		if hb.Seq < b.LastSeq {
			b.Audit = append(b.Audit, AuditNote{At: now, Generation: hb.Generation, Seq: hb.Seq, Kind: "out_of_order", Message: "乱序心跳，仅留审计"})
			return nil // audit only
		}
		wasLost := b.Health == v21.HealthUnknown
		b.LastSeen = now
		b.LastSeq = hb.Seq
		b.Version = hb.AgentVersion
		b.Missed = 0
		b.Health = v21.HealthHealthy
		if b.SchedState == "" {
			b.SchedState = v21.SchedEnabled
		}
		b.UpdatedAt = now
		if wasLost {
			recovered = true
		}
		return nil
	})
	if err == nil && recovered && s.healthSink != nil {
		s.healthSink(nodeID, false, v21.HealthHealthy)
	}
	return err
}

// Tick runs the missed-heartbeat detector: a managed binding whose lastSeen is
// older than interval×miss is marked lost (Health=unknown, 失联标未知). The elapsed
// time is computed against the injected clock so tests can advance time
// deterministically. Thresholds are configurable (WithHeartbeat).
func (s *Service) Tick() error {
	now := s.now()
	nowTs, _ := time.Parse(time.RFC3339, now)
	window := time.Duration(s.hb.IntervalSec) * time.Second
	var newlyLost []string
	err := s.store.Update(func(st *state) error {
		for _, b := range st.Bindings {
			if b.State != v21.TakeoverManaged || b.cert.Revoked {
				continue
			}
			if b.LastSeen != "" {
				if ts, err := time.Parse(time.RFC3339, b.LastSeen); err == nil {
					elapsed := nowTs.Sub(ts)
					if elapsed > 0 {
						b.Missed = int(elapsed / window)
					} else {
						b.Missed = 0
					}
				}
			}
			if b.Missed >= s.hb.MissLimit {
				if b.Health != v21.HealthUnknown {
					b.Health = v21.HealthUnknown
					b.Audit = append(b.Audit, AuditNote{At: now, Generation: b.Generation, Kind: "lost", Message: "连续心跳缺失，标记失联"})
					newlyLost = append(newlyLost, b.NodeID)
				}
			}
		}
		return nil
	})
	if err == nil && s.healthSink != nil {
		for _, nid := range newlyLost {
			s.healthSink(nid, true, v21.HealthUnknown)
		}
	}
	return err
}

// MarkLost forcibly marks a node lost without waiting the window (tests/injection).
func (s *Service) MarkLost(nodeID string, missed int) error {
	now := s.now()
	err := s.store.Update(func(st *state) error {
		b := st.Bindings[nodeID]
		if b == nil {
			return &AgentError{Code: v21.CodeNotFound, Message: "节点未纳管: " + nodeID}
		}
		b.Missed = missed
		b.Health = v21.HealthUnknown
		b.Audit = append(b.Audit, AuditNote{At: now, Generation: b.Generation, Kind: "lost", Message: "标记失联"})
		return nil
	})
	if err == nil && s.healthSink != nil {
		s.healthSink(nodeID, true, v21.HealthUnknown)
	}
	return err
}

// Renew rotates the agent certificate before expiry. The new cert binds the
// current generation+node; the previous cert reference is invalidated (轮换).
func (s *Service) Renew(nodeID string, generation int) (*Binding, error) {
	now := s.now()
	var out *Binding
	err := s.store.Update(func(st *state) error {
		b := st.Bindings[nodeID]
		if b == nil {
			return &AgentError{Code: v21.CodeNotFound, Message: "节点未纳管: " + nodeID}
		}
		if b.cert.Revoked || b.State == v21.TakeoverRevoked {
			return &AgentError{Code: v21.CodeNotEligible, Message: "身份已撤销"}
		}
		if generation != b.Generation {
			b.Audit = append(b.Audit, AuditNote{At: now, Generation: generation, Kind: "stale_generation", Message: "续证代次不符，仅留审计"})
			return &AgentError{Code: v21.CodeNotEligible, Message: "续证代次不符"}
		}
		newRef := fmt.Sprintf("cert-%s-g%d-r%d", nodeID, b.Generation, b.Revision+1)
		b.cert = cert{Ref: newRef, IssuedAt: now, ExpiresAt: shiftRFC3339(now, certTTL)}
		b.CertRef = newRef
		b.UpdatedAt = now
		b.Revision++
		out = b
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Pull returns the whitelist of pending tasks for the agent (signed, versioned,
// expiring, generation-bound). Only tasks whose target matches the node and that
// are not yet terminal are returned; a revoked identity gets nothing.
func (s *Service) Pull(nodeID string, pr PullRequest) ([]*ChildTask, error) {
	b := s.GetBinding(nodeID)
	if b == nil {
		return nil, &AgentError{Code: v21.CodeNotFound, Message: "节点未纳管: " + nodeID}
	}
	if b.cert.Revoked || b.State == v21.TakeoverRevoked {
		return nil, &AgentError{Code: v21.CodeNotEligible, Message: "身份已撤销"}
	}
	if pr.Generation != b.Generation {
		return nil, &AgentError{Code: v21.CodeNotEligible, Message: "代次不符"}
	}
	var out []*ChildTask
	s.store.View(func(st *state) {
		for _, op := range st.Operations {
			for _, c := range op.Children {
				if c.Target == nodeID && (c.Status == v21.OpQueued || c.Status == v21.OpRunning) {
					out = append(out, c)
				}
			}
		}
	})
	if pr.Limit > 0 && len(out) > pr.Limit {
		out = out[:pr.Limit]
	}
	if out == nil {
		out = []*ChildTask{}
	}
	return out, nil
}

// Report applies an agent's step result. Stale generations / out-of-order seq are
// audit-only; a matching generation maps the reported step onto the child task.
func (s *Service) Report(nodeID string, rr ReportResult) error {
	now := s.now()
	return s.store.Update(func(st *state) error {
		b := st.Bindings[nodeID]
		if b == nil {
			return &AgentError{Code: v21.CodeNotFound, Message: "节点未纳管: " + nodeID}
		}
		if b.cert.Revoked || b.State == v21.TakeoverRevoked {
			b.Audit = append(b.Audit, AuditNote{At: now, Generation: rr.Generation, Kind: "reject", Message: "身份已撤销，报告拒绝"})
			return &AgentError{Code: v21.CodeNotEligible, Message: "身份已撤销"}
		}
		if rr.Generation < b.Generation || rr.Generation > b.Generation {
			b.Audit = append(b.Audit, AuditNote{At: now, Generation: rr.Generation, Kind: "stale_generation", Message: "过时代次报告，仅留审计"})
			return nil // audit only
		}
		for _, op := range st.Operations {
			if rr.OperationID != "" && op.ID != rr.OperationID {
				continue
			}
			updated := false
			for _, c := range op.Children {
				if c.Target == nodeID && c.Step == rr.Step && (c.Status == v21.OpRunning || c.Status == v21.OpQueued) {
					if rr.Generation < c.DesiredGeneration {
						b.Audit = append(b.Audit, AuditNote{At: now, Generation: rr.Generation, Kind: "stale_generation", Message: "报告代次低于任务期望代次，仅留审计"})
						continue
					}
					rc := ExternalReceipt{
						StepKey:    StepKeyOf(c),
						Executed:   true,
						OK:         rr.OK,
						ErrorCode:  rr.ErrorCode,
						Evidence:   sanitizeEvidence(rr.Evidence),
						ReceivedAt: now,
					}
					c.Receipt = toDesensitizedReceipt(rc)
					c.CompletedAt = now
					if rr.OK {
						c.Status = v21.OpSucceeded
						c.ErrorCode = ""
						c.ErrorMessage = ""
						c.NextAction = "none"
						s.reflectNodeEffect(st, op, c, now)
					} else {
						c.Status = v21.OpFailed
						c.ErrorCode = rr.ErrorCode
						c.ErrorMessage = "Agent 上报步骤失败，可单独重试"
						c.NextAction = "retry"
					}
					c.UpdatedAt = now
					c.Timeline = append(c.Timeline, StepEvent{
						At:          now,
						Status:      c.Status,
						Step:        c.Step,
						Attempt:     c.Attempt,
						ErrorCode:   c.ErrorCode,
						ExternalRef: c.ExternalRef,
						Message:     "Agent 上报结果",
					})
					updated = true
				}
			}
			if updated {
				op.Revision++
				op.UpdatedAt = now
				recomputeOpStatus(st, op.ID)
				appendEvent(st, s.factoryID, opEventType(op.Status), op.ID, op.Revision, nodeID, "", now, map[string]any{
					"status": op.Status,
					"step":   rr.Step,
					"source": "agent_report",
				})
			}
		}
		return nil
	})
}

// Revoke immediately revokes the identity: state=revoked, cert revoked; every
// subsequent heartbeat/pull/report is rejected (撤销即时拒绝).
func (s *Service) Revoke(nodeID, reason string) error {
	now := s.now()
	return s.store.Update(func(st *state) error {
		b := st.Bindings[nodeID]
		if b == nil {
			return &AgentError{Code: v21.CodeNotFound, Message: "节点未纳管: " + nodeID}
		}
		b.State = v21.TakeoverRevoked
		b.cert.Revoked = true
		b.Health = v21.HealthUnknown
		b.SchedState = v21.SchedDisabled
		b.UpdatedAt = now
		b.Revision++
		b.Audit = append(b.Audit, AuditNote{At: now, Generation: b.Generation, Kind: "revoke", Message: reason})
		appendEvent(st, s.factoryID, v21.EventAgentRevoked, nodeID, b.Revision, "system", reason, now, map[string]any{
			"nodeId":     nodeID,
			"generation": b.Generation,
			"reason":     reason,
		})
		return nil
	})
}

// AgentError is a classified agent-channel error carrying a frozen code.
type AgentError struct {
	Code    string
	Message string
}

func (e *AgentError) Error() string { return e.Message }
