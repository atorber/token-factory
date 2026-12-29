package billing

import (
	"math/big"
	"sort"

	"token-factory/internal/domain"
)

// ============ 底座对账 (T19 / R5 对账) ============
//
// Reconciles lease billing against M1 charges/offers/delivery/allocation and
// imported cost; missing cost shows 未知 (never a fabricated zero); missing fee
// shows provisional; internal-channel revenue is netted (internalEliminated).
// Distinct from M3's domain.Reconciliation (usage/charge/ledger 对账).

// CostReconciliation statuses (§2.3).
const (
	RecRunning    = "running"
	RecBalanced   = "balanced"
	RecUnbalanced = "unbalanced"
)

// prorateAmount returns amt scaled by the fraction of [itemStart, itemEnd)
// that falls inside [winStart, winEnd). When either interval is unbounded or
// unparseable, or when the item lies completely within the window, amt is
// returned unchanged.
func prorateAmount(amt *big.Rat, itemStart, itemEnd, winStart, winEnd string) *big.Rat {
	if itemStart == "" || itemEnd == "" || winStart == "" || winEnd == "" {
		return amt
	}
	is, okIS := parseWindowTime(itemStart)
	ie, okIE := parseWindowTime(itemEnd)
	ws, okWS := parseWindowTime(winStart)
	we, okWE := parseWindowTime(winEnd)
	if !okIS || !okIE || !okWS || !okWE {
		return amt
	}
	total := ie.Sub(is)
	if total <= 0 {
		return amt
	}
	ovStart := is
	if ws.After(ovStart) {
		ovStart = ws
	}
	ovEnd := ie
	if we.Before(ovEnd) {
		ovEnd = we
	}
	overlap := ovEnd.Sub(ovStart)
	if overlap <= 0 {
		return ratZero()
	}
	if overlap == total {
		return amt
	}
	frac := new(big.Rat).SetFrac(big.NewInt(int64(overlap)), big.NewInt(int64(total)))
	return newRatMul(amt, frac)
}

// buildReconciliation computes one cost reconciliation from read-only M1/M3/M4
// inputs. It returns a known-format reconciliation (running → computed status).
func buildReconciliation(m1 domain.M1State, m3 domain.M3State, m4 domain.M4State, channel, start, end, now string) domain.CostReconciliation {
	rec := domain.CostReconciliation{
		Metadata:    metadataOf("rec-"+channel+"-"+start+"-"+end, 1, "", now),
		Channel:     channel,
		PeriodStart: start,
		PeriodEnd:   end,
		Items:       []domain.CostReconciliationItem{},
		Status:      RecRunning,
	}

	// group M1 delivery charges -> expected amount per delivery (prorated when
	// crossing a lease/period boundary). Pending/disputed release receipts are
	// held out of settled expected charges so they are never mis-released.
	expectedByDelivery := map[string]*big.Rat{}
	pendingDeliveryNotes := []domain.CostReconciliationItem{}
	for _, c := range m1.TrialRentCosts {
		if !withinWindow(c.From, c.To, start, end) {
			continue
		}
		if c.Kind == "release" {
			continue
		}
		amt, ok := ratFromDecimal(c.Amount)
		if !ok {
			continue
		}
		amt = prorateAmount(amt, c.From, c.To, start, end)
		if c.Kind == "disputed" || c.Kind == "pending_release" {
			pendingDeliveryNotes = append(pendingDeliveryNotes, domain.CostReconciliationItem{
				Kind:           "provisional",
				ItemKey:        "delivery:" + c.DeliveryID,
				ExpectedAmount: ratDec(amt),
				Diff:           "unknown",
				Note:           "退租/争议回执待核对，核实前不误计不误释放",
			})
			continue
		}
		cur := expectedByDelivery[c.DeliveryID]
		if cur == nil {
			cur = ratZero()
		}
		expectedByDelivery[c.DeliveryID] = ratAdd(cur, amt)
	}

	// M4 cost sources -> actual imported/verified cost per delivery. Sources
	// still in "pending" status (receipt awaiting confirmation) stay provisional
	// and never balance/release a delivery charge.
	actualByDelivery := map[string]*big.Rat{}
	pendingSources := []domain.CostReconciliationItem{}
	for _, cs := range m4.CostSources {
		if cs.DeliveryID == "" {
			continue
		}
		if !withinWindow(cs.PeriodStart, cs.PeriodEnd, start, end) {
			continue
		}
		amt, ok := ratFromDecimal(cs.Amount)
		if !ok {
			if cs.Status == "pending" {
				pendingSources = append(pendingSources, domain.CostReconciliationItem{
					Kind:    "provisional",
					ItemKey: "delivery:" + cs.DeliveryID,
					Diff:    "provisional",
					Note:    "待核对回执，金额未核实",
				})
			}
			continue
		}
		amt = prorateAmount(amt, cs.PeriodStart, cs.PeriodEnd, start, end)
		if cs.Status == "pending" {
			pendingSources = append(pendingSources, domain.CostReconciliationItem{
				Kind:         "provisional",
				ItemKey:      "delivery:" + cs.DeliveryID,
				ActualAmount: ratDec(amt),
				Diff:         "provisional",
				Note:         "待核对回执，未核实前不计入已确认成本/不释放",
			})
			continue
		}
		cur := actualByDelivery[cs.DeliveryID]
		if cur == nil {
			cur = ratZero()
		}
		actualByDelivery[cs.DeliveryID] = ratAdd(cur, amt)
	}

	var items []domain.CostReconciliationItem
	items = append(items, pendingDeliveryNotes...)
	items = append(items, pendingSources...)
	// every charged delivery must have a matching imported cost.
	for deliveryID, expected := range expectedByDelivery {
		actual, hasCost := actualByDelivery[deliveryID]
		it := domain.CostReconciliationItem{
			Kind:           "charge",
			ItemKey:        "delivery:" + deliveryID,
			ExpectedAmount: ratDec(expected),
		}
		if !hasCost {
			// 缺成本 → 未知 (never zero).
			it.Kind = "unknown"
			it.Diff = "unknown"
		} else {
			it.ActualAmount = ratDec(actual)
			diff := ratSub(expected, actual)
			if ratIsZero(diff) {
				it.Diff = "0"
			} else {
				it.Diff = ratDec(diff)
			}
		}
		items = append(items, it)
	}
	// cost present without any M1 charge → 缺费用暂估 (provisional).
	for deliveryID, actual := range actualByDelivery {
		if _, ok := expectedByDelivery[deliveryID]; ok {
			continue
		}
		items = append(items, domain.CostReconciliationItem{
			Kind:         "provisional",
			ItemKey:      "delivery:" + deliveryID,
			ActualAmount: ratDec(actual),
			Diff:         "provisional",
		})
	}

	// internal channel: net revenue elimination (内部收入合并抵消).
	if channel == ChannelInternal || channel == "" {
		elim := ratOrZero(internalRevenueInWindow(m3, start, end))
		rec.InternalEliminated = ratDec(elim)
		if channel == ChannelInternal {
			items = append(items, domain.CostReconciliationItem{
				Kind:    "internal",
				ItemKey: "internal-revenue-netted",
				Diff:    ratDec(ratNeg(elim)),
			})
		}
	}

	sort.SliceStable(items, func(i, j int) bool { return items[i].Kind < items[j].Kind })
	rec.Items = items
	rec.Status = RecBalanced
	for _, it := range items {
		if it.Kind == "internal" {
			continue // elimination rows are informational, not a difference
		}
		if it.Diff == "unknown" || it.Diff == "provisional" || (it.Diff != "0" && it.Diff != "") {
			rec.Status = RecUnbalanced
			break
		}
	}
	return rec
}

// internalRevenueInWindow sums internal-channel debit ledger amounts (negative in
// ledger) over [start,end), representing internal revenue to be eliminated.
func internalRevenueInWindow(m3 domain.M3State, start, end string) string {
	sum := ratZero()
	for _, e := range m3.AccountLedgers {
		if e.Channel != ChannelInternal || e.Kind != "debit" {
			continue
		}
		if (start != "" || end != "") && e.CreatedAt != "" {
			if !withinWindow(e.CreatedAt, "", start, end) {
				continue
			}
		}
		amt, ok := ratFromDecimal(e.Amount)
		if !ok {
			continue
		}
		sum = ratAdd(sum, amt)
	}
	return ratDec(sum)
}

// findReconciliation returns a stored reconciliation by id.
func findReconciliation(recs []domain.CostReconciliation, id string) *domain.CostReconciliation {
	for i := range recs {
		if recs[i].ID == id {
			return &recs[i]
		}
	}
	return nil
}
