// M3 领域类型 · 与 docs/v2/contracts/M3-CONTRACTS.md §2.1 及 backend/internal/domain/m3.go 冻结字段一致。
// 金额/系数以十进制字符串交换；Token/吞吐/次数为非负整数（int64）；时间窗左闭右开。
// 禁止裸 input/output/key/token 键（敏感字段守卫 §2.4），一律复合名（inputTokens/businessKey/usageKey/...）。

export interface M3Metadata {
  id: string;
  factoryId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  actorId: string;
}

/* ==================== 路由 (M3-R) ==================== */

export interface RoutingProduct extends M3Metadata {
  skuCode: string;
  name: string;
  kind: string; // designated | smart
  modelId?: string;
  status: string; // draft → active → retired
}

export interface SupplyBinding extends M3Metadata {
  productId: string;
  supplyPoolId?: string;
  lineIds?: string[];
  bindingKind: string; // pool | line
  status: string; // active | superseded
}

export interface PolicyVersion extends M3Metadata {
  version: string;
  digest: string;
  scoreWeights: Record<string, string>;
  scoreBounds: Record<string, string>;
  cacheAffinityTtl?: string;
  minResidence?: string;
  circuitWindow?: string;
  halfOpenProbe?: number;
  recoveryThreshold?: string;
  staticFallback?: Record<string, string>;
  status: string; // draft → active → superseded
}

export interface CandidateScore {
  groupId?: string;
  lineId?: string;
  normalizedScore: string;
  cacheEstimate?: string;
}

export interface ExclusionReason {
  groupId?: string;
  lineId?: string;
  stage: string; // auth | model | line | instance | circuit
  reason: string;
}

export interface RouteDecision extends M3Metadata {
  requestId: string;
  policyVersion: string;
  candidates: CandidateScore[];
  exclusions: ExclusionReason[];
  chosenGroup?: string;
  alternateGroups?: string[];
  cacheEstimate?: string;
  decidedAt: string;
}

export interface ChargeSegment {
  segmentIndex: number;
  startAt: string;
  endAt: string;
  inputTokens: number;
  hitTokens: number;
  outputTokens: number;
  amount: string;
}

export interface PriceSnapshot {
  priceBaseId: string;
  priceBaseVersion: string;
  acceptedAt: string;
  unitInputRate: string;
  unitHitRate: string;
  unitOutputRate: string;
  timeBandFactor?: string;
  tierFactor?: string;
  discount?: string;
  segments?: ChargeSegment[];
  currency: string;
  precision: number;
}

export interface Request extends M3Metadata {
  requestId: string;
  tenantId: string;
  projectId?: string;
  serviceItemId: string;
  productId: string;
  contractId?: string;
  priceBaseId?: string;
  snapshot?: PriceSnapshot;
  acceptedAt: string;
  budgetHold?: string;
  status: string; // accepted → routed → streaming → delivered | partial | failed | cancelled
}

export interface Usage extends M3Metadata {
  usageKey: string;
  requestId: string;
  attemptNo: number;
  inputTokens: number;
  cachedTokens: number;
  hitTokens: number;
  missTokens: number;
  outputTokens: number;
  source: string; // measured | estimated | pending
  recordedAt: string;
}

export interface Attempt extends M3Metadata {
  requestId: string;
  attemptNo: number;
  lineId?: string;
  groupId?: string;
  instanceId?: string;
  outcome: string; // pending | success | failed | partial
  partialDelivered: boolean;
  ttft?: string;
  tpot?: string;
  usage?: Usage;
  cost?: string;
  durationMs?: number;
  failureReason?: string;
}

/* ==================== 计价 (M3-F) ==================== */

export interface CalendarDate {
  date: string;
  kind: string; // special | holiday
  timeBandId?: string;
}

export interface PriceCalendar extends M3Metadata {
  version: string;
  timezone: string;
  weeklyTemplate: Record<string, string>;
  specialDates?: CalendarDate[];
  holidays?: CalendarDate[];
  effectiveAt?: string;
  expiresAt?: string;
  status: string; // draft → active → retired
}

export interface TimeBand extends M3Metadata {
  calendarId: string;
  code: string; // peak | offPeak | valley | ...
  startHhmm: string;
  endHhmm: string;
  factor: string;
}

export interface TierStep {
  from: number;
  to?: number;
  factor: string;
}

export interface PriceTier extends M3Metadata {
  priceBaseId: string;
  dimension: string; // contract | serviceItem | project
  periodKind: string; // monthly | quarterly | custom
  steps: TierStep[];
  status: string;
}

export interface DiscountAuthorization extends M3Metadata {
  serviceItemId: string;
  contractId?: string;
  customerId?: string;
  discount: string; // 0..1 decimal
  effectiveAt?: string;
  expiresAt?: string;
  status: string; // active | revoked
}

/* ==================== 计量/结算 (M3-F) ==================== */

export interface Charge extends M3Metadata {
  businessKey: string;
  requestId: string;
  attemptNo?: number;
  priceSnapshot: PriceSnapshot;
  amount: string;
  roundingDebit?: string;
  reversedRef?: string;
  currency: string;
  status: string; // posted | pending | reversed
}

export interface Account extends M3Metadata {
  channel: string; // open | internal | enterprise
  tenantId?: string;
  costCenterId?: string;
  enterpriseId?: string;
  balance?: string;
  credit?: string;
  budget?: string;
  hold?: string;
  available?: string;
  currency: string;
  status: string; // active | suspended | closed
}

export interface AccountLedgerEntry extends M3Metadata {
  businessKey: string;
  accountId: string;
  channel: string;
  kind: string; // recharge | debit | hold | release | reverse | refund | writeoff
  amount: string;
  refEntryId?: string;
  requestId?: string;
  chargeId?: string;
  traceId: string;
  status: string; // posted | reversed
}

export interface UsagePackage extends M3Metadata {
  skuCode: string;
  accountId: string;
  totalTokens: number;
  usedTokens: number;
  currency: string;
  validFrom?: string;
  validTo?: string;
  status: string; // active | exhausted | expired
}

export interface ReconciliationItem {
  kind: string; // usage | charge | ledger | pending
  itemKey: string;
  amount: string;
  diff?: string;
}

export interface Reconciliation extends M3Metadata {
  channel: string;
  periodStart: string;
  periodEnd: string;
  items?: ReconciliationItem[];
  status: string; // running | balanced | unbalanced
}

/* ==================== 批量 (M3-R) ==================== */

export interface BatchTask extends M3Metadata {
  businessKey: string;
  tenantId: string;
  projectId?: string;
  inputFileRef: string;
  outputFileRef?: string;
  totalRows: number;
  doneRows: number;
  failedRows: number;
  status: string; // validating → queued → running → completed | partialFailed | cancelled
}

export interface BatchRow extends M3Metadata {
  batchTaskId: string;
  rowNo: number;
  idempotencyKey: string;
  requestId?: string;
  status: string; // pending → running → succeeded | failed | skipped | cancelled
  retryCount: number;
  failureReason?: string;
}

export interface BatchOutput extends M3Metadata {
  batchTaskId: string;
  fileRef: string;
  tenantId: string;
  projectId?: string;
  allowedSubjectIds?: string[];
  status: string; // ready | revoked
}

/* ==================== 通用查询/输入 DTO ==================== */

export interface ReplayInput {
  sample?: Record<string, unknown>; // 脱敏样本特征（禁止裸 input/output/key 键）
  requestId?: string;
  timeRange?: { start?: string; end?: string };
  oldPolicyVersion?: string;
  candidatePolicyVersion?: string;
}

export interface ReplayResult {
  requestId?: string;
  policyVersion?: string;
  candidates: CandidateScore[];
  exclusions: ExclusionReason[];
  chosenGroup?: string;
  alternateGroups?: string[];
  cacheEstimate?: string;
  coverageHits?: number;
  coverageTotal?: number;
  coveragePct?: string;
  diff?: Record<string, unknown>;
  note?: string;
}

export interface RequestTrace {
  request: Request;
  attempts?: Attempt[];
  decision?: RouteDecision;
  charges?: Charge[];
  usages?: Usage[];
}