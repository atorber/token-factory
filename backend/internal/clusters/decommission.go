package clusters

import (
	"encoding/json"
	"fmt"
	"sync"

	"token-factory/internal/v21"
)

// DecommissionSteps is the frozen 6-step return / leave pipeline (V21-20):
// 摘流 → 排空 → 释放卡 → 退群 → 注销 Agent → 交还.
var DecommissionSteps = []string{
	"withdraw_traffic",
	"drain_node",
	"release_cards",
	"leave_cluster",
	"revoke_agent",
	"handover_lease",
}

// Decommission status values.
const (
	DecommQueued    = "queued"
	DecommRunning   = "running"
	DecommReconcile = "reconcile" // 回执超时或无证据 → 待核对，节点不可复用
	DecommFailed    = "failed"
	DecommReturned  = "returned" // 收到唯一有效交还回执，已通知 B/E 账期联动

	// codeDuplicate matches A-CONTRACTS §2.4 "DUPLICATE" (not exported on v21).
	codeDuplicate = "DUPLICATE"
)

// DecommStepRecord tracks one pipeline step with its stable external key.
type DecommStepRecord struct {
	Step        string `json:"step"`
	StepKey     string `json:"stepKey"`
	Status      string `json:"status"` // pending|running|succeeded|reconcile|failed
	Attempt     int    `json:"attempt"`
	ErrorCode   string `json:"errorCode,omitempty"`
	Message     string `json:"message,omitempty"`
	Evidence    string `json:"evidence,omitempty"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
	CompletedAt string `json:"completedAt,omitempty"`
}

// ReceiptRecord records a confirmed return receipt for once-only deduplication.
type ReceiptRecord struct {
	ReceiptID       string `json:"receiptId"`
	DecommissionID  string `json:"decommissionId"`
	NodeID          string `json:"nodeId"`
	EffectiveAt     string `json:"effectiveAt"`
	BillingCutoffAt string `json:"billingCutoffAt"`
	AppliedAt       string `json:"appliedAt"`
	Evidence        string `json:"evidence,omitempty"`
}

// IdempRecord persists an HTTP write command's idempotent response inside the
// clusters opaque blob.
type IdempRecord struct {
	Digest    string          `json:"digest"`
	Status    int             `json:"status"`
	Body      json.RawMessage `json:"body"`
	CreatedAt string          `json:"createdAt"`
}

// Decommission is the persisted V21-20 return / leave aggregate for a node.
type Decommission struct {
	ID              string             `json:"id"`
	ClusterID       string             `json:"clusterId"`
	NodeID          string             `json:"nodeId"`
	Generation      int                `json:"generation"`
	Status          string             `json:"status"` // queued|running|reconcile|failed|returned
	CurrentStep     string             `json:"currentStep,omitempty"`
	Reason          string             `json:"reason,omitempty"`
	LeaseRefs       []LeaseRef         `json:"leaseRefs,omitempty"`
	Steps           []DecommStepRecord `json:"steps"`
	ReceiptID       string             `json:"receiptId,omitempty"`
	EffectiveAt     string             `json:"effectiveAt,omitempty"`
	BillingCutoffAt string             `json:"billingCutoffAt,omitempty"`
	NextAction      string             `json:"nextAction,omitempty"`
	ErrorCode       string             `json:"errorCode,omitempty"`
	ErrorMessage    string             `json:"errorMessage,omitempty"`
	BillingHandoff  *BillingHandoff    `json:"billingHandoff,omitempty"`
	Impact          *ImpactPreview     `json:"impact,omitempty"`
	CreatedAt       string             `json:"createdAt"`
	UpdatedAt       string             `json:"updatedAt"`
}

// StartDecommissionReq starts a node return/leave workflow.
type StartDecommissionReq struct {
	ClusterID string `json:"clusterId"`
	NodeID    string `json:"nodeId"`
	Reason    string `json:"reason,omitempty"`
	// ForceBypassPlacements is forbidden in normal ops; kept explicit=false.
	Force bool `json:"force,omitempty"`
}

// SubmitReceiptReq submits a base-platform return receipt (delayed or retry delivery).
type SubmitReceiptReq struct {
	DecommissionID  string `json:"decommissionId"`
	ReceiptID       string `json:"receiptId"`
	EffectiveAt     string `json:"effectiveAt,omitempty"`
	BillingCutoffAt string `json:"billingCutoffAt,omitempty"`
	Evidence        string `json:"evidence,omitempty"`
}

// ReceiptResult reports whether a receipt took effect or was rejected as duplicate.
type ReceiptResult struct {
	Decommission *Decommission   `json:"decommission"`
	Applied      bool            `json:"applied"`
	Duplicate    bool            `json:"duplicate"`
	Handoff      *BillingHandoff `json:"billingHandoff,omitempty"`
}

func decommStepKey(decommID, nodeID, step string, gen int) string {
	return fmt.Sprintf("%s|%s|%s|g%d", decommID, nodeID, step, gen)
}

// StartDecommission executes the 6-step pipeline (摘流→排空→释放卡→退群→注销 Agent→交还).
// External adapter calls execute outside the write lock. If the handover receipt
// times out / is missing, the workflow enters reconcile and the node stays
// quarantined (unreusable) until a valid receipt arrives via SubmitReturnReceipt.
func (s *Service) StartDecommission(req StartDecommissionReq) (*Decommission, error) {
	if req.ClusterID == "" || req.NodeID == "" {
		return nil, &ClusterError{Code: v21.CodeInvalidArgument, Message: "clusterId 与 nodeId 必填"}
	}
	impact := s.PreviewImpactForNode(req.ClusterID, req.NodeID, "return")
	// Active placements / non-released locks block starting decommission unless
	// already cleaned (V21-19 / V21-20 safety gate).
	if !req.Force {
		if impact.ActivePlacements > 0 {
			return nil, &ClusterError{Code: v21.CodeDeviceInUse, Message: "节点仍有活跃 Placement，禁止直接退租/退群"}
		}
		if len(impact.ActiveLocks) > 0 {
			return nil, &ClusterError{Code: v21.CodeCapacityConflict, Message: "节点关联有效保障锁定，须先迁移或处理风险"}
		}
	}

	now := s.now()
	var leaseRefs []LeaseRef
	if s.leases != nil {
		leaseRefs = s.leases.NodeLeases([]string{req.NodeID})
	}
	var decID string
	var gen int
	var clusterUID string
	var nodeCards []string

	err := s.store.Update(func(st *state) error {
		c := st.Clusters[req.ClusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + req.ClusterID}
		}
		mid := st.MemberByNode[req.NodeID]
		if mid == "" || st.Members[mid] == nil || st.Members[mid].ClusterID != req.ClusterID {
			return &ClusterError{Code: v21.CodeNotFound, Message: "节点不在该集群: " + req.NodeID}
		}
		if existing := st.QuarantinedNodes[req.NodeID]; existing != "" {
			return &ClusterError{Code: v21.CodeDeviceInUse, Message: "节点正在退租/待核对中，禁止重复发起或复用: " + existing}
		}
		m := st.Members[mid]
		gen = c.ObservedGeneration
		clusterUID = c.ClusterUID
		nodeCards = append([]string{}, m.Cards...)
		decID = idAlloc(st, "dec")
		steps := make([]DecommStepRecord, len(DecommissionSteps))
		for i, stp := range DecommissionSteps {
			steps[i] = DecommStepRecord{
				Step:    stp,
				StepKey: decommStepKey(decID, req.NodeID, stp, gen),
				Status:  "pending",
			}
		}
		d := &Decommission{
			ID:          decID,
			ClusterID:   req.ClusterID,
			NodeID:      req.NodeID,
			Generation:  gen,
			Status:      DecommRunning,
			CurrentStep: DecommissionSteps[0],
			Reason:      req.Reason,
			LeaseRefs:   leaseRefs,
			Steps:       steps,
			NextAction:  "wait",
			Impact:      impact,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		st.Decommissions[decID] = d
		st.DecommOrder = append(st.DecommOrder, decID)
		// Immediately quarantine node so no cluster/group/placement can reuse it.
		st.QuarantinedNodes[req.NodeID] = decID
		m.Cordoned = true
		m.State = v21.MemberDraining
		m.UpdatedAt = now
		return nil
	})
	if err != nil {
		return nil, err
	}

	return s.driveDecommission(decID, clusterUID, nodeCards)
}

// driveDecommission advances pending steps in order, stopping cleanly into
// reconcile whenever an external step fails, times out, or lacks a receipt.
func (s *Service) driveDecommission(decID, clusterUID string, nodeCards []string) (*Decommission, error) {
	dec := s.GetDecommission(decID)
	if dec == nil {
		return nil, &ClusterError{Code: v21.CodeNotFound, Message: "退租流程不存在: " + decID}
	}
	if dec.Status == DecommReturned {
		return dec, nil
	}

	for i := range dec.Steps {
		stp := dec.Steps[i]
		if stp.Status == "succeeded" {
			continue
		}
		now := s.now()
		s.markDecommStep(decID, i, "running", "", "", "", now)

		switch stp.Step {
		case "withdraw_traffic":
			if s.endpoints != nil {
				if err := s.endpoints.WithdrawTraffic(dec.ClusterID, dec.NodeID, stp.StepKey); err != nil {
					s.markDecommReconcile(decID, i, v21.CodeAdapterUnavailable, "摘流未确认，转待核对且节点不可复用: "+err.Error(), now)
					return s.GetDecommission(decID), nil
				}
			}
			s.markDecommStep(decID, i, "succeeded", "", "已摘流（无新增流量）", "withdraw-ok:"+stp.StepKey, now)

		case "drain_node":
			if s.adapter != nil {
				if err := s.adapter.Drain(clusterUID, dec.NodeID); err != nil {
					s.markDecommReconcile(decID, i, v21.CodeAdapterUnavailable, "排空超时或未确认，转待核对且节点不可复用: "+err.Error(), now)
					return s.GetDecommission(decID), nil
				}
			}
			s.markDecommStep(decID, i, "succeeded", "", "节点已排空", "drain-ok:"+stp.StepKey, now)

		case "release_cards":
			// Release group-device assignments on this node ONLY when no active placement holds them.
			var blocked bool
			err := s.store.Update(func(st *state) error {
				cardSet := map[string]bool{}
				for _, d := range nodeCards {
					cardSet[d] = true
				}
				for _, p := range st.Placements {
					if p.State == v21.PlacementReleased {
						continue
					}
					for _, d := range p.DeviceIDs {
						if cardSet[d] {
							blocked = true
							return nil
						}
					}
				}
				for did, gd := range st.GroupDevices {
					if cardSet[did] && gd.State == GDassigned {
						gd.State = GDreleased
						gd.To = now
						gd.UpdatedAt = now
						delete(st.GroupDevices, did)
					}
				}
				return nil
			})
			if err != nil {
				s.markDecommReconcile(decID, i, v21.CodeUnavailable, err.Error(), now)
				return s.GetDecommission(decID), nil
			}
			if blocked {
				s.markDecommReconcile(decID, i, v21.CodeDeviceInUse, "仍有未核实释放的 Placement，禁止释放卡或复用节点", now)
				return s.GetDecommission(decID), nil
			}
			s.markDecommStep(decID, i, "succeeded", "", "已释放节点设备组占用", "cards-released:"+stp.StepKey, now)

		case "leave_cluster":
			_ = s.store.Update(func(st *state) error {
				if mid := st.MemberByNode[dec.NodeID]; mid != "" && st.Members[mid] != nil {
					st.Members[mid].State = v21.MemberLeaving
					st.Members[mid].UpdatedAt = now
				}
				return nil
			})
			if s.adapter != nil {
				if err := s.adapter.Leave(clusterUID, dec.NodeID); err != nil {
					_ = s.store.Update(func(st *state) error {
						if mid := st.MemberByNode[dec.NodeID]; mid != "" && st.Members[mid] != nil {
							st.Members[mid].State = v21.MemberVerify
							st.Members[mid].UpdatedAt = now
						}
						return nil
					})
					s.markDecommReconcile(decID, i, v21.CodeAdapterUnavailable, "退群超时或未确认，转待核对且保持排他: "+err.Error(), now)
					return s.GetDecommission(decID), nil
				}
			}
			_ = s.store.Update(func(st *state) error {
				c := st.Clusters[dec.ClusterID]
				if mid := st.MemberByNode[dec.NodeID]; mid != "" {
					if st.Members[mid] != nil {
						st.Members[mid].State = v21.MemberNotJoined
						st.Members[mid].To = now
						st.Members[mid].UpdatedAt = now
					}
					delete(st.MemberByNode, dec.NodeID)
				}
				if c != nil {
					c.NodeRefs = removeString(c.NodeRefs, dec.NodeID)
					s.applyGates(st, c)
				}
				// Note: QuarantinedNodes[dec.NodeID] REMAINS SET until handover receipt confirms!
				return nil
			})
			s.markDecommStep(decID, i, "succeeded", "", "已退群（交还回执前仍隔离不可复用）", "leave-ok:"+stp.StepKey, now)

		case "revoke_agent":
			if s.revoker != nil {
				if err := s.revoker.RevokeAgent(dec.NodeID, "decommission:"+decID); err != nil {
					s.markDecommReconcile(decID, i, v21.CodeAdapterUnavailable, "注销 Agent 未确认，转待核对且不可复用: "+err.Error(), now)
					return s.GetDecommission(decID), nil
				}
			}
			s.markDecommStep(decID, i, "succeeded", "", "已注销 Agent", "agent-revoked:"+stp.StepKey, now)

		case "handover_lease":
			if s.handover == nil {
				// No automated handover adapter: wait for explicit base-platform receipt.
				s.markDecommReconcile(decID, i, "", "等待底座交还回执，待核对期间节点不可复用", now)
				return s.GetDecommission(decID), nil
			}
			// Check existing receipt first (idempotent crash safety).
			if rc, ok := s.handover.QueryHandoverReceipt(stp.StepKey, dec.NodeID); ok && rc.ReceiptID != "" {
				res, err := s.SubmitReturnReceipt(SubmitReceiptReq{
					DecommissionID:  decID,
					ReceiptID:       rc.ReceiptID,
					EffectiveAt:     rc.EffectiveAt,
					BillingCutoffAt: rc.BillingCutoffAt,
					Evidence:        rc.Evidence,
				})
				if err != nil {
					return s.GetDecommission(decID), err
				}
				return res.Decommission, nil
			}
			var leaseIDs []string
			for _, l := range dec.LeaseRefs {
				leaseIDs = append(leaseIDs, l.LeaseID)
			}
			rc, confirmed, err := s.handover.RequestHandover(stp.StepKey, dec.NodeID, leaseIDs)
			if err != nil || !confirmed || rc.ReceiptID == "" {
				msg := "底座交还回执超时或缺失，转待核对且节点不可复用"
				code := v21.CodeAdapterUnavailable
				if err == nil {
					code = ""
				} else {
					msg += ": " + err.Error()
				}
				s.markDecommReconcile(decID, i, code, msg, now)
				return s.GetDecommission(decID), nil
			}
			res, err := s.SubmitReturnReceipt(SubmitReceiptReq{
				DecommissionID:  decID,
				ReceiptID:       rc.ReceiptID,
				EffectiveAt:     rc.EffectiveAt,
				BillingCutoffAt: rc.BillingCutoffAt,
				Evidence:        rc.Evidence,
			})
			if err != nil {
				return s.GetDecommission(decID), err
			}
			return res.Decommission, nil
		}
	}
	return s.GetDecommission(decID), nil
}

// ReconcileDecommission queries surviving handover receipts and resumes any
// pending/failed steps without re-running already-succeeded steps (V21-20).
func (s *Service) ReconcileDecommission(decID string) (*Decommission, error) {
	var clusterUID string
	var nodeCards []string
	var found bool
	s.store.View(func(st *state) {
		d := st.Decommissions[decID]
		if d == nil {
			return
		}
		found = true
		if c := st.Clusters[d.ClusterID]; c != nil {
			clusterUID = c.ClusterUID
		}
		if inv := st.Nodes[d.NodeID]; inv != nil {
			nodeCards = append([]string{}, inv.Devices...)
		}
		if mid := st.MemberByNode[d.NodeID]; mid != "" && st.Members[mid] != nil && len(nodeCards) == 0 {
			nodeCards = append([]string{}, st.Members[mid].Cards...)
		}
	})
	if !found {
		return nil, &ClusterError{Code: v21.CodeNotFound, Message: "退租流程不存在: " + decID}
	}
	return s.driveDecommission(decID, clusterUID, nodeCards)
}

// SubmitReturnReceipt applies a base-platform release receipt EXACTLY ONCE.
// Duplicate receipts (same receiptId, or a workflow already in returned state)
// are rejected with CodeDuplicate and NEVER emit a second billing handoff event
// or overwrite the original cutoff timestamp (V21-20).
func (s *Service) SubmitReturnReceipt(req SubmitReceiptReq) (*ReceiptResult, error) {
	if req.DecommissionID == "" || req.ReceiptID == "" {
		return nil, &ClusterError{Code: v21.CodeInvalidArgument, Message: "decommissionId 与 receiptId 必填"}
	}
	now := s.now()
	var handoff *BillingHandoff
	var dup bool
	var out *Decommission

	err := s.store.Update(func(st *state) error {
		d := st.Decommissions[req.DecommissionID]
		if d == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "退租流程不存在: " + req.DecommissionID}
		}
		// Once-only dedup: by global receiptID OR already-returned workflow.
		if _, seen := st.AppliedReceipts[req.ReceiptID]; seen || d.Status == DecommReturned {
			dup = true
			out = cloneDecomm(d)
			return nil
		}
		effAt := req.EffectiveAt
		if effAt == "" {
			effAt = now
		}
		cutoff := req.BillingCutoffAt
		if cutoff == "" {
			cutoff = effAt
		}
		d.ReceiptID = req.ReceiptID
		d.EffectiveAt = effAt
		d.BillingCutoffAt = cutoff
		d.Status = DecommReturned
		d.CurrentStep = "handover_lease"
		d.NextAction = "none"
		d.ErrorCode = ""
		d.ErrorMessage = ""
		d.UpdatedAt = now
		for i := range d.Steps {
			if d.Steps[i].Step == "handover_lease" {
				d.Steps[i].Status = "succeeded"
				d.Steps[i].ErrorCode = ""
				d.Steps[i].Message = "底座交还回执已确认（仅生效一次）"
				d.Steps[i].Evidence = req.ReceiptID
				d.Steps[i].UpdatedAt = now
				d.Steps[i].CompletedAt = now
			}
		}
		st.AppliedReceipts[req.ReceiptID] = ReceiptRecord{
			ReceiptID:       req.ReceiptID,
			DecommissionID:  d.ID,
			NodeID:          d.NodeID,
			EffectiveAt:     effAt,
			BillingCutoffAt: cutoff,
			AppliedAt:       now,
			Evidence:        req.Evidence,
		}
		// Release quarantine ONLY after confirmed return receipt!
		if st.QuarantinedNodes[d.NodeID] == d.ID {
			delete(st.QuarantinedNodes, d.NodeID)
		}
		h := BillingHandoff{
			DecommissionID:  d.ID,
			ClusterID:       d.ClusterID,
			NodeID:          d.NodeID,
			LeaseRefs:       append([]LeaseRef{}, d.LeaseRefs...),
			ReceiptID:       req.ReceiptID,
			EffectiveAt:     effAt,
			BillingCutoffAt: cutoff,
			Status:          "confirmed",
			EmittedAt:       now,
			EventKey:        "billing-return|" + d.ID + "|" + req.ReceiptID,
		}
		d.BillingHandoff = &h
		st.BillingEvents = append(st.BillingEvents, h)
		handoff = &h
		out = cloneDecomm(d)
		return nil
	})
	if err != nil {
		return nil, err
	}
	if dup {
		return &ReceiptResult{
			Decommission: out,
			Applied:      false,
			Duplicate:    true,
			Handoff:      out.BillingHandoff,
		}, &ClusterError{Code: codeDuplicate, Message: "交还回执已生效，重复回执仅记录拒绝（回执只生效一次）"}
	}
	// Fire B/E billing handoff hook once OUTSIDE the write lock.
	if s.billing != nil && handoff != nil {
		_ = s.billing.OnLeaseReturned(*handoff)
	}
	return &ReceiptResult{
		Decommission: out,
		Applied:      true,
		Duplicate:    false,
		Handoff:      handoff,
	}, nil
}

// GetDecommission returns a copy of a decommission workflow.
func (s *Service) GetDecommission(decID string) *Decommission {
	var out *Decommission
	s.store.View(func(st *state) {
		if d := st.Decommissions[decID]; d != nil {
			out = cloneDecomm(d)
		}
	})
	return out
}

// ListDecommissions returns workflows (filtered by clusterID when non-empty), newest first.
func (s *Service) ListDecommissions(clusterID string) []*Decommission {
	var out []*Decommission
	s.store.View(func(st *state) {
		for i := len(st.DecommOrder) - 1; i >= 0; i-- {
			d := st.Decommissions[st.DecommOrder[i]]
			if d == nil {
				continue
			}
			if clusterID != "" && d.ClusterID != clusterID {
				continue
			}
			out = append(out, cloneDecomm(d))
		}
	})
	if out == nil {
		out = []*Decommission{}
	}
	return out
}

// BillingHandoffs exposes immutable confirmed C → B/E billing/cost handoff records.
func (s *Service) BillingHandoffs(clusterID string) []BillingHandoff {
	var out []BillingHandoff
	s.store.View(func(st *state) {
		for _, h := range st.BillingEvents {
			if clusterID == "" || h.ClusterID == clusterID {
				out = append(out, h)
			}
		}
	})
	if out == nil {
		out = []BillingHandoff{}
	}
	return out
}

// NodeQuarantined reports whether a node is quarantined awaiting return/reconcile.
func (s *Service) NodeQuarantined(nodeID string) bool {
	var q bool
	s.store.View(func(st *state) {
		q = st.QuarantinedNodes[nodeID] != ""
	})
	return q
}

func (s *Service) markDecommStep(decID string, idx int, status, errCode, msg, evidence, now string) {
	_ = s.store.Update(func(st *state) error {
		d := st.Decommissions[decID]
		if d == nil || idx < 0 || idx >= len(d.Steps) {
			return nil
		}
		stp := &d.Steps[idx]
		if status == "running" {
			stp.Attempt++
		}
		stp.Status = status
		stp.ErrorCode = errCode
		stp.Message = msg
		if evidence != "" {
			stp.Evidence = evidence
		}
		stp.UpdatedAt = now
		if status == "succeeded" {
			stp.CompletedAt = now
		}
		d.CurrentStep = stp.Step
		d.UpdatedAt = now
		return nil
	})
}

func (s *Service) markDecommReconcile(decID string, idx int, errCode, msg, now string) {
	_ = s.store.Update(func(st *state) error {
		d := st.Decommissions[decID]
		if d == nil || idx < 0 || idx >= len(d.Steps) {
			return nil
		}
		stp := &d.Steps[idx]
		stp.Status = "reconcile"
		stp.ErrorCode = errCode
		stp.Message = msg
		stp.UpdatedAt = now
		d.Status = DecommReconcile
		d.CurrentStep = stp.Step
		d.ErrorCode = errCode
		d.ErrorMessage = msg
		d.NextAction = "reconcile"
		d.UpdatedAt = now
		return nil
	})
}

func cloneDecomm(d *Decommission) *Decommission {
	cp := *d
	cp.Steps = append([]DecommStepRecord{}, d.Steps...)
	if d.LeaseRefs != nil {
		cp.LeaseRefs = append([]LeaseRef{}, d.LeaseRefs...)
	}
	if d.BillingHandoff != nil {
		h := *d.BillingHandoff
		if h.LeaseRefs != nil {
			h.LeaseRefs = append([]LeaseRef{}, h.LeaseRefs...)
		}
		cp.BillingHandoff = &h
	}
	if d.Impact != nil {
		im := *d.Impact
		cp.Impact = &im
	}
	return &cp
}

// MockHandover is a fault-injectable base-platform handover adapter for V21-20.
type MockHandover struct {
	mu       sync.Mutex
	receipts map[string]HandoverReceipt
	// Faults
	Timeout bool // return no receipt (pending reconcile)
	Calls   map[string]int
}

func NewMockHandover() *MockHandover {
	return &MockHandover{
		receipts: map[string]HandoverReceipt{},
		Calls:    map[string]int{},
	}
}

func (m *MockHandover) RequestHandover(stepKey, nodeID string, _ []string) (HandoverReceipt, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.Calls[stepKey]++
	if m.Timeout {
		return HandoverReceipt{}, false, nil
	}
	if rc, ok := m.receipts[stepKey]; ok {
		return rc, true, nil
	}
	rc := HandoverReceipt{
		ReceiptID:       "rcpt-" + nodeID + "-" + stepKey,
		NodeID:          nodeID,
		EffectiveAt:     nowRFC(),
		BillingCutoffAt: nowRFC(),
		Evidence:        "base-platform-ack-" + nodeID,
	}
	m.receipts[stepKey] = rc
	return rc, true, nil
}

func (m *MockHandover) QueryHandoverReceipt(stepKey, _ string) (HandoverReceipt, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rc, ok := m.receipts[stepKey]
	return rc, ok
}

// InjectReceipt injects a late-arriving handover receipt after timeout.
func (m *MockHandover) InjectReceipt(stepKey string, rc HandoverReceipt) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.receipts[stepKey] = rc
}
