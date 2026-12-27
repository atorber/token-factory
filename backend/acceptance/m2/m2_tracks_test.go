//go:build m2

package m2

// Business-rule acceptance tests against the real M2-B (commerce) and M2-P
// (planning) tracks, wired as the integration does (M2-CONTRACTS §7): planning is
// the sole capacity write entrypoint and is injected into commerce via
// WithCapacityLocker. M1 lines/capacity/baselines/offers are seeded as fixtures;
// maintenance windows are pre-seeded into M2 state (the contract defines no
// maintenance creation endpoint). All assertions run for real — no permanent skip.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/commerce"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/planning"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// Subjects & roles (grants per M2-CONTRACTS §4.4).
const (
	salesSubj       = "usr-sales"
	commerceSubj    = "usr-commerce"
	opsSubj         = "usr-ops"
	plannerSubj     = "usr-planner"
	tenantAdminSubj = "usr-tenant-admin"
	strangerSubj    = "usr-stranger"

	deptDefault = "dept-default"
	tracksNow   = "2026-01-01T00:00:00Z"

	// half-open windows (left-closed right-open, hourly)
	tw0 = "2026-01-01T00:00:00Z"
	tw1 = "2026-01-01T01:00:00Z"
	tw2 = "2026-01-01T02:00:00Z"
	tw3 = "2026-01-01T03:00:00Z"
	tw4 = "2026-01-01T04:00:00Z"
	tw5 = "2026-01-01T05:00:00Z"
	tw6 = "2026-01-01T06:00:00Z"
)

type m2env struct {
	st  *store.Store
	mgr *auth.Manager
	svc *identity.Service
	h   http.Handler
}

func tracksTime() time.Time { return time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC) }

func newM2Env(t *testing.T) *m2env {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager(m2TestSecret)
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatal(err)
	}

	seedM2Subject(t, st, salesSubj, "sales", []string{"customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "contract.write", "contract.read", "contract.sign"})
	seedM2Subject(t, st, commerceSubj, "commerce", []string{"customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "price.publish", "price.read", "contract.write", "contract.read", "contract.sign", "contract.activate", "project.manage", "entitlement.read"})
	seedM2Subject(t, st, opsSubj, "ops", []string{"capacity.read", "reservation.write", "reservation.read", "contract.activate", "plan.read", "plan.write"})
	seedM2Subject(t, st, plannerSubj, "planner", []string{"plan.read", "plan.write", "capacity.read", "reservation.write", "reservation.read", "requirement.read"})
	seedM2Subject(t, st, tenantAdminSubj, "tenant_admin", []string{"project.manage", "entitlement.read"})

	planningSvc := planning.New(st, svc, planning.WithM1Store(st), planning.WithAuthenticator(mgr), planning.WithClock(func() string { return tracksNow }))
	commerceSvc := commerce.New(st, svc, commerce.WithCapacityLocker(planningSvc), commerce.WithM1Store(st), commerce.WithAuthenticator(mgr), commerce.WithClock(tracksTime))

	mux := http.NewServeMux()
	commerceSvc.Register(mux)
	planningSvc.Register(mux)
	return &m2env{st: st, mgr: mgr, svc: svc, h: mux}
}

func seedM2Subject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		ids := &s.Identity
		has := false
		for _, m := range ids.Members {
			if m.Subject == subject && m.Department == deptDefault {
				has = true
				break
			}
		}
		if !has {
			ids.Members = append(ids.Members, domain.Membership{Metadata: m2Meta("mem-"+subject, 1), Subject: subject, Department: deptDefault, Enabled: true})
		}
		for _, a := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{
				Metadata: m2Meta("g-"+subject+"-"+a, 1), Subject: subject, Department: deptDefault,
				Role: role, Action: a, Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
				Fields: []string{}, Effect: "allow",
			})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func (e *m2env) token(t *testing.T, subject string) string {
	t.Helper()
	u := &domain.User{ID: subject, Username: subject, DisplayName: subject, Role: domain.Role("planner")}
	tok, _, err := e.mgr.Sign(u, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// seedCapacity places serving lines + sellable capacity snapshots into M1, a
// certified baseline + offer (T08 cost), and optional maintenance windows into M2.
func seedCapacity(t *testing.T, st *store.Store, lines []domain.Line, snaps []domain.CapacitySnapshot, offerRate string, baselineInput int64, mw []domain.MaintenanceWindow) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines, lines...)
		s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots, snaps...)
		s.M1.Offers = append(s.M1.Offers, domain.Offer{
			Provider: "base", ExternalID: "off-1", Machine: "gpu", Cards: 1,
			Region: "cn", Rate: offerRate, BillFrom: tracksNow, BillTo: "2026-02-01T00:00:00Z",
		})
		if baselineInput > 0 {
			s.M1.Baselines = append(s.M1.Baselines, domain.Baseline{
				Metadata: m2Meta("bl-1", 1), Topology: "mixed", Status: "certified",
				Evidence: domain.BaselineEvidence{
					FeasiblePoints: []domain.FeasiblePoint{{InputTps: baselineInput, OutputTps: baselineInput / 5, WindowStart: tw0, WindowEnd: tw6}},
					JointPoints:    []domain.JointPoint{{InputTps: baselineInput, OutputTps: baselineInput / 5, KVThroughputTps: 100000}},
				},
			})
		}
		s.M2.MaintenanceWindows = append(s.M2.MaintenanceWindows, mw...)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func mkLine(id, baselineID string) domain.Line {
	return domain.Line{Metadata: m2Meta(id, 1), Name: "line-" + id, ModelID: "model-x", RecipeVersionID: "rv-1", Topology: "mixed", BaselineID: baselineID, Status: "serving"}
}

func mkSnap(id, lineID, ws, we string, in, out int64) domain.CapacitySnapshot {
	return domain.CapacitySnapshot{
		Metadata: m2Meta(id, 1), LineID: lineID, Scenario: "test", Start: ws, End: we,
		Topology: "mixed", InputTps: in, OutputTps: out, Bottleneck: "mixed",
		SellableInputTps: in, SellableOutputTps: out,
		JointPoints: []domain.JointPoint{{InputTps: in, OutputTps: out}},
	}
}

func (e *m2env) readM2Snap() domain.M2State {
	var m domain.M2State
	e.st.ReadM2(func(st domain.M2State) { m = st })
	return m
}

func m2DoReq(t *testing.T, h http.Handler, method, path, token string, body any, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *strings.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = strings.NewReader(string(b))
	} else {
		rdr = strings.NewReader("")
	}
	req := httptest.NewRequest(method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	hasIdem := false
	for _, kv := range headers {
		i := strings.IndexByte(kv, ':')
		key := strings.TrimSpace(kv[:i])
		val := strings.TrimSpace(kv[i+1:])
		if key == "If-Match" && !strings.HasPrefix(val, `"`) {
			val = `"` + val + `"` // parseIfMatch expects a quoted entity-tag
		}
		if key == "Idempotency-Key" {
			hasIdem = true
		}
		req.Header.Set(key, val)
	}
	// Every write path requires an Idempotency-Key; auto-supply a unique one
	// unless the caller passes its own (for replay/conflict assertions).
	if (method == http.MethodPost || method == http.MethodPut || method == http.MethodPatch || method == http.MethodDelete) && !hasIdem {
		req.Header.Set("Idempotency-Key", "auto-"+fmt.Sprintf("%d", time.Now().UnixNano()))
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func m2AssertErrCode(t *testing.T, rec *httptest.ResponseRecorder, want string) {
	t.Helper()
	var e platform.APIError
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatalf("error body not JSON: %q", rec.Body.String())
	}
	if e.Code != want {
		t.Fatalf("error code = %q, want %q (body %s)", e.Code, want, rec.Body.String())
	}
}

// ---- TestT01: 需求标准化与报价模拟 (P01/P06) ----

func TestT01RequirementNormalization(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, commerceSubj)
	inputs := []map[string]any{
		{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
		{"kind": "ratio", "outputTps": 10000, "ioRatio": "5:1"},
		{"kind": "units", "units": 10, "unitInputTps": 5000, "unitOutputTps": 1000},
	}
	for i, in := range inputs {
		rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/requirements/normalize", tok, map[string]any{"source": in})
		if rec.Code != http.StatusOK {
			t.Fatalf("normalize %d: %d %s", i, rec.Code, rec.Body.String())
		}
		var spec domain.ServiceSpec
		if err := json.Unmarshal(rec.Body.Bytes(), &spec); err != nil {
			t.Fatalf("decode spec %d: %v", i, err)
		}
		if spec.InputTps != 50000 || spec.OutputTps != 10000 {
			t.Fatalf("spec %d = (%d,%d), want (50000,10000)", i, spec.InputTps, spec.OutputTps)
		}
		if spec.Derivation != in["kind"] || spec.RuleVersion == "" {
			t.Fatalf("spec %d missing derivation/ruleVersion: %+v", i, spec)
		}
	}
}

func TestT01QuoteSimulationNoStateChange(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, commerceSubj)
	cus := createCustomer(t, e, tok, "报价客户", commerceSubj)
	priceID := createPriceBase(t, e, tok, "sku-1", "p1")
	reqID := createRequirement(t, e, tok, cus)

	before := e.readM2Snap()
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/quotes/simulate", tok, map[string]any{
		"requirementId": reqID, "priceBaseId": priceID, "from": tw0, "to": tw1,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("quote simulate: %d %s", rec.Code, rec.Body.String())
	}
	var sim struct {
		Scenarios []domain.QuoteScenario `json:"scenarios"`
		InputTps  int64                  `json:"inputTps"`
		OutputTps int64                  `json:"outputTps"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &sim); err != nil {
		t.Fatal(err)
	}
	if len(sim.Scenarios) != 3 || sim.InputTps != 50000 || sim.OutputTps != 10000 {
		t.Fatalf("simulate = scenarios %d (in,out)=(%d,%d), want 3/(50000,10000)", len(sim.Scenarios), sim.InputTps, sim.OutputTps)
	}
	kinds := map[string]bool{}
	for _, s := range sim.Scenarios {
		kinds[s.Kind] = true
	}
	for _, want := range []string{"economic", "conservative", "stress"} {
		if !kinds[want] {
			t.Fatalf("missing scenario kind %q", want)
		}
	}
	after := e.readM2Snap()
	if len(after.Quotes) != len(before.Quotes) || len(after.CapacitySlices) != len(before.CapacitySlices) || len(after.Reservations) != len(before.Reservations) {
		t.Fatalf("simulation must not persist state")
	}
}

func TestT01MandatoryTermsBlockSign(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, commerceSubj)
	cus := createCustomer(t, e, tok, "缺条款", commerceSubj)
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts", tok, map[string]any{"customerId": cus, "reason": "c"})
	var ct struct {
		ID       string `json:"id"`
		Revision uint64 `json:"revision"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &ct); err != nil || ct.ID == "" {
		t.Fatalf("create contract: %d %s", rec.Code, rec.Body.String())
	}
	// version WITHOUT priceBaseIds/floorGroup/SLA → sign must 422 with missing details.
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/versions", tok, map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source":    map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
			"validFrom": tw0, "validTo": tw1,
		}},
		"changeReason": "v",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("add version: %d %s", rec.Code, rec.Body.String())
	}
	rev, _ := contractState(e, ct.ID)
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", tok, map[string]any{"reason": "ok"},
		"If-Match:"+itoa(rev))
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("sign without terms: %d %s", rec.Code, rec.Body.String())
	}
	var apiErr platform.APIError
	_ = json.Unmarshal(rec.Body.Bytes(), &apiErr)
	if apiErr.Details == nil || apiErr.Details["missing"] == nil {
		t.Fatalf("missing-terms details not populated: %+v", apiErr.Details)
	}
}

// ---- TestT06: 跨 SKU 并发争抢 + 原子锁定 (P06/R2) ----

func TestT06CrossSKUAtomicLockLastUnit(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, opsSubj)
	// Exactly one sellable unit of 50000/10000.
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "bl-1")},
		[]domain.CapacitySnapshot{mkSnap("cs-1", "ln-1", tw0, tw2, 50000, 10000)},
		"10", 1000, nil)

	const workers = 8
	var wg sync.WaitGroup
	codes := make([]int, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
				"contractId": "c-" + itoa(uint64(i)), "serviceItemId": "si-" + itoa(uint64(i)),
				"windowStart": tw0, "windowEnd": tw1,
				"inputTps": 50000, "outputTps": 10000, "reason": "抢最后单元",
			}, "Idempotency-Key:t06-"+itoa(uint64(i)))
			codes[i] = rec.Code
		}(i)
	}
	wg.Wait()
	ok, conflict := 0, 0
	for _, c := range codes {
		switch c {
		case http.StatusCreated:
			ok++
		case http.StatusUnprocessableEntity:
			conflict++
		default:
			t.Fatalf("unexpected code %d in %v", c, codes)
		}
	}
	if ok != 1 || conflict != workers-1 {
		t.Fatalf("exactly one win + %d conflicts, got %d/%d (%v)", workers-1, ok, conflict, codes)
	}
	snap := e.readM2Snap()
	if len(snap.Reservations) != 1 || len(snap.CapacitySlices) != 1 {
		t.Fatalf("no partial occupation: reservations=%d slices=%d, want 1/1", len(snap.Reservations), len(snap.CapacitySlices))
	}

	// Same-key idempotent replay returns the original result for the winner.
	for i := 0; i < workers; i++ {
		rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
			"contractId": "c-" + itoa(uint64(i)), "serviceItemId": "si-" + itoa(uint64(i)),
			"windowStart": tw0, "windowEnd": tw1,
			"inputTps": 50000, "outputTps": 10000, "reason": "抢最后单元",
		}, "Idempotency-Key:t06-"+itoa(uint64(i)))
		if rec.Code != codes[i] {
			t.Fatalf("replay %d status %d != original %d", i, rec.Code, codes[i])
		}
	}
	// Same key + different content → 409 idempotency conflict.
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
		"contractId": "c-0", "serviceItemId": "si-0",
		"windowStart": tw0, "windowEnd": tw1,
		"inputTps": 49999, "outputTps": 10000, "reason": "改内容",
	}, "Idempotency-Key:t06-0")
	if rec.Code != http.StatusConflict {
		t.Fatalf("same-key different content: %d, want 409", rec.Code)
	}
}

// ---- TestT07: 相邻窗口 + 维护冲突 (P06) ----

func TestT07AdjacentWindowsAndMaintenance(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, opsSubj)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "bl-1")},
		[]domain.CapacitySnapshot{mkSnap("cs-1", "ln-1", tw0, tw4, 5000, 1000)},
		"10", 1000,
		[]domain.MaintenanceWindow{{
			Metadata: m2Meta("mw-1", 1), LineID: "ln-1", WindowStart: tw2, WindowEnd: tw3, Reason: "维护", Status: "planned",
		}})

	resv := func(ws, we, key string) *httptest.ResponseRecorder {
		return m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
			"contractId": "c-1", "serviceItemId": "s-1", "windowStart": ws, "windowEnd": we,
			"inputTps": 1000, "outputTps": 200, "reason": "QA",
		}, "Idempotency-Key:"+key)
	}
	// Adjacent [tw0,tw1) + [tw1,tw2) do not conflict.
	if rec := resv(tw0, tw1, "t07-a"); rec.Code != http.StatusCreated {
		t.Fatalf("adjacent A: %d %s", rec.Code, rec.Body.String())
	}
	if rec := resv(tw1, tw2, "t07-b"); rec.Code != http.StatusCreated {
		t.Fatalf("adjacent B: %d %s", rec.Code, rec.Body.String())
	}
	// Locking over the maintenance window [tw2,tw3) → CAPACITY_CONFLICT with start/end.
	rec := resv(tw2, tw3, "t07-c")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("over-maintenance: %d %s", rec.Code, rec.Body.String())
	}
	m2AssertErrCode(t, rec, "CAPACITY_CONFLICT")
	var api platform.APIError
	_ = json.Unmarshal(rec.Body.Bytes(), &api)
	d := api.Details
	if d["start"] != tw2 || d["end"] != tw3 {
		t.Fatalf("conflict interval want [%s,%s) got [%v,%v)", tw2, tw3, d["start"], d["end"])
	}
	for _, key := range []string{"required", "available", "shortfall"} {
		if d[key] == nil {
			t.Fatalf("conflict missing %q: %+v", key, d)
		}
	}
	// The conflicting reservation must not occupy anything.
	if got := len(e.readM2Snap().Reservations); got != 2 {
		t.Fatalf("want 2 reservations, got %d", got)
	}
}

// ---- TestT08: 低命中压力 70%→40% (P02/P08/R3) ----

func TestT08LowHitStress(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, plannerSubj)
	seedCapacity(t, e.st, nil, nil, "10", 1000, nil)

	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/capacity/low-hit-stress", tok, map[string]any{
		"planId": "p-8", "scenario": "stress", "inputTps": 50000,
		"targetHitRatio": "0.70", "measuredHitRatio": "0.40", "reason": "低命中压力",
	}, "Idempotency-Key:t08-1")
	if rec.Code != http.StatusCreated {
		t.Fatalf("low-hit: %d %s", rec.Code, rec.Body.String())
	}
	var lhs domain.LowHitStress
	if err := json.Unmarshal(rec.Body.Bytes(), &lhs); err != nil {
		t.Fatal(err)
	}
	if lhs.MissTpsBaseline != 15000 || lhs.MissTpsActual != 30000 {
		t.Fatalf("miss = %d/%d, want 15000/30000", lhs.MissTpsBaseline, lhs.MissTpsActual)
	}
	if lhs.TargetHitTps != 35000 || lhs.MeasuredHitTps != 20000 {
		t.Fatalf("hit = %d/%d, want 35000/20000", lhs.TargetHitTps, lhs.MeasuredHitTps)
	}
	// extraCost = 15000 × (10/1000) = 150.0000 (factory-borne).
	if lhs.ExtraCost != "150.0000" {
		t.Fatalf("extraCost want 150.0000 got %q", lhs.ExtraCost)
	}
	if lhs.CostBaselinePoint == "" || lhs.Threshold == "" || lhs.SampleNote == "" {
		t.Fatalf("LowHitStress missing costBaselinePoint/threshold/sampleNote: %+v", lhs)
	}
	if !strings.Contains(lhs.EnsureAction, "不降低保障量") {
		t.Fatalf("ensureAction missing factory-borne clause: %q", lhs.EnsureAction)
	}
	if lhs.Status != "recorded" {
		t.Fatalf("status want recorded got %q", lhs.Status)
	}
	// No risk surcharge field is present in the record response.
	raw := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &raw)
	for _, k := range []string{"surcharge", "riskFee", "riskPremium"} {
		if _, ok := raw[k]; ok {
			t.Fatalf("unexpected risk-surcharge field %q", k)
		}
	}
}

// ---- TestR2: 唯一写入口 Reserve/Move/Release (R2) ----

func TestR2CapacityWritePath(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, opsSubj)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "bl-1")},
		[]domain.CapacitySnapshot{mkSnap("cs-1", "ln-1", tw0, tw1, 1000, 200)},
		"10", 1000, nil)

	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
		"contractId": "c-r2", "serviceItemId": "s-r2", "windowStart": tw0, "windowEnd": tw1,
		"inputTps": 1000, "outputTps": 200, "reason": "初始锁定",
	}, "Idempotency-Key:r2-1")
	if rec.Code != http.StatusCreated {
		t.Fatalf("reserve: %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Reservations []domain.Reservation `json:"reservations"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || len(created.Reservations) != 1 {
		t.Fatalf("reserve response: %s", rec.Body.String())
	}
	resID := created.Reservations[0].ID

	// Move to a far-future window beyond both snapshot and baseline coverage →
	// conflict, old allocation kept.
	mv := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations/"+resID+"/move", tok, map[string]any{
		"windowStart": "2026-01-02T00:00:00Z", "windowEnd": "2026-01-02T01:00:00Z", "reason": "迁移",
	}, "Idempotency-Key:r2-mv", "If-Match:1")
	if mv.Code != http.StatusUnprocessableEntity {
		t.Fatalf("move to no-capacity window: %d %s", mv.Code, mv.Body.String())
	}
	m2AssertErrCode(t, mv, "CAPACITY_CONFLICT")
	snap := e.readM2Snap()
	if snap.Reservations[0].WindowStart != tw0 || snap.Reservations[0].WindowEnd != tw1 {
		t.Fatalf("move failure must keep old allocation: %s/%s", snap.Reservations[0].WindowStart, snap.Reservations[0].WindowEnd)
	}

	// Release with wrong If-Match → 409.
	rel := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations/"+resID+"/release", tok, map[string]any{"reason": "释放"},
		"Idempotency-Key:r2-rel-wrong", "If-Match:999")
	if rel.Code != http.StatusConflict {
		t.Fatalf("stale If-Match release: %d, want 409", rel.Code)
	}
	// Correct release frees slices back to idle and ledger reserved to 0.
	rel = m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations/"+resID+"/release", tok, map[string]any{"reason": "释放"},
		"Idempotency-Key:r2-rel", "If-Match:1")
	if rel.Code != http.StatusOK {
		t.Fatalf("release: %d %s", rel.Code, rel.Body.String())
	}
	snap = e.readM2Snap()
	if len(snap.CapacitySlices) == 0 || snap.CapacitySlices[0].State != "idle" {
		t.Fatalf("slice should be idle after release: %+v", snap.CapacitySlices)
	}
	if len(snap.CapacityLedgers) == 0 || snap.CapacityLedgers[0].ReservedInputTps != 0 {
		t.Fatalf("ledger reserved should be 0 after release: %+v", snap.CapacityLedgers)
	}
}

// ---- TestContract: 合同版本/签署/开通/续约/变更/终止 + 项目开通与权益 ----

func TestContractLifecycle(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, commerceSubj)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "bl-1")},
		[]domain.CapacitySnapshot{mkSnap("cs-1", "ln-1", tw0, tw6, 100000, 20000)},
		"10", 1000, nil)

	cus := createCustomer(t, e, tok, "国信", salesSubj)
	priceID := createPriceBase(t, e, tok, "sku-1", "p1")
	reqID := createRequirement(t, e, tok, cus)
	_ = reqID

	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts", tok, map[string]any{"customerId": cus, "reason": "c"})
	var ct struct {
		ID       string `json:"id"`
		Revision uint64 `json:"revision"`
		Status   string `json:"status"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &ct); err != nil || ct.ID == "" {
		t.Fatalf("create contract: %d %s", rec.Code, rec.Body.String())
	}
	addVersion(t, e, tok, ct.ID, priceID, tw0, tw1)

	// Sign (mandatory terms present).
	rev, _ := contractState(e, ct.ID)
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", tok, map[string]any{"reason": "ok"}, "If-Match:"+itoa(rev))
	if rec.Code != http.StatusOK {
		t.Fatalf("sign: %d %s", rec.Code, rec.Body.String())
	}
	if _, st := contractState(e, ct.ID); st != "signed" {
		t.Fatalf("status=%q want signed", st)
	}

	// Activate → entitlements + reservationIds + version, all events + audit in ONE commit.
	rev, _ = contractState(e, ct.ID)
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", tok, map[string]any{"reason": "go"}, "If-Match:"+itoa(rev))
	if rec.Code != http.StatusOK {
		t.Fatalf("activate: %d %s", rec.Code, rec.Body.String())
	}
	var act struct {
		Entitlements   []domain.Entitlement `json:"entitlements"`
		ReservationIds []string             `json:"reservationIds"`
		Version        string               `json:"version"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &act); err != nil {
		t.Fatal(err)
	}
	if len(act.ReservationIds) != 1 || len(act.Entitlements) != 1 || act.Version == "" {
		t.Fatalf("activate response = %+v", act)
	}

	// Same-commit invariant: contract active + entitlement + reservation + slice all
	// present, events + audit landed together.
	snap := e.readM2Snap()
	if len(snap.Reservations) != 1 || len(snap.CapacitySlices) != 1 || len(snap.Entitlements) != 1 {
		t.Fatalf("activate state: reservations=%d slices=%d entitlements=%d, want 1/1/1", len(snap.Reservations), len(snap.CapacitySlices), len(snap.Entitlements))
	}
	outbox, _ := e.st.Pending(100)
	types := map[string]int{}
	for _, o := range outbox {
		types[o.Event.Type]++
	}
	for _, want := range []string{"ContractActivated", "ReservationLocked", "CapacityLocked", "ContractSigned", "RequirementNormalized"} {
		if types[want] == 0 {
			t.Fatalf("missing event %q (have %v)", want, types)
		}
	}
	var haveAudit bool
	e.st.ReadIdentity(func(st domain.IdentityState) {
		for _, a := range st.Audits {
			if a.Action == "contract.activate" {
				haveAudit = true
			}
		}
	})
	if !haveAudit {
		t.Fatal("missing contract.activate audit")
	}

	// Project activation grants entitlements + quotas.
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/projects", tok, map[string]any{
		"tenantId": "t-proj", "name": "P1", "contractId": ct.ID, "reason": "open",
	}, "Idempotency-Key:proj-1")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", rec.Code, rec.Body.String())
	}
	var prj struct {
		Project domain.Project `json:"project"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &prj)
	rec = m2DoReq(t, e.h, http.MethodGet, "/api/v2/projects/"+prj.Project.ID+"/entitlements", tok, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("entitlements: %d %s", rec.Code, rec.Body.String())
	}
	var ents struct {
		Items  []domain.Entitlement `json:"items"`
		Quotas []domain.Quota       `json:"quotas"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &ents)
	if len(ents.Items) != 1 || len(ents.Quotas) != 1 {
		t.Fatalf("entitlements=%d quotas=%d, want 1/1", len(ents.Items), len(ents.Quotas))
	}
}

// TestContractActivateConflictNoPartial: 第二份合同同窗争抢失败，无部分开通。
func TestContractActivateConflictNoPartial(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, commerceSubj)
	// Just enough for ONE 50000/10000 contract.
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "bl-1")},
		[]domain.CapacitySnapshot{mkSnap("cs-1", "ln-1", tw0, tw6, 50000, 10000)},
		"10", 1000, nil)

	mk := func(name string) string {
		cus := createCustomer(t, e, tok, name, commerceSubj)
		priceID := createPriceBase(t, e, tok, "sku-1", "p1")
		rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts", tok, map[string]any{"customerId": cus, "reason": "c"})
		var ct struct {
			ID       string `json:"id"`
			Revision uint64 `json:"revision"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &ct)
		addVersion(t, e, tok, ct.ID, priceID, tw0, tw1)
		rev, _ := contractState(e, ct.ID)
		rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", tok, map[string]any{"reason": "ok"}, "If-Match:"+itoa(rev))
		if rec.Code != http.StatusOK {
			t.Fatalf("sign: %d %s", rec.Code, rec.Body.String())
		}
		rev, _ = contractState(e, ct.ID)
		rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", tok, map[string]any{"reason": "go"}, "If-Match:"+itoa(rev))
		return ct.ID
	}

	_ = mk("客户A")
	r1, s1, e1, c1 := stateCounts(e)

	// Second identical contract over the same window → conflict, no partial writes.
	cus2 := createCustomer(t, e, tok, "客户B", commerceSubj)
	priceID := createPriceBase(t, e, tok, "sku-1", "p1")
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts", tok, map[string]any{"customerId": cus2, "reason": "c"})
	var ct2 struct {
		ID       string `json:"id"`
		Revision uint64 `json:"revision"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &ct2)
	addVersion(t, e, tok, ct2.ID, priceID, tw0, tw1)
	rev, _ := contractState(e, ct2.ID)
	m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct2.ID+"/sign", tok, map[string]any{"reason": "ok"}, "If-Match:"+itoa(rev))
	rev, _ = contractState(e, ct2.ID)
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct2.ID+"/activate", tok, map[string]any{"reason": "go"}, "If-Match:"+itoa(rev))
	if rec.Code != http.StatusConflict {
		t.Fatalf("second activate: %d %s", rec.Code, rec.Body.String())
	}
	m2AssertErrCode(t, rec, "CAPACITY_CONFLICT")
	r2, s2, e2, c2 := stateCounts(e)
	if r1 != r2 || s1 != s2 || e1 != e2 || c1 != c2 {
		t.Fatalf("partial occupation: before (%d,%d,%d,%d) after (%d,%d,%d,%d)", r1, s1, e1, c1, r2, s2, e2, c2)
	}
}

// TestContractRenewChangeTerminate: 续约仅新增时段 / 变更先验后换 / 终止释放。
func TestContractRenewChangeTerminate(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, commerceSubj)
	seedCapacity(t, e.st,
		[]domain.Line{mkLine("ln-1", "bl-1")},
		[]domain.CapacitySnapshot{mkSnap("cs-1", "ln-1", tw0, tw6, 100000, 20000)},
		"10", 1000, nil)

	cus := createCustomer(t, e, tok, "变更客户", commerceSubj)
	priceID := createPriceBase(t, e, tok, "sku-1", "p1")
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts", tok, map[string]any{"customerId": cus, "reason": "c"})
	var ct struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &ct)
	addVersion(t, e, tok, ct.ID, priceID, tw0, tw1)
	rev, _ := contractState(e, ct.ID)
	m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", tok, map[string]any{"reason": "ok"}, "If-Match:"+itoa(rev))
	rev, _ = contractState(e, ct.ID)
	m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", tok, map[string]any{"reason": "go"}, "If-Match:"+itoa(rev))

	rBefore, _, _, _ := stateCounts(e)

	// renew SAME window → no new reservation.
	rev, _ = contractState(e, ct.ID)
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/renew", tok, renewBody(priceID, tw0, tw1), "If-Match:"+itoa(rev))
	if rec.Code != http.StatusOK {
		t.Fatalf("renew same window: %d %s", rec.Code, rec.Body.String())
	}
	rAfter, _, _, _ := stateCounts(e)
	if rAfter != rBefore {
		t.Fatalf("renew same window must add 0 reservations (before=%d after=%d)", rBefore, rAfter)
	}

	// renew DIFFERENT window → exactly one added reservation.
	rev, _ = contractState(e, ct.ID)
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/renew", tok, renewBody(priceID, tw2, tw3), "If-Match:"+itoa(rev))
	if rec.Code != http.StatusOK {
		t.Fatalf("renew new window: %d %s", rec.Code, rec.Body.String())
	}
	rAfter2, _, _, _ := stateCounts(e)
	if rAfter2 != rBefore+1 {
		t.Fatalf("renew new window must add exactly 1 reservation (before=%d after=%d)", rBefore, rAfter2)
	}

	// change that exceeds capacity → conflict, old version preserved.
	beforeVersion := currentVersion(e, ct.ID)
	rev, _ = contractState(e, ct.ID)
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/change", tok, changeBody(priceID, tw4, tw5, 150000, 30000), "If-Match:"+itoa(rev))
	if rec.Code != http.StatusConflict {
		t.Fatalf("change conflict: %d %s", rec.Code, rec.Body.String())
	}
	if currentVersion(e, ct.ID) != beforeVersion {
		t.Fatal("old version replaced on conflicted change")
	}

	// terminate releases all locks.
	rev, _ = contractState(e, ct.ID)
	rec = m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+ct.ID+"/terminate", tok, map[string]any{"reason": "end"}, "If-Match:"+itoa(rev))
	if rec.Code != http.StatusOK {
		t.Fatalf("terminate: %d %s", rec.Code, rec.Body.String())
	}
	// terminate releases all locks (reservations → released, slices → idle, ledger reserved → 0).
	freed := true
	e.st.ReadM2(func(st domain.M2State) {
		for _, r := range st.Reservations {
			if r.ContractID == ct.ID && r.Status != "released" {
				freed = false
			}
		}
		for _, sl := range st.CapacitySlices {
			if sl.State != "idle" {
				freed = false
			}
		}
		for _, l := range st.CapacityLedgers {
			if l.ReservedInputTps != 0 || l.ReservedOutputTps != 0 {
				freed = false
			}
		}
	})
	if !freed {
		t.Fatal("terminate must release all locks: reservations released, slices idle, ledger reserved 0")
	}
}

// ---- 横切：权限 / 隔离 / 财务字段 / admin 无隐式财务权 ----

func TestCrossCuttingAuthzIsolation(t *testing.T) {
	e := newM2Env(t)
	// No token → 401.
	if rec := m2DoReq(t, e.h, http.MethodGet, "/api/v2/customers", "", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d, want 401", rec.Code)
	}
	// Stranger (no grants) → 403.
	if rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/customers", e.token(t, strangerSubj), map[string]any{"name": "x", "channel": "外部企业", "reason": "r"}, "Idempotency-Key:a-1"); rec.Code != http.StatusForbidden {
		t.Fatalf("stranger customer.write: %d, want 403", rec.Code)
	}
	// sales has no price.publish → 403.
	if rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/prices", e.token(t, salesSubj), map[string]any{"skuCode": "x", "version": "v", "rules": []map[string]any{{"kind": "standard"}}, "reason": "r"}, "Idempotency-Key:pr-1"); rec.Code != http.StatusForbidden {
		t.Fatalf("sales price.publish: %d, want 403", rec.Code)
	}
	// admin (bootstrap) has no M2 business/finance grants → 403 on M2 surface.
	adminTok := e.token(t, "usr-admin")
	if rec := m2DoReq(t, e.h, http.MethodGet, "/api/v2/customers", adminTok, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("admin customer.read: %d, want 403 (no implicit business/finance rights)", rec.Code)
	}
}

// ---- helpers ----

func createCustomer(t *testing.T, e *m2env, tok, name, salesID string) string {
	t.Helper()
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/customers", tok, map[string]any{
		"name": name, "channel": "外部企业", "tenantId": "t-" + name, "salesId": salesID, "reason": "r",
	}, "Idempotency-Key:cus-"+name)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create customer: %d %s", rec.Code, rec.Body.String())
	}
	var c struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &c)
	return c.ID
}

func createPriceBase(t *testing.T, e *m2env, tok, sku, version string) string {
	t.Helper()
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/prices", tok, map[string]any{
		"skuCode": sku, "version": version,
		"rules":  []map[string]any{{"kind": "standard", "inputRate": "0.40", "hitRate": "0.04", "outputRate": "0.60"}},
		"reason": "price",
	}, "Idempotency-Key:price-"+sku+"-"+version)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create price: %d %s", rec.Code, rec.Body.String())
	}
	var p struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &p)
	return p.ID
}

func createRequirement(t *testing.T, e *m2env, tok, customerID string) string {
	t.Helper()
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/requirements", tok, map[string]any{
		"customerId":  customerID,
		"source":      map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
		"constraints": map[string]any{"sla": "99.9%", "windowStart": tw0, "windowEnd": tw1},
		"reason":      "req",
	}, "Idempotency-Key:req-"+customerID)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create requirement: %d %s", rec.Code, rec.Body.String())
	}
	var r struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &r)
	return r.ID
}

func addVersion(t *testing.T, e *m2env, tok, contractID, priceBaseID, ws, we string) {
	t.Helper()
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+contractID+"/versions", tok, map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source":    map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
			"spec":      map[string]any{"sla": "99.9%"},
			"validFrom": ws, "validTo": we,
		}},
		"priceBaseIds": []string{priceBaseID},
		"changeReason": "v",
		"floorGroup":   map[string]any{"name": "保底", "period": "monthly", "floorAmount": "100000"},
	}, "Idempotency-Key:ver-"+contractID)
	if rec.Code != http.StatusCreated {
		t.Fatalf("add version: %d %s", rec.Code, rec.Body.String())
	}
}

func contractState(e *m2env, id string) (rev uint64, status string) {
	e.st.ReadM2(func(st domain.M2State) {
		for _, c := range st.Contracts {
			if c.ID == id {
				rev = c.Revision
				status = c.Status
			}
		}
	})
	return
}

func currentVersion(e *m2env, id string) string {
	var v string
	e.st.ReadM2(func(st domain.M2State) {
		for _, c := range st.Contracts {
			if c.ID == id {
				v = c.CurrentVersionID
			}
		}
	})
	return v
}

func stateCounts(e *m2env) (reservations, slices, servicesActive, contractsActive int) {
	e.st.ReadM2(func(st domain.M2State) {
		reservations = len(st.Reservations)
		slices = len(st.CapacitySlices)
		for _, s := range st.ServiceItems {
			if s.Status == "active" {
				servicesActive++
			}
		}
		for _, c := range st.Contracts {
			if c.Status == "active" {
				contractsActive++
			}
		}
	})
	return
}

func renewBody(priceID, ws, we string) map[string]any {
	return map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
			"spec":   map[string]any{"sla": "99.9%"}, "validFrom": ws, "validTo": we,
		}},
		"priceBaseIds": []string{priceID}, "changeReason": "renew",
		"floorGroup": map[string]any{"name": "保底", "period": "m", "floorAmount": "1"},
	}
}

func changeBody(priceID, ws, we string, in, out int64) map[string]any {
	return map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": in, "outputTps": out},
			"spec":   map[string]any{"sla": "99.9%"}, "validFrom": ws, "validTo": we,
		}},
		"priceBaseIds": []string{priceID}, "changeReason": "chg",
		"floorGroup": map[string]any{"name": "保底", "period": "m", "floorAmount": "1"},
	}
}

func itoa(n uint64) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
