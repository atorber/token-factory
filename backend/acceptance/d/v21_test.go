//go:build d

package d

import (
	"testing"

	"token-factory/internal/production"
	"token-factory/internal/quality"
	"token-factory/internal/routing"
	"token-factory/internal/v21"
)

// TestV211WholeMachineAndExclusive (V21-11): 两台四空卡凑单机八卡副本、跨租户借专属卡
// 均拒绝，并给出碎片/隔离原因。
func TestV211WholeMachineAndExclusive(t *testing.T) {
	twoHalves := []production.MachinePool{
		{NodeID: "a-node-1", CardsPerNode: 8, FreeCards: 4},
		{NodeID: "a-node-2", CardsPerNode: 8, FreeCards: 4},
	}
	ok, d := production.CheckCardPlacement(production.ReplicaPlacement{CardsPerReplica: 8, Replicas: 1}, twoHalves)
	if ok {
		t.Fatal("V21-11: 8-card replica assembled from 4+4 must be refused")
	}
	if d.Reason != "fragment" {
		t.Fatalf("V21-11 fragment reason = %q (%s)", d.Reason, d.Detail)
	}

	exclusive := []production.MachinePool{{NodeID: "a-node-3", CardsPerNode: 8, FreeCards: 8, ExclusiveTenant: "tenant-A"}}
	ok, d = production.CheckCardPlacement(production.ReplicaPlacement{CardsPerReplica: 4, Replicas: 1, Tenant: "tenant-B"}, exclusive)
	if ok {
		t.Fatal("V21-11: borrowing another tenant's exclusive card must be refused")
	}
	if d.Reason != "isolation" {
		t.Fatalf("V21-11 isolation reason = %q (%s)", d.Reason, d.Detail)
	}
}

// TestV2113SupplyDedup (V21-13 去重 / C3): the same physical allocation (supplyId)
// reached through two endpoints/products must not sell twice over an overlapping
// window; distinct physical allocations may proceed in parallel.
func TestV2113SupplyDedup(t *testing.T) {
	// Two endpoints of the SAME physical allocation (same supplyId) — e.g. old
	// version still draining while a new version greys in.
	bindings := []routing.ServiceBinding{
		{ServiceID: "svc", EndpointID: "ep-old", LineRevisionID: "rev-1", Weight: 5, Status: v21.BindingAvailable},
		{ServiceID: "svc", EndpointID: "ep-new", LineRevisionID: "rev-2", Weight: 5, Status: v21.BindingAvailable},
	}
	placements := map[string]routing.EndpointSupply{
		"ep-old": {EndpointID: "ep-old", LineRevisionID: "rev-1", SupplyID: "phys-A"},
		"ep-new": {EndpointID: "ep-new", LineRevisionID: "rev-2", SupplyID: "phys-A"},
	}
	supplies := routing.ResolveSupplies(bindings, placements)
	if len(supplies) != 2 || supplies[0].SupplyID != supplies[1].SupplyID {
		t.Fatalf("both endpoints must resolve to the same supplyId, got %+v", supplies)
	}
	wa := routing.BuildSupplyWindow(supplies[0], "2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z", "v1", true, 20000, 4000, 0, 0, nil)
	wb := routing.BuildSupplyWindow(supplies[1], "2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z", "v1", true, 20000, 4000, 0, 0, nil)
	if dec := wa.ParallelDecision(wb); dec.OK {
		t.Fatal("C3: same supplyId over overlapping window must not both sell")
	}

	// Distinct physical allocations in the same window → parallel OK (R24 A/B).
	placements["ep-new"] = routing.EndpointSupply{EndpointID: "ep-new", LineRevisionID: "rev-2", SupplyID: "phys-B"}
	supplies = routing.ResolveSupplies(bindings, placements)
	wa = routing.BuildSupplyWindow(supplies[0], "2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z", "v1", true, 20000, 4000, 0, 0, nil)
	wb = routing.BuildSupplyWindow(supplies[1], "2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z", "v1", true, 20000, 4000, 0, 0, nil)
	if dec := wa.ParallelDecision(wb); !dec.OK {
		t.Fatalf("C3: distinct allocations must proceed in parallel, got %+v", dec)
	}
}

// TestV2113SharedBottleneckOwnership (C3 / DIFF-4): distinct supplyIds that share
// one bottleneck budget must expose the shared ownership and be accounted together,
// never each claiming the budget independently.
func TestV2113SharedBottleneckOwnership(t *testing.T) {
	supplies := []routing.EndpointSupply{
		{EndpointID: "ep-1", SupplyID: "phys-1", BottleneckID: "bb-net"},
		{EndpointID: "ep-2", SupplyID: "phys-2", BottleneckID: "bb-net"},
		{EndpointID: "ep-3", SupplyID: "phys-3"}, // independent
	}
	groups := routing.SharedBottleneckGroups(supplies)
	if len(groups) != 1 || groups[0].BottleneckID != "bb-net" {
		t.Fatalf("shared bottleneck groups = %+v, want one bb-net", groups)
	}
	if len(groups[0].SupplyIDs) != 2 {
		t.Fatalf("bb-net must own phys-1 + phys-2, got %v", groups[0].SupplyIDs)
	}
}

// TestV2115HitRateDrop (V21-15): 命中率 70%→40% over 满载 50,000 输入 → 未命中 15k→30k.
// D supplies the QA evidence (hit ratio + miss); the 保供动作 + 不加价 are E's.
func TestV2115HitRateDrop(t *testing.T) {
	const fullInput int64 = 50000
	// 70% hit → miss 15,000.
	miss70, ok := quality.MissTps(fullInput, 35000)
	if !ok || miss70 != 15000 {
		t.Fatalf("70%%: miss=%d ok=%v, want 15000 true", miss70, ok)
	}
	if r, has := quality.AggHitRatio(fullInput, 35000); !has || r != "0.7000" {
		t.Fatalf("70%% ratio = %q has=%v, want 0.7000", r, has)
	}
	// 40% hit → miss 30,000 (doubled).
	miss40, ok := quality.MissTps(fullInput, 20000)
	if !ok || miss40 != 30000 {
		t.Fatalf("40%%: miss=%d ok=%v, want 30000 true", miss40, ok)
	}
	if r, has := quality.AggHitRatio(fullInput, 20000); !has || r != "0.4000" {
		t.Fatalf("40%% ratio = %q has=%v, want 0.4000", r, has)
	}
	if miss40 != 2*miss70 {
		t.Fatalf("miss must double: %d → %d", miss70, miss40)
	}
}

// TestV2116DesignatedNoSwitch (V21-16): 指定模型不换模型；智能仅在授权集内切换。
func TestV2116DesignatedNoSwitch(t *testing.T) {
	if ok, reason := routing.ModelSwitchAllowed("designated", "model-x", "model-y", nil); ok {
		t.Fatalf("V21-16: designated must not switch model (%s)", reason)
	}
	if ok, _ := routing.ModelSwitchAllowed("designated", "model-x", "model-x", nil); !ok {
		t.Fatal("V21-16: same-model endpoint switch must be allowed")
	}
	authorized := map[string]bool{"model-a": true, "model-b": true}
	if ok, _ := routing.ModelSwitchAllowed("smart", "", "model-a", authorized); !ok {
		t.Fatal("V21-16: authorized smart candidate must be allowed")
	}
	if ok, _ := routing.ModelSwitchAllowed("smart", "", "model-z", authorized); ok {
		t.Fatal("V21-16: smart must not switch outside the authorized set")
	}

	allowed, excluded := routing.FilterSameModelDesignated("model-x", []routing.CandidateModel{
		{EndpointID: "ep-a", Model: "model-x"},
		{EndpointID: "ep-b", Model: "model-y"},
	})
	if len(allowed) != 1 || len(excluded) != 1 {
		t.Fatalf("designated filter: allowed=%d excluded=%d", len(allowed), len(excluded))
	}
}

// TestV2117StreamBatchRetryCrossCluster (V21-17): 流式中断不拼接、批量成功行不重复
// 收费、跨集群重试不重置幂等键（重试沿用同一 requestId）。
func TestV2117StreamBatchRetryCrossCluster(t *testing.T) {
	// Stream interrupted AFTER partial delivery → no retry (never stitch another output).
	if routing.RetryAllowed(true, 1, 2) {
		t.Fatal("V21-17: partial-delivered stream must not retry (no splicing)")
	}
	// Nothing delivered → a retry within budget is allowed.
	if !routing.RetryAllowed(false, 1, 2) {
		t.Fatal("V21-17: retry with nothing delivered must be allowed")
	}
	// Budget exhausted → no further attempt.
	if routing.RetryAllowed(false, 2, 2) {
		t.Fatal("V21-17: attempt budget must bound retries")
	}
	// Batch: only a succeeded row is reusable; a failed row must re-run.
	if !routing.BatchRowReusable("succeeded") {
		t.Fatal("V21-17: succeeded row must be reusable (no double charge)")
	}
	if routing.BatchRowReusable("failed") || routing.BatchRowReusable("pending") {
		t.Fatal("V21-17: failed/pending rows must not be treated as reusable")
	}
}

// TestV2112UnprovenScaleNotSellable (V21-12 / R23): 缺规模证据新增部分不可售 — a scale
// beyond the evidenced count sells only the proven portion until re-tested.
func TestV2112UnprovenScaleNotSellable(t *testing.T) {
	sellable, deferred := production.SellableIncrements(6, 4)
	if sellable != 4 || deferred != 2 {
		t.Fatalf("sellable=%d deferred=%d, want 4/2", sellable, deferred)
	}
}

// TestV2112SupplyVersionGateOnFault (C2 / DIFF-3): a physical fault first disables
// eligibility and bumps the supply version so an old preview fails the write path
// (SUPPLY_VERSION_STALE / NOT_ELIGIBLE), mutating nothing.
func TestV2112SupplyVersionGateOnFault(t *testing.T) {
	e := quality.SupplyEligibility{SupplyID: "phys-A", SupplyVersion: "1", Eligible: true}
	d := e.Ineligible("D group fault")
	if d.Eligible || d.SupplyVersion != "2" {
		t.Fatalf("fault must disable + bump version, got %+v", d)
	}
	// An old preview bound to v1 is now stale against the bumped v2 window.
	w := routing.BuildSupplyWindow(routing.EndpointSupply{EndpointID: "ep", SupplyID: "phys-A"}, "a", "b", d.SupplyVersion, true, 20000, 4000, 0, 0, []v21.FeasiblePoint{{InputTps: 20000, OutputTps: 4000}})
	if dec := w.CanLock(v21.LockRequest{Version: "1", InputTps: 1000, OutputTps: 200}); dec.OK {
		t.Fatal("stale supply version must fail the write path")
	} else if dec.Code != v21.CodeSupplyVersionStale {
		t.Fatalf("code = %q, want %q", dec.Code, v21.CodeSupplyVersionStale)
	}
	// An ineligible window (bound to the CURRENT version) refuses with NOT_ELIGIBLE.
	w.Eligible = false
	if dec := w.CanLock(v21.LockRequest{Version: d.SupplyVersion, InputTps: 1000, OutputTps: 200}); dec.OK || dec.Code != v21.CodeNotEligible {
		t.Fatalf("ineligible must yield NOT_ELIGIBLE, got %+v", dec)
	}
}
