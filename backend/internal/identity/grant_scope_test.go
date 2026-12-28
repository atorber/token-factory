package identity

import (
	"context"
	"net/http"
	"testing"

	"token-factory/internal/domain"
)

// D-B-01b: the role-grant API may target an existing non-default factory scope.
// A centre administrator can grant actions over its centre's factories; unknown
// factories are rejected (422); a grantor with grant.manage but no centre
// administration cannot grant over a non-default factory (越权 → 403, audited).
func TestGrantNonDefaultFactoryScopeAndAuthority(t *testing.T) {
	svc, _, mgr, h := v2Serve(t, false)
	svc.SetFactoryResolver(func(factoryID string) (string, bool) {
		if factoryID == "factory-x" {
			return "center-x", true
		}
		return "", false
	})
	admin := signToken(t, mgr, legacyAdminUser, "admin", domain.RolePlatformAdmin, "")

	// 1) Centre admin grants a planner inventory.read over an existing non-default
	//    factory → 201 and immediately effective for that factory only.
	rec := v2DoBody(t, h, "POST", "/api/v2/members", admin, map[string]any{
		"subject": "usr-planner", "department": defaultDeptID, "enabled": true, "reason": "计划员",
	}, "Idempotency-Key: nfs-mem-planner")
	if rec.Code != http.StatusCreated && rec.Code != http.StatusConflict {
		t.Fatalf("create member usr-planner: %d %s", rec.Code, rec.Body.String())
	}
	rec = v2DoBody(t, h, "POST", "/api/v2/role-grants", admin, map[string]any{
		"subject": "usr-planner", "department": defaultDeptID, "role": "planner", "action": "inventory.read",
		"scope": domain.Scope{FactoryID: "factory-x"}, "fields": []string{}, "effect": "allow", "reason": "新工厂读授权",
	}, "Idempotency-Key: nfs-1")
	if rec.Code != http.StatusCreated {
		t.Fatalf("non-default factory grant should be 201: %d %s", rec.Code, rec.Body.String())
	}
	if err := svc.Authorize(context.Background(), "usr-planner", "inventory.read", domain.Scope{FactoryID: "factory-x"}, nil); err != nil {
		t.Fatalf("grant should be effective for factory-x: %v", err)
	}
	if err := svc.Authorize(context.Background(), "usr-planner", "inventory.read", domain.Scope{FactoryID: "factory-other"}, nil); err == nil {
		t.Fatal("grant must not extend to another factory")
	}

	// 2) Unknown factory scope → 422 (unknown ownership denied).
	rec = v2DoBody(t, h, "POST", "/api/v2/role-grants", admin, map[string]any{
		"subject": "usr-planner", "department": defaultDeptID, "role": "planner", "action": "inventory.read",
		"scope": domain.Scope{FactoryID: "factory-unknown"}, "fields": []string{}, "effect": "allow", "reason": "未知工厂",
	}, "Idempotency-Key: nfs-2")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("unknown factory grant should be 422: %d %s", rec.Code, rec.Body.String())
	}

	// 3) A grantor with grant.manage but NOT centre.manage cannot grant over a
	//    non-default factory (越权 → 403). First set up the limited grantor.
	rec = v2DoBody(t, h, "POST", "/api/v2/members", admin, map[string]any{
		"subject": "usr-grantor", "department": defaultDeptID, "enabled": true, "reason": "仅授权管理员",
	}, "Idempotency-Key: nfs-mem")
	if rec.Code != http.StatusCreated && rec.Code != http.StatusConflict {
		t.Fatalf("create member usr-grantor: %d %s", rec.Code, rec.Body.String())
	}
	rec = v2DoBody(t, h, "POST", "/api/v2/role-grants", admin, map[string]any{
		"subject": "usr-grantor", "department": defaultDeptID, "role": "admin", "action": "grant.manage",
		"scope": domain.Scope{FactoryID: domain.DefaultFactoryID}, "fields": []string{}, "effect": "allow", "reason": "仅授权管理",
	}, "Idempotency-Key: nfs-gm")
	if rec.Code != http.StatusCreated {
		t.Fatalf("grant grant.manage: %d %s", rec.Code, rec.Body.String())
	}
	grantor := signToken(t, mgr, "usr-grantor", "grantor", domain.RolePlatformAdmin, "")
	rec = v2DoBody(t, h, "POST", "/api/v2/role-grants", grantor, map[string]any{
		"subject": "usr-planner", "department": defaultDeptID, "role": "planner", "action": "inventory.read",
		"scope": domain.Scope{FactoryID: "factory-x"}, "fields": []string{}, "effect": "allow", "reason": "越权授予",
	}, "Idempotency-Key: nfs-3")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("non-centre-admin grant over non-default factory should be 403: %d %s", rec.Code, rec.Body.String())
	}
}