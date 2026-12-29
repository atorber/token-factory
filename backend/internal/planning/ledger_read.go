package planning

import (
	"net/http"
	"sort"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/v21"
)

// ============ Capacity ledger read surface (A-CONTRACTS §3.5 frozen routes) ============
//
// The read surface outputs ONE shape: the per-window dual-dimension CapacityPoint
// (C committed / L locked / S sellable / gap) derived from the CapacityLedger and
// the current supply. S=max(C−L,0) and gap=max(L−C,0) are clamped and columnar —
// the ledger's signed Surplus field no longer carries a negative gap (DIFF-1).
// Mixed and split lines are reported per line with their own load type and are
// never summed across types (DIFF-5).
//
// Routes (specific literals; they do not overlap M1's
// GET /api/v2/capacity/lines/{id}):
//   GET /api/v2/capacity/ledgers?lineId&windowStart&windowEnd
//   GET /api/v2/capacity/ledgers/{ledgerId}
//   GET /api/v2/capacity/ledgers/{ledgerId}/slices
//   GET /api/v2/capacity/supply?lineId&windowStart&windowEnd  (per-supply windows,
//       split at maintenance boundaries; also the preview a lock binds its
//       supplyVersion to)

// ledgerPoint is a CapacityPoint plus the provenance a reader needs to tell an
// authoritative value from a display fallback.
type ledgerPoint struct {
	v21.CapacityPoint
	LedgerID      string `json:"ledgerId,omitempty"`
	SupplyID      string `json:"supplyId"`
	SupplyVersion string `json:"supplyVersion"`
	Eligible      bool   `json:"eligible"`
	// Authoritative=true: C comes from a certified capacity snapshot covering the
	// window (maintenance deducted). false: no current snapshot covers the window,
	// so the numbers are a display of stored values and are NOT sellable.
	Authoritative      bool   `json:"authoritative"`
	AuthoritativeNote  string `json:"authoritativeNote,omitempty"`
	BlockedByMaint     bool   `json:"blockedByMaintenance"`
	BottleneckBudgetID string `json:"bottleneckBudgetId,omitempty"`
	ReservedInputTps   int64  `json:"reservedInputTps"` // ledger column (signed Surplus source)
	ReservedOutputTps  int64  `json:"reservedOutputTps"`
	SurplusInputTps    int64  `json:"surplusInputTps"` // legacy signed field, for V2.0 readers
	SurplusOutputTps   int64  `json:"surplusOutputTps"`
	Version            uint64 `json:"version"`
}

// ledgerPointOf derives the point of one ledger (pure, no D qualifier). Callers
// inside a Service method should use s.ledgerPointOf so a D-track eligibility
// snapshot is honoured.
func ledgerPointOf(st *domain.M2State, m1 domain.M1State, l domain.CapacityLedger) ledgerPoint {
	return pointFromSupply(st, m1, l, deriveWriteSupply(st, m1, l.LineID, l.WindowStart, l.WindowEnd))
}

// ledgerPointOf is the D-qualified variant used by the Service read endpoints.
func (s *Service) ledgerPointOf(st *domain.M2State, m1 domain.M1State, l domain.CapacityLedger) ledgerPoint {
	return pointFromSupply(st, m1, l, s.deriveWriteSupply(st, m1, l.LineID, l.WindowStart, l.WindowEnd))
}

// pointFromSupply assembles a ledger point from a pre-derived write supply.
func pointFromSupply(st *domain.M2State, m1 domain.M1State, l domain.CapacityLedger, sup writeSupply) ledgerPoint {
	w := sup.window
	p := ledgerPoint{
		SupplyID: l.LineID, SupplyVersion: w.Version, Eligible: w.Eligible && !sup.blocked,
		BlockedByMaint: sup.blocked,
		LedgerID:       l.ID, Version: l.Version,
		ReservedInputTps: l.ReservedInputTps, ReservedOutputTps: l.ReservedOutputTps,
		SurplusInputTps: l.SurplusInputTps, SurplusOutputTps: l.SurplusOutputTps,
	}
	if w.Feasible != nil {
		// Authoritative: certified snapshot covers the window.
		p.Authoritative = true
	} else {
		// No current certified snapshot: show the stored committed value as a
		// non-authoritative display. It is never sellable on the write path.
		w.CommittedInputTps, w.CommittedOutputTps = l.CommittedInputTps, l.CommittedOutputTps
		p.AuthoritativeNote = "当前时窗无核定容量快照，数值为历史台账展示值，不可售"
	}
	if !w.Eligible {
		w.CommittedInputTps, w.CommittedOutputTps = 0, 0
	}
	w.LockedInputTps = l.ReservedInputTps
	w.LockedOutputTps = l.ReservedOutputTps
	oin, oout := overlapLocked(st, l.LineID, l.WindowStart, l.WindowEnd, "")
	w.LockedInputTps += oin
	w.LockedOutputTps += oout
	p.CapacityPoint = w.Point()
	p.LineID = l.LineID
	if ln, ok := findLine(m1, l.LineID); ok {
		p.LoadType = ln.Topology
	}
	if !p.Authoritative {
		// A display fallback is never presented as sellable.
		p.SellableInputTps, p.SellableOutputTps = 0, 0
	}
	return p
}

// supplyPoint derives the point of one supply window that has no ledger yet
// (preview / planning): C from the certified snapshot, L from live locks.
func supplyPointOf(st *domain.M2State, m1 domain.M1State, sup writeSupply) ledgerPoint {
	w := sup.window
	p := ledgerPoint{
		SupplyID: w.SupplyID, SupplyVersion: w.Version, Eligible: w.Eligible && !sup.blocked,
		BlockedByMaint: sup.blocked, Authoritative: true,
	}
	if li, ok := findLedger(st, w.SupplyID, w.Start, w.End); ok {
		l := st.CapacityLedgers[li]
		w.LockedInputTps, w.LockedOutputTps = l.ReservedInputTps, l.ReservedOutputTps
		p.LedgerID, p.Version = l.ID, l.Version
		p.ReservedInputTps, p.ReservedOutputTps = l.ReservedInputTps, l.ReservedOutputTps
		p.SurplusInputTps, p.SurplusOutputTps = l.SurplusInputTps, l.SurplusOutputTps
	}
	oin, oout := overlapLocked(st, w.SupplyID, w.Start, w.End, "")
	w.LockedInputTps += oin
	w.LockedOutputTps += oout
	p.CapacityPoint = w.Point()
	p.LineID, p.LoadType = sup.line.ID, sup.line.Topology
	return p
}

// ledgerEventPayload is the capacity event body: the ledger's point plus supply
// provenance (§2.3: ReservationLocked / CapacityLocked / … carry supplyVersion
// and eligible).
func ledgerEventPayload(st *domain.M2State, m1 domain.M1State, l domain.CapacityLedger) map[string]any {
	p := ledgerPointOf(st, m1, l)
	return map[string]any{
		"lineId":             l.LineID,
		"windowStart":        l.WindowStart,
		"windowEnd":          l.WindowEnd,
		"supplyId":           p.SupplyID,
		"supplyVersion":      p.SupplyVersion,
		"eligible":           p.Eligible,
		"committedInputTps":  p.CommittedInputTps,
		"committedOutputTps": p.CommittedOutputTps,
		"sellableInputTps":   p.SellableInputTps,
		"sellableOutputTps":  p.SellableOutputTps,
		"gapInputTps":        p.GapInputTps,
		"gapOutputTps":       p.GapOutputTps,
	}
}

// rejectionResult renders a lock rejection as a commit result.
func rejectionResult(rej *LockRejection, traceID string) platform.Result {
	return platform.Result{Status: RejectionStatus(rej), Body: marshalBody(errorBody(rej.Code, RejectionMessage(rej), traceID, false, RejectionDetails(rej)))}
}

// ---- handlers ----

func (s *Service) handleListLedgerPoints(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	lineID := r.URL.Query().Get("lineId")
	ws, we := r.URL.Query().Get("windowStart"), r.URL.Query().Get("windowEnd")
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var m1 domain.M1State
	var m2 domain.M2State
	s.db.ReadM2(func(st domain.M2State) { m2 = st })
	m1 = s.readM1()
	items := make([]ledgerPoint, 0)
	for _, l := range m2.CapacityLedgers {
		if lineID != "" && l.LineID != lineID {
			continue
		}
		if ws != "" && we != "" && !intervalOverlap(l.WindowStart, l.WindowEnd, ws, we) {
			continue
		}
		items = append(items, withBudgetLabel(s.ledgerPointOf(&m2, m1, l), l.LineID, s))
	}
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(x ledgerPoint) string { return x.WindowStart },
		func(x ledgerPoint) string { return x.LedgerID })
	writeList(w, page, next)
}

func (s *Service) handleGetLedgerPoint(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("ledgerId")
	var m1 domain.M1State
	var m2 domain.M2State
	s.db.ReadM2(func(st domain.M2State) { m2 = st })
	for _, l := range m2.CapacityLedgers {
		if l.ID == id {
			m1 = s.readM1()
			writeJSON(w, http.StatusOK, withBudgetLabel(s.ledgerPointOf(&m2, m1, l), l.LineID, s))
			return
		}
	}
	writeAPIError(w, http.StatusNotFound, CodeNotFound, "产能台账不存在", newTrace(), false, nil)
}

func (s *Service) handleListLedgerSlices(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("ledgerId")
	var items []domain.CapacitySlice
	s.db.ReadM2(func(st domain.M2State) {
		items = make([]domain.CapacitySlice, 0)
		for _, sl := range st.CapacitySlices {
			if sl.LedgerID == id {
				items = append(items, sl)
			}
		}
	})
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(x domain.CapacitySlice) string { return x.CreatedAt },
		func(x domain.CapacitySlice) string { return x.ID })
	writeList(w, page, next)
}

// handleListSupply is the per-supply preview: every window is split at the
// maintenance boundaries that fall inside it (left-closed, right-open), so a
// maintained sub-window shows its own deducted C instead of being averaged in.
func (s *Service) handleListSupply(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	lineID := r.URL.Query().Get("lineId")
	ws, we := r.URL.Query().Get("windowStart"), r.URL.Query().Get("windowEnd")
	if (ws == "") != (we == "") {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "windowStart 与 windowEnd 须同时提供", newTrace(), false, nil)
		return
	}
	var m1 domain.M1State
	var m2 domain.M2State
	s.db.ReadM2(func(st domain.M2State) { m2 = st })
	m1 = s.readM1()

	bounds := map[string]bool{}
	if ws != "" {
		bounds[ws], bounds[we] = true, true
	}
	for _, mw := range m2.MaintenanceWindows {
		if mw.Status != maintPlanned && mw.Status != maintActive {
			continue
		}
		if lineID != "" && mw.LineID != "" && mw.LineID != lineID {
			continue
		}
		if ws == "" || intervalOverlap(mw.WindowStart, mw.WindowEnd, ws, we) {
			bounds[mw.WindowStart], bounds[mw.WindowEnd] = true, true
		}
	}
	for _, ln := range m1.Lines {
		if lineID != "" && ln.ID != lineID {
			continue
		}
		for _, snap := range m1.CapacitySnapshots {
			if snap.LineID != ln.ID {
				continue
			}
			if ws != "" && !intervalOverlap(snap.Start, snap.End, ws, we) {
				continue
			}
			bounds[snap.Start], bounds[snap.End] = true, true
		}
	}
	edges := make([]string, 0, len(bounds))
	for b := range bounds {
		edges = append(edges, b)
	}
	sort.Strings(edges)

	items := make([]ledgerPoint, 0)
	for _, ln := range m1.Lines {
		if lineID != "" && ln.ID != lineID {
			continue
		}
		for i := 0; i+1 < len(edges); i++ {
			a, b := edges[i], edges[i+1]
			if ws != "" && (a < ws || b > we) {
				continue
			}
			sup := s.deriveWriteSupply(&m2, m1, ln.ID, a, b)
			if sup.window.Feasible == nil {
				continue // no certified capacity over this window
			}
			items = append(items, withBudgetLabel(supplyPointOf(&m2, m1, sup), sup.line.ID, s))
		}
	}
	writeList(w, items, "")
}

func withBudgetLabel(p ledgerPoint, lineID string, s *Service) ledgerPoint {
	p.BottleneckBudgetID, _ = s.BottleneckBudgetOf(lineID)
	if id := s.missingBudgetOf[lineID]; id != "" {
		p.Eligible = false
		p.Authoritative = false
		p.AuthoritativeNote = "共享瓶颈预算未声明: " + id
		p.SellableInputTps, p.SellableOutputTps = 0, 0
	}
	return p
}

// RejectionStatus is the HTTP status of a lock rejection on the V2.1 write
// surface (§2.4): CAPACITY_CONFLICT and NOT_ELIGIBLE 422 (the V2.0 planning
// status for a capacity conflict), SUPPLY_VERSION_STALE and SELLABLE_ZERO 409.
func RejectionStatus(rej *LockRejection) int {
	switch rej.Code {
	case v21.CodeCapacityConflict, v21.CodeNotEligible:
		return http.StatusUnprocessableEntity
	}
	return http.StatusConflict
}

// RejectionMessage is the caller-facing message of a lock rejection.
func RejectionMessage(rej *LockRejection) string {
	if rej.Code == v21.CodeCapacityConflict {
		return "产能不足，最早冲突窗口"
	}
	return rej.Reason
}

// RejectionDetails carries the structured details: the conflict window for a
// CAPACITY_CONFLICT, and the supply the caller must re-preview against.
func RejectionDetails(rej *LockRejection) map[string]any {
	details := map[string]any{}
	if rej.Conflict != nil {
		details = conflictDetails(rej.Conflict)
	}
	if rej.MissingBottleneckBudgetID != "" {
		details["reason"] = rej.Reason
		details["bottleneckId"] = rej.MissingBottleneckBudgetID
	}
	if rej.SupplyID != "" {
		details["supplyId"] = rej.SupplyID
	}
	if rej.SupplyVersion != "" && rej.Code != v21.CodeCapacityConflict {
		details["currentSupplyVersion"] = rej.SupplyVersion
	}
	return details
}

// LedgerSupply returns the supply version and eligibility a ledger's window is
// currently committed against (event provenance).
func LedgerSupply(st *domain.M2State, m1 domain.M1State, l domain.CapacityLedger) (string, bool) {
	sup := deriveWriteSupply(st, m1, l.LineID, l.WindowStart, l.WindowEnd)
	return sup.window.Version, sup.window.Eligible && !sup.blocked
}
