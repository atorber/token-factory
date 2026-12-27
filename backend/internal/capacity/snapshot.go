// Package capacity implements the M1-P capacity accounting slice
// (docs/v2/contracts/M1-CONTRACTS.md §4.3): the certified capacity snapshot
// with the joint bottleneck (p/d/kv/mixed) and the basic supply net amounts.
// M1 only computes the base net (sellableInputTps/sellableOutputTps); full
// reservation/preemption/fragment locking is M2 (R2).
package capacity

import (
	"token-factory/internal/auth"
	"token-factory/internal/domain"
)

// Bottleneck values (M1-CONTRACTS §2.1: bottleneck ∈ p/d/kv/mixed).
const (
	BottleneckP     = "p"
	BottleneckD     = "d"
	BottleneckKV    = "kv"
	BottleneckMixed = "mixed"
)

// ComputeInput is the pure-function input for a capacity snapshot. It is
// deterministic: given the same line, revision, groups, instances, runtime
// state and baseline it returns the exact same snapshot.
type ComputeInput struct {
	Line     domain.Line
	Revision domain.LineRevision
	Groups   []domain.ResourceGroup
	Insts    []domain.Instance
	Runtime  domain.LineRuntimeState
	Baseline domain.Baseline
	Scenario string
	Start    string
	End      string
}

func min64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

// peakJointPoint selects the joint point with the highest output rate (the
// certified peak). The baseline evidence is authoritative; per-replica scaling
// would only apply when the baseline does not already cover the whole group
// (R1: never re-multiply when the baseline covers the full group).
func peakJointPoint(jps []domain.JointPoint) domain.JointPoint {
	var best domain.JointPoint
	for _, jp := range jps {
		if jp.OutputTps > best.OutputTps || (jp.OutputTps == best.OutputTps && best.InputTps == 0) {
			best = jp
		}
	}
	return best
}

// ComputeSnapshot derives the certified capacity snapshot for a commissioned
// line. For a mixed line the joint point is the same-window baseline point; for
// a split line the joint is min(P, D, KV transfer), and a D-unhealthy or
// KV-saturated runtime forces the bottleneck to d/kv so a P-stage peak alone
// never creates new sellable guarantee (T05).
func ComputeSnapshot(in ComputeInput) domain.CapacitySnapshot {
	now := in.Start
	if now == "" {
		now = in.Line.CreatedAt
	}
	scenario := in.Scenario
	if scenario == "" {
		scenario = "default"
	}
	meta := domain.Metadata{
		ID:        auth.RandomID("cap"),
		FactoryID: domain.DefaultFactoryID,
		Revision:  1,
		CreatedAt: now,
		UpdatedAt: now,
	}
	jps := in.Baseline.Evidence.JointPoints
	if jps == nil {
		jps = []domain.JointPoint{}
	}
	jp := peakJointPoint(jps)
	snap := domain.CapacitySnapshot{
		Metadata:    meta,
		LineID:      in.Line.ID,
		Scenario:    scenario,
		Start:       now,
		End:         in.End,
		Topology:    in.Line.Topology,
		JointPoints: append([]domain.JointPoint(nil), jps...),
	}

	switch in.Line.Topology {
	case "mixed":
		snap.InputTps = jp.InputTps
		snap.OutputTps = jp.OutputTps
		snap.Bottleneck = BottleneckMixed
		// A mixed line's certified baseline already reflects the whole group
		// (including redundancy); do not deduct health again (R2.1).
		snap.SellableInputTps = snap.InputTps
		snap.SellableOutputTps = snap.OutputTps
		return snap

	case "split", "":
		pCap := jp.InputTps
		dCap := jp.OutputTps
		kvCap := in.Runtime.KVThroughputTps
		if kvCap == 0 {
			kvCap = jp.KVThroughputTps
		}
		if kvCap == 0 {
			kvCap = 1<<62 - 1 // unreported → uncapped
		}
		dUnhealthy := runtimeRoleHealth(in.Runtime, "d") == HealthUnhealthy
		effInput := min64(pCap, kvCap)
		effOutput := min64(dCap, kvCap)
		if dUnhealthy {
			effOutput = 0
		}
		snap.InputTps = effInput
		snap.OutputTps = effOutput

		switch {
		case dUnhealthy:
			snap.Bottleneck = BottleneckD
		case kvCap <= pCap && kvCap <= dCap:
			snap.Bottleneck = BottleneckKV
		case pCap <= dCap:
			snap.Bottleneck = BottleneckP
		default:
			snap.Bottleneck = BottleneckD
		}

		// Basic supply net: no locks in M1. A D-unhealthy split line cannot serve
		// end-to-end, so no input-only guarantee is sold (R2.3 / T05).
		if dUnhealthy {
			snap.SellableInputTps = 0
			snap.SellableOutputTps = 0
		} else {
			snap.SellableInputTps = snap.InputTps
			snap.SellableOutputTps = snap.OutputTps
		}
		return snap
	}
	return snap
}

// HealthUnhealthy mirrors the production health string (cross-package constant).
const HealthUnhealthy = "unhealthy"

func runtimeRoleHealth(rt domain.LineRuntimeState, role string) string {
	for _, g := range rt.Groups {
		if g.Role == role {
			return g.Health
		}
	}
	return ""
}