// V2.1 C 阶段（接管与集群）领域类型：字段与 backend/internal/v21/types.go、
// internal/clusters、internal/fleet 的 JSON 标签一一对应。仅类型与展示辅助，
// 不含业务逻辑。

export interface V21Meta {
  id: string;
  factoryId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  actorId: string;
}

/* ==================== 计算集群 ==================== */

export interface DriftDifference {
  nodeId: string;
  kind: string; // member | device
  expected: string;
  observed: string;
}

export interface Drift {
  observedAt: string;
  differences: DriftDifference[];
}

export interface ComputeCluster extends V21Meta {
  centerId: string;
  clusterUid: string;
  name: string;
  k8sVersion: string;
  profileVersion: string;
  networkRef: string;
  observedGeneration: number;
  status: string; // planning|building|ready|degraded|draining|retired
  // 就绪门禁（组件级）
  podCidr?: string;
  serviceCidr?: string;
  networkOk?: boolean;
  dnsOk?: boolean;
  imageOk?: boolean;
  storageOk?: boolean;
  timeSyncOk?: boolean;
  devicePluginOk?: boolean;
  schedProbeOk?: boolean;
  faults?: string[];
  nodeRefs?: string[];
  skippedNodes?: string[];
  drift?: Drift;
}

export interface ClusterMember extends V21Meta {
  clusterId: string;
  nodeId: string;
  role: string; // control | worker
  state: string; // not_joined|joining|joined|draining|leaving|verify
  from: string;
  to: string;
  observedUid: string;
  cards?: string[];
  missingCards?: string[];
  ready: boolean;
}

export interface ClusterDetail {
  cluster: ComputeCluster | null;
  members: ClusterMember[];
}

/* ==================== 资源组 ==================== */

export interface ClusterGroup extends V21Meta {
  clusterId: string;
  name: string;
  purpose: string; // inference|trial_rent|control_plane|storage
  isolation: string; // tenant|exclusive|shared
  tenantRef?: string;
  selector?: string[]; // node:xxx | machine:xxx | deviceId
  quota: number;
  policyVersion: string;
  status: string; // draft|available|frozen|draining|archived
}

export interface GroupDevices {
  members: string[]; // 已分配卡 id
  candidates: string[]; // 候选卡 id
}

export interface AssignResult {
  deviceId: string;
  ok: boolean;
  reason?: string;
  from?: string;
  to?: string;
}

/* ==================== 分配（部署占用） ==================== */

export interface Placement extends V21Meta {
  resourceGroupId: string;
  clusterGroupId: string;
  instanceId: string;
  deviceIds: string[];
  leaseIds?: string[];
  allocationId?: string;
  generation: number;
  state: string; // pending|occupied|deploying|running|releasing|released|reconcile
  sourceVersion?: string;
}

/* ==================== 生命周期影响预览 ==================== */

export interface ImpactPreview {
  action: string;
  affectedNodes: string[];
  affectedDevices: string[];
  activePlacements: number;
  safe: boolean;
  reasons?: string[];
}

/* ==================== 运维任务 ==================== */

export interface TargetRef {
  kind: string; // node
  id: string;
}

export interface ChildTask {
  id: string;
  operationId: string;
  target: string;
  step: string; // 步骤（与 kind 一致）
  desiredGeneration: number;
  attempt: number;
  deadline?: string;
  externalRef?: string; // 稳定外部步骤键（脱敏回执）
  status: string; // queued|running|succeeded|failed|reconcile|cancelled
  errorCode?: string;
  updatedAt: string;
}

export interface Operation {
  id: string;
  kind: string; // takeover|isolate|upgrade|drain|…
  targetRefs: TargetRef[];
  desiredVersion?: string;
  deadline?: string;
  status: string;
  errorCode?: string;
  createdAt: string;
  updatedAt: string;
  actorId: string;
  children?: ChildTask[];
}

/* ==================== 节点接管读面（fleet 权限裁剪投影） ==================== */

export interface BindingView {
  nodeId: string;
  agentId: string;
  generation: number;
  state: string; // takeover axis
  health: string; // health axis
  version: string;
  certRef: string; // 凭据/证书引用别名（非秘密）
  hostFingerprint: string; // 虚拟主机指纹引用
  lastSeen: string;
  lastSeq: number;
  missed: number; // 连续缺失心跳次数
  createdAt: string;
  updatedAt: string;
  audit?: Array<{ at: string; generation: number; seq?: number; kind: string; message: string }>;
}

export interface BootstrapView {
  nodeId: string;
  allSteps: string[]; // fleet.BootstrapSteps 顺序
  completedSteps: string[]; // 已完成检查点
  failedStep?: string;
  lastErrorCode?: string;
  hostFingerprint?: string;
}

export interface TakeoverDetail {
  nodeId: string;
  state: string; // takeover axis
  health: string; // health axis
  managed: boolean;
  binding?: BindingView | null;
  bootstrap?: BootstrapView | null;
  recentSteps?: ChildTask[];
  operations?: Operation[];
}