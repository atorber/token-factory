//go:build m1

package m1

// TestRelease — 资源释放回执、卡数回收、独立扩缩容（D 扩容不动 P 见 TestT04）.

import (
	"encoding/json"
	"net/http"
	"testing"

	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/quality"
)

func deliveryCatalog() compute.Config {
	return compute.Config{
		Now: func() string { return fixedNow },
		Catalog: []domain.Offer{
			{Provider: "mock", ExternalID: "a100-rel", Machine: "A100", Cards: 8, Region: "cn-north", Rate: "1.00", BillFrom: fixedNow, BillTo: "2026-12-31T00:00:00Z"},
		},
		Certified: map[string]bool{"A100": true},
	}
}

// submitAndAccept creates one demand and fully accepts its single 8-card batch,
// returning the accepted delivery id.
func submitAndAccept(t *testing.T, e *m1env, planner string) (demandID, deliveryID string) {
	t.Helper()
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", planner,
		map[string]any{"planId": "rel-1", "offerId": "mock:a100-rel", "quantity": 8, "reason": "交付"},
		"Idempotency-Key: rel-dm")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create demand: %d %s", rec.Code, rec.Body.String())
	}
	var demand domain.ComputeDemand
	decode(t, rec, &demand)
	rec = getReq(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	var detail struct {
		Deliveries []domain.Delivery `json:"deliveries"`
	}
	decode(t, rec, &detail)
	if len(detail.Deliveries) != 1 {
		t.Fatalf("expected 1 delivery, got %d", len(detail.Deliveries))
	}
	d := detail.Deliveries[0]
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/deliveries/"+d.ID+"/accept", planner,
		map[string]any{"acceptedCards": 8, "inspection": "验收"},
		"Idempotency-Key: rel-accept", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("accept delivery: %d %s", rec.Code, rec.Body.String())
	}
	return demand.ID, d.ID
}

// TestReleaseDelivery: delivery release emits a release receipt + ResourceReleased
// event and records the final release charge.
func TestReleaseDelivery(t *testing.T) {
	e := newM1Env(t, deliveryCatalog())
	planner := e.token(t, plannerID, domain.RoleEnterpriseAdmin)
	_, deliveryID := submitAndAccept(t, e, planner)

	rec := doReq(t, e.h, http.MethodPost, "/api/v2/deliveries/"+deliveryID+"/release", planner,
		map[string]string{"reason": "试租结束"},
		"Idempotency-Key: rel-rel", "If-Match: \"2\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("release delivery: %d %s", rec.Code, rec.Body.String())
	}
	var released domain.Delivery
	decode(t, rec, &released)
	if released.Status != "released" || released.ReleaseReceipt == "" {
		t.Fatalf("release receipt missing: %s", rec.Body.String())
	}

	rec = getReq(t, e.h, "/api/v2/deliveries/"+deliveryID+"/charges", planner)
	if rec.Code != http.StatusOK {
		t.Fatalf("charges: %d %s", rec.Code, rec.Body.String())
	}
	var charges struct {
		Items []domain.TrialRentCost `json:"items"`
	}
	decode(t, rec, &charges)
	foundRelease := false
	for _, c := range charges.Items {
		if c.Kind == "release" {
			foundRelease = true
		}
	}
	if !foundRelease {
		t.Fatalf("no release charge: %s", rec.Body.String())
	}

	evs := e.pendingEvents(t, "ResourceReleased")
	if len(evs) == 0 {
		t.Fatal("ResourceReleased event not emitted for delivery release")
	}
	var payload map[string]any
	if err := json.Unmarshal(evs[len(evs)-1].Payload, &payload); err != nil {
		t.Fatalf("payload not JSON: %v", err)
	}
	if _, ok := payload["releaseReceipt"].(string); !ok {
		t.Fatalf("ResourceReleased payload missing releaseReceipt: %s", evs[len(evs)-1].Payload)
	}
}

// TestReleaseLine: line release reclaims cards and emits a release receipt.
func TestReleaseLine(t *testing.T) {
	e := newM1Env(t, deliveryCatalog(), func(e *m1env) {
		e.run.Set("mixed", quality.ScenarioSpec{Points: []domain.FeasiblePoint{mixedPoint()}, Passed: true})
	})
	engineer := e.token(t, engineerID, domain.RoleEnterpriseAdmin)
	qa := e.token(t, qaID, domain.RoleEnterpriseAdmin)
	ops := e.token(t, opsID, domain.RoleEnterpriseAdmin)
	planner := e.token(t, plannerID, domain.RoleEnterpriseAdmin)

	recipeID, _ := publishMixedBaseline(t, e, engineer, qa, "mdl-rel", "eng-rel", "fp16", "mixed", "A100")
	_, deliveryID := submitAndAccept(t, e, planner)

	lineID, revID := createLine(t, e, ops, map[string]any{
		"name":            "释放线",
		"modelId":         "mdl-rel",
		"recipeVersionId": recipeID,
		"topology":        "mixed",
		"groups":          []map[string]any{{"role": "full", "machine": "A100", "cardsPerReplica": 8, "replicas": 1, "precision": "fp16"}},
		"deliveryId":      deliveryID,
		"reason":          "投产",
	})

	// preheat → commission → serving → drain → release.
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/lines/"+lineID+"/preheat", ops,
		map[string]any{"revisionId": revID, "reason": "预热"}, "Idempotency-Key: rel-ph")
	if rec.Code != http.StatusOK {
		t.Fatalf("preheat: %d %s", rec.Code, rec.Body.String())
	}
	var ph struct {
		AcceptanceID string `json:"acceptanceId"`
	}
	decode(t, rec, &ph)
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/lines/"+lineID+"/commission", ops,
		map[string]any{"revisionId": revID, "acceptanceId": ph.AcceptanceID}, "Idempotency-Key: rel-com")
	if rec.Code != http.StatusOK {
		t.Fatalf("commission: %d %s", rec.Code, rec.Body.String())
	}
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/lines/"+lineID+"/drain", ops,
		map[string]any{"reason": "排空"}, "Idempotency-Key: rel-drain")
	if rec.Code != http.StatusOK {
		t.Fatalf("drain: %d %s", rec.Code, rec.Body.String())
	}
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/lines/"+lineID+"/release", ops,
		map[string]any{"reason": "释放"}, "Idempotency-Key: rel-line-rel")
	if rec.Code != http.StatusOK {
		t.Fatalf("line release: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		ReleaseReceipt string `json:"releaseReceipt"`
		ReclaimedCards int    `json:"reclaimedCards"`
		Status         string `json:"status"`
	}
	decode(t, rec, &out)
	if out.ReleaseReceipt == "" || out.Status != "offline" || out.ReclaimedCards != 8 {
		t.Fatalf("line release = %s", rec.Body.String())
	}

	// Cards reclaimed: the delivery allocation is removed.
	m := e.readM1Snap()
	for _, a := range m.Allocations {
		if a.DeliveryID == deliveryID {
			t.Fatalf("allocation not reclaimed: %+v", a)
		}
	}
	if evs := e.pendingEvents(t, "ResourceReleased"); len(evs) == 0 {
		t.Fatal("no ResourceReleased event for line release")
	}
}
