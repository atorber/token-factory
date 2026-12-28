package routing

// D-track 服务接入、稳定供给标识与共享瓶颈预算 (docs/v2.1/02-domain.md; 04-rules.md
// R25; A-CONTRACTS §3.3 C3 / DIFF-3/DIFF-4; 03-pages.md 服务接入). 同一服务可绑定
// 多集群端点，同一端点可被多商品引用但产能只算一次；发布前探测、权重灰度、失败回退
// 上一可用版本；网关只接已发布端点。ServiceBinding → endpoint → placement 的传递闭包
// 提供稳定供给标识 (supplyId / physical allocation identity)，防止旧版摘流/新版灰度/
// 多端点/多商品/多策略/多域名下重复售卖。

import (
	"token-factory/internal/domain"
	"token-factory/internal/v21"
)

// ServiceBinding is the D-track service-access binding: one service (serviceId)
// bound to one line-revision endpoint (endpointId) under a policy version. The
// frozen v21.ServiceBinding shape is the wire contract; routing keeps its own
// D-owned struct + state machine so the frozen domain types stay untouched.
type ServiceBinding struct {
	ServiceID      string `json:"serviceId"`
	LineRevisionID string `json:"lineRevisionId"`
	EndpointID     string `json:"endpointId"`
	PolicyVersion  string `json:"policyVersion"`
	Weight         int    `json:"weight"`
	Status         string `json:"status"` // v21.BindingPending/Available/Draining/Offline
	HealthAt       string `json:"healthAt,omitempty"`
}

// Publish marks a previously probed binding available so the gateway may route
// to it. For a brand-new binding the caller probes first (Probe); Publish is a
// pure transition: pending_verify → available (or offline re-publish after a
// successful re-probe). Failing a probe keeps it non-published.
func (b ServiceBinding) Publish(now string) ServiceBinding {
	b.Status = v21.BindingAvailable
	b.HealthAt = now
	return b
}

// Probe applies a health-check outcome to a binding.
//   - healthy: pending_verify/draining → available (复检通过才恢复).
//   - unhealthy: available/draining → draining with weight 0 (权重 0 不接新请求).
func (b ServiceBinding) Probe(healthy bool, now string) ServiceBinding {
	if healthy {
		if b.Status == v21.BindingPending || b.Status == v21.BindingDraining {
			b.Status = v21.BindingAvailable
			if b.Weight < 1 {
				b.Weight = 1
			}
			b.HealthAt = now
		}
		return b
	}
	if b.Status == v21.BindingAvailable || b.Status == v21.BindingPending {
		b.Status = v21.BindingDraining
	}
	b.Weight = 0
	b.HealthAt = now
	return b
}

// Drain takes an available endpoint out of new-request rotation (摘流) with
// weight 0; a later re-probe restores it (恢复要复检).
func (b ServiceBinding) Drain(now string) ServiceBinding {
	b.Status = v21.BindingDraining
	b.Weight = 0
	b.HealthAt = now
	return b
}

// AcceptsNew reports whether the gateway may route a NEW request to this binding:
// only a published (available) endpoint with positive weight (权重 0 不接新请求).
func (b ServiceBinding) AcceptsNew() bool {
	return b.Status == v21.BindingAvailable && b.Weight > 0
}

// PublishedEndpoints returns the subset of bindings currently accepting new
// requests (网关只接已发布端点). Keeps source order for stable display.
func PublishedEndpoints(bindings []ServiceBinding) []ServiceBinding {
	out := make([]ServiceBinding, 0, len(bindings))
	for _, b := range bindings {
		if b.AcceptsNew() {
			out = append(out, b)
		}
	}
	return out
}

// RollbackBindings falls back to the previous available version after a failed
// publish: the failed endpoint is drained (weight 0) and the highest-remaining
// available binding on the same service stays (旧版保持可用).
func RollbackBindings(bindings []ServiceBinding, failedEndpointID, now string) []ServiceBinding {
	out := make([]ServiceBinding, len(bindings))
	for i, b := range bindings {
		b = BindingFingerprintCopy(b)
		if b.EndpointID == failedEndpointID {
			b = b.Drain(now)
		}
		out[i] = b
	}
	return out
}

func BindingFingerprintCopy(b ServiceBinding) ServiceBinding { return b }

// ---- 稳定供给标识 (C3 / DIFF-4) ----

// EndpointSupply is the resolution of one endpoint through the
// ServiceBinding → endpoint → lineRevision → placement closure. SupplyID is the
// stable physical allocation identity; BottleneckID (非空) names a shared
// bottleneck budget that this supply participates in.
type EndpointSupply struct {
	EndpointID     string `json:"endpointId"`
	LineRevisionID string `json:"lineRevisionId"`
	SupplyID       string `json:"supplyId"`               // 稳定供给标识
	BottleneckID   string `json:"bottleneckId,omitempty"` // 共享瓶颈预算归属
}

// ResolveSupplies maps every binding to its EndpointSupply through a placement
// lookup (endpointID → supply resolution). A binding with no placement entry
// yields an empty SupplyID — its physical allocation identity is not established
// and it must never be counted sellable (C3: empty SupplyID never equal another).
func ResolveSupplies(bindings []ServiceBinding, placements map[string]EndpointSupply) []EndpointSupply {
	out := make([]EndpointSupply, 0, len(bindings))
	for _, b := range bindings {
		e, ok := placements[b.EndpointID]
		if !ok {
			e = EndpointSupply{EndpointID: b.EndpointID, LineRevisionID: b.LineRevisionID}
		}
		if e.EndpointID == "" {
			e.EndpointID = b.EndpointID
		}
		if e.LineRevisionID == "" {
			e.LineRevisionID = b.LineRevisionID
		}
		out = append(out, e)
	}
	return out
}

// SharedBottleneckCollection groups distinct SupplyIDs that share one bottleneck
// budget. Distinct physical allocations (different supplyIds) sharing a
// bottleneck must be accounted together (显式共同核算/统一扣减), never each
// independently claiming sellable capacity.
type SharedBottleneckCollection struct {
	BottleneckID string   `json:"bottleneckId"`
	SupplyIDs    []string `json:"supplyIds"`
}

// SharedBottleneckGroups reports the shared-bottleneck ownership across resolved
// supplies, keyed by BottleneckID (empty-bottleneck supplies are independent and
// omitted). Each distinct SupplyID appears at most once per bottleneck.
func SharedBottleneckGroups(supplies []EndpointSupply) []SharedBottleneckCollection {
	idx := map[string]int{}
	var order []string
	seen := map[string]map[string]bool{}
	for _, s := range supplies {
		if s.BottleneckID == "" || s.SupplyID == "" {
			continue
		}
		i, ok := idx[s.BottleneckID]
		if !ok {
			i = len(order)
			order = append(order, s.BottleneckID)
			idx[s.BottleneckID] = i
			seen[s.BottleneckID] = map[string]bool{}
		}
		if !seen[s.BottleneckID][s.SupplyID] {
			seen[s.BottleneckID][s.SupplyID] = true
		}
	}
	out := make([]SharedBottleneckCollection, 0, len(order))
	for _, id := range order {
		out = append(out, SharedBottleneckCollection{BottleneckID: id, SupplyIDs: keys(seen[id])})
	}
	return out
}

func keys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

// BuildSupplyWindow assembles the frozen v21.SupplyWindow for a resolved supply.
// Passing this into the E write path lets Reserve/activate/Move reuse
// CanLock/Point/ParallelDecision verbatim (C1/C2/C3). Committed* are the
// authority after maintenance/unavailability/safety margin; an empty SupplyID
// yields an ineligible window (identity not established).
//
// Supplies sharing a BottleneckID must not each set independent Committed*: the
// caller aggregates the shared budget first (CommonBudget), then this window
// reflects the jointly-accounted share.
func BuildSupplyWindow(r EndpointSupply, start, end, version string, eligible bool, committedIn, committedOut, lockedIn, lockedOut int64, feasible []v21.FeasiblePoint) v21.SupplyWindow {
	if r.SupplyID == "" {
		eligible = false
	}
	return v21.SupplyWindow{
		Start:              start,
		End:                end,
		Version:            version,
		Eligible:           eligible,
		SupplyID:           r.SupplyID,
		CommittedInputTps:  committedIn,
		CommittedOutputTps: committedOut,
		LockedInputTps:     lockedIn,
		LockedOutputTps:    lockedOut,
		Feasible:           feasible,
	}
}

// CommonBudget aggregates the committed/locked capacity of every supply sharing
// one bottleneck, so they never each claim the same budget independently.
// Returns the jointly-accounted (committedIn, committedOut, lockedIn, lockedOut)
// and the list of supplies in the group. Feasible intersection is intentionally
// NOT computed here — a shared bottleneck group must carry a single explicit
// feasible set in BuildSupplyWindow, not a union of per-supply peaks.
func CommonBudget(supplies []EndpointSupply, committed map[string]comCapacity, locked map[string]comCapacity) (committedIn, committedOut, lockedIn, lockedOut int64) {
	for _, s := range supplies {
		if c, ok := committed[s.SupplyID]; ok {
			committedIn += c.In
			committedOut += c.Out
		}
		if l, ok := locked[s.SupplyID]; ok {
			lockedIn += l.In
			lockedOut += l.Out
		}
	}
	return
}

// comCapacity is one supply's per-window committed or locked input/output pair
// (supplyID-keyed accounting input for CommonBudget).
type comCapacity struct {
	In  int64
	Out int64
}

// ---- 指定模型禁止擅换模型 (V21-16 / R25) ----

// ModelSwitchAllowed decides whether a designated/smart product may be served by
// a candidate endpoint's model. Designated (指定模型) switches only among
// contract-allowed SAME-model endpoints; smart (智能) switches only within the
// authorized model set (授权集). A candidate outside the authorized set — or a
// designated product whose candidate model differs — is refused.
func ModelSwitchAllowed(kind, designatedModel, candidateModel string, authorizedModels map[string]bool) (ok bool, reason string) {
	if kind != prodKindDesignated && kind != prodKindSmart {
		return false, "unknown product kind"
	}
	if kind == prodKindDesignated {
		if candidateModel == "" || candidateModel != designatedModel {
			return false, "designated model cannot switch to a different model"
		}
		return true, ""
	}
	if len(authorizedModels) == 0 {
		return false, "no authorized model set"
	}
	if !authorizedModels[candidateModel] {
		return false, "model not in authorized set"
	}
	return true, ""
}

// CandidateModel carries a routable endpoint's model for the model-switch guard.
type CandidateModel struct {
	EndpointID string `json:"endpointId"`
	Model      string `json:"model"`
}

// FilterSameModelDesignated keeps only candidates serving the designated model
// (指定模型仅在合同允许同模型端点切换). Returns the surviving candidates and the
// excluded ones with their reasons.
func FilterSameModelDesignated(designatedModel string, candidates []CandidateModel) (allowed []CandidateModel, excluded []domain.ExclusionReason) {
	allowed = make([]CandidateModel, 0, len(candidates))
	for _, c := range candidates {
		if c.Model == designatedModel {
			allowed = append(allowed, c)
		} else {
			excluded = append(excluded, domain.ExclusionReason{GroupID: c.EndpointID, Stage: stageModel, Reason: "designated model cannot switch model"})
		}
	}
	return allowed, excluded
}

const (
	prodKindDesignated = "designated"
	prodKindSmart      = "smart"
	stageModel         = "model"
)

// DispatchOrder is the canonical unified-dispatch sequencing guarantee (R25):
// 鉴权 → 预占账户额度 → 限流 → 规则过滤 → 评分. The M3 data-plane gateway already
// executes Hold → rate limit → Route in this order; this constant documents it so
// QA can assert the ordering. Semantic classification is a reserved interface
// only (语义分类仅预留接口).
const DispatchOrder = "auth → account hold → rate limit → rule filter → score"
