package quality

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/routing/dstore"
)

type fakeAuthorizer struct{ deny map[string]bool }

func (f fakeAuthorizer) Authorize(_ context.Context, _, action string, _ domain.Scope, _ []string) error {
	if f.deny[action] {
		return errors.New("denied")
	}
	return nil
}

const testSecret = "deligibility-test-secret-000000000000000000000"

func newEligibilityHTTP(t *testing.T) (*Service, *http.ServeMux, *dstore.Collection[SupplyEligibility], string) {
	t.Helper()
	mgr := auth.NewManager(testSecret)
	col := dstore.NewCollection[SupplyEligibility](nil)
	svc := New(nil, fakeAuthorizer{}, WithAuthManager(mgr), WithEligibilityStore(col),
		WithNow(func() string { return "2026-01-02T03:04:05Z" }))
	mux := http.NewServeMux()
	svc.RegisterEligibility(mux)
	tok, _, err := mgr.Sign(&domain.User{ID: "usr-d", Username: "usr-d"}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return svc, mux, col, tok
}

func eReq(t *testing.T, h http.Handler, method, path, body, token string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func eDecode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
	return v
}

func TestEligibilityDisableRecheckPromote(t *testing.T) {
	_, mux, col, tok := newEligibilityHTTP(t)

	// disable (upsert) → ineligible at version 1
	rec := eReq(t, mux, http.MethodPost, "/api/v2/supply-eligibility/sup-a/disable",
		`{"reason":"node fault","fingerprint":{"modelDigest":"m1","engineDigest":"e1"}}`, tok,
		map[string]string{"Idempotency-Key": "k-dis"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("disable = %d (%s)", rec.Code, rec.Body.String())
	}
	d := eDecode[SupplyEligibility](t, rec)
	if d.Eligible || d.SupplyVersion != "1" || d.Revision != 1 {
		t.Fatalf("disable result eligible=%v version=%q rev=%d", d.Eligible, d.SupplyVersion, d.Revision)
	}

	// recheck healthy → eligible at version 2
	rec = eReq(t, mux, http.MethodPost, "/api/v2/supply-eligibility/sup-a/recheck",
		`{"healthy":true,"reason":"recovered"}`, tok, map[string]string{"Idempotency-Key": "k-re", "If-Match": `"1"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("recheck = %d (%s)", rec.Code, rec.Body.String())
	}
	r := eDecode[SupplyEligibility](t, rec)
	if !r.Eligible || r.SupplyVersion != "2" || r.Revision != 2 {
		t.Fatalf("recheck eligible=%v version=%q rev=%d", r.Eligible, r.SupplyVersion, r.Revision)
	}

	// promote → version 3, eligible unchanged
	rec = eReq(t, mux, http.MethodPost, "/api/v2/supply-eligibility/sup-a/promote", `{}`, tok,
		map[string]string{"Idempotency-Key": "k-pro", "If-Match": `"2"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("promote = %d (%s)", rec.Code, rec.Body.String())
	}
	p := eDecode[SupplyEligibility](t, rec)
	if !p.Eligible || p.SupplyVersion != "3" || p.Revision != 3 {
		t.Fatalf("promote eligible=%v version=%q rev=%d", p.Eligible, p.SupplyVersion, p.Revision)
	}

	// three SupplyChanged events committed
	events := col.Events()
	if len(events) != 3 {
		t.Fatalf("events = %d, want 3", len(events))
	}
	for i, e := range events {
		if e.Type != "SupplyChanged" || e.AggregateID != "sup-a" {
			t.Fatalf("event[%d] = %+v", i, e)
		}
	}

	// get current snapshot
	rec = eReq(t, mux, http.MethodGet, "/api/v2/supply-eligibility/sup-a", "{}", tok, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("get = %d", rec.Code)
	}
	got := eDecode[SupplyEligibility](t, rec)
	if got.SupplyVersion != "3" {
		t.Fatalf("current version = %q", got.SupplyVersion)
	}
}

func TestEligibilityIfMatchAndScopeDenied(t *testing.T) {
	_, mux, _, tok := newEligibilityHTTP(t)
	eReq(t, mux, http.MethodPost, "/api/v2/supply-eligibility/sup-a/disable", `{"reason":"fault"}`, tok,
		map[string]string{"Idempotency-Key": "k1"})

	// wrong If-Match → 409 REVISION_CONFLICT
	rec := eReq(t, mux, http.MethodPost, "/api/v2/supply-eligibility/sup-a/recheck",
		`{"healthy":true,"reason":"r"}`, tok, map[string]string{"Idempotency-Key": "k2", "If-Match": `"99"`})
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "REVISION_CONFLICT") {
		t.Fatalf("if-match = %d (%s)", rec.Code, rec.Body.String())
	}

	// deny → 403 SCOPE_DENIED
	mgr := auth.NewManager(testSecret)
	deny := New(nil, fakeAuthorizer{deny: map[string]bool{ActionEligibilityManage: true}},
		WithAuthManager(mgr), WithNow(func() string { return "2026-01-02T03:04:05Z" }))
	mux2 := http.NewServeMux()
	deny.RegisterEligibility(mux2)
	rec = eReq(t, mux2, http.MethodPost, "/api/v2/supply-eligibility/sup-a/recheck",
		`{"healthy":true,"reason":"r"}`, tok, map[string]string{"Idempotency-Key": "k3", "If-Match": `"1"`})
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "SCOPE_DENIED") {
		t.Fatalf("scope denied = %d (%s)", rec.Code, rec.Body.String())
	}
}
