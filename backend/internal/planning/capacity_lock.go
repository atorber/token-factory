package planning

import (
	"context"
	"sort"
	"strconv"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/v21"
)

// ============ Capacity write path: unique entrypoints Reserve / Move ============
//
// CapacitySlice and Reservation are written ONLY here. Every plan is computed
// without mutating st and applied only after all requests validated, so a
// rejection leaves the transaction copy untouched (no partial occupation, no
// release or rewrite of already-confirmed locks).
//
// Frozen constraints (A-CONTRACTS §3.3, machine-checked by v21 golden tests and
// re-run on this real write path under backend/acceptance/e):
//   - C1: the lock is validated on the POST-COMMIT cumulative vector through
//     v21.SupplyWindow.CanLock — one jointly-feasible point must cover both
//     dimensions, and the vector must stay within the authoritative committed C.
//     buildLineCaps (zero-value / separate-maximum fallbacks) is never consulted.
//   - C2: the supply version and eligibility are re-derived from the current
//     state inside the write commit; a stale previewed version fails with
//     SUPPLY_VERSION_STALE and an ineligible supply with NOT_ELIGIBLE.
//   - C3: the supply identity is the stable supplyId (line). Overlapping windows
//     on one supplyId are deducted together; independent supplies lock in
//     parallel; supplies that share a declared bottleneck budget are accounted
//     against that budget together.

// BoundRequest is a lock request bound to a stable supply and/or a previewed
// supply version. LineID empty = place across every eligible supply; otherwise
// the whole request lands on that one supply (no sharding).
type BoundRequest struct {
	Request       platform.CapacityRequest
	LineID        string
	SupplyVersion string
}

// ReserveBound is the version-bound write entry used by the planning HTTP surface
// and by contract activation. It returns the planned reservations and the touched
// ledgers; a non-nil rejection means nothing was written.
func (s *Service) ReserveBound(ctx context.Context, st *domain.M2State, m1 domain.M1State, actorID, reason, traceID string, now time.Time, reqs []BoundRequest) ([]domain.Reservation, []domain.CapacityLedger, *LockRejection, error) {
	rich := make([]reserveRequest, 0, len(reqs))
	for _, b := range reqs {
		rich = append(rich, reserveRequest{req: b.Request, lineID: b.LineID, supplyVersion: b.SupplyVersion})
	}
	return s.reserveCoreBound(st, m1, actorID, timeUTC(now), rich)
}

// reserveCore keeps the platform.CapacityLocker shape: a CAPACITY_CONFLICT is
// returned as the conflict struct, the other lock codes as the error.
func (s *Service) reserveCore(st *domain.M2State, m1 domain.M1State, actorID, now string, reqs []platform.CapacityRequest) ([]domain.Reservation, []domain.CapacityLedger, *platform.CapacityConflict, error) {
	res, touched, rej, err := s.reserveCoreBound(st, m1, actorID, now, toRichReqs(reqs))
	if err != nil {
		return nil, nil, nil, err
	}
	if rej != nil {
		if rej.Conflict != nil {
			return nil, nil, rej.Conflict, nil
		}
		return nil, nil, nil, rej
	}
	return res, touched, nil, nil
}

// reserveCoreBound plans and applies the whole reservation set against st —
// atomically: every required window either fully locks or nothing changes.
func (s *Service) reserveCoreBound(st *domain.M2State, m1 domain.M1State, actorID, now string, reqs []reserveRequest) ([]domain.Reservation, []domain.CapacityLedger, *LockRejection, error) {
	// Phase 1: validate and plan every request without mutating st. Ledger deltas
	// are aggregated by (line, windowStart, windowEnd) so multiple service items /
	// shards on the same line+window coalesce into ONE CapacityLedger with a single
	// Version bump, and sibling requests see each other's pending occupancy.
	plans := make([]reservationPlan, 0, len(reqs))
	agg := map[string]*ledgerDelta{}
	for _, rr := range reqs {
		plan, rej, err := s.planReservation(st, m1, actorID, now, rr, agg, "")
		if err != nil {
			return nil, nil, nil, err
		}
		if rej != nil {
			return nil, nil, rej, nil
		}
		plans = append(plans, plan)
		for i := range plan.ledgers {
			d := plan.ledgers[i]
			key := ledgerKey(d.ledger.LineID, d.ledger.WindowStart, d.ledger.WindowEnd)
			p, ok := agg[key]
			if !ok {
				p = &ledgerDelta{ledger: d.ledger, index: d.index}
				agg[key] = p
			}
			p.deltaIn += d.deltaIn
			p.deltaOut += d.deltaOut
		}
	}

	// Phase 2: apply (cannot fail).
	for _, plan := range plans {
		if plan.existing {
			continue
		}
		st.Reservations = append(st.Reservations, plan.reservation)
		st.CapacitySlices = append(st.CapacitySlices, plan.slices...)
	}
	touched := make([]domain.CapacityLedger, 0, len(agg))
	for _, d := range agg {
		l := applyLedgerDelta(st, d, actorID, now)
		touched = append(touched, l)
	}
	sort.Slice(touched, func(i, j int) bool { return touched[i].ID < touched[j].ID })

	reservations := make([]domain.Reservation, 0, len(plans))
	for _, p := range plans {
		reservations = append(reservations, p.reservation)
	}
	return reservations, touched, nil, nil
}

func ledgerKey(lineID, ws, we string) string { return lineID + "|" + ws + "|" + we }

// applyLedgerDelta settles one (line, window) delta on the ledger, creating the
// ledger on first use, and returns the settled ledger.
func applyLedgerDelta(st *domain.M2State, d *ledgerDelta, actorID, now string) domain.CapacityLedger {
	if li, ok := findLedger(st, d.ledger.LineID, d.ledger.WindowStart, d.ledger.WindowEnd); ok {
		l := &st.CapacityLedgers[li]
		l.ReservedInputTps += d.deltaIn
		l.ReservedOutputTps += d.deltaOut
		l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
		l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
		l.Version++
		l.UpdatedAt = now
		l.ActorID = actorID
		return *l
	}
	l := d.ledger
	l.ReservedInputTps = d.deltaIn
	l.ReservedOutputTps = d.deltaOut
	l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
	l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
	l.Metadata = metadataOf(l.ID, 1, actorID, now)
	l.Version = 1
	st.CapacityLedgers = append(st.CapacityLedgers, l)
	return l
}

// planReservation plans one windowed reservation without mutating st. `pending`
// holds in-flight deltas already planned by sibling requests in the same call
// (or, for a Move, the net-freed source occupancy as NEGATIVE deltas). `skipID`
// is the reservation being relocated (non-empty for Move) whose own existing row
// and own occupancy must be ignored.
func (s *Service) planReservation(st *domain.M2State, m1 domain.M1State, actorID, now string, rr reserveRequest, pending map[string]*ledgerDelta, skipID string) (reservationPlan, *LockRejection, error) {
	var empty reservationPlan
	req := rr.req
	ws, we := req.WindowStart, req.WindowEnd
	if _, err := time.Parse(time.RFC3339, ws); err != nil {
		return empty, nil, errBadWindow("windowStart 不是合法 RFC3339")
	}
	if _, err := time.Parse(time.RFC3339, we); err != nil {
		return empty, nil, errBadWindow("windowEnd 不是合法 RFC3339")
	}
	if !(ws < we) {
		return empty, nil, errBadWindow("时间窗必须左闭右开（start < end）")
	}
	if req.InputTps < 0 || req.OutputTps < 0 {
		return empty, nil, errBadWindow("吞吐不能为负")
	}
	if req.InputTps == 0 && req.OutputTps == 0 {
		return empty, nil, errBadWindow("吞吐不能同时为 0")
	}
	// Idempotency at the core level: an identical (contract, serviceItem, window)
	// reservation that is still locked/active is returned as-is.
	if i, ok := findReservation(st, req.ContractID, req.ServiceItemID, ws, we); ok {
		if st.Reservations[i].ID != skipID {
			r := st.Reservations[i]
			if r.Status == reservationLocked || r.Status == reservationActive {
				return reservationPlan{reservation: r, existing: true}, nil, nil
			}
		}
	}

	required := platform.CapacityVector{InputTps: req.InputTps, OutputTps: req.OutputTps}
	if rr.lineID != "" {
		return s.planBound(st, m1, actorID, now, rr, required, pending, skipID)
	}
	return s.planAcrossSupplies(st, m1, actorID, now, rr, required, pending, skipID)
}

// ineligibleStatus marks a supply whose qualification is disabled: offline,
// draining or faulted lines. Other non-serving statuses (planned/deploying/…)
// simply carry no sellable supply yet.
func ineligibleStatus(status string) bool {
	return status == "offline" || status == "draining" || status == "faulty" || status == "unhealthy" || status == "isolated"
}

// planBound places the whole request on ONE stable supply (supplyId = line).
func (s *Service) planBound(st *domain.M2State, m1 domain.M1State, actorID, now string, rr reserveRequest, required platform.CapacityVector, pending map[string]*ledgerDelta, skipID string) (reservationPlan, *LockRejection, error) {
	var empty reservationPlan
	req, ws, we := rr.req, rr.req.WindowStart, rr.req.WindowEnd
	if _, ok := findLine(m1, rr.lineID); !ok {
		return empty, nil, errNotFound("供应产线不存在")
	}
	sup := s.deriveWriteSupply(st, m1, rr.lineID, ws, we)
	if rej := rejectStale(rr.supplyVersion, sup); rej != nil {
		return empty, rej, nil
	}
	if !sup.window.Eligible {
		return empty, &LockRejection{Code: v21.CodeNotEligible, Reason: "资格失效/维护/故障，不可借", SupplyID: rr.lineID, SupplyVersion: sup.window.Version}, nil
	}
	if sup.window.Feasible == nil {
		// No certified capacity snapshot covers the window: nothing authoritative
		// to sell (never recomputed from a historical baseline).
		return empty, capacityRejection(ws, we, required, platform.CapacityVector{}, required, sup), nil
	}
	if sup.blocked {
		return empty, capacityRejection(sup.blockS, sup.blockE, required, platform.CapacityVector{}, required, sup), nil
	}
	w := withPendingOccupancy(sup.window, st, rr.lineID, ws, we, pending, skipID)
	if rej := s.checkBottleneck(st, rr.lineID, ws, we, req.InputTps, req.OutputTps, pending, skipID, nil); rej != nil {
		return empty, rej, nil
	}
	// C1: cumulative joint validation (Locked + this request vs one feasible point
	// and the authoritative C); explicit zero → SELLABLE_ZERO.
	if dec := w.CanLock(v21.LockRequest{Version: w.Version, InputTps: req.InputTps, OutputTps: req.OutputTps}); !dec.OK {
		return empty, decisionRejection(dec, ws, we, required, w, sup), nil
	}
	plan, err := buildLinePlan(st, sup, req, actorID, now)
	if err != nil {
		return empty, nil, err
	}
	return plan, nil, nil
}

// planAcrossSupplies places the request across every eligible supply, in stable
// line order, each shard validated on that supply's cumulative vector. Supplies
// bound to one declared bottleneck budget are additionally accounted together.
func (s *Service) planAcrossSupplies(st *domain.M2State, m1 domain.M1State, actorID, now string, rr reserveRequest, required platform.CapacityVector, pending map[string]*ledgerDelta, skipID string) (reservationPlan, *LockRejection, error) {
	var empty reservationPlan
	req, ws, we := rr.req, rr.req.WindowStart, rr.req.WindowEnd

	var supplies []writeSupply
	var missingBudget *LockRejection
	ineligible, zeroSupplies := 0, 0
	haveMaint, maintStart, maintEnd := false, "", ""
	for _, ln := range m1.Lines {
		if !lineServing(ln.Status) {
			if ineligibleStatus(ln.Status) && hasOverlappingSnapshot(m1, ln.ID, ws, we) {
				ineligible++
			}
			continue
		}
		sup := s.deriveWriteSupply(st, m1, ln.ID, ws, we)
		if !sup.window.Eligible {
			// A D-track eligibility disable takes the supply out of the untargeted
			// pool as well (the line status is still serving, so only the qualify
			// axis can turn it ineligible here).
			if hasOverlappingSnapshot(m1, ln.ID, ws, we) {
				ineligible++
			}
			continue
		}
		if sup.window.Feasible == nil && !sup.blocked {
			continue // no certified capacity evidence for this window
		}
		if sup.blocked {
			if !haveMaint {
				haveMaint, maintStart, maintEnd = true, sup.blockS, sup.blockE
			}
			continue
		}
		if s.missingBudgetOf[ln.ID] != "" {
			if missingBudget == nil {
				missingBudget = s.checkBottleneck(st, ln.ID, ws, we, req.InputTps, req.OutputTps, pending, skipID, nil)
			}
			continue
		}
		if rr.supplyVersion != "" && rr.supplyVersion != sup.window.Version {
			return empty, &LockRejection{Code: v21.CodeSupplyVersionStale, Reason: "供给版本已过期，须按新供给版本重新预览", SupplyID: ln.ID, SupplyVersion: sup.window.Version}, nil
		}
		if sup.window.CommittedInputTps == 0 && sup.window.CommittedOutputTps == 0 {
			zeroSupplies++
			continue
		}
		supplies = append(supplies, sup)
	}
	sort.Slice(supplies, func(i, j int) bool { return supplies[i].line.ID < supplies[j].line.ID })

	interval := [2]string{ws, we}
	if haveMaint {
		interval = [2]string{maintStart, maintEnd}
	}
	if len(supplies) == 0 {
		if missingBudget != nil {
			return empty, missingBudget, nil
		}
		if ineligible > 0 && !haveMaint {
			return empty, &LockRejection{Code: v21.CodeNotEligible, Reason: "资格失效/维护/故障，不可借"}, nil
		}
		if zeroSupplies > 0 && !haveMaint {
			return empty, &LockRejection{Code: v21.CodeSellableZero, Reason: "显式零售量为 0，禁止回退历史基线"}, nil
		}
		return empty, capacityRejection(interval[0], interval[1], required, platform.CapacityVector{}, required, writeSupply{}), nil
	}

	// Cumulative occupancy already confirmed on each supply: ledger + overlapping
	// other-window locks on the same supplyId + sibling pending deltas.
	lockedIn := make([]int64, len(supplies))
	lockedOut := make([]int64, len(supplies))
	var availIn, availOut int64
	for i := range supplies {
		w := withPendingOccupancy(supplies[i].window, st, supplies[i].line.ID, ws, we, pending, skipID)
		lockedIn[i], lockedOut[i] = w.LockedInputTps, w.LockedOutputTps
		availIn += max0(w.CommittedInputTps - w.LockedInputTps)
		availOut += max0(w.CommittedOutputTps - w.LockedOutputTps)
	}

	// Place greedily: every shard keeps its supply's cumulative vector on ONE
	// jointly-feasible point and within C (input and output from the same point).
	allocIn := make([]int64, len(supplies))
	allocOut := make([]int64, len(supplies))
	remIn, remOut := req.InputTps, req.OutputTps
	for pass := 0; pass <= len(supplies) && (remIn > 0 || remOut > 0); pass++ {
		progressed := false
		for i := range supplies {
			if remIn <= 0 && remOut <= 0 {
				break
			}
			w := supplies[i].window
			w.LockedInputTps, w.LockedOutputTps = lockedIn[i]+allocIn[i], lockedOut[i]+allocOut[i]
			bestIn, bestOut := fitShard(w, remIn, remOut)
			if bestIn == 0 && bestOut == 0 {
				continue
			}
			if rej := s.checkBottleneck(st, supplies[i].line.ID, ws, we, allocIn[i]+bestIn, allocOut[i]+bestOut, pending, skipID, func(lineID string) (int64, int64) {
				for j := range supplies {
					if supplies[j].line.ID == lineID {
						return allocIn[j], allocOut[j]
					}
				}
				return 0, 0
			}); rej != nil {
				return empty, rej, nil
			}
			allocIn[i] += bestIn
			allocOut[i] += bestOut
			remIn -= bestIn
			remOut -= bestOut
			progressed = true
		}
		if !progressed {
			break
		}
	}
	if remIn > 0 || remOut > 0 {
		if missingBudget != nil {
			return empty, missingBudget, nil
		}
		short := platform.CapacityVector{InputTps: max0(required.InputTps - availIn), OutputTps: max0(required.OutputTps - availOut)}
		if short.InputTps == 0 && short.OutputTps == 0 {
			// Per-dimension remainders suffice but no single joint point covers the
			// vector: report what no supply could jointly serve.
			short = platform.CapacityVector{InputTps: max0(remIn), OutputTps: max0(remOut)}
		}
		return empty, capacityRejection(interval[0], interval[1], required, platform.CapacityVector{InputTps: availIn, OutputTps: availOut}, short, writeSupply{}), nil
	}

	slices := make([]domain.CapacitySlice, 0, len(supplies))
	deltas := make([]ledgerDelta, 0, len(supplies))
	sliceIDs := []string{}
	resID := stableID("res", req.ContractID, req.ServiceItemID, ws, we)
	for i := range supplies {
		if allocIn[i] == 0 && allocOut[i] == 0 {
			continue
		}
		lineID := supplies[i].line.ID
		ledgerID := stableID("led", lineID, ws, we)
		sliceID := stableID("slc", ledgerID, resID, lineID)
		slices = append(slices, domain.CapacitySlice{
			Metadata:    metadataOf(sliceID, 1, actorID, now),
			LedgerID:    ledgerID,
			LineID:      lineID,
			WindowStart: ws,
			WindowEnd:   we,
			InputTps:    allocIn[i],
			OutputTps:   allocOut[i],
			State:       sliceLocked,
			Version:     1,
		})
		sliceIDs = append(sliceIDs, sliceID)
		if idx, ok := findLedger(st, lineID, ws, we); ok {
			deltas = append(deltas, ledgerDelta{ledger: st.CapacityLedgers[idx], index: idx, deltaIn: allocIn[i], deltaOut: allocOut[i]})
		} else {
			deltas = append(deltas, ledgerDelta{ledger: newLedger(ledgerID, supplies[i], actorID, now), index: -1, deltaIn: allocIn[i], deltaOut: allocOut[i]})
		}
	}
	reservation := domain.Reservation{
		Metadata:        metadataOf(resID, 1, actorID, now),
		ContractID:      req.ContractID,
		ServiceItemID:   req.ServiceItemID,
		WindowStart:     ws,
		WindowEnd:       we,
		LockedInputTps:  req.InputTps,
		LockedOutputTps: req.OutputTps,
		SliceIDs:        sliceIDs,
		Version:         1,
		Status:          reservationLocked,
	}
	return reservationPlan{reservation: reservation, slices: slices, ledgers: deltas}, nil, nil
}

// fitShard returns the largest shard of (remIn, remOut) that keeps w's
// POST-SHARD cumulative vector on one jointly-feasible point and within C —
// validated through the frozen v21.CanLock, so input can never be taken from
// one point and output from another. Ties prefer more output.
func fitShard(w v21.SupplyWindow, remIn, remOut int64) (int64, int64) {
	var bestIn, bestOut int64
	for _, p := range w.Feasible {
		ai := clampMin(remIn, p.InputTps-w.LockedInputTps, w.CommittedInputTps-w.LockedInputTps)
		ao := clampMin(remOut, p.OutputTps-w.LockedOutputTps, w.CommittedOutputTps-w.LockedOutputTps)
		if ai == 0 && ao == 0 {
			continue
		}
		cum := w
		cum.LockedInputTps += ai
		cum.LockedOutputTps += ao
		if !cum.CanLock(v21.LockRequest{Version: w.Version, InputTps: 0, OutputTps: 0}).OK {
			continue
		}
		if ai > bestIn || (ai == bestIn && ao > bestOut) {
			bestIn, bestOut = ai, ao
		}
	}
	return bestIn, bestOut
}

func clampMin(vals ...int64) int64 {
	best := vals[0]
	for _, v := range vals[1:] {
		if v < best {
			best = v
		}
	}
	if best < 0 {
		return 0
	}
	return best
}

// buildLinePlan builds a single-shard plan for a bound request.
func buildLinePlan(st *domain.M2State, sup writeSupply, req platform.CapacityRequest, actorID, now string) (reservationPlan, error) {
	ws, we, lineID := req.WindowStart, req.WindowEnd, sup.line.ID
	resID := stableID("res", req.ContractID, req.ServiceItemID, ws, we)
	ledgerID := stableID("led", lineID, ws, we)
	sliceID := stableID("slc", ledgerID, resID, lineID)
	slice := domain.CapacitySlice{
		Metadata: metadataOf(sliceID, 1, actorID, now), LedgerID: ledgerID, LineID: lineID,
		WindowStart: ws, WindowEnd: we, InputTps: req.InputTps, OutputTps: req.OutputTps,
		State: sliceLocked, Version: 1,
	}
	var delta ledgerDelta
	if idx, ok := findLedger(st, lineID, ws, we); ok {
		delta = ledgerDelta{ledger: st.CapacityLedgers[idx], index: idx, deltaIn: req.InputTps, deltaOut: req.OutputTps}
	} else {
		delta = ledgerDelta{ledger: newLedger(ledgerID, sup, actorID, now), index: -1, deltaIn: req.InputTps, deltaOut: req.OutputTps}
	}
	reservation := domain.Reservation{
		Metadata: metadataOf(resID, 1, actorID, now), ContractID: req.ContractID, ServiceItemID: req.ServiceItemID,
		WindowStart: ws, WindowEnd: we, LockedInputTps: req.InputTps, LockedOutputTps: req.OutputTps,
		SliceIDs: []string{sliceID}, Version: 1, Status: reservationLocked,
	}
	return reservationPlan{reservation: reservation, slices: []domain.CapacitySlice{slice}, ledgers: []ledgerDelta{delta}}, nil
}

// newLedger is the ledger first created for (line, window). Certified keeps the
// full snapshot capacity; Committed is the authoritative sellable C.
func newLedger(ledgerID string, sup writeSupply, actorID, now string) domain.CapacityLedger {
	l := domain.CapacityLedger{
		Metadata:           metadataOf(ledgerID, 1, actorID, now),
		LineID:             sup.line.ID,
		WindowStart:        sup.window.Start,
		WindowEnd:          sup.window.End,
		CertifiedInputTps:  sup.window.CommittedInputTps,
		CommittedInputTps:  sup.window.CommittedInputTps,
		CertifiedOutputTps: sup.window.CommittedOutputTps,
		CommittedOutputTps: sup.window.CommittedOutputTps,
	}
	return l
}

// withPendingOccupancy returns w with its Locked raised by sibling pending
// deltas and by already-confirmed locks on the SAME supplyId over overlapping
// windows (C3: one physical allocation is never sold twice over overlapping time).
func withPendingOccupancy(w v21.SupplyWindow, st *domain.M2State, lineID, ws, we string, pending map[string]*ledgerDelta, skipResID string) v21.SupplyWindow {
	if p, ok := pending[ledgerKey(lineID, ws, we)]; ok {
		w.LockedInputTps += p.deltaIn
		w.LockedOutputTps += p.deltaOut
	}
	oin, oout := overlapLocked(st, lineID, ws, we, skipResID)
	w.LockedInputTps += oin
	w.LockedOutputTps += oout
	if w.LockedInputTps < 0 {
		w.LockedInputTps = 0
	}
	if w.LockedOutputTps < 0 {
		w.LockedOutputTps = 0
	}
	return w
}

// overlapLocked is the occupancy already sold on ONE supply over [ws,we) by
// locks of OTHER windows (the exact window is carried by its own ledger). Locks
// on overlapping windows do not all coincide in time, so the occupancy is the
// PEAK over the elementary time segments of [ws,we): the boundaries are the
// window edges and the edges of every overlapping lock. Input and output peaks
// are taken per segment and then maximised, which is never lower than the real
// peak (conservative: C3 — one physical allocation is never sold twice).
func overlapLocked(st *domain.M2State, lineID, ws, we, skipResID string) (int64, int64) {
	type span struct {
		start, end string
		in, out    int64
	}
	spans := []span{}
	edges := []string{ws, we}
	for i := range st.Reservations {
		r := st.Reservations[i]
		if r.Status == reservationReleased || r.ID == skipResID || r.WindowStart == ws && r.WindowEnd == we {
			continue
		}
		if !intervalOverlap(r.WindowStart, r.WindowEnd, ws, we) {
			continue
		}
		for _, sid := range r.SliceIDs {
			for j := range st.CapacitySlices {
				sl := st.CapacitySlices[j]
				if sl.ID == sid && sl.LineID == lineID && (sl.State == sliceLocked || sl.State == sliceGuaranteed) {
					spans = append(spans, span{start: r.WindowStart, end: r.WindowEnd, in: sl.InputTps, out: sl.OutputTps})
				}
			}
		}
		for _, e := range []string{r.WindowStart, r.WindowEnd} {
			if e > ws && e < we {
				edges = append(edges, e)
			}
		}
	}
	if len(spans) == 0 {
		return 0, 0
	}
	sort.Strings(edges)
	edges = dedupeSorted(edges)
	var peakIn, peakOut int64
	for k := 0; k+1 < len(edges); k++ {
		var in, out int64
		for _, sp := range spans {
			if sp.start < edges[k+1] && edges[k] < sp.end {
				in += sp.in
				out += sp.out
			}
		}
		peakIn, peakOut = max64(peakIn, in), max64(peakOut, out)
	}
	return peakIn, peakOut
}

func dedupeSorted(vals []string) []string {
	out := vals[:0]
	for _, v := range vals {
		if len(out) == 0 || out[len(out)-1] != v {
			out = append(out, v)
		}
	}
	return out
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

// ---- rejections ----

func rejectStale(previewed string, sup writeSupply) *LockRejection {
	if previewed == "" || previewed == sup.window.Version {
		return nil
	}
	return &LockRejection{Code: v21.CodeSupplyVersionStale, Reason: "供给版本已过期，须按新供给版本重新预览", SupplyID: sup.window.SupplyID, SupplyVersion: sup.window.Version}
}

func capacityRejection(start, end string, required, available, shortfall platform.CapacityVector, sup writeSupply) *LockRejection {
	return &LockRejection{
		Code: v21.CodeCapacityConflict, Reason: "产能不足，最早冲突窗口",
		Conflict: conflictFor(start, end, required, available, shortfall),
		SupplyID: sup.window.SupplyID, SupplyVersion: sup.window.Version,
	}
}

// decisionRejection turns a frozen CanLock decision into a rejection. A joint
// refusal reports the per-dimension remainder that is NOT jointly servable.
func decisionRejection(dec v21.LockDecision, ws, we string, required platform.CapacityVector, w v21.SupplyWindow, sup writeSupply) *LockRejection {
	if dec.Code != v21.CodeCapacityConflict {
		return &LockRejection{Code: dec.Code, Reason: dec.Reason, SupplyID: sup.window.SupplyID, SupplyVersion: sup.window.Version}
	}
	if sup.blocked {
		return capacityRejection(sup.blockS, sup.blockE, required, platform.CapacityVector{}, required, sup)
	}
	avail := platform.CapacityVector{InputTps: max0(w.CommittedInputTps - w.LockedInputTps), OutputTps: max0(w.CommittedOutputTps - w.LockedOutputTps)}
	short := platform.CapacityVector{InputTps: max0(required.InputTps - avail.InputTps), OutputTps: max0(required.OutputTps - avail.OutputTps)}
	if short.InputTps == 0 && short.OutputTps == 0 {
		short = required
	}
	return capacityRejection(ws, we, required, avail, short, sup)
}

// ---- shared bottleneck budgets (C3) ----

// checkBottleneck accounts a supply's shard against the declared bottleneck
// budget the supply belongs to (no budget → nothing to account). Every supply of
// the budget is deducted together: already-confirmed locks, sibling pending
// deltas and shards planned earlier in this same call. A shard that would push
// the shared total past the budget is refused with CAPACITY_CONFLICT even though
// the supply alone still has room.
func (s *Service) checkBottleneck(st *domain.M2State, lineID, ws, we string, shardIn, shardOut int64, pending map[string]*ledgerDelta, skipResID string, plannedOnLine func(string) (int64, int64)) *LockRejection {
	if id := s.missingBudgetOf[lineID]; id != "" {
		required := platform.CapacityVector{InputTps: shardIn, OutputTps: shardOut}
		return &LockRejection{Code: v21.CodeCapacityConflict, Reason: "共享瓶颈预算未声明: " + id,
			Conflict: conflictFor(ws, we, required, platform.CapacityVector{}, required), SupplyID: lineID, MissingBottleneckBudgetID: id}
	}
	budgetID := s.budgetIDFor(lineID)
	if budgetID == "" {
		return nil
	}
	var in, out int64
	for _, m := range s.budgetMembers(budgetID) {
		oin, oout := overlapLocked(st, m, ws, we, skipResID)
		in, out = in+oin, out+oout
		if li, ok := findLedger(st, m, ws, we); ok {
			in += st.CapacityLedgers[li].ReservedInputTps
			out += st.CapacityLedgers[li].ReservedOutputTps
		}
		if p, ok := pending[ledgerKey(m, ws, we)]; ok {
			in += p.deltaIn
			out += p.deltaOut
		}
		if plannedOnLine != nil && m != lineID {
			pi, po := plannedOnLine(m)
			in, out = in+pi, out+po
		}
	}
	budget := s.budgets[budgetID]
	w := v21.SupplyWindow{Start: ws, End: we, Eligible: true, SupplyID: budgetID,
		CommittedInputTps: budget.InputTps, CommittedOutputTps: budget.OutputTps,
		LockedInputTps: in, LockedOutputTps: out,
		Feasible: []v21.FeasiblePoint{{InputTps: budget.InputTps, OutputTps: budget.OutputTps}}}
	if len(budget.Feasible) > 0 {
		w.Feasible = budget.Feasible
	}
	if dec := w.CanLock(v21.LockRequest{InputTps: shardIn, OutputTps: shardOut}); !dec.OK {
		return &LockRejection{Code: v21.CodeCapacityConflict, Reason: "共享瓶颈预算不足（同预算供给已共同核算）",
			Conflict: conflictFor(ws, we, platform.CapacityVector{InputTps: shardIn, OutputTps: shardOut},
				platform.CapacityVector{InputTps: max0(budget.InputTps - in), OutputTps: max0(budget.OutputTps - out)},
				platform.CapacityVector{InputTps: max0(in + shardIn - budget.InputTps), OutputTps: max0(out + shardOut - budget.OutputTps)}),
			SupplyID: lineID, SupplyVersion: budgetID}
	}
	return nil
}

// ---- Move ----

// moveCore relocates a reservation's whole allocation to a new window as one
// unit: validate first against current state, or return a rejection leaving the
// old allocation untouched. The source occupancy is netted as NEGATIVE deltas so
// the post-move occupancy is validated, never the source plus the target.
func (s *Service) moveCore(st *domain.M2State, m1 domain.M1State, reservationID, actorID, now, newWS, newWE, expectedVersion, targetLine string) (domain.Reservation, []domain.CapacityLedger, *LockRejection, error) {
	var zero domain.Reservation
	idx := -1
	for i := range st.Reservations {
		if st.Reservations[i].ID == reservationID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return zero, nil, nil, errNotFound("reservation 不存在")
	}
	r := st.Reservations[idx]
	if r.Status == reservationReleased {
		return zero, nil, nil, errBadWindow("reservation 已释放")
	}

	freed := map[string]*ledgerDelta{}
	sourceLines := map[string]bool{}
	for _, sid := range r.SliceIDs {
		for _, sl := range st.CapacitySlices {
			if sl.ID != sid || (sl.State != sliceLocked && sl.State != sliceGuaranteed) {
				continue
			}
			key := ledgerKey(sl.LineID, sl.WindowStart, sl.WindowEnd)
			d, ok := freed[key]
			if !ok {
				d = &ledgerDelta{index: -1, ledger: domain.CapacityLedger{LineID: sl.LineID, WindowStart: sl.WindowStart, WindowEnd: sl.WindowEnd}}
				if li, ok := findLedger(st, sl.LineID, sl.WindowStart, sl.WindowEnd); ok {
					d.index, d.ledger = li, st.CapacityLedgers[li]
				}
				freed[key] = d
			}
			d.deltaIn -= sl.InputTps
			d.deltaOut -= sl.OutputTps
			sourceLines[sl.LineID] = true
		}
	}
	// A single-supply reservation stays on its stable supplyId unless the caller
	// explicitly migrates it to another supply (fault protection: move the
	// guarantee to a healthy supply).
	if targetLine == "" && len(sourceLines) == 1 {
		for id := range sourceLines {
			targetLine = id
		}
	}

	rr := reserveRequest{req: platform.CapacityRequest{
		ContractID: r.ContractID, ServiceItemID: r.ServiceItemID, WindowStart: newWS, WindowEnd: newWE,
		InputTps: r.LockedInputTps, OutputTps: r.LockedOutputTps,
	}, lineID: targetLine, supplyVersion: expectedVersion}
	plan, rej, err := s.planReservation(st, m1, actorID, now, rr, freed, reservationID)
	if err != nil {
		return zero, nil, nil, err
	}
	if rej != nil {
		return zero, nil, rej, nil
	}
	if plan.existing {
		// An identical reservation already holds the target window: nothing to move.
		return r, nil, nil, nil
	}

	// De-duplicate new slice ids (moves back to a window that already holds an
	// idle slice from a previous allocation).
	used := map[string]bool{}
	for _, sl := range st.CapacitySlices {
		used[sl.ID] = true
	}
	for i := range plan.slices {
		base := plan.slices[i].ID
		for n := 1; used[plan.slices[i].ID]; n++ {
			plan.slices[i].ID = base + "-" + strconv.Itoa(n)
		}
		used[plan.slices[i].ID] = true
		plan.reservation.SliceIDs = replaceID(plan.reservation.SliceIDs, base, plan.slices[i].ID)
	}

	// Flip the old slices to idle (no longer counted in reserved).
	oldSet := map[string]bool{}
	for _, sid := range r.SliceIDs {
		oldSet[sid] = true
	}
	for i := range st.CapacitySlices {
		if oldSet[st.CapacitySlices[i].ID] {
			st.CapacitySlices[i].State = sliceIdle
			st.CapacitySlices[i].UpdatedAt = now
			st.CapacitySlices[i].ActorID = actorID
		}
	}

	// Net settle ledgers once per (line, window): freed (negative) + new (positive).
	touched := []domain.CapacityLedger{}
	for k, d := range freed {
		nd := *d
		freed[k] = &nd
	}
	for _, d := range plan.ledgers {
		key := ledgerKey(d.ledger.LineID, d.ledger.WindowStart, d.ledger.WindowEnd)
		if nd, ok := freed[key]; ok {
			nd.deltaIn += d.deltaIn
			nd.deltaOut += d.deltaOut
			continue
		}
		freed[key] = &ledgerDelta{ledger: d.ledger, index: d.index, deltaIn: d.deltaIn, deltaOut: d.deltaOut}
	}
	seen := map[string]bool{}
	for _, k := range sortedKeys(freed) {
		nd := freed[k]
		if nd.deltaIn == 0 && nd.deltaOut == 0 {
			continue
		}
		if nd.index == -1 {
			if li, ok := findLedger(st, nd.ledger.LineID, nd.ledger.WindowStart, nd.ledger.WindowEnd); ok {
				nd.index = li
				nd.ledger = st.CapacityLedgers[li]
			} else if nd.ledger.ID == "" {
				continue // freeing from a ledger that no longer exists
			}
		}
		if nd.index == -1 && nd.ledger.LineID != "" && nd.ledger.CommittedInputTps == 0 && nd.ledger.CommittedOutputTps == 0 && nd.deltaIn < 0 {
			continue
		}
		id := nd.ledger.ID
		if seen[id] {
			continue
		}
		seen[id] = true
		touched = append(touched, applyLedgerDelta(st, nd, actorID, now))
	}

	st.CapacitySlices = append(st.CapacitySlices, plan.slices...)
	r.WindowStart, r.WindowEnd = newWS, newWE
	r.SliceIDs = plan.reservation.SliceIDs
	r.Version++
	r.UpdatedAt = now
	r.ActorID = actorID
	st.Reservations[idx] = r
	sort.Slice(touched, func(i, j int) bool { return touched[i].ID < touched[j].ID })
	return r, touched, nil, nil
}

func replaceID(ids []string, from, to string) []string {
	out := make([]string, len(ids))
	for i, id := range ids {
		if id == from {
			out[i] = to
		} else {
			out[i] = id
		}
	}
	return out
}

func sortedKeys(m map[string]*ledgerDelta) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// ReservationSupply returns the supply version and eligibility snapshot that a
// reservation's locks were committed against (event/receipt provenance, §2.3).
// A multi-supply reservation reports its distinct supply versions joined by "+".
func ReservationSupply(st *domain.M2State, m1 domain.M1State, r domain.Reservation) (string, bool) {
	seen := map[string]bool{}
	var lines []string
	for _, sid := range r.SliceIDs {
		for _, sl := range st.CapacitySlices {
			if sl.ID == sid && !seen[sl.LineID] {
				seen[sl.LineID] = true
				lines = append(lines, sl.LineID)
			}
		}
	}
	sort.Strings(lines)
	versions := []string{}
	eligible := len(lines) > 0
	for _, id := range lines {
		sup := deriveWriteSupply(st, m1, id, r.WindowStart, r.WindowEnd)
		versions = append(versions, sup.window.Version)
		eligible = eligible && sup.window.Eligible && !sup.blocked
	}
	return joinUnique(versions, "+"), eligible
}

func joinUnique(vals []string, sep string) string {
	out := []string{}
	for _, v := range vals {
		dup := false
		for _, o := range out {
			dup = dup || o == v
		}
		if !dup {
			out = append(out, v)
		}
	}
	s := ""
	for i, o := range out {
		if i > 0 {
			s += sep
		}
		s += o
	}
	return s
}

// BoundCapacityLocker is the version-bound capacity write entry: the same commit
// re-derives the current supply version and eligibility for every requested
// window. It is implemented by *Service and consumed by contract activation.
type BoundCapacityLocker interface {
	ReserveBoundLock(ctx context.Context, st *domain.M2State, m1 domain.M1State, actorID, reason, traceID string, now time.Time, reqs []platform.CapacityRequest, lineID, supplyVersion string) ([]domain.Reservation, *LockRejection)
}

// ReserveBoundLock locks contract capacity with an optional stable-supply binding
// (lineID) and previewed supply version, re-verified inside the caller's commit.
func (s *Service) ReserveBoundLock(ctx context.Context, st *domain.M2State, m1 domain.M1State, actorID, reason, traceID string, now time.Time, reqs []platform.CapacityRequest, lineID, supplyVersion string) ([]domain.Reservation, *LockRejection) {
	bound := make([]BoundRequest, 0, len(reqs))
	for _, r := range reqs {
		bound = append(bound, BoundRequest{Request: r, LineID: lineID, SupplyVersion: supplyVersion})
	}
	res, _, rej, err := s.ReserveBound(ctx, st, m1, actorID, reason, traceID, now, bound)
	if err != nil {
		return nil, &LockRejection{Code: v21.CodeUnavailable, Reason: err.Error()}
	}
	return res, rej
}
