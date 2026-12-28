package accounts

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

func acctHTTP(t *testing.T, allow map[string]bool) (*Service, *store.Store, http.Handler) {
	t.Helper()
	st, err := store.Open(joinTemp(t), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := New(st, &fakeAuthz{allow: allow},
		WithSubjectResolver(func(r *http.Request) (string, bool) {
			s := r.Header.Get("X-Subject")
			return s, s != ""
		}),
		WithClock(func() time.Time { return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC) }),
	)
	mux := http.NewServeMux()
	svc.Register(mux)
	return svc, st, mux
}

func acctDo(h http.Handler, method, path, subject, idem string, body any) *httptest.ResponseRecorder {
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	if subject != "" {
		req.Header.Set("X-Subject", subject)
	}
	if idem != "" {
		req.Header.Set("Idempotency-Key", idem)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestCreateAndRecharge(t *testing.T) {
	_, st, h := acctHTTP(t, map[string]bool{"fin1/account.manage": true, "fin1/account.recharge": true})
	rec := acctDo(h, "POST", "/api/v2/accounts", "fin1", "idem-1", map[string]any{"channel": "open", "tenantId": "t-1", "reason": "open"})
	if rec.Code != 200 {
		t.Fatalf("create = %d (%s)", rec.Code, rec.Body.String())
	}
	var acc domain.Account
	_ = json.Unmarshal(rec.Body.Bytes(), &acc)
	if acc.Status != "active" || acc.Channel != "open" {
		t.Fatalf("account = %+v", acc)
	}

	rec = acctDo(h, "POST", "/api/v2/accounts/"+acc.ID+"/recharge", "fin1", "idem-2", map[string]any{"amount": "100", "reason": "topup"})
	if rec.Code != 200 {
		t.Fatalf("recharge = %d (%s)", rec.Code, rec.Body.String())
	}
	var after domain.Account
	_ = json.Unmarshal(rec.Body.Bytes(), &after)
	if after.Balance != "100" || after.Available != "100" {
		t.Fatalf("after recharge: %+v", after)
	}
	types := pendingEventTypes(st)
	if !has(types, "AccountRecharged") {
		t.Fatalf("AccountRecharged missing: %v", types)
	}
}

func TestLedgerForbidden(t *testing.T) {
	_, _, h := acctHTTP(t, map[string]bool{})
	rec := acctDo(h, "GET", "/api/v2/accounts/a1/ledger", "nobody", "", nil)
	if rec.Code != 403 {
		t.Fatalf("ledger without account.read = %d, want 403", rec.Code)
	}
}

func TestExportNoSensitive(t *testing.T) {
	_, st, h := acctHTTP(t, map[string]bool{"fin1/export": true})
	st.Mutate(func(s *store.State) error {
		s.M3.Usages = append(s.M3.Usages, domain.Usage{Metadata: domain.Metadata{ID: "u1"}, UsageKey: "k1", RequestID: "req-1", InputTokens: 5, OutputTokens: 7, Source: "measured"})
		return nil
	})
	rec := acctDo(h, "GET", "/api/v2/export?kind=usage", "fin1", "", nil)
	if rec.Code != 200 {
		t.Fatalf("export = %d", rec.Code)
	}
	body := rec.Body.String()
	if strings.Contains(body, "\"key\"") || strings.Contains(body, "prompt") || strings.Contains(body, "content") {
		t.Fatalf("export leaked sensitive key: %s", body)
	}
	if !strings.Contains(body, "usageKey") {
		t.Fatalf("export missing usageKey: %s", body)
	}
}

func TestReconcileInternalNetted(t *testing.T) {
	_, st, h := acctHTTP(t, map[string]bool{"fin1/billing.read": true})
	st.Mutate(func(s *store.State) error {
		s.M3.Accounts = append(s.M3.Accounts, domain.Account{Metadata: domain.Metadata{ID: "c1"}, Channel: "internal", Budget: "100", Available: "100", Status: "active"})
		s.M3.AccountLedgers = append(s.M3.AccountLedgers, domain.AccountLedgerEntry{
			Metadata: domain.Metadata{ID: "le1"}, BusinessKey: "debit:chg-1", AccountID: "c1", Channel: "internal",
			Kind: "debit", Amount: "-10", ChargeID: "chg-1", TraceID: "t1", Status: "posted",
		})
		return nil
	})
	rec := acctDo(h, "GET", "/api/v2/reconciliations?channel=internal", "fin1", "", nil)
	if rec.Code != 200 {
		t.Fatalf("reconciliations = %d (%s)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "internal-revenue-netted") {
		t.Fatalf("internal net data missing: %s", rec.Body.String())
	}
}

func pendingEventTypes(st *store.Store) []string {
	evs, _ := st.Pending(100)
	var types []string
	for _, e := range evs {
		types = append(types, e.Event.Type)
	}
	return types
}

func has(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}
