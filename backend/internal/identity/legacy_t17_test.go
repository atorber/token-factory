package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ---- helpers ----

func addSubject(db *memStore, subject, dept string, enabled bool, grants ...domain.RoleGrant) {
	db.mu.Lock()
	defer db.mu.Unlock()
	now := nowUTC()
	st := deepCopyState(db.state)
	if st.Factory.ID == "" {
		st.Factory = domain.Factory{Metadata: metadataOf(domain.DefaultFactoryID, 1, "system", now), Name: "默认工厂"}
	}
	hasDept := false
	for _, d := range st.Departments {
		if d.ID == dept {
			hasDept = true
		}
	}
	if !hasDept {
		st.Departments = append(st.Departments, domain.Department{Metadata: metadataOf(dept, 1, "system", now), Name: dept})
	}
	st.Members = append(st.Members, domain.Membership{
		Metadata: metadataOf("mem-"+subject+"-"+dept, 1, "system", now), Subject: subject, Department: dept, Enabled: enabled,
	})
	for _, g := range grants {
		if g.Metadata.ID == "" {
			g.Metadata = metadataOf("g-"+subject+"-"+g.Action+"-"+g.Scope.TenantID+"-"+g.Scope.ProjectID+"-"+g.Scope.ResourceID, 1, "system", now)
		}
		if g.Scope.FactoryID == "" {
			g.Scope.FactoryID = domain.DefaultFactoryID
		}
		if g.Fields == nil {
			g.Fields = []string{}
		}
		if g.Effect == "" {
			g.Effect = "allow"
		}
		st.Grants = append(st.Grants, g)
	}
	db.state = st
}

func grantFields(subject, dept, action, tenant, project string, fields []string) domain.RoleGrant {
	return domain.RoleGrant{
		Subject: subject, Department: dept, Role: "developer", Action: action,
		Scope: domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: tenant, ProjectID: project},
		Fields: fields, Effect: "allow",
	}
}

func grantWithEffect(subject, dept, action, tenant string, fields []string, effect string) domain.RoleGrant {
	g := grantFields(subject, dept, action, tenant, "", fields)
	g.Effect = effect
	return g
}

func mutateState(db *memStore, fn func(st *domain.IdentityState)) {
	db.mu.Lock()
	defer db.mu.Unlock()
	st := deepCopyState(db.state)
	fn(&st)
	db.state = st
}

func doLegacy(t *testing.T, h http.Handler, method, path, token string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	} else {
		rdr = bytes.NewReader(nil)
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

func legacyMock() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		tid := r.URL.Query().Get("tenantId")
		if tid == "" {
			tid = "t-gx"
		}
		switch {
		case r.Method == "GET" && path == "/api/v1/production/requests":
			rows := []any{
				map[string]any{"id": "r-gx-p1", "tenantId": "t-gx", "projectId": "p1", "project": "智能投研", "status": "success", "in": 10, "out": 5, "ttft": 0.2, "model": "DeepSeek", "cost": 9.9},
				map[string]any{"id": "r-gx-p2", "tenantId": "t-gx", "projectId": "p2", "project": "知识库", "status": "timeout", "in": 20, "out": 0, "ttft": 0.0, "model": "Qwen"},
				map[string]any{"id": "r-cmb", "tenantId": "t-cmb", "projectId": "p9", "project": "客服", "status": "success", "in": 30, "out": 6, "ttft": 0.3, "model": "Qwen"},
				map[string]any{"id": "r-global", "project": "平台", "status": "success", "in": 1, "out": 1, "ttft": 0.1},
			}
			writeJSON(w, 200, map[string]any{"requests": rows, "stats": map[string]any{"total": 4, "success": 3, "timeout": 1, "failed": 0, "inputTokens": 61, "outputTokens": 12, "avgTtft": 0.2}})
		case r.Method == "GET" && path == "/api/v1/enterprise/usage":
			writeJSON(w, 200, map[string]any{
				"tenant":    map[string]any{"id": tid, "name": "租户"},
				"summary":   map[string]any{"totalTokens": 100, "monthAmount": 2.5},
				"breakdown": []any{map[string]any{"name": "DeepSeek", "tokens": 50, "amount": 1.2, "reqs": 2, "share": 50}},
				"quotaGrants": []any{
					map[string]any{"id": "qg-gx", "tenantId": "t-gx", "productId": "sku-1", "totalTokens": 100, "remainingTokens": 50},
					map[string]any{"id": "qg-cmb", "tenantId": "t-cmb", "productId": "sku-2", "totalTokens": 200, "remainingTokens": 20},
				},
			})
		case r.Method == "GET" && path == "/api/v1/enterprise/billing":
			writeJSON(w, 200, map[string]any{
				"tenant":              map[string]any{"id": tid},
				"remainingQuotaToken": 70,
				"bills":               []any{map[string]any{"id": "BILL-GX", "tenantId": "t-gx", "amount": 100.0, "status": "paid"}, map[string]any{"id": "BILL-CMB", "tenantId": "t-cmb", "amount": 200.0, "status": "paid"}},
				"usageDetails":        []any{map[string]any{"id": "ue-gx", "tenantId": "t-gx", "billableAmount": 1.0}, map[string]any{"id": "ue-cmb", "tenantId": "t-cmb", "billableAmount": 2.0}},
				"invoices":            []any{map[string]any{"id": "INV-GX", "tenantId": "t-gx", "amount": 100.0}, map[string]any{"id": "INV-CMB", "tenantId": "t-cmb", "amount": 200.0}},
				"ledger":              []any{map[string]any{"id": "ldg-gx", "tenantId": "t-gx", "cashDelta": -1.0}, map[string]any{"id": "ldg-cmb", "tenantId": "t-cmb", "cashDelta": -2.0}},
				"reconciliation":      map[string]any{"consistent": true},
			})
		case r.Method == "GET" && path == "/api/v1/enterprise/orders":
			writeJSON(w, 200, map[string]any{"orders": []any{
				map[string]any{"id": "ORD-GX", "tenantId": "t-gx", "project": "智能投研", "status": "active"},
				map[string]any{"id": "ORD-CMB", "tenantId": "t-cmb", "project": "智能客服", "status": "active"},
			}})
		case r.Method == "GET" && path == "/api/v1/enterprise/keys":
			writeJSON(w, 200, map[string]any{"keys": []any{
				map[string]any{"id": "k1", "tenantId": "t-gx", "name": "GX Key", "key": "sk-tf-demo****a91c", "keyHash": "secret-hash"},
				map[string]any{"id": "k5", "tenantId": "t-cmb", "name": "CMB Key", "key": "sk-tf-demo****7b2e"},
			}})
		case r.Method == "GET" && path == "/api/v1/production/batches":
			writeJSON(w, 200, map[string]any{"batches": []any{
				map[string]any{"id": "bat-gx", "tenantId": "t-gx", "name": "GX Batch", "status": "done"},
				map[string]any{"id": "bat-cmb", "tenantId": "t-cmb", "name": "CMB Batch", "status": "done"},
			}})
		case r.Method == "GET" && strings.HasPrefix(path, "/api/v1/production/batches/") && strings.HasSuffix(path, "/download"):
			id := strings.Split(strings.Trim(path, "/"), "/")[4]
			w.Header().Set("Content-Type", "application/x-ndjson")
			w.WriteHeader(200)
			_, _ = w.Write([]byte(`{"batch_id":"` + id + `","status":"completed"}`))
		case r.Method == "GET" && path == "/api/v1/ops/audit":
			writeJSON(w, 200, map[string]any{"logs": []any{
				map[string]any{"id": "a1", "tenantId": "t-gx", "traceId": "tr-1", "action": "x"},
				map[string]any{"id": "a2", "traceId": "tr-2", "action": "platform"},
				map[string]any{"id": "a3", "tenantId": "t-cmb", "traceId": "tr-3", "action": "y"},
			}})
		case r.Method == "GET" && path == "/api/v1/ops/tenants":
			writeJSON(w, 200, map[string]any{"tenants": []any{
				map[string]any{"id": "t-gx", "name": "国信证券"},
				map[string]any{"id": "t-cmb", "name": "招商银行"},
			}})
		case r.Method == "POST" && path == "/api/v1/catalog/pricing/adjust":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			writeJSON(w, 201, map[string]any{"id": "pv-new", "productId": body["productId"], "version": "v1.3", "inPrice": body["inPrice"], "outPrice": body["outPrice"], "cachedPrice": body["cachedPrice"], "status": "review", "reason": body["reason"]})
		case r.Method == "POST" && strings.HasPrefix(path, "/api/v1/catalog/pricing/versions/") && strings.HasSuffix(path, "/approve"):
			writeJSON(w, 200, map[string]any{"ok": true})
		default:
			writeJSON(w, 404, map[string]any{"error": "not found"})
		}
	})
}

func newLegacyHarness(t *testing.T, opts ...Option) (*Service, *memStore, *testAuthMgr, http.Handler) {
	t.Helper()
	svc, db, mgr := newTestService(t, false, opts...)
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := svc.SeedDemoIdentities(context.Background()); err != nil {
		t.Fatal(err)
	}
	svc.SetOwnershipResolver(func(kind, id string) (Ownership, bool) {
		switch kind {
		case "batch":
			if id == "bat-gx" {
				return Ownership{TenantID: "t-gx"}, true
			}
			if id == "bat-cmb" {
				return Ownership{TenantID: "t-cmb"}, true
			}
		case "request":
			if id == "r-gx-p1" {
				return Ownership{TenantID: "t-gx", ProjectID: "p1"}, true
			}
		}
		return Ownership{}, false
	})
	return svc, db, &testAuthMgr{mgr: mgr}, svc.Wrap(legacyMock())
}

type testAuthMgr struct{ mgr *auth.Manager }

func (m *testAuthMgr) token(t *testing.T, subject string, role domain.Role, tenant string) string {
	return signToken(t, m.mgr, subject, subject, role, tenant)
}

func parseJSON(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var v map[string]any
	if err := json.Unmarshal(body, &v); err != nil {
		t.Fatalf("parse json: %v: %s", err, string(body))
	}
	return v
}

// ---- T17 tests ----

func TestLegacyRequestsRowAndFieldFiltering(t *testing.T) {
	_, db, am, h := newLegacyHarness(t)
	addSubject(db, "u-gx", "dept-a", true, grantFields("u-gx", "dept-a", "request.read", "t-gx", "", []string{"id", "status", "in"}))
	tok := am.token(t, "u-gx", domain.RoleDeveloper, "t-gx")

	rec := doLegacy(t, h, "GET", "/api/v1/production/requests", tok, nil, nil)
	if rec.Code != 200 {
		t.Fatalf("expected 200, got %d %s", rec.Code, rec.Body.String())
	}
	root := parseJSON(t, rec.Body.Bytes())
	rows := root["requests"].([]any)
	if len(rows) != 2 {
		t.Fatalf("expected only t-gx rows, got %d: %s", len(rows), rec.Body.String())
	}
	for _, it := range rows {
		row := it.(map[string]any)
		if row["tenantId"] == "t-cmb" {
			t.Fatal("cross-tenant row leaked")
		}
		for k := range row {
			if k != "id" && k != "status" && k != "in" {
				t.Fatalf("hidden field %q leaked: %v", k, row)
			}
		}
	}
	stats := root["stats"].(map[string]any)
	if stats["total"].(float64) != 2 || stats["success"].(float64) != 1 || stats["timeout"].(float64) != 1 {
		t.Fatalf("stats not recomputed from filtered rows: %v", stats)
	}

	// Explicit field narrowing within whitelist.
	rec = doLegacy(t, h, "GET", "/api/v1/production/requests?fields=id", tok, nil, nil)
	if rec.Code != 200 {
		t.Fatalf("fields=id expected 200, got %d", rec.Code)
	}
	row0 := parseJSON(t, rec.Body.Bytes())["requests"].([]any)[0].(map[string]any)
	if len(row0) != 1 || row0["id"] == nil {
		t.Fatalf("expected only id, got %v", row0)
	}

	// Explicit over-privileged field -> 403.
	rec = doLegacy(t, h, "GET", "/api/v1/production/requests?fields=id,cost", tok, nil, nil)
	if rec.Code != 403 {
		t.Fatalf("over-field request expected 403, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestLegacyProjectAndDepartmentBoundary(t *testing.T) {
	_, db, am, h := newLegacyHarness(t)
	addSubject(db, "u-p1", "dept-a", true, grantFields("u-p1", "dept-a", "request.read", "t-gx", "p1", []string{"id", "status"}))
	addSubject(db, "u-gx", "dept-a", true, grantFields("u-gx", "dept-a", "request.read", "t-gx", "", []string{"id"}))
	tokP1 := am.token(t, "u-p1", domain.RoleDeveloper, "t-gx")
	tokGX := am.token(t, "u-gx", domain.RoleDeveloper, "t-gx")

	// Project-scoped subject only sees p1 rows.
	rec := doLegacy(t, h, "GET", "/api/v1/production/requests", tokP1, nil, nil)
	if rec.Code != 200 {
		t.Fatalf("p1 read: %d %s", rec.Code, rec.Body.String())
	}
	rows := parseJSON(t, rec.Body.Bytes())["requests"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["id"] != "r-gx-p1" {
		t.Fatalf("project isolation failed: %v", rows)
	}
	// Requesting another project explicitly is denied.
	if rec := doLegacy(t, h, "GET", "/api/v1/production/requests?project=p2", tokP1, nil, nil); rec.Code != 403 {
		t.Fatalf("cross-project explicit request expected 403, got %d", rec.Code)
	}
	// Department boundary: member of dept-a; dept-b denied.
	if rec := doLegacy(t, h, "GET", "/api/v1/production/requests?department=dept-a", tokGX, nil, nil); rec.Code != 200 {
		t.Fatalf("own department expected 200, got %d", rec.Code)
	}
	if rec := doLegacy(t, h, "GET", "/api/v1/production/requests?department=dept-b", tokGX, nil, nil); rec.Code != 403 {
		t.Fatalf("other department explicit request expected 403, got %d", rec.Code)
	}
	// Non-ops cannot declare another tenant.
	if rec := doLegacy(t, h, "GET", "/api/v1/production/requests?tenantId=t-cmb", tokGX, nil, nil); rec.Code != 403 {
		t.Fatalf("cross-tenant explicit request expected 403, got %d", rec.Code)
	}
}

func TestLegacyCrossTenantAndDenyPriority(t *testing.T) {
	_, db, am, h := newLegacyHarness(t)
	guosen := am.token(t, legacyGuosen, domain.RoleEnterpriseAdmin, "t-gx")
	cmb := am.token(t, legacyCMB, domain.RoleEnterpriseAdmin, "t-cmb")

	rec := doLegacy(t, h, "GET", "/api/v1/production/requests", guosen, nil, nil)
	if rec.Code != 200 {
		t.Fatalf("guosen requests: %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "r-cmb") {
		t.Fatal("guosen leaked cmb request")
	}
	rec = doLegacy(t, h, "GET", "/api/v1/production/requests", cmb, nil, nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "r-cmb") || strings.Contains(rec.Body.String(), "r-gx-p1") {
		t.Fatalf("cmb requests isolation failed: %d %s", rec.Code, rec.Body.String())
	}

	// ops operator limited to t-gx cannot read t-cmb via query.
	addSubject(db, "ops-lim", "dept-a", true, grantFields("ops-lim", "dept-a", "request.read", "t-gx", "", []string{"id", "status"}))
	opsTok := am.token(t, "ops-lim", domain.RoleOpsOperator, "t-gx")
	if rec := doLegacy(t, h, "GET", "/api/v1/production/requests?tenantId=t-cmb", opsTok, nil, nil); rec.Code != 403 {
		t.Fatalf("ops cross-tenant expected 403, got %d", rec.Code)
	}
	if rec := doLegacy(t, h, "GET", "/api/v1/production/requests?tenantId=t-gx", opsTok, nil, nil); rec.Code != 200 {
		t.Fatalf("ops own-tenant expected 200, got %d", rec.Code)
	}

	// Deny priority: deny removes a field; whole-action deny blocks all.
	addSubject(db, "u-deny", "dept-a", true,
		grantWithEffect("u-deny", "dept-a", "request.read", "t-gx", []string{"id", "status"}, "allow"),
		grantWithEffect("u-deny", "dept-a", "request.read", "t-gx", []string{"status"}, "deny"),
	)
	denyTok := am.token(t, "u-deny", domain.RoleDeveloper, "t-gx")
	rec = doLegacy(t, h, "GET", "/api/v1/production/requests", denyTok, nil, nil)
	if rec.Code != 200 {
		t.Fatalf("deny-field read expected 200, got %d", rec.Code)
	}
	row := parseJSON(t, rec.Body.Bytes())["requests"].([]any)[0].(map[string]any)
	if _, leaked := row["status"]; leaked {
		t.Fatalf("deny field leaked: %v", row)
	}
	if rec := doLegacy(t, h, "GET", "/api/v1/production/requests?fields=status", denyTok, nil, nil); rec.Code != 403 {
		t.Fatalf("explicit denied field expected 403, got %d", rec.Code)
	}

	addSubject(db, "u-deny2", "dept-a", true,
		grantWithEffect("u-deny2", "dept-a", "request.read", "t-gx", []string{"id"}, "allow"),
		grantWithEffect("u-deny2", "dept-a", "request.read", "t-gx", []string{}, "deny"),
	)
	deny2Tok := am.token(t, "u-deny2", domain.RoleDeveloper, "t-gx")
	if rec := doLegacy(t, h, "GET", "/api/v1/production/requests", deny2Tok, nil, nil); rec.Code != 403 {
		t.Fatalf("whole-action deny expected 403, got %d", rec.Code)
	}

	// Multi-role grants must not stitch scope: t-cmb fields must not widen t-gx.
	addSubject(db, "u-stitch", "dept-a", true,
		grantFields("u-stitch", "dept-a", "request.read", "t-gx", "", []string{"id"}),
		grantFields("u-stitch", "dept-a", "request.read", "t-cmb", "", []string{"status"}),
	)
	stitchTok := am.token(t, "u-stitch", domain.RoleDeveloper, "t-gx")
	rec = doLegacy(t, h, "GET", "/api/v1/production/requests", stitchTok, nil, nil)
	if rec.Code != 200 {
		t.Fatalf("stitch read: %d", rec.Code)
	}
	row = parseJSON(t, rec.Body.Bytes())["requests"].([]any)[0].(map[string]any)
	if _, leaked := row["status"]; leaked {
		t.Fatalf("scope stitched across grants: %v", row)
	}
}

func TestLegacyBillingUsageBatchesIsolation(t *testing.T) {
	_, _, am, h := newLegacyHarness(t)
	guosen := am.token(t, legacyGuosen, domain.RoleEnterpriseAdmin, "t-gx")

	rec := doLegacy(t, h, "GET", "/api/v1/enterprise/billing", guosen, nil, nil)
	if rec.Code != 200 {
		t.Fatalf("billing: %d %s", rec.Code, rec.Body.String())
	}
	for _, forbidden := range []string{"BILL-CMB", "ue-cmb", "INV-CMB", "ldg-cmb"} {
		if strings.Contains(rec.Body.String(), forbidden) {
			t.Fatalf("billing leaked %s: %s", forbidden, rec.Body.String())
		}
	}
	if !strings.Contains(rec.Body.String(), "BILL-GX") {
		t.Fatalf("billing missing own row: %s", rec.Body.String())
	}
	// Billing requires bill.read; guosen has no price publish etc.
	if rec := doLegacy(t, h, "GET", "/api/v1/enterprise/billing?tenantId=t-cmb", guosen, nil, nil); rec.Code != 403 {
		t.Fatalf("billing cross-tenant expected 403, got %d", rec.Code)
	}

	rec = doLegacy(t, h, "GET", "/api/v1/enterprise/usage", guosen, nil, nil)
	if rec.Code != 200 {
		t.Fatalf("usage: %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "qg-cmb") {
		t.Fatalf("usage leaked cross-tenant quota: %s", rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "DeepSeek") {
		t.Fatalf("usage dropped own breakdown: %s", rec.Body.String())
	}

	rec = doLegacy(t, h, "GET", "/api/v1/production/batches", guosen, nil, nil)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), "bat-cmb") || !strings.Contains(rec.Body.String(), "bat-gx") {
		t.Fatalf("batches isolation failed: %d %s", rec.Code, rec.Body.String())
	}

	rec = doLegacy(t, h, "GET", "/api/v1/enterprise/keys", guosen, nil, nil)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), "k5") || strings.Contains(rec.Body.String(), "secret-hash") {
		t.Fatalf("keys isolation/sanitization failed: %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "k1") {
		t.Fatalf("keys missing own key: %s", rec.Body.String())
	}

	rec = doLegacy(t, h, "GET", "/api/v1/enterprise/orders", guosen, nil, nil)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), "ORD-CMB") || !strings.Contains(rec.Body.String(), "ORD-GX") {
		t.Fatalf("orders isolation failed: %d %s", rec.Code, rec.Body.String())
	}
}

func TestLegacyOpsRoutesRequireFactoryWide(t *testing.T) {
	_, db, am, h := newLegacyHarness(t)
	admin := am.token(t, legacyAdminUser, domain.RolePlatformAdmin, "")
	guosen := am.token(t, legacyGuosen, domain.RoleEnterpriseAdmin, "t-gx")

	if rec := doLegacy(t, h, "GET", "/api/v1/ops/tenants", admin, nil, nil); rec.Code != 200 {
		t.Fatalf("admin tenants expected 200, got %d", rec.Code)
	}
	if rec := doLegacy(t, h, "GET", "/api/v1/ops/audit", admin, nil, nil); rec.Code != 200 {
		t.Fatalf("admin audit expected 200, got %d", rec.Code)
	}
	if rec := doLegacy(t, h, "GET", "/api/v1/ops/tenants", guosen, nil, nil); rec.Code != 403 {
		t.Fatalf("guosen tenants expected 403, got %d", rec.Code)
	}
	if rec := doLegacy(t, h, "GET", "/api/v1/ops/audit", guosen, nil, nil); rec.Code != 403 {
		t.Fatalf("guosen audit expected 403, got %d", rec.Code)
	}
	// A tenant-scoped audit.read must not satisfy a factory-wide route.
	addSubject(db, "audit-t", "dept-a", true, grantFields("audit-t", "dept-a", "audit.read", "t-gx", "", nil))
	auditTok := am.token(t, "audit-t", domain.RoleDeveloper, "t-gx")
	if rec := doLegacy(t, h, "GET", "/api/v1/ops/audit", auditTok, nil, nil); rec.Code != 403 {
		t.Fatalf("tenant-scoped audit.read on factory-wide route expected 403, got %d", rec.Code)
	}
}

func TestBatchDownloadOwnershipIntersection(t *testing.T) {
	_, db, am, h := newLegacyHarness(t)
	guosen := am.token(t, legacyGuosen, domain.RoleEnterpriseAdmin, "t-gx")
	admin := am.token(t, legacyAdminUser, domain.RolePlatformAdmin, "")

	if rec := doLegacy(t, h, "GET", "/api/v1/production/batches/bat-gx/download", guosen, nil, nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), "bat-gx") {
		t.Fatalf("own batch download expected 200: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doLegacy(t, h, "GET", "/api/v1/production/batches/bat-cmb/download", guosen, nil, nil); rec.Code != 403 {
		t.Fatalf("cross-tenant download expected 403, got %d", rec.Code)
	}
	if rec := doLegacy(t, h, "GET", "/api/v1/production/batches/bat-unknown/download", guosen, nil, nil); rec.Code != 403 {
		t.Fatalf("unknown ownership download expected 403, got %d", rec.Code)
	}
	if rec := doLegacy(t, h, "GET", "/api/v1/production/batches/bat-gx/download", admin, nil, nil); rec.Code != 200 {
		t.Fatalf("factory-wide admin download expected 200, got %d", rec.Code)
	}

	// Export requires export AND source read intersection.
	addSubject(db, "u-export-only", "dept-a", true, grantFields("u-export-only", "dept-a", "export", "t-gx", "", nil))
	expTok := am.token(t, "u-export-only", domain.RoleDeveloper, "t-gx")
	if rec := doLegacy(t, h, "GET", "/api/v1/production/batches/bat-gx/download", expTok, nil, nil); rec.Code != 403 {
		t.Fatalf("export without source read expected 403, got %d", rec.Code)
	}
	addSubject(db, "u-read-only", "dept-a", true, grantFields("u-read-only", "dept-a", "request.read", "t-gx", "", []string{"id"}))
	readTok := am.token(t, "u-read-only", domain.RoleDeveloper, "t-gx")
	if rec := doLegacy(t, h, "GET", "/api/v1/production/batches/bat-gx/download", readTok, nil, nil); rec.Code != 403 {
		t.Fatalf("read without export expected 403, got %d", rec.Code)
	}
	addSubject(db, "u-both", "dept-a", true,
		grantFields("u-both", "dept-a", "export", "t-gx", "", nil),
		grantFields("u-both", "dept-a", "request.read", "t-gx", "", []string{"id"}),
	)
	bothTok := am.token(t, "u-both", domain.RoleDeveloper, "t-gx")
	if rec := doLegacy(t, h, "GET", "/api/v1/production/batches/bat-gx/download", bothTok, nil, nil); rec.Code != 200 {
		t.Fatalf("export+read expected 200, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestT18PricePublishAuthorizationAndAudit(t *testing.T) {
	_, db, am, h := newLegacyHarness(t)
	admin := am.token(t, legacyAdminUser, domain.RolePlatformAdmin, "")
	guosen := am.token(t, legacyGuosen, domain.RoleEnterpriseAdmin, "t-gx")
	body := map[string]any{"productId": "sku-general", "inPrice": 1.2, "outPrice": 3.6, "cachedPrice": 0.3, "reason": "M0 调价"}

	// Authorized price.publish writes audit in the identity stream.
	rec := doLegacy(t, h, "POST", "/api/v1/catalog/pricing/adjust", admin, body, map[string]string{"X-Trace-Id": "tr-price-1"})
	if rec.Code != 201 {
		t.Fatalf("authorized price adjust expected 201, got %d %s", rec.Code, rec.Body.String())
	}
	var audits []domain.AuditEntry
	db.ReadIdentity(func(st domain.IdentityState) { audits = append(audits, st.Audits...) })
	found := false
	for _, a := range audits {
		if a.Action == "price.publish" && a.TargetID == "sku-general" {
			found = true
			if a.ActorID != legacyAdminUser || a.Reason != "M0 调价" || a.TraceID != "tr-price-1" {
				t.Fatalf("audit entry fields wrong: %+v", a)
			}
			if len(a.Before) == 0 || len(a.After) == 0 {
				t.Fatalf("audit before/after missing: %+v", a)
			}
			if strings.Contains(string(a.Before)+string(a.After), "sk-tf-") || strings.Contains(string(a.Before)+string(a.After), "prompt") {
				t.Fatalf("audit contains secret/body: %s", string(a.After))
			}
		}
	}
	if !found {
		t.Fatalf("price.publish audit missing: %+v", audits)
	}

	// Unauthorized (no price.publish) -> 403 and no audit appended.
	beforeCount := len(audits)
	rec = doLegacy(t, h, "POST", "/api/v1/catalog/pricing/adjust", guosen, body, nil)
	if rec.Code != 403 {
		t.Fatalf("unauthorized price adjust expected 403, got %d %s", rec.Code, rec.Body.String())
	}
	db.ReadIdentity(func(st domain.IdentityState) {
		if len(st.Audits) != beforeCount {
			t.Fatalf("unauthorized write must not append audit, got %d -> %d", beforeCount, len(st.Audits))
		}
	})

	// Approve route also enforces price.publish.
	rec = doLegacy(t, h, "POST", "/api/v1/catalog/pricing/versions/pv-gen-13/approve", admin, map[string]any{}, map[string]string{"X-Trace-Id": "tr-price-2"})
	if rec.Code != 200 {
		t.Fatalf("authorized approve expected 200, got %d", rec.Code)
	}
	if rec := doLegacy(t, h, "POST", "/api/v1/catalog/pricing/versions/pv-gen-13/approve", guosen, map[string]any{}, nil); rec.Code != 403 {
		t.Fatalf("unauthorized approve expected 403, got %d", rec.Code)
	}
}

func TestReplayRevocationAndFieldNarrowing(t *testing.T) {
	// u-manager can manage identity grants but only sees the "id" field.
	svc, db, mgr := newTestService(t, false)
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	addSubject(db, "u-manager", defaultDeptID, true, grantFields("u-manager", defaultDeptID, "department.manage", "", "", []string{"id", "name"}))
	mux := http.NewServeMux()
	svc.Register(mux)
	tok := signToken(t, mgr, "u-manager", "u-manager", domain.RolePlatformAdmin, "")

	body := map[string]any{"name": "研发", "reason": "成立"}
	create := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/api/v2/departments", strings.NewReader(mustJSON(body)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Idempotency-Key", "dept-replay-1")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	rec := create()
	if rec.Code != 201 {
		t.Fatalf("create dept expected 201, got %d %s", rec.Code, rec.Body.String())
	}
	first := parseJSON(t, rec.Body.Bytes())
	if first["id"] == nil {
		t.Fatalf("expected id in response: %s", rec.Body.String())
	}
	if _, hasName := first["name"]; !hasName {
		t.Fatalf("field whitelist [id,name] should include name: %s", rec.Body.String())
	}
	if _, hasRevision := first["revision"]; hasRevision {
		t.Fatalf("field whitelist [id,name] should hide revision: %s", rec.Body.String())
	}

	// Replay returns the same object, still filtered to current fields.
	rec = create()
	if rec.Code != 201 {
		t.Fatalf("replay expected 201, got %d %s", rec.Code, rec.Body.String())
	}
	if parseJSON(t, rec.Body.Bytes())["id"] != first["id"] {
		t.Fatal("replay returned a different object id")
	}

	// Narrow the field whitelist to [id] -> replay must strip name.
	mutateState(db, func(st *domain.IdentityState) {
		for i := range st.Grants {
			if st.Grants[i].Subject == "u-manager" && st.Grants[i].Action == "department.manage" {
				st.Grants[i].Fields = []string{"id"}
			}
		}
	})
	rec = create()
	if rec.Code != 201 {
		t.Fatalf("narrowed replay expected 201, got %d %s", rec.Code, rec.Body.String())
	}
	row := parseJSON(t, rec.Body.Bytes())
	if row["id"] != first["id"] {
		t.Fatal("narrowed replay returned a different object id")
	}
	if _, hasName := row["name"]; hasName {
		t.Fatalf("narrowed replay leaked hidden field: %s", rec.Body.String())
	}

	// Revoke the grant -> replay is denied at pre-authorization.
	mutateState(db, func(st *domain.IdentityState) {
		for i := range st.Grants {
			if st.Grants[i].Subject == "u-manager" && st.Grants[i].Action == "department.manage" {
				st.Grants[i].Revoked = true
			}
		}
	})
	rec = create()
	if rec.Code != 403 {
		t.Fatalf("revoked replay expected 403, got %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "研发") {
		t.Fatalf("revoked replay leaked data: %s", rec.Body.String())
	}
}

func TestFilterReplayResultDirect(t *testing.T) {
	svc, db, _ := newTestService(t, false)
	seedState(db, domain.IdentityState{
		Factory: domain.Factory{Metadata: metadataOf(domain.DefaultFactoryID, 1, "system", nowUTC()), Name: "默认工厂"},
		Departments: []domain.Department{{Metadata: metadataOf("dept-a", 1, "system", nowUTC()), Name: "A"}},
		Members: []domain.Membership{{Metadata: metadataOf("m", 1, "system", nowUTC()), Subject: "u", Department: "dept-a", Enabled: true}},
		Grants: []domain.RoleGrant{grantFields("u", "dept-a", "request.read", "t-gx", "", []string{"id", "status"})},
	})
	scope := domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}
	res := platformResult(200, map[string]any{"id": "r1", "status": "ok", "cost": 9.9, "prompt": "secret"})
	filtered := svc.FilterReplayResult(context.Background(), "u", "request.read", scope, res)
	obj := parseJSON(t, filtered.Body)
	if _, ok := obj["cost"]; ok {
		t.Fatalf("disallowed field leaked: %v", obj)
	}
	if _, ok := obj["prompt"]; ok {
		t.Fatalf("sensitive field leaked: %v", obj)
	}
	if obj["id"] != "r1" || obj["status"] != "ok" {
		t.Fatalf("allowed fields missing: %v", obj)
	}

	// Empty field whitelist must not expand access.
	mutateState(db, func(st *domain.IdentityState) {
		for i := range st.Grants {
			if st.Grants[i].Action == "request.read" {
				st.Grants[i].Fields = []string{}
			}
		}
	})
	filtered = svc.FilterReplayResult(context.Background(), "u", "request.read", scope, res)
	if filtered.Status != 403 {
		t.Fatalf("empty fields should deny replay, got %d %s", filtered.Status, string(filtered.Body))
	}

	// Revoked grant denies replay.
	mutateState(db, func(st *domain.IdentityState) {
		for i := range st.Grants {
			if st.Grants[i].Action == "request.read" {
				st.Grants[i].Revoked = true
			}
		}
	})
	filtered = svc.FilterReplayResult(context.Background(), "u", "request.read", scope, res)
	if filtered.Status != 403 {
		t.Fatalf("revoked grant should deny replay, got %d", filtered.Status)
	}
}

func TestSSEPerEventFieldFilterAndImmediateRevocation(t *testing.T) {
	svc, db, mgr := newTestService(t, false, WithStreamRevokeInterval(10*time.Millisecond))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	addSubject(db, "u-sse", "dept-a", true, grantFields("u-sse", "dept-a", "stream", "t-gx", "", []string{"id", "tenantId"}))
	tok := signToken(t, mgr, "u-sse", "u-sse", domain.RoleEnterpriseAdmin, "t-gx")

	// First stream: verify per-event field filtering + tenant filtering.
	wrapped := svc.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fl, _ := w.(http.Flusher)
		_, _ = w.Write([]byte("data: {\"type\":\"request.created\",\"timestamp\":\"t\",\"payload\":{\"id\":\"r1\",\"tenantId\":\"t-gx\",\"cost\":9,\"prompt\":\"secret\"}}\n\n"))
		if fl != nil {
			fl.Flush()
		}
		_, _ = w.Write([]byte("data: {\"type\":\"request.created\",\"timestamp\":\"t\",\"payload\":{\"id\":\"r2\",\"tenantId\":\"t-cmb\"}}\n\n"))
		if fl != nil {
			fl.Flush()
		}
	}))
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/api/v1/stream", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	wrapped.ServeHTTP(rec, req)
	body := rec.Body.String()
	if !strings.Contains(body, "r1") {
		t.Fatalf("own-tenant event missing: %s", body)
	}
	if strings.Contains(body, "r2") {
		t.Fatalf("cross-tenant event leaked: %s", body)
	}
	if strings.Contains(body, "cost") || strings.Contains(body, "secret") || strings.Contains(body, "prompt") {
		t.Fatalf("disallowed/sensitive event fields leaked: %s", body)
	}

	// Second stream: holds open with no extra frames; revocation must disconnect.
	wrote := make(chan struct{})
	done := make(chan struct{})
	blocking := svc.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fl, _ := w.(http.Flusher)
		_, _ = w.Write([]byte("data: {\"type\":\"request.created\",\"timestamp\":\"t\",\"payload\":{\"id\":\"r1\",\"tenantId\":\"t-gx\"}}\n\n"))
		if fl != nil {
			fl.Flush()
		}
		close(wrote)
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
		}
		close(done)
	}))
	rec2 := httptest.NewRecorder()
	req2 := httptest.NewRequest("GET", "/api/v1/stream", nil)
	req2.Header.Set("Authorization", "Bearer "+tok)
	go blocking.ServeHTTP(rec2, req2)
	select {
	case <-wrote:
	case <-time.After(1 * time.Second):
		t.Fatal("stream did not write initial event")
	}
	// Revoke stream grant -> poller must cancel the connection.
	mutateState(db, func(st *domain.IdentityState) {
		for i := range st.Grants {
			if st.Grants[i].Subject == "u-sse" && st.Grants[i].Action == "stream" {
				st.Grants[i].Revoked = true
			}
		}
	})
	select {
	case <-done:
	case <-time.After(1 * time.Second):
		t.Fatal("revocation did not disconnect active SSE subscription")
	}
}

// ---- small test utilities ----

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func platformResult(status int, body any) platform.Result {
	b, _ := json.Marshal(body)
	return platform.Result{Status: status, Body: b}
}