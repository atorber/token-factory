package supply

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

func factoryScope() domain.Scope { return domain.Scope{FactoryID: factoryID} }

func offerRef(o domain.Offer) string { return o.Provider + ":" + o.ExternalID }

func findOffer(st domain.M1State, ref string) (domain.Offer, bool) {
	for _, o := range st.Offers {
		if offerRef(o) == ref {
			return o, true
		}
	}
	return domain.Offer{}, false
}

func findDeliveryByID(st domain.M1State, id string) (int, bool) {
	for i := range st.Deliveries {
		if st.Deliveries[i].ID == id {
			return i, true
		}
	}
	return 0, false
}

func deliveriesFor(strings *[]domain.Delivery, demandID string) []domain.Delivery {
	out := []domain.Delivery{}
	for _, d := range *strings {
		if d.DemandID == demandID {
			out = append(out, d)
		}
	}
	return out
}

// upsertCharges persists base charge lines (which reference the delivery by its
// external batch id) keyed to the factory's internal delivery id, without
// duplicating an already recorded line. It returns the newly recorded lines so
// the caller can emit the matching TrialCostRecorded events.
func upsertCharges(st *domain.M1State, delivery domain.Delivery, charges []domain.TrialRentCost, now, actor string) []domain.TrialRentCost {
	added := []domain.TrialRentCost{}
	for _, c := range charges {
		exists := false
		for _, e := range st.TrialRentCosts {
			if e.DeliveryID == delivery.ID && e.Kind == c.Kind && e.Amount == c.Amount && e.From == c.From && e.To == c.To {
				exists = true
				break
			}
		}
		if exists {
			continue
		}
		c.Metadata = metadataOf(auth.RandomID("cost"), 1, actor, now)
		c.DeliveryID = delivery.ID
		if c.Currency == "" {
			c.Currency = "CNY"
		}
		st.TrialRentCosts = append(st.TrialRentCosts, c)
		added = append(added, c)
	}
	return added
}

func totalAccepted(st domain.M1State, demandID string) int {
	sum := 0
	for _, d := range st.Deliveries {
		if d.DemandID == demandID {
			sum += d.AcceptedCards
		}
	}
	return sum
}

func allReleased(st domain.M1State, demandID string) bool {
	n := 0
	for _, d := range st.Deliveries {
		if d.DemandID == demandID {
			n++
			if d.Status != statusDeliveryReleased {
				return false
			}
		}
	}
	return n > 0
}

// snapshotOffers persists the base quote book into M1.Offers as immutable
// read-only snapshots, unique by (provider, externalId). The operation is
// idempotent so repeated calls replay without duplicating offers.
func (s *Service) snapshotOffers(ctx context.Context) error {
	op := platform.Operation{Scope: "supply:offers", Key: "snapshot", PayloadDigest: "offer-snapshot-v1"}
	_, err := s.db.CommitM1(ctx, op, func(st *domain.M1State, _ platform.Tx) (platform.Result, error) {
		offers, err := s.mkt.QueryOffers(ctx, "", "", "", "")
		if err != nil {
			return platform.Result{}, err
		}
		for _, o := range offers {
			dup := false
			for _, e := range st.Offers {
				if offerRef(e) == offerRef(o) {
					dup = true
					break
				}
			}
			if !dup {
				st.Offers = append(st.Offers, o)
			}
		}
		return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"ok": true})}, nil
	})
	return err
}

func (s *Service) writeResult(w http.ResponseWriter, res platform.Result, err error) {
	if err != nil {
		if errors.Is(err, platform.ErrIdempotencyConflict) {
			writeAPIError(w, http.StatusConflict, CodeIdempotencyConflict, "幂等键内容冲突", newTrace(), false, nil)
		} else {
			writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTrace(), true, nil)
		}
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(res.Status)
	_, _ = w.Write(res.Body)
	_, _ = w.Write([]byte("\n"))
}

// writeParams gathers Idempotency-Key and (optionally) If-Match preconditions.
func writeParams(w http.ResponseWriter, r *http.Request, needIfMatch bool) (idemKey string, wantRev uint64, ok bool) {
	idemKey = strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少 Idempotency-Key", newTrace(), false, nil)
		return "", 0, false
	}
	if !needIfMatch {
		return idemKey, 0, true
	}
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	var has bool
	wantRev, has = parseIfMatch(ifMatch)
	if !has {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少或非法的 If-Match", newTrace(), false, nil)
		return "", 0, false
	}
	return idemKey, wantRev, true
}

// ---- GET /api/v2/supply/offers ----

func (s *Service) handleListOffers(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "offer.read", factoryScope()); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	if err := s.snapshotOffers(r.Context()); err != nil {
		writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTrace(), true, nil)
		return
	}
	region := r.URL.Query().Get("region")
	machine := r.URL.Query().Get("machine")
	from := r.URL.Query().Get("from")
	to := r.URL.Query().Get("to")
	var offers []domain.Offer
	s.db.ReadM1(func(st domain.M1State) {
		offers = make([]domain.Offer, 0, len(st.Offers))
		for _, o := range st.Offers {
			if region != "" && o.Region != region {
				continue
			}
			if machine != "" && o.Machine != machine {
				continue
			}
			if from != "" && to != "" && (o.BillTo < from || o.BillFrom > to) {
				continue
			}
			offers = append(offers, o)
		}
	})
	page, next := paginate(offers, r.URL.Query().Get("cursor"), limit,
		func(o domain.Offer) string { return o.BillFrom },
		func(o domain.Offer) string { return offerRef(o) })
	writeList(w, page, next)
}

// ---- POST /api/v2/compute-demands ----

func (s *Service) handleCreateDemand(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "demand.submit", factoryScope()); !ok {
		return
	}
	var req struct {
		PlanID       string   `json:"planId"`
		OfferID      string   `json:"offerId"`
		Quantity     int      `json:"quantity"`
		Alternatives []string `json:"alternatives"`
		Reason       string   `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.PlanID) == "" || strings.TrimSpace(req.OfferID) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "planId、offerId 必填", newTrace(), false, nil)
		return
	}
	if req.Quantity < 1 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "quantity 必须为正整数", newTrace(), false, nil)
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
	scope := "supply:demand:" + subject + ":" + r.Method

	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M1State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "demand.submit", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := s.clock()
		// Ensure the referenced offer is snapshotted (idempotent within commit).
		if _, ok := findOffer(*st, req.OfferID); !ok {
			if offers, err := s.mkt.QueryOffers(r.Context(), "", "", "", ""); err == nil {
				for _, o := range offers {
					dup := false
					for _, e := range st.Offers {
						if offerRef(e) == offerRef(o) {
							dup = true
							break
						}
					}
					if !dup {
						st.Offers = append(st.Offers, o)
					}
				}
			}
		}
		if _, ok := findOffer(*st, req.OfferID); !ok {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "报价不存在", traceID, false, nil))}, nil
		}

		demand := domain.ComputeDemand{
			Metadata:     metadataOf(auth.RandomID("dmd"), 1, subject, now),
			PlanID:       strings.TrimSpace(req.PlanID),
			OfferID:      strings.TrimSpace(req.OfferID),
			Quantity:     req.Quantity,
			Status:       statusDraft,
			Alternatives: []string{},
		}

		extID, err := s.mkt.SubmitDemand(r.Context(), &demand)
		if err != nil {
			return platform.Result{}, err
		}
		var createdDeliveries []domain.Delivery
		if extID != "" {
			demand.Status = statusSubmitted
			// Partial delivery: pull every base batch until the demanded cards
			// are covered (or the base reports the shortfall as alternatives).
			for i := 1; ; i++ {
				d, derr := s.mkt.GetDelivery(r.Context(), extID+"-b"+strconv.Itoa(i))
				if derr != nil {
					return platform.Result{}, derr
				}
				if d.ExternalID == "" || d.TotalCards <= 0 {
					break
				}
				sum := 0
				for _, cd := range createdDeliveries {
					sum += cd.TotalCards
				}
				if sum >= req.Quantity {
					break
				}
				if remaining := req.Quantity - sum; d.TotalCards > remaining {
					d.TotalCards = remaining
				}
				d.Metadata = metadataOf(auth.RandomID("dlv"), 1, subject, now)
				d.DemandID = demand.ID
				d.Status = statusDelivering
				d.AcceptedCards = 0
				createdDeliveries = append(createdDeliveries, d)
			}
		}
		if demand.Alternatives == nil {
			demand.Alternatives = []string{}
		}
		if extID == "" {
			demand.Status = statusDraft
		}
		st.ComputeDemands = append(st.ComputeDemands, demand)
		st.Deliveries = append(st.Deliveries, createdDeliveries...)
		appendAudit(ident, now, subject, "demand.submit", demand.ID, req.Reason, traceID, nil, demand)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(demand)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/compute-demands/{id} ----

func (s *Service) handleGetDemand(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var (
		demand  domain.ComputeDemand
		ok      bool
		machine string
	)
	s.db.ReadM1(func(st domain.M1State) {
		for _, d := range st.ComputeDemands {
			if d.ID == id {
				demand = d
				ok = true
				if o, found := findOffer(st, d.OfferID); found {
					machine = o.Machine
				}
				break
			}
		}
	})
	if !ok {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "需求单不存在", newTrace(), false, nil)
		return
	}
	if _, ok := s.require(w, r, "demand.read", domain.Scope{FactoryID: factoryID, ResourceID: machine}); !ok {
		return
	}
	var deliveries []domain.Delivery
	s.db.ReadM1(func(st domain.M1State) {
		deliveries = deliveriesFor(&st.Deliveries, id)
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"demand":     demand,
		"deliveries": nonNilDeliveries(deliveries),
	})
}

func nonNilDeliveries(d []domain.Delivery) []domain.Delivery {
	if d == nil {
		return []domain.Delivery{}
	}
	return d
}

// ---- POST /api/v2/deliveries/{id}/accept ----

func (s *Service) handleAcceptDelivery(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "demand.submit", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	var req struct {
		AcceptedCards int    `json:"acceptedCards"`
		Inspection    string `json:"inspection"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.AcceptedCards < 1 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "acceptedCards 必须为正整数", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Inspection) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "inspection 必填", newTrace(), false, nil)
		return
	}
	idemKey, wantRev, ok := writeParams(w, r, true)
	if !ok {
		return
	}
	subject, _ := s.subject(r)
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	scope := "supply:delivery:" + subject + ":" + r.Method + ":" + id

	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M1State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "demand.submit", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		idx, ok := findDeliveryByID(*st, id)
		if !ok {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "交付批次不存在", traceID, false, nil))}, nil
		}
		d := &st.Deliveries[idx]
		if d.Revision != wantRev {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"revision": d.Revision}))}, nil
		}
		if req.AcceptedCards > d.TotalCards-d.AcceptedCards {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "acceptedCards 超出本批剩余量", traceID, false, nil))}, nil
		}
		now := s.clock()
		before := *d
		d.AcceptedCards += req.AcceptedCards
		if d.AcceptedCards >= d.TotalCards {
			d.Status = statusDeliveryAccepted
		} else {
			d.Status = statusPartiallyAccepted
		}
		d.Revision++
		d.UpdatedAt = now
		d.ActorID = subject
		// Refresh billing window from the base so a later certification of the
		// machine recomputes the delivery window (认证后重算交期).
		if fresh, err := s.mkt.GetDelivery(r.Context(), d.ExternalID); err == nil && fresh.ExternalID != "" {
			d.BillFrom = fresh.BillFrom
			d.BillTo = fresh.BillTo
			d.Machine = fresh.Machine
		}
		// Record the trial/rent charge line.
		var addedCharges []domain.TrialRentCost
		if charges, err := s.mkt.ListCharges(r.Context(), d.ExternalID); err == nil {
			addedCharges = upsertCharges(st, *d, charges, now, subject)
		}
		// Advance the demand.
		for i := range st.ComputeDemands {
			if st.ComputeDemands[i].ID == d.DemandID {
				if totalAccepted(*st, d.DemandID) >= st.ComputeDemands[i].Quantity {
					st.ComputeDemands[i].Status = statusFulfilled
				} else {
					st.ComputeDemands[i].Status = statusPartiallyDelivered
				}
				st.ComputeDemands[i].Revision++
				st.ComputeDemands[i].UpdatedAt = now
				st.ComputeDemands[i].ActorID = subject
			}
		}
		remaining := 0
		for i := range st.ComputeDemands {
			if st.ComputeDemands[i].ID == d.DemandID {
				remaining = st.ComputeDemands[i].Quantity - totalAccepted(*st, d.DemandID)
			}
		}
		appendAudit(ident, now, subject, "delivery.accept", d.ID, req.Inspection, traceID, before, *d)
		base := deliveryEventBase(d.Revision)
		tx.Emit(event(platform.Event{Type: "DeliveryAccepted", Payload: marshalBody(map[string]any{
			"demandId":       d.DemandID,
			"acceptedCards":  req.AcceptedCards,
			"remainingCards": remaining,
		})}, d.ID, base, now, traceID))
		for i := range addedCharges {
			emitTrialCost(tx, d.ID, addedCharges[i], base+1+uint64(i), now, traceID)
		}
		return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
			"delivery":       *d,
			"remainingCards": remaining,
		})}, nil
	})
	s.writeResult(w, res, err)
}

// ---- POST /api/v2/deliveries/{id}/release ----

func (s *Service) handleReleaseDelivery(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "demand.submit", factoryScope()); !ok {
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
	scope := "supply:delivery:" + subject + ":" + r.Method + ":" + id

	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M1State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "demand.submit", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		idx, ok := findDeliveryByID(*st, id)
		if !ok {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "交付批次不存在", traceID, false, nil))}, nil
		}
		d := &st.Deliveries[idx]
		if d.Revision != wantRev {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"revision": d.Revision}))}, nil
		}
		now := s.clock()
		before := *d
		released, err := s.mkt.Release(r.Context(), d.ExternalID, req.Reason)
		if err != nil {
			return platform.Result{}, err
		}
		d.Status = statusDeliveryReleased
		d.ReleaseReceipt = released.ReleaseReceipt
		d.Revision++
		d.UpdatedAt = now
		d.ActorID = subject
		// Record the final (release settlement) charge and reconcile it against
		// the base receipt: the last charge line must match the released amount.
		var addedCharges []domain.TrialRentCost
		if charges, err := s.mkt.ListCharges(r.Context(), d.ExternalID); err == nil {
			addedCharges = upsertCharges(st, *d, charges, now, subject)
		}
		for i := range st.ComputeDemands {
			if st.ComputeDemands[i].ID == d.DemandID {
				if allReleased(*st, d.DemandID) {
					st.ComputeDemands[i].Status = statusReleased
				}
				st.ComputeDemands[i].Revision++
				st.ComputeDemands[i].UpdatedAt = now
				st.ComputeDemands[i].ActorID = subject
			}
		}
		appendAudit(ident, now, subject, "delivery.release", d.ID, req.Reason, traceID, before, *d)
		base := deliveryEventBase(d.Revision)
		tx.Emit(event(platform.Event{Type: "ResourceReleased", Payload: marshalBody(map[string]any{
			"releaseReceipt": d.ReleaseReceipt,
		})}, d.ID, base, now, traceID))
		for i := range addedCharges {
			emitTrialCost(tx, d.ID, addedCharges[i], base+1+uint64(i), now, traceID)
		}
		return platform.Result{Status: http.StatusOK, Body: marshalBody(*d)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/deliveries/{id}/charges ----

func (s *Service) handleListCharges(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var (
		delivery domain.Delivery
		found    bool
		machine  string
	)
	s.db.ReadM1(func(st domain.M1State) {
		if i, ok := findDeliveryByID(st, id); ok {
			delivery = st.Deliveries[i]
			found = true
			if o, oo := findOffer(st, demandOffer(st, delivery.DemandID)); oo {
				machine = o.Machine
			} else {
				machine = delivery.Machine
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "交付批次不存在", newTrace(), false, nil)
		return
	}
	if _, ok := s.require(w, r, "charge.read", domain.Scope{FactoryID: factoryID, ResourceID: machine}); !ok {
		return
	}
	var charges []domain.TrialRentCost
	s.db.ReadM1(func(st domain.M1State) {
		charges = make([]domain.TrialRentCost, 0)
		for _, c := range st.TrialRentCosts {
			if c.DeliveryID == id {
				charges = append(charges, c)
			}
		}
	})
	page, next := paginate(charges, r.URL.Query().Get("cursor"), limit,
		func(c domain.TrialRentCost) string { return c.CreatedAt },
		func(c domain.TrialRentCost) string { return c.ID })
	writeList(w, page, next)
}

func demandOffer(st domain.M1State, demandID string) string {
	for _, d := range st.ComputeDemands {
		if d.ID == demandID {
			return d.OfferID
		}
	}
	return ""
}
