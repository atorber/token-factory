// M4 核算批次领域类型 · 与 docs/v2/contracts/M4-CONTRACTS.md §2.1 及
// backend/internal/domain/m4.go 冻结字段一致。
// 金额/系数以十进制字符串交换；Token/吞吐/次数为非负整数（int64）；时间窗左闭右开。
// 禁止裸 input/output/key/token 键（敏感字段守卫 §2.4）——用量一律复合名
// inputTokens/hitTokens/missTokens/outputTokens，键一律 businessKey/itemKey。

export interface M4Metadata {
  id: string;
  factoryId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  actorId: string;
}

/* ==================== M4-B 账单/保底/核销/开票 ==================== */

export interface SettlementBill extends M4Metadata {
  billPeriodId: string;
  contractId: string;
  enterpriseId?: string;
  channel: string; // enterprise | internal | open
  netConsumption: string;       // 全部净消费
  floorTopUps: string;          // 各组补差合计
  guaranteeFees: string;        // 独立保障费合计
  otherAdjustments: string;     // 其他合同调整
  roundingDebit?: string;       // 尾差单列
  totalReceivable: string;      // 周期应收
  prepaidApplied?: string;      // 预付款核销
  balanceApplied?: string;      // 已扣余额核销
  receivedApplied?: string;     // 已收款核销
  outstanding?: string;         // 未结
  currency: string;
  status: string;               // draft → closed → adjusted | finalized
}

export interface BillLine extends M4Metadata {
  billId: string;
  lineKind: string;             // consumption | floorTopUp | guaranteeFee | adjustment | rounding | tax | carryover | refund
  itemKey: string;              // 行唯一键（幂等）
  contractId?: string;
  serviceItemId?: string;
  floorGroupId?: string;        // 复用 M2 FloorGroup.ID
  refLineId?: string;           // 冲正引用原行（不改历史）
  amount: string;
  currency: string;
  periodStart?: string;
  periodEnd?: string;
  status: string;               // posted | reversed
}

export interface BillPeriod extends M4Metadata {
  period: string;               // 出账周期（YYYY-MM）
  channel?: string;
  contractId?: string;
  startAt: string;
  endAt: string;
  status: string;               // open → closing → closed | reopened
}

export interface BillAdjustment extends M4Metadata {
  billId: string;
  adjustmentType: string;       // credit | debit | refund | correction | rounding
  amount: string;
  refLineId?: string;           // 冲正引用原行
  reason?: string;
  status: string;               // pending | applied
}

export interface BillPayment extends M4Metadata {
  billId: string;
  paymentKind: string;          // cash | prepayment | balance | transfer
  amount: string;
  appliedAmount?: string;
  businessKey: string;          // 支付业务键唯一（核销防重/禁止重复扣款）
  channel?: string;
  currency: string;
  status: string;               // posted | applied | reversed
}

export interface BillInvoice extends M4Metadata {
  billId: string;
  invoiceNo?: string;
  amount: string;
  taxRate?: string;             // 税率（decimal）
  taxAmount?: string;
  currency: string;
  status: string;               // draft → issued | voided
}

export interface GuaranteeFee extends M4Metadata {
  billId: string;
  contractId: string;
  serviceItemId?: string;
  amount: string;
  countsTowardFloor: boolean;   // 保障费是否计入保底（合同显式配置）
  periodStart?: string;
  periodEnd?: string;
  status: string;               // active | applied
}

export interface Prepayment extends M4Metadata {
  contractId: string;
  enterpriseId?: string;
  amount: string;
  consumed: string;
  balance: string;
  currency: string;
  status: string;               // active | exhausted | reversed
}

export interface BalanceOffset extends M4Metadata {
  billId: string;
  sourceKind: string;           // prepayment | balance | received
  sourceId: string;             // Prepayment.ID / Account.ID / BillPayment.ID
  amount: string;
  status: string;               // applied | reversed
}

// GET /api/v2/bills/{id} 后端实际响应：包装对象（非裸 SettlementBill）。
export interface BillDetail {
  bill: SettlementBill;
  lines: BillLine[];
  offsets: BalanceOffset[];
  payments: BillPayment[];
  invoices: BillInvoice[];
  adjustments: BillAdjustment[];
}

/* ==================== M4-B 底座/渠道对账 ==================== */

export interface CostReconciliationItem {
  kind: string;                 // charge | cost | internal | provisional | unknown
  itemKey: string;              // 批次/资源行/费用行引用
  expectedAmount?: string;      // 底座费用
  actualAmount: string;         // 导入费用
  diff?: string;                // 差异（缺成本 "unknown"，不填零）
  note?: string;
}

export interface CostReconciliation extends M4Metadata {
  channel: string;              // lease | internal | ...
  costPeriodId?: string;
  periodStart: string;
  periodEnd: string;
  items?: CostReconciliationItem[];
  internalEliminated?: string;  // 内部收入抵消合计
  status: string;               // running | balanced | unbalanced
}

/* ==================== M4-C 成本：导入/分摊/期间 ==================== */

export interface CostSource extends M4Metadata {
  sourceKind: string;           // lease | resource | internal
  sourceId: string;             // 外部单据号（去重锚点）
  deliveryId?: string;
  allocationId?: string;
  chargeId?: string;
  amount: string;
  currency: string;
  periodStart: string;
  periodEnd: string;
  status: string;               // pending | imported | verified
}

export interface CostImportBatch extends M4Metadata {
  sourceId: string;             // 单据号（去重）
  importedAt: string;
  totalAmount: string;
  currency: string;
  status: string;               // imported | deduplicated（重复导入不新增）
}

export interface CostEntry extends M4Metadata {
  importBatchId: string;
  sourceId: string;             // 单据号（去重键）
  stage: string;                // L1 | L2 | L3
  bucket: string;               // production | reserve | idle | fault | failureLoss | test | build | abnormal
  amount: string;
  currency: string;
  periodStart: string;
  periodEnd: string;
  resourceBatchId?: string;
  resourceGroupId?: string;
  overlapStart?: string;
  overlapEnd?: string;
  status: string;               // provisional | imported | allocated | verified | closed
}

export interface AllocationRuleVersion extends M4Metadata {
  version: string;
  costBasis: string;            // standard | marginal | actual
  factorA?: string;             // 未命中 U 权重 a（decimal）
  factorB?: string;             // 命中 H 权重 b
  factorC?: string;             // 输出 O 权重 c
  effectiveAt?: string;
  status: string;               // draft | active | superseded
}

export interface CostPoolAllocation extends M4Metadata {
  costPeriodId: string;
  allocationRuleVersion: string;
  poolId: string;
  requestId: string;
  weight: string;
  shareAmount: string;
  bucket?: string;
  stage?: string;
}

export interface RequestCostWeight extends M4Metadata {
  requestId: string;
  period: string;
  stage: string;                // L1 | L2 | L3
  missTokens: number;           // U
  hitTokens: number;            // H
  outputTokens: number;         // O
  factorA?: string;             // a
  factorB?: string;             // b
  factorC?: string;             // c
  weight: string;               // decimal
}

export interface CostPeriod extends M4Metadata {
  period: string;
  startAt: string;
  endAt: string;
  unitCost?: string;            // 零产量单位成本为空
  status: string;               // estimated → imported → allocated → verified → closed
}

/* ==================== M4-C 分析：利润/下钻/末期调整/缓存偏差 ==================== */

export interface ProfitView extends M4Metadata {
  period: string;
  costPeriodId?: string;
  kind: string;                 // productionMargin | fullCost
  revenue: string;              // 确认收入
  l1Cost: string;               // GPU 租金
  l2Cost: string;               // L1 + CPU/网络/存储/推理基础设施
  l3Cost: string;               // L2 + 授权/研发/运维/销售/管理
  grossProfit: string;          // 收入 − L2
  fullCostProfit: string;       // 收入 − L3
  internalEliminated?: string;  // 内部交易抵消
  status: string;               // open | closed
}

export interface ProfitLine extends M4Metadata {
  period: string;
  costPeriodId?: string;
  dimension?: string;
  dimensionValue?: string;
  layer: string;                // L1 | L2 | L3（累计展示、禁止跨层相加）
  revenue: string;
  cost: string;                 // 本层累计成本
  grossProfit?: string;
  fullCostProfit?: string;
}

export interface DimensionDrill extends M4Metadata {
  dimension: string;            // time | customer | contract | sales | channel | product | model | machine | resourceBatch | line | policy | peakValley
  dimensionValue: string;
  period: string;
  costPeriodId?: string;
  revenue: string;
  l1Cost: string;
  l2Cost: string;
  l3Cost: string;
  grossProfit?: string;
  fullCostProfit?: string;
  internalEliminated?: string;
  unallocated: boolean;         // 未归属/未分配明示
}

export interface LateAdjustment extends M4Metadata {
  kind: string;                 // lateUsage | refund | costCorrection
  targetBillId?: string;
  targetCostPeriodId?: string;
  relatedAdjustmentId?: string;
  amount: string;
  status: string;               // pending | applied
}

export interface FinalPeriodAdjustment extends M4Metadata {
  costPeriodId?: string;
  billId?: string;
  kind: string;                 // usage | refund | costCorrection | floorReview
  amount: string;
  refLineId?: string;           // 引用原行（不改历史关账）
  status: string;               // pending | applied
}

export interface CacheDeviation extends M4Metadata {
  period: string;
  machineModel?: string;
  leasePriceId?: string;
  trafficVolume?: string;       // 同流量
  plannedCost: string;
  actualCost: string;
  deviation: string;
  status: string;               // analysis（仅分析，不入账）
}

/* ==================== 后端 analytics 实际响应形状（已实现面） ====================
 * 与 M4-CONTRACTS §4.1 冻结面不同：GET /api/v2/profits 与 /api/v2/profits/drill 均
 * 返回**单对象**（非 {items,nextCursor} 分页）。前端按此实际形状解析。
 */

export interface ProfitPayload {
  period: string;
  revenue: string;              // 确认收入
  l1Cost: string;               // GPU 租金
  l2Cost: string;               // L1 + 基础设施
  l3Cost: string;               // L2 + 费销研管
  grossProfit: string;          // 收入 − L2
  fullCostProfit: string;       // 收入 − L3
  grossMargin?: string;         // 利润率（decimal，收入为零时后端 omitempty → 空）
  fullCostMargin?: string;
  internalEliminated: string;
  lines: ProfitLine[];          // L1/L2/L3 累计层
}

export interface ProfitTotals {
  revenue: string;
  l1Cost: string;
  l2Cost: string;
  l3Cost: string;
  internalEliminated: string;
}

export interface DrillPayload {
  dimension: string;
  period: string;
  totals: ProfitTotals;         // 守恒核对：各维求和须回到工厂总额
  rows: DimensionDrill[];       // 未归属/未分配明示（unallocated）
  cacheDeviations: CacheDeviation[]; // 缓存偏差仅分析（内嵌于 drill，无独立端点）
}