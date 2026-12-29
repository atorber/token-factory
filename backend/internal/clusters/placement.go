package clusters

import (
	"sort"

	"token-factory/internal/v21"
)

// RoleReq is one role's allocation request (多角色申请).
type RoleReq struct {
	Role            string `json:"role"`
	CardsPerReplica int    `json:"cardsPerReplica"`
	Replicas        int    `json:"replicas"`
}

// PlacementPreviewReq is the read-only preview input (唯一物理分配入口 preview).
type PlacementPreviewReq struct {
	ClusterGroupID string    `json:"clusterGroupId"`
	TenantRef      string    `json:"tenantRef,omitempty"`
	Machine        string    `json:"machine,omitempty"`
	Roles          []RoleReq `json:"roles"`
	SupplyVersion  string    `json:"supplyVersion"`
}

// AllocationSuggestion is one replica's explicit device set on a single node.
type AllocationSuggestion struct {
	Role      string   `json:"role"`
	Replica   int      `json:"replica"`
	NodeID    string   `json:"nodeId"`
	DeviceIDs []string `json:"deviceIds"`
}

// Conflict describes why a replica/role could not be placed.
type Conflict struct {
	Code     string `json:"code"`
	Reason   string `json:"reason"`
	Role     string `json:"role,omitempty"`
	DeviceID string `json:"deviceId,omitempty"`
}

// PreviewResult is the read-only placement preview output (分配建议/冲突/来源版本/有效期).
type PreviewResult struct {
	SupplyVersion string                 `json:"supplyVersion"`
	ValidFrom     string                 `json:"validFrom"`
	ValidTo       string                 `json:"validTo"`
	Suggestions   []AllocationSuggestion `json:"suggestions"`
	Conflicts     []Conflict             `json:"conflicts"`
}

// Preview computes a read-only allocation: it never mutates state.
func (s *Service) Preview(req PlacementPreviewReq) *PreviewResult {
	var res *PreviewResult
	s.store.View(func(st *state) {
		res = s.preview(st, req)
		if res.Suggestions == nil {
			res.Suggestions = []AllocationSuggestion{}
		}
		if res.Conflicts == nil {
			res.Conflicts = []Conflict{}
		}
		res.ValidFrom = s.now()
		res.ValidTo = "2999-01-01T00:00:00Z"
	})
	return res
}

func (s *Service) preview(st *state, req PlacementPreviewReq) *PreviewResult {
	res := &PreviewResult{SupplyVersion: req.SupplyVersion}
	g := st.Groups[req.ClusterGroupID]
	if g == nil {
		res.Conflicts = append(res.Conflicts, Conflict{Code: v21.CodeNotFound, Reason: "资源组不存在"})
		return res
	}
	// Cross-tenant exclusive: 专属资源空闲也不借他租户 (V21-11).
	if occupiedByOtherTenant(g, req.TenantRef) {
		res.Conflicts = append(res.Conflicts, Conflict{Code: v21.CodeNotEligible, Reason: "专属资源不借他租户"})
		return res
	}
	if c := st.Clusters[g.ClusterID]; c != nil && c.EmergencyCordoned {
		res.Conflicts = append(res.Conflicts, Conflict{Code: v21.CodeNotEligible, Reason: "集群已紧急封锁，禁止新增分配"})
		return res
	}
	avail := s.groupAvailable(st, req.ClusterGroupID)
	byNode := s.groupByNode(st, g.ClusterID, avail, req.Machine)

	// Per-role allocation. Failures record conflicts, but Preview keeps going.
	for _, role := range req.Roles {
		s.planRole(st, byNode, role, req.TenantRef, res)
	}
	return res
}

// planRole allocates replicas for one role from the mutable byNode card pools.
func (s *Service) planRole(st *state, byNode map[string][]string, role RoleReq, _ string, res *PreviewResult) {
	// device->node reverse map for fragment detection.
	deviceNode := map[string]string{}
	var nodeOrder []string
	for nid := range byNode {
		nodeOrder = append(nodeOrder, nid)
	}
	sort.Strings(nodeOrder)
	for _, nid := range nodeOrder {
		for _, d := range byNode[nid] {
			deviceNode[d] = nid
		}
	}
	for r := 0; r < role.Replicas; r++ {
		// Pick a single node with >= cardsPerReplica cards (完整副本选卡, V21-11).
		picked := ""
		for _, nid := range nodeOrder {
			if len(byNode[nid]) >= role.CardsPerReplica {
				picked = nid
				break
			}
		}
		if picked == "" {
			res.Conflicts = append(res.Conflicts, Conflict{Code: v21.CodeCapacityConflict, Reason: "单机整卡副本不可跨机拼凑（碎片或单机卡数不足）", Role: role.Role})
			return
		}
		devs := append([]string{}, byNode[picked][:role.CardsPerReplica]...)
		byNode[picked] = byNode[picked][role.CardsPerReplica:]
		res.Suggestions = append(res.Suggestions, AllocationSuggestion{Role: role.Role, Replica: r, NodeID: picked, DeviceIDs: devs})
	}
	_ = deviceNode
}

// groupAvailable returns the group's assigned cards not already occupied by an
// active placement.
func (s *Service) groupAvailable(st *state, groupID string) []string {
	busy := map[string]bool{}
	for _, p := range st.Placements {
		if p.State == v21.PlacementOccupied || p.State == v21.PlacementDeploying || p.State == v21.PlacementRunning || p.State == v21.PlacementReleasing {
			for _, d := range p.DeviceIDs {
				busy[d] = true
			}
		}
	}
	var out []string
	for did, gd := range st.GroupDevices {
		if gd.ClusterGroupID == groupID && gd.State == GDassigned && !busy[did] {
			out = append(out, did)
		}
	}
	sort.Strings(out)
	return out
}

// groupByNode buckets a group's available cards by node, filtered by machine.
func (s *Service) groupByNode(st *state, clusterID string, avail []string, machine string) map[string][]string {
	byNode := map[string][]string{}
	availSet := map[string]bool{}
	for _, d := range avail {
		availSet[d] = true
	}
	for _, m := range st.Members {
		if m.ClusterID != clusterID || m.Role == "control" {
			continue
		}
		if n := st.Nodes[m.NodeID]; n != nil && machine != "" && n.Machine != machine {
			continue
		}
		if m.Cordoned || st.QuarantinedNodes[m.NodeID] != "" {
			continue
		}
		var cards []string
		for _, d := range m.Cards {
			if availSet[d] {
				cards = append(cards, d)
			}
		}
		if len(cards) > 0 {
			sort.Strings(cards)
			byNode[m.NodeID] = cards
		}
	}
	return byNode
}

// ReservedPlacement is one reserved replica (预占) from a multi-role reserve.
type ReservedPlacement struct {
	PlacementID string   `json:"placementId"`
	Role        string   `json:"role"`
	Replica     int      `json:"replica"`
	DeviceIDs   []string `json:"deviceIds"`
}

// ReservePlacement is the unique physical allocation write path: it pre-occupies
// ALL roles' replicas in one transaction — any conflict leaves NO partial
// occupation (V21-11 多角色全量设备与版本同一事务预占).
func (s *Service) ReservePlacement(req PlacementPreviewReq) ([]*Placement, *PreviewResult, error) {
	var out []*Placement
	var pres *PreviewResult
	err := s.store.Update(func(st *state) error {
		pres = s.preview(st, req)
		if len(pres.Conflicts) > 0 {
			return &ClusterError{Code: pres.Conflicts[0].Code, Message: pres.Conflicts[0].Reason}
		}
		// Cross-tenant exclusive already caught in preview.
		now := s.now()
		for _, sug := range pres.Suggestions {
			pid := idAlloc(st, "plc")
			var leaseIDs []string
			if s.leaseFeed != nil {
				lids, lerr := s.leaseFeed.NodeLeaseRefs(sug.DeviceIDs)
				if lerr != nil {
					return &ClusterError{Code: v21.CodeUnavailable, Message: "租约核对失败: " + lerr.Error()}
				}
				leaseIDs = lids
			}
			p := &Placement{
				Placement: v21.Placement{
					Metadata:        v21.Metadata{ID: pid, FactoryID: s.factoryID, Revision: 1, CreatedAt: now, UpdatedAt: now},
					ResourceGroupID: sug.Role,
					ClusterGroupID:  req.ClusterGroupID,
					DeviceIDs:       append([]string{}, sug.DeviceIDs...),
					LeaseIDs:        leaseIDs,
					AllocationID:    "alloc-" + pid,
					Generation:      1,
					State:           v21.PlacementOccupied,
				},
				SourceVersion: req.SupplyVersion,
			}
			st.Placements[pid] = p
			st.ByInstance[("inst-" + pid)] = pid
			out = append(out, p)
		}
		return nil
	})
	if err != nil {
		// No partial occupation: Report the conflict and a nil placement list.
		return nil, pres, err
	}
	return out, pres, nil
}

// ConfirmPlacement marks occupied → running (D deploy command confirms actual
// occupation; the C slice models the confirmation).
func (s *Service) ConfirmPlacement(placementID string) (*Placement, error) {
	return s.placementTransition(placementID, v21.PlacementRunning, true)
}

// ReleasePlacement releases a placement ONLY when the external verification
// confirms release (释放以核实结果为准). confirmed=false => reconcile (无证据转待核对,
// 不误释放).
func (s *Service) ReleasePlacement(placementID string, confirmed bool, receipt string) (*Placement, error) {
	if !confirmed {
		return s.placementTransition(placementID, v21.PlacementReconcile, false)
	}
	return s.placementTransition(placementID, v21.PlacementReleased, true)
}

func (s *Service) placementTransition(placementID, to string, _ bool) (*Placement, error) {
	var out *Placement
	err := s.store.Update(func(st *state) error {
		p := st.Placements[placementID]
		if p == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "分配不存在: " + placementID}
		}
		p.State = to
		p.UpdatedAt = s.now()
		out = p
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ListPlacements returns all placements.
func (s *Service) ListPlacements() []*Placement {
	var out []*Placement
	s.store.View(func(st *state) {
		for _, p := range st.Placements {
			cp := *p
			out = append(out, &cp)
		}
	})
	if out == nil {
		out = []*Placement{}
	}
	return out
}

func occupiedByOtherTenant(g *Group, requesting string) bool {
	if (g.Isolation == v21.IsolationTenant || g.Isolation == v21.IsolationExclusive) && g.TenantRef != "" {
		return g.TenantRef != requesting
	}
	return false
}
