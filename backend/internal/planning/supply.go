package planning

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"strconv"
	"strings"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/v21"
)

// ============ Write-path supply derivation (R23 / DIFF-1..6 / C1/C2/C3) ============
//
// buildLineCaps stays the READ/simulate display fallback: its zero-value and
// separate-maximum fallbacks are BANNED on the write path (A-CONTRACTS §3.3 C1).
// The write path (Reserve / contract-activate / Move) instead derives one
// v21.SupplyWindow per (line, window) here and feeds it into v21.SupplyWindow.
// CanLock, which enforces the frozen C1 cumulative-joint / C2 version+eligibility /
// C3 dedup rules on the post-commit cumulative vector.
//
// Derivation contracts (DIFF-1..6):
//   - Committed C comes ONLY from snapshot Sellable* — no zero→Input* fallback, no
//     baseline fallback (those are read-display conveniences). An explicit zero is
//     authoritative (SELLABLE_ZERO), never recomputed.
//   - The jointly-feasible set comes straight from snapshot JointPoints (each point
//     is one simultaneous input/output pair; never stitched across points).
//   - Maintenance (planned/active) deducts committed C to 0 over the overlapped
//     window (DIFF-2).
//   - SupplyID is the stable physical-allocation identity: in phase E the serving
//     line id (multi-product/endpoint dedup is a D-track concern that funnels the
//     same supplyId here by construction).
//   - Eligibility is a separate axis from the supply version (DIFF-3): a fault may
//     disable eligibility (line no longer serving/accepting) OR bump the supply
//     version (capacity/evidence changed). They are deliberately orthogonal so a
//     NOT_ELIGIBLE rejection is distinguishable from a SUPPLY_VERSION_STALE one.

// writeSupply couples the authoritative supply window (for CanLock) with the
// maintenance-block marker used for conflict reporting.
type writeSupply struct {
	line    domain.Line
	window  v21.SupplyWindow
	blocked bool   // maintenance deducted the committed C to 0 over the window
	blockS  string // maintenance overlap start (for conflict details)
	blockE  string // maintenance overlap end
}

// deriveWriteSupply builds the write-path supply window for one line over [ws,we).
// A line with no overlapping capacity snapshot has no authoritative committed C
// (window.Feasible stays nil): there is NO fallback to Input*/baseline capacity.
func deriveWriteSupply(st *domain.M2State, m1 domain.M1State, lineID, ws, we string) writeSupply {
	ln, _ := findLine(m1, lineID)
	wsup := writeSupply{line: ln, window: v21.SupplyWindow{
		Start:    ws,
		End:      we,
		Version:  supplyVersion(m1, st, lineID, ws, we),
		Eligible: lineServing(ln.Status),
		SupplyID: lineID,
	}}

	var cIn, cOut int64
	feasible := []v21.FeasiblePoint{}
	for _, snap := range m1.CapacitySnapshots {
		if snap.LineID != lineID || !intervalOverlap(snap.Start, snap.End, ws, we) {
			continue
		}
		if snap.SellableInputTps > cIn {
			cIn = snap.SellableInputTps
		}
		if snap.SellableOutputTps > cOut {
			cOut = snap.SellableOutputTps
		}
		for _, jp := range snap.JointPoints {
			feasible = append(feasible, v21.FeasiblePoint{InputTps: jp.InputTps, OutputTps: jp.OutputTps})
		}
	}
	hasSnapshot := false
	for _, snap := range m1.CapacitySnapshots {
		if snap.LineID == lineID && intervalOverlap(snap.Start, snap.End, ws, we) {
			hasSnapshot = true
			break
		}
	}
	if !hasSnapshot {
		return wsup
	}
	// A split line's transfer stage caps the output dimension (min(P, D, KV)).
	if ln.Topology == "split" {
		if kv := kvLimit(m1, ln, ws, we); kv > 0 && kv < cOut {
			cOut = kv
			for i := range feasible {
				if feasible[i].OutputTps > kv {
					feasible[i].OutputTps = kv
				}
			}
		}
	}
	wsup.window.CommittedInputTps = cIn
	wsup.window.CommittedOutputTps = cOut
	if len(feasible) == 0 && (cIn > 0 || cOut > 0) {
		// No joint points recorded: the committed point itself is the single
		// simultaneous vector (never a per-dimension stitch).
		feasible = []v21.FeasiblePoint{{InputTps: cIn, OutputTps: cOut}}
	}
	wsup.window.Feasible = feasible

	// Maintenance deducts C to 0 and marks the window blocked for locking (DIFF-2).
	if ms, me, found := maintenanceBlock(st, lineID, ws, we); found {
		wsup.window.CommittedInputTps = 0
		wsup.window.CommittedOutputTps = 0
		wsup.blocked, wsup.blockS, wsup.blockE = true, ms, me
	}

	// Existing confirmed locks from the ledger (cumulative base for CanLock).
	if i, ok := findLedger(st, lineID, ws, we); ok {
		wsup.window.LockedInputTps = st.CapacityLedgers[i].ReservedInputTps
		wsup.window.LockedOutputTps = st.CapacityLedgers[i].ReservedOutputTps
	}
	return wsup
}

// deriveWriteSupply builds the write-path supply window and then applies the
// D-track supply qualifier, if wired. A D record overrides the eligibility axis
// (a disabled supply reads NOT_ELIGIBLE even while the line is serving) and folds
// the D supply version into the window version (a bumped version makes a prior
// preview SUPPLY_VERSION_STALE). ok=false leaves the pure derivation unchanged,
// so pre-D callers keep their behaviour.
func (s *Service) deriveWriteSupply(st *domain.M2State, m1 domain.M1State, lineID, ws, we string) writeSupply {
	sup := deriveWriteSupply(st, m1, lineID, ws, we)
	if s.supplyQualifier != nil {
		if ver, eligible, ok := s.supplyQualifier(lineID); ok {
			sup.window.Eligible = sup.window.Eligible && eligible
			if ver != "" {
				sup.window.Version = sup.window.Version + "#" + ver
			}
		}
	}
	if !sup.window.Eligible {
		sup.window.CommittedInputTps = 0
		sup.window.CommittedOutputTps = 0
	}
	return sup
}

func findLine(m1 domain.M1State, id string) (domain.Line, bool) {
	for _, ln := range m1.Lines {
		if ln.ID == id {
			return ln, true
		}
	}
	return domain.Line{}, false
}

// supplyVersion derives a pseudo-version that changes exactly when the suppressable
// supply (what can be sold) changes: the line's baseline config, the overlapping
// snapshots' sellable/joint/bottleneck data, and overlapping planned/active
// maintenance windows. It deliberately EXCLUDES the line status (a separate
// eligibility axis, DIFF-3) and the ledger write count (CapacityLedger.Version),
// so a normal incremental lock never makes a prior preview stale.
func supplyVersion(m1 domain.M1State, st *domain.M2State, lineID, ws, we string) string {
	h := sha256.New()
	ln, _ := findLine(m1, lineID)
	write := func(s string) { _, _ = h.Write([]byte(s)); _, _ = h.Write([]byte{0}) }
	write(lineID)
	write(ln.BaselineID)

	var snaps []string
	for _, snap := range m1.CapacitySnapshots {
		if snap.LineID != lineID || !intervalOverlap(snap.Start, snap.End, ws, we) {
			continue
		}
		var jps []string
		for _, jp := range snap.JointPoints {
			jps = append(jps, strconv.FormatInt(jp.InputTps, 10)+","+strconv.FormatInt(jp.OutputTps, 10)+","+strconv.FormatInt(jp.KVThroughputTps, 10))
		}
		sort.Strings(jps)
		snaps = append(snaps, snap.Bottleneck+"|"+
			strconv.FormatInt(snap.SellableInputTps, 10)+"|"+
			strconv.FormatInt(snap.SellableOutputTps, 10)+"|"+
			strings.Join(jps, ";"))
	}
	sort.Strings(snaps)
	for _, s := range snaps {
		write(s)
	}

	var mws []string
	for _, mw := range st.MaintenanceWindows {
		if mw.Status != maintPlanned && mw.Status != maintActive {
			continue
		}
		if mw.LineID != "" && mw.LineID != lineID {
			continue
		}
		if intervalOverlap(mw.WindowStart, mw.WindowEnd, ws, we) {
			mws = append(mws, mw.WindowStart+"|"+mw.WindowEnd+"|"+mw.Reason)
		}
	}
	sort.Strings(mws)
	for _, m := range mws {
		write(m)
	}
	return "v-" + hex.EncodeToString(h.Sum(nil))[:12]
}

// LockRejection is a write-path lock refusal carrying the frozen v21 code
// (A-CONTRACTS §2.4). Conflict is set only for CAPACITY_CONFLICT; SupplyID and
// SupplyVersion identify the current supply the caller must re-preview against.
type LockRejection struct {
	Code                      string
	Reason                    string
	Conflict                  *platform.CapacityConflict
	SupplyID                  string
	SupplyVersion             string
	MissingBottleneckBudgetID string
}

func (r *LockRejection) Error() string { return r.Reason }

// hasOverlappingSnapshot reports whether any capacity snapshot of the line
// overlaps [ws,we) (used to tell "no supply evidence" from "ineligible supply").
func hasOverlappingSnapshot(m1 domain.M1State, lineID, ws, we string) bool {
	for _, snap := range m1.CapacitySnapshots {
		if snap.LineID == lineID && intervalOverlap(snap.Start, snap.End, ws, we) {
			return true
		}
	}
	return false
}
