package capacity

import (
	"testing"

	"token-factory/internal/domain"
)

func runtimeWith(groups []domain.GroupRuntime, kv int64) domain.LineRuntimeState {
	return domain.LineRuntimeState{
		LineID:          "line-1",
		Groups:          groups,
		Healthy:         true,
		KVThroughputTps: kv,
	}
}

func splitBaseline(jp domain.JointPoint) domain.Baseline {
	return domain.Baseline{
		RecipeVersionID: "rv-split",
		ModelDigest:     "md-1",
		EngineDigest:    "ed-1",
		Topology:        "split",
		Scenario:        "s",
		Evidence: domain.BaselineEvidence{
			Machine:     "H20",
			EngineDigest: "ed-1",
			ModelDigest:  "md-1",
			Topology:     "split",
			JointPoints:  []domain.JointPoint{jp},
		},
		Status: "certified",
	}
}

func lineFor(topo string) domain.Line {
	return domain.Line{Metadata: domain.Metadata{ID: "line-1", FactoryID: domain.DefaultFactoryID, CreatedAt: "2026-12-28T00:00:00Z"}, Topology: topo}
}

func TestComputeSnapshot_Mixed_UsesBaselineJoint(t *testing.T) {
	b := splitBaseline(domain.JointPoint{InputTps: 1000, OutputTps: 200})
	b.Topology = "mixed"
	b.Evidence.Topology = "mixed"
	in := ComputeInput{
		Line:     lineFor("mixed"),
		Baseline: b,
		Scenario: "s",
		Start:    "2026-12-28T00:00:00Z",
	}
	snap := ComputeSnapshot(in)
	if snap.Bottleneck != BottleneckMixed {
		t.Fatalf("bottleneck = %q, want mixed", snap.Bottleneck)
	}
	if snap.InputTps != 1000 || snap.OutputTps != 200 {
		t.Fatalf("certified = (%d,%d), want (1000,200)", snap.InputTps, snap.OutputTps)
	}
	if snap.SellableInputTps != 1000 || snap.SellableOutputTps != 200 {
		t.Fatalf("sellable = (%d,%d), want (1000,200)", snap.SellableInputTps, snap.SellableOutputTps)
	}
}

func TestComputeSnapshot_Split_KVSaturated_IsBottleneck(t *testing.T) {
	// P=2000, D=400, KV=300 → KV is the binding constraint.
	b := splitBaseline(domain.JointPoint{InputTps: 2000, OutputTps: 400, KVThroughputTps: 1500})
	in := ComputeInput{
		Line:     lineFor("split"),
		Baseline: b,
		Scenario: "s",
		Start:    "2026-12-28T00:00:00Z",
		Runtime:  runtimeWith([]domain.GroupRuntime{{Role: "p", Health: "healthy"}, {Role: "d", Health: "healthy"}}, 300),
	}
	snap := ComputeSnapshot(in)
	if snap.Bottleneck != BottleneckKV {
		t.Fatalf("bottleneck = %q, want kv", snap.Bottleneck)
	}
	if snap.SellableInputTps != 300 || snap.SellableOutputTps != 300 {
		t.Fatalf("sellable = (%d,%d), want (300,300) — must not sell P peak when KV saturated",
			snap.SellableInputTps, snap.SellableOutputTps)
	}
}

func TestComputeSnapshot_Split_DUnhealthy_NoSellable(t *testing.T) {
	b := splitBaseline(domain.JointPoint{InputTps: 2000, OutputTps: 400, KVThroughputTps: 1500})
	in := ComputeInput{
		Line:     lineFor("split"),
		Baseline: b,
		Scenario: "s",
		Start:    "2026-12-28T00:00:00Z",
		Runtime:  runtimeWith([]domain.GroupRuntime{{Role: "p", Health: "healthy"}, {Role: "d", Health: "unhealthy"}}, 1500),
	}
	snap := ComputeSnapshot(in)
	if snap.Bottleneck != BottleneckD {
		t.Fatalf("bottleneck = %q, want d", snap.Bottleneck)
	}
	if snap.SellableInputTps != 0 || snap.SellableOutputTps != 0 {
		t.Fatalf("sellable = (%d,%d), want (0,0) — no input-only guarantee when D unhealthy",
			snap.SellableInputTps, snap.SellableOutputTps)
	}
}

func TestComputeSnapshot_Split_DLimits_Healthy(t *testing.T) {
	// P=2000, D=400, KV uncapped → D is the joint limit; input kept at P cap.
	b := splitBaseline(domain.JointPoint{InputTps: 2000, OutputTps: 400})
	in := ComputeInput{
		Line:     lineFor("split"),
		Baseline: b,
		Scenario: "s",
		Start:    "2026-12-28T00:00:00Z",
		Runtime:  runtimeWith([]domain.GroupRuntime{{Role: "p", Health: "healthy"}, {Role: "d", Health: "healthy"}}, 0),
	}
	snap := ComputeSnapshot(in)
	if snap.Bottleneck != BottleneckD {
		t.Fatalf("bottleneck = %q, want d", snap.Bottleneck)
	}
	if snap.InputTps != 2000 || snap.OutputTps != 400 {
		t.Fatalf("certified = (%d,%d), want (2000,400)", snap.InputTps, snap.OutputTps)
	}
}

func TestComputeSnapshot_Split_PLimits(t *testing.T) {
	b := splitBaseline(domain.JointPoint{InputTps: 500, OutputTps: 1000, KVThroughputTps: 2000})
	in := ComputeInput{
		Line:     lineFor("split"),
		Baseline: b,
		Scenario: "s",
		Start:    "2026-12-28T00:00:00Z",
		Runtime:  runtimeWith([]domain.GroupRuntime{{Role: "p", Health: "healthy"}, {Role: "d", Health: "healthy"}}, 2000),
	}
	snap := ComputeSnapshot(in)
	if snap.Bottleneck != BottleneckP {
		t.Fatalf("bottleneck = %q, want p", snap.Bottleneck)
	}
	if snap.InputTps != 500 || snap.OutputTps != 1000 {
		t.Fatalf("certified = (%d,%d), want (500,1000)", snap.InputTps, snap.OutputTps)
	}
}

func TestComputeSnapshot_SnapshotKeyUniquenessFields(t *testing.T) {
	b := splitBaseline(domain.JointPoint{InputTps: 100, OutputTps: 10})
	in := ComputeInput{Line: lineFor("split"), Baseline: b, Scenario: "scn", Start: "2026-12-28T00:00:00Z", End: "2026-12-28T01:00:00Z"}
	snap := ComputeSnapshot(in)
	if snap.LineID != "line-1" || snap.Scenario != "scn" || snap.Start != "2026-12-28T00:00:00Z" || snap.End != "2026-12-28T01:00:00Z" {
		t.Fatalf("snapshot key fields incorrect: %+v", snap)
	}
}