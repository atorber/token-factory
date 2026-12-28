//go:build e

package e

// Real-write-entrypoint rerun of the frozen capacity constraints (A-CONTRACTS
// §3.3 C1/C2/C3, golden G-1..G-6 of backend/internal/v21/capacity_contract_test.go)
// and the R24 accounting. Every number below goes through POST /api/v2/reservations
// (Reserve), POST /api/v2/reservations/{id}/move, or contract activation, and is
// read back from GET /api/v2/capacity/ledgers (the CapacityPoint read surface).

import (
	"fmt"
	"net/http"
	"sync"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/planning"
	"token-factory/internal/store"
)

// ---- V21-13 / G-6: R24 normal + same-window parallel + multi-product dedup ----

func TestE_R24NormalParallelAndDedup(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e) // A 6 units (30,000/6,000), B 4 units (20,000/4,000)

	// Supply = 10 units, one window per supply, no duplicate supply rows.
	supply := ePoints(t, e, "/api/v2/capacity/supply?windowStart="+eW0+"&windowEnd="+eW1)
	if len(supply) != 2 {
		t.Fatalf("supply rows = %d, want 2 (A and B counted once each)", len(supply))
	}
	c, _, s, g := totals(supply)
	if c != [2]int64{50000, 10000} || s != [2]int64{50000, 10000} || g != [2]int64{0, 0} {
		t.Fatalf("preview C/S/gap = %v/%v/%v, want 50000/10000, 50000/10000, 0/0", c, s, g)
	}

	// Independent supplies (different supplyId) lock in the SAME window in
	// parallel: A 5 units, B 2 units — no time-window exclusion needed.
	lockUnits(t, e, "ln-a", "si-a1", eW0, eW1, 5, nil)
	lockUnits(t, e, "ln-b", "si-b1", eW0, eW1, 2, nil)

	pts := eLedgers(t, e)
	if len(pts) != 2 {
		t.Fatalf("ledgers = %d, want 2", len(pts))
	}
	byLine := map[string]ePoint{}
	for _, p := range pts {
		byLine[p.LineID] = p
		if !p.Authoritative || !p.Eligible {
			t.Fatalf("ledger %s must be authoritative and eligible: %+v", p.LineID, p)
		}
	}
	if a := byLine["ln-a"]; a.CommittedIn != 30000 || a.CommittedOut != 6000 || a.LockedIn != 25000 || a.LockedOut != 5000 || a.SellableIn != 5000 || a.SellableOut != 1000 || a.GapIn != 0 || a.GapOut != 0 {
		t.Fatalf("A point = %+v, want C 30000/6000 L 25000/5000 S 5000/1000 gap 0/0", a)
	}
	if b := byLine["ln-b"]; b.CommittedIn != 20000 || b.CommittedOut != 4000 || b.LockedIn != 10000 || b.LockedOut != 2000 || b.SellableIn != 10000 || b.SellableOut != 2000 {
		t.Fatalf("B point = %+v, want C 20000/4000 L 10000/2000 S 10000/2000", b)
	}
	c, l, s, g := totals(pts)
	if c != [2]int64{50000, 10000} || l != [2]int64{35000, 7000} || s != [2]int64{15000, 3000} || g != [2]int64{0, 0} {
		t.Fatalf("R24 normal C/L/S/gap = %v/%v/%v/%v, want 50000/10000, 35000/7000, 15000/3000, 0/0", c, l, s, g)
	}

	// Same supply, ANOTHER product / endpoint: it draws on the same single
	// ledger (1 unit left on A), it does not create a second sellable supply.
	lockUnits(t, e, "ln-a", "si-a2", eW0, eW1, 1, nil)
	lockUnitsWant(t, e, "ln-a", "si-a3", eW0, eW1, 1, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	lockUnitsWant(t, e, "ln-b", "si-b2", eW0, eW1, 3, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	pts = eLedgers(t, e)
	if len(pts) != 2 {
		t.Fatalf("multi-product locks must share the ledgers: got %d ledgers", len(pts))
	}
	c, l, s, g = totals(pts)
	if l != [2]int64{40000, 8000} || s != [2]int64{10000, 2000} {
		t.Fatalf("after extra product locks L/S = %v/%v, want 40000/8000 and 10000/2000", l, s)
	}
}

// ---- G-1: no cross-snapshot peak stitching ----

func seedTwoPointLine(t *testing.T, e *eenv) {
	t.Helper()
	seedE(t, e, []domain.Line{eLine("ln-j", "mixed", "serving")}, []eSnap{{
		id: "cs-j", line: "ln-j", start: eW0, end: eW1,
		sellIn: 50000, sellOut: 10000, // committed ceiling C
		joints: [][2]int64{{50000, 6000}, {30000, 10000}}, // two joint points
	}})
}

func TestE_G1NoCrossSnapshotPeakStitching(t *testing.T) {
	// The stitched peak (50,000 input from one point + 10,000 output from the
	// other) fits each dimension separately but no single joint point covers it.
	for name, lineID := range map[string]string{"bound": "ln-j", "across": ""} {
		e := newEEnv(t)
		seedTwoPointLine(t, e)
		in, out := int64(50000), int64(10000)
		rec := e.lock(t, lineID, "si-1", eW0, eW1, in, out, nil)
		eWantError(t, rec, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT")
		if st := eState(t, e); len(st.Reservations) != 0 || len(st.CapacityLedgers) != 0 || len(st.CapacitySlices) != 0 {
			t.Fatalf("%s: refused stitch left partial occupation: %+v", name, st.CapacitySlices)
		}
		_ = name
	}
	// Each single joint point is individually feasible.
	for _, pt := range [][2]int64{{50000, 6000}, {30000, 10000}} {
		e := newEEnv(t)
		seedTwoPointLine(t, e)
		lockUnitsRaw(t, e, "ln-j", "si-1", pt[0], pt[1])
		for _, p := range eLedgers(t, e) {
			if p.CommittedIn != 50000 || p.CommittedOut != 10000 {
				t.Fatalf("committed ceiling = %d/%d, want 50000/10000", p.CommittedIn, p.CommittedOut)
			}
		}
	}
}

func lockUnitsRaw(t *testing.T, e *eenv, lineID, si string, in, out int64) {
	t.Helper()
	if rec := e.lock(t, lineID, si, eW0, eW1, in, out, nil); rec.Code != http.StatusCreated {
		t.Fatalf("reserve (%d,%d): %d %s", in, out, rec.Code, rec.Body.String())
	}
}

// ---- G-5: cumulative joint point (per-dimension balance is not enough) ----

func TestE_G5CumulativeJointFeasibleSet(t *testing.T) {
	for name, lineID := range map[string]string{"bound": "ln-j", "across": ""} {
		t.Run(name, func(t *testing.T) {
			e := newEEnv(t)
			seedTwoPointLine(t, e)
			lockUnitsRaw(t, e, lineID, "si-1", 30000, 6000) // confirmed lock

			// Per-dimension remainder is 20,000/4,000 — enough column by column —
			// but the cumulative vector (50,000/10,000) is on no single joint point.
			rec := e.lock(t, lineID, "si-2", eW0, eW1, 20000, 4000, nil)
			err := eWantError(t, rec, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT")
			if err.Details["required"] == nil {
				t.Fatalf("conflict details must carry the required vector: %+v", err.Details)
			}
			st := eState(t, e)
			if len(st.Reservations) != 1 || len(st.CapacitySlices) != 1 || st.CapacityLedgers[0].ReservedInputTps != 30000 || st.CapacityLedgers[0].ReservedOutputTps != 6000 {
				t.Fatalf("refused lock changed confirmed state: reservations=%d slices=%d ledger=%+v", len(st.Reservations), len(st.CapacitySlices), st.CapacityLedgers)
			}

			// Staying on one joint point passes: (30,000/6,000) + (0/4,000) =
			// (30,000/10,000), covered by the second point.
			lockUnitsRaw(t, e, lineID, "si-2", 0, 4000)
			st = eState(t, e)
			if st.CapacityLedgers[0].ReservedInputTps != 30000 || st.CapacityLedgers[0].ReservedOutputTps != 10000 {
				t.Fatalf("cumulative lock = %d/%d, want 30000/10000", st.CapacityLedgers[0].ReservedInputTps, st.CapacityLedgers[0].ReservedOutputTps)
			}
		})
	}
}

// ---- G-2: explicit zero sellable never falls back to a baseline ----

func seedZeroSellable(t *testing.T, e *eenv) {
	t.Helper()
	// Serving line whose certified snapshot says 0/0 sellable (e.g. the D stage
	// is unhealthy) while the raw rates, the joint points AND the historical
	// certified baseline are all non-zero.
	ln := eLine("ln-z", "split", "serving")
	ln.BaselineID = "bl-z"
	seedE(t, e, []domain.Line{ln}, []eSnap{{
		id: "cs-z", line: "ln-z", start: eW0, end: eW1, sellIn: 0, sellOut: 0,
		rawIn: 50000, rawOut: 10000, joints: [][2]int64{{50000, 10000}},
	}})
	if err := e.st.Mutate(func(s *store.State) error {
		s.M1.Baselines = append(s.M1.Baselines, domain.Baseline{
			Metadata: eMeta("bl-z"), Topology: "split", Status: "certified",
			Evidence: domain.BaselineEvidence{
				FeasiblePoints: []domain.FeasiblePoint{{InputTps: 50000, HitTps: 35000, OutputTps: 10000, WindowStart: eW0, WindowEnd: eW1}},
				JointPoints:    []domain.JointPoint{{InputTps: 50000, OutputTps: 10000}},
			},
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestE_G2ExplicitZeroSellableNoFallback(t *testing.T) {
	e := newEEnv(t)
	seedZeroSellable(t, e)
	for name, lineID := range map[string]string{"bound": "ln-z", "across": ""} {
		lockUnitsWant(t, e, lineID, "si-"+name, eW0, eW1, 1, http.StatusConflict, "SELLABLE_ZERO", nil)
	}
	for _, p := range ePoints(t, e, "/api/v2/capacity/supply?lineId=ln-z") {
		if p.CommittedIn != 0 || p.CommittedOut != 0 || p.SellableIn != 0 || p.SellableOut != 0 {
			t.Fatalf("explicit zero must stay 0: %+v", p)
		}
	}
	if st := eState(t, e); len(st.Reservations) != 0 || len(st.CapacityLedgers) != 0 {
		t.Fatalf("SELLABLE_ZERO left partial occupation: %+v", st.Reservations)
	}
	// Contract activation is refused the same way and the contract stays signed.
	ct := eSignedContract(t, e, "ln-z", 1)
	eActivate(t, e, ct, "ln-z", "", http.StatusConflict, "SELLABLE_ZERO")
	if _, status := eContractState(e, ct); status != "signed" {
		t.Fatalf("refused activation changed the contract: %s", status)
	}
}

// ---- G-3a: previewed supply version is stale at commit ----

func TestE_G3aStaleSupplyVersionKeepsOldLocks(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	v0, eligible := supplyVersionOf(t, e, "ln-a", eW0, eW1)
	if !eligible {
		t.Fatal("ln-a must be eligible before the supply change")
	}
	key := fmt.Sprintf("Idempotency-Key:g3a-%d", 1)
	old := lockUnits(t, e, "ln-a", "si-a1", eW0, eW1, 5, map[string]any{"supplyVersion": v0})

	// The supply changes after the preview (A is re-certified down to 4 units).
	setSellable(t, e, "cs-a", 4*eUnitIn, 4*eUnitOut)
	v1, _ := supplyVersionOf(t, e, "ln-a", eW0, eW1)
	if v1 == v0 {
		t.Fatal("a supply change must bump the supply version")
	}

	// Committing against the previewed v0 is refused.
	err := lockUnitsWant(t, e, "ln-a", "si-a2", eW0, eW1, 1, http.StatusConflict, "SUPPLY_VERSION_STALE", map[string]any{"supplyVersion": v0})
	if err.Details["currentSupplyVersion"] != v1 || err.Details["supplyId"] != "ln-a" {
		t.Fatalf("stale details = %+v, want current version %s on ln-a", err.Details, v1)
	}
	// The failed commits left the pre-change confirmed lock exactly as it was.
	if st := eState(t, e); len(st.Reservations) != 1 || len(st.CapacitySlices) != 1 || st.CapacityLedgers[0].ReservedInputTps != 25000 || st.CapacityLedgers[0].ReservedOutputTps != 5000 {
		t.Fatalf("old lock changed: reservations=%d slices=%d reserved=%d/%d", len(st.Reservations), len(st.CapacitySlices), st.CapacityLedgers[0].ReservedInputTps, st.CapacityLedgers[0].ReservedOutputTps)
	}
	// With the current version the request is evaluated on capacity: 5 locked
	// units + 1 exceeds the new 4-unit supply.
	lockUnitsWant(t, e, "ln-a", "si-a2", eW0, eW1, 1, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", map[string]any{"supplyVersion": v1})
	// A replay of an already-confirmed lock re-verifies the CURRENT version.
	if rec := e.lock(t, "ln-a", "si-a1", eW0, eW1, 25000, 5000, map[string]any{"supplyVersion": v0}, key); rec.Code != http.StatusConflict {
		t.Fatalf("replay with stale version: %d %s, want 409 SUPPLY_VERSION_STALE", rec.Code, rec.Body.String())
	}
	// Move is refused too and the old allocation is kept.
	if rec := e.move(t, old, eW1, eW2, "", v0); rec.Code == http.StatusOK {
		t.Fatalf("move with stale version must be refused: %d %s", rec.Code, rec.Body.String())
	}
	if st := eState(t, e); st.Reservations[0].WindowStart != eW0 || st.Reservations[0].WindowEnd != eW1 {
		t.Fatalf("refused move changed the old allocation: %+v", st.Reservations[0])
	}

	// Contract activation re-verifies the same way; the contract stays signed.
	ct := eSignedContract(t, e, "ln-b", 1)
	eActivate(t, e, ct, "ln-b", v0, http.StatusConflict, "SUPPLY_VERSION_STALE")
	if _, status := eContractState(e, ct); status != "signed" {
		t.Fatalf("refused activation changed the contract: %s", status)
	}

	// The old lock now shows as a guarantee gap, not negative sellable.
	for _, p := range eLedgers(t, e) {
		if p.LineID == "ln-a" && (p.GapIn != 5000 || p.GapOut != 1000 || p.SellableIn != 0 || p.SellableOut != 0) {
			t.Fatalf("A point after supply drop = %+v, want S 0/0 gap 5000/1000", p)
		}
	}
}

// ---- G-3b: ineligible after a fault; explicit release of the old lock ----

func TestE_G3bFaultIneligibleThenExplicitRelease(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	v0, _ := supplyVersionOf(t, e, "ln-a", eW0, eW1)
	key := fmt.Sprintf("Idempotency-Key:g3b-%d", 2)
	old := lockUnits(t, e, "ln-a", "si-a1", eW0, eW1, 5, map[string]any{"supplyVersion": v0})

	// Fault after the lock: A is taken offline (its cards stay occupied).
	setLineStatus(t, e, "ln-a", "offline")
	v1, eligible := supplyVersionOf(t, e, "ln-a", eW0, eW1)
	if eligible {
		t.Fatal("an offline supply must read as ineligible")
	}
	if v1 != v0 {
		t.Fatal("eligibility is a separate axis: a fault must not be reported as a version change")
	}

	// New locks and moves on the faulted supply are refused with NOT_ELIGIBLE
	// (not a version conflict, not a capacity shortfall).
	lockUnitsWant(t, e, "ln-a", "si-a2", eW0, eW1, 1, http.StatusUnprocessableEntity, "NOT_ELIGIBLE", map[string]any{"supplyVersion": v1})
	rec := e.move(t, old, eW1, eW2, "", "")
	eWantError(t, rec, http.StatusUnprocessableEntity, "NOT_ELIGIBLE")
	st := eState(t, e)
	if len(st.Reservations) != 1 || st.Reservations[0].Status != "locked" || st.CapacityLedgers[0].ReservedInputTps != 25000 || st.CapacityLedgers[0].ReservedOutputTps != 5000 {
		t.Fatalf("a refused commit must keep the old lock: %+v / %+v", st.Reservations, st.CapacityLedgers)
	}
	for _, p := range eLedgers(t, e) {
		if p.LineID == "ln-a" && (p.Eligible || p.LockedIn != 25000) {
			t.Fatalf("faulted ledger point = %+v, want ineligible with the old lock kept", p)
		}
	}
	// A replay of the confirmed lock (same key, same content) answers with the
	// stored receipt; it does not create a second lock.
	if rec := e.lock(t, "ln-a", "si-a1", eW0, eW1, 25000, 5000, map[string]any{"supplyVersion": v0}, key); rec.Code != http.StatusCreated || len(eState(t, e).Reservations) != 1 {
		t.Fatalf("replay of a confirmed lock: %d %s", rec.Code, rec.Body.String())
	}

	// Explicit, authorised release of the old lock is a separate command and
	// succeeds while the supply is still faulted.
	if rec := e.release(t, old); rec.Code != http.StatusOK {
		t.Fatalf("explicit release of the old lock: %d %s", rec.Code, rec.Body.String())
	}
	st = eState(t, e)
	if st.Reservations[0].Status != "released" || st.CapacitySlices[0].State != "idle" || st.CapacityLedgers[0].ReservedInputTps != 0 || st.CapacityLedgers[0].ReservedOutputTps != 0 {
		t.Fatalf("release did not free the lock: %+v / %+v / %+v", st.Reservations[0], st.CapacitySlices[0], st.CapacityLedgers[0])
	}
	if acts := eAuditActions(t, e, old.ID); len(acts) == 0 || acts[0] != "reservation.release" { // newest first
		t.Fatalf("release audit = %v", acts)
	}
	// Releasing twice does not double-decrement.
	if rec := e.release(t, st.Reservations[0]); rec.Code != http.StatusOK || eState(t, e).CapacityLedgers[0].ReservedInputTps != 0 {
		t.Fatalf("second release: %d reserved=%d", rec.Code, eState(t, e).CapacityLedgers[0].ReservedInputTps)
	}

	// Recovered supply sells again; its version never moved.
	setLineStatus(t, e, "ln-a", "serving")
	lockUnits(t, e, "ln-a", "si-a3", eW0, eW1, 6, map[string]any{"supplyVersion": v0})
}

// ---- G-4 / V21-14: S and gap are clamped; A·D failure and migration ----

func TestE_G4GapClampAndFaultMigration(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	rA3 := lockUnits(t, e, "ln-a", "si-a1", eW0, eW1, 3, nil)
	rA2 := lockUnits(t, e, "ln-a", "si-a2", eW0, eW1, 2, nil)
	lockUnits(t, e, "ln-b", "si-b1", eW0, eW1, 2, nil)

	// A's D stage fails: A is no longer sellable (its cards stay occupied), B's
	// idle cards do not add supply.
	setSellable(t, e, "cs-a", 0, 0)

	// Summary over the window (R24 failure row): supply 4 units, committed 7
	// units, shortfall 3 units, nothing left to sell. The summary nets the
	// guarantee that can move against B's remaining room.
	sum := eSummary(t, e, eW0, eW1)
	if sum.CommittedIn != 20000 || sum.CommittedOut != 4000 || sum.LockedIn != 35000 || sum.LockedOut != 7000 || sum.SellableIn != 0 || sum.SellableOut != 0 || sum.GapIn != 15000 || sum.GapOut != 3000 {
		t.Fatalf("R24 failure summary = %+v, want C 20000/4000 L 35000/7000 S 0/0 gap 15000/3000", sum)
	}
	if len(sum.BySupply) != 2 {
		t.Fatalf("summary lists %d supplies, want 2 (A and B once each)", len(sum.BySupply))
	}
	// Per supply the guarantee is listed where it sits: all 5 units on the
	// failed line are at risk there, B still has 2 units of room.
	for _, p := range eLedgers(t, e) {
		if p.SellableIn < 0 || p.SellableOut < 0 {
			t.Fatalf("sellable must never carry a negative gap: %+v", p)
		}
		switch p.LineID {
		case "ln-a":
			if p.CommittedIn != 0 || p.LockedIn != 25000 || p.LockedOut != 5000 || p.SellableIn != 0 || p.SellableOut != 0 || p.GapIn != 25000 || p.GapOut != 5000 {
				t.Fatalf("A point = %+v, want C 0/0 L 25000/5000 S 0/0 gap 25000/5000", p)
			}
		case "ln-b":
			if p.SellableIn != 10000 || p.SellableOut != 2000 || p.GapIn != 0 {
				t.Fatalf("B point = %+v, want S 10000/2000 gap 0", p)
			}
		}
	}
	lockUnitsWant(t, e, "ln-a", "si-a3", eW0, eW1, 1, http.StatusConflict, "SELLABLE_ZERO", nil)
	lockUnitsWant(t, e, "ln-b", "si-b2", eW0, eW1, 3, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)

	// The contract allows moving 2 units of the guarantee from A to B. Locks
	// are conserved: total locked before the move equals total locked after.
	sumBefore := eSummary(t, e, eW0, eW1)
	if rec := e.move(t, rA2, eW0, eW1, "ln-b", ""); rec.Code != http.StatusOK {
		t.Fatalf("migrate 2 units A→B: %d %s", rec.Code, rec.Body.String())
	}
	// (Per supply the picture changes by design: A keeps only the 3 units that
	// cannot move, B is now fully committed.)
	byLine := map[string]int64{}
	for _, sl := range eState(t, e).CapacitySlices {
		if sl.State == "locked" {
			byLine[sl.LineID] += sl.InputTps
		}
	}
	if byLine["ln-a"] != 15000 || byLine["ln-b"] != 20000 {
		t.Fatalf("locked input per supply after migration = %v, want A 15000 (not movable) and B 20000", byLine)
	}
	// The window summary is unchanged by the migration itself (R24 "迁移完成"):
	// supply 4 units, committed 7 units, shortfall 3 units.
	if sum := eSummary(t, e, eW0, eW1); sum.CommittedIn != sumBefore.CommittedIn || sum.CommittedOut != sumBefore.CommittedOut || sum.LockedIn != sumBefore.LockedIn || sum.LockedOut != sumBefore.LockedOut || sum.SellableIn != sumBefore.SellableIn || sum.SellableOut != sumBefore.SellableOut || sum.GapIn != sumBefore.GapIn || sum.GapOut != sumBefore.GapOut {
		t.Fatalf("migration must keep the window summary: before %+v after %+v", sumBefore, sum)
	}
	// The 3 units that cannot move stay on A and are listed as a gap there.
	for _, p := range eLedgers(t, e) {
		if p.LineID == "ln-a" && (p.LockedIn != 15000 || p.GapIn != 15000) {
			t.Fatalf("non-movable guarantee must stay listed on A: %+v", p)
		}
	}
	_ = rA3
}

// ---- C3: one physical allocation is not sold twice over overlapping windows ----

func TestE_SameSupplyOverlappingWindowsNotParallel(t *testing.T) {
	e := newEEnv(t)
	seedE(t, e, []domain.Line{eLine("ln-o", "mixed", "serving")}, []eSnap{{
		id: "cs-o", line: "ln-o", start: eW0, end: eW2, sellIn: 5 * eUnitIn, sellOut: 5 * eUnitOut,
		joints: [][2]int64{{5 * eUnitIn, 5 * eUnitOut}},
	}})
	lockUnits(t, e, "ln-o", "si-1", eW0, eW1, 4, nil)
	// Overlaps [eW0,eW1): the same units cannot be sold a second time even
	// though the overlapping window has no ledger of its own yet (4 + 2 > 5).
	lockUnitsWant(t, e, "ln-o", "si-2", eW0b, eW2, 2, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	lockUnits(t, e, "ln-o", "si-2", eW0b, eW2, 1, nil)
	// The abutting window [eW1,eW2) does not overlap the first lock, but it
	// does overlap the 1-unit lock on [eW0b,eW2): 4 units remain there.
	lockUnitsWant(t, e, "ln-o", "si-3", eW1, eW2, 5, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	lockUnits(t, e, "ln-o", "si-3", eW1, eW2, 4, nil)
	for _, p := range eLedgers(t, e) {
		// Every window reads the units actually sold over it, not only its own.
		if p.LockedIn != 25000 || p.SellableIn != 0 {
			t.Fatalf("point on [%s,%s) = %+v, want L 25000 S 0", p.WindowStart, p.WindowEnd, p)
		}
	}
}

// ---- C3: different supplyIds sharing a bottleneck budget ----

func seedSharedBottleneck(t *testing.T, e *eenv) {
	t.Helper()
	seedE(t, e,
		[]domain.Line{eLine("ln-x", "split", "serving"), eLine("ln-y", "split", "serving")},
		[]eSnap{
			{id: "cs-x", line: "ln-x", start: eW0, end: eW1, sellIn: 10 * eUnitIn, sellOut: 10 * eUnitOut, joints: [][2]int64{{10 * eUnitIn, 10 * eUnitOut}}},
			{id: "cs-y", line: "ln-y", start: eW0, end: eW1, sellIn: 10 * eUnitIn, sellOut: 10 * eUnitOut, joints: [][2]int64{{10 * eUnitIn, 10 * eUnitOut}}},
		})
}

func TestE_SharedBottleneckBudgetJointlyAccounted(t *testing.T) {
	// Two supplies with different supplyIds, 10 units each, behind ONE transfer
	// bottleneck of 10 units. Declaring the budget is the explicit joint
	// accounting: both supplies are deducted against the same budget.
	e := newEEnv(t, planning.WithBottleneckBudgets(
		map[string]planning.BottleneckBudget{"kv-north": {InputTps: 10 * eUnitIn, OutputTps: 10 * eUnitOut}},
		map[string][]string{"kv-north": {"ln-x", "ln-y"}},
	))
	seedSharedBottleneck(t, e)
	lockUnits(t, e, "ln-x", "si-1", eW0, eW1, 7, nil)
	// Y alone still has 10 units free, but 7 + 4 exceeds the shared budget.
	err := lockUnitsWant(t, e, "ln-y", "si-2", eW0, eW1, 4, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	if err.Details["shortfall"] == nil {
		t.Fatalf("budget conflict must report the shortfall: %+v", err.Details)
	}
	if st := eState(t, e); len(st.Reservations) != 1 {
		t.Fatalf("refused lock must not occupy Y: %d reservations", len(st.Reservations))
	}
	lockUnits(t, e, "ln-y", "si-2", eW0, eW1, 3, nil)
	if _, l, _, _ := totals(eLedgers(t, e)); l != [2]int64{50000, 10000} {
		t.Fatalf("jointly locked = %v, want the full 10-unit budget", l)
	}

	// Without the declared budget nothing accounts the two supplies together:
	// each one alone still has room, which is exactly the oversell the budget
	// prevents. (Reported as the integration requirement for D/C to persist
	// budget membership.)
	e2 := newEEnv(t)
	seedSharedBottleneck(t, e2)
	lockUnits(t, e2, "ln-x", "si-1", eW0, eW1, 7, nil)
	lockUnits(t, e2, "ln-y", "si-2", eW0, eW1, 4, nil)
}

func TestE_UntargetedLockStaysWithinBudget(t *testing.T) {
	e := newEEnv(t, planning.WithBottleneckBudgets(
		map[string]planning.BottleneckBudget{"kv-north": {InputTps: 10 * eUnitIn, OutputTps: 10 * eUnitOut}},
		map[string][]string{"kv-north": {"ln-x", "ln-y"}},
	))
	seedSharedBottleneck(t, e)
	// A single request placed across both supplies is accounted against the
	// shared budget as a whole: 11 units is refused, 10 units lands.
	lockUnitsWant(t, e, "", "si-1", eW0, eW1, 11, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	lockUnits(t, e, "", "si-2", eW0, eW1, 10, nil)
	if _, l, _, _ := totals(eLedgers(t, e)); l != [2]int64{50000, 10000} {
		t.Fatalf("locked = %v, want 50000/10000", l)
	}
}

// ---- DIFF-2: maintenance is deducted from C, not only used to block ----

func TestE_MaintenanceDeductsCommitted(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	if err := e.st.Mutate(func(s *store.State) error {
		s.M2.MaintenanceWindows = append(s.M2.MaintenanceWindows, domain.MaintenanceWindow{
			Metadata: eMeta("mw-b"), LineID: "ln-b", WindowStart: eW0b, WindowEnd: eW1, Reason: "换卡", Status: "planned",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// The preview is split at the maintenance boundary: the maintained
	// sub-window carries C = 0 and is not eligible.
	pts := ePoints(t, e, "/api/v2/capacity/supply?lineId=ln-b&windowStart="+eW0+"&windowEnd="+eW1)
	if len(pts) != 2 {
		t.Fatalf("supply windows for B = %d, want 2 (split at the maintenance boundary)", len(pts))
	}
	var before, during ePoint
	for _, p := range pts {
		if p.WindowStart == eW0 {
			before = p
		} else {
			during = p
		}
	}
	if before.CommittedIn != 20000 || during.CommittedIn != 0 || !during.BlockedByMaint || during.Eligible || during.SellableIn != 0 {
		t.Fatalf("maintenance split = %+v / %+v", before, during)
	}
	// Locking over the whole window reports the maintained interval.
	err := lockUnitsWant(t, e, "ln-b", "si-b1", eW0, eW1, 2, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	if err.Details["start"] != eW0b || err.Details["end"] != eW1 {
		t.Fatalf("maintenance conflict interval = %+v", err.Details)
	}
	// The unaffected part of the window still sells; the other supply is not blocked.
	lockUnits(t, e, "ln-b", "si-b1", eW0, eW0b, 4, nil)
	lockUnits(t, e, "ln-a", "si-a1", eW0, eW1, 6, nil)
}

// ---- Move: validated on the net-moved occupancy ----

func TestE_MoveNetAmountAndConflictKeepsOld(t *testing.T) {
	e := newEEnv(t)
	seedE(t, e, []domain.Line{eLine("ln-m", "mixed", "serving")}, []eSnap{{
		id: "cs-m", line: "ln-m", start: eW0, end: eW2, sellIn: 4 * eUnitIn, sellOut: 4 * eUnitOut,
		joints: [][2]int64{{4 * eUnitIn, 4 * eUnitOut}},
	}})
	r := lockUnits(t, e, "ln-m", "si-1", eW0, eW1, 3, nil)
	if _, l, _, _ := totals(eLedgers(t, e)); l != [2]int64{15000, 3000} {
		t.Fatalf("locked before move = %v", l)
	}
	// Same-window move: net amount, the source is not re-added.
	if rec := e.move(t, r, eW0, eW1, "", ""); rec.Code != http.StatusOK {
		t.Fatalf("same-window move: %d %s", rec.Code, rec.Body.String())
	}
	if _, l, _, _ := totals(eLedgers(t, e)); l != [2]int64{15000, 3000} {
		t.Fatalf("same-window move doubled the lock: %v", l)
	}
	// Move to the next window: total locked is unchanged.
	r = eState(t, e).Reservations[0]
	if rec := e.move(t, r, eW1, eW2, "", ""); rec.Code != http.StatusOK {
		t.Fatalf("move: %d %s", rec.Code, rec.Body.String())
	}
	if _, l, _, _ := totals(eLedgers(t, e)); l != [2]int64{15000, 3000} {
		t.Fatalf("locked after move = %v, want 15000/3000", l)
	}
	// Conflict: the target window cannot hold both; the old allocation stays.
	e2 := newEEnv(t)
	seedE(t, e2, []domain.Line{eLine("ln-m", "mixed", "serving")}, []eSnap{{
		id: "cs-m", line: "ln-m", start: eW0, end: eW2, sellIn: 4 * eUnitIn, sellOut: 4 * eUnitOut,
		joints: [][2]int64{{4 * eUnitIn, 4 * eUnitOut}},
	}})
	r2 := lockUnits(t, e2, "ln-m", "si-1", eW0, eW1, 3, nil)
	lockUnits(t, e2, "ln-m", "si-2", eW1, eW2, 4, nil)
	if rec := e2.move(t, r2, eW1, eW2, "", ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("move into a full window: %d %s", rec.Code, rec.Body.String())
	}
	st := eState(t, e2)
	if st.Reservations[0].WindowStart != eW0 || st.Reservations[0].WindowEnd != eW1 || len(st.CapacitySlices) != 2 || st.CapacitySlices[0].State != "locked" {
		t.Fatalf("refused move changed the old allocation: %+v %+v", st.Reservations[0], st.CapacitySlices)
	}
}

// ---- DIFF-7: frozen ledger routes and the M1 line route coexist ----

func TestE_LedgerRoutesCoexistWithLineRoute(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	lockUnits(t, e, "ln-a", "si-a1", eW0, eW1, 1, nil)
	led := eLedgers(t, e)[0]

	rec := eDo(t, e, http.MethodGet, "/api/v2/capacity/lines/ln-a", ePlanner, nil)
	if rec.Code != http.StatusOK || !contains(rec.Body.String(), `"items":[{`) {
		t.Fatalf("M1 line route: %d %s", rec.Code, rec.Body.String())
	}
	if rec := eDo(t, e, http.MethodGet, "/api/v2/capacity/ledgers/"+led.LedgerID, ePlanner, nil); rec.Code != http.StatusOK || !contains(rec.Body.String(), `"supplyVersion"`) {
		t.Fatalf("ledger detail: %d %s", rec.Code, rec.Body.String())
	}
	if rec := eDo(t, e, http.MethodGet, "/api/v2/capacity/ledgers/"+led.LedgerID+"/slices", ePlanner, nil); rec.Code != http.StatusOK || !contains(rec.Body.String(), `"lineId":"ln-a"`) {
		t.Fatalf("ledger slices: %d %s", rec.Code, rec.Body.String())
	}
	if rec := eDo(t, e, http.MethodGet, "/api/v2/capacity/ledgers/led-missing", ePlanner, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown ledger: %d, want 404", rec.Code)
	}
	// Default deny: no grant → 403; no token → 401.
	if rec := eDo(t, e, http.MethodGet, "/api/v2/capacity/ledgers", eStranger, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("stranger ledger read: %d, want 403", rec.Code)
	}
	if rec := eDo(t, e, http.MethodGet, "/api/v2/capacity/ledgers", "", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous ledger read: %d, want 401", rec.Code)
	}
	if rec := eDo(t, e, http.MethodPost, "/api/v2/reservations", eStranger, map[string]any{"contractId": "c", "serviceItemId": "s", "windowStart": eW0, "windowEnd": eW1, "inputTps": 1, "outputTps": 1, "reason": "r"}); rec.Code != http.StatusForbidden {
		t.Fatalf("stranger reserve: %d, want 403", rec.Code)
	}
}

func contains(s, sub string) bool { return len(s) >= len(sub) && indexOf(s, sub) >= 0 }

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

// ---- Cross-SKU contention: concurrent locks only admit a feasible set ----

func TestE_ConcurrentLocksOnlyFeasibleCombination(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	const workers = 8
	codes := make([]int, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			codes[i] = e.lock(t, "ln-b", fmt.Sprintf("si-%d", i), eW0, eW1, 2*eUnitIn, 2*eUnitOut, nil).Code
		}(i)
	}
	wg.Wait()
	ok := 0
	for i, c := range codes {
		switch c {
		case http.StatusCreated:
			ok++
		case http.StatusUnprocessableEntity:
		default:
			t.Fatalf("worker %d: unexpected status %d", i, c)
		}
	}
	// B holds 4 units: exactly two 2-unit guarantees fit.
	if ok != 2 {
		t.Fatalf("feasible combinations admitted = %d, want 2 (codes %v)", ok, codes)
	}
	if _, l, _, _ := totals(eLedgers(t, e)); l != [2]int64{20000, 4000} {
		t.Fatalf("locked after contention = %v, want 20000/4000", l)
	}
}
