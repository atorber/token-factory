package clusters

import (
	"testing"

	"token-factory/internal/v21"
)

func newEnv(t *testing.T) (*Service, *MockCluster) {
	t.Helper()
	mc := NewMockCluster()
	svc := New(NewStore(), mc, WithClock(func() string { return "2026-01-01T00:00:00Z" }))
	return svc, mc
}

func readyCluster(t *testing.T, svc *Service, workerNodes []string, devicesPerNode []string) *Cluster {
	t.Helper()
	svc.RegisterNode("c0", "control", nil)
	for i, n := range workerNodes {
		svc.RegisterNode(n, "A100", devicesPerNode)
		_ = i
	}
	c, err := svc.CreateCluster(CreateClusterReq{Name: "k", K8sVersion: "1.30", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: workerNodes})
	if err != nil {
		t.Fatal(err)
	}
	if c.Status != v21.ClusterReadyS {
		t.Fatalf("expected ready cluster, got %s faults=%v", c.Status, c.Faults)
	}
	return c
}

func TestV2107_TwoClustersOneNodeOneWins(t *testing.T) {
	svc, _ := newEnv(t)
	svc.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})
	svc.RegisterNode("c0", "control", nil)
	svc.RegisterNode("c1", "control", nil)

	a, err := svc.CreateCluster(CreateClusterReq{Name: "A", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1"}})
	if err != nil {
		t.Fatal(err)
	}
	b, err := svc.CreateCluster(CreateClusterReq{Name: "B", ControlNodeIDs: []string{"c1"}, WorkerNodeIDs: []string{"n1"}})
	if err != nil {
		t.Fatal(err)
	}
	// n1 stays in cluster A (still occupied by A, never re-bound to B).
	var memberCluster string
	svc.Store().View(func(st *state) { memberCluster = st.MemberByNode["n1"] })
	if memberCluster == "" {
		t.Fatal("n1 lost its membership")
	}
	var owner string
	svc.Store().View(func(st *state) {
		if m := st.Members[memberCluster]; m != nil {
			owner = m.ClusterID
		}
	})
	if owner != a.ID {
		t.Fatalf("n1 owner cluster = %s, want %s", owner, a.ID)
	}
	if b.Status == v21.ClusterReadyS {
		t.Fatal("cluster B must not be ready (no worker joined)")
	}
}

func TestV2108_PartialJoinRestartReconcilesByUID(t *testing.T) {
	svc, mc := newEnv(t)
	svc.RegisterNode("n1", "A100", []string{"g1", "g2"})
	svc.RegisterNode("n2", "A100", []string{"g3", "g4"})
	mc.JoinFailures["n2"] = 1 // n2 join fails once → partial join

	c, err := svc.CreateCluster(CreateClusterReq{Name: "k", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1", "n2"}})
	if err != nil {
		t.Fatal(err)
	}
	if c.Status == v21.ClusterReadyS {
		t.Fatal("cluster should not be ready while a member is verify")
	}
	// Restart: snapshot the store, restore into a fresh store; the external
	// adapter (mc) survives the local crash.
	snap, _ := svc.Store().Snapshot()
	recovered := NewStore()
	if err := recovered.Restore(snap); err != nil {
		t.Fatal(err)
	}
	svc2 := New(recovered, mc, WithClock(func() string { return "2026-01-01T00:00:05Z" }))
	r, err := svc2.ReconcileCluster(c.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r.Status != v21.ClusterReadyS {
		t.Fatalf("expected ready after reconcile, got %s faults=%v", r.Status, r.Faults)
	}
	var count int
	recovered.View(func(st *state) { count = len(st.Clusters) })
	if count != 1 {
		t.Fatalf("reconcile must not create a second cluster, got %d", count)
	}
	// UID preserved.
	if r.ClusterUID != c.ClusterUID {
		t.Fatal("cluster UID changed across restart")
	}
}

func TestV2109_AddressConflictAndDevicePluginMissing(t *testing.T) {
	svc, _ := newEnv(t)
	svc.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})
	_, err := svc.CreateCluster(CreateClusterReq{Name: "k1", PodCIDR: "10.0.0.0/8", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1"}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.CreateCluster(CreateClusterReq{Name: "k2", PodCIDR: "10.0.0.0/8", ControlNodeIDs: []string{"c1"}, WorkerNodeIDs: []string{"n1"}})
	if err == nil {
		t.Fatal("expected address-segment conflict")
	}
	if ce, ok := err.(*ClusterError); !ok || ce.Code != v21.CodeProfileIncompatible {
		t.Fatalf("expected ProfileIncompatible, got %#v", err)
	}

	// Device plugin missing a card: cluster not ready, missing card not available.
	svc3, mc3 := newEnv(t)
	svc3.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})
	mc3.MissingCards["n1"] = []string{"g2"}
	c, err := svc3.CreateCluster(CreateClusterReq{Name: "k3", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1"}})
	if err != nil {
		t.Fatal(err)
	}
	if c.Status == v21.ClusterReadyS {
		t.Fatal("cluster with device-plugin missing card must not be ready")
	}
	if got := svc3.AvailableDevices(c.ID); len(got) != 0 {
		t.Fatalf("expected no available cards, got %v", got)
	}
}

func TestV2110_DoubleGroupSameCardAndAdjacentWindow(t *testing.T) {
	svc, _ := newEnv(t)
	c := readyCluster(t, svc, []string{"n1"}, []string{"g1", "g2"})
	g1, _ := svc.CreateGroup(c.ID, "gA", v21.PurposeInference, v21.IsolationShared, "", nil, 0)
	g2, _ := svc.CreateGroup(c.ID, "gB", v21.PurposeInference, v21.IsolationShared, "", nil, 0)
	// same card, same window: only one group wins.
	r1, err := svc.AssignDevices(g1.ID, []string{"g1"}, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	if !r1[0].OK {
		t.Fatalf("first group assign failed: %v", r1[0])
	}
	r2, err := svc.AssignDevices(g2.ID, []string{"g1"}, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	if r2[0].OK || r2[0].Reason == "" {
		t.Fatalf("second group must conflict, got %v", r2[0])
	}
	// Unassign (cleanup completed) then adjacent window: allowed.
	if _, err := svc.UnassignDevices(g1.ID, []string{"g1"}); err != nil {
		t.Fatal(err)
	}
	r3, err := svc.AssignDevices(g2.ID, []string{"g1"}, "2026-02-01T00:00:00Z", "2026-03-01T00:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	if !r3[0].OK {
		t.Fatalf("adjacent-window reassign after cleanup should succeed: %v", r3[0])
	}
}

func TestV2111_ReplicaSingleMachineAndCrossTenantExclusive(t *testing.T) {
	svc, _ := newEnv(t)
	svc.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})
	svc.RegisterNode("n2", "A100", []string{"g5", "g6", "g7", "g8"})
	c, err := svc.CreateCluster(CreateClusterReq{Name: "k", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1", "n2"}})
	if err != nil {
		t.Fatal(err)
	}
	if c.Status != v21.ClusterReadyS {
		t.Fatalf("expected ready, got %s %v", c.Status, c.Faults)
	}
	grp, _ := svc.CreateGroup(c.ID, "g", v21.PurposeInference, v21.IsolationShared, "", nil, 0)
	if _, err := svc.AssignDevices(grp.ID, []string{"g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8"}, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	// 8-card replica across two 4-card machines must be rejected (碎片).
	prev := svc.Preview(PlacementPreviewReq{ClusterGroupID: grp.ID, Machine: "A100", Roles: []RoleReq{{Role: "full", CardsPerReplica: 8, Replicas: 1}}})
	if len(prev.Conflicts) == 0 {
		t.Fatal("expected fragmented-replica conflict (two 4-card machines)")
	}
	// 4-card replica on ONE machine is fine.
	prev4 := svc.Preview(PlacementPreviewReq{ClusterGroupID: grp.ID, Machine: "A100", Roles: []RoleReq{{Role: "full", CardsPerReplica: 4, Replicas: 1}}})
	if len(prev4.Conflicts) != 0 || len(prev4.Suggestions) != 1 {
		t.Fatalf("expected single-machine 4-card to succeed, got conflicts=%v sugg=%v", prev4.Conflicts, prev4.Suggestions)
	}

	// Cross-tenant exclusive: a tenant-bound exclusive group rejects other tenants.
	ex, _ := svc.CreateGroup(c.ID, "ex", v21.PurposeInference, v21.IsolationExclusive, "t-1", nil, 0)
	if _, aerr := svc.AssignDevices(ex.ID, []string{"g1"}, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"); aerr != nil {
		t.Fatal(aerr)
	}
	prevX := svc.Preview(PlacementPreviewReq{ClusterGroupID: ex.ID, TenantRef: "t-2", Roles: []RoleReq{{Role: "full", CardsPerReplica: 1, Replicas: 1}}})
	if len(prevX.Conflicts) == 0 {
		t.Fatal("expected cross-tenant exclusive rejection")
	}
}

func TestDriftDetectionFreezesConflict(t *testing.T) {
	svc, _ := newEnv(t)
	c := readyCluster(t, svc, []string{"n1"}, []string{"g1", "g2"})
	// Observed reality reports a different device set than desired.
	drifted, err := svc.DetectDrift(c.ID, map[string][]string{"n1": {"g1", "g9"}})
	if err != nil {
		t.Fatal(err)
	}
	if !drifted {
		t.Fatal("expected drift to be detected")
	}
	got := svc.GetCluster(c.ID)
	if got.Drift == nil || len(got.Drift.Differences) == 0 {
		t.Fatal("drift difference not saved")
	}
	if got.Status != v21.ClusterDegraded {
		t.Fatalf("expected degraded on drift, got %s", got.Status)
	}
	// Member records must still reflect the DESIRED set (never overwritten).
	var workerCards []string
	for _, m := range svc.Members(c.ID) {
		if m.Role == "worker" {
			workerCards = m.Cards
		}
	}
	if len(workerCards) != 2 {
		t.Fatalf("desired member cards must not be overwritten by observed state, got %v", workerCards)
	}
	// Drift resolved clears the conflict.
	if _, err := svc.DetectDrift(c.ID, map[string][]string{"c0": {}, "n1": {"g1", "g2"}}); err != nil {
		t.Fatal(err)
	}
	if got := svc.GetCluster(c.ID); got.Drift != nil {
		t.Fatal("drift should be cleared after observed matches desired")
	}
}

func TestImpactPreviewBlocksUpgradeWhileDraining(t *testing.T) {
	svc, _ := newEnv(t)
	c := readyCluster(t, svc, []string{"n1"}, []string{"g1", "g2"})
	pre := svc.PreviewImpact(c.ID, "upgrade")
	if !pre.Safe {
		t.Fatal("upgrade should be safe before draining")
	}
	if _, err := svc.DrainNode(c.ID, "n1"); err != nil {
		t.Fatal(err)
	}
	pre = svc.PreviewImpact(c.ID, "upgrade")
	if pre.Safe {
		t.Fatal("upgrade should be unsafe while draining")
	}
}

func TestV2119C_UpgradeBlockedWhileDraining_RetireBlockedWithActiveGroup(t *testing.T) {
	svc, mc := newEnv(t)
	c := readyCluster(t, svc, []string{"n1"}, []string{"g1", "g2", "g3", "g4"})
	// Drain n1, then upgrade must be blocked.
	if _, err := svc.DrainNode(c.ID, "n1"); err != nil {
		t.Fatal(err)
	}
	_, err := svc.UpgradeCluster(c.ID, "1.31")
	if err == nil {
		t.Fatal("upgrade must be blocked while a member is draining")
	}
	if ce, ok := err.(*ClusterError); !ok || ce.Code != v21.CodeCapacityConflict {
		t.Fatalf("expected CapacityConflict, got %#v", err)
	}
	// Fresh cluster with active group device: retire blocked.
	svc2, _ := newEnv(t)
	c2 := readyCluster(t, svc2, []string{"n1"}, []string{"g1", "g2", "g3", "g4"})
	grp, _ := svc2.CreateGroup(c2.ID, "g", v21.PurposeInference, v21.IsolationShared, "", nil, 0)
	if _, err := svc2.AssignDevices(grp.ID, []string{"g1"}, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc2.RetireCluster(c2.ID); err == nil {
		t.Fatal("retire must be blocked with an active group device")
	}
	_ = mc
}
