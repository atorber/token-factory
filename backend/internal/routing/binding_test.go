package routing

import (
	"testing"

	"token-factory/internal/v21"
)

func TestServiceBindingPublishProbeDrain(t *testing.T) {
	b := ServiceBinding{ServiceID: "svc", EndpointID: "ep-a", LineRevisionID: "rev-1", PolicyVersion: "p1", Weight: 10, Status: v21.BindingPending}
	if b.AcceptsNew() {
		t.Fatal("pending binding must not accept new requests")
	}
	b = b.Publish("t1")
	if !b.AcceptsNew() || b.Status != v21.BindingAvailable || b.HealthAt != "t1" {
		t.Fatalf("published binding = %+v", b)
	}
	// Unhealthy probe drains it (weight 0, no new requests).
	b = b.Probe(false, "t2")
	if b.AcceptsNew() || b.Status != v21.BindingDraining || b.Weight != 0 {
		t.Fatalf("drained binding = %+v", b)
	}
	// Recheck pass restores availability.
	b = b.Probe(true, "t3")
	if !b.AcceptsNew() || b.Weight < 1 {
		t.Fatalf("rechecked binding = %+v", b)
	}
}

func TestPublishedEndpointsGate(t *testing.T) {
	bs := []ServiceBinding{
		{ServiceID: "svc", EndpointID: "ep-a", Weight: 5, Status: v21.BindingAvailable},
		{ServiceID: "svc", EndpointID: "ep-b", Weight: 0, Status: v21.BindingAvailable}, // weight 0
		{ServiceID: "svc", EndpointID: "ep-c", Weight: 5, Status: v21.BindingDraining},
		{ServiceID: "svc", EndpointID: "ep-d", Weight: 5, Status: v21.BindingOffline},
	}
	pub := PublishedEndpoints(bs)
	if len(pub) != 1 || pub[0].EndpointID != "ep-a" {
		t.Fatalf("published = %+v, want only ep-a (weight>0 && available)", pub)
	}
}

func TestRollbackKeepsOldVersionAvailable(t *testing.T) {
	bs := []ServiceBinding{
		{ServiceID: "svc", EndpointID: "ep-old", Weight: 5, Status: v21.BindingAvailable},
		{ServiceID: "svc", EndpointID: "ep-new", Weight: 5, Status: v21.BindingAvailable},
	}
	out := RollbackBindings(bs, "ep-new", "t9")
	if out[1].Status != v21.BindingDraining || out[1].Weight != 0 {
		t.Fatalf("failed new endpoint must drain, got %+v", out[1])
	}
	if out[0].Status != v21.BindingAvailable || !out[0].AcceptsNew() {
		t.Fatal("old available version must stay available after rollback")
	}
}

func TestResolveSuppliesAndSharedBottleneck(t *testing.T) {
	placements := map[string]EndpointSupply{
		"ep-a": {EndpointID: "ep-a", LineRevisionID: "rev-1", SupplyID: "phys-1", BottleneckID: "bb-1"},
		"ep-b": {EndpointID: "ep-b", LineRevisionID: "rev-2", SupplyID: "phys-2", BottleneckID: "bb-1"},
		"ep-c": {EndpointID: "ep-c", LineRevisionID: "rev-3", SupplyID: "phys-3"},
	}
	bs := []ServiceBinding{
		{ServiceID: "svc", EndpointID: "ep-a", LineRevisionID: "rev-1"},
		{ServiceID: "svc", EndpointID: "ep-b", LineRevisionID: "rev-2"},
		{ServiceID: "svc", EndpointID: "ep-c", LineRevisionID: "rev-3"},
		{ServiceID: "svc", EndpointID: "ep-unknown"},
	}
	supplies := ResolveSupplies(bs, placements)
	if len(supplies) != 4 {
		t.Fatalf("supplies = %d, want 4", len(supplies))
	}
	if supplies[3].SupplyID != "" {
		t.Fatalf("unresolved endpoint must carry empty SupplyID, got %q", supplies[3].SupplyID)
	}
	groups := SharedBottleneckGroups(supplies)
	if len(groups) != 1 || groups[0].BottleneckID != "bb-1" {
		t.Fatalf("groups = %+v, want one bb-1", groups)
	}
	if len(groups[0].SupplyIDs) != 2 {
		t.Fatalf("bb-1 supplyIDs = %v, want phys-1 + phys-2", groups[0].SupplyIDs)
	}
}

func TestBuildSupplyWindowEmptySupplyIneligible(t *testing.T) {
	w := BuildSupplyWindow(EndpointSupply{EndpointID: "ep", SupplyID: ""}, "a", "b", "v1", true, 100, 10, 0, 0, nil)
	if w.Eligible {
		t.Fatal("empty SupplyID must make the window ineligible")
	}
	// Resolved supply carries through the identity + committed authority.
	res := EndpointSupply{EndpointID: "ep", SupplyID: "phys-1", BottleneckID: "bb-1"}
	w = BuildSupplyWindow(res, "a", "b", "v3", true, 50000, 10000, 35000, 7000, []v21.FeasiblePoint{{InputTps: 50000, OutputTps: 10000}})
	if !w.SamePhysicalAllocation(v21.SupplyWindow{SupplyID: "phys-1"}) {
		t.Fatal("resolved supply must expose a stable physical allocation identity")
	}
	if w.Version != "v3" || !w.Eligible {
		t.Fatalf("window = %+v", w)
	}
	// Frozen dedup rule: same supplyId over overlapping time cannot both sell.
	o := w
	o.Start = "a"
	o.End = "b"
	if d := w.ParallelDecision(o); d.OK {
		t.Fatal("same supplyId overlapping window must be rejected as double-sell")
	}
}

func TestCommonBudgetAggregatesSharedGroup(t *testing.T) {
	supplies := []EndpointSupply{
		{SupplyID: "phys-1", BottleneckID: "bb-1"},
		{SupplyID: "phys-2", BottleneckID: "bb-1"},
	}
	ci, co, li, lo := CommonBudget(supplies,
		map[string]comCapacity{"phys-1": {In: 30000, Out: 6000}, "phys-2": {In: 20000, Out: 4000}},
		map[string]comCapacity{"phys-1": {In: 25000, Out: 5000}, "phys-2": {In: 10000, Out: 2000}},
	)
	if ci != 50000 || co != 10000 || li != 35000 || lo != 7000 {
		t.Fatalf("common budget = (%d,%d)/(%d,%d), want (50000,10000)/(35000,7000)", ci, co, li, lo)
	}
}

func TestModelSwitchAllowedDesignatedNoSwitch(t *testing.T) {
	if ok, reason := ModelSwitchAllowed("designated", "model-x", "model-x", nil); !ok {
		t.Fatalf("same model must be allowed: %s", reason)
	}
	if ok, reason := ModelSwitchAllowed("designated", "model-x", "model-y", nil); ok {
		t.Fatal("designated product must not switch to a different model")
	} else if reason == "" {
		t.Fatal("refusal must carry a reason")
	}
	// Smart switches only within the authorized set.
	authSet := map[string]bool{"m1": true, "m2": true}
	if ok, _ := ModelSwitchAllowed("smart", "", "m1", authSet); !ok {
		t.Fatal("authorized model must be allowed")
	}
	if ok, _ := ModelSwitchAllowed("smart", "", "m3", authSet); ok {
		t.Fatal("model outside the authorized set must be refused")
	}
	if ok, _ := ModelSwitchAllowed("bogus", "", "m1", authSet); ok {
		t.Fatal("unknown product kind must be refused")
	}
}

func TestFilterSameModelDesignated(t *testing.T) {
	allowed, excluded := FilterSameModelDesignated("model-x", []CandidateModel{
		{EndpointID: "ep-a", Model: "model-x"},
		{EndpointID: "ep-b", Model: "model-y"},
	})
	if len(allowed) != 1 || allowed[0].EndpointID != "ep-a" {
		t.Fatalf("allowed = %+v", allowed)
	}
	if len(excluded) != 1 || excluded[0].Stage != stageModel {
		t.Fatalf("excluded = %+v", excluded)
	}
}
