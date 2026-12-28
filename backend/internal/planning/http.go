package planning

import (
	"net/http"
	"strings"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ============ HTTP handlers (M2-CONTRACTS §4.3) ============

// readM1 returns a committed M1 copy when the M1 store is wired (nil-safe).
func (s *Service) readM1() domain.M1State {
	var m1 domain.M1State
	if s.m1 != nil {
		s.m1.ReadM1(func(m domain.M1State) { m1 = m })
	}
	return m1
}

// ---- POST /api/v2/plans/simulate (read-only) ----

func (s *Service) handleSimulatePlan(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "plan.read", factoryScope()); !ok {
		return
	}
	var in simulateInput
	if err := decodeStrict(r, &in); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if in.WindowStart == "" || in.WindowEnd == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "windowStart、windowEnd 必填", newTrace(), false, nil)
		return
	}
	m1 := s.readM1()
	var m2 domain.M2State
	s.db.ReadM2(func(st domain.M2State) { m2 = st })
	writeJSON(w, http.StatusOK, s.computeSimulate(m1, m2, in))
}

// ---- POST /api/v2/plans ----

func (s *Service) handleCreatePlan(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "plan.write", factoryScope()); !ok {
		return
	}
	var req struct {
		Name        string `json:"name"`
		Scenario    string `json:"scenario"`
		WindowStart string `json:"windowStart"`
		WindowEnd   string `json:"windowEnd"`
		Reason      string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Name) == "" || strings.TrimSpace(req.Scenario) == "" || strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "name、scenario、reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	subject, _ := s.subject(r)
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	op := platform.Operation{Scope: "planning:plan:" + subject, Key: idemKey, PayloadDigest: digest}

	res, err := s.db.CommitM2(r.Context(), op, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "plan.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := s.clock()
		plan := domain.Plan{
			Metadata:    metadataOf("pln-"+idemKey, 1, subject, now),
			Name:        strings.TrimSpace(req.Name),
			Scenario:    strings.TrimSpace(req.Scenario),
			WindowStart: req.WindowStart,
			WindowEnd:   req.WindowEnd,
			Status:      planStatusDraft,
		}
		st.Plans = append(st.Plans, plan)
		appendAudit(ident, now, subject, "plan.create", plan.ID, req.Reason, traceID, nil, plan)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(plan)}, nil
	})
	writeResult(w, res, err)
}

// ---- GET /api/v2/plans (list) ----

func (s *Service) handleListPlans(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "plan.read", factoryScope()); !ok {
		return
	}
	scenario := r.URL.Query().Get("scenario")
	status := r.URL.Query().Get("status")
	var items []domain.Plan
	s.db.ReadM2(func(st domain.M2State) {
		items = make([]domain.Plan, 0)
		for _, p := range st.Plans {
			if scenario != "" && p.Scenario != scenario {
				continue
			}
			if status != "" && p.Status != status {
				continue
			}
			items = append(items, p)
		}
	})
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(x domain.Plan) string { return x.CreatedAt },
		func(x domain.Plan) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/plans/{id} (detail) ----

func (s *Service) handleGetPlan(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "plan.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	var plan domain.Plan
	found := false
	s.db.ReadM2(func(st domain.M2State) {
		for _, p := range st.Plans {
			if p.ID == id {
				plan = p
				found = true
				break
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "plan 不存在", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

// ---- GET /api/v2/plans/{id}/supply-demand ----

func (s *Service) handleSupplyDemand(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "plan.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	var plan domain.Plan
	found := false
	s.db.ReadM2(func(st domain.M2State) {
		for _, p := range st.Plans {
			if p.ID == id {
				plan = p
				found = true
				break
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "plan 不存在", newTrace(), false, nil)
		return
	}
	ws := r.URL.Query().Get("windowStart")
	we := r.URL.Query().Get("windowEnd")
	if ws == "" {
		ws = plan.WindowStart
	}
	if we == "" {
		we = plan.WindowEnd
	}
	if ws == "" || we == "" {
		writeList(w, []domain.SupplyDemand{}, "")
		return
	}
	m1 := s.readM1()
	var m2 domain.M2State
	s.db.ReadM2(func(st domain.M2State) { m2 = st })
	sd := computeSupplyDemand(m1, m2, ws, we)
	sd.PlanID = id
	sd.Metadata = metadataOf("sd-"+id, 1, "", s.clock())
	writeList(w, []domain.SupplyDemand{sd}, "")
}

// ---- GET /api/v2/capacity (ledger list) ----

func (s *Service) handleListCapacity(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	lineID := r.URL.Query().Get("lineId")
	ws := r.URL.Query().Get("windowStart")
	we := r.URL.Query().Get("windowEnd")
	var items []domain.CapacityLedger
	s.db.ReadM2(func(st domain.M2State) {
		items = make([]domain.CapacityLedger, 0)
		for _, l := range st.CapacityLedgers {
			if lineID != "" && l.LineID != lineID {
				continue
			}
			if ws != "" && we != "" && !intervalOverlap(l.WindowStart, l.WindowEnd, ws, we) {
				continue
			}
			items = append(items, l)
		}
	})
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(x domain.CapacityLedger) string { return x.CreatedAt },
		func(x domain.CapacityLedger) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/capacity/maintenance ----

func (s *Service) handleListMaintenance(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	lineID := r.URL.Query().Get("lineId")
	var items []domain.MaintenanceWindow
	s.db.ReadM2(func(st domain.M2State) {
		items = make([]domain.MaintenanceWindow, 0)
		for _, mw := range st.MaintenanceWindows {
			if lineID != "" && mw.LineID != "" && mw.LineID != lineID {
				continue
			}
			items = append(items, mw)
		}
	})
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(x domain.MaintenanceWindow) string { return x.CreatedAt },
		func(x domain.MaintenanceWindow) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/capacity/{id}/slices ----
// NOTE: intentionally NOT registered — the UI path /api/v2/capacity/{id}/slices
// conflicts with the M1 capacity route GET /api/v2/capacity/lines/{id}
// (ambiguous wildcard overlap). Ledger slices remain reachable via
// GET /api/v2/reservations/{id}/slices and the reservation sliceIds. Reported to
// integration for a route renaming decision.

// ---- POST /api/v2/reservations (Reserve) ----

func (s *Service) handleReserve(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "reservation.write", factoryScope()); !ok {
		return
	}
	var req struct {
		ContractID    string `json:"contractId"`
		ServiceItemID string `json:"serviceItemId"`
		WindowStart   string `json:"windowStart"`
		WindowEnd     string `json:"windowEnd"`
		InputTps      int64  `json:"inputTps"`
		OutputTps     int64  `json:"outputTps"`
		LineID        string `json:"lineId"`        // optional: bind to one stable supply (supplyId)
		SupplyVersion string `json:"supplyVersion"` // optional: previewed supply version, re-verified in-commit
		Reason        string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.ContractID == "" || req.ServiceItemID == "" || req.WindowStart == "" || req.WindowEnd == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "contractId、serviceItemId、windowStart、windowEnd 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	subject, _ := s.subject(r)
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	op := platform.Operation{Scope: "planning:reservation:" + subject + ":POST", Key: idemKey, PayloadDigest: digest}

	m1 := s.readM1()
	// An idempotent replay returns the stored receipt without re-running the
	// command, so the previewed supply version is re-verified up front as well
	// (permission is re-verified by s.require); the in-commit check still runs
	// for every first execution.
	if req.LineID != "" && req.SupplyVersion != "" {
		var m2 domain.M2State
		s.db.ReadM2(func(st domain.M2State) { m2 = st })
		if rej := rejectStale(req.SupplyVersion, s.deriveWriteSupply(&m2, m1, req.LineID, req.WindowStart, req.WindowEnd)); rej != nil {
			writeResult(w, rejectionResult(rej, traceID), nil)
			return
		}
	}
	res, err := s.db.CommitM2(r.Context(), op, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "reservation.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := s.clock()
		before := reservationIDSet(st)
		reqs := []platform.CapacityRequest{{
			ContractID:    req.ContractID,
			ServiceItemID: req.ServiceItemID,
			WindowStart:   req.WindowStart,
			WindowEnd:     req.WindowEnd,
			InputTps:      req.InputTps,
			OutputTps:     req.OutputTps,
		}}
		reservations, touched, rej, err := s.reserveCoreBound(st, m1, subject, now, []reserveRequest{{
			req:           reqs[0],
			lineID:        req.LineID,
			supplyVersion: req.SupplyVersion,
		}})
		if err != nil {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, err.Error(), traceID, false, nil))}, nil
		}
		if rej != nil {
			return rejectionResult(rej, traceID), nil
		}
		for _, rv := range reservations {
			if before[rv.ID] {
				continue
			}
			version, eligible := ReservationSupply(st, m1, rv)
			tx.Emit(event(platform.Event{Type: "ReservationLocked", Payload: marshalBody(map[string]any{
				"contractId":      rv.ContractID,
				"serviceItemId":   rv.ServiceItemID,
				"windowStart":     rv.WindowStart,
				"windowEnd":       rv.WindowEnd,
				"lockedInputTps":  rv.LockedInputTps,
				"lockedOutputTps": rv.LockedOutputTps,
				"supplyVersion":   version,
				"eligible":        eligible,
			})}, rv.ID, rv.Version, now, traceID))
		}
		for _, l := range touched {
			payload := ledgerEventPayload(st, m1, l)
			payload["reservedInputTps"], payload["reservedOutputTps"] = l.ReservedInputTps, l.ReservedOutputTps
			tx.Emit(event(platform.Event{Type: "CapacityLocked", Payload: marshalBody(payload)}, l.ID, l.Version, now, traceID))
		}
		target := ""
		if len(reservations) > 0 {
			target = reservations[0].ID
		}
		appendAudit(ident, now, subject, "reservation.reserve", target, req.Reason, traceID, nil, reservations)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(map[string]any{"reservations": nonNilReservations(reservations)})}, nil
	})
	writeResult(w, res, err)
}

func reservationIDSet(st *domain.M2State) map[string]bool {
	out := map[string]bool{}
	for i := range st.Reservations {
		out[st.Reservations[i].ID] = true
	}
	return out
}

func nonNilReservations(r []domain.Reservation) []domain.Reservation {
	if r == nil {
		return []domain.Reservation{}
	}
	return r
}

func conflictDetails(c *platform.CapacityConflict) map[string]any {
	return map[string]any{
		"start":     c.Start,
		"end":       c.End,
		"required":  c.Required,
		"available": c.Available,
		"shortfall": c.Shortfall,
	}
}

// ---- GET /api/v2/reservations ----

func (s *Service) handleListReservations(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "reservation.read", factoryScope()); !ok {
		return
	}
	contractID := r.URL.Query().Get("contractId")
	status := r.URL.Query().Get("status")
	var items []domain.Reservation
	s.db.ReadM2(func(st domain.M2State) {
		items = make([]domain.Reservation, 0)
		for _, rv := range st.Reservations {
			if contractID != "" && rv.ContractID != contractID {
				continue
			}
			if status != "" && rv.Status != status {
				continue
			}
			items = append(items, rv)
		}
	})
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(x domain.Reservation) string { return x.CreatedAt },
		func(x domain.Reservation) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/reservations/{id} ----

func (s *Service) handleGetReservation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "reservation.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	var rv domain.Reservation
	found := false
	s.db.ReadM2(func(st domain.M2State) {
		for _, x := range st.Reservations {
			if x.ID == id {
				rv = x
				found = true
				break
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "reservation 不存在", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, rv)
}

// ---- GET /api/v2/reservations/{id}/slices ----

func (s *Service) handleListReservationSlices(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "reservation.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	var rv domain.Reservation
	found := false
	s.db.ReadM2(func(st domain.M2State) {
		for _, x := range st.Reservations {
			if x.ID == id {
				rv = x
				found = true
				break
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "reservation 不存在", newTrace(), false, nil)
		return
	}
	var items []domain.CapacitySlice
	s.db.ReadM2(func(st domain.M2State) {
		items = make([]domain.CapacitySlice, 0)
		for _, sl := range st.CapacitySlices {
			for _, sid := range rv.SliceIDs {
				if sid == sl.ID {
					items = append(items, sl)
				}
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

// ---- POST /api/v2/reservations/{id}/move ----

func (s *Service) handleMoveReservation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "reservation.write", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	var req struct {
		WindowStart   string `json:"windowStart"`
		WindowEnd     string `json:"windowEnd"`
		SupplyVersion string `json:"supplyVersion"` // optional: previewed supply version of the target window
		LineID        string `json:"lineId"`        // optional: migrate to another stable supply (supplyId)
		Reason        string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.WindowStart == "" || req.WindowEnd == "" || strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "windowStart、windowEnd、reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, wantRev, ok := writeParams(w, r, true)
	if !ok {
		return
	}
	subject, _ := s.subject(r)
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	op := platform.Operation{Scope: "planning:reservation:" + subject + ":MOVE:" + id, Key: idemKey, PayloadDigest: digest}
	m1 := s.readM1()
	res, err := s.db.CommitM2(r.Context(), op, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "reservation.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		idx, ok := findReservationByID(st, id)
		if !ok {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "reservation 不存在", traceID, false, nil))}, nil
		}
		if st.Reservations[idx].Version != wantRev {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"version": st.Reservations[idx].Version}))}, nil
		}
		now := s.clock()
		beforeRes := st.Reservations[idx]
		moved, touched, rej, err := s.moveCore(st, m1, id, subject, now, req.WindowStart, req.WindowEnd, req.SupplyVersion, req.LineID)
		if err != nil {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, err.Error(), traceID, false, nil))}, nil
		}
		if rej != nil {
			return rejectionResult(rej, traceID), nil
		}
		version, eligible := ReservationSupply(st, m1, moved)
		tx.Emit(event(platform.Event{Type: "ReservationMoved", Payload: marshalBody(map[string]any{
			"reservationId": moved.ID,
			"fromSliceIds":  beforeRes.SliceIDs,
			"toSliceIds":    moved.SliceIDs,
			"supplyVersion": version,
			"eligible":      eligible,
		})}, moved.ID, moved.Version, now, traceID))
		for _, l := range touched {
			payload := ledgerEventPayload(st, m1, l)
			payload["reservedInputTps"], payload["reservedOutputTps"] = l.ReservedInputTps, l.ReservedOutputTps
			tx.Emit(event(platform.Event{Type: "CapacityLocked", Payload: marshalBody(payload)}, l.ID, l.Version, now, traceID))
		}
		appendAudit(ident, now, subject, "reservation.move", moved.ID, req.Reason, traceID, beforeRes, moved)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(moved)}, nil
	})
	writeResult(w, res, err)
}

func findReservationByID(st *domain.M2State, id string) (int, bool) {
	for i := range st.Reservations {
		if st.Reservations[i].ID == id {
			return i, true
		}
	}
	return -1, false
}

// ---- POST /api/v2/reservations/{id}/release ----

func (s *Service) handleReleaseReservation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "reservation.write", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	var req struct {
		Reason string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, wantRev, ok := writeParams(w, r, true)
	if !ok {
		return
	}
	subject, _ := s.subject(r)
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	op := platform.Operation{Scope: "planning:reservation:" + subject + ":RELEASE:" + id, Key: idemKey, PayloadDigest: digest}
	res, err := s.db.CommitM2(r.Context(), op, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "reservation.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		idx, ok := findReservationByID(st, id)
		if !ok {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "reservation 不存在", traceID, false, nil))}, nil
		}
		rv := &st.Reservations[idx]
		if rv.Version != wantRev {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"version": rv.Version}))}, nil
		}
		if rv.Status == reservationReleased {
			return platform.Result{Status: http.StatusOK, Body: marshalBody(*rv)}, nil
		}
		now := s.clock()
		before := *rv
		touched, _ := s.releaseReservation(st, idx, subject, now)
		rv.Status = reservationReleased
		rv.Version++
		rv.UpdatedAt = now
		rv.ActorID = subject
		tx.Emit(event(platform.Event{Type: "ReservationReleased", Payload: marshalBody(map[string]any{
			"reservationId": rv.ID,
			"windowStart":   rv.WindowStart,
			"windowEnd":     rv.WindowEnd,
		})}, rv.ID, rv.Version, now, traceID))
		for _, l := range touched {
			tx.Emit(event(platform.Event{Type: "CapacityLocked", Payload: marshalBody(map[string]any{
				"lineId":            l.LineID,
				"windowStart":       l.WindowStart,
				"windowEnd":         l.WindowEnd,
				"reservedInputTps":  l.ReservedInputTps,
				"reservedOutputTps": l.ReservedOutputTps,
			})}, l.ID, l.Version, now, traceID))
		}
		appendAudit(ident, now, subject, "reservation.release", rv.ID, req.Reason, traceID, before, *rv)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(*rv)}, nil
	})
	writeResult(w, res, err)
}

// ---- POST /api/v2/capacity/low-hit-stress ----

func (s *Service) handleRecordLowHitStress(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	var req struct {
		PlanID           string `json:"planId"`
		Scenario         string `json:"scenario"`
		InputTps         int64  `json:"inputTps"`
		TargetHitRatio   string `json:"targetHitRatio"`
		MeasuredHitRatio string `json:"measuredHitRatio"`
		EnsureAction     string `json:"ensureAction"`
		Threshold        string `json:"threshold"`
		SampleNote       string `json:"sampleNote"`
		Reason           string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.PlanID == "" || req.InputTps <= 0 || req.TargetHitRatio == "" || req.MeasuredHitRatio == "" || strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "planId、inputTps、hitRatio、reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	subject, _ := s.subject(r)
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	op := platform.Operation{Scope: "planning:lowhit:" + subject, Key: idemKey, PayloadDigest: digest}
	m1 := s.readM1()
	res, err := s.db.CommitM2(r.Context(), op, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "capacity.read", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := s.clock()
		rec := computeLowHitStress(m1, lowHitInput{
			PlanID:           req.PlanID,
			Scenario:         req.Scenario,
			InputTps:         req.InputTps,
			TargetHitRatio:   req.TargetHitRatio,
			MeasuredHitRatio: req.MeasuredHitRatio,
			EnsureAction:     req.EnsureAction,
			Threshold:        req.Threshold,
			SampleNote:       req.SampleNote,
		}, now, subject)
		// Idempotent by logical key.
		for _, e := range st.LowHitStresses {
			if e.ID == rec.ID {
				return platform.Result{Status: http.StatusOK, Body: marshalBody(e)}, nil
			}
		}
		st.LowHitStresses = append(st.LowHitStresses, rec)
		tx.Emit(event(platform.Event{Type: "LowHitStressRecorded", Payload: marshalBody(map[string]any{
			"planId":           rec.PlanID,
			"inputTps":         rec.InputTps,
			"targetHitRatio":   rec.TargetHitRatio,
			"measuredHitRatio": rec.MeasuredHitRatio,
			"missTpsActual":    rec.MissTpsActual,
		})}, rec.ID, 1, now, traceID))
		appendAudit(ident, now, subject, "lowhit.record", rec.ID, req.Reason, traceID, nil, rec)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(rec)}, nil
	})
	writeResult(w, res, err)
}

// ---- GET /api/v2/capacity/low-hit-stress ----

func (s *Service) handleListLowHitStress(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "capacity.read", factoryScope()); !ok {
		return
	}
	planID := r.URL.Query().Get("planId")
	var items []domain.LowHitStress
	s.db.ReadM2(func(st domain.M2State) {
		items = make([]domain.LowHitStress, 0)
		for _, e := range st.LowHitStresses {
			if planID != "" && e.PlanID != planID {
				continue
			}
			items = append(items, e)
		}
	})
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(x domain.LowHitStress) string { return x.CreatedAt },
		func(x domain.LowHitStress) string { return x.ID })
	writeList(w, page, next)
}
