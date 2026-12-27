//go:build m1

package m1

// TestR1 — R1 计量与 QA 基线规则：0≤H≤I、零输入无样本、同一压测窗口可行点、
// 不可跨场拼接、保守同点覆盖、规模外推（整组基线不重复乘副本）、基线组去重。

import (
	"net/http"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/quality"
)

func TestR1(t *testing.T) {
	t.Run("hit-bounded-by-input", func(t *testing.T) {
		if miss, ok := quality.MissTps(1000, 700); !ok || miss != 300 {
			t.Fatalf("MissTps(1000,700) = %d,%v want 300,true", miss, ok)
		}
		if _, ok := quality.MissTps(1000, 1200); ok {
			t.Fatal("H>I must be rejected")
		}
		if _, ok := quality.MissTps(-1, 0); ok {
			t.Fatal("negative I must be rejected")
		}
		if err := quality.ValidateFeasiblePoint(domain.FeasiblePoint{InputTps: 100, HitTps: 60, OutputTps: 20}); err != nil {
			t.Fatalf("valid point rejected: %v", err)
		}
		if err := quality.ValidateFeasiblePoint(domain.FeasiblePoint{InputTps: 100, HitTps: 101, OutputTps: 20}); err == nil {
			t.Fatal("H>I point must be rejected")
		}
	})

	t.Run("zero-input-has-no-sample", func(t *testing.T) {
		if _, has := quality.AggHitRatio(0, 0); has {
			t.Fatal("zero input must yield no sample")
		}
		if ratio, has := quality.AggHitRatio(1000, 700); !has || ratio != "0.7000" {
			t.Fatalf("AggHitRatio(1000,700) = %q,%v want 0.7000,true", ratio, has)
		}
	})

	t.Run("same-window-and-no-cross-splicing", func(t *testing.T) {
		oneWin := []domain.FeasiblePoint{
			{InputTps: 100, HitTps: 50, OutputTps: 20, WindowStart: "2026-01-01T00:00:00Z", WindowEnd: "2026-01-01T01:00:00Z"},
			{InputTps: 200, HitTps: 100, OutputTps: 40, WindowStart: "2026-01-01T00:00:00Z", WindowEnd: "2026-01-01T01:00:00Z"},
		}
		if err := quality.ValidateFeasibleSet(oneWin); err != nil {
			t.Fatalf("same-window set rejected: %v", err)
		}
		crossWin := []domain.FeasiblePoint{
			{InputTps: 100, HitTps: 50, OutputTps: 20, WindowStart: "2026-01-01T00:00:00Z", WindowEnd: "2026-01-01T01:00:00Z"},
			{InputTps: 200, HitTps: 100, OutputTps: 40, WindowStart: "2026-01-02T00:00:00Z", WindowEnd: "2026-01-02T01:00:00Z"},
		}
		if err := quality.ValidateFeasibleSet(crossWin); err == nil {
			t.Fatal("cross-window stitching must be rejected")
		}
	})

	t.Run("conservative-same-point-coverage", func(t *testing.T) {
		pt := domain.FeasiblePoint{InputTps: 1000, HitTps: 700, OutputTps: 200}
		if !quality.WithinPoint(pt, 800, 150) {
			t.Fatal("load under the point on both axes should be covered")
		}
		if quality.WithinPoint(pt, 1200, 100) {
			t.Fatal("load beyond the point must not be covered without re-test")
		}
	})

	t.Run("scale-extrapolation", func(t *testing.T) {
		// 整组基线已覆盖 → 不重复乘副本。
		if est, ok := quality.ScaleEstimate(100, 4, "1.0", true); !ok || est != 100 {
			t.Fatalf("whole-group baseline: est=%d ok=%v want 100,true", est, ok)
		}
		// 单副本基线 × 就绪副本 × 效率。
		if est, ok := quality.ScaleEstimate(100, 4, "0.5", false); !ok || est != 200 {
			t.Fatalf("scale estimate: est=%d ok=%v want 200,true", est, ok)
		}
	})
}

// TestR1BaselineDedup: (recipeVersionId, scenario) 有效基线唯一 —— 同一配方同一
// scenario 多次压测只产生一条 testing 基线（去重）。
func TestR1BaselineDedup(t *testing.T) {
	e := newM1Env(t, computeTestConfig(), func(e *m1env) {
		e.run.Set("dedup", quality.ScenarioSpec{Points: []domain.FeasiblePoint{mixedPoint()}, Passed: true})
	})
	engineer := e.token(t, engineerID, domain.RoleEnterpriseAdmin)
	qa := e.token(t, qaID, domain.RoleEnterpriseAdmin)

	rec := doReq(t, e.h, http.MethodPost, "/api/v2/recipes", engineer,
		recipeBody("mdl-d", "eng-d", "fp16", "mixed", []domain.GroupSpec{{Role: "full", Machine: "A100", CardsPerReplica: 8, Replicas: 1, Precision: "fp16"}}),
		"Idempotency-Key: rcp-dedup")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recipe: %d %s", rec.Code, rec.Body.String())
	}
	var recipe domain.RecipeVersion
	decode(t, rec, &recipe)

	for i := 0; i < 2; i++ {
		rec = doReq(t, e.h, http.MethodPost, "/api/v2/recipes/"+recipe.ID+"/baseline-runs", qa,
			baselineRunBody("dedup", "A100", "fp16", "eng-d"),
			"Idempotency-Key: run-dedup-"+string(rune('a'+i)))
		if rec.Code != http.StatusAccepted {
			t.Fatalf("run %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
	bs := listBaselines(t, e, qa, recipe.ID)
	if len(bs) != 1 {
		t.Fatalf("expected 1 deduped baseline for (recipe,scenario), got %d", len(bs))
	}
}
