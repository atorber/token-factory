package commerce_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"

	"token-factory/internal/commerce"
	"token-factory/internal/domain"
	"token-factory/internal/store"
)

const (
	winFrom = "2026-03-01T00:00:00Z"
	winTo   = "2026-04-01T00:00:00Z"
)

// ---- T01: three business specs fold to the same dual dimension ----

func TestNormalizeT01(t *testing.T) {
	cases := []domain.RequirementInput{
		{Kind: "independent", InputTps: 50000, OutputTps: 10000},
		{Kind: "ratio", IORatio: "5:1", OutputTps: 10000},
		{Kind: "units", Units: 10, UnitInputTps: 5000, UnitOutputTps: 1000},
	}
	for i, in := range cases {
		spec, err := commerce.NormalizeSpec(in)
		if err != nil {
			t.Fatalf("case %d: %v", i, err)
		}
		if spec.InputTps != 50000 || spec.OutputTps != 10000 {
			t.Fatalf("case %d: got (%d,%d), want (50000,10000)", i, spec.InputTps, spec.OutputTps)
		}
		if spec.Derivation != in.Kind {
			t.Fatalf("case %d: derivation %q, want %q", i, spec.Derivation, in.Kind)
		}
		if spec.RuleVersion == "" {
			t.Fatalf("case %d: missing ruleVersion", i)
		}
	}
	// invalid ratio rejected
	if _, err := commerce.NormalizeSpec(domain.RequirementInput{Kind: "ratio", IORatio: "x"}); err == nil {
		t.Fatal("expected invalid ratio error")
	}
}

// ---- helpers to drive the HTTP surface ----

type customerRes struct {
	domain.Customer
}

func createCustomer(h *harness, subject, name, salesID string) string {
	h.t.Helper()
	rec := h.do(http.MethodPost, "/api/v2/customers", subject, map[string]any{
		"name": name, "channel": "外部企业", "tenantId": "t-" + name, "salesId": salesID, "reason": "r",
	})
	if rec.Code != http.StatusCreated {
		h.t.Fatalf("create customer: %d %s", rec.Code, rec.Body.String())
	}
	var c customerRes
	decode(h.t, rec, &c)
	return c.ID
}

func createPriceBase(h *harness, subject, sku, version string) string {
	h.t.Helper()
	rec := h.do(http.MethodPost, "/api/v2/prices", subject, map[string]any{
		"skuCode": sku, "version": version,
		"rules": []map[string]any{{"kind": "standard", "inputRate": "0.40", "hitRate": "0.04", "outputRate": "0.60"}},
		"reason": "price",
	})
	if rec.Code != http.StatusCreated {
		h.t.Fatalf("create price: %d %s", rec.Code, rec.Body.String())
	}
	var p struct {
		ID string `json:"id"`
	}
	decode(h.t, rec, &p)
	return p.ID
}

func createRequirement(h *harness, subject, customerID string) (reqID string, spec domain.ServiceSpec) {
	h.t.Helper()
	rec := h.do(http.MethodPost, "/api/v2/requirements", subject, map[string]any{
		"customerId": customerID,
		"source":     map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
		"constraints": map[string]any{"sla": "99.9%", "windowStart": winFrom, "windowEnd": winTo},
		"reason":     "req",
	})
	if rec.Code != http.StatusCreated {
		h.t.Fatalf("create requirement: %d %s", rec.Code, rec.Body.String())
	}
	var r struct {
		ID     string            `json:"id"`
		Spec   domain.ServiceSpec `json:"spec"`
		Source domain.RequirementInput `json:"source"`
	}
	decode(h.t, rec, &r)
	if r.Spec.InputTps != 50000 || r.Spec.OutputTps != 10000 {
		h.t.Fatalf("requirement spec = (%d,%d), want (50000,10000)", r.Spec.InputTps, r.Spec.OutputTps)
	}
	return r.ID, r.Spec
}

type contractRes struct {
	ID               string `json:"id"`
	Revision         uint64 `json:"revision"`
	Status           string `json:"status"`
	CurrentVersionID string `json:"currentVersionId"`
}

// createContractVersion posts a version and returns the new contract revision.
func createContractVersion(h *harness, subject, contractID, priceBaseID, winFrom, winTo string) (versionID string, revision uint64) {
	h.t.Helper()
	rec := h.do(http.MethodPost, "/api/v2/contracts/"+contractID+"/versions", subject, map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
			"spec":   map[string]any{"sla": "99.9%"},
			"validFrom": winFrom, "validTo": winTo,
		}},
		"priceBaseIds": []string{priceBaseID},
		"changeReason": "v",
		"floorGroup":   map[string]any{"name": "保底", "period": "monthly", "floorAmount": "100000"},
	})
	if rec.Code != http.StatusCreated {
		h.t.Fatalf("add version: %d %s", rec.Code, rec.Body.String())
	}
	var v struct {
		ID string `json:"id"`
	}
	decode(h.t, rec, &v)
	var c contractRes
	getContractState(h, contractID, &c)
	return v.ID, c.Revision
}

func getContractState(h *harness, contractID string, dst *contractRes) {
	h.t.Helper()
	h.st.ReadM2(func(st domain.M2State) {
		for _, c := range st.Contracts {
			if c.ID == contractID {
				dst.ID = c.ID
				dst.Revision = c.Revision
				dst.Status = c.Status
				dst.CurrentVersionID = c.CurrentVersionID
			}
		}
	})
}

// getContractRevision reads the contract revision from the committed state.
func getContractRevision(h *harness, contractID string) (uint64, string) {
	h.t.Helper()
	var rev uint64
	var status string
	h.st.ReadM2(func(st domain.M2State) {
		for _, c := range st.Contracts {
			if c.ID == contractID {
				rev = c.Revision
				status = c.Status
			}
		}
	})
	return rev, status
}

func stateCounts(h *harness) (reservations, slices, servicesActive, contractsActive int) {
	h.t.Helper()
	h.st.ReadM2(func(st domain.M2State) {
		for _, r := range st.Reservations {
			if r.Status != "released" {
				reservations++
			}
		}
		for _, sl := range st.CapacitySlices {
			if sl.State == "locked" {
				slices++
			}
		}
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

// ---- full lifecycle: customer → requirement → quote → contract → activate ----

func TestCommerceLifecycle(t *testing.T) {
	h := newHarness(t, 100000)

	cusID := createCustomer(h, subjectCommerce, "国信", subjectSales)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	reqID, _ := createRequirement(h, subjectCommerce, cusID)

	// Simulate quote is read-only: three scenarios, no capacity/state writes.
	rec := h.do(http.MethodPost, "/api/v2/quotes/simulate", subjectCommerce, map[string]any{
		"requirementId": reqID, "priceBaseId": priceID, "from": winFrom, "to": winTo,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("simulate: %d %s", rec.Code, rec.Body.String())
	}
	var sim struct {
		InputTps  int64                `json:"inputTps"`
		OutputTps int64                `json:"outputTps"`
		Scenarios []domain.QuoteScenario `json:"scenarios"`
	}
	decode(t, rec, &sim)
	if sim.InputTps != 50000 || sim.OutputTps != 10000 {
		t.Fatalf("simulate guarantee dropped: (%d,%d)", sim.InputTps, sim.OutputTps)
	}
	if len(sim.Scenarios) != 3 {
		t.Fatalf("want 3 scenarios, got %d", len(sim.Scenarios))
	}
	kinds := map[string]bool{}
	for _, sc := range sim.Scenarios {
		kinds[sc.Kind] = true
		if sc.Cost == "" || sc.Profit == "" || sc.ValidUntil == "" || sc.Assumptions == "" {
			t.Fatalf("scenario %s missing finance/assumption fields: %+v", sc.Kind, sc)
		}
	}
	for _, k := range []string{"economic", "conservative", "stress"} {
		if !kinds[k] {
			t.Fatalf("missing scenario kind %s", k)
		}
	}
	if h.locker.reserveCalls != 0 {
		t.Fatalf("simulate must not reserve capacity (reserveCalls=%d)", h.locker.reserveCalls)
	}
	if r, _, _, _ := stateCounts(h); r != 0 {
		t.Fatalf("simulate must not write state (reservations=%d)", r)
	}

	// Save a quote (same pure function).
	rec = h.do(http.MethodPost, "/api/v2/quotes", subjectCommerce, map[string]any{
		"requirementId": reqID, "priceBaseId": priceID, "version": "q1", "reason": "quote",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("save quote: %d %s", rec.Code, rec.Body.String())
	}
	var quote struct {
		ID        string                `json:"id"`
		Scenarios []domain.QuoteScenario `json:"scenarios"`
	}
	decode(t, rec, &quote)
	if len(quote.Scenarios) != 3 {
		t.Fatalf("saved quote scenarios = %d, want 3", len(quote.Scenarios))
	}

	// Contract flow.
	rec = h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{
		"customerId": cusID, "reason": "c",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create contract: %d %s", rec.Code, rec.Body.String())
	}
	var ct contractRes
	decode(t, rec, &ct)

	// Add an immutable version (service items + price + floor + SLA), then sign.
	createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)

	// Sign before activation requires If-Match.
	rev, status := getContractRevision(h, ct.ID)
	_ = status
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	if rec.Code != http.StatusOK {
		t.Fatalf("sign: %d %s", rec.Code, rec.Body.String())
	}
	rev, status = getContractRevision(h, ct.ID)
	if status != "signed" {
		t.Fatalf("contract status = %q, want signed", status)
	}

	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"reason": "go"})
	if rec.Code != http.StatusOK {
		t.Fatalf("activate: %d %s", rec.Code, rec.Body.String())
	}
	var act struct {
		Entitlements   []domain.Entitlement `json:"entitlements"`
		ReservationIds []string             `json:"reservationIds"`
		Version        string               `json:"version"`
	}
	decode(t, rec, &act)
	if len(act.ReservationIds) != 1 {
		t.Fatalf("reservationIds = %d, want 1", len(act.ReservationIds))
	}
	if act.Version != "v1" {
		t.Fatalf("version = %q, want v1", act.Version)
	}
	r, s, svcActive, ctActive := stateCounts(h)
	if r != 1 || s != 1 || svcActive != 1 || ctActive != 1 {
		t.Fatalf("activate state: reservations=%d slices=%d servicesActive=%d contractsActive=%d", r, s, svcActive, ctActive)
	}
	// Events + audit landed in the same commit (M0: outbox/audit same submission).
	outbox, _ := h.st.Pending(100)
	types := map[string]bool{}
	for _, o := range outbox {
		types[o.Event.Type] = true
	}
	for _, want := range []string{"RequirementNormalized", "QuoteSaved", "ContractSigned", "ContractActivated", "ReservationLocked", "CapacityLocked"} {
		if !types[want] {
			t.Fatalf("missing event %q (have %v)", want, types)
		}
	}
	var haveAudit bool
	h.st.ReadIdentity(func(st domain.IdentityState) {
		for _, a := range st.Audits {
			if a.Action == "contract.activate" {
				haveAudit = true
			}
		}
	})
	if !haveAudit {
		t.Fatal("missing contract.activate audit")
	}
	rev, status = getContractRevision(h, ct.ID)
	if status != "active" {
		t.Fatalf("contract status = %q, want active", status)
	}

	// Project activation grants entitlements + quotas.
	rec = h.do(http.MethodPost, "/api/v2/projects", subjectCommerce, map[string]any{
		"tenantId": "t-proj", "name": "P1", "contractId": ct.ID, "reason": "open",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", rec.Code, rec.Body.String())
	}
	var prj struct {
		Project domain.Project `json:"project"`
	}
	decode(t, rec, &prj)
	rec = h.do(http.MethodGet, "/api/v2/projects/"+prj.Project.ID+"/entitlements", subjectCommerce, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list entitlements: %d %s", rec.Code, rec.Body.String())
	}
	var ents struct {
		Items  []domain.Entitlement `json:"items"`
		Quotas []domain.Quota       `json:"quotas"`
	}
	decode(t, rec, &ents)
	if len(ents.Items) != 1 || len(ents.Quotas) != 1 {
		t.Fatalf("entitlements=%d quotas=%d, want 1/1", len(ents.Items), len(ents.Quotas))
	}
}

func itoa(n uint64) string {
	var b [20]byte
	i := len(b)
	if n == 0 {
		return "0"
	}
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

// ---- conflict: no partial occupation ----

func TestActivateConflictNoPartialOccupies(t *testing.T) {
	// budget 60000 input: one 50000 contract fits, a second does not.
	h := newHarness(t, 60000)
	cus := createCustomer(h, subjectCommerce, "客户A", subjectCommerce)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")

	mk := func() string {
		rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
		var ct contractRes
		decode(t, rec, &ct)
		createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
		rev, _ := getContractRevision(h, ct.ID)
		rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
		if rec.Code != http.StatusOK {
			t.Fatalf("sign: %d %s", rec.Code, rec.Body.String())
		}
		rev, _ = getContractRevision(h, ct.ID)
		rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"reason": "go"})
		return ct.ID
	}

	first := mk()
	// Grab the counts after the first activation.
	r1, s1, svc1, cta1 := stateCounts(h)

	// second contract over the same window → conflict, no partial writes.
	cus2 := createCustomer(h, subjectCommerce, "客户B", subjectCommerce)
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus2, "reason": "c"})
	var ct2 contractRes
	decode(t, rec, &ct2)
	createContractVersion(h, subjectCommerce, ct2.ID, priceID, winFrom, winTo)
	rev, _ := getContractRevision(h, ct2.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct2.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	rev, _ = getContractRevision(h, ct2.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct2.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"reason": "go"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("second activate: %d %s", rec.Code, rec.Body.String())
	}
	e := decodeErr(t, rec)
	if e.Code != "CAPACITY_CONFLICT" {
		t.Fatalf("code = %q, want CAPACITY_CONFLICT", e.Code)
	}
	if e.Details == nil || e.Details["start"] == nil || e.Details["shortfall"] == nil {
		t.Fatalf("conflict details missing start/shortfall: %+v", e.Details)
	}

	// No new reservations/slices/active services/contracts after the conflict.
	r2, s2, svc2, cta2 := stateCounts(h)
	if r2 != r1 || s2 != s1 || svc2 != svc1 || cta2 != cta1 {
		t.Fatalf("partial occupation: before (%d,%d,%d,%d) after (%d,%d,%d,%d)", r1, s1, svc1, cta1, r2, s2, svc2, cta2)
	}
	_ = first
}

// ---- sales ownership filter + finance field hiding + 403 ----

func TestSalesOwnsOnlyTheirCustomers(t *testing.T) {
	h := newHarness(t, 100000)
	createCustomer(h, subjectCommerce, "信A", subjectSales)
	createCustomer(h, subjectCommerce, "信B", "other-sales")

	rec := h.do(http.MethodGet, "/api/v2/customers", subjectSales, nil)
	var sales listRes
	decode(t, rec, &sales)
	if len(sales.Items) != 1 || sales.Items[0].SalesID != subjectSales {
		t.Fatalf("sales sees %d customers (want only own)", len(sales.Items))
	}

	rec = h.do(http.MethodGet, "/api/v2/customers", subjectCommerce, nil)
	var com listRes
	decode(t, rec, &com)
	if len(com.Items) != 2 {
		t.Fatalf("commerce sees %d customers, want 2", len(com.Items))
	}
}

type listRes struct {
	Items []domain.Customer `json:"items"`
}

func TestFinanceFieldsHiddenByDefault(t *testing.T) {
	h := newHarness(t, 100000)
	cus := createCustomer(h, subjectCommerce, "财务客户", subjectCommerce)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	reqID, _ := createRequirement(h, subjectCommerce, cus)
	rec := h.do(http.MethodPost, "/api/v2/quotes", subjectCommerce, map[string]any{
		"requirementId": reqID, "priceBaseId": priceID, "version": "q1", "reason": "quote",
	})
	var q struct {
		ID string `json:"id"`
	}
	decode(t, rec, &q)

	get := func() (cost, profit string) {
		r := h.do(http.MethodGet, "/api/v2/quotes/"+q.ID, subjectCommerce, nil)
		var got struct {
			Scenarios []domain.QuoteScenario `json:"scenarios"`
		}
		decode(t, r, &got)
		return got.Scenarios[0].Cost, got.Scenarios[0].Profit
	}

	// commerce has no cost.read/profit.read grant → hidden.
	cost, profit := get()
	if cost != "" || profit != "" {
		t.Fatalf("finance fields must be hidden without grant (cost=%q profit=%q)", cost, profit)
	}

	// Add field-scoped finance grants → visible.
	seedFieldGrant(t, h.st, subjectCommerce, "cost.read", []string{"cost"})
	seedFieldGrant(t, h.st, subjectCommerce, "profit.read", []string{"profit"})
	cost, profit = get()
	if cost == "" || profit == "" {
		t.Fatalf("finance fields should be visible with grant (cost=%q profit=%q)", cost, profit)
	}
}

func TestPermission403(t *testing.T) {
	h := newHarness(t, 100000)
	// sales does not hold price.publish → 403.
	rec := h.do(http.MethodPost, "/api/v2/prices", subjectSales, map[string]any{
		"skuCode": "x", "version": "v", "rules": []map[string]any{{"kind": "standard"}}, "reason": "r",
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("got %d, want 403", rec.Code)
	}
	// no subject (unauthenticated) → 401.
	req := newNoSubjectReq(t, "/api/v2/customers")
	rr := httptestRecorder()
	h.mux.ServeHTTP(rr, req)
	if rr.Code != http.StatusUnauthorized {
		t.Fatalf("got %d, want 401", rr.Code)
	}
}

// ---- required terms (缺必填条款禁止正式生效) ----

func TestRequiredTermsFailSignAndActivate(t *testing.T) {
	h := newHarness(t, 100000)
	cus := createCustomer(h, subjectCommerce, "缺条款", subjectCommerce)
	// version WITHOUT priceBaseIds / floorGroup / SLA → sign must 422.
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
	var ct contractRes
	decode(t, rec, &ct)
	rec = h.do(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/versions", subjectCommerce, map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
			"validFrom": winFrom, "validTo": winTo,
		}},
		"changeReason": "v",
		// no priceBaseIds, no floorGroup, no SLA → missing terms.
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("add version: %d %s", rec.Code, rec.Body.String())
	}
	rev, _ := getContractRevision(h, ct.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("sign without terms: %d %s", rec.Code, rec.Body.String())
	}
	e := decodeErr(t, rec)
	if e.Details == nil || e.Details["missing"] == nil {
		t.Fatalf("missing-terms details not populated: %+v", e.Details)
	}
}

// ---- idempotent replay + If-Match conflict ----

func TestIdempotentReplayAndRevisionConflict(t *testing.T) {
	h := newHarness(t, 100000)
	body := map[string]any{"name": "幂等", "channel": "内部业务", "reason": "r"}
	req := httptestRequest(http.MethodPost, "/api/v2/customers", subjectCommerce, body, "idem-key-1", "")
	rr := httptestRecorder()
	h.mux.ServeHTTP(rr, req)
	if rr.Code != http.StatusCreated {
		t.Fatalf("first create: %d", rr.Code)
	}
	// replay same key+body → same result (replayed receipt).
	req = httptestRequest(http.MethodPost, "/api/v2/customers", subjectCommerce, body, "idem-key-1", "")
	rr = httptestRecorder()
	h.mux.ServeHTTP(rr, req)
	if rr.Code != http.StatusCreated {
		t.Fatalf("replay: %d", rr.Code)
	}
	// different body under the same key → 409 idempotency conflict.
	req = httptestRequest(http.MethodPost, "/api/v2/customers", subjectCommerce, map[string]any{"name": "改", "channel": "内部业务", "reason": "r"}, "idem-key-1", "")
	rr = httptestRecorder()
	h.mux.ServeHTTP(rr, req)
	if rr.Code != http.StatusConflict {
		t.Fatalf("conflict: %d", rr.Code)
	}

	// If-Match on a version sign with a wrong revision → 409 REVISION_CONFLICT.
	cus := createCustomer(h, subjectCommerce, "版本冲突", subjectCommerce)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
	var ct contractRes
	decode(t, rec, &ct)
	createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, "9999", map[string]any{"reason": "ok"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("wrong If-Match: %d %s", rec.Code, rec.Body.String())
	}
	if decodeErr(t, rec).Code != "REVISION_CONFLICT" {
		t.Fatalf("code = %q, want REVISION_CONFLICT", decodeErr(t, rec).Code)
	}
}

// ---- renew only added windows / change conflict keeps old / terminate releases ----

func TestRenewChangeTerminate(t *testing.T) {
	h := newHarness(t, 100000)
	cus := createCustomer(h, subjectCommerce, "变更客户", subjectCommerce)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
	var ct contractRes
	decode(t, rec, &ct)
	createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
	rev, _ := getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	rev, _ = getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"reason": "go"})

	rBefore, _, _, _ := stateCounts(h)

	// renew with the SAME window → no new reservation (仅新增时段).
	rev, _ = getContractRevision(h, ct.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/renew", subjectCommerce, itoa(rev), map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
			"spec": map[string]any{"sla": "99.9%"}, "validFrom": winFrom, "validTo": winTo,
		}},
		"priceBaseIds": []string{priceID}, "changeReason": "renew", "floorGroup": map[string]any{"name": "保底", "period": "m", "floorAmount": "1"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("renew: %d %s", rec.Code, rec.Body.String())
	}
	rAfter, _, _, _ := stateCounts(h)
	if rAfter != rBefore {
		t.Fatalf("renew same window must add 0 reservations (before=%d after=%d)", rBefore, rAfter)
	}

	// renew with a DIFFERENT window → exactly one added reservation.
	win2From := "2026-04-01T00:00:00Z"
	win2To := "2026-05-01T00:00:00Z"
	rev, _ = getContractRevision(h, ct.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/renew", subjectCommerce, itoa(rev), map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
			"spec": map[string]any{"sla": "99.9%"}, "validFrom": win2From, "validTo": win2To,
		}},
		"priceBaseIds": []string{priceID}, "changeReason": "renew2", "floorGroup": map[string]any{"name": "保底", "period": "m", "floorAmount": "1"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("renew2: %d %s", rec.Code, rec.Body.String())
	}
	rAfter2, _, _, _ := stateCounts(h)
	if rAfter2 != rBefore+1 {
		t.Fatalf("renew new window must add exactly 1 reservation (before=%d after=%d)", rBefore, rAfter2)
	}

	// terminate releases all locks.
	rev, _ = getContractRevision(h, ct.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/terminate", subjectCommerce, itoa(rev), map[string]any{"reason": "end"})
	if rec.Code != http.StatusOK {
		t.Fatalf("terminate: %d %s", rec.Code, rec.Body.String())
	}
	if h.locker.releaseCalls != 1 {
		t.Fatalf("releaseCalls = %d, want 1", h.locker.releaseCalls)
	}
	rFinal, _, _, _ := stateCounts(h)
	if rFinal != 0 {
		t.Fatalf("after terminate reservations = %d, want 0", rFinal)
	}
}

// ---- M1 snapshot passed through to the capacity locker ----

func TestM1SnapshotPassedToLocker(t *testing.T) {
	h := newHarness(t, 100000)
	// Seed an M1 baseline/offer so the snapshot is non-trivial.
	err := h.st.Mutate(func(s *store.State) error {
		s.M1.Offers = append(s.M1.Offers, domain.Offer{Provider: "base", ExternalID: "o1", Rate: "1.0"})
		return nil
	})
	if err != nil {
		t.Fatalf("seed m1: %v", err)
	}
	cus := createCustomer(h, subjectCommerce, "快照客户", subjectCommerce)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
	var ct contractRes
	decode(t, rec, &ct)
	createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
	rev, _ := getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	rev, _ = getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"reason": "go"})

	if !h.locker.gotM1 || len(h.locker.m1.Offers) != 1 {
		t.Fatalf("locker did not receive the M1 snapshot (gotM1=%v offers=%d)", h.locker.gotM1, len(h.locker.m1.Offers))
	}
}
// ---- T06: cross-SKU contention for the last sellable unit (single winner) ----

func TestT06ConcurrentContention(t *testing.T) {
	h := newHarness(t, 50000) // exactly one sellable 50000-t/s unit
	cus := createCustomer(h, subjectCommerce, "并发客户", subjectCommerce)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")

	var cts [2]string
	for i := range cts {
		rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
		var ct contractRes
		decode(t, rec, &ct)
		cts[i] = ct.ID
		createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
		rev, _ := getContractRevision(h, ct.ID)
		if rec := h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"}); rec.Code != http.StatusOK {
			t.Fatalf("sign: %d %s", rec.Code, rec.Body.String())
		}
	}
	rev0, _ := getContractRevision(h, cts[0])
	rev1, _ := getContractRevision(h, cts[1])

	reqs := []*http.Request{
		httptestRequest(http.MethodPost, "/api/v2/contracts/"+cts[0]+"/activate", subjectCommerce, map[string]any{"reason": "go"}, "ik-t6-0", itoa(rev0)),
		httptestRequest(http.MethodPost, "/api/v2/contracts/"+cts[1]+"/activate", subjectCommerce, map[string]any{"reason": "go"}, "ik-t6-1", itoa(rev1)),
	}
	recs := []*httptest.ResponseRecorder{httptestRecorder(), httptestRecorder()}
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			h.mux.ServeHTTP(recs[i], reqs[i])
		}(i)
	}
	wg.Wait()

	win, conflict := 0, 0
	for _, rr := range recs {
		switch rr.Code {
		case http.StatusOK:
			win++
		case http.StatusConflict:
			conflict++
		}
	}
	if win != 1 || conflict != 1 {
		t.Fatalf("codes = [%d,%d], want one 200 and one 409", recs[0].Code, recs[1].Code)
	}
	r, _, _, ctActive := stateCounts(h)
	if r != 1 || ctActive != 1 {
		t.Fatalf("reservations=%d activeContracts=%d, want exactly 1/1", r, ctActive)
	}
}

// ---- T08: low hit never lowers guarantee, no surcharge, factory-borne cost ----

func TestT08LowHitGuaranteeAndFactoryBorneCost(t *testing.T) {
	h := newHarness(t, 100000)
	cus := createCustomer(h, subjectCommerce, "低命中客户", subjectCommerce)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	reqID, _ := createRequirement(h, subjectCommerce, cus)
	rec := h.do(http.MethodPost, "/api/v2/quotes/simulate", subjectCommerce, map[string]any{
		"requirementId": reqID, "priceBaseId": priceID, "from": winFrom, "to": winTo,
	})
	var sim struct {
		InputTps  int64                  `json:"inputTps"`
		OutputTps int64                  `json:"outputTps"`
		Scenarios []domain.QuoteScenario `json:"scenarios"`
	}
	decode(t, rec, &sim)
	if sim.InputTps != 50000 || sim.OutputTps != 10000 {
		t.Fatalf("guarantee was lowered under low hit: (%d,%d)", sim.InputTps, sim.OutputTps)
	}
	var ecoCost, stressCost float64
	for _, sc := range sim.Scenarios {
		switch sc.Kind {
		case "economic":
			ecoCost = parseFloat(t, sc.Cost)
		case "stress":
			stressCost = parseFloat(t, sc.Cost)
		}
	}
	if stressCost <= ecoCost {
		t.Fatalf("stress cost (%v) should exceed economic cost (%v): extra cost is factory-borne", stressCost, ecoCost)
	}
	// No surcharge/risk field is present in the scenario (fixed schema).
	raw := map[string]any{}
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("json: %v", err)
	}
	for _, k := range []string{"surcharge", "riskFee", "extraCost", "riskPremium"} {
		if _, ok := raw[k]; ok {
			t.Fatalf("unexpected risk-surcharge field %q in response", k)
		}
	}
}

func parseFloat(t *testing.T, s string) float64 {
	t.Helper()
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		t.Fatalf("parse float %q: %v", s, err)
	}
	return f
}

// ---- change: validate new plan first, keep old allocation on conflict ----

func TestChangeContractValidateThenSwap(t *testing.T) {
	h := newHarness(t, 60000)
	cus := createCustomer(h, subjectCommerce, "变更客户B", subjectCommerce)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")

	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
	var ct contractRes
	decode(t, rec, &ct)
	createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
	rev, _ := getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	rev, _ = getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"reason": "go"})

	currentVersion := func() string {
		var v string
		h.st.ReadM2(func(st domain.M2State) {
			for _, c := range st.Contracts {
				if c.ID == ct.ID {
					v = c.CurrentVersionID
				}
			}
		})
		return v
	}
	beforeVersion := currentVersion()
	rBefore, _, _, _ := stateCounts(h)

	// change over a NEW window but 70000 > 60000 budget → conflict, old preserved.
	rev, _ = getContractRevision(h, ct.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/change", subjectCommerce, itoa(rev), map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": 70000, "outputTps": 14000},
			"spec":   map[string]any{"sla": "99.9%"}, "validFrom": "2026-05-01T00:00:00Z", "validTo": "2026-06-01T00:00:00Z",
		}},
		"priceBaseIds": []string{priceID}, "changeReason": "chg", "floorGroup": map[string]any{"name": "保底", "period": "m", "floorAmount": "1"},
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("change conflict: %d %s", rec.Code, rec.Body.String())
	}
	if currentVersion() != beforeVersion {
		t.Fatal("old version was replaced on a conflicted change")
	}
	rAfter, _, _, _ := stateCounts(h)
	if rAfter != rBefore {
		t.Fatalf("conflicted change altered reservations (%d → %d)", rBefore, rAfter)
	}

	// successful change to a smaller new-window plan swaps the version.
	rev, _ = getContractRevision(h, ct.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/change", subjectCommerce, itoa(rev), map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": 10000, "outputTps": 2000},
			"spec":   map[string]any{"sla": "99.9%"}, "validFrom": "2026-05-01T00:00:00Z", "validTo": "2026-06-01T00:00:00Z",
		}},
		"priceBaseIds": []string{priceID}, "changeReason": "chg-ok", "floorGroup": map[string]any{"name": "保底", "period": "m", "floorAmount": "1"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("change success: %d %s", rec.Code, rec.Body.String())
	}
	if currentVersion() == beforeVersion {
		t.Fatal("current version did not advance after successful change")
	}
}
