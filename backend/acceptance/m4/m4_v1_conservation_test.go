//go:build m4

package m4

// Real /v1 → M4 integration evidence (架构评审补强). These tests drive the REAL
// /v1 gateway (M3 unified chain: admission → route → invoke → usage → price →
// charge → account debit) and then settle the M4 bill from the derived Charge —
// proving 无重复扣费 / 保底仅补差 (净消费 + 补差 + 保障费 = 应收) / 重关幂等, and
// that contract termination refuses new /v1 calls immediately (service_item_unavailable)
// with no phantom consumption. They extend the integration smoke
// internal/m3integ (TestV1ChargeFeedsM4Close / TestV1RejectsAfterContractTermination)
// into the black-box acceptance surface, plus the quota-grants expiry filter.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/billing"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/m3integ"
	"token-factory/internal/metering"
	"token-factory/internal/routing"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

// v1Allower is a permissive Authorizer for the billing service inside the /v1
// conservation smoke (authorization is covered by the cross-cutting test; this
// test isolates the real gateway→M4 accounting conservation).
type v1Allower struct{}

func (v1Allower) Authorize(context.Context, string, string, domain.Scope, []string) error { return nil }

// v1env wires the real /v1 gateway + billing service over one in-memory store,
// exactly as cmd/server/main.go assembles the M4 accounting surface.
type v1env struct {
	st  *store.Store
	mgr *auth.Manager
	svc *identity.Service
	h   http.Handler
}

func (e *v1env) seedV1Fixtures(t *testing.T, rawKey string) {
	t.Helper()
	meta := func(id string) domain.Metadata {
		return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: "2026-12-28T00:00:00Z", UpdatedAt: "2026-12-28T00:00:00Z"}
	}
	if err := e.st.Mutate(func(s *store.State) error {
		s.Tenants = append(s.Tenants, domain.Tenant{ID: "t-int", Name: "集成租户", Status: "active", CashAvailable: 100})
		s.APIKeys = append(s.APIKeys, domain.APIKey{
			ID: "k-int", TenantID: "t-int", Name: "integration", KeyPrefix: "sk-tf",
			MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey(rawKey), Project: "proj-1", Status: "on",
		})
		s.M2.Projects = append(s.M2.Projects, domain.Project{Metadata: meta("proj-1"), TenantID: "t-int", Name: "项目", Status: "active"})
		s.M2.Contracts = append(s.M2.Contracts, domain.Contract{Metadata: meta("c-1"), CustomerID: "cust-1", TenantID: "t-int", Status: "active"})
		s.M2.ServiceItems = append(s.M2.ServiceItems, domain.ServiceItem{Metadata: meta("si-1"), ContractID: "c-1", SKUCode: "sku-m3", Status: "active"})
		s.M2.PriceBases = append(s.M2.PriceBases, domain.PriceBase{
			Metadata: meta("pb-1"), SKUCode: "sku-m3", Version: "v1", Status: "active",
			Rules: []domain.PriceRule{{Kind: "standard", InputRate: "20000", HitRate: "5000", OutputRate: "80000"}},
		})
		s.M3.RoutingProducts = append(s.M3.RoutingProducts, domain.RoutingProduct{Metadata: meta("prod-m3"), SKUCode: "sku-m3", Name: "SKU M3", Kind: "smart", Status: "active"})
		s.M3.SupplyBindings = append(s.M3.SupplyBindings, domain.SupplyBinding{Metadata: meta("bind-1"), ProductID: "prod-m3", LineIDs: []string{"line-a"}, BindingKind: "line", Status: "active"})
		s.M3.Accounts = append(s.M3.Accounts, domain.Account{Metadata: meta("acct-open"), Channel: "open", TenantID: "t-int", Balance: "10", Available: "10", Currency: "CNY", Status: "active"})
		// 保底组 + 出账周期：保底远高于真实扣费，使应收 == 保底（净消费 + 补差 == 保底）。
		s.M2.FloorGroups = append(s.M2.FloorGroups, domain.FloorGroup{Metadata: meta("fg-1"), ContractID: "c-1", Period: "2026-01", FloorAmount: "100000000", ServiceItemIDs: []string{"si-1"}})
		s.M4.BillPeriods = append(s.M4.BillPeriods, domain.BillPeriod{Metadata: meta("bp-1"), Period: "2026-01", Channel: "enterprise", ContractID: "c-1", StartAt: "2026-01-01", EndAt: "2030-01-01", Status: "open"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func newV1Env(t *testing.T) *v1env {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m4-v1-acceptance-secret-000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatal(err)
	}

	w := m3integ.New(m3integ.Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})
	broker := sse.NewBroker()
	meterEngine := metering.NewEngine(st)
	gw := gateway.New(st, meterEngine, broker)
	gw.SetM3Chain(&gateway.M3Chain{Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream})
	bsvc := billing.New(st, v1Allower{}, st, st, st,
		billing.WithSubjectResolver(func(*http.Request) (string, bool) { return "fin-1", true }),
		billing.WithClock(func() time.Time { return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC) }))

	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)
	bsvc.Register(mux)
	return &v1env{st: st, mgr: mgr, svc: svc, h: mux}
}

func (e *v1env) v1Call(t *testing.T, rawKey string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions",
		strings.NewReader(`{"model":"sku-m3","messages":[{"role":"user","content":"real billing"}],"stream":false}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+rawKey)
	e.h.ServeHTTP(rec, req)
	return rec
}

func (e *v1env) closeBill(t *testing.T) domain.SettlementBill {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/v2/bills/close", strings.NewReader(`{"billPeriodId":"bp-1","reason":"月结"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "m4-e2e-"+time.Now().Format("150405.000000000"))
	e.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("bills/close: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Bill domain.SettlementBill `json:"bill"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Bill
}

func (e *v1env) m3Counts() (requests, charges int) {
	e.st.ReadM3(func(s domain.M3State) { requests, charges = len(s.Requests), len(s.Charges) })
	return
}

// TestV1ChargeFeedsM4CloseConservation drives a real /v1 call into M4 close and
// asserts the conservation invariant 净消费 + 补差 + 保障费 = 应收 (保底仅补差),
// plus 无重复扣费 (single real Charge; re-close idempotent with no new lines).
func TestV1ChargeFeedsM4CloseConservation(t *testing.T) {
	env := newV1Env(t)
	rawKey := "sk-tf-m4-close-key-000000000000"
	env.seedV1Fixtures(t, rawKey)

	// 1. Real /v1 → posted M3 Charge (not pre-seeded consumption lines).
	rec := env.v1Call(t, rawKey)
	if rec.Code != http.StatusOK {
		t.Fatalf("/v1 call: %d %s", rec.Code, rec.Body.String())
	}
	reqs, chgs := env.m3Counts()
	if reqs != 1 || chgs != 1 {
		t.Fatalf("one /v1 call must produce exactly one Request+Charge: (%d,%d)", reqs, chgs)
	}

	// 2. Close derives consumption from the real charge; 收支守恒 (保底仅补差).
	bill := env.closeBill(t)
	if bill.NetConsumption == "" || bill.NetConsumption == "0" {
		t.Fatalf("close must derive non-zero consumption, got net=%q", bill.NetConsumption)
	}
	if bill.FloorTopUps == "" || bill.FloorTopUps == "0" {
		t.Fatalf("floor top-up must settle the difference, got %q", bill.FloorTopUps)
	}
	// 净消费 + 补差 + 保障费 == 应收（保底仅补差；本场景无独立保障费）
	net, e1 := strconv.ParseFloat(bill.NetConsumption, 64)
	topUpF, e2 := strconv.ParseFloat(bill.FloorTopUps, 64)
	recv, e3 := strconv.ParseFloat(bill.TotalReceivable, 64)
	if e1 != nil || e2 != nil || e3 != nil {
		t.Fatalf("non-numeric bill amounts: %+v", bill)
	}
	if net+topUpF != recv {
		t.Fatalf("收支守恒 violated: net(%s)+topUp(%s)=%v != receivable(%s)", bill.NetConsumption, bill.FloorTopUps, net+topUpF, bill.TotalReceivable)
	}
	if bill.TotalReceivable != "100000000" {
		t.Fatalf("receivable must equal floor (net+topUp): %q (net=%s topUp=%s)", bill.TotalReceivable, bill.NetConsumption, bill.FloorTopUps)
	}

	// 3. Re-close idempotent: same totals, no new lines, no new M3 charge.
	bill2 := env.closeBill(t)
	if bill2.TotalReceivable != bill.TotalReceivable {
		t.Fatalf("re-close drifted receivable: %s → %s", bill.TotalReceivable, bill2.TotalReceivable)
	}
	_, chgs = env.m3Counts()
	if chgs != 1 {
		t.Fatalf("re-close must not double charge: charges=%d", chgs)
	}
	var m4 domain.M4State
	env.st.ReadM4(func(s domain.M4State) { m4 = s })
	cons, top := 0, 0
	for _, ln := range m4.BillLines {
		if ln.LineKind == billing.LineConsumption {
			cons++
		}
		if ln.LineKind == billing.LineFloorTopUp {
			top++
		}
	}
	if cons != 1 || top != 1 {
		t.Fatalf("re-close must not double lines: consumption=%d topUp=%d (无重复扣费)", cons, top)
	}
}

// TestV1RejectsAfterContractTermination verifies the /v1 admission gate refuses a
// terminated/superseded contract immediately (service_item_unavailable) without
// recording any new consumption.
func TestV1RejectsAfterContractTermination(t *testing.T) {
	env := newV1Env(t)
	rawKey := "sk-tf-m4-terminate-key-0000000000"
	env.seedV1Fixtures(t, rawKey)

	// baseline: active contract admits the call.
	if rec := env.v1Call(t, rawKey); rec.Code != http.StatusOK {
		t.Fatalf("baseline /v1: %d %s", rec.Code, rec.Body.String())
	}
	r1, c1 := env.m3Counts()
	if r1 != 1 || c1 != 1 {
		t.Fatalf("baseline should record one Request+Charge: (%d,%d)", r1, c1)
	}

	// terminate via the same mutation commerce terminate performs.
	if err := env.st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			if s.M2.Contracts[i].ID == "c-1" {
				s.M2.Contracts[i].Status = "terminated"
			}
		}
		for i := range s.M2.ServiceItems {
			if s.M2.ServiceItems[i].ID == "si-1" {
				s.M2.ServiceItems[i].Status = "superseded"
			}
		}
		for i := range s.M2.Entitlements {
			s.M2.Entitlements[i].Status = "expired"
		}
		for i := range s.M2.Quotas {
			s.M2.Quotas[i].Status = "expired"
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	rec := env.v1Call(t, rawKey)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("terminated contract must be rejected 403, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "service_item_unavailable") {
		t.Fatalf("termination rejection must carry service_item_unavailable: %s", rec.Body.String())
	}
	r2, c2 := env.m3Counts()
	if r2 != r1 || c2 != c1 {
		t.Fatalf("terminated call recorded phantom consumption: before=(%d,%d) after=(%d,%d)", r1, c1, r2, c2)
	}
}
