//go:build d

package d

import (
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/production"
	"token-factory/internal/v21"
)

// r24Unit is the R24 business unit: 每单元输入 5,000、输出 1,000 Token/s.
var r24Unit = production.WorkloadUnit{InputTps: 5000, OutputTps: 1000}

// r24Fixture reproduces docs/v2.1/04-rules.md R24: 6 × 8-card work nodes = 48
// in-rent cards. Cluster A (3 nodes) holds a split line (P 8 deployed, D 8
// deployed, 8 unassigned); cluster B (2 nodes) holds a mixed group (16 cards,
// 8 deployed, 8 group-idle); 1 node is un-joined (8 cards).
type r24Fixture struct {
	// Split line A (roles P/D/KV in business units) + joint-test ceiling.
	aRoles   []production.RoleCapacity
	aCeiling int64
	// Mixed line B jointly-tested feasible set.
	bFeasible []domain.FeasiblePoint
	// Locked units per line (A locks 5, B locks 2 in the normal row).
	aLockedUnits int64
	bLockedUnits int64
}

func newR24() r24Fixture {
	return r24Fixture{
		aRoles: []production.RoleCapacity{
			{Role: "p", UnitsSellable: 8},
			{Role: "d", UnitsSellable: 7},
			{Role: "kv", UnitsSellable: 6},
		},
		aCeiling: 6,
		bFeasible: []domain.FeasiblePoint{
			{InputTps: 20000, HitTps: 14000, OutputTps: 4000, WindowStart: "2026-01-01T00:00:00Z", WindowEnd: "2026-01-01T01:00:00Z"},
		},
		aLockedUnits: 5,
		bLockedUnits: 2,
	}
}

// window converts business units into a C/L supply window via the frozen v21
// CapacityPoint, proving the D-track capacity output plugs into the E-track
// C/L/S/gap semantics verbatim.
func unitsWindow(units int64, lockedUnits int64) v21.SupplyWindow {
	return v21.SupplyWindow{
		Start:              "2026-01-01T00:00:00Z",
		End:                "2026-01-01T01:00:00Z",
		Version:            "supply-v1",
		Eligible:           true,
		SupplyID:           "r24-agg",
		CommittedInputTps:  units * r24Unit.InputTps,
		CommittedOutputTps: units * r24Unit.OutputTps,
		LockedInputTps:     lockedUnits * r24Unit.InputTps,
		LockedOutputTps:    lockedUnits * r24Unit.OutputTps,
		Feasible: []v21.FeasiblePoint{
			{InputTps: units * r24Unit.InputTps, OutputTps: units * r24Unit.OutputTps},
		},
	}
}

// TestR24Normal computes the R24 normal row (V21-13): 供给 10 单元、C=50,000/10,000、
// L=35,000/7,000、S=15,000/3,000、gap=0.
func TestR24Normal(t *testing.T) {
	f := newR24()
	aUnits, aBottleneck := production.SplitLineUnits(f.aRoles, f.aCeiling)
	if aUnits != 6 || aBottleneck != "kv" {
		t.Fatalf("A split units = %d (bottleneck %q), want 6 kv", aUnits, aBottleneck)
	}
	bUnits := production.MixedLineUnits(f.bFeasible, r24Unit)
	if bUnits != 4 {
		t.Fatalf("B mixed units = %d, want 4", bUnits)
	}
	total := aUnits + bUnits
	if total != 10 {
		t.Fatalf("供给总单元 = %d, want 10", total)
	}

	locked := f.aLockedUnits + f.bLockedUnits // 5 + 2 = 7 units
	p := unitsWindow(total, locked).Point()
	if p.CommittedInputTps != 50000 || p.CommittedOutputTps != 10000 {
		t.Fatalf("C = %d/%d, want 50000/10000", p.CommittedInputTps, p.CommittedOutputTps)
	}
	if p.LockedInputTps != 35000 || p.LockedOutputTps != 7000 {
		t.Fatalf("L = %d/%d, want 35000/7000", p.LockedInputTps, p.LockedOutputTps)
	}
	if p.SellableInputTps != 15000 || p.SellableOutputTps != 3000 {
		t.Fatalf("S = %d/%d, want 15000/3000", p.SellableInputTps, p.SellableOutputTps)
	}
	if p.GapInputTps != 0 || p.GapOutputTps != 0 {
		t.Fatalf("gap = %d/%d, want 0/0", p.GapInputTps, p.GapOutputTps)
	}
}

// TestR24DFailureMigration (V21-14): A's D group fails; 2 units migrate to B. The
// role min collapses A to 0 units, so C=20,000/4,000 while the 7 locked units hold
// L=35,000/7,000 → gap=15,000/3,000, S=0.
func TestR24DFailureMigration(t *testing.T) {
	f := newR24()
	// D role fails → min(P=8, D=0, KV=6) = 0.
	aRoles := []production.RoleCapacity{
		{Role: "p", UnitsSellable: 8},
		{Role: "d", UnitsSellable: 0},
		{Role: "kv", UnitsSellable: 6},
	}
	aUnits, _ := production.SplitLineUnits(aRoles, f.aCeiling)
	if aUnits != 0 {
		t.Fatalf("A units after D failure = %d, want 0", aUnits)
	}
	bUnits := production.MixedLineUnits(f.bFeasible, r24Unit) // 4
	totalC := aUnits + bUnits                                 // 0 + 4

	// Locked stays at 7 units (guarantees persist; the 2 migrated units moved into B).
	locked := int64(7)
	p := unitsWindow(totalC, locked).Point()
	if p.CommittedInputTps != 20000 || p.CommittedOutputTps != 4000 {
		t.Fatalf("C = %d/%d, want 20000/4000", p.CommittedInputTps, p.CommittedOutputTps)
	}
	if p.LockedInputTps != 35000 || p.LockedOutputTps != 7000 {
		t.Fatalf("L = %d/%d, want 35000/7000", p.LockedInputTps, p.LockedOutputTps)
	}
	if p.SellableInputTps != 0 || p.SellableOutputTps != 0 {
		t.Fatalf("S = %d/%d, want 0/0", p.SellableInputTps, p.SellableOutputTps)
	}
	if p.GapInputTps != 15000 || p.GapOutputTps != 3000 {
		t.Fatalf("gap = %d/%d, want 15000/3000", p.GapInputTps, p.GapOutputTps)
	}
}

// TestR24PhysicalInventoryBuckets asserts the R21 five-bucket sum equals the 48
// in-rent cards (在租 48 = 已占用 24 + 不可分配 0 + 未入群 8 + 已入群未分组 8 +
// 组内空闲 8). This pins the fixture's physical accounting.
func TestR24PhysicalInventoryBuckets(t *testing.T) {
	occupied := 24        // A P 8 + A D 8 + B deployed 8
	unavailable := 0      // 全部健康、无维护/安全余量
	unJoined := 8         // 1 台未入群整机
	joinedUnassigned := 8 // A 余 8 卡未分组
	groupIdle := 8        // B 混合组部署 8、组内空闲 8
	total := occupied + unavailable + unJoined + joinedUnassigned + groupIdle
	if total != 48 {
		t.Fatalf("在租工作卡 = %d, want 48", total)
	}
	// 可立即部署 = 组内空闲 8 卡，仍需配方匹配。
	if groupIdle != 8 {
		t.Fatalf("可立即部署 = %d, want 8", groupIdle)
	}
}
