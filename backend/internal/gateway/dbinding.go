package gateway

// D-track gateway data plane (A-CONTRACTS §3.3 C3 / DIFF-4). The legacy M0–M2
// gateway routes products → endpoints from store state; the D surface adds the
// service-binding view the combined data plane consumes:
//
//   - published-endpoint gate: only available + weight>0 targets receive NEW
//     requests (权重 0 不接新请求 — draining/offline/pending are never selected);
//   - weight grayscale: weighted selection across the surviving targets;
//   - stable supply dedup: several endpoints / products bound to the SAME
//     physical supply identity count once (同供给多商品/端点只计一份) and are
//     collapsed to one representative for capacity and selection;
//   - cross-cluster same-service routing: a service's targets may live in
//     several clusters; selection spans clusters, and the trace snapshot records
//     the chosen cluster + full candidate set for attempt provenance.
//
// These are pure functions over an injected binding view; integration wires the
// gateway's ServiceBinding collection (routing's ServiceBinding → endpoint →
// placement closure) into BindingPlanner. It is additive — the V2.0 designated
// model / smart routing / stream / batch / cross-cluster idempotency paths in
// gateway.go and routing are untouched.

import "strings"

// ServiceTarget is the published data-plane view of one service binding,
// resolved through the endpoint → lineRevision → placement closure.
type ServiceTarget struct {
	ServiceID      string `json:"serviceId"`
	EndpointID     string `json:"endpointId"`
	LineRevisionID string `json:"lineRevisionId,omitempty"` // 产线版本 (line)
	ClusterID      string `json:"clusterId"`
	SupplyID       string `json:"supplyId"` // 稳定供给标识 (C3); empty = identity not established
	Model          string `json:"model,omitempty"`
	PolicyVersion  string `json:"policyVersion,omitempty"`
	Weight         int    `json:"weight"`
	Status         string `json:"status"` // pending_verify|available|draining|offline
}

// TargetExclusion records why a service target was filtered out at the model
// stage (V21-16: 指定模型不换模型 / 智能仅在授权集切换).
type TargetExclusion struct {
	EndpointID string `json:"endpointId"`
	Model      string `json:"model,omitempty"`
	Reason     string `json:"reason"`
}

// AttemptTrace is the attempt provenance snapshot recorded alongside a route
// decision (docs/v2.1/02-domain.md §4 尝试记录追加字段).
type AttemptTrace struct {
	ServiceID       string            `json:"serviceId"`
	ChosenEndpoint  string            `json:"chosenEndpoint"`
	ChosenCluster   string            `json:"chosenCluster"`
	ChosenSupply    string            `json:"chosenSupply"`
	ChosenModel     string            `json:"chosenModel,omitempty"`
	ChosenLine      string            `json:"chosenLine,omitempty"`
	PolicyVersion   string            `json:"policyVersion,omitempty"`
	CandidateSupply []string          `json:"candidateSupply"` // 去重后的候选稳定供给标识
	Exclusions      []TargetExclusion `json:"exclusions,omitempty"`
	CrossCluster    bool              `json:"crossCluster"`
	TargetCount     int               `json:"targetCount"` // 去重前已发布端点数
	SupplyCount     int               `json:"supplyCount"` // 去重后稳定供给数
}

// Published gates a slice to the endpoints accepting new requests.
func Published(targets []ServiceTarget) []ServiceTarget {
	out := make([]ServiceTarget, 0, len(targets))
	for _, t := range targets {
		if t.Status == "available" && t.Weight > 0 {
			out = append(out, t)
		}
	}
	return out
}

// DistinctSupplies collapses targets sharing one physical supply identity to a
// single representative (同供给多端点/多商品只计一份). An empty SupplyID never
// dedups — an unestablished identity is kept as its own entry and must never be
// merged with another (C3). Ties keep the highest-weight representative.
func DistinctSupplies(targets []ServiceTarget) []ServiceTarget {
	best := map[string]int{} // supplyID -> index in targets of the max-weight representative
	var order []string
	for i := range targets {
		t := targets[i]
		if t.SupplyID == "" {
			continue
		}
		if _, ok := best[t.SupplyID]; !ok {
			order = append(order, t.SupplyID)
			best[t.SupplyID] = i
		} else if t.Weight > targets[best[t.SupplyID]].Weight {
			best[t.SupplyID] = i
		}
	}
	out := make([]ServiceTarget, 0, len(targets))
	for i := range targets {
		if targets[i].SupplyID == "" {
			out = append(out, targets[i])
		}
	}
	for _, id := range order {
		out = append(out, targets[best[id]])
	}
	return out
}

// SelectTarget picks one target by weight grayscale across the published
// candidates. When several targets share a supply id they are deduplicated first
// so one physical supply cannot be over-weighted (C3). rng is a deterministic
// random source returning an index in [0,n); pass nil for a stable first-weight
// choice (tests). It returns the chosen target and an AttemptTrace snapshot.
func SelectTarget(targets []ServiceTarget, rng func(n int) int) (ServiceTarget, AttemptTrace) {
	d := AttemptTrace{TargetCount: len(targets)}
	pub := Published(targets)
	if len(pub) == 0 {
		return ServiceTarget{}, d
	}
	d.TargetCount = len(pub)
	// Build the per-cluster candidate list BEFORE dedup so the trace keeps the
	// full cross-cluster view; selection operates on deduplicated supplies.
	clusters := map[string]bool{}
	for _, t := range pub {
		if t.ClusterID != "" {
			clusters[t.ClusterID] = true
		}
	}
	d.CrossCluster = len(clusters) > 1

	pool := DistinctSupplies(pub)
	d.SupplyCount = len(pool)
	for _, t := range pool {
		d.CandidateSupply = append(d.CandidateSupply, t.SupplyID)
	}

	total := 0
	for _, t := range pool {
		if t.Weight > 0 {
			total += t.Weight
		}
	}
	if total <= 0 {
		// no positive weight — fall back to a stable representative
		if len(pool) > 0 {
			d.ServiceID = pool[0].ServiceID
			d.ChosenEndpoint = pool[0].EndpointID
			d.ChosenCluster = pool[0].ClusterID
			d.ChosenSupply = pool[0].SupplyID
			d.noteChosen(pool[0])
			return pool[0], d
		}
		return ServiceTarget{}, d
	}

	pick := 0
	if rng != nil {
		pick = rng(total)
	}
	cursor := 0
	for _, t := range pool {
		if t.Weight <= 0 {
			continue
		}
		cursor += t.Weight
		if pick < cursor {
			d.ServiceID = t.ServiceID
			d.ChosenEndpoint = t.EndpointID
			d.ChosenCluster = t.ClusterID
			d.ChosenSupply = t.SupplyID
			d.noteChosen(t)
			return t, d
		}
	}
	last := pool[len(pool)-1]
	d.ServiceID = last.ServiceID
	d.ChosenEndpoint = last.EndpointID
	d.ChosenCluster = last.ClusterID
	d.ChosenSupply = last.SupplyID
	d.noteChosen(last)
	return last, d
}

// noteChosen copies the model/line/policy dimensions of the chosen target into
// the attempt trace (endpoint/line/cluster/model provenance).
func (d *AttemptTrace) noteChosen(t ServiceTarget) {
	d.ChosenModel = t.Model
	d.ChosenLine = t.LineRevisionID
	d.PolicyVersion = t.PolicyVersion
}

// CountDistinctSupplies reports how many distinct physical supplies the given
// published targets resolve to (capacity counts each supply once).
func CountDistinctSupplies(targets []ServiceTarget) int {
	return len(DistinctSupplies(Published(targets)))
}

// ClusterTargets splits published targets by cluster (跨集群同服务路由 view).
func ClusterTargets(targets []ServiceTarget) map[string][]ServiceTarget {
	out := map[string][]ServiceTarget{}
	for _, t := range Published(targets) {
		out[t.ClusterID] = append(out[t.ClusterID], t)
	}
	return out
}

// DesignatedModelOK re-states the V21-16 guard in gateway-local terms: a
// designated product may route only to a candidate serving the SAME model; a
// smart product routes only within the authorized model set. It mirrors
// routing.ModelSwitchAllowed so the data plane can refuse model switches before
// touching an upstream (指定模型失效/智能候选切换).
func DesignatedModelOK(kind, designatedModel, candidateModel string, authorizedModels map[string]bool) (bool, string) {
	if kind != "designated" && kind != "smart" {
		return false, "unknown productKind"
	}
	if kind == "designated" {
		if candidateModel == "" || candidateModel != designatedModel {
			return false, "designated model cannot switch model"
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

// FilterTargetsByModel applies the V21-16 model guard across service targets
// (指定模型不换模型; 智能仅在授权集切换) and returns the surviving targets plus the
// excluded ones with their reasons, so the data plane can refuse a model switch
// before touching an upstream and record the exclusion (尝试轨迹 model/exclusion).
func FilterTargetsByModel(kind, designatedModel string, authorizedModels map[string]bool, targets []ServiceTarget) (kept []ServiceTarget, exclusions []TargetExclusion) {
	kept = make([]ServiceTarget, 0, len(targets))
	for _, t := range targets {
		ok, reason := DesignatedModelOK(kind, designatedModel, t.Model, authorizedModels)
		if !ok {
			exclusions = append(exclusions, TargetExclusion{EndpointID: t.EndpointID, Model: t.Model, Reason: reason})
			continue
		}
		kept = append(kept, t)
	}
	return kept, exclusions
}

// CompactSupplyList ensures the stable-supply list used for ledger dedup carries
// no duplicates and no blank entries (defensive; used by the capacity reader).
func CompactSupplyList(supplies []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(supplies))
	for _, s := range supplies {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}
