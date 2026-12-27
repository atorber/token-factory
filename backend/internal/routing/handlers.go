package routing

import (
	"context"
	"net/http"
	"sort"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ---- POST /api/v2/policies/publish ----

func (s *Service) handlePublishPolicy(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "routing.policy", factoryScope())
	if !ok {
		return
	}
	var req PolicyPublishRequest
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Version) == "" || len(req.ScoreWeights) == 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "version、scoreWeights 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	// In-transaction re-check happens inside PublishPolicy via the reader's
	// authorizeState; here we re-verify on the live identity copy.
	res, err := s.commiter.Commit(r.Context(), []platform.M3Command{{
		Operation: platform.Operation{Scope: "routing:policy", Key: idemKey, PayloadDigest: requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)},
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			if !authorizeState(*tx.Identity(), subject, "routing.policy", factoryScope()) {
				return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
			}
			now := s.nowStr()
			p := domain.PolicyVersion{
				Metadata:          metadataOf(auth.RandomID("pol"), 1, subject, now),
				Version:           req.Version,
				ScoreWeights:      req.ScoreWeights,
				ScoreBounds:       req.ScoreBounds,
				CacheAffinityTTL:  req.CacheAffinityTTL,
				MinResidence:      req.MinResidence,
				CircuitWindow:     req.CircuitWindow,
				HalfOpenProbe:     req.HalfOpenProbe,
				RecoveryThreshold: req.RecoveryThreshold,
				StaticFallback:    req.StaticFallback,
				Status:            policyActive,
			}
			p.Digest = policyDigest(p)
			var prev string
			for i := range m.PolicyVersions {
				if m.PolicyVersions[i].Status == policyActive {
					prev = m.PolicyVersions[i].Version
					m.PolicyVersions[i].Status = policySuperseded
					m.PolicyVersions[i].UpdatedAt = now
				}
			}
			m.PolicyVersions = append(m.PolicyVersions, p)
			appendAudit(tx.Identity(), now, subject, "routing.policy", p.ID, req.Reason, traceID, nil, p)
			tx.Emit(event(map[string]string{"version": p.Version, "digest": p.Digest}, "PolicyPublished", p.ID, now, traceID))
			if prev != "" {
				tx.Emit(event(map[string]string{"version": p.Version, "fromVersion": prev}, "PolicySnapshotSwitched", p.ID, now, traceID))
			}
			return platform.Result{Status: http.StatusCreated, Body: marshalBody(p)}, nil
		},
	}})
	s.writeResult(w, firstOrEmpty(res), err)
}

func firstOrEmpty(res []platform.Result) platform.Result {
	if len(res) == 0 {
		return platform.Result{}
	}
	return res[0]
}

// ---- GET /api/v2/policies ----

func (s *Service) handleListPolicies(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "routing.policy", factoryScope())
	if !ok {
		return
	}
	_ = subject
	version := r.URL.Query().Get("version")
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var all []domain.PolicyVersion
	s.db.ReadM3(func(st domain.M3State) {
		all = make([]domain.PolicyVersion, 0, len(st.PolicyVersions))
		for _, p := range st.PolicyVersions {
			if version != "" && p.Version != version {
				continue
			}
			all = append(all, p)
		}
	})
	sort.SliceStable(all, func(i, j int) bool { return all[i].CreatedAt < all[j].CreatedAt })
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(p domain.PolicyVersion) string { return p.CreatedAt },
		func(p domain.PolicyVersion) string { return p.ID })
	writeList(w, page, next)
}

// ---- POST /api/v2/routing/replay ----

type replayRequest struct {
	Samples []platform.RouterInput `json:"samples"`
}

type replaySampleResult struct {
	Input       platform.RouterInput `json:"input"`
	Decision    domain.RouteDecision `json:"decision"`
	Deliverable bool                 `json:"deliverable"`
}

type replayReport struct {
	Samples  []replaySampleResult `json:"samples"`
	Coverage map[string]int       `json:"coverage"`
}

// handleReplay resolves sanitized samples purely (no real inference, no charge,
// no capacity, no business events) and reports筛选依据/评分/差异/覆盖率.
func (s *Service) handleReplay(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "routing.replay", factoryScope())
	if !ok {
		return
	}
	_ = subject
	var req replayRequest
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	st := s.m3Snapshot()
	report := replayReport{Samples: []replaySampleResult{}, Coverage: map[string]int{}}
	for _, in := range req.Samples {
		dec, err := s.resolve(st, in, s.now())
		res := replaySampleResult{Input: in, Decision: dec, Deliverable: err == nil}
		if err == nil {
			report.Coverage[dec.ChosenGroup]++
		}
		report.Samples = append(report.Samples, res)
	}
	writeJSON(w, http.StatusOK, report)
}

// ---- GET /api/v2/requests/{id}/trace ----

func (s *Service) handleTrace(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "routing.trace", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")

	var req domain.Request
	var decision domain.RouteDecision
	var attempts []domain.Attempt
	var usages []domain.Usage
	s.db.ReadM3(func(st domain.M3State) {
		for _, q := range st.Requests {
			if q.RequestID == id {
				req = q
			}
		}
		for _, d := range st.RouteDecisions {
			if d.RequestID == id {
				decision = d
			}
		}
		for _, a := range st.Attempts {
			if a.RequestID == id {
				attempts = append(attempts, a)
			}
		}
		for _, u := range st.Usages {
			if u.RequestID == id {
				usages = append(usages, u)
			}
		}
	})
	if req.RequestID == "" {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "请求不存在", newTrace(), false, nil)
		return
	}

	showCost := s.subjectHolds(subject, "billing.read") || s.subjectHolds(subject, "usage.read")
	if !showCost {
		// 隐藏越权字段（成本/价格），尝试与用量仍在。
		req.Snapshot = domain.PriceSnapshot{Currency: req.Snapshot.Currency, Precision: req.Snapshot.Precision}
		for i := range attempts {
			attempts[i].Cost = ""
		}
	}

	view := map[string]any{
		"request":       req,
		"decision":      decision,
		"attempts":      attempts,
		"usages":        usages,
		"depthAttempts": true,
	}
	writeJSON(w, http.StatusOK, view)
}

// subjectHolds reports whether subject holds the action over the factory scope
// using the live identity snapshot (a lightweight capability peek).
func (s *Service) subjectHolds(subject, action string) bool {
	if s.authz == nil {
		return false
	}
	return s.authz.Authorize(context.Background(), subject, action, factoryScope(), nil) == nil
}
