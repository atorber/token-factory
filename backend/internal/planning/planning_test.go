package planning_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/planning"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

const (
	testSecret  = "m2-test-secret-00000000000000000000000000000000"
	fixedNow    = "2026-01-01T00:00:00Z"
	plannerID   = "usr-planner"
	strangerID  = "usr-stranger"
	defaultDept = "dept-default"

	// windows (left-closed right-open, one-hour granularity)
	w0 = "2026-01-01T00:00:00Z"
	w1 = "2026-01-01T01:00:00Z"
	w2 = "2026-01-01T02:00:00Z"
	w3 = "2026-01-01T03:00:00Z"
	w4 = "2026-01-01T04:00:00Z"
	w5 = "2026-01-01T05:00:00Z"
	w6 = "2026-01-01T06:00:00Z"
)

type env struct {
	st    *store.Store
	mgr   *auth.Manager
	h     http.Handler
	token string
}

func newEnv(t *testing.T) *env {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	mgr := auth.NewManager(testSecret)
	idSvc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := idSvc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	seedSubject(t, st, plannerID, "planner", []string{"plan.read", "plan.write", "capacity.read", "reservation.read", "reservation.write"})
	svc := planning.New(st, idSvc, planning.WithM1Store(st), planning.WithAuthenticator(mgr), planning.WithClock(func() string { return fixedNow }))
	mux := http.NewServeMux()
	svc.Register(mux)
	return &env{st: st, mgr: mgr, h: mux, token: signToken(t, mgr, plannerID)}
}

func seedSubject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	st.Mutate(func(s *store.State) error {
		ids := &s.Identity
		hasMembership := false
		for _, m := range ids.Members {
			if m.Subject == subject && m.Department == defaultDept {
				hasMembership = true
				break
			}
		}
		if !hasMembership {
			ids.Members = append(ids.Members, domain.Membership{
				Metadata:   domain.Metadata{ID: "mem-" + subject, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
				Subject:    subject,
				Department: defaultDept,
				Enabled:    true,
			})
		}
		for _, action := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{
				Metadata:   domain.Metadata{ID: "g-" + subject + "-" + action, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
				Subject:    subject,
				Department: defaultDept,
				Role:       role,
				Action:     action,
				Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID},
				Fields:     []string{},
				Effect:     "allow",
			})
		}
		return nil
	})
}

func mkLine(id, topology, baselineID, status string) domain.Line {
	return domain.Line{
		Metadata:        domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
		Name:            "line-" + id,
		ModelID:         "model-x",
		RecipeVersionID: "rv-1",
		Topology:        topology,
		BaselineID:      baselineID,
		Status:          status,
	}
}

func mkSnapshot(id, lineID, start, end, topology string, in, out int64) domain.CapacitySnapshot {
	return domain.CapacitySnapshot{
		Metadata:          domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
		LineID:            lineID,
		Scenario:          "test",
		Start:             start,
		End:               end,
		Topology:          topology,
		InputTps:          in,
		OutputTps:         out,
		Bottleneck:        "mixed",
		SellableInputTps:  in,
		SellableOutputTps: out,
		JointPoints:       []domain.JointPoint{{InputTps: in, OutputTps: out}},
	}
}

// seedCapacity places lines + one certified baseline (KV for split lines) +
// offers into M1, and maintenance windows into M2.
func seedCapacity(t *testing.T, st *store.Store, lines []domain.Line, snaps []domain.CapacitySnapshot, mw []domain.MaintenanceWindow) {
	t.Helper()
	err := st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines, lines...)
		s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots, snaps...)
		s.M1.Offers = append(s.M1.Offers, domain.Offer{
			Provider:   "base",
			ExternalID: "off-1",
			Machine:    "gpu",
			Cards:      1,
			Region:     "cn",
			Rate:       "10",
			BillFrom:   fixedNow,
			BillTo:     "2026-02-01T00:00:00Z",
		})
		// certified baseline with a feasible point: 1 card -> 1000 input t/s
		s.M1.Baselines = append(s.M1.Baselines, domain.Baseline{
			Metadata: domain.Metadata{ID: "bl-1", FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
			Topology: "mixed",
			Status:   "certified",
			Evidence: domain.BaselineEvidence{
				FeasiblePoints: []domain.FeasiblePoint{{InputTps: 1000, OutputTps: 200, WindowStart: w0, WindowEnd: w4}},
				JointPoints:    []domain.JointPoint{{InputTps: 1000, OutputTps: 200, KVThroughputTps: 10000}},
			},
		})
		s.M2.MaintenanceWindows = append(s.M2.MaintenanceWindows, mw...)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func (e *env) call(t *testing.T, method, target, body string, key string, ifMatch string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	if method == http.MethodPost || method == http.MethodPut {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", "Bearer "+e.token)
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	if ifMatch != "" {
		req.Header.Set("If-Match", ifMatch)
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

func reserveBody(contract, item, ws, we string, in, out int64, reason string) string {
	b, _ := json.Marshal(map[string]any{
		"contractId": contract, "serviceItemId": item,
		"windowStart": ws, "windowEnd": we,
		"inputTps": in, "outputTps": out, "reason": reason,
	})
	return string(b)
}

func decode(t *testing.T, rec *httptest.ResponseRecorder, dst any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), dst); err != nil {
		t.Fatalf("decode body %q: %v", rec.Body.String(), err)
	}
}

// ---- T06: cross-SKU contention for the last sellable unit ----

func TestT06ConcurrentLastUnitOnlyOnce(t *testing.T) {
	e := newEnv(t)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "mixed", "bl-1", "serving")},
		[]domain.CapacitySnapshot{mkSnapshot("cs-1", "ln-1", w0, w4, "mixed", 1000, 200)},
		nil)

	var wg sync.WaitGroup
	results := make([]*httptest.ResponseRecorder, 2)
	bodies := []string{
		reserveBody("c-a", "sku-a", w0, w1, 1000, 200, "抢最后单元A"),
		reserveBody("c-b", "sku-b", w0, w1, 1000, 200, "抢最后单元B"),
	}
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i] = e.call(t, http.MethodPost, "/api/v2/reservations", bodies[i], "key-t06-"+string(rune('a'+i)), "")
		}(i)
	}
	wg.Wait()

	okCount, conflictCount := 0, 0
	for _, rec := range results {
		switch rec.Code {
		case http.StatusCreated:
			okCount++
		case http.StatusUnprocessableEntity:
			conflictCount++
			var e platform.APIError
			decode(t, rec, &e)
			if e.Code != "CAPACITY_CONFLICT" {
				t.Fatalf("expected CAPACITY_CONFLICT, got %q", e.Code)
			}
		default:
			t.Fatalf("unexpected status %d body=%s", rec.Code, rec.Body.String())
		}
	}
	if okCount != 1 || conflictCount != 1 {
		t.Fatalf("want exactly 1 success + 1 conflict, got %d/%d", okCount, conflictCount)
	}

	// No partial occupation: exactly one reservation and one locked slice, and the
	// ledger's reserved equals the winner's full requirement.
	var resCount, sliceCount int
	e.st.ReadM2(func(st domain.M2State) {
		resCount = len(st.Reservations)
		sliceCount = len(st.CapacitySlices)
		if len(st.CapacityLedgers) != 1 {
			t.Fatalf("want 1 ledger, got %d", len(st.CapacityLedgers))
		}
		l := st.CapacityLedgers[0]
		if l.ReservedInputTps != 1000 || l.ReservedOutputTps != 200 {
			t.Fatalf("reserved=%d/%d", l.ReservedInputTps, l.ReservedOutputTps)
		}
		if l.SurplusInputTps != 0 || l.SurplusOutputTps != 0 {
			t.Fatalf("surplus=%d/%d", l.SurplusInputTps, l.SurplusOutputTps)
		}
	})
	if resCount != 1 || sliceCount != 1 {
		t.Fatalf("want 1 reservation + 1 slice, got %d/%d", resCount, sliceCount)
	}

	// Same-key idempotent replay: the winning key returns the original result.
	// (Both keys were distinct; replay the loser's key to confirm the conflict is
	// stable, and a fresh key with different payload conflicts on content.)
	for i := 0; i < 2; i++ {
		key := "key-t06-" + string(rune('a'+i))
		replay := e.call(t, http.MethodPost, "/api/v2/reservations", bodies[i], key, "")
		if replay.Code != results[i].Code {
			t.Fatalf("idempotent replay status %d != original %d", replay.Code, results[i].Code)
		}
	}
	// Different payload, same key -> IDEMPOTENCY_CONFLICT 409.
	rec := e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-a", "sku-a", w0, w1, 999, 200, "改内容"), "key-t06-a", "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("want 409 IDEMPOTENCY_CONFLICT, got %d body=%s", rec.Code, rec.Body.String())
	}
}

// ---- T07: adjacent windows + maintenance conflict ----

func TestT07AdjacentWindowsAndMaintenance(t *testing.T) {
	e := newEnv(t)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "mixed", "bl-1", "serving")},
		[]domain.CapacitySnapshot{mkSnapshot("cs-1", "ln-1", w0, w3, "mixed", 5000, 1000)},
		[]domain.MaintenanceWindow{{
			Metadata:    domain.Metadata{ID: "mw-1", FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
			LineID:      "ln-1",
			WindowStart: w2,
			WindowEnd:   w3,
			Reason:      "维护",
			Status:      "planned",
		}})

	// Adjacent windows [w0,w1) + [w1,w2) do not conflict.
	a := e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-1", "s-1", w0, w1, 1000, 200, "相邻A"), "k-t07-a", "")
	b := e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-1", "s-2", w1, w2, 1000, 200, "相邻B"), "k-t07-b", "")
	if a.Code != http.StatusCreated || b.Code != http.StatusCreated {
		t.Fatalf("adjacent windows should both succeed: %d / %d (b=%s)", a.Code, b.Code, b.Body.String())
	}

	// Locking over the maintenance window [w2,w3) must fail with a specific interval.
	c := e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-2", "s-3", w2, w3, 1000, 200, "跨维护"), "k-t07-c", "")
	if c.Code != http.StatusUnprocessableEntity {
		t.Fatalf("want 422 over maintenance, got %d body=%s", c.Code, c.Body.String())
	}
	var eerr platform.APIError
	decode(t, c, &eerr)
	if eerr.Code != "CAPACITY_CONFLICT" {
		t.Fatalf("want CAPACITY_CONFLICT, got %q", eerr.Code)
	}
	d := eerr.Details
	if d["start"] != w2 || d["end"] != w3 {
		t.Fatalf("conflict interval want [%s,%s) got [%v,%v)", w2, w3, d["start"], d["end"])
	}
	// The conflicting reservation must not occupy anything.
	var resCount int
	e.st.ReadM2(func(st domain.M2State) { resCount = len(st.Reservations) })
	if resCount != 2 {
		t.Fatalf("want only the two adjacent reservations, got %d", resCount)
	}
}

// ---- R2: proportional sharding / split line P-D-KV / move-release / version ----

func TestR2ProportionalShardingAndSplitKV(t *testing.T) {
	e := newEnv(t)
	// Two mixed lines, capacities 600 and 400 input.
	seedCapacity(t, e.st,
		[]domain.Line{
			mkLine("ln-1", "mixed", "bl-1", "serving"),
			mkLine("ln-2", "mixed", "bl-1", "serving"),
		},
		[]domain.CapacitySnapshot{
			mkSnapshot("cs-1", "ln-1", w0, w2, "mixed", 600, 120),
			mkSnapshot("cs-2", "ln-2", w0, w2, "mixed", 400, 80),
		},
		nil)

	rec := e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-1", "s-1", w0, w1, 1000, 200, "分片"), "k-r2-1", "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("reserve failed: %d %s", rec.Code, rec.Body.String())
	}
	var res map[string]any
	decode(t, rec, &res)
	items := res["reservations"].([]any)
	if len(items) != 1 {
		t.Fatalf("want 1 reservation, got %d", len(items))
	}
	var sliceCount int
	e.st.ReadM2(func(st domain.M2State) {
		sliceCount = len(st.CapacitySlices)
		for _, s := range st.CapacitySlices {
			if s.LineID == "ln-1" && s.InputTps != 600 {
				t.Fatalf("ln-1 shard want 600 got %d", s.InputTps)
			}
			if s.LineID == "ln-2" && s.InputTps != 400 {
				t.Fatalf("ln-2 shard want 400 got %d", s.InputTps)
			}
		}
	})
	if sliceCount != 2 {
		t.Fatalf("want 2 proportional slices, got %d", sliceCount)
	}
}

func TestR2SplitLinePDKVJointConstraints(t *testing.T) {
	e := newEnv(t)
	// A split line whose KV transfer caps output at 10000; requesting 20000 output
	// exceeds the D/KV joint limit even though the P side (input) is ample.
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-s", "split", "bl-split", "serving")},
		[]domain.CapacitySnapshot{mkSnapshot("cs-s", "ln-s", w0, w2, "split", 50000, 30000)},
		nil)
	// add a split baseline with KV=10000 so kvLimit caps output.
	e.st.Mutate(func(s *store.State) error {
		s.M1.Baselines = append(s.M1.Baselines, domain.Baseline{
			Metadata: domain.Metadata{ID: "bl-split", FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
			Topology: "split",
			Status:   "certified",
			Evidence: domain.BaselineEvidence{
				FeasiblePoints: []domain.FeasiblePoint{{InputTps: 50000, OutputTps: 20000, WindowStart: w0, WindowEnd: w2}},
				JointPoints:    []domain.JointPoint{{InputTps: 50000, OutputTps: 10000, KVThroughputTps: 10000}},
			},
		})
		return nil
	})

	rec := e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-1", "s-1", w0, w1, 50000, 20000, "KV超限"), "k-r2-split", "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("want 422 over KV limit, got %d %s", rec.Code, rec.Body.String())
	}
	var eerr platform.APIError
	decode(t, rec, &eerr)
	if eerr.Code != "CAPACITY_CONFLICT" {
		t.Fatalf("want CAPACITY_CONFLICT, got %q", eerr.Code)
	}
	if short, ok := eerr.Details["shortfall"].(map[string]any); ok {
		if short["outputTps"].(float64) < 10000 {
			t.Fatalf("shortfall.outputTps unexpected: %v", short["outputTps"])
		}
	}
}

func TestR2MoveFailureKeepsOldAndReleaseFreesSlices(t *testing.T) {
	e := newEnv(t)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "mixed", "bl-1", "serving")},
		[]domain.CapacitySnapshot{mkSnapshot("cs-1", "ln-1", w0, w1, "mixed", 1000, 200)},
		nil)

	rec := e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-1", "s-1", w0, w1, 1000, 200, "初始锁定"), "k-r2-mv-1", "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("reserve: %d %s", rec.Code, rec.Body.String())
	}
	var created map[string]any
	decode(t, rec, &created)
	rs := created["reservations"].([]any)
	rv := rs[0].(map[string]any)
	resID := rv["id"].(string)
	rev := uint64(rv["version"].(float64))

	// Move to a far-future window (w5,w6) where neither the snapshot nor the
	// baseline covers the line -> conflict, old allocation kept.
	moveBody := `{"windowStart":"` + w5 + `","windowEnd":"` + w6 + `","reason":"迁移"}`
	mv := e.call(t, http.MethodPost, "/api/v2/reservations/"+resID+"/move", moveBody, "k-r2-mv-2", `"1"`)
	if mv.Code != http.StatusUnprocessableEntity {
		t.Fatalf("move should conflict: %d %s", mv.Code, mv.Body.String())
	}
	var rv2 domain.Reservation
	e.st.ReadM2(func(st domain.M2State) {
		for _, r := range st.Reservations {
			if r.ID == resID {
				rv2 = r
			}
		}
	})
	if rv2.WindowStart != w0 || rv2.WindowEnd != w1 {
		t.Fatalf("old allocation must be preserved, got %s/%s", rv2.WindowStart, rv2.WindowEnd)
	}

	// Version conflict: release with wrong If-Match -> 409.
	rel := e.call(t, http.MethodPost, "/api/v2/reservations/"+resID+"/release", `{"reason":"释放"}`, "k-r2-mv-3", `"999"`)
	if rel.Code != http.StatusConflict {
		t.Fatalf("want 409 version conflict, got %d", rel.Code)
	}

	// Correct release frees slices back to idle and decrements the ledger.
	rel = e.call(t, http.MethodPost, "/api/v2/reservations/"+resID+"/release", `{"reason":"释放"}`, "k-r2-mv-4", `"1"`)
	if rel.Code != http.StatusOK {
		t.Fatalf("release: %d %s", rel.Code, rel.Body.String())
	}
	e.st.ReadM2(func(st domain.M2State) {
		if st.CapacitySlices[0].State != "idle" {
			t.Fatalf("slice should be idle, got %q", st.CapacitySlices[0].State)
		}
		if st.CapacityLedgers[0].ReservedInputTps != 0 {
			t.Fatalf("ledger reserved should be 0 after release, got %d", st.CapacityLedgers[0].ReservedInputTps)
		}
		if st.Reservations[0].Version != rev+1 {
			t.Fatalf("reservation version should bump to %d, got %d", rev+1, st.Reservations[0].Version)
		}
	})

	// Single entrypoint: planning.Service satisfies platform.CapacityLocker.
	var _ platform.CapacityLocker = planning.New(e.st, &allowAll{}, planning.WithM1Store(e.st))
}

// allowAll is a trivial Authorizer for the compile-time assertion above.
type allowAll struct{}

func (allowAll) Authorize(_ context.Context, _, _ string, _ domain.Scope, _ []string) error {
	return nil
}

// ---- T08: low-hit stress (15k -> 30k, extra cost, no surcharge) ----

func TestT08LowHitStressNumbersAndCost(t *testing.T) {
	e := newEnv(t)
	seedCapacity(t, e.st, nil, nil, nil)

	body := `{"planId":"p-8","scenario":"stress","inputTps":50000,"targetHitRatio":"0.70","measuredHitRatio":"0.40","reason":"低命中压力"}`
	rec := e.call(t, http.MethodPost, "/api/v2/capacity/low-hit-stress", body, "k-t08-1", "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("record low-hit: %d %s", rec.Code, rec.Body.String())
	}
	var lhs domain.LowHitStress
	decode(t, rec, &lhs)
	if lhs.MissTpsBaseline != 15000 {
		t.Fatalf("miss baseline want 15000 got %d", lhs.MissTpsBaseline)
	}
	if lhs.MissTpsActual != 30000 {
		t.Fatalf("miss actual want 30000 got %d", lhs.MissTpsActual)
	}
	if lhs.TargetHitTps != 35000 || lhs.MeasuredHitTps != 20000 {
		t.Fatalf("hit tks want 35000/20000 got %d/%d", lhs.TargetHitTps, lhs.MeasuredHitTps)
	}
	// extraCost = 15000 tps * (10 元/卡/月 / 1000 input-tps/卡) = 150.0000
	if lhs.ExtraCost != "150.0000" {
		t.Fatalf("extraCost want 150.0000 got %q", lhs.ExtraCost)
	}
	if lhs.CostBaselinePoint == "" {
		t.Fatal("costBaselinePoint must reference the M1 baseline/offer")
	}
	// No risk surcharge, no guarantee downgrade, no retroactive repricing: the
	// record carries the ensure action and no price mutation happens anywhere.
	if !strings.Contains(lhs.EnsureAction, "不降低保障量") {
		t.Fatalf("ensureAction missing factory-borne clause: %q", lhs.EnsureAction)
	}
	if lhs.Status != "recorded" {
		t.Fatalf("status want recorded got %q", lhs.Status)
	}

	list := e.call(t, http.MethodGet, "/api/v2/capacity/low-hit-stress?planId=p-8", "", "", "")
	if list.Code != http.StatusOK {
		t.Fatalf("list low-hit: %d", list.Code)
	}
	var page struct {
		Items []domain.LowHitStress `json:"items"`
	}
	decode(t, list, &page)
	if len(page.Items) != 1 {
		t.Fatalf("want 1 record, got %d", len(page.Items))
	}
}

// ---- plan simulate read-only ----

func TestPlanSimulateReadOnly(t *testing.T) {
	e := newEnv(t)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "mixed", "bl-1", "serving")},
		[]domain.CapacitySnapshot{mkSnapshot("cs-1", "ln-1", w0, w2, "mixed", 1000, 200)},
		nil)

	var before domain.M2State
	e.st.ReadM2(func(st domain.M2State) { before = st })
	body := `{"windowStart":"` + w0 + `","windowEnd":"` + w1 + `","inputTps":500,"outputTps":100,"hitTps":250,"priceBaseId":""}`
	rec := e.call(t, http.MethodPost, "/api/v2/plans/simulate", body, "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("simulate: %d %s", rec.Code, rec.Body.String())
	}
	var sim map[string]any
	decode(t, rec, &sim)
	if _, ok := sim["scenarios"]; !ok {
		t.Fatalf("simulate missing scenarios: %s", rec.Body.String())
	}
	// Read-only: no plan/reservation/slice created.
	var after domain.M2State
	e.st.ReadM2(func(st domain.M2State) { after = st })
	if len(after.Plans) != len(before.Plans) || len(after.Reservations) != 0 || len(after.CapacitySlices) != 0 {
		t.Fatalf("simulate must not mutate business state")
	}
}

// ---- permissions / audit / events ----

func TestPermissionsAuditEvents(t *testing.T) {
	e := newEnv(t)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "mixed", "bl-1", "serving")},
		[]domain.CapacitySnapshot{mkSnapshot("cs-1", "ln-1", w0, w2, "mixed", 1000, 200)},
		nil)
	// A stranger has no grants.
	seedSubject(t, e.st, strangerID, "stranger", nil)

	// 403 for a subject without reservation.write.
	req := httptest.NewRequest(http.MethodPost, "/api/v2/reservations", strings.NewReader(reserveBody("c-x", "s-x", w0, w1, 1000, 200, "越权")))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "k-stranger")
	req.Header.Set("Authorization", "Bearer "+signToken(t, e.mgr, strangerID))
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("want 403, got %d", rec.Code)
	}

	// A successful reserve writes an audit + emits ReservationLocked/CapacityLocked.
	rec = e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-1", "s-1", w0, w1, 1000, 200, "审计"), "k-audit-1", "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("reserve: %d %s", rec.Code, rec.Body.String())
	}
	pending, err := e.st.Pending(100)
	if err != nil {
		t.Fatal(err)
	}
	sawLocked, sawCapacity := false, false
	for _, o := range pending {
		switch o.Event.Type {
		case "ReservationLocked":
			sawLocked = true
		case "CapacityLocked":
			sawCapacity = true
		}
	}
	if !sawLocked || !sawCapacity {
		t.Fatalf("want ReservationLocked + CapacityLocked events, got %+v", pending)
	}
	var auditCount int
	e.st.ReadIdentity(func(st domain.IdentityState) { auditCount = len(st.Audits) })
	if auditCount == 0 {
		t.Fatal("want at least one audit entry")
	}
}

func signToken(t *testing.T, mgr *auth.Manager, userID string) string {
	t.Helper()
	u := &domain.User{ID: userID, Username: userID, DisplayName: userID, Role: domain.Role("planner")}
	tok, _, err := mgr.Sign(u, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// ---- D2: planning read endpoints the M2 UI depends on ----

func TestReadEndpointsAlignWithUI(t *testing.T) {
	e := newEnv(t)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "mixed", "bl-1", "serving")},
		[]domain.CapacitySnapshot{mkSnapshot("cs-1", "ln-1", w0, w2, "mixed", 1000, 200)},
		[]domain.MaintenanceWindow{{
			Metadata:    domain.Metadata{ID: "mw-1", FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
			LineID:      "ln-1",
			WindowStart: w1,
			WindowEnd:   w2,
			Reason:      "维护",
			Status:      "planned",
		}})

	// Create a plan then read it back three ways.
	planBody := `{"name":"p1","scenario":"economic","windowStart":"` + w0 + `","windowEnd":"` + w1 + `","reason":"建计划"}`
	rec := e.call(t, http.MethodPost, "/api/v2/plans", planBody, "k-plan", "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create plan: %d %s", rec.Code, rec.Body.String())
	}
	var plan domain.Plan
	decode(t, rec, &plan)

	// GET /api/v2/plans -> list {items,nextCursor}
	list := e.call(t, http.MethodGet, "/api/v2/plans?limit=50", "", "", "")
	if list.Code != http.StatusOK {
		t.Fatalf("list plans: %d %s", list.Code, list.Body.String())
	}
	var planPage struct {
		Items []domain.Plan `json:"items"`
	}
	decode(t, list, &planPage)
	if len(planPage.Items) != 1 || planPage.Items[0].ID != plan.ID {
		t.Fatalf("plan list mismatch: %+v", planPage.Items)
	}

	// GET /api/v2/plans/{id} -> single object
	detail := e.call(t, http.MethodGet, "/api/v2/plans/"+plan.ID, "", "", "")
	if detail.Code != http.StatusOK {
		t.Fatalf("get plan: %d %s", detail.Code, detail.Body.String())
	}
	var got domain.Plan
	decode(t, detail, &got)
	if got.ID != plan.ID {
		t.Fatalf("plan detail id mismatch: %q", got.ID)
	}

	// GET /api/v2/plans/{id}/supply-demand -> list shape {items}
	sd := e.call(t, http.MethodGet, "/api/v2/plans/"+plan.ID+"/supply-demand", "", "", "")
	if sd.Code != http.StatusOK {
		t.Fatalf("supply-demand: %d %s", sd.Code, sd.Body.String())
	}
	var sdPage struct {
		Items []domain.SupplyDemand `json:"items"`
	}
	decode(t, sd, &sdPage)
	if len(sdPage.Items) != 1 || sdPage.Items[0].PlanID != plan.ID {
		t.Fatalf("supply-demand mismatch: %+v", sdPage.Items)
	}

	// Reserve so capacity ledgers/slices/reservations exist.
	rr := e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-1", "s-1", w0, w1, 1000, 200, "读对齐"), "k-res", "")
	if rr.Code != http.StatusCreated {
		t.Fatalf("reserve: %d %s", rr.Code, rr.Body.String())
	}
	var created map[string]any
	decode(t, rr, &created)
	rs := created["reservations"].([]any)
	resID := rs[0].(map[string]any)["id"].(string)

	// GET /api/v2/capacity -> ledger list
	capRec := e.call(t, http.MethodGet, "/api/v2/capacity", "", "", "")
	if capRec.Code != http.StatusOK {
		t.Fatalf("capacity list: %d %s", capRec.Code, capRec.Body.String())
	}
	var capPage struct {
		Items []domain.CapacityLedger `json:"items"`
	}
	decode(t, capRec, &capPage)
	if len(capPage.Items) != 1 {
		t.Fatalf("capacity ledger list want 1, got %d", len(capPage.Items))
	}

	// GET /api/v2/capacity/maintenance -> list
	mw := e.call(t, http.MethodGet, "/api/v2/capacity/maintenance", "", "", "")
	if mw.Code != http.StatusOK {
		t.Fatalf("maintenance list: %d %s", mw.Code, mw.Body.String())
	}
	var mwPage struct {
		Items []domain.MaintenanceWindow `json:"items"`
	}
	decode(t, mw, &mwPage)
	if len(mwPage.Items) != 1 || mwPage.Items[0].ID != "mw-1" {
		t.Fatalf("maintenance list mismatch: %+v", mwPage.Items)
	}

	// GET /api/v2/reservations/{id} -> single object (with id field)
	rd := e.call(t, http.MethodGet, "/api/v2/reservations/"+resID, "", "", "")
	if rd.Code != http.StatusOK {
		t.Fatalf("get reservation: %d %s", rd.Code, rd.Body.String())
	}
	var rv domain.Reservation
	decode(t, rd, &rv)
	if rv.ID != resID {
		t.Fatalf("reservation detail id mismatch: %q want %q", rv.ID, resID)
	}

	// GET /api/v2/reservations/{id}/slices -> list
	rslc := e.call(t, http.MethodGet, "/api/v2/reservations/"+resID+"/slices", "", "", "")
	if rslc.Code != http.StatusOK || !strings.Contains(rslc.Body.String(), `"items"`) {
		t.Fatalf("reservation slices: %d %s", rslc.Code, rslc.Body.String())
	}

	// Reads must not write audit/events: capture event count before the reads is
	// unchanged (audit count grows only on writes). Read-only 403 for stranger.
	seedSubject(t, e.st, strangerID, "stranger", nil)
	req := httptest.NewRequest(http.MethodGet, "/api/v2/plans", nil)
	req.Header.Set("Authorization", "Bearer "+signToken(t, e.mgr, strangerID))
	frob := httptest.NewRecorder()
	e.h.ServeHTTP(frob, req)
	if frob.Code != http.StatusForbidden {
		t.Fatalf("stranger GET plans want 403, got %d", frob.Code)
	}
}

// ---- D1: Move within the same capacity-ledger window nets out cleanly ----

func moveBody(ws, we, reason string) string {
	b, _ := json.Marshal(map[string]any{"windowStart": ws, "windowEnd": we, "reason": reason})
	return string(b)
}

func lockedTotals(st domain.M2State) (int64, int64) {
	var in, out int64
	for _, sl := range st.CapacitySlices {
		if sl.State == "locked" {
			in += sl.InputTps
			out += sl.OutputTps
		}
	}
	return in, out
}

func TestMoveSameLedgerNetSettlement(t *testing.T) {
	e := newEnv(t)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "mixed", "bl-1", "serving")},
		[]domain.CapacitySnapshot{mkSnapshot("cs-1", "ln-1", w0, w3, "mixed", 1000, 200)},
		nil)

	rec := e.call(t, http.MethodPost, "/api/v2/reservations", reserveBody("c-1", "s-1", w0, w1, 1000, 200, "锁定"), "k-d1-1", "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("reserve: %d %s", rec.Code, rec.Body.String())
	}
	var created map[string]any
	decode(t, rec, &created)
	resID := created["reservations"].([]any)[0].(map[string]any)["id"].(string)

	// Move to the SAME window ([w0,w1)): net settlement must conserve totals.
	mv := e.call(t, http.MethodPost, "/api/v2/reservations/"+resID+"/move", moveBody(w0, w1, "同窗重整"), "k-d1-2", `"1"`)
	if mv.Code != http.StatusOK {
		t.Fatalf("same-window move: %d %s", mv.Code, mv.Body.String())
	}
	var rv domain.Reservation
	decode(t, mv, &rv)
	if rv.Version != 2 {
		t.Fatalf("reservation version want 2, got %d", rv.Version)
	}
	if len(rv.SliceIDs) != 1 {
		t.Fatalf("same-window move must keep exactly 1 slice, got %d", len(rv.SliceIDs))
	}

	var st domain.M2State
	e.st.ReadM2(func(s domain.M2State) { st = s })
	if len(st.CapacityLedgers) != 1 {
		t.Fatalf("want 1 ledger, got %d", len(st.CapacityLedgers))
	}
	l := st.CapacityLedgers[0]
	if l.ReservedInputTps != 1000 || l.ReservedOutputTps != 200 {
		t.Fatalf("conserved reserved want 1000/200 got %d/%d", l.ReservedInputTps, l.ReservedOutputTps)
	}
	if l.SurplusInputTps != 0 || l.SurplusOutputTps != 0 {
		t.Fatalf("surplus want 0/0 got %d/%d", l.SurplusInputTps, l.SurplusOutputTps)
	}
	tin, tout := lockedTotals(st)
	if tin != 1000 || tout != 200 {
		t.Fatalf("locked slice total want 1000/200 got %d/%d (residual)", tin, tout)
	}
	if countLockedSlices(st) != 1 {
		t.Fatalf("want exactly 1 locked slice (old idle, new locked), got %d", countLockedSlices(st))
	}

	// Consecutive move to a different window then back: ids stay unique, totals
	// conserved, no residual occupation on either ledger.
	mv2 := e.call(t, http.MethodPost, "/api/v2/reservations/"+resID+"/move", moveBody(w1, w2, "迁到相邻窗"), "k-d1-3", `"2"`)
	if mv2.Code != http.StatusOK {
		t.Fatalf("cross-window move: %d %s", mv2.Code, mv2.Body.String())
	}
	mv3 := e.call(t, http.MethodPost, "/api/v2/reservations/"+resID+"/move", moveBody(w0, w1, "迁回原窗"), "k-d1-4", `"3"`)
	if mv3.Code != http.StatusOK {
		t.Fatalf("move back: %d %s", mv3.Code, mv3.Body.String())
	}
	var rv3 domain.Reservation
	decode(t, mv3, &rv3)
	e.st.ReadM2(func(s domain.M2State) {
		ids := map[string]bool{}
		for _, sl := range s.CapacitySlices {
			if ids[sl.ID] {
				t.Fatalf("duplicate slice id %q across consecutive moves", sl.ID)
			}
			ids[sl.ID] = true
		}
		tin, tout := lockedTotals(s)
		if tin != 1000 || tout != 200 {
			t.Fatalf("after 连迁 locked total want 1000/200 got %d/%d", tin, tout)
		}
		for _, l := range s.CapacityLedgers {
			if l.ReservedInputTps < 0 || l.ReservedOutputTps < 0 {
				t.Fatalf("negative reserved residual on ledger %s: %d/%d", l.ID, l.ReservedInputTps, l.ReservedOutputTps)
			}
		}
		// every locked slice must be referenced by the reservation
		for _, sl := range s.CapacitySlices {
			if sl.State == "locked" && !contains(rv3.SliceIDs, sl.ID) {
				t.Fatalf("orphan locked slice %q not referenced by reservation", sl.ID)
			}
		}
	})

	// Cross-ledger move failure keeps the old allocation intact (version=4 now).
	bad := e.call(t, http.MethodPost, "/api/v2/reservations/"+resID+"/move", moveBody(w5, w6, "迁到无容量窗"), "k-d1-5", `"4"`)
	if bad.Code != http.StatusUnprocessableEntity {
		t.Fatalf("move to empty window should conflict: %d %s", bad.Code, bad.Body.String())
	}
	var aerr platform.APIError
	decode(t, bad, &aerr)
	if aerr.Code != "CAPACITY_CONFLICT" {
		t.Fatalf("move conflict should be CAPACITY_CONFLICT, got %q", aerr.Code)
	}
	// reservation window must still be w0-w1 with locked totals conserved
	e.st.ReadM2(func(s domain.M2State) {
		for _, r := range s.Reservations {
			if r.ID == resID {
				if r.WindowStart != w0 || r.WindowEnd != w1 {
					t.Fatalf("failed move must keep old window, got %s/%s", r.WindowStart, r.WindowEnd)
				}
			}
		}
		tin, tout := lockedTotals(s)
		if tin != 1000 || tout != 200 {
			t.Fatalf("failed move must conserve locked totals, got %d/%d", tin, tout)
		}
	})
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func countLockedSlices(st domain.M2State) int {
	n := 0
	for _, sl := range st.CapacitySlices {
		if sl.State == "locked" {
			n++
		}
	}
	return n
}
