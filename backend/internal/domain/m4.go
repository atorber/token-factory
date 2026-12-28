package domain

import "encoding/json"

// ============ M4 Accounting: billing / costing / analytics ============
//
// M4 freezes the shared domain model for the "核算" batch (06 §2): 保底月结、
// 底座对账、L2/L3 成本分摊与经营分析 (T14, T15, T16, T19 全域; R5 保底/结算,
// R6 成本与利润). These types carry only data + JSON tags; business logic lives
// in the M4 tracks (billing / costing / analytics) and is not part of this
// freeze.
//
// Naming rulings (see M4-CONTRACTS.md §2): M3 already froze domain.Reconciliation
// (三渠道对账) and domain.ReconciliationItem; M4's 底座费用对账 lands as
// domain.CostReconciliation / domain.CostReconciliationItem to avoid collision.
// M4 does NOT define a new floor-group type — the 保底组 reuses M2's frozen
// domain.FloorGroup (referenced by FloorGroupID). 预付款 is domain.Prepayment;
// 核销 offset is domain.BalanceOffset.
//
// Field-name constraint (store.guard): the store rejects event payloads and
// commit receipts whose JSON field name normalizes to a reserved word
// (input/output/key/token/prompt/content/messages/secret/credential/password/
// accesskey/rawkey/plainkey/keyhash/apikey/auth/authorization/completion/
// responsebody). Every tag below uses composite names (inputTokens/outputTokens/
// hitTokens/missTokens/uTokens/hTokens/oTokens/businessKey/itemKey/sourceId/...);
// M4 tracks MUST NOT introduce a bare reserved key into any event payload or
// commit receipt.
//
// Money / coefficient fields are exchanged as decimal strings; token/throughput
// fields are non-negative int64. All time windows are left-closed right-open.

// M4State is the M4 collection holder, persisted under the "m4" key of
// store.State. Empty collections marshal as [] (aligning with IdentityState,
// M1State, M2State and M3State).
type M4State struct {
	Bills                  []SettlementBill        `json:"bills"`
	BillLines              []BillLine              `json:"billLines"`
	BillPeriods            []BillPeriod            `json:"billPeriods"`
	BillAdjustments        []BillAdjustment        `json:"billAdjustments"`
	BillPayments           []BillPayment           `json:"billPayments"`
	BillInvoices           []BillInvoice           `json:"billInvoices"`
	GuaranteeFees          []GuaranteeFee          `json:"guaranteeFees"`
	Prepayments            []Prepayment            `json:"prepayments"`
	BalanceOffsets         []BalanceOffset         `json:"balanceOffsets"`
	CostReconciliations    []CostReconciliation    `json:"costReconciliations"`
	CostSources            []CostSource            `json:"costSources"`
	CostImportBatches      []CostImportBatch       `json:"costImportBatches"`
	CostEntries            []CostEntry             `json:"costEntries"`
	AllocationRules        []AllocationRuleVersion `json:"allocationRuleVersions"`
	CostPoolAllocations    []CostPoolAllocation    `json:"costPoolAllocations"`
	RequestCostWeights     []RequestCostWeight     `json:"requestCostWeights"`
	CostPeriods            []CostPeriod            `json:"costPeriods"`
	ProfitViews            []ProfitView            `json:"profitViews"`
	ProfitLines            []ProfitLine            `json:"profitLines"`
	DimensionDrills        []DimensionDrill        `json:"dimensionDrills"`
	LateAdjustments        []LateAdjustment        `json:"lateAdjustments"`
	FinalPeriodAdjustments []FinalPeriodAdjustment `json:"finalPeriodAdjustments"`
	CacheDeviations        []CacheDeviation        `json:"cacheDeviations"`
	DemandSupplies         []DemandSupply          `json:"demandSupplies"`
}

// MarshalJSON coerces nil collections to [] so a fresh state encodes stably and
// never emits null for a collection (same rule as IdentityState/M1/M2/M3).
func (s M4State) MarshalJSON() ([]byte, error) {
	type wire M4State
	if s.Bills == nil {
		s.Bills = []SettlementBill{}
	}
	if s.BillLines == nil {
		s.BillLines = []BillLine{}
	}
	if s.BillPeriods == nil {
		s.BillPeriods = []BillPeriod{}
	}
	if s.BillAdjustments == nil {
		s.BillAdjustments = []BillAdjustment{}
	}
	if s.BillPayments == nil {
		s.BillPayments = []BillPayment{}
	}
	if s.BillInvoices == nil {
		s.BillInvoices = []BillInvoice{}
	}
	if s.GuaranteeFees == nil {
		s.GuaranteeFees = []GuaranteeFee{}
	}
	if s.Prepayments == nil {
		s.Prepayments = []Prepayment{}
	}
	if s.BalanceOffsets == nil {
		s.BalanceOffsets = []BalanceOffset{}
	}
	if s.CostReconciliations == nil {
		s.CostReconciliations = []CostReconciliation{}
	}
	if s.CostSources == nil {
		s.CostSources = []CostSource{}
	}
	if s.CostImportBatches == nil {
		s.CostImportBatches = []CostImportBatch{}
	}
	if s.CostEntries == nil {
		s.CostEntries = []CostEntry{}
	}
	if s.AllocationRules == nil {
		s.AllocationRules = []AllocationRuleVersion{}
	}
	if s.CostPoolAllocations == nil {
		s.CostPoolAllocations = []CostPoolAllocation{}
	}
	if s.RequestCostWeights == nil {
		s.RequestCostWeights = []RequestCostWeight{}
	}
	if s.CostPeriods == nil {
		s.CostPeriods = []CostPeriod{}
	}
	if s.ProfitViews == nil {
		s.ProfitViews = []ProfitView{}
	}
	if s.ProfitLines == nil {
		s.ProfitLines = []ProfitLine{}
	}
	if s.DimensionDrills == nil {
		s.DimensionDrills = []DimensionDrill{}
	}
	if s.LateAdjustments == nil {
		s.LateAdjustments = []LateAdjustment{}
	}
	if s.FinalPeriodAdjustments == nil {
		s.FinalPeriodAdjustments = []FinalPeriodAdjustment{}
	}
	if s.CacheDeviations == nil {
		s.CacheDeviations = []CacheDeviation{}
	}
	if s.DemandSupplies == nil {
		s.DemandSupplies = []DemandSupply{}
	}
	return json.Marshal(wire(s))
}

// ============ M4-B billing: bill / period / floor settlement / reconciliation ============

// SettlementBill is the enterprise monthly-settlement bill (月结账单, T14/T19
// 全域). Named SettlementBill to avoid colliding with the legacy data-plane
// domain.Bill (S03 公开账单) in models.go, following the M3 naming ruling.
// It aggregates net consumption, per-floor-group 补差, independent guarantee fees
// and contract adjustments into a receivable, then nets prepayment / deducted
// balance / received payments. Status: draft → closed → adjusted | finalized.
// Re-closing must not add new floor top-ups (幂等).
type SettlementBill struct {
	Metadata
	BillPeriodID     string `json:"billPeriodId"`
	ContractID       string `json:"contractId"`
	EnterpriseID     string `json:"enterpriseId,omitempty"`
	Channel          string `json:"channel"`                   // enterprise | internal | open
	NetConsumption   string `json:"netConsumption"`            // 全部净消费 (decimal)
	FloorTopUps      string `json:"floorTopUps"`               // 各组补差合计 (decimal)
	GuaranteeFees    string `json:"guaranteeFees"`             // 独立保障费合计 (decimal)
	OtherAdjustments string `json:"otherAdjustments"`          // 其他合同调整 (decimal)
	RoundingDebit    string `json:"roundingDebit,omitempty"`   // 尾差单列
	TotalReceivable  string `json:"totalReceivable"`           // 周期应收 (decimal)
	PrepaidApplied   string `json:"prepaidApplied,omitempty"`  // 预付款核销
	BalanceApplied   string `json:"balanceApplied,omitempty"`  // 已扣余额核销
	ReceivedApplied  string `json:"receivedApplied,omitempty"` // 已收款核销
	Outstanding      string `json:"outstanding,omitempty"`     // 未结
	Currency         string `json:"currency"`
	Status           string `json:"status"`
}

// BillLine is one billing detail line (明细/保底进度/补差/保障费/调整/核销).
// LineKind: consumption | floorTopUp | guaranteeFee | adjustment | rounding |
// tax | carryover | refund. Negative 冲正 references the original line via
// RefLineID (不改原历史行).
type BillLine struct {
	Metadata
	BillID        string `json:"billId"`
	LineKind      string `json:"lineKind"`
	ItemKey       string `json:"itemKey"` // 行唯一键（幂等）
	ContractID    string `json:"contractId,omitempty"`
	ServiceItemID string `json:"serviceItemId,omitempty"`
	FloorGroupID  string `json:"floorGroupId,omitempty"` // 复用 M2 FloorGroup.ID
	RefLineID     string `json:"refLineId,omitempty"`    // 冲正引用原行
	Amount        string `json:"amount"`
	Currency      string `json:"currency"`
	PeriodStart   string `json:"periodStart,omitempty"`
	PeriodEnd     string `json:"periodEnd,omitempty"`
	Status        string `json:"status"`
}

// BillPeriod is a billing period (出账周期, 月结). 保底周期 independent of 出账周期:
// a quarterly floor only produces 补差 at quarter end. Status: open → closing →
// closed | reopened. Windows are left-closed right-open.
type BillPeriod struct {
	Metadata
	Period     string `json:"period"` // 出账周期标识 (e.g. YYYY-MM)
	Channel    string `json:"channel,omitempty"`
	ContractID string `json:"contractId,omitempty"`
	StartAt    string `json:"startAt"`
	EndAt      string `json:"endAt"`
	Status     string `json:"status"`
}

// BillAdjustment is a manual/末期 adjustment against a bill (合同调整/退款/冲正/
// 尾差). AdjustmentType: credit | debit | refund | correction | rounding.
// A negative 冲正 references the original line (RefLineID), not rewriting it.
type BillAdjustment struct {
	Metadata
	BillID         string `json:"billId"`
	AdjustmentType string `json:"adjustmentType"`
	Amount         string `json:"amount"`
	RefLineID      string `json:"refLineId,omitempty"` // 冲正引用原行
	Reason         string `json:"reason,omitempty"`
	Status         string `json:"status"` // pending | applied
}

// BillPayment registers a payment against a bill and nets it against the
// receivable (登记支付/核销). 预付款/已扣余额/已收款核销应收; 禁止重复扣款.
// PaymentKind: cash | prepayment | balance | transfer. Payment status is kept
// separate from invoice status (BillInvoice). Status: posted | applied | reversed.
type BillPayment struct {
	Metadata
	BillID        string `json:"billId"`
	PaymentKind   string `json:"paymentKind"`
	Amount        string `json:"amount"`
	AppliedAmount string `json:"appliedAmount,omitempty"`
	BusinessKey   string `json:"businessKey"` // 支付业务键唯一（核销防重）
	Channel       string `json:"channel,omitempty"`
	Currency      string `json:"currency"`
	Status        string `json:"status"`
}

// BillInvoice tracks invoicing status independently of payment (支付/开票状态分离).
// A bill may be invoiced before payment or paid before invoicing. Status:
// draft → issued | voided.
type BillInvoice struct {
	Metadata
	BillID    string `json:"billId"`
	InvoiceNo string `json:"invoiceNo,omitempty"`
	Amount    string `json:"amount"`
	TaxRate   string `json:"taxRate,omitempty"` // 税率 (decimal)
	TaxAmount string `json:"taxAmount,omitempty"`
	Currency  string `json:"currency"`
	Status    string `json:"status"`
}

// GuaranteeFee is an independent 保障费 (独立保障费, T14). Whether it counts
// toward the floor is configured per contract (CountsTowardFloor). Status:
// active | applied.
type GuaranteeFee struct {
	Metadata
	BillID            string `json:"billId"`
	ContractID        string `json:"contractId"`
	ServiceItemID     string `json:"serviceItemId,omitempty"`
	Amount            string `json:"amount"`
	CountsTowardFloor bool   `json:"countsTowardFloor"` // 保障费是否计入保底（合同显式配置）
	PeriodStart       string `json:"periodStart,omitempty"`
	PeriodEnd         string `json:"periodEnd,omitempty"`
	Status            string `json:"status"`
}

// Prepayment is a stored prepaid balance (预付款) that nets the bill receivable.
// Status: active | exhausted | reversed. Consumed increments monotonically;
// 禁止重复扣款.
type Prepayment struct {
	Metadata
	ContractID   string `json:"contractId"`
	EnterpriseID string `json:"enterpriseId,omitempty"`
	Amount       string `json:"amount"`
	Consumed     string `json:"consumed"`
	Balance      string `json:"balance"`
	Currency     string `json:"currency"`
	Status       string `json:"status"`
}

// BalanceOffset records a netting/核销 of receivable against prepayment,
// deducted balance or received payment (预付款/已扣余额/已收款核销应收).
// SourceKind: prepayment | balance | received.
type BalanceOffset struct {
	Metadata
	BillID     string `json:"billId"`
	SourceKind string `json:"sourceKind"` // prepayment | balance | received
	SourceID   string `json:"sourceId"`   // Prepayment.ID / Account.ID / BillPayment.ID
	Amount     string `json:"amount"`
	Status     string `json:"status"` // applied | reversed
}

// ============ M4-B reconciliation: 底座费用对账 / 内部收入抵消 ============

// CostReconciliation reconciles lease billing against M1 charges/offers/delivery/
// allocation and imported cost (底座对账, T19 三渠道/内部收入抵消). Distinct from
// M3's domain.Reconciliation (三渠道 usage/charge/ledger 对账). Missing cost shows
// 未知 (never zero); mismatch differences flow to the adjustment period after
// close. Status: running | balanced | unbalanced.
type CostReconciliation struct {
	Metadata
	Channel            string                   `json:"channel"` // lease | internal | ...
	CostPeriodID       string                   `json:"costPeriodId,omitempty"`
	PeriodStart        string                   `json:"periodStart"`
	PeriodEnd          string                   `json:"periodEnd"`
	Items              []CostReconciliationItem `json:"items,omitempty"`
	InternalEliminated string                   `json:"internalEliminated,omitempty"` // 内部收入抵消合计
	Status             string                   `json:"status"`
}

// CostReconciliationItem is one difference row of a cost reconciliation (差异项).
// Kind: charge | cost | internal | provisional | unknown. Missing cost keeps
// Diff as "unknown" and never a fabricated zero.
type CostReconciliationItem struct {
	Kind           string `json:"kind"`
	ItemKey        string `json:"itemKey"` // 批次/资源行/费用行引用
	ExpectedAmount string `json:"expectedAmount,omitempty"`
	ActualAmount   string `json:"actualAmount"`
	Diff           string `json:"diff,omitempty"` // 差异（缺成本时 "unknown"）
	Note           string `json:"note,omitempty"`
}

// ============ M4-C costing: source / import / entry / allocation ============

// CostSource is a supply-side cost origin (底座批次/资源费用来源): M1 delivery
// batch, allocation, trial-rent charge or an internal resource fee.
// SourceKind: lease | resource | internal.
type CostSource struct {
	Metadata
	SourceKind   string `json:"sourceKind"`             // lease | resource | internal
	SourceID     string `json:"sourceId"`               // 外部单据号（导入去重锚点）
	DeliveryID   string `json:"deliveryId,omitempty"`   // M1 Delivery
	AllocationID string `json:"allocationId,omitempty"` // M1 Allocation
	ChargeID     string `json:"chargeId,omitempty"`     // M1 TrialRentCost
	Amount       string `json:"amount"`
	Currency     string `json:"currency"`
	PeriodStart  string `json:"periodStart"`
	PeriodEnd    string `json:"periodEnd"`
	Status       string `json:"status"` // pending | imported | verified
}

// CostImportBatch records one external cost-document import (费用导入批次) keyed
// by a single sourceId for dedup. Repeat imports of the same document must not
// add new cost entries (T15).
type CostImportBatch struct {
	Metadata
	SourceID    string `json:"sourceId"` // 单据号（去重）
	ImportedAt  string `json:"importedAt"`
	TotalAmount string `json:"totalAmount"`
	Currency    string `json:"currency"`
	Status      string `json:"status"` // imported | deduplicated
}

// CostEntry is one imported cost line split by 批次/资源组/重叠时间 into exactly
// one bucket (有效生产/保障预留/闲置/故障/失败损耗/测试/建设/异常池).
// Stage: L1 | L2 | L3. sourceId is the per-document dedup key; repeated import of
// the same sourceId produces no new entry (T15).
type CostEntry struct {
	Metadata
	ImportBatchID   string `json:"importBatchId"`
	SourceID        string `json:"sourceId"` // 单据号（去重键）
	Stage           string `json:"stage"`    // L1 | L2 | L3
	Bucket          string `json:"bucket"`   // production | reserve | idle | fault | failureLoss | test | build | abnormal
	Amount          string `json:"amount"`
	Currency        string `json:"currency"`
	PeriodStart     string `json:"periodStart"`
	PeriodEnd       string `json:"periodEnd"`
	ResourceBatchID string `json:"resourceBatchId,omitempty"`
	ResourceGroupID string `json:"resourceGroupId,omitempty"`
	OverlapStart    string `json:"overlapStart,omitempty"` // 重叠时间拆分
	OverlapEnd      string `json:"overlapEnd,omitempty"`
	Status          string `json:"status"` // provisional | imported | allocated | verified | closed

	// ---- M5-T16 optional stage/attribution snapshot (omitempty; old data decodes empty = unknown) ----
	// StageRole separates split-line P/D/transport stages and mixed/full lines so one fee is
	// booked into exactly one pool. Unknown/empty for legacy entries: never inferred from
	// current M1 configuration.
	StageRole     string `json:"stageRole,omitempty"`    // p | d | transport | mixed | full
	LineID        string `json:"lineId,omitempty"`       // snapshot line
	LineName      string `json:"lineName,omitempty"`     // snapshot line name (rename-safe)
	MachineModel  string `json:"machineModel,omitempty"` // snapshot machine
	Topology      string `json:"topology,omitempty"`     // mixed | split
	SalesID       string `json:"salesId,omitempty"`      // optional cost-side sales snapshot
	CustomerID    string `json:"customerId,omitempty"`
	Channel       string `json:"channel,omitempty"`
	ContractID    string `json:"contractId,omitempty"`
	PolicyVersion string `json:"policyVersion,omitempty"`
}

// AllocationRuleVersion freezes one allocation rule (分摊规则版本): cost 口径
// Standard (标准/售前) | marginal (边际/调度) | actual (实际/结算) plus the
// request-weight factors a/b/c. Versions append immutably.
type AllocationRuleVersion struct {
	Metadata
	Version     string `json:"version"`
	CostBasis   string `json:"costBasis"`         // standard | marginal | actual
	FactorA     string `json:"factorA,omitempty"` // 未命中 U 权重 (decimal)
	FactorB     string `json:"factorB,omitempty"` // 命中 H 权重 (decimal)
	FactorC     string `json:"factorC,omitempty"` // 输出 O 权重 (decimal)
	EffectiveAt string `json:"effectiveAt,omitempty"`
	Status      string `json:"status"` // draft | active | superseded
}

// CostPoolAllocation allocates a split cost-pool amount to one request by weight
// (分摊结果): share = allocatable × w / Σw. Zero total weight suspends the pool.
type CostPoolAllocation struct {
	Metadata
	CostPeriodID          string `json:"costPeriodId"`
	AllocationRuleVersion string `json:"allocationRuleVersion"`
	PoolID                string `json:"poolId"` // 可分费用池（同 bucket/stage/期间）
	RequestID             string `json:"requestId"`
	Weight                string `json:"weight"`
	ShareAmount           string `json:"shareAmount"`
	Bucket                string `json:"bucket,omitempty"`
	Stage                 string `json:"stage,omitempty"`

	// ---- M5-T16 optional attribution snapshot (omitempty; old data decodes empty = unallocated) ----
	StageRole     string `json:"stageRole,omitempty"`    // pool stage: p | d | transport | mixed | full
	SalesID       string `json:"salesId,omitempty"`      // request acceptance snapshot
	CustomerID    string `json:"customerId,omitempty"`   // request acceptance snapshot
	Channel       string `json:"channel,omitempty"`      // request acceptance snapshot
	LineID        string `json:"lineId,omitempty"`       // request acceptance snapshot
	LineName      string `json:"lineName,omitempty"`     // request acceptance snapshot (rename-safe)
	MachineModel  string `json:"machineModel,omitempty"` // request acceptance snapshot
	Topology      string `json:"topology,omitempty"`     // request acceptance snapshot
	ContractID    string `json:"contractId,omitempty"`
	PolicyVersion string `json:"policyVersion,omitempty"`
	AcceptedAt    string `json:"acceptedAt,omitempty"`
}

// RequestCostWeight is the request attribution weight w = U×a + H×b + O×c (R6).
// U=missTokens, H=hitTokens, O=outputTokens. A pool whose Σw is zero suspends
// allocation for review.
type RequestCostWeight struct {
	Metadata
	RequestID    string `json:"requestId"`
	Period       string `json:"period"`
	Stage        string `json:"stage"`             // L1 | L2 | L3
	MissTokens   int64  `json:"missTokens"`        // U
	HitTokens    int64  `json:"hitTokens"`         // H
	OutputTokens int64  `json:"outputTokens"`      // O
	FactorA      string `json:"factorA,omitempty"` // a
	FactorB      string `json:"factorB,omitempty"` // b
	FactorC      string `json:"factorC,omitempty"` // c
	Weight       string `json:"weight"`            // decimal
	// Optional weight provenance (M5-T16): mixed lines prefer engine actual consumption
	// when present; otherwise QA-calibrated factorA/B/C weights apply.
	ActualConsumed string `json:"actualConsumed,omitempty"`
	WeightSource   string `json:"weightSource,omitempty"` // engineActual | engineMissing | qaCalibrated
}

// CostPeriod is a cost close period (成本期间): estimated → imported → allocated
// → verified → closed. Zero-volume produces an empty unit cost but the whole
// fee still belongs (闲置保留). Late adjustments go to the adjustment period and
// never rewrite a closed period. Windows left-closed right-open.
type CostPeriod struct {
	Metadata
	Period   string `json:"period"`
	StartAt  string `json:"startAt"`
	EndAt    string `json:"endAt"`
	UnitCost string `json:"unitCost,omitempty"` // 零产量时为空
	Status   string `json:"status"`
}

// ============ M4-C analytics: profit view / line / drill / adjustments ============

// ProfitView is a period operating view (经营视图). Production gross profit =
// 确认收入 − L2; full-cost profit = 确认收入 − L3; revenue=0 ⇒ rate empty.
type ProfitView struct {
	Metadata
	Period             string `json:"period"`
	CostPeriodID       string `json:"costPeriodId,omitempty"`
	Kind               string `json:"kind"`                         // productionMargin | fullCost
	Revenue            string `json:"revenue"`                      // 确认收入
	L1Cost             string `json:"l1Cost"`                       // GPU 租金
	L2Cost             string `json:"l2Cost"`                       // L1 + CPU/网络/存储/推理基础设施
	L3Cost             string `json:"l3Cost"`                       // L2 + 授权/研发/运维/销售/管理
	GrossProfit        string `json:"grossProfit"`                  // 收入 − L2
	FullCostProfit     string `json:"fullCostProfit"`               // 收入 − L3
	InternalEliminated string `json:"internalEliminated,omitempty"` // 内部交易抵消
	Status             string `json:"status"`
}

// ProfitLine carries one layer slice (L1/L2/L3) plus revenue / margin / full-cost
// profit for a dimension value. Layers are cumulative and MUST NOT be summed
// across layers (L1–L3 累计不跨层相加).
type ProfitLine struct {
	Metadata
	Period         string `json:"period"`
	CostPeriodID   string `json:"costPeriodId,omitempty"`
	Dimension      string `json:"dimension,omitempty"`
	DimensionValue string `json:"dimensionValue,omitempty"`
	Layer          string `json:"layer"` // L1 | L2 | L3
	Revenue        string `json:"revenue"`
	Cost           string `json:"cost"` // 本层累计成本
	GrossProfit    string `json:"grossProfit,omitempty"`
	FullCostProfit string `json:"fullCostProfit,omitempty"`
}

// DimensionDrill is one multi-dimensional profit drill (多维利润下钻). Every
// dimension including 非请求项 must reconcile back to the factory total; 未归属/
// 未分配 shown explicitly (Unallocated). Dimensions: time | customer | contract |
// sales | channel | product | model | machine | resourceBatch | line | policy |
// peakValley.
type DimensionDrill struct {
	Metadata
	Dimension          string `json:"dimension"`
	DimensionValue     string `json:"dimensionValue"`
	Period             string `json:"period"`
	CostPeriodID       string `json:"costPeriodId,omitempty"`
	Revenue            string `json:"revenue"`
	L1Cost             string `json:"l1Cost"`
	L2Cost             string `json:"l2Cost"`
	L3Cost             string `json:"l3Cost"`
	GrossProfit        string `json:"grossProfit,omitempty"`
	FullCostProfit     string `json:"fullCostProfit,omitempty"`
	InternalEliminated string `json:"internalEliminated,omitempty"`
	Unallocated        bool   `json:"unallocated"` // 未归属/未分配明示
}

// LateAdjustment records 迟到用量/退款/成本纠正 and writes a related adjustment
// ticket without rewriting historical closed periods (末期调整/迟到用量写关联调整单
// 不改历史关账).
type LateAdjustment struct {
	Metadata
	Kind                string `json:"kind"` // lateUsage | refund | costCorrection
	TargetBillID        string `json:"targetBillId,omitempty"`
	TargetCostPeriodID  string `json:"targetCostPeriodId,omitempty"`
	RelatedAdjustmentID string `json:"relatedAdjustmentId,omitempty"` // BillAdjustment / FinalPeriodAdjustment
	Amount              string `json:"amount"`
	Status              string `json:"status"` // pending | applied
}

// FinalPeriodAdjustment is a period-end adjustment (末期调整) against a closed
// cost/bill period, referencing the original line rather than rewriting it.
type FinalPeriodAdjustment struct {
	Metadata
	CostPeriodID string `json:"costPeriodId,omitempty"`
	BillID       string `json:"billId,omitempty"`
	Kind         string `json:"kind"` // usage | refund | costCorrection | floorReview
	Amount       string `json:"amount"`
	RefLineID    string `json:"refLineId,omitempty"` // 引用原行（不改历史关账）
	Status       string `json:"status"`              // pending | applied
}

// CacheDeviation compares planned vs actual cost for the same traffic/machine/
// lease price (缓存偏差损益, 同流量/同机型/同租价). Analysis-only: it MUST NOT be
// booked twice into profit (禁止重复入账).
type CacheDeviation struct {
	Metadata
	Period        string `json:"period"`
	MachineModel  string `json:"machineModel,omitempty"`
	LeasePriceID  string `json:"leasePriceId,omitempty"`
	TrafficVolume string `json:"trafficVolume,omitempty"` // 同流量 (decimal)
	PlannedCost   string `json:"plannedCost"`
	ActualCost    string `json:"actualCost"`
	Deviation     string `json:"deviation"`
	Status        string `json:"status"` // analysis
}

// DemandSupply is a provisional planning projection for cost-profit supply/demand
// analysis (供需/成本-利润规划分析占位). Minimal at freeze; extend by M4-C if
// 06 §2 成本分摊/利润分析 requires it.
type DemandSupply struct {
	Metadata
	Period     string `json:"period"`
	Dimension  string `json:"dimension,omitempty"`
	SupplyCost string `json:"supplyCost,omitempty"`
	Demand     string `json:"demand,omitempty"`
	Note       string `json:"note,omitempty"`
	Status     string `json:"status"` // projected
}
