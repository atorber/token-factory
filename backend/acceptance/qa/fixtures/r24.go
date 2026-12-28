package fixtures

import "token-factory/internal/v21"

// R24 is the frozen "可复算样例" fixture (docs/v2.1/04-rules.md §R24 and
// A-CONTRACTS.md §3.4): one center, one factory, 6 eight-card worker nodes
// (48 in-rent working cards) plus a separately-billed control-plane node.
//
//	Node layout (48 cards):
//	  A: n1,n2,n3 (24 cards) — P group 8 deployed, D group 8 deployed, 8 ungrouped
//	  B: n4,n5      (16 cards) — mixed group 16, 8 deployed
//	  n6            ( 8 cards) — not joined
//
// Lines: A split (P/D/KV joint-certified 6 units), B mixed (joint-certified 4
// units). 1 unit = 5,000 input / 1,000 output TPS; total supply 10 units =
// 50,000/10,000. Normal scenario: A locks 5 units, B locks 2 units.
type R24 struct {
	Center      v21.ComputeCenter
	Factory     v21.FactoryCenter
	Pool        v21.ComputePool
	Nodes       []v21.ManagedNode
	Devices     []v21.Device
	Leases      []v21.NodeLease
	Clusters    []v21.ComputeCluster
	Members     []v21.ClusterMember
	Groups      []v21.ClusterGroup
	GroupDevices []v21.GroupDevice
	Placements  []v21.Placement
	// Bindings pair one service to the A (split) and B (mixed) endpoints for the
	// R24 "repeat product/endpoint without double-counting" check (DIFF-4).
	Bindings []v21.ServiceBinding
}

// R24 numeric constants (Token/s). Do NOT change without updating the R24 doc.
const (
	UnitInputTps  int64 = 5000 // 1 unit input
	UnitOutputTps int64 = 1000 // 1 unit output

	ACertifiedUnits int64 = 6 // A split joint (min P8/D7/KV6)
	BCertifiedUnits int64 = 4 // B mixed joint

	ALockedUnits int64 = 5 // normal: A locks 5 units
	BLockedUnits int64 = 2 // normal: B locks 2 units

	TotalCommittedInputTps  int64 = 50000 // 10 units
	TotalCommittedOutputTps int64 = 10000
	TotalLockedInputTps     int64 = 35000 // 7 units
	TotalLockedOutputTps    int64 = 7000
	TotalSellableInputTps   int64 = 15000 // 3 units
	TotalSellableOutputTps  int64 = 3000

	// Fault scenario (V21-14): A's D group fails, 2 units migrate to B; total
	// committed falls to 4 units (B), committed 20,000/4,000; locked stays
	// 35,000/7,000; gap 15,000/3,000; sellable 0/0.
	FaultCommittedInputTps  int64 = 20000
	FaultCommittedOutputTps int64 = 4000
	FaultGapInputTps        int64 = 15000 // 3-unit gap = locked 7 − committed 4
	FaultGapOutputTps       int64 = 3000

	// R21 five-bucket classification of the 48 in-rent cards (sum invariant).
	BucketOccupied           int = 24 // A P8 + A D8 + B mixed-deployed 8
	BucketUnavailableIdle    int = 0
	BucketAvailableUnJoined  int = 8 // n6
	BucketJoinedUnassigned   int = 8 // A remaining 8
	BucketGroupIdle          int = 8 // B remaining 8
)

// R24 window (half-open, left-closed right-open, RFC3339 UTC; A-CONTRACTS §3.3).
const (
	R24WindowStart = "2027-01-01T00:00:00Z"
	R24WindowEnd   = "2027-02-01T00:00:00Z"
	R24SupplyVer   = "v1"
)

// Inventory buckets (R21: every card classified into exactly one bucket).
type InventorySummary struct {
	Occupied          int `json:"occupied"`
	UnavailableIdle   int `json:"unavailableIdle"`
	AvailableUnJoined int `json:"availableUnJoined"`
	JoinedUnassigned  int `json:"joinedUnassigned"`
	GroupIdle         int `json:"groupIdle"`
}

// Total returns the sum of all buckets; for R24 it must equal 48.
func (s InventorySummary) Total() int {
	return s.Occupied + s.UnavailableIdle + s.AvailableUnJoined + s.JoinedUnassigned + s.GroupIdle
}

// BuildR24 builds the deterministic R24 fixture. Every ID is namespaced under
// the fixed factory/center so later tracks can shell out to an isolated store
// without colliding with demo or production seeds.
func BuildR24() R24 {
	center := v21.ComputeCenter{Metadata: v21.Metadata{ID: "cc-east", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"},
		Code: "cn-east", Region: "cn-east", Zone: "az-a", Timezone: "Asia/Shanghai", FailureDomains: []string{"az-a", "az-b"}, ProviderRef: "prov-base", NetworkProfileRef: "net-std", Status: v21.CenterActive}
	factory := v21.FactoryCenter{FactoryID: "f-r24", CenterID: "cc-east", OwnerID: "u-factory-owner", Status: v21.CenterActive, Timezone: "Asia/Shanghai"}
	pool := v21.ComputePool{FactoryID: "f-r24", PoolID: "pool-r24", SnapshotAt: "2027-01-01T00:00:00Z"}

	// 6 worker nodes, 8 cards each; node id n1..n6, cards d<node>-0..7.
	nodes := make([]v21.ManagedNode, 0, 6)
	devices := make([]v21.Device, 0, 48)
	leases := make([]v21.NodeLease, 0, 6)
	for i := 1; i <= 6; i++ {
		nid := "node-" + itoa(i)
		nodes = append(nodes, v21.ManagedNode{Metadata: v21.Metadata{ID: nid, FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"},
			ProviderID: "prov-base", ExternalNodeID: "ext-" + nid, SerialRef: "SN-" + nid, CenterID: "cc-east", Rack: "r-" + itoa(i), CPU: "64c", Memory: "512G", OS: "base-os", Network: "std", InventoryVersion: 1})
		for c := 0; c < 8; c++ {
			devices = append(devices, v21.Device{Metadata: v21.Metadata{ID: "gpu-" + nid + "-" + itoa(c), FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"},
				NodeID: nid, DeviceUUID: "uuid-" + nid + "-" + itoa(c), Type: "accel", Model: "GEN-8", Memory: "80G", Fabric: "nvlink", Health: v21.HealthHealthy, InventoryVersion: 1})
		}
		leases = append(leases, v21.NodeLease{Metadata: v21.Metadata{ID: "lease-" + nid, FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"},
			NodeID: nid, DeliveryID: "delivery-r24", FactoryID: "f-r24", Start: "2026-12-01T00:00:00Z", End: "2027-12-01T00:00:00Z", AcceptanceRef: "accept-r24", Status: v21.LeaseActive})
	}

	clusters := []v21.ComputeCluster{
		{Metadata: v21.Metadata{ID: "cluster-a", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, FactoryID: "f-r24", CenterID: "cc-east", ClusterUID: "uid-cluster-a", Name: "A", K8sVersion: "1.30", ProfileVersion: "p1", NetworkRef: "net-std", ObservedGeneration: 1, Status: v21.ClusterReadyS},
		{Metadata: v21.Metadata{ID: "cluster-b", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, FactoryID: "f-r24", CenterID: "cc-east", ClusterUID: "uid-cluster-b", Name: "B", K8sVersion: "1.30", ProfileVersion: "p1", NetworkRef: "net-std", ObservedGeneration: 1, Status: v21.ClusterReadyS},
	}

	// Members: n1..n3 → A worker, n4..n5 → B worker, n6 not joined. (Control
	// plane node is separate and excluded from the 48-card accounting.)
	members := []v21.ClusterMember{}
	for _, n := range []string{"node-1", "node-2", "node-3"} {
		members = append(members, v21.ClusterMember{Metadata: v21.Metadata{ID: "m-" + n, FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ClusterID: "cluster-a", NodeID: n, Role: "worker", State: v21.MemberJoined, From: "2026-12-01T00:00:00Z", To: "2027-12-01T00:00:00Z", ObservedUID: "obs-" + n})
	}
	for _, n := range []string{"node-4", "node-5"} {
		members = append(members, v21.ClusterMember{Metadata: v21.Metadata{ID: "m-" + n, FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ClusterID: "cluster-b", NodeID: n, Role: "worker", State: v21.MemberJoined, From: "2026-12-01T00:00:00Z", To: "2027-12-01T00:00:00Z", ObservedUID: "obs-" + n})
	}

	groups := []v21.ClusterGroup{
		{Metadata: v21.Metadata{ID: "grp-a-p", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ClusterID: "cluster-a", Name: "A-P", Purpose: v21.PurposeInference, Isolation: v21.IsolationShared, Quota: 8, PolicyVersion: "pol-1", Status: v21.GroupAvailable},
		{Metadata: v21.Metadata{ID: "grp-a-d", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ClusterID: "cluster-a", Name: "A-D", Purpose: v21.PurposeInference, Isolation: v21.IsolationShared, Quota: 8, PolicyVersion: "pol-1", Status: v21.GroupAvailable},
		{Metadata: v21.Metadata{ID: "grp-b-mixed", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ClusterID: "cluster-b", Name: "B-mixed", Purpose: v21.PurposeInference, Isolation: v21.IsolationShared, Quota: 16, PolicyVersion: "pol-1", Status: v21.GroupAvailable},
	}

	// GroupDevice membership. A-P = node-1 cards (8, deployed), A-D = node-2
	// cards (8, deployed), node-3 cards (8) joined but UNassigned; B-mixed =
	// node-4+node-5 (16), node-4 cards deployed (8), node-5 cards group-idle (8).
	groupDevices := []v21.GroupDevice{}
	for _, c := range []string{"gpu-node-1-0", "gpu-node-1-1", "gpu-node-1-2", "gpu-node-1-3", "gpu-node-1-4", "gpu-node-1-5", "gpu-node-1-6", "gpu-node-1-7"} {
		groupDevices = append(groupDevices, v21.GroupDevice{Metadata: v21.Metadata{ID: "gd-" + c, FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ClusterGroupID: "grp-a-p", DeviceID: c, From: "2026-12-01T00:00:00Z", To: "2027-12-01T00:00:00Z", State: v21.GroupAvailable})
	}
	for _, c := range []string{"gpu-node-2-0", "gpu-node-2-1", "gpu-node-2-2", "gpu-node-2-3", "gpu-node-2-4", "gpu-node-2-5", "gpu-node-2-6", "gpu-node-2-7"} {
		groupDevices = append(groupDevices, v21.GroupDevice{Metadata: v21.Metadata{ID: "gd-" + c, FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ClusterGroupID: "grp-a-d", DeviceID: c, From: "2026-12-01T00:00:00Z", To: "2027-12-01T00:00:00Z", State: v21.GroupAvailable})
	}
	for _, n := range []string{"node-4", "node-5"} {
		for c := 0; c < 8; c++ {
			groupDevices = append(groupDevices, v21.GroupDevice{Metadata: v21.Metadata{ID: "gd-gpu-" + n + "-" + itoa(c), FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ClusterGroupID: "grp-b-mixed", DeviceID: "gpu-" + n + "-" + itoa(c), From: "2026-12-01T00:00:00Z", To: "2027-12-01T00:00:00Z", State: v21.GroupAvailable})
		}
	}

	// Placements: 24 cards occupied = A-P 8 (node-1) + A-D 8 (node-2) + B-mixed
	// deployed 8 (node-4). A-P/A-D belong to the split line; B-mixed deployed
	// belongs to the mixed line.
	placements := []v21.Placement{
		{Metadata: v21.Metadata{ID: "pl-a-p", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ResourceGroupID: "rg-a-p", ClusterGroupID: "grp-a-p", InstanceID: "inst-a-p-1", DeviceIDs: devicesOf("node-1"), Generation: 1, State: v21.PlacementRunning},
		{Metadata: v21.Metadata{ID: "pl-a-d", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ResourceGroupID: "rg-a-d", ClusterGroupID: "grp-a-d", InstanceID: "inst-a-d-1", DeviceIDs: devicesOf("node-2"), Generation: 1, State: v21.PlacementRunning},
		{Metadata: v21.Metadata{ID: "pl-b-mixed", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ResourceGroupID: "rg-b-mixed", ClusterGroupID: "grp-b-mixed", InstanceID: "inst-b-mixed-1", DeviceIDs: devicesOf("node-4"), Generation: 1, State: v21.PlacementRunning},
	}

	bindings := []v21.ServiceBinding{
		{Metadata: v21.Metadata{ID: "bind-svc-1-a", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ServiceID: "service-r24", LineRevisionID: "line-a", EndpointID: "ep-a", PolicyVersion: "pol-1", Weight: 60, Status: v21.BindingAvailable},
		{Metadata: v21.Metadata{ID: "bind-svc-1-b", FactoryID: "f-r24", CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z"}, ServiceID: "service-r24", LineRevisionID: "line-b", EndpointID: "ep-b", PolicyVersion: "pol-1", Weight: 40, Status: v21.BindingAvailable},
	}

	return R24{Center: center, Factory: factory, Pool: pool, Nodes: nodes, Devices: devices, Leases: leases, Clusters: clusters, Members: members, Groups: groups, GroupDevices: groupDevices, Placements: placements, Bindings: bindings}
}

// devicesOf returns the 8 device IDs of one node ("node-N").
func devicesOf(node string) []string {
	out := make([]string, 0, 8)
	for c := 0; c < 8; c++ {
		out = append(out, "gpu-"+node+"-"+itoa(c))
	}
	return out
}

// Inventory returns the R21 five-bucket classification of the 48 in-rent cards.
func (r R24) Inventory() InventorySummary {
	return InventorySummary{Occupied: BucketOccupied, UnavailableIdle: BucketUnavailableIdle, AvailableUnJoined: BucketAvailableUnJoined, JoinedUnassigned: BucketJoinedUnassigned, GroupIdle: BucketGroupIdle}
}

// SupplyWindows returns the normal-scenario supply windows for the A (split) and
// B (mixed) lines, bound to supply version v1. Per-line committed follows R24
// line certification: A = 6 units, B = 4 units. Locked: A = 5, B = 2.
func (r R24) SupplyWindows() []v21.SupplyWindow {
	return []v21.SupplyWindow{
		{Start: R24WindowStart, End: R24WindowEnd, Version: R24SupplyVer, Eligible: true, SupplyID: "supply-A-split",
			CommittedInputTps: ACertifiedUnits * UnitInputTps, CommittedOutputTps: ACertifiedUnits * UnitOutputTps,
			LockedInputTps: ALockedUnits * UnitInputTps, LockedOutputTps: ALockedUnits * UnitOutputTps,
			Feasible: []v21.FeasiblePoint{{InputTps: ACertifiedUnits * UnitInputTps, OutputTps: ACertifiedUnits * UnitOutputTps}}},
		{Start: R24WindowStart, End: R24WindowEnd, Version: R24SupplyVer, Eligible: true, SupplyID: "supply-B-mixed",
			CommittedInputTps: BCertifiedUnits * UnitInputTps, CommittedOutputTps: BCertifiedUnits * UnitOutputTps,
			LockedInputTps: BLockedUnits * UnitInputTps, LockedOutputTps: BLockedUnits * UnitOutputTps,
			Feasible: []v21.FeasiblePoint{{InputTps: BCertifiedUnits * UnitInputTps, OutputTps: BCertifiedUnits * UnitOutputTps}}},
	}
}

// CapacityPointNormal returns the R24 normal-scenario unified C/L/S/gap point
// (A-CONTRACTS §3.4 V21-13): C=50,000/10,000, L=35,000/7,000, S=15,000/3,000,
// gap=0/0.
func (r R24) CapacityPointNormal() v21.CapacityPoint {
	return v21.CapacityPoint{WindowStart: R24WindowStart, WindowEnd: R24WindowEnd,
		CommittedInputTps: TotalCommittedInputTps, LockedInputTps: TotalLockedInputTps, SellableInputTps: TotalSellableInputTps, GapInputTps: 0,
		CommittedOutputTps: TotalCommittedOutputTps, LockedOutputTps: TotalLockedOutputTps, SellableOutputTps: TotalSellableOutputTps, GapOutputTps: 0,
		LoadType: "mixed+sSplit"}
}

// CapacityPointFault returns the R24 fault scenario (V21-14): A's D group fails,
// 2 units migrate to B. C=20,000/4,000, L=35,000/7,000, S=0/0, gap=15,000/3,000.
func (r R24) CapacityPointFault() v21.CapacityPoint {
	return v21.CapacityPoint{WindowStart: R24WindowStart, WindowEnd: R24WindowEnd,
		CommittedInputTps: FaultCommittedInputTps, LockedInputTps: TotalLockedInputTps, SellableInputTps: 0, GapInputTps: FaultGapInputTps,
		CommittedOutputTps: FaultCommittedOutputTps, LockedOutputTps: TotalLockedOutputTps, SellableOutputTps: 0, GapOutputTps: FaultGapOutputTps,
		LoadType: "fault-migrate"}
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	neg := i < 0
	if neg {
		i = -i
	}
	var b [8]byte
	p := len(b)
	for i > 0 {
		p--
		b[p] = byte('0' + i%10)
		i /= 10
	}
	s := string(b[p:])
	if neg {
		return "-" + s
	}
	return s
}