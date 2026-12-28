package v21

// Frozen supply-window validation semantics (A-stage revision rev3, 评审约束 1/2/3).
//
// These are PURE value functions — no store, no transaction, no mutation. They
// are the machine-checkable contract that the E-track capacity write path
// (Reserve / contract-activate / Move) MUST satisfy; B–F tracks may implement
// the actual handlers but must not diverge from these semantics. The golden
// tests in capacity_contract_test.go pin them.
//
// Frozen rules (docs/v2.1/04-rules.md R23; A-CONTRACTS.md §3.3):
//  1. A lock is validated on the POST-COMMIT CUMULATIVE vector (already-confirmed
//     Locked + this request's delta; a Move uses the net-moved occupancy, a
//     cancel/release the decremented occupancy). That cumulative vector must be
//     covered by ONE jointly-feasible point — both dimensions served by the same
//     point — AND stay within the authoritative committed C in both dimensions.
//     Cross-snapshot peak stitching ("input max + output max" across different
//     points) and per-dimension balance checks that recompose a joint vector no
//     single point covers are both forbidden.
//  2. Committed (C) is authoritative. An explicit zero is authoritative and is
//     NEVER recomputed from a historical baseline (buildLineCaps' zero-value
//     fallback is a read-display convenience only, banned on the write path).
//  3. A caller must bind to the current supply version; a stale version or an
//     ineligible window fails and mutates nothing (no partial occupation, no
//     release/rewrite of already-confirmed locks).
//
// Frozen rule C3 (A-CONTRACTS.md §3.3): a STABLE supply identity (SupplyID /
// physical allocation identity) prevents double-selling the same physical
// capacity across versions/endpoints/products. Two windows that share the same
// SupplyID over overlapping time MUST NOT both be counted sellable; distinct
// physical allocations in the same window are independent and may proceed in
// parallel.

// FeasiblePoint is one jointly-feasible (inputTps, outputTps) point bound to a
// supply version. Both dimensions originate from the SAME QA joint point.
type FeasiblePoint struct {
	InputTps  int64 `json:"inputTps"`
	OutputTps int64 `json:"outputTps"`
}

// SupplyWindow is the eligible supply binding for one half-open [Start,End)
// window, bound to a supply Version. It is the single source of truth for
// C/L/S/gap on the write path. Committed* are the authoritative committable
// capacity after maintenance/unavailability/safety margin is deducted; Locked*
// accumulate already-confirmed locks; SupplyID is the stable supply identity
// (supplyId / physical allocation identity) that pins the C3 deduplication rule.
type SupplyWindow struct {
	Start    string `json:"start"`
	End      string `json:"end"`
	Version  string `json:"version"`  // 供给版本 (supply version)
	Eligible bool   `json:"eligible"` // false = maintenance/fault/qualification-disabled
	SupplyID string `json:"supplyId"` // 稳定供给标识 (supplyId / physical allocation identity, C3 去重)

	CommittedInputTps  int64 `json:"committedInputTps"` // C 可承诺（权威值，显式 0 不回退）
	CommittedOutputTps int64 `json:"committedOutputTps"`
	LockedInputTps     int64 `json:"lockedInputTps"` // L 已锁定（已确认）
	LockedOutputTps    int64 `json:"lockedOutputTps"`

	Feasible []FeasiblePoint `json:"feasible"` // 绑定该供给版本的可行集合
}

// LockRequest is a write-path lock/activation/move attempt bound to a supply
// version snapshot. InputTps/OutputTps carry the DELTA: positive for a
// Reserve/activation increment, negative for a Move net movement or a
// cancel/release decrement. The write path must have already verified that a
// decrement targets an already-confirmed lock.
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
// it) unchanged.
//
// The request is validated on the POST-COMMIT CUMULATIVE vector (Locked + req),
// NOT on req alone: Reserve/activation adds to Locked, a Move applies the net
// movement, a cancel/release decrements Locked (floored at 0). That cumulative
// vector must be covered by ONE joint point in the feasible set AND stay within
// the authoritative committed C in both dimensions. Per-dimension balance alone
// ("req <= C − Locked" checked column by column) is NOT sufficient — it can
// recompose a joint vector that no single feasible point covers.
//
// Order: version → eligibility → explicit-zero → cumulative joint feasibility →
// cumulative committed ceiling.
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

	// Cumulative post-commit occupancy. A decrement past zero is floored at 0;
	// the write path separately ensures a release targets a confirmed lock.
	cumIn := max0(w.LockedInputTps + req.InputTps)
	cumOut := max0(w.LockedOutputTps + req.OutputTps)

	// 1) Joint feasible-set check: the cumulative vector must be covered by ONE
	//    joint point — never recomposed from different points' per-dimension peaks.
	if !w.FeasibleFor(cumIn, cumOut) {
		return LockDecision{OK: false, Code: CodeCapacityConflict, Reason: "累计锁定超出单一联合可行点/可行集合（禁止按维度拆分校验拼峰）"}
	}
	// 2) Authoritative committed ceiling: the cumulative vector may not exceed C
	//    in either dimension (both from the SAME committed authority; not a stitch).
	if cumIn > w.CommittedInputTps || cumOut > w.CommittedOutputTps {
		return LockDecision{OK: false, Code: CodeCapacityConflict, Reason: "累计锁定超出可承诺容量 C"}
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

// SamePhysicalAllocation reports whether two windows sell the SAME physical
// allocation (C3 stable supply identity / supplyId). An empty SupplyID is never
// equal to any other — its physical allocation identity is not established.
func (w SupplyWindow) SamePhysicalAllocation(o SupplyWindow) bool {
	return w.SupplyID != "" && w.SupplyID == o.SupplyID
}

// Overlaps reports whether two half-open windows share any interior time.
// Abutting windows ([a,b) then [b,c)) do not overlap. Start/End are frozen
// RFC3339 UTC strings, so lexicographic ordering equals chronological ordering.
func (w SupplyWindow) Overlaps(o SupplyWindow) bool {
	return w.Start < o.End && o.Start < w.End
}

// ParallelDecision decides whether another window's sale may proceed alongside w
// without double-selling the same physical allocation (C3). It rejects with
// CAPACITY_CONFLICT only when the OTHER window reuses the SAME physical
// allocation over overlapping time. Distinct allocations — or the same allocation
// over disjoint time — are independent and may proceed in parallel.
func (w SupplyWindow) ParallelDecision(o SupplyWindow) LockDecision {
	if w.SamePhysicalAllocation(o) && w.Overlaps(o) {
		return LockDecision{OK: false, Code: CodeCapacityConflict, Reason: "同物理分配重叠时窗不可并行售卖（防重复售卖）"}
	}
	return LockDecision{OK: true}
}
