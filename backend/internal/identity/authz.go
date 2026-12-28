package identity

import (
	"context"
	"errors"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
)

// ErrForbidden is returned when a subject may not perform the action over the
// requested scope and fields (default deny).
var ErrForbidden = errors.New("forbidden")

// scopeMatches reports whether a grant's scope covers the requested scope.
// factoryId must be equal; an empty tenantId/projectId/resourceId on the grant
// means "any within the allowed parent" (wildcard).
func scopeMatches(g, want domain.Scope) bool {
	if g.FactoryID != want.FactoryID {
		return false
	}
	if g.TenantID != "" && g.TenantID != want.TenantID {
		return false
	}
	if g.ProjectID != "" && g.ProjectID != want.ProjectID {
		return false
	}
	if g.ResourceID != "" && g.ResourceID != want.ResourceID {
		return false
	}
	return true
}

// matchGrants returns the allow/deny grants that currently apply to
// (subject, action, scope) within st: grant not revoked, subject holds an
// enabled membership in the grant's department, action and scope match.
func matchGrants(st domain.IdentityState, subject, action string, scope domain.Scope) (allow, deny []domain.RoleGrant) {
	return matchGrantsWith(st, subject, action, scope, scopeMatches)
}

// scopeMatchesTop ignores project/resource narrowing on the grant. It is used
// for request-level list authorization so a project/resource-scoped grant can
// call a list endpoint and per-row filtering then narrows the rows.
func scopeMatchesTop(g, want domain.Scope) bool {
	if g.FactoryID != want.FactoryID {
		return false
	}
	if g.TenantID != "" && g.TenantID != want.TenantID {
		return false
	}
	return true
}

func matchGrantsWith(st domain.IdentityState, subject, action string, scope domain.Scope, match func(g, want domain.Scope) bool) (allow, deny []domain.RoleGrant) {
	enabled := make(map[string]bool)
	for _, m := range st.Members {
		if m.Subject == subject && m.Enabled {
			enabled[m.Department] = true
		}
	}
	for _, g := range st.Grants {
		if g.Revoked || g.Subject != subject || g.Action != action {
			continue
		}
		if !enabled[g.Department] {
			continue
		}
		if !match(g.Scope, scope) {
			continue
		}
		if g.Effect == "deny" {
			deny = append(deny, g)
		} else {
			allow = append(allow, g)
		}
	}
	return allow, deny
}

func authorizeStateTop(st domain.IdentityState, subject, action string, scope domain.Scope, fields []string) error {
	allow, deny := matchGrantsWith(st, subject, action, scope, scopeMatchesTop)
	return authorizeGrants(allow, deny, fields)
}

func fieldsStateTop(st domain.IdentityState, subject, action string, scope domain.Scope) (fields []string, whole bool, ok bool) {
	allow, deny := matchGrantsWith(st, subject, action, scope, scopeMatchesTop)
	return fieldsForGrants(allow, deny, action)
}

// authorizeState evaluates the authorization policy purely against a state
// snapshot so it can be re-checked inside a write transaction.
func authorizeState(st domain.IdentityState, subject, action string, scope domain.Scope, fields []string) error {
	allow, deny := matchGrants(st, subject, action, scope)
	return authorizeGrants(allow, deny, fields)
}

func authorizeGrants(allow, deny []domain.RoleGrant, fields []string) error {
	if len(allow) == 0 {
		return ErrForbidden
	}
	for _, g := range deny {
		if len(g.Fields) == 0 {
			return ErrForbidden // whole-action deny
		}
	}
	allowed := unionFields(allow)
	for _, d := range deny {
		for _, f := range d.Fields {
			delete(allowed, f)
		}
	}
	for _, f := range fields {
		if _, ok := allowed[f]; !ok {
			return ErrForbidden
		}
	}
	return nil
}

// fieldBearingActions are the data-read actions whose grants carry an explicit
// visible-field whitelist. Per the contract, an empty fields list on these
// actions means "no fields visible" and MUST NOT expand to all fields; only
// field-less action grants treat an empty list as a whole-action grant.
var fieldBearingActions = map[string]struct{}{
	"request.read": {}, "usage.read": {}, "cost.read": {}, "profit.read": {}, "bill.read": {},
}

func isFieldBearingAction(action string) bool {
	_, ok := fieldBearingActions[action]
	return ok
}

// unionFields merges the visible-field whitelists across allow grants for the
// same object+action. A field-less action grant contributes no fields.
func unionFields(grants []domain.RoleGrant) map[string]struct{} {
	out := make(map[string]struct{})
	for _, g := range grants {
		for _, f := range g.Fields {
			out[f] = struct{}{}
		}
	}
	return out
}

// Authorize implements platform.Authorizer against the latest committed state.
// When the caller is tenant-bound (token carries a non-ops tid, injected by
// Wrap / the request resolvers) and the handler passes a scope without tenantId
// ("不适用"), the request scope is evaluated inside the caller's own tenant so
// tenant-scoped grants match while factory-wide grants keep their wildcard
// semantics (M0-CONTRACTS: "企业必须指定租户，其余空串表示该层不适用或全选").
func (s *Service) Authorize(ctx context.Context, subject, action string, scope domain.Scope, fields []string) error {
	if scope.TenantID == "" {
		if t := auth.TenantScope(ctx); t != "" {
			scope.TenantID = t
		}
	}
	var err error
	s.db.ReadIdentity(func(st domain.IdentityState) {
		err = authorizeState(st, subject, action, scope, fields)
	})
	return err
}

// AllowedFields returns the field whitelist a subject may access for an action
// over a scope. whole=true means a field-less grant allows the action without
// any per-field restriction; ok=false means the action is not permitted.
func (s *Service) AllowedFields(subject, action string, scope domain.Scope) (fields []string, whole bool, ok bool) {
	s.db.ReadIdentity(func(st domain.IdentityState) {
		fields, whole, ok = fieldsState(st, subject, action, scope)
	})
	return fields, whole, ok
}

func fieldsState(st domain.IdentityState, subject, action string, scope domain.Scope) (fields []string, whole bool, ok bool) {
	allow, deny := matchGrants(st, subject, action, scope)
	return fieldsForGrants(allow, deny, action)
}

func fieldsForGrants(allow, deny []domain.RoleGrant, action string) (fields []string, whole bool, ok bool) {
	if len(allow) == 0 {
		return nil, false, false
	}
	for _, g := range deny {
		if len(g.Fields) == 0 {
			return nil, false, false // deny with empty fields blocks the whole action
		}
	}
	set := make(map[string]struct{})
	for _, g := range allow {
		if len(g.Fields) == 0 && !isFieldBearingAction(action) {
			whole = true
		}
		for _, f := range g.Fields {
			set[f] = struct{}{}
		}
	}
	for _, d := range deny {
		for _, f := range d.Fields {
			delete(set, f)
		}
	}
	if whole {
		return nil, true, true
	}
	out := make([]string, 0, len(set))
	for f := range set {
		out = append(out, f)
	}
	return out, false, len(out) > 0
}

// CanManageKey is also used inside a legacy write transaction, where taking
// another snapshot could authorize the command against a different revision.
func CanManageKey(st domain.IdentityState, subject, tenant, project string) bool {
	return tenant != "" && authorizeState(st, subject, "key.manage", domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: tenant, ProjectID: project}, nil) == nil
}
