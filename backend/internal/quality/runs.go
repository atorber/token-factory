package quality

import (
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// baselineRunRequest is the create body for a test run: the scenario plus every
// mandatory test-record field required by R1 §3, and the write reason.
type baselineRunRequest struct {
	Scenario         string `json:"scenario"`
	ModelVersion     string `json:"modelVersion"`
	TokenizerVersion string `json:"tokenizerVersion"`
	EngineDigest     string `json:"engineDigest"`
	Machine          string `json:"machine"`
	CardCount        int    `json:"cardCount"`
	Precision        string `json:"precision"`
	Parallel         string `json:"parallel"`
	CacheConfig      string `json:"cacheConfig"`
	ContextDist      string `json:"contextDist"`
	IORatio          string `json:"ioRatio"`
	Concurrency      int    `json:"concurrency"`
	Warmup           string `json:"warmup"`
	ObservedWindow   string `json:"observedWindow"`
	Repetitions      int    `json:"repetitions"`
	ErrorRate        string `json:"errorRate"`
	QualityResult    string `json:"qualityResult"`
	LatencyP50       string `json:"latencyP50"`
	LatencyP95       string `json:"latencyP95"`
	LatencyP99       string `json:"latencyP99"`
	TargetHitRatio   string `json:"targetHitRatio"`
	MeasuredHitRatio string `json:"measuredHitRatio"`
	Reason           string `json:"reason"`
}

func (s *Service) handleCreateBaselineRun(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireAction(w, r, "baseline.publish")
	if !ok {
		return
	}
	recipeID := r.PathValue("id")
	var req baselineRunRequest
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTraceID(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTraceID(), false, nil)
		return
	}
	if strings.TrimSpace(req.Scenario) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "scenario 必填", newTraceID(), false, nil)
		return
	}
	run := domain.BaselineRun{
		RecipeVersionID:  recipeID,
		Scenario:         strings.TrimSpace(req.Scenario),
		ModelVersion:     strings.TrimSpace(req.ModelVersion),
		TokenizerVersion: strings.TrimSpace(req.TokenizerVersion),
		EngineDigest:     strings.TrimSpace(req.EngineDigest),
		Machine:          strings.TrimSpace(req.Machine),
		CardCount:        req.CardCount,
		Precision:        strings.TrimSpace(req.Precision),
		Parallel:         strings.TrimSpace(req.Parallel),
		CacheConfig:      strings.TrimSpace(req.CacheConfig),
		ContextDist:      strings.TrimSpace(req.ContextDist),
		IORatio:          strings.TrimSpace(req.IORatio),
		Concurrency:      req.Concurrency,
		Warmup:           strings.TrimSpace(req.Warmup),
		ObservedWindow:   strings.TrimSpace(req.ObservedWindow),
		Repetitions:      req.Repetitions,
		ErrorRate:        strings.TrimSpace(req.ErrorRate),
		QualityResult:    strings.TrimSpace(req.QualityResult),
		LatencyP50:       strings.TrimSpace(req.LatencyP50),
		LatencyP95:       strings.TrimSpace(req.LatencyP95),
		LatencyP99:       strings.TrimSpace(req.LatencyP99),
		TargetHitRatio:   strings.TrimSpace(req.TargetHitRatio),
		MeasuredHitRatio: strings.TrimSpace(req.MeasuredHitRatio),
		FeasiblePoints:   []domain.FeasiblePoint{},
	}
	if err := validateRunInput(run); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, err.Error(), newTraceID(), false, nil)
		return
	}
	idemKey, _, okk := writeCommitParameters(w, r, false)
	if !okk {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	traceID := traceFromRequest(r)
	res, err := s.runWrite(r.Context(), "quality:baseline-run:"+subject, idemKey, digest, func(st *domain.M1State, tx platform.Tx) (platform.Result, error) {
		if err := s.authz.Authorize(r.Context(), subject, "baseline.publish", factoryScope(), nil); err != nil {
			return denyResult(traceID), nil
		}
		now := s.now()
		// Resolve the referenced recipe version (old references stay resolvable).
		var recipe *domain.RecipeVersion
		for i := range st.RecipeVersions {
			if st.RecipeVersions[i].ID == recipeID {
				recipe = &st.RecipeVersions[i]
				break
			}
		}
		if recipe == nil {
			return notFoundResult(traceID, "配方不存在"), nil
		}
		if recipe.Status == "retired" {
			return invalidResult(traceID, "配方已停用"), nil
		}

		points, passed, failReason := s.runner.Run(r.Context(), run)
		if passed {
			for _, p := range points {
				if err := ValidateFeasiblePoint(p); err != nil {
					return invalidResult(traceID, "可行点违反 0≤hitTps≤inputTps"), nil
				}
			}
			if recipe.Topology == "mixed" && len(points) > 0 {
				if err := ValidateFeasibleSet(points); err != nil {
					return invalidResult(traceID, "可行点不可跨压测窗口拼接"), nil
				}
			}
		}
		run.Metadata = metadataOf(auth.RandomID("run"), 1, subject, now)
		if points == nil {
			points = []domain.FeasiblePoint{}
		}
		run.FeasiblePoints = points
		run.Status = "passed"
		if !passed {
			run.Status = "failed"
			if failReason != "" {
				run.QualityResult = failReason
			}
		}
		st.BaselineRuns = append(st.BaselineRuns, run)

		// Progress the recipe draft → testing on first run. Recipe content stays
		// append-only; only lifecycle status advances (revision bumps, no event).
		advanceRecipeStatus(st, recipe.ID, "testing", subject, now)

		// Ensure a testing baseline exists for (recipeVersionId, scenario) so the
		// publish step has a stable aggregate to certify.
		s.ensureBaseline(st, subject, now, recipe, run.Scenario)

		appendAudit(tx.Identity(), now, subject, "baseline.run", run.ID, req.Reason, traceID, nil, run)
		return platform.Result{Status: http.StatusAccepted, Body: marshalBody(map[string]any{"taskId": run.ID, "baselineRunId": run.ID})}, nil
	})
	s.writeResult(w, r, subject, "baseline.publish", res, err)
}

// advanceRecipeStatus moves a recipe draft→testing→certified (forward only),
// bumping its metadata revision. It never mutates recipe content and never emits
// an event (no recipe-status event exists in the M1 contract); certification is
// evidenced by the published baseline, keeping old references resolvable.
func advanceRecipeStatus(st *domain.M1State, recipeID, status, subject, now string) {
	for i := range st.RecipeVersions {
		r := &st.RecipeVersions[i]
		if r.ID != recipeID {
			continue
		}
		order := map[string]int{"draft": 0, "testing": 1, "certified": 2, "retired": 3}
		if order[status] <= order[r.Status] {
			return // never downgrade / no-op
		}
		r.Status = status
		r.Revision++
		r.UpdatedAt = now
		r.ActorID = subject
		return
	}
}

// ensureBaseline creates a testing Baseline for (recipeVersionId, scenario) if
// none exists yet, emitting no event until explicit publish. It returns the
// baseline id (existing or newly created).
func (s *Service) ensureBaseline(st *domain.M1State, subject, now string, recipe *domain.RecipeVersion, scenario string) string {
	for i := range st.Baselines {
		if st.Baselines[i].RecipeVersionID == recipe.ID && st.Baselines[i].Scenario == scenario {
			return st.Baselines[i].ID
		}
	}
	thresholds := map[string]string{}
	b := domain.Baseline{
		Metadata:        metadataOf(auth.RandomID("bsl"), 1, subject, now),
		RecipeVersionID: recipe.ID,
		ModelDigest:     recipe.ModelDigest,
		EngineDigest:    recipe.EngineDigest,
		Topology:        recipe.Topology,
		Scenario:        scenario,
		Evidence:        domain.BaselineEvidence{},
		Thresholds:      thresholds,
		Status:          "testing",
	}
	st.Baselines = append(st.Baselines, b)
	return b.ID
}

func (s *Service) handleGetBaselineRun(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "baseline.read"); !ok {
		return
	}
	s.getBaselineRunByID(w, r)
}

func (s *Service) getBaselineRunByID(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var found *domain.BaselineRun
	s.db.ReadM1(func(st domain.M1State) {
		for i := range st.BaselineRuns {
			if st.BaselineRuns[i].ID == id {
				found = &st.BaselineRuns[i]
				return
			}
		}
	})
	if found == nil {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "测试运行不存在", newTraceID(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, *found)
}
