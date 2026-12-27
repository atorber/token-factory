package identity

// roleActions maps a role code to the set of actions that role is allowed to be
// granted (授权时校验，角色本身不自动赋权). The table is frozen by M0-CONTRACTS.md;
// the M1 read actions are appended by the integration wiring per
// M1-CONTRACTS.md §4.4 (non-field whole-object read actions, see legacyReadActions
// note below — they are deliberately NOT added there because they are /api/v2
// actions, not legacy /api/v1 console reads).
var roleActions = map[string][]string{
	"owner":          {"goal.write", "budget.write", "profit.read", "export"},
	"finance":        {"allocation.write", "bill.close", "bill.reverse", "profit.read", "charge.read", "export"},
	"sales":          {"customer.write", "quote.write", "discount.submit", "cost.read", "request.read", "export", "stream"},
	"commerce":       {"product.write", "price.publish", "cost.read"},
	"planner":        {"demand.submit", "offer.read", "demand.read", "charge.read", "capacity.read"},
	"engineer":       {"recipe.write", "recipe.read", "baseline.read"},
	"qa":             {"baseline.publish", "recipe.read", "baseline.read"},
	"ops":            {"line.deploy", "line.isolate", "line.switch", "alert.manage", "request.read", "line.read", "capacity.read", "stream"},
	"dispatcher":     {"policy.publish", "line.switch", "request.read", "line.read", "stream"},
	"admin":          {"factory.read", "department.manage", "member.manage", "grant.manage", "integration.manage", "alert.manage", "audit.read"},
	"tenant_admin":   {"project.manage", "key.manage"},
	"developer":      {"invoke", "request.read", "export", "stream"},
	"tenant_finance": {"bill.read", "invoice.manage", "export"},
}

// Legacy read actions that a platform operator may hold for the old /api/v1
// console in demo mode. They are deliberately NOT part of the "admin" role so
// that a system administrator gets no implicit finance/business-data rights in
// production; the demo seed grants them explicitly for regression compatibility.
var legacyReadActions = []string{"request.read", "usage.read", "cost.read", "profit.read", "bill.read", "export", "stream"}

// Legacy ops write actions granted to the demo platform operator so the old
// console price/product flows keep working in non-production mode. The
// "admin" contract role intentionally excludes finance/commerce actions.
var legacyOpsWriteActions = []string{"price.publish", "product.write"}

var knownRoles = func() map[string]struct{} {
	m := make(map[string]struct{}, len(roleActions))
	for r := range roleActions {
		m[r] = struct{}{}
	}
	return m
}()

func validRole(role string) bool {
	_, ok := knownRoles[role]
	return ok
}

func roleAllows(role, action string) bool {
	for _, a := range roleActions[role] {
		if a == action {
			return true
		}
	}
	return false
}