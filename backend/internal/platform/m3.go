package platform

import (
	"context"

	"token-factory/internal/domain"
)

// ============ M3 persistence surface ============
//
// M3 tracks (routing / batch / pricing / accounts) depend on this interface
// instead of importing store directly, so the modules stay decoupled from the
// single-writer persistence layer (05 §1: 按模块定义仓储与事务接口). Integration
// supplies *store.Store, which satisfies M3Store once the M3 accessors are wired
// (ReadM3/CommitM3).

// M3Store is the persistence capability M3 modules wire against. ReadM3 hands
// out a committed copy of the M3 collections; CommitM3 runs a business command
// against the M3 slice of the next state under the single writer, with the same
// idempotency, event and receipt semantics as platform.Transactions.Commit.
type M3Store interface {
	ReadM3(func(domain.M3State))
	CommitM3(context.Context, Operation, func(*domain.M3State, Tx) (Result, error)) (Result, error)
}

// ============ M3 data-plane pipeline (gateway → routing → pricing → accounts) ============
//
// The existing data-plane gateway (gateway/) keeps serving /v1; M3-R and M3-F
// provide the route/meter/price/account stages the gateway chains together. The
// interfaces below are the frozen seams so gateway wiring, M3-R and M3-F can be
// built in parallel without owning each other's files (M3-CONTRACTS.md §1/§7).

// RouterInput carries everything the router needs to resolve one invocation
// (R4: 受理 → 模型 → 产线 → 实例 → 反馈).
type RouterInput struct {
	RequestID           string `json:"requestId"`
	TenantID            string `json:"tenantId"`
	ProjectID           string `json:"projectId,omitempty"`
	ProductOrModel      string `json:"productOrModel"` // SKU code or model id
	ServiceItemID       string `json:"serviceItemId,omitempty"`
	EstimatedInputTokens int64  `json:"estimatedInputTokens"`
	Stream              bool   `json:"stream"`
	IsRetry             bool   `json:"isRetry"`
	DeliveredToClient   bool   `json:"deliveredToClient"` // 已向客户端交付内容 → 禁切换候选
}

// Router resolves a request against the M3 routing policy (R4/T09/T10). The
// implementor is routing.Service; the consumer is the data-plane gateway plus
// the /api/v2 routing replay/decision endpoints.
type Router interface {
	Route(ctx context.Context, in RouterInput) (domain.RouteDecision, error)
}

// PricingInput is the frozen input to the shared pure pricing function (R5;
// 报价与成交共用同一纯函数).
//
// EndAt and AccountID are additive M3 integration fields (M3-CONTRACTS §3.2
// ruling): EndAt enables the cross-midnight split over [AcceptedAt, EndAt)
// (跨午夜拆两段 / 跨段保持受理价) on the real pricing path, and AccountID lets
// resolve() select the active UsagePackage bucket for 套餐先抵扣. Both default to
// the zero value, so existing callers keep single-window, no-package pricing.
type PricingInput struct {
	RequestID     string `json:"requestId"`
	ServiceItemID string `json:"serviceItemId"`
	ContractID    string `json:"contractId,omitempty"`
	CustomerID    string `json:"customerId,omitempty"`
	AcceptedAt    string `json:"acceptedAt"` // 受理时间（锁价基准）
	InputTokens   int64  `json:"inputTokens"`
	HitTokens     int64  `json:"hitTokens"`
	OutputTokens  int64  `json:"outputTokens"`
	Streaming     bool   `json:"streaming"`
	EndAt         string `json:"endAt,omitempty"`     // 请求结束时间（跨午夜拆段窗口右端）
	AccountID     string `json:"accountId,omitempty"` // 套餐抵扣账户（UsagePackage）
}

// Pricer prices a request at acceptance time into a frozen snapshot (R5 §1/2/4,
// T13). Implementor is pricing.Service (pure function, no persistent side
// effect; cross-midnight segmentation lives in the returned snapshot).
type Pricer interface {
	Price(ctx context.Context, in PricingInput) (domain.PriceSnapshot, error)
}

// HoldInput is a budget/quota pre-hold (R4 受理预占用量, T19 预算预占).
type HoldInput struct {
	AccountID string `json:"accountId"`
	Amount    string `json:"amount"`
	RequestID string `json:"requestId"`
}

// DebitInput settles a hold into a debit once usage is known (T19 扣款).
type DebitInput struct {
	AccountID string `json:"accountId"`
	ChargeID  string `json:"chargeId"`
	Amount    string `json:"amount"`
	RequestID string `json:"requestId"`
}

// ReleaseInput releases a hold when a request fails before delivery (T19 冲正).
type ReleaseInput struct {
	AccountID string `json:"accountId"`
	Amount    string `json:"amount"`
	RequestID string `json:"requestId"`
}

// Accountant is the three-channel account settlement surface (T19): open
// platform recharge balance, internal cost-center, enterprise monthly
// settlement. Implementor is accounts.Service. Hold/Debit/Release are the only
// account write entrypoints on the data-plane hot path.
type Accountant interface {
	Hold(ctx context.Context, in HoldInput) error
	Debit(ctx context.Context, in DebitInput) error
	Release(ctx context.Context, in ReleaseInput) error
}

// ============ Batch execution (T12) ============

// BatchExecutor drives a batch task through worker.Engine: row checkpoints,
// idempotent row keys, retry-failed-rows, cancel-remaining-rows and result-file
// download permission. Implementor is batch.Service; the worker wiring is done
// by integration so M3-R and M3-UI develop against this seam in parallel.
type BatchExecutor interface {
	Submit(ctx context.Context, in BatchSubmitInput) (taskID string, err error)
	RetryFailed(ctx context.Context, taskID string, actorID, reason string) error
	Cancel(ctx context.Context, taskID string, actorID, reason string) error
}

// BatchSubmitInput is the submit payload for a batch task (T12).
type BatchSubmitInput struct {
	TenantID     string `json:"tenantId"`
	ProjectID    string `json:"projectId,omitempty"`
	InputFileRef string `json:"inputFileRef"`
	WindowEnd    string `json:"windowEnd,omitempty"` // 截止时间
}

// ============ Configurable mock upstream (T09/T11) ============

// UpstreamAdapter abstracts the OpenAI-compatible inference upstream, extending
// the existing gateway proxy/mock with injectable faults (流式中断/慢/错/用量缺失/
// 延迟). The default mock must surface Usage (or a pending/unknown usage marker)
// so T11 未知用量挂账 and T11 成本追到尝试 can be exercised.
type UpstreamAdapter interface {
	// Invoke performs one attempt and returns metering usage + partial-delivery
	// facts. usage may be zero-valued with Source=pending when the upstream omits
	// usage; partialDelivered is true when some content was already flushed.
	Invoke(ctx context.Context, in UpstreamInput) (UpstreamResult, error)
}

// UpstreamInput is one attempt request (stream or not) to the mock upstream.
type UpstreamInput struct {
	EndpointID string `json:"endpointId"`
	RequestBody []byte `json:"requestBody"`
	Stream     bool   `json:"stream"`
}

// UpstreamResult reports the observable outcome of one attempt.
type UpstreamResult struct {
	Usage            domain.Usage `json:"usage"`
	PartialDelivered bool         `json:"partialDelivered"`
	Failed           bool         `json:"failed"`
	FailureReason    string       `json:"failureReason,omitempty"`
}

// ============ Write-path performance seam (05 §5 / review #3) ============
//
// M3 introduces continuous inference and batch metering, whose per-request
// full-image CommitM3 can amplify the write path. The M3 hot path MUST commit
// through M3Commiter rather than store directly, so integration can swap in a
// batched/delta commit (增量日志/delta 提交/组提交) without changing M3 call
// sites if the write-performance acceptance (M3-CONTRACTS.md §7) is not met.

// M3Command is one pending M3 business command to be applied under the writer.
type M3Command struct {
	Operation Operation
	Apply     func(*domain.M3State, Tx) (Result, error)
}

// M3Commiter groups/streams M3 commits. The reference implementation forwards
// each command to M3Store.CommitM3 (full-image); a delta/group implementation
// may batch many commands into one journal append. Both MUST preserve idempotent
// receipt, event and audit semantics.
type M3Commiter interface {
	Commit(ctx context.Context, cmds []M3Command) ([]Result, error)
}