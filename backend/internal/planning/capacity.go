package planning

import (
	"context"
	"math/big"
	"sort"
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

// Reserve implements platform.CapacityLocker.Reserve (no version/line binding).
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

// reserveRequest is a planning-internal lock request: the platform.CapacityRequest
// plus an optional stable-supply binding (lineId) and previewed supply version
// (C2/C3 re-verification).
type reserveRequest struct {
	req           platform.CapacityRequest
	lineID        string // optional stable supplyId binding (target one supply line)
	supplyVersion string // optional previewed supply version to re-verify in-commit
}

func toRichReqs(reqs []platform.CapacityRequest) []reserveRequest {
	out := make([]reserveRequest, len(reqs))
	for i, r := range reqs {
		out[i] = reserveRequest{req: r}
	}
	return out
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
