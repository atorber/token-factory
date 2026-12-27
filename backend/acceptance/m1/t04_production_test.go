//go:build m1

package m1

// TestT04 — 混合线预热失败回收增量并恢复；分离线仅 D 扩容保留 P；联合验收后更新供给.

import (
	"net/http"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/production"
	"token-factory/internal/quality"
)

func createLine(t *testing.T, e *m1env, opsToken string, body map[string]any) (lineID, revID string) {
	t.Helper()
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/lines", opsToken, body, "Idempotency-Key: line-"+body["name"].(string))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create line: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		LineID string `json:"lineId"`
	}
	decode(t, rec, &out)
	rec = getReq(t, e.h, "/api/v2/lines/"+out.LineID, opsToken)
	if rec.Code != http.StatusOK {
		t.Fatalf("get line: %d %s", rec.Code, rec.Body.String())
	}
	var detail struct {
		CurrentRevision *domain.LineRevision   `json:"currentRevision"`
		Groups          []domain.ResourceGroup `json:"groups"`
	}
	decode(t, rec, &detail)
	if detail.CurrentRevision == nil {
		t.Fatalf("no current revision: %s", rec.Body.String())
	}
	_ = detail.Groups
	return out.LineID, detail.CurrentRevision.ID
}

// publishMixedBaseline wires a mixed recipe + certified baseline for a scenario.
func publishMixedBaseline(t *testing.T, e *m1env, engineer, qaToken, model, engine, precision, scenario, machine string) (recipeID, baselineID string) {
	t.Helper()
	full := []domain.GroupSpec{{Role: "full", Machine: machine, CardsPerReplica: 8, Replicas: 1, Precision: precision}}
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/recipes", engineer, recipeBody(model, engine, precision, "mixed", full), "Idempotency-Key: rcp-"+model+scenario)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recipe: %d %s", rec.Code, rec.Body.String())
	}
	var r domain.RecipeVersion
	decode(t, rec, &r)
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/recipes/"+r.ID+"/baseline-runs", qaToken, baselineRunBody(scenario, machine, precision, engine), "Idempotency-Key: run-"+model+scenario)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("baseline run: %d %s", rec.Code, rec.Body.String())
	}
	b := listBaselines(t, e, qaToken, r.ID)[0]
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/baselines/"+b.ID+"/publish", qaToken,
		map[string]any{
			"evidence": domain.BaselineEvidence{
				Machine: machine, EngineDigest: engine, ModelDigest: model, Topology: "mixed",
				FeasiblePoints: []domain.FeasiblePoint{mixedPoint()},
			},
			"thresholds": map[string]string{},
			"reason":     "认证",
		},
		"Idempotency-Key: pub-"+model+scenario, "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("publish baseline: %d %s", rec.Code, rec.Body.String())
	}
	return r.ID, b.ID
}

// TestT04MixedPreheatRollback: a mixed line whose preheat fails must recover only
// this deployment's increment (rev retired, groups/instances/allocations removed)
// and restore the prior (here: planned) state.
func TestT04MixedPreheatRollback(t *testing.T) {
	e := newM1Env(t, computeTestConfig(), func(e *m1env) {
		e.run.Set("mixed", quality.ScenarioSpec{Points: []domain.FeasiblePoint{mixedPoint()}, Passed: true})
	})
	engineer := e.token(t, engineerID, domain.RoleEnterpriseAdmin)
	qa := e.token(t, qaID, domain.RoleEnterpriseAdmin)
	ops := e.token(t, opsID, domain.RoleEnterpriseAdmin)

	recipeID, _ := publishMixedBaseline(t, e, engineer, qa, "mdl-m", "eng-m", "fp16", "mixed", "A100")

	lineID, revID := createLine(t, e, ops, map[string]any{
		"name":            "混合线",
		"modelId":         "mdl-m",
		"recipeVersionId": recipeID,
		"topology":        "mixed",
		"groups":          []map[string]any{{"role": "full", "machine": "A100", "cardsPerReplica": 8, "replicas": 1, "precision": "fp16"}},
		"reason":          "投产",
	})

	// Inject preheat failure for this line, then preheat.
	e.rt.SetBehavior(lineID, production.LineBehavior{PreheatFail: true})
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/lines/"+lineID+"/preheat", ops,
		map[string]any{"revisionId": revID, "reason": "预热"},
		"Idempotency-Key: preheat-m")
	if rec.Code != http.StatusOK {
		t.Fatalf("preheat: %d %s", rec.Code, rec.Body.String())
	}
	var ph struct {
		Status string `json:"status"`
	}
	decode(t, rec, &ph)
	if ph.Status != "preheat_failed" {
		t.Fatalf("preheat status = %q, want preheat_failed", ph.Status)
	}

	// Recovered: this revision retired, its groups/instances/allocations removed.
	m := e.readM1Snap()
	var line *domain.Line
	var rev *domain.LineRevision
	for i := range m.Lines {
		if m.Lines[i].ID == lineID {
			line = &m.Lines[i]
		}
	}
	for i := range m.LineRevisions {
		if m.LineRevisions[i].ID == revID {
			rev = &m.LineRevisions[i]
		}
	}
	if line == nil || line.Status != "planned" {
		t.Fatalf("line status = %+v, want planned", line)
	}
	if rev == nil || rev.Status != "retired" {
		t.Fatalf("rev status = %+v, want retired", rev)
	}
	for _, g := range m.ResourceGroups {
		if g.LineRevisionID == revID {
			t.Fatalf("group not reclaimed: %+v", g)
		}
	}
	for _, in := range m.Instances {
		if in.LineID == lineID {
			t.Fatalf("instance not reclaimed: %+v", in)
		}
	}
	for _, a := range m.Allocations {
		if a.ResourceGroupID != "" {
			t.Fatalf("unexpected allocation: %+v", a)
		}
	}
	if evs := e.pendingEvents(t, "LinePreheatFailed"); len(evs) == 0 {
		t.Fatal("LinePreheatFailed event not emitted")
	}
}

// TestT04SplitScaleAndCommission: a split line commissions (supply snapshot
// updated) and a D-only scale-up leaves the P group untouched.
func TestT04SplitScaleAndCommission(t *testing.T) {
	e := newM1Env(t, computeTestConfig(), func(e *m1env) {
		e.run.Set("split", quality.ScenarioSpec{Points: []domain.FeasiblePoint{mixedPoint()}, Passed: true})
	})
	engineer := e.token(t, engineerID, domain.RoleEnterpriseAdmin)
	qa := e.token(t, qaID, domain.RoleEnterpriseAdmin)
	ops := e.token(t, opsID, domain.RoleEnterpriseAdmin)

	// Split recipe with p + d groups.
	specs := []domain.GroupSpec{
		{Role: "p", Machine: "A100", CardsPerReplica: 8, Replicas: 1, Precision: "fp16"},
		{Role: "d", Machine: "A100", CardsPerReplica: 8, Replicas: 1, Precision: "fp16"},
	}
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/recipes", engineer,
		recipeBody("mdl-s", "eng-s", "fp16", "split", specs), "Idempotency-Key: rcp-split")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create split recipe: %d %s", rec.Code, rec.Body.String())
	}
	var recipe domain.RecipeVersion
	decode(t, rec, &recipe)
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/recipes/"+recipe.ID+"/baseline-runs", qa, baselineRunBody("split", "A100", "fp16", "eng-s"), "Idempotency-Key: run-split")
	if rec.Code != http.StatusAccepted {
		t.Fatalf("split baseline run: %d %s", rec.Code, rec.Body.String())
	}
	bl := listBaselines(t, e, qa, recipe.ID)[0]
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/baselines/"+bl.ID+"/publish", qa,
		map[string]any{
			"evidence": domain.BaselineEvidence{
				Machine: "A100", EngineDigest: "eng-s", ModelDigest: "mdl-s", Topology: "split",
				JointPoints: []domain.JointPoint{{InputTps: 1000, OutputTps: 200, KVThroughputTps: 400}},
			},
			"thresholds": map[string]string{},
			"reason":     "认证",
		},
		"Idempotency-Key: pub-split", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("publish split baseline: %d %s", rec.Code, rec.Body.String())
	}

	lineID, revID := createLine(t, e, ops, map[string]any{
		"name":            "分离线",
		"modelId":         "mdl-s",
		"recipeVersionId": recipe.ID,
		"topology":        "split",
		"groups": []map[string]any{
			{"role": "p", "machine": "A100", "cardsPerReplica": 8, "replicas": 1, "precision": "fp16"},
			{"role": "d", "machine": "A100", "cardsPerReplica": 8, "replicas": 1, "precision": "fp16"},
		},
		"reason": "投产",
	})

	// Preheat (healthy) → accepting; capture acceptance id.
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/lines/"+lineID+"/preheat", ops,
		map[string]any{"revisionId": revID, "reason": "预热"},
		"Idempotency-Key: preheat-s")
	if rec.Code != http.StatusOK {
		t.Fatalf("preheat split: %d %s", rec.Code, rec.Body.String())
	}
	var ph struct {
		AcceptanceID string `json:"acceptanceId"`
		Status       string `json:"status"`
	}
	decode(t, rec, &ph)
	if ph.Status != "accepting" || ph.AcceptanceID == "" {
		t.Fatalf("preheat response = %s", rec.Body.String())
	}

	// Commission → serving + capacity snapshot (联合验收后更新供给).
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/lines/"+lineID+"/commission", ops,
		map[string]any{"revisionId": revID, "acceptanceId": ph.AcceptanceID},
		"Idempotency-Key: commission-s")
	if rec.Code != http.StatusOK {
		t.Fatalf("commission: %d %s", rec.Code, rec.Body.String())
	}
	var com struct {
		Status   string                  `json:"status"`
		Snapshot domain.CapacitySnapshot `json:"snapshot"`
	}
	decode(t, rec, &com)
	if com.Status != "serving" || com.Snapshot.SellableOutputTps != 200 {
		t.Fatalf("commission = %s", rec.Body.String())
	}

	// D-only scale (d group 1→3); the P group must be unchanged.
	rec = getReq(t, e.h, "/api/v2/lines/"+lineID, ops)
	var detail struct {
		Groups []domain.ResourceGroup `json:"groups"`
	}
	decode(t, rec, &detail)
	var pID, dID string
	for _, g := range detail.Groups {
		if g.Role == "p" {
			pID = g.ID
		}
		if g.Role == "d" {
			dID = g.ID
		}
	}
	if pID == "" || dID == "" {
		t.Fatalf("groups missing: %s", rec.Body.String())
	}
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/lines/"+lineID+"/scale", ops,
		map[string]any{"groupIds": []string{dID}, "targetReplicas": 3, "reason": "D 扩容"},
		"Idempotency-Key: scale-d")
	if rec.Code != http.StatusOK {
		t.Fatalf("scale d: %d %s", rec.Code, rec.Body.String())
	}
	rec = getReq(t, e.h, "/api/v2/lines/"+lineID, ops)
	decode(t, rec, &detail)
	repl := map[string]int{}
	for _, g := range detail.Groups {
		repl[g.Role] = g.Replicas
	}
	if repl["d"] != 3 || repl["p"] != 1 {
		t.Fatalf("replicas after D-only scale = %+v, want p=1 d=3", repl)
	}

	// Capacity endpoint serves the snapshot (供给已更新).
	rec = getReq(t, e.h, "/api/v2/capacity/lines/"+lineID, ops)
	if rec.Code != http.StatusOK {
		t.Fatalf("capacity: %d %s", rec.Code, rec.Body.String())
	}
	var cap struct {
		Items []domain.CapacitySnapshot `json:"items"`
	}
	decode(t, rec, &cap)
	if len(cap.Items) == 0 {
		t.Fatalf("no capacity snapshot after commission")
	}
}
