//go:build e

package e

// Fault & decommission/lease-return cost linkage (E cost side):
//   - All 8 buckets (production, reserve, idle, fault, failureLoss, test, build,
//     abnormal) are collected separately and conserved against base charges.
//   - Lease-expiration / return-boundary window slicing rejects overlapping
//     segments and prorates cross-boundary lease charges accurately in
//     POST /api/v2/cost-reconciliations.
//   - Pending receipt (pendingReceipt=true / CostSource.status=pending /
//     TrialRentCost.kind=disputed) is neither mis-counted into production nor
//     mis-released/balanced before verification.
//   - Verifying a pending receipt into an OPEN period promotes it to imported;
//     verifying into a CLOSED period emits a linked cross-period adjustment
//     without rewriting the closed period. Re-verify is idempotent.

import (
	"net/http"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

func TestEA_FaultAndDecommissionBucketsAndPendingReceipt(t *testing.T) {
	e := newEAAccountingEnv(t)

	const (
		janStart = "2027-01-01T00:00:00Z"
		janMid   = "2027-01-16T00:00:00Z"
		febStart = "2027-02-01T00:00:00Z"
		febMid   = "2027-02-16T00:00:00Z"
		marStart = "2027-03-01T00:00:00Z"
	)

	if err := e.st.Mutate(func(s *store.State) error {
		s.M4.CostPeriods = append(s.M4.CostPeriods,
			domain.CostPeriod{Metadata: eaSeedMeta("cp-jan", janStart), Period: "2027-01", StartAt: janStart, EndAt: febStart, Status: "estimated"},
			domain.CostPeriod{Metadata: eaSeedMeta("cp-feb", febStart), Period: "2027-02", StartAt: febStart, EndAt: marStart, Status: "estimated"},
		)
		s.M4.AllocationRules = append(s.M4.AllocationRules,
			domain.AllocationRuleVersion{Metadata: eaSeedMeta("ar-1", janStart), Version: "v1", CostBasis: "actual", FactorA: "1", FactorB: "1", FactorC: "1", Status: "active"},
		)
		// Delivery d-cross runs 2027-01-16 → 2027-02-16 (31 days, 310 yuan = 10/day).
		// In January [01-01, 02-01) expected = 160; in February [02-01, 03-01) expected = 150.
		// Delivery d-disp has a disputed lease-return receipt awaiting reconciliation.
		s.M1.TrialRentCosts = append(s.M1.TrialRentCosts,
			domain.TrialRentCost{Metadata: eaSeedMeta("trc-cross", janMid), DeliveryID: "d-cross", Kind: "rent", Amount: "310", Currency: "CNY", From: janMid, To: febMid},
			domain.TrialRentCost{Metadata: eaSeedMeta("trc-disp", janStart), DeliveryID: "d-disp", Kind: "disputed", Amount: "90", Currency: "CNY", From: janStart, To: febStart},
		)
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Overlapping split windows on the same resource group MUST be rejected (422).
	rec := eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "BAD-OVERLAP", "amount": "100", "currency": "CNY", "reason": "overlap",
		"splits": []map[string]any{
			{"bucket": "production", "weight": "1", "resourceGroupId": "rg-1", "periodStart": janStart, "periodEnd": febStart},
			{"bucket": "production", "weight": "1", "resourceGroupId": "rg-1", "periodStart": janMid, "periodEnd": marStart},
		},
	})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("overlapping splits: got %d (%s), want 422", rec.Code, rec.Body.String())
	}

	// 2. Import all 8 buckets separately for January (total = 100+10+15+20+25+5+30+5 = 210).
	//    Verify fault/failureLoss/build/reserve/abnormal never enter production pool.
	allBuckets := []struct {
		id, bucket, amt string
	}{
		{"B-PROD", "production", "100"},
		{"B-RES", "reserve", "10"},
		{"B-IDLE", "idle", "15"},
		{"B-FAULT", "fault", "20"},
		{"B-FLOSS", "failureLoss", "25"},
		{"B-TEST", "test", "5"},
		{"B-BUILD", "build", "30"},
		{"B-ABNORM", "abnormal", "5"},
	}
	for _, b := range allBuckets {
		rec := eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
			"sourceKind": "lease", "sourceId": b.id, "amount": b.amt, "currency": "CNY",
			"periodStart": janStart, "periodEnd": febStart, "bucket": b.bucket, "reason": "8-bucket check",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("import %s: %d %s", b.id, rec.Code, rec.Body.String())
		}
	}

	// 3. Import cross-boundary lease source (160 in Jan, 150 in Feb) + pending receipt (90 in Jan).
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "D-CROSS-JAN", "deliveryId": "d-cross", "amount": "160", "currency": "CNY",
		"periodStart": janMid, "periodEnd": febStart, "bucket": "idle", "reason": "jan segment",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("import d-cross jan: %d %s", rec.Code, rec.Body.String())
	}
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "D-PEND-JAN", "deliveryId": "d-disp", "amount": "90", "currency": "CNY",
		"periodStart": janStart, "periodEnd": febStart, "bucket": "production", "pendingReceipt": true,
		"reason": "return receipt awaiting confirmation",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("import pending receipt: %d %s", rec.Code, rec.Body.String())
	}

	// Allocate January: pending receipt (90) MUST NOT enter production allocation!
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/allocate", eaFinance, map[string]any{
		"costPeriodId": "cp-jan", "allocationRuleVersion": "v1",
		"weights": []map[string]any{{"requestId": "r1", "missTokens": 1, "outputTokens": 1}},
		"reason":  "jan alloc excludes pending",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("allocate jan: %d %s", rec.Code, rec.Body.String())
	}
	allocOut := eDecode(t, rec)
	if allocOut["poolAmount"] != "100" {
		t.Fatalf("pending receipt leaked into production pool: poolAmount=%v, want 100", allocOut["poolAmount"])
	}
	cons := allocOut["conservation"].(map[string]any)
	if cons["balanced"] != true || cons["pending"] != "90" || cons["total"] != "370" { // 210 + 160
		t.Fatalf("jan conservation wrong: %v", cons)
	}
	bmap := cons["buckets"].(map[string]any)
	if bmap["production"] != "100" || bmap["reserve"] != "10" || bmap["idle"] != "175" ||
		bmap["fault"] != "20" || bmap["failureLoss"] != "25" || bmap["test"] != "5" ||
		bmap["build"] != "30" || bmap["abnormal"] != "5" {
		t.Fatalf("8-bucket conservation mismatch: %v", bmap)
	}

	// 4. Reconcile January: d-cross prorates 310 × 16/31 = 160 and matches (diff=0);
	//    d-disp is disputed/pending → unbalanced provisional (never mis-released!).
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/cost-reconciliations", eaFinance, map[string]any{
		"channel": "lease", "periodStart": janStart, "periodEnd": febStart, "reason": "jan boundary reconcile",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("reconcile jan: %d %s", rec.Code, rec.Body.String())
	}
	recBody := eDecode(t, rec)
	if recBody["status"] != "unbalanced" {
		t.Fatalf("jan reconcile should stay unbalanced while receipt pending: %v", recBody)
	}
	var sawCrossBalanced, sawPendingProvisional bool
	for _, raw := range recBody["items"].([]any) {
		it := raw.(map[string]any)
		if it["itemKey"] == "delivery:d-cross" && it["expectedAmount"] == "160" && it["actualAmount"] == "160" && it["diff"] == "0" {
			sawCrossBalanced = true
		}
		if it["itemKey"] == "delivery:d-disp" && it["kind"] == "provisional" {
			sawPendingProvisional = true
		}
	}
	if !sawCrossBalanced || !sawPendingProvisional {
		t.Fatalf("reconcile items wrong (crossBalanced=%v pending=%v): %v", sawCrossBalanced, sawPendingProvisional, recBody["items"])
	}

	// 5. Verify a pending receipt in an OPEN period (February) promotes it to imported.
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "D-PEND-FEB", "deliveryId": "d-cross", "currency": "CNY",
		"periodStart": febStart, "periodEnd": febMid, "bucket": "idle", "pendingReceipt": true,
		"reason": "feb return receipt pending",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("import feb pending: %d %s", rec.Code, rec.Body.String())
	}
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/sources/D-PEND-FEB/verify", eaFinance, map[string]any{
		"amount": "150", "reason": "receipt confirmed",
	})
	if rec.Code != http.StatusOK || eDecode(t, rec)["status"] != "verified" {
		t.Fatalf("verify open receipt: %d %s", rec.Code, rec.Body.String())
	}
	// Idempotent re-verify.
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/sources/D-PEND-FEB/verify", eaFinance, map[string]any{
		"amount": "150", "reason": "receipt confirmed again",
	})
	if rec.Code != http.StatusOK || eDecode(t, rec)["status"] != "alreadyVerified" {
		t.Fatalf("re-verify open receipt: %d %s", rec.Code, rec.Body.String())
	}
	// February reconcile for d-cross: 310 × 15/31 = 150 matches 150 (balanced!).
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/cost-reconciliations", eaFinance, map[string]any{
		"channel": "lease", "periodStart": febStart, "periodEnd": marStart, "reason": "feb boundary reconcile",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("reconcile feb: %d %s", rec.Code, rec.Body.String())
	}
	febRec := eDecode(t, rec)
	if febRec["status"] != "balanced" {
		t.Fatalf("feb reconcile want balanced after verification: %v", febRec)
	}

	// 6. Close January, then verify D-PEND-JAN → MUST NOT rewrite closed cp-jan;
	//    must emit linked cross-period adjustment targeting open cp-feb!
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/cost-periods/cp-jan/close", eaFinance, map[string]any{"reason": "close jan"})
	if rec.Code != http.StatusOK {
		t.Fatalf("close cp-jan: %d %s", rec.Code, rec.Body.String())
	}
	janBefore := eaM4(t, e).CostPeriods[0]
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/sources/D-PEND-JAN/verify", eaFinance, map[string]any{
		"amount": "90", "targetCostPeriodId": "cp-feb", "reason": "late confirmed return receipt",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("verify closed receipt: %d %s", rec.Code, rec.Body.String())
	}
	vOut := eDecode(t, rec)
	if vOut["status"] != "verified_via_adjustment" || vOut["closedPeriodId"] != "cp-jan" {
		t.Fatalf("expected verified_via_adjustment, got %v", vOut)
	}
	janAfter := eaM4(t, e).CostPeriods[0]
	if janAfter != janBefore {
		t.Fatalf("closed cp-jan mutated on late receipt verify: before=%+v after=%+v", janBefore, janAfter)
	}
	// Linked adjustment shows up in 2027-02 profits rollup.
	rec = eDo(t, &e.eenv, http.MethodGet, "/api/v2/profits?period=2027-02", eaFinance, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("profits feb: %d %s", rec.Code, rec.Body.String())
	}
	if got := eDecode(t, rec)["periodAdjustments"]; got != "90" {
		t.Fatalf("feb periodAdjustments = %v, want 90", got)
	}
}
