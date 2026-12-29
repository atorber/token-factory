//go:build e

package e

// V21-22 (cross-period adjustments, zero-volume unit cost, dedup, conservation):
//   - Closed 2027-01 period blocks direct cost import (409).
//   - 80-yuan whole machine splits 40 + 20 + 20; repeat import is idempotent;
//     missing evidence stays in abnormal/unattributed; odd remainder goes to
//     largest weight deterministically.
//   - Zero-volume period (2027-02) closes with unitCost == "" (empty, never 0),
//     while retaining idle/abnormal charges intact.
//   - Cross-period cost adjustment (POST /api/v2/cost-periods/{id}/adjustments)
//     and bill late adjustment (POST /api/v2/bills/{id}/late-adjustments) leave
//     the original closed period, cost entries, sources, and bill TotalReceivable
//     completely unchanged, persist linked LateAdjustment ↔ FinalPeriodAdjustment
//     records, and roll up cleanly into the current period GET /api/v2/profits.
//   - Base fee == sum(all buckets) + unattributed conservation holds.
//   - Unauthorized callers are denied (403).

import (
	"net/http"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

func TestEA_V21_22_CrossPeriodAdjustmentsZeroVolumeAndConservation(t *testing.T) {
	e := newEAAccountingEnv(t)

	const (
		janStart = "2027-01-01T00:00:00Z"
		febStart = "2027-02-01T00:00:00Z"
		marStart = "2027-03-01T00:00:00Z"
	)

	if err := e.st.Mutate(func(s *store.State) error {
		s.M2.Contracts = append(s.M2.Contracts,
			domain.Contract{Metadata: eaSeedMeta("ct-cp", janStart), CustomerID: "cust-cp", TenantID: "t-cp", Status: "active"},
		)
		s.M4.CostPeriods = append(s.M4.CostPeriods,
			domain.CostPeriod{Metadata: eaSeedMeta("cp-jan", janStart), Period: "2027-01", StartAt: janStart, EndAt: febStart, Status: "estimated"},
			domain.CostPeriod{Metadata: eaSeedMeta("cp-feb", febStart), Period: "2027-02", StartAt: febStart, EndAt: marStart, Status: "estimated"},
			domain.CostPeriod{Metadata: eaSeedMeta("cp-mar", marStart), Period: "2027-03", Status: "estimated"},
		)
		s.M4.AllocationRules = append(s.M4.AllocationRules,
			domain.AllocationRuleVersion{Metadata: eaSeedMeta("ar-1", janStart), Version: "v1", CostBasis: "actual", FactorA: "1", FactorB: "1", FactorC: "1", Status: "active"},
		)
		s.M4.BillPeriods = append(s.M4.BillPeriods,
			domain.BillPeriod{Metadata: eaSeedMeta("bp-jan", janStart), Period: "2027-01", Channel: "enterprise", ContractID: "ct-cp", StartAt: janStart, EndAt: febStart, Status: "open"},
		)
		s.M4.BillLines = append(s.M4.BillLines,
			domain.BillLine{Metadata: eaSeedMeta("bl-jan-1", janStart), LineKind: "consumption", ItemKey: "cons:jan:1", ContractID: "ct-cp", Amount: "500", Currency: "CNY", PeriodStart: janStart, PeriodEnd: febStart, Status: "posted"},
		)
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// 1. 80-yuan whole-machine split (40 + 20 + 20) + repeat import dedup.
	doc80 := map[string]any{
		"sourceKind": "lease", "sourceId": "NODE-80-JAN", "amount": "80", "currency": "CNY",
		"periodStart": janStart, "periodEnd": febStart, "reason": "V21-22 whole machine",
		"splits": []map[string]any{
			{"bucket": "production", "weight": "4"},
			{"bucket": "test", "weight": "2"},
			{"bucket": "idle", "weight": "2"},
		},
	}
	rec := eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, doc80)
	if rec.Code != http.StatusOK {
		t.Fatalf("import 80: %d %s", rec.Code, rec.Body.String())
	}
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, doc80)
	if rec.Code != http.StatusOK || eDecode(t, rec)["status"] != "deduplicated" {
		t.Fatalf("re-import 80: %d %s", rec.Code, rec.Body.String())
	}
	// Missing evidence stays unattributed (abnormal).
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "NO-EVIDENCE-JAN", "amount": "20", "currency": "CNY",
		"periodStart": janStart, "periodEnd": febStart, "bucket": "abnormal", "reason": "missing evidence",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("import unattributed: %d %s", rec.Code, rec.Body.String())
	}

	// Allocate January production (40) over 2 output tokens → unitCost 20.
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/allocate", eaFinance, map[string]any{
		"costPeriodId": "cp-jan", "allocationRuleVersion": "v1",
		"weights": []map[string]any{{"requestId": "r1", "missTokens": 1, "outputTokens": 2}},
		"reason":  "alloc jan",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("allocate jan: %d %s", rec.Code, rec.Body.String())
	}
	cons := eDecode(t, rec)["conservation"].(map[string]any)
	if cons["balanced"] != true || cons["residual"] != "0" || cons["total"] != "100" || cons["allocated"] != "40" || cons["otherBuckets"] != "60" {
		t.Fatalf("jan conservation wrong: %v", cons)
	}
	buckets := cons["buckets"].(map[string]any)
	if buckets["production"] != "40" || buckets["test"] != "20" || buckets["idle"] != "20" || buckets["abnormal"] != "20" {
		t.Fatalf("jan buckets wrong: %v", buckets)
	}

	// Close January cost period & bill period.
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/cost-periods/cp-jan/close", eaFinance, map[string]any{"reason": "close jan"})
	if rec.Code != http.StatusOK {
		t.Fatalf("close cp-jan: %d %s", rec.Code, rec.Body.String())
	}
	if got := eDecode(t, rec)["unitCost"]; got != "20" {
		t.Fatalf("jan unitCost = %v, want 20", got)
	}
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/bills/close", eaFinance, map[string]any{"billPeriodId": "bp-jan", "reason": "close jan bill"})
	if rec.Code != http.StatusOK {
		t.Fatalf("close bp-jan: %d %s", rec.Code, rec.Body.String())
	}
	billID := eDecode(t, rec)["bill"].(map[string]any)["id"].(string)

	// Record immutable snapshot of closed January before adjustments.
	before := eaM4(t, e)
	janEntryCount := len(before.CostEntries)
	janSourceCount := len(before.CostSources)
	janPeriodBefore := before.CostPeriods[0]
	janBillBefore := before.Bills[0]
	janEntry0 := before.CostEntries[0]

	// 2. Direct import into closed January is BLOCKED (409).
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "LATE-JAN-DIRECT", "amount": "15", "currency": "CNY",
		"periodStart": janStart, "periodEnd": febStart, "bucket": "production", "reason": "should reject",
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("direct import into closed period: got %d (%s), want 409", rec.Code, rec.Body.String())
	}

	// 3. Zero-volume February: idle 50, zero output → unitCost MUST be "" (empty, not "0").
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "FEB-IDLE", "amount": "50", "currency": "CNY",
		"periodStart": febStart, "periodEnd": marStart, "bucket": "idle", "reason": "zero volume idle",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("import feb idle: %d %s", rec.Code, rec.Body.String())
	}
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/allocate", eaFinance, map[string]any{
		"costPeriodId": "cp-feb", "allocationRuleVersion": "v1",
		"weights": []map[string]any{}, "reason": "feb zero volume",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("allocate feb: %d %s", rec.Code, rec.Body.String())
	}
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/cost-periods/cp-feb/close", eaFinance, map[string]any{"reason": "close feb"})
	if rec.Code != http.StatusOK {
		t.Fatalf("close cp-feb: %d %s", rec.Code, rec.Body.String())
	}
	if uc := eDecode(t, rec)["unitCost"]; uc != "" {
		t.Fatalf("zero-volume unitCost = %#v, want empty string", uc)
	}

	// Check GET /api/v2/costs?period=2027-02 does NOT leak 2027-01 entries ending at 2027-02-01.
	rec = eDo(t, &e.eenv, http.MethodGet, "/api/v2/costs?period=2027-02", eaFinance, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list feb costs: %d %s", rec.Code, rec.Body.String())
	}
	febItems := eDecode(t, rec)["items"].([]any)
	if len(febItems) != 1 {
		t.Fatalf("GET /costs?period=2027-02 returned %d items, want 1 (no Jan bleed): %v", len(febItems), febItems)
	}

	// 4. Cross-period cost adjustment from closed cp-jan → open cp-mar.
	//    Targeting closed cp-feb must be rejected (409).
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/cost-periods/cp-jan/adjustments", eaFinance, map[string]any{
		"targetCostPeriodId": "cp-feb", "kind": "costCorrection", "amount": "15",
		"refLineId": janEntry0.ID, "reason": "wrong closed target",
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("adjust into closed target: got %d, want 409", rec.Code)
	}
	//    Unauthorized ops/stranger denied (403).
	if rec := eDo(t, &e.eenv, http.MethodPost, "/api/v2/cost-periods/cp-jan/adjustments", eaOps, map[string]any{
		"targetCostPeriodId": "cp-mar", "kind": "costCorrection", "amount": "15", "reason": "ops denied",
	}); rec.Code != http.StatusForbidden {
		t.Fatalf("ops adjust closed period: got %d, want 403", rec.Code)
	}
	//    Valid cross-period adjustment by finance.
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/cost-periods/cp-jan/adjustments", eaFinance, map[string]any{
		"targetCostPeriodId": "cp-mar", "kind": "costCorrection", "amount": "15",
		"refLineId": janEntry0.ID, "reason": "jan late invoice adjustment",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("cross-period cost adjustment: %d %s", rec.Code, rec.Body.String())
	}
	adjResp := eDecode(t, rec)
	fpaID := adjResp["finalPeriodAdjustment"].(map[string]any)["id"].(string)
	laRel := adjResp["lateAdjustment"].(map[string]any)["relatedAdjustmentId"].(string)
	if laRel != fpaID {
		t.Fatalf("lateAdjustment.relatedAdjustmentId = %s, want %s", laRel, fpaID)
	}

	// 5. Cross-period bill late-adjustment from closed bp-jan bill → open cp-mar.
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/bills/"+billID+"/late-adjustments", eaFinance, map[string]any{
		"kind": "refund", "amount": "-30", "refLineId": "bl-jan-1", "targetCostPeriodId": "cp-mar", "reason": "jan late refund",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("bill late adjustment: %d %s", rec.Code, rec.Body.String())
	}
	billFPA := eDecode(t, rec)["id"].(string)

	// Verify GET /api/v2/bills/{id} exposes linked lateAdjustments & finalPeriodAdjustments.
	rec = eDo(t, &e.eenv, http.MethodGet, "/api/v2/bills/"+billID, eaFinance, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("get bill: %d %s", rec.Code, rec.Body.String())
	}
	billDetail := eDecode(t, rec)
	lateList := billDetail["lateAdjustments"].([]any)
	if len(lateList) != 1 || lateList[0].(map[string]any)["relatedAdjustmentId"] != billFPA {
		t.Fatalf("bill lateAdjustments missing link: %v", lateList)
	}

	// Verify original closed January period, entries, sources, and bill TotalReceivable are UNCHANGED.
	after := eaM4(t, e)
	if after.CostPeriods[0] != janPeriodBefore {
		t.Fatalf("closed cp-jan mutated: before=%+v after=%+v", janPeriodBefore, after.CostPeriods[0])
	}
	if after.Bills[0].TotalReceivable != janBillBefore.TotalReceivable {
		t.Fatalf("closed bill TotalReceivable mutated: before=%s after=%s", janBillBefore.TotalReceivable, after.Bills[0].TotalReceivable)
	}
	if after.CostEntries[0] != janEntry0 || len(after.CostEntries) != janEntryCount+1 { // +1 = FEB-IDLE
		t.Fatalf("closed entries changed unexpectedly: before=%d after=%d", janEntryCount, len(after.CostEntries))
	}
	if len(after.CostSources) != janSourceCount+1 { // +1 = FEB-IDLE
		t.Fatalf("closed sources changed unexpectedly: before=%d after=%d", janSourceCount, len(after.CostSources))
	}

	// 6. Verify adjustments are queryable by origin/target and rolled up into 2027-03 profits!
	rec = eDo(t, &e.eenv, http.MethodGet, "/api/v2/cost-periods/cp-jan/adjustments", eaReader, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list cp-jan adjustments: %d %s", rec.Code, rec.Body.String())
	}
	if len(eDecode(t, rec)["origin"].([]any)) != 1 {
		t.Fatalf("cp-jan origin adjustments want 1")
	}
	rec = eDo(t, &e.eenv, http.MethodGet, "/api/v2/cost-periods/cp-mar/adjustments", eaReader, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list cp-mar adjustments: %d %s", rec.Code, rec.Body.String())
	}
	if len(eDecode(t, rec)["incoming"].([]any)) != 2 {
		t.Fatalf("cp-mar incoming adjustments want 2 (cost +15, bill -30)")
	}
	rec = eDo(t, &e.eenv, http.MethodGet, "/api/v2/profits?period=2027-03", eaFinance, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("profits 2027-03: %d %s", rec.Code, rec.Body.String())
	}
	marProfits := eDecode(t, rec)
	if marProfits["periodAdjustments"] != "-15" { // 15 + (-30)
		t.Fatalf("2027-03 periodAdjustments = %v, want -15", marProfits["periodAdjustments"])
	}
	if len(marProfits["adjustmentRefs"].([]any)) != 2 {
		t.Fatalf("2027-03 adjustmentRefs want 2, got %v", marProfits["adjustmentRefs"])
	}
	// Closed January profits remain untouched (l1Cost=100, rev=500, no adjustment rollup).
	rec = eDo(t, &e.eenv, http.MethodGet, "/api/v2/profits?period=2027-01", eaFinance, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("profits 2027-01: %d %s", rec.Code, rec.Body.String())
	}
	janProfits := eDecode(t, rec)
	if janProfits["l1Cost"] != "100" || janProfits["revenue"] != "500" || janProfits["periodAdjustments"] != "0" {
		t.Fatalf("jan profits drifted: %v", janProfits)
	}

	// Default deny on adjustment read surface.
	if rec := eDo(t, &e.eenv, http.MethodGet, "/api/v2/cost-adjustments", eaNone, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("stranger GET /cost-adjustments: got %d, want 403", rec.Code)
	}
}
