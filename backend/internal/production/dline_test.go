package production

import (
	"strings"
	"testing"

	"token-factory/internal/domain"
)

func TestPinClusterSingleClusterConstraint(t *testing.T) {
	p := &LinePlacement{LineRevisionID: "rev-1", ClusterID: "cl-a", PlacementVersion: 1}
	if err := PinCluster(p, "cl-a"); err != nil {
		t.Fatalf("same cluster must be allowed: %v", err)
	}
	if err := PinCluster(p, "cl-b"); err == nil {
		t.Fatal("cross-cluster pin must be refused")
	} else if !strings.Contains(err.Error(), "new revision") {
		t.Fatalf("error should explain new-revision migration: %v", err)
	}
	if !MigrateClassification(p, "cl-b") {
		t.Fatal("cross-cluster must classify as needing a new revision")
	}
	if MigrateClassification(p, "cl-a") {
		t.Fatal("same cluster must not need a new revision")
	}
	// Fresh placement (no cluster) is free to pin any cluster.
	if err := PinCluster(nil, "cl-x"); err != nil {
		t.Fatalf("fresh pin should succeed: %v", err)
	}
}

func TestCheckCardPlacementWholeMachineNotTwoHalves(t *testing.T) {
	// R24-ish: two 8-card whole machines, each with 4 free → an 8-card replica
	// must not be assembled from 4+4.
	machines := []MachinePool{
		{NodeID: "n1", CardsPerNode: 8, FreeCards: 4},
		{NodeID: "n2", CardsPerNode: 8, FreeCards: 4},
	}
	ok, d := CheckCardPlacement(ReplicaPlacement{CardsPerReplica: 8, Replicas: 1}, machines)
	if ok {
		t.Fatal("8-card replica split 4+4 across two machines must be refused")
	}
	if d.Reason != "fragment" {
		t.Fatalf("reason = %q, want fragment (%s)", d.Reason, d.Detail)
	}
	// One machine with 8 free → allowed.
	oneFull := []MachinePool{{NodeID: "n1", CardsPerNode: 8, FreeCards: 8}}
	if ok, _ := CheckCardPlacement(ReplicaPlacement{CardsPerReplica: 8, Replicas: 1}, oneFull); !ok {
		t.Fatal("8 free on one machine must place a whole-machine replica")
	}
	// Cross-machine verified (explicit recipe + verified interconnect) lifts the
	// single-machine constraint.
	if ok, _ := CheckCardPlacement(ReplicaPlacement{CardsPerReplica: 8, Replicas: 1, CrossMachineVerified: true}, machines); !ok {
		t.Fatal("verified cross-machine parallel must be allowed")
	}
}

func TestCheckCardPlacementExclusiveNotBorrowable(t *testing.T) {
	// Exclusive to tenant-A, requested by tenant-B → refused even though idle.
	machines := []MachinePool{{NodeID: "n1", CardsPerNode: 8, FreeCards: 8, ExclusiveTenant: "tenant-A"}}
	ok, d := CheckCardPlacement(ReplicaPlacement{CardsPerReplica: 4, Replicas: 1, Tenant: "tenant-B"}, machines)
	if ok {
		t.Fatal("borrowing another tenant's exclusive card must be refused")
	}
	if d.Reason != "isolation" {
		t.Fatalf("reason = %q, want isolation", d.Reason)
	}
	// Same tenant → allowed.
	if ok, _ := CheckCardPlacement(ReplicaPlacement{CardsPerReplica: 4, Replicas: 1, Tenant: "tenant-A"}, machines); !ok {
		t.Fatal("same-tenant exclusive must be allowed")
	}
}

func TestCardPlacementRejectsNonPositive(t *testing.T) {
	if ok, _ := CheckCardPlacement(ReplicaPlacement{CardsPerReplica: 0, Replicas: 1}, []MachinePool{{NodeID: "n1", FreeCards: 8}}); ok {
		t.Fatal("zero cards per replica must be refused")
	}
}

func TestMixedLineUnitsNoPeakStitching(t *testing.T) {
	unit := WorkloadUnit{InputTps: 5000, OutputTps: 1000}
	// R24 B mixed 联测通过 4 单元: joint point 20,000 in / 4,000 out.
	pts := []domain.FeasiblePoint{
		{InputTps: 20000, HitTps: 14000, OutputTps: 4000, WindowStart: "a", WindowEnd: "b"},
		// A point with plenty of input but little output must NOT let the input
		// peak be stitched to the first point's output peak.
		{InputTps: 50000, HitTps: 35000, OutputTps: 2000, WindowStart: "a", WindowEnd: "b"},
	}
	if got := MixedLineUnits(pts, unit); got != 4 {
		t.Fatalf("MixedLineUnits = %d, want 4 (joint-point coverage, not input-peak 10)", got)
	}
}

func TestSplitLineUnitsMinCappedByJointTest(t *testing.T) {
	roles := []RoleCapacity{
		{Role: "p", UnitsSellable: 8},
		{Role: "d", UnitsSellable: 7},
		{Role: "kv", UnitsSellable: 6},
	}
	// R24 A 分离线: P=8, D=7, KV=6, 联测通过 6 → min(8,7,6)=6, cap 6 → 6.
	if u, b := SplitLineUnits(roles, 6); u != 6 || b != "kv" {
		t.Fatalf("units=%d bottleneck=%q, want 6 kv", u, b)
	}
	// Joint-test ceiling caps below the role min.
	if u, b := SplitLineUnits(roles, 4); u != 4 || b != "jointTest" {
		t.Fatalf("units=%d bottleneck=%q, want 4 jointTest", u, b)
	}
	// Empty roles or zero ceiling → no sellable units.
	if u, b := SplitLineUnits(nil, 6); u != 0 || b != "" {
		t.Fatalf("empty roles units=%d bottleneck=%q, want 0 \"\"", u, b)
	}
	if u, _ := SplitLineUnits(roles, 0); u != 0 {
		t.Fatalf("zero ceiling units=%d, want 0", u)
	}
}

func TestSellableIncrementsCapUnprovenScale(t *testing.T) {
	// Proven at 4 units, target 6 → the +2 increment is not sellable.
	s, d := SellableIncrements(6, 4)
	if s != 4 || d != 2 {
		t.Fatalf("sellable=%d deferred=%d, want 4/2", s, d)
	}
	// Target within evidence → fully sellable.
	if s, d := SellableIncrements(3, 4); s != 3 || d != 0 {
		t.Fatalf("sellable=%d deferred=%d, want 3/0", s, d)
	}
	if s, d := SellableIncrements(0, 4); s != 0 || d != 0 {
		t.Fatalf("target 0 → 0/0, got %d/%d", s, d)
	}
}
