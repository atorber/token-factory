//go:build e

package e

// V21-21: Historical attribution & traceability across card swap, line rename,
// sales reassignment, cross-cluster retry, and migration.
//
// Asserts through real HTTP / business transactions:
//   - Acceptance snapshots (contract/sales/customer/channel/policy/line/machine/topology)
//     and import-time M1 snapshots remain frozen after rename, card swap, sales
//     reassignment, and cross-cluster migration.
//   - Legacy/missing snapshot fields stay unknown ("unallocated", unallocated=true)
//     and are NEVER backfilled from current configuration.
//   - Failed retry attempts retain their actual cost and attribution even when
//     later updates omit optional fields; failureLoss cost stays in its bucket
//     across period close.
//   - Ledger / bill / cost conservation holds across every drill dimension.
//   - Closed periods are not rewritten by subsequent migrations or reassignments.

import (
	"net/http"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/metering"
	"token-factory/internal/store"
)

func TestEA_V21_21_HistoryFrozenAcrossSwapRenameReassignAndRetry(t *testing.T) {
	e := newEAAccountingEnv(t)

	const (
		janStart = "2027-01-01T00:00:00Z"
		febStart = "2027-02-01T00:00:00Z"
		marStart = "2027-03-01T00:00:00Z"
	)

	// Seed M1 (line + split P/D groups + delivery + allocation), M2 (contract +
	// sales-old), M3 (accepted request snapshots + legacy request without snapshot),
	// and M4 (periods + rule + closed bill for 2027-01).
	if err := e.st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines,
			domain.Line{Metadata: eaSeedMeta("line-1", janStart), Name: "line-hz-old", Topology: "split", RecipeVersionID: "rv-1", Status: "active"},
		)
		s.M1.RecipeVersions = append(s.M1.RecipeVersions,
			domain.RecipeVersion{Metadata: eaSeedMeta("rv-1", janStart), Topology: "split", Status: "certified"},
		)
		s.M1.ResourceGroups = append(s.M1.ResourceGroups,
			domain.ResourceGroup{Metadata: eaSeedMeta("rg-p-old", janStart), LineID: "line-1", Role: "p", Machine: "gpu-a100-old"},
			domain.ResourceGroup{Metadata: eaSeedMeta("rg-d-old", janStart), LineID: "line-1", Role: "d", Machine: "gpu-a100-old"},
		)
		s.M1.Deliveries = append(s.M1.Deliveries,
			domain.Delivery{Metadata: eaSeedMeta("del-jan-1", janStart), Machine: "gpu-a100-old", Status: "active"},
		)
		s.M1.Allocations = append(s.M1.Allocations,
			domain.Allocation{Metadata: eaSeedMeta("alloc-jan-p", janStart), DeliveryID: "del-jan-1", ResourceGroupID: "rg-p-old", Machine: "gpu-a100-old"},
		)
		s.M2.Contracts = append(s.M2.Contracts,
			domain.Contract{Metadata: eaSeedMeta("ct-1", janStart), CustomerID: "cust-1", TenantID: "t-1", SalesID: "sales-old", Status: "active"},
		)
		s.M3.Requests = append(s.M3.Requests,
			// Request with full acceptance snapshot (served by old line/card/sales/policy).
			domain.Request{
				Metadata: eaSeedMeta("rq-1", janStart), RequestID: "req-1", TenantID: "t-1",
				ContractID: "ct-1", SalesID: "sales-old", CustomerID: "cust-1", Channel: "enterprise",
				LineID: "line-1", LineName: "line-hz-old", GroupID: "cluster-a", ResourceGroupID: "rg-p-old",
				ResourceGroupRole: "p", ResourceBatchID: "del-jan-1", MachineModel: "gpu-a100-old",
				Topology: "split", PolicyVersion: "pol-v1", AcceptedAt: "2027-01-10T08:00:00Z", Status: "delivered",
			},
			// Legacy request with missing snapshot fields — MUST stay unknown/unallocated.
			domain.Request{
				Metadata: eaSeedMeta("rq-legacy", janStart), RequestID: "req-legacy", TenantID: "t-1",
				AcceptedAt: "2027-01-12T08:00:00Z", Status: "delivered",
			},
		)
		s.M4.CostPeriods = append(s.M4.CostPeriods,
			domain.CostPeriod{Metadata: eaSeedMeta("cp-jan", janStart), Period: "2027-01", StartAt: janStart, EndAt: febStart, Status: "estimated"},
			domain.CostPeriod{Metadata: eaSeedMeta("cp-feb", febStart), Period: "2027-02", StartAt: febStart, EndAt: marStart, Status: "estimated"},
		)
		s.M4.AllocationRules = append(s.M4.AllocationRules,
			domain.AllocationRuleVersion{Metadata: eaSeedMeta("ar-1", janStart), Version: "v1", CostBasis: "actual", FactorA: "1", FactorB: "1", FactorC: "1", Status: "active"},
		)
		s.M4.BillPeriods = append(s.M4.BillPeriods,
			domain.BillPeriod{Metadata: eaSeedMeta("bp-jan", janStart), Period: "2027-01", Channel: "enterprise", ContractID: "ct-1", StartAt: janStart, EndAt: febStart, Status: "open"},
		)
		s.M4.BillLines = append(s.M4.BillLines,
			domain.BillLine{Metadata: eaSeedMeta("bl-1", janStart), LineKind: "consumption", ItemKey: "cons:req-1", ContractID: "ct-1", Amount: "1000", Currency: "CNY", PeriodStart: janStart, PeriodEnd: febStart, Status: "posted"},
		)
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Record a cross-cluster retry on req-1 via metering: attempt 1 failed on
	// cluster-a (retaining actual cost 12.50), attempt 2 succeeded on cluster-b.
	if err := e.metering.RecordAttemptCost(t.Context(), metering.AttemptInput{
		RequestID: "req-1", AttemptNo: 1, LineID: "line-1", GroupID: "cluster-a", InstanceID: "inst-a-1",
		Outcome: "failed", Cost: "12.50", FailureReason: "node_oom",
		InputTokens: 1000, HitTokens: 500, OutputTokens: 0, Source: metering.SourceMeasured,
	}); err != nil {
		t.Fatalf("attempt 1: %v", err)
	}
	// Updating attempt 1 with empty Cost/LineID/GroupID/FailureReason MUST preserve originals.
	if err := e.metering.RecordAttemptCost(t.Context(), metering.AttemptInput{
		RequestID: "req-1", AttemptNo: 1, Outcome: "failed",
		InputTokens: 1000, HitTokens: 500, OutputTokens: 0, Source: metering.SourceMeasured,
	}); err != nil {
		t.Fatalf("attempt 1 re-record: %v", err)
	}
	if err := e.metering.RecordAttemptCost(t.Context(), metering.AttemptInput{
		RequestID: "req-1", AttemptNo: 2, LineID: "line-2", GroupID: "cluster-b", InstanceID: "inst-b-1",
		Outcome: "success", Cost: "30.00",
		InputTokens: 1000, HitTokens: 700, OutputTokens: 200, Source: metering.SourceMeasured,
	}); err != nil {
		t.Fatalf("attempt 2: %v", err)
	}

	// Import January production cost (captures M1 snapshot at import time) +
	// failed-retry loss bucket.
	rec := eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "JAN-PROD-P", "amount": "300", "currency": "CNY",
		"periodStart": janStart, "periodEnd": febStart, "stage": "L1", "bucket": "production",
		"resourceGroupId": "rg-p-old", "reason": "V21-21 jan prod",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("import jan prod: %d %s", rec.Code, rec.Body.String())
	}
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "JAN-FAIL-LOSS", "amount": "12.50", "currency": "CNY",
		"periodStart": janStart, "periodEnd": febStart, "stage": "L1", "bucket": "failureLoss",
		"stageRole": "p", "lineId": "line-1", "machineModel": "gpu-a100-old", "topology": "split",
		"salesId": "sales-old", "customerId": "cust-1", "channel": "enterprise", "contractId": "ct-1",
		"reason": "V21-21 failed attempt cost",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("import jan failureLoss: %d %s", rec.Code, rec.Body.String())
	}

	// Allocate January: req-1 weight 2, req-legacy weight 1 → 200 / 100.
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/allocate", eaFinance, map[string]any{
		"costPeriodId": "cp-jan", "allocationRuleVersion": "v1",
		"weights": []map[string]any{
			{"requestId": "req-1", "missTokens": 1, "outputTokens": 1},
			{"requestId": "req-legacy", "missTokens": 1},
		},
		"reason": "V21-21 allocate jan",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("allocate jan: %d %s", rec.Code, rec.Body.String())
	}
	allocOut := eDecode(t, rec)
	cons := allocOut["conservation"].(map[string]any)
	if cons["balanced"] != true || cons["residual"] != "0" || cons["total"] != "312.5" || cons["allocated"] != "300" || cons["otherBuckets"] != "12.5" {
		t.Fatalf("jan conservation wrong: %v", cons)
	}

	// Close January cost period & bill period.
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/cost-periods/cp-jan/close", eaFinance, map[string]any{"reason": "close jan"})
	if rec.Code != http.StatusOK {
		t.Fatalf("close cp-jan: %d %s", rec.Code, rec.Body.String())
	}
	closedUnitCost := eDecode(t, rec)["unitCost"].(string)
	if closedUnitCost != "300" {
		t.Fatalf("jan unitCost = %s, want 300 (300/1)", closedUnitCost)
	}
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/bills/close", eaFinance, map[string]any{"billPeriodId": "bp-jan", "reason": "close jan bill"})
	if rec.Code != http.StatusOK {
		t.Fatalf("close bp-jan: %d %s", rec.Code, rec.Body.String())
	}

	// --- Mutate the live world: card swap + line rename + sales reassignment + cluster migration ---
	if err := e.st.Mutate(func(s *store.State) error {
		s.M1.Lines[0].Name = "line-bj-migrated"
		s.M1.ResourceGroups[0].Machine = "gpu-h200-swapped"
		s.M1.Deliveries[0].Machine = "gpu-h200-swapped"
		s.M2.Contracts[0].SalesID = "sales-new"
		s.M2.Contracts[0].CustomerID = "cust-migrated"
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Also import February cost under the NEW line/card/sales to ensure periods do not bleed.
	rec = eDo(t, &e.eenv, http.MethodPost, "/api/v2/costs/import", eaFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "FEB-PROD-P", "amount": "500", "currency": "CNY",
		"periodStart": febStart, "periodEnd": marStart, "stage": "L1", "bucket": "production",
		"resourceGroupId": "rg-p-old", "salesId": "sales-new", "reason": "V21-21 feb prod",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("import feb prod: %d %s", rec.Code, rec.Body.String())
	}

	// 1. Query January across dimensions — old attribution frozen, legacy unknown NOT backfilled,
	//    February cost does NOT bleed into January!
	for _, tc := range []struct {
		dim, oldKey, oldWant, leakedKey string
	}{
		{"sales", "sales-old", "212.5", "sales-new"},
		{"line", "line-hz-old", "212.5", "line-bj-migrated"},
		{"machine", "gpu-a100-old", "212.5", "gpu-h200-swapped"},
		{"contract", "ct-1", "212.5", ""},
		{"policy", "pol-v1", "200", ""},
		{"time", "2027-01", "312.5", "2027-02"},
	} {
		body, rows := eaDrillMap(t, e, "/api/v2/profits/drill?dimension="+tc.dim+"&period=2027-01")
		if got := rows[tc.oldKey]["l3Cost"]; got != tc.oldWant {
			t.Fatalf("dim %s row %s = %v, want %s (rows=%v)", tc.dim, tc.oldKey, got, tc.oldWant, rows)
		}
		if tc.leakedKey != "" {
			if _, leaked := rows[tc.leakedKey]; leaked {
				t.Fatalf("dim %s leaked future/mutated key %s into 2027-01: %v", tc.dim, tc.leakedKey, rows)
			}
		}
		if tc.dim != "time" && tc.dim != "policy" {
			unalloc, ok := rows["unallocated"]
			if !ok || unalloc["unallocated"] != true || unalloc["l3Cost"] != "100" {
				t.Fatalf("dim %s legacy unknown row = %v, want l3Cost=100 unallocated=true", tc.dim, unalloc)
			}
		}
		totals := body["totals"].(map[string]any)
		if totals["l3Cost"] != "312.5" || totals["revenue"] != "1000" {
			t.Fatalf("dim %s totals = %v, want l3Cost=312.5 revenue=1000", tc.dim, totals)
		}
	}

	// 2. Query February — only sees February's new snapshot (500), never January's closed data.
	febBody, febRows := eaDrillMap(t, e, "/api/v2/profits/drill?dimension=sales&period=2027-02")
	if febRows["sales-new"]["l3Cost"] != "500" {
		t.Fatalf("feb sales-new = %v, want 500", febRows)
	}
	if _, leaked := febRows["sales-old"]; leaked {
		t.Fatalf("jan sales-old leaked into feb: %v", febRows)
	}
	if febBody["totals"].(map[string]any)["l3Cost"] != "500" {
		t.Fatalf("feb totals = %v, want 500", febBody["totals"])
	}

	// 3. Failed attempt cost & attribution survived overwrite attempt + cross-cluster retry.
	m3 := eaM3(t, e)
	if len(m3.Attempts) != 2 {
		t.Fatalf("want 2 attempts, got %d", len(m3.Attempts))
	}
	a1, a2 := m3.Attempts[0], m3.Attempts[1]
	if a1.AttemptNo != 1 || a1.Outcome != "failed" || a1.Cost != "12.50" || a1.GroupID != "cluster-a" || a1.LineID != "line-1" || a1.InstanceID != "inst-a-1" || a1.FailureReason != "node_oom" {
		t.Fatalf("failed attempt 1 lost cost/attribution: %+v", a1)
	}
	if a2.AttemptNo != 2 || a2.Outcome != "success" || a2.Cost != "30.00" || a2.GroupID != "cluster-b" || a2.LineID != "line-2" || a2.InstanceID != "inst-b-1" {
		t.Fatalf("retry attempt 2 wrong: %+v", a2)
	}

	// 4. Closed January cost period & entries & bill were never rewritten.
	m4 := eaM4(t, e)
	if m4.CostPeriods[0].Status != "closed" || m4.CostPeriods[0].UnitCost != "300" {
		t.Fatalf("closed cp-jan drifted: %+v", m4.CostPeriods[0])
	}
	if m4.CostEntries[0].LineName != "line-hz-old" || m4.CostEntries[0].MachineModel != "gpu-a100-old" || m4.CostEntries[0].ResourceBatchID != "del-jan-1" {
		t.Fatalf("frozen cost entry snapshot drifted: %+v", m4.CostEntries[0])
	}
	if m4.Bills[0].Status != "closed" || m4.Bills[0].TotalReceivable != "1000" {
		t.Fatalf("closed bill drifted: %+v", m4.Bills[0])
	}
}
