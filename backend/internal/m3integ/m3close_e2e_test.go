package m3integ

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/billing"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/routing"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

// allowAll is a permissive Authorizer for wiring the billing service through the
// real store in an integration smoke (authorization is tested elsewhere).
type allowAll struct{}

func (allowAll) Authorize(context.Context, string, string, domain.Scope, []string) error { return nil }

// TestV1ChargeFeedsM4Close drives a REAL /v1 gateway Charge into M4 bill close.
// It proves consumption BillLines are derived from the M3 Charge (not pre-seeded),
// the shared M2 FloorGroup settles only the top-up difference, and the receivable
// equals floor (net + top-up) — the M4 收支守恒/保底仅补差 smoke evidence.
func TestV1ChargeFeedsM4Close(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m3-m4-close-integration-secret-00000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	rawKey := "sk-tf-m4-close-key-000000000000"
	seedM3IntegrationState(t, st, rawKey)

	// Floor group + billing period so close can settle a top-up against the real
	// charge. The floor is far above the charge amount so total == floor exactly.
	if err := st.Mutate(func(s *store.State) error {
		s.M2.FloorGroups = append(s.M2.FloorGroups, domain.FloorGroup{
			Metadata:       meta("fg-1"),
			ContractID:     "c-1",
			Period:         "2026-01",
			FloorAmount:    "100000000",
			ServiceItemIDs: []string{"si-1"},
		})
		s.M4.BillPeriods = append(s.M4.BillPeriods, domain.BillPeriod{
			Metadata: meta("bp-1"), Period: "2026-01", Channel: "enterprise", ContractID: "c-1",
			StartAt: "2026-01-01", EndAt: "2030-01-01", Status: "open",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Wire the /v1 gateway (real M3 chain) and the billing service on one mux.
	w := New(Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})
	broker := sse.NewBroker()
	meterEngine := metering.NewEngine(st)
	gw := gateway.New(st, meterEngine, broker)
	gw.SetM3Chain(&gateway.M3Chain{Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream})
	bsvc := billing.New(st, allowAll{}, st, st, st,
		billing.WithSubjectResolver(func(*http.Request) (string, bool) { return "fin-1", true }),
		billing.WithClock(func() time.Time { return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC) }),
	)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)
	bsvc.Register(mux)

	// 1. Real /v1 call → posted M3 Charge + Request/Usage/ledger.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions",
		strings.NewReader(`{"model":"sku-m3","messages":[{"role":"user","content":"hello real billing"}],"stream":false}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+rawKey)
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("/v1 call: %d %s", rec.Code, rec.Body.String())
	}
	var charges int
	st.ReadM3(func(s domain.M3State) { charges = len(s.Charges) })
	if charges < 1 {
		t.Fatal("no M3 Charge produced by /v1 call")
	}

	// 2. Close the billing period → derive consumption from the real Charge.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v2/bills/close",
		strings.NewReader(`{"billPeriodId":"bp-1","reason":"月结"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "m4-close-e2e")
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("bills/close: %d %s", rec.Code, rec.Body.String())
	}
	var bill domain.SettlementBill
	var closeResp struct {
		Bill domain.SettlementBill `json:"bill"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &closeResp); err != nil {
		t.Fatal(err)
	}
	bill = closeResp.Bill
	if bill.NetConsumption == "0" || bill.NetConsumption == "" {
		t.Fatalf("close should derive non-zero consumption from the real charge, got net=%q", bill.NetConsumption)
	}
	if bill.FloorTopUps == "0" || bill.FloorTopUps == "" {
		t.Fatalf("floor top-up should settle the difference, got floor=%q", bill.FloorTopUps)
	}
	if bill.TotalReceivable != "100000000" {
		t.Fatalf("receivable should equal floor (net+topup): %q (net=%s floor=%s)", bill.TotalReceivable, bill.NetConsumption, bill.FloorTopUps)
	}

	// 3. Re-close is idempotent: same totals, no new consumption/top-up lines.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v2/bills/close",
		strings.NewReader(`{"billPeriodId":"bp-1","reason":"重关"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "m4-close-idem-2")
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("re-close: %d %s", rec.Code, rec.Body.String())
	}
	var m4 domain.M4State
	st.ReadM4(func(s domain.M4State) { m4 = s })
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
		t.Fatalf("re-close must not double lines: consumption=%d topUp=%d", cons, top)
	}
}
