package domain

import "encoding/json"

// ============ M1 Production: supply / quality / production ============
//
// M1 freezes the shared domain model for the "生产" batch (06 §2): simulated
// supply, trial rent, recipes, QA baselines and mixed/split line commissioning.
// These types carry only data + JSON tags; business logic lives in the M1
// tracks (supply / quality / production) and is not part of this freeze.
//
// Field-name constraint (see docs/v2/contracts/M1-CONTRACTS.md §2): the store's
// sensitive-field guard rejects event payloads and commit receipts whose JSON
// field name normalizes to a reserved word (input/output/key/token/prompt/
// content/messages/secret/credential/...). Every tag below is safe; M1 tracks
// MUST NOT introduce a bare "input"、"output"、"key"、"token"、"prompt"、
// "content" or "messages" key into any event payload or commit receipt.

// M1State is the M1 collection holder, persisted under the "m1" key of
// store.State. Empty collections marshal as [] (aligning with IdentityState).
type M1State struct {
	Offers            []Offer            `json:"offers"`
	ComputeDemands    []ComputeDemand    `json:"computeDemands"`
	Deliveries        []Delivery         `json:"deliveries"`
	Allocations       []Allocation       `json:"allocations"`
	TrialRentCosts    []TrialRentCost    `json:"trialRentCosts"`
	RecipeVersions    []RecipeVersion    `json:"recipeVersions"`
	BaselineRuns      []BaselineRun      `json:"baselineRuns"`
	Baselines         []Baseline         `json:"baselines"`
	Lines             []Line             `json:"lines"`
	LineRevisions     []LineRevision     `json:"lineRevisions"`
	ResourceGroups    []ResourceGroup    `json:"resourceGroups"`
	Instances         []Instance         `json:"instances"`
	LineEndpoints     []LineEndpoint     `json:"lineEndpoints"`
	LineAcceptances   []LineAcceptance   `json:"lineAcceptances"`
	CapacitySnapshots []CapacitySnapshot `json:"capacitySnapshots"`
}

// MarshalJSON coerces nil collections to [] so a fresh state encodes stably and
// never emits null for a collection (same rule as IdentityState).
func (s M1State) MarshalJSON() ([]byte, error) {
	type wire M1State
	if s.Offers == nil {
		s.Offers = []Offer{}
	}
	if s.ComputeDemands == nil {
		s.ComputeDemands = []ComputeDemand{}
	}
	if s.Deliveries == nil {
		s.Deliveries = []Delivery{}
	}
	if s.Allocations == nil {
		s.Allocations = []Allocation{}
	}
	if s.TrialRentCosts == nil {
		s.TrialRentCosts = []TrialRentCost{}
	}
	if s.RecipeVersions == nil {
		s.RecipeVersions = []RecipeVersion{}
	}
	if s.BaselineRuns == nil {
		s.BaselineRuns = []BaselineRun{}
	}
	if s.Baselines == nil {
		s.Baselines = []Baseline{}
	}
	if s.Lines == nil {
		s.Lines = []Line{}
	}
	if s.LineRevisions == nil {
		s.LineRevisions = []LineRevision{}
	}
	if s.ResourceGroups == nil {
		s.ResourceGroups = []ResourceGroup{}
	}
	if s.Instances == nil {
		s.Instances = []Instance{}
	}
	if s.LineEndpoints == nil {
		s.LineEndpoints = []LineEndpoint{}
	}
	if s.LineAcceptances == nil {
		s.LineAcceptances = []LineAcceptance{}
	}
	if s.CapacitySnapshots == nil {
		s.CapacitySnapshots = []CapacitySnapshot{}
	}
	return json.Marshal(wire(s))
}

// ============ Supply & trial rent (M1-S) ============

// Offer is one machine rent offer returned by the base Compute marketplace.
// Rate is a decimal string (元/卡/月) per 05 §2; never a float.
type Offer struct {
	Provider   string `json:"provider"`
	ExternalID string `json:"externalId"`
	Machine    string `json:"machine"`
	Cards      int    `json:"cards"`
	Region     string `json:"region"`
	Rate       string `json:"rate"`
	BillFrom   string `json:"billFrom"` // 计费起点（UTC RFC3339）
	BillTo     string `json:"billTo"`   // 计费终点（UTC RFC3339）
}

// ComputeDemand is a base capacity demand plan (02 §2 算力需求).
// Status: draft → submitted → accepted → (partially|fully)Delivered → released.
type ComputeDemand struct {
	Metadata
	PlanID       string   `json:"planId"`
	OfferID      string   `json:"offerId"`
	Quantity     int      `json:"quantity"`     // 卡数
	Alternatives []string `json:"alternatives"` // 替代机型 offerId，底座提报、工厂确认
	Status       string   `json:"status"`
}

// Delivery is one fulfillment batch from the base (02 §2 交付批次). The base
// external batch number is unique across the factory.
// Status: delivering → partiallyAccepted → accepted → released.
type Delivery struct {
	Metadata
	DemandID       string `json:"demandId"`
	ExternalID     string `json:"externalId"` // 底座外部批次号唯一
	Machine        string `json:"machine"`
	TotalCards     int    `json:"totalCards"`
	AcceptedCards  int    `json:"acceptedCards"`
	Region         string `json:"region"`
	BillFrom       string `json:"billFrom"` // 计费起点
	BillTo         string `json:"billTo"`
	Status         string `json:"status"`
	ReleaseReceipt string `json:"releaseReceipt,omitempty"` // 释放回执引用
}

// Allocation records physical cards placed from a delivery batch onto a resource
// group. Uniqueness: one delivery batch may not double-allocate the same cards.
type Allocation struct {
	Metadata
	DeliveryID      string `json:"deliveryId"`
	ResourceGroupID string `json:"resourceGroupId"`
	Cards           int    `json:"cards"`
	Machine         string `json:"machine"`
}

// TrialRentCost is one charge line for a delivery, reported by ListCharges.
// Kind: trial | rent | release. Amount is a decimal string (元).
type TrialRentCost struct {
	Metadata
	DeliveryID string `json:"deliveryId"`
	Kind       string `json:"kind"`
	Amount     string `json:"amount"`
	Currency   string `json:"currency"`
	From       string `json:"from"`
	To         string `json:"to"`
}

// ============ Recipe & QA baseline (M1-Q) ============

// RecipeVersion is a versioned recipe for one model+engine deployment
// (02 §1 研发). Status: draft → testing → certified → retired.
type RecipeVersion struct {
	Metadata
	ModelDigest   string      `json:"modelDigest"`
	EngineDigest  string      `json:"engineDigest"`
	ImageRef      string      `json:"imageRef"`
	TokenizerRef  string      `json:"tokenizerRef"`
	Topology      string      `json:"topology"` // mixed | split
	Precision     string      `json:"precision"`
	Parallelism   string      `json:"parallelism"`
	CacheConfig   string      `json:"cacheConfig"`
	ContextConfig string      `json:"contextConfig"`
	GroupSpecs    []GroupSpec `json:"groupSpecs"`
	Status        string      `json:"status"`
}

// GroupSpec describes one group inside a recipe (full for mixed lines; p/d/kv
// for split lines).
type GroupSpec struct {
	Role            string `json:"role"` // full | p | d | kv
	Machine         string `json:"machine"`
	CardsPerReplica int    `json:"cardsPerReplica"`
	Replicas        int    `json:"replicas"`
	Precision       string `json:"precision,omitempty"`
}

// BaselineRun is one QA test run (02 §1 质量 测试运行). It must capture every
// mandatory test-record field listed by 04 R1. Status: running → passed | failed.
type BaselineRun struct {
	Metadata
	RecipeVersionID  string          `json:"recipeVersionId"`
	Scenario         string          `json:"scenario"`
	ModelVersion     string          `json:"modelVersion"`
	TokenizerVersion string          `json:"tokenizerVersion"`
	EngineDigest     string          `json:"engineDigest"`
	Machine          string          `json:"machine"`
	CardCount        int             `json:"cardCount"`
	Precision        string          `json:"precision"`
	Parallel         string          `json:"parallel"`
	CacheConfig      string          `json:"cacheConfig"`
	ContextDist      string          `json:"contextDist"`
	IORatio          string          `json:"ioRatio"` // 输入输出比（十进制字符串）
	Concurrency      int             `json:"concurrency"`
	Warmup           string          `json:"warmup"`
	ObservedWindow   string          `json:"observedWindow"`
	Repetitions      int             `json:"repetitions"`
	ErrorRate        string          `json:"errorRate"` // 十进制字符串
	QualityResult    string          `json:"qualityResult"`
	LatencyP50       string          `json:"latencyP50"`
	LatencyP95       string          `json:"latencyP95"`
	LatencyP99       string          `json:"latencyP99"`
	TargetHitRatio   string          `json:"targetHitRatio"`   // 目标命中率
	MeasuredHitRatio string          `json:"measuredHitRatio"` // 实测命中率
	FeasiblePoints   []FeasiblePoint `json:"feasiblePoints"`
	Status           string          `json:"status"`
}

// FeasiblePoint is one measured (input, hit, output) point. HitTps is bounded
// 0 <= HitTps <= InputTps (04 R1); OutputTps is the line-wide generated rate.
type FeasiblePoint struct {
	InputTps    int64  `json:"inputTps"`
	HitTps      int64  `json:"hitTps"`
	OutputTps   int64  `json:"outputTps"`
	WindowStart string `json:"windowStart"`
	WindowEnd   string `json:"windowEnd"`
}

// JointPoint is a pair of simultaneously-feasible input/output rates. For a
// split line KVThroughputTps additionally constrains the transfer stage.
type JointPoint struct {
	InputTps        int64 `json:"inputTps"`
	OutputTps       int64 `json:"outputTps"`
	KVThroughputTps int64 `json:"kvThroughputTps,omitempty"`
}

// BaselineEvidence is the immutable evidence block of a published baseline.
type BaselineEvidence struct {
	Machine        string          `json:"machine"`
	EngineDigest   string          `json:"engineDigest"`
	ModelDigest    string          `json:"modelDigest"`
	Topology       string          `json:"topology"`
	FeasiblePoints []FeasiblePoint `json:"feasiblePoints"`
	JointPoints    []JointPoint    `json:"jointPoints"`
}

// Baseline is a certified QA baseline (02 §2 配方及基线).
// Status: draft → testing → certified → retired.
type Baseline struct {
	Metadata
	RecipeVersionID string            `json:"recipeVersionId"`
	ModelDigest     string            `json:"modelDigest"`
	EngineDigest    string            `json:"engineDigest"`
	Topology        string            `json:"topology"`
	Scenario        string            `json:"scenario"`
	Evidence        BaselineEvidence  `json:"evidence"`
	Thresholds      map[string]string `json:"thresholds"`
	Status          string            `json:"status"`
	RetireReason    string            `json:"retireReason,omitempty"`
}

// ============ Lines & capacity (M1-P) ============

// Line is a production line with a stable ID and logical service address
// (02 §1 生产). Status: planned → allocated → deploying → preheating →
// accepting → serving → draining → offline.
type Line struct {
	Metadata
	Name            string `json:"name"`
	ModelID         string `json:"modelId"`
	RecipeVersionID string `json:"recipeVersionId"`
	Topology        string `json:"topology"` // mixed | split
	BaselineID      string `json:"baselineId,omitempty"`
	Status          string `json:"status"`
}

// LineRevision is one config revision of a line. Revisions may coexist during
// rolling upgrades (02 §2 产线). Status: deploying → preheating → accepting →
// active → retired.
type LineRevision struct {
	Metadata
	LineID          string `json:"lineId"`
	Topology        string `json:"topology"`
	RecipeVersionID string `json:"recipeVersionId"`
	BaselineID      string `json:"baselineId,omitempty"`
	Status          string `json:"status"`
}

// ResourceGroup is one role group inside a line revision (run copy count is
// recorded by the line revision, 02 §1 研发).
type ResourceGroup struct {
	Metadata
	LineID          string `json:"lineId"`
	LineRevisionID  string `json:"lineRevisionId"`
	Role            string `json:"role"` // full | p | d | kv
	Machine         string `json:"machine"`
	CardsPerReplica int    `json:"cardsPerReplica"`
	Replicas        int    `json:"replicas"`
	EndpointRef     string `json:"endpointRef,omitempty"`
}

// Instance is one running copy inside a resource group. ExternalID is unique
// and never reused. Health: healthy | degraded | unhealthy.
type Instance struct {
	Metadata
	ResourceGroupID string `json:"resourceGroupId"`
	LineID          string `json:"lineId"`
	ExternalID      string `json:"externalId"`
	Status          string `json:"status"` // pending | running | drained | terminated
	Health          string `json:"health"`
}

// LineEndpoint is the logical service address of a line revision. (Renamed from
// the task's "Endpoint" to avoid colliding with the legacy domain.Endpoint.)
type LineEndpoint struct {
	Metadata
	LineID         string `json:"lineId"`
	LineRevisionID string `json:"lineRevisionId"`
	URL            string `json:"url"`
	Protocol       string `json:"protocol"`
	Status         string `json:"status"` // healthy | degraded | offline
}

// LineAcceptance is the line commission acceptance record (02 §2 产线 验收).
// Status: pending → passed | failed.
type LineAcceptance struct {
	Metadata
	LineID         string          `json:"lineId"`
	LineRevisionID string          `json:"lineRevisionId"`
	BaselineID     string          `json:"baselineId"`
	FeasiblePoints []FeasiblePoint `json:"feasiblePoints"`
	Status         string          `json:"status"`
}

// CapacitySnapshot is the certified capacity account of a line over a window
// (02 §1 计划 核定快照). Bottleneck is the joint-limiting stage: p | d | kv |
// mixed. Sellable*Tps are the basic supply net amounts M1 may promise (full
// reservation/preemption is M2).
type CapacitySnapshot struct {
	Metadata
	LineID            string       `json:"lineId"`
	Scenario          string       `json:"scenario"`
	Start             string       `json:"start"`
	End               string       `json:"end"`
	Topology          string       `json:"topology"`
	InputTps          int64        `json:"inputTps"`
	OutputTps         int64        `json:"outputTps"`
	Bottleneck        string       `json:"bottleneck"`
	JointPoints       []JointPoint `json:"jointPoints"`
	SellableInputTps  int64        `json:"sellableInputTps"`
	SellableOutputTps int64        `json:"sellableOutputTps"`
}

// ============ Runtime adapter DTOs (M1-P) ============

// LineDeploySpec is the input to RuntimeAdapter.Deploy.
type LineDeploySpec struct {
	LineID         string      `json:"lineId"`
	LineRevisionID string      `json:"lineRevisionId"`
	Topology       string      `json:"topology"`
	Groups         []GroupSpec `json:"groups"`
	RecipeRef      string      `json:"recipeRef"`
}

// GroupRuntime is the runtime view of one group.
type GroupRuntime struct {
	GroupID       string `json:"groupId"`
	Role          string `json:"role"`
	ReadyReplicas int    `json:"readyReplicas"`
	Health        string `json:"health"` // healthy | degraded | unhealthy
}

// LineRuntimeState is the runtime view returned by RuntimeAdapter.Inspect.
type LineRuntimeState struct {
	LineID          string         `json:"lineId"`
	Groups          []GroupRuntime `json:"groups"`
	Healthy         bool           `json:"healthy"`
	KVThroughputTps int64          `json:"kvThroughputTps,omitempty"`
}
