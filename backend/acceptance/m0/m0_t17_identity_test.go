//go:build m0

package m0

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/gateway"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/worker"
)

// TestT17 covers M0 access/isolation: cross-factory/department/tenant/project/field
// enforcement over request detail, export, SSE, batch download, plus deny-priority,
// subscription revocation and secret/body-free logs.
//
// The baseline already satisfies the tenant-scope and key-revocation slices;
// factory/department/field granularity, deny-priority, SSE review and batch-download
// ownership are pending track A. Those sub-tests are skipped with a contract pointer.
func TestT17(t *testing.T) {
	t.Run("routes_with_mount_point", func(t *testing.T) {
		st := newStore(t, t.TempDir())
		authMgr := auth.NewManager("qa-m0-secret")
		broker := sse.NewBroker()
		comp := compute.NewMockProvider(st)
		meter := metering.NewEngine(st)
		gw := gateway.New(st, meter, broker)
		wk := worker.New(st, comp, broker, t.TempDir())
		srv := api.NewServer(st, authMgr, comp, meter, gw, wk, broker, "")

		// Frozen mount point: RegisterRoutes receives the mux before the wrapper.
		h := srv.RoutesWith(platform.RegisterRoutes(func(mux *http.ServeMux) {
			mux.HandleFunc("GET /qa/m0-ping", func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"ok":true}`))
			})
		}))
		if rec := doJSON(t, h, http.MethodGet, "/qa/m0-ping", "", nil); rec.Code != http.StatusOK {
			t.Fatalf("RoutesWith module not mounted, got %d", rec.Code)
		}
		if rec := doJSON(t, h, http.MethodGet, "/healthz", "", nil); rec.Code != http.StatusOK {
			t.Fatalf("legacy healthz must survive RoutesWith, got %d", rec.Code)
		}
	})

	t.Run("legacy_cross_tenant_enterprise_isolation", func(t *testing.T) {
		h := newTestServer(t, t.TempDir())
		gx := login(t, h, "guosen", "guosen123")
		cmb := login(t, h, "cmb", "cmb123")

		for _, probe := range []struct{ path, tok string }{
			{"/api/v1/enterprise/orders", cmb},
			{"/api/v1/enterprise/billing", cmb},
			{"/api/v1/enterprise/keys", cmb},
		} {
			rec := doJSON(t, h, http.MethodGet, probe.path, probe.tok, nil)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s expected 200, got %d", probe.path, rec.Code)
			}
			if strings.Contains(rec.Body.String(), `"tenantId":"t-gx"`) {
				t.Errorf("%s leaked guosen data to cmb: %s", probe.path, truncate(rec.Body.String()))
			}
		}
		if rec := doJSON(t, h, http.MethodGet, "/api/v1/enterprise/billing", gx, nil); strings.Contains(rec.Body.String(), `"tenantId":"t-cmb"`) {
			t.Errorf("guosen billing leaked cmb data")
		}
	})

	t.Run("ops_route_rejects_enterprise_role", func(t *testing.T) {
		h := newTestServer(t, t.TempDir())
		ent := login(t, h, "guosen", "guosen123")
		for _, path := range []string{
			"/api/v1/production/requests",
			"/api/v1/ops/tenants",
			"/api/v1/ops/audit",
			"/api/v1/compute/overview",
		} {
			if rec := doJSON(t, h, http.MethodGet, path, ent, nil); rec.Code != http.StatusForbidden {
				t.Errorf("%s expected 403 for enterprise role, got %d", path, rec.Code)
			}
		}
	})

	t.Run("key_revocation_takes_effect_immediately", func(t *testing.T) {
		h := newTestServer(t, t.TempDir())
		ent := login(t, h, "guosen", "guosen123")
		rec := doJSON(t, h, http.MethodPost, "/api/v1/enterprise/keys", ent, map[string]any{
			"name": "M0 撤销即时生效", "project": "智能投研",
			"allowedProductIds": []string{"sku-general"}, "rpm": 10, "tpm": 100000,
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("create key failed: %d %s", rec.Code, rec.Body.String())
		}
		var out struct {
			PlainText string `json:"plainText"`
			Key       struct {
				ID string `json:"id"`
			} `json:"key"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if out.PlainText == "" {
			t.Fatal("plainText returned only once on creation")
		}

		if got := doJSON(t, h, http.MethodGet, "/v1/models", out.PlainText, nil); got.Code != http.StatusOK {
			t.Fatalf("/v1/models before revocation should be 200, got %d", got.Code)
		}
		if got := doJSON(t, h, http.MethodPost, "/api/v1/enterprise/keys/"+out.Key.ID+"/toggle", ent, nil); got.Code != http.StatusOK {
			t.Fatalf("toggle off failed: %d", got.Code)
		}
		if got := doJSON(t, h, http.MethodGet, "/v1/models", out.PlainText, nil); got.Code != http.StatusUnauthorized {
			t.Errorf("/v1/models after revocation should be 401 immediately, got %d", got.Code)
		}
	})

	t.Run("audit_traceid_and_no_secret_in_logs", func(t *testing.T) {
		h := newTestServer(t, t.TempDir())
		ops := login(t, h, "admin", "admin123")
		rec := doJSON(t, h, http.MethodPost, "/api/v1/catalog/pricing/adjust", ops, map[string]any{
			"productId": "sku-general", "inPrice": 1.2, "outPrice": 3.6,
			"cachedPrice": 0.3, "effectiveFrom": "2026-12-27", "reason": "M0 审计回归",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("price adjust failed: %d %s", rec.Code, rec.Body.String())
		}
		aud := doJSON(t, h, http.MethodGet, "/api/v1/ops/audit", ops, nil)
		var body struct {
			Logs []struct {
				TraceID string `json:"traceId"`
			} `json:"logs"`
		}
		_ = json.Unmarshal(aud.Body.Bytes(), &body)
		for _, l := range body.Logs {
			if l.TraceID == "" {
				t.Error("audit entry missing traceId")
			}
		}
		s := aud.Body.String()
		if strings.Contains(s, "demo-secret-key") || strings.Contains(s, "admin123") || strings.Contains(s, "guosen123") {
			t.Errorf("audit response must not contain plaintext secrets: %s", truncate(s))
		}
	})

	t.Run("no_prompt_in_request_or_audit_logs", func(t *testing.T) {
		h := newTestServer(t, t.TempDir())
		ops := login(t, h, "admin", "admin123")
		unique := "M0-QUA-唯一提示词-7f3a9b2c"
		rec := doJSON(t, h, http.MethodPost, "/v1/chat/completions", store.DemoGuosenAPIKey, map[string]any{
			"model": "tf-general", "stream": false,
			"messages": []map[string]string{{"role": "user", "content": unique}},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("chat completion failed: %d", rec.Code)
		}
		for _, path := range []string{"/api/v1/production/requests", "/api/v1/ops/audit"} {
			r := doJSON(t, h, http.MethodGet, path, ops, nil)
			if strings.Contains(r.Body.String(), unique) {
				t.Errorf("%s must not persist prompt/body text", path)
			}
		}
	})

	t.Run("factory_scope_isolation", pendingSkip("pending A: identity.New / cross-factory scope not implemented"))
	t.Run("department_scope_isolation", pendingSkip("pending A: departments/members not implemented"))
	t.Run("deny_priority", pendingSkip("pending A: effect=deny precedence in Authorize not implemented"))
	t.Run("sse_authz_and_revocation", pendingSkip("pending A: /api/v1/stream auth + per-event review not implemented"))
	t.Run("batch_download_ownership", pendingSkip("pending A: batch download ownership filter (legacy only requireAuth)"))
	t.Run("production_demo_off", pendingSkip("pending A/B integration: production disables demo switch/keys"))
	t.Run("role_revocation_immediate", pendingSkip("pending A: role-grant revoke + existing subscription invalidation"))
}

func truncate(s string) string {
	if len(s) > 300 {
		return s[:300] + "…"
	}
	return s
}
