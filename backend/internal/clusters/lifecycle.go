package clusters

import (
	"token-factory/internal/v21"
)

// ClusterError is a classified clusters-domain error with a frozen code.
type ClusterError struct {
	Code    string
	Message string
}

func (e *ClusterError) Error() string { return e.Message }

// CreateClusterReq is the create-cluster command input (05 §4 /compute-clusters).
type CreateClusterReq struct {
	Name           string   `json:"name"`
	K8sVersion     string   `json:"k8sVersion"`
	PodCIDR        string   `json:"podCidr,omitempty"`
	ServiceCIDR    string   `json:"serviceCidr,omitempty"`
	ControlNodeIDs []string `json:"controlNodeIds"`
	WorkerNodeIDs  []string `json:"workerNodeIds"`
}

// RegisterNode seeds the minimal node/device inventory (seam later filled by the
// B track inventory; direct seeding only in the C slice and tests).
func (s *Service) RegisterNode(nodeID, machine string, devices []string) {
	_ = s.store.Update(func(st *state) error {
		st.Nodes[nodeID] = &NodeInventory{NodeID: nodeID, Machine: machine, Devices: append([]string{}, devices...)}
		return nil
	})
}

// joinResult is an external join outcome collected OUTSIDE the store lock.
type joinResult struct {
	nodeID string
	role   string
	obs    ClusterObs
	err    error
}

// CreateCluster creates a cluster and joins its control + worker nodes. External
// adapter calls run WITHOUT the write lock; the member occupation (exclusivity)
// commits atomically inside one Update, so a second cluster contending for the
// same node loses that node (V21-07) and a partial join keeps the actual result
// (V21-08). The control plane carries role=control and no inference cards.
func (s *Service) CreateCluster(req CreateClusterReq) (*Cluster, error) {
	if s.adapter == nil {
		return nil, &ClusterError{Code: v21.CodeAdapterUnavailable, Message: "ClusterAdapter 未配置"}
	}
	if req.Name == "" || len(req.ControlNodeIDs) == 0 {
		return nil, &ClusterError{Code: v21.CodeInvalidArgument, Message: "name 与 controlNodeIds 必填"}
	}
	// Address-segment overlap is a create-time blocker (D-20 / V21-09).
	if s.addressConflict(req.PodCIDR, req.ServiceCIDR) {
		return nil, &ClusterError{Code: v21.CodeProfileIncompatible, Message: "地址段冲突，阻断建群"}
	}

	// External adapter work first (no store lock held).
	obs, err := s.adapter.Create(ClusterSpec{Name: req.Name, K8sVersion: req.K8sVersion, PodCIDR: req.PodCIDR, ServiceCIDR: req.ServiceCIDR, ControlNodes: req.ControlNodeIDs, NodeIDs: append(append([]string{}, req.ControlNodeIDs...), req.WorkerNodeIDs...)})
	if err != nil {
		if err == errAddrConflict {
			return nil, &ClusterError{Code: v21.CodeProfileIncompatible, Message: "地址段冲突，阻断建群"}
		}
		return nil, &ClusterError{Code: v21.CodeAdapterUnavailable, Message: "建群失败: " + err.Error()}
	}
	var joins []joinResult
	for _, nid := range req.WorkerNodeIDs {
		mobs, jerr := s.adapter.Join(obs.ClusterUID, nid, "worker")
		joins = append(joins, joinResult{nodeID: nid, role: "worker", obs: mobs, err: jerr})
	}

	now := s.now()
	var out *Cluster
	err = s.store.Update(func(st *state) error {
		cid := idAlloc(st, "clu")
		c := &Cluster{
			ComputeCluster: v21.ComputeCluster{
				Metadata:   v21.Metadata{ID: cid, FactoryID: s.factoryID, Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "system"},
				ClusterUID: obs.ClusterUID,
				Name:       req.Name,
				K8sVersion: req.K8sVersion,
				Status:     v21.ClusterBuilding,
			},
			PodCIDR:     req.PodCIDR,
			ServiceCIDR: req.ServiceCIDR,
			NetworkOK:   obs.NetworkOK, DNSOK: obs.DNSOK, ImageOK: obs.ImageOK, StorageOK: obs.StorageOK, TimeSyncOK: obs.TimeSyncOK, DevicePluginOK: obs.DevicePluginOK, SchedProbeOK: obs.SchedProbeOK,
		}
		st.Clusters[cid] = c
		// Control nodes occupy first (role=control, no inference).
		for _, nid := range req.ControlNodeIDs {
			if st.MemberByNode[nid] != "" || st.QuarantinedNodes[nid] != "" || !s.nodeJoinable(nid) {
				c.SkippedNodes = append(c.SkippedNodes, nid) // conflict, quarantined, or unmanaged → not joined
				continue
			}
			s.occupyMember(st, cid, nid, "control", now)
		}
		// Worker joins with per-node exclusivity + managed/quarantine check (V21-07/V21-20).
		for _, j := range joins {
			if st.MemberByNode[j.nodeID] != "" || st.QuarantinedNodes[j.nodeID] != "" || !s.nodeJoinable(j.nodeID) {
				// Another cluster already occupies this node, it is quarantined awaiting
				// return receipt, or it is not managed; the node is NOT joined to us.
				c.SkippedNodes = append(c.SkippedNodes, j.nodeID)
				continue
			}
			if j.err != nil {
				s.occupyFailedMember(st, cid, j.nodeID, now, j.err)
				continue
			}
			s.occupyMemberObserved(st, cid, j.nodeID, j.role, j.obs, now)
		}
		s.applyGates(st, c)
		out = c
		return nil
	})
	if err != nil {
		return nil, &ClusterError{Code: v21.CodeUnavailable, Message: err.Error()}
	}
	return out, nil
}

// JoinNodes adds additional worker nodes to an existing cluster with the same
// transactional exclusivity semantics.
func (s *Service) JoinNodes(clusterID string, nodeIDs []string) (*Cluster, error) {
	var uid string
	s.store.View(func(st *state) {
		if c := st.Clusters[clusterID]; c != nil {
			uid = c.ClusterUID
		}
	})
	if uid == "" {
		return nil, &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
	}
	now := s.now()
	var joins []joinResult
	for _, nid := range nodeIDs {
		mobs, jerr := s.adapter.Join(uid, nid, "worker")
		joins = append(joins, joinResult{nodeID: nid, role: "worker", obs: mobs, err: jerr})
	}
	var out *Cluster
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		for _, j := range joins {
			if st.MemberByNode[j.nodeID] != "" || st.QuarantinedNodes[j.nodeID] != "" || !s.nodeJoinable(j.nodeID) {
				c.SkippedNodes = append(c.SkippedNodes, j.nodeID)
				continue
			}
			if j.err != nil {
				s.occupyFailedMember(st, clusterID, j.nodeID, now, j.err)
				continue
			}
			s.occupyMemberObserved(st, clusterID, j.nodeID, j.role, j.obs, now)
		}
		s.applyGates(st, c)
		out = c
		return nil
	})
	if err != nil {
		return nil, &ClusterError{Code: v21.CodeUnavailable, Message: err.Error()}
	}
	return out, nil
}

func (s *Service) addressConflict(podCIDR, svcCIDR string) bool {
	var conflict bool
	s.store.View(func(st *state) {
		for _, c := range st.Clusters {
			if podCIDR != "" && c.PodCIDR == podCIDR {
				conflict = true
			}
			if svcCIDR != "" && c.ServiceCIDR == svcCIDR {
				conflict = true
			}
		}
	})
	return conflict
}

// occupyMember reserves a node membership (exclusive occupancy) with role.
func (s *Service) occupyMember(st *state, cid, nodeID, role, now string) *Member {
	m := &Member{
		ClusterMember: v21.ClusterMember{
			Metadata:  v21.Metadata{ID: idAlloc(st, "mem"), FactoryID: s.factoryID, Revision: 1, CreatedAt: now, UpdatedAt: now},
			ClusterID: cid, NodeID: nodeID, Role: role, State: v21.MemberJoined, From: now,
			ObservedUID: "member-" + nodeID,
		},
		Ready: true,
	}
	if inv := st.Nodes[nodeID]; inv != nil {
		m.Cards = append([]string{}, inv.Devices...)
	}
	st.Members[m.ID] = m
	st.MemberByNode[nodeID] = m.ID
	if c := st.Clusters[cid]; c != nil {
		c.NodeRefs = append(c.NodeRefs, nodeID)
	}
	return m
}

func (s *Service) occupyMemberObserved(st *state, cid, nodeID, role string, obs ClusterObs, now string) {
	m := s.occupyMember(st, cid, nodeID, role, now)
	m.ObservedUID = obs.MemberUID
	if inv := st.Nodes[nodeID]; inv != nil {
		m.Cards = append([]string{}, inv.Devices...)
	}
	if missing := s.adapterMissing(nodeID); len(missing) > 0 {
		m.MissingCards = append([]string{}, missing...)
	}
	m.Ready = obs.NetworkOK && obs.DNSOK && obs.ImageOK && obs.StorageOK && obs.TimeSyncOK && obs.DevicePluginOK && obs.SchedProbeOK
}

func (s *Service) occupyFailedMember(st *state, cid, nodeID, now string, err error) {
	m := &Member{
		ClusterMember: v21.ClusterMember{
			Metadata:  v21.Metadata{ID: idAlloc(st, "mem"), FactoryID: s.factoryID, Revision: 1, CreatedAt: now, UpdatedAt: now},
			ClusterID: cid, NodeID: nodeID, Role: "worker", State: v21.MemberVerify, From: now,
			ObservedUID: "member-" + nodeID,
		},
		Ready: false,
	}
	if err == errGPUInvisible {
		m.MissingCards = s.adapterMissing(nodeID)
	}
	st.Members[m.ID] = m
	st.MemberByNode[nodeID] = m.ID // still exclusive while verify (结果不明先核对, 禁止他群抢占)
	if c := st.Clusters[cid]; c != nil {
		c.NodeRefs = append(c.NodeRefs, nodeID)
	}
}

// nodeJoinable reports whether a node may join (managed when a probe is present;
// fleet supplies the managed/health probe in integration).
func (s *Service) nodeJoinable(nodeID string) bool {
	if s.managed == nil {
		return true
	}
	return s.managed.NodeManaged(nodeID)
}

// applyGates recomputes cluster readiness from the cluster gates + member states +
// skipped nodes. It reads members from st directly (no store round-trip; caller
// holds the lock).
func (s *Service) applyGates(st *state, c *Cluster) {
	var faults []string
	ready := c.NetworkOK && c.DNSOK && c.ImageOK && c.StorageOK && c.TimeSyncOK && c.DevicePluginOK && c.SchedProbeOK
	for _, g := range []struct {
		ok   bool
		name string
	}{
		{c.NetworkOK, "network"}, {c.DNSOK, "dns"}, {c.ImageOK, "image"}, {c.StorageOK, "storage"},
		{c.TimeSyncOK, "time_sync"}, {c.DevicePluginOK, "device_plugin"}, {c.SchedProbeOK, "sched_probe"},
	} {
		if !g.ok {
			faults = append(faults, g.name)
		}
	}
	for _, m := range st.Members {
		if m.ClusterID != c.ID {
			continue
		}
		if m.State == v21.MemberVerify {
			ready = false
			faults = append(faults, "member_verify:"+m.NodeID)
		}
		if !m.Ready {
			ready = false
		}
	}
	// A node skipped due to conflict/unmanaged blocks readiness (V21-07: the
	// losing cluster is not ready; the node stays in the factory pool).
	for _, nid := range c.SkippedNodes {
		ready = false
		faults = append(faults, "skipped:"+nid)
	}
	c.Faults = faults
	c.UpdatedAt = s.now()
	if ready {
		c.Status = v21.ClusterReadyS
		c.ObservedGeneration++
	} else {
		c.Status = v21.ClusterBuilding
	}
}

// Members returns a snapshot of a cluster's members.
func (s *Service) Members(clusterID string) []*Member {
	var out []*Member
	s.store.View(func(st *state) {
		for _, m := range st.Members {
			if m.ClusterID == clusterID {
				cp := *m
				out = append(out, &cp)
			}
		}
	})
	return out
}

// GetCluster returns a snapshot of a cluster (nil if absent).
func (s *Service) GetCluster(clusterID string) *Cluster {
	var out *Cluster
	s.store.View(func(st *state) {
		if c := st.Clusters[clusterID]; c != nil {
			cp := *c
			out = &cp
		}
	})
	return out
}

func (s *Service) adapterMissing(nodeID string) []string {
	if mc, ok := s.adapter.(*MockCluster); ok {
		return mc.Missing(nodeID)
	}
	return nil
}

// ReconcileCluster replays a possibly-crashed cluster against its persisted UID:
// it verifies the UID, retries only failed/verify members via the adapter (OUTSIDE
// the write lock), and never creates a second cluster (V21-08).
func (s *Service) ReconcileCluster(clusterID string) (*Cluster, error) {
	var uid string
	var retry []*Member
	s.store.View(func(st *state) {
		c := st.Clusters[clusterID]
		if c != nil {
			uid = c.ClusterUID
			for _, m := range st.Members {
				if m.ClusterID == clusterID && m.State == v21.MemberVerify {
					cp := *m
					retry = append(retry, &cp)
				}
			}
		}
	})
	if uid == "" {
		return nil, &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
	}
	type memberJoinOutcome struct {
		memberID string
		nodeID   string
		obs      ClusterObs
		err      error
	}
	outcomes := make([]memberJoinOutcome, 0, len(retry))
	for _, m := range retry {
		obs, jerr := s.adapter.Join(uid, m.NodeID, m.Role)
		outcomes = append(outcomes, memberJoinOutcome{memberID: m.ID, nodeID: m.NodeID, obs: obs, err: jerr})
	}
	var out *Cluster
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		for _, r := range outcomes {
			cur := st.Members[r.memberID]
			if cur == nil || r.err != nil {
				continue // still verify; never fabricate success
			}
			cur.State = v21.MemberJoined
			cur.ObservedUID = r.obs.MemberUID
			cur.MissingCards = s.adapterMissing(r.nodeID)
			cur.Ready = r.obs.NetworkOK && r.obs.DNSOK && r.obs.ImageOK && r.obs.StorageOK && r.obs.TimeSyncOK && r.obs.DevicePluginOK && r.obs.SchedProbeOK
			cur.UpdatedAt = s.now()
		}
		s.applyGates(st, c)
		out = c
		return nil
	})
	if err != nil {
		return nil, &ClusterError{Code: v21.CodeUnavailable, Message: err.Error()}
	}
	return out, nil
}

// DrainNode cordons and drains a member (V21-19: 升级/退群前封锁+排空).
func (s *Service) DrainNode(clusterID, nodeID string) (*Cluster, error) {
	return s.transitionMember(clusterID, nodeID, v21.MemberDraining, func(st *state, m *Member) error {
		return s.adapter.Drain(st.Clusters[clusterID].ClusterUID, nodeID)
	})
}

// LeaveNode leaves only when the adapter confirms; until then the node stays
// exclusive (退出中仍排他).
func (s *Service) LeaveNode(clusterID, nodeID string) (*Cluster, error) {
	var out *Cluster
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		mid := st.MemberByNode[nodeID]
		if mid == "" {
			return &ClusterError{Code: v21.CodeNotFound, Message: "节点不在该集群: " + nodeID}
		}
		m := st.Members[mid]
		m.State = v21.MemberLeaving
		if err := s.adapter.Leave(c.ClusterUID, nodeID); err != nil {
			m.State = v21.MemberVerify
			st.QuarantinedNodes[nodeID] = "leave_verify:" + clusterID
			return &ClusterError{Code: v21.CodeAdapterUnavailable, Message: "退群未确认，转人工核对并禁止复用: " + err.Error()}
		}
		m.State = v21.MemberNotJoined
		delete(st.MemberByNode, nodeID)
		c.NodeRefs = removeString(c.NodeRefs, nodeID)
		s.applyGates(st, c)
		out = c
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Service) transitionMember(clusterID, nodeID, to string, act func(*state, *Member) error) (*Cluster, error) {
	var out *Cluster
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		mid := st.MemberByNode[nodeID]
		if mid == "" {
			return &ClusterError{Code: v21.CodeNotFound, Message: "节点不在该集群: " + nodeID}
		}
		m := st.Members[mid]
		m.State = to
		if err := act(st, m); err != nil {
			m.State = v21.MemberVerify
			return &ClusterError{Code: v21.CodeAdapterUnavailable, Message: "操作未确认，转人工核对: " + err.Error()}
		}
		s.applyGates(st, c)
		out = c
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// UpgradeCluster rolls the cluster version; blocked while any member is
// draining/verify, drift is frozen, or wired V21-19 probes report active locks/ops.
func (s *Service) UpgradeCluster(clusterID, version string) (*Cluster, error) {
	impact := s.PreviewImpact(clusterID, "upgrade")
	if impact.Blocked {
		code := v21.CodeCapacityConflict
		if len(impact.Reasons) == 1 && impact.Reasons[0] == "cluster_not_found" {
			code = v21.CodeNotFound
		}
		return nil, &ClusterError{Code: code, Message: "影响预览阻断升级: " + joinComma(impact.Reasons)}
	}
	var out *Cluster
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		for _, m := range st.Members {
			if m.ClusterID == clusterID && (m.State == v21.MemberDraining || m.State == v21.MemberVerify) {
				return &ClusterError{Code: v21.CodeCapacityConflict, Message: "有成员排空/核对中，禁止升级"}
			}
		}
		if err := s.adapter.Upgrade(c.ClusterUID, version); err != nil {
			return &ClusterError{Code: v21.CodeAdapterUnavailable, Message: err.Error()}
		}
		c.K8sVersion = version
		c.LastImpact = impact
		c.UpdatedAt = s.now()
		out = c
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// RetireCluster retires a cluster (blocked while an available resource group,
// active placement, or wired V21-19 lock/endpoint/operation still occupies it).
func (s *Service) RetireCluster(clusterID string) (*Cluster, error) {
	impact := s.PreviewImpact(clusterID, "retire")
	if impact.Blocked {
		code := v21.CodeDeviceInUse
		if len(impact.Reasons) == 1 && impact.Reasons[0] == "cluster_not_found" {
			code = v21.CodeNotFound
		} else if len(impact.ActiveLocks) > 0 {
			code = v21.CodeCapacityConflict
		}
		return nil, &ClusterError{Code: code, Message: "影响预览阻断注销: " + joinComma(impact.Reasons)}
	}
	var out *Cluster
	err := s.store.Update(func(st *state) error {
		c := st.Clusters[clusterID]
		if c == nil {
			return &ClusterError{Code: v21.CodeNotFound, Message: "集群不存在: " + clusterID}
		}
		for _, gd := range st.GroupDevices {
			if gd.State != GDassigned {
				continue
			}
			if g := st.Groups[gd.ClusterGroupID]; g != nil && g.ClusterID == clusterID {
				return &ClusterError{Code: v21.CodeDeviceInUse, Message: "存在资源组占用，禁止注销"}
			}
		}
		c.Status = v21.ClusterRetired
		c.LastImpact = impact
		c.UpdatedAt = s.now()
		out = c
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// AvailableDevices returns the schedulable cards of a READY cluster (excluding
// control-plane nodes, unhealthy nodes and device-plugin-missing cards; V21-09).
func (s *Service) AvailableDevices(clusterID string) []string {
	var out []string
	s.store.View(func(st *state) {
		out = s.availableIn(st, clusterID)
	})
	return out
}

func removeString(xs []string, target string) []string {
	out := xs[:0]
	for _, x := range xs {
		if x != target {
			out = append(out, x)
		}
	}
	return out
}
