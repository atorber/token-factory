package accounts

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
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/store"
)

type tenantAcctEnv struct {
	mgr *auth.Manager
	h   http.Handler
}

func newTenantAcctEnv(t *testing.T) *tenantAcctEnv {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("tenant-acct-test-secret-00000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	for _, sub := range []struct {
		subject, tenant string
	}{{"usr-gx-fin", "t-gx"}, {"usr-cmb-fin", "t-cmb"}} {
		if err := st.Mutate(func(s *store.State) error {
			ids := &s.Identity
			ids.Members = append(ids.Members, domain.Membership{
				Metadata: domain.Metadata{ID: "mem-" + sub.subject, Revision: 1, FactoryID: domain.DefaultFactoryID},
				Subject:  sub.subject, Department: "dept-default", Enabled: true,
			})
			for _, a := range []string{"account.read", "usage.read", "billing.read", "export", "account.recharge"} {
				ids.Grants = append(ids.Grants, domain.RoleGrant{
					Metadata: domain.Metadata{ID: "g-" + sub.subject + "-" + a, Revision: 1, FactoryID: domain.DefaultFactoryID},
					Subject:  sub.subject, Department: "dept-default", Role: "tenant_finance", Action: a,
					Scope:  domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: sub.tenant},
					Fields: []string{}, Effect: "allow",
				})
			}
			return nil
		}); err != nil {
			t.Fatalf("seed %s: %v", sub.subject, err)
		}
	}
	if err := st.Mutate(func(s *store.State) error {
		m3 := &s.M3
		m3.Requests = append(m3.Requests,
			domain.Request{Metadata: domain.Metadata{ID: "req-gx", Revision: 1}, RequestID: "req-gx", TenantID: "t-gx", Status: "success"},
			domain.Request{Metadata: domain.Metadata{ID: "req-cmb", Revision: 1}, RequestID: "req-cmb", TenantID: "t-cmb", Status: "success"},
		)
		m3.Usages = append(m3.Usages,
			domain.Usage{Metadata: domain.Metadata{ID: "u-gx", Revision: 1}, UsageKey: "u-gx", RequestID: "req-gx", Source: "measured", RecordedAt: "2026-01-15T10:00:00Z"},
			domain.Usage{Metadata: domain.Metadata{ID: "u-cmb", Revision: 1}, UsageKey: "u-cmb", RequestID: "req-cmb", Source: "measured", RecordedAt: "2026-01-15T10:00:00Z"},
		)
		m3.Charges = append(m3.Charges,
			domain.Charge{Metadata: domain.Metadata{ID: "ch-gx", Revision: 1}, BusinessKey: "bk-gx", RequestID: "req-gx", Amount: "1", Currency: "CNY", Status: "posted"},
			domain.Charge{Metadata: domain.Metadata{ID: "ch-cmb", Revision: 1}, BusinessKey: "bk-cmb", RequestID: "req-cmb", Amount: "2", Currency: "CNY", Status: "posted"},
		)
		m3.Accounts = append(m3.Accounts,
			domain.Account{Metadata: domain.Metadata{ID: "a-gx", Revision: 1}, Channel: "open", TenantID: "t-gx", Balance: "10", Currency: "CNY", Status: "active"},
			domain.Account{Metadata: domain.Metadata{ID: "a-cmb", Revision: 1}, Channel: "open", TenantID: "t-cmb", Balance: "20", Currency: "CNY", Status: "active"},
			domain.Account{Metadata: domain.Metadata{ID: "a-int", Revision: 1}, Channel: "internal", Budget: "30", Currency: "CNY", Status: "active"},
		)
		m3.AccountLedgers = append(m3.AccountLedgers,
			domain.AccountLedgerEntry{Metadata: domain.Metadata{ID: "l-gx", Revision: 1}, BusinessKey: "lk-gx", AccountID: "a-gx", Channel: "open", Kind: "recharge", Amount: "10", TraceID: "tr-gx", Status: "posted"},
			domain.AccountLedgerEntry{Metadata: domain.Metadata{ID: "l-cmb", Revision: 1}, BusinessKey: "lk-cmb", AccountID: "a-cmb", Channel: "open", Kind: "recharge", Amount: "20", TraceID: "tr-cmb", Status: "posted"},
		)
		return nil
	}); err != nil {
		t.Fatalf("seed m3: %v", err)
	}
	mux := http.NewServeMux()
	New(st, svc, WithSubjectResolver(svc.SubjectFromRequest),
		WithClock(func() time.Time { return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC) }),
	).Register(mux)
	return &tenantAcctEnv{mgr: mgr, h: svc.Wrap(mux)}
}

func (e *tenantAcctEnv) token(t *testing.T, subject, tenant string) string {
	t.Helper()
	u := &domain.User{ID: subject, Username: subject, Role: domain.RoleDeveloper, TenantID: tenant}
	tok, _, err := e.mgr.Sign(u, time.Hour)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return tok
}

func (e *tenantAcctEnv) do(t *testing.T, method, path, subject, tenant, idem string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf strings.Builder
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, strings.NewReader(buf.String()))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+e.token(t, subject, tenant))
	if idem != "" {
		req.Header.Set("Idempotency-Key", idem)
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

func TestAccountsTenantScopeIsolation(t *testing.T) {
	env := newTenantAcctEnv(t)

	// Accounts list is tenant-filtered (no internal/untenanted or cross-tenant rows).
	rec := env.do(t, "GET", "/api/v2/accounts", "usr-gx-fin", "t-gx", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("gx accounts = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"a-gx"`) || strings.Contains(rec.Body.String(), `"a-cmb"`) || strings.Contains(rec.Body.String(), `"a-int"`) {
		t.Fatalf("gx accounts must only expose own tenant: %s", rec.Body.String())
	}
	// Cross-tenant tenantId query → 403.
	if rec = env.do(t, "GET", "/api/v2/accounts?tenantId=t-cmb", "usr-gx-fin", "t-gx", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant accounts query want 403, got %d", rec.Code)
	}

	// Ledger own → 200, cross-tenant → 403.
	if rec = env.do(t, "GET", "/api/v2/accounts/a-gx/ledger", "usr-gx-fin", "t-gx", "", nil); rec.Code != http.StatusOK {
		t.Fatalf("gx own ledger = %d %s", rec.Code, rec.Body.String())
	}
	if rec = env.do(t, "GET", "/api/v2/accounts/a-cmb/ledger", "usr-gx-fin", "t-gx", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("gx cross-tenant ledger want 403, got %d %s", rec.Code, rec.Body.String())
	}

	// Usage (via request→tenant) and explicit cross-tenant query.
	rec = env.do(t, "GET", "/api/v2/usage", "usr-gx-fin", "t-gx", "", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"u-gx"`) || strings.Contains(rec.Body.String(), `"u-cmb"`) {
		t.Fatalf("gx usage = %d %s", rec.Code, rec.Body.String())
	}
	if rec = env.do(t, "GET", "/api/v2/usage?tenantId=t-cmb", "usr-gx-fin", "t-gx", "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant usage query want 403, got %d", rec.Code)
	}

	// Charges tenant-filtered through request ownership.
	rec = env.do(t, "GET", "/api/v2/charges", "usr-cmb-fin", "t-cmb", "", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"ch-cmb"`) || strings.Contains(rec.Body.String(), `"ch-gx"`) {
		t.Fatalf("cmb charges = %d %s", rec.Code, rec.Body.String())
	}

	// Export tenant-filtered for usage and ledger.
	rec = env.do(t, "GET", "/api/v2/export?kind=usage", "usr-gx-fin", "t-gx", "", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"u-gx"`) || strings.Contains(rec.Body.String(), `"u-cmb"`) {
		t.Fatalf("gx usage export = %d %s", rec.Code, rec.Body.String())
	}
	rec = env.do(t, "GET", "/api/v2/export?kind=ledger", "usr-gx-fin", "t-gx", "", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"l-gx"`) || strings.Contains(rec.Body.String(), `"l-cmb"`) {
		t.Fatalf("gx ledger export = %d %s", rec.Code, rec.Body.String())
	}

	// Cross-tenant recharge rejected.
	rec = env.do(t, "POST", "/api/v2/accounts/a-cmb/recharge", "usr-gx-fin", "t-gx", "idem-cross",
		map[string]any{"amount": "5", "reason": "x"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant recharge want 403, got %d %s", rec.Code, rec.Body.String())
	}
	// Own recharge succeeds.
	rec = env.do(t, "POST", "/api/v2/accounts/a-gx/recharge", "usr-gx-fin", "t-gx", "idem-own",
		map[string]any{"amount": "5", "reason": "充值"})
	if rec.Code != http.StatusOK {
		t.Fatalf("own recharge = %d %s", rec.Code, rec.Body.String())
	}
}
