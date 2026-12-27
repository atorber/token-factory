package api_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/worker"
)

func newIdentityWiredServer(t *testing.T) (*store.Store, *auth.Manager, http.Handler) {
	t.Helper()
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	authMgr := auth.NewManager("integration-secret")
	broker := sse.NewBroker()
	comp := compute.NewMockProvider(st)
	meter := metering.NewEngine(st)
	gw := gateway.New(st, meter, broker)
	wk := worker.New(st, comp, broker, t.TempDir())
	svc := identity.New(st, authMgr, false,
		identity.WithBootstrapAdmin("usr-ops-1", "管理员"),
		identity.WithDemoKeys(store.DemoGuosenAPIKey, store.DemoCMBAPIKey, store.DemoEmbedAPIKey),
	)
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	if err := svc.SeedDemoIdentities(context.Background()); err != nil {
		t.Fatalf("seed demo: %v", err)
	}
	srv := api.NewServer(st, authMgr, comp, meter, gw, wk, broker, "")
	srv.AttachIdentity(svc)
	h := svc.Wrap(srv.RoutesWith(svc.Register, srv.RegisterDiscountSubmit(svc)))
	return st, authMgr, h
}

func iDo(t *testing.T, h http.Handler, method, path, token string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *strings.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = strings.NewReader(string(b))
	} else {
		rdr = strings.NewReader("")
	}
	req := httptest.NewRequest(method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func iLogin(t *testing.T, h http.Handler, user, pass string) string {
	t.Helper()
	rec := iDo(t, h, "POST", "/api/v1/auth/login", "", map[string]string{"username": user, "password": pass}, nil)
	if rec.Code != 200 {
		t.Fatalf("login %s: %d %s", user, rec.Code, rec.Body.String())
	}
	var out struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Token
}

func identityAudits(st *store.Store) []domain.AuditEntry {
	var out []domain.AuditEntry
	st.Read(func(state *store.State) { out = append(out, state.Identity.Audits...) })
	return out
}

func TestWiredIdentityT17LegacyIsolation(t *testing.T) {
	st, authMgr, h := newIdentityWiredServer(t)
	_ = st
	admin := iLogin(t, h, "admin", "admin123")
	guosen := iLogin(t, h, "guosen", "guosen123")
	cmb := iLogin(t, h, "cmb", "cmb123")

	// Request log: legacy handler requires ops; an ops principal scoped to t-gx
	// sees only t-gx rows, and a cross-tenant declaration is refused.
	rec := iDo(t, h, "POST", "/api/v2/members", admin, map[string]any{"subject": "usr-ops-lim", "department": "dept-default", "enabled": true, "reason": "入组"}, map[string]string{"Idempotency-Key": "i-ops-m"})
	if rec.Code != 201 {
		t.Fatalf("create ops member: %d %s", rec.Code, rec.Body.String())
	}
	rec = iDo(t, h, "POST", "/api/v2/role-grants", admin, map[string]any{
		"subject": "usr-ops-lim", "department": "dept-default", "role": "ops", "action": "request.read",
		"scope": domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"},
		"fields": []string{"id", "tenantId", "status"}, "effect": "allow", "reason": "限定租户日志查看",
	}, map[string]string{"Idempotency-Key": "i-ops-g"})
	if rec.Code != 201 {
		t.Fatalf("grant ops request.read: %d %s", rec.Code, rec.Body.String())
	}
	opsTok, _, err := authMgr.Sign(&domain.User{ID: "usr-ops-lim", Username: "ops-lim", Role: domain.RoleOpsOperator, TenantID: "t-gx"}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	rec = iDo(t, h, "GET", "/api/v1/production/requests?tenantId=t-gx", opsTok, nil, nil)
	if rec.Code != 200 {
		t.Fatalf("ops own-tenant requests: %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), `"tenantId":"t-cmb"`) {
		t.Fatal("ops-limited request log leaked cmb rows")
	}
	if !strings.Contains(rec.Body.String(), `"tenantId":"t-gx"`) {
		t.Fatal("ops-limited request log missing own rows")
	}
	// Cross-tenant explicit declaration denied.
	if rec := iDo(t, h, "GET", "/api/v1/production/requests?tenantId=t-cmb", opsTok, nil, nil); rec.Code != 403 {
		t.Fatalf("cross-tenant explicit request expected 403, got %d", rec.Code)
	}
	// Enterprise roles remain refused on ops-only request log without leaking.
	rec = iDo(t, h, "GET", "/api/v1/production/requests", guosen, nil, nil)
	if rec.Code != 403 || strings.Contains(rec.Body.String(), "req-") {
		t.Fatalf("guosen requests should be 403 without data: %d %s", rec.Code, rec.Body.String())
	}
	// Factory-wide admin still sees all rows.
	rec = iDo(t, h, "GET", "/api/v1/production/requests", admin, nil, nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"tenantId":"t-cmb"`) {
		t.Fatalf("admin should see all requests: %d", rec.Code)
	}

	// Billing isolation.
	rec = iDo(t, h, "GET", "/api/v1/enterprise/billing", guosen, nil, nil)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), `"tenantId":"t-cmb"`) {
		t.Fatalf("guosen billing isolation failed: %d", rec.Code)
	}
	rec = iDo(t, h, "GET", "/api/v1/enterprise/billing", cmb, nil, nil)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), `"tenantId":"t-gx"`) {
		t.Fatalf("cmb billing isolation failed: %d", rec.Code)
	}

	// Keys isolation.
	rec = iDo(t, h, "GET", "/api/v1/enterprise/keys", guosen, nil, nil)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), `"tenantId":"t-cmb"`) {
		t.Fatalf("guosen keys isolation failed: %d", rec.Code)
	}

	// Batch list + download ownership.
	rec = iDo(t, h, "GET", "/api/v1/production/batches", guosen, nil, nil)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), "bat-20261212-01") || !strings.Contains(rec.Body.String(), "bat-20261211-02") {
		t.Fatalf("batch list isolation failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := iDo(t, h, "GET", "/api/v1/production/batches/bat-20261211-02/download", guosen, nil, nil); rec.Code != 200 {
		t.Fatalf("own batch download expected 200, got %d", rec.Code)
	}
	if rec := iDo(t, h, "GET", "/api/v1/production/batches/bat-20261212-01/download", guosen, nil, nil); rec.Code != 403 {
		t.Fatalf("cross-tenant batch download expected 403, got %d", rec.Code)
	}
	if rec := iDo(t, h, "GET", "/api/v1/production/batches/unknown-batch/download", guosen, nil, nil); rec.Code != 403 {
		t.Fatalf("unknown batch download expected 403, got %d", rec.Code)
	}

	// Ops routes stay factory-wide.
	if rec := iDo(t, h, "GET", "/api/v1/ops/tenants", guosen, nil, nil); rec.Code != 403 {
		t.Fatalf("guosen tenants expected 403, got %d", rec.Code)
	}
	if rec := iDo(t, h, "GET", "/api/v1/ops/tenants", admin, nil, nil); rec.Code != 200 {
		t.Fatalf("admin tenants expected 200, got %d", rec.Code)
	}
}

func TestWiredIdentityT18PriceAndDiscount(t *testing.T) {
	st, authMgr, h := newIdentityWiredServer(t)
	admin := iLogin(t, h, "admin", "admin123")
	guosen := iLogin(t, h, "guosen", "guosen123")

	body := map[string]any{
		"productId": "sku-general", "inPrice": 1.2, "outPrice": 3.6,
		"cachedPrice": 0.3, "effectiveFrom": "2026-12-27", "reason": "M0 权限底座",
	}
	rec := iDo(t, h, "POST", "/api/v1/catalog/pricing/adjust", admin, body, map[string]string{"X-Trace-Id": "tr-t18-1"})
	if rec.Code != 201 {
		t.Fatalf("authorized price adjust expected 201, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := iDo(t, h, "POST", "/api/v1/catalog/pricing/adjust", guosen, body, nil); rec.Code != 403 {
		t.Fatalf("unauthorized price adjust expected 403, got %d", rec.Code)
	}
	found := false
	for _, a := range identityAudits(st) {
		if a.Action == "price.publish" && a.ActorID == "usr-ops-1" && a.TraceID == "tr-t18-1" && a.TargetID == "sku-general" {
			found = true
			if a.Reason != "M0 权限底座" || len(a.Before) == 0 || len(a.After) == 0 {
				t.Fatalf("price.publish audit malformed: %+v", a)
			}
		}
	}
	if !found {
		t.Fatal("price.publish audit entry missing")
	}

	// Unauthorized discount.submit (admin lacks discount.submit) -> 403 + audit.
	disc := map[string]any{"tenantId": "t-gx", "projectId": "p1", "reason": "申请折扣"}
	rec = iDo(t, h, "POST", "/api/v1/pricing/discounts", admin, disc, map[string]string{"X-Trace-Id": "tr-disc-deny"})
	if rec.Code != 403 {
		t.Fatalf("unauthorized discount expected 403, got %d %s", rec.Code, rec.Body.String())
	}
	deniedAudited := false
	for _, a := range identityAudits(st) {
		if a.Action == "discount.submit" && a.ActorID == "usr-ops-1" && a.TraceID == "tr-disc-deny" {
			deniedAudited = true
			if !strings.Contains(string(a.After), `"decision":"denied"`) {
				t.Fatalf("denied audit missing decision: %s", string(a.After))
			}
		}
	}
	if !deniedAudited {
		t.Fatal("denied discount.submit not audited")
	}

	// Authorized sales user: grant via v2 management API, then submit.
	rec = iDo(t, h, "POST", "/api/v2/members", admin, map[string]any{"subject": "usr-sales", "department": "dept-default", "enabled": true, "reason": "入组"}, map[string]string{"Idempotency-Key": "i-m1"})
	if rec.Code != 201 {
		t.Fatalf("create member: %d %s", rec.Code, rec.Body.String())
	}
	rec = iDo(t, h, "POST", "/api/v2/role-grants", admin, map[string]any{
		"subject": "usr-sales", "department": "dept-default", "role": "sales", "action": "discount.submit",
		"scope": domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"},
		"fields": []string{}, "effect": "allow", "reason": "销售折扣授权",
	}, map[string]string{"Idempotency-Key": "i-g1"})
	if rec.Code != 201 {
		t.Fatalf("grant discount.submit: %d %s", rec.Code, rec.Body.String())
	}
	salesTok, _, err := authMgr.Sign(&domain.User{ID: "usr-sales", Username: "sales", Role: domain.RoleEnterpriseAdmin, TenantID: "t-gx"}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	rec = iDo(t, h, "POST", "/api/v1/pricing/discounts", salesTok, disc, map[string]string{"X-Trace-Id": "tr-disc-allow"})
	if rec.Code != 200 {
		t.Fatalf("authorized discount expected 200, got %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), `"approvalTask":true`) {
		t.Fatalf("M0 must not create an approval task: %s", rec.Body.String())
	}
	authorizedAudited := false
	for _, a := range identityAudits(st) {
		if a.Action == "discount.submit" && a.ActorID == "usr-sales" && a.TraceID == "tr-disc-allow" {
			authorizedAudited = true
		}
	}
	if !authorizedAudited {
		t.Fatal("authorized discount.submit not audited")
	}
}

func TestWiredIdentityNoPromptOrKeyInAuditLogs(t *testing.T) {
	st, _, h := newIdentityWiredServer(t)
	admin := iLogin(t, h, "admin", "admin123")
	uniquePrompt := "M0-UNIQUE-PROMPT-Integration-9f2c"
	rec := iDo(t, h, "POST", "/v1/chat/completions", store.DemoGuosenAPIKey, map[string]any{
		"model": "tf-general", "stream": false,
		"messages": []map[string]string{{"role": "user", "content": uniquePrompt}},
	}, nil)
	if rec.Code != 200 {
		t.Fatalf("chat completion failed: %d %s", rec.Code, rec.Body.String())
	}
	for _, path := range []string{"/api/v1/production/requests", "/api/v1/ops/audit", "/api/v2/audits"} {
		r := iDo(t, h, "GET", path, admin, nil, nil)
		if r.Code != 200 {
			t.Fatalf("%s expected 200, got %d", path, r.Code)
		}
		if strings.Contains(r.Body.String(), uniquePrompt) {
			t.Fatalf("%s leaked prompt body", path)
		}
		if strings.Contains(r.Body.String(), store.DemoGuosenAPIKey) || strings.Contains(r.Body.String(), "demo-secret-key") {
			t.Fatalf("%s leaked plaintext secret", path)
		}
	}
	// Identity audit must also be free of secrets/bodies.
	for _, a := range identityAudits(st) {
		if strings.Contains(string(a.Before)+string(a.After), store.DemoGuosenAPIKey) {
			t.Fatal("identity audit leaked API key")
		}
	}
}