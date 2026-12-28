package identity

import (
	"context"
	"testing"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
)

// Tenant-bound callers are authorized inside their own tenant when handlers
// pass an empty tenantId scope ("不适用"), while factory-wide grants retain
// wildcard semantics and other tenants' scopes stay denied (M0-CONTRACTS).
func TestAuthorizeResolvesTenantScopeFromClaims(t *testing.T) {
	svc, db, _ := newTestService(t, false)
	st := baseState()
	g := mkGrant("u1", "dept-a", "bill.read", "t-gx", []string{"id", "amount"}, "allow")
	wide := mkGrant("u2", "dept-a", "bill.read", "", []string{"id", "amount"}, "allow")
	st.Grants = []domain.RoleGrant{g, wide}
	seedState(db, st)

	gxCtx := auth.WithClaims(context.Background(), &auth.Claims{UserID: "u1", Role: domain.RoleDeveloper, TenantID: "t-gx"})
	cmbCtx := auth.WithClaims(context.Background(), &auth.Claims{UserID: "u1", Role: domain.RoleDeveloper, TenantID: "t-cmb"})

	if err := svc.Authorize(gxCtx, "u1", "bill.read", domain.Scope{FactoryID: domain.DefaultFactoryID}, []string{"id"}); err != nil {
		t.Fatalf("tenant grant should match empty request tenant inside caller tenant: %v", err)
	}
	if err := svc.Authorize(cmbCtx, "u1", "bill.read", domain.Scope{FactoryID: domain.DefaultFactoryID}, []string{"id"}); err == nil {
		t.Fatalf("tenant t-gx grant must not match t-cmb caller")
	}
	// An explicit cross-tenant request scope is still rejected.
	if err := svc.Authorize(gxCtx, "u1", "bill.read", domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-cmb"}, []string{"id"}); err == nil {
		t.Fatalf("explicit cross-tenant scope must be denied")
	}
	// Factory-wide grant matches a tenant-bound caller (wildcard).
	wideCtx := auth.WithClaims(context.Background(), &auth.Claims{UserID: "u2", Role: domain.RoleDeveloper, TenantID: "t-cmb"})
	if err := svc.Authorize(wideCtx, "u2", "bill.read", domain.Scope{FactoryID: domain.DefaultFactoryID}, []string{"id"}); err != nil {
		t.Fatalf("factory-wide grant should match tenant-bound caller: %v", err)
	}
	// Platform ops stays factory-wide (empty tenant scope; no implicit grant).
	opsCtx := auth.WithClaims(context.Background(), &auth.Claims{UserID: "u1", Role: domain.RolePlatformAdmin, TenantID: "t-gx"})
	if auth.TenantScope(opsCtx) != "" {
		t.Fatalf("platform ops must not be tenant-bound: %q", auth.TenantScope(opsCtx))
	}
}
