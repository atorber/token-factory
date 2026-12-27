package quality

import (
	"net/http"
	"strings"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// publishRequest is the certification body: the immutable evidence block plus
// quality thresholds, and the write reason.
type publishRequest struct {
	Evidence   domain.BaselineEvidence `json:"evidence"`
	Thresholds map[string]string       `json:"thresholds"`
	Reason     string                  `json:"reason"`
}

// retireRequest is the decommission body: only the reason is required.
type retireRequest struct {
	Reason string `json:"reason"`
}

func (s *Service) handlePublishBaseline(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireAction(w, r, "baseline.publish")
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req publishRequest
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTraceID(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTraceID(), false, nil)
		return
	}
	if msg := validateThresholdKeys(req.Thresholds); msg != "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, msg, newTraceID(), false, nil)
		return
	}
	idemKey, ifMatch, okk := writeCommitParameters(w, r, true)
	if !okk {
		return
	}
	wantRev, _ := parseIfMatch(ifMatch)
	digest := requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), req)
	traceID := traceFromRequest(r)
	res, err := s.runWrite(r.Context(), "quality:baseline:"+subject+":publish:"+id, idemKey, digest, func(st *domain.M1State, tx platform.Tx) (platform.Result, error) {
		if err := s.authz.Authorize(r.Context(), subject, "baseline.publish", factoryScope(), nil); err != nil {
			return denyResult(traceID), nil
		}
		now := s.now()
		idx := -1
		for i := range st.Baselines {
			if st.Baselines[i].ID == id {
				idx = i
				break
			}
		}
		if idx < 0 {
			return notFoundResult(traceID, "基线不存在"), nil
		}
		b := &st.Baselines[idx]
		if b.Revision != wantRev {
			return conflictResult(traceID, CodeRevisionConflict, "版本已变化", map[string]any{"revision": b.Revision}), nil
		}
		if b.Status == "certified" {
			return conflictResult(traceID, CodeDuplicate, "已发布，证据不可变", nil), nil
		}
		if b.Status == "retired" {
			return conflictResult(traceID, CodeDuplicate, "基线已停用", nil), nil
		}
		if req.Evidence.Topology != "" && req.Evidence.Topology != b.Topology {
			return invalidResult(traceID, "evidence.topology 与基线不符"), nil
		}
		if err := validateEvidence(req.Evidence); err != nil {
			return invalidResult(traceID, err.Error()), nil
		}
		newPrecision, _ := recipePrecision(st.RecipeVersions, b.RecipeVersionID)

		before := *b
		b.Evidence = req.Evidence
		thresholds := req.Thresholds
		if thresholds == nil {
			thresholds = map[string]string{}
		}
		b.Thresholds = thresholds
		b.Status = "certified"
		b.Revision++
		b.UpdatedAt = now
		b.ActorID = subject

		// Certify the recipe this baseline was produced for (forward only).
		advanceRecipeStatus(st, b.RecipeVersionID, "certified", subject, now)

		// T03: a same-model precision / machine / engine / topology switch means
		// the other certified baselines can no longer be commissioned directly.
		for i := range st.Baselines {
			other := &st.Baselines[i]
			if i == idx || other.Status != "certified" || other.ModelDigest != b.ModelDigest {
				continue
			}
			otherPrecision, _ := recipePrecision(st.RecipeVersions, other.RecipeVersionID)
			if invalidationDimensionChanged(*other, otherPrecision, req.Evidence, newPrecision) {
				before := *other
				other.Status = "retired"
				other.RetireReason = retireReasonParts(
					other.Evidence.Machine != req.Evidence.Machine,
					other.EngineDigest != req.Evidence.EngineDigest || other.Evidence.EngineDigest != req.Evidence.EngineDigest,
					other.Topology != req.Evidence.Topology,
					otherPrecision != newPrecision,
				)
				other.Revision++
				other.UpdatedAt = now
				other.ActorID = subject
				appendAudit(tx.Identity(), now, subject, "baseline.retire", other.ID, other.RetireReason, traceID, before, *other)
				tx.Emit(s.event(platform.Event{
					Type:    "BaselineRetired",
					Payload: marshalBody(map[string]any{"retireReason": other.RetireReason}),
				}, other.ID, baselineRetireEventRevision(before.Status), now, traceID))
			}
		}

		appendAudit(tx.Identity(), now, subject, "baseline.publish", b.ID, req.Reason, traceID, before, *b)
		tx.Emit(s.event(platform.Event{
			Type:    "BaselinePublished",
			Payload: marshalBody(map[string]any{"scenario": b.Scenario, "recipeVersionId": b.RecipeVersionID}),
		}, b.ID, baselineEventRevision(before.Status, "publish"), now, traceID))
		return platform.Result{Status: http.StatusOK, Body: marshalBody(*b)}, nil
	})
	s.writeResult(w, r, subject, "baseline.publish", res, err)
}

func (s *Service) handleRetireBaseline(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireAction(w, r, "baseline.publish")
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req retireRequest
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTraceID(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTraceID(), false, nil)
		return
	}
	idemKey, ifMatch, okk := writeCommitParameters(w, r, true)
	if !okk {
		return
	}
	wantRev, _ := parseIfMatch(ifMatch)
	digest := requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), req)
	traceID := traceFromRequest(r)
	res, err := s.runWrite(r.Context(), "quality:baseline:"+subject+":retire:"+id, idemKey, digest, func(st *domain.M1State, tx platform.Tx) (platform.Result, error) {
		if err := s.authz.Authorize(r.Context(), subject, "baseline.publish", factoryScope(), nil); err != nil {
			return denyResult(traceID), nil
		}
		now := s.now()
		idx := -1
		for i := range st.Baselines {
			if st.Baselines[i].ID == id {
				idx = i
				break
			}
		}
		if idx < 0 {
			return notFoundResult(traceID, "基线不存在"), nil
		}
		b := &st.Baselines[idx]
		if b.Revision != wantRev {
			return conflictResult(traceID, CodeRevisionConflict, "版本已变化", map[string]any{"revision": b.Revision}), nil
		}
		if b.Status == "retired" {
			return conflictResult(traceID, CodeDuplicate, "基线已停用", nil), nil
		}
		before := *b
		b.Status = "retired"
		b.RetireReason = strings.TrimSpace(req.Reason)
		b.Revision++
		b.UpdatedAt = now
		b.ActorID = subject
		appendAudit(tx.Identity(), now, subject, "baseline.retire", b.ID, req.Reason, traceID, before, *b)
		tx.Emit(s.event(platform.Event{
			Type:    "BaselineRetired",
			Payload: marshalBody(map[string]any{"retireReason": b.RetireReason}),
		}, b.ID, baselineRetireEventRevision(before.Status), now, traceID))
		return platform.Result{Status: http.StatusOK, Body: marshalBody(*b)}, nil
	})
	s.writeResult(w, r, subject, "baseline.publish", res, err)
}

func (s *Service) handleListBaselines(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "baseline.read"); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTraceID(), false, nil)
		return
	}
	scenarioFilter := r.URL.Query().Get("scenario")
	statusFilter := r.URL.Query().Get("status")
	recipeFilter := r.URL.Query().Get("recipeVersionId")
	var items []domain.Baseline
	s.db.ReadM1(func(st domain.M1State) {
		items = make([]domain.Baseline, 0, len(st.Baselines))
		for _, b := range st.Baselines {
			if scenarioFilter != "" && b.Scenario != scenarioFilter {
				continue
			}
			if statusFilter != "" && b.Status != statusFilter {
				continue
			}
			if recipeFilter != "" && b.RecipeVersionID != recipeFilter {
				continue
			}
			items = append(items, b)
		}
	})
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(b domain.Baseline) string { return b.CreatedAt },
		func(b domain.Baseline) string { return b.ID })
	writeList(w, page, next)
}

// The baseline aggregate emits no event at creation (testing), so its event
// stream starts at revision 1 with the first lifecycle event. Metadata.Revision
// remains the optimistic-concurrency counter (created=1, publish=2, retire=3);
// the two counters are distinct by design and the event stream stays contiguous.
func baselineEventRevision(prevStatus, eventType string) uint64 {
	switch eventType {
	case "publish":
		return 1
	case "retire":
		return baselineRetireEventRevision(prevStatus)
	}
	return 1
}

func baselineRetireEventRevision(prevStatus string) uint64 {
	if prevStatus == "certified" {
		return 2 // BaselinePublished already emitted at revision 1
	}
	return 1
}
