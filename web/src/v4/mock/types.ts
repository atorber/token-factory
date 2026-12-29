/**
 * V4.0 统一 Mock 对象类型（契约冻结版）。
 * 覆盖 docs/v4.0/01-product.md 全部业务对象；字段尽量完整并对可选字段容错，
 * 域 Track 可在 ext / flags / meta 中持久化自身运行态，避免修改本共享文件。
 */

export type Scenario = 'fresh' | 'ops';
export type Role = 'admin' | 'operator' | 'viewer';

/** 双维向量：输入 Token/s 与输出 Token/s（或其他双维数值，按调用处语义）。 */
export interface Vec {
  in: number;
  out: number;
}

export type HealthStatus = '健康' | '降级' | '故障' | '未知';
export type ResultStatus = '成功' | '失败';

/* ------------------------------------------------------------------ */
/* 算力：中心 / 工厂 / 池 / 节点 / 卡 / Agent / 集群 / 资源组           */
/* ------------------------------------------------------------------ */

export interface Center {
  id: string;
  code: string;
  name: string;
  region?: string;
  status: string;
  createdAt: string;
  note?: string;
}

export interface Factory {
  id: string;
  code: string;
  name: string;
  centerId: string;
  owner: string;
  timezone: string;
  status: string;
  createdAt: string;
  note?: string;
}

export interface Pool {
  id: string;
  factoryId: string;
  name: string;
  kind: 'general' | 'other';
  nodeIds: string[];
  createdAt: string;
}

export type NodeModel = 'H800' | '昇腾910B' | string;
export type TakeoverStatus = '待接管' | '接管中' | '已接管' | '失败' | '已注销';
export type NodeOrgStatus = '未分配' | '已入池' | '已入群' | '已分组';
export type NodeUsageStatus = '空闲' | '分配中' | '已占用' | '释放中' | '待核对' | '维护';

export interface ComputeNode {
  id: string;
  code: string;
  name: string;
  centerId?: string;
  factoryId?: string;
  poolId?: string;
  nodeModel: NodeModel;
  vendor: string;
  cards: number;
  cardIds: string[];
  cpu?: string;
  memoryGb?: number;
  diskGb?: number;
  network?: string;
  interconnect?: string;
  driver?: string;
  leaseStart?: string;
  leaseEnd?: string;
  hourlyPrice: number;
  takeoverStatus: TakeoverStatus;
  health: HealthStatus;
  org: NodeOrgStatus;
  usage: NodeUsageStatus;
  status: string;
  clusterId?: string | null;
  groupId?: string | null;
  lineId?: string | null;
  agentId?: string | null;
  createdAt: string;
  note?: string;
  maintenanceFrom?: string;
  maintenanceTo?: string;
}

export interface Card {
  id: string;
  assetId?: string;
  nodeId: string;
  slot: number;
  model: string;
  memoryGb: number;
  health: HealthStatus;
  status: '空闲' | '生产中' | '故障' | '维护' | '待核对';
  faultSince?: string;
  replacedFrom?: string;
  note?: string;
}

export interface Agent {
  id: string;
  nodeId: string;
  version: string;
  status: TakeoverStatus;
  health: HealthStatus;
  heartbeatAt: string;
  envCheck: '通过' | '待检查' | '失败';
  tasks?: Array<{ id: string; name: string; status: string; at: string }>;
}

export interface Cluster {
  id: string;
  code: string;
  name: string;
  factoryId: string;
  nodeModel: NodeModel;
  nodeIds: string[];
  health: HealthStatus;
  status: string;
  tasks?: Array<{ id: string; name: string; status: string; at: string }>;
  createdAt: string;
}

export interface Group {
  id: string;
  code: string;
  name: string;
  factoryId: string;
  clusterId: string;
  purpose: string;
  nodeIds: string[];
  allowedRoles: Array<'混合' | 'P' | 'D'>;
  isolation: boolean;
  schedulingConditions?: string;
  linkedLineIds: string[];
  createdAt: string;
}

/** 节点占用记录（用于成本分类与台账逐窗计算）。 */
export interface Occupancy {
  id: string;
  nodeId: string;
  lineId: string;
  startedAt: string;
  endedAt?: string | null;
  reason?: string;
}

/** 故障记录：支持 line / node / card 范围，按时间段可查。 */
export interface FaultRecord {
  id: string;
  targetType: 'line' | 'node' | 'card';
  targetId: string;
  startedAt: string;
  recoveredAt?: string | null;
  status: 'active' | 'recovered';
  reason: string;
  impact?: string;
  recoveredBy?: string;
}

/* ------------------------------------------------------------------ */
/* 模型：模型 / 版本 / 权重 / 镜像 / 配方 / QA / 基线                    */
/* ------------------------------------------------------------------ */

export type ModelCategory =
  | '文本生成'
  | '图像生成'
  | '视频生成'
  | '语音合成'
  | '语音识别'
  | '向量嵌入'
  | '重排序'
  | '其他';

export interface Model {
  id: string;
  name: string;
  vendor: string;
  category: ModelCategory;
  paramScale: string;
  architecture?: string;
  license?: string;
  description?: string;
  createdAt: string;
  status?: string;
}

export interface ModelVersion {
  id: string;
  modelId: string;
  version: string;
  releaseDate: string;
  capabilities: string[];
  maxContext?: number;
  maxOutput?: number;
  notes?: string;
  status: string;
}

export interface WeightVersion {
  id: string;
  modelVersionId: string;
  code: string;
  precision: string;
  quantization?: string;
  format: string;
  sizeGb: number;
  storageRef: string;
  checksum: string;
  status: '已校验' | '草稿' | '停用';
}

export interface ImageVersion {
  id: string;
  repo: string;
  tag: string;
  digest: string;
  models: NodeModel[];
  framework: string;
  frameworkVersion: string;
  runtime: string;
  driverReq?: string;
  checksum?: string;
  status: '已启用' | '停用' | '草稿' | '校验失败';
  createdAt: string;
  note?: string;
}

export interface RecipeVersion {
  id: string;
  code: string;
  name: string;
  version: string;
  modelVersionId: string;
  weightId: string;
  imageId: string;
  nodeModel: NodeModel;
  instanceSpec: {
    role: '混合' | 'P' | 'D';
    topology: '混合' | '分离';
    nodesPerInstance: number;
    cardsPerNode: number;
    memoryGb?: number;
    pSpec?: string;
    dSpec?: string;
    kvTransport?: string;
  };
  parallel: { tp: number; pp: number; dp: number; ep: number };
  inference: {
    maxContext: number;
    maxConcurrency: number;
    batchSize: number;
    gpuMemUtil: number;
    kvCache?: string;
    prefixCache?: boolean;
    chunkedPrefill?: boolean;
    speculativeDecoding?: boolean;
  };
  advanced?: Record<string, unknown>;
  status: '草稿' | '待评测' | '已发布' | '停用';
  createdAt: string;
  updatedAt: string;
  note?: string;
}

export interface QaRecord {
  id: string;
  recipeVersionId: string;
  environment: string;
  reviewer: string;
  testedAt: string;
  scale: string;
  scene: string;
  load: string;
  throughput: Vec;
  hitRate: number;
  quality: string;
  stability: string;
  conclusion: '通过' | '不通过' | '待复核';
  reportRef?: string;
  notes?: string;
}

export interface QaBaselinePoint {
  id: string;
  scaleNodes: number;
  cards: number;
  throughput: Vec;
  hitRate: number;
  method: '实测' | '系数估算' | '线性估算' | '待评测';
  efficiencyFactor?: number;
  inputLength?: number;
  outputLength?: number;
  concurrency?: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
  evidenceRef?: string;
}

export interface QaBaseline {
  id: string;
  recipeVersionId: string;
  kind: 'standard' | 'scene';
  name: string;
  points: QaBaselinePoint[];
  status: '生效' | '历史' | '待生效';
  publishedAt: string;
  effectiveFrom: string;
  replacedBy?: string | null;
  replaceReason?: string;
  notes?: string;
}

/** 场景基线（与 QaBaseline kind=scene 对齐的轻量视图；可独立追加）。 */
export interface SceneBaseline {
  id: string;
  recipeVersionId: string;
  name: string;
  scene: string;
  load: string;
  points: QaBaselinePoint[];
  effectiveFrom: string;
  status: '生效' | '历史' | '待生效';
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/* 生产：产品线 / 产线关联 / 生产线 / 实例                               */
/* ------------------------------------------------------------------ */

export interface ProductLine {
  id: string;
  code: string;
  name: string;
  modelVersionId: string;
  precision: string;
  maxContext: number;
  maxOutput: number;
  capabilities: string[];
  qualityThreshold: string;
  status: '待投产' | '已启用' | '已停产' | '降级';
  health: HealthStatus;
  /** 种子/缓存展示值；选择器以产线实时计算为准。 */
  standardCapacity?: Vec;
  validCapacity?: Vec;
  createdAt: string;
  updatedAt: string;
  notes?: string;
}

export interface LineBinding {
  id: string;
  productionLineId: string;
  productLineId: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  basis: string;
  status: 'active' | 'ended';
  endedReason?: string;
}

export interface ProductionLine {
  id: string;
  code: string;
  name: string;
  factoryId: string;
  clusterId: string;
  groupIds: string[];
  recipeVersionId: string;
  nodeModel: NodeModel;
  /** 单台（一个整机生产单元）的标准产能。 */
  unitCapacity: Vec;
  /** 已通过验收并贡献有效产能的节点数。 */
  scale: number;
  /** 目标节点数（扩容预热期间大于 scale）。 */
  targetScale: number;
  /** 处于预热/扩缩中、尚未通过联验的新增节点数。 */
  pendingScale?: number;
  targetInstances: number;
  deployedInstances: number;
  runningInstances: number;
  healthyInstances: number;
  pendingInstances?: number;
  nodeIds: string[];
  status: '待部署' | '部署中' | '预热中' | '生产中' | '已暂停' | '已停产' | '已归档';
  health: HealthStatus;
  hourlyCost: number;
  productLineId?: string | null;
  createdAt: string;
  updatedAt: string;
  pausedAt?: string | null;
  releasedAt?: string | null;
  note?: string;
}

export interface Instance {
  id: string;
  lineId: string;
  deploymentVersion: string;
  role: '混合' | 'P' | 'D';
  nodeId: string;
  cardIds: string[];
  status: '部署中' | '预热中' | '运行中' | '异常' | '已停止';
  readyAt?: string;
  endpoint?: string;
  faults?: string[];
}

/* ------------------------------------------------------------------ */
/* 客户：客户 / 需求 / 保障                                             */
/* ------------------------------------------------------------------ */

export interface Customer {
  id: string;
  code: string;
  name: string;
  type: '外部客户' | '内部客户';
  source: string;
  externalId?: string;
  status: '正常' | '停用';
  note?: string;
  createdAt: string;
}

export type DemandMode = 'shared' | 'guaranteed';

export interface DemandRawSpec {
  type: 'token_per_s' | 'rpm' | 'tpm' | 'concurrency' | 'daily_tokens';
  input?: number;
  output?: number;
  rpm?: number;
  tpm?: number;
  inputPerReq?: number;
  outputPerReq?: number;
  inputRatio?: number;
  outputRatio?: number;
  concurrency?: number;
  avgDurationSec?: number;
  dailyTokens?: number;
  businessSecondsPerDay?: number;
  peakFactor?: number;
  hitRate?: number;
  note?: string;
}

export interface DemandConversion {
  method?: string;
  formula?: string;
  ruleVersion?: string;
  note?: string;
}

export interface Demand {
  id: string;
  customerId: string;
  productLineId: string;
  mode: DemandMode;
  date: string;
  startTime: string;
  endTime: string;
  startIso: string;
  endIso: string;
  rawSpec: DemandRawSpec;
  conversion: DemandConversion;
  qualityReq?: string;
  requested: Vec;
  evaluated?: Vec | null;
  status: '草稿' | '待评估' | '待满足' | '可确认' | '已确认' | '已取消' | '已失效';
  evaluation?: {
    evaluatedAt: string;
    gap?: Vec;
    earliestConflict?: string | null;
    note?: string;
  };
  createdAt: string;
  updatedAt: string;
  note?: string;
}

export interface Reservation {
  id: string;
  demandId: string;
  customerId: string;
  productLineId: string;
  guaranteed: Vec;
  startIso: string;
  endIso: string;
  status: '生效' | '未来生效' | '已到期' | '已释放' | '已取消';
  supplyBasis: string;
  createdAt: string;
  confirmedBy?: string;
  releasedAt?: string;
  releaseReason?: string;
  note?: string;
}

/* ------------------------------------------------------------------ */
/* 调度：网关 / 策略 / 请求 / 尝试                                      */
/* ------------------------------------------------------------------ */

export interface Gateway {
  id: string;
  name: string;
  status: '运行中' | '降级' | '停用';
  productLineIds: string[];
  healthyTargets: number;
  totalTargets: number;
  traffic?: { qps: number; rpm: number; tpm: number };
  errors?: { rate: number; count: number };
  endpoint?: string;
  note?: string;
}

export type PolicyStrategy = 'round_robin' | 'weighted' | 'pinned';

export interface PolicyTarget {
  lineId: string;
  weight?: number;
}

export interface SchedulingPolicy {
  id: string;
  productLineId: string;
  strategy: PolicyStrategy;
  targets: PolicyTarget[];
  version: number;
  status: '生效' | '草稿' | '历史';
  updatedAt: string;
  updatedBy: string;
  note?: string;
}

export interface RequestAttempt {
  id: string;
  requestId: string;
  lineId?: string;
  instanceId?: string;
  deploymentVersion?: string;
  status: ResultStatus | '超时' | '中断' | '拒绝';
  input?: number;
  hit?: number;
  output?: number;
  missInput?: number;
  ttftMs?: number | null;
  tpotMs?: number | null;
  latencyMs?: number | null;
  error?: string;
}

export interface RequestRecord {
  id: string;
  requestId: string;
  traceId: string;
  customerId: string;
  productLineId: string;
  policyVersion?: number;
  policyResult?: string;
  strategy?: PolicyStrategy;
  status: ResultStatus | '超时' | '中断' | '拒绝';
  createdAt: string;
  attempts: RequestAttempt[];
  input: number;
  hit: number;
  missInput: number;
  output: number;
  processed: number;
  ttftMs?: number | null;
  tpotMs?: number | null;
  latencyMs?: number | null;
  error?: string;
  note?: string;
}

/* ------------------------------------------------------------------ */
/* 告警 / 规则 / 操作日志 / 用户 / 设置                                 */
/* ------------------------------------------------------------------ */

export type AlertLevel = '紧急' | '严重' | '警告' | '提示';
export type AlertStatus = '待确认' | '处理中' | '已恢复' | '已关闭';

export interface AlertTimelineEntry {
  at: string;
  actor?: string;
  action: string;
  note?: string;
}

export interface Alert {
  id: string;
  ruleId?: string;
  level: AlertLevel;
  status: AlertStatus;
  title: string;
  objectType: 'productLine' | 'productionLine' | 'node' | 'card' | 'gateway' | 'factory';
  objectId: string;
  objectName?: string;
  productLineId?: string;
  startedAt: string;
  recoveredAt?: string | null;
  closedAt?: string | null;
  count: number;
  assignee?: string | null;
  impactCustomers?: string[];
  impact?: string;
  timeline: AlertTimelineEntry[];
  resolution?: string;
  note?: string;
}

export interface AlertRule {
  id: string;
  name: string;
  scope: string;
  objectType: string;
  metric: string;
  unit?: string;
  window?: string;
  condition: string;
  durationSec?: number;
  recoverCondition?: string;
  level: AlertLevel;
  enabled: boolean;
  builtin?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuditLog {
  id: string;
  at: string;
  actorId: string;
  actorName: string;
  role: Role;
  action: string;
  objectType: string;
  objectId: string;
  objectName?: string;
  reason?: string;
  before?: string;
  after?: string;
  result: string;
  taskId?: string;
}

export interface User {
  id: string;
  name: string;
  account: string;
  role: Role;
  factoryId: string | null;
  org: string;
  status: '正常' | '停用';
  note?: string;
}

export interface Settings {
  factoryName: string;
  factoryCode: string;
  centerId: string;
  timezone: string;
  owner: string;
  gatewaySummary: string;
  monitoringRetention?: string;
  allowExternalShare?: boolean;
  updatedAt?: string;
}

/* ------------------------------------------------------------------ */
/* 用量 / 成本 / 监控样本 / 历史                                        */
/* ------------------------------------------------------------------ */

export interface UsageRecord {
  id: string;
  bucketStart: string;
  bucketEnd: string;
  productLineId?: string;
  lineId?: string;
  customerId?: string;
  requests: number;
  accepted?: number;
  success: number;
  failed: number;
  timeout?: number;
  interrupted?: number;
  input: number;
  hit: number;
  output: number;
  ttftAvgMs?: number;
  tpotAvgMs?: number;
  note?: string;
  /**
   * live usage：实际已发生、可即时计入的增量用量（如模拟调用）。
   * - live=true：不受 bucketEnd <= clock 限制，窗口过滤放宽为 bucketStart <= end，立即可见；
   * - 种子预置的整小时桶不带 live，仍须 bucketEnd <= clock 才 realized；
   * - 模拟调用应写入独立 live 桶，不修改种子预置的 08:00–09:00 桶。
   */
  live?: boolean;
}

export type CostCategory = 'maintenance' | 'fault' | 'qa' | 'production' | 'idle' | 'unverified';

export interface CostRecord {
  id: string;
  at: string;
  windowStart?: string;
  windowEnd?: string;
  nodeId?: string;
  lineId?: string;
  productLineId?: string;
  category: CostCategory;
  amount: number;
  cardHours?: number;
  hourlyRate?: number;
}

export interface MonitorSample {
  id: string;
  at: string;
  nodeId: string;
  cardId?: string;
  kind: 'node' | 'card';
  computeUtil: number;
  memUtil: number;
  tempC: number;
  powerW: number;
  health: HealthStatus;
  source?: string;
}

export interface DailyHistoryStat {
  date: string;
  requests: number;
  success: number;
  failed: number;
  input: number;
  hit: number;
  output: number;
  processed: number;
  productionCost: number;
  totalCost: number;
  cardHours: number;
  prodCardHours: number;
  idleCardHours: number;
}

export interface HistoryStats {
  daily: DailyHistoryStat[];
}

/** 机型目录与表单样例（fresh 预置；ops 也保留作为参考）。 */
export interface MachineCatalogItem {
  model: string;
  vendor: string;
  cardsPerNode: number;
  memoryGbPerCard: number;
  suggestedHourlyPrice: number;
  supportedImages: string[];
  notes?: string;
}

export interface FreshStep {
  step: number;
  title: string;
  pageId: string;
  path: string;
  desc: string;
}

export interface Catalog {
  machineModels: MachineCatalogItem[];
  formSamples: Record<string, Record<string, unknown>>;
  freshSteps: FreshStep[];
  modelCategories: ModelCategory[];
  roleLabels: Record<Role, string>;
}

/* ------------------------------------------------------------------ */
/* 全局状态                                                             */
/* ------------------------------------------------------------------ */

export const STATE_VERSION = 1;

export interface V4State {
  version: number;
  scenario: Scenario;
  /** 模拟时钟（北京时间 ISO 字符串，例如 2026-12-29T08:00:00+08:00）。 */
  clock: string;
  seq: number;
  factory: Factory | null;
  centers: Center[];
  pools: Pool[];
  nodes: ComputeNode[];
  cards: Card[];
  occupancies: Occupancy[];
  agents: Agent[];
  clusters: Cluster[];
  groups: Group[];
  models: Model[];
  modelVersions: ModelVersion[];
  weights: WeightVersion[];
  images: ImageVersion[];
  recipes: RecipeVersion[];
  qaRecords: QaRecord[];
  qaBaselines: QaBaseline[];
  sceneBaselines: SceneBaseline[];
  productLines: ProductLine[];
  lineBindings: LineBinding[];
  productionLines: ProductionLine[];
  instances: Instance[];
  customers: Customer[];
  demands: Demand[];
  reservations: Reservation[];
  gateways: Gateway[];
  policies: SchedulingPolicy[];
  requests: RequestRecord[];
  alerts: Alert[];
  alertRules: AlertRule[];
  auditLogs: AuditLog[];
  users: User[];
  settings: Settings;
  usage: UsageRecord[];
  costs: CostRecord[];
  monitorSamples: MonitorSample[];
  history: HistoryStats;
  catalog: Catalog;
  /** 故障记录（演示注入与恢复）。 */
  faults: FaultRecord[];
  /** 共享运行标记，域 Track 可读写。 */
  flags: Record<string, unknown>;
  /** 共享元信息，域 Track 可读写。 */
  meta: Record<string, unknown>;
  /** 域模块自定义持久化状态（契约预留，避免后续改共享类型）。 */
  ext: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* 选择器/动作通用类型                                                   */
/* ------------------------------------------------------------------ */

export interface TimeWindow {
  startIso: string;
  endIso: string;
}

export interface LedgerLineRow {
  lineId: string;
  code: string;
  name: string;
  nodeModel: NodeModel;
  standard: Vec;
  effective: Vec;
  healthy: boolean;
}

export interface LedgerCustomerRow {
  customerId: string;
  code: string;
  name: string;
  guaranteed: Vec;
  reservationId: string;
  startIso: string;
  endIso: string;
}

export interface LedgerWindow {
  startIso: string;
  endIso: string;
  productLineId: string;
  standard: Vec;
  effective: Vec;
  guaranteed: Vec;
  remaining: Vec;
  gap: Vec;
  pendingDemand: Vec;
  demandGap: Vec;
  realtimeGapNote: string;
  customers: LedgerCustomerRow[];
  lines: LedgerLineRow[];
  demands: Array<{ demandId: string; customerId: string; evaluated: Vec; status: string }>;
  note?: string;
}

export interface CostBreakdown {
  windowStart: string;
  windowEnd: string;
  seconds: number;
  total: number;
  production: number;
  idle: number;
  fault: number;
  maintenance: number;
  qa: number;
  unverified: number;
  cardHours: {
    total: number;
    production: number;
    idle: number;
    fault: number;
    maintenance: number;
    qa: number;
  };
  segments: Array<{
    startIso: string;
    endIso: string;
    nodeId: string;
    category: CostCategory;
    hours: number;
    cards: number;
    amount: number;
  }>;
}

export interface UnitCostSummary {
  windowStart: string;
  windowEnd: string;
  processedTokens: number;
  productionCost: number;
  totalCost: number;
  productionUnitCost: number | null;
  totalUnitCost: number | null;
}

export interface OverviewRange {
  kind: 'today' | 'yesterday' | 'last7' | 'last30' | 'custom';
  startIso: string;
  endIso: string;
  label: string;
}

export interface OverviewSummary {
  range: OverviewRange;
  processed: number;
  input: number;
  hit: number;
  output: number;
  missInput: number;
  hitRate: number | null;
  requests: number;
  success: number;
  failed: number;
  successRate: number | null;
  productionCost: number;
  totalCost: number;
  productionUnitCost: number | null;
  totalUnitCost: number | null;
  effectiveCapacity: Vec;
  standardCapacity: Vec;
  cardCount: number;
  idleCards: number;
  deployedCards: number;
  deploymentRate: number | null;
  /** 当前小时（时钟所在小时桶）的速率口径，支撑 06 独立成本对照。 */
  currentHour: {
    hourStartIso: string;
    hourEndIso: string;
    processedTokens: number;
    productionCost: number;
    totalCost: number;
    idleCost: number;
    productionUnitCost: number | null;
    totalUnitCost: number | null;
    cardHoursTotal: number;
    cardHoursProduction: number;
    cardHoursIdle: number;
  };
  empty: boolean;
}

export interface RequestStats {
  requests: number;
  processed: number;
  accepted: number;
  success: number;
  failed: number;
  timeout: number;
  successRate: number | null;
  avgTtftMs: number | null;
  avgTpotMs: number | null;
}

export interface RiskItem {
  id: string;
  severity: 'high' | 'medium' | 'low';
  kind: 'guarantee_gap' | 'demand_gap' | 'fault' | 'alert' | 'idle' | 'pending_demand' | 'takeover' | 'pending_qa' | 'unbound_line';
  title: string;
  detail: string;
  productLineId?: string;
  customerIds?: string[];
  path?: string;
  atIso?: string;
  amount?: Vec;
}

export interface SearchResultItem {
  id: string;
  kind: 'page' | 'node' | 'customer' | 'productLine' | 'productionLine' | 'model' | 'demand' | 'alert' | 'request' | 'gateway' | 'user';
  label: string;
  sub?: string;
  path: string;
}