//go:build integration

package integration

import (
	"encoding/json"
	"net/http"
	"sort"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/planning"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

// ============ (d) R24 6/4: same-window parallel + A·D failure migration ============

// TestIntegrationR24NormalParallelAndFaultMigration runs the R24 6/4 fixture over
// the real D+E HTTP write entry: A(6 units) and B(4 units) lock 5/2 in the SAME
// window in parallel → C=50,000/10,000, L=35,000/7,000, S=15,000/3,000, gap=0; then
// A's D stage fails (sellable collapses to 0) and 2 units migrate A→B →
// C=20,000/4,000, L=35,000/7,000, S=0/0, gap=15,000/3,000.
func TestIntegrationR24NormalParallelAndFaultMigration(t *testing.T) {
	e := newIEnv(t)
	seedR24(t, e)

	// Preview supply: A and B counted once each (10 units = 50k/10k).
	supply := e.points("/api/v2/capacity/supply?windowStart=" + iW0 + "&windowEnd=" + iW1)
	if len(supply) != 2 {
		t.Fatalf("supply rows = %d, want 2 (A and B counted once each)", len(supply))
	}
	c, _, s, g := totals(supply)
	if c != [2]int64{50000, 10000} || s != [2]int64{50000, 10000} || g != [2]int64{0, 0} {
		t.Fatalf("preview C/S/gap = %v/%v/%v, want 50000/10000 50000/10000 0/0", c, s, g)
	}

	// Same-window parallel: A locks 5 units (3+2) and B locks 2 units.
	e.lockUnits("ln-a", "si-a1", iW0, iW1, 3, nil)
	rA2 := e.lockUnits("ln-a", "si-a2", iW0, iW1, 2, nil)
	e.lockUnits("ln-b", "si-b1", iW0, iW1, 2, nil)

	pts := e.ledgers()
	if len(pts) != 2 {
		t.Fatalf("ledgers = %d, want 2", len(pts))
	}
	for _, p := range pts {
		if !p.Authoritative || !p.Eligible {
			t.Fatalf("ledger %s must be authoritative and eligible: %+v", p.LineID, p)
		}
	}
	c, l, s, g := totals(pts)
	if c != [2]int64{50000, 10000} || l != [2]int64{35000, 7000} || s != [2]int64{15000, 3000} || g != [2]int64{0, 0} {
		t.Fatalf("R24 normal C/L/S/gap = %v/%v/%v/%v, want 50000/10000 35000/7000 15000/3000 0/0", c, l, s, g)
	}

	// A·D failure: A's D stage collapses (its certified sellable drops to 0).
	setSellable(t, e, "cs-a", 0, 0)
	sum := e.summary(iW0, iW1)
	if sum.CommittedIn != 20000 || sum.CommittedOut != 4000 || sum.LockedIn != 35000 || sum.LockedOut != 7000 ||
		sum.SellableIn != 0 || sum.SellableOut != 0 || sum.GapIn != 15000 || sum.GapOut != 3000 {
		t.Fatalf("R24 failure summary = %+v, want C 20000/4000 L 35000/7000 S 0/0 gap 15000/3000", sum)
	}

	// Contract migration: move 2 units of the guarantee from A to the healthy B.
	if rec := e.move(rA2, iW0, iW1, "ln-b", ""); rec.Code != http.StatusOK {
		t.Fatalf("migrate 2 units A→B: %d %s", rec.Code, rec)
	}
	byLine := map[string]int64{}
	for _, sl := range e.state().CapacitySlices {
		if sl.State == "locked" {
			byLine[sl.LineID] += sl.InputTps
		}
	}
	if byLine["ln-a"] != 15000 || byLine["ln-b"] != 20000 {
		t.Fatalf("locked input per supply after migration = %v, want A 15000 and B 20000", byLine)
	}
	sum2 := e.summary(iW0, iW1)
	if sum2.CommittedIn != 20000 || sum2.CommittedOut != 4000 || sum2.LockedIn != 35000 || sum2.LockedOut != 7000 ||
		sum2.SellableIn != 0 || sum2.SellableOut != 0 || sum2.GapIn != 15000 || sum2.GapOut != 3000 {
		t.Fatalf("post-migration summary = %+v, want C 20000/4000 L 35000/7000 S 0/0 gap 15000/3000", sum2)
	}
}

// ============ (a) shared bottleneck budget via D SharedBottleneckGroups ============

func seedSharedBottleneck(t *testing.T, e *ienv) {
	t.Helper()
	seedIFixture(t, e,
		[]domain.Line{iLine("ln-x", "split", "serving"), iLine("ln-y", "split", "serving")},
		[]iSnap{
			{id: "cs-x", line: "ln-x", start: iW0, end: iW1, sellIn: 10 * iUnitIn, sellOut: 10 * iUnitOut, joints: [][2]int64{{10 * iUnitIn, 10 * iUnitOut}}},
			{id: "cs-y", line: "ln-y", start: iW0, end: iW1, sellIn: 10 * iUnitIn, sellOut: 10 * iUnitOut, joints: [][2]int64{{10 * iUnitIn, 10 * iUnitOut}}},
		})
}

// TestIntegrationSharedBottleneckFromDSupplyClosure proves the D closure
// (ServiceBinding → EndpointSupply → SharedBottleneckGroups) resolves two
// distinct supplyIds onto one bottleneck, and that declaring it in planning
// via WithBottleneckGroups makes the E write path deduct them jointly: Y alone
// has room, but X's 7 units + Y's 4 units exceeds the 10-unit shared budget and
// is refused; 3 more units land, filling the budget exactly.
func TestIntegrationSharedBottleneckFromDSupplyClosure(t *testing.T) {
	// 1) D instance: create bindings and resolve the shared-bottleneck groups.
	d := newIEnv(t)
	d.supplyByRevision["rev-x"] = routing.EndpointSupply{EndpointID: "ep-x", LineRevisionID: "rev-x", SupplyID: "ln-x", BottleneckID: "kv-north"}
	d.supplyByRevision["rev-y"] = routing.EndpointSupply{EndpointID: "ep-y", LineRevisionID: "rev-y", SupplyID: "ln-y", BottleneckID: "kv-north"}
	for _, b := range []struct{ rev, ep, svc string }{{"rev-x", "ep-x", "svc-x"}, {"rev-y", "ep-y", "svc-y"}} {
		r := d.dPost("/api/v2/service-bindings", map[string]any{
			"serviceId": b.svc, "lineRevisionId": b.rev, "endpointId": b.ep, "policyVersion": "p1", "weight": 10, "reason": "onboard",
		})
		if r.Code != http.StatusCreated {
			t.Fatalf("create binding %s: %d %s", b.rev, r.Code, r)
		}
	}
	rb := d.dGet("/api/v2/service-bindings")
	if rb.Code != http.StatusOK {
		t.Fatalf("list bindings: %d %s", rb.Code, rb)
	}
	var list struct {
		Items []struct {
			EndpointID     string `json:"endpointId"`
			LineRevisionID string `json:"lineRevisionId"`
		} `json:"items"`
	}
	if err := json.Unmarshal(rb.Body, &list); err != nil {
		t.Fatalf("decode bindings: %v", err)
	}
	bindings := make([]routing.ServiceBinding, 0, len(list.Items))
	for _, it := range list.Items {
		bindings = append(bindings, routing.ServiceBinding{EndpointID: it.EndpointID, LineRevisionID: it.LineRevisionID})
	}
	placements := map[string]routing.EndpointSupply{
		"ep-x": {EndpointID: "ep-x", LineRevisionID: "rev-x", SupplyID: "ln-x", BottleneckID: "kv-north"},
		"ep-y": {EndpointID: "ep-y", LineRevisionID: "rev-y", SupplyID: "ln-y", BottleneckID: "kv-north"},
	}
	groups := routing.SharedBottleneckGroups(routing.ResolveSupplies(bindings, placements))
	if len(groups) != 1 || groups[0].BottleneckID != "kv-north" {
		t.Fatalf("shared bottleneck groups = %+v, want one kv-north group", groups)
	}
	gotIDs := append([]string(nil), groups[0].SupplyIDs...)
	sort.Strings(gotIDs)
	if len(gotIDs) != 2 || gotIDs[0] != "ln-x" || gotIDs[1] != "ln-y" {
		t.Fatalf("shared bottleneck members = %v, want [ln-x ln-y]", gotIDs)
	}

	// 2) E write path wired with the D-resolved membership + a 10-unit budget.
	budgets := map[string]planning.BottleneckBudget{
		"kv-north": {InputTps: 10 * iUnitIn, OutputTps: 10 * iUnitOut},
	}
	pgroups := make([]planning.BottleneckGroup, 0, len(groups))
	for _, g := range groups {
		pgroups = append(pgroups, planning.BottleneckGroup{BottleneckID: g.BottleneckID, SupplyIDs: g.SupplyIDs})
	}
	e := newIEnv(t, planning.WithBottleneckGroups(budgets, pgroups))
	seedSharedBottleneck(t, e)

	res := e.lockUnits("ln-x", "si-1", iW0, iW1, 7, nil)
	// Y alone still has 10 units free, but 7 + 4 exceeds the shared budget.
	err := e.lockUnitsWant("ln-y", "si-2", iW0, iW1, 4, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	if err.Details["shortfall"] == nil {
		t.Fatalf("budget conflict must report the shortfall: %+v", err.Details)
	}
	if st := e.state(); len(st.Reservations) != 1 {
		t.Fatalf("refused lock must not occupy Y: %d reservations", len(st.Reservations))
	}
	e.lockUnits("ln-y", "si-2", iW0, iW1, 3, nil)
	if _, l, _, _ := totals(e.ledgers()); l != [2]int64{50000, 10000} {
		t.Fatalf("jointly locked = %v, want the full 10-unit budget 50000/10000", l)
	}
	e.lockUnitsWant("ln-y", "si-3", iW0, iW1, 1, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	if rec := e.release(res); rec.Code != http.StatusOK {
		t.Fatalf("release shared budget: %d %s", rec.Code, rec)
	}
	e.lockUnits("ln-y", "si-3", iW0, iW1, 7, nil)
}

// TestIntegrationSharedBottleneckUntargeted proves a single request placed across
// both supplies is accounted against the shared budget as a whole: 11 units is
// refused, 10 units lands.
func TestIntegrationSharedBottleneckUntargeted(t *testing.T) {
	e := newIEnv(t, planning.WithBottleneckGroups(
		map[string]planning.BottleneckBudget{"kv-north": {InputTps: 10 * iUnitIn, OutputTps: 10 * iUnitOut}},
		[]planning.BottleneckGroup{{BottleneckID: "kv-north", SupplyIDs: []string{"ln-x", "ln-y"}}},
	))
	seedSharedBottleneck(t, e)
	e.lockUnitsWant("", "si-1", iW0, iW1, 11, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	e.lockUnits("", "si-2", iW0, iW1, 10, nil)
	if _, l, _, _ := totals(e.ledgers()); l != [2]int64{50000, 10000} {
		t.Fatalf("untargeted locked = %v, want 50000/10000", l)
	}
}

// ============ (b) D fault → stale/not-eligible, old lock kept, explicit release ============

// TestIntegrationDFaultStaleNotEligibleAndRelease drives the D eligibility
// surface over HTTP and proves the E write path honours it:
//   - eligibility disable → old preview Reserve/Move/activate fail and the old lock
//     is kept; an explicit release succeeds with the right audit/event/version;
//   - supply-version promote → an old preview fails SUPPLY_VERSION_STALE while the
//     old lock is kept.
func TestIntegrationDFaultStaleNotEligibleAndRelease(t *testing.T) {
	e := newIEnv(t)
	seedR24(t, e)

	// Preview + lock 5 units on A before any D eligibility record exists.
	v0, eligible := e.supplyVersionOf("ln-a", iW0, iW1)
	if !eligible {
		t.Fatal("ln-a must be eligible before the D fault")
	}
	active := e.signedContract("fault-active", 5)
	e.activate(active, "ln-a", v0, http.StatusOK, "")
	rA := e.state().Reservations[0]

	// D fault: disable eligibility for the stable supply id (line id in phase E).
	dis := e.dPost("/api/v2/supply-eligibility/ln-a/disable", map[string]any{"reason": "node fault"})
	if dis.Code != http.StatusCreated {
		t.Fatalf("eligibility disable = %d %s", dis.Code, dis)
	}

	// The SupplyChanged event is emitted for the supply aggregate.
	if evs := e.pendingEvents(); !findEvent(evs, "SupplyChanged", "ln-a") {
		t.Fatalf("SupplyChanged event for ln-a missing from outbox")
	}

	// The qualified supply now reads ineligible and has a new (bumped) version.
	v1, eligible1 := e.supplyVersionOf("ln-a", iW0, iW1)
	if eligible1 {
		t.Fatal("a D-disabled supply must read as ineligible")
	}
	if v1 == v0 {
		t.Fatalf("a D disable must bump the qualified supply version: %q == %q", v1, v0)
	}

	points := e.ledgers()
	if len(points) != 1 || points[0].CommittedIn != 0 || points[0].CommittedOut != 0 ||
		points[0].SellableIn != 0 || points[0].SellableOut != 0 ||
		points[0].GapIn != 5*iUnitIn || points[0].GapOut != 5*iUnitOut {
		t.Fatalf("disabled supply must report the retained lock as a gap: %+v", points)
	}

	// Old preview Reserve is refused (stale version), and an unversioned lock on
	// the disabled supply is refused NOT_ELIGIBLE.
	e.lockUnitsWant("ln-a", "si-a2", iW0, iW1, 1, http.StatusConflict, "SUPPLY_VERSION_STALE", map[string]any{"supplyVersion": v0})
	e.lockUnitsWant("ln-a", "si-a3", iW0, iW1, 1, http.StatusUnprocessableEntity, "NOT_ELIGIBLE", nil)

	// Old preview Move is refused and the old allocation is kept.
	if rec := e.move(rA, iW1, iW2, "ln-a", v0); rec.Code != http.StatusConflict {
		t.Fatalf("move with stale version: %d %s, want 409", rec.Code, rec)
	}

	// Contract activation with the old preview is refused; the contract stays signed.
	ct := e.signedContract("int-a", 1)
	e.activate(ct, "ln-a", v0, http.StatusConflict, "SUPPLY_VERSION_STALE")
	if st := e.contractStatus(ct); st != "signed" {
		t.Fatalf("refused activation changed the contract: %s", st)
	}

	// The old contract and lock are kept untouched.
	if got := e.contractStatus(active); got != "active" {
		t.Fatalf("fault changed the active contract: %s", got)
	}
	st := e.state()
	if len(st.Reservations) != 1 || st.Reservations[0].Status != "locked" || st.Reservations[0].WindowStart != iW0 || st.Reservations[0].WindowEnd != iW1 {
		t.Fatalf("refused commits must keep the old lock: %+v", st.Reservations)
	}
	if len(st.CapacityLedgers) != 1 || st.CapacityLedgers[0].ReservedInputTps != 25000 || st.CapacityLedgers[0].ReservedOutputTps != 5000 {
		t.Fatalf("old lock occupancy changed: %+v", st.CapacityLedgers)
	}

	// Explicit, authorised release of the old lock succeeds while the supply is
	// still disabled; audit + event + version state are correct.
	if rec := e.release(rA); rec.Code != http.StatusOK {
		t.Fatalf("explicit release of the old lock: %d %s", rec.Code, rec)
	}
	st = e.state()
	if st.Reservations[0].Status != "released" || st.CapacitySlices[0].State != "idle" ||
		st.CapacityLedgers[0].ReservedInputTps != 0 || st.CapacityLedgers[0].ReservedOutputTps != 0 {
		t.Fatalf("release did not free the lock: %+v / %+v / %+v", st.Reservations[0], st.CapacitySlices[0], st.CapacityLedgers[0])
	}
	if !containsStr(e.auditActions(rA.ID), "reservation.release") {
		t.Fatalf("release audit missing for %s: %v", rA.ID, e.auditActions(rA.ID))
	}
	if evs := e.pendingEvents(); !findEvent(evs, "ReservationReleased", rA.ID) {
		t.Fatalf("ReservationReleased event missing for %s", rA.ID)
	}
	// Releasing twice does not double-decrement.
	if rec := e.release(st.Reservations[0]); rec.Code != http.StatusOK || e.state().CapacityLedgers[0].ReservedInputTps != 0 {
		t.Fatalf("second release: %d reserved=%d", rec.Code, e.state().CapacityLedgers[0].ReservedInputTps)
	}

	// --- supply-version promote path on B (stays eligible) ---
	disB := e.dPost("/api/v2/supply-eligibility/ln-b/disable", map[string]any{"reason": "maintenance probe"})
	if disB.Code != http.StatusCreated {
		t.Fatalf("ln-b eligibility disable = %d %s", disB.Code, disB)
	}
	// Recheck healthy restores eligibility at a fresh version (rev 1 → 2).
	reB := e.dPost("/api/v2/supply-eligibility/ln-b/recheck", map[string]any{"healthy": true, "reason": "recovered"}, `If-Match: "1"`)
	if reB.Code != http.StatusOK {
		t.Fatalf("ln-b recheck = %d %s", reB.Code, reB)
	}
	vb, eligB := e.supplyVersionOf("ln-b", iW0, iW1)
	if !eligB {
		t.Fatal("ln-b must be eligible after a healthy recheck")
	}
	rB := e.lockUnits("ln-b", "si-b1", iW0, iW1, 1, map[string]any{"supplyVersion": vb})

	// Promote the supply version (rev 2 → 3): the old preview goes stale.
	pro := e.dPost("/api/v2/supply-eligibility/ln-b/promote", map[string]any{}, `If-Match: "2"`)
	if pro.Code != http.StatusOK {
		t.Fatalf("ln-b promote = %d %s", pro.Code, pro)
	}
	vb2, eligB2 := e.supplyVersionOf("ln-b", iW0, iW1)
	if !eligB2 || vb2 == vb {
		t.Fatalf("promote: eligible=%v version %q → %q (must be eligible and bumped)", eligB2, vb, vb2)
	}
	e.lockUnitsWant("ln-b", "si-b2", iW0, iW1, 1, http.StatusConflict, "SUPPLY_VERSION_STALE", map[string]any{"supplyVersion": vb})
	if rec := e.move(rB, iW1, iW2, "ln-b", vb); rec.Code != http.StatusConflict {
		t.Fatalf("move with stale version after promote: %d %s, want 409", rec.Code, rec)
	}
	// The old B lock is kept; a lock with the new version succeeds and release works.
	st = e.state()
	var keptB *domain.Reservation
	for i := range st.Reservations {
		if st.Reservations[i].ID == rB.ID {
			keptB = &st.Reservations[i]
		}
	}
	if keptB == nil || keptB.Status != "locked" || keptB.WindowStart != iW0 || keptB.WindowEnd != iW1 {
		t.Fatalf("promote must keep the old B lock: %+v", st.Reservations)
	}
	rB2 := e.lockUnits("ln-b", "si-b2", iW0, iW1, 1, map[string]any{"supplyVersion": vb2})
	if rec := e.release(rB); rec.Code != http.StatusOK {
		t.Fatalf("release old B lock: %d %s", rec.Code, rec)
	}
	_ = rB2
}

// ============ (c) display fallback is never authoritative sellable ============

// TestIntegrationDisplayFallbackNotAuthoritative proves the display fallbacks
// (zero→raw fallback / separate-dimension maximum / a ledger with no covering
// snapshot) are never presented as authoritative sellable and never let the
// write path sell:
//   - explicit zero sellable with non-zero raw/joint/baseline → SELLABLE_ZERO,
//     authoritative read C=0/S=0;
//   - two joint points → the stitched (max dim separately) vector is refused;
//   - a ledger whose window has no snapshot reads Authoritative=false, S=0.
func TestIntegrationDisplayFallbackNotAuthoritative(t *testing.T) {
	// --- zero-sellable line with non-zero raw + baseline ---
	e := newIEnv(t)
	ln := iLine("ln-z", "split", "serving")
	ln.BaselineID = "bl-z"
	seedIFixture(t, e, []domain.Line{ln}, []iSnap{{
		id: "cs-z", line: "ln-z", start: iW0, end: iW1, sellIn: 0, sellOut: 0,
		joints: [][2]int64{{50000, 10000}},
	}})
	// Give the snapshot non-zero raw Input/Output and a certified baseline.
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M1.CapacitySnapshots {
			if s.M1.CapacitySnapshots[i].ID == "cs-z" {
				s.M1.CapacitySnapshots[i].InputTps = 50000
				s.M1.CapacitySnapshots[i].OutputTps = 10000
			}
		}
		s.M1.Baselines = append(s.M1.Baselines, domain.Baseline{
			Metadata: iMeta("bl-z"), Topology: "split", Status: "certified",
			Evidence: domain.BaselineEvidence{
				FeasiblePoints: []domain.FeasiblePoint{{InputTps: 50000, HitTps: 35000, OutputTps: 10000, WindowStart: iW0, WindowEnd: iW1}},
				JointPoints:    []domain.JointPoint{{InputTps: 50000, OutputTps: 10000}},
			},
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	e.lockUnitsWant("ln-z", "si-z1", iW0, iW1, 1, http.StatusConflict, "SELLABLE_ZERO", nil)
	for _, p := range e.points("/api/v2/capacity/supply?lineId=ln-z") {
		if p.CommittedIn != 0 || p.CommittedOut != 0 || p.SellableIn != 0 || p.SellableOut != 0 {
			t.Fatalf("explicit zero must stay 0 (no raw/baseline fallback): %+v", p)
		}
	}
	if st := e.state(); len(st.Reservations) != 0 || len(st.CapacityLedgers) != 0 {
		t.Fatalf("SELLABLE_ZERO left partial occupation: %+v", st.Reservations)
	}

	// --- two joint points: the stitched (max-dim) vector is refused ---
	e2 := newIEnv(t)
	seedIFixture(t, e2, []domain.Line{iLine("ln-j", "mixed", "serving")}, []iSnap{{
		id: "cs-j", line: "ln-j", start: iW0, end: iW1, sellIn: 50000, sellOut: 10000,
		joints: [][2]int64{{50000, 6000}, {30000, 10000}},
	}})
	rec := e2.lock("ln-j", "si-j1", iW0, iW1, 50000, 10000, nil)
	e2.wantError(rec, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT")

	// --- a ledger whose window has no covering snapshot is non-authoritative ---
	if err := e.st.Mutate(func(s *store.State) error {
		s.M2.CapacityLedgers = append(s.M2.CapacityLedgers, domain.CapacityLedger{
			Metadata: iMeta("led-hist"), LineID: "ln-ghost", WindowStart: iW0, WindowEnd: iW1,
			CommittedInputTps: 7000, CommittedOutputTps: 3000, ReservedInputTps: 2000, ReservedOutputTps: 1000,
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, p := range e.points("/api/v2/capacity/ledgers?lineId=ln-ghost&limit=100") {
		if p.LineID != "ln-ghost" {
			continue
		}
		found = true
		if p.Authoritative {
			t.Fatalf("a ledger with no snapshot must not be authoritative: %+v", p)
		}
		if p.SellableIn != 0 || p.SellableOut != 0 {
			t.Fatalf("non-authoritative display fallback must not be sellable: %+v", p)
		}
	}
	if !found {
		t.Fatal("expected the ln-ghost ledger point to be listed")
	}
}

// ============ route coexistence / default deny ============

// TestIntegrationRouteCoexistence proves the D routes register alongside the M1
// line route and the ledger read surface without shadowing, and that the D
// surface keeps default-deny (403 SCOPE_DENIED) and unauthenticated 401.
func TestIntegrationRouteCoexistence(t *testing.T) {
	e := newIEnv(t)
	seedR24(t, e)
	e.lockUnits("ln-a", "si-a1", iW0, iW1, 1, nil)
	led := e.ledgers()[0]

	// Frozen M1 line route + ledger read surface stay reachable.
	if r := e.do(http.MethodGet, "/api/v2/capacity/lines/ln-a", iPlanner, nil); r.Code != http.StatusOK {
		t.Fatalf("M1 line route: %d %s", r.Code, r)
	}
	if r := e.do(http.MethodGet, "/api/v2/capacity/ledgers/"+led.LedgerID+"/slices", iPlanner, nil); r.Code != http.StatusOK {
		t.Fatalf("ledger slices: %d %s", r.Code, r)
	}
	if r := e.do(http.MethodGet, "/api/v2/capacity/ledgers/"+led.LedgerID, iPlanner, nil); r.Code != http.StatusOK {
		t.Fatalf("ledger detail: %d %s", r.Code, r)
	}
	// D read surfaces answer for an authorised ops caller.
	for _, p := range []string{"/api/v2/service-bindings", "/api/v2/supply-eligibility", "/api/v2/line-placements", "/api/v2/line-endpoints"} {
		if r := e.dGet(p); r.Code != http.StatusOK {
			t.Fatalf("GET %s: %d %s", p, r.Code, r)
		}
	}
	// Default deny: a subject with no grants gets 403 SCOPE_DENIED; no token 401.
	if r := e.do(http.MethodGet, "/api/v2/service-bindings", iStranger, nil); r.Code != http.StatusForbidden {
		t.Fatalf("stranger D read: %d, want 403", r.Code)
	}
	if r := e.do(http.MethodGet, "/api/v2/service-bindings", "", nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous D read: %d, want 401", r.Code)
	}
	if r := e.do(http.MethodGet, "/api/v2/capacity/ledgers", iStranger, nil); r.Code != http.StatusForbidden {
		t.Fatalf("stranger ledger read: %d, want 403", r.Code)
	}
}

func containsStr(xs []string, want string) bool {
	for _, x := range xs {
		if x == want {
			return true
		}
	}
	return false
}

func TestIntegrationSharedBottleneckMissingBudget(t *testing.T) {
	e := newIEnv(t, planning.WithBottleneckGroups(nil, []planning.BottleneckGroup{
		{BottleneckID: "kv-north", SupplyIDs: []string{"ln-x", "ln-y"}},
		{BottleneckID: "solo", SupplyIDs: []string{"ln-z", "ln-z"}},
	}))
	seedIFixture(t, e,
		[]domain.Line{iLine("ln-x", "split", "serving"), iLine("ln-y", "split", "serving"), iLine("ln-z", "split", "serving")},
		[]iSnap{
			{id: "cs-x", line: "ln-x", start: iW0, end: iW1, sellIn: 10 * iUnitIn, sellOut: 10 * iUnitOut},
			{id: "cs-y", line: "ln-y", start: iW0, end: iW1, sellIn: 10 * iUnitIn, sellOut: 10 * iUnitOut},
			{id: "cs-z", line: "ln-z", start: iW0, end: iW1, sellIn: iUnitIn, sellOut: iUnitOut},
		})
	for _, line := range []string{"ln-x", "ln-y"} {
		err := e.lockUnitsWant(line, "si-1", iW0, iW1, 1, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
		if err.Details["bottleneckId"] != "kv-north" || err.Details["reason"] == nil {
			t.Fatalf("missing-budget details for %s: %+v", line, err.Details)
		}
		points := e.points("/api/v2/capacity/supply?lineId=" + line + "&windowStart=" + iW0 + "&windowEnd=" + iW1)
		if len(points) != 1 || points[0].Authoritative || points[0].Eligible || points[0].SellableIn != 0 || points[0].SellableOut != 0 {
			t.Fatalf("supply %s should be unsellable: %+v", line, points)
		}
	}
	if len(e.state().Reservations) != 0 {
		t.Fatal("rejected requests created reservations")
	}
	ct := e.signedContract("missing-budget", 1)
	e.activate(ct, "ln-x", "", http.StatusConflict, "CAPACITY_CONFLICT")
	if got := e.contractStatus(ct); got != "signed" {
		t.Fatalf("failed activation must retain signed contract: %s", got)
	}
	res := e.lockUnits("", "si-2", iW0, iW1, 1, nil)
	if rec := e.move(res, iW0, iW1, "ln-y", ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("move into a group without a budget: %d %s", rec.Code, rec)
	}
	ledgers := e.ledgers()
	if len(ledgers) != 1 || ledgers[0].LineID != "ln-z" || ledgers[0].LockedIn != iUnitIn {
		t.Fatalf("untargeted reservation must stay on independent supply: %+v", ledgers)
	}
	rec := e.do(http.MethodGet, "/api/v2/capacity/summary?windowStart="+iW0+"&windowEnd="+iW1, iPlanner, nil)
	var summary iPoint
	if err := json.Unmarshal(rec.Body, &summary); err != nil || rec.Code != http.StatusOK ||
		summary.SellableIn != 0 || summary.SellableOut != 0 {
		t.Fatalf("summary must exclude supply with missing budgets: %d %s (%v)", rec.Code, rec, err)
	}
}
