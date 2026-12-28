package domain

import "encoding/json"

// ============ M3 Delivery: routing / batch / metering / pricing / accounts ============
//
// M3 freezes the shared domain model for the "交付" batch (06 §2): rule-based &
// dynamic routing, batch execution, metering settlement, time-of-use discount and
// accounts (T09–T13, T18, T19; R4/R5). These types carry only data + JSON tags;
// business logic lives in the M3 tracks (routing / batch / pricing / accounts) and
// is not part of this freeze.
//
// Naming rulings (see M3-CONTRACTS.md §2): to avoid colliding with legacy S03/S04
// types in models.go, M3 reuses M2's frozen PriceBase (价格版本/价格基础) and names
// new types with a disambiguating prefix — 商品 → RoutingProduct (legacy
// TokenProduct), 阶梯 → PriceTier (legacy TierPrice), 账本 → AccountLedgerEntry
// (legacy LedgerEntry), 套餐 → UsagePackage (legacy TokenPackage).
//
// Field-name constraint (store.guard): the store rejects event payloads and
// commit receipts whose JSON field name normalizes to a reserved word
// (input/output/key/token/prompt/content/messages/secret/credential/password/
// accesskey/rawkey/plainkey/keyhash/apikey/...). Every tag below uses composite
// names (inputTokens/outputTokens/cachedTokens/hitTokens/missTokens/apiKeyId/
// businessKey/usageKey/...); M3 tracks MUST NOT introduce a bare reserved key
// into any event payload or commit receipt.

// M3State is the M3 collection holder, persisted under the "m3" key of
// store.State. Empty collections marshal as [] (aligning with IdentityState,
// M1State and M2State).
type M3State struct {
	RoutingProducts   []RoutingProduct        `json:"routingProducts"`
	SupplyBindings    []SupplyBinding         `json:"supplyBindings"`
	PolicyVersions    []PolicyVersion         `json:"policyVersions"`
	RouteDecisions    []RouteDecision         `json:"routeDecisions"`
	Requests          []Request               `json:"requests"`
	Attempts          []Attempt               `json:"attempts"`
	PriceCalendars    []PriceCalendar         `json:"priceCalendars"`
	TimeBands         []TimeBand              `json:"timeBands"`
	PriceTiers        []PriceTier             `json:"priceTiers"`
	DiscountAuths     []DiscountAuthorization `json:"discountAuthorizations"`
	EmployeeDiscounts []EmployeeDiscount      `json:"employeeDiscounts"`
	Usages            []Usage                 `json:"usages"`
	Charges           []Charge                `json:"charges"`
	Accounts          []Account               `json:"accounts"`
	AccountLedgers    []AccountLedgerEntry    `json:"accountLedgers"`
	UsagePackages     []UsagePackage          `json:"usagePackages"`
	Reconciliations   []Reconciliation        `json:"reconciliations"`
	BatchTasks        []BatchTask             `json:"batchTasks"`
	BatchRows         []BatchRow              `json:"batchRows"`
	BatchOutputs      []BatchOutput           `json:"batchOutputs"`
	MockUpstreams     []MockUpstreamConfig    `json:"mockUpstreams"`
}

// MarshalJSON coerces nil collections to [] so a fresh state encodes stably and
// never emits null for a collection (same rule as IdentityState/M1State/M2State).
func (s M3State) MarshalJSON() ([]byte, error) {
	type wire M3State
	if s.RoutingProducts == nil {
		s.RoutingProducts = []RoutingProduct{}
	}
	if s.SupplyBindings == nil {
		s.SupplyBindings = []SupplyBinding{}
	}
	if s.PolicyVersions == nil {
		s.PolicyVersions = []PolicyVersion{}
	}
	if s.RouteDecisions == nil {
		s.RouteDecisions = []RouteDecision{}
	}
	if s.Requests == nil {
		s.Requests = []Request{}
	}
	if s.Attempts == nil {
		s.Attempts = []Attempt{}
	}
	if s.PriceCalendars == nil {
		s.PriceCalendars = []PriceCalendar{}
	}
	if s.TimeBands == nil {
		s.TimeBands = []TimeBand{}
	}
	if s.PriceTiers == nil {
		s.PriceTiers = []PriceTier{}
	}
	if s.DiscountAuths == nil {
		s.DiscountAuths = []DiscountAuthorization{}
	}
	if s.EmployeeDiscounts == nil {
		s.EmployeeDiscounts = []EmployeeDiscount{}
	}
	if s.Usages == nil {
		s.Usages = []Usage{}
	}
	if s.Charges == nil {
		s.Charges = []Charge{}
	}
	if s.Accounts == nil {
		s.Accounts = []Account{}
	}
	if s.AccountLedgers == nil {
		s.AccountLedgers = []AccountLedgerEntry{}
	}
	if s.UsagePackages == nil {
		s.UsagePackages = []UsagePackage{}
	}
	if s.Reconciliations == nil {
		s.Reconciliations = []Reconciliation{}
	}
	if s.BatchTasks == nil {
		s.BatchTasks = []BatchTask{}
	}
	if s.BatchRows == nil {
		s.BatchRows = []BatchRow{}
	}
	if s.BatchOutputs == nil {
		s.BatchOutputs = []BatchOutput{}
	}
	if s.MockUpstreams == nil {
		s.MockUpstreams = []MockUpstreamConfig{}
	}
	return json.Marshal(wire(s))
}

// ============ Routing: product / supply binding / policy (M3-R) ============

// RoutingProduct is the M3 商品 (goods) aggregate — the stable SKU a customer
// buys. Kind distinguishes a designated model (指定模型) from a smart product
// (智能商品) that may switch among qualified candidates. Distinct from the
// legacy data-plane domain.TokenProduct (S03 catalog + endpoint list).
// Status: draft → active → retired.
type RoutingProduct struct {
	Metadata
	SKUCode string `json:"skuCode"` // 稳定商品码（报价/合同/结算锚点）
	Name    string `json:"name"`
	Kind    string `json:"kind"` // designated | smart
	ModelID string `json:"modelId,omitempty"`
	// 供应候选：智能商品的合格模型/供应池在 SupplyBinding 中绑定
	Status string `json:"status"`
}

// SupplyBinding binds a routing product (or its service item) to a supply pool
// and/or concrete lines. This is the write intent behind R4 step 3 (产线过滤).
// Status: active | superseded.
type SupplyBinding struct {
	Metadata
	ProductID    string   `json:"productId"`
	SupplyPoolID string   `json:"supplyPoolId,omitempty"`
	LineIDs      []string `json:"lineIds,omitempty"`
	BindingKind  string   `json:"bindingKind"` // pool | line
	Status       string   `json:"status"`
}

// PolicyVersion is one immutable routing policy: filter/score weights, bounds,
// cache affinity, circuit breaker, min residency, half-open recovery and a
// content digest. Status: draft → active → superseded.
type PolicyVersion struct {
	Metadata
	Version           string            `json:"version"`
	Digest            string            `json:"digest"` // 内容摘要（发布一致性）
	ScoreWeights      map[string]string `json:"scoreWeights"`
	ScoreBounds       map[string]string `json:"scoreBounds"` // 每项归一上下界（如 "0,1"）
	CacheAffinityTTL  string            `json:"cacheAffinityTtl,omitempty"`
	MinResidence      string            `json:"minResidence,omitempty"` // 最短驻留（策略切换前）
	CircuitWindow     string            `json:"circuitWindow,omitempty"`
	HalfOpenProbe     int               `json:"halfOpenProbe,omitempty"` // 半开探测次数/比例
	RecoveryThreshold string            `json:"recoveryThreshold,omitempty"`
	StaticFallback    map[string]string `json:"staticFallback,omitempty"` // 全缺测回退静态权重
	Status            string            `json:"status"`
}

// CandidateScore is the normalized score of one surviving candidate line/group.
type CandidateScore struct {
	GroupID         string `json:"groupId,omitempty"`
	LineID          string `json:"lineId,omitempty"`
	NormalizedScore string `json:"normalizedScore"` // 0..1 decimal
	CacheEstimate   string `json:"cacheEstimate,omitempty"`
}

// ExclusionReason records why a candidate was filtered out (T09 智能切换记录
// 筛选依据 / T09 排除原因).
type ExclusionReason struct {
	GroupID string `json:"groupId,omitempty"`
	LineID  string `json:"lineId,omitempty"`
	Stage   string `json:"stage"` // auth | model | line | instance | circuit
	Reason  string `json:"reason"`
}

// RouteDecision persists the full route resolution of one request (R4 step 5
// 反馈 & T09 记录筛选依据): candidates, exclusions, normalized scores, cache
// estimate, chosen group and alternates under the applicable policy version.
type RouteDecision struct {
	Metadata
	RequestID       string            `json:"requestId"`
	PolicyVersion   string            `json:"policyVersion"`
	Candidates      []CandidateScore  `json:"candidates"`
	Exclusions      []ExclusionReason `json:"exclusions"`
	ChosenGroup     string            `json:"chosenGroup,omitempty"`
	AlternateGroups []string          `json:"alternateGroups,omitempty"`
	CacheEstimate   string            `json:"cacheEstimate,omitempty"`
	DecidedAt       string            `json:"decidedAt"`
}

// PriceSnapshot is the frozen price card at request acceptance (R5 受理时间锁价,
// T13 流式跨时段沿用受理快照). No Metadata — always embedded in Request/Charge.
type PriceSnapshot struct {
	PriceBaseID      string          `json:"priceBaseId"`
	PriceBaseVersion string          `json:"priceBaseVersion"`
	AcceptedAt       string          `json:"acceptedAt"`     // 受理时间（锁价基准）
	UnitInputRate    string          `json:"unitInputRate"`  // 未命中价 元/百万
	UnitHitRate      string          `json:"unitHitRate"`    // 命中价
	UnitOutputRate   string          `json:"unitOutputRate"` // 输出价
	TimeBandFactor   string          `json:"timeBandFactor,omitempty"`
	TierFactor       string          `json:"tierFactor,omitempty"`
	Discount         string          `json:"discount,omitempty"`
	Segments         []ChargeSegment `json:"segments,omitempty"` // 跨午夜拆段
	Currency         string          `json:"currency"`
	Precision        int             `json:"precision"` // 币种小数位（最小单位舍入）
}

// Request is the M3 routing/attempt aggregate for one client invocation
// (distinct from the legacy data-plane domain.InferenceRequest trace record).
// requestId is the replay-safe business key (Idempotency-Key 之外的服务端键).
// Status: accepted → routed → streaming → delivered | partial | failed | cancelled.
type Request struct {
	Metadata
	RequestID     string        `json:"requestId"`
	TenantID      string        `json:"tenantId"`
	ProjectID     string        `json:"projectId,omitempty"`
	ServiceItemID string        `json:"serviceItemId"`
	ProductID     string        `json:"productId"`
	ContractID    string        `json:"contractId,omitempty"`
	PriceBaseID   string        `json:"priceBaseId,omitempty"`
	Snapshot      PriceSnapshot `json:"snapshot,omitempty"` // 受理时价格/商品/策略快照
	AcceptedAt    string        `json:"acceptedAt"`
	BudgetHold    string        `json:"budgetHold,omitempty"` // 预算预占（decimal）
	Status        string        `json:"status"`

	// ---- M5-T16 acceptance-time attribution snapshots (all omitempty/backward-compatible) ----
	// Filled once at request acceptance from the then-current M2 contract / M1 line-resource
	// state. They never drift when a sales owner is reassigned or a line is renamed. Old
	// persisted Requests without these fields decode to "" = unknown / 未归属 and MUST NOT be
	// backfilled from current configuration.
	SalesID           string `json:"salesId,omitempty"`           // M2 Contract.SalesID at acceptance
	CustomerID        string `json:"customerId,omitempty"`        // M2 Contract.CustomerID at acceptance
	Channel           string `json:"channel,omitempty"`           // M3 Account.Channel at acceptance
	LineID            string `json:"lineId,omitempty"`            // M1 Line.ID
	LineName          string `json:"lineName,omitempty"`          // M1 Line.Name at acceptance (rename-safe label)
	GroupID           string `json:"groupId,omitempty"`           // routing candidate group / supply pool
	ResourceGroupID   string `json:"resourceGroupId,omitempty"`   // M1 ResourceGroup.ID
	ResourceGroupRole string `json:"resourceGroupRole,omitempty"` // full | p | d | kv
	ResourceBatchID   string `json:"resourceBatchId,omitempty"`   // M1 Allocation.DeliveryID
	MachineModel      string `json:"machineModel,omitempty"`      // M1 ResourceGroup.Machine at acceptance
	Topology          string `json:"topology,omitempty"`          // M1 Line/Recipe topology: mixed | split
	PolicyVersion     string `json:"policyVersion,omitempty"`     // routing PolicyVersion at acceptance
}

// Attempt is one execution attempt within a Request (T11 成本追到各次尝试).
// Outcome: pending | success | failed | partial. Usage is the denormalized
// projection of the attempt's metering record (canonical copy in M3State.Usages,
// keyed by usageKey); source=pending marks unknown-usage 挂账.
type Attempt struct {
	Metadata
	RequestID        string `json:"requestId"`
	AttemptNo        int    `json:"attemptNo"`
	LineID           string `json:"lineId,omitempty"`
	GroupID          string `json:"groupId,omitempty"`
	InstanceID       string `json:"instanceId,omitempty"`
	Outcome          string `json:"outcome"`
	PartialDelivered bool   `json:"partialDelivered"` // 流式已向客户端交付部分内容
	TTFT             string `json:"ttft,omitempty"`
	TPOT             string `json:"tpot,omitempty"`
	Usage            Usage  `json:"usage,omitempty"` // 本尝试用量（inputTokens/hitTokens/outputTokens/source）
	Cost             string `json:"cost,omitempty"`  // 本尝试成本（失败尝试保留）
	DurationMs       int64  `json:"durationMs,omitempty"`
	FailureReason    string `json:"failureReason,omitempty"`
}

// ============ Pricing: calendar / time band / tier / discount (M3-F) ============

// CalendarDate is one label on a price calendar. Kind: special | holiday.
// Priority (R5): special date > holiday > weekly template.
type CalendarDate struct {
	Date       string `json:"date"` // YYYY-MM-DD
	Kind       string `json:"kind"`
	TimeBandID string `json:"timeBandId,omitempty"`
}

// PriceCalendar maps dates to time bands (R5 日历). Special dates and holidays
// override the weekly template; a conflicting/empty band blocks publish.
// Status: draft → active → retired.
type PriceCalendar struct {
	Metadata
	Version        string            `json:"version"`
	Timezone       string            `json:"timezone"`
	WeeklyTemplate map[string]string `json:"weeklyTemplate"` // 周几(0-6) -> timeBandId
	SpecialDates   []CalendarDate    `json:"specialDates,omitempty"`
	Holidays       []CalendarDate    `json:"holidays,omitempty"`
	EffectiveAt    string            `json:"effectiveAt,omitempty"`
	ExpiresAt      string            `json:"expiresAt,omitempty"`
	Status         string            `json:"status"`
}

// TimeBand is a intra-day 分时 slot with a price factor (R5; T13 谷时 0.5).
// Window [startHhmm,endHhmm) is half-open and may span midnight.
type TimeBand struct {
	Metadata
	CalendarID string `json:"calendarId"`
	Code       string `json:"code"` // peak | offPeak | valley | ...
	StartHHMM  string `json:"startHhmm"`
	EndHHMM    string `json:"endHhmm"`
	Factor     string `json:"factor"` // 分时系数，缺省 "1"
}

// TierStep is one accumulating ladder segment (左闭右开). To omitted means open
// ended. Factor is the 阶梯系数.
type TierStep struct {
	From   int64  `json:"from"`
	To     int64  `json:"to,omitempty"`
	Factor string `json:"factor"`
}

// PriceTier is a ladder applied per contract dimension / natural cycle (R5 阶梯
// 累进分段). Cross-tier requests split charges; progression is by a persisted
// settlement sequence. Status: draft → active → superseded.
type PriceTier struct {
	Metadata
	PriceBaseID string     `json:"priceBaseId"`
	Dimension   string     `json:"dimension"`  // contract | serviceItem | project
	PeriodKind  string     `json:"periodKind"` // monthly | quarterly | custom
	Steps       []TierStep `json:"steps"`
	Status      string     `json:"status"`
}

// DiscountAuthorization is an authorized discount (R5 折扣授权; T18 授权发布留痕,
// 越权折扣 discount.submit 拒绝且无审批任务). ActorID (Metadata) is the authorizer.
// Status: active | revoked.
type DiscountAuthorization struct {
	Metadata
	ServiceItemID string `json:"serviceItemId"`
	ContractID    string `json:"contractId,omitempty"`
	CustomerID    string `json:"customerId,omitempty"`
	Discount      string `json:"discount"` // 0..1 decimal
	EffectiveAt   string `json:"effectiveAt,omitempty"`
	ExpiresAt     string `json:"expiresAt,omitempty"`
	Status        string `json:"status"`
}

// EmployeeDiscount is an employee-scoped discount (R5 员工折扣). Priority
// 服务项 → 合同 → 客户 takes the first valid value.
// Status: active | revoked.
type EmployeeDiscount struct {
	Metadata
	ServiceItemID string `json:"serviceItemId"`
	ContractID    string `json:"contractId,omitempty"`
	DepartmentID  string `json:"departmentId,omitempty"`
	Discount      string `json:"discount"`
	EffectiveAt   string `json:"effectiveAt,omitempty"`
	ExpiresAt     string `json:"expiresAt,omitempty"`
	Status        string `json:"status"`
}

// ============ Metering / accounts: usage / charge / account / ledger (M3-F) ============

// Usage is the raw metering record for one attempt (T11 用量; R5 计量来源).
// usageKey is globally unique per raw-upstream usage (幂等/重放防重复). Source:
// measured | estimated | pending（未知用量挂账）.
type Usage struct {
	Metadata
	UsageKey     string `json:"usageKey"` // 原始用量唯一键
	RequestID    string `json:"requestId"`
	AttemptNo    int    `json:"attemptNo"`
	InputTokens  int64  `json:"inputTokens"`
	CachedTokens int64  `json:"cachedTokens"`
	HitTokens    int64  `json:"hitTokens"` // 命中量 H（未命中 U = input − hit）
	MissTokens   int64  `json:"missTokens"`
	OutputTokens int64  `json:"outputTokens"`
	Source       string `json:"source"` // measured | estimated | pending
	RecordedAt   string `json:"recordedAt"`
}

// ChargeSegment is one 跨午夜/跨档 split of a charge (T13 跨午夜拆两段).
type ChargeSegment struct {
	SegmentIndex int    `json:"segmentIndex"`
	StartAt      string `json:"startAt"`
	EndAt        string `json:"endAt"`
	InputTokens  int64  `json:"inputTokens"`
	HitTokens    int64  `json:"hitTokens"`
	OutputTokens int64  `json:"outputTokens"`
	Amount       string `json:"amount"` // 分段金额
}

// Charge is one billing line (费用行). businessKey is globally unique (幂等).
// ReversedRef carries the original line for a negative 冲正 (不改原价).
// Status: posted | pending | reversed.
type Charge struct {
	Metadata
	BusinessKey   string        `json:"businessKey"` // 业务键唯一
	RequestID     string        `json:"requestId"`
	AttemptNo     int           `json:"attemptNo,omitempty"`
	PriceSnapshot PriceSnapshot `json:"priceSnapshot"`
	Amount        string        `json:"amount"`
	RoundingDebit string        `json:"roundingDebit,omitempty"` // 舍入尾差单列
	ReversedRef   string        `json:"reversedRef,omitempty"`   // 负向冲正引用原行
	Currency      string        `json:"currency"`
	Status        string        `json:"status"`
}

// Account is one of the three channel accounts (T19): open platform recharge
// balance, internal cost-center, enterprise monthly settlement. Channels are
// independent and traceable; internal revenue is netted on reconciliation.
// Status: active | suspended | closed.
type Account struct {
	Metadata
	Channel      string `json:"channel"` // open | internal | enterprise
	TenantID     string `json:"tenantId,omitempty"`
	CostCenterID string `json:"costCenterId,omitempty"`
	EnterpriseID string `json:"enterpriseId,omitempty"`
	Balance      string `json:"balance,omitempty"`
	Credit       string `json:"credit,omitempty"`    // 企业月结信用额度
	Budget       string `json:"budget,omitempty"`    // 内部成本中心预算
	Hold         string `json:"hold,omitempty"`      // 预占
	Available    string `json:"available,omitempty"` // 可用
	Currency     string `json:"currency"`
	Status       string `json:"status"`
}

// AccountLedgerEntry is an immutable account ledger row (不可变账本, T19 流水).
// Distinct from the legacy domain.LedgerEntry (S03 公开账户流水). businessKey is
// unique. Kind: recharge | debit | hold | release | reverse | refund | writeoff.
type AccountLedgerEntry struct {
	Metadata
	BusinessKey string `json:"businessKey"`
	AccountID   string `json:"accountId"`
	Channel     string `json:"channel"`
	Kind        string `json:"kind"`
	Amount      string `json:"amount"`
	RefEntryID  string `json:"refEntryId,omitempty"` // 冲正/退款引用原行
	RequestID   string `json:"requestId,omitempty"`  // 渠道追踪
	ChargeID    string `json:"chargeId,omitempty"`
	TraceID     string `json:"traceId"` // 渠道追踪键
	Status      string `json:"status"`
}

// UsagePackage is a token package bucket (套餐抵扣, R5 套餐抵扣顺序：先套餐后阶梯).
// Status: active | exhausted | expired.
type UsagePackage struct {
	Metadata
	SKUCode     string `json:"skuCode"`
	AccountID   string `json:"accountId"`
	TotalTokens int64  `json:"totalTokens"`
	UsedTokens  int64  `json:"usedTokens"`
	Currency    string `json:"currency"`
	ValidFrom   string `json:"validFrom,omitempty"`
	ValidTo     string `json:"validTo,omitempty"`
	Status      string `json:"status"`
}

// ReconciliationItem is one difference row of a reconciliation (对账差异项).
type ReconciliationItem struct {
	Kind    string `json:"kind"`    // usage | charge | ledger | pending
	ItemKey string `json:"itemKey"` // 差异项键（账本/费用行引用）
	Amount  string `json:"amount"`
	Diff    string `json:"diff,omitempty"`
}

// Reconciliation reconciles usage/charge/ledger per channel (T19 三渠道可追踪,
// 内部收入合并抵消). Status: running | balanced | unbalanced.
type Reconciliation struct {
	Metadata
	Channel     string               `json:"channel"`
	PeriodStart string               `json:"periodStart"`
	PeriodEnd   string               `json:"periodEnd"`
	Items       []ReconciliationItem `json:"items,omitempty"`
	Status      string               `json:"status"`
}

// ============ Batch: task / row / output (M3-R) ============

// BatchTask is a batch job (T12). Status: validating → queued → running →
// completed | partialFailed | cancelled.
type BatchTask struct {
	Metadata
	BusinessKey   string `json:"businessKey"`
	TenantID      string `json:"tenantId"`
	ProjectID     string `json:"projectId,omitempty"`
	InputFileRef  string `json:"inputFileRef"`
	OutputFileRef string `json:"outputFileRef,omitempty"`
	TotalRows     int    `json:"totalRows"`
	DoneRows      int    `json:"doneRows"`
	FailedRows    int    `json:"failedRows"`
	Status        string `json:"status"`
}

// BatchRow is one row checkpoint (T12 行检查点/幂等键). Status: pending →
// running → succeeded | failed | skipped | cancelled. Succeeded rows reuse their
// result on retry (成功行不重复生产); cancel stops only not-yet-run rows.
type BatchRow struct {
	Metadata
	BatchTaskID    string `json:"batchTaskId"`
	RowNo          int    `json:"rowNo"`
	IdempotencyKey string `json:"idempotencyKey"`      // 行键
	RequestID      string `json:"requestId,omitempty"` // 成功结果复用
	Status         string `json:"status"`
	RetryCount     int    `json:"retryCount"`
	FailureReason  string `json:"failureReason,omitempty"`
}

// BatchOutput guards result-file download by permission (T12 结果按权限下载,
// 同项目/授权; 跨租户/未授权拒绝). Status: ready | revoked.
type BatchOutput struct {
	Metadata
	BatchTaskID       string   `json:"batchTaskId"`
	FileRef           string   `json:"fileRef"`
	TenantID          string   `json:"tenantId"`
	ProjectID         string   `json:"projectId,omitempty"`
	AllowedSubjectIDs []string `json:"allowedSubjectIds,omitempty"`
	Status            string   `json:"status"`
}

// MockUpstreamConfig injects fault/latency/usage-missing behaviour into the
// OpenAI-compatible mock upstream (T09/T11 可配置流式中断/慢/错/用量缺失/延迟).
type MockUpstreamConfig struct {
	Metadata
	EndpointID       string `json:"endpointId,omitempty"`
	StreamAbortAfter int    `json:"streamAbortAfter,omitempty"` // 流式中断注入点（chunk 数，>0 触发）
	DelayMs          int    `json:"delayMs,omitempty"`
	SlowMs           int    `json:"slowMs,omitempty"`
	FailureRate      string `json:"failureRate,omitempty"` // 0..1 decimal
	OmitUsage        bool   `json:"omitUsage"`             // 用量缺失
}
