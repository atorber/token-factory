package production

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/capacity"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// PreheatProber is implemented by the mock runtime to report preheat outcome.
type PreheatProber interface{ PreheatHealthy(lineID string) bool }

type revisionReq struct {
	RevisionID string `json:"revisionId"`
	Reason     string `json:"reason"`
}

func (s *Service) handlePreheat(w http.ResponseWriter, r *http.Request) {
	lineID := r.PathValue("id")
	subject, ok := s.authorize(w, r, ActionLineDeploy, lineScope(lineID))
	if !ok {
		return
	}
	var req revisionReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.RevisionID == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "revisionId 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	traceID := traceFromRequest(r)
	now := s.now()
	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: "m1:line:" + subject + ":preheat:" + lineID, Key: idemKey, PayloadDigest: digest},
		func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
			if res, ok := reauthorizeTx(tx, subject, ActionLineDeploy, lineScope(lineID), traceID); !ok {
				return res, nil
			}
			line := findLine(m1, lineID)
			if line == nil {
				return notFound("产线不存在", traceID), nil
			}
			rev := findRevision(m1, lineID, req.RevisionID)
			if rev == nil {
				return notFound("修订不存在", traceID), nil
			}
			if line.Status != LineDeploying && line.Status != LineAllocated {
				return badArg("当前状态不允许预热", traceID), nil
			}
			rt, _ := s.rt.Inspect(context.Background(), lineID)
			applyRuntimeHealth(m1, rev, rt)
			if p, okk := s.rt.(PreheatProber); okk && !p.PreheatHealthy(lineID) {
				// Recover only this deployment's increment, keep any prior resources.
				rollbackIncrement(m1, line, rev, now, subject)
				bump(&line.Metadata, subject, now)
				bump(&rev.Metadata, subject, now)
				emitEvent(tx, "LinePreheatFailed", lineID, line.Revision, now, traceID, map[string]any{"revisionId": rev.ID, "reason": "预热失败"})
				appendAudit(tx.Identity(), "line.preheat", lineID, subject, req.Reason, traceID, now, map[string]any{"revisionId": rev.ID}, map[string]any{"status": line.Status, "outcome": "preheat_failed"})
				return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"taskId": taskFor("preheat"), "lineId": lineID, "revisionId": rev.ID, "status": "preheat_failed"})}, nil
			}
			line.Status = LineAccepting
			rev.Status = RevAccepting
			baseline := resolveBaseline(m1, *line, revisionGroups(m1, rev.ID))
			acceptance := domain.LineAcceptance{
				Metadata:        metadataOf(auth.RandomID("acc"), domain.DefaultFactoryID, subject, now),
				LineID:          lineID,
				LineRevisionID:  rev.ID,
				BaselineID:      baseline,
				FeasiblePoints:  nil,
				Status:          "pending",
			}
			if b := findBaseline(m1, baseline); b != nil {
				acceptance.FeasiblePoints = append([]domain.FeasiblePoint(nil), b.Evidence.FeasiblePoints...)
			}
			m1.LineAcceptances = append(m1.LineAcceptances, acceptance)
			bump(&rev.Metadata, subject, now)
			appendAudit(tx.Identity(), "line.preheat", lineID, subject, req.Reason, traceID, now, map[string]any{"revisionId": rev.ID}, map[string]any{"status": line.Status, "acceptanceId": acceptance.ID})
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"taskId": taskFor("preheat"), "lineId": lineID, "revisionId": rev.ID, "acceptanceId": acceptance.ID, "status": line.Status})}, nil
		})
	writeResult(w, res, err)
}

type commissionReq struct {
	RevisionID   string `json:"revisionId"`
	AcceptanceID string `json:"acceptanceId"`
}

func (s *Service) handleCommission(w http.ResponseWriter, r *http.Request) {
	lineID := r.PathValue("id")
	subject, ok := s.authorize(w, r, ActionLineDeploy, lineScope(lineID))
	if !ok {
		return
	}
	var req commissionReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.RevisionID == "" || req.AcceptanceID == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "revisionId、acceptanceId 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	traceID := traceFromRequest(r)
	now := s.now()
	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: "m1:line:" + subject + ":commission:" + lineID, Key: idemKey, PayloadDigest: digest},
		func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
			if res, ok := reauthorizeTx(tx, subject, ActionLineDeploy, lineScope(lineID), traceID); !ok {
				return res, nil
			}
			line := findLine(m1, lineID)
			if line == nil {
				return notFound("产线不存在", traceID), nil
			}
			rev := findRevision(m1, lineID, req.RevisionID)
			if rev == nil {
				return notFound("修订不存在", traceID), nil
			}
			acc := findAcceptance(m1, lineID, req.AcceptanceID)
			if acc == nil {
				return notFound("验收记录不存在", traceID), nil
			}
			if line.Status != LineAccepting && line.Status != LinePreheating {
				return badArg("当前状态不允许投产", traceID), nil
			}
			baseline := findBaseline(m1, acc.BaselineID)
			if baseline == nil {
				return badArg("基线不存在，禁止投产", traceID), nil
			}
			recipe := findRecipe(m1, line.RecipeVersionID)
			if recipe == nil {
				return badArg("配方不存在，禁止投产", traceID), nil
			}
			if err := baselineMatches(*baseline, *recipe, *line, revisionGroups(m1, rev.ID)); err != nil {
				return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "基线失效或不匹配，禁止投产", traceID, false, map[string]any{"baselineId": baseline.ID, "reason": err.Error()}))}, nil
			}
			rt, _ := s.rt.Inspect(context.Background(), lineID)
			applyRuntimeHealth(m1, rev, rt)
			acc.Status = "passed"
			line.Status = LineServing
			rev.Status = RevActive
			line.BaselineID = baseline.ID
			snap := capacity.ComputeSnapshot(capacity.ComputeInput{
				Line:     *line,
				Revision: *rev,
				Groups:   revisionGroups(m1, rev.ID),
				Insts:    revisionInstances(m1, rev.ID),
				Runtime:  rt,
				Baseline: *baseline,
				Scenario: baseline.Scenario,
				Start:    now,
			})
			m1.CapacitySnapshots = append(m1.CapacitySnapshots, snap)
			bump(&line.Metadata, subject, now)
			bump(&rev.Metadata, subject, now)
			emitEvent(tx, "LineCommissioned", lineID, line.Revision, now, traceID, map[string]any{"revisionId": rev.ID, "acceptanceId": acc.ID, "baselineId": baseline.ID})
			appendAudit(tx.Identity(), "line.commission", lineID, subject, "投产", traceID, now, map[string]any{"revisionId": rev.ID}, map[string]any{"status": line.Status, "baselineId": baseline.ID})
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"taskId": taskFor("commission"), "lineId": lineID, "status": line.Status, "baselineId": baseline.ID, "snapshot": snap})}, nil
		})
	writeResult(w, res, err)
}

func (s *Service) handleRollback(w http.ResponseWriter, r *http.Request) {
	lineID := r.PathValue("id")
	subject, ok := s.authorize(w, r, ActionLineDeploy, lineScope(lineID))
	if !ok {
		return
	}
	var req revisionReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.RevisionID == "" || strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "revisionId、reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	traceID := traceFromRequest(r)
	now := s.now()
	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: "m1:line:" + subject + ":rollback:" + lineID, Key: idemKey, PayloadDigest: digest},
		func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
			if res, ok := reauthorizeTx(tx, subject, ActionLineDeploy, lineScope(lineID), traceID); !ok {
				return res, nil
			}
			line := findLine(m1, lineID)
			if line == nil {
				return notFound("产线不存在", traceID), nil
			}
			rev := findRevision(m1, lineID, req.RevisionID)
			if rev == nil {
				return notFound("修订不存在", traceID), nil
			}
			prior := priorRevision(m1, lineID, req.RevisionID)
			if prior == nil {
				return badArg("无可用前一修订，无法回滚", traceID), nil
			}
			rev.Status = RevRetired
			prior.Status = RevActive
			line.RecipeVersionID = prior.RecipeVersionID
			line.BaselineID = prior.BaselineID
			line.Topology = prior.Topology
			if prior.Status == RevActive {
				line.Status = LineServing
			} else {
				line.Status = LineDeploying
			}
			if ep := revisionEndpoint(m1, rev.ID); ep != nil {
				ep.Status = HealthDegraded
			}
			taskID, _ := s.rt.Rollback(context.Background(), lineID, req.RevisionID)
			appendAudit(tx.Identity(), "line.rollback", lineID, subject, req.Reason, traceID, now, map[string]any{"revisionId": rev.ID}, map[string]any{"status": line.Status})
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"taskId": taskID, "lineId": lineID, "status": line.Status})}, nil
		})
	writeResult(w, res, err)
}

type reasonReq struct {
	Reason string `json:"reason"`
}

func (s *Service) handleDrain(w http.ResponseWriter, r *http.Request) {
	lineID := r.PathValue("id")
	subject, ok := s.authorize(w, r, ActionLineDeploy, lineScope(lineID))
	if !ok {
		return
	}
	var req reasonReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	traceID := traceFromRequest(r)
	now := s.now()
	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: "m1:line:" + subject + ":drain:" + lineID, Key: idemKey, PayloadDigest: digest},
		func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
			if res, ok := reauthorizeTx(tx, subject, ActionLineDeploy, lineScope(lineID), traceID); !ok {
				return res, nil
			}
			line := findLine(m1, lineID)
			if line == nil {
				return notFound("产线不存在", traceID), nil
			}
			if line.Status != LineServing {
				return badArg("仅在生产中可排空", traceID), nil
			}
			rev := activeRevision(m1, lineID)
			var revisionID string
			if rev != nil {
				revisionID = rev.ID
				for i := range m1.Instances {
					in := &m1.Instances[i]
					if in.LineID == lineID && in.Status == InstRunning {
						in.Status = InstDrained
						bump(&in.Metadata, subject, now)
					}
				}
				if ep := revisionEndpoint(m1, rev.ID); ep != nil {
					ep.Status = HealthDegraded
				}
			}
			line.Status = LineDraining
			taskID, _ := s.rt.Drain(context.Background(), lineID, "")
			bump(&line.Metadata, subject, now)
			emitEvent(tx, "LineDrained", lineID, line.Revision, now, traceID, map[string]any{"revisionId": revisionID})
			appendAudit(tx.Identity(), "line.drain", lineID, subject, req.Reason, traceID, now, map[string]any{"status": LineServing}, map[string]any{"status": LineDraining})
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"taskId": taskID, "lineId": lineID, "status": line.Status})}, nil
		})
	writeResult(w, res, err)
}

func (s *Service) handleRelease(w http.ResponseWriter, r *http.Request) {
	lineID := r.PathValue("id")
	subject, ok := s.authorize(w, r, ActionLineDeploy, lineScope(lineID))
	if !ok {
		return
	}
	var req reasonReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	traceID := traceFromRequest(r)
	now := s.now()
	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: "m1:line:" + subject + ":release:" + lineID, Key: idemKey, PayloadDigest: digest},
		func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
			if res, ok := reauthorizeTx(tx, subject, ActionLineDeploy, lineScope(lineID), traceID); !ok {
				return res, nil
			}
			line := findLine(m1, lineID)
			if line == nil {
				return notFound("产线不存在", traceID), nil
			}
			if line.Status != LineDraining && line.Status != LineServing && line.Status != LineOffline {
				return badArg("当前状态不允许释放", traceID), nil
			}
			rev := activeRevision(m1, lineID)
			var revisionID string
			if rev != nil {
				revisionID = rev.ID
			}
			receipt := auth.RandomID("rel")
			// Reclaim cards, resources and allocations for this line.
			groupIDs := map[string]bool{}
			for i := range m1.ResourceGroups {
				g := &m1.ResourceGroups[i]
				if g.LineID == lineID {
					g.Replicas = 0
					groupIDs[g.ID] = true
					bump(&g.Metadata, subject, now)
				}
			}
			for i := range m1.Instances {
				in := &m1.Instances[i]
				if groupIDs[in.ResourceGroupID] && in.Status != InstTerminated {
					in.Status = InstTerminated
					bump(&in.Metadata, subject, now)
				}
			}
			kept := m1.Allocations[:0]
			reclaimed := 0
			for _, a := range m1.Allocations {
				if groupIDs[a.ResourceGroupID] {
					reclaimed += a.Cards
					continue
				}
				kept = append(kept, a)
			}
			m1.Allocations = kept
			line.Status = LineOffline
			bump(&line.Metadata, subject, now)
			emitEvent(tx, "ResourceReleased", lineID, line.Revision, now, traceID, map[string]any{"revisionId": revisionID, "releaseReceipt": receipt})
			appendAudit(tx.Identity(), "line.release", lineID, subject, req.Reason, traceID, now, map[string]any{"status": line.Status}, map[string]any{"releaseReceipt": receipt, "reclaimedCards": reclaimed})
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"taskId": taskFor("release"), "lineId": lineID, "releaseReceipt": receipt, "reclaimedCards": reclaimed, "status": line.Status})}, nil
		})
	writeResult(w, res, err)
}

// ---- pure helpers ----

// applyRuntimeHealth propagates runtime group health to the instances of a
// revision (D unhealthy flows from Inspect into stored instances).
func applyRuntimeHealth(m1 *domain.M1State, rev *domain.LineRevision, rt domain.LineRuntimeState) {
	healthByRole := map[string]string{}
	for _, g := range rt.Groups {
		healthByRole[g.Role] = g.Health
	}
	for i := range m1.Instances {
		in := &m1.Instances[i]
		for _, g := range m1.ResourceGroups {
			if g.ID == in.ResourceGroupID && g.LineRevisionID == rev.ID {
				if h, ok := healthByRole[g.Role]; ok {
					in.Health = h
				}
				break
			}
		}
	}
	if ep := revisionEndpoint(m1, rev.ID); ep != nil {
		if !rt.Healthy {
			ep.Status = HealthDegraded
		} else {
			ep.Status = HealthHealthy
		}
	}
}

// rollbackIncrement recovers only this deployment's increment: it retires the
// revision and removes its groups, instances, allocations and endpoint, keeping
// any prior resources intact and restoring the prior line state (T04).
func rollbackIncrement(m1 *domain.M1State, line *domain.Line, rev *domain.LineRevision, now, actor string) {
	rev.Status = RevRetired
	toDrop := map[string]bool{}
	keptGroups := m1.ResourceGroups[:0]
	for _, g := range m1.ResourceGroups {
		if g.LineRevisionID == rev.ID {
			toDrop[g.ID] = true
			continue
		}
		keptGroups = append(keptGroups, g)
	}
	m1.ResourceGroups = keptGroups
	keptInst := m1.Instances[:0]
	for _, in := range m1.Instances {
		if toDrop[in.ResourceGroupID] {
			continue
		}
		keptInst = append(keptInst, in)
	}
	m1.Instances = keptInst
	keptAlloc := m1.Allocations[:0]
	for _, a := range m1.Allocations {
		if toDrop[a.ResourceGroupID] {
			continue
		}
		keptAlloc = append(keptAlloc, a)
	}
	m1.Allocations = keptAlloc
	keptEps := m1.LineEndpoints[:0]
	for _, e := range m1.LineEndpoints {
		if e.LineRevisionID == rev.ID {
			continue
		}
		keptEps = append(keptEps, e)
	}
	m1.LineEndpoints = keptEps
	prior := priorRevision(m1, line.ID, rev.ID)
	if prior != nil && prior.Status == RevActive {
		line.Status = LineServing
		line.BaselineID = prior.BaselineID
		line.RecipeVersionID = prior.RecipeVersionID
		line.Topology = prior.Topology
	} else {
		line.Status = LinePlanned
		line.BaselineID = ""
	}
	_ = now
	_ = actor
}

func priorRevision(m1 *domain.M1State, lineID, excludeID string) *domain.LineRevision {
	var best *domain.LineRevision
	for i := range m1.LineRevisions {
		r := &m1.LineRevisions[i]
		if r.LineID != lineID || r.ID == excludeID || r.Status == RevRetired {
			continue
		}
		if best == nil || r.CreatedAt > best.CreatedAt {
			best = r
		}
	}
	return best
}

// baselineMatches enforces that only a certified baseline matching the line's
// recipe (model/engine/topology/recipe version) and machine may go to production
// (T03: stale or mismatched baselines are rejected).
func baselineMatches(b domain.Baseline, recipe domain.RecipeVersion, line domain.Line, groups []domain.ResourceGroup) error {
	if b.Status != "certified" {
		return errors.New("基线未认证")
	}
	if b.Topology != line.Topology {
		return errors.New("拓扑不匹配")
	}
	if b.RecipeVersionID != line.RecipeVersionID {
		return errors.New("配方版本不匹配")
	}
	if b.ModelDigest != recipe.ModelDigest || b.EngineDigest != recipe.EngineDigest {
		return errors.New("模型或引擎摘要不匹配")
	}
	machine := ""
	for _, g := range groups {
		if g.Role == "full" || g.Role == "p" {
			machine = g.Machine
			break
		}
	}
	if machine != "" && b.Evidence.Machine != "" && machine != b.Evidence.Machine {
		return errors.New("机型不匹配")
	}
	return nil
}

// resolveBaseline picks the acceptance candidate: the most recent certified
// baseline of the same topology, preferring one that matches the line's recipe
// version. Commission then enforces the strict match (baselineMatches) and
// rejects stale/mismatched candidates (T03). Returns "" when no certified
// candidate exists (commission then rejects the empty reference).
func resolveBaseline(m1 *domain.M1State, line domain.Line, groups []domain.ResourceGroup) string {
	var best *domain.Baseline
	for i := range m1.Baselines {
		b := &m1.Baselines[i]
		if b.Status != "certified" || b.Topology != line.Topology {
			continue
		}
		if best == nil {
			best = b
			continue
		}
		curMatch := b.RecipeVersionID == line.RecipeVersionID
		bestMatch := best.RecipeVersionID == line.RecipeVersionID
		if curMatch && !bestMatch {
			best = b
			continue
		}
		if curMatch == bestMatch && b.CreatedAt > best.CreatedAt {
			best = b
		}
	}
	if best == nil {
		return ""
	}
	return best.ID
}