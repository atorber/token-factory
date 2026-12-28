package v21

// Event type names — the frozen cross-track event registry.
//
// V2.0 events are retained verbatim (docs/v2/contracts/M0–M4); V2.1 adds the
// physical/nodal/service lifecycle events named in docs/v2.1/05-architecture.md
// §5. All events share the platform.Event envelope (eventId, type,
// schemaVersion=2, factoryId, tenantId, aggregateId, revision, occurredAt,
// traceId, payload) and are ordered per aggregate, deduplicated by eventId,
// with a version gap → pause + backfill (05-architecture §5).
const (
	// ---- V2.1 new (physical / nodal / service lifecycle) ----
	EventNodeAccepted        = "NodeAccepted"        // 节点验收(整机/部分). aggregate=ManagedNode
	EventNodeIsolated        = "NodeIsolated"        // 节点隔离/复检. aggregate=ManagedNode
	EventAgentRegistered     = "AgentRegistered"     // 首代 Agent 注册. aggregate=AgentBinding
	EventAgentRevoked        = "AgentRevoked"        // 旧身份撤销/换代. aggregate=AgentBinding
	EventClusterReady        = "ClusterReady"        // 集群就绪/降级/注销. aggregate=ComputeCluster
	EventGroupDeviceAssigned = "GroupDeviceAssigned" // 资源组整卡分配. aggregate=ClusterGroup
	EventPlacementConfirmed  = "PlacementConfirmed"  // 副本→设备分配确认. aggregate=Placement
	EventPlacementDrained    = "PlacementDrained"    // 排空/释放. aggregate=Placement
	EventEndpointWithdrawn   = "EndpointWithdrawn"   // 端点摘流. aggregate=LineEndpoint
	EventSupplyChanged       = "SupplyChanged"       // 供给资格/版本变化. aggregate=CapacityLedger(或供给快照)

	// ---- V2.0 retained (M0 identity) ----
	EventDepartmentCreated = "DepartmentCreated"
	EventMembershipChanged = "MembershipChanged"
	EventRoleGranted       = "RoleGranted"
	EventRoleRevoked       = "RoleRevoked"
	EventKeyRevoked        = "KeyRevoked"
	EventMigrationApplied  = "MigrationApplied"

	// ---- V2.0 retained (M1 supply/quality/production) ----
	EventDeliveryAccepted  = "DeliveryAccepted"
	EventTrialCostRecorded = "TrialCostRecorded"
	EventRecipeCreated     = "RecipeCreated"
	EventBaselinePublished = "BaselinePublished"
	EventBaselineRetired   = "BaselineRetired"
	EventLineDeployed      = "LineDeployed"
	EventLineScaled        = "LineScaled"
	EventLineCommissioned  = "LineCommissioned"
	EventLinePreheatFailed = "LinePreheatFailed"
	EventLineDrained       = "LineDrained"
	EventResourceReleased  = "ResourceReleased"

	// ---- V2.0 retained (M2 commerce/planning) ----
	EventRequirementNormalized = "RequirementNormalized"
	EventQuoteSaved            = "QuoteSaved"
	EventContractSigned        = "ContractSigned"
	EventContractActivated     = "ContractActivated"
	EventContractChanged       = "ContractChanged"
	EventReservationLocked     = "ReservationLocked"
	EventReservationMoved      = "ReservationMoved"
	EventReservationReleased   = "ReservationReleased"
	EventProjectActivated      = "ProjectActivated"
	EventCapacityLocked        = "CapacityLocked"
	EventLowHitStressRecorded  = "LowHitStressRecorded"

	// ---- V2.0 retained (M3 routing/pricing/metering/batch) ----
	EventPolicyPublished        = "PolicyPublished"
	EventPolicySnapshotSwitched = "PolicySnapshotSwitched"
	EventPricePublished         = "PricePublished"
	EventPriceCalendarPublished = "PriceCalendarPublished"
	EventDiscountAuthorized     = "DiscountAuthorized"
	EventRouteDecided           = "RouteDecided"
	EventRequestRouted          = "RequestRouted"
	EventUsageRecorded          = "UsageRecorded"
	EventChargePosted           = "ChargePosted"
	EventAccountRecharged       = "AccountRecharged"
	EventAccountDebited         = "AccountDebited"
	EventAccountAdjusted        = "AccountAdjusted"
	EventBatchCompleted         = "BatchCompleted"
	EventBatchPartialFailed     = "BatchPartialFailed"
	EventBatchCancelled         = "BatchCancelled"

	// ---- V2.0 retained (M4 billing/costing/analytics) ----
	EventBillClosed                = "BillClosed"
	EventBillAdjusted              = "BillAdjusted"
	EventBillPaymentApplied        = "BillPaymentApplied"
	EventInvoiceUpdated            = "InvoiceUpdated"
	EventReconciliationCompleted   = "ReconciliationCompleted"
	EventCostImported              = "CostImported"
	EventCostAllocated             = "CostAllocated"
	EventCostPeriodClosed          = "CostPeriodClosed"
	EventProfitAdjustmentPosted    = "ProfitAdjustmentPosted"
	EventInternalRevenueEliminated = "InternalRevenueEliminated"
)

// EventSchemaVersion is the frozen event envelope schema version shared by every
// module (docs/v2/contracts/M0-CONTRACTS.md §7.4, platform.SchemaVersion).
const EventSchemaVersion = 2
