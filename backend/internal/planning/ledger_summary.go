package planning

import (
	"net/http"

	"token-factory/internal/domain"
)

// capacitySummary is the deduplicated summary of one window (R23: 摘要要求同一
// 负载口径; every supply below shares the Token/s unit). C and L are summed over
// the DISTINCT supplies (one row per stable supplyId, whatever the number of
// products / endpoints bound to it), then S and gap are clamped on the sums.
// Netting on the sums is what R24 shows for a fault: supply 4 units, committed
// 7 units, shortfall 3 units, nothing left to sell — the guarantee that can move
// to another supply nets against that supply's remaining room. bySupply keeps the
// per-supply points, where the guarantee still sitting on the failed supply is
// listed with its own gap.
type capacitySummary struct {
	WindowStart  string        `json:"windowStart"`
	WindowEnd    string        `json:"windowEnd"`
	CommittedIn  int64         `json:"committedInputTps"`
	LockedIn     int64         `json:"lockedInputTps"`
	SellableIn   int64         `json:"sellableInputTps"`
	GapIn        int64         `json:"gapInputTps"`
	CommittedOut int64         `json:"committedOutputTps"`
	LockedOut    int64         `json:"lockedOutputTps"`
	SellableOut  int64         `json:"sellableOutputTps"`
	GapOut       int64         `json:"gapOutputTps"`
	BySupply     []ledgerPoint `json:"bySupply"`
}

// handleCapacitySummary answers GET /api/v2/capacity/summary?windowStart&windowEnd.
func (s *Service) handleCapacitySummary(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	ws, we := r.URL.Query().Get("windowStart"), r.URL.Query().Get("windowEnd")
	if ws == "" || we == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "windowStart、windowEnd 必填", newTrace(), false, nil)
		return
	}
	var m1 domain.M1State
	var m2 domain.M2State
	s.db.ReadM2(func(st domain.M2State) { m2 = st })
	m1 = s.readM1()

	summary := capacitySummary{WindowStart: ws, WindowEnd: we, BySupply: []ledgerPoint{}}
	var comparableIn, comparableOut int64
	for _, ln := range m1.Lines {
		sup := s.deriveWriteSupply(&m2, m1, ln.ID, ws, we)
		if sup.window.Feasible == nil && !supplyHoldsLocks(&m2, ln.ID, ws, we) {
			continue // no certified capacity and nothing locked: not part of the window
		}
		p := withBudgetLabel(supplyPointOf(&m2, m1, sup), ln.ID, s)
		p.WindowStart, p.WindowEnd = ws, we
		if sup.blocked {
			// Maintenance already deducted C to 0 over this span.
			p.SellableInputTps, p.SellableOutputTps = 0, 0
		}
		summary.BySupply = append(summary.BySupply, p)
		if s.missingBudgetOf[ln.ID] == "" {
			comparableIn += p.CommittedInputTps - p.LockedInputTps
			comparableOut += p.CommittedOutputTps - p.LockedOutputTps
		}
		summary.CommittedIn += p.CommittedInputTps
		summary.CommittedOut += p.CommittedOutputTps
		summary.LockedIn += p.LockedInputTps
		summary.LockedOut += p.LockedOutputTps
	}
	summary.SellableIn = max0(comparableIn)
	summary.SellableOut = max0(comparableOut)
	summary.GapIn = max0(summary.LockedIn - summary.CommittedIn)
	summary.GapOut = max0(summary.LockedOut - summary.CommittedOut)
	writeJSON(w, http.StatusOK, summary)
}

// supplyHoldsLocks reports whether a supply has a live lock overlapping the window.
func supplyHoldsLocks(st *domain.M2State, lineID, ws, we string) bool {
	for i := range st.Reservations {
		r := st.Reservations[i]
		if r.Status == reservationReleased || !intervalOverlap(r.WindowStart, r.WindowEnd, ws, we) {
			continue
		}
		for _, sid := range r.SliceIDs {
			for _, sl := range st.CapacitySlices {
				if sl.ID == sid && sl.LineID == lineID && (sl.State == sliceLocked || sl.State == sliceGuaranteed) {
					return true
				}
			}
		}
	}
	return false
}
