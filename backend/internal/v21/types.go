package v21

// V2.1 domain-object skeletons (docs/v2.1/02-domain.md §1 数据字典). These are
// the frozen contract shapes the B–F tracks build against — data + JSON tags
// only, no business logic. Where 02-domain says 复用/沿用 an existing V2.0 type,
// the V2.1-only extension is recorded here and the base type stays in package
// domain (unchanged), so V2.0 behavior is untouched.
//
// IDs already assigned in V2.0 are kept verbatim; the English names here are
// 建议契约名 for display only (02-domain.md line 3).

// Metadata mirrors domain.Metadata; V2.1 factory-scoped objects reuse it and
// extend with ChangeInfo (操作人/原因/请求号/前后版本/生效区间, left-closed
// right-open). Times are UTC.
type Metadata struct {
	ID        string `json:"id"`
	FactoryID string `json:"factoryId"`
	Revision  uint64 `json:"revision"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
	ActorID   string `json:"actorId"`
}

// ChangeInfo is the immutable change record appended on every mutation.
type ChangeInfo struct {
	Operator    string `json:"operator"`              // 操作人
	Reason      string `json:"reason"`                // 原因
	RequestID   string `json:"requestId"`             // 请求号
	VersionFrom uint64 `json:"versionFrom,omitempty"` // 前版本
	VersionTo   uint64 `json:"versionTo,omitempty"`   // 后版本
	ValidFrom   string `json:"validFrom,omitempty"`   // 生效区间(左闭右开)
	ValidTo     string `json:"validTo,omitempty"`
}

// ============ 中心与工厂 ============

// ComputeCenter 算力中心 (new). Center code unique; 1:N factories.
type ComputeCenter struct {
	Metadata
	Code              string   `json:"code"`
	Region            string   `json:"region"`
	Zone              string   `json:"zone"`
	Timezone          string   `json:"timezone"`
	FailureDomains    []string `json:"failureDomains"`
	ProviderRef       string   `json:"providerRef"`
	NetworkProfileRef string   `json:"networkProfileRef"`
	Status            string   `json:"status"` // draft|active|stopping|archived
}

// FactoryCenter 工厂中心归属 (extension of domain.Factory, which keeps id/name/
// audit). Returns/fills the center attachment without copying the V2.0 Factory.
type FactoryCenter struct {
	FactoryID string `json:"factoryId"`
	CenterID  string `json:"centerId"`
	OwnerID   string `json:"ownerId"` // 首位工厂管理员
	Status    string `json:"status"`
	Timezone  string `json:"timezone"`
}

// ComputePool 算力池 (new). One per factory, auto-generated; membership is a
// derived projection of accepted nodes — no hand-maintained totals.
type ComputePool struct {
	FactoryID  string `json:"factoryId"`
	PoolID     string `json:"poolId"`
	SnapshotAt string `json:"snapshotAt"` // 派生快照时点
}

// ============ 交付与租用 ============

// DeliveryExt 交付批次补丁 (extends domain.Delivery — quantity/acceptedCards/
// billFrom/To already there). Adds providerId/centerId; quantity-first then
// checklist-later records as 待核对.
type DeliveryExt struct {
	DeliveryID string `json:"deliveryId"`
	ProviderID string `json:"providerId"`
	CenterID   string `json:"centerId"`
	// NodeRefs / DeviceRefs are the checklist tail when the quantity arrives first.
	NodeRefs   []string `json:"nodeRefs,omitempty"`
	DeviceRefs []string `json:"deviceRefs,omitempty"`
	Pending    bool     `json:"pending,omitempty"` // 数量先到、清单后到 → 待核对
}

// NodeLease 节点租用关系 (new). A physical node has at most one overlapping
// effective lease; renewals keep the old segment.
type NodeLease struct {
	Metadata
	NodeID         string `json:"nodeId"`
	DeliveryID     string `json:"deliveryId"`
	FactoryID      string `json:"factoryId"`
	Start          string `json:"start"`
	End            string `json:"end"`
	AcceptanceRef  string `json:"acceptanceRef,omitempty"`
	ReleaseReceipt string `json:"releaseReceipt,omitempty"`
	RateRef        string `json:"rateRef,omitempty"`
	Status         string `json:"status"` // pending_accept|received|active|returning|returned|expiring|disputed
}

// ============ 节点与设备 ============

// ManagedNode 算力节点 (new). providerId+externalNodeId are jointly unique;
// IP/hostname mutable; reinstall bumps inventoryVersion (接管代次).
type ManagedNode struct {
	Metadata
	ProviderID       string `json:"providerId"`
	ExternalNodeID   string `json:"externalNodeId"`
	SerialRef        string `json:"serialRef"`
	CenterID         string `json:"centerId"`
	Rack             string `json:"rack"`
	CPU              string `json:"cpu"`
	Memory           string `json:"memory"`
	OS               string `json:"os"`
	Network          string `json:"network"`
	InventoryVersion int    `json:"inventoryVersion"`
}

// Device 加速设备 (new). One stable ID per card; card swap creates a new record,
// old card keeps history; no UUID → 待核实.
type Device struct {
	Metadata
	NodeID           string `json:"nodeId"`
	DeviceUUID       string `json:"deviceUuid"`
	Type             string `json:"type"`
	Model            string `json:"model"`
	Memory           string `json:"memory"`
	Fabric           string `json:"fabric"`
	Health           string `json:"health"` // shared health axis
	InventoryVersion int    `json:"inventoryVersion"`
	Pending          bool   `json:"pending,omitempty"` // 无 UUID → 待核实
}

// AgentBinding 接管关系 (new). One effective identity per node; stale
// generations must not change current state.
type AgentBinding struct {
	Metadata
	NodeID     string `json:"nodeId"`
	Generation int    `json:"generation"`
	AgentID    string `json:"agentId"`
	CertRef    string `json:"certRef"`
	Version    string `json:"version"`
	LastSeen   string `json:"lastSeen"`
	LastSeq    int64  `json:"lastSeq"`
	State      string `json:"state"` // takeover axis
}

// ============ 集群与资源组 ============

// ComputeCluster 计算集群 (new). Maps to a real Kubernetes boundary; external
// cluster UID unique (rename never re-binds).
type ComputeCluster struct {
	Metadata
	FactoryID          string `json:"factoryId"`
	CenterID           string `json:"centerId"`
	ClusterUID         string `json:"clusterUid"`
	Name               string `json:"name"`
	K8sVersion         string `json:"k8sVersion"`
	ProfileVersion     string `json:"profileVersion"`
	NetworkRef         string `json:"networkRef"`
	ObservedGeneration int    `json:"observedGeneration"`
	Status             string `json:"status"` // planning|building|ready|degraded|draining|retired
}

// ClusterMember 成员 (new). A node belongs to at most one cluster at a time;
// joining and leaving are still exclusive.
type ClusterMember struct {
	Metadata
	ClusterID   string `json:"clusterId"`
	NodeID      string `json:"nodeId"`
	Role        string `json:"role"` // control|worker
	State       string `json:"state"`
	From        string `json:"from"`
	To          string `json:"to"`
	ObservedUID string `json:"observedUid"`
}

// ClusterGroup 集群资源组 (new). 1:N groups per cluster; groups never span
// clusters; the selector only produces candidate cards, actual members stored
// separately.
type ClusterGroup struct {
	Metadata
	ClusterID     string   `json:"clusterId"`
	Name          string   `json:"name"`
	Purpose       string   `json:"purpose"`
	Isolation     string   `json:"isolation"`
	TenantRef     string   `json:"tenantRef,omitempty"`
	Selector      []string `json:"selector,omitempty"`
	Quota         int      `json:"quota"`
	PolicyVersion string   `json:"policyVersion"`
	Status        string   `json:"status"` // draft|available|frozen|draining|archived
}

// GroupDevice 资源组成员 (new). One card → one physical group per window;
// supports whole-machine selection, accounted per card.
type GroupDevice struct {
	Metadata
	ClusterGroupID string `json:"clusterGroupId"`
	DeviceID       string `json:"deviceId"`
	From           string `json:"from"`
	To             string `json:"to"`
	State          string `json:"state"`
}

// ============ 部署与分配 ============

// Placement 部署分配 (new). One replica → one explicit device set; multiple
// replicas may use multiple compatible same-cluster groups; per-card exclusive.
// The V2.0 domain.Allocation stays as the delivery-batch × role-group compatible
// aggregate (05-architecture §1: 已切换范围不得再独立扣卡).
type Placement struct {
	Metadata
	ResourceGroupID string   `json:"resourceGroupId"`
	ClusterGroupID  string   `json:"clusterGroupId"`
	InstanceID      string   `json:"instanceId"`
	DeviceIDs       []string `json:"deviceIds"`
	LeaseIDs        []string `json:"leaseIds,omitempty"`
	AllocationID    string   `json:"allocationId,omitempty"` // 兼容汇总引用
	Generation      int      `json:"generation"`
	State           string   `json:"state"` // pending|occupied|deploying|running|releasing|released|reconcile
}

// LinePlacementExt 产线版本集群选址扩展 (extends domain.LineRevision — lineId/
// topology/recipeVersionId/baselineId/status already there). One version is
// pinned to one cluster; moving clusters creates a new version, cut flow then
// drain the old.
type LinePlacementExt struct {
	LineRevisionID   string `json:"lineRevisionId"`
	ClusterID        string `json:"clusterId"`
	PlacementVersion int    `json:"placementVersion"`
	AcceptanceRef    string `json:"acceptanceRef,omitempty"`
}

// ServiceBinding 服务绑定 (new). One service may bind several cluster endpoints;
// one endpoint may serve several products — capacity counts once.
type ServiceBinding struct {
	Metadata
	ServiceID      string `json:"serviceId"`
	LineRevisionID string `json:"lineRevisionId"`
	EndpointID     string `json:"endpointId"`
	PolicyVersion  string `json:"policyVersion"`
	Weight         int    `json:"weight"`
	Status         string `json:"status"` // pending_verify|available|draining|offline
	HealthAt       string `json:"healthAt,omitempty"`
}

// ============ 产能台账统一口径 (R23) ============

// CapacityPoint 逐窗双维产能点：可承诺 C、已锁定 L、剩余可售 S=max(C−L,0)、
// 保障缺口 gap=max(L−C,0)，输入/输出逐维分列 (docs/v2.1/04-rules.md R23)。它是
// 产能台账预览的唯一真源形状——当前 V2.0 用 CapacityLedger 的 Surplus 一字段同
// 时承载 S 与负 gap，切换时由 planning 读面派生为本形状，避免 S/gap 混用。
type CapacityPoint struct {
	WindowStart string `json:"windowStart"`
	WindowEnd   string `json:"windowEnd"`
	LineID      string `json:"lineId,omitempty"`
	// 输入维
	CommittedInputTps int64 `json:"committedInputTps"` // C 可承诺(已扣维护/不可用/安全余量)
	LockedInputTps    int64 `json:"lockedInputTps"`    // L 已锁定
	SellableInputTps  int64 `json:"sellableInputTps"`  // S = max(C−L,0)
	GapInputTps       int64 `json:"gapInputTps"`       // gap = max(L−C,0)
	// 输出维
	CommittedOutputTps int64 `json:"committedOutputTps"`
	LockedOutputTps    int64 `json:"lockedOutputTps"`
	SellableOutputTps  int64 `json:"sellableOutputTps"`
	GapOutputTps       int64 `json:"gapOutputTps"`
	// 口径与去重
	LoadType string `json:"loadType,omitempty"` // 异构口径分行标记(mixed|split|…)
}

// ============ 运维任务 ============

// OperationTask 运维任务 (契约名 Operation; Go type renamed to avoid colliding
// with platform.Operation). Parent task records child tasks per node; external
// execution and local intent are logged separately.
type OperationTask struct {
	Metadata
	Kind           string   `json:"kind"`
	TargetRefs     []string `json:"targetRefs"`
	DesiredVersion string   `json:"desiredVersion,omitempty"`
	Step           string   `json:"step"`
	Attempt        int      `json:"attempt"`
	Deadline       string   `json:"deadline,omitempty"`
	ExternalRef    string   `json:"externalRef,omitempty"`
	Status         string   `json:"status"` // queued|running|succeeded|failed|partial|reconcile|cancelled
	ErrorCode      string   `json:"errorCode,omitempty"`
}
