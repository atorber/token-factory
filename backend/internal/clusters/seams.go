package clusters

// This file defines the C-side cross-module seam interfaces for V21-19 (impact
// preview & emergency cordon) and V21-20 (decommission / return workflow,
// receipt verification, and billing/cost period handoff).
//
// Integration/F wires concrete B (inventory), C (fleet), D (routing/production),
// and E (planning/commerce/billing) adapters via Service options without C
// modifying any B/D/E-owned files.

// OperationRef is the minimal non-terminal task summary consumed during V21-19
// impact preview (typically adapted from fleet.Service.ActiveOperationsForNodes).
type OperationRef struct {
	ID         string   `json:"id"`
	Kind       string   `json:"kind"`
	Status     string   `json:"status"`
	Targets    []string `json:"targets"`
	Step       string   `json:"step,omitempty"`
	NextAction string   `json:"nextAction,omitempty"`
	ErrorCode  string   `json:"errorCode,omitempty"`
}

// OperationProbe queries non-terminal fleet operations targeting nodes (V21-19).
type OperationProbe interface {
	ActiveOperationsForNodes(nodeIDs []string) []OperationRef
}

// AgentRevoker revokes a node's agent binding during V21-20 decommission
// (satisfied directly by *fleet.Service.RevokeAgent).
type AgentRevoker interface {
	RevokeAgent(nodeID, reason string) error
}

// EndpointImpact describes one D-track service binding / line endpoint affected
// by a cluster upgrade, node leave, or decommission (V21-19 / V21-20).
type EndpointImpact struct {
	EndpointID     string   `json:"endpointId"`
	ServiceID      string   `json:"serviceId,omitempty"`
	LineRevisionID string   `json:"lineRevisionId,omitempty"`
	ClusterID      string   `json:"clusterId"`
	NodeIDs        []string `json:"nodeIds,omitempty"`
	Status         string   `json:"status"` // available|draining|offline|...
	Weight         int      `json:"weight"`
}

// EndpointProbe is the D-track seam: lists affected endpoints and optionally
// withdraws traffic during V21-20 decommission step 1 (摘流).
type EndpointProbe interface {
	AffectedEndpoints(clusterID string, nodeIDs []string) []EndpointImpact
	WithdrawTraffic(clusterID string, nodeID string, stepKey string) error
}

// LockImpact describes one E-track active reservation / capacity lock affected
// by a cluster action (V21-19). Emergency cordon MUST preserve locks and surface
// the risk rather than deleting them.
type LockImpact struct {
	LockID      string `json:"lockId"`
	ContractID  string `json:"contractId,omitempty"`
	LineID      string `json:"lineId,omitempty"`
	WindowStart string `json:"windowStart,omitempty"`
	WindowEnd   string `json:"windowEnd,omitempty"`
	InputTps    int64  `json:"inputTps,omitempty"`
	OutputTps   int64  `json:"outputTps,omitempty"`
	Migratable  bool   `json:"migratable"`
	Reason      string `json:"reason,omitempty"`
}

// LockProbe is the E-track seam: returns effective capacity locks covering the
// specified cluster/endpoints/nodes (V21-19).
type LockProbe interface {
	ActiveLocks(clusterID string, endpointIDs []string, nodeIDs []string) []LockImpact
}

// LeaseRef is the B-track node lease summary needed for V21-20 handover and
// billing/cost period linkage.
type LeaseRef struct {
	LeaseID        string `json:"leaseId"`
	NodeID         string `json:"nodeId"`
	DeliveryID     string `json:"deliveryId,omitempty"`
	FactoryID      string `json:"factoryId,omitempty"`
	Start          string `json:"start,omitempty"`
	End            string `json:"end,omitempty"`
	Status         string `json:"status,omitempty"`
	RateRef        string `json:"rateRef,omitempty"`
	ReleaseReceipt string `json:"releaseReceipt,omitempty"`
}

// LeaseProbe is the B-track seam: resolves active/returning leases for nodes
// and optionally verifies/requests a base-platform handover receipt (V21-20).
type LeaseProbe interface {
	NodeLeases(nodeIDs []string) []LeaseRef
}

// LeaseFeeder is the documented B-track seam (WIRING.md §7a) populating
// Placement.LeaseIDs at reserve time.
type LeaseFeeder interface {
	NodeLeaseRefs(deviceIDs []string) ([]string, error)
}

// BillingHandoff is the immutable C → B/E billing & cost period handoff record
// emitted EXACTLY ONCE when a valid base-platform return receipt is confirmed
// (V21-20: 回执只生效一次，账期可核对).
type BillingHandoff struct {
	DecommissionID  string     `json:"decommissionId"`
	ClusterID       string     `json:"clusterId"`
	NodeID          string     `json:"nodeId"`
	LeaseRefs       []LeaseRef `json:"leaseRefs,omitempty"`
	ReceiptID       string     `json:"receiptId"`
	EffectiveAt     string     `json:"effectiveAt"`
	BillingCutoffAt string     `json:"billingCutoffAt"`
	Status          string     `json:"status"` // confirmed
	EmittedAt       string     `json:"emittedAt"`
	EventKey        string     `json:"eventKey"` // stable dedup key for B/E consumers
}

// BillingHook notifies B/E (once per confirmed return receipt) so lease billing
// stop and cost-period reconciliation run idempotently without C writing B/E stores.
type BillingHook interface {
	OnLeaseReturned(h BillingHandoff) error
}

// HandoverReceipt is the base-platform response for V21-20 step 6 (交还).
// Timeout/no-receipt returns (HandoverReceipt{}, false, nil) or an error; the
// node then stays quarantined in pending-reconcile until a receipt arrives.
type HandoverReceipt struct {
	ReceiptID       string `json:"receiptId"`
	NodeID          string `json:"nodeId"`
	EffectiveAt     string `json:"effectiveAt,omitempty"`
	BillingCutoffAt string `json:"billingCutoffAt,omitempty"`
	Evidence        string `json:"evidence,omitempty"`
}

// HandoverAdapter models the base-platform lease-return receipt channel (V21-20).
type HandoverAdapter interface {
	RequestHandover(stepKey, nodeID string, leaseIDs []string) (HandoverReceipt, bool, error)
	QueryHandoverReceipt(stepKey, nodeID string) (HandoverReceipt, bool)
}
