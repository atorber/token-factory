// M1 领域类型 · 与 docs/v2/contracts/M1-CONTRACTS.md §2.1 冻结字段一致。
// 金额/系数以十进制字符串交换；Token/吞吐为非负整数（int64，t/s 口径）。
// 除 Metadata 外，字段名与后端 domain/m1.go 的 JSON 标签一一对应。

export interface M1Metadata {
  id: string;
  factoryId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  actorId: string;
}

/* ==================== 供应与试租 (S) ==================== */

export interface Offer extends M1Metadata {
  provider: string;
  externalId: string;
  machine: string;
  cards: number;
  region: string;
  rate: string; // 十进制字符串
  billFrom: string;
  billTo: string;
}

export interface ComputeDemand extends M1Metadata {
  planId: string;
  offerId: string;
  quantity: number;
  alternatives: string[]; // 替代机型 offerId，供工厂确认，禁自动改
  status: string; // draft → submitted → accepted → partiallyDelivered|fulfilled → released
}

export interface Delivery extends M1Metadata {
  demandId: string;
  externalId: string; // 底座批次号
  machine: string;
  totalCards: number;
  acceptedCards: number;
  region: string;
  billFrom: string;
  billTo: string;
  status: string; // delivering → partiallyAccepted → accepted → released
  releaseReceipt?: string;
}

export interface TrialRentCost extends M1Metadata {
  deliveryId: string;
  kind: string; // trial / rent / release
  amount: string;
  currency: string;
  from: string;
  to: string;
}

/* ==================== 配方与 QA (Q) ==================== */

export interface GroupSpec {
  role: string; // full / p / d / kv
  machine: string;
  cardsPerReplica: number;
  replicas: number;
  precision: string;
}

export interface RecipeVersion extends M1Metadata {
  modelDigest: string;
  engineDigest: string;
  imageRef: string;
  tokenizerRef: string;
  topology: string; // mixed | split
  precision: string;
  parallelism: number;
  cacheConfig: unknown;
  contextConfig: unknown;
  groupSpecs: GroupSpec[];
  status: string; // draft → testing → certified → retired
}

export interface FeasiblePoint {
  inputTps: number;
  hitTps: number;
  outputTps: number;
  windowStart: string;
  windowEnd: string;
}

export interface BaselineRun extends M1Metadata {
  recipeVersionId: string;
  scenario: string;
  modelVersion: string;
  tokenizerVersion: string;
  engineDigest: string;
  machine: string;
  cardCount: number;
  precision: string;
  parallel: number;
  cacheConfig: unknown;
  contextDist: unknown;
  ioRatio: string;
  concurrency: number;
  warmup: string;
  observedWindow: string;
  repetitions: number;
  errorRate: string;
  qualityResult: string;
  latencyP50: string;
  latencyP95: string;
  latencyP99: string;
  targetHitRatio: string;
  measuredHitRatio: string; // 可能为 "" 或 "unknown"（缺测）
  feasiblePoints: FeasiblePoint[];
  status: string; // running → passed | failed
}

export interface JointPoint {
  inputTps: number;
  outputTps: number;
  kvThroughputTps?: number;
}

export interface BaselineEvidence {
  machine: string;
  engineDigest: string;
  modelDigest: string;
  topology: string;
  feasiblePoints: FeasiblePoint[];
  jointPoints: JointPoint[];
}

export interface Baseline extends M1Metadata {
  recipeVersionId: string;
  modelDigest: string;
  engineDigest: string;
  topology: string;
  scenario: string;
  evidence: BaselineEvidence;
  thresholds: unknown;
  status: string; // draft → testing → certified → retired
  retireReason?: string;
}

/* ==================== 产线 (P) ==================== */

export interface Line extends M1Metadata {
  name: string;
  modelId: string;
  recipeVersionId: string;
  topology: string; // mixed | split
  baselineId?: string;
  status: string; // planned → allocated → deploying → preheating → accepting → serving → draining → offline
}

export interface LineRevision extends M1Metadata {
  lineId: string;
  topology: string;
  recipeVersionId: string;
  baselineId?: string;
  status: string; // deploying → preheating → accepting → active → retired
}

export interface ResourceGroup extends M1Metadata {
  lineId: string;
  lineRevisionId: string;
  role: string; // full / p / d / kv
  machine: string;
  cardsPerReplica: number;
  replicas: number;
  endpointRef?: string;
}

export interface Instance extends M1Metadata {
  resourceGroupId: string;
  lineId: string;
  externalId: string;
  status: string; // pending → running → drained | terminated
  health: string; // healthy | degraded | unhealthy
}

export interface LineEndpoint extends M1Metadata {
  lineId: string;
  lineRevisionId: string;
  url: string;
  protocol: string;
  status: string;
}

export interface LineAcceptance extends M1Metadata {
  lineId: string;
  lineRevisionId: string;
  baselineId: string;
  feasiblePoints: (FeasiblePoint | JointPoint)[];
  status: string; // pending → passed | failed
}

// GET /api/v2/lines/{id} 统一详情
export interface LineDetail {
  line: Line;
  revision: LineRevision;
  groups: ResourceGroup[];
  instances: Instance[];
  endpoint?: LineEndpoint;
  acceptance?: LineAcceptance;
}

/* ==================== 容量 (P) ==================== */

export interface CapacitySnapshot extends M1Metadata {
  lineId: string;
  scenario: string;
  start: string;
  end: string;
  topology: string;
  inputTps: number;
  outputTps: number;
  bottleneck: string; // p / d / kv / mixed
  jointPoints: JointPoint[];
  sellableInputTps: number;
  sellableOutputTps: number;
}

/* ==================== 通用 ==================== */

export interface OperationTask {
  id: string;
  taskId: string;
  status: string; // queued | running | succeeded | failed
  message?: string;
}