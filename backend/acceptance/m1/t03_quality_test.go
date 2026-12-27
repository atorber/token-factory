//go:build m1

package m1

// TestT03 — 同模型换精度/机型/引擎：旧基线不可直接投产、新报告含
// inputTps/hitTps/outputTps 与目标/实测命中率 (M1-CONTRACTS §6).

import (
	"net/http"
	"strings"
	"testing"

	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/quality"
)

func baselineRunBody(scenario, machine, precision, engine string) map[string]any {
	return map[string]any{
		"scenario":         scenario,
		"modelVersion":     "model-v1",
		"tokenizerVersion": "tok-v1",
		"engineDigest":     engine,
		"machine":          machine,
		"cardCount":        8,
		"precision":        precision,
		"parallel":         "tp=2",
		"cacheConfig":      "prefix=4k",
		"contextDist":      "2k:60%",
		"ioRatio":          "5:1",
		"concurrency":      64,
		"warmup":           "300s",
		"observedWindow":   "2026-01-01T00:00:00Z/2026-01-01T01:00:00Z",
		"repetitions":      3,
		"errorRate":        "0.0001",
		"qualityResult":    "pass",
		"latencyP50":       "12ms",
		"latencyP95":       "20ms",
		"latencyP99":       "30ms",
		"targetHitRatio":   "0.70",
		"measuredHitRatio": "0.70",
		"reason":           "QA 基线压测",
	}
}

func recipeBody(modelDigest, engine, precision, topology string, specs []domain.GroupSpec) map[string]any {
	return map[string]any{
		"modelDigest":   modelDigest,
		"engineDigest":  engine,
		"imageRef":      "img-" + modelDigest,
		"tokenizerRef":  "tok-" + modelDigest,
		"topology":      topology,
		"precision":     precision,
		"parallelism":   "tp=2",
		"cacheConfig":   "prefix=4k",
		"contextConfig": "8k",
		"groupSpecs":    specs,
		"reason":        "新建配方",
	}
}

func mixedPoint() domain.FeasiblePoint {
	return domain.FeasiblePoint{InputTps: 1000, HitTps: 700, OutputTps: 200, WindowStart: "2026-01-01T00:00:00Z", WindowEnd: "2026-01-01T01:00:00Z"}
}

func TestT03(t *testing.T) {
	e := newM1Env(t, computeTestConfig(), func(e *m1env) {
		e.run.Set("s1", quality.ScenarioSpec{Points: []domain.FeasiblePoint{mixedPoint()}, Passed: true})
	})
	engineer := e.token(t, engineerID, domain.RoleEnterpriseAdmin)
	qa := e.token(t, qaID, domain.RoleEnterpriseAdmin)
	full := []domain.GroupSpec{{Role: "full", Machine: "A100", CardsPerReplica: 8, Replicas: 1, Precision: "fp16"}}

	// 配方 A：mixed / A100 / e1 / fp16。
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/recipes", engineer, recipeBody("mdl-1", "eng-1", "fp16", "mixed", full), "Idempotency-Key: t03-r1")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recipe A: %d %s", rec.Code, rec.Body.String())
	}
	var recipeA domain.RecipeVersion
	decode(t, rec, &recipeA)

	// 基线压测 A → 报告含 inputTps/hitTps/outputTps 与目标/实测命中率。
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/recipes/"+recipeA.ID+"/baseline-runs", qa, baselineRunBody("s1", "A100", "fp16", "eng-1"), "Idempotency-Key: t03-run1")
	if rec.Code != http.StatusAccepted {
		t.Fatalf("baseline run A: %d %s", rec.Code, rec.Body.String())
	}
	var runRes struct {
		BaselineRunID string `json:"baselineRunId"`
	}
	decode(t, rec, &runRes)
	rec = getReq(t, e.h, "/api/v2/baseline-runs/"+runRes.BaselineRunID, qa)
	if rec.Code != http.StatusOK {
		t.Fatalf("get run A: %d %s", rec.Code, rec.Body.String())
	}
	var runA domain.BaselineRun
	decode(t, rec, &runA)
	if len(runA.FeasiblePoints) == 0 {
		t.Fatalf("run A has no feasible points: %s", rec.Body.String())
	}
	p := runA.FeasiblePoints[0]
	if p.InputTps != 1000 || p.HitTps != 700 || p.OutputTps != 200 {
		t.Fatalf("feasible point = %+v, want inputTps=1000 hitTps=700 outputTps=200", p)
	}
	if runA.TargetHitRatio == "" || runA.MeasuredHitRatio == "" {
		t.Fatalf("target/measured hit ratio missing: %s", rec.Body.String())
	}

	// 认证基线 A。
	baselineA := listBaselines(t, e, qa, recipeA.ID)[0]
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/baselines/"+baselineA.ID+"/publish", qa,
		map[string]any{
			"evidence": domain.BaselineEvidence{
				Machine: "A100", EngineDigest: "eng-1", ModelDigest: "mdl-1", Topology: "mixed",
				FeasiblePoints: []domain.FeasiblePoint{mixedPoint()},
			},
			"thresholds": map[string]string{"latencyP99": "40ms"},
			"reason":     "认证",
		},
		"Idempotency-Key: t03-pub1", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("publish baseline A: %d %s", rec.Code, rec.Body.String())
	}
	var certified domain.Baseline
	decode(t, rec, &certified)
	if certified.Status != "certified" {
		t.Fatalf("baseline A status = %q, want certified", certified.Status)
	}

	// 配方 B：同模型（mdl-1）换精度 fp16→int8。
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/recipes", engineer,
		recipeBody("mdl-1", "eng-1", "int8", "mixed", full), "Idempotency-Key: t03-r2")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recipe B: %d %s", rec.Code, rec.Body.String())
	}
	var recipeB domain.RecipeVersion
	decode(t, rec, &recipeB)
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/recipes/"+recipeB.ID+"/baseline-runs", qa, baselineRunBody("s1", "A100", "int8", "eng-1"), "Idempotency-Key: t03-run2")
	if rec.Code != http.StatusAccepted {
		t.Fatalf("baseline run B: %d %s", rec.Code, rec.Body.String())
	}
	decode(t, rec, &runRes)
	baselineB := listBaselines(t, e, qa, recipeB.ID)[0]
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/baselines/"+baselineB.ID+"/publish", qa,
		map[string]any{
			"evidence": domain.BaselineEvidence{
				Machine: "A100", EngineDigest: "eng-1", ModelDigest: "mdl-1", Topology: "mixed",
				FeasiblePoints: []domain.FeasiblePoint{mixedPoint()},
			},
			"thresholds": map[string]string{"latencyP99": "40ms"},
			"reason":     "换精度认证",
		},
		"Idempotency-Key: t03-pub2", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("publish baseline B: %d %s", rec.Code, rec.Body.String())
	}

	// 旧基线 A 已停用（retireReason）→ 不可直接投产。
	bs := listBaselines(t, e, qa, recipeA.ID)
	if len(bs) != 1 || bs[0].Status != "retired" || bs[0].RetireReason == "" {
		t.Fatalf("old baseline A should be retired with reason, got %+v", bs)
	}
	if !strings.Contains(bs[0].RetireReason, "precision") {
		t.Fatalf("retireReason = %q, want mention precision", bs[0].RetireReason)
	}
}

// TestT03BaselineUsable pins the pure "旧基线不可直接投产" checker across
// precision / machine / engine switches (quality.CheckBaselineUsable).
func TestT03BaselineUsable(t *testing.T) {
	st := domain.M1State{
		RecipeVersions: []domain.RecipeVersion{{
			Metadata: seedMeta("r1"), ModelDigest: "mdl-1", EngineDigest: "eng-1", Topology: "mixed", Precision: "fp16",
		}},
		Baselines: []domain.Baseline{{
			Metadata: seedMeta("b1"), RecipeVersionID: "r1", ModelDigest: "mdl-1", EngineDigest: "eng-1", Topology: "mixed", Status: "certified",
			Evidence: domain.BaselineEvidence{Machine: "A100", EngineDigest: "eng-1", ModelDigest: "mdl-1", Topology: "mixed"},
		}},
	}
	cases := []struct {
		name                             string
		machine, engine, topo, precision string
		wantOK                           bool
	}{
		{"match", "A100", "eng-1", "mixed", "fp16", true},
		{"precision-changed", "A100", "eng-1", "mixed", "int8", false},
		{"machine-changed", "H100", "eng-1", "mixed", "fp16", false},
		{"engine-changed", "A100", "eng-2", "mixed", "fp16", false},
		{"topology-changed", "A100", "eng-1", "split", "fp16", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ok, _ := quality.CheckBaselineUsable(st, "b1", c.machine, c.engine, c.topo, c.precision)
			if ok != c.wantOK {
				t.Fatalf("ok = %v, want %v", ok, c.wantOK)
			}
		})
	}
}

func listBaselines(t *testing.T, e *m1env, qaToken, recipeVersionID string) []domain.Baseline {
	t.Helper()
	rec := getReq(t, e.h, "/api/v2/baselines?recipeVersionId="+recipeVersionID, qaToken)
	if rec.Code != http.StatusOK {
		t.Fatalf("list baselines: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Items []domain.Baseline `json:"items"`
	}
	decode(t, rec, &out)
	return out.Items
}

func computeTestConfig() compute.Config {
	return compute.Config{Now: func() string { return fixedNow }}
}
