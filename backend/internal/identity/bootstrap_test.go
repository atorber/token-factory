package identity

import (
	"context"
	"testing"

	"token-factory/internal/domain"
)

func TestBootstrapCreatesDefaultFactory(t *testing.T) {
	svc, db, _ := newTestService(t, false, WithBootstrapAdmin("admin-subject", "首位管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	db.ReadIdentity(func(st domain.IdentityState) {
		if st.Factory.ID != domain.DefaultFactoryID {
			t.Fatalf("default factory not created: %+v", st.Factory)
		}
		if st.Factory.Name == "" {
			t.Fatal("factory name empty")
		}
		foundDept := false
		for _, d := range st.Departments {
			if d.ID == defaultDeptID {
				foundDept = true
			}
		}
		if !foundDept {
			t.Fatal("default department missing")
		}
		// The bootstrap admin should hold the full admin role, nothing more.
		gotActions := map[string]bool{}
		for _, g := range st.Grants {
			if g.Subject == "admin-subject" {
				gotActions[g.Action] = true
			}
		}
		if len(gotActions) != len(roleActions["admin"]) {
			t.Fatalf("admin got %d actions, want %d (no implicit finance rights)", len(gotActions), len(roleActions["admin"]))
		}
		if gotActions["profit.read"] || gotActions["bill.read"] {
			t.Fatal("bootstrap admin must not hold finance actions")
		}
	})
	// Idempotent.
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatalf("second bootstrap: %v", err)
	}
}

func TestBootstrapNeverUpgradesExistingStore(t *testing.T) {
	svc, db, _ := newTestService(t, false, WithBootstrapAdmin("admin-subject", "首位管理员"))
	seedState(db, domain.IdentityState{
		Factory: domain.Factory{Metadata: metadataOf(domain.DefaultFactoryID, 9, "old", nowUTC()), Name: "旧工厂"},
		// No departments, no grants — but the factory already exists.
	})
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	db.ReadIdentity(func(st domain.IdentityState) {
		if len(st.Grants) != 0 || len(st.Members) != 0 {
			t.Fatal("bootstrap must not add grants/members to an existing store")
		}
		if st.Factory.Revision != 9 {
			t.Fatal("existing factory must be left untouched")
		}
	})
}

func TestSeedDemoIdentitiesMapsLegacyUsers(t *testing.T) {
	svc, db, _ := newTestService(t, false)
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	if err := svc.SeedDemoIdentities(context.Background()); err != nil {
		t.Fatalf("seed demo: %v", err)
	}
	db.ReadIdentity(func(st domain.IdentityState) {
		subjects := map[string]bool{}
		for _, m := range st.Members {
			subjects[m.Subject] = true
		}
		for _, want := range []string{legacyAdminUser, legacyGuosen, legacyCMB} {
			if !subjects[want] {
				t.Fatalf("legacy subject %s not mapped", want)
			}
		}
		// Guosen is tenant-scoped: request.read must only cover t-gx.
		seen := false
		for _, g := range st.Grants {
			if g.Subject == legacyGuosen && g.Action == "request.read" {
				seen = true
				if g.Scope.TenantID != "t-gx" {
					t.Fatalf("guosen request.read scope = %q, want t-gx", g.Scope.TenantID)
				}
			}
		}
		if !seen {
			t.Fatal("guosen developer grant missing")
		}
		// The factory admin has factory-wide stream (wildcard tenant).
		for _, g := range st.Grants {
			if g.Subject == legacyAdminUser && g.Action == "stream" {
				if g.Scope.TenantID != "" {
					t.Fatal("admin stream grant should be factory-wide (empty tenant)")
				}
			}
		}
	})
}

func TestLegacyUserTenantIsolation(t *testing.T) {
	svc, _, _ := newTestService(t, false)
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := svc.SeedDemoIdentities(context.Background()); err != nil {
		t.Fatal(err)
	}
	// guosen may read its own tenant, not cmb's.
	if err := svc.Authorize(context.Background(), legacyGuosen, "request.read",
		domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, nil); err != nil {
		t.Fatalf("guosen own-tenant read: %v", err)
	}
	if err := svc.Authorize(context.Background(), legacyGuosen, "request.read",
		domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-cmb"}, nil); err == nil {
		t.Fatal("guosen must not read cmb tenant")
	}
}