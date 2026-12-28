package inventory

import (
	"context"
	"sort"

	"token-factory/internal/domain"
)

// ============ 交付批次、节点、设备、租约 (V21-03 / V21-04 B / V21-20 B) ============

// NodeSpec is one checklist node row (清单尾部).
type NodeSpec struct {
	ExternalNodeID string   `json:"externalNodeId"`
	SerialRef      string   `json:"serialRef"`
	Machine        string   `json:"machine"`
	Rack           string   `json:"rack,omitempty"`
	ManagementAddr string   `json:"managementAddr,omitempty"`
	CardCount      int      `json:"cardCount"`
	DeviceUUIDs    []string `json:"deviceUuids,omitempty"` // 每卡稳定 UUID
	Model          string   `json:"model,omitempty"`
	CPU            string   `json:"cpu,omitempty"`
	Memory         string   `json:"memory,omitempty"`
	OS             string   `json:"os,omitempty"`
	Network        string   `json:"network,omitempty"`
}

// NodeDeliveryInput is a create-delivery-batch payload.
type NodeDeliveryInput struct {
	FactoryID  string     `json:"factoryId"`
	DemandID   string     `json:"demandId,omitempty"`
	ExternalID string     `json:"externalId"`
	ProviderID string     `json:"providerId"`
	CenterID   string     `json:"centerId"`
	Machine    string     `json:"machine"`
	TotalCards int        `json:"totalCards"`
	BillFrom   string     `json:"billFrom,omitempty"`
	BillTo     string     `json:"billTo,omitempty"`
	Nodes      []NodeSpec `json:"nodes,omitempty"` // 清单（数量先到、清单后到可为空）
	Reason     string     `json:"reason"`
}

// AcceptNodesInput is an accept-nodes command (整机部分验收).
type AcceptNodesInput struct {
	Nodes  []NodeSpec `json:"nodes"`
	Reason string     `json:"reason"`
}

// AcceptResult reports what a batch acceptance did.
type AcceptResult struct {
	DeliveryID    string      `json:"deliveryId"`
	AcceptedNodes []string    `json:"acceptedNodes"`
	AcceptedCards int         `json:"acceptedCards"`
	Exceptions    []Exception `json:"exceptions"`
	CountMismatch bool        `json:"countMismatch"`
	Blocked       bool        `json:"blocked"` // 差额/异常阻断相关分配
}

// RegisterNodeDelivery records a delivery batch (V21-03). Quantity-first with a
// missing checklist leaves the batch 待核对 (pending), which blocks allocation
// until the checklist arrives.
func (s *Service) RegisterNodeDelivery(ctx context.Context, op Operation, subject string, in NodeDeliveryInput) (NodeDelivery, error) {
	var out NodeDelivery
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "demand.write", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		at := s.now()
		if in.ExternalID == "" {
			return Result{}, errInvalid(CodeInvalidArgument, "底座外部批次号必填")
		}
		for _, d := range st.Deliveries {
			if d.ExternalID == in.ExternalID {
				return Result{}, errConflict(CodeDuplicate, "底座外部批次号已存在", map[string]any{"externalId": in.ExternalID})
			}
		}
		pending := len(in.Nodes) == 0
		d := &NodeDelivery{
			ID: newID("dlv"), FactoryID: in.FactoryID, DemandID: in.DemandID, ExternalID: in.ExternalID,
			ProviderID: in.ProviderID, CenterID: in.CenterID, Machine: in.Machine,
			TotalCards: in.TotalCards, BillFrom: in.BillFrom, BillTo: in.BillTo,
			NodeRefs: nodeExternalRefs(in.Nodes), DeviceRefs: deviceUUIDRefs(in.Nodes),
			Pending: pending, Status: statusDelivering,
			Revision: 1, CreatedAt: nowRFC3339(at), UpdatedAt: nowRFC3339(at), ActorID: subject,
		}
		st.Deliveries = append(st.Deliveries, d)
		s.appendChange(st, "delivery", d.ID, subject, in.Reason, "", 0, 1, at)
		out = *d
		return result(201, d)
	})
	if err != nil {
		return NodeDelivery{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

func nodeExternalRefs(nodes []NodeSpec) []string {
	var out []string
	for _, n := range nodes {
		out = append(out, n.ExternalNodeID)
	}
	return out
}

func deviceUUIDRefs(nodes []NodeSpec) []string {
	var out []string
	for _, n := range nodes {
		out = append(out, n.DeviceUUIDs...)
	}
	return out
}

// AcceptNodes performs whole-machine partial acceptance of a batch (V21-03).
// Duplicate serials, duplicate card UUIDs and divergent machines are isolated
// and reported in the exception list; a total-count vs checklist mismatch is
// single-listed and blocks the relevant (future) allocation.
func (s *Service) AcceptNodes(ctx context.Context, op Operation, subject, deliveryID string, in AcceptNodesInput) (AcceptResult, error) {
	var out AcceptResult
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "node.accept", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		d := findDelivery(st, deliveryID)
		if d == nil {
			return Result{}, errNotFound("交付批次不存在")
		}
		at := s.now()
		out = AcceptResult{DeliveryID: deliveryID, AcceptedNodes: []string{}, Exceptions: []Exception{}}

		seenSerial := s.existingSerials(st)
		seenUUID := s.existingUUIDs(st)

		for _, spec := range in.Nodes {
			exc, isolated := s.isolateFor(st, d, spec, seenSerial, seenUUID, subject, at)
			if isolated {
				out.Exceptions = append(out.Exceptions, exc)
				continue
			}
			node := s.acceptNode(st, d, spec, subject, at)
			out.AcceptedNodes = append(out.AcceptedNodes, node.ID)
			out.AcceptedCards += spec.CardCount
			seenSerial[spec.SerialRef] = true
			for _, u := range spec.DeviceUUIDs {
				if u != "" {
					seenUUID[u] = true
				}
			}
		}

		// Batch accepted-count vs checklist discrepancy: single-list + block.
		checklistCards := 0
		for _, spec := range in.Nodes {
			checklistCards += spec.CardCount
		}
		if out.AcceptedCards != checklistCards || (d.TotalCards > 0 && out.AcceptedCards != d.TotalCards) {
			out.CountMismatch = true
			out.Blocked = true
			d.Pending = true
			out.Exceptions = append(out.Exceptions, s.recordException(st, d, subject, ExceptionCountMismatch, d.ID, "已接受数量与清单/批次数量不符", at))
		}
		if len(out.Exceptions) > 0 {
			out.Blocked = true
		}

		d.AcceptedCards += out.AcceptedCards
		d.Revision++
		d.UpdatedAt = nowRFC3339(at)
		d.ActorID = subject
		if !d.Pending {
			if d.TotalCards > 0 && d.AcceptedCards >= d.TotalCards {
				d.Status = statusDeliveryAccepted
			} else if d.AcceptedCards > 0 {
				d.Status = statusPartiallyAccepted
			}
		}
		s.appendChange(st, "delivery", d.ID, subject, in.Reason, "", d.Revision-1, d.Revision, at)
		s.appendEvent(st, "NodeAccepted", d.FactoryID, d.ID, d.Revision, map[string]any{"deliveryId": d.ID, "acceptedCards": out.AcceptedCards}, at)
		return result(200, out)
	})
	if err != nil {
		return AcceptResult{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

func (s *Service) existingSerials(st *State) map[string]bool {
	m := map[string]bool{}
	for _, n := range st.Nodes {
		if n.SerialRef != "" {
			m[n.SerialRef] = true
		}
	}
	return m
}

func (s *Service) existingUUIDs(st *State) map[string]bool {
	m := map[string]bool{}
	for _, d := range st.Devices {
		if d.DeviceUUID != "" {
			m[d.DeviceUUID] = true
		}
	}
	return m
}

// isolateFor decides whether a checklist node must be isolated (duplicate serial,
// duplicate card UUID, divergent machine) and records the exception row. It
// returns the exception plus whether the node was isolated.
func (s *Service) isolateFor(st *State, d *NodeDelivery, spec NodeSpec, seenSerial, seenUUID map[string]bool, subject string, at nowLike) (Exception, bool) {
	if spec.SerialRef != "" && (findNodeBySerial(st, spec.SerialRef) != nil || seenSerial[spec.SerialRef]) {
		return s.recordException(st, d, subject, ExceptionDuplicateSerial, spec.SerialRef, "重复序列号", at), true
	}
	for _, u := range spec.DeviceUUIDs {
		if u != "" && (findDeviceByUUID(st, u) != nil || seenUUID[u]) {
			return s.recordException(st, d, subject, ExceptionDuplicateDevice, spec.SerialRef, "重复卡 UUID", at), true
		}
	}
	if spec.Machine != "" && d.Machine != "" && spec.Machine != d.Machine {
		return s.recordException(st, d, subject, ExceptionDivergentMachine, spec.SerialRef, "机型与批次不符", at), true
	}
	if spec.CardCount <= 0 {
		return s.recordException(st, d, subject, ExceptionDivergentMachine, spec.SerialRef, "卡数缺失或为零", at), true
	}
	return Exception{}, false
}

// recordException appends an exception row and isolates any already-accepted node
// with the same serial when the exception is a physical mismatch.
func (s *Service) recordException(st *State, d *NodeDelivery, subject, kind, targetID, detail string, at nowLike) Exception {
	e := Exception{
		ID: newID("exc"), Kind: kind, FactoryID: d.FactoryID, CenterID: d.CenterID,
		TargetID: targetID, Detail: detail, CreatedAt: nowRFC3339(at), ActorID: subject,
	}
	st.Exceptions = append(st.Exceptions, &e)
	if kind == ExceptionDuplicateSerial || kind == ExceptionDuplicateDevice || kind == ExceptionDivergentMachine {
		for _, n := range st.Nodes {
			if n.DeliveryID == d.ID && n.SerialRef == targetID && targetID != "" {
				n.Isolated = true
				n.IsolateReason = detail
				n.Scheduling = SchedIsolated
			}
		}
	}
	return e
}

// acceptNode creates a Node + its Devices + a pending-accept Lease for an
// accepted whole machine.
func (s *Service) acceptNode(st *State, d *NodeDelivery, spec NodeSpec, subject string, at nowLike) *Node {
	node := &Node{
		ID: newID("node"), FactoryID: d.FactoryID, ProviderID: d.ProviderID,
		ExternalNodeID: spec.ExternalNodeID, SerialRef: spec.SerialRef, CenterID: d.CenterID,
		DeliveryID: d.ID, Machine: spec.Machine, Rack: spec.Rack,
		ManagementAddr: spec.ManagementAddr, CPU: spec.CPU, Memory: spec.Memory,
		OS: spec.OS, Network: spec.Network, InventoryVersion: 1,
		LeaseStatus: LeasePendingAccept, Health: HealthUnknown, Membership: MemberNotJoined,
		Scheduling: SchedDisabled, Takeover: takeoverUnmanaged,
		Revision: 1, CreatedAt: nowRFC3339(at), UpdatedAt: nowRFC3339(at), ActorID: subject,
	}
	st.Nodes = append(st.Nodes, node)
	for _, u := range spec.DeviceUUIDs {
		st.Devices = append(st.Devices, &Device{
			ID: newID("dev"), NodeID: node.ID, DeviceUUID: u, Model: spec.Model,
			Health: HealthUnknown, InventoryVersion: 1, Pending: u == "",
			Revision: 1, CreatedAt: nowRFC3339(at),
		})
	}
	st.Leases = append(st.Leases, &Lease{
		ID: newID("lease"), NodeID: node.ID, DeliveryID: d.ID, FactoryID: d.FactoryID,
		Start: d.BillFrom, End: d.BillTo, Status: LeasePendingAccept,
		Revision: 1, CreatedAt: nowRFC3339(at), UpdatedAt: nowRFC3339(at),
	})
	return node
}

// --- node/device/lease reads ---

// ListNodes lists nodes, scoped by factory (cross-factory query isolation). An
// empty factory selector resolves to the historical default factory so a subject
// holding a factory-default inventory.read grant can call the list without an
// explicit factoryId (matching the identity grant API default).
func (s *Service) ListNodes(ctx context.Context, subject, factoryID string) ([]Node, error) {
	factoryID = resolveReadFactory(factoryID)
	if err := s.authorize(subject, "inventory.read", domain.Scope{FactoryID: factoryID}); err != nil {
		return nil, ErrForbidden
	}
	var out []Node
	s.store.Read(func(st *State) {
		for _, n := range st.Nodes {
			if n.FactoryID == factoryID {
				out = append(out, *n)
			}
		}
	})
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt < out[j].CreatedAt })
	if out == nil {
		out = []Node{}
	}
	return out, nil
}

// ListNodesUnjoined lists nodes that are 未入群 (membership not joined — always
// searchable, R21 / 03-pages).
func (s *Service) ListNodesUnjoined(ctx context.Context, subject, factoryID string) ([]Node, error) {
	factoryID = resolveReadFactory(factoryID)
	if err := s.authorize(subject, "inventory.read", domain.Scope{FactoryID: factoryID}); err != nil {
		return nil, ErrForbidden
	}
	var out []Node
	s.store.Read(func(st *State) {
		for _, n := range st.Nodes {
			if n.Membership != MemberJoined && n.FactoryID == factoryID {
				out = append(out, *n)
			}
		}
	})
	if out == nil {
		out = []Node{}
	}
	return out, nil
}

func (s *Service) GetNode(ctx context.Context, subject, nodeID string) (Node, error) {
	var out Node
	ok := false
	s.store.Read(func(st *State) {
		if n := findNode(st, nodeID); n != nil {
			out = *n
			ok = true
		}
	})
	if !ok {
		return Node{}, errNotFound("节点不存在")
	}
	if err := s.authorize(subject, "inventory.read", domain.Scope{FactoryID: out.FactoryID}); err != nil {
		return Node{}, ErrForbidden
	}
	return out, nil
}

func (s *Service) ListDevices(ctx context.Context, subject, nodeID string) ([]Device, error) {
	n := s.peekNode(nodeID)
	if n == nil {
		return nil, errNotFound("节点不存在")
	}
	if err := s.authorize(subject, "inventory.read", domain.Scope{FactoryID: n.FactoryID}); err != nil {
		return nil, ErrForbidden
	}
	var out []Device
	s.store.Read(func(st *State) {
		for _, d := range st.Devices {
			if d.NodeID == nodeID {
				out = append(out, *d)
			}
		}
	})
	if out == nil {
		out = []Device{}
	}
	return out, nil
}

func (s *Service) ListLeases(ctx context.Context, subject, factoryID string) ([]Lease, error) {
	factoryID = resolveReadFactory(factoryID)
	if err := s.authorize(subject, "inventory.read", domain.Scope{FactoryID: factoryID}); err != nil {
		return nil, ErrForbidden
	}
	var out []Lease
	s.store.Read(func(st *State) {
		for _, l := range st.Leases {
			if l.FactoryID == factoryID {
				out = append(out, *l)
			}
		}
	})
	if out == nil {
		out = []Lease{}
	}
	return out, nil
}

func (s *Service) peekNode(id string) *Node {
	var out *Node
	s.store.Read(func(st *State) { out = findNode(st, id) })
	return out
}

// --- 退租回执 (V21-20 B) ---

// ReleaseNodesInput carries the return receipt for a node (or nodes).
type ReleaseNodesInput struct {
	NodeIDs []string `json:"nodeIds"`
	Receipt string   `json:"releaseReceipt"`
	Reason  string   `json:"reason"`
}

// ReturnReceiptResult reports the outcome of a return-receipt application.
type ReturnReceiptResult struct {
	Effective  []string `json:"effective"`  // 只生效一次的节点
	Reconcile  []string `json:"reconcile"`  // 回执超时/缺失 → 待核对
	Duplicates []string `json:"duplicates"` // 重复回执被拒绝
}

// ReturnNode applies a return receipt once per node (V21-20 B). A missing
// receipt (timeout) leaves the node 待核对 (it cannot be reused); a duplicate
// receipt only ever takes effect once; the node stays queryable for the
// accounting period.
func (s *Service) ReturnNode(ctx context.Context, op Operation, subject string, in ReleaseNodesInput) (ReturnReceiptResult, error) {
	var out ReturnReceiptResult
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "node.release", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		at := s.now()
		out = ReturnReceiptResult{Effective: []string{}, Reconcile: []string{}, Duplicates: []string{}}
		for _, nid := range in.NodeIDs {
			n := findNode(st, nid)
			if n == nil {
				continue
			}
			l := latestLeaseForNode(st, nid)
			if l == nil {
				out.Reconcile = append(out.Reconcile, nid)
				continue
			}
			if l.ReleaseReceipt != "" {
				// 重复回执 → 只生效一次。
				out.Duplicates = append(out.Duplicates, nid)
				continue
			}
			if in.Receipt == "" {
				// 回执超时 → 待核对，不复用。
				l.Reconcile = true
				l.Revision++
				l.UpdatedAt = nowRFC3339(at)
				n.LeaseStatus = LeaseDisputed
				n.Revision++
				n.UpdatedAt = nowRFC3339(at)
				s.recordException(st, &NodeDelivery{FactoryID: n.FactoryID, CenterID: n.CenterID}, subject, ExceptionReleaseReconcile, nid, "退租回执超时待核对", at)
				out.Reconcile = append(out.Reconcile, nid)
				continue
			}
			l.ReleaseReceipt = in.Receipt
			l.Reconcile = false
			l.Status = LeaseReturned
			l.Revision++
			l.UpdatedAt = nowRFC3339(at)
			n.LeaseStatus = LeaseReturned
			n.Scheduling = SchedDisabled
			n.Revision++
			n.UpdatedAt = nowRFC3339(at)
			s.appendChange(st, "lease", l.ID, subject, in.Reason, "", l.Revision-1, l.Revision, at)
			s.appendEvent(st, "NodeReturned", n.FactoryID, nid, n.Revision, map[string]any{"nodeId": nid, "releaseReceipt": in.Receipt}, at)
			out.Effective = append(out.Effective, nid)
		}
		return result(200, out)
	})
	if err != nil {
		return ReturnReceiptResult{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

// --- vocabulary ---
const (
	statusDelivering        = "delivering"
	statusPartiallyAccepted = "partiallyAccepted"
	statusDeliveryAccepted  = "accepted"
	takeoverUnmanaged       = "unmanaged"
)
