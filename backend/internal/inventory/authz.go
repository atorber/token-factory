package inventory

import (
	"sync"

	"token-factory/internal/domain"
)

// Grant is one authorization grant (mirrors domain.RoleGrant's allow/deny/revoked
// and field whitelist semantics without depending on the identity store).
type Grant struct {
	Subject string
	Action  string
	Scope   domain.Scope
	Fields  []string
	Effect  string // "allow" | "deny"
	Revoked bool
}

// GrantAuthorizer is a small in-memory Authorizer used by tests and demos. Its
// semantics mirror the identity service: default deny; a deny grant with empty
// fields blocks the whole action; field-bearing checks require the requested
// field to be in the allow union; a revoked grant no longer applies. Empty
// grant.FactoryID is a wildcard over factories (platform-scope actions).
type GrantAuthorizer struct {
	mu     sync.RWMutex
	grants []*Grant
}

// NewGrantAuthorizer returns an empty (default-deny) authorizer.
func NewGrantAuthorizer() *GrantAuthorizer { return &GrantAuthorizer{} }

// Allow adds an allow grant and returns it (so tests can revoke it later).
func (g *GrantAuthorizer) Allow(subject, action string, scope domain.Scope, fields ...string) *Grant {
	g.mu.Lock()
	defer g.mu.Unlock()
	grant := &Grant{Subject: subject, Action: action, Scope: scope, Fields: fields, Effect: "allow"}
	g.grants = append(g.grants, grant)
	return grant
}

// Deny adds a deny grant (empty fields = whole-action deny).
func (g *GrantAuthorizer) Deny(subject, action string, scope domain.Scope, fields ...string) *Grant {
	g.mu.Lock()
	defer g.mu.Unlock()
	grant := &Grant{Subject: subject, Action: action, Scope: scope, Fields: fields, Effect: "deny"}
	g.grants = append(g.grants, grant)
	return grant
}

// Revoke marks a grant revoked (subsequent checks deny).
func (g *GrantAuthorizer) Revoke(grant *Grant) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if grant != nil {
		grant.Revoked = true
	}
}

// RevokeAction revokes all live grants for (subject, action) and returns how
// many were revoked.
func (g *GrantAuthorizer) RevokeAction(subject, action string) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	n := 0
	for _, grant := range g.grants {
		if !grant.Revoked && grant.Subject == subject && grant.Action == action {
			grant.Revoked = true
			n++
		}
	}
	return n
}

func scopeCovers(grant domain.Scope, want domain.Scope) bool {
	if grant.FactoryID != "" && grant.FactoryID != want.FactoryID {
		return false
	}
	if grant.TenantID != "" && grant.TenantID != want.TenantID {
		return false
	}
	if grant.ProjectID != "" && grant.ProjectID != want.ProjectID {
		return false
	}
	if grant.ResourceID != "" && grant.ResourceID != want.ResourceID {
		return false
	}
	return true
}

// Authorize implements Authorizer.
func (g *GrantAuthorizer) Authorize(subject, action string, scope domain.Scope, fields []string) error {
	g.mu.RLock()
	defer g.mu.RUnlock()
	whole := false
	allowed := map[string]bool{}
	haveAllow := false
	for _, grant := range g.grants {
		if grant.Revoked || grant.Subject != subject || grant.Action != action {
			continue
		}
		if !scopeCovers(grant.Scope, scope) {
			continue
		}
		if grant.Effect == "deny" {
			if len(grant.Fields) == 0 {
				return ErrForbidden
			}
			for _, f := range grant.Fields {
				delete(allowed, f)
			}
			continue
		}
		haveAllow = true
		if len(grant.Fields) == 0 {
			whole = true
		}
		for _, f := range grant.Fields {
			allowed[f] = true
		}
	}
	if !haveAllow {
		return ErrForbidden
	}
	for _, f := range fields {
		if whole {
			continue
		}
		if !allowed[f] {
			return ErrForbidden
		}
	}
	return nil
}
