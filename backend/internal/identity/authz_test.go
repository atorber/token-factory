package identity

import (
	"context"
	"testing"

	"token-factory/internal/domain"
)

func seedState(db *memStore, st domain.IdentityState) {
	db.mu.Lock()
	db.state = st
	db.mu.Unlock()
}

func mkGrant(subject, dept, action string, tenant string, fields []string, effect string) domain.RoleGrant {
	return domain.RoleGrant{
		Metadata:   metadataOf("g-"+subject+"-"+action+"-"+tenant, 1, "u0", nowUTC()),
		Subject:    subject,
		Department: dept,
		Role:       "developer",
		Action:     action,
		Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: tenant},
		Fields:     fields,
		Effect:     effect,
		Revoked:    false,
	}
}

func baseState() domain.IdentityState {
	now := nowUTC()
	return domain.IdentityState{
		Factory: domain.Factory{Metadata: metadataOf(domain.DefaultFactoryID, 1, "system", now), Name: "默认工厂"},
		Departments: []domain.Department{
			{Metadata: metadataOf("dept-a", 1, "system", now), Name: "A"},
		},
		Members: []domain.Membership{
			{Metadata: metadataOf("mem-u1", 1, "system", now), Subject: "u1", Department: "dept-a", Enabled: true},
			{Metadata: metadataOf("mem-u2", 1, "system", now), Subject: "u2", Department: "dept-a", Enabled: true},
		},
	}
}

func TestAuthorizeTenantScoped(t *testing.T) {
	svc, db, _ := newTestService(t, false)
	st := baseState()
	st.Grants = []domain.RoleGrant{
		mkGrant("u1", "dept-a", "request.read", "t-gx", []string{"id", "status"}, "allow"),
	}
	seedState(db, st)

	ca := func(tenant string, fields []string) error {
		return svc.Authorize(context.Background(), "u1", "request.read", domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: tenant}, fields)
	}
	if err := ca("t-gx", nil); err != nil {
		t.Fatalf("same-tenant read should pass: %v", err)
	}
	if err := ca("t-gx", []string{"id"}); err != nil {
		t.Fatalf("allowed field should pass: %v", err)
	}
	if err := ca("t-cmb", nil); err == nil {
		t.Fatal("cross-tenant read should be denied")
	}
	if err := ca("t-gx", []string{"cost"}); err == nil {
		t.Fatal("disallowed field should be denied")
	}
}

func TestAuthorizeDenyPriority(t *testing.T) {
	svc, db, _ := newTestService(t, false)
	st := baseState()
	st.Grants = []domain.RoleGrant{
		mkGrant("u1", "dept-a", "request.read", "t-gx", []string{"id", "cost", "status"}, "allow"),
		mkGrant("u1", "dept-a", "request.read", "t-gx", []string{"cost"}, "deny"),
	}
	seedState(db, st)

	err := svc.Authorize(context.Background(), "u1", "request.read", domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, []string{"id"})
	if err != nil {
		t.Fatalf("non-denied field should pass: %v", err)
	}
	if err := svc.Authorize(context.Background(), "u1", "request.read", domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, []string{"cost"}); err == nil {
		t.Fatal("deny field should block")
	}
}

func TestAuthorizeWholeActionDeny(t *testing.T) {
	svc, db, _ := newTestService(t, false)
	st := baseState()
	st.Grants = []domain.RoleGrant{
		mkGrant("u1", "dept-a", "export", "t-gx", nil, "allow"),
		mkGrant("u1", "dept-a", "export", "t-gx", []string{}, "deny"),
	}
	seedState(db, st)
	if err := svc.Authorize(context.Background(), "u1", "export", domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, nil); err == nil {
		t.Fatal("whole-action deny must take priority")
	}
}

func TestAuthorizeMembershipDisabled(t *testing.T) {
	svc, db, _ := newTestService(t, false)
	st := baseState()
	st.Members[0].Enabled = false // u1 disabled
	st.Grants = []domain.RoleGrant{mkGrant("u1", "dept-a", "invoke", "t-gx", nil, "allow")}
	seedState(db, st)
	if err := svc.Authorize(context.Background(), "u1", "invoke", domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, nil); err == nil {
		t.Fatal("disabled membership must invalidate grants")
	}
}

func TestAuthorizeRevokedGrantIgnored(t *testing.T) {
	svc, db, _ := newTestService(t, false)
	st := baseState()
	g := mkGrant("u1", "dept-a", "invoke", "t-gx", nil, "allow")
	g.Revoked = true
	st.Grants = []domain.RoleGrant{g}
	seedState(db, st)
	if err := svc.Authorize(context.Background(), "u1", "invoke", domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, nil); err == nil {
		t.Fatal("revoked grant must not participate")
	}
}

func TestAllowedFieldsAndScopeNotStitched(t *testing.T) {
	svc, db, _ := newTestService(t, false)
	st := baseState()
	st.Grants = []domain.RoleGrant{
		mkGrant("u1", "dept-a", "request.read", "t-gx", []string{"id", "status"}, "allow"),
		mkGrant("u1", "dept-a", "request.read", "t-cmb", []string{"id", "cost"}, "allow"),
	}
	seedState(db, st)
	fields, whole, ok := svc.AllowedFields("u1", "request.read", domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-cmb"})
	if !ok || whole {
		t.Fatalf("expected field-scoped allow, got ok=%v whole=%v", ok, whole)
	}
	// Scope must NOT be stitched across grants: only t-cmb's fields apply.
	if len(fields) != 2 || fields[0] != "id" && fields[0] != "cost" {
		t.Fatalf("unexpected field union: %v", fields)
	}
	for _, f := range fields {
		if f != "id" && f != "cost" {
			t.Fatalf("unexpected field %q (must not stitch t-gx fields)", f)
		}
	}
}
