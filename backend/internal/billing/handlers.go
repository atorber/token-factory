package billing

import (
	"math/big"
	"net/http"
	"sort"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ---- POST /api/v2/bills/close ----

func (s *Service) handleBillsClose(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "bill.close", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req closeReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.BillPeriodID == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "billPeriodId 与 reason 必填", newTrace(), false, nil)
		return
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	m3 := s.readM3()
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "bill-close", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		if !periodAllowedByTenant(m2, *st, req.BillPeriodID, tenant) {
			return billForbiddenResult(), nil
		}
		bill, transitioned, err := s.applyClose(st, m2, m3, req, actor, traceID, now)
		if err != nil {
			return failResult(err), nil
		}
		if transitioned {
			tx.Emit(event(map[string]any{"billId": bill.ID, "billPeriodId": bill.BillPeriodID, "totalReceivable": bill.TotalReceivable},
				"BillClosed", bill.ID, 1, now, traceID))
			appendAudit(tx.Identity(), now, actor, "bill.close", bill.ID, req.Reason, traceID, nil, bill)
		}
		taskID := auth.RandomID("op")
		body := marshalBody(map[string]any{"taskId": taskID, "status": "completed", "bill": bill})
		return platform.Result{Status: http.StatusOK, Body: body}, nil
	})
	s.writeResult(w, res, err)
}

// ---- POST /api/v2/bills/feed-consumption ----

type feedConsumptionReq struct {
	BillPeriodID string `json:"billPeriodId"`
	Reason       string `json:"reason"`
}

func (s *Service) handleFeedConsumption(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "bill.close", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req feedConsumptionReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.BillPeriodID == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "billPeriodId 与 reason 必填", newTrace(), false, nil)
		return
	}
	traceID := traceFromRequest(r)
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	m3 := s.readM3()
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "bill-feed-consumption", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		if !periodAllowedByTenant(m2, *st, req.BillPeriodID, tenant) {
			return billForbiddenResult(), nil
		}
		out, err := s.applyFeedWithTx(st, tx, m2, m3, req.BillPeriodID, actor, req.Reason, traceID)
		if err != nil {
			return failResult(err), nil
		}
		return platform.Result{Status: http.StatusOK, Body: marshalBody(out)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/bills ----

func (s *Service) handleListBills(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "bill.read", requestScope(r)); !ok {
		return
	}
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	period := r.URL.Query().Get("period")
	contractID := r.URL.Query().Get("contractId")
	status := r.URL.Query().Get("status")
	items := []domain.SettlementBill{}
	s.db.ReadM4(func(st domain.M4State) {
		for _, b := range st.Bills {
			if !billAllowedByTenant(m2, b, tenant) {
				continue
			}
			if period != "" && b.BillPeriodID != "" && !billPeriodMatches(st, b.BillPeriodID, period) {
				continue
			}
			if contractID != "" && b.ContractID != contractID {
				continue
			}
			if status != "" && b.Status != status {
				continue
			}
			items = append(items, b)
		}
	})
	sort.SliceStable(items, func(i, j int) bool { return items[i].CreatedAt < items[j].CreatedAt })
	if items == nil {
		items = []domain.SettlementBill{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

func billPeriodMatches(st domain.M4State, periodID, period string) bool {
	for _, p := range st.BillPeriods {
		if p.ID == periodID {
			return p.Period == period
		}
	}
	return false
}

// ---- GET /api/v2/bills/{id} ----

func (s *Service) handleGetBill(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "bill.read", requestScope(r)); !ok {
		return
	}
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	id := r.PathValue("id")
	var bill *domain.SettlementBill
	var lines, offsets, payments, invoices, adjustments, lateAdjustments, finalPeriodAdjustments []any
	s.db.ReadM4(func(st domain.M4State) {
		bill = findBillByID(st.Bills, id)
		for _, ln := range st.BillLines {
			if ln.BillID == id {
				lines = append(lines, ln)
			}
		}
		for _, o := range st.BalanceOffsets {
			if o.BillID == id {
				offsets = append(offsets, o)
			}
		}
		for _, p := range st.BillPayments {
			if p.BillID == id {
				payments = append(payments, p)
			}
		}
		for _, iv := range st.BillInvoices {
			if iv.BillID == id {
				invoices = append(invoices, iv)
			}
		}
		for _, a := range st.BillAdjustments {
			if a.BillID == id {
				adjustments = append(adjustments, a)
			}
		}
		for _, la := range st.LateAdjustments {
			if la.TargetBillID == id {
				lateAdjustments = append(lateAdjustments, la)
			}
		}
		for _, fpa := range st.FinalPeriodAdjustments {
			if fpa.BillID == id {
				finalPeriodAdjustments = append(finalPeriodAdjustments, fpa)
			}
		}
	})
	if bill == nil {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "账单不存在", newTrace(), false, nil)
		return
	}
	if !billAllowedByTenant(m2, *bill, tenant) {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"bill":                   *bill,
		"lines":                  ensureSlice(lines),
		"offsets":                ensureSlice(offsets),
		"payments":               ensureSlice(payments),
		"invoices":               ensureSlice(invoices),
		"adjustments":            ensureSlice(adjustments),
		"lateAdjustments":        ensureSlice(lateAdjustments),
		"finalPeriodAdjustments": ensureSlice(finalPeriodAdjustments),
	})
}

// ---- POST /api/v2/bills/{id}/adjustments ----

type adjustmentReq struct {
	AdjustmentType string `json:"adjustmentType"`
	Amount         string `json:"amount"`
	RefLineID      string `json:"refLineId"`
	Reason         string `json:"reason"`
}

func (s *Service) handleAdjustment(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "bill.adjust", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req adjustmentReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.AdjustmentType == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "adjustmentType 与 reason 必填", newTrace(), false, nil)
		return
	}
	amt, okAmt := ratFromDecimal(req.Amount)
	if !okAmt {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "amount 非法", newTrace(), false, nil)
		return
	}
	id := r.PathValue("id")
	now := s.nowStr()
	traceID := traceFromRequest(r)
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "bill-adjust", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		bill := findBillByID(st.Bills, id)
		if bill == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "账单不存在"})}, nil
		}
		if !billAllowedByTenant(m2, *bill, tenant) {
			return billForbiddenResult(), nil
		}
		adj := domain.BillAdjustment{
			Metadata:       metadataOf(auth.RandomID("adj"), 1, actor, now),
			BillID:         id,
			AdjustmentType: req.AdjustmentType,
			Amount:         req.Amount,
			RefLineID:      req.RefLineID,
			Reason:         req.Reason,
			Status:         "applied",
		}
		st.BillAdjustments = append(st.BillAdjustments, adj)

		lineKind := LineAdjustment
		if adj.AdjustmentType == "refund" || adj.AdjustmentType == "credit" {
			lineKind = LineRefund
		}
		ln := domain.BillLine{
			Metadata:   metadataOf(auth.RandomID("bline"), 1, actor, now),
			BillID:     id,
			LineKind:   lineKind,
			ItemKey:    "adj:" + adj.ID,
			ContractID: bill.ContractID,
			RefLineID:  req.RefLineID,
			Amount:     req.Amount,
			Currency:   bill.Currency,
			Status:     LineStatusPosted,
		}
		st.BillLines = append(st.BillLines, ln)

		total := ratAdd(ratOrZero(bill.TotalReceivable), amt)
		prec := currencyPrecision(bill.Currency)
		bill.OtherAdjustments = ratDec(ratAdd(ratOrZero(bill.OtherAdjustments), amt))
		bill.TotalReceivable = ratDec(total)
		bill.Outstanding = ratDec(ratMaxZero(ratSub(ratOrZero(bill.Outstanding), ratNeg(amt))))
		bill.Status = BillAdjusted
		bill.UpdatedAt = now
		bill.RoundingDebit = ratDec(ratSub(ratRoundToMinUnit(total, prec), total))

		tx.Emit(event(map[string]any{"billId": id, "adjustmentType": adj.AdjustmentType, "amount": adj.Amount},
			"BillAdjusted", adj.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "bill.adjust", id, req.Reason, traceID, nil, *bill)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(adj)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- POST /api/v2/bills/{id}/payments ----

type paymentReq struct {
	PaymentKind string `json:"paymentKind"`
	Amount      string `json:"amount"`
	BusinessKey string `json:"businessKey"`
	Channel     string `json:"channel"`
	Reason      string `json:"reason"`
}

func (s *Service) handlePayment(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "bill.pay", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req paymentReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Amount == "" || req.BusinessKey == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "amount / businessKey / reason 必填", newTrace(), false, nil)
		return
	}
	if !validPaymentKind(req.PaymentKind) {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "paymentKind 无效", newTrace(), false, nil)
		return
	}
	id := r.PathValue("id")
	now := s.nowStr()
	traceID := traceFromRequest(r)
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "bill-pay", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		bill := findBillByID(st.Bills, id)
		if bill == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "账单不存在"})}, nil
		}
		if !billAllowedByTenant(m2, *bill, tenant) {
			return billForbiddenResult(), nil
		}
		for _, p := range st.BillPayments {
			if p.BusinessKey == req.BusinessKey {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeDuplicatePayment, "message": "业务键已核销，禁止重复扣款"})}, nil
			}
		}
		// prepayment source: consume the M4-owned prepaid balance, reject shortfalls.
		sourceID := req.BusinessKey
		if req.PaymentKind == "prepayment" {
			var prepay *domain.Prepayment
			for i := range st.Prepayments {
				if st.Prepayments[i].ContractID == bill.ContractID && st.Prepayments[i].Status == "active" {
					prepay = &st.Prepayments[i]
					break
				}
			}
			if prepay == nil {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeInsufficientBalance, "message": "无可用预付款"})}, nil
			}
			amt := ratOrZero(req.Amount)
			if ratCmp(amt, ratOrZero(prepay.Balance)) > 0 {
				return platform.Result{Status: http.StatusPaymentRequired, Body: marshalBody(map[string]any{"code": CodeInsufficientBalance, "message": "预付款余额不足"})}, nil
			}
			prepay.Balance = ratDec(ratSub(ratOrZero(prepay.Balance), amt))
			prepay.Consumed = ratDec(ratAdd(ratOrZero(prepay.Consumed), amt))
			if ratIsZero(ratOrZero(prepay.Balance)) {
				prepay.Status = "exhausted"
			}
			sourceID = prepay.ID
		}
		if err := s.applyNetting(bill, st, nettingKind(req.PaymentKind), sourceID, req.Amount); err != nil {
			return failResult(err), nil
		}
		payment := domain.BillPayment{
			Metadata:      metadataOf(auth.RandomID("pay"), 1, actor, now),
			BillID:        id,
			PaymentKind:   req.PaymentKind,
			Amount:        req.Amount,
			AppliedAmount: req.Amount,
			BusinessKey:   req.BusinessKey,
			Channel:       req.Channel,
			Currency:      bill.Currency,
			Status:        "applied",
		}
		st.BillPayments = append(st.BillPayments, payment)
		bill.UpdatedAt = now
		tx.Emit(event(map[string]any{"billId": id, "businessKey": req.BusinessKey, "amount": req.Amount},
			"BillPaymentApplied", payment.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "bill.pay", id, req.Reason, traceID, nil, *bill)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(payment)}, nil
	})
	s.writeResult(w, res, err)
}

func validPaymentKind(k string) bool {
	switch k {
	case "cash", "prepayment", "balance", "transfer", "received":
		return true
	}
	return false
}

// nettingKind maps a payment kind onto a BalanceOffset source kind.
func nettingKind(paymentKind string) string {
	switch paymentKind {
	case "prepayment":
		return "prepayment"
	case "balance":
		return "balance"
	default:
		return "received"
	}
}

// ---- POST /api/v2/bills/{id}/invoices ----

type invoiceReq struct {
	InvoiceNo string `json:"invoiceNo"`
	Amount    string `json:"amount"`
	TaxRate   string `json:"taxRate"`
	Reason    string `json:"reason"`
}

func (s *Service) handleInvoice(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "bill.invoice", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req invoiceReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Amount == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "amount 与 reason 必填", newTrace(), false, nil)
		return
	}
	amt, okAmt := ratFromDecimal(req.Amount)
	if !okAmt || amt.Sign() <= 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "amount 须为正", newTrace(), false, nil)
		return
	}
	taxRate := ratOrZero(req.TaxRate)
	id := r.PathValue("id")
	now := s.nowStr()
	traceID := traceFromRequest(r)
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "bill-invoice", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		bill := findBillByID(st.Bills, id)
		if bill == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "账单不存在"})}, nil
		}
		if !billAllowedByTenant(m2, *bill, tenant) {
			return billForbiddenResult(), nil
		}
		invNo := req.InvoiceNo
		if invNo == "" {
			invNo = auth.RandomID("inv")
		}
		taxAmount := ratDec(ratRoundToMinUnit(newRatMul(amt, taxRate), currencyPrecision(bill.Currency)))
		inv := domain.BillInvoice{
			Metadata:  metadataOf(auth.RandomID("inv"), 1, actor, now),
			BillID:    id,
			InvoiceNo: invNo,
			Amount:    req.Amount,
			TaxRate:   req.TaxRate,
			TaxAmount: taxAmount,
			Currency:  bill.Currency,
			Status:    "issued",
		}
		st.BillInvoices = append(st.BillInvoices, inv)
		bill.UpdatedAt = now
		tx.Emit(event(map[string]any{"billId": id, "invoiceNo": invNo, "amount": req.Amount},
			"InvoiceUpdated", inv.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "bill.invoice", id, req.Reason, traceID, nil, inv)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(inv)}, nil
	})
	s.writeResult(w, res, err)
}

func newRatMul(a, b *big.Rat) *big.Rat { return new(big.Rat).Mul(a, b) }

// ---- POST /api/v2/bills/{id}/late-adjustments ----

type lateAdjustmentReq struct {
	Kind               string `json:"kind"`
	Amount             string `json:"amount"`
	RefLineID          string `json:"refLineId"`
	TargetCostPeriodID string `json:"targetCostPeriodId,omitempty"`
	Reason             string `json:"reason"`
}

func (s *Service) handleLateAdjustment(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "bill.adjust", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req lateAdjustmentReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Kind == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "kind 与 reason 必填", newTrace(), false, nil)
		return
	}
	amt, okAmt := ratFromDecimal(req.Amount)
	if !okAmt {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "amount 非法", newTrace(), false, nil)
		return
	}
	id := r.PathValue("id")
	now := s.nowStr()
	traceID := traceFromRequest(r)
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "bill-late-adjust", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		bill := findBillByID(st.Bills, id)
		if bill == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "账单不存在"})}, nil
		}
		if !billAllowedByTenant(m2, *bill, tenant) {
			return billForbiddenResult(), nil
		}
		if req.TargetCostPeriodID != "" {
			var found bool
			var closed bool
			for i := range st.CostPeriods {
				if st.CostPeriods[i].ID == req.TargetCostPeriodID {
					found = true
					closed = st.CostPeriods[i].Status == "closed"
					break
				}
			}
			if !found {
				return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "目标调整期间不存在"})}, nil
			}
			if closed {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "目标调整期间已关账，不可写入"})}, nil
			}
		}
		fpa := domain.FinalPeriodAdjustment{
			Metadata:     metadataOf(auth.RandomID("fpa"), 1, actor, now),
			BillID:       id,
			CostPeriodID: req.TargetCostPeriodID,
			Kind:         req.Kind,
			Amount:       req.Amount,
			RefLineID:    req.RefLineID,
			Status:       "applied",
		}
		la := domain.LateAdjustment{
			Metadata:            metadataOf(auth.RandomID("late"), 1, actor, now),
			Kind:                req.Kind,
			TargetBillID:        id,
			TargetCostPeriodID:  req.TargetCostPeriodID,
			RelatedAdjustmentID: fpa.ID,
			Amount:              req.Amount,
			Status:              "applied",
		}
		st.LateAdjustments = append(st.LateAdjustments, la)
		st.FinalPeriodAdjustments = append(st.FinalPeriodAdjustments, fpa)
		// 关账后差额入调整期：写关联调整单，不改历史关账。
		ln := domain.BillLine{
			Metadata:   metadataOf(auth.RandomID("bline"), 1, actor, now),
			BillID:     id,
			LineKind:   LineRefund,
			ItemKey:    "late:" + la.ID,
			ContractID: bill.ContractID,
			RefLineID:  req.RefLineID,
			Amount:     req.Amount,
			Currency:   bill.Currency,
			Status:     LineStatusPosted,
		}
		st.BillLines = append(st.BillLines, ln)
		bill.Outstanding = ratDec(ratAdd(ratOrZero(bill.Outstanding), amt))
		bill.Status = BillAdjusted
		bill.UpdatedAt = now
		tx.Emit(event(map[string]any{"billId": id, "relatedAdjustmentId": fpa.ID, "targetCostPeriodId": req.TargetCostPeriodID, "amount": req.Amount},
			"ProfitAdjustmentPosted", fpa.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "bill.adjust", id, req.Reason, traceID, nil, fpa)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(fpa)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/payments ----

func (s *Service) handleListPayments(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "bill.read", requestScope(r)); !ok {
		return
	}
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	billID := r.URL.Query().Get("billId")
	var crossTenant bool
	items := []domain.BillPayment{}
	s.db.ReadM4(func(st domain.M4State) {
		billsByID := map[string]domain.SettlementBill{}
		for _, b := range st.Bills {
			billsByID[b.ID] = b
		}
		if billID != "" && tenant != "" {
			if b, ok := billsByID[billID]; ok && !billAllowedByTenant(m2, b, tenant) {
				crossTenant = true
			}
		}
		for _, p := range st.BillPayments {
			if billID != "" && p.BillID != billID {
				continue
			}
			if tenant != "" {
				b, ok := billsByID[p.BillID]
				if !ok || !billAllowedByTenant(m2, b, tenant) {
					continue
				}
			}
			items = append(items, p)
		}
	})
	if crossTenant {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return
	}
	if items == nil {
		items = []domain.BillPayment{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

// ---- GET /api/v2/invoices ----

func (s *Service) handleListInvoices(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "bill.invoice", requestScope(r)); !ok {
		return
	}
	tenant := auth.TenantScope(r.Context())
	m2 := s.readM2()
	billID := r.URL.Query().Get("billId")
	var crossTenant bool
	items := []domain.BillInvoice{}
	s.db.ReadM4(func(st domain.M4State) {
		billsByID := map[string]domain.SettlementBill{}
		for _, b := range st.Bills {
			billsByID[b.ID] = b
		}
		if billID != "" && tenant != "" {
			if b, ok := billsByID[billID]; ok && !billAllowedByTenant(m2, b, tenant) {
				crossTenant = true
			}
		}
		for _, iv := range st.BillInvoices {
			if billID != "" && iv.BillID != billID {
				continue
			}
			if tenant != "" {
				b, ok := billsByID[iv.BillID]
				if !ok || !billAllowedByTenant(m2, b, tenant) {
					continue
				}
			}
			items = append(items, iv)
		}
	})
	if crossTenant {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return
	}
	if items == nil {
		items = []domain.BillInvoice{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

// ---- GET /api/v2/reconciliations ----

func (s *Service) handleListReconciliations(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "reconciliation.read", requestScope(r)); !ok {
		return
	}
	channel := r.URL.Query().Get("channel")
	start := r.URL.Query().Get("periodStart")
	end := r.URL.Query().Get("periodEnd")
	items := []domain.CostReconciliation{}
	s.db.ReadM4(func(st domain.M4State) {
		for _, rec := range st.CostReconciliations {
			if channel != "" && rec.Channel != channel {
				continue
			}
			if start != "" && rec.PeriodStart != start {
				continue
			}
			if end != "" && rec.PeriodEnd != end {
				continue
			}
			items = append(items, rec)
		}
	})
	if items == nil {
		items = []domain.CostReconciliation{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

// ---- POST /api/v2/reconciliations ----

type reconciliationReq struct {
	Channel     string `json:"channel"`
	PeriodStart string `json:"periodStart"`
	PeriodEnd   string `json:"periodEnd"`
	Reason      string `json:"reason"`
}

func (s *Service) handlePostReconciliation(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "reconciliation.write", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req reconciliationReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	m1 := s.readM1()
	m3 := s.readM3()
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM4(r.Context(), platform.Operation{Scope: "reconciliation", Key: idem, PayloadDigest: digest}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		rec := buildReconciliation(m1, m3, *st, req.Channel, req.PeriodStart, req.PeriodEnd, now)
		rec.Metadata = metadataOf(auth.RandomID("rec"), 1, actor, now)
		st.CostReconciliations = append(st.CostReconciliations, rec)
		tx.Emit(event(map[string]any{"channel": req.Channel, "periodStart": req.PeriodStart, "periodEnd": req.PeriodEnd, "internalEliminated": rec.InternalEliminated},
			"ReconciliationCompleted", rec.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "reconciliation.write", rec.ID, req.Reason, traceID, nil, rec)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(rec)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- shared ----

func failResult(err error) platform.Result {
	code := CodeConflict
	status := http.StatusUnprocessableEntity
	switch err {
	case ErrBillPeriodNotFound, ErrBillNotFound:
		code, status = CodeNotFound, http.StatusNotFound
	case ErrDuplicatePayment:
		code, status = CodeDuplicatePayment, http.StatusConflict
	case ErrInsufficientBalance, ErrInsufficientPrepay, ErrNettingOverrun:
		code, status = CodeInsufficientBalance, http.StatusPaymentRequired
	case ErrBillAlreadyClosed:
		code, status = CodeVersionConflict, http.StatusConflict
	case ErrInvalidAmount:
		code, status = CodeInvalidArgument, http.StatusUnprocessableEntity
	}
	return platform.Result{Status: status, Body: marshalBody(map[string]any{"code": code, "message": err.Error()})}
}

func ensureSlice(items []any) []any {
	if items == nil {
		return []any{}
	}
	return items
}
