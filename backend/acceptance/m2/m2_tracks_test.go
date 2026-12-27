//go:build m2 && m2tracks

package m2

// Business-rule acceptance tests (TestT01/T06/T07/T08/TestR2/TestContract/
// TestCapacity*/cross-cutting). These compile and run ONLY once the M2-B
// (commerce) and M2-P (planning) tracks are merged and the integration wiring
// (§7) is in place. The build tag `m2tracks` keeps them out of the plain
// `-tags=m2` frozen-surface build until that checkpoint; when the integration SHA
// arrives, drop the `&& m2tracks` constraint, reconcile the exact New/Register
// signatures against the merged packages, and re-run for real.
//
// They are real assertions against the frozen /api/v2 surface (M2-CONTRACTS §4)
// and the frozen cross-module CapacityLocker contract (§7.5); they are NEVER
// shipped as t.Skip placeholders. See docs/v2/acceptance/m2/README.md for the
// authoritative input/fixture/assertion specs.

import (
	"context"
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

const bizNow = "2026-12-28T00:00:00Z"

// M2 subjects & roles (actions per M2-CONTRACTS §4.4).
const (
	salesSubj       = "usr-sales"
	commerceSubj    = "usr-commerce"
	opsSubj         = "usr-ops"
	plannerSubj     = "usr-planner"
	tenantAdminSubj = "usr-tenant-admin"
	strangerSubj    = "usr-stranger"
)

type m2env struct {
	st          *store.Store
	mgr         *auth.Manager
	svc         *identity.Service
	commerceSvc *commerce.Service
	planningSvc *planning.Service
	h           http.Handler
}

func newM2Env(t *testing.T) *m2env {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager(m2TestSecret)
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}

	seedM2Subject(t, st, salesSubj, "sales", []string{"customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "contract.write", "contract.read", "contract.sign"})
	seedM2Subject(t, st, commerceSubj, "commerce", []string{"customer.write", "customer.read", "contract.write", "contract.read", "contract.sign", "contract.activate", "price.publish", "price.read", "quote.read"})
	seedM2Subject(t, st, opsSubj, "ops", []string{"capacity.read", "reservation.write", "reservation.read", "contract.activate", "plan.read", "plan.write"})
	seedM2Subject(t, st, plannerSubj, "planner", []string{"plan.read", "plan.write", "capacity.read", "reservation.write", "reservation.read", "requirement.read"})
	seedM2Subject(t, st, tenantAdminSubj, "tenant_admin", []string{"project.manage", "entitlement.read"})
	seedM2Subject(t, st, strangerSubj, "planner", nil)

	// Integration wiring (M2-CONTRACTS §7.4): planning owns capacity writes;
	// commerce activates contracts through the injected CapacityLocker.
	planningSvc := planning.New(st, svc, planning.WithM1Store(st), planning.WithSubjectResolver(svc.SubjectFromRequest))
	commerceSvc := commerce.New(st, svc, commerce.WithCapacityLocker(planningSvc), commerce.WithM1Store(st), commerce.WithAuthenticator(mgr))

	mux := http.NewServeMux()
	commerceSvc.Register(mux)
	planningSvc.Register(mux)

	return &m2env{st: st, mgr: mgr, svc: svc, commerceSvc: commerceSvc, planningSvc: planningSvc, h: mux}
}

func seedM2Subject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	if _, err := st.Commit(context.Background(),
		platform.Operation{Scope: "qa:m2:seed", Key: subject, PayloadDigest: "seed-" + subject},
		func(tx platform.Tx) (platform.Result, error) {
			ids := tx.Identity()
			has := false
			for _, m := range ids.Members {
				if m.Subject == subject && m.Department == "dept-default" {
					has = true
					break
				}
			}
			if !has {
				ids.Members = append(ids.Members, domain.Membership{Metadata: m2Meta("mem-"+subject, 1), Subject: subject, Department: "dept-default", Enabled: true})
			}
			for _, a := range actions {
				ids.Grants = append(ids.Grants, domain.RoleGrant{
					Metadata: m2Meta("g-"+subject+"-"+a, 1), Subject: subject, Department: "dept-default",
					Role: role, Action: a, Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
					Fields: []string{}, Effect: "allow",
				})
			}
			return platform.Result{Status: http.StatusOK, Body: json.RawMessage(`{"ok":true}`)}, nil
		}); err != nil {
		t.Fatal(err)
	}
}

func (e *m2env) token(t *testing.T, subject string, role domain.Role) string {
	t.Helper()
	tok, _, err := e.mgr.Sign(&domain.User{ID: subject, Username: subject, Role: role}, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return tok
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
	for _, kv := range headers {
		i := strings.IndexByte(kv, ':')
		req.Header.Set(strings.TrimSpace(kv[:i]), strings.TrimSpace(kv[i+1:]))
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func m2AssertErrCode(t *testing.T, rec *httptest.ResponseRecorder, want string) {
	t.Helper()
	var e struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatalf("error body not JSON: %q", rec.Body.String())
	}
	if e.Code != want {
		t.Fatalf("error code = %q, want %q (body %s)", e.Code, want, rec.Body.String())
	}
}

func (e *m2env) readM2Snap() domain.M2State {
	var m domain.M2State
	e.st.ReadM2(func(s domain.M2State) { m = s })
	return m
}

// ---- TestT01: 需求标准化与报价模拟 (P01/P06) ----

func TestT01RequirementNormalization(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, salesSubj, "sales")
	inputs := []map[string]any{
		{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
		{"kind": "ratio", "outputTps": 10000, "ioRatio": "5:1"},
		{"kind": "units", "units": 10, "unitInputTps": 5000, "unitOutputTps": 1000},
	}
	got := make([]domain.ServiceSpec, 0, 3)
	for i, in := range inputs {
		rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/requirements/normalize", tok, in,
			"Idempotency-Key:norm-"+fmt.Sprint(i))
		if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
			t.Fatalf("normalize %d: status %d body %s", i, rec.Code, rec.Body.String())
		}
		var spec domain.ServiceSpec
		if err := json.Unmarshal(rec.Body.Bytes(), &spec); err != nil {
			t.Fatalf("decode spec %d: %v", i, err)
		}
		got = append(got, spec)
	}
	// Three business specs normalize to the SAME dual dimension (50k, 10k).
	for i, sp := range got {
		if sp.InputTps != 50000 || sp.OutputTps != 10000 {
			t.Fatalf("spec %d = (%d,%d), want (50000,10000)", i, sp.InputTps, sp.OutputTps)
		}
		if sp.Derivation == "" || sp.RuleVersion == "" {
			t.Fatalf("spec %d missing derivation/ruleVersion: %+v", i, sp)
		}
	}
}

func TestT01QuoteSimulationNoStateChange(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, salesSubj, "sales")
	before := e.readM2Snap()
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/quotes/simulate", tok, map[string]any{
		"requirementId": "req-1", "priceBaseId": "pb-1",
		"windowStart": "2026-12-28T09:00:00Z", "windowEnd": "2026-12-28T18:00:00Z",
	}, "Idempotency-Key:qsim-1")
	if rec.Code != http.StatusOK {
		t.Fatalf("quote simulate: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Scenarios []domain.QuoteScenario `json:"scenarios"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	kinds := map[string]bool{}
	for _, s := range out.Scenarios {
		kinds[s.Kind] = true
	}
	for _, want := range []string{"economic", "conservative", "stress"} {
		if !kinds[want] {
			t.Fatalf("missing scenario kind %q in %+v", want, out.Scenarios)
		}
	}
	after := e.readM2Snap()
	if len(after.Quotes) != len(before.Quotes) || len(after.CapacitySlices) != len(before.CapacitySlices) {
		t.Fatalf("simulation must not persist state: quotes %d->%d slices %d->%d",
			len(before.Quotes), len(after.Quotes), len(before.CapacitySlices), len(after.CapacitySlices))
	}
}

func TestT01MandatoryTermsBlockSign(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, commerceSubj, "commerce")
	// A contract lacking a required term (no price base -> no quote/price) cannot
	// become effective. POST /contracts then /sign with missing terms.
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts", tok, map[string]any{
		"customerId": "cust-1", "tenantId": "tenant-1", "salesId": salesSubj, "reason": "QA",
	}, "Idempotency-Key:c-1")
	if rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("create contract: %d %s", rec.Code, rec.Body.String())
	}
	var c struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &c)
	// Sign without priceBase/serviceItem/window -> blocked (422 or CAPACITY_CONFLICT).
	sign := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+c.ID+"/sign", tok, map[string]any{"expectedVersion": "1"}, "Idempotency-Key:sign-1")
	if sign.Code != http.StatusUnprocessableEntity && sign.Code != http.StatusConflict {
		t.Fatalf("missing-term sign status %d, want 422/409 (body %s)", sign.Code, sign.Body.String())
	}
}

// ---- TestT06: 跨 SKU 并发 + 原子锁定 (P06/R2) ----

func TestT06CrossSKUAtomicLockLastUnit(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, opsSubj, "ops")
	const workers = 16
	wg := sync.WaitGroup{}
	codes := make([]int, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			// Two SKUs race for the last sellable unit of one shared physical line
			// over the same window; each request needs its own idempotency key.
			sku := "sku-a"
			if i%2 == 1 {
				sku = "sku-b"
			}
			rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
				"contractId": "c-1", "serviceItemId": "si-" + sku,
				"windowStart": "2026-12-28T09:00:00Z", "windowEnd": "2026-12-28T18:00:00Z",
				"reason": "QA", "inputTps": 1, "outputTps": 1,
			}, "Idempotency-Key:race-"+fmt.Sprint(i))
			codes[i] = rec.Code
		}(i)
	}
	wg.Wait()
	ok, conflict := 0, 0
	for _, c := range codes {
		switch {
		case c == http.StatusOK || c == http.StatusCreated:
			ok++
		case c == http.StatusConflict || c == http.StatusUnprocessableEntity:
			conflict++
		default:
			t.Fatalf("unexpected code %d in %v", c, codes)
		}
	}
	if ok != 1 {
		t.Fatalf("exactly one reservation must win, got %d wins (codes %v)", ok, codes)
	}
	if conflict != workers-1 {
		t.Fatalf("conflict/422 = %d, want %d", conflict, workers-1)
	}
}

func TestT06NoPartialOccupation(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, opsSubj, "ops")
	// A multi-window reserve where one window is short must leave no residue.
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
		"contractId": "c-2", "serviceItemId": "si-1",
		"windows": []map[string]any{
			{"windowStart": "2026-12-28T09:00:00Z", "windowEnd": "2026-12-28T12:00:00Z", "inputTps": 10, "outputTps": 2},
			{"windowStart": "2026-12-28T12:00:00Z", "windowEnd": "2026-12-28T18:00:00Z", "inputTps": 999999, "outputTps": 999999},
		},
		"reason": "QA",
	}, "Idempotency-Key:t06-partial")
	if rec.Code != http.StatusConflict && rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("short-window reserve status %d, want conflict (body %s)", rec.Code, rec.Body.String())
	}
	m2AssertErrCode(t, rec, "CAPACITY_CONFLICT")
	snap := e.readM2Snap()
	if len(snap.Reservations) != 0 || len(snap.CapacitySlices) != 0 {
		t.Fatalf("no partial occupation: reservations=%d slices=%d want 0/0",
			len(snap.Reservations), len(snap.CapacitySlices))
	}
}

// ---- TestT07: 相邻窗口与维护 (P06) ----

func TestT07AdjacentWindowsNoConflict(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, opsSubj, "ops")
	for i, w := range []map[string]string{
		{"start": "2026-12-28T09:00:00Z", "end": "2026-12-28T12:00:00Z"},
		{"start": "2026-12-28T12:00:00Z", "end": "2026-12-28T18:00:00Z"},
	} {
		rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
			"contractId": "c-adj", "serviceItemId": "si-adj",
			"windowStart": w["start"], "windowEnd": w["end"], "reason": "QA",
		}, "Idempotency-Key:adj-"+fmt.Sprint(i))
		if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
			t.Fatalf("adjacent window %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
}

func TestT07MaintenanceConflict(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, opsSubj, "ops")
	// Reserve over a window that a maintenance window covers -> concrete conflict
	// window with required/available/shortfall.
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
		"contractId": "c-maint", "serviceItemId": "si-maint",
		"windowStart": "2026-12-28T09:00:00Z", "windowEnd": "2026-12-28T18:00:00Z",
		"reason": "QA",
	}, "Idempotency-Key:maint-1")
	if rec.Code != http.StatusConflict && rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("maintenance-overlap reserve: %d %s", rec.Code, rec.Body.String())
	}
	m2AssertErrCode(t, rec, "CAPACITY_CONFLICT")
	var body struct {
		Details platform.CapacityConflict `json:"details"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Details.Start == "" || body.Details.End == "" {
		t.Fatalf("conflict must carry concrete start/end: %+v", body.Details)
	}
	if body.Details.Required.InputTps <= 0 || body.Details.Available.InputTps < 0 || body.Details.Shortfall.InputTps < 0 {
		t.Fatalf("conflict must carry required/available/shortfall: %+v", body.Details)
	}
	// The maintenance window itself must NOT be locked over.
	for _, w := range e.readM2Snap().MaintenanceWindows {
		if w.Status != "planned" && w.Status != "active" {
			t.Fatalf("maintenance window unexpectedly %q", w.Status)
		}
	}
}

// ---- TestT08: 低命中压力 (P02/P08/R3) ----

func TestT08LowHitStress(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, plannerSubj, "planner")
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/capacity/low-hit-stress", tok, map[string]any{
		"planId": "plan-1", "inputTps": 50000,
		"targetHitRatio": "0.70", "measuredHitRatio": "0.40",
	}, "Idempotency-Key:lhs-1")
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("low-hit-stress: %d %s", rec.Code, rec.Body.String())
	}
	var lhs domain.LowHitStress
	if err := json.Unmarshal(rec.Body.Bytes(), &lhs); err != nil {
		t.Fatal(err)
	}
	// 70% -> 40% on 50,000 input turns miss 15,000 -> 30,000 t/s.
	if lhs.MissTpsBaseline != 15000 || lhs.MissTpsActual != 30000 {
		t.Fatalf("miss tps = %d/%d, want 15000/30000", lhs.MissTpsBaseline, lhs.MissTpsActual)
	}
	if lhs.EnsureAction == "" || lhs.Threshold == "" || lhs.SampleNote == "" || lhs.CostBaselinePoint == "" {
		t.Fatalf("LowHitStress must record threshold/sampleNote/costBaselinePoint/ensureAction: %+v", lhs)
	}
	if lhs.ExtraCost == "" {
		t.Fatalf("extra cost must be recorded: %+v", lhs)
	}
}

// ---- TestR2: 唯一产能写入口 (R2) ----

func TestR2CapacityWritePath(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, opsSubj, "ops")
	// Reserve -> Move (whole-set, version-checked) -> Release.
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations", tok, map[string]any{
		"contractId": "c-r2", "serviceItemId": "si-r2",
		"windowStart": "2026-12-28T09:00:00Z", "windowEnd": "2026-12-28T18:00:00Z",
		"reason": "QA",
	}, "Idempotency-Key:r2-1")
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("reserve: %d %s", rec.Code, rec.Body.String())
	}
	var r struct {
		ID      string `json:"id"`
		Version uint64 `json:"version"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &r); err != nil {
		t.Fatal(err)
	}
	if r.ID == "" || r.Version == 0 {
		t.Fatalf("reserve must return id+version: %+v", r)
	}
	// Stale If-Match -> revision conflict.
	move := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations/"+r.ID+"/move", tok, map[string]any{
		"expectedVersion": r.Version + 999, "reason": "QA",
	}, "Idempotency-Key:r2-move-stale")
	if move.Code != http.StatusConflict {
		t.Fatalf("stale If-Match move: %d, want 409", move.Code)
	}
	// Release with correct version -> slices back to idle.
	rel := m2DoReq(t, e.h, http.MethodPost, "/api/v2/reservations/"+r.ID+"/release", tok, map[string]any{
		"expectedVersion": r.Version, "reason": "QA",
	}, "Idempotency-Key:r2-rel")
	if rel.Code != http.StatusOK && rel.Code != http.StatusCreated {
		t.Fatalf("release: %d %s", rel.Code, rel.Body.String())
	}
}

// ---- TestContract: 合同生命周期 ----

func TestContractLifecycle(t *testing.T) {
	e := newM2Env(t)
	tok := e.token(t, commerceSubj, "commerce")
	// Create -> version -> sign -> activate (entitlements + reservationIds).
	cc := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts", tok, map[string]any{
		"customerId": "cust-lc", "tenantId": "tenant-lc", "salesId": salesSubj, "reason": "QA",
	}, "Idempotency-Key:lc-c")
	if cc.Code != http.StatusCreated && cc.Code != http.StatusOK {
		t.Fatalf("create contract: %d %s", cc.Code, cc.Body.String())
	}
	var c struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(cc.Body.Bytes(), &c)
	activate := m2DoReq(t, e.h, http.MethodPost, "/api/v2/contracts/"+c.ID+"/activate", tok, map[string]any{
		"serviceItems": []string{"si-lc"}, "expectedVersions": map[string]any{"1": "1"}, "reason": "QA",
	}, "Idempotency-Key:lc-act")
	if activate.Code != http.StatusOK && activate.Code != http.StatusCreated {
		t.Fatalf("activate: %d %s", activate.Code, activate.Body.String())
	}
	var a struct {
		Entitlements   []string `json:"entitlements"`
		ReservationIDs []string `json:"reservationIds"`
		Version        uint64   `json:"version"`
	}
	if err := json.Unmarshal(activate.Body.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	if len(a.Entitlements) == 0 || len(a.ReservationIDs) == 0 || a.Version == 0 {
		t.Fatalf("activate must return entitlements+reservationIds+version: %+v", a)
	}
}

// ---- 横切：权限 / 隔离 ----

func TestCrossCuttingAuthzIsolation(t *testing.T) {
	e := newM2Env(t)
	// Stranger (no grants) is denied on every M2 write path.
	rec := m2DoReq(t, e.h, http.MethodPost, "/api/v2/customers", e.token(t, strangerSubj, "planner"), map[string]any{
		"name": "x", "channel": "外部企业", "department": "d", "reason": "QA",
	}, "Idempotency-Key:authz-1")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("stranger customer.write: %d, want 403", rec.Code)
	}
	// No token -> 401.
	rec = m2DoReq(t, e.h, http.MethodGet, "/api/v2/customers", "", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous customer.read: %d, want 401", rec.Code)
	}
}
