package domain

import "encoding/json"

// ============ M2 Business: commerce / planning / capacity governance ============
//
// M2 freezes the shared domain model for the "经营" batch (06 §2): customer,
// opportunity, requirement normalization, quote simulation, price base, contract
// versioning, project activation, plan/supply-demand, capacity ledger/slice,
// reservation, maintenance window and low-hit stress. These types carry only data
// + JSON tags; business logic lives in the M2 tracks (commerce / planning) and is
// not part of this freeze.
//
// Field-name constraint (docs/v2/contracts/M2-CONTRACTS.md §2): the store's
// sensitive-field guard rejects event payloads and commit receipts whose JSON
// field name normalizes to a reserved word (input/output/key/token/prompt/
// content/messages/secret/credential/...). Every tag below uses composite names
// (inputTps/outputTps/hitTps/ioRatio/...); M2 tracks MUST NOT introduce a bare
// "input"、"output"、"key"、"token"、"prompt"、"content" or "messages" key into any
// event payload or commit receipt.

// M2State is the M2 collection holder, persisted under the "m2" key of
// store.State. Empty collections marshal as [] (aligning with IdentityState).
type M2State struct {
	Customers          []Customer          `json:"customers"`
	Opportunities      []Opportunity       `json:"opportunities"`
	Requirements       []Requirement       `json:"requirements"`
	Quotes             []Quote             `json:"quotes"`
	PriceBases         []PriceBase         `json:"priceBases"`
	Contracts          []Contract          `json:"contracts"`
	ContractVersions   []ContractVersion   `json:"contractVersions"`
	ServiceItems       []ServiceItem       `json:"serviceItems"`
	FloorGroups        []FloorGroup        `json:"floorGroups"`
	Projects           []Project           `json:"projects"`
	Entitlements       []Entitlement       `json:"entitlements"`
	Quotas             []Quota             `json:"quotas"`
	Plans              []Plan              `json:"plans"`
	SupplyDemands      []SupplyDemand      `json:"supplyDemands"`
	CapacityLedgers    []CapacityLedger    `json:"capacityLedgers"`
	CapacitySlices     []CapacitySlice     `json:"capacitySlices"`
	Reservations       []Reservation       `json:"reservations"`
	MaintenanceWindows []MaintenanceWindow `json:"maintenanceWindows"`
	LowHitStresses     []LowHitStress      `json:"lowHitStresses"`
}

// MarshalJSON coerces nil collections to [] so a fresh state encodes stably and
// never emits null for a collection (same rule as IdentityState and M1State).
func (s M2State) MarshalJSON() ([]byte, error) {
	type wire M2State
	if s.Customers == nil {
		s.Customers = []Customer{}
	}
	if s.Opportunities == nil {
		s.Opportunities = []Opportunity{}
	}
	if s.Requirements == nil {
		s.Requirements = []Requirement{}
	}
	if s.Quotes == nil {
		s.Quotes = []Quote{}
	}
	if s.PriceBases == nil {
		s.PriceBases = []PriceBase{}
	}
	if s.Contracts == nil {
		s.Contracts = []Contract{}
	}
	if s.ContractVersions == nil {
		s.ContractVersions = []ContractVersion{}
	}
	if s.ServiceItems == nil {
		s.ServiceItems = []ServiceItem{}
	}
	if s.FloorGroups == nil {
		s.FloorGroups = []FloorGroup{}
	}
	if s.Projects == nil {
		s.Projects = []Project{}
	}
	if s.Entitlements == nil {
		s.Entitlements = []Entitlement{}
	}
	if s.Quotas == nil {
		s.Quotas = []Quota{}
	}
	if s.Plans == nil {
		s.Plans = []Plan{}
	}
	if s.SupplyDemands == nil {
		s.SupplyDemands = []SupplyDemand{}
	}
	if s.CapacityLedgers == nil {
		s.CapacityLedgers = []CapacityLedger{}
	}
	if s.CapacitySlices == nil {
		s.CapacitySlices = []CapacitySlice{}
	}
	if s.Reservations == nil {
		s.Reservations = []Reservation{}
	}
	if s.MaintenanceWindows == nil {
		s.MaintenanceWindows = []MaintenanceWindow{}
	}
	if s.LowHitStresses == nil {
		s.LowHitStresses = []LowHitStress{}
	}
	return json.Marshal(wire(s))
}

// ============ Commerce: customer / opportunity / requirement (M2-B) ============

// Customer is a sellable account (02 §1 交易 商机/合同). Channel is 外部企业 |
// 内部业务 | 开放平台. SalesID is the owning sales subject for scoping.
type Customer struct {
	Metadata
	TenantID   string `json:"tenantId"`
	Name       string `json:"name"`
	Channel    string `json:"channel"`
	Department string `json:"department,omitempty"`
	SalesID    string `json:"salesId,omitempty"`
	Status     string `json:"status"` // active | suspended | closed
}

// Opportunity is a sales opportunity (P01): business volume, service window,
// model, latency and growth hints used to drive quote simulation.
// Status: draft → qualified → quoted → won | lost.
type Opportunity struct {
	Metadata
	CustomerID         string `json:"customerId"`
	SalesID            string `json:"salesId"`
	ModelID            string `json:"modelId,omitempty"`
	Concurrency        int64  `json:"concurrency,omitempty"`
	InputPeakTps       int64  `json:"inputPeakTps"`
	OutputPeakTps      int64  `json:"outputPeakTps"`
	ServiceWindowStart string `json:"serviceWindowStart,omitempty"`
	ServiceWindowEnd   string `json:"serviceWindowEnd,omitempty"`
	GrowthHint         string `json:"growthHint,omitempty"`
	Isolation          string `json:"isolation,omitempty"`
	TTFT               string `json:"ttft,omitempty"`
	OutputSpeed        string `json:"outputSpeed,omitempty"` // 单请求输出速度
	Probability        string `json:"probability,omitempty"` // 未签商机概率（十进制 0..1）
	Status             string `json:"status"`
}

// RequirementInput is the original (pre-normalization) business spec of a
// requirement — one of the three T01 forms. Structured fields (never a raw
// "input"/"output" blob) keep the representation safe under the store guard.
type RequirementInput struct {
	Kind          string `json:"kind"`                    // independent | ratio | units
	InputTps      int64  `json:"inputTps,omitempty"`      // independent：独立输入
	OutputTps     int64  `json:"outputTps,omitempty"`     // independent/ratio：输出
	IORatio       string `json:"ioRatio,omitempty"`       // ratio：输入:输出（如 "5:1"）
	Units         int    `json:"units,omitempty"`         // units：单元数
	UnitInputTps  int64  `json:"unitInputTps,omitempty"`  // units：每单元输入
	UnitOutputTps int64  `json:"unitOutputTps,omitempty"` // units：每单元输出
}

// ServiceSpec is the normalized dual-dimension service spec (T01 output), shared
// by requirements and service items. HitTps is the cache-hit slice (T08).
type ServiceSpec struct {
	InputTps    int64  `json:"inputTps"`
	OutputTps   int64  `json:"outputTps"`
	HitTps      int64  `json:"hitTps,omitempty"`
	Timezone    string `json:"timezone,omitempty"`
	CalendarRef string `json:"calendarRef,omitempty"`
	WindowStart string `json:"windowStart,omitempty"`
	WindowEnd   string `json:"windowEnd,omitempty"`
	BurstRatio  string `json:"burstRatio,omitempty"` // 突发边界（十进制，如 0.20）
	Concurrency int64  `json:"concurrency,omitempty"`
	ContextLen  string `json:"contextLen,omitempty"`
	Isolation   string `json:"isolation,omitempty"`
	SLA         string `json:"sla,omitempty"`
	Derivation  string `json:"derivation,omitempty"`  // 折算来源（三规格之一）
	RuleVersion string `json:"ruleVersion,omitempty"` // 折算规则版本
}

// Requirement is a normalized business requirement (T01): the original input,
// the standardized dual-dim spec, and bounded business context.
// Status: draft → normalized → quoted → contracted.
type Requirement struct {
	Metadata
	CustomerID    string           `json:"customerId"`
	OpportunityID string           `json:"opportunityId,omitempty"`
	Source        RequirementInput `json:"source"` // 原始商务规格
	Spec          ServiceSpec      `json:"spec"`   // 标准化双维结果
	Status        string           `json:"status"`
}

// ============ Commerce: quote & price base (M2-B) ============

// QuoteScenario is one cached-scenario projection of a quote: lead time, cost and
// profit under one hit-ratio assumption (04 R3). Kind: economic | conservative |
// stress. Cost/Profit/Assumptions are decimal strings.
type QuoteScenario struct {
	Kind             string `json:"kind"`
	HitRatio         string `json:"hitRatio,omitempty"`
	LeadTimeDays     int    `json:"leadTimeDays,omitempty"`
	EarliestDelivery string `json:"earliestDelivery,omitempty"`
	Cost             string `json:"cost,omitempty"`
	Profit           string `json:"profit,omitempty"`
	Assumptions      string `json:"assumptions,omitempty"`
	Shortfall        string `json:"shortfall,omitempty"` // 缺口（无解时）
	ValidUntil       string `json:"validUntil,omitempty"`
}

// Quote is a versioned quotation. Simulation does not consume real capacity nor
// change business state; only a saved quote carries scenarios.
// Status: draft → signed | expired.
type Quote struct {
	Metadata
	RequirementID string          `json:"requirementId"`
	OpportunityID string          `json:"opportunityId,omitempty"`
	Version       string          `json:"version"`
	PriceBaseID   string          `json:"priceBaseId,omitempty"`
	Scenarios     []QuoteScenario `json:"scenarios"`
	Status        string          `json:"status"`
}

// PriceRule is one price cell of a price base: standard, contract-fixed price,
// agreement price or discount. Timing/calendar/tier enforcement is M3; the fields
// are predefined here, but M2 only computes quote/contract base quotes and
// permission actions. Rates are 元/百万 in decimal strings; 0 disables a dim.
type PriceRule struct {
	Kind        string `json:"kind"` // standard | contractFixed | agreement | discount | timeOfUse | tier
	InputRate   string `json:"inputRate,omitempty"`
	HitRate     string `json:"hitRate,omitempty"`
	OutputRate  string `json:"outputRate,omitempty"`
	Factor      string `json:"factor,omitempty"`   // 分时/阶梯系数，缺省 "1"
	Discount    string `json:"discount,omitempty"` // 授权折扣，缺省 "1"
	CalendarRef string `json:"calendarRef,omitempty"`
	EffectiveAt string `json:"effectiveAt,omitempty"` // 定时生效执行留 M3
	ExpiresAt   string `json:"expiresAt,omitempty"`
	StepFrom    int64  `json:"stepFrom,omitempty"` // 阶梯起量（M3 执行）
}

// PriceBase is the versioned price base of a SKU (renamed from the task's
// "PriceVersion" to avoid colliding with the legacy S04 domain.PriceVersion).
// Status: draft → active → retired.
type PriceBase struct {
	Metadata
	SKUCode     string      `json:"skuCode"`
	Version     string      `json:"version"`
	Scope       Scope       `json:"scope"`
	EffectiveAt string      `json:"effectiveAt,omitempty"`
	ExpiresAt   string      `json:"expiresAt,omitempty"`
	Rules       []PriceRule `json:"rules"`
	Status      string      `json:"status"`
}

// ============ Commerce: contract, service item, project (M2-B) ============

// Contract is the customer contract aggregate. Status: draft → signed →
// delivering → active → expired | terminated.
type Contract struct {
	Metadata
	CustomerID       string `json:"customerId"`
	TenantID         string `json:"tenantId"`
	SalesID          string `json:"salesId"`
	CurrentVersionID string `json:"currentVersionId,omitempty"`
	Status           string `json:"status"`
}

// ContractVersion is one immutable version of a contract (02 §2 合同). Change
// validates the new allocation before replacing the old one; renewal reserves
// only the added windows. Status: draft → signed → superseded | terminated.
type ContractVersion struct {
	Metadata
	ContractID     string   `json:"contractId"`
	Version        string   `json:"version"`
	EffectiveAt    string   `json:"effectiveAt,omitempty"`
	ExpiresAt      string   `json:"expiresAt,omitempty"`
	ServiceItemIDs []string `json:"serviceItemIds"`
	PriceBaseIDs   []string `json:"priceBaseIds"`
	ChangeReason   string   `json:"changeReason,omitempty"`
	Status         string   `json:"status"`
}

// ServiceItem is one service line of a contract (02 §1 交易 服务项). It keeps the
// original spec plus normalized values, timezone/calendar and validity window.
// Guarantee marks whether the item reserves physical capacity.
type ServiceItem struct {
	Metadata
	ContractID   string           `json:"contractId"`
	SKUCode      string           `json:"skuCode"`
	FloorGroupID string           `json:"floorGroupId,omitempty"`
	Guarantee    bool             `json:"guarantee"`
	Source       RequirementInput `json:"source"`
	Spec         ServiceSpec      `json:"spec"`
	ValidFrom    string           `json:"validFrom,omitempty"`
	ValidTo      string           `json:"validTo,omitempty"`
	Status       string           `json:"status"` // draft | active | superseded
}

// FloorGroup binds several service items to one floor (保底) basket (R5).
type FloorGroup struct {
	Metadata
	ContractID     string   `json:"contractId"`
	Name           string   `json:"name"`
	Period         string   `json:"period"`
	FloorAmount    string   `json:"floorAmount"` // 保底金额（十进制）
	ServiceItemIDs []string `json:"serviceItemIds"`
}

// Project is an activated workspace under a tenant granting service access
// (02 §1 消费 项目). Status: active | suspended | closed.
type Project struct {
	Metadata
	TenantID   string `json:"tenantId"`
	CustomerID string `json:"customerId,omitempty"`
	Name       string `json:"name"`
	Status     string `json:"status"`
}

// Entitlement is a project's right to consume a service item subset.
// Status: pending → active → suspended | expired.
type Entitlement struct {
	Metadata
	ProjectID     string `json:"projectId"`
	ContractID    string `json:"contractId"`
	ServiceItemID string `json:"serviceItemId"`
	ValidFrom     string `json:"validFrom"`
	ValidTo       string `json:"validTo,omitempty"`
	Status        string `json:"status"`
}

// Quota is a countable allowance (额度) distinct from service-window capacity
// (保障) and budget (02 §1 消费：三者分账). Limits are Token/s over the window.
type Quota struct {
	Metadata
	ProjectID      string `json:"projectId"`
	EntitlementID  string `json:"entitlementId,omitempty"`
	SKUCode        string `json:"skuCode"`
	LimitInputTps  int64  `json:"limitInputTps"`
	LimitOutputTps int64  `json:"limitOutputTps"`
	Status         string `json:"status"`
}

// ============ Planning: plan / supply-demand / capacity (M2-P) ============

// Plan is a planning scenario (04 R3 预测聚合). Status: draft → approved → stale.
type Plan struct {
	Metadata
	Name        string `json:"name"`
	Scenario    string `json:"scenario"`
	WindowStart string `json:"windowStart,omitempty"`
	WindowEnd   string `json:"windowEnd,omitempty"`
	Status      string `json:"status"`
}

// SupplyDemand is one windowed supply/demand projection (04 R3). Input and output
// are computed separately and joint-checked afterwards.
type SupplyDemand struct {
	Metadata
	PlanID      string `json:"planId"`
	WindowStart string `json:"windowStart"`
	WindowEnd   string `json:"windowEnd"`
	LoadType    string `json:"loadType,omitempty"` // channel | serviceItem | forecast
	// 需求侧（输入）
	ProtectedInputTps int64 `json:"protectedInputTps"` // 已签保障与同口径预测较大值
	OpenInputTps      int64 `json:"openInputTps"`      // 无保障共享峰值
	ProbInputTps      int64 `json:"probInputTps"`      // 未签商机概率需求
	// 供给侧（输入）
	ServingInputTps     int64 `json:"servingInputTps"`     // 在产
	ConfirmedInputTps   int64 `json:"confirmedInputTps"`   // 确定交付
	UnconfirmedInputTps int64 `json:"unconfirmedInputTps"` // 未确认供给
	// 输出侧（联合校验）
	ProtectedOutputTps int64 `json:"protectedOutputTps"`
	OpenOutputTps      int64 `json:"openOutputTps"`
	ServingOutputTps   int64 `json:"servingOutputTps"`
	ConfirmedOutputTps int64 `json:"confirmedOutputTps"`
}

// CapacityLedger is the certified capacity account of a line over a window
// (02 §1 计划 产能账). Surplus = committed − reserved, kept as a shortfall when
// negative. Version increments on every Reserve/Move/Release.
type CapacityLedger struct {
	Metadata
	LineID             string `json:"lineId"`
	WindowStart        string `json:"windowStart"`
	WindowEnd          string `json:"windowEnd"`
	CertifiedInputTps  int64  `json:"certifiedInputTps"` // 核定
	RedundantInputTps  int64  `json:"redundantInputTps"` // 冗余
	CommittedInputTps  int64  `json:"committedInputTps"` // 承诺
	ReservedInputTps   int64  `json:"reservedInputTps"`  // 占用
	CertifiedOutputTps int64  `json:"certifiedOutputTps"`
	CommittedOutputTps int64  `json:"committedOutputTps"`
	ReservedOutputTps  int64  `json:"reservedOutputTps"`
	SurplusInputTps    int64  `json:"surplusInputTps"`
	SurplusOutputTps   int64  `json:"surplusOutputTps"`
	Version            uint64 `json:"version"`
}

// CapacitySlice is a shard of a capacity ledger backing one line+time interval,
// constraining input and output simultaneously (02 §1 计划 分片).
// State: idle → locked | guaranteed | maintenance → released.
type CapacitySlice struct {
	Metadata
	LedgerID    string `json:"ledgerId"`
	LineID      string `json:"lineId"`
	WindowStart string `json:"windowStart"`
	WindowEnd   string `json:"windowEnd"`
	InputTps    int64  `json:"inputTps"`
	OutputTps   int64  `json:"outputTps"`
	State       string `json:"state"`
	Version     uint64 `json:"version"`
}

// Reservation guarantees a service item over a locked window (02 §2 保障).
// Status: pending → locked → active → released. Version guards move/release.
type Reservation struct {
	Metadata
	ContractID      string   `json:"contractId"`
	ServiceItemID   string   `json:"serviceItemId"`
	WindowStart     string   `json:"windowStart"`
	WindowEnd       string   `json:"windowEnd"`
	LockedInputTps  int64    `json:"lockedInputTps"`
	LockedOutputTps int64    `json:"lockedOutputTps"`
	SliceIDs        []string `json:"sliceIds,omitempty"`
	Version         uint64   `json:"version"`
	Status          string   `json:"status"`
}

// MaintenanceWindow is a planned outage that capacity must not lock over
// (02 §2 计划 维护). Status: planned | active | completed | cancelled.
type MaintenanceWindow struct {
	Metadata
	LineID      string `json:"lineId"`
	WindowStart string `json:"windowStart"`
	WindowEnd   string `json:"windowEnd"`
	Reason      string `json:"reason,omitempty"`
	Status      string `json:"status"`
}

// LowHitStress records a hit-ratio deviation and the supply-protection action
// taken (T08): 70%→40% on 50,000 input turns 15,000 into 30,000 miss t/s; the
// extra production cost is borne by the factory — no risk surcharge, no guarantee
// downgrade, no retroactive repricing. Status: recorded | resolved.
type LowHitStress struct {
	Metadata
	PlanID            string `json:"planId"`
	Scenario          string `json:"scenario"`
	InputTps          int64  `json:"inputTps"`
	TargetHitRatio    string `json:"targetHitRatio"`
	MeasuredHitRatio  string `json:"measuredHitRatio"`
	TargetHitTps      int64  `json:"targetHitTps"`
	MeasuredHitTps    int64  `json:"measuredHitTps"`
	MissTpsBaseline   int64  `json:"missTpsBaseline"`             // 70% 时未命中
	MissTpsActual     int64  `json:"missTpsActual"`               // 40% 时未命中
	ExtraCost         string `json:"extraCost"`                   // 额外生产成本（工厂承担）
	EnsureAction      string `json:"ensureAction,omitempty"`      // 保供动作
	Threshold         string `json:"threshold,omitempty"`         // 阈值
	SampleNote        string `json:"sampleNote,omitempty"`        // 样本口径
	CostBaselinePoint string `json:"costBaselinePoint,omitempty"` // M1 实测基线/可行点
	Status            string `json:"status"`
}
