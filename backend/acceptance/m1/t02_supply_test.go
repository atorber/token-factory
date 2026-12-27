//go:build m1

package m1

// TestT02 — 首选机型部分交付 + 底座报无基线替代机型 (M1-CONTRACTS §6).
// Assertions: 待测量机只进试租方案（kind=trial，不入可售/租金）、试租成本可查、
// 认证后重算交期、逐批 acceptedCards/billFrom 正确、替代机型仅工厂确认不自动改。

import (
	"net/http"
	"testing"

	"token-factory/internal/compute"
	"token-factory/internal/domain"
)

func TestT02(t *testing.T) {
	e := newM1Env(t, compute.Config{
		Catalog: []domain.Offer{
			{Provider: "mock", ExternalID: "a100-n1", Machine: "A100", Cards: 8, Region: "cn-north", Rate: "1.00", BillFrom: fixedNow, BillTo: "2026-12-31T00:00:00Z"},
			{Provider: "mock", ExternalID: "b200-x", Machine: "B200", Cards: 8, Region: "cn-north", Rate: "2.00", BillFrom: fixedNow, BillTo: "2026-12-31T00:00:00Z"},
		},
		Certified:      map[string]bool{},                        // A100/B200 均待测量（无基线）
		BatchPlan:      map[string][]int{"mock:a100-n1": {4, 4}}, // 部分交付：两批各 4 卡
		Alternatives:   map[string][]string{"mock:a100-n1": {"mock:b200-x"}},
		BillFromLagSec: 3600,
	})
	planner := e.token(t, plannerID, domain.RoleEnterpriseAdmin)

	// 需求量 12 超过首选 8 卡 → 底座报替代机型（无基线 B200），逐批 4/4 交付。
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", planner,
		map[string]any{"planId": "plan-1", "offerId": "mock:a100-n1", "quantity": 12, "reason": "部分交付+替代"},
		"Idempotency-Key: t02-dm")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create demand: %d %s", rec.Code, rec.Body.String())
	}
	var demand domain.ComputeDemand
	decode(t, rec, &demand)
	if demand.Status != "submitted" {
		t.Fatalf("demand status = %q, want submitted", demand.Status)
	}
	// 替代机型仅报告，offerId 不得自动切换。
	if demand.OfferID != "mock:a100-n1" {
		t.Fatalf("offerId auto-switched to %q", demand.OfferID)
	}
	if len(demand.Alternatives) != 1 || demand.Alternatives[0] != "mock:b200-x" {
		t.Fatalf("alternatives = %v, want [mock:b200-x]", demand.Alternatives)
	}

	// 逐批交付账：两批各 4 卡，billFrom 滞后于验收（+1h），待测量→trial 窗口（+24h）。
	rec = getReq(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	if rec.Code != http.StatusOK {
		t.Fatalf("demand detail: %d %s", rec.Code, rec.Body.String())
	}
	var detail struct {
		Deliveries []domain.Delivery `json:"deliveries"`
	}
	decode(t, rec, &detail)
	if len(detail.Deliveries) != 2 {
		t.Fatalf("expected 2 partial batches, got %d", len(detail.Deliveries))
	}
	d1, d2 := detail.Deliveries[0], detail.Deliveries[1]
	if d1.TotalCards != 4 || d2.TotalCards != 4 {
		t.Fatalf("batch cards = %d/%d, want 4/4", d1.TotalCards, d2.TotalCards)
	}
	if d1.BillFrom != "2026-01-01T01:00:00Z" || d2.BillFrom != "2026-01-01T01:00:00Z" {
		t.Fatalf("billFrom = %q/%q, want lagged 01:00:00Z", d1.BillFrom, d2.BillFrom)
	}
	if d1.BillTo != "2026-01-02T01:00:00Z" { // 待测量 trial +24h
		t.Fatalf("uncertified billTo = %q, want 24h trial window", d1.BillTo)
	}

	// 接受第一批 → 待测量只进试租（kind=trial，不入可售）。试租成本可查。
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/deliveries/"+d1.ID+"/accept", planner,
		map[string]any{"acceptedCards": 4, "inspection": "试租验收"},
		"Idempotency-Key: t02-a1", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("accept batch1: %d %s", rec.Code, rec.Body.String())
	}
	var acc struct {
		Delivery       domain.Delivery `json:"delivery"`
		RemainingCards int             `json:"remainingCards"`
	}
	decode(t, rec, &acc)
	if acc.Delivery.AcceptedCards != 4 || acc.Delivery.Status != "accepted" || acc.RemainingCards != 8 {
		t.Fatalf("accept1 = %s", rec.Body.String())
	}
	rec = getReq(t, e.h, "/api/v2/deliveries/"+d1.ID+"/charges", planner)
	if rec.Code != http.StatusOK {
		t.Fatalf("charges: %d %s", rec.Code, rec.Body.String())
	}
	var charges struct {
		Items []domain.TrialRentCost `json:"items"`
	}
	decode(t, rec, &charges)
	if len(charges.Items) < 1 || charges.Items[0].Kind != "trial" {
		t.Fatalf("expected trial charge, got %s", rec.Body.String())
	}
	if charges.Items[0].Amount != compute.MulDec("1.00", 4) {
		t.Fatalf("trial amount = %q, want %q", charges.Items[0].Amount, compute.MulDec("1.00", 4))
	}

	// 认证首选机型 A100 → 接受第二批；认证后重算交期（trial→rent，+720h）。
	e.mkt.SetCertified("A100", true)
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/deliveries/"+d2.ID+"/accept", planner,
		map[string]any{"acceptedCards": 4, "inspection": "认证后验收"},
		"Idempotency-Key: t02-a2", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("accept batch2: %d %s", rec.Code, rec.Body.String())
	}
	var acc2 struct {
		Delivery domain.Delivery `json:"delivery"`
	}
	decode(t, rec, &acc2)
	if acc2.Delivery.BillTo != "2026-01-31T01:00:00Z" { // rent +720h
		t.Fatalf("certified billTo = %q, want rent window recomputed", acc2.Delivery.BillTo)
	}
	rec = getReq(t, e.h, "/api/v2/deliveries/"+d2.ID+"/charges", planner)
	decode(t, rec, &charges)
	if len(charges.Items) < 1 || charges.Items[0].Kind != "rent" {
		t.Fatalf("expected rent charge after certification, got %s", rec.Body.String())
	}

	// 部分交付：8/12 已交付，需求单仍 partiallyDelivered；替代机型未自动改。
	rec = getReq(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	var finalDetail struct {
		Demand     domain.ComputeDemand `json:"demand"`
		Deliveries []domain.Delivery    `json:"deliveries"`
	}
	decode(t, rec, &finalDetail)
	if finalDetail.Demand.Status != "partiallyDelivered" {
		t.Fatalf("demand status = %q, want partiallyDelivered (8/12)", finalDetail.Demand.Status)
	}
	if finalDetail.Demand.OfferID != "mock:a100-n1" {
		t.Fatalf("offerId changed to %q", finalDetail.Demand.OfferID)
	}
}
