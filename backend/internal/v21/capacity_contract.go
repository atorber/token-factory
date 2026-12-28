package v21

// Frozen supply-window validation semantics (A-stage revision, 评审约束 1/2/3).
//
// These are PURE value functions — no store, no transaction, no mutation. They
// are the machine-checkable contract that the E-track capacity write path
// (Reserve / contract-activate / Move) MUST satisfy; B–F tracks may implement
// the actual handlers but must not diverge from these semantics. The three
// golden tests in capacity_contract_test.go pin them.
//
// Frozen rules (docs/v2.1/04-rules.md R23; A-CONTRACTS.md §3.3):
//  1. A lock request is covered by ONE jointly-feasible point (both dimensions
//     served by the same point). Cross-snapshot peak stitching ("input max +
//     output max" across different points) is forbidden.
//  2. Committed (C) is authoritative. An explicit zero is authoritative and is
//     NEVER recomputed from a historical baseline (buildLineCaps' zero-value
//     fallback is a read-display convenience only, banned on the write path).
//  3. A caller must bind to the current supply version; a stale version or an
//     ineligible window fails and mutates nothing (no partial occupation, no
//     release/rewrite of already-confirmed locks).

// FeasiblePoint is one jointly-feasible (inputTps, outputTps) point bound to a
// supply version. Both dimensions originate from the SAME QA joint point.
type FeasiblePoint struct {
	InputTps  int64 `json:"inputTps"`
	OutputTps int64 `json:"outputTps"`
}

// SupplyWindow is the eligible supply binding for one half-open [Start,End)
// window, bound to a supply Version. It is the single source of truth for
// C/L/S/gap on the write path. CommitInputTps/CommittedOutputTps are the
// authoritative committable capacity after maintenance/unavailability/safety
// margin is deducted; Locked* accumulate already-confirmed locks.
type SupplyWindow struct {
	Start    string `json:"start"`
	End      string `json:"end"`
	Version  string `json:"version"`  // 供给版本 (supply version)
	Eligible bool   `json:"eligible"` // false = maintenance/fault/qualification-disabled

	CommittedInputTps  int64 `json:"committedInputTps"` // C 可承诺（权威值，显式 0 不回退）
	CommittedOutputTps int64 `json:"committedOutputTps"`
	LockedInputTps     int64 `json:"lockedInputTps"` // L 已锁定（已确认）
	LockedOutputTps    int64 `json:"lockedOutputTps"`

	Feasible []FeasiblePoint `json:"feasible"` // 绑定该供给版本的可行集合
}

// LockRequest is a write-path lock/activation/move attempt bound to a supply
// version snapshot.
type LockRequest struct {
	Version   string `json:"version"`
	InputTps  int64  `json:"inputTps"`
	OutputTps int64  `json:"outputTps"`
}

// LockDecision is the frozen outcome of a validated lock attempt. OK=false never
// mutates state (value receiver + caller discards its store copy on reject).
type LockDecision struct {
	OK     bool   `json:"ok"`
	Code   string `json:"code,omitempty"`
	Reason string `json:"reason,omitempty"`
}

func max0(v int64) int64 {
	if v < 0 {
		return 0
	}
	return v
}

// FeasibleFor reports whether (input,output) is covered by ONE joint point in
// the feasible set — both dimensions served by the same point.
func (w SupplyWindow) FeasibleFor(input, output int64) bool {
	for _, p := range w.Feasible {
		if input <= p.InputTps && output <= p.OutputTps {
			return true
		}
	}
	return false
}

// CanLock validates a lock request against the frozen semantics. It is pure: the
// receiver is a copy, so a rejected decision leaves w (and any store copy behind
// it) unchanged. Order: version → eligibility → explicit-zero → single-point
// feasibility → surplus.
func (w SupplyWindow) CanLock(req LockRequest) LockDecision {
	if req.Version != w.Version {
		return LockDecision{OK: false, Code: CodeSupplyVersionStale, Reason: "供给版本已过期，须按新供给版本重新预览"}
	}
	if !w.Eligible {
		return LockDecision{OK: false, Code: CodeNotEligible, Reason: "资格失效/维护/故障，不可借"}
	}
	if w.CommittedInputTps == 0 && w.CommittedOutputTps == 0 {
		return LockDecision{OK: false, Code: CodeSellableZero, Reason: "显式零售量为 0，禁止回退历史基线"}
	}
	if !w.FeasibleFor(req.InputTps, req.OutputTps) {
		return LockDecision{OK: false, Code: CodeCapacityConflict, Reason: "跨快照拼峰/无单一联合可行点可覆盖该双维请求"}
	}
	sIn := max0(w.CommittedInputTps - w.LockedInputTps)
	sOut := max0(w.CommittedOutputTps - w.LockedOutputTps)
	if req.InputTps > sIn || req.OutputTps > sOut {
		return LockDecision{OK: false, Code: CodeCapacityConflict, Reason: "剩余可售不足"}
	}
	return LockDecision{OK: true}
}

// Point derives the unified C/L/S/gap from one SupplyWindow — S=max(C−L,0) and
// gap=max(L−C,0) are clamped and columnar (fixes DIFF-1: Surplus no longer
// carries a negative gap). Both dimensions come from the same window/version.
func (w SupplyWindow) Point() CapacityPoint {
	return CapacityPoint{
		WindowStart:        w.Start,
		WindowEnd:          w.End,
		CommittedInputTps:  w.CommittedInputTps,
		LockedInputTps:     w.LockedInputTps,
		SellableInputTps:   max0(w.CommittedInputTps - w.LockedInputTps),
		GapInputTps:        max0(w.LockedInputTps - w.CommittedInputTps),
		CommittedOutputTps: w.CommittedOutputTps,
		LockedOutputTps:    w.LockedOutputTps,
		SellableOutputTps:  max0(w.CommittedOutputTps - w.LockedOutputTps),
		GapOutputTps:       max0(w.LockedOutputTps - w.CommittedOutputTps),
	}
}
