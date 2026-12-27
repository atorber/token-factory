package identity

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"token-factory/internal/domain"
)

func wrapTestHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/auth/me":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"user":{"sub":"x"},"demoAccounts":[{"username":"admin"}],"demoApiKeys":{"guosen":"sk-tf-demo-guosen-8f3a9b2c1d4e5f6a91c"}}`))
		case "/api/v1/auth/switch-demo":
			_, _ = w.Write([]byte(`{"token":"demo-token","user":{"sub":"admin"}}`))
		case "/v1/models":
			_, _ = w.Write([]byte(`{"object":"list"}`))
		case "/api/v1/production/requests":
			_, _ = w.Write([]byte(`{"items":[{"id":"r1"}]}`))
		case "/api/v1/stream":
			w.Header().Set("Content-Type", "text/event-stream")
			fl, _ := w.(http.Flusher)
			_, _ = fmt.Fprintf(w, "event: connected\ndata: {\"time\":\"x\"}\n\n")
			if fl != nil {
				fl.Flush()
			}
			_, _ = fmt.Fprintf(w, "data: {\"type\":\"request.created\",\"timestamp\":\"t\",\"payload\":{\"tenantId\":\"t-gx\",\"id\":\"r-gx\"}}\n\n")
			if fl != nil {
				fl.Flush()
			}
			_, _ = fmt.Fprintf(w, "data: {\"type\":\"request.created\",\"timestamp\":\"t\",\"payload\":{\"tenantId\":\"t-cmb\",\"id\":\"r-cmb\"}}\n\n")
			if fl != nil {
				fl.Flush()
			}
		default:
			http.NotFound(w, r)
		}
	})
}

func TestProductionDisablesDemoSwitchAndDemoKeys(t *testing.T) {
	const demoKey = "sk-tf-demo-guosen-8f3a9b2c1d4e5f6a91c"
	svc, db, mgr := newTestService(t, true, WithBootstrapAdmin(legacyAdminUser, "admin"), WithDemoKeys(demoKey))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := svc.SeedDemoIdentities(context.Background()); err != nil {
		t.Fatal(err)
	}
	_ = db
	wrapped := svc.Wrap(wrapTestHandler())

	// Demo identity switch is refused in production.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/v1/auth/switch-demo", strings.NewReader(`{"username":"admin"}`))
	req.Header.Set("Content-Type", "application/json")
	wrapped.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("switch-demo in production should be 403, got %d", rec.Code)
	}

	// /me no longer echoes demo API keys.
	adminTok := signToken(t, mgr, legacyAdminUser, "admin", domain.RolePlatformAdmin, "")
	rec = httptest.NewRecorder()
	req = httptest.NewRequest("GET", "/api/v1/auth/me", nil)
	req.Header.Set("Authorization", "Bearer "+adminTok)
	wrapped.ServeHTTP(rec, req)
	if strings.Contains(rec.Body.String(), "demoApiKeys") {
		t.Fatalf("production /me must strip demoApiKeys: %s", rec.Body.String())
	}

	// Demo API key is refused on the data plane.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest("GET", "/v1/models", nil)
	req.Header.Set("Authorization", "Bearer "+demoKey)
	wrapped.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("demo key in production should be 403, got %d", rec.Code)
	}

	// A non-demo key passes through to the inner handler.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest("GET", "/v1/models", nil)
	req.Header.Set("Authorization", "Bearer sk-tf-not-a-demo-key-00000000000000")
	wrapped.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("non-demo key should pass through, got %d", rec.Code)
	}
}

func TestNonProductionKeepsDemoSwitch(t *testing.T) {
	svc, _, _ := newTestService(t, false, WithBootstrapAdmin(legacyAdminUser, "admin"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	wrapped := svc.Wrap(wrapTestHandler())
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/v1/auth/switch-demo", strings.NewReader(`{"username":"admin"}`))
	wrapped.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("switch-demo should stay enabled in dev, got %d", rec.Code)
	}
}

func TestWrapLegacyRouteScopedDenial(t *testing.T) {
	svc, db, mgr := newTestService(t, false, WithBootstrapAdmin(legacyAdminUser, "admin"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	// An operator restricted to tenant t-gx for request.read.
	now := nowUTC()
	seedState(db, func(st domain.IdentityState) domain.IdentityState {
		st = deepCopyState(st)
		st.Members = append(st.Members, domain.Membership{
			Metadata: metadataOf("mem-ops-lim", 1, "system", now), Subject: "ops-limited", Department: defaultDeptID, Enabled: true,
		})
		st.Grants = append(st.Grants, domain.RoleGrant{
			Metadata: metadataOf("g-ops-lim-request", 1, "system", now), Subject: "ops-limited", Department: defaultDeptID,
			Role: "ops", Action: "request.read", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"},
			Fields: []string{"id"}, Effect: "allow",
		})
		return st
	}(domain.IdentityState{}))
	wrapped := svc.Wrap(wrapTestHandler())
	tok := signToken(t, mgr, "ops-limited", "ops-limited", domain.RoleOpsOperator, "t-gx")

	mk := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		wrapped.ServeHTTP(rec, req)
		return rec
	}

	if rec := mk("/api/v1/production/requests?tenantId=t-gx"); rec.Code != http.StatusOK {
		t.Fatalf("own-tenant should pass: %d %s", rec.Code, rec.Body.String())
	}
	if rec := mk("/api/v1/production/requests?tenantId=t-cmb"); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant should be 403: %d", rec.Code)
	}
}

func TestWrapSSEFilterAndRevocation(t *testing.T) {
	svc, db, mgr := newTestService(t, false)
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := svc.SeedDemoIdentities(context.Background()); err != nil {
		t.Fatal(err)
	}
	wrapped := svc.Wrap(wrapTestHandler())
	guosenTok := signToken(t, mgr, legacyGuosen, "guosen", domain.RoleEnterpriseAdmin, "t-gx")

	rec := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/api/v1/stream", nil)
	req.Header.Set("Authorization", "Bearer "+guosenTok)
	wrapped.ServeHTTP(rec, req)

	body := rec.Body.String()
	if !strings.Contains(body, "t-gx") {
		t.Fatalf("own-tenant frame should reach subscriber: %s", body)
	}
	if strings.Contains(body, "r-cmb") {
		t.Fatalf("cross-tenant frame must be dropped: %s", body)
	}

	// Revoke guosen's stream grants -> subsequent connections denied.
	db.mu.Lock()
	for i := range db.state.Grants {
		if db.state.Grants[i].Subject == legacyGuosen && db.state.Grants[i].Action == "stream" {
			db.state.Grants[i].Revoked = true
		}
	}
	db.mu.Unlock()

	rec = httptest.NewRecorder()
	req = httptest.NewRequest("GET", "/api/v1/stream", nil)
	req.Header.Set("Authorization", "Bearer "+guosenTok)
	wrapped.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("revoked stream should be 403: %d", rec.Code)
	}
}