package billing

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/store"
)

// tenantExplicitAuthz mirrors the real identity authorization decision surface
// for focused tenant-scope tests without bypassing the M0 policy semantics:
// scope empty tenant matches only factory-wide grants; non-empty tenant matches
// same-tenant or factory-wide grants (wildcard), never another tenant.
type tenantExplicitAuthz struct {
	allow map[string]string // subject+"/"+action -> granted tenant ("" = factory-wide)
}

func (a *tenantExplicitAuthz) Authorize(_ context.Context, subject, action string, scope domain.Scope, _ []string) error {
	tenant, ok := a.allow[subject+"/"+action]
	if !ok {
		return identity.ErrForbidden
	}
	if tenant != "" && tenant != scope.TenantID {
		return identity.ErrForbidden
	}
	return nil
}

type tenantBillEnv struct {
	st     *store.Store
	mgr    *auth.Manager
	svc    *identity.Service
	client *http.Client
	h      http.Handler
}

// newTenantBillingEnv wires the real identity service (policy engine + token
// verification + tenant claims injection inside Wrap) to billing, mirroring
// cmd/server/main.go. All state lives under t.TempDir().
func newTenantBillingEnv(t *testing.T) *tenantBillEnv {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager("tenant-billing-test-secret-0000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}

	// Tenant-scoped finance grants for guosen (t-gx) and cmb (t-cmb), matching
	// the demo seeds (seedTenantPrincipal) and M4-CONTRACTS §4.2.
	seedTenantSubject(t, st, "usr-gx-fin", "tenant_finance", "t-gx",
		[]string{"bill.read", "bill.invoice", "reconciliation.read"})
	seedTenantSubject(t, st, "usr-cmb-fin", "tenant_finance", "t-cmb",
		[]string{"bill.read", "bill.invoice", "reconciliation.read"})
	seedTenantSubject(t, st, "usr-gx-noperm", "tenant_finance", "t-gx", nil)
	seedTenantSubject(t, st, "usr-fin-wide", "finance", "",
		[]string{"bill.read", "bill.invoice"})

	// M2 contracts define bill ownership (tenantId is server-resolved through
	// the referenced contract, never from the client).
	// M4 bills/payments/invoices for both tenants.
	if err := st.Mutate(func(s *store.State) error {
		s.M2.Contracts = append(s.M2.Contracts,
			domain.Contract{Metadata: domain.Metadata{ID: "c-gx", Revision: 1}, CustomerID: "cust-gx", TenantID: "t-gx", Status: "active"},
			domain.Contract{Metadata: domain.Metadata{ID: "c-cmb", Revision: 1}, CustomerID: "cust-cmb", TenantID: "t-cmb", Status: "active"},
		)
		s.M4.Bills = append(s.M4.Bills,
			domain.SettlementBill{Metadata: domain.Metadata{ID: "b-gx", Revision: 1}, BillPeriodID: "bp-gx", ContractID: "c-gx", Channel: "enterprise", TotalReceivable: "100", Currency: "CNY", Status: "closed"},
			domain.SettlementBill{Metadata: domain.Metadata{ID: "b-cmb", Revision: 1}, BillPeriodID: "bp-cmb", ContractID: "c-cmb", Channel: "enterprise", TotalReceivable: "200", Currency: "CNY", Status: "closed"},
		)
		s.M4.BillPayments = append(s.M4.BillPayments,
			domain.BillPayment{Metadata: domain.Metadata{ID: "p-gx", Revision: 1}, BillID: "b-gx", PaymentKind: "cash", Amount: "10", BusinessKey: "bk-gx", Currency: "CNY", Status: "applied"},
			domain.BillPayment{Metadata: domain.Metadata{ID: "p-cmb", Revision: 1}, BillID: "b-cmb", PaymentKind: "cash", Amount: "20", BusinessKey: "bk-cmb", Currency: "CNY", Status: "applied"},
		)
		s.M4.BillInvoices = append(s.M4.BillInvoices,
			domain.BillInvoice{Metadata: domain.Metadata{ID: "inv-gx", Revision: 1}, BillID: "b-gx", InvoiceNo: "INV-GX", Amount: "10", Currency: "CNY", Status: "issued"},
			domain.BillInvoice{Metadata: domain.Metadata{ID: "inv-cmb", Revision: 1}, BillID: "b-cmb", InvoiceNo: "INV-CMB", Amount: "20", Currency: "CNY", Status: "issued"},
		)
		return nil
	}); err != nil {
		t.Fatalf("seed state: %v", err)
	}

	mux := http.NewServeMux()
	New(st, svc, st, st, st,
		WithAuthenticator(mgr),
		WithClock(func() time.Time { return testNow }),
	).Register(mux)
	return &tenantBillEnv{st: st, mgr: mgr, svc: svc, h: svc.Wrap(mux)}
}

func seedTenantSubject(t *testing.T, st *store.Store, subject, role, tenant string, actions []string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		ids := &s.Identity
		ids.Members = append(ids.Members, domain.Membership{
			Metadata:   domain.Metadata{ID: "mem-" + subject, Revision: 1, FactoryID: domain.DefaultFactoryID},
			Subject:    subject,
			Department: "dept-default",
			Enabled:    true,
		})
		for _, a := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{
				Metadata:   domain.Metadata{ID: "g-" + subject + "-" + a, Revision: 1, FactoryID: domain.DefaultFactoryID},
				Subject:    subject,
				Department: "dept-default",
				Role:       role,
				Action:     a,
				Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: tenant},
				Fields:     []string{},
				Effect:     "allow",
			})
		}
		return nil
	}); err != nil {
		t.Fatalf("seed subject %s: %v", subject, err)
	}
}

func (e *tenantBillEnv) token(t *testing.T, subject, tenant string) string {
	t.Helper()
	u := &domain.User{ID: subject, Username: subject, DisplayName: subject, Role: domain.RoleDeveloper, TenantID: tenant}
	tok, _, err := e.mgr.Sign(u, time.Hour)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return tok
}

func (e *tenantBillEnv) do(t *testing.T, method, path, subject, tenant, idem string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if subject != "" {
		req.Header.Set("Authorization", "Bearer "+e.token(t, subject, tenant))
	}
	if idem != "" {
		req.Header.Set("Idempotency-Key", idem)
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

func TestBillingTenantScopeReadOnlyOwnTenant(t *testing.T) {
	env := newTenantBillingEnv(t)

	// guosen (t-gx) bill.read → 200, only own-tenant bills.
	rec := env.do(t, "GET", "/api/v2/bills", "usr-gx-fin", "t-gx", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("gx bills list = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"b-gx"`) || strings.Contains(rec.Body.String(), `"b-cmb"`) {
		t.Fatalf("gx list must only expose own tenant bill: %s", rec.Body.String())
	}
	// cmb (t-cmb) bill.read → 200, only own-tenant bills.
	rec = env.do(t, "GET", "/api/v2/bills", "usr-cmb-fin", "t-cmb", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("cmb bills list = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"b-cmb"`) || strings.Contains(rec.Body.String(), `"b-gx"`) {
		t.Fatalf("cmb list must only expose own tenant bill: %s", rec.Body.String())
	}
	// Own detail → 200.
	if rec = env.do(t, "GET", "/api/v2/bills/b-gx", "usr-gx-fin", "t-gx", "", nil); rec.Code != http.StatusOK {
		t.Fatalf("gx own detail = %d %s", rec.Code, rec.Body.String())
	}
	if rec = env.do(t, "GET", "/api/v2/bills/b-cmb", "usr-cmb-fin", "t-cmb", "", nil); rec.Code != http.StatusOK {
		t.Fatalf("cmb own detail = %d %s", rec.Code, rec.Body.String())
	}
	// Cross-tenant detail → 403.
	if rec = env.do(t, "GET", "/api/v2/bills/b-cmb", "usr-gx-fin", "t-gx", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("gx cross-tenant detail want 403, got %d %s", rec.Code, rec.Body.String())
	}
	if rec = env.do(t, "GET", "/api/v2/bills/b-gx", "usr-cmb-fin", "t-cmb", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("cmb cross-tenant detail want 403, got %d %s", rec.Code, rec.Body.String())
	}
	// Token tenant mismatch against the grant tenant → 403 (claims-bound scope).
	if rec = env.do(t, "GET", "/api/v2/bills", "usr-gx-fin", "t-cmb", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("gx grant under cmb token want 403, got %d %s", rec.Code, rec.Body.String())
	}
	// No permission → 403 list and detail.
	if rec = env.do(t, "GET", "/api/v2/bills", "usr-gx-noperm", "t-gx", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("no-perm list want 403, got %d", rec.Code)
	}
	if rec = env.do(t, "GET", "/api/v2/bills/b-gx", "usr-gx-noperm", "t-gx", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("no-perm detail want 403, got %d", rec.Code)
	}
	// Admin has no implicit finance right → 403.
	if rec = env.do(t, "GET", "/api/v2/bills", "usr-admin", "", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("admin bill list want 403, got %d", rec.Code)
	}
	// Unknown bill stays 404 for an authorized caller.
	if rec = env.do(t, "GET", "/api/v2/bills/nope", "usr-gx-fin", "t-gx", "", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown bill want 404, got %d", rec.Code)
	}
	// Factory-wide finance continues to see both tenants (no regression).
	rec = env.do(t, "GET", "/api/v2/bills", "usr-fin-wide", "", "", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"b-gx"`) || !strings.Contains(rec.Body.String(), `"b-cmb"`) {
		t.Fatalf("factory-wide finance list = %d %s", rec.Code, rec.Body.String())
	}
}

func TestBillingTenantScopePaymentsAndInvoices(t *testing.T) {
	env := newTenantBillingEnv(t)

	// payments list (bill.read) is row-filtered to the caller's tenant.
	rec := env.do(t, "GET", "/api/v2/payments", "usr-gx-fin", "t-gx", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("gx payments = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"p-gx"`) || strings.Contains(rec.Body.String(), `"p-cmb"`) {
		t.Fatalf("gx payments must only include own tenant: %s", rec.Body.String())
	}
	// Cross-tenant billId query → 403.
	if rec = env.do(t, "GET", "/api/v2/payments?billId=b-cmb", "usr-gx-fin", "t-gx", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant payments query want 403, got %d %s", rec.Code, rec.Body.String())
	}
	// invoices list (bill.invoice) row-filtered.
	rec = env.do(t, "GET", "/api/v2/invoices", "usr-cmb-fin", "t-cmb", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("cmb invoices = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"inv-cmb"`) || strings.Contains(rec.Body.String(), `"inv-gx"`) {
		t.Fatalf("cmb invoices must only include own tenant: %s", rec.Body.String())
	}
	if rec = env.do(t, "GET", "/api/v2/invoices?billId=b-gx", "usr-cmb-fin", "t-cmb", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant invoices query want 403, got %d %s", rec.Code, rec.Body.String())
	}

	// Cross-tenant write: cmb tenant_finance holds bill.invoice but cannot
	// invoice guosen's bill.
	rec = env.do(t, "POST", "/api/v2/bills/b-gx/invoices", "usr-cmb-fin", "t-cmb", "idem-cross",
		map[string]any{"amount": "5", "reason": "x"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant invoice write want 403, got %d %s", rec.Code, rec.Body.String())
	}
	// Own-tenant invoice write succeeds.
	rec = env.do(t, "POST", "/api/v2/bills/b-gx/invoices", "usr-gx-fin", "t-gx", "idem-own",
		map[string]any{"amount": "5", "reason": "开票"})
	if rec.Code != http.StatusOK {
		t.Fatalf("own invoice write = %d %s", rec.Code, rec.Body.String())
	}
}
