package v21

import "testing"

// Golden tests for the frozen supply-window validation semantics
// (A-CONTRACTS.md §3.4). These are the reusable acceptance fixtures B–F tracks
// must keep green — they pin 评审约束 1/2/3 and the DIFF-1 clamping.

// Constraint 1 golden: two joint points (50,000/6,000) and (30,000/10,000) must
// NOT be stitched into a (50,000/10,000) lock/sell. Each single point is
// individually feasible; the cross-point peak is rejected with CAPACITY_CONFLICT.
func TestGoldenNoCrossSnapshotPeakStitching(t *testing.T) {
	w := SupplyWindow{
		Start: "2027-01-01T00:00:00Z", End: "2027-02-01T00:00:00Z",
		Version: "v1", Eligible: true,
		CommittedInputTps: 50000, CommittedOutputTps: 10000,
		Feasible: []FeasiblePoint{
			{InputTps: 50000, OutputTps: 6000},
			{InputTps: 30000, OutputTps: 10000},
		},
	}
	if d := w.CanLock(LockRequest{Version: "v1", InputTps: 50000, OutputTps: 10000}); d.OK {
		t.Fatalf("cross-point peak (50000,10000) must be rejected, got OK")
	} else if d.Code != CodeCapacityConflict {
		t.Fatalf("stitch rejection code = %q, want %q", d.Code, CodeCapacityConflict)
	}
	for _, c := range []LockRequest{
		{Version: "v1", InputTps: 50000, OutputTps: 6000},
		{Version: "v1", InputTps: 30000, OutputTps: 10000},
	} {
		if d := w.CanLock(c); !d.OK {
			t.Fatalf("single joint point (%d,%d) should be feasible, got %s", c.InputTps, c.OutputTps, d.Code)
		}
	}
}

// Constraint 1 golden: explicit zero sellable (qualified but zero retail) must
// reject, even when a historical baseline would be non-zero. NO baseline
// fallback on the write path.
func TestGoldenExplicitZeroSellableNoFallback(t *testing.T) {
	w := SupplyWindow{
		Start: "2027-01-01T00:00:00Z", End: "2027-02-01T00:00:00Z",
		Version: "v1", Eligible: true,
		CommittedInputTps: 0, CommittedOutputTps: 0, // explicit zero, authoritative
		Feasible: []FeasiblePoint{{InputTps: 50000, OutputTps: 10000}},
	}
	if d := w.CanLock(LockRequest{Version: "v1", InputTps: 5000, OutputTps: 1000}); d.OK {
		t.Fatal("explicit-zero sellable must reject a lock, got OK")
	} else if d.Code != CodeSellableZero {
		t.Fatalf("explicit-zero code = %q, want %q", d.Code, CodeSellableZero)
	}
	p := w.Point()
	if p.SellableInputTps != 0 || p.SellableOutputTps != 0 {
		t.Fatalf("sellable must stay 0, got %d/%d", p.SellableInputTps, p.SellableOutputTps)
	}
}

// Constraint 2 golden: a preview bound to a stale supply version fails with
// SUPPLY_VERSION_STALE and leaves already-confirmed locks untouched.
func TestGoldenStaleSupplyVersionRejected(t *testing.T) {
	w := SupplyWindow{
		Start: "2027-01-01T00:00:00Z", End: "2027-02-01T00:00:00Z",
		Version: "v1", Eligible: true,
		CommittedInputTps: 50000, CommittedOutputTps: 10000,
		LockedInputTps: 35000, LockedOutputTps: 7000, // pre-fault confirmed locks
		Feasible: []FeasiblePoint{{InputTps: 50000, OutputTps: 10000}},
	}
	d := w.CanLock(LockRequest{Version: "v0", InputTps: 5000, OutputTps: 1000})
	if d.OK || d.Code != CodeSupplyVersionStale {
		t.Fatalf("stale version decision = %+v, want SUPPLY_VERSION_STALE", d)
	}
	// Pure/reject must not change confirmed locks.
	if w.LockedInputTps != 35000 || w.LockedOutputTps != 7000 {
		t.Fatalf("rejected attempt mutated locks: %d/%d", w.LockedInputTps, w.LockedOutputTps)
	}
}

// Constraint 2 golden: post-preview fault makes the window ineligible; a lock
// must fail with NOT_ELIGIBLE and the pre-fault locks stay intact.
func TestGoldenIneligibleAfterFault(t *testing.T) {
	w := SupplyWindow{
		Start: "2027-01-01T00:00:00Z", End: "2027-02-01T00:00:00Z",
		Version: "v1", Eligible: false, // fault after preview
		CommittedInputTps: 50000, CommittedOutputTps: 10000,
		LockedInputTps: 35000, LockedOutputTps: 7000,
		Feasible: []FeasiblePoint{{InputTps: 50000, OutputTps: 10000}},
	}
	d := w.CanLock(LockRequest{Version: "v1", InputTps: 5000, OutputTps: 1000})
	if d.OK || d.Code != CodeNotEligible {
		t.Fatalf("ineligible decision = %+v, want NOT_ELIGIBLE", d)
	}
	if w.LockedInputTps != 35000 || w.LockedOutputTps != 7000 {
		t.Fatalf("rejected attempt mutated locks: %d/%d", w.LockedInputTps, w.LockedOutputTps)
	}
}

// DIFF-1 golden: S and gap are clamped columnar — gap=max(L−C,0) surfaces the
// shortfall instead of a negative Surplus field.
func TestGoldenSurplusGapClampedColumnar(t *testing.T) {
	w := SupplyWindow{
		Start: "2027-01-01T00:00:00Z", End: "2027-02-01T00:00:00Z",
		Version: "v1", Eligible: true,
		CommittedInputTps: 20000, CommittedOutputTps: 4000,
		LockedInputTps: 35000, LockedOutputTps: 7000,
	}
	p := w.Point()
	if p.SellableInputTps != 0 || p.SellableOutputTps != 0 {
		t.Fatalf("S must clamp at 0, got %d/%d", p.SellableInputTps, p.SellableOutputTps)
	}
	if p.GapInputTps != 15000 || p.GapOutputTps != 3000 {
		t.Fatalf("gap = %d/%d, want 15000/3000", p.GapInputTps, p.GapOutputTps)
	}
}

// Constraint 1 golden (C1 cumulative): a per-dimension balance check would pass
// (Committed−Locked = 20,000/4,000) but the CUMULATIVE vector (Locked+req =
// 50,000/10,000) is not any single joint point of {(50,000,6,000),(30,000,10,000)}.
// Must reject with CAPACITY_CONFLICT; a legitimate increment staying on one joint
// point still passes. (Single points with an empty lock stay pinned by G-1.)
func TestGoldenCumulativeJointFeasibleSet(t *testing.T) {
	w := SupplyWindow{
		Start: "2027-01-01T00:00:00Z", End: "2027-02-01T00:00:00Z",
		Version: "v1", Eligible: true,
		CommittedInputTps: 50000, CommittedOutputTps: 10000,
		LockedInputTps: 30000, LockedOutputTps: 6000, // already-confirmed lock
		Feasible: []FeasiblePoint{
			{InputTps: 50000, OutputTps: 6000},
			{InputTps: 30000, OutputTps: 10000},
		},
	}

	// cumulative (50,000, 10,000) is covered by no single joint point, even though
	// the per-dimension remainder (20,000 / 4,000) would allow the request.
	if d := w.CanLock(LockRequest{Version: "v1", InputTps: 20000, OutputTps: 4000}); d.OK {
		t.Fatalf("cumulative (50000,10000) must be rejected (no single joint point), got OK")
	} else if d.Code != CodeCapacityConflict {
		t.Fatalf("cumulative rejection code = %q, want %q", d.Code, CodeCapacityConflict)
	}

	// A legitimate increment staying on one joint point passes: (30,000,6,000) +
	// (0,4,000) = (30,000,10,000), covered by the second joint point.
	if d := w.CanLock(LockRequest{Version: "v1", InputTps: 0, OutputTps: 4000}); !d.OK {
		t.Fatalf("cumulative (30000,10000) should be feasible, got %s", d.Code)
	}
}

// Constraint 3 golden (C3): two INDEPENDENT physical allocations (A mixed line,
// B mixed line) lock in the SAME window in parallel — 5 units + 2 units — with no
// duplicated sold units. Reusing the SAME physical allocation over overlapping
// time is rejected with CAPACITY_CONFLICT.
//
// R24 units: 1 unit = 5,000 input / 1,000 output TPS; total supply = 10 units =
// C 50,000/10,000. A holds 8 units (committed 40,000/8,000) and locks 5 units
// (25,000/5,000); B holds 2 units (committed 10,000/2,000) and locks 2 units
// (10,000/2,000). Sum: L=35,000/7,000 (7 units), S=15,000/3,000 (3 units).
func TestGoldenC3IndependentParallelSameWindowAndOverlap(t *testing.T) {
	const winStart = "2027-01-01T00:00:00Z"
	const winEnd = "2027-02-01T00:00:00Z"

	// Pre-commit windows: Locked is empty; CanLock validates the increment as the
	// post-commit cumulative vector. A holds 8 units (committed 40,000/8,000),
	// B holds 2 units (committed 10,000/2,000).
	a := SupplyWindow{
		Start: winStart, End: winEnd, Version: "v1", Eligible: true,
		SupplyID:          "physical-A-mixed",
		CommittedInputTps: 40000, CommittedOutputTps: 8000,
		Feasible: []FeasiblePoint{{InputTps: 40000, OutputTps: 8000}},
	}
	b := SupplyWindow{
		Start: winStart, End: winEnd, Version: "v1", Eligible: true,
		SupplyID:          "physical-B-mixed",
		CommittedInputTps: 10000, CommittedOutputTps: 2000,
		Feasible: []FeasiblePoint{{InputTps: 10000, OutputTps: 2000}},
	}

	reqA := LockRequest{Version: "v1", InputTps: 25000, OutputTps: 5000} // 5 units
	reqB := LockRequest{Version: "v1", InputTps: 10000, OutputTps: 2000} // 2 units

	// Both increments pass the cumulative joint validation in the SAME window.
	if d := a.CanLock(reqA); !d.OK {
		t.Fatalf("A same-window lock (5 units) should succeed, got %s", d.Code)
	}
	if d := b.CanLock(reqB); !d.OK {
		t.Fatalf("B same-window lock (2 units) should succeed, got %s", d.Code)
	}

	// Independent allocations in the same window are not a duplicate sale.
	if d := a.ParallelDecision(b); !d.OK {
		t.Fatalf("A/B independent allocations must run parallel in the same window, got %s", d.Code)
	}
	if a.SamePhysicalAllocation(b) {
		t.Fatalf("A and B must have distinct physical allocation identities")
	}

	// Supply totals are not duplicated: L=35,000/7,000, C=50,000/10,000,
	// S=15,000/3,000, gap=0/0 (7 units locked of 10, none double-counted).
	postA, postB := a, b
	postA.LockedInputTps, postA.LockedOutputTps = reqA.InputTps, reqA.OutputTps
	postB.LockedInputTps, postB.LockedOutputTps = reqB.InputTps, reqB.OutputTps
	ap, bp := postA.Point(), postB.Point()
	if got := ap.LockedInputTps + bp.LockedInputTps; got != 35000 {
		t.Fatalf("combined locked input = %d, want 35000", got)
	}
	if got := ap.LockedOutputTps + bp.LockedOutputTps; got != 7000 {
		t.Fatalf("combined locked output = %d, want 7000", got)
	}
	if got := ap.CommittedInputTps + bp.CommittedInputTps; got != 50000 {
		t.Fatalf("combined committed input = %d, want 50000", got)
	}
	if got := ap.CommittedOutputTps + bp.CommittedOutputTps; got != 10000 {
		t.Fatalf("combined committed output = %d, want 10000", got)
	}
	if got := ap.SellableInputTps + bp.SellableInputTps; got != 15000 {
		t.Fatalf("combined sellable input = %d, want 15000", got)
	}
	if got := ap.SellableOutputTps + bp.SellableOutputTps; got != 3000 {
		t.Fatalf("combined sellable output = %d, want 3000", got)
	}

	// Same physical allocation over overlapping time is a duplicate sale.
	w1 := SupplyWindow{
		Start: winStart, End: winEnd, Version: "v1", Eligible: true,
		SupplyID:          "physical-A-mixed",
		CommittedInputTps: 40000, CommittedOutputTps: 8000,
		Feasible: []FeasiblePoint{{InputTps: 40000, OutputTps: 8000}},
	}
	w2 := w1
	w2.Start = "2027-01-15T00:00:00Z" // overlapping sub-window, same supplyId
	if d := w1.ParallelDecision(w2); d.OK || d.Code != CodeCapacityConflict {
		t.Fatalf("same physical allocation overlap must be rejected, got %+v", d)
	}

	// The same allocation over DISJOINT (abutting) time is allowed.
	w3 := w1
	w3.Start, w3.End = winEnd, "2027-03-01T00:00:00Z"
	if d := w1.ParallelDecision(w3); !d.OK {
		t.Fatalf("same allocation over disjoint time should be allowed, got %s", d.Code)
	}
}
