package production

import (
	"errors"

	"token-factory/internal/domain"
)

// errForbidden is returned when a subject may not perform an action over a
// scope. M1 read/write actions are non-field actions (empty fields == whole
// action, M1-CONTRACTS §4.4), so this mirrors identity's scope/grant matching
// for the whole-action case without an empty fields meaning "nothing".
var errForbidden = errors.New("forbidden")

// authorizeState evaluates the authorization policy against an identity snapshot
// so a write command can re-check the permission inside the transaction using
// tx.Identity() (write-time re-authorization, M1-CONTRACTS §7.6).
func authorizeState(st domain.IdentityState, subject, action string, scope domain.Scope) error {
	enabled := make(map[string]bool)
	for _, m := range st.Members {
		if m.Subject == subject && m.Enabled {
			enabled[m.Department] = true
		}
	}
	allow := false
	for _, g := range st.Grants {
		if g.Revoked || g.Subject != subject || g.Action != action {
			continue
		}
		if !enabled[g.Department] {
			continue
		}
		if !scopeMatches(g.Scope, scope) {
			continue
		}
		if g.Effect == "deny" {
			if len(g.Fields) == 0 {
				return errForbidden // whole-action deny
			}
			continue
		}
		// M1 actions are non-field actions; any matching allow grant authorizes
		// the whole action (fields are not part of M1 grants).
		allow = true
	}
	if !allow {
		return errForbidden
	}
	return nil
}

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