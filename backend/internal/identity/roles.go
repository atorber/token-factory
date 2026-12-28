package identity

// roleActions maps a role code to the set of actions that role is allowed to be
// granted (授权时校验，角色本身不自动赋权). The table is frozen by M0-CONTRACTS.md;
// the M1 read actions are appended by the integration wiring per
// M1-CONTRACTS.md §4.4 (non-field whole-object read actions, see legacyReadActions
// note below — they are deliberately NOT added there because they are /api/v2
// actions, not legacy /api/v1 console reads).
//
// The M2 read/write actions are appended per M2-CONTRACTS.md §4.4 (non-field
// whole-object reads/whole-action writes, not field-bearing — the M0
// fieldBearingActions whitelist is untouched). opportunity.write and
// requirement.write are assigned to sales+commerce per §4.1 (P01 collection) and
// both tracks' fixtures; the frozen §4.4 table lists them only in §4.1's
// permission column.
// The M4 accounting actions are appended per M4-CONTRACTS.md §4.2. bill.close /
// bill.read / bill.reverse already existed (M2/M3 enterprise billing) and are
// reused as-is; the M4 /api/v2 surface adds bill.adjust / bill.pay / bill.invoice,
// reconciliation.read/write, cost.import/allocate/read, profit.read/export,
// analytics.read and period.close. admin gains NO implicit finance/business-data
// rights (M4-CONTRACTS.md §4.2; the finite set is enforced at grant time, not
// widened by role).
var roleActions = map[string][]string{
	"owner": {"goal.write", "budget.write", "profit.read", "export", "profit.export", "analytics.read"},
	"finance": {"allocation.write", "bill.close", "bill.read", "bill.reverse", "profit.read", "charge.read", "export", "price.read", "contract.read", "account.manage", "account.recharge", "account.write", "account.reverse", "account.read", "usage.read", "billing.read", "package.manage",
		"bill.adjust", "bill.pay", "bill.invoice", "reconciliation.read", "reconciliation.write", "cost.import", "cost.allocate", "cost.read", "profit.export", "analytics.read", "period.close"},
	"sales":    {"customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "price.read", "contract.read", "reservation.read", "contract.write", "contract.sign", "discount.submit", "cost.read", "request.read", "export", "stream"},
	"commerce": {"product.write", "price.publish", "cost.read", "customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "price.read", "contract.read", "contract.write", "contract.sign", "contract.activate", "package.manage"},
	"planner": {"demand.submit", "offer.read", "demand.read", "charge.read", "capacity.read", "requirement.read", "plan.read", "plan.write", "reservation.read", "reservation.write",
		// V2.1 phase-B physical supply (05-architecture §6 计划员): 库存核算读 + 交付需求写.
		"demand.write", "inventory.read",
		// V2.1 phase-D (服务接入/选址/供给资格): 计划员读选址与资格.
		"placement.read", "eligibility.read",
		// V2.1 phase-C (集群/资源组/接管读 + 影响预览): 计划员读物理资源.
		"cluster.read", "clusterGroup.read", "takeover.read", "placement.preview"},
	"engineer": {"recipe.write", "recipe.read", "baseline.read"},
	"qa":       {"baseline.publish", "recipe.read", "baseline.read",
		// V2.1 phase-D 供给资格: QA 管理资格禁用/复检/供给版本提升.
		"eligibility.manage", "eligibility.read"},
	"ops": {"line.deploy", "line.isolate", "line.switch", "alert.manage", "request.read", "line.read", "capacity.read", "stream", "plan.read", "reservation.read", "reservation.write", "contract.activate", "routing.policy", "routing.replay", "routing.trace", "batch.write", "batch.read", "usage.read",
		"cost.import", "cost.allocate", "cost.read", "profit.read", "profit.export", "analytics.read",
		// V2.1 phase-B physical supply (05-architecture §6 节点运维): 分批收机与退租.
		"node.accept", "node.release",
		// V2.1 phase-D (服务接入/选址/端点摘流/供给资格读): 节点运维管理服务接入与选址.
		"binding.manage", "binding.read", "placement.manage", "placement.read", "eligibility.read",
		// V2.1 phase-C (集群运维/资源组/任务/接管/物理分配): 集群运维管理集群与运维任务.
		"cluster.manage", "cluster.read", "cluster.reconcile",
		"clusterGroup.manage", "clusterGroup.read",
		"operation.create", "operation.read", "operation.retry", "operation.cancel", "operation.reconcile",
		"takeover.read", "placement.preview", "placement.reserve"},
	"dispatcher": {"policy.publish", "line.switch", "request.read", "line.read", "stream", "routing.policy", "routing.replay", "routing.trace",
		// V2.1 phase-D: 调度器读服务接入.
		"binding.read"},
	"admin": {"factory.read", "department.manage", "member.manage", "grant.manage", "integration.manage", "alert.manage", "audit.read",
		// V2.1 phase-B physical supply (05-architecture §6 中心管理员): 中心与工厂归属 + 投建向导
		// (factory.read already granted above).
		"center.manage", "center.read", "factory.create", "factory.bind", "build.write", "build.read",
		// V2.1 phase-D: 中心管理员管理服务接入/产线选址/供给资格.
		"binding.manage", "binding.read", "placement.manage", "placement.read", "eligibility.manage", "eligibility.read",
		// V2.1 phase-C: 中心管理员读集群/资源组/接管状态（集群运维为独立运维角色，不授予管理）.
		"cluster.read", "clusterGroup.read", "takeover.read"},
	"tenant_admin": {"project.manage", "key.manage", "entitlement.read", "routing.trace", "batch.write", "batch.read", "account.recharge"},
	"developer":    {"invoke", "request.read", "export", "stream", "entitlement.read", "routing.trace", "batch.write", "batch.read"},
	"tenant_finance": {"bill.read", "invoice.manage", "export", "price.read", "contract.read", "account.manage", "account.read", "usage.read", "billing.read",
		"bill.invoice", "reconciliation.read", "reconciliation.write", "profit.read", "profit.export", "analytics.read"},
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

// physicalSupplyDemoActions grant the demo platform operator the full V2.1
// phase-B physical-supply surface (中心/工厂/交付/节点/库存核算/投建向导) so the
// non-production console can drive the first-two-steps wizard end-to-end.
// Production grants come from administrator configuration via roleActions
// (admin: center/factory/build, planner: demand/inventory, ops: node) and never
// auto-seed these demo grants.
var physicalSupplyDemoActions = []string{
	"center.manage", "center.read", "factory.create", "factory.bind", "factory.read",
	"demand.write", "node.accept", "node.release", "inventory.read", "build.write", "build.read",
	// V2.1 phase-D (服务接入/选址/端点技术视图/供给资格) so the demo ops admin can drive
	// the D pages end-to-end in non-production mode.
	"binding.manage", "binding.read", "placement.manage", "placement.read", "eligibility.manage", "eligibility.read",
	// V2.1 phase-C (接管与集群运维) so the demo ops admin can drive the C pages
	// end-to-end in non-production mode.
	"cluster.manage", "cluster.read", "cluster.reconcile",
	"clusterGroup.manage", "clusterGroup.read",
	"operation.create", "operation.read", "operation.retry", "operation.cancel", "operation.reconcile",
	"takeover.read", "placement.preview", "placement.reserve",
}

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
