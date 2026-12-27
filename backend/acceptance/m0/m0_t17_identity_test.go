//go:build m0

package m0

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// TestT17 verifies M0 access/isolation end-to-end against the real integration
// stack (store.Open -> identity.New -> svc.Wrap(srv.RoutesWith(svc.Register))):
// factory/department/tenant/project/field enforcement over request queries,
// exports, SSE and batch download; multi-role no-scope-splice; deny priority;
// revocation behavior; production demo disabled; no body/key plaintext in logs.
func TestT17(t *testing.T) {
	t.Run("routes_with_mount_point", func(t *testing.T) {
		s := newM0Stack(t, false)
		if rec := doJSON(t, s.h, http.MethodGet, "/healthz", "", nil); rec.Code != http.StatusOK {
			t.Fatalf("legacy healthz must survive Wrap/RoutesWith, got %d", rec.Code)
		}
		if rec := doJSON(t, s.h, http.MethodGet, "/api/v2/me", s.adminToken(t), nil); rec.Code != http.StatusOK {
			t.Fatalf("/api/v2/me mounted via Register should be 200, got %d", rec.Code)
		}
	})

	t.Run("legacy_cross_tenant_enterprise_isolation", func(t *testing.T) {
		s := newM0Stack(t, false)
		gx := s.guosenToken(t)
		cmb := s.cmbToken(t)
		for _, path := range []string{"/api/v1/enterprise/orders", "/api/v1/enterprise/billing", "/api/v1/enterprise/keys"} {
			rec := doJSON(t, s.h, http.MethodGet, path, cmb, nil)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s cmb expected 200, got %d %s", path, rec.Code, rec.Body.String())
			}
			if strings.Contains(rec.Body.String(), `"tenantId":"t-gx"`) {
				t.Errorf("%s leaked guosen data to cmb", path)
			}
		}
		if rec := doJSON(t, s.h, http.MethodGet, "/api/v1/enterprise/billing", gx, nil); strings.Contains(rec.Body.String(), `"tenantId":"t-cmb"`) {
			t.Errorf("guosen billing leaked cmb data")
		}
	})

	t.Run("request_read_scope_isolation", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		dept := s.createDepartment(t, admin, "QA 请求读取部")
		s.createMember(t, admin, "qa-op-gx", dept, true)
		s.createGrant(t, admin, grantSpec{Subject: "qa-op-gx", Department: dept, Role: "ops", Action: "request.read",
			Scope: domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, Fields: requestReadFields, Reason: "限定 t-gx"})
		tok := s.token(t, "qa-op-gx", domain.RoleOpsOperator, "t-gx")

		if rec := doJSON(t, s.h, http.MethodGet, "/api/v1/production/requests?tenantId=t-gx", tok, nil); rec.Code != http.StatusOK {
			t.Fatalf("own-tenant request read should pass, got %d %s", rec.Code, rec.Body.String())
		}
		if rec := doJSON(t, s.h, http.MethodGet, "/api/v1/production/requests?tenantId=t-cmb", tok, nil); rec.Code != http.StatusForbidden {
			t.Fatalf("cross-tenant request read should be 403, got %d", rec.Code)
		}
		// cross-factory scope is rejected by the authorizer
		if err := s.svc.Authorize(context.Background(), "qa-op-gx", "request.read",
			domain.Scope{FactoryID: "other-factory", TenantID: "t-gx"}, nil); err == nil {
			t.Error("cross-factory scope must be forbidden")
		}
	})

	t.Run("ops_route_rejects_enterprise_role", func(t *testing.T) {
		s := newM0Stack(t, false)
		ent := s.guosenToken(t)
		for _, path := range []string{"/api/v1/production/requests", "/api/v1/ops/tenants", "/api/v1/ops/audit", "/api/v1/compute/overview"} {
			if rec := doJSON(t, s.h, http.MethodGet, path, ent, nil); rec.Code != http.StatusForbidden {
				t.Errorf("%s expected 403 for enterprise role, got %d", path, rec.Code)
			}
		}
	})

	t.Run("key_revocation_takes_effect_immediately", func(t *testing.T) {
		s := newM0Stack(t, false)
		ent := s.guosenToken(t)
		rec := doJSON(t, s.h, http.MethodPost, "/api/v1/enterprise/keys", ent, map[string]any{
			"name": "QA 撤销即时生效", "project": "智能投研", "allowedProductIds": []string{"sku-general"}, "rpm": 10, "tpm": 100000,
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
			t.Fatal("plainText must be returned once on creation")
		}
		if got := doJSON(t, s.h, http.MethodGet, "/v1/models", out.PlainText, nil); got.Code != http.StatusOK {
			t.Fatalf("/v1/models before revocation: %d", got.Code)
		}
		if got := doJSON(t, s.h, http.MethodPost, "/api/v1/enterprise/keys/"+out.Key.ID+"/toggle", ent, nil); got.Code != http.StatusOK {
			t.Fatalf("toggle off: %d", got.Code)
		}
		if got := doJSON(t, s.h, http.MethodGet, "/v1/models", out.PlainText, nil); got.Code != http.StatusUnauthorized {
			t.Errorf("/v1/models after revocation should be 401 immediately, got %d", got.Code)
		}
	})

	t.Run("audit_traceid_and_no_secret_in_logs", func(t *testing.T) {
		s := newM0Stack(t, false)
		ops := s.adminToken(t)
		rec := doJSON(t, s.h, http.MethodPost, "/api/v1/catalog/pricing/adjust", ops, map[string]any{
			"productId": "sku-general", "inPrice": 1.2, "outPrice": 3.6, "cachedPrice": 0.3,
			"effectiveFrom": "2026-12-27", "reason": "M0 审计回归",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("price adjust: %d %s", rec.Code, rec.Body.String())
		}
		aud := doJSON(t, s.h, http.MethodGet, "/api/v1/ops/audit", ops, nil)
		if aud.Code != http.StatusOK {
			t.Fatalf("audit list: %d", aud.Code)
		}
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
		for _, bad := range []string{"demo-secret-key", "admin123", "guosen123"} {
			if strings.Contains(aud.Body.String(), bad) {
				t.Errorf("audit response leaked %q", bad)
			}
		}
	})

	t.Run("no_prompt_or_key_in_logs_and_store", func(t *testing.T) {
		s := newM0Stack(t, false)
		ops := s.adminToken(t)
		unique := "M0-QUA-唯一提示词-7f3a9b2c"
		rec := doJSON(t, s.h, http.MethodPost, "/v1/chat/completions", store.DemoGuosenAPIKey, map[string]any{
			"model": "tf-general", "stream": false,
			"messages": []map[string]string{{"role": "user", "content": unique}},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("chat completion: %d %s", rec.Code, rec.Body.String())
		}
		for _, path := range []string{"/api/v1/production/requests", "/api/v1/ops/audit"} {
			r := doJSON(t, s.h, http.MethodGet, path, ops, nil)
			if strings.Contains(r.Body.String(), unique) {
				t.Errorf("%s must not persist prompt/body text", path)
			}
		}
		if fileContains(t, s.journalPath(), unique) || fileContains(t, s.snapshotPath(), unique) {
			t.Error("prompt body leaked into journal/snapshot")
		}
		for _, p := range []string{s.journalPath(), s.snapshotPath()} {
			for _, bad := range []string{store.DemoGuosenAPIKey, store.DemoCMBAPIKey, "demo-secret-key"} {
				if fileContains(t, p, bad) {
					t.Errorf("%s leaked %q", p, bad)
				}
			}
		}
	})

	t.Run("key_plaintext_only_once_and_absent_from_store", func(t *testing.T) {
		s := newM0Stack(t, false)
		gx := s.guosenToken(t)
		rec := doJSON(t, s.h, http.MethodPost, "/api/v1/enterprise/keys", gx, map[string]any{
			"name": "QA 一次性明文", "project": "智能投研", "allowedProductIds": []string{"sku-general"}, "rpm": 10, "tpm": 100000,
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("create key: %d %s", rec.Code, rec.Body.String())
		}
		plain := decodeMap(t, rec)["plainText"].(string)
		if plain == "" {
			t.Fatal("create response must include plainText")
		}
		// Subsequent list must not echo plaintext.
		if list := doJSON(t, s.h, http.MethodGet, "/api/v1/enterprise/keys", gx, nil); strings.Contains(list.Body.String(), plain) {
			t.Error("key list echoed plaintext")
		}
		if aud := doJSON(t, s.h, http.MethodGet, "/api/v1/ops/audit", s.adminToken(t), nil); strings.Contains(aud.Body.String(), plain) {
			t.Error("audit echoed plaintext key")
		}
		for _, p := range []string{s.journalPath(), s.snapshotPath()} {
			if fileContains(t, p, plain) {
				t.Errorf("%s leaked plaintext key", p)
			}
		}
	})

	t.Run("factory_scope_isolation", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		// A grant scoped to a non-default factory must be rejected at creation.
		rec := doJSONH(t, s.h, http.MethodPost, "/api/v2/role-grants", admin, map[string]any{
			"subject": "qa-bad-factory", "department": "dept-default", "role": "developer",
			"action": "request.read", "effect": "allow", "fields": []string{},
			"scope": domain.Scope{FactoryID: "other-factory", TenantID: "t-gx"}, "reason": "非法工厂",
		}, map[string]string{"Idempotency-Key": s.nextIdem("badfactory")})
		if rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("non-default factory scope should be 422, got %d %s", rec.Code, rec.Body.String())
		}
		// Authorizer matches factoryId exactly.
		if err := s.svc.Authorize(context.Background(), "usr-ent-gx", "request.read",
			domain.Scope{FactoryID: "other-factory", TenantID: "t-gx"}, nil); err == nil {
			t.Error("cross-factory authorization must fail")
		}
		if err := s.svc.Authorize(context.Background(), "usr-ent-gx", "request.read",
			domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, nil); err != nil {
			t.Errorf("same-tenant default-factory authorization should pass: %v", err)
		}
		// Cross-tenant within default factory is denied.
		if err := s.svc.Authorize(context.Background(), "usr-ent-gx", "request.read",
			domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-cmb"}, nil); err == nil {
			t.Error("cross-tenant authorization must fail")
		}
	})

	t.Run("department_scope_isolation", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		dept := s.createDepartment(t, admin, "QA 部门隔离部")
		memID, memRev := s.createMember(t, admin, "qa-dept-user", dept, true)
		s.createGrant(t, admin, grantSpec{Subject: "qa-dept-user", Department: dept, Role: "developer",
			Action: "request.read", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"},
			Fields: []string{"id"}, Reason: "部门授权"})

		scope := domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}
		if err := s.svc.Authorize(context.Background(), "qa-dept-user", "request.read", scope, nil); err != nil {
			t.Fatalf("enabled member in grant department should be authorized: %v", err)
		}
		// Disabling the membership immediately invalidates the grant.
		patch := doJSONH(t, s.h, http.MethodPatch, "/api/v2/members/"+memID, admin,
			map[string]any{"enabled": false, "reason": "离组"},
			map[string]string{"Idempotency-Key": s.nextIdem("patchmem"), "If-Match": fmt.Sprintf("\"%d\"", memRev)})
		if patch.Code != http.StatusOK {
			t.Fatalf("disable member: %d %s", patch.Code, patch.Body.String())
		}
		if err := s.svc.Authorize(context.Background(), "qa-dept-user", "request.read", scope, nil); err == nil {
			t.Error("disabled membership must revoke grant effect immediately")
		}
		// Grant in a department the subject is not a member of is not effective.
		s.createMember(t, admin, "qa-other-user", "dept-default", true)
		s.createGrant(t, admin, grantSpec{Subject: "qa-other-user", Department: dept, Role: "developer",
			Action: "request.read", Scope: scope, Fields: []string{"id"}, Reason: "异部门"})
		if err := s.svc.Authorize(context.Background(), "qa-other-user", "request.read", scope, nil); err == nil {
			t.Error("grant in non-member department must not authorize")
		}
	})

	t.Run("deny_priority_and_no_scope_splice", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		s.createMember(t, admin, "qa-deny-user", "dept-default", true)
		scope := domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}
		s.createGrant(t, admin, grantSpec{Subject: "qa-deny-user", Department: "dept-default", Role: "developer",
			Action: "request.read", Scope: scope, Fields: []string{"id", "status"}, Effect: "allow", Reason: "allow"})
		s.createGrant(t, admin, grantSpec{Subject: "qa-deny-user", Department: "dept-default", Role: "developer",
			Action: "request.read", Scope: scope, Fields: []string{"status"}, Effect: "deny", Reason: "deny field"})

		if err := s.svc.Authorize(context.Background(), "qa-deny-user", "request.read", scope, []string{"id"}); err != nil {
			t.Errorf("id field should remain allowed: %v", err)
		}
		if err := s.svc.Authorize(context.Background(), "qa-deny-user", "request.read", scope, []string{"status"}); err == nil {
			t.Error("denied field must be forbidden")
		}
		fields, whole, ok := s.svc.AllowedFields("qa-deny-user", "request.read", scope)
		if !ok || whole || len(fields) != 1 || fields[0] != "id" {
			t.Errorf("AllowedFields after deny = %v whole=%v ok=%v, want [id]", fields, whole, ok)
		}
		// Whole-action deny (empty fields) overrides allow.
		s.createGrant(t, admin, grantSpec{Subject: "qa-deny-user", Department: "dept-default", Role: "developer",
			Action: "request.read", Scope: scope, Fields: []string{}, Effect: "deny", Reason: "deny whole"})
		if err := s.svc.Authorize(context.Background(), "qa-deny-user", "request.read", scope, []string{"id"}); err == nil {
			t.Error("whole-action deny must forbid")
		}

		// Multi-role grants do not splice scopes/fields across different scopes.
		s.createMember(t, admin, "qa-multi-user", "dept-default", true)
		scopeGX := domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}
		scopeCmbP1 := domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-cmb", ProjectID: "p1"}
		s.createGrant(t, admin, grantSpec{Subject: "qa-multi-user", Department: "dept-default", Role: "developer",
			Action: "request.read", Scope: scopeGX, Fields: []string{"id"}, Reason: "scope1"})
		s.createGrant(t, admin, grantSpec{Subject: "qa-multi-user", Department: "dept-default", Role: "developer",
			Action: "request.read", Scope: scopeCmbP1, Fields: []string{"status"}, Reason: "scope2"})
		want := domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx", ProjectID: "p1"}
		if err := s.svc.Authorize(context.Background(), "qa-multi-user", "request.read", want, []string{"id"}); err != nil {
			t.Errorf("id from matching-scope grant should be allowed: %v", err)
		}
		if err := s.svc.Authorize(context.Background(), "qa-multi-user", "request.read", want, []string{"status"}); err == nil {
			t.Error("fields from a different-scope grant must not be spliced in")
		}
	})

	t.Run("field_whitelist_enforcement", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		s.createMember(t, admin, "qa-fields-user", "dept-default", true)
		scope := domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}
		s.createGrant(t, admin, grantSpec{Subject: "qa-fields-user", Department: "dept-default", Role: "developer",
			Action: "request.read", Scope: scope, Fields: []string{"id", "status"}, Reason: "字段白名单"})
		if err := s.svc.Authorize(context.Background(), "qa-fields-user", "request.read", scope, []string{"billedAmount"}); err == nil {
			t.Error("out-of-whitelist field must be forbidden")
		}
		fields, whole, ok := s.svc.AllowedFields("qa-fields-user", "request.read", scope)
		if !ok || whole || len(fields) != 2 {
			t.Errorf("AllowedFields = %v whole=%v ok=%v", fields, whole, ok)
		}
	})

	t.Run("sse_authz_and_revocation", func(t *testing.T) {
		s := newM0Stack(t, false)
		frames := func(w http.ResponseWriter) {
			fl, _ := w.(http.Flusher)
			_, _ = fmt.Fprint(w, "event: connected\ndata: {\"time\":\"x\"}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"request.created\",\"timestamp\":\"t\",\"payload\":{\"tenantId\":\"t-gx\",\"id\":\"own-frame\"}}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"request.created\",\"timestamp\":\"t\",\"payload\":{\"tenantId\":\"t-cmb\",\"id\":\"cross-frame\"}}\n\n")
			if fl != nil {
				fl.Flush()
			}
		}
		wrapped := s.svc.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { frames(w) }))

		// Unauthenticated stream -> 401.
		if rec := doJSON(t, wrapped, http.MethodGet, "/api/v1/stream", "", nil); rec.Code != http.StatusUnauthorized {
			t.Fatalf("unauthenticated SSE should be 401, got %d", rec.Code)
		}
		// Authenticated but without stream grant -> 403.
		noGrant := s.token(t, "qa-no-stream", domain.RoleDeveloper, "t-gx")
		if rec := doJSON(t, wrapped, http.MethodGet, "/api/v1/stream", noGrant, nil); rec.Code != http.StatusForbidden {
			t.Fatalf("no stream grant should be 403, got %d", rec.Code)
		}
		// Provision a dedicated subject with an API-created stream grant.
		admin := s.adminToken(t)
		s.createMember(t, admin, "qa-sse", "dept-default", true)
		s.createGrant(t, admin, grantSpec{Subject: "qa-sse", Department: "dept-default", Role: "developer",
			Action: "stream", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"},
			Fields: nil, Reason: "SSE 订阅"})
		sseTok := s.token(t, "qa-sse", domain.RoleEnterpriseAdmin, "t-gx")
		// Tenant-scoped filtering: own tenant frame passes, cross tenant dropped.
		rec := doJSON(t, wrapped, http.MethodGet, "/api/v1/stream", sseTok, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("authorized SSE should be 200, got %d %s", rec.Code, rec.Body.String())
		}
		body := rec.Body.String()
		if !strings.Contains(body, "own-frame") || strings.Contains(body, "cross-frame") {
			t.Errorf("SSE tenant filter wrong: own=%v cross=%v", strings.Contains(body, "own-frame"), strings.Contains(body, "cross-frame"))
		}

		// Revocation drops an existing subscription on the next frame.
		firstDone := make(chan struct{})
		revoked := make(chan struct{})
		live := s.svc.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fl, _ := w.(http.Flusher)
			_, _ = fmt.Fprint(w, "event: connected\ndata: {\"time\":\"x\"}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"type\":\"request.created\",\"timestamp\":\"t\",\"payload\":{\"tenantId\":\"t-gx\",\"id\":\"frame-before\"}}\n\n")
			if fl != nil {
				fl.Flush()
			}
			close(firstDone)
			<-revoked
			_, _ = fmt.Fprint(w, "data: {\"type\":\"request.created\",\"timestamp\":\"t\",\"payload\":{\"tenantId\":\"t-gx\",\"id\":\"frame-after-revoke\"}}\n\n")
			if fl != nil {
				fl.Flush()
			}
		}))
		liveRec := httptest.NewRecorder()
		liveReq := httptest.NewRequest(http.MethodGet, "/api/v1/stream", nil)
		liveReq.Header.Set("Authorization", "Bearer "+sseTok)
		done := make(chan struct{})
		go func() { live.ServeHTTP(liveRec, liveReq); close(done) }()
		<-firstDone
		if n := s.revokeGrantsForAction(t, admin, "qa-sse", "stream"); n == 0 {
			t.Fatal("no stream grant found to revoke")
		}
		close(revoked)
		<-done
		liveBody := liveRec.Body.String()
		if !strings.Contains(liveBody, "frame-before") {
			t.Error("frame before revocation should be delivered")
		}
		if strings.Contains(liveBody, "frame-after-revoke") {
			t.Error("frame after revocation must be dropped")
		}
		// New connection after revocation is refused.
		if rec := doJSON(t, wrapped, http.MethodGet, "/api/v1/stream", sseTok, nil); rec.Code != http.StatusForbidden {
			t.Errorf("new SSE after revocation should be 403, got %d", rec.Code)
		}
	})

	t.Run("batch_download_ownership", func(t *testing.T) {
		s := newM0Stack(t, false)
		gx := s.guosenToken(t)
		// Own-tenant batch (t-gx) is downloadable.
		own := doJSON(t, s.h, http.MethodGet, "/api/v1/production/batches/bat-20261211-02/download", gx, nil)
		if own.Code != http.StatusOK {
			t.Errorf("own-tenant batch download should be 200, got %d %s", own.Code, own.Body.String())
		}
		// Cross-tenant batch (t-cmb) must be rejected by the same export policy.
		cross := doJSON(t, s.h, http.MethodGet, "/api/v1/production/batches/bat-20261212-01/download", gx, nil)
		if cross.Code != http.StatusForbidden {
			t.Errorf("cross-tenant batch download must be 403, got %d (len=%d)", cross.Code, cross.Body.Len())
		}
		// Subject without export grant is refused even for own tenant.
		admin := s.adminToken(t)
		s.createMember(t, admin, "qa-no-export", "dept-default", true)
		s.createGrant(t, admin, grantSpec{Subject: "qa-no-export", Department: "dept-default", Role: "developer",
			Action: "request.read", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"},
			Fields: []string{"id"}, Reason: "无导出"})
		noExportTok := s.token(t, "qa-no-export", domain.RoleEnterpriseAdmin, "t-gx")
		if rec := doJSON(t, s.h, http.MethodGet, "/api/v1/production/batches/bat-20261211-02/download", noExportTok, nil); rec.Code != http.StatusForbidden {
			t.Errorf("download without export grant should be 403, got %d", rec.Code)
		}
	})

	t.Run("production_demo_off", func(t *testing.T) {
		s := newM0Stack(t, true)
		admin := s.token(t, s.adminSubj, domain.RolePlatformAdmin, "")
		// Demo switching and reset are disabled in production.
		if rec := doJSON(t, s.h, http.MethodPost, "/api/v1/auth/switch-demo", "", map[string]string{"username": "admin"}); rec.Code != http.StatusForbidden {
			t.Errorf("switch-demo in production should be 403, got %d", rec.Code)
		}
		if rec := doJSON(t, s.h, http.MethodPost, "/api/v1/system/reset", admin, nil); rec.Code != http.StatusForbidden {
			t.Errorf("system reset in production should be 403, got %d", rec.Code)
		}
		// /me strips demo API key echo.
		me := doJSON(t, s.h, http.MethodGet, "/api/v1/auth/me", admin, nil)
		if me.Code != http.StatusOK {
			t.Fatalf("/api/v1/auth/me in production should be 200, got %d %s", me.Code, me.Body.String())
		}
		if strings.Contains(me.Body.String(), "demoApiKeys") {
			t.Error("production /me must not echo demoApiKeys")
		}
		// Demo API key is refused on the data plane.
		if rec := doJSON(t, s.h, http.MethodGet, "/v1/models", store.DemoGuosenAPIKey, nil); rec.Code != http.StatusForbidden {
			t.Errorf("demo key in production should be 403, got %d", rec.Code)
		}
		// Non-demo key is not blocked by the demo guard (inner returns 401 for unknown key).
		if rec := doJSON(t, s.h, http.MethodGet, "/v1/models", "sk-tf-nondemo-0000000000000000", nil); rec.Code == http.StatusForbidden {
			t.Errorf("non-demo key should pass wrap guard, got 403")
		}
		// System admin carries no implicit business/finance read rights in production.
		if rec := doJSON(t, s.h, http.MethodGet, "/api/v1/enterprise/billing", admin, nil); rec.Code != http.StatusForbidden {
			t.Errorf("production admin must not have implicit bill.read, got %d", rec.Code)
		}
	})

	t.Run("role_revocation_and_replay_reauthorization", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		// A fresh subject granted bill.read via the API.
		s.createMember(t, admin, "qa-bill", "dept-default", true)
		billGrantID, _ := s.createGrant(t, admin, grantSpec{Subject: "qa-bill", Department: "dept-default", Role: "tenant_finance",
			Action: "bill.read", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, Fields: billReadFields, Reason: "账单读取"})
		billTok := s.token(t, "qa-bill", domain.RoleEnterpriseAdmin, "t-gx")
		if rec := doJSON(t, s.h, http.MethodGet, "/api/v1/enterprise/billing", billTok, nil); rec.Code != http.StatusOK {
			t.Fatalf("billing before revoke: %d %s", rec.Code, rec.Body.String())
		}
		if n := s.revokeGrantsForAction(t, admin, "qa-bill", "bill.read"); n == 0 {
			t.Fatal("no bill.read grant found")
		}
		if rec := doJSON(t, s.h, http.MethodGet, "/api/v1/enterprise/billing", billTok, nil); rec.Code != http.StatusForbidden {
			t.Errorf("billing after bill.read revoke must be 403, got %d", rec.Code)
		}
		// /me excludes revoked grants.
		me := doJSON(t, s.h, http.MethodGet, "/api/v2/me", billTok, nil)
		var meOut struct {
			Grants []domain.RoleGrant `json:"grants"`
		}
		_ = json.Unmarshal(me.Body.Bytes(), &meOut)
		for _, g := range meOut.Grants {
			if g.Revoked || g.ID == billGrantID {
				t.Errorf("revoked grant leaked into /me: %+v", g)
			}
		}

		// Seeded demo grants are revocable through the same API (their seed now
		// emits revision-1 events so revocation does not create a revision gap).
		seeded := s.listGrants(t, admin, "subject=usr-ent-gx")
		var revokedSeeded bool
		for _, g := range seeded {
			if g.Action == "stream" && !g.Revoked {
				rec := doJSONH(t, s.h, http.MethodDelete, "/api/v2/role-grants/"+g.ID, admin,
					map[string]any{"reason": "撤销演示授权"},
					map[string]string{"Idempotency-Key": s.nextIdem("revseeded"), "If-Match": fmt.Sprintf("\"%d\"", g.Revision)})
				if rec.Code != http.StatusOK {
					t.Errorf("revoking seeded grant %s should be 200, got %d %s", g.ID, rec.Code, rec.Body.String())
				}
				revokedSeeded = true
			}
		}
		if !revokedSeeded {
			t.Fatal("no seeded stream grant found for usr-ent-gx")
		}

		// Replay after revocation: same Idempotency-Key must be re-authorized and refused.
		dept := s.createDepartment(t, admin, "QA 回放基座部")
		s.createMember(t, admin, "qa-writer", dept, true)
		s.createGrant(t, admin, grantSpec{Subject: "qa-writer", Department: dept, Role: "admin",
			Action: "department.manage", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
			Fields: []string{"id", "factoryId", "revision", "createdAt", "updatedAt", "actorId", "name"}, Reason: "写权限"})
		writerTok := s.token(t, "qa-writer", domain.RoleOpsOperator, "")
		const idem = "qa-idem-replay-dept-1"
		body := map[string]any{"name": "回放测试部", "reason": "成立"}
		first := doJSONH(t, s.h, http.MethodPost, "/api/v2/departments", writerTok, body, map[string]string{"Idempotency-Key": idem})
		if first.Code != http.StatusCreated {
			t.Fatalf("first create department: %d %s", first.Code, first.Body.String())
		}
		before := len(s.listDepts(t, admin))
		// Revoke the writer's department.manage grant, then replay the exact request.
		if n := s.revokeGrantsForAction(t, admin, "qa-writer", "department.manage"); n == 0 {
			t.Fatal("no department.manage grant found")
		}
		replay := doJSONH(t, s.h, http.MethodPost, "/api/v2/departments", writerTok, body, map[string]string{"Idempotency-Key": idem})
		if replay.Code != http.StatusForbidden {
			t.Errorf("replay after revocation must be re-authorized to 403, got %d %s", replay.Code, replay.Body.String())
		}
		if after := len(s.listDepts(t, admin)); after != before {
			t.Errorf("replay must not create a department: before=%d after=%d", before, after)
		}
	})

	t.Run("replay_field_narrowing_filters_receipt", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		newDept := s.createDepartment(t, admin, "QA 字段收窄基座部")
		s.createMember(t, admin, "qa-narrow", newDept, true)
		fullFields := []string{"id", "factoryId", "revision", "createdAt", "updatedAt", "actorId", "name"}
		s.createGrant(t, admin, grantSpec{Subject: "qa-narrow", Department: newDept, Role: "admin",
			Action: "department.manage", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID}, Fields: fullFields, Reason: "全字段"})
		tok := s.token(t, "qa-narrow", domain.RoleOpsOperator, "")
		const idem = "qa-idem-narrow-dept-1"
		body := map[string]any{"name": "字段收窄测试部", "reason": "成立"}
		first := doJSONH(t, s.h, http.MethodPost, "/api/v2/departments", tok, body, map[string]string{"Idempotency-Key": idem})
		if first.Code != http.StatusCreated {
			t.Fatalf("first create: %d %s", first.Code, first.Body.String())
		}
		firstMap := decodeMap(t, first)
		if firstMap["name"] != "字段收窄测试部" {
			t.Fatalf("first response should include name: %v", firstMap)
		}
		if n := s.revokeGrantsForAction(t, admin, "qa-narrow", "department.manage"); n == 0 {
			t.Fatal("no department.manage grant to revoke")
		}
		// Narrow the grant to only the id field, then replay the same key.
		s.createGrant(t, admin, grantSpec{Subject: "qa-narrow", Department: newDept, Role: "admin",
			Action: "department.manage", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
			Fields: []string{"id"}, Reason: "收窄到 id"})
		replay := doJSONH(t, s.h, http.MethodPost, "/api/v2/departments", tok, body, map[string]string{"Idempotency-Key": idem})
		if replay.Code != http.StatusCreated {
			t.Fatalf("narrowed replay should still replay 201, got %d %s", replay.Code, replay.Body.String())
		}
		rm := decodeMap(t, replay)
		if _, ok := rm["id"]; !ok {
			t.Errorf("replay must include allowed field id: %v", rm)
		}
		if _, ok := rm["name"]; ok {
			t.Errorf("replay must filter out fields no longer allowed: %v", rm)
		}
	})

	_ = time.Second
}

func (s *m0Stack) listDepts(t *testing.T, adminTok string) []map[string]any {
	t.Helper()
	rec := doJSON(t, s.h, http.MethodGet, "/api/v2/departments?limit=100", adminTok, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list departments: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Items []map[string]any `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Items
}
