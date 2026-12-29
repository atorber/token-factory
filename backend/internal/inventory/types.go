package inventory

import (
	"encoding/json"

	"token-factory/internal/v21"
)

// Re-exported (read-only) vocabulary from the frozen contract so callers and
// tests use the exact same strings across modules. Status axes and inventory
// buckets are defined in v21/status.go; see docs/v2.1/02-domain.md §2 & 04 §R21.
const (
	// Center / factory status.
	CenterDraft    = v21.CenterDraft
	CenterActive   = v21.CenterActive
	CenterStopping = v21.CenterStopping
	CenterArchived = v21.CenterArchived

	// Lease axis.
	LeasePendingAccept = v21.LeasePendingAccept
	LeaseReceived      = v21.LeaseReceived
	LeaseActive        = v21.LeaseActive
	LeaseReturning     = v21.LeaseReturning
	LeaseReturned      = v21.LeaseReturned
	LeaseExpiring      = v21.LeaseExpiring
	LeaseDisputed      = v21.LeaseDisputed

	// Health axis.
	HealthUnknown  = v21.HealthUnknown
	HealthHealthy  = v21.HealthHealthy
	HealthDegraded = v21.HealthDegraded
	HealthFaulty   = v21.HealthFaulty
	HealthRecheck  = v21.HealthRecheck

	// Membership axis.
	MemberNotJoined = v21.MemberNotJoined
	MemberJoined    = v21.MemberJoined
	MemberVerify    = v21.MemberVerify

	// Scheduling axis.
	SchedDisabled = v21.SchedDisabled
	SchedEnabled  = v21.SchedEnabled
	SchedCordoned = v21.SchedCordoned
	SchedIsolated = v21.SchedIsolated

	// R21 physical inventory buckets.
	BucketOccupied          = v21.BucketOccupied
	BucketUnavailableIdle   = v21.BucketUnavailableIdle
	BucketAvailableUnJoined = v21.BucketAvailableUnJoined
	BucketJoinedUnassigned  = v21.BucketJoinedUnassigned
	BucketGroupIdle         = v21.BucketGroupIdle

	// Build draft step markers (first two steps).
	StepCenterFactory = "center_factory"
	StepNodeDelivery  = "node_delivery"
)

// Error codes (frozen by docs/v2.1/contracts/A-CONTRACTS.md §2.4).
const (
	CodeUnauthenticated     = v21.CodeUnauthenticated
	CodeForbidden           = v21.CodeForbidden
	CodeScopeDenied         = v21.CodeScopeDenied
	CodeNotFound            = v21.CodeNotFound
	CodeRevisionConflict    = v21.CodeRevisionConflict
	CodeIdempotencyConflict = v21.CodeIdempotencyConflict
	CodeDuplicate           = "DUPLICATE"
	CodeDeviceInUse         = v21.CodeDeviceInUse
	CodeNodeAlreadyJoined   = v21.CodeNodeAlreadyJoined
	CodeInvalidArgument     = v21.CodeInvalidArgument
	CodeInventoryMismatch   = v21.CodeInventoryMismatch
	CodeProfileIncompatible = v21.CodeProfileIncompatible
	CodeNotEligible         = v21.CodeNotEligible
	CodeUnavailable         = v21.CodeUnavailable
)

// ExceptionKind classifies the mismatch / conflict rows stored in the 异常清单.
const (
	ExceptionDuplicateSerial  = "duplicate_serial"       // 重复序列号
	ExceptionDuplicateDevice  = "duplicate_device"       // 重复卡(UUID)
	ExceptionDivergentMachine = "divergent_machine"      // 差异机：机型/卡数与批次不符
	ExceptionCountMismatch    = "count_mismatch"         // 已接受数量与清单不符的差额
	ExceptionExpiredOccupied  = "expired_occupied"       // 到期仍占用的卡
	ExceptionReleaseReconcile = "release_reconcile"      // 退租回执超时待核对
	ExceptionSubstitute       = "substitute_uncertified" // 未认证替代机型
)

// --- persisted aggregates (JSON shapes mirror the v21 skeletons) ---

// Center is the ComputeCenter aggregate. The v21 skeleton adds Metadata; we keep
// a composed metadata plus the centre's own identity fields.
type Center struct {
	ID                 string   `json:"id"`
	Code               string   `json:"code"`
	Region             string   `json:"region"`
	Zone               string   `json:"zone"`
	Timezone           string   `json:"timezone"`
	FailureDomains     []string `json:"failureDomains"`
	ProviderRef        string   `json:"providerRef"`
	NetworkProfileRef  string   `json:"networkProfileRef"`
	Status             string   `json:"status"`             // draft|active|stopping|archived
	ConnectionVerified bool     `json:"connectionVerified"` // 连接引用是否已验证
	Revision           uint64   `json:"revision"`
	CreatedAt          string   `json:"createdAt"`
	UpdatedAt          string   `json:"updatedAt"`
	ActorID            string   `json:"actorId"`
}

// Factory is the factory aggregate extended with centre attribution
// (domain.Factory + v21.FactoryCenter). Per D-11 a factory has a unique centre
// attribution; factory-default is reserved for historical compatibility and must
// never be used to infer a physical location.
type Factory struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	CenterID  string `json:"centerId"` // 归属中心；空 = 存量未绑定(仅历史)
	OwnerID   string `json:"ownerId"`  // 首位工厂管理员
	Status    string `json:"status"`   // active|stopping|archived
	Timezone  string `json:"timezone"`
	Legacy    bool   `json:"legacy,omitempty"` // true = factory-default 历史兼容厂
	Revision  uint64 `json:"revision"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
	ActorID   string `json:"actorId"`
}

// Pool is the ComputePool (one per factory, auto-generated). Membership is a
// derived projection of accepted nodes; no hand-maintained totals.
type Pool struct {
	ID         string `json:"poolId"` // (id == "pool-"+factoryID)
	FactoryID  string `json:"factoryId"`
	SnapshotAt string `json:"snapshotAt"`
}

// NodeDelivery is the V2.1 交付批次 (domain.Delivery + v21.DeliveryExt). It carries
// the quantity up front and the checklist tail (nodeRefs/deviceRefs); when the
// accepted quantity and the checklist disagree the difference is parked and the
// batch stays 待核对.
type NodeDelivery struct {
	ID            string   `json:"id"`
	FactoryID     string   `json:"factoryId"`
	DemandID      string   `json:"demandId"`
	ExternalID    string   `json:"externalId"`
	ProviderID    string   `json:"providerId"`
	CenterID      string   `json:"centerId"`
	Machine       string   `json:"machine"`
	TotalCards    int      `json:"totalCards"`
	AcceptedCards int      `json:"acceptedCards"`
	BillFrom      string   `json:"billFrom,omitempty"`   // 租期起点（UTC RFC3339）
	BillTo        string   `json:"billTo,omitempty"`     // 租期终点（UTC RFC3339）
	NodeRefs      []string `json:"nodeRefs,omitempty"`   // 清单尾部：节点
	DeviceRefs    []string `json:"deviceRefs,omitempty"` // 清单尾部：卡 UUID
	Pending       bool     `json:"pending,omitempty"`    // 数量先到、清单未齐 → 待核对
	Status        string   `json:"status"`               // delivering|partiallyAccepted|accepted
	Revision      uint64   `json:"revision"`
	CreatedAt     string   `json:"createdAt"`
	UpdatedAt     string   `json:"updatedAt"`
	ActorID       string   `json:"actorId"`
}

// Node is the ManagedNode aggregate (providerId+externalNodeId jointly unique).
type Node struct {
	ID               string `json:"id"`
	FactoryID        string `json:"factoryId"`
	ProviderID       string `json:"providerId"`
	ExternalNodeID   string `json:"externalNodeId"`
	SerialRef        string `json:"serialRef"`
	CenterID         string `json:"centerId"`
	DeliveryID       string `json:"deliveryId"`
	Machine          string `json:"machine"`
	Rack             string `json:"rack"`           // 机房地址（字段级授权）
	ManagementAddr   string `json:"managementAddr"` // 管理地址（字段级授权）
	CPU              string `json:"cpu"`
	Memory           string `json:"memory"`
	OS               string `json:"os"`
	Network          string `json:"network"`
	CustomerRef      string `json:"customerRef,omitempty"` // 客户名（字段级授权）
	InventoryVersion int    `json:"inventoryVersion"`
	OccupiedCards    int    `json:"occupiedCards"`  // 已占用卡数（B 期由分配/部署回填；无分配为 0）
	GroupIdleCards   int    `json:"groupIdleCards"` // 组内空闲可部署卡数（集群/组回填；B 期由夹具提供）
	// Five status axes (02-domain §2).
	LeaseStatus   string `json:"leaseStatus"` // 租约轴
	Health        string `json:"health"`      // 健康轴
	Membership    string `json:"membership"`  // 成员轴
	Scheduling    string `json:"scheduling"`  // 调度轴
	Takeover      string `json:"takeover"`    // 接管轴 (unmanaged in B)
	Isolated      bool   `json:"isolated"`    // 差异/异常隔离
	IsolateReason string `json:"isolateReason,omitempty"`
	Revision      uint64 `json:"revision"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
	ActorID       string `json:"actorId"`
}

// Device is the Device aggregate (one stable ID per card).
type Device struct {
	ID               string `json:"id"`
	NodeID           string `json:"nodeId"`
	DeviceUUID       string `json:"deviceUuid"`
	Type             string `json:"type"`
	Model            string `json:"model"`
	Memory           string `json:"memory"`
	Fabric           string `json:"fabric"`
	Health           string `json:"health"`
	InventoryVersion int    `json:"inventoryVersion"`
	Pending          bool   `json:"pending,omitempty"` // 无 UUID → 待核实
	Revision         uint64 `json:"revision"`
	CreatedAt        string `json:"createdAt"`
}

// Lease is the NodeLease aggregate (effective periods must not overlap; a
// renewal keeps the old segment untouched).
type Lease struct {
	ID             string `json:"id"`
	NodeID         string `json:"nodeId"`
	DeliveryID     string `json:"deliveryId"`
	FactoryID      string `json:"factoryId"`
	Start          string `json:"start"`
	End            string `json:"end"`
	AcceptanceRef  string `json:"acceptanceRef,omitempty"`
	ReleaseReceipt string `json:"releaseReceipt,omitempty"`
	Reconcile      bool   `json:"reconcile,omitempty"` // 回执超时/需核对
	RateRef        string `json:"rateRef,omitempty"`
	Status         string `json:"status"`
	Revision       uint64 `json:"revision"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
}

// FactoryGrant is the first-administrator (owner) grant created atomically with
// a factory (V21-01: 一次事务创建工厂+唯一池+首份管理员授权).
type FactoryGrant struct {
	ID        string `json:"id"`
	FactoryID string `json:"factoryId"`
	SubjectID string `json:"subjectId"`
	Role      string `json:"role"` // factory_admin
	Revision  uint64 `json:"revision"`
	CreatedAt string `json:"createdAt"`
}

// BuildDraft is the first-two-steps investment wizard draft (03-pages §4). It
// references created objects and current step; never stores credentials.
type BuildDraft struct {
	ID        string `json:"id"`
	FactoryID string `json:"factoryId"`
	Step      string `json:"step"`
	CenterID  string `json:"centerId,omitempty"`
	// factoryId is also the draft's own identity key here: restorable by factoryId+draftId.
	DeliveryID        string            `json:"deliveryId,omitempty"`
	NodeIDs           []string          `json:"nodeIds,omitempty"`
	DeviceIDs         []string          `json:"deviceIds,omitempty"`
	ClusterID         string            `json:"clusterId,omitempty"`
	GroupID           string            `json:"groupId,omitempty"`
	RecipeID          string            `json:"recipeId,omitempty"`
	BaselineID        string            `json:"baselineId,omitempty"`
	LineID            string            `json:"lineId,omitempty"`
	LineRevisionID    string            `json:"lineRevisionId,omitempty"`
	PlacementID       string            `json:"placementId,omitempty"`
	BindingID         string            `json:"bindingId,omitempty"`
	ContractID        string            `json:"contractId,omitempty"`
	ProductID         string            `json:"productId,omitempty"`
	TraceID           string            `json:"traceId,omitempty"`
	CompletedSteps    []string          `json:"completedSteps,omitempty"`
	Progress          map[string]string `json:"progress,omitempty"`
	VerifiedRevisions map[string]uint64 `json:"verifiedRevisions,omitempty"`
	Revision          uint64            `json:"revision"`
	CreatedAt         string            `json:"createdAt"`
	UpdatedAt         string            `json:"updatedAt"`
	ActorID           string            `json:"actorId"`
}

// Exception is one row of the 异常清单 (V21-03/04/R21).
type Exception struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	FactoryID string `json:"factoryId"`
	CenterID  string `json:"centerId,omitempty"`
	TargetID  string `json:"targetId"` // node/device/delivery id or serial/uuid
	Detail    string `json:"detail"`
	CreatedAt string `json:"createdAt"`
	ActorID   string `json:"actorId"`
}

// Change is the immutable change log entry (操作人/原因/请求号/前后版本/生效区间).
type Change struct {
	ID          string `json:"id"`
	ObjectKind  string `json:"objectKind"`
	ObjectID    string `json:"objectId"`
	Operator    string `json:"operator"`
	Reason      string `json:"reason"`
	RequestID   string `json:"requestId"`
	VersionFrom uint64 `json:"versionFrom"`
	VersionTo   uint64 `json:"versionTo"`
	ValidFrom   string `json:"validFrom,omitempty"`
	ValidTo     string `json:"validTo,omitempty"`
	OccurredAt  string `json:"occurredAt"`
}

// Event is a minimal domain-event log entry (aggregate-ordered). It mirrors the
// event vocabulary of v21/events.go without adopting the platform.Event envelope;
// payloads use composite field names only (no bare input/output/key/token).
type Event struct {
	ID          string         `json:"eventId"`
	Type        string         `json:"type"`
	FactoryID   string         `json:"factoryId"`
	AggregateID string         `json:"aggregateId"`
	Revision    uint64         `json:"revision"`
	OccurredAt  string         `json:"occurredAt"`
	TraceID     string         `json:"traceId"`
	Payload     map[string]any `json:"payload,omitempty"`
}

// State is the in-memory aggregate image for the phase-B slice.
type State struct {
	Centers       []*Center       `json:"centers"`
	Factories     []*Factory      `json:"factories"`
	Pools         []*Pool         `json:"pools"`
	FactoryGrants []*FactoryGrant `json:"factoryGrants"`
	Deliveries    []*NodeDelivery `json:"deliveries"`
	Nodes         []*Node         `json:"nodes"`
	Devices       []*Device       `json:"devices"`
	Leases        []*Lease        `json:"leases"`
	Drafts        []*BuildDraft   `json:"drafts"`
	Exceptions    []*Exception    `json:"exceptions"`
	Changes       []*Change       `json:"changes"`
	Events        []*Event        `json:"events"`
}

// MarshalJSON guarantees arrays encode as [] (never null) for external tests.
func (s State) MarshalJSON() ([]byte, error) {
	type wire State
	c := s
	if c.Centers == nil {
		c.Centers = []*Center{}
	}
	if c.Factories == nil {
		c.Factories = []*Factory{}
	}
	if c.Pools == nil {
		c.Pools = []*Pool{}
	}
	if c.FactoryGrants == nil {
		c.FactoryGrants = []*FactoryGrant{}
	}
	if c.Deliveries == nil {
		c.Deliveries = []*NodeDelivery{}
	}
	if c.Nodes == nil {
		c.Nodes = []*Node{}
	}
	if c.Devices == nil {
		c.Devices = []*Device{}
	}
	if c.Leases == nil {
		c.Leases = []*Lease{}
	}
	if c.Drafts == nil {
		c.Drafts = []*BuildDraft{}
	}
	if c.Exceptions == nil {
		c.Exceptions = []*Exception{}
	}
	if c.Changes == nil {
		c.Changes = []*Change{}
	}
	if c.Events == nil {
		c.Events = []*Event{}
	}
	return json.Marshal(wire(c))
}

// newState returns an empty-but-non-nil state.
func newState() *State {
	return &State{
		Centers: []*Center{}, Factories: []*Factory{}, Pools: []*Pool{},
		FactoryGrants: []*FactoryGrant{},
		Deliveries:    []*NodeDelivery{}, Nodes: []*Node{}, Devices: []*Device{},
		Leases: []*Lease{}, Drafts: []*BuildDraft{}, Exceptions: []*Exception{},
		Changes: []*Change{}, Events: []*Event{},
	}
}
