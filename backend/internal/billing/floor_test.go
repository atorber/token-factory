package billing

import (
	"testing"

	"token-factory/internal/domain"
)

func TestT14FloorSettlementPure(t *testing.T) {
	groups := []domain.FloorGroup{{
		Metadata:       domain.Metadata{ID: "fg1"},
		ContractID:     "c1",
		Period:         "2026-Q1",
		FloorAmount:    "100000",
		ServiceItemIDs: []string{"si1", "si2"},
	}}
	// 两商品净消费 65000。
	consumption := []domain.BillLine{
		{LineKind: LineConsumption, ServiceItemID: "si1", Amount: "40000", Currency: "CNY", Status: LineStatusPosted},
		{LineKind: LineConsumption, ServiceItemID: "si2", Amount: "25000", Currency: "CNY", Status: LineStatusPosted},
	}
	// 独立保障费 8000（不计入保底）。
	fees := []domain.GuaranteeFee{{ContractID: "c1", ServiceItemID: "si1", Amount: "8000", CountsTowardFloor: false}}

	topLines, perGroup, _, totalTopUp := settleFloorBaskets(groups, consumption, fees, "CNY")
	if ratDec(totalTopUp) != "35000" {
		t.Fatalf("补差 want 35000, got %s", ratDec(totalTopUp))
	}
	if ratDec(perGroup["fg1"]) != "35000" {
		t.Fatalf("per group top-up want 35000, got %s", ratDec(perGroup["fg1"]))
	}
	if len(topLines) != 1 || topLines[0].ItemKey != floorTopUpKey("fg1") {
		t.Fatalf("top-up lines unexpected: %+v", topLines)
	}

	// 周期应收 = 净消费 65000 + 补差 35000 + 保障费 8000 = 108000。
	total, rounding := computeTotals(ratOrZero("65000"), totalTopUp, ratOrZero("8000"), ratOrZero("0"), 2)
	if total != "108000" {
		t.Fatalf("应收 want 108000, got %s", total)
	}
	if rounding != "0" {
		t.Fatalf("roundingDebit want 0, got %s", rounding)
	}
}

func TestT14GuaranteeFeeCountsTowardFloor(t *testing.T) {
	groups := []domain.FloorGroup{{Metadata: domain.Metadata{ID: "fg1"}, ContractID: "c1", Period: "2026-Q1", FloorAmount: "100000", ServiceItemIDs: []string{"si1"}}}
	// 净消费 90000，保障费 8000 计入保底 → 合资格 98000 → 补差 2000。
	consumption := []domain.BillLine{{LineKind: LineConsumption, ServiceItemID: "si1", Amount: "90000", Currency: "CNY", Status: LineStatusPosted}}
	fees := []domain.GuaranteeFee{{ContractID: "c1", ServiceItemID: "si1", Amount: "8000", CountsTowardFloor: true}}
	_, perGroup, _, totalTopUp := settleFloorBaskets(groups, consumption, fees, "CNY")
	if ratDec(totalTopUp) != "2000" {
		t.Fatalf("补差 want 2000, got %s", ratDec(totalTopUp))
	}
	_ = perGroup
}

func TestFloorDueIndependentOfBillingPeriod(t *testing.T) {
	// 季度保底只在季度末补差。
	if floorDue("2026-Q1", "2026-01") {
		t.Fatalf("Q1 floor must not be due in January")
	}
	if floorDue("2026-Q1", "2026-02") {
		t.Fatalf("Q1 floor must not be due in February")
	}
	if !floorDue("2026-Q1", "2026-03") {
		t.Fatalf("Q1 floor must be due at quarter end (March)")
	}
	// 月度保底月结。
	if !floorDue("2026-01", "2026-01") {
		t.Fatalf("monthly floor must be due in its own month")
	}
	if floorDue("2026-01", "2026-02") {
		t.Fatalf("monthly floor must not be due in a later month")
	}
}

func TestRoundingTailDiff(t *testing.T) {
	// 100.005 rounds to 100.01 → 尾差 0.005。
	rounded, tail := computeTotals(ratOrZero("100.005"), ratOrZero("0"), ratOrZero("0"), ratOrZero("0"), 2)
	if rounded != "100.01" {
		t.Fatalf("rounded want 100.01, got %s", rounded)
	}
	if tail != "0.005" {
		t.Fatalf("tail want 0.005, got %s", tail)
	}
}

func TestEachLineBelongsToOneFloorGroup(t *testing.T) {
	g1 := domain.FloorGroup{Metadata: domain.Metadata{ID: "fg1"}, ContractID: "c1", FloorAmount: "1000", ServiceItemIDs: []string{"si1"}}
	g2 := domain.FloorGroup{Metadata: domain.Metadata{ID: "fg2"}, ContractID: "c1", FloorAmount: "2000", ServiceItemIDs: []string{"si2"}}
	lines := []domain.BillLine{
		{LineKind: LineConsumption, FloorGroupID: "fg1", ServiceItemID: "si1", Amount: "500", Status: LineStatusPosted},
		{LineKind: LineConsumption, FloorGroupID: "fg2", ServiceItemID: "si2", Amount: "1500", Status: LineStatusPosted},
	}
	eligible := eligibleConsumptionByGroup([]domain.FloorGroup{g1, g2}, lines, nil)
	if ratDec(eligible["fg1"]) != "500" {
		t.Fatalf("fg1 eligible want 500, got %s", ratDec(eligible["fg1"]))
	}
	if ratDec(eligible["fg2"]) != "1500" {
		t.Fatalf("fg2 eligible want 1500, got %s", ratDec(eligible["fg2"]))
	}
}
