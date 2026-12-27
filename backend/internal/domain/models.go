package domain

import "time"

// ============ IAM / Multi-Tenant ============

type Role string

const (
	RolePlatformAdmin   Role = "platform_admin"
	RoleOpsOperator     Role = "ops_operator"
	RoleEnterpriseAdmin Role = "enterprise_admin"
	RoleDeveloper       Role = "developer"
	RoleFinance         Role = "finance"
)

func (r Role) IsOps() bool {
	return r == RolePlatformAdmin || r == RoleOpsOperator
}

type User struct {
	ID           string `json:"id"`
	Username     string `json:"username"`
	PasswordHash string `json:"-"`
	DisplayName  string `json:"displayName"`
	Email        string `json:"email"`
	Role         Role   `json:"role"`
	TenantID     string `json:"tenantId,omitempty"`
	TenantName   string `json:"tenantName,omitempty"`
	Avatar       string `json:"avatar"`
	Status       string `json:"status"` // active, disabled
}

// ============ S01 Compute Resource Access ============

type AdapterConfig struct {
	ProviderType string `json:"providerType"` // mock, kubernetes, resource_hub
	BaseURL      string `json:"baseUrl"`
	AccessKey    string `json:"accessKey"`
	SecretKey    string `json:"secretKey,omitempty"` // masked on read
	Version      string `json:"version"`
	SyncInterval int    `json:"syncIntervalSec"`
	TimeoutSec   int    `json:"timeoutSec"`
	RetryCount   int    `json:"retryCount"`
	Status       string `json:"status"` // healthy, degraded, disconnected
	LastSyncAt   string `json:"lastSyncAt"`
}

type SyncTask struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Schedule  string `json:"schedule"`
	LastRunAt string `json:"lastRunAt"`
	Duration  string `json:"duration"`
	Status    string `json:"status"` // success, failed, running
}

type Cluster struct {
	ID             string  `json:"id"`
	Name           string  `json:"name"`
	Region         string  `json:"region"`
	Status         string  `json:"status"` // healthy, warn, error
	GPUType        string  `json:"gpuType"`
	GPUTotal       int     `json:"gpuTotal"`
	GPUUsed        int     `json:"gpuUsed"`
	NPUType        string  `json:"npuType"`
	NPUTotal       int     `json:"npuTotal"`
	NPUUsed        int     `json:"npuUsed"`
	UsedRatio      float64 `json:"used"`
	CPU            string  `json:"cpu"`
	Memory         string  `json:"mem"`
	NodeCount      int     `json:"nodeCount"`
	PoolID         string  `json:"poolId"`
	PoolName       string  `json:"pool"`
	PowerKW        float64 `json:"power"`
	GPUHourlyCost  float64 `json:"gpuHourlyCost"`
}

type ResourcePool struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Type          string   `json:"type"` // 共享, 专属
	ClusterNames  string   `json:"cluster"`
	TotalCards    int      `json:"totalCards"`
	UsedCards     int      `json:"usedCards"`
	AvailCards    int      `json:"availCards"`
	TenantID      string   `json:"tenantId,omitempty"`
	TenantName    string   `json:"tenant"`
	SLA           string   `json:"sla"`
	ReserveRatio  float64  `json:"reserveRatio"`
	AllowIdleBatch bool    `json:"allowIdleBatch"`
	ClusterIDs    []string `json:"clusterIds"`
}

type ComputeNode struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	ClusterID  string  `json:"clusterId"`
	Cluster    string  `json:"cluster"`
	Chip       string  `json:"chip"`
	VRAM       string  `json:"vram"`
	Status     string  `json:"status"` // busy, idle, error, isolated
	GPUUtil    float64 `json:"gpuUtil"`
	VRAMUtil   float64 `json:"vramUtil"`
	TempC      int     `json:"temp"`
	TenantName string  `json:"tenant"`
	Deployment string  `json:"deploy"`
}

// ============ S02 Model Factory ============

type ModelEvalSummary struct {
	TTFT  float64 `json:"ttft"`
	TPS   float64 `json:"tps"`
	Score float64 `json:"score"`
}

type Model struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Version     string            `json:"ver"`
	Vendor      string            `json:"vendor"`
	Source      string            `json:"source"` // 开源, 自研, 企业授权
	RepoURI     string            `json:"repoUri"`
	Arch        string            `json:"arch"` // MoE, Dense, Encoder
	Params      string            `json:"params"`
	ContextLen  string            `json:"ctx"`
	Quant       string            `json:"quant"`
	Modal       string            `json:"modal"` // 文本, 向量, 多模态
	TokenizerID string            `json:"tokenizer"`
	Status      string            `json:"status"` // draft, verified, deployed, offline
	License     string            `json:"license"`
	Tags        []string          `json:"tags"`
	DeployCount int               `json:"deploys"`
	Eval        *ModelEvalSummary `json:"eval"`
	CreatedAt   string            `json:"createdAt"`
}

type Tokenizer struct {
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	Version         string   `json:"ver"`
	VocabSize       int      `json:"vocabSize"`
	SpecialTokens   int      `json:"specialTokens"`
	SpecialTokenStr string   `json:"specialTokenStr"`
	MeteringRule    string   `json:"meteringRule"`
	UsageDeviation  float64  `json:"usageDeviation"`
	DeviationThresh float64  `json:"deviationThresh"`
	ModelNames      []string `json:"modelNames"`
	Status          string   `json:"status"` // ok, warn, ghost
}

type Deployment struct {
	ID         string            `json:"id"`
	ModelID    string            `json:"modelId"`
	ModelName  string            `json:"model"`
	Version    string            `json:"ver"`
	Engine     string            `json:"engine"` // vLLM 0.7.3, SGLang 0.4, TEI 1.4
	Image      string            `json:"image"`
	ClusterID  string            `json:"clusterId"`
	Cluster    string            `json:"cluster"`
	PoolID     string            `json:"poolId"`
	NodeName   string            `json:"node"`
	GPUSpec    string            `json:"gpu"`
	GPUCount   int               `json:"gpuCount"`
	TP         int               `json:"tp"`
	PP         int               `json:"pp"`
	Quant      string            `json:"quant"`
	Replicas   int               `json:"replicas"`
	AutoScale  bool              `json:"autoScale"`
	EnvVars    map[string]string `json:"envVars,omitempty"`
	Status     string            `json:"status"` // pending, deploying, running, error, stopped
	CreatedAt  string            `json:"created"`
	EndpointID string            `json:"endpoint"`
	Owner      string            `json:"owner"`
	Logs       []string          `json:"logs,omitempty"`
}

// UpstreamConfig controls whether an Endpoint runs simulated mock inference
// or proxies to a real OpenAI-compatible upstream (vLLM, SGLang, OpenAI, DeepSeek, Qwen, etc.).
type UpstreamConfig struct {
	Mode          string            `json:"mode"`                    // "mock" | "openai_compat"
	BaseURL       string            `json:"baseUrl"`                 // e.g. https://api.openai.com/v1 or http://localhost:8000/v1
	APIKey        string            `json:"apiKey,omitempty"`        // stored internally, masked when returned
	HasAPIKey     bool              `json:"hasApiKey"`               // UI indicator
	UpstreamModel string            `json:"upstreamModel,omitempty"` // model name sent to upstream
	TimeoutSec    int               `json:"timeoutSec"`
	ExtraHeaders  map[string]string `json:"extraHeaders,omitempty"`
}

type Endpoint struct {
	ID              string         `json:"id"`
	Name            string         `json:"name"`
	DeploymentID    string         `json:"deploymentId"`
	ModelID         string         `json:"modelId"`
	ModelName       string         `json:"model"`
	Version         string         `json:"ver"`
	URL             string         `json:"url"`
	Protocol        string         `json:"protocol"` // OpenAI-compatible, TEI Native
	Status          string         `json:"status"`   // healthy, degraded, offline
	QPS             int            `json:"qps"`
	MaxQPS          int            `json:"maxQps"`
	MaxConcurrency  int            `json:"maxConcurrency"`
	TTFT            float64        `json:"ttft"`
	TPS             float64        `json:"tps"`
	P95             float64        `json:"p95"`
	ErrRate         float64        `json:"errRate"`
	PoolID          string         `json:"poolId"`
	PoolName        string         `json:"pool"`
	Published       bool           `json:"published"`
	Upstream        UpstreamConfig `json:"upstream"`
	HealthFailCount int            `json:"healthFailCount"`
	CircuitOpen     bool           `json:"circuitOpen"`
	CircuitOpenedAt string         `json:"circuitOpenedAt,omitempty"`
	CircuitTrips24h int            `json:"circuitTrips24h"`
	LastHealthCheck string         `json:"lastHealthCheck"`
	Availability24h float64        `json:"availability24h"`
	UnitCostPer1M   float64        `json:"unitCostPer1M"`
}

type EvalReport struct {
	ID            string  `json:"id"`
	ModelID       string  `json:"modelId"`
	ModelName     string  `json:"model"`
	Version       string  `json:"ver"`
	EndpointID    string  `json:"endpointId,omitempty"`
	Type          string  `json:"type"` // 性能压测, 质量评测, 上架准入
	Concurrency   int     `json:"concurrency"`
	InLen         string  `json:"inLen"`
	OutLen        string  `json:"outLen"`
	TTFT          float64 `json:"ttft"`
	TPS           float64 `json:"tps"`
	Throughput    int     `json:"throughput"`
	ErrRate       float64 `json:"err"`
	QualityScore  float64 `json:"qualityScore"`
	UnitCostPer1M float64 `json:"unitCostPer1M"`
	Date          string  `json:"date"`
	Result        string  `json:"result"` // pass, review, fail
}

// ============ S03 Token Production Factory ============

type InferenceRequest struct {
	ID               string  `json:"id"`
	CreatedAt        string  `json:"createdAt"`
	TimeStr          string  `json:"time"`
	TenantID         string  `json:"tenantId"`
	TenantName       string  `json:"tenant"`
	Project          string  `json:"project"`
	APIKeyID         string  `json:"apiKeyId"`
	APIKeyMasked     string  `json:"key"`
	ProductID        string  `json:"productId"`
	ProductName      string  `json:"product"`
	ProductCode      string  `json:"productCode"`
	ModelName        string  `json:"model"`
	EndpointID       string  `json:"ep"`
	RouteStrategy    string  `json:"routeStrategy"`
	RouteReason      string  `json:"routeReason"`
	InputTokens      int64   `json:"in"`
	OutputTokens     int64   `json:"out"`
	CachedTokens     int64   `json:"cached"`
	ReasoningTokens  int64   `json:"reasoning"`
	LatencySec       float64 `json:"latency"`
	TTFTSec          float64 `json:"ttft"`
	Stream           bool    `json:"stream"`
	UpstreamMode     string  `json:"upstreamMode"` // mock, openai_compat
	Status           string  `json:"status"`       // success, timeout, failed
	ErrorMessage     string  `json:"errorMessage,omitempty"`
	ClientIP         string  `json:"clientIp"`
	BilledAmount     float64 `json:"billedAmount"`
	PriceVersionID   string  `json:"priceVersionId"`
}

// UsageEvent implements SOW 7.3 separation: ModelUsage vs BillableUsage vs CostUsage with idempotency key.
type UsageEvent struct {
	ID              string  `json:"id"`
	IdempotencyKey  string  `json:"idempotencyKey"` // == RequestID
	RequestID       string  `json:"requestId"`
	TenantID        string  `json:"tenantId"`
	TenantName      string  `json:"tenantName"`
	Project         string  `json:"project"`
	Department      string  `json:"department"`
	APIKeyID        string  `json:"apiKeyId"`
	ProductID       string  `json:"productId"`
	ProductName     string  `json:"productName"`
	ModelName       string  `json:"modelName"`
	EndpointID      string  `json:"endpointId"`
	InputTokens     int64   `json:"inputTokens"`
	OutputTokens    int64   `json:"outputTokens"`
	CachedTokens    int64   `json:"cachedTokens"`
	ReasoningTokens int64   `json:"reasoningTokens"`
	ModelUsage      int64   `json:"modelUsage"`    // 服务端实际消耗
	BillableUsage   int64   `json:"billableUsage"` // 客户计费消耗（超时/冲正可为0或差值）
	CostUsage       int64   `json:"costUsage"`     // 平台内部成本核算消耗
	CostAmount      float64 `json:"costAmount"`    // 内部生产成本（元）
	BillableAmount  float64 `json:"billableAmount"`
	PriceVersionID  string  `json:"priceVersionId"`
	IsAdjustment    bool    `json:"isAdjustment"`
	AdjustReason    string  `json:"adjustReason,omitempty"`
	CreatedAt       string  `json:"createdAt"`
}

type BatchJob struct {
	ID            string  `json:"id"`
	Name          string  `json:"name"`
	TenantID      string  `json:"tenantId"`
	TenantName    string  `json:"tenant"`
	ProductID     string  `json:"productId"`
	ProductName   string  `json:"product"`
	ModelName     string  `json:"model"`
	EndpointID    string  `json:"endpointId,omitempty"`
	InputFile     string  `json:"inputFile"`
	OutputFile    string  `json:"outputFile,omitempty"`
	TotalItems    int     `json:"total"`
	DoneItems     int     `json:"done"`
	FailedItems   int     `json:"failed"`
	RunningItems  int     `json:"running"`
	Concurrency   int     `json:"concurrency"`
	Priority      string  `json:"priority"` // 高, 中, 低
	Status        string  `json:"status"`   // queued, running, done, failed, cancelled
	CreatedAt     string  `json:"created"`
	ETA           string  `json:"eta"`
	EstimatedCost float64 `json:"estimatedCost"`
	ActualCost    float64 `json:"actualCost"`
	InputTokens   int64   `json:"inputTokens"`
	OutputTokens  int64   `json:"outputTokens"`
	RetryCount    int     `json:"retryCount"`
	Resumable     bool    `json:"resumable"`
	SamplePrompts []string `json:"samplePrompts,omitempty"`
}

type RoutingRule struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	ProductID        string   `json:"productId"`
	Scope            string   `json:"scope"`    // 商品名称或离线批量
	Strategy         string   `json:"strategy"` // 成本优先, 延迟优先, 吞吐优先, 指定资源池, 闲时调度
	AllowedModels    []string `json:"allowedModels"`
	AllowedDisplay   string   `json:"allowed"`
	TargetPool       string   `json:"targetPool,omitempty"`
	FallbackPolicy   string   `json:"fallback"` // 同商品内切换, 拒绝跨池切换, 排队等待
	CircuitThreshold int      `json:"circuitThreshold"`
	Priority         int      `json:"priority"`
	Enabled          bool     `json:"enabled"`
	State            string   `json:"state"` // on, off
	HitCount         int64    `json:"hitCount"`
	HitRatio         string   `json:"hit"`
}

type CapacityReservation struct {
	ID         string `json:"id"`
	EndpointID string `json:"endpointId"`
	TenantID   string `json:"tenantId"`
	TenantName string `json:"tenantName"`
	Reserved   int    `json:"reserved"` // Tokens/s
	ValidUntil string `json:"validUntil"`
	AutoRelease bool  `json:"autoRelease"`
	CreatedAt  string `json:"createdAt"`
}

type CapacityRecord struct {
	EndpointID   string  `json:"ep"`
	ModelName    string  `json:"model"`
	PoolName     string  `json:"pool"`
	TotalTPS     int     `json:"total"`
	UsedTPS      int     `json:"used"`
	ReservedTPS  int     `json:"reserved"`
	AvailTPS     int     `json:"avail"`
	Unit         string  `json:"unit"`
	Util         float64 `json:"util"`
	TTFT         float64 `json:"ttft"`
	OnlineMode   string  `json:"online"` // 实时, 实时+批量
	BaselineNote string  `json:"baselineNote"`
}

// ============ S04 Token Catalog & Pricing ============

type TokenProduct struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Code           string   `json:"code"` // API model identifier, e.g. tf-general
	Category       string   `json:"cat"`  // 通用, 高性能, 高质量, 批量, Embedding, 专属
	DeliveryType   string   `json:"type"` // 在线推理, 批量推理, 专属服务
	ModelIDs       []string `json:"modelIds"`
	ModelDisplay   string   `json:"model"`
	ModelVer       string   `json:"ver"`
	EndpointIDs    []string `json:"eps"`
	ContextLen     string   `json:"ctx"`
	MaxOut         string   `json:"maxOut"`
	SLA            string   `json:"sla"`
	PoolID         string   `json:"poolId"`
	PoolName       string   `json:"pool"`
	InPrice        float64  `json:"inPrice"`        // 元 / 百万 Input Token
	OutPrice       float64  `json:"outPrice"`       // 元 / 百万 Output Token
	CachedPrice    float64  `json:"cachedPrice"`    // 元 / 百万 Cached Token
	ReasoningPrice float64  `json:"reasoningPrice"` // 元 / 百万 Reasoning Token
	PriceVersion   string   `json:"priceVersion"`
	ProductVersion string   `json:"productVersion"`
	Status         string   `json:"status"` // draft, review, on, off
	Supplier       string   `json:"supplier"`
	SellableCap    int      `json:"cap"`
	Specs          []string `json:"specs"`
	Description    string   `json:"desc"`
	SalesAmount    float64  `json:"salesAmount"`
	HotRank        int      `json:"hot"`
	RetainBody     bool     `json:"retainBody"` // 默认 false，政企隐私隔离
}

type PriceVersion struct {
	ID             string  `json:"id"`
	Version        string  `json:"version"`
	ProductID      string  `json:"productId"`
	ProductName    string  `json:"productName"`
	InPrice        float64 `json:"inPrice"`
	OutPrice       float64 `json:"outPrice"`
	CachedPrice    float64 `json:"cachedPrice"`
	ReasoningPrice float64 `json:"reasoningPrice"`
	EffectiveFrom  string  `json:"effectiveFrom"`
	EffectiveTo    string  `json:"effectiveTo"`
	ChangedBy      string  `json:"changedBy"`
	Status         string  `json:"status"` // active, expired, review
	Reason         string  `json:"reason"`
}

type TierPrice struct {
	ID          string  `json:"id"`
	ProductID   string  `json:"productId"`
	ProductName string  `json:"productName"`
	TierName    string  `json:"tier"`
	RangeLabel  string  `json:"rangeLabel"`
	MinTokens   int64   `json:"minTokens"`
	MaxTokens   int64   `json:"maxTokens"` // 0 = unlimited
	InPrice     float64 `json:"inPrice"`
	OutPrice    float64 `json:"outPrice"`
	Discount    string  `json:"discount"`
	Status      string  `json:"status"`
}

type ContractPrice struct {
	ID            string  `json:"id"`
	TenantID      string  `json:"tenantId"`
	TenantName    string  `json:"tenantName"`
	ProductID     string  `json:"productId"`
	ProductName   string  `json:"productName"`
	ContractIn    float64 `json:"contractIn"`
	ContractOut   float64 `json:"contractOut"`
	StandardIn    float64 `json:"standardIn"`
	DiscountLabel string  `json:"discount"`
	DiscountRate  float64 `json:"discountRate"` // e.g. 0.8
	ContractNo    string  `json:"contractNo"`
	ValidRange    string  `json:"validRange"`
}

type TokenPackage struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	ProductID   string  `json:"productId"`
	ProductName string  `json:"product"`
	TokenAmount int64   `json:"tokenAmount"`
	AmountLabel string  `json:"amount"`
	Price       float64 `json:"price"`
	ValidDays   int     `json:"validDays"`
	ValidLabel  string  `json:"valid"`
	Scope       string  `json:"quota"` // 输入/输出通用, 仅批量任务, 仅 Embedding
	Stock       int     `json:"stock"`
	Sold        int     `json:"sold"`
	Status      string  `json:"status"` // on, off
}

// ============ S05/S06 Enterprise, Trading, Account, Billing ============

type Tenant struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Industry      string   `json:"type"`
	Level         string   `json:"level"` // 战略客户, KA 客户, 标准客户
	Contact       string   `json:"contact"`
	Phone         string   `json:"phone"`
	Status        string   `json:"status"` // active, pending, rejected, suspended
	CertStatus    string   `json:"cert"`   // 已认证, 待审核, 已驳回
	PoolID        string   `json:"poolId,omitempty"`
	PoolName      string   `json:"pool"`
	IsolationMode string   `json:"isolationMode"` // 共享服务, 资源隔离, 专属部署
	ProductIDs    []string `json:"productIds"`
	Products      []string `json:"products"`
	CashAvailable float64  `json:"cashAvailable"`
	CashFrozen    float64  `json:"cashFrozen"`
	TotalSpent    float64  `json:"totalSpent"`
	MonthlyBudget float64  `json:"monthlyBudget"`
	UserCount     int      `json:"users"`
	Since         string   `json:"since"`
}

// TokenQuotaGrant tracks prepaid/gifted Token quota separately from CashAccount.
type TokenQuotaGrant struct {
	ID              string `json:"id"`
	TenantID        string `json:"tenantId"`
	ProductID       string `json:"productId"`
	ProductName     string `json:"productName"`
	SourceType      string `json:"sourceType"` // package, exclusive, trial, gift
	SourceRef       string `json:"sourceRef"`  // Order ID or Quota Grant ID
	TotalTokens     int64  `json:"totalTokens"`
	UsedTokens      int64  `json:"usedTokens"`
	RemainingTokens int64  `json:"remainingTokens"`
	ExpiresAt       string `json:"expiresAt"` // YYYY-MM-DD or "长期"
	CreatedAt       string `json:"createdAt"`
	Status          string `json:"status"` // active, exhausted, expired
}

type APIKey struct {
	ID                string   `json:"id"`
	TenantID          string   `json:"tenantId"`
	TenantName        string   `json:"tenantName"`
	Name              string   `json:"name"`
	KeyPrefix         string   `json:"keyPrefix"`
	MaskedKey         string   `json:"key"`
	KeyHash           string   `json:"-"` // SHA-256 hex digest only
	Project           string   `json:"project"`
	AllowedProductIDs []string `json:"allowedProductIds"`
	ProductDisplay    string   `json:"product"`
	RPM               int      `json:"rpm"`
	TPM               int      `json:"tpm"`
	QuotaTokens       int64    `json:"quotaTokens"` // 0 = unlimited
	UsedTokens        int64    `json:"usedTokens"`
	Status            string   `json:"status"` // on, off, revoked
	CreatedAt         string   `json:"created"`
	ExpiresAt         string   `json:"expire"`
	IPWhitelist       string   `json:"ip"` // CIDR CSV or "不限"
}

type Order struct {
	ID            string  `json:"id"`
	TenantID      string  `json:"tenantId"`
	TenantName    string  `json:"tenant"`
	Project       string  `json:"project"`
	ProductID     string  `json:"productId"`
	ProductName   string  `json:"product"`
	PackageID     string  `json:"packageId,omitempty"`
	OrderType     string  `json:"type"` // 专属服务, 套餐, 按量
	AmountLabel   string  `json:"amount"`
	TokenAmount   int64   `json:"tokenAmount"`
	TotalPrice    float64 `json:"totalPrice"`
	PriceDisplay  string  `json:"price"`
	PriceVersion  string  `json:"priceVersion"`
	Status        string  `json:"status"` // pending, active, expired, cancelled
	CreatedAt     string  `json:"created"`
	ExpireAt      string  `json:"expire"`
	PayMethod     string  `json:"pay"`
	ContractNo    string  `json:"contract"`
}

type Bill struct {
	ID           string  `json:"id"`
	Period       string  `json:"period"`
	TenantID     string  `json:"tenantId"`
	TenantName   string  `json:"tenant"`
	InputTokens  int64   `json:"inputTokens"`
	OutputTokens int64   `json:"outputTokens"`
	CachedTokens int64   `json:"cachedTokens"`
	Amount       float64 `json:"amount"`
	Status       string  `json:"status"` // paid, unpaid, locked
	IssuedAt     string  `json:"date"`
	Type         string  `json:"type"` // 月账单, 实时累计
}

type Invoice struct {
	ID          string  `json:"id"`
	TenantID    string  `json:"tenantId"`
	BillID      string  `json:"billId"`
	Amount      float64 `json:"amount"`
	InvoiceType string  `json:"invoiceType"` // 增值税专用发票, 普通发票
	Title       string  `json:"title"`
	TaxNo       string  `json:"taxNo"`
	Email       string  `json:"email"`
	AppliedAt   string  `json:"appliedAt"`
	Status      string  `json:"status"` // issued, review
}

type LedgerEntry struct {
	ID           string  `json:"id"`
	Time         string  `json:"time"`
	TenantID     string  `json:"tenantId"`
	TenantName   string  `json:"tenantName"`
	Type         string  `json:"type"` // 消费扣减, 额度冻结, 充值, 额度发放, 账单支付, 冲正退回
	Description  string  `json:"description"`
	CashDelta    float64 `json:"cashDelta"`
	QuotaDelta   int64   `json:"quotaDelta"`
	CashBalance  float64 `json:"cashBalance"`
	ReferenceID  string  `json:"referenceId"`
	ImmutableRef string  `json:"immutableRef"`
}

// ============ S07/S08 Ops, Alerts, Audit ============

type Alert struct {
	ID        string `json:"id"`
	Level     string `json:"level"` // err, warn, info
	Title     string `json:"title"`
	Detail    string `json:"detail"`
	Time      string `json:"time"`
	Target    string `json:"target"` // 算力接入, 模型工厂, Token 生产, 企业客户
	Status    string `json:"status"` // open, ack
	CreatedAt string `json:"createdAt"`
}

type AuditLog struct {
	ID        string `json:"id"`
	Time      string `json:"time"`
	CreatedAt string `json:"createdAt"`
	User      string `json:"user"`
	TenantID  string `json:"tenantId,omitempty"`
	Category  string `json:"category"` // 用户操作, 管理员操作, API 请求, 计量冲正, 权限变更
	Action    string `json:"action"`
	Target    string `json:"target"`
	IP        string `json:"ip"`
	Result    string `json:"result"`
	TraceID   string `json:"traceId"`
	Before    any    `json:"before,omitempty"`
	After     any    `json:"after,omitempty"`
}

func NowTimeStr() string {
	return time.Now().Format("15:04:05")
}

func NowDateTimeStr() string {
	return time.Now().Format("2006-01-02 15:04:05")
}

func NowDateStr() string {
	return time.Now().Format("2006-01-02")
}
