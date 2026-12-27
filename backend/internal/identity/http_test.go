package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
)

func v2Serve(t *testing.T, production bool) (*Service, *memStore, *auth.Manager, http.Handler) {
	t.Helper()
	svc, db, mgr := newTestService(t, production)
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := svc.SeedDemoIdentities(context.Background()); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	svc.Register(mux)
	return svc, db, mgr, mux
}

func v2Do(t *testing.T, h http.Handler, method, path, token string, idemMatches ...string) *httptest.ResponseRecorder {
	t.Helper()
	return v2DoBody(t, h, method, path, token, nil, idemMatches...)
}

func v2DoBody(t *testing.T, h http.Handler, method, path, token string, body any, idemMatches ...string) *httptest.ResponseRecorder {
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
	for _, kv := range idemMatches {
		// kv is "Idempotency-Key: k" or "If-Match: \"1\""
		i := bytes.IndexByte([]byte(kv), ':')
		k := kv[:i]
		v := kv[i+2:]
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestMeAndFactories(t *testing.T) {
	_, _, mgr, h := v2Serve(t, false)
	admin := signToken(t, mgr, legacyAdminUser, "admin", domain.RolePlatformAdmin, "")

	rec := v2Do(t, h, "GET", "/api/v2/me", admin)
	if rec.Code != http.StatusOK {
		t.Fatalf("me: %d %s", rec.Code, rec.Body.String())
	}
	var me struct {
		Subject   string             `json:"subject"`
		FactoryID string             `json:"factoryId"`
		Members   []domain.Membership `json:"members"`
		Grants    []domain.RoleGrant  `json:"grants"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &me)
	if me.Subject != legacyAdminUser || me.FactoryID != domain.DefaultFactoryID {
		t.Fatalf("unexpected me: %+v", me)
	}
	if len(me.Grants) == 0 {
		t.Fatal("expected non-empty grants in /me")
	}

	rec = v2Do(t, h, "GET", "/api/v2/factories", admin)
	if rec.Code != http.StatusOK {
		t.Fatalf("factories: %d %s", rec.Code, rec.Body.String())
	}
	var fl struct {
		Items []domain.Factory `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &fl)
	if len(fl.Items) != 1 || fl.Items[0].ID != domain.DefaultFactoryID {
		t.Fatalf("factories: %s", rec.Body.String())
	}
}

func TestDepartmentCRUDAndIdempotency(t *testing.T) {
	_, _, mgr, h := v2Serve(t, false)
	admin := signToken(t, mgr, legacyAdminUser, "admin", domain.RolePlatformAdmin, "")

	// Missing reason -> 422
	rec := v2DoBody(t, h, "POST", "/api/v2/departments", admin, map[string]string{"name": "研发"}, "Idempotency-Key: k1")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("missing reason should be 422, got %d %s", rec.Code, rec.Body.String())
	}
	assertErrorCode(t, rec, "INVALID_ARGUMENT")

	// Missing Idempotency-Key -> 422
	rec = v2DoBody(t, h, "POST", "/api/v2/departments", admin, map[string]string{"name": "研发", "reason": "成立"})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("missing idem key should be 422: %d", rec.Code)
	}

	// Unknown field -> 422
	rec = v2DoBody(t, h, "POST", "/api/v2/departments", admin, map[string]any{"name": "研发", "reason": "成立", "extra": 1}, "Idempotency-Key: k1")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("unknown field should be 422: %d %s", rec.Code, rec.Body.String())
	}

	// Create -> 201
	rec = v2DoBody(t, h, "POST", "/api/v2/departments", admin, map[string]string{"name": "研发", "reason": "成立"}, "Idempotency-Key: k-create")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	var created domain.Department
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	if created.ID == "" || created.Revision != 1 || created.Name != "研发" {
		t.Fatalf("bad department: %s", rec.Body.String())
	}

	// Replay same key+body -> 201 same id
	replay := v2DoBody(t, h, "POST", "/api/v2/departments", admin, map[string]string{"name": "研发", "reason": "成立"}, "Idempotency-Key: k-create")
	if replay.Code != http.StatusCreated {
		t.Fatalf("replay should replay 201: %d", replay.Code)
	}
	var replayed domain.Department
	_ = json.Unmarshal(replay.Body.Bytes(), &replayed)
	if replayed.ID != created.ID {
		t.Fatalf("replay should return original object id, got %s vs %s", replayed.ID, created.ID)
	}

	// Same key, different body -> 409 IDEMPOTENCY_CONFLICT
	conflict := v2DoBody(t, h, "POST", "/api/v2/departments", admin, map[string]string{"name": "市场部", "reason": "成立"}, "Idempotency-Key: k-create")
	if conflict.Code != http.StatusConflict {
		t.Fatalf("idempotency conflict should be 409: %d %s", conflict.Code, conflict.Body.String())
	}
	assertErrorCode(t, conflict, "IDEMPOTENCY_CONFLICT")

	// List -> 200, contains created
	rec = v2Do(t, h, "GET", "/api/v2/departments", admin)
	if rec.Code != http.StatusOK {
		t.Fatalf("list: %d", rec.Code)
	}
}

func TestMembersAndGrantsFlow(t *testing.T) {
	svc, _, mgr, h := v2Serve(t, false)
	admin := signToken(t, mgr, legacyAdminUser, "admin", domain.RolePlatformAdmin, "")

	// Create a member for a new subject in the default department.
	rec := v2DoBody(t, h, "POST", "/api/v2/members", admin, map[string]any{"subject": "usr-new", "department": defaultDeptID, "enabled": true, "reason": "入组"}, "Idempotency-Key: mk1")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create member: %d %s", rec.Code, rec.Body.String())
	}
	var mem domain.Membership
	_ = json.Unmarshal(rec.Body.Bytes(), &mem)

	// Duplicate membership -> 409 DUPLICATE
	rec = v2DoBody(t, h, "POST", "/api/v2/members", admin, map[string]any{"subject": "usr-new", "department": defaultDeptID, "enabled": true, "reason": "重复"}, "Idempotency-Key: mk2")
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate should be 409: %d %s", rec.Code, rec.Body.String())
	}
	assertErrorCode(t, rec, "DUPLICATE")

	// PATCH with stale If-Match -> 409 REVISION_CONFLICT
	rec = v2DoBody(t, h, "PATCH", "/api/v2/members/"+mem.ID, admin, map[string]any{"enabled": false, "reason": "离组"}, "Idempotency-Key: mk3", "If-Match: \"99\"")
	if rec.Code != http.StatusConflict {
		t.Fatalf("stale if-match should be 409: %d %s", rec.Code, rec.Body.String())
	}
	assertErrorCode(t, rec, "REVISION_CONFLICT")

	// Grant developer invoke to the new subject scoped to t-gx.
	scope := domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}
	rec = v2DoBody(t, h, "POST", "/api/v2/role-grants", admin, map[string]any{
		"subject": "usr-new", "department": defaultDeptID, "role": "developer", "action": "invoke",
		"scope": scope, "fields": []string{}, "effect": "allow", "reason": "开通调用权限",
	}, "Idempotency-Key: gk1")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create grant: %d %s", rec.Code, rec.Body.String())
	}
	var grant domain.RoleGrant
	_ = json.Unmarshal(rec.Body.Bytes(), &grant)
	if grant.Revoked || grant.Action != "invoke" {
		t.Fatalf("bad grant: %s", rec.Body.String())
	}

	// The grant is immediately effective for usr-new's invoke.
	if err := svc.Authorize(context.Background(), "usr-new", "invoke", scope, nil); err != nil {
		t.Fatalf("grant should take effect immediately: %v", err)
	}

	// Granting an action the role cannot carry -> 422.
	rec = v2DoBody(t, h, "POST", "/api/v2/role-grants", admin, map[string]any{
		"subject": "usr-new", "department": defaultDeptID, "role": "developer", "action": "bill.close",
		"scope": scope, "fields": []string{}, "effect": "allow", "reason": "越权动作",
	}, "Idempotency-Key: gk2")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("role-action violation should be 422: %d %s", rec.Code, rec.Body.String())
	}

	// GET specific grant + revoke it.
	rec = v2Do(t, h, "GET", "/api/v2/role-grants/"+grant.ID, admin)
	if rec.Code != http.StatusOK {
		t.Fatalf("get grant: %d", rec.Code)
	}
	rec = v2DoBody(t, h, "DELETE", "/api/v2/role-grants/"+grant.ID, admin, map[string]string{"reason": "调岗"}, "Idempotency-Key: gk3", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("revoke grant: %d %s", rec.Code, rec.Body.String())
	}
	var revoked domain.RoleGrant
	_ = json.Unmarshal(rec.Body.Bytes(), &revoked)
	if !revoked.Revoked || revoked.Revision != 2 {
		t.Fatalf("revoke should set revoked=true revision=2: %s", rec.Body.String())
	}

	// Revocation is immediate.
	if err := svc.Authorize(context.Background(), "usr-new", "invoke", scope, nil); err == nil {
		t.Fatal("revocation must take effect immediately")
	}

	// Audits recorded.
	rec = v2Do(t, h, "GET", "/api/v2/audits", admin)
	if rec.Code != http.StatusOK {
		t.Fatalf("audits: %d %s", rec.Code, rec.Body.String())
	}
	var audits struct {
		Items []domain.AuditEntry `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &audits)
	if len(audits.Items) == 0 {
		t.Fatal("expected audit entries")
	}
	foundGrantRevoke := false
	for _, a := range audits.Items {
		if a.Action == "grant.revoke" {
			if a.Before == nil || a.After == nil {
				t.Fatal("audit before/after missing")
			}
			foundGrantRevoke = true
		}
	}
	if !foundGrantRevoke {
		t.Fatal("grant.revoke audit entry missing")
	}
}

func TestSelfEscalationDenied(t *testing.T) {
	_, _, mgr, h := v2Serve(t, false)
	admin := signToken(t, mgr, legacyAdminUser, "admin", domain.RolePlatformAdmin, "")
	// admin cannot grant itself finance/export rights it does not hold via the
	// admin role (admin demo seed also holds legacy reads, so use price.publish
	// which is commerce-only and never held by the demo admin).
	rec := v2DoBody(t, h, "POST", "/api/v2/role-grants", admin, map[string]any{
		"subject": legacyAdminUser, "department": defaultDeptID, "role": "commerce", "action": "price.publish",
		"scope": domain.Scope{FactoryID: domain.DefaultFactoryID}, "fields": []string{}, "effect": "allow", "reason": "自授价格权",
	}, "Idempotency-Key: self-1")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("self-escalation should be 403: %d %s", rec.Code, rec.Body.String())
	}
	assertErrorCode(t, rec, "FORBIDDEN")
}

func TestStatusCodeAndErrorBody(t *testing.T) {
	_, _, mgr, h := v2Serve(t, false)
	admin := signToken(t, mgr, legacyAdminUser, "admin", domain.RolePlatformAdmin, "")
	guosen := signToken(t, mgr, legacyGuosen, "guosen", domain.RoleEnterpriseAdmin, "t-gx")

	// 401 without token
	rec := v2Do(t, h, "GET", "/api/v2/me", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("no token should be 401: %d", rec.Code)
	}
	assertErrorCode(t, rec, "UNAUTHENTICATED")

	// 403 for tenant principal on management endpoint
	rec = v2Do(t, h, "GET", "/api/v2/departments", guosen)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("guosen departments should be 403: %d", rec.Code)
	}
	assertErrorCode(t, rec, "FORBIDDEN")

	// 404 for unknown grant
	rec = v2Do(t, h, "GET", "/api/v2/role-grants/does-not-exist", admin)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown grant should be 404: %d", rec.Code)
	}
	assertErrorCode(t, rec, "NOT_FOUND")

	// 422 for bad limit
	rec = v2Do(t, h, "GET", "/api/v2/departments?limit=999", admin)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("bad limit should be 422: %d", rec.Code)
	}
}

func assertErrorCode(t *testing.T, rec *httptest.ResponseRecorder, want string) {
	t.Helper()
	var e struct {
		Code    string         `json:"code"`
		Details map[string]any `json:"details"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatalf("error body not JSON: %q", rec.Body.String())
	}
	if e.Code != want {
		t.Fatalf("error code = %q, want %q (body %s)", e.Code, want, rec.Body.String())
	}
}