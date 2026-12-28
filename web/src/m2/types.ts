// 客户与销售、计划与产能领域类型（字段与后端接口一致）。
// 金额/系数以十进制字符串交换；Token/吞吐为非负整数（int64，t/s 口径）；时间左闭右开。
// 禁止裸 input/output/key/token 键（敏感字段守卫），一律复合名（inputTps/outputTps/...）。

export interface M2Metadata {
  id: string;
  factoryId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  actorId: string;
}

export interface Scope {
  factoryId: string;
  tenantId: string;
  projectId: string;
  resourceId: string;
}

/* ==================== 客户与销售 ==================== */

export interface Customer extends M2Metadata {
  tenantId: string;
  name: string;
  channel: string; // 外部企业 | 内部业务 | 开放平台
  department?: string;
  salesId?: string; // 归属销售，本人客户过滤
  status: string; // active | suspended | closed
}

export interface Opportunity extends M2Metadata {
  customerId: string;
  salesId: string;
  modelId?: string;
  concurrency?: number;
  inputPeakTps: number;
  outputPeakTps: number;
  serviceWindowStart?: string;
  serviceWindowEnd?: string;
  growthHint?: string;
  isolation?: string;
  ttft?: string;
  outputSpeed?: string;
  probability?: string; // 未签概率 0..1
  status: string; // draft → qualified → quoted → won | lost
}

export interface RequirementInput {
  kind: 'independent' | 'ratio' | 'units';
  inputTps?: number;
  outputTps?: number;
  ioRatio?: string; // 如 "5:1"
  units?: number;
  unitInputTps?: number;
  unitOutputTps?: number;
}

export interface ServiceSpec {
  inputTps: number;
  outputTps: number;
  hitTps?: number;
  timezone?: string;
  calendarRef?: string;
  windowStart?: string;
  windowEnd?: string;
  burstRatio?: string; // 0.20
  concurrency?: number;
  contextLen?: string;
  isolation?: string;
  sla?: string;
  derivation?: string; // 折算来源
  ruleVersion?: string;
}

export interface Requirement extends M2Metadata {
  customerId: string;
  opportunityId?: string;
  source: RequirementInput;
  spec: ServiceSpec;
  status: string; // draft → normalized → quoted → contracted
}

export interface QuoteScenario {
  kind: 'economic' | 'conservative' | 'stress';
  hitRatio?: string;
  leadTimeDays?: number;
  earliestDelivery?: string;
  cost?: string;
  profit?: string;
  assumptions?: string;
  shortfall?: string; // 缺口（无解时）
  validUntil?: string;
}

export interface Quote extends M2Metadata {
  requirementId: string;
  opportunityId?: string;
  version: string;
  priceBaseId?: string;
  scenarios: QuoteScenario[];
  status: string; // draft → signed | expired
}

export interface PriceRule {
  kind: string; // standard | contractFixed | agreement | discount | timeOfUse | tier
  inputRate?: string;
  hitRate?: string;
  outputRate?: string;
  factor?: string; // 缺省 "1"
  discount?: string; // 缺省 "1"
  calendarRef?: string;
  effectiveAt?: string; // 定时生效（由价格发布配置）
  expiresAt?: string;
  stepFrom?: number; // 阶梯起量（由价格发布配置）
}

export interface PriceBase extends M2Metadata {
  skuCode: string;
  version: string;
  scope: Scope;
  effectiveAt?: string;
  expiresAt?: string;
  rules: PriceRule[];
  status: string; // draft → active → retired
}

export interface Contract extends M2Metadata {
  customerId: string;
  tenantId: string;
  salesId: string;
  currentVersionId?: string;
  status: string; // draft → signed → delivering → active → expired | terminated
}

export interface ContractVersion extends M2Metadata {
  contractId: string;
  version: string;
  effectiveAt?: string;
  expiresAt?: string;
  serviceItemIds: string[];
  priceBaseIds: string[];
  changeReason?: string;
  status: string; // draft → signed → superseded | terminated
}

export interface ServiceItem extends M2Metadata {
  contractId: string;
  skuCode: string;
  floorGroupId?: string;
  guarantee: boolean;
  source: RequirementInput;
  spec: ServiceSpec;
  validFrom?: string;
  validTo?: string;
  status: string; // draft | active | superseded
}

export interface FloorGroup extends M2Metadata {
  contractId: string;
  name: string;
  period: string;
  floorAmount: string; // 保底金额
  serviceItemIds: string[];
}

export interface Project extends M2Metadata {
  tenantId: string;
  customerId?: string;
  name: string;
  status: string; // active | suspended | closed
}

export interface Entitlement extends M2Metadata {
  projectId: string;
  contractId: string;
  serviceItemId: string;
  validFrom: string;
  validTo?: string;
  status: string; // pending → active → suspended | expired
}

export interface Quota extends M2Metadata {
  projectId: string;
  entitlementId?: string;
  skuCode: string;
  limitInputTps: number;
  limitOutputTps: number;
  status: string;
}

/* ==================== 计划与产能 ==================== */

export interface Plan extends M2Metadata {
  name: string;
  scenario: string;
  windowStart?: string;
  windowEnd?: string;
  status: string; // draft → approved → stale
}

export interface SupplyDemand extends M2Metadata {
  planId: string;
  windowStart: string;
  windowEnd: string;
  loadType?: string; // channel | serviceItem | forecast
  protectedInputTps: number; // 已签保障与同口径预测较大值
  openInputTps: number;
  probInputTps: number;
  servingInputTps: number; // 在产
  confirmedInputTps: number; // 确定交付
  unconfirmedInputTps: number; // 未确认供给
  protectedOutputTps: number;
  openOutputTps: number;
  servingOutputTps: number;
  confirmedOutputTps: number;
}

export interface CapacityLedger extends M2Metadata {
  lineId: string;
  windowStart: string;
  windowEnd: string;
  certifiedInputTps: number; // 核定
  redundantInputTps: number; // 冗余
  committedInputTps: number; // 承诺
  reservedInputTps: number; // 占用
  certifiedOutputTps: number;
  committedOutputTps: number;
  reservedOutputTps: number;
  surplusInputTps: number; // 余缺（负=缺口）
  surplusOutputTps: number;
  version: number;
}

// V2.1 产能台账统一口径（逐窗双维）：可承诺 C、已锁定 L、剩余可售 S=max(C−L,0)、
// 保障缺口 gap=max(L−C,0)。authoritative=false 表示该时窗无当前核定快照，数值仅为
// 历史台账展示值，不可售。
export interface CapacityPoint extends M2Metadata {
  ledgerId?: string;
  lineId: string;
  supplyId: string;
  windowStart: string;
  windowEnd: string;
  committedInputTps: number;
  lockedInputTps: number;
  sellableInputTps: number;
  gapInputTps: number;
  committedOutputTps: number;
  lockedOutputTps: number;
  sellableOutputTps: number;
  gapOutputTps: number;
  supplyVersion: string;
  eligible: boolean;
  authoritative: boolean;
  authoritativeNote?: string;
  version: number;
  blockedByMaintenance?: boolean;
  loadType?: string;
}

export interface CapacitySlice extends M2Metadata {
  ledgerId: string;
  lineId: string;
  windowStart: string;
  windowEnd: string;
  inputTps: number;
  outputTps: number;
  state: string; // idle | locked | guaranteed | maintenance | released
  version: number;
}

export interface Reservation extends M2Metadata {
  contractId: string;
  serviceItemId: string;
  windowStart: string;
  windowEnd: string;
  lockedInputTps: number;
  lockedOutputTps: number;
  sliceIds: string[];
  version: number;
  status: string; // pending → locked → active → released
}

export interface MaintenanceWindow extends M2Metadata {
  lineId: string;
  windowStart: string;
  windowEnd: string;
  reason?: string;
  status: string; // planned | active | completed | cancelled
}

export interface LowHitStress extends M2Metadata {
  planId: string;
  scenario: string;
  inputTps: number;
  targetHitRatio: string;
  measuredHitRatio: string;
  targetHitTps: number;
  measuredHitTps: number;
  missTpsBaseline: number; // 70% 时未命中
  missTpsActual: number; // 40% 时未命中
  extraCost: string; // 额外生产成本（工厂承担）
  ensureAction?: string;
  threshold?: string;
  sampleNote?: string;
  costBaselinePoint?: string;
  status: string; // recorded | resolved
}

/* ==================== 跨模块容量冲突 ==================== */

export interface CapacityVector {
  inputTps: number;
  outputTps: number;
}

export interface CapacityConflict {
  start: string;
  end: string;
  required: CapacityVector;
  available: CapacityVector;
  shortfall: CapacityVector;
  bottleneck?: string;
  gap?: string;
}