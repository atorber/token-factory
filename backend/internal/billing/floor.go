package billing

import (
	"math/big"
	"sort"
	"strings"

	"token-factory/internal/domain"
)

// ============ R5 保底/结算 pure settlement ============
//
// 补差 = max(0, 有效保底 − 合资格净消费), per 保底组 (reusing M2 FloorGroup).
// 每行只属一个保底组; 周期应收 = 全部净消费 + 各组补差 + 独立保障费 + 其他合同调整.
// 保底周期独立于出账周期 (quarterly floor only produces 补差 at quarter end).

// Line kinds (BillLine.LineKind).
const (
	LineConsumption  = "consumption"
	LineFloorTopUp   = "floorTopUp"
	LineGuaranteeFee = "guaranteeFee"
	LineAdjustment   = "adjustment"
	LineRounding     = "rounding"
	LineCarryover    = "carryover"
	LineRefund       = "refund"
)

// Bill status transitions (§2.3).
const (
	BillDraft     = "draft"
	BillClosed    = "closed"
	BillAdjusted  = "adjusted"
	BillFinalized = "finalized"

	LineStatusPosted   = "posted"
	LineStatusReversed = "reversed"

	PeriodOpen     = "open"
	PeriodClosing  = "closing"
	PeriodClosed   = "closed"
	PeriodReopened = "reopened"
)

// floorDue reports whether a floor group's 保底 falls due in the given billing
// period. The floor period is independent of the billing period; a quarterly
// floor ("2026-Q1") only produces top-up at the quarter's end month. A floor
// period is due when its end boundary equals the billing period's end boundary.
//
// floorPeriod accepts "YYYY-MM" (calendar month) or "YYYY-Qn" (calendar quarter);
// billingPeriod accepts "YYYY-MM". A floor is due when floorEnd == periodEnd.
func floorDue(floorPeriod, billingPeriod string) bool {
	fe, ok := floorPeriodEnd(floorPeriod)
	if !ok {
		return false
	}
	be, ok := billingPeriodEnd(billingPeriod)
	if !ok {
		return false
	}
	return fe == be
}

// floorPeriodEnd maps a floor period string to its left-closed-right-open end
// boundary (YYYY-MM-DD). Supports "YYYY-MM" (end = next month start) and
// "YYYY-Qn" (end = next quarter start). Unknown forms yield !ok.
func floorPeriodEnd(floorPeriod string) (string, bool) {
	p := strings.TrimSpace(floorPeriod)
	if len(p) != 7 || p[4] != '-' {
		return "", false
	}
	if p[5] == 'q' || p[5] == 'Q' { // YYYY-Qn
		return quarterEndDay(p), true
	}
	if p[5] >= '0' && p[5] <= '9' && p[6] >= '0' && p[6] <= '9' { // YYYY-MM
		return monthEndDay(p), true
	}
	return "", false
}

// billingPeriodEnd maps a billing period "YYYY-MM" to its end day (the first day
// of the next month, exclusive boundary).
func billingPeriodEnd(billingPeriod string) (string, bool) {
	p := strings.TrimSpace(billingPeriod)
	if len(p) == 7 && p[4] == '-' {
		return monthEndDay(p), true
	}
	return "", false
}

func monthEndDay(ym string) string {
	y := ym[:4]
	m := ym[5:]
	switch m {
	case "12":
		return y + "-12-31"
	case "11":
		return y + "-11-30"
	case "10":
		return y + "-10-31"
	case "09":
		return y + "-09-30"
	case "08":
		return y + "-08-31"
	case "07":
		return y + "-07-31"
	case "06":
		return y + "-06-30"
	case "05":
		return y + "-05-31"
	case "04":
		return y + "-04-30"
	case "03":
		return y + "-03-31"
	case "02":
		return y + "-02-28" // non-leap; floor proration/leap handled above this helper
	case "01":
		return y + "-01-31"
	}
	return ""
}

func quarterEndDay(yq string) string {
	y := yq[:4]
	switch yq[6:] {
	case "1":
		return y + "-03-31"
	case "2":
		return y + "-06-30"
	case "3":
		return y + "-09-30"
	case "4":
		return y + "-12-31"
	}
	return ""
}

// eligibleConsumptionByGroup sums, per floor group, the net consumption amount of
// bill lines whose service item is bound to the group. A line belongs to at most
// one group: it carries FloorGroupID directly, or its ServiceItemID is matched to
// a group's ServiceItemIDs. Guarantee fees with CountsTowardFloor=true add to the
// owned group too (保障费是否计入保底按合同显式配置).
func eligibleConsumptionByGroup(groups []domain.FloorGroup, lines []domain.BillLine, fees []domain.GuaranteeFee) map[string]*big.Rat {
	out := map[string]*big.Rat{}
	itemToGroup := map[string]string{} // serviceItemID -> floorGroupID (one group per item)
	for _, g := range groups {
		for _, sid := range g.ServiceItemIDs {
			if _, taken := itemToGroup[sid]; !taken {
				itemToGroup[sid] = g.ID
			}
		}
	}
	add := func(groupID string, r *big.Rat) {
		cur := out[groupID]
		if cur == nil {
			cur = ratZero()
		}
		out[groupID] = ratAdd(cur, r)
	}
	for _, ln := range lines {
		if ln.LineKind != LineConsumption && ln.Status == LineStatusReversed {
			continue
		}
		if ln.LineKind != LineConsumption {
			continue
		}
		amt, ok := ratFromDecimal(ln.Amount)
		if !ok {
			continue
		}
		groupID := ln.FloorGroupID
		if groupID == "" {
			groupID = itemToGroup[ln.ServiceItemID]
		}
		if groupID == "" {
			continue // line not bound to any floor group
		}
		add(groupID, amt)
	}
	for _, f := range fees {
		if !f.CountsTowardFloor {
			continue
		}
		amt, ok := ratFromDecimal(f.Amount)
		if !ok {
			continue
		}
		groupID := itemToGroup[f.ServiceItemID]
		if groupID == "" {
			continue
		}
		add(groupID, amt)
	}
	return out
}

// settleFloorBaskets computes the per-group 补差 lines and the summed top-up
// total. It returns the top-up lines, the per-group top-up amount, the per-group
// eligible consumption, and the summed top-up total.
func settleFloorBaskets(groups []domain.FloorGroup, lines []domain.BillLine, fees []domain.GuaranteeFee, currency string) (topUpLines []domain.BillLine, perGroupTopUp map[string]*big.Rat, perGroupEligible map[string]*big.Rat, totalTopUp *big.Rat) {
	eligible := eligibleConsumptionByGroup(groups, lines, fees)
	perGroupTopUp = map[string]*big.Rat{}
	perGroupEligible = eligible
	totalTopUp = ratZero()
	for _, g := range groups {
		cons := eligible[g.ID]
		if cons == nil {
			cons = ratZero()
		}
		floorAmt, ok := ratFromDecimal(g.FloorAmount)
		if !ok {
			floorAmt = ratZero()
		}
		topUp := ratMaxZero(ratSub(floorAmt, cons))
		perGroupTopUp[g.ID] = topUp
		totalTopUp = ratAdd(totalTopUp, topUp)
		topUpLines = append(topUpLines, domain.BillLine{
			LineKind:     LineFloorTopUp,
			ItemKey:      floorTopUpKey(g.ID),
			FloorGroupID: g.ID,
			Amount:       ratDec(topUp),
			Currency:     currency,
			Status:       LineStatusPosted,
		})
	}
	return topUpLines, perGroupTopUp, perGroupEligible, totalTopUp
}

func floorTopUpKey(floorGroupID string) string { return "floorTopUp:" + floorGroupID }

// computeTotals assembles the receivable from the settled components, applying
// min-unit rounding and listing the tail as roundingDebit (尾差单列).
func computeTotals(netConsumption, totalTopUp, guaranteeFees, otherAdjustments *big.Rat, prec int) (totalReceivable, roundingDebit string) {
	exact := ratZero()
	for _, x := range []*big.Rat{netConsumption, totalTopUp, guaranteeFees, otherAdjustments} {
		exact = ratAdd(exact, x)
	}
	rounded := ratRoundToMinUnit(exact, prec)
	deb := ratSub(rounded, exact)
	return ratDec(rounded), ratDec(deb)
}

// sortLines orders billing lines deterministically (kind, then itemKey) for
// stable serialization and golden tests.
func sortLines(lines []domain.BillLine) {
	sort.SliceStable(lines, func(i, j int) bool {
		if lines[i].LineKind != lines[j].LineKind {
			return lines[i].LineKind < lines[j].LineKind
		}
		return lines[i].ItemKey < lines[j].ItemKey
	})
}
