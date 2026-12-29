package clusters

import (
	"strings"

	"token-factory/internal/v21"
)

// GroupDeviceState values (卡成员的物理归属状态).
const (
	GDassigned = "assigned"
	GDreleased = "released"
)

// CreateGroup creates a resource group inside one cluster (组不可跨集群).
func (s *Service) CreateGroup(clusterID, name, purpose, isolation, tenantRef string, selector []string, quota int) (*Group, error) {
	var out *Group
	err := s.store.Update(func(st *state) error {
		if st.Clusters[clusterID] == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		id := idAlloc(st, "grp")
		now := s.now()
		g := &Group{
			ClusterGroup: v21.ClusterGroup{
				Metadata:  v21.Metadata{ID: id, FactoryID: s.factoryID, Revision: 1, CreatedAt: now, UpdatedAt: now},
				ClusterID: clusterID,
				Name:      name, Purpose: purpose, Isolation: isolation, TenantRef: tenantRef,
				Selector: append([]string{}, selector...), Quota: quota,
				PolicyVersion: "v1",
				Status:        v21.GroupDraft,
			},
		}
		st.Groups[id] = g
		out = g
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// GetGroup returns a group snapshot (nil if absent).
func (s *Service) GetGroup(groupID string) *Group {
	var out *Group
	s.store.View(func(st *state) {
		if g := st.Groups[groupID]; g != nil {
			cp := *g
			out = &cp
		}
	})
	return out
}

// Candidates returns the group's CANDIDATE device ids from its selector over the
// cluster's available devices (选择器只产生候选卡，实际成员另存).
func (s *Service) Candidates(groupID string) []string {
	var out []string
	s.store.View(func(st *state) {
		g := st.Groups[groupID]
		if g == nil {
			return
		}
		avail := s.availableIn(st, g.ClusterID)
		if len(g.Selector) == 0 {
			out = append(out, avail...)
			return
		}
		for _, sel := range g.Selector {
			switch {
			case strings.HasPrefix(sel, "node:"):
				nid := strings.TrimPrefix(sel, "node:")
				for _, m := range st.Members {
					if m.ClusterID == g.ClusterID && m.NodeID == nid && m.Role == "worker" {
						for _, d := range m.Cards {
							if !contains(avail, d) {
								continue
							}
							out = append(out, d)
						}
					}
				}
			case strings.HasPrefix(sel, "machine:"):
				machine := strings.TrimPrefix(sel, "machine:")
				for _, n := range st.Nodes {
					if n.Machine == machine {
						for _, d := range n.Devices {
							if contains(avail, d) {
								out = append(out, d)
							}
						}
					}
				}
			default:
				// treat as an explicit device id selector
				if contains(avail, sel) {
					out = append(out, sel)
				}
			}
		}
	})
	return dedup(out)
}

// availableIn returns the cluster's available device ids (ready members, healthy
// nodes, not cordoned/quarantined, excluding control-plane and missing cards).
func (s *Service) availableIn(st *state, clusterID string) []string {
	c := st.Clusters[clusterID]
	if c == nil || c.Status != v21.ClusterReadyS || c.EmergencyCordoned {
		return nil
	}
	var out []string
	for _, m := range st.Members {
		if m.ClusterID != clusterID || m.Role == "control" || !m.Ready || m.Cordoned {
			continue
		}
		if st.QuarantinedNodes[m.NodeID] != "" {
			continue
		}
		// 失联/故障节点先禁新增调度 (02-domain §2：失联标未知，不可分配).
		if s.managed != nil {
			if h := s.managed.NodeHealth(m.NodeID); h != "" && h != v21.HealthHealthy {
				continue
			}
		}
		missing := map[string]bool{}
		for _, d := range m.MissingCards {
			missing[d] = true
		}
		for _, d := range m.Cards {
			if !missing[d] {
				out = append(out, d)
			}
		}
	}
	return out
}

// AssignResult records one device assignment outcome (批量先列可执行与跳过原因).
type AssignResult struct {
	DeviceID string `json:"deviceId"`
	OK       bool   `json:"ok"`
	Reason   string `json:"reason,omitempty"`
	From     string `json:"from,omitempty"`
	To       string `json:"to,omitempty"`
}

// AssignDevices assigns device ids to a group over [from,to). Rules:
//   - a card may belong to only ONE physical group at a time within an overlapping
//     window (V21-10): a competing group gets DEVICE_IN_USE;
//   - the card must be in the group's cluster (组不可跨集群);
//   - assigning a card already assigned to the same group is an idempotent skip;
//   - the group must not be archived/frozen (frozen groups block new assignment);
//   - adjacent-window reassignment is allowed only after the prior assignment has
//     been released/cleaned (GDreleased).
func (s *Service) AssignDevices(groupID string, deviceIDs []string, from, to string) ([]AssignResult, error) {
	var out []AssignResult
	err := s.store.Update(func(st *state) error {
		g := st.Groups[groupID]
		if g == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "资源组不存在: " + groupID}
		}
		if g.Status == v21.GroupArchived {
			return &ClusterError{Code: v21.CodeInvalidArgument, Message: "资源组已归档，禁止再分配"}
		}
		if g.Status == v21.GroupFrozen {
			return &ClusterError{Code: v21.CodeInvalidArgument, Message: "资源组已冻结，禁止再分配"}
		}
		now := s.now()
		for _, did := range deviceIDs {
			if !s.deviceInCluster(st, g.ClusterID, did) {
				out = append(out, AssignResult{DeviceID: did, OK: false, Reason: "NOT_IN_CLUSTER: 卡不在该集群"})
				continue
			}
			if s.deviceQuarantined(st, g.ClusterID, did) {
				out = append(out, AssignResult{DeviceID: did, OK: false, Reason: "PENDING_RECONCILE: 节点待核对/退租中，禁止复用"})
				continue
			}
			if prev := st.GroupDevices[did]; prev != nil && prev.State == GDassigned {
				if prev.ClusterGroupID == groupID {
					out = append(out, AssignResult{DeviceID: did, OK: false, Reason: "ALREADY_ASSIGNED: 已在该组"})
					continue
				}
				out = append(out, AssignResult{DeviceID: did, OK: false, Reason: "DEVICE_IN_USE: " + prev.ClusterGroupID, From: prev.From, To: prev.To})
				continue
			}
			dbid := idAlloc(st, "gdev")
			gd := &GroupDevice{
				GroupDevice: v21.GroupDevice{
					Metadata:       v21.Metadata{ID: dbid, FactoryID: s.factoryID, Revision: 1, CreatedAt: now, UpdatedAt: now},
					ClusterGroupID: groupID, DeviceID: did, From: from, To: to, State: GDassigned,
				},
			}
			st.GroupDevices[did] = gd
			out = append(out, AssignResult{DeviceID: did, OK: true, From: from, To: to})
		}
		if g.Status == v21.GroupDraft {
			g.Status = v21.GroupAvailable
		}
		g.UpdatedAt = now
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// deviceInCluster reports whether a device id belongs to a member card of the
// cluster (including control nodes' physical cards, but those are unavailable).
func (s *Service) deviceInCluster(st *state, clusterID, deviceID string) bool {
	for _, m := range st.Members {
		if m.ClusterID == clusterID && contains(m.Cards, deviceID) {
			return true
		}
	}
	return false
}

func (s *Service) deviceQuarantined(st *state, clusterID, deviceID string) bool {
	for _, m := range st.Members {
		if m.ClusterID == clusterID && contains(m.Cards, deviceID) && st.QuarantinedNodes[m.NodeID] != "" {
			return true
		}
	}
	return false
}

// UnassignDevices removes cards from a group. Blocked when any card has an active
// placement/reservation (有活跃分配/预留时不得移卡).
func (s *Service) UnassignDevices(groupID string, deviceIDs []string) ([]AssignResult, error) {
	var out []AssignResult
	err := s.store.Update(func(st *state) error {
		g := st.Groups[groupID]
		if g == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "资源组不存在: " + groupID}
		}
		now := s.now()
		for _, did := range deviceIDs {
			gd := st.GroupDevices[did]
			if gd == nil || gd.ClusterGroupID != groupID || gd.State != GDassigned {
				out = append(out, AssignResult{DeviceID: did, OK: false, Reason: "NOT_ASSIGNED: 不在该组"})
				continue
			}
			if s.activePlacementOnDevice(st, did) {
				out = append(out, AssignResult{DeviceID: did, OK: false, Reason: "PLACEMENT_ACTIVE: 有活跃分配，禁止移卡"})
				continue
			}
			gd.State = GDreleased
			gd.To = now
			gd.UpdatedAt = now
			delete(st.GroupDevices, did)
			out = append(out, AssignResult{DeviceID: did, OK: true})
		}
		g.UpdatedAt = now
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// FreezeGroup freezes a group (blocks new assignment); unchanged if already frozen.
func (s *Service) FreezeGroup(groupID string) (*Group, error) {
	return s.setGroupStatus(groupID, v21.GroupFrozen, "")
}

// DrainGroup marks a group draining (no new assignment; existing placements drain).
func (s *Service) DrainGroup(groupID string) (*Group, error) {
	return s.setGroupStatus(groupID, v21.GroupDraining, "")
}

// ArchiveGroup archives a group. Blocked while any available group-device is still
// assigned or an active placement references its cards (有活跃分配/预留不得删除).
func (s *Service) ArchiveGroup(groupID string) (*Group, error) {
	var out *Group
	err := s.store.Update(func(st *state) error {
		g := st.Groups[groupID]
		if g == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "资源组不存在: " + groupID}
		}
		for _, gd := range st.GroupDevices {
			if gd.ClusterGroupID == groupID && gd.State == GDassigned {
				return &ClusterError{Code: v21.CodeDeviceInUse, Message: "仍有已分配卡，禁止归档"}
			}
		}
		for _, p := range st.Placements {
			if p.ClusterGroupID == groupID && (p.State == v21.PlacementOccupied || p.State == v21.PlacementDeploying || p.State == v21.PlacementRunning) {
				return &ClusterError{Code: v21.CodeDeviceInUse, Message: "存在活跃分配，禁止归档"}
			}
		}
		g.Status = v21.GroupArchived
		g.UpdatedAt = s.now()
		out = g
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Service) setGroupStatus(groupID, status, _ string) (*Group, error) {
	var out *Group
	err := s.store.Update(func(st *state) error {
		g := st.Groups[groupID]
		if g == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "资源组不存在: " + groupID}
		}
		g.Status = status
		g.UpdatedAt = s.now()
		out = g
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// activePlacementOnDevice reports whether an active placement references a device.
func (s *Service) activePlacementOnDevice(st *state, deviceID string) bool {
	for _, p := range st.Placements {
		if contains(p.DeviceIDs, deviceID) && p.State != v21.PlacementReleased && p.State != v21.PlacementReconcile {
			return true
		}
	}
	return false
}

func contains(xs []string, target string) bool {
	for _, x := range xs {
		if x == target {
			return true
		}
	}
	return false
}

func dedup(xs []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, x := range xs {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	return out
}
