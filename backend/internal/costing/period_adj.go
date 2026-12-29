package costing

import (
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// parseTimeBound parses RFC3339, RFC3339Nano, date-only YYYY-MM-DD, or YYYY-MM
// into UTC time. Returns ok=false for empty or unparseable strings.
func parseTimeBound(s string) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	if len(s) == 7 {
		if t, err := time.Parse("2006-01", s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

// labelWindow converts a period label (YYYY-MM or YYYY-MM-DD) into a half-open
// UTC [start, end) window. Returns empty strings if unparseable.
func labelWindow(label string) (start, end string) {
	label = strings.TrimSpace(label)
	if len(label) == 7 {
		if t, err := time.Parse("2006-01", label); err == nil {
			return t.UTC().Format(time.RFC3339), t.UTC().AddDate(0, 1, 0).Format(time.RFC3339)
		}
	}
	if len(label) == 10 {
		if t, err := time.Parse("2006-01-02", label); err == nil {
			return t.UTC().Format(time.RFC3339), t.UTC().AddDate(0, 0, 1).Format(time.RFC3339)
		}
	}
	return "", ""
}

// periodWindow returns the effective half-open [start, end) bounds of a
// CostPeriod, deriving them from Period (YYYY-MM) when StartAt/EndAt are empty.
func periodWindow(p *domain.CostPeriod) (string, string) {
	if p == nil {
		return "", ""
	}
	if p.StartAt != "" || p.EndAt != "" {
		return p.StartAt, p.EndAt
	}
	return labelWindow(p.Period)
}

// windowsOverlap reports whether two half-open [s1,e1) and [s2,e2) windows
// overlap. Empty bounds on either side mean unbounded on that side.
func windowsOverlap(s1, e1, s2, e2 string) bool {
	if (s1 == "" && e1 == "") || (s2 == "" && e2 == "") {
		return true
	}
	t1s, ok1s := parseTimeBound(s1)
	t1e, ok1e := parseTimeBound(e1)
	t2s, ok2s := parseTimeBound(s2)
	t2e, ok2e := parseTimeBound(e2)
	if (s1 == "" || ok1s) && (e1 == "" || ok1e) && (s2 == "" || ok2s) && (e2 == "" || ok2e) {
		if ok1s && ok2e && !t1s.Before(t2e) {
			return false
		}
		if ok1e && ok2s && !t1e.After(t2s) {
			return false
		}
		return true
	}
	// Fallback string comparison for non-standard tokens.
	if s1 != "" && e2 != "" && s1 >= e2 {
		return false
	}
	if e1 != "" && s2 != "" && e1 <= s2 {
		return false
	}
	return true
}

// entryMatchesPeriod reports whether a CostEntry belongs to CostPeriod p.
// Unbounded entries (empty PeriodStart and PeriodEnd) match for backward
// compatibility with legacy V2.0 records/fixtures.
func entryMatchesPeriod(e domain.CostEntry, p *domain.CostPeriod) bool {
	if p == nil {
		return true
	}
	if e.PeriodStart == "" && e.PeriodEnd == "" {
		return true
	}
	ps, pe := periodWindow(p)
	if ps == "" && pe == "" {
		return true
	}
	return windowsOverlap(e.PeriodStart, e.PeriodEnd, ps, pe)
}

// findOverlappingClosedPeriod returns the first closed CostPeriod overlapping
// [start, end). Entries without explicit bounds are NOT rejected (legacy compat).
func findOverlappingClosedPeriod(st *domain.M4State, start, end string) *domain.CostPeriod {
	if start == "" && end == "" {
		return nil
	}
	for i := range st.CostPeriods {
		p := &st.CostPeriods[i]
		if p.Status != periodClosed {
			continue
		}
		ps, pe := periodWindow(p)
		if ps == "" && pe == "" {
			continue
		}
		if windowsOverlap(start, end, ps, pe) {
			return p
		}
	}
	return nil
}

// ---- cross-period cost adjustments (V21-22 / R26) ----

var validCostAdjustmentKinds = map[string]bool{
	"lateUsage":       true,
	"refund":          true,
	"costCorrection":  true,
	"floorReview":     true,
	"leaseCorrection": true,
	"faultAdjustment": true,
}

type costAdjustmentReq struct {
	TargetCostPeriodID string `json:"targetCostPeriodId,omitempty"`
	Kind               string `json:"kind"`
	Amount             string `json:"amount"`
	RefLineID          string `json:"refLineId,omitempty"`
	Reason             string `json:"reason"`
}

// refLineExists checks that an explicitly supplied refLineId points to a real
// persisted M4 record (cost entry, cost source, allocation, period, bill, or bill line).
func refLineExists(st *domain.M4State, id string) bool {
	if id == "" {
		return true
	}
	for _, e := range st.CostEntries {
		if e.ID == id {
			return true
		}
	}
	for _, src := range st.CostSources {
		if src.ID == id || src.SourceID == id {
			return true
		}
	}
	for _, a := range st.CostPoolAllocations {
		if a.ID == id {
			return true
		}
	}
	for _, p := range st.CostPeriods {
		if p.ID == id {
			return true
		}
	}
	for _, b := range st.Bills {
		if b.ID == id {
			return true
		}
	}
	for _, ln := range st.BillLines {
		if ln.ID == id {
			return true
		}
	}
	return false
}

// handleCreateAdjustment posts a cross-period adjustment ticket linked to a
// closed CostPeriod without rewriting the closed period, its entries, or sources.
// POST /api/v2/cost-periods/{id}/adjustments
func (s *Service) handleCreateAdjustment(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "period.close", domain.Scope{FactoryID: factoryID})
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req costAdjustmentReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Kind == "" {
		req.Kind = kindCostCorrection
	}
	if !validCostAdjustmentKinds[req.Kind] {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "adjustment kind 无效", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	if _, okAmt := ratFromDecimal(req.Amount); !okAmt {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "amount 非法", newTrace(), false, nil)
		return
	}
	sourceID := r.PathValue("id")
	now := s.nowStr()
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "cost-period-adjust", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		srcPeriod := findCostPeriod(st, sourceID)
		if srcPeriod == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "原成本期间不存在"})}, nil
		}
		if srcPeriod.Status != periodClosed {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "仅已关账期间走跨期调整单；未关账期间请直接导入/修正"})}, nil
		}
		if req.TargetCostPeriodID != "" {
			dstPeriod := findCostPeriod(st, req.TargetCostPeriodID)
			if dstPeriod == nil {
				return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "目标调整期间不存在"})}, nil
			}
			if dstPeriod.Status == periodClosed {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "目标调整期间已关账，不可写入"})}, nil
			}
		}
		if !refLineExists(st, req.RefLineID) {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "refLineId 指向的原始记录不存在"})}, nil
		}

		// Snapshot source period (never mutated).
		origSnap := map[string]any{
			"id":       srcPeriod.ID,
			"period":   srcPeriod.Period,
			"status":   srcPeriod.Status,
			"unitCost": srcPeriod.UnitCost,
		}
		refLine := req.RefLineID
		if refLine == "" {
			refLine = srcPeriod.ID
		}
		fpa := domain.FinalPeriodAdjustment{
			Metadata:     metadataOf(auth.RandomID("fpa"), 1, actor, now),
			CostPeriodID: srcPeriod.ID,
			Kind:         req.Kind,
			Amount:       req.Amount,
			RefLineID:    refLine,
			Status:       "applied",
		}
		la := domain.LateAdjustment{
			Metadata:            metadataOf(auth.RandomID("late"), 1, actor, now),
			Kind:                req.Kind,
			TargetCostPeriodID:  req.TargetCostPeriodID,
			RelatedAdjustmentID: fpa.ID,
			Amount:              req.Amount,
			Status:              "applied",
		}
		st.FinalPeriodAdjustments = append(st.FinalPeriodAdjustments, fpa)
		st.LateAdjustments = append(st.LateAdjustments, la)

		tx.Emit(event(map[string]any{
			"costPeriodId":        srcPeriod.ID,
			"targetCostPeriodId":  req.TargetCostPeriodID,
			"relatedAdjustmentId": fpa.ID,
			"amount":              req.Amount,
			"adjustmentKind":      req.Kind,
		}, "ProfitAdjustmentPosted", fpa.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "period.close", fpa.ID, req.Reason, traceID, origSnap, map[string]any{
			"finalPeriodAdjustmentId": fpa.ID,
			"lateAdjustmentId":        la.ID,
			"targetCostPeriodId":      req.TargetCostPeriodID,
			"amount":                  req.Amount,
		})
		return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
			"finalPeriodAdjustment": fpa,
			"lateAdjustment":        la,
			"sourceCostPeriod":      origSnap,
			"targetCostPeriodId":    req.TargetCostPeriodID,
		})}, nil
	})
	s.writeResult(w, res, err)
}

// handleListPeriodAdjustments returns adjustments originating from (closed)
// or targeting (current) the specified CostPeriod.
// GET /api/v2/cost-periods/{id}/adjustments
func (s *Service) handleListPeriodAdjustments(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "cost.read", domain.Scope{FactoryID: factoryID}); !ok {
		return
	}
	id := r.PathValue("id")
	var exists bool
	origin := []domain.FinalPeriodAdjustment{}
	incoming := []domain.LateAdjustment{}
	linkedLate := map[string]domain.LateAdjustment{}
	s.db.ReadM4(func(st domain.M4State) {
		if findCostPeriod(&st, id) != nil {
			exists = true
		}
		for _, la := range st.LateAdjustments {
			if la.RelatedAdjustmentID != "" {
				linkedLate[la.RelatedAdjustmentID] = la
			}
			if la.TargetCostPeriodID == id {
				incoming = append(incoming, la)
			}
		}
		for _, fpa := range st.FinalPeriodAdjustments {
			if fpa.CostPeriodID == id {
				origin = append(origin, fpa)
			}
		}
	})
	if !exists {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "成本期间不存在", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"costPeriodId": id,
		"origin":       origin,
		"incoming":     incoming,
		"lateLinks":    linkedLate,
	})
}

// handleListAdjustments lists all cross-period adjustments with optional
// filters (?costPeriodId=&targetCostPeriodId=&period=).
// GET /api/v2/cost-adjustments
func (s *Service) handleListAdjustments(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "cost.read", domain.Scope{FactoryID: factoryID}); !ok {
		return
	}
	srcID := r.URL.Query().Get("costPeriodId")
	dstID := r.URL.Query().Get("targetCostPeriodId")
	period := r.URL.Query().Get("period")

	fpaItems := []domain.FinalPeriodAdjustment{}
	laItems := []domain.LateAdjustment{}
	s.db.ReadM4(func(st domain.M4State) {
		periodIDs := map[string]bool{}
		if period != "" {
			for _, p := range st.CostPeriods {
				if p.Period == period {
					periodIDs[p.ID] = true
				}
			}
		}
		byID := map[string]domain.FinalPeriodAdjustment{}
		for _, fpa := range st.FinalPeriodAdjustments {
			byID[fpa.ID] = fpa
		}
		for _, fpa := range st.FinalPeriodAdjustments {
			if srcID != "" && fpa.CostPeriodID != srcID {
				continue
			}
			if period != "" && !periodIDs[fpa.CostPeriodID] {
				continue
			}
			if dstID != "" {
				matched := false
				for _, la := range st.LateAdjustments {
					if la.RelatedAdjustmentID == fpa.ID && la.TargetCostPeriodID == dstID {
						matched = true
						break
					}
				}
				if !matched {
					continue
				}
			}
			fpaItems = append(fpaItems, fpa)
		}
		for _, la := range st.LateAdjustments {
			if dstID != "" && la.TargetCostPeriodID != dstID {
				continue
			}
			if srcID != "" {
				fpa, ok := byID[la.RelatedAdjustmentID]
				if !ok || fpa.CostPeriodID != srcID {
					continue
				}
			}
			if period != "" {
				fpa, ok := byID[la.RelatedAdjustmentID]
				if !(periodIDs[la.TargetCostPeriodID] || (ok && periodIDs[fpa.CostPeriodID])) {
					continue
				}
			}
			laItems = append(laItems, la)
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"finalPeriodAdjustments": fpaItems,
		"lateAdjustments":        laItems,
	})
}

// ---- pending receipt verification (V21-22 / fault & lease return) ----

type verifySourceReq struct {
	Amount             string `json:"amount,omitempty"`
	Bucket             string `json:"bucket,omitempty"`
	PeriodStart        string `json:"periodStart,omitempty"`
	PeriodEnd          string `json:"periodEnd,omitempty"`
	TargetCostPeriodID string `json:"targetCostPeriodId,omitempty"`
	Reason             string `json:"reason"`
}

// handleVerifySource verifies a pending-receipt CostSource.
//   - If already verified, returns idempotently without double booking.
//   - If the verified window falls in a CLOSED CostPeriod, does NOT mutate the
//     closed period or existing entries; instead emits linked
//     FinalPeriodAdjustment + LateAdjustment targeting targetCostPeriodId.
//   - If the period is open, promotes provisional CostEntries for that sourceId
//     to imported with verified amount/bucket/window so they enter allocation.
//
// POST /api/v2/costs/sources/{sourceId}/verify
func (s *Service) handleVerifySource(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "cost.import", domain.Scope{FactoryID: factoryID})
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req verifySourceReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	if req.Bucket != "" && !validBucket(req.Bucket) {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "bucket 无效", newTrace(), false, nil)
		return
	}
	if req.Amount != "" {
		if amt, okA := ratFromDecimal(req.Amount); !okA || ratIsNeg(amt) {
			writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "amount 无效或为负", newTrace(), false, nil)
			return
		}
	}
	sourceID := r.PathValue("sourceId")
	now := s.nowStr()
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "cost-source-verify", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		src := findCostSource(st, sourceID)
		if src == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "费用来源不存在"})}, nil
		}
		if src.Status == sourceVerified {
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
				"status": "alreadyVerified", "sourceId": src.SourceID, "costSource": *src,
			})}, nil
		}
		effAmount := firstNonEmpty(req.Amount, src.Amount)
		effStart := firstNonEmpty(req.PeriodStart, src.PeriodStart)
		effEnd := firstNonEmpty(req.PeriodEnd, src.PeriodEnd)
		if strings.TrimSpace(effAmount) == "" {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(map[string]any{"code": CodeInvalidArgument, "message": "核实回执须提供有效 amount"})}, nil
		}

		// If the verified window falls in a closed period, DO NOT mutate any
		// existing entry in that closed period — write a cross-period adjustment.
		if closed := findOverlappingClosedPeriod(st, effStart, effEnd); closed != nil {
			if req.TargetCostPeriodID != "" {
				dst := findCostPeriod(st, req.TargetCostPeriodID)
				if dst == nil {
					return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "目标调整期间不存在"})}, nil
				}
				if dst.Status == periodClosed {
					return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "目标调整期间已关账，不可写入"})}, nil
				}
			}
			fpa := domain.FinalPeriodAdjustment{
				Metadata:     metadataOf(auth.RandomID("fpa"), 1, actor, now),
				CostPeriodID: closed.ID,
				Kind:         "leaseCorrection",
				Amount:       effAmount,
				RefLineID:    src.ID,
				Status:       "applied",
			}
			la := domain.LateAdjustment{
				Metadata:            metadataOf(auth.RandomID("late"), 1, actor, now),
				Kind:                "leaseCorrection",
				TargetCostPeriodID:  req.TargetCostPeriodID,
				RelatedAdjustmentID: fpa.ID,
				Amount:              effAmount,
				Status:              "applied",
			}
			st.FinalPeriodAdjustments = append(st.FinalPeriodAdjustments, fpa)
			st.LateAdjustments = append(st.LateAdjustments, la)
			src.Status = sourceVerified
			src.UpdatedAt = now
			tx.Emit(event(map[string]any{
				"sourceId":            src.SourceID,
				"costPeriodId":        closed.ID,
				"targetCostPeriodId":  req.TargetCostPeriodID,
				"relatedAdjustmentId": fpa.ID,
				"amount":              effAmount,
			}, "ProfitAdjustmentPosted", fpa.ID, 1, now, traceID))
			appendAudit(tx.Identity(), now, actor, "cost.import", src.SourceID, req.Reason, traceID, nil, map[string]any{
				"mode":                    "crossPeriodAdjustment",
				"closedPeriodId":          closed.ID,
				"finalPeriodAdjustmentId": fpa.ID,
				"lateAdjustmentId":        la.ID,
			})
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
				"status":                "verified_via_adjustment",
				"sourceId":              src.SourceID,
				"closedPeriodId":        closed.ID,
				"finalPeriodAdjustment": fpa,
				"lateAdjustment":        la,
			})}, nil
		}

		// Open period: promote provisional entries to imported with verified fields.
		src.Amount = effAmount
		src.PeriodStart = effStart
		src.PeriodEnd = effEnd
		src.Status = sourceVerified
		src.UpdatedAt = now

		var updated int
		var singleIdx = -1
		for i := range st.CostEntries {
			if st.CostEntries[i].SourceID == src.SourceID {
				singleIdx = i
				updated++
			}
		}
		for i := range st.CostEntries {
			e := &st.CostEntries[i]
			if e.SourceID != src.SourceID {
				continue
			}
			if e.Status == entryProvisional {
				e.Status = entryImported
			}
			if req.Bucket != "" {
				e.Bucket = req.Bucket
			}
			if req.PeriodStart != "" {
				e.PeriodStart = req.PeriodStart
			}
			if req.PeriodEnd != "" {
				e.PeriodEnd = req.PeriodEnd
			}
			if updated == 1 && i == singleIdx {
				e.Amount = effAmount
			}
			e.UpdatedAt = now
		}
		tx.Emit(event(map[string]any{"sourceId": src.SourceID, "amount": effAmount, "entriesUpdated": updated},
			"CostImported", src.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "cost.import", src.SourceID, req.Reason, traceID, nil, map[string]any{
			"status": "verified", "entriesUpdated": updated, "amount": effAmount,
		})
		return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
			"status": "verified", "sourceId": src.SourceID, "costSource": *src, "entriesUpdated": updated,
		})}, nil
	})
	s.writeResult(w, res, err)
}

// validateSplitWindows ensures split entries with explicit time windows on the
// same bucket/resource group do not overlap (R26 non-overlapping intervals).
func validateSplitWindows(splits []importSplit, defaultStart, defaultEnd string) bool {
	type seg struct {
		bucket, rg, start, end string
	}
	var segs []seg
	for _, sp := range splits {
		if sp.PeriodStart == "" && sp.PeriodEnd == "" {
			continue
		}
		ps := firstNonEmpty(sp.PeriodStart, defaultStart)
		pe := firstNonEmpty(sp.PeriodEnd, defaultEnd)
		if ps != "" && pe != "" {
			ts, okS := parseTimeBound(ps)
			te, okE := parseTimeBound(pe)
			if okS && okE && !ts.Before(te) {
				return false
			}
		}
		segs = append(segs, seg{bucket: sp.Bucket, rg: sp.ResourceGroupID, start: ps, end: pe})
	}
	for i := 0; i < len(segs); i++ {
		for j := i + 1; j < len(segs); j++ {
			if segs[i].rg != "" && segs[i].rg == segs[j].rg && segs[i].bucket == segs[j].bucket {
				if windowsOverlap(segs[i].start, segs[i].end, segs[j].start, segs[j].end) {
					return false
				}
			}
		}
	}
	return true
}
