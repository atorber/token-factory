package gateway

import "testing"

func TestPublishedGate(t *testing.T) {
	targets := []ServiceTarget{
		{EndpointID: "ep-ok", Status: "available", Weight: 10},
		{EndpointID: "ep-drain", Status: "draining", Weight: 10}, // weight irrelevant when draining
		{EndpointID: "ep-off", Status: "offline", Weight: 10},
		{EndpointID: "ep-pending", Status: "pending_verify", Weight: 10},
		{EndpointID: "ep-zero", Status: "available", Weight: 0}, // 权重 0 不接新请求
	}
	got := Published(targets)
	if len(got) != 1 || got[0].EndpointID != "ep-ok" {
		t.Fatalf("published = %+v", got)
	}
}

func TestDistinctSuppliesAndCount(t *testing.T) {
	targets := []ServiceTarget{
		{EndpointID: "ep-a", SupplyID: "sup-1", ClusterID: "c1", Status: "available", Weight: 20},
		{EndpointID: "ep-b", SupplyID: "sup-1", ClusterID: "c2", Status: "available", Weight: 5}, // same supply
		{EndpointID: "ep-c", SupplyID: "sup-2", ClusterID: "c2", Status: "available", Weight: 10},
		{EndpointID: "ep-d", SupplyID: "", ClusterID: "c3", Status: "available", Weight: 10}, // identity not established
	}
	dist := DistinctSupplies(Published(targets))
	// sup-1 (kept highest weight 20), sup-2, and the empty-supply entry never dedups
	if len(dist) != 3 {
		t.Fatalf("distinct supplies = %+v", dist)
	}
	if CountDistinctSupplies(targets) != 3 {
		t.Fatalf("count = %d", CountDistinctSupplies(targets))
	}
}

func TestSelectTargetWeightedAndTrace(t *testing.T) {
	targets := []ServiceTarget{
		{ServiceID: "svc", EndpointID: "ep-a", SupplyID: "sup-1", ClusterID: "c1", Status: "available", Weight: 1, Model: "m"},
		{ServiceID: "svc", EndpointID: "ep-b", SupplyID: "sup-2", ClusterID: "c2", Status: "available", Weight: 3, Model: "m"},
		{ServiceID: "svc", EndpointID: "ep-d", SupplyID: "", ClusterID: "c1", Status: "draining", Weight: 99},
	}
	// rng=0 picks the first weighted supply (sup-1, weight 1)
	chosen, trace := SelectTarget(targets, func(n int) int { return 0 })
	if chosen.SupplyID != "sup-1" || chosen.EndpointID != "ep-a" {
		t.Fatalf("chosen = %+v", chosen)
	}
	if !trace.CrossCluster || trace.SupplyCount != 2 || trace.TargetCount != 2 {
		t.Fatalf("trace = %+v", trace)
	}
	if trace.ChosenSupply != "sup-1" {
		t.Fatalf("trace chosen supply = %q", trace.ChosenSupply)
	}

	// rng=2 lands on sup-2 (cumulative: sup-1=1, sup-2=1+3=4)
	chosen2, _ := SelectTarget(targets, func(n int) int { return 2 })
	if chosen2.SupplyID != "sup-2" {
		t.Fatalf("chosen2 = %+v", chosen2)
	}
}

func TestClusterTargetsCrossCluster(t *testing.T) {
	targets := []ServiceTarget{
		{EndpointID: "ep-a", ClusterID: "c1", Status: "available", Weight: 10},
		{EndpointID: "ep-b", ClusterID: "c2", Status: "available", Weight: 10},
	}
	clusters := ClusterTargets(targets)
	if len(clusters) != 2 || len(clusters["c1"]) != 1 || len(clusters["c2"]) != 1 {
		t.Fatalf("clusters = %+v", clusters)
	}
}

func TestDesignatedModelGuard(t *testing.T) {
	if ok, _ := DesignatedModelOK("designated", "m1", "m1", nil); !ok {
		t.Fatal("designated same model must pass")
	}
	if ok, _ := DesignatedModelOK("designated", "m1", "m2", nil); ok {
		t.Fatal("designated model switch must be refused")
	}
	if ok, _ := DesignatedModelOK("smart", "", "m2", map[string]bool{"m1": true, "m2": true}); !ok {
		t.Fatal("smart in authorized set must pass")
	}
	if ok, _ := DesignatedModelOK("smart", "", "m3", map[string]bool{"m1": true}); ok {
		t.Fatal("smart outside authorized set must be refused")
	}
}
