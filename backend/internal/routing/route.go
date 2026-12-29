package routing

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ErrNoRoute is returned when no candidate survives (designated model dead, all
// candidates excluded, or a borrow reclaim cannot complete in time). The
// RouteDecision still records the exclusions for trace/replay.
var ErrNoRoute = errors.New("no route")

type candidate struct {
	groupID string
	lineID  string
}

func (c candidate) key() string {
	if c.lineID != "" {
		return c.lineID
	}
	return c.groupID
}

func (c candidate) label() string {
	if c.lineID != "" {
		return c.lineID
	}
	return c.groupID
}

// Route resolves one invocation against the M3 routing policy and persists the
// Request + RouteDecision (R4 step 5 反馈) in one commit (idempotent on
// requestId), emitting RouteDecided + RequestRouted.
func (s *Service) Route(ctx context.Context, in platform.RouterInput) (domain.RouteDecision, error) {
	decision, rerr := s.PlanRoute(ctx, in)
	digest := inputDigest(in)
	op := platform.Operation{Scope: "routing:route", Key: "route:" + decision.RequestID, PayloadDigest: digest}
	_, err := s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: op,
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			return s.ApplyRoute(m, tx, in, decision), nil
		},
	}})
	if err != nil {
		return decision, err
	}
	return decision, rerr
}

// PlanRoute resolves one invocation against committed state and prepares the
// RouteDecision envelope without persisting anything. Integration uses it to
// fold Request+RouteDecision (and e.g. a budget Hold) into a single combined
// commit (D1: fewer sequential fsyncs per request).
func (s *Service) PlanRoute(ctx context.Context, in platform.RouterInput) (domain.RouteDecision, error) {
	_ = ctx
	st := s.m3Snapshot()
	now := s.nowStr()
	decision, rerr := s.resolve(st, in, s.now())
	requestID := in.RequestID
	if requestID == "" {
		requestID = auth.RandomID("req")
	}
	decision.RequestID = requestID
	decision.Metadata = metadataOf(auth.RandomID("rdec"), 1, "", now)
	decision.DecidedAt = now
	return decision, rerr
}

// ApplyRoute appends the planned Request + RouteDecision and their events into
// st inside an existing commit transaction. Receipt/idempotency are owned by the
// caller (Route's own keyed operation, or the integration combined commit).
func (s *Service) ApplyRoute(st *domain.M3State, tx platform.Tx, in platform.RouterInput, decision domain.RouteDecision) platform.Result {
	now := s.nowStr()
	requestID := decision.RequestID
	reqStatus := reqRouted
	if decision.ChosenGroup == "" {
		reqStatus = reqFailed
	}
	snap := s.snapshotFor(*st, in, decision)
	req := domain.Request{
		Metadata:      metadataOf(auth.RandomID("req"), 1, "", now),
		RequestID:     requestID,
		TenantID:      in.TenantID,
		ProjectID:     in.ProjectID,
		ServiceItemID: in.ServiceItemID,
		ProductID:     decision.ChosenGroup,
		ContractID:    snap.ContractID,
		AcceptedAt:    now,
		Status:        reqStatus,
		// M5-T16 acceptance-time attribution snapshot (fixed; never backfilled).
		SalesID:           snap.SalesID,
		CustomerID:        snap.CustomerID,
		Channel:           snap.Channel,
		LineID:            snap.LineID,
		LineName:          snap.LineName,
		GroupID:           snap.GroupID,
		ResourceGroupID:   snap.ResourceGroupID,
		ResourceGroupRole: snap.ResourceGroupRole,
		ResourceBatchID:   snap.ResourceBatchID,
		MachineModel:      snap.MachineModel,
		Topology:          snap.Topology,
		PolicyVersion:     snap.PolicyVersion,
	}
	st.Requests = append(st.Requests, req)
	st.RouteDecisions = append(st.RouteDecisions, decision)
	tx.Emit(event(map[string]string{"requestId": requestID, "policyVersion": decision.PolicyVersion, "chosenGroup": decision.ChosenGroup}, "RouteDecided", decision.ID, now, traceDigest(requestID)))
	tx.Emit(event(map[string]string{"requestId": requestID, "productId": decision.ChosenGroup, "budgetHold": ""}, "RequestRouted", req.ID, now, traceDigest(requestID)))
	return platform.Result{Status: http.StatusOK, Body: marshalBody(decision)}
}

// Commiter exposes the configured platform.M3Commiter so integration can fold
// multiple M3 phases into one combined commit without bypassing the commiter.
func (s *Service) Commiter() platform.M3Commiter { return s.commiter }

func traceDigest(requestID string) string {
	sum := sha256.Sum256([]byte(requestID))
	return hex.EncodeToString(sum[:8])
}

func inputDigest(in platform.RouterInput) string {
	raw, _ := json.Marshal(in)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// resolve performs 受理→模型→产线→实例→反馈 without persistence (pure, testable).
func (s *Service) resolve(st domain.M3State, in platform.RouterInput, now time.Time) (domain.RouteDecision, error) {
	products := activeProducts(st)
	product, ok := findProduct(products, in.ProductOrModel)
	if !ok {
		// Unknown product/model → no cross-model fallback.
		d := domain.RouteDecision{PolicyVersion: activePolicyVersion(st).Version}
		d.Exclusions = append(d.Exclusions, domain.ExclusionReason{Stage: "model", Reason: "product not found"})
		return d, ErrNoRoute
	}

	policy := activePolicyVersion(st)
	decision := domain.RouteDecision{PolicyVersion: policy.Version}

	bindings := activeBindings(st, product.ID)
	cands := boundCandidates(bindings)

	cacheEstimateFor := s.observeMetrics(st, cands)
	supply := s.supplyView(st)

	// T10: a guaranteed request (bound to guaranteed lines) must reclaim borrowed
	// capacity before switching; refuse if any loan cannot be recovered in time.
	guaranteed := supplyGuaranteed(supply, cands)
	if guaranteed {
		if _, ok := reclaimPlan(supply, now.Add(10*time.Second)); !ok {
			decision.Exclusions = append(decision.Exclusions, domain.ExclusionReason{Stage: "line", Reason: "borrow reclaim not satisfiable in window"})
			return decision, ErrNoRoute
		}
	}

	type scored struct {
		c     candidate
		score string
		norm  float64
		cache string
	}
	var out []scored
	unavailable := s.unavailableBoundLines()

	for _, c := range cands {
		if unavailable[c.lineID] {
			decision.Exclusions = append(decision.Exclusions, domain.ExclusionReason{GroupID: c.groupID, LineID: c.lineID, Stage: "line", Reason: "no published eligible endpoint"})
			continue
		}
		nextDec, excluded := s.filterCandidate(decision, c, product, supply, policy, now)
		decision = nextDec
		if excluded {
			continue
		}
		norm, cacheEst, reasons := scoreCandidate(policy, cacheEstimateFor[c.key()])
		if reasons != nil {
			// 缺测剔除后全缺测：回退健康候选静态权重
			norm = staticFallback(policy, c.key())
		}
		out = append(out, scored{c: c, score: strconv.FormatFloat(norm, 'f', 6, 64), norm: norm, cache: cacheEst})
	}

	// 全缺测回退静态权重 already folded above; rank by normalized score desc.
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].norm != out[j].norm {
			return out[i].norm > out[j].norm
		}
		return stableLess(in, out[i].c) < stableLess(in, out[j].c)
	})

	for _, s := range out {
		decision.Candidates = append(decision.Candidates, domain.CandidateScore{
			GroupID:         s.c.groupID,
			LineID:          s.c.lineID,
			NormalizedScore: s.score,
			CacheEstimate:   s.cache,
		})
	}
	if len(out) == 0 {
		if len(decision.Exclusions) == 0 {
			decision.Exclusions = append(decision.Exclusions, domain.ExclusionReason{Stage: "line", Reason: "no candidates"})
		}
		return decision, ErrNoRoute
	}
	decision.ChosenGroup = out[0].c.label()
	for _, s := range out[1:] {
		decision.AlternateGroups = append(decision.AlternateGroups, s.c.label())
	}
	return decision, nil
}

func (s *Service) supplyView(st domain.M3State) SupplyView {
	if s.supply == nil {
		return SupplyView{}
	}
	return s.supply(st)
}

func (s *Service) observeMetrics(st domain.M3State, cands []candidate) map[string]LineMetrics {
	if s.metrics == nil {
		return map[string]LineMetrics{}
	}
	keys := make([]string, 0, len(cands))
	for _, c := range cands {
		keys = append(keys, c.key())
	}
	return s.metrics(st, keys)
}

// filterCandidate returns an updated decision plus excluded=true if the
// candidate must be removed at the line/instance/circuit stage (T09/T10).
func (s *Service) filterCandidate(d domain.RouteDecision, c candidate, product domain.RoutingProduct, supply SupplyView, policy domain.PolicyVersion, now time.Time) (domain.RouteDecision, bool) {
	ls, hasSupply := supply.find(c.lineID)

	if product.Kind != "smart" && product.Kind != "designated" {
		// only smart/designated kinds are routable in M3
		d.Exclusions = append(d.Exclusions, domain.ExclusionReason{GroupID: c.groupID, LineID: c.lineID, Stage: "model", Reason: "unknown product kind"})
		return d, true
	}
	if hasSupply {
		if !ls.Healthy {
			d.Exclusions = append(d.Exclusions, domain.ExclusionReason{GroupID: c.groupID, LineID: c.lineID, Stage: "line", Reason: "unhealthy"})
			return d, true
		}
		if ls.Dedicated && !possibleGuaranteed(supply) {
			d.Exclusions = append(d.Exclusions, domain.ExclusionReason{GroupID: c.groupID, LineID: c.lineID, Stage: "line", Reason: "dedicated resource"})
			return d, true
		}
		if len(ls.BorrowedBy) > 0 && (ls.ReclaimableBy.IsZero() || ls.ReclaimableBy.After(now.Add(10*time.Second))) {
			d.Exclusions = append(d.Exclusions, domain.ExclusionReason{GroupID: c.groupID, LineID: c.lineID, Stage: "line", Reason: "borrowed and not reclaimable in time"})
			return d, true
		}
	}

	// circuit stage: open circuit excluded, half-open admits a probe.
	cs := s.circuit(c.key())
	state, excluded := cs.verdict(now, halfOpenProbe(policy), circuitWindow(policy))
	if excluded {
		d.Exclusions = append(d.Exclusions, domain.ExclusionReason{GroupID: c.groupID, LineID: c.lineID, Stage: "circuit", Reason: "circuit " + state})
		return d, true
	}
	return d, false
}

func possibleGuaranteed(supply SupplyView) bool {
	for _, l := range supply.Lines {
		if l.Guaranteed {
			return true
		}
	}
	return false
}

func supplyGuaranteed(supply SupplyView, cands []candidate) bool {
	byID := map[string]LineSupply{}
	for _, l := range supply.Lines {
		byID[l.LineID] = l
	}
	for _, c := range cands {
		if c.lineID != "" {
			if l, ok := byID[c.lineID]; ok && l.Guaranteed {
				return true
			}
		}
	}
	return false
}

// ---- candidate / product / policy extraction ----

func activeProducts(st domain.M3State) []domain.RoutingProduct {
	var out []domain.RoutingProduct
	for _, p := range st.RoutingProducts {
		if p.Status == prodActive {
			out = append(out, p)
		}
	}
	return out
}

func findProduct(products []domain.RoutingProduct, skuOrModel string) (domain.RoutingProduct, bool) {
	for _, p := range products {
		if p.SKUCode == skuOrModel || (p.ModelID != "" && p.ModelID == skuOrModel) {
			return p, true
		}
	}
	return domain.RoutingProduct{}, false
}

func activeBindings(st domain.M3State, productID string) []domain.SupplyBinding {
	var out []domain.SupplyBinding
	for _, b := range st.SupplyBindings {
		if b.ProductID == productID && b.Status == bindingActive {
			out = append(out, b)
		}
	}
	return out
}

func boundCandidates(bindings []domain.SupplyBinding) []candidate {
	seen := map[string]bool{}
	var out []candidate
	for _, b := range bindings {
		if b.BindingKind == "pool" && b.SupplyPoolID != "" {
			if !seen[candidate{groupID: b.SupplyPoolID}.key()] {
				seen[candidate{groupID: b.SupplyPoolID}.key()] = true
				out = append(out, candidate{groupID: b.SupplyPoolID})
			}
		}
		for _, lid := range b.LineIDs {
			c := candidate{groupID: b.SupplyPoolID, lineID: lid}
			if !seen[c.key()] {
				seen[c.key()] = true
				out = append(out, c)
			}
		}
	}
	return out
}

func activePolicyVersion(st domain.M3State) domain.PolicyVersion {
	var best domain.PolicyVersion
	for _, p := range st.PolicyVersions {
		if p.Status == policyActive {
			if best.Version == "" || p.Revision > best.Revision {
				best = p
			}
		}
	}
	if best.Version == "" {
		best = defaultPolicy()
	}
	return best
}

// defaultPolicy is a minimal permissive policy so routing still resolves with no
// published policy: equal cost/latency/queue/cache weights, unit bounds.
func defaultPolicy() domain.PolicyVersion {
	return domain.PolicyVersion{
		Metadata:       domain.Metadata{ID: "policy-default"},
		Version:        "v0-default",
		Status:         policyActive,
		ScoreWeights:   map[string]string{"cost": "0.25", "latency": "0.25", "queue": "0.25", "cache": "0.25"},
		ScoreBounds:    map[string]string{"cost": "0,1", "latency": "0,1", "queue": "0,1", "cache": "0,1"},
		StaticFallback: map[string]string{},
	}
}

// ---- scoring (R4) ----

var metricFactorOrder = []struct {
	name        string
	lowerBetter bool
}{
	{"cost", true},
	{"latency", true},
	{"queue", true},
	{"cache", false},
}

func metricValue(m LineMetrics, name string) (string, bool) {
	switch name {
	case "cost":
		return m.Cost, m.Cost != ""
	case "latency":
		return m.Latency, m.Latency != ""
	case "queue":
		return m.Queue, m.Queue != ""
	case "cache":
		return m.CacheHit, m.CacheHit != ""
	}
	return "", false
}

// scoreCandidate returns the normalized weighted score (0..1). reasons!=nil
// means every factor was 缺测 (all-missing → static fallback).
func scoreCandidate(policy domain.PolicyVersion, m LineMetrics) (float64, string, []string) {
	weightSum := 0.0
	scoreSum := 0.0
	seenFactor := false
	var missing []string
	cacheEst := ""
	for _, f := range metricFactorOrder {
		w, err := strconv.ParseFloat(policy.ScoreWeights[f.name], 64)
		if err != nil || w <= 0 {
			continue
		}
		raw, present := metricValue(m, f.name)
		if !present {
			missing = append(missing, f.name)
			continue
		}
		v, err := strconv.ParseFloat(raw, 64)
		if err != nil {
			missing = append(missing, f.name)
			continue
		}
		bounds, ok := policy.ScoreBounds[f.name]
		lo, hi, okb := parseBounds(bounds)
		if !ok || !okb || hi <= lo {
			missing = append(missing, f.name)
			continue
		}
		norm := (v - lo) / (hi - lo)
		if norm < 0 {
			norm = 0
		}
		if norm > 1 {
			norm = 1
		}
		if f.lowerBetter && !strings.EqualFold(f.name, "cache") {
			norm = 1 - norm
		}
		scoreSum += w * norm
		weightSum += w
		seenFactor = true
		if f.name == "cache" {
			cacheEst = strconv.FormatFloat(norm, 'f', 4, 64)
			if m.CacheMissSource != "" {
				cacheEst = "est:" + m.CacheMissSource
			}
		}
	}
	if !seenFactor {
		return 0, cacheEst, missing
	}
	return scoreSum / weightSum, cacheEst, nil
}

func parseBounds(s string) (lo, hi float64, ok bool) {
	parts := strings.Split(s, ",")
	if len(parts) != 2 {
		return 0, 0, false
	}
	l, e1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
	h, e2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
	return l, h, e1 == nil && e2 == nil
}

func staticFallback(policy domain.PolicyVersion, key string) float64 {
	if v, ok := policy.StaticFallback[key]; ok {
		f, err := strconv.ParseFloat(v, 64)
		if err == nil {
			return f
		}
	}
	return 0
}

// stableLess returns a stable ordering key for equal scores (R4 稳定分流).
func stableLess(in platform.RouterInput, c candidate) string {
	key := in.RequestID
	if key == "" {
		key = "stable"
	}
	return key + ":" + c.key()
}
