//go:build m1

package m1

// TestT05 — KV 饱和 / D 不健康：产能以联合瓶颈（bottleneck=d/kv）为准，不能仅凭
// P 峰值新增保障/可售。测试 capacity.ComputeSnapshot（产能账的纯函数，HTTP
// 容量端点直接返回其结果）。

import (
	"testing"

	"token-factory/internal/capacity"
	"token-factory/internal/domain"
)

func splitInput(kv int64, dUnhealthy bool) capacity.ComputeInput {
	jp := domain.JointPoint{InputTps: 1000, OutputTps: 200, KVThroughputTps: 400}
	line := domain.Line{Metadata: seedMeta("line-1"), Topology: "split"}
	rev := domain.LineRevision{Metadata: seedMeta("rev-1"), LineID: "line-1", Topology: "split"}
	baseline := domain.Baseline{
		Metadata: seedMeta("bsl-1"), Topology: "split", Status: "certified",
		Evidence: domain.BaselineEvidence{JointPoints: []domain.JointPoint{jp}},
	}
	groups := []domain.ResourceGroup{
		{Metadata: seedMeta("g-p"), LineID: "line-1", LineRevisionID: "rev-1", Role: "p"},
		{Metadata: seedMeta("g-d"), LineID: "line-1", LineRevisionID: "rev-1", Role: "d"},
	}
	dHealth := "healthy"
	if dUnhealthy {
		dHealth = "unhealthy"
	}
	rt := domain.LineRuntimeState{
		LineID: "line-1",
		Groups: []domain.GroupRuntime{
			{GroupID: "line-1/p", Role: "p", ReadyReplicas: 1, Health: "healthy"},
			{GroupID: "line-1/d", Role: "d", ReadyReplicas: 1, Health: dHealth},
		},
		KVThroughputTps: kv,
	}
	return capacity.ComputeInput{Line: line, Revision: rev, Groups: groups, Runtime: rt, Baseline: baseline, Scenario: "s1", Start: fixedNow}
}

func TestT05(t *testing.T) {
	t.Run("kv-saturated-bottleneck-kv", func(t *testing.T) {
		// KV 传输饱和到 150；P 峰值为 1000，但产能以联合瓶颈 kv=150 为准。
		s := capacity.ComputeSnapshot(splitInput(150, false))
		if s.Bottleneck != "kv" {
			t.Fatalf("bottleneck = %q, want kv", s.Bottleneck)
		}
		if s.SellableInputTps != 150 || s.SellableOutputTps != 150 {
			t.Fatalf("sellable = %d/%d, want 150/150 (capped by KV, not P peak)", s.SellableInputTps, s.SellableOutputTps)
		}
		if s.InputTps == 1000 {
			t.Fatal("must not promise P-stage peak alone")
		}
	})

	t.Run("d-unhealthy-bottleneck-d-nosell", func(t *testing.T) {
		// D 不健康：端到端不可售，即便 P 峰值很高也不得新增保障。
		s := capacity.ComputeSnapshot(splitInput(0, true))
		if s.Bottleneck != "d" {
			t.Fatalf("bottleneck = %q, want d", s.Bottleneck)
		}
		if s.SellableInputTps != 0 || s.SellableOutputTps != 0 {
			t.Fatalf("sellable = %d/%d, want 0/0 for D-unhealthy", s.SellableInputTps, s.SellableOutputTps)
		}
	})

	t.Run("healthy-split-bottleneck-d", func(t *testing.T) {
		// 健康分离线：p=1000,d=200,kv=400 → 联合瓶颈 d=200。
		s := capacity.ComputeSnapshot(splitInput(400, false))
		if s.Bottleneck != "d" {
			t.Fatalf("bottleneck = %q, want d", s.Bottleneck)
		}
		if s.OutputTps != 200 || s.SellableOutputTps != 200 {
			t.Fatalf("output = %d sellable = %d, want 200", s.OutputTps, s.SellableOutputTps)
		}
	})

	t.Run("mixed-uses-certified-joint-point", func(t *testing.T) {
		line := domain.Line{Metadata: seedMeta("line-2"), Topology: "mixed"}
		rev := domain.LineRevision{Metadata: seedMeta("rev-2"), LineID: "line-2", Topology: "mixed"}
		baseline := domain.Baseline{
			Metadata: seedMeta("bsl-2"), Topology: "mixed", Status: "certified",
			Evidence: domain.BaselineEvidence{JointPoints: []domain.JointPoint{{InputTps: 500, OutputTps: 100}}},
		}
		groups := []domain.ResourceGroup{{Metadata: seedMeta("g-full"), LineID: "line-2", LineRevisionID: "rev-2", Role: "full"}}
		rt := domain.LineRuntimeState{LineID: "line-2", Healthy: true}
		s := capacity.ComputeSnapshot(capacity.ComputeInput{Line: line, Revision: rev, Groups: groups, Runtime: rt, Baseline: baseline, Scenario: "s1", Start: fixedNow})
		if s.Bottleneck != "mixed" || s.SellableInputTps != 500 || s.SellableOutputTps != 100 {
			t.Fatalf("mixed snapshot = %+v", s)
		}
	})
}
