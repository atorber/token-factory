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
