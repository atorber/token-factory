package costing

import (
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

func seedM3Requests(t *testing.T, st *store.Store, reqs ...domain.Request) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.M3.Requests = append(s.M3.Requests, reqs...)
		return nil
	}); err != nil {
		t.Fatalf("seed m3: %v", err)
	}
}

func sumShares(t *testing.T, body map[string]any, requestID string) string {
	t.Helper()
	total := ratZero()
	for _, raw := range body["shares"].([]any) {
		m := raw.(map[string]any)
		if requestID == "" || m["requestId"] == requestID {
			total = ratAdd(total, ratOrZero(m["shareAmount"].(string)))
		}
	}
	return ratDec(total)
}

// D1: split line P/D/transport fees book into independent pools over the same
// weights; fee conservation holds across pools; failureLoss is retained but
// never folded into production allocation.
func TestT16SplitLinePoolsConservationAndFailureLoss(t *testing.T) {
	st, _, mux := newHarness(t)
	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: periodEstimated})
		s.AllocationRules = append(s.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar1", Revision: 1}, Version: "v1", CostBasis: BasisActual, FactorA: "1", FactorB: "1", FactorC: "1", Status: ruleActive})
	})
	seedM3Requests(t, st,
		domain.Request{Metadata: domain.Metadata{ID: "rq1"}, RequestID: "r1", SalesID: "sales-old", CustomerID: "cust-old", Channel: "enterprise", LineID: "line-1", LineName: "old-line", MachineModel: "m-p", Topology: "split", AcceptedAt: "2026-01-10T00:00:00Z"},
		domain.Request{Metadata: domain.Metadata{ID: "rq2"}, RequestID: "r2", SalesID: "sales-old", CustomerID: "cust-old", Channel: "enterprise", LineID: "line-1", LineName: "old-line", MachineModel: "m-p", Topology: "split", AcceptedAt: "2026-01-10T00:00:00Z"},
	)

	for _, doc := range []string{
		`{"sourceKind":"lease","sourceId":"DOC-P","amount":"300","stage":"L1","bucket":"production","stageRole":"p","lineId":"line-1","machineModel":"m-p","topology":"split","reason":"x"}`,
		`{"sourceKind":"lease","sourceId":"DOC-D","amount":"150","stage":"L1","bucket":"production","stageRole":"d","lineId":"line-1","machineModel":"m-d","topology":"split","reason":"x"}`,
		`{"sourceKind":"lease","sourceId":"DOC-T","amount":"60","stage":"L1","bucket":"production","stageRole":"transport","lineId":"line-1","machineModel":"m-t","topology":"split","reason":"x"}`,
		`{"sourceKind":"lease","sourceId":"DOC-F","amount":"120","stage":"L1","bucket":"failureLoss","stageRole":"p","lineId":"line-1","machineModel":"m-p","topology":"split","reason":"x"}`,
	} {
		code, body := doJSON(t, mux, "POST", "/api/v2/costs/import", doc, nil)
		if code != 200 || body["status"] != "imported" {
			t.Fatalf("import %s: %d %v", doc, code, body)
		}
	}

	// r1 weight = 2 + 3(output) = 5, r2 weight = 1 → Σw=6.
	code, body := doJSON(t, mux, "POST", "/api/v2/costs/allocate",
		`{"costPeriodId":"cp1","allocationRuleVersion":"v1","weights":[{"requestId":"r1","missTokens":2,"outputTokens":3},{"requestId":"r2","missTokens":1}],"reason":"x"}`, nil)
	if code != 200 || body["status"] != "allocated" {
		t.Fatalf("allocate: %d %v", code, body)
	}
	if body["poolAmount"] != "510" || body["sigmaW"] != "6" {
		t.Fatalf("pool/sigma: %v", body)
	}
	pools := body["pools"].([]any)
	if len(pools) != 3 {
		t.Fatalf("want 3 separated P/D/transport pools, got %d: %v", len(pools), pools)
	}
	seenRole := map[string]bool{}
	for _, raw := range pools {
		p := raw.(map[string]any)
		seenRole[p["stageRole"].(string)] = true
	}
	for _, role := range []string{StageRoleP, StageRoleD, StageRoleTransport} {
		if !seenRole[role] {
			t.Fatalf("missing pool role %s: %v", role, seenRole)
		}
	}
	if sumShares(t, body, "") != "510" {
		t.Fatalf("sum of shares != 510: %v", body["shares"])
	}
	if sumShares(t, body, "r1") != "425" || sumShares(t, body, "r2") != "85" {
		t.Fatalf("request shares r1=%s r2=%s, want 425/85", sumShares(t, body, "r1"), sumShares(t, body, "r2"))
	}
	cons := body["conservation"].(map[string]any)
	if cons["balanced"] != true || cons["residual"] != "0" || cons["allocated"] != "510" || cons["otherBuckets"] != "120" || cons["total"] != "630" {
		t.Fatalf("conservation: %v", cons)
	}

	ms := m4State(t, st)
	if len(ms.CostPoolAllocations) != 6 {
		t.Fatalf("want 3 pools × 2 requests = 6 allocations, got %d", len(ms.CostPoolAllocations))
	}
	poolIDs := map[string]bool{}
	for _, a := range ms.CostPoolAllocations {
		poolIDs[a.PoolID] = true
		if a.SalesID != "sales-old" || a.CustomerID != "cust-old" || a.Channel != "enterprise" || a.LineID != "line-1" || a.LineName != "old-line" || a.Topology != "split" {
			t.Fatalf("allocation snapshot: %+v", a)
		}
		if a.StageRole != StageRoleP && a.StageRole != StageRoleD && a.StageRole != StageRoleTransport {
			t.Fatalf("allocation stage role: %+v", a)
		}
	}
	if len(poolIDs) != 3 {
		t.Fatalf("want 3 distinct pools, got %v", poolIDs)
	}
	// Each production entry allocated once; failureLoss retained untouched.
	for _, e := range ms.CostEntries {
		if e.Bucket == BucketProduction && e.Status != entryAllocated {
			t.Fatalf("production entry not allocated: %+v", e)
		}
		if e.Bucket == BucketFailureLoss && (e.Amount != "120" || e.Status != entryImported) {
			t.Fatalf("failureLoss must be retained and not allocated: %+v", e)
		}
	}
	// Historical attribution does not drift after contract sales reassignment.
	if err := st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			s.M2.Contracts[i].SalesID = "sales-new"
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ms2 := m4State(t, st)
	for _, a := range ms2.CostPoolAllocations {
		if a.SalesID != "sales-old" {
			t.Fatalf("allocation sales drifted: %+v", a)
		}
	}

	// Close: unitCost = 510 production / 3 output tokens = 170; failureLoss retained.
	_, closeBody := doJSON(t, mux, "POST", "/api/v2/cost-periods/cp1/close", `{"reason":"close"}`, nil)
	if closeBody["unitCost"] != "170" {
		t.Fatalf("unitCost want 170, got %v", closeBody["unitCost"])
	}
	msClose := m4State(t, st)
	kept := false
	for _, e := range msClose.CostEntries {
		if e.Bucket == BucketFailureLoss && e.Amount == "120" {
			kept = true
		}
	}
	if !kept {
		t.Fatalf("failureLoss must survive close")
	}
}

// D1 mixed line: QA-calibrated factorA/B/C weights by default; engine actual
// consumption takes precedence when present.
func TestT16MixedLineQAWeightsAndEngineActualPrecedence(t *testing.T) {
	// (1) QA-calibrated weights w = U*a + H*b + O*c.
	st, _, mux := newHarness(t)
	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: periodEstimated})
		s.AllocationRules = append(s.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar1", Revision: 1}, Version: "v-qa", CostBasis: BasisActual, FactorA: "2", FactorB: "4", FactorC: "8", Status: ruleActive})
	})
	doJSON(t, mux, "POST", "/api/v2/costs/import",
		`{"sourceKind":"lease","sourceId":"DOC-M","amount":"300","stage":"L1","bucket":"production","stageRole":"mixed","topology":"mixed","lineId":"line-m","machineModel":"m-full","reason":"x"}`, nil)
	code, body := doJSON(t, mux, "POST", "/api/v2/costs/allocate",
		`{"costPeriodId":"cp1","allocationRuleVersion":"v-qa","weights":[{"requestId":"r1","missTokens":1,"hitTokens":1},{"requestId":"r2","hitTokens":1}],"reason":"x"}`, nil)
	if code != 200 || body["status"] != "allocated" {
		t.Fatalf("allocate: %d %v", code, body)
	}
	// r1 w=1*2+1*4=6, r2 w=1*4=4 → 180/120.
	if sumShares(t, body, "r1") != "180" || sumShares(t, body, "r2") != "120" {
		t.Fatalf("QA calibrated shares: %v", body["shares"])
	}
	ms := m4State(t, st)
	if len(ms.CostPoolAllocations) != 2 || ms.CostPoolAllocations[0].StageRole != StageRoleMixed {
		t.Fatalf("mixed allocations: %+v", ms.CostPoolAllocations)
	}
	if ms.RequestCostWeights[0].WeightSource != "qaCalibrated" || ms.RequestCostWeights[0].Weight != "6" {
		t.Fatalf("weight provenance: %+v", ms.RequestCostWeights[0])
	}

	// (2) Engine actual consumption overrides formula when present.
	st2, _, mux2 := newHarness(t)
	seedM4(t, st2, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp2", Revision: 1}, Period: "2026-01", Status: periodEstimated})
		s.AllocationRules = append(s.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar2", Revision: 1}, Version: "v-mix", CostBasis: BasisActual, FactorA: "100", FactorB: "100", FactorC: "100", Status: ruleActive})
	})
	doJSON(t, mux2, "POST", "/api/v2/costs/import",
		`{"sourceKind":"lease","sourceId":"DOC-M2","amount":"300","stage":"L1","bucket":"production","stageRole":"mixed","topology":"mixed","reason":"x"}`, nil)
	code2, body2 := doJSON(t, mux2, "POST", "/api/v2/costs/allocate",
		`{"costPeriodId":"cp2","allocationRuleVersion":"v-mix","weights":[{"requestId":"r1","missTokens":1,"actualConsumed":"3"},{"requestId":"r2","missTokens":1,"actualConsumed":"1"}],"reason":"x"}`, nil)
	if code2 != 200 || body2["status"] != "allocated" {
		t.Fatalf("allocate engine actual: %d %v", code2, body2)
	}
	if sumShares(t, body2, "r1") != "225" || sumShares(t, body2, "r2") != "75" {
		t.Fatalf("engine actual shares: %v", body2["shares"])
	}
	ms2 := m4State(t, st2)
	if ms2.RequestCostWeights[0].WeightSource != "engineActual" || ms2.RequestCostWeights[0].ActualConsumed != "3" {
		t.Fatalf("engine actual provenance: %+v", ms2.RequestCostWeights[0])
	}
}

// D2 old data rule: Requests/CostEntries missing snapshots stay empty/unknown
// and are never backfilled from current M2/M1 configuration at allocation time.
func TestT16OldDataMissingSnapshotStaysUnknown(t *testing.T) {
	st, _, mux := newHarness(t)
	// Current config says sales-current / current-line, but old data must ignore it.
	if err := st.Mutate(func(s *store.State) error {
		s.M2.Contracts = append(s.M2.Contracts, domain.Contract{Metadata: domain.Metadata{ID: "c-cur"}, CustomerID: "cust-cur", TenantID: "t1", SalesID: "sales-current", Status: "active"})
		s.M3.Requests = append(s.M3.Requests, domain.Request{Metadata: domain.Metadata{ID: "rq-old"}, RequestID: "r-old"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp-old", Revision: 1}, Period: "2026-01", Status: periodEstimated})
		s.AllocationRules = append(s.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar-old", Revision: 1}, Version: "v1", CostBasis: BasisActual, FactorA: "1", FactorB: "1", FactorC: "1", Status: ruleActive})
		// Legacy entry: no stageRole/lineId/machineModel/topology fields.
		s.CostEntries = append(s.CostEntries, domain.CostEntry{
			Metadata: domain.Metadata{ID: "ce-old"}, SourceID: "OLD-DOC", Stage: StageL1, Bucket: BucketProduction,
			Amount: "300", Status: entryImported,
		})
	})
	code, body := doJSON(t, mux, "POST", "/api/v2/costs/allocate",
		`{"costPeriodId":"cp-old","allocationRuleVersion":"v1","weights":[{"requestId":"r-old","missTokens":1}],"reason":"x"}`, nil)
	if code != 200 || body["status"] != "allocated" {
		t.Fatalf("allocate: %d %v", code, body)
	}
	ms := m4State(t, st)
	if len(ms.CostPoolAllocations) != 1 {
		t.Fatalf("want 1 allocation, got %d", len(ms.CostPoolAllocations))
	}
	a := ms.CostPoolAllocations[0]
	if a.SalesID != "" || a.CustomerID != "" || a.Channel != "" || a.LineID != "" || a.LineName != "" || a.MachineModel != "" || a.Topology != "" || a.StageRole != "" {
		t.Fatalf("old request snapshot must stay unknown (no backfill from current config): %+v", a)
	}
	e := ms.CostEntries[0]
	if e.StageRole != "" || e.LineID != "" || e.MachineModel != "" || e.Topology != "" {
		t.Fatalf("legacy entry must stay unknown: %+v", e)
	}
}

// New imports may capture the M1 resource-group/line snapshot at import time;
// later renames/machine changes do not rewrite that captured entry.
func TestT16ImportCapturesM1SnapshotAndStaysFrozen(t *testing.T) {
	st, _, mux := newHarness(t)
	if err := st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines, domain.Line{Metadata: domain.Metadata{ID: "line-1"}, Name: "old-line", Topology: "split", RecipeVersionID: "rv-1"})
		s.M1.RecipeVersions = append(s.M1.RecipeVersions, domain.RecipeVersion{Metadata: domain.Metadata{ID: "rv-1"}, Topology: "split"})
		s.M1.ResourceGroups = append(s.M1.ResourceGroups, domain.ResourceGroup{Metadata: domain.Metadata{ID: "rg-p"}, LineID: "line-1", Role: "p", Machine: "m-p"})
		s.M1.Deliveries = append(s.M1.Deliveries, domain.Delivery{Metadata: domain.Metadata{ID: "DEL-9"}, Machine: "m-p"})
		s.M1.Allocations = append(s.M1.Allocations, domain.Allocation{Metadata: domain.Metadata{ID: "al-9"}, DeliveryID: "DEL-9", ResourceGroupID: "rg-p"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	code, body := doJSON(t, mux, "POST", "/api/v2/costs/import",
		`{"sourceKind":"lease","sourceId":"DOC-NEW","amount":"100","stage":"L1","bucket":"production","resourceGroupId":"rg-p","reason":"x"}`, nil)
	if code != 200 || body["status"] != "imported" {
		t.Fatalf("import: %d %v", code, body)
	}
	ms := m4State(t, st)
	e := ms.CostEntries[0]
	if e.StageRole != StageRoleP || e.LineID != "line-1" || e.LineName != "old-line" || e.MachineModel != "m-p" || e.Topology != "split" || e.ResourceBatchID != "DEL-9" {
		t.Fatalf("import snapshot: %+v", e)
	}
	// Rename line + change machine; persisted entry snapshot must not drift.
	if err := st.Mutate(func(s *store.State) error {
		for i := range s.M1.Lines {
			s.M1.Lines[i].Name = "new-line"
		}
		for i := range s.M1.ResourceGroups {
			s.M1.ResourceGroups[i].Machine = "m-p-new"
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ms2 := m4State(t, st)
	if ms2.CostEntries[0].LineName != "old-line" || ms2.CostEntries[0].MachineModel != "m-p" {
		t.Fatalf("import snapshot drifted: %+v", ms2.CostEntries[0])
	}
}
