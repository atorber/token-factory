package identity

import "testing"

// Locks the QA-audited role/action mapping against M0–M4 contract tables so
// front-end navigation/permission fixes cannot silently drift from the backend
// grant whitelist. These assertions only encode actions already assigned by the
// contracts; no new grants are introduced here.
func TestRoleActionsContractAlignment(t *testing.T) {
	required := []struct {
		role   string
		action string
	}{
		// M0 finance/tenant_finance billing + M4 D1 evidence.
		{"finance", "bill.read"},
		{"tenant_finance", "bill.read"},
		{"tenant_finance", "bill.invoice"},
		{"tenant_finance", "reconciliation.read"},
		{"tenant_finance", "reconciliation.write"},
		{"tenant_finance", "usage.read"},
		{"tenant_finance", "billing.read"},
		// M1 offer.read planner only; charge.read planner+finance.
		{"planner", "offer.read"},
		{"planner", "charge.read"},
		{"finance", "charge.read"},
		// M2 entitlement.read tenant_admin+developer.
		{"tenant_admin", "entitlement.read"},
		{"developer", "entitlement.read"},
		// M3 package.manage commerce+finance.
		{"commerce", "package.manage"},
		{"finance", "package.manage"},
		// M3 routing.trace dispatcher/ops/developer/tenant_admin.
		{"dispatcher", "routing.trace"},
		{"ops", "routing.trace"},
		{"developer", "routing.trace"},
		{"tenant_admin", "routing.trace"},
		// M3 usage.read finance/tenant_finance/ops.
		{"finance", "usage.read"},
		{"ops", "usage.read"},
		// M4 cost.read finance/ops; profit.read finance/tenant_finance/owner/ops.
		{"finance", "cost.read"},
		{"ops", "cost.read"},
		{"owner", "profit.read"},
		{"owner", "profit.export"},
		{"owner", "analytics.read"},
	}
	for _, c := range required {
		if !roleAllows(c.role, c.action) {
			t.Errorf("role %q must allow contract action %q", c.role, c.action)
		}
	}

	denied := []struct {
		role   string
		action string
		reason string
	}{
		// admin has no implicit finance/business-data rights.
		{"admin", "bill.read", "M4 §4.2 admin 无隐式财务权"},
		{"admin", "bill.close", "M4 §4.2 admin 无隐式财务权"},
		{"admin", "price.publish", "M0 admin 无隐式财务权"},
		{"admin", "price.read", "M2/M4 admin 无隐式财务权"},
		{"admin", "billing.read", "M3 bill read 属 finance/tenant_finance"},
		{"admin", "usage.read", "M3 usage.read 属 finance/tenant_finance/ops"},
		{"admin", "cost.read", "M4 cost.read 属 finance/ops"},
		{"admin", "profit.read", "M4 profit.read 属 finance/tenant_finance/owner/ops"},
		{"admin", "package.manage", "M3 package.manage 属 commerce/finance"},
		// finance cannot read offers (M1 offer.read planner only).
		{"finance", "offer.read", "M1 §4.4 offer.read 仅 planner"},
		// owner cannot read raw cost (M4 cost.read finance/ops only).
		{"owner", "cost.read", "M4 §4.2 cost.read 属 finance/ops"},
		// sales/dispatcher have no usage.read (M3 §4.3).
		{"sales", "usage.read", "M3 §4.3 usage.read 无 sales"},
		{"dispatcher", "usage.read", "M3 §4.3 usage.read 无 dispatcher"},
		// tenant_finance has no cost.read or offer.read.
		{"tenant_finance", "cost.read", "M4 §4.2 cost.read 属 finance/ops"},
		{"tenant_finance", "offer.read", "M1 §4.4 offer.read 仅 planner"},
		// entitlement.read is tenant_admin/developer only.
		{"finance", "entitlement.read", "M2 §4.4 entitlement.read 属 tenant_admin/developer"},
		{"commerce", "entitlement.read", "M2 §4.4 entitlement.read 属 tenant_admin/developer"},
	}
	for _, c := range denied {
		if roleAllows(c.role, c.action) {
			t.Errorf("role %q must not allow %q (%s)", c.role, c.action, c.reason)
		}
	}
}
