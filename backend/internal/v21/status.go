package v21

// Value constants for the shared V2.1 state / status / classification axes
// (docs/v2.1/02-domain.md §2 五个问题, §3 生命周期; 04-rules.md R21/R22;
// 03-pages.md). B–F tracks must use these strings verbatim so every cross-module
// query and UI joins on the same vocabulary.

// --- 节点：五个状态轴 + 交叉标签 ---

// Lease axis (租约).
const (
	LeasePendingAccept = "pending_accept" // 待验收
	LeaseReceived      = "received"       // 已接收
	LeaseActive        = "active"         // 生效
	LeaseReturning     = "returning"      // 退租中
	LeaseReturned      = "returned"       // 已交还
	LeaseExpiring      = "expiring"       // 到期
	LeaseDisputed      = "disputed"       // 争议
)

// Takeover axis (接管 / AgentBinding.state).
const (
	TakeoverUnmanaged    = "unmanaged"    // 未接管
	TakeoverInitializing = "initializing" // 初始化中
	TakeoverPendingReg   = "pending_reg"  // 待注册
	TakeoverManaged      = "managed"      // 已纳管
	TakeoverRevoked      = "revoked"      // 已注销
)

// Health axis (健康).
const (
	HealthUnknown  = "unknown"
	HealthHealthy  = "healthy"
	HealthDegraded = "degraded"
	HealthFaulty   = "faulty"  // 故障
	HealthRecheck  = "recheck" // 复检
)

// Membership axis (成员 / ClusterMember.state).
const (
	MemberNotJoined = "not_joined"
	MemberJoining   = "joining"
	MemberJoined    = "joined"
	MemberDraining  = "draining"
	MemberLeaving   = "leaving"
	MemberVerify    = "verify" // 加退群结果不明 → 先核对
)

// Scheduling axis (调度).
const (
	SchedDisabled = "disabled"
	SchedEnabled  = "schedulable"
	SchedCordoned = "cordoned" // 封锁(人工)
	SchedIsolated = "isolated"
)

// Physical inventory buckets (R21: 每卡归入且仅归入一类).
const (
	BucketOccupied          = "occupied"           // 已占用(预占/部署/运行/排空/待清理/结果待核对/故障占用)
	BucketUnavailableIdle   = "unavailable_idle"   // 未占用但不可分配(接管未完/维护/故障/隔离/控制面保留/冻结)
	BucketAvailableUnJoined = "available_unJoined" // 可用未入群
	BucketJoinedUnassigned  = "joined_unassigned"  // 已入群未分组
	BucketGroupIdle         = "group_idle"         // 组内空闲可部署
)

// --- 隔离粒度 / 用途 / 拓扑 / 角色 ---

// Isolation (隔离粒度; 03-pages §1, 02-domain ClusterGroup.isolation).
const (
	IsolationTenant    = "tenant"    // 专属
	IsolationExclusive = "exclusive" // 专属部署(严格隔离)
	IsolationShared    = "shared"    // 共享
)

// GroupPurpose (资源组用途).
const (
	PurposeInference = "inference"
	PurposeTrialRent = "trial_rent"
	PurposeControl   = "control_plane"
	PurposeStorage   = "storage"
)

// Topology (产线拓扑, 沿用 M1).
const (
	TopologyMixed = "mixed" // 混合线 full
	TopologySplit = "split" // 分离线 p/d/kv
)

// Role (角色组 role).
const (
	RoleFull = "full"
	RoleP    = "p"
	RoleD    = "d"
	RoleKV   = "kv"
)

// --- 集群 / 组 / 分配 / 端点 / 任务 状态 ---

// Center/Factory status.
const (
	CenterDraft    = "draft"
	CenterActive   = "active"
	CenterStopping = "stopping"
	CenterArchived = "archived"
)

// Cluster status (规划→建设中→就绪↔降级→排空→已注销).
const (
	ClusterPlanning = "planning"
	ClusterBuilding = "building"
	ClusterReadyS   = "ready"
	ClusterDegraded = "degraded"
	ClusterDraining = "draining"
	ClusterRetired  = "retired"
)

// ClusterGroup status (草稿→可用↔冻结→排空→归档).
const (
	GroupDraft     = "draft"
	GroupAvailable = "available"
	GroupFrozen    = "frozen"
	GroupDraining  = "draining"
	GroupArchived  = "archived"
)

// Placement status (待占用→已占用→部署中→运行→释放中→已释放, 失败转待核对).
const (
	PlacementPending   = "pending"
	PlacementOccupied  = "occupied"
	PlacementDeploying = "deploying"
	PlacementRunning   = "running"
	PlacementReleasing = "releasing"
	PlacementReleased  = "released"
	PlacementReconcile = "reconcile" // 无证据 → 待核对
)

// ServiceBinding status (待验证→可用→摘流→离线).
const (
	BindingPending   = "pending_verify"
	BindingAvailable = "available"
	BindingDraining  = "draining"
	BindingOffline   = "offline"
)

// Operation status (排队→执行中→成功/失败/部分完成/待核对/已取消).
const (
	OpQueued    = "queued"
	OpRunning   = "running"
	OpSucceeded = "succeeded"
	OpFailed    = "failed"
	OpPartial   = "partial"
	OpReconcile = "reconcile"
	OpCancelled = "cancelled"
)

// --- 适配器 / 环境 ---

// Adapter kinds (05-architecture §2).
const (
	AdapterBootstrap  = "bootstrap"
	AdapterAgent      = "agent_transport"
	AdapterCluster    = "cluster"
	AdapterOperations = "operations" // 首期关闭：未配置返回能力不可用
)

// Environment marker (单机模拟标识; 03-pages §2 常驻标识).
const (
	EnvSimulated = "simulated" // 模拟环境常驻标识
)

// --- 心跳 / 失联 默认(可按环境配置) ---
const (
	HeartbeatIntervalSec = 15 // 建议心跳 15s
	MissedHeartbeatLimit = 3  // 连续 3 次缺失标记失联
)
