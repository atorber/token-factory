package planning

import (
	"context"
	"math/big"
	"sort"
	"strconv"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ============ Capacity write path (unique entpoints: Reserve / Move / Release) ============
//
// CapacitySlice and Reservation are written ONLY here. Reserve is a pure state
// mutation running inside the caller's CommitM2 callback against the transaction
// copy (st), so an error or conflict lets the caller discard the copy with no
// partial occupation. m1 is read-only input. These methods do NOT emit events or
// write audit — the caller (commerce.activate, or planning's own HTTP surface)
// emits ReservationLocked/CapacityLocked/… in the same commit, using the returned
// reservations and the touched ledger infos.

// Reserve implements platform.CapacityLocker.Reserve.
func (s *Service) Reserve(ctx context.Context, st *domain.M2State, m1 domain.M1State, actorID, reason, traceID string, now time.Time, reqs []platform.CapacityRequest) ([]domain.Reservation, *platform.CapacityConflict, error) {
	res, _, conflict, err := s.reserveCore(st, m1, actorID, timeUTC(now), reqs)
	return res, conflict, err
}

// Release implements platform.CapacityLocker.Release.
func (s *Service) Release(ctx context.Context, st *domain.M2State, contractID, actorID, reason, traceID string, now time.Time) ([]domain.Reservation, error) {
	res, _, err := s.releaseCore(st, contractID, actorID, timeUTC(now))
	return res, err
}

func timeUTC(t time.Time) string { return t.UTC().Format(time.RFC3339) }

// ---- reservation plan types ----

type lineCap struct {
	line     domain.Line
	in       int64 // sellable input t/s
	out      int64 // sellable output t/s (KV-capped for split lines)
	topology string
}

// reservationPlan is the pre-computed (before-apply) result of a reservation over
// one window: the sharded slices and the ledger deltas, all validated upfront so
// apply cannot partially fail.
type reservationPlan struct {
	reservation domain.Reservation
	slices      []domain.CapacitySlice
	ledgers     []ledgerDelta
	existing    bool // reservation already locked/active → returned as-is, no mutation
}

type ledgerDelta struct {
	ledger   domain.CapacityLedger
	index    int // index into st.CapacityLedgers, or -1 when new
	deltaIn  int64
	deltaOut int64
}

// findLedger locates the ledger for (line, window) in st; returns index or -1.
func findLedger(st *domain.M2State, lineID, ws, we string) (int, bool) {
	for i := range st.CapacityLedgers {
		l := st.CapacityLedgers[i]
		if l.LineID == lineID && l.WindowStart == ws && l.WindowEnd == we {
			return i, true
		}
	}
	return -1, false
}

// buildLineCaps derives sellable capacity per serving line from M1 snapshots,
// baselines and (for split lines) KV joint points.
func buildLineCaps(m1 domain.M1State, ws, we string) []lineCap {
	caps := []lineCap{}
	for _, ln := range m1.Lines {
		if !lineServing(ln.Status) {
			continue
		}
		c := lineCap{line: ln, topology: ln.Topology}
		for _, snap := range m1.CapacitySnapshots {
			if snap.LineID != ln.ID {
				continue
			}
			if !intervalOverlap(snap.Start, snap.End, ws, we) {
				continue
			}
			in, out := snap.SellableInputTps, snap.SellableOutputTps
			if in <= 0 {
				in = snap.InputTps
			}
			if out <= 0 {
				out = snap.OutputTps
			}
			if in > c.in {
				c.in = in
			}
			if out > c.out {
				c.out = out
			}
		}
		if c.in == 0 && c.out == 0 {
			c.in, c.out = baselineCapacity(m1, ln, ws, we)
		}
		if c.in == 0 && c.out == 0 {
			continue // no certified capacity
		}
		if c.topology == "split" {
			if kv := kvLimit(m1, ln, ws, we); kv > 0 && kv < c.out {
				c.out = kv
			}
		}
		caps = append(caps, c)
	}
	sort.Slice(caps, func(i, j int) bool { return caps[i].line.ID < caps[j].line.ID })
	return caps
}

func lineServing(status string) bool {
	return status == "serving" || status == "accepting"
}

func baselineCapacity(m1 domain.M1State, ln domain.Line, ws, we string) (int64, int64) {
	var in, out int64
	for _, b := range m1.Baselines {
		if b.ID != ln.BaselineID && b.Status != "certified" {
			continue
		}
		for _, fp := range b.Evidence.FeasiblePoints {
			if !intervalOverlap(fp.WindowStart, fp.WindowEnd, ws, we) {
				continue
			}
			if fp.InputTps > in {
				in = fp.InputTps
			}
			if fp.OutputTps > out {
				out = fp.OutputTps
			}
		}
		if in > 0 || out > 0 {
			return in, out
		}
	}
	return 0, 0
}

func kvLimit(m1 domain.M1State, ln domain.Line, ws, we string) int64 {
	var kv int64
	for _, b := range m1.Baselines {
		if b.ID != ln.BaselineID {
			continue
		}
		for _, jp := range b.Evidence.JointPoints {
			if jp.KVThroughputTps > kv {
				kv = jp.KVThroughputTps
			}
		}
		if kv > 0 {
			return kv
		}
	}
	return 0
}

// intervalOverlap reports whether half-open [a,b) and [c,d) overlap, after
// normalizing to UTC. On parse failure it falls back to string comparison.
func intervalOverlap(a, b, c, d string) bool {
	as, ae, ok1 := parseHalfOpen(a, b)
	cs, ce, ok2 := parseHalfOpen(c, d)
	if ok1 && ok2 {
		return as.Before(ce) && cs.Before(ae)
	}
	return a < d && c < b
}

func parseHalfOpen(s, e string) (time.Time, time.Time, bool) {
	st, err1 := time.Parse(time.RFC3339, s)
	en, err2 := time.Parse(time.RFC3339, e)
	if err1 != nil || err2 != nil || !st.Before(en) {
		return time.Time{}, time.Time{}, false
	}
	return st.UTC(), en.UTC(), true
}

// maintenanceBlock returns the overlapping maintenance window (if any) that
// forbids locking [ws,we) on the given line (empty LineID = factory-wide).
// Maintenance windows live in the M2 state (domain.M2State.MaintenanceWindows).
func maintenanceBlock(st *domain.M2State, lineID, ws, we string) (start, end string, found bool) {
	for _, mw := range st.MaintenanceWindows {
		if mw.Status != maintPlanned && mw.Status != maintActive {
			continue
		}
		if mw.LineID != "" && mw.LineID != lineID {
			continue
		}
		s, e, ok := overlapInterval(ws, we, mw.WindowStart, mw.WindowEnd)
		if ok {
			return s, e, true
		}
	}
	return "", "", false
}

func overlapInterval(a, b, c, d string) (start, end string, ok bool) {
	as, ae, ok1 := parseHalfOpen(a, b)
	cs, ce, ok2 := parseHalfOpen(c, d)
	if !ok1 || !ok2 {
		return "", "", false
	}
	s, e := as, ae
	if cs.After(s) {
		s = cs
	}
	if ce.Before(e) {
		e = ce
	}
	if !s.Before(e) {
		return "", "", false
	}
	return s.UTC().Format(time.RFC3339), e.UTC().Format(time.RFC3339), true
}

// reserveCore plans and applies the whole reservation set against st — atomically:
// every required window either fully locks or nothing changes.
func (s *Service) reserveCore(st *domain.M2State, m1 domain.M1State, actorID, now string, reqs []platform.CapacityRequest) ([]domain.Reservation, []domain.CapacityLedger, *platform.CapacityConflict, error) {
	// Phase 1: validate and plan every request without mutating st. Ledger deltas
	// are aggregated by (line, windowStart, windowEnd) so multiple service items /
	// shards that land on the same line+window coalesce into a single CapacityLedger
	// with a single Version bump (no duplicate ledger ids, no split occupancy).
	plans := make([]reservationPlan, 0, len(reqs))
	agg := map[string]*ledgerDelta{}
	for _, req := range reqs {
		plan, conflict, err := s.planReservation(st, m1, actorID, now, req, agg, "")
		if err != nil {
			return nil, nil, nil, err
		}
		if conflict != nil {
			return nil, nil, conflict, nil
		}
		plans = append(plans, plan)
		for i := range plan.ledgers {
			d := plan.ledgers[i]
			key := d.ledger.LineID + "|" + d.ledger.WindowStart + "|" + d.ledger.WindowEnd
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
	touched := []domain.CapacityLedger{}
	for _, d := range agg {
		if li, ok := findLedger(st, d.ledger.LineID, d.ledger.WindowStart, d.ledger.WindowEnd); ok {
			l := &st.CapacityLedgers[li]
			l.ReservedInputTps += d.deltaIn
			l.ReservedOutputTps += d.deltaOut
			l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
			l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
			l.Version++
			l.UpdatedAt = now
			l.ActorID = actorID
			touched = append(touched, *l)
		} else {
			l := d.ledger
			l.ReservedInputTps = d.deltaIn
			l.ReservedOutputTps = d.deltaOut
			l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
			l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
			l.Metadata = metadataOf(l.ID, 1, actorID, now)
			l.Version = 1
			st.CapacityLedgers = append(st.CapacityLedgers, l)
			touched = append(touched, l)
		}
	}
	sort.Slice(touched, func(i, j int) bool { return touched[i].ID < touched[j].ID })

	reservations := make([]domain.Reservation, 0, len(plans))
	for _, p := range plans {
		reservations = append(reservations, p.reservation)
	}
	return reservations, touched, nil, nil
}

// planReservation plans one windowed reservation (contract service item) without
// mutating st. `pending` holds in-flight reserved deltas already committed by
// sibling requests in the same call (or, for a Move, the net-freed source
// occupancy as NEGATIVE deltas) so availability is computed correctly. `skipID`
// is the reservation being relocated (non-empty for Move) whose own existing
// row must be ignored by the idempotency check.
func (s *Service) planReservation(st *domain.M2State, m1 domain.M1State, actorID, now string, req platform.CapacityRequest, pending map[string]*ledgerDelta, skipID string) (reservationPlan, *platform.CapacityConflict, error) {
	var empty reservationPlan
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
	// reservation that is still locked/active is returned as-is. A Move must skip
	// its own row so a same-window relocation plans a fresh (netted) allocation.
	if i, ok := findReservation(st, req.ContractID, req.ServiceItemID, ws, we); ok {
		if st.Reservations[i].ID != skipID {
			r := st.Reservations[i]
			if r.Status == reservationLocked || r.Status == reservationActive {
				return reservationPlan{reservation: r, existing: true}, nil, nil
			}
		}
	}

	caps := buildLineCaps(m1, ws, we)
	required := platform.CapacityVector{InputTps: req.InputTps, OutputTps: req.OutputTps}

	if len(caps) == 0 {
		return empty, conflictFor(ws, we, required, platform.CapacityVector{}, required), nil
	}

	// Available per line, excluding lines blocked by maintenance, and accounting
	// for already-reserved + pending deltas.
	type avail struct {
		c        lineCap
		availIn  int64
		availOut int64
		blocked  bool
		bStart   string
		bEnd     string
	}
	avails := make([]avail, 0, len(caps))
	var maintStart, maintEnd string
	haveMaint := false
	for _, c := range caps {
		if ms, me, ok := maintenanceBlock(st, c.line.ID, ws, we); ok {
			if !haveMaint {
				maintStart, maintEnd, haveMaint = ms, me, true
			}
			avails = append(avails, avail{c: c, blocked: true, bStart: ms, bEnd: me})
			continue
		}
		committedIn, committedOut := c.in, c.out
		reservedIn, reservedOut := int64(0), int64(0)
		key := c.line.ID + "|" + ws + "|" + we
		if p, ok := pending[key]; ok {
			reservedIn, reservedOut = p.deltaIn, p.deltaOut
		}
		if i, ok := findLedger(st, c.line.ID, ws, we); ok {
			l := st.CapacityLedgers[i]
			committedIn, committedOut = l.CommittedInputTps, l.CommittedOutputTps
			reservedIn = l.ReservedInputTps + reservedIn
			reservedOut = l.ReservedOutputTps + reservedOut
		}
		availIn := committedIn - reservedIn
		availOut := committedOut - reservedOut
		if availIn < 0 {
			availIn = 0
		}
		if availOut < 0 {
			availOut = 0
		}
		avails = append(avails, avail{c: c, availIn: availIn, availOut: availOut})
	}

	var totalAvailIn, totalAvailOut int64
	for _, a := range avails {
		totalAvailIn += a.availIn
		totalAvailOut += a.availOut
	}

	shortIn := req.InputTps - totalAvailIn
	shortOut := req.OutputTps - totalAvailOut
	if shortIn > 0 || shortOut > 0 {
		if haveMaint {
			// Maintenance conflict: report the maintenance overlap interval and the
			// shortfall, without occupying anything.
			avail := platform.CapacityVector{InputTps: totalAvailIn, OutputTps: totalAvailOut}
			short := platform.CapacityVector{InputTps: max0(shortIn), OutputTps: max0(shortOut)}
			return empty, conflictFor(maintStart, maintEnd, required, avail, short), nil
		}
		avail := platform.CapacityVector{InputTps: totalAvailIn, OutputTps: totalAvailOut}
		short := platform.CapacityVector{InputTps: max0(shortIn), OutputTps: max0(shortOut)}
		return empty, conflictFor(ws, we, required, avail, short), nil
	}

	// Proportional sharding across qualified (non-blocked) lines.
	slices := []domain.CapacitySlice{}
	deltas := make([]ledgerDelta, 0, len(avails))
	totalIn, totalOut := int64(0), int64(0)
	for _, a := range avails {
		if a.blocked {
			continue
		}
		totalIn += a.availIn
		totalOut += a.availOut
	}
	// reservation id is deterministic on the logical key for replay stability.
	resID := stableID("res", req.ContractID, req.ServiceItemID, ws, we)

	// allocate input/output proportionally; distribute rounding remainders.
	allocIn := make([]int64, len(avails))
	allocOut := make([]int64, len(avails))
	remainderIn, remainderOut := req.InputTps, req.OutputTps
	for i, a := range avails {
		if a.blocked || totalIn == 0 || totalOut == 0 {
			continue
		}
		allocIn[i] = req.InputTps * a.availIn / totalIn
		allocOut[i] = req.OutputTps * a.availOut / totalOut
		remainderIn -= allocIn[i]
		remainderOut -= allocOut[i]
	}
	// give remainders to the first non-blocked line (both dims).
	for i := range avails {
		if avails[i].blocked {
			continue
		}
		if remainderIn > 0 {
			allocIn[i] += remainderIn
			remainderIn = 0
		}
		if remainderOut > 0 {
			allocOut[i] += remainderOut
			remainderOut = 0
		}
		break
	}

	sliceIDs := []string{}
	for i, a := range avails {
		if a.blocked || allocIn[i] == 0 && allocOut[i] == 0 {
			continue
		}
		ledgerID := stableID("led", a.c.line.ID, ws, we)
		sliceID := stableID("slc", ledgerID, resID, a.c.line.ID)
		slice := domain.CapacitySlice{
			Metadata:    metadataOf(sliceID, 1, actorID, now),
			LedgerID:    ledgerID,
			LineID:      a.c.line.ID,
			WindowStart: ws,
			WindowEnd:   we,
			InputTps:    allocIn[i],
			OutputTps:   allocOut[i],
			State:       sliceLocked,
			Version:     1,
		}
		slices = append(slices, slice)
		sliceIDs = append(sliceIDs, sliceID)
		// ledger delta
		if idx, ok := findLedger(st, a.c.line.ID, ws, we); ok {
			l := st.CapacityLedgers[idx]
			deltas = append(deltas, ledgerDelta{ledger: l, index: idx, deltaIn: allocIn[i], deltaOut: allocOut[i]})
		} else {
			deltas = append(deltas, ledgerDelta{
				ledger: domain.CapacityLedger{
					Metadata:           metadataOf(ledgerID, 1, actorID, now),
					LineID:             a.c.line.ID,
					WindowStart:        ws,
					WindowEnd:          we,
					CertifiedInputTps:  a.c.in,
					CommittedInputTps:  a.c.in,
					CertifiedOutputTps: a.c.out,
					CommittedOutputTps: a.c.out,
				},
				index:    -1,
				deltaIn:  allocIn[i],
				deltaOut: allocOut[i],
			})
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

func conflictFor(start, end string, required, available, shortfall platform.CapacityVector) *platform.CapacityConflict {
	return &platform.CapacityConflict{Start: start, End: end, Required: required, Available: available, Shortfall: shortfall}
}

func max0(v int64) int64 {
	if v < 0 {
		return 0
	}
	return v
}

func findReservation(st *domain.M2State, contractID, serviceItemID, ws, we string) (int, bool) {
	for i := range st.Reservations {
		r := st.Reservations[i]
		if r.ContractID == contractID && r.ServiceItemID == serviceItemID && r.WindowStart == ws && r.WindowEnd == we {
			return i, true
		}
	}
	return -1, false
}

// releaseCore frees every lock under a contract (reservations → released, slices
// → idle, ledger reserved decremented). Decrements are aggregated per
// (line, windowStart, windowEnd) so a ledger shared by multiple service items /
// slices is released on a single net settlement and Version bumps exactly once.
// Returns the released reservations and the touched ledgers for event emission.
func (s *Service) releaseCore(st *domain.M2State, contractID, actorID, now string) ([]domain.Reservation, []domain.CapacityLedger, error) {
	released := []domain.Reservation{}
	agg := map[string]*ledgerDelta{}
	for i := range st.Reservations {
		r := &st.Reservations[i]
		if r.ContractID != contractID {
			continue
		}
		if r.Status == reservationReleased {
			continue
		}
		r.Status = reservationReleased
		r.Version++
		r.UpdatedAt = now
		r.ActorID = actorID
		// flip slices to idle and aggregate the ledger decrements (negative deltas)
		for _, sid := range r.SliceIDs {
			for j := range st.CapacitySlices {
				sl := &st.CapacitySlices[j]
				if sl.ID != sid {
					continue
				}
				sl.State = sliceIdle
				sl.UpdatedAt = now
				sl.ActorID = actorID
				key := sl.LineID + "|" + sl.WindowStart + "|" + sl.WindowEnd
				p, ok := agg[key]
				if !ok {
					p = &ledgerDelta{}
					agg[key] = p
				}
				p.ledger.LineID = sl.LineID
				p.ledger.WindowStart = sl.WindowStart
				p.ledger.WindowEnd = sl.WindowEnd
				p.deltaIn -= sl.InputTps
				p.deltaOut -= sl.OutputTps
			}
		}
		released = append(released, *r)
	}
	touched := []domain.CapacityLedger{}
	for _, d := range agg {
		li, ok := findLedger(st, d.ledger.LineID, d.ledger.WindowStart, d.ledger.WindowEnd)
		if !ok {
			continue
		}
		l := &st.CapacityLedgers[li]
		l.ReservedInputTps += d.deltaIn
		l.ReservedOutputTps += d.deltaOut
		l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
		l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
		l.Version++
		l.UpdatedAt = now
		l.ActorID = actorID
		touched = append(touched, *l)
	}
	sort.Slice(touched, func(i, j int) bool { return touched[i].ID < touched[j].ID })
	return released, touched, nil
}

// moveCore relocates a reservation's whole allocation to a new window as one unit:
// validate first (against current state), or return a conflict leaving the old
// allocation untouched.
func (s *Service) moveCore(st *domain.M2State, m1 domain.M1State, reservationID, actorID, now string, newWS, newWE string) (domain.Reservation, []domain.CapacityLedger, *platform.CapacityConflict, error) {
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

	// Net the source occupancy (this reservation's own slices) as NEGATIVE freed
	// deltas per ledger, so a same-ledger relocation does not double-count the old
	// occupation as unavailable, nor re-add it after the switch.
	freed := map[string]*ledgerDelta{}
	for _, sid := range r.SliceIDs {
		for _, sl := range st.CapacitySlices {
			if sl.ID != sid {
				continue
			}
			key := sl.LineID + "|" + sl.WindowStart + "|" + sl.WindowEnd
			d, ok := freed[key]
			if !ok {
				d = &ledgerDelta{}
				freed[key] = d
			}
			d.ledger.LineID = sl.LineID
			d.ledger.WindowStart = sl.WindowStart
			d.ledger.WindowEnd = sl.WindowEnd
			d.deltaIn -= sl.InputTps
			d.deltaOut -= sl.OutputTps
		}
	}

	req := platform.CapacityRequest{
		ContractID:    r.ContractID,
		ServiceItemID: r.ServiceItemID,
		WindowStart:   newWS,
		WindowEnd:     newWE,
		InputTps:      r.LockedInputTps,
		OutputTps:     r.LockedOutputTps,
	}
	// Validate the whole target allocation first (no mutation); the freed deltas
	// release this reservation's own occupancy so it can re-place itself.
	plan, conflict, err := s.planReservation(st, m1, actorID, now, req, freed, reservationID)
	if err != nil {
		return zero, nil, nil, err
	}
	if conflict != nil {
		return zero, nil, conflict, nil
	}

	// De-duplicate new slice ids (consecutive moves back to the same window would
	// re-derive an id already present as an idle slice from a previous allocation).
	used := map[string]bool{}
	for _, sl := range st.CapacitySlices {
		used[sl.ID] = true
	}
	for i := range plan.slices {
		base := plan.slices[i].ID
		n := 1
		for used[plan.slices[i].ID] {
			plan.slices[i].ID = base + "-" + strconv.Itoa(n)
			n++
		}
		used[plan.slices[i].ID] = true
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
	netDeltas := map[string]*ledgerDelta{}
	for k, d := range freed {
		netDeltas[k] = d
	}
	for _, d := range plan.ledgers {
		key := d.ledger.LineID + "|" + d.ledger.WindowStart + "|" + d.ledger.WindowEnd
		nd, ok := netDeltas[key]
		if !ok {
			nd = &ledgerDelta{}
			netDeltas[key] = nd
		}
		nd.ledger = d.ledger // for brand-new target ledgers, plan.ledger carries committed
		nd.deltaIn += d.deltaIn
		nd.deltaOut += d.deltaOut
	}
	for _, nd := range netDeltas {
		if nd.deltaIn == 0 && nd.deltaOut == 0 {
			continue
		}
		if li, ok := findLedger(st, nd.ledger.LineID, nd.ledger.WindowStart, nd.ledger.WindowEnd); ok {
			l := &st.CapacityLedgers[li]
			l.ReservedInputTps += nd.deltaIn
			l.ReservedOutputTps += nd.deltaOut
			l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
			l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
			l.Version++
			l.UpdatedAt = now
			l.ActorID = actorID
			touched = append(touched, *l)
		} else {
			l := nd.ledger
			l.ReservedInputTps = nd.deltaIn
			l.ReservedOutputTps = nd.deltaOut
			l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
			l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
			l.Metadata = metadataOf(l.ID, 1, actorID, now)
			l.Version = 1
			st.CapacityLedgers = append(st.CapacityLedgers, l)
			touched = append(touched, l)
		}
	}

	// Append the new slices and update the reservation.
	st.CapacitySlices = append(st.CapacitySlices, plan.slices...)
	newSliceIDs := make([]string, 0, len(plan.slices))
	for _, sl := range plan.slices {
		newSliceIDs = append(newSliceIDs, sl.ID)
	}
	r.WindowStart = newWS
	r.WindowEnd = newWE
	r.SliceIDs = newSliceIDs
	r.Version++
	r.UpdatedAt = now
	r.ActorID = actorID
	st.Reservations[idx] = r
	return r, touched, nil, nil
}

// releaseReservation releases exactly one reservation at index (used by Move) and
// returns the touched ledgers it decremented. It does not touch the reservation's
// own status fields beyond marking released.
func (s *Service) releaseReservation(st *domain.M2State, idx int, actorID, now string) ([]domain.CapacityLedger, error) {
	r := &st.Reservations[idx]
	touchedMap := map[int]*domain.CapacityLedger{}
	for _, sid := range r.SliceIDs {
		for j := range st.CapacitySlices {
			sl := &st.CapacitySlices[j]
			if sl.ID != sid {
				continue
			}
			sl.State = sliceIdle
			sl.UpdatedAt = now
			sl.ActorID = actorID
			if li, ok := findLedger(st, sl.LineID, sl.WindowStart, sl.WindowEnd); ok {
				l := &st.CapacityLedgers[li]
				l.ReservedInputTps -= sl.InputTps
				l.ReservedOutputTps -= sl.OutputTps
				l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
				l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
				l.Version++
				l.UpdatedAt = now
				l.ActorID = actorID
				touchedMap[li] = l
			}
		}
	}
	touched := []domain.CapacityLedger{}
	keys := make([]int, 0, len(touchedMap))
	for k := range touchedMap {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	for _, k := range keys {
		touched = append(touched, *touchedMap[k])
	}
	return touched, nil
}

// ---- error helpers ----

type planningError struct {
	msg string
}

func (e planningError) Error() string { return e.msg }

func errBadWindow(msg string) error { return planningError{msg} }
func errNotFound(msg string) error  { return planningError{msg} }

// decimal helpers for T08 extra cost (factory-borne, no risk surcharge).

func rat(str string) *big.Rat {
	r, ok := new(big.Rat).SetString(str)
	if !ok {
		return new(big.Rat)
	}
	return r
}

func ratString(r *big.Rat) string {
	if r == nil {
		return "0"
	}
	return r.FloatString(4)
}
