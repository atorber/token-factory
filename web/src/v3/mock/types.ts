/** V3.0 Mock 引擎的纯数据状态类型（可 JSON 序列化，不包含函数/类）。 */

export type ScenarioKey = 'ops' | 'fresh';
export type Identity = 'operator' | 'appowner';
export type Tone = 'ok' | 'err' | 'warn' | '';

export interface ActionResult<T = unknown> {
  ok: boolean;
  error?: string;
  code?: string;
  data?: T;
  /** 失败时供审计记录使用的元信息（store 写入失败审计）。 */
  audit?: {
    actionLabel?: string;
    objectType?: string;
    objectId?: string;
    objectName?: string;
    before?: unknown;
    after?: unknown;
    taskId?: string | null;
  };
}

export type FaultKey = 'l02Fault' | 'weightUnreachable' | 'warmupFail' | 'endpointFail' | 'guaranteeRecover';

export interface DeviceSpec {
  vendor: string;
  model: string;
  chipLabel: string;
  cards: number;
  hourlyRate: number;
  engines: string[];
}

export interface Center {
  id: string;
  name: string;
  code: string;
  region: string;
  room: string;
  operator: string;
  createdAt: string;
  factoryId?: string | null;
}

export interface Factory {
  id: string;
  name: string;
  code: string;
  centerId: string;
  owner: string;
  timezone: string;
  gatewayUrl: string;
  status: 'building' | 'operating';
  createdAt: string;
  updatedAt?: string;
  ownershipLocked?: boolean;
  timezoneLocked?: boolean;
}

export interface NodeHistoryEntry {
  at: string;
  action: string;
  detail: string;
  actor?: string;
}

export interface NodeRecord {
  id: string;
  name: string;
  centerId: string;
  ip: string;
  vendor: string;
  model: string;
  chipLabel: string;
  cards: number;
  hourlyRate: number;
  leaseStart: string;
  leaseEnd: string;
  factoryId: string | null;
  assignedAt?: string | null;
  clusterId: string | null;
  groupId: string | null;
  health: 'healthy' | 'fault';
  fault?: boolean;
  isolated?: boolean;
  faultNote?: string | null;
  maintenance?: boolean;
  createdAt: string;
  history: NodeHistoryEntry[];
}

export interface Cluster {
  id: string;
  name: string;
  vendor: string;
  model: string;
  chipLabel: string;
  factoryId: string;
  status: 'planned' | 'initializing' | 'ready' | 'failed' | 'maintenance' | 'destroyed';
  envTemplate: string;
  createdAt: string;
  initializedAt?: string | null;
  initSteps?: Array<{ name: string; status: 'pending' | 'running' | 'success' | 'failed'; note?: string }>;
  initError?: string | null;
}

export interface ResourceGroup {
  id: string;
  name: string;
  clusterId: string;
  createdAt: string;
  note?: string;
}

export type ModelCategory =
  | 'text_generation'
  | 'image_generation'
  | 'video_generation'
  | 'speech_synthesis'
  | 'speech_recognition'
  | 'embedding'
  | 'rerank'
  | 'other';

export interface ModelVersion {
  id: string;
  version: string;
  weightUri: string;
  format: string;
  sizeGb: number;
  precision: string;
  status: 'pending' | 'valid' | 'invalid' | 'disabled';
  validatedAt?: string | null;
  validateNote?: string | null;
  createdAt: string;
}

export interface ModelRecord {
  id: string;
  name: string;
  /** 模型类别（v3 新增）；旧数据缺省迁移为 text_generation。 */
  category: ModelCategory;
  provider: string;
  params: string;
  /** 最大上下文（仅 text_generation 适用；非文本类别存 0 / 不适用）。 */
  maxContext: number;
  description?: string;
  createdAt: string;
  versions: ModelVersion[];
}

export interface RoleSpecMixed {
  nodesPerUnit: number;
  cardsPerNode: number;
  tp: number;
  pp: number;
  dp: number;
  replicas: number;
}

export interface RoleSpecPD {
  prefill: RoleSpecMixed;
  decode: RoleSpecMixed;
  kvSupportedUnits: number;
}

export interface ImageVersion {
  id: string;
  name: string;
  repoUrl: string;
  tag: string;
  version: string;
  vendor: string;
  chipModel: string;
  /** 推理框架名称（沿用 engine 字段，唯一来源；UI 统一称「推理框架」）。 */
  engine: string;
  /** 推理框架版本。 */
  engineVersion: string;
  runtime: 'CUDA' | 'CANN' | string;
  runtimeVersion: string;
  status: 'draft' | 'valid' | 'invalid' | 'enabled' | 'disabled';
  validationMessage?: string | null;
  source?: 'preset' | 'custom';
  createdAt: string;
  updatedAt: string;
}

export interface RecipeRecord {
  id: string;
  name: string;
  modelId: string;
  versionId: string;
  source: 'preset' | 'custom';
  templateId?: string;
  vendor: string;
  chipModel: string;
  chipLabel: string;
  engine: string;
  engineVersion: string;
  /** 关联推理镜像版本（从已启用且匹配机型/推理框架的镜像派生 engine/engineVersion/runtime/runtimeVersion）。 */
  imageVersionId?: string | null;
  /** 由镜像派生的运行环境（CUDA/CANN 及版本），只读展示。 */
  runtime?: string;
  runtimeVersion?: string;
  imageRef: string;
  topology: 'mixed' | 'pd';
  roleSpec: { mixed?: RoleSpecMixed; pd?: RoleSpecPD };
  inference: {
    precision: string;
    maxConcurrency: number;
    maxContext: number;
    kvCache: string;
    gpuMemUtil: number;
  };
  status: 'draft' | 'pending_eval' | 'approved' | 'published' | 'disabled';
  baselineId: string | null;
  version: number;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RecipeTemplate {
  id: string;
  name: string;
  source: 'preset';
  vendor: string;
  chipModel: string;
  chipLabel: string;
  engine: string;
  engineVersion: string;
  imageVersionId?: string | null;
  runtime?: string;
  runtimeVersion?: string;
  imageRef: string;
  topology: 'mixed' | 'pd';
  roleSpec: { mixed?: RoleSpecMixed; pd?: RoleSpecPD };
  inference: RecipeRecord['inference'];
  description: string;
  recommendedBaseline?: {
    inputThroughput: number;
    hitRatePct: number;
    outputThroughput: number;
    testScale: BaselineRecord['testScale'];
  };
}

export interface BaselineRecord {
  id: string;
  code: string;
  recipeId: string;
  recipeVersion: number;
  modelId: string;
  versionId: string;
  topology: 'mixed' | 'pd';
  testScale: {
    label: string;
    nodes: number;
    cards: number;
    pNodes?: number;
    dNodes?: number;
  };
  inputThroughput: number;
  hitRatePct: number;
  outputThroughput: number;
  loadConditions: {
    inputLen: number;
    outputLen: number;
    concurrency: number;
    cacheCondition: string;
  };
  qualityResult: 'pass' | 'pending' | 'fail';
  reportRef: string;
  status: 'draft' | 'published' | 'replaced' | 'disabled';
  testedBy: string;
  testedAt: string;
  publishedBy?: string | null;
  publishedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LineAssignment {
  nodeId: string;
  role: 'mixed' | 'prefill' | 'decode';
  groupId: string;
}

export interface EndpointRecord {
  id: string;
  lineId: string;
  url: string;
  status: 'healthy' | 'unhealthy';
}

export interface PendingScale {
  nodeIds: string[];
  startedAt: string;
  taskId: string;
  error: string;
}

export interface LineRecord {
  id: string;
  name: string;
  modelId: string;
  versionId: string;
  recipeId: string;
  recipeVersion: number;
  baselineId: string;
  baselineSnapshot: {
    code: string;
    version: number;
    inputThroughput: number;
    hitRatePct: number;
    outputThroughput: number;
  };
  clusterId: string;
  topology: 'mixed' | 'pd';
  status: 'draft' | 'deploying' | 'prewarming' | 'running' | 'failed' | 'stopped' | 'maintenance' | 'offline';
  assignments: LineAssignment[];
  serviceId: string | null;
  standardInput: number;
  standardOutput: number;
  endpoints: EndpointRecord[];
  createdAt: string;
  deployedAt?: string | null;
  stoppedAt?: string | null;
  offlineAt?: string | null;
  pendingScale?: PendingScale | null;
  failure?: {
    taskId: string;
    step: string;
    error: string;
    at: string;
    addedNodeIds: string[];
  } | null;
  scaleHistory?: Array<{ at: string; action: string; nodeIds: string[]; detail: string }>;
}

export interface PolicyVersion {
  id: string;
  serviceId: string;
  version: number;
  policy: RoutingPolicy;
  effectiveFrom: string;
  createdBy: string;
  note?: string;
}

export type PolicyType = 'round_robin' | 'weighted' | 'capacity' | 'pinned';

export interface RoutingPolicy {
  type: PolicyType;
  weights?: Record<string, number>;
  pinnedLineId?: string | null;
  version: number;
  updatedAt?: string;
}

export interface ServiceRecord {
  id: string;
  name: string;
  displayName: string;
  callId: string;
  modelId: string;
  versionId: string;
  lineIds: string[];
  status: 'draft' | 'enabled' | 'disabled';
  policy: RoutingPolicy;
  gatewayUrl: string;
  description?: string;
  createdAt: string;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  tail: string;
  value: string;
  status: 'active' | 'disabled' | 'rotated';
  createdAt: string;
  rotatedAt?: string | null;
  disabledAt?: string | null;
  revealedOnce?: boolean;
}

export interface AppRecord {
  id: string;
  name: string;
  dept: string;
  owner: string;
  ownerUserId: string;
  description?: string;
  status: 'enabled' | 'disabled';
  keys: ApiKeyRecord[];
  createdAt: string;
}

export interface GrantRecord {
  id: string;
  /** 兼容旧数据保留；新流程以 dept 为主（新记录可为空字符串）。 */
  appId: string;
  /** 授权部门（主维度；缺省时按 appId 映射兜底）。 */
  dept?: string;
  serviceId: string;
  mode: 'guarantee' | 'shared';
  /** 共享授权升级为时段保障时记录原模式，保障到期/释放后据此恢复共享。 */
  fallbackMode?: 'shared' | null;
  allowBorrow: boolean;
  limits: { rpm: number; tpm: number; maxConcurrency: number };
  status: 'active' | 'revoked' | 'expired';
  validFrom: string;
  validTo: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GuaranteeRecord {
  id: string;
  appId: string;
  dept?: string;
  serviceId: string;
  grantId: string;
  mode: 'guarantee';
  input: number;
  output: number;
  hitRatePct: number;
  allDay: boolean;
  dailyStart: string;
  dailyEnd: string;
  startDate: string;
  endDate: string | null;
  status: 'active' | 'pending' | 'expired' | 'released';
  allowBorrow: boolean;
  demandId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface DemandEvalWindow {
  date: string;
  start: string;
  end: string;
  cInput: number;
  cOutput: number;
  lOtherInput: number;
  lOtherOutput: number;
  sInput: number;
  sOutput: number;
  gapInput: number;
  gapOutput: number;
  bottleneck?: 'input' | 'output' | 'both' | null;
}

export interface DemandEvalResult {
  evaluatedAt: string;
  serviceId: string;
  windows: DemandEvalWindow[];
  gapInput: number;
  gapOutput: number;
  feasible: boolean;
  summary: string;
}

export interface DemandRecord {
  id: string;
  name: string;
  dept: string;
  /** 兼容旧数据保留；新需求以 dept + serviceId 为主（新记录可为空字符串）。 */
  appId: string;
  modelId: string;
  versionId: string;
  serviceId: string;
  mode: 'guarantee' | 'shared';
  input: number;
  output: number;
  hitRatePct: number;
  concurrency?: number;
  contextLen?: number;
  qualityNote?: string;
  startDate: string;
  endDate: string;
  dailyStart: string;
  dailyEnd: string;
  status: 'draft' | 'pending_eval' | 'gap' | 'deliverable' | 'pending_activation' | 'active' | 'ended';
  evalResult: DemandEvalResult | null;
  guaranteeId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface RequestRecord {
  id: string;
  requestNo: string;
  traceId: string;
  /** 兼容旧数据；新调用/新请求以 dept + serviceId 为主（新记录可为空字符串）。 */
  appId: string;
  /** 请求归属部门（缺省时按 appId 映射兜底）。 */
  dept?: string;
  serviceId: string;
  lineId: string | null;
  endpointId: string | null;
  endpointUrl?: string | null;
  keyId?: string | null;
  keyTail?: string | null;
  timestamp: string;
  status: 'accepted' | 'running' | 'success' | 'failed' | 'rejected';
  rejectCode?: string | null;
  rejectReason?: string | null;
  error?: string | null;
  inputTokens: number;
  hitTokens: number;
  outputTokens: number;
  usageKnown: boolean;
  firstTokenLatencyMs: number | null;
  durationMs: number;
  streaming?: boolean;
  streamingInterrupted?: boolean;
  policyVersion: number | null;
  policyType: PolicyType | null;
  routeBasis: string;
  throttleInfo?: string;
  authInfo?: string;
  promptPreview?: string;
  isSample?: boolean;
  inAggregate?: boolean;
  sampleMeta?: string;
  deduplicated?: boolean;
}

export interface OccupancySegment {
  id: string;
  nodeId: string;
  lineId: string | null;
  role?: 'mixed' | 'prefill' | 'decode';
  start: string;
  end: string | null;
}

export interface LineBindingSegment {
  id: string;
  lineId: string;
  serviceId: string;
  from: string;
  to: string | null;
}

export interface AlertRecord {
  id: string;
  code?: string;
  level: 'critical' | 'warning' | 'info';
  type: 'node_fault' | 'endpoint' | 'gap' | 'lease' | 'baseline' | 'borrow_reclaim' | 'task' | 'system';
  title: string;
  desc: string;
  resourceType: string;
  resourceId: string;
  status: 'open' | 'ack' | 'closed';
  createdAt: string;
  ackedAt?: string | null;
  ackedBy?: string | null;
  recoveredAt?: string | null;
  closedAt?: string | null;
  updatedAt?: string;
  taskId?: string | null;
  impact?: {
    serviceId?: string;
    appIds?: string[];
    gapInput?: number;
    gapOutput?: number;
    note?: string;
  };
  dedupeKey?: string;
}

export interface UserRecord {
  id: string;
  name: string;
  dept: string;
  email: string;
  roles: string[];
  scope: 'all' | { appIds: string[]; depts?: string[] };
  status: 'active' | 'disabled';
  createdAt: string;
  updatedAt?: string;
}

export interface AuditEntry {
  id: string;
  at: string;
  actor: string;
  actorRole: string;
  action: string;
  actionLabel: string;
  objectType: string;
  objectId: string;
  objectName: string;
  result: 'ok' | 'fail';
  taskId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

export interface TaskRecord {
  id: string;
  type: string;
  title: string;
  targetType: string;
  targetId: string;
  status: 'pending' | 'running' | 'success' | 'failed';
  steps: Array<{ name: string; status: 'pending' | 'running' | 'success' | 'failed'; note?: string }>;
  startedAt: string;
  finishedAt?: string | null;
  error?: string | null;
  errorCode?: string | null;
}

export interface BorrowRecord {
  id: string;
  lenderAppId: string;
  lenderDept?: string;
  lenderGuaranteeId: string;
  borrowerAppId: string;
  borrowerDept?: string;
  borrowerGrantId: string;
  serviceId: string;
  input: number;
  output: number;
  startedAt: string;
  status: 'active' | 'reclaiming' | 'returned';
  reclaimStartedAt?: string | null;
  returnedInput: number;
  returnedOutput: number;
  returnedAt?: string | null;
}

export interface UsageRow {
  /** 兼容旧数据；新汇总行以 dept + serviceId 为主（新记录可为空字符串）。 */
  appId: string;
  dept?: string;
  serviceId: string;
  accepted: number;
  success: number;
  input: number;
  hit: number;
  output: number;
}

export interface UsageDay {
  day: string;
  rows: UsageRow[];
  simulated: boolean;
}

export interface FormExamples {
  center: Record<string, unknown>;
  factory: Record<string, unknown>;
  node: Record<string, unknown>;
  model: Record<string, unknown>;
  modelVersion: Record<string, unknown>;
  recipe: Record<string, unknown>;
  imageVersion?: Record<string, unknown>;
  baseline: Record<string, unknown>;
  demand: Record<string, unknown>;
  app: Record<string, unknown>;
  service: Record<string, unknown>;
  line: Record<string, unknown>;
  prompt: string;
}

export interface FaultFlags {
  l02Fault: boolean;
  weightUnreachable: boolean;
  warmupFail: boolean;
  endpointFail: boolean;
  guaranteeRecover: boolean;
}

export interface GuideState {
  open: boolean;
  dismissed: boolean;
  completed: Record<string, boolean>;
  manualClosedScript?: 'fresh' | 'ops' | null;
}

export interface V3Settings {
  timezone: string;
  gatewayUrl: string;
  simulated: boolean;
  timezoneLocked: boolean;
  ownershipLocked: boolean;
  factoryNote?: string;
}

export interface RouteCursor {
  current: Record<string, number>;
  rrIndex: number;
  count: number;
  lineKey?: string;
}

export interface V3State {
  /** v3：模型类别（v2 缺省迁移为 text_generation）；加载旧 v1/v2 状态时自动迁移，不清空用户数据。 */
  version: 1 | 2 | 3;
  scenario: ScenarioKey;
  clock: string;
  factory: Factory | null;
  centers: Center[];
  nodes: NodeRecord[];
  clusters: Cluster[];
  groups: ResourceGroup[];
  models: ModelRecord[];
  recipes: RecipeRecord[];
  recipeTemplates: RecipeTemplate[];
  /** 推理镜像版本（规范字段）。 */
  imageVersions: ImageVersion[];
  /** 兼容别名：与 imageVersions 保持同步；旧数据缺少时由迁移补齐。 */
  images: ImageVersion[];
  baselines: BaselineRecord[];
  lines: LineRecord[];
  services: ServiceRecord[];
  apps: AppRecord[];
  grants: GrantRecord[];
  guarantees: GuaranteeRecord[];
  demands: DemandRecord[];
  requests: RequestRecord[];
  occupancy: OccupancySegment[];
  lineBindings: LineBindingSegment[];
  policyVersions: PolicyVersion[];
  borrows: BorrowRecord[];
  realtimeUsage: Record<string, { input: number; output: number; updatedAt?: string }>;
  faults: FaultFlags;
  alerts: AlertRecord[];
  users: UserRecord[];
  audit: AuditEntry[];
  tasks: TaskRecord[];
  usageDays: Record<string, UsageDay>;
  deviceCatalog: DeviceSpec[];
  formExamples: FormExamples;
  settings: V3Settings;
  config: { extensionEfficiency: number; sampleRequest: { inputTokens: number; hitTokens: number; outputTokens: number } };
  guide: GuideState;
  routeCursors: Record<string, RouteCursor>;
  seq: Record<string, number>;
  updatedAt?: string;
}

export interface IdentityInfo {
  key: Identity;
  userId: string;
  name: string;
  roleLabel: string;
  dept: string;
  appId?: string;
  defaultPath: string;
}