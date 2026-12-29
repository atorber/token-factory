package clusters

import (
	"fmt"
	"sort"

	"token-factory/internal/v21"
)

// DriftDifference records one desired-vs-observed drift on a node.
type DriftDifference struct {
	NodeID   string `json:"nodeId"`
	Kind     string `json:"kind"` // member|device
	Expected string `json:"expected"`
	Observed string `json:"observed"`
}

// Drift is the frozen conflict snapshot: observed drift is SAVED as a difference
// and never overwrites business locks / member records (05 §3 定期漂移检测).
type Drift struct {
	ObservedAt  string            `json:"observedAt"`
	Differences []DriftDifference `json:"differences"`
}

// ImpactPreview is the C-side impact preview for a cluster lifecycle action
// (upgrade/leave/retire/return/cordon): combines real members, placements,
// groups, fleet operations (OperationProbe), D endpoints (EndpointProbe), E
// active locks (LockProbe), and B leases (LeaseProbe). All legacy JSON fields
// (action/affectedNodes/affectedDevices/activePlacements/safe/reasons) remain.
type ImpactPreview struct {
	ClusterID          string           `json:"clusterId,omitempty"`
	TargetNodeID       string           `json:"targetNodeId,omitempty"`
	Action             string           `json:"action"`
	AffectedNodes      []string         `json:"affectedNodes"`
	AffectedDevices    []string         `json:"affectedDevices"`
	AffectedGroups     []string         `json:"affectedGroups,omitempty"`
	AffectedPlacements []string         `json:"affectedPlacements,omitempty"`
	ActivePlacements   int              `json:"activePlacements"`
	ActiveOperations   []OperationRef   `json:"activeOperations,omitempty"`
	AffectedEndpoints  []EndpointImpact `json:"affectedEndpoints,omitempty"`
	ActiveLocks        []LockImpact     `json:"activeLocks,omitempty"`
	AffectedLeases     []LeaseRef       `json:"affectedLeases,omitempty"`
	GapInputTps        int64            `json:"gapInputTps,omitempty"`
	GapOutputTps       int64            `json:"gapOutputTps,omitempty"`
	NonMigratableLocks int              `json:"nonMigratableLocks,omitempty"`
	LocksPreserved     bool             `json:"locksPreserved,omitempty"`
	Risks              []string         `json:"risks,omitempty"`
	RollbackConditions []string         `json:"rollbackConditions,omitempty"`
	Safe               bool             `json:"safe"`
	Blocked            bool             `json:"blocked,omitempty"`
	Reasons            []string         `json:"reasons,omitempty"`
	EvaluatedAt        string           `json:"evaluatedAt,omitempty"`
}

// CordonResult is returned by emergency cordon / uncordon (V21-19). Cordon
// immediately stops new scheduling while PRESERVING every lock and placement,
// surfacing the full risk summary for D/E consumption.
type CordonResult struct {
	ClusterID      string         `json:"clusterId"`
	TargetNodeID   string         `json:"targetNodeId,omitempty"`
	Cordoned       bool           `json:"cordoned"`
	LocksPreserved bool           `json:"locksPreserved"`
	Status         string         `json:"status"`
	Reason         string         `json:"reason,omitempty"`
	Impact         *ImpactPreview `json:"impact"`
}

// PreviewImpact reports what a lifecycle action would affect across the whole
// cluster and whether the C side blocks it (unsafe), without mutating anything.
func (s *Service) PreviewImpact(clusterID, action string) *ImpactPreview {
	return s.PreviewImpactForNode(clusterID, "", action)
}

// PreviewImpactForNode evaluates impact scoped to either the full cluster
// (targetNodeID=="") or a specific node (targetNodeID!="").
func (s *Service) PreviewImpactForNode(clusterID, targetNodeID, action string) *ImpactPreview {
	now := s.now()
	var out *ImpactPreview
	var probeNodes []string
	s.store.View(func(st *state) {
		c := st.Clusters[clusterID]
		out = &ImpactPreview{
			ClusterID:    clusterID,
			TargetNodeID: targetNodeID,
			Action:       action,
			Safe:         true,
			EvaluatedAt:  now,
		}
		if c == nil {
			out.Safe = false
			out.Blocked = true
			out.Reasons = append(out.Reasons, "cluster_not_found")
			return
		}
		devices := map[string]bool{}
		nodeSet := map[string]bool{}
		for _, m := range st.Members {
			if m.ClusterID != clusterID {
				continue
			}
			if targetNodeID != "" && m.NodeID != targetNodeID {
				continue
			}
			nodeSet[m.NodeID] = true
			out.AffectedNodes = append(out.AffectedNodes, m.NodeID)
			for _, d := range m.Cards {
				devices[d] = true
			}
			if action == "upgrade" && (m.State == v21.MemberDraining || m.State == v21.MemberVerify) {
				out.Safe = false
				out.Reasons = append(out.Reasons, "member_draining_or_verify:"+m.NodeID)
			}
			if m.State == v21.MemberVerify {
				out.Risks = append(out.Risks, "member_verify:"+m.NodeID)
			}
			if st.QuarantinedNodes[m.NodeID] != "" {
				out.Safe = false
				out.Reasons = append(out.Reasons, "node_pending_reconcile:"+m.NodeID)
			}
		}
		if targetNodeID != "" && !nodeSet[targetNodeID] {
			out.Safe = false
			out.Reasons = append(out.Reasons, "node_not_in_cluster:"+targetNodeID)
		}
		for d := range devices {
			out.AffectedDevices = append(out.AffectedDevices, d)
		}
		sort.Strings(out.AffectedDevices)
		sort.Strings(out.AffectedNodes)
		probeNodes = append([]string{}, out.AffectedNodes...)

		groupSet := map[string]bool{}
		for _, gd := range st.GroupDevices {
			if gd.State == GDassigned && devices[gd.DeviceID] {
				groupSet[gd.ClusterGroupID] = true
			}
		}
		for gid := range groupSet {
			out.AffectedGroups = append(out.AffectedGroups, gid)
		}
		sort.Strings(out.AffectedGroups)

		for _, p := range st.Placements {
			if p.State == v21.PlacementReleased {
				continue
			}
			if targetNodeID != "" {
				touches := false
				for _, d := range p.DeviceIDs {
					if devices[d] {
						touches = true
						break
					}
				}
				if !touches {
					continue
				}
			} else if p.ClusterGroupID == "" || !groupInCluster(st, p.ClusterGroupID, clusterID) {
				continue
			}
			out.ActivePlacements++
			out.AffectedPlacements = append(out.AffectedPlacements, p.ID)
		}
		sort.Strings(out.AffectedPlacements)

		if (action == "leave" || action == "retire" || action == "return") && out.ActivePlacements > 0 {
			out.Safe = false
			out.Reasons = append(out.Reasons, "active_placements")
		}
		if action == "retire" && len(out.AffectedGroups) > 0 {
			out.Safe = false
			out.Reasons = append(out.Reasons, "active_group_devices")
		}
		if c.Drift != nil {
			out.Risks = append(out.Risks, "cluster_drift_detected")
			if action == "upgrade" {
				out.Safe = false
				out.Reasons = append(out.Reasons, "cluster_drift_frozen")
			}
		}
		if c.EmergencyCordoned {
			out.Risks = append(out.Risks, "cluster_emergency_cordoned")
		}
		if action == "cordon" {
			out.LocksPreserved = true
		}
	})

	// External read-only cross-module probes run OUTSIDE the write lock.
	if s.opsProbe != nil && len(probeNodes) > 0 {
		ops := s.opsProbe.ActiveOperationsForNodes(probeNodes)
		if len(ops) > 0 {
			out.ActiveOperations = ops
			for _, op := range ops {
				if op.Status == v21.OpRunning || op.Status == v21.OpReconcile || op.Status == v21.OpQueued {
					if action == "upgrade" || action == "leave" || action == "retire" || action == "return" {
						out.Safe = false
						out.Reasons = append(out.Reasons, "active_operation:"+op.ID+":"+op.Status)
					}
				}
			}
		}
	}

	var epIDs []string
	if s.endpoints != nil {
		eps := s.endpoints.AffectedEndpoints(clusterID, probeNodes)
		if len(eps) > 0 {
			out.AffectedEndpoints = eps
			for _, ep := range eps {
				epIDs = append(epIDs, ep.EndpointID)
				if ep.Status == v21.BindingAvailable || ep.Status == v21.BindingPending {
					out.Risks = append(out.Risks, "endpoint_serving:"+ep.EndpointID)
					if action == "leave" || action == "retire" || action == "return" {
						out.Safe = false
						out.Reasons = append(out.Reasons, "active_endpoint:"+ep.EndpointID)
					}
				}
			}
		}
	}

	if s.locks != nil {
		locks := s.locks.ActiveLocks(clusterID, epIDs, probeNodes)
		if len(locks) > 0 {
			out.ActiveLocks = locks
			out.LocksPreserved = true
			for _, lk := range locks {
				out.GapInputTps += lk.InputTps
				out.GapOutputTps += lk.OutputTps
				if !lk.Migratable {
					out.NonMigratableLocks++
					out.Risks = append(out.Risks, "non_migratable_lock:"+lk.LockID)
				} else {
					out.Risks = append(out.Risks, "migratable_lock:"+lk.LockID)
				}
			}
			if action == "leave" || action == "retire" || action == "return" || action == "upgrade" {
				out.Safe = false
				out.Reasons = append(out.Reasons, fmt.Sprintf("active_locks:%d", len(locks)))
			}
		}
	}

	if s.leases != nil && len(probeNodes) > 0 {
		out.AffectedLeases = s.leases.NodeLeases(probeNodes)
	}

	// Build explicit rollback conditions so D/E/UI know how to recover safely.
	out.RollbackConditions = rollbackConditions(out)
	out.Blocked = !out.Safe
	return out
}

func rollbackConditions(p *ImpactPreview) []string {
	var conds []string
	if len(p.ActiveOperations) > 0 {
		conds = append(conds, "等待或核对完成所有在途运维任务")
	}
	if len(p.AffectedEndpoints) > 0 {
		conds = append(conds, "先摘流受影响端点并确认切换流量至健康替代端点")
	}
	if len(p.ActiveLocks) > 0 {
		conds = append(conds, "迁移可迁移保障至兼容健康集群；不可迁移合同须保留保障并记录风险")
	}
	if p.ActivePlacements > 0 {
		conds = append(conds, "先排空并经外部核实释放全部活跃 Placement")
	}
	if len(p.AffectedGroups) > 0 && p.Action == "retire" {
		conds = append(conds, "清空资源组已分配卡后再注销集群")
	}
	if p.Action == "cordon" {
		conds = append(conds, "复检节点健康、成员身份与设备清单一致后解除封锁")
	}
	if len(conds) == 0 {
		conds = append(conds, "满足前置检查，可执行并在失败时按原版本与检查点回退")
	}
	return conds
}

// EmergencyCordon immediately cordons a cluster (or single node) to block new
// scheduling while PRESERVING every active lock, group assignment, and placement.
// It returns the full impact/risk summary for D/E consumption (V21-19).
func (s *Service) EmergencyCordon(clusterID, targetNodeID, reason string) (*CordonResult, error) {
	impact := s.PreviewImpactForNode(clusterID, targetNodeID, "cordon")
	if reason == "" {
		reason = "emergency_cordon"
	}
	now := s.now()
	var status string
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		if targetNodeID != "" {
			mid := st.MemberByNode[targetNodeID]
			if mid == "" || st.Members[mid] == nil || st.Members[mid].ClusterID != clusterID {
				return &ClusterError{Code: v21.CodeNotFound, Message: "节点不在该集群: " + targetNodeID}
			}
			st.Members[mid].Cordoned = true
			st.Members[mid].UpdatedAt = now
		} else {
			c.EmergencyCordoned = true
			c.CordonReason = reason
			c.CordonedAt = now
			c.Status = v21.ClusterDraining
			c.Faults = appendUnique(c.Faults, "emergency_cordon")
			for _, m := range st.Members {
				if m.ClusterID == clusterID {
					m.Cordoned = true
					m.UpdatedAt = now
				}
			}
		}
		impact.LocksPreserved = true
		impact.Risks = appendUnique(impact.Risks, "emergency_cordon_active")
		c.LastImpact = impact
		c.UpdatedAt = now
		status = c.Status
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &CordonResult{
		ClusterID:      clusterID,
		TargetNodeID:   targetNodeID,
		Cordoned:       true,
		LocksPreserved: true,
		Status:         status,
		Reason:         reason,
		Impact:         impact,
	}, nil
}

// Uncordon clears emergency cordon after verification (does not touch locks).
func (s *Service) Uncordon(clusterID, targetNodeID string) (*CordonResult, error) {
	now := s.now()
	var status string
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		if targetNodeID != "" {
			mid := st.MemberByNode[targetNodeID]
			if mid == "" || st.Members[mid] == nil || st.Members[mid].ClusterID != clusterID {
				return &ClusterError{Code: v21.CodeNotFound, Message: "节点不在该集群: " + targetNodeID}
			}
			st.Members[mid].Cordoned = false
			st.Members[mid].UpdatedAt = now
		} else {
			c.EmergencyCordoned = false
			c.CordonReason = ""
			c.CordonedAt = ""
			c.Faults = removeString(c.Faults, "emergency_cordon")
			for _, m := range st.Members {
				if m.ClusterID == clusterID {
					m.Cordoned = false
					m.UpdatedAt = now
				}
			}
			s.applyGates(st, c)
		}
		c.UpdatedAt = now
		status = c.Status
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &CordonResult{
		ClusterID:      clusterID,
		TargetNodeID:   targetNodeID,
		Cordoned:       false,
		LocksPreserved: true,
		Status:         status,
		Impact:         s.PreviewImpactForNode(clusterID, targetNodeID, "uncordon"),
	}, nil
}

func groupInCluster(st *state, groupID, clusterID string) bool {
	if g := st.Groups[groupID]; g != nil {
		return g.ClusterID == clusterID
	}
	return false
}

// DetectDrift compares the desired member/device set with observed reality. On
// drift it FREEZES the conflict object (saves the difference, marks the cluster
// degraded) and does NOT overwrite member/placement/group records — the whole
// external state is never copied over contract locks (05 §3).
func (s *Service) DetectDrift(clusterID string, observed map[string][]string) (bool, error) {
	var drifted bool
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		var diffs []DriftDifference
		// Observed nodes not in desired members.
		for nid, obsDevs := range observed {
			mid := st.MemberByNode[nid]
			if mid == "" || st.Members[mid].ClusterID != clusterID {
				diffs = append(diffs, DriftDifference{NodeID: nid, Kind: "member", Expected: "member", Observed: "adrift"})
				continue
			}
			m := st.Members[mid]
			want := append([]string{}, m.Cards...)
			sort.Strings(want)
			got := append([]string{}, obsDevs...)
			sort.Strings(got)
			if !equalStrings(want, got) {
				diffs = append(diffs, DriftDifference{NodeID: nid, Kind: "device", Expected: joinComma(want), Observed: joinComma(got)})
			}
		}
		// Desired members not observed (missing from reality).
		for _, m := range st.Members {
			if m.ClusterID == clusterID {
				if _, ok := observed[m.NodeID]; !ok {
					diffs = append(diffs, DriftDifference{NodeID: m.NodeID, Kind: "member", Expected: "joined", Observed: "absent"})
				}
			}
		}
		if len(diffs) > 0 {
			drifted = true
			c.Drift = &Drift{ObservedAt: s.now(), Differences: diffs}
			c.Status = v21.ClusterDegraded
			c.Faults = appendUnique(c.Faults, "drift")
		} else if c.Drift != nil && c.Status == v21.ClusterDegraded {
			// Drift resolved: clear the frozen conflict (member/lock records intact).
			c.Drift = nil
			c.Faults = removeString(c.Faults, "drift")
			s.applyGates(st, c)
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	return drifted, nil
}

func appendUnique(xs []string, item string) []string {
	for _, x := range xs {
		if x == item {
			return xs
		}
	}
	return append(xs, item)
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func joinComma(xs []string) string {
	out := ""
	for i, x := range xs {
		if i > 0 {
			out += ","
		}
		out += x
	}
	return out
}
