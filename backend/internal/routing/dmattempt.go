package routing

// V21-21 物理追溯快照 (docs/v2.1/02-domain.md §4 尝试记录追加字段; 06-delivery.md
// V21-21). 每次尝试执行时把不可变物理归属落成一条追加记录：endpointId / lineRevisionId /
// clusterId / clusterGroupIds / placementVersion / 角色组(role) / 实例(instanceId) /
// 机型(machineModel) / 租约(leaseId) / 执行时间(executedAt)。换卡/改名/转岗/跨集群重试
// 都不改写历史记录 —— 跨集群重试只追加一条新 attemptNo（同一 requestId），旧 attempt 的
// 归属保持原值；未知字段保持空（未知不回填），失败尝试成本已保留（outcome/failureReason）。
//
// domain.Attempt / v21 / docs 均冻结不改：本文件是 D 所有权 routing 侧的不可变追加快照
// 与查询面，供 gateway 数据面在每次尝试时结算写入、供 trace/复核对账查询。集成接线（列
// 清单见 backend/acceptance/d/WIRING.md）：如需落到真实 *store.Store，需新增
// store.DState.AttemptAttributions 槽 + dstore.AttemptsSlot（本轮内存适配，不改 store）。

import (
	"net/http"
	"sort"
	"strconv"
	"strings"

	"token-factory/internal/platform"
)

// ActionAttemptRead is the D-track read action for the attempt-trace surface.
const ActionAttemptRead = "attempt.read"

// AttemptAttribution is one immutable attempt provenance row (V21-21). All
// physical-attribution fields are captured once at execution and never rewritten;
// a field the trace could not establish stays empty (unknown) and is never
// backfilled from later configuration.
type AttemptAttribution struct {
	RequestID        string   `json:"requestId"`
	AttemptNo        int      `json:"attemptNo"`
	EndpointID       string   `json:"endpointId"`
	LineRevisionID   string   `json:"lineRevisionId,omitempty"`
	ClusterID        string   `json:"clusterId,omitempty"`
	ClusterGroupIDs  []string `json:"clusterGroupIds,omitempty"`
	PlacementVersion string   `json:"placementVersion,omitempty"`
	Role             string   `json:"role,omitempty"` // full | p | d | kv
	InstanceID       string   `json:"instanceId,omitempty"`
	MachineModel     string   `json:"machineModel,omitempty"`
	LeaseID          string   `json:"leaseId,omitempty"`
	ExecutedAt       string   `json:"executedAt,omitempty"`
	Model            string   `json:"model,omitempty"`
	PolicyVersion    string   `json:"policyVersion,omitempty"`
	Outcome          string   `json:"outcome,omitempty"`       // success | failed | partial
	FailureReason    string   `json:"failureReason,omitempty"` // 失败尝试成本已保留
}

// RecordAttemptAppends appends one immutable attempt row. It never rewrites an
// existing (requestId, attemptNo) row — dedup/replay is enforced by the caller's
// single-writer idempotency key (same key + same digest replays, same key +
// different digest conflicts). Pure and testable.
func RecordAttemptAppends(attempts []AttemptAttribution, a AttemptAttribution) []AttemptAttribution {
	return append(attempts, a)
}

// AttemptsForRequest returns the attempt rows for one requestId ordered by
// attemptNo (跨集群重试同 requestId 多条 attempt 按序展示)。
func AttemptsForRequest(attempts []AttemptAttribution, requestID string) []AttemptAttribution {
	var out []AttemptAttribution
	for _, a := range attempts {
		if a.RequestID == requestID {
			out = append(out, a)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].AttemptNo < out[j].AttemptNo })
	return out
}

func (s *Service) handleRecordAttempt(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "routing.replay", factoryScope())
	if !ok {
		return
	}
	var req AttemptAttribution
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.RequestID) == "" || req.AttemptNo <= 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "requestId 必填且 attemptNo 须为正整数", newTrace(), false, nil)
		return
	}
	// The natural idempotency key for an attempt is (requestId, attemptNo): a
	// cross-cluster retry carries the same requestId and a new attemptNo, so the
	// key is never reset and a replay of the same attempt returns the original.
	key := "attempt:" + req.RequestID + ":" + strconv.Itoa(req.AttemptNo)
	traceID := traceFromRequest(r)
	res, err := s.attempts.Commit(r.Context(), platform.Operation{
		Scope: "d:attempt", Key: key,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req),
	}, func(items *[]AttemptAttribution, tx platform.Tx) (platform.Result, error) {
		*items = append(*items, req)
		appendAudit(tx.Identity(), s.nowStr(), subject, "attempt.record", "attempt:"+req.RequestID, "attempt-trace", traceID, nil, req)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(req)}, nil
	})
	s.writeResult(w, res, err)
}

func (s *Service) handleListAttempts(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, ActionAttemptRead, factoryScope()); !ok {
		return
	}
	requestID := r.PathValue("requestId")
	var all []AttemptAttribution
	s.attempts.Snapshot(func(items []AttemptAttribution) {
		all = AttemptsForRequest(items, requestID)
		if all == nil {
			all = []AttemptAttribution{}
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"requestId": requestID, "attempts": all})
}

// NewAttemptAttribution is a convenience constructor for tests and adapters; it
// builds a single provenance row with the request/attempt identity already set.
func NewAttemptAttribution(requestID string, attemptNo int) AttemptAttribution {
	return AttemptAttribution{RequestID: requestID, AttemptNo: attemptNo, ClusterGroupIDs: []string{}}
}
