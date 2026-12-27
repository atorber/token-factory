package identity

import (
	"context"
	"net/http"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

const (
	defaultDeptID = "dept-default"

	// Legacy seed subjects and tenants (from backend/internal/store/seed.go).
	// They are referenced only by the explicit demo seed so that the old login
	// and console flows keep working in non-production mode.
	legacyAdminUser = "usr-ops-1"   // platform_admin (admin)
	legacyGuosen    = "usr-ent-gx"  // enterprise_admin, tenant t-gx
	legacyCMB       = "usr-ent-cmb" // enterprise_admin, tenant t-cmb
)

func metadataOf(id string, revision uint64, actor string, createdAt string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: revision, CreatedAt: createdAt, UpdatedAt: createdAt, ActorID: actor}
}

// Bootstrap ensures the default factory exists and, on a fresh database, binds
// the configured first administrator. It is idempotent and must only be invoked
// by integration when a brand-new store is explicitly initialized; it never
// upgrades or grants anything on an existing legacy store.
func (s *Service) Bootstrap(ctx context.Context) error {
	op := platform.Operation{Scope: "identity:bootstrap", Key: "bootstrap", PayloadDigest: "bootstrap-v1"}
	_, err := s.db.Commit(ctx, op, func(tx platform.Tx) (platform.Result, error) {
		st := tx.Identity()
		if st.Factory.ID == domain.DefaultFactoryID {
			return platform.Result{Status: http.StatusOK, Body: marshalBody(st.Factory)}, nil
		}
		now := nowUTC()
		actor := "system"
		st.Factory = domain.Factory{Metadata: metadataOf(domain.DefaultFactoryID, 1, actor, now), Name: "默认工厂"}
		dept := domain.Department{Metadata: metadataOf(defaultDeptID, 1, actor, now), Name: "总部"}
		st.Departments = append(st.Departments, dept)
		tx.Emit(s.event(platform.Event{Type: "DepartmentCreated"}, defaultDeptID, 1, now, ""))
		if s.bootstrapAdmin != "" {
			s.bindAdmin(st, now, actor)
			s.emitSeed(tx, 0, 0, now)
		}
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(st.Factory)}, nil
	})
	return err
}

// bindAdmin grants the configured first administrator the full factory-wide
// admin role. System administrators get no implicit finance/business-data
// rights: only the admin actions are granted here.
func (s *Service) bindAdmin(st *domain.IdentityState, now, actor string) {
	st.Members = append(st.Members, domain.Membership{
		Metadata:   metadataOf("mem-admin", 1, actor, now),
		Subject:    s.bootstrapAdmin,
		Department: defaultDeptID,
		Enabled:    true,
	})
	for _, action := range roleActions["admin"] {
		st.Grants = append(st.Grants, domain.RoleGrant{
			Metadata:   metadataOf("g-admin-"+action, 1, actor, now),
			Subject:    s.bootstrapAdmin,
			Department: defaultDeptID,
			Role:       "admin",
			Action:     action,
			Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID},
			Fields:     fieldsFor(action),
			Effect:     "allow",
			Revoked:    false,
		})
	}
}

// SeedDemoIdentities maps the legacy seed users onto the default factory so the
// old console keeps working in demo/dev mode. It is developer/demo only and
// must not be called in production; production grants come from migration and
// administrator configuration.
func (s *Service) SeedDemoIdentities(ctx context.Context) error {
	op := platform.Operation{Scope: "identity:demo-seed", Key: "demo-seed", PayloadDigest: "demo-seed-v1"}
	_, err := s.db.Commit(ctx, op, func(tx platform.Tx) (platform.Result, error) {
		st := tx.Identity()
		now := nowUTC()
		actor := "system"
		if st.Factory.ID != domain.DefaultFactoryID {
			st.Factory = domain.Factory{Metadata: metadataOf(domain.DefaultFactoryID, 1, actor, now), Name: "默认工厂"}
		}
		hasDept := false
		for _, d := range st.Departments {
			if d.ID == defaultDeptID {
				hasDept = true
				break
			}
		}
		if !hasDept {
			st.Departments = append(st.Departments, domain.Department{Metadata: metadataOf(defaultDeptID, 1, actor, now), Name: "总部"})
		}
		// Factory-wide administrator with legacy console read/export/stream
		// access (non-production only) so old ops flows keep working.
		members, grants := len(st.Members), len(st.Grants)
		seedOpsAdmin(st, now, actor, legacyAdminUser, defaultDeptID)
		// Enterprise tenants: tenant admin + developer + finance, scoped to
		// their own tenant.
		seedTenantPrincipal(st, now, actor, legacyGuosen, "t-gx")
		seedTenantPrincipal(st, now, actor, legacyCMB, "t-cmb")
		s.emitSeed(tx, members, grants, now)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(st.Factory)}, nil
	})
	return err
}

func seedOpsAdmin(st *domain.IdentityState, now, actor, subject, dept string) {
	upsertMember(st, now, actor, subject, dept)
	actions := append(append([]string{}, roleActions["admin"]...), legacyReadActions...)
	for _, action := range dedup(actions) {
		st.Grants = append(st.Grants, domain.RoleGrant{
			Metadata:   metadataOf("g-demo-"+subject+"-"+action, 1, actor, now),
			Subject:    subject,
			Department: dept,
			Role:       "admin",
			Action:     action,
			Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID},
			Fields:     fieldsFor(action),
			Effect:     "allow",
			Revoked:    false,
		})
	}
}

func seedTenantPrincipal(st *domain.IdentityState, now, actor, subject, tenantID string) {
	upsertMember(st, now, actor, subject, defaultDeptID)
	roles := map[string][]string{
		"tenant_admin":   roleActions["tenant_admin"],
		"developer":      roleActions["developer"],
		"tenant_finance": roleActions["tenant_finance"],
	}

	for _, role := range []string{"tenant_admin", "developer", "tenant_finance"} {
		actions := roles[role]
		for _, action := range actions {

			st.Grants = append(st.Grants, domain.RoleGrant{
				Metadata:   metadataOf("g-demo-"+subject+"-"+role+"-"+action, 1, actor, now),
				Subject:    subject,
				Department: defaultDeptID,
				Role:       role,
				Action:     action,
				Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: tenantID},
				Fields:     fieldsFor(action),
				Effect:     "allow",
				Revoked:    false,
			})
		}
	}
}

func upsertMember(st *domain.IdentityState, now, actor, subject, dept string) {
	for i := range st.Members {
		if st.Members[i].Subject == subject && st.Members[i].Department == dept {
			return
		}
	}
	st.Members = append(st.Members, domain.Membership{
		Metadata:   metadataOf("mem-"+subject+"-"+dept, 1, actor, now),
		Subject:    subject,
		Department: dept,
		Enabled:    true,
	})
}

// fieldsFor returns the field whitelist for read actions; write/action-only
// actions get an empty list. In the demo seed the data reads are unrestricted
// (whole fields) by an empty list is reserved for field-less actions, so data
// reads receive a small explicit whitelist of the fields the old console shows.
func fieldsFor(action string) []string {
	switch action {
	case "department.manage", "member.manage", "grant.manage":
		return []string{"id", "factoryId", "revision", "createdAt", "updatedAt", "actorId", "name", "subject", "department", "enabled", "role", "action", "scope", "fields", "effect", "revoked"}
	case "request.read", "usage.read":
		return []string{"id", "tenantId", "tenant", "project", "model", "status", "createdAt", "inputTokens", "outputTokens", "cachedTokens", "billedAmount", "priceVersionId"}
	case "cost.read", "profit.read":
		return []string{"id", "tenantId", "tenant", "project", "model", "costAmount", "billableAmount", "amount", "status", "createdAt"}
	case "bill.read":
		return []string{"id", "period", "tenantId", "tenant", "amount", "status", "issuedAt"}
	default:
		return []string{}
	}
}

func dedup(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

// event builds an identity event envelope with a fresh event id.
func (s *Service) event(base platform.Event, aggregateID string, revision uint64, occurredAt, traceID string) platform.Event {
	base.EventID = newTrace() + "-evt"
	base.SchemaVersion = platform.SchemaVersion
	base.FactoryID = domain.DefaultFactoryID
	base.AggregateID = aggregateID
	base.Revision = revision
	base.OccurredAt = occurredAt
	if traceID == "" {
		traceID = newTrace()
	}
	if base.Payload == nil {
		base.Payload = []byte("{}")
	}
	base.TraceID = traceID
	return base
}

// Seed aggregates also need revision one before a later revocation/update.
func (s *Service) emitSeed(tx platform.Tx, members, grants int, now string) {
	for _, m := range tx.Identity().Members[members:] {
		tx.Emit(s.event(platform.Event{Type: "MembershipChanged"}, m.ID, 1, now, ""))
	}
	for _, g := range tx.Identity().Grants[grants:] {
		tx.Emit(s.event(platform.Event{Type: "RoleGranted"}, g.ID, 1, now, ""))
	}
}
