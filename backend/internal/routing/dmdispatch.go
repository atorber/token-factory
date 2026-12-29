package routing

// D-track 统一调度 HTTP 回放与护栏 (docs/v2.1/04-rules.md R25; 06-delivery.md
// V21-16/V21-17). These are D-owned NET-NEW surfaces under /api/v2/dispatch/* — a
// separate namespace from the frozen M1 /api/v2/capacity/* and M3 /api/v2/policies
// and /api/v2/routing surfaces, so they cannot shadow them. They give the V2.1
// data-plane guards a REAL HTTP replay / call point and record the 排除原因 / 策略
// 版本 / 尝试轨迹 (endpoint/line/cluster/model/exclusion) the acceptance suite
// asserts, without a live upstream or a real inference (模拟器断言 + HTTP 调用).
//
// 指定模型 (designated) 仅在合同允许的同模型端点间切换；智能 (smart) 仅在合同授权
// 模型集内按规则过滤后再评分切换。无可用端点时明确拒绝并释放预占；流式已交付内容
// 禁止拼接其他输出；批量成功行复用不重复计费、失败尝试成本保留；跨集群重试沿用同一
// requestId（不重置账户/限流/幂等键）。

import (
	"net/http"
	"sort"
	"strings"

	"token-factory/internal/domain"
	"token-factory/internal/v21"
)

// DispatchCandidate is one routable endpoint for the model-switch guard replay.
// It is the D-side view of a published service target (endpoint/line/cluster/
// model/weight) that the gateway data plane would consume.
type DispatchCandidate struct {
	EndpointID string `json:"endpointId"`
	LineID     string `json:"lineId,omitempty"`
	ClusterID  string `json:"clusterId,omitempty"`
	Model      string `json:"model"`
	Weight     int    `json:"weight"`
	Status     string `json:"status"` // v21.BindingAvailable|Draining|Offline|Pending
}

// DispatchAttemptTrace is the attempt-provenance snapshot (endpoint/line/cluster/
// model) recorded alongside a route decision (docs/v2.1/02-domain.md §4 尝试记录).
type DispatchAttemptTrace struct {
	ChosenEndpoint string `json:"chosenEndpoint"`
	ChosenLine     string `json:"chosenLine,omitempty"`
	ChosenCluster  string `json:"chosenCluster,omitempty"`
	ChosenModel    string `json:"chosenModel,omitempty"`
	CandidateCount int    `json:"candidateCount"`
	CrossCluster   bool   `json:"crossCluster"`
}

// DispatchDecision is the resolved D-side dispatch decision for one replay sample.
// Deliverable=false is the explicit reject; ReleasedHold=true records that a
// pre-hold must be released (无可用端点明确拒绝并释放预占).
type DispatchDecision struct {
	Kind               string                   `json:"kind"`
	PolicyVersion      string                   `json:"policyVersion"`
	ChosenEndpoint     string                   `json:"chosenEndpoint,omitempty"`
	AlternateEndpoints []string                 `json:"alternateEndpoints,omitempty"`
	Candidates         []DispatchCandidate      `json:"candidates"`
	Exclusions         []domain.ExclusionReason `json:"exclusions"`
	Deliverable        bool                     `json:"deliverable"`
	ReleasedHold       bool                     `json:"releasedHold"`
	AttemptTrace       DispatchAttemptTrace     `json:"attemptTrace"`
}

type dispatchReplayRequest struct {
	Kind            string              `json:"kind"`
	DesignatedModel string              `json:"designatedModel,omitempty"`
	PolicyVersion   string              `json:"policyVersion"`
	Authorized      []string            `json:"authorizedModels,omitempty"`
	Candidates      []DispatchCandidate `json:"candidates"`
}

// RegisterDispatch mounts the D-track /api/v2/dispatch replay surface. It is a
// separate register function so existing wiring (Register) is unaffected; the
// acceptance/d suite calls it explicitly.
func (s *Service) RegisterDispatch(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/dispatch/replay", s.handleDispatchReplay)
	mux.HandleFunc("POST /api/v2/dispatch/retry-plan", s.handleDispatchRetryPlan)
	mux.HandleFunc("POST /api/v2/dispatch/attempts", s.handleRecordAttempt)
	mux.HandleFunc("GET /api/v2/dispatch/attempts/{requestId}", s.handleListAttempts)
}

func (s *Service) handleDispatchReplay(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "routing.replay", factoryScope()); !ok {
		return
	}
	var req dispatchReplayRequest
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Kind != prodKindDesignated && req.Kind != prodKindSmart {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "kind 须为 designated 或 smart", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.PolicyVersion) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "policyVersion 必填", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, ResolveDispatch(req.Kind, req.DesignatedModel, req.PolicyVersion, req.Authorized, req.Candidates))
}

// ResolveDispatch applies the V21-16 model-switch guard + availability gate over
// injected candidates. Survivors are ranked by weight (降序) then endpoint (稳定
// ID). It records every exclusion with its stage ("line" for not-available, "model"
// for a refused model switch / out-of-set model) and the attempt trace.
func ResolveDispatch(kind, designatedModel, policyVersion string, authorized []string, candidates []DispatchCandidate) DispatchDecision {
	authSet := map[string]bool{}
	for _, m := range authorized {
		if m = strings.TrimSpace(m); m != "" {
			authSet[m] = true
		}
	}
	d := DispatchDecision{
		Kind:          kind,
		PolicyVersion: policyVersion,
		Candidates:    []DispatchCandidate{},
		Exclusions:    []domain.ExclusionReason{},
	}
	trace := DispatchAttemptTrace{}
	for _, c := range candidates {
		trace.CandidateCount++
		if c.Status != v21.BindingAvailable || c.Weight <= 0 {
			d.Exclusions = append(d.Exclusions, domain.ExclusionReason{
				GroupID: c.EndpointID, LineID: c.LineID, Stage: "line", Reason: "not available",
			})
			continue
		}
		ok, reason := ModelSwitchAllowed(kind, designatedModel, c.Model, authSet)
		if !ok {
			d.Exclusions = append(d.Exclusions, domain.ExclusionReason{
				GroupID: c.EndpointID, LineID: c.LineID, Stage: stageModel, Reason: reason,
			})
			continue
		}
		d.Candidates = append(d.Candidates, c)
	}

	sort.SliceStable(d.Candidates, func(i, j int) bool {
		if d.Candidates[i].Weight != d.Candidates[j].Weight {
			return d.Candidates[i].Weight > d.Candidates[j].Weight
		}
		return d.Candidates[i].EndpointID < d.Candidates[j].EndpointID
	})

	if len(d.Candidates) == 0 {
		d.Deliverable = false
		d.ReleasedHold = true
		d.AttemptTrace = trace
		return d
	}

	chosen := d.Candidates[0]
	d.ChosenEndpoint = chosen.EndpointID
	d.Deliverable = true
	d.ReleasedHold = false
	for _, c := range d.Candidates[1:] {
		d.AlternateEndpoints = append(d.AlternateEndpoints, c.EndpointID)
	}
	d.AttemptTrace = DispatchAttemptTrace{
		ChosenEndpoint: chosen.EndpointID,
		ChosenLine:     chosen.LineID,
		ChosenCluster:  chosen.ClusterID,
		ChosenModel:    chosen.Model,
		CandidateCount: trace.CandidateCount,
		CrossCluster:   spansClusters(d.Candidates),
	}
	return d
}

func spansClusters(cands []DispatchCandidate) bool {
	seen := map[string]bool{}
	for _, c := range cands {
		if c.ClusterID != "" {
			seen[c.ClusterID] = true
		}
	}
	return len(seen) > 1
}

// ---- V21-17 流式/批量/跨集群重试护栏 ----

// DispatchBatchRow is one batch-row checkpoint for the retry-plan replay.
type DispatchBatchRow struct {
	RowNo  int    `json:"rowNo"`
	Status string `json:"status"` // succeeded|failed|pending|running|skipped|cancelled
}

type retryPlanRequest struct {
	RequestID        string             `json:"requestId"`
	Attempt          int                `json:"attempt"`
	MaxAttempts      int                `json:"maxAttempts"`
	PartialDelivered bool               `json:"partialDelivered"`
	BatchRows        []DispatchBatchRow `json:"batchRows,omitempty"`
}

// RetryPlan is the resolved V21-17 retry plan: stream retry eligibility, batch-row
// reuse/re-run split, and the cross-cluster same-requestId invariant.
type RetryPlan struct {
	RequestID          string `json:"requestId"`
	StreamRetryAllowed bool   `json:"streamRetryAllowed"` // 流式已交付部分 → false（不拼接其他输出）
	SameRequestID      bool   `json:"sameRequestId"`      // 跨集群重试沿用同一 requestId（不重置账户/限流/幂等键）
	ReusableRows       []int  `json:"reusableRows"`       // 成功行复用（不重复计费）
	RerunRows          []int  `json:"rerunRows"`          // 失败/待处理行重跑（失败成本已保留）
}

func (s *Service) handleDispatchRetryPlan(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "routing.replay", factoryScope()); !ok {
		return
	}
	var req retryPlanRequest
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.RequestID) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "requestId 必填", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, PlanRetry(req.RequestID, req.Attempt, req.MaxAttempts, req.PartialDelivered, req.BatchRows))
}

// PlanRetry wires the frozen RetryAllowed / BatchRowReusable predicates into a
// machine-checkable plan: a partially-delivered stream must not re-run (禁止拼接
// 其他输出); only a succeeded batch row is reusable on retry, failed/pending rows
// re-run and their failure cost stays retained; a cross-cluster retry reuses the
// same requestId so the account hold / rate limit / idempotency key are never reset.
func PlanRetry(requestID string, attempt, maxAttempts int, partialDelivered bool, rows []DispatchBatchRow) RetryPlan {
	plan := RetryPlan{
		RequestID:          requestID,
		StreamRetryAllowed: RetryAllowed(partialDelivered, attempt, maxAttempts),
		SameRequestID:      true,
		ReusableRows:       []int{},
		RerunRows:          []int{},
	}
	for _, row := range rows {
		if BatchRowReusable(row.Status) {
			plan.ReusableRows = append(plan.ReusableRows, row.RowNo)
		} else {
			plan.RerunRows = append(plan.RerunRows, row.RowNo)
		}
	}
	return plan
}
