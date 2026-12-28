package m3integ

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/routing"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

func countM3Consumption(t *testing.T, st *store.Store) (requests, charges, usages int) {
	t.Helper()
	st.ReadM3(func(s domain.M3State) {
		requests = len(s.Requests)
		charges = len(s.Charges)
		usages = len(s.Usages)
	})
	return
}

// TestV1RejectsAfterContractTermination verifies the /v1 M3 chain stops admitting
// new calls once a contract's service item is terminated/superseded (M2-B D1:
// 撤销即时生效). The admission gate is the M2 ServiceItem status, not the M3
// RoutingProduct: terminate keeps the routing product active, so the gateway must
// refuse on the service-item/entitlement axis and must not record new consumption.
func TestV1RejectsAfterContractTermination(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m3-integration-terminate-secret-000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	rawKey := "sk-tf-integration-terminate-key-0000000000"
	seedM3IntegrationState(t, st, rawKey)

	w := New(Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})
	broker := sse.NewBroker()
	meterEngine := metering.NewEngine(st)
	gw := gateway.New(st, meterEngine, broker)
	gw.SetM3Chain(&gateway.M3Chain{Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream})
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)

	body := `{"model":"sku-m3","messages":[{"role":"user","content":"hello"}],"stream":false}`
	doCall := func() *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+rawKey)
		mux.ServeHTTP(rec, req)
		return rec
	}

	// Baseline: the active contract/service item admits the call.
	beforeR, beforeC, _ := countM3Consumption(t, st)
	rec := doCall()
	if rec.Code != http.StatusOK {
		t.Fatalf("baseline /v1 call: %d %s", rec.Code, rec.Body.String())
	}
	afterR, afterC, _ := countM3Consumption(t, st)
	if afterR != beforeR+1 || afterC != beforeC+1 {
		t.Fatalf("baseline should have recorded Request+Charge: before=(%d,%d) after=(%d,%d)", beforeR, beforeC, afterR, afterC)
	}

	// Terminate the service item + contract the way commerce terminate does
	// (ServiceItem → superseded, Contract → terminated, entitlement/quota expired).
	if err := st.Mutate(func(s *store.State) error {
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

	beforeR, beforeC, _ = countM3Consumption(t, st)
	rec = doCall()
	// Evidence: the terminated contract must no longer be admitted. A non-200
	// rejection AND no new Request/Charge/Usage proves the gate blocks at
	// admission (no phantom consumption).
	if rec.Code == http.StatusOK {
		t.Fatalf("terminated contract was still admitted (status 200): %s", rec.Body.String())
	}
	afterR, afterC, _ = countM3Consumption(t, st)
	if afterR != beforeR || afterC != beforeC {
		t.Fatalf("terminated call recorded new consumption: before=(%d,%d) after=(%d,%d) body=%s", beforeR, beforeC, afterR, afterC, rec.Body.String())
	}
}

// TestQuotaGrantsHidesExpiredQuota asserts the integration glue (RegisterQuotaGrants)
// returns only effective quotas after termination (commerce.QuotaEffective filter).
func TestQuotaGrantsHidesExpiredQuota(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m3-integration-quota-exp-secret-00000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := st.Mutate(func(s *store.State) error {
		s.M2.Projects = append(s.M2.Projects, domain.Project{Metadata: meta("proj-e"), TenantID: "t-e", Name: "PE", Status: "active"})
		s.M2.Quotas = append(s.M2.Quotas,
			domain.Quota{Metadata: meta("qa-1"), ProjectID: "proj-e", SKUCode: "sku-e", LimitInputTps: 100, LimitOutputTps: 50, Status: "active"},
			domain.Quota{Metadata: meta("qa-2"), ProjectID: "proj-e", SKUCode: "sku-e", LimitInputTps: 100, LimitOutputTps: 50, Status: "expired"},
		)
		s.Identity.Members = append(s.Identity.Members, domain.Membership{Metadata: meta("mem-e"), Subject: "usr-e", Department: "dept-default", Enabled: true})
		s.Identity.Grants = append(s.Identity.Grants, domain.RoleGrant{
			Metadata: meta("g-e"), Subject: "usr-e", Department: "dept-default", Role: "developer",
			Action: "entitlement.read", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID}, Effect: "allow",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	RegisterQuotaGrants(mux, st, svc, svc.SubjectFromRequest)

	tok, _, err := mgr.Sign(&domain.User{ID: "usr-e", Username: "usr-e", DisplayName: "usr-e", Role: domain.Role("developer")}, 24*3600e9)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v2/quota-grants?tenantId=t-e", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("quota-grants: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Items []domain.Quota `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Items) != 1 || out.Items[0].ID != "qa-1" {
		t.Fatalf("expired quota should be hidden, got %d items: %s", len(out.Items), rec.Body.String())
	}
}
