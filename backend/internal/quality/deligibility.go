package quality

// D-track supply-version / eligibility HTTP surface (A-CONTRACTS §3 DIFF-3).
// A physical fault must first atomically disable eligibility or bump the supply
// version so an old ledger cannot keep selling; a stale version or a disabled
// eligibility fails the E write path (SUPPLY_VERSION_STALE / NOT_ELIGIBLE). This
// file exposes the three D-owned actions — disable (资格禁用), recheck (复检) and
// promote (供给版本提升) — over /api/v2/supply-eligibility/… and emits the frozen
// SupplyChanged event on every transition. Each supply keeps an append-only log:
// the latest entry is the current snapshot, history is never rewritten.

import (
	"errors"
	"net/http"
	"sort"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// D-track permission actions (documented in backend/acceptance/d/WIRING.md).
const (
	ActionEligibilityRead   = "eligibility.read"
	ActionEligibilityManage = "eligibility.manage"
)

// V2.1-specific error code used by the D-track surface (A-CONTRACTS §2.4).
const codeScopeDenied = "SCOPE_DENIED"

// RegisterEligibility mounts the D-track /api/v2/supply-eligibility surface.
// It implements platform.RegisterRoutes (see backend/acceptance/d/WIRING.md).
func (s *Service) RegisterEligibility(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v2/supply-eligibility", s.handleListEligibility)
	mux.HandleFunc("GET /api/v2/supply-eligibility/{supplyId}", s.handleGetEligibility)
	mux.HandleFunc("POST /api/v2/supply-eligibility/{supplyId}/disable", s.handleDisableEligibility)
	mux.HandleFunc("POST /api/v2/supply-eligibility/{supplyId}/recheck", s.handleRecheckEligibility)
	mux.HandleFunc("POST /api/v2/supply-eligibility/{supplyId}/promote", s.handlePromoteSupplyVersion)
}

func (s *Service) handleListEligibility(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireEligibilityScope(w, r, ActionEligibilityRead); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTraceID(), false, nil)
		return
	}
	supply := r.URL.Query().Get("supplyId")
	var all []SupplyEligibility
	s.eligibility.Snapshot(func(items []SupplyEligibility) {
		// Current snapshot per supply only (latest entry).
		latest := map[string]SupplyEligibility{}
		for _, e := range items {
			if supply != "" && e.SupplyID != supply {
				continue
			}
			if cur, ok := latest[e.SupplyID]; !ok || e.Revision > cur.Revision {
				latest[e.SupplyID] = e
			}
		}
		all = make([]SupplyEligibility, 0, len(latest))
		for _, e := range latest {
			all = append(all, e)
		}
	})
	sort.SliceStable(all, func(i, j int) bool { return all[i].SupplyID < all[j].SupplyID })
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(e SupplyEligibility) string { return e.UpdatedAt },
		func(e SupplyEligibility) string { return e.SupplyID })
	writeList(w, page, next)
}

func (s *Service) handleGetEligibility(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireEligibilityScope(w, r, ActionEligibilityRead); !ok {
		return
	}
	supplyID := r.PathValue("supplyId")
	cur, ok := s.currentEligibility(supplyID)
	if !ok {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "供给资格不存在", newTraceID(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, cur)
}

type eligibilityMutation struct {
	Reason      string                   `json:"reason,omitempty"`
	Healthy     bool                     `json:"healthy,omitempty"`     // recheck only
	Fingerprint QualificationFingerprint `json:"fingerprint,omitempty"` // disable upsert
}

// handleDisableEligibility disables (or first-registers-as-disabled) a supply.
// On an existing supply it requires If-Match; on a first write it upserts a
// disabled snapshot at version "1".
func (s *Service) handleDisableEligibility(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireEligibilityScope(w, r, ActionEligibilityManage)
	if !ok {
		return
	}
	var req eligibilityMutation
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTraceID(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTraceID(), false, nil)
		return
	}
	idemKey, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	supplyID := r.PathValue("supplyId")
	if strings.TrimSpace(supplyID) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "supplyId 必填", newTraceID(), false, nil)
		return
	}
	traceID := traceFromRequest(r)
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	wantRev, hasIfMatch := parseIfMatch(ifMatch)
	res, err := s.eligibility.Commit(r.Context(), platform.Operation{
		Scope: "d:eligibility:" + subject, Key: idemKey,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), req),
	}, func(items *[]SupplyEligibility, tx platform.Tx) (platform.Result, error) {
		cur, exists := latestIn(*items, supplyID)
		if exists {
			if !hasIfMatch {
				return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "修改既有供给资格需 If-Match", traceID, false, nil))}, nil
			}
			if cur.Revision != wantRev {
				return conflictBody(traceID, CodeRevisionConflict, "版本已变化", map[string]any{"revision": cur.Revision}), nil
			}
			next := cur.Ineligible(strings.TrimSpace(req.Reason))
			next.Revision = cur.Revision + 1
			next.UpdatedAt = s.now()
			*items = append(*items, next)
			emitSupplyChanged(tx, SupplyChangedEvent(supplyID, next, subject, traceID))
			return platform.Result{Status: http.StatusOK, Body: marshalBody(next)}, nil
		}
		next := SupplyEligibility{
			SupplyID:       supplyID,
			SupplyVersion:  "1",
			Fingerprint:    req.Fingerprint,
			Eligible:       false,
			DisabledReason: strings.TrimSpace(req.Reason),
			Revision:       1,
			UpdatedAt:      s.now(),
		}
		*items = append(*items, next)
		emitSupplyChanged(tx, SupplyChangedEvent(supplyID, next, subject, traceID))
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(next)}, nil
	})
	s.writeEligibilityResult(w, r, subject, ActionEligibilityManage, res, err)
}

// handleRecheckEligibility re-evaluates a disabled supply: healthy restores it
// (复检通过才恢复), still-unhealthy keeps it disabled at a fresh version.
func (s *Service) handleRecheckEligibility(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireEligibilityScope(w, r, ActionEligibilityManage)
	if !ok {
		return
	}
	var req eligibilityMutation
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTraceID(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTraceID(), false, nil)
		return
	}
	idemKey, _, ok := writeCommitParameters(w, r, true)
	if !ok {
		return
	}
	supplyID := r.PathValue("supplyId")
	traceID := traceFromRequest(r)
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	wantRev, _ := parseIfMatch(ifMatch)
	res, err := s.eligibility.Commit(r.Context(), platform.Operation{
		Scope: "d:eligibility:" + subject, Key: idemKey,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), req),
	}, func(items *[]SupplyEligibility, tx platform.Tx) (platform.Result, error) {
		cur, exists := latestIn(*items, supplyID)
		if !exists {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "供给资格不存在", traceID, false, nil))}, nil
		}
		if cur.Revision != wantRev {
			return conflictBody(traceID, CodeRevisionConflict, "版本已变化", map[string]any{"revision": cur.Revision}), nil
		}
		var next SupplyEligibility
		if req.Healthy {
			next = cur.Reeligible()
		} else {
			next = cur.Ineligible(strings.TrimSpace(req.Reason))
		}
		next.Revision = cur.Revision + 1
		next.UpdatedAt = s.now()
		*items = append(*items, next)
		emitSupplyChanged(tx, SupplyChangedEvent(supplyID, next, subject, traceID))
		return platform.Result{Status: http.StatusOK, Body: marshalBody(next)}, nil
	})
	s.writeEligibilityResult(w, r, subject, ActionEligibilityManage, res, err)
}

// handlePromoteSupplyVersion bumps the supply version without changing
// eligibility, invalidating every preview bound to the previous version.
func (s *Service) handlePromoteSupplyVersion(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireEligibilityScope(w, r, ActionEligibilityManage)
	if !ok {
		return
	}
	reason := strings.TrimSpace(r.URL.Query().Get("reason"))
	if reason == "" {
		reason = "promote"
	}
	idemKey, _, ok := writeCommitParameters(w, r, true)
	if !ok {
		return
	}
	supplyID := r.PathValue("supplyId")
	traceID := traceFromRequest(r)
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	wantRev, _ := parseIfMatch(ifMatch)
	res, err := s.eligibility.Commit(r.Context(), platform.Operation{
		Scope: "d:eligibility:" + subject, Key: idemKey,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), struct{}{}),
	}, func(items *[]SupplyEligibility, tx platform.Tx) (platform.Result, error) {
		cur, exists := latestIn(*items, supplyID)
		if !exists {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "供给资格不存在", traceID, false, nil))}, nil
		}
		if cur.Revision != wantRev {
			return conflictBody(traceID, CodeRevisionConflict, "版本已变化", map[string]any{"revision": cur.Revision}), nil
		}
		next := cur
		next.SupplyVersion = BumpSupplyVersion(cur.SupplyVersion)
		next.Revision = cur.Revision + 1
		next.UpdatedAt = s.now()
		*items = append(*items, next)
		emitSupplyChanged(tx, SupplyChangedEvent(supplyID, next, subject, traceID))
		return platform.Result{Status: http.StatusOK, Body: marshalBody(next)}, nil
	})
	s.writeEligibilityResult(w, r, subject, ActionEligibilityManage, res, err)
}

// latestIn returns the current (highest-revision) entry for a supply.
func latestIn(items []SupplyEligibility, supplyID string) (SupplyEligibility, bool) {
	var cur SupplyEligibility
	found := false
	for _, e := range items {
		if e.SupplyID != supplyID {
			continue
		}
		if !found || e.Revision > cur.Revision {
			cur = e
			found = true
		}
	}
	return cur, found
}

func (s *Service) currentEligibility(supplyID string) (SupplyEligibility, bool) {
	var cur SupplyEligibility
	var found bool
	s.eligibility.Snapshot(func(items []SupplyEligibility) { cur, found = latestIn(items, supplyID) })
	return cur, found
}

// CurrentEligibility returns the latest committed supply-eligibility snapshot
// for a supply. Integration wiring uses it to feed the planning write/read path
// (planning.WithSupplyQualifier): a disabled eligibility yields NOT_ELIGIBLE and a
// bumped SupplyVersion makes a prior preview SUPPLY_VERSION_STALE.
func (s *Service) CurrentEligibility(supplyID string) (SupplyEligibility, bool) {
	return s.currentEligibility(supplyID)
}

// emitSupplyChanged emits the frozen SupplyChanged event (aggregate = supplyId).
func emitSupplyChanged(tx platform.Tx, e platform.Event) { tx.Emit(e) }

// SupplyChangedEvent builds the frozen SupplyChanged event envelope. It uses the
// literal event type (frozen in v21/events.go) to keep quality free of a v21
// import in this file.
func SupplyChangedEvent(supplyID string, e SupplyEligibility, subject, traceID string) platform.Event {
	payload := map[string]any{
		"supplyId":      e.SupplyID,
		"supplyVersion": e.SupplyVersion,
		"eligible":      e.Eligible,
		"disabled":      !e.Eligible,
	}
	if e.DisabledReason != "" {
		payload["reason"] = e.DisabledReason
	}
	return platform.Event{
		EventID:       auth.RandomID("evt"),
		Type:          "SupplyChanged",
		SchemaVersion: platform.SchemaVersion,
		FactoryID:     domain.DefaultFactoryID,
		TenantID:      "",
		AggregateID:   supplyID,
		Revision:      e.Revision,
		OccurredAt:    e.UpdatedAt,
		TraceID:       traceID,
		Payload:       marshalBody(payload),
	}
}

func (s *Service) requireEligibilityScope(w http.ResponseWriter, r *http.Request, action string) (string, bool) {
	subject, ok := s.subjectFromRequest(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未登录或登录已过期", newTraceID(), false, nil)
		return "", false
	}
	if s.authz == nil {
		writeAPIError(w, http.StatusForbidden, codeScopeDenied, "未配置鉴权", newTraceID(), false, nil)
		return "", false
	}
	if err := s.authz.Authorize(r.Context(), subject, action, factoryScope(), nil); err != nil {
		writeAPIError(w, http.StatusForbidden, codeScopeDenied, "无目标域或动作权限", newTraceID(), false, nil)
		return "", false
	}
	return subject, true
}

func (s *Service) writeEligibilityResult(w http.ResponseWriter, r *http.Request, subject, action string, res platform.Result, err error) {
	if err != nil {
		if errors.Is(err, errIdempotencyConflict) {
			writeAPIError(w, http.StatusConflict, CodeIdempotencyConflict, "幂等键内容冲突", newTraceID(), false, nil)
		} else {
			writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTraceID(), true, nil)
		}
		return
	}
	if res.Status >= 200 && res.Status < 300 {
		if s.authz != nil && s.authz.Authorize(r.Context(), subject, action, factoryScope(), nil) != nil {
			writeAPIError(w, http.StatusForbidden, codeScopeDenied, "权限已变化，重放被拒绝", newTraceID(), false, nil)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(res.Status)
	_, _ = w.Write(res.Body)
	_, _ = w.Write([]byte("\n"))
}

func conflictBody(traceID, code, msg string, details map[string]any) platform.Result {
	return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(code, msg, traceID, false, details))}
}
