package billing

import (
	"errors"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
)

// Sentinels mapped onto HTTP codes by handlers.go.
var (
	ErrBillPeriodNotFound  = errors.New("BILL_PERIOD_NOT_FOUND")
	ErrBillNotFound        = errors.New("BILL_NOT_FOUND")
	ErrBillAlreadyClosed   = errors.New("BILL_ALREADY_CLOSED")
	ErrFloorGroupNotFound  = errors.New("FLOOR_GROUP_NOT_FOUND")
	ErrDuplicatePayment    = errors.New("DUPLICATE_PAYMENT")
	ErrInsufficientBalance = errors.New("INSUFFICIENT_BALANCE")
	ErrInsufficientPrepay  = errors.New("INSUFFICIENT_PREPAYMENT")
	ErrNettingOverrun      = errors.New("NETTING_OVERRUN")
	ErrInvalidAmount       = errors.New("INVALID_AMOUNT")
)

// closeReq is the POST /bills/close payload (§4.1).
type closeReq struct {
	BillPeriodID string `json:"billPeriodId"`
	Reason       string `json:"reason"`
}

// applyClose closes (settles) a billing period into a SettlementBill under the
// single writer. Idempotent: re-closing an already-closed bill returns it
// unchanged and adds no new floor top-ups (已存在补差行幂等返回).
//
// The bill is keyed by (billPeriodId, contractId). Net consumption comes from
// consumption BillLines: when the scope has none yet, they are derived from the
// M3 read-only state (Charge/Request/Usage + M2 ServiceItem/FloorGroup) and
// merged idempotently. Pre-seeded BillLines remain the compatibility source when
// present. Floor top-ups reuse M2 FloorGroup (读 m2), settled only when their
// period falls due; guarantee fees with CountsTowardFloor=false stay independent.
func (s *Service) applyClose(st *domain.M4State, m2 domain.M2State, m3 domain.M3State, req closeReq, actor, traceID, now string) (domain.SettlementBill, bool, error) {
	period := findBillPeriod(st.BillPeriods, req.BillPeriodID)
	if period == nil {
		return domain.SettlementBill{}, false, ErrBillPeriodNotFound
	}
	contractID := period.ContractID
	sc := scopeForPeriod(m2, period)
	currency := billCurrency(st, sc)

	// re-close idempotency: an already settled bill is returned unchanged.
	for i := range st.Bills {
		b := &st.Bills[i]
		if b.BillPeriodID == period.ID && b.ContractID == contractID && b.Status != BillDraft {
			return *b, false, nil
		}
	}

	// Find-or-create the draft bill.
	var bill *domain.SettlementBill
	for i := range st.Bills {
		if st.Bills[i].BillPeriodID == period.ID && st.Bills[i].ContractID == contractID {
			bill = &st.Bills[i]
			break
		}
	}
	if bill == nil {
		st.Bills = append(st.Bills, domain.SettlementBill{
			Metadata:     metadataOf(auth.RandomID("bill"), 1, actor, now),
			BillPeriodID: period.ID,
			ContractID:   contractID,
			Channel:      resolveChannelForBill(m2, m3, period),
			Currency:     currency,
			Status:       BillDraft,
		})
		bill = &st.Bills[len(st.Bills)-1]
	}
	bill.EnterpriseID = resolveEnterpriseForBill(m2, m3, period)
	bill.Channel = resolveChannelForBill(m2, m3, period)

	// M3→M4 喂线: derive consumption from M3 only when the scope has no lines yet
	// (idempotent merge; pre-seeded BillLines stay authoritative when present).
	if len(consumptionLines(st, sc, period)) == 0 {
		derived, _ := deriveConsumptionLines(m3, m2, sc, period, actor, now)
		mergeConsumptionLines(st, derived)
	}
	consumption := consumptionLines(st, sc, period)
	fees := guaranteeFees(st, sc, period)
	groups := dueFloorGroups(m2, sc, period.Period)

	// already-present floor top-up lines (幂等: never add a duplicate).
	existing := map[string]bool{}
	for _, ln := range st.BillLines {
		if ln.BillID == bill.ID && ln.LineKind == LineFloorTopUp {
			existing[ln.ItemKey] = true
		}
	}

	topUpLines, _, _, totalTopUp := settleFloorBaskets(groups, consumption, fees, currency)

	netConsumption := ratZero()
	for _, ln := range consumption {
		amt, ok := ratFromDecimal(ln.Amount)
		if ok {
			netConsumption = ratAdd(netConsumption, amt)
		}
	}
	guaranteeTotal := ratZero()
	for _, f := range fees {
		if f.CountsTowardFloor {
			continue // already part of eligible consumption; not double-counted as 保障费
		}
		amt, ok := ratFromDecimal(f.Amount)
		if ok {
			guaranteeTotal = ratAdd(guaranteeTotal, amt)
		}
	}
	// 其他合同调整 already recorded against this bill.
	adjustments := ratZero()
	for _, a := range st.BillAdjustments {
		if a.BillID == bill.ID && a.Status == "applied" {
			amt, ok := ratFromDecimal(a.Amount)
			if ok {
				adjustments = ratAdd(adjustments, amt)
			}
		}
	}

	prec := currencyPrecision(currency)
	total, rounding := computeTotals(netConsumption, totalTopUp, guaranteeTotal, adjustments, prec)
	// 尾差单列: fold in the M3 per-charge rounding tail for derived consumption lines.
	m3Tail := m3RoundingForLines(m3, consumption)
	roundingDebit := ratDec(ratAdd(ratOrZero(rounding), m3Tail))

	// (Re)write the aggregates.
	bill.NetConsumption = ratDec(netConsumption)
	bill.FloorTopUps = ratDec(totalTopUp)
	bill.GuaranteeFees = ratDec(guaranteeTotal)
	bill.OtherAdjustments = ratDec(adjustments)
	bill.RoundingDebit = roundingDebit
	bill.TotalReceivable = total
	bill.Outstanding = ratDec(ratSub(ratOrZero(total), ratAdd(ratAdd(ratOrZero(bill.PrepaidApplied), ratOrZero(bill.BalanceApplied)), ratOrZero(bill.ReceivedApplied))))
	previouslyClosed := bill.Status == BillClosed || bill.Status == BillAdjusted || bill.Status == BillFinalized
	bill.Status = BillClosed
	bill.UpdatedAt = now

	// Persist consumption lines (bound to the bill) and floor top-up lines.
	markBillID(st.BillLines, sc, bill.ID)
	for _, tl := range topUpLines {
		if existing[tl.ItemKey] {
			continue
		}
		tl.Metadata = metadataOf(auth.RandomID("bline"), 1, actor, now)
		tl.BillID = bill.ID
		tl.ContractID = contractID
		tl.PeriodStart = period.StartAt
		tl.PeriodEnd = period.EndAt
		st.BillLines = append(st.BillLines, tl)
	}

	if !previouslyClosed {
		// mark bill period closed
		for i := range st.BillPeriods {
			if st.BillPeriods[i].ID == period.ID {
				st.BillPeriods[i].Status = PeriodClosed
			}
		}
	}
	return *bill, !previouslyClosed, nil
}

// markBillID attaches in-scope consumption-bearing lines to the bill.
func markBillID(lines []domain.BillLine, sc billScope, billID string) {
	for i := range lines {
		if sc.hasContract(lines[i].ContractID) && lines[i].LineKind != LineFloorTopUp && lines[i].BillID == "" {
			lines[i].BillID = billID
		}
	}
}

func findBillPeriod(periods []domain.BillPeriod, id string) *domain.BillPeriod {
	for i := range periods {
		if periods[i].ID == id {
			return &periods[i]
		}
	}
	return nil
}

func findBillByID(bills []domain.SettlementBill, id string) *domain.SettlementBill {
	for i := range bills {
		if bills[i].ID == id {
			return &bills[i]
		}
	}
	return nil
}

func findFloorGroup(groups []domain.FloorGroup, id string) *domain.FloorGroup {
	for i := range groups {
		if groups[i].ID == id {
			return &groups[i]
		}
	}
	return nil
}

// consumptionLines returns in-scope net-consumption BillLines that fall in the
// billing window (left-closed right-open) and are not reversed.
func consumptionLines(st *domain.M4State, sc billScope, period *domain.BillPeriod) []domain.BillLine {
	var out []domain.BillLine
	for _, ln := range st.BillLines {
		if ln.LineKind != LineConsumption || ln.Status == LineStatusReversed || !sc.hasContract(ln.ContractID) {
			continue
		}
		if !withinWindow(ln.PeriodStart, ln.PeriodEnd, period.StartAt, period.EndAt) {
			continue
		}
		out = append(out, ln)
	}
	return out
}

// guaranteeFees returns active in-scope guarantee fees within the window.
func guaranteeFees(st *domain.M4State, sc billScope, period *domain.BillPeriod) []domain.GuaranteeFee {
	var out []domain.GuaranteeFee
	for _, f := range st.GuaranteeFees {
		if f.Status != "active" || !sc.hasContract(f.ContractID) {
			continue
		}
		if !withinWindow(f.PeriodStart, f.PeriodEnd, period.StartAt, period.EndAt) {
			continue
		}
		out = append(out, f)
	}
	return out
}

// dueFloorGroups returns in-scope floor groups whose 保底 falls due this billing
// period (保底周期独立于出账周期).
func dueFloorGroups(m2 domain.M2State, sc billScope, billingPeriod string) []domain.FloorGroup {
	var out []domain.FloorGroup
	for _, g := range m2.FloorGroups {
		if !sc.hasContract(g.ContractID) {
			continue
		}
		if g.Period != "" && !floorDue(g.Period, billingPeriod) {
			continue
		}
		out = append(out, g)
	}
	return out
}

func findContract(cs []domain.Contract, id string) *domain.Contract {
	for i := range cs {
		if cs[i].ID == id {
			return &cs[i]
		}
	}
	return nil
}

// billCurrency resolves the settlement currency from the first in-scope bill line,
// defaulting to CNY.
func billCurrency(st *domain.M4State, sc billScope) string {
	for _, ln := range st.BillLines {
		if sc.hasContract(ln.ContractID) && ln.Currency != "" {
			return ln.Currency
		}
	}
	return "CNY"
}

// parseWindowTime parses RFC3339, RFC3339Nano, or YYYY-MM-DD into UTC time.
func parseWindowTime(s string) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

// withinWindow reports whether an item (empty bounds = always) overlaps
// [start,end) — left-closed right-open.
func withinWindow(ls, le, ws, we string) bool {
	if ws == "" && we == "" {
		return true
	}
	if ls == "" && le == "" {
		return true
	}
	tls, okLS := parseWindowTime(ls)
	tle, okLE := parseWindowTime(le)
	tws, okWS := parseWindowTime(ws)
	twe, okWE := parseWindowTime(we)
	if (ls == "" || okLS) && (le == "" || okLE) && (ws == "" || okWS) && (we == "" || okWE) {
		if okLS && okWE && !tls.Before(twe) {
			return false
		}
		if okLE && okWS && !tle.After(tws) {
			return false
		}
		return true
	}
	// item starts before window end, and item ends after window start.
	if ls != "" && we != "" && ls >= we {
		return false
	}
	if le != "" && ws != "" && le <= ws {
		return false
	}
	return true
}

// ---- netting (核销) applied by the payments/adjustments paths ----

// applyNetting nets `amount` against the bill's receivable from a source, refuses
// duplicate business keys and over-netting, and writes a BalanceOffset.
func (s *Service) applyNetting(bill *domain.SettlementBill, st *domain.M4State, kind, sourceID, amount string) error {
	amt, ok := ratFromDecimal(amount)
	if !ok || amt.Sign() <= 0 {
		return ErrInvalidAmount
	}
	outstanding := ratOrZero(bill.Outstanding)
	if ratCmp(amt, outstanding) > 0 {
		return ErrNettingOverrun
	}
	switch kind {
	case "prepayment":
		bill.PrepaidApplied = ratDec(ratAdd(ratOrZero(bill.PrepaidApplied), amt))
	case "balance":
		bill.BalanceApplied = ratDec(ratAdd(ratOrZero(bill.BalanceApplied), amt))
	default: // received (cash/transfer)
		bill.ReceivedApplied = ratDec(ratAdd(ratOrZero(bill.ReceivedApplied), amt))
	}
	bill.BalanceApplied = ratDec(ratOrZero(bill.BalanceApplied))
	bill.Outstanding = ratDec(ratSub(outstanding, amt))
	st.BalanceOffsets = append(st.BalanceOffsets, domain.BalanceOffset{
		Metadata:   metadataOf(auth.RandomID("off"), 1, "", s.nowStr()),
		BillID:     bill.ID,
		SourceKind: kind,
		SourceID:   sourceID,
		Amount:     amount,
		Status:     "applied",
	})
	return nil
}
