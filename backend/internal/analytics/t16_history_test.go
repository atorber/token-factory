package analytics

import (
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

func drillRows(body map[string]any) map[string]domain.DimensionDrill {
	out := map[string]domain.DimensionDrill{}
	for _, raw := range body["rows"].([]any) {
		m := raw.(map[string]any)
		row := domain.DimensionDrill{
			Dimension:      m["dimension"].(string),
			DimensionValue: m["dimensionValue"].(string),
			Revenue:        m["revenue"].(string),
			L1Cost:         m["l1Cost"].(string),
			L2Cost:         m["l2Cost"].(string),
			L3Cost:         m["l3Cost"].(string),
			Unallocated:    m["unallocated"].(bool),
		}
		out[row.DimensionValue] = row
	}
	return out
}

func seedHistoryScenario(t *testing.T, st *store.Store) {
	t.Helper()
	seedM4(t, st, func(s *domain.M4State) {
		s.BillPeriods = append(s.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "closed"})
		s.Bills = append(s.Bills, domain.SettlementBill{Metadata: domain.Metadata{ID: "sb1"}, BillPeriodID: "bp1", ContractID: "ct1", TotalReceivable: "900", Status: "closed"})
		s.CostReconciliations = append(s.CostReconciliations, domain.CostReconciliation{Metadata: domain.Metadata{ID: "cr1"}, Channel: "internal", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", InternalEliminated: "50", Status: "balanced"})
		s.CostEntries = append(s.CostEntries,
			domain.CostEntry{Metadata: domain.Metadata{ID: "e1"}, Stage: "L1", Bucket: "production", Amount: "200", Status: "allocated"},
			domain.CostEntry{Metadata: domain.Metadata{ID: "e2"}, Stage: "L1", Bucket: "production", Amount: "100", Status: "allocated"},
			domain.CostEntry{Metadata: domain.Metadata{ID: "e3"}, Stage: "L1", Bucket: "production", Amount: "50", Status: "allocated"},
			// idle fee attributed to historical old-line via cost-side snapshot
			domain.CostEntry{Metadata: domain.Metadata{ID: "e4"}, Stage: "L1", Bucket: "idle", Amount: "40", StageRole: "p", LineID: "line-1", LineName: "old-line", MachineModel: "m-p", Topology: "split"},
			// non-request production L2 fee with its own snapshot
			domain.CostEntry{Metadata: domain.Metadata{ID: "e5"}, Stage: "L2", Bucket: "production", Amount: "60", Status: "imported", StageRole: "mixed", LineID: "line-2", LineName: "line-two", MachineModel: "m2", Topology: "mixed"},
		)
		s.CostPoolAllocations = append(s.CostPoolAllocations,
			domain.CostPoolAllocation{
				Metadata: domain.Metadata{ID: "a1"}, CostPeriodID: "cp1", RequestID: "r1", ShareAmount: "200", Stage: "L1", Bucket: "production",
				StageRole: "p", SalesID: "sales-old", CustomerID: "cust-old", Channel: "enterprise",
				LineID: "line-1", LineName: "old-line", MachineModel: "m-p", Topology: "split", AcceptedAt: "2026-01-10T00:00:00Z",
			},
			domain.CostPoolAllocation{
				Metadata: domain.Metadata{ID: "a2"}, CostPeriodID: "cp1", RequestID: "r2", ShareAmount: "100", Stage: "L1", Bucket: "production",
				StageRole: "d", SalesID: "sales-new", CustomerID: "cust-old", Channel: "enterprise",
				LineID: "line-1", LineName: "new-line", MachineModel: "m-d", Topology: "split", AcceptedAt: "2026-01-20T00:00:00Z",
			},
			// legacy allocation with no snapshot fields → unallocated/unknown
			domain.CostPoolAllocation{
				Metadata: domain.Metadata{ID: "a3"}, CostPeriodID: "cp1", RequestID: "r-old", ShareAmount: "50", Stage: "L1", Bucket: "production",
			},
		)
	})
}

// D2: historical requests/costs stay attributed to their acceptance snapshot;
// missing snapshot (legacy data) lands in explicit unallocated/unknown rows and
// every dimension returns to the factory total.
func TestT16HistoricalSalesLineMachineTopologyAndUnallocated(t *testing.T) {
	st, mux := newHarness(t)
	seedHistoryScenario(t, st)

	// profits: cumulative layers unchanged; revenue/elimination available.
	profits := doGET(t, mux, "/api/v2/profits?period=2026-01")
	if profits["revenue"] != "900" || profits["l1Cost"] != "390" || profits["l2Cost"] != "450" || profits["l3Cost"] != "450" {
		t.Fatalf("profits layers: %v", profits)
	}
	if profits["grossProfit"] != "450" || profits["fullCostProfit"] != "450" || profits["internalEliminated"] != "50" {
		t.Fatalf("profits: %v", profits)
	}

	cases := []struct {
		dim     string
		value   string
		amount  string
		unalloc bool
	}{
		{"sales", "sales-old", "200", false},
		{"sales", "sales-new", "100", false},
		{"sales", "unallocated", "150", true}, // 50 legacy + 40 idle + 60 non-request L2
		{"line", "old-line", "240", false},    // 200 allocation + 40 idle snapshot
		{"line", "new-line", "100", false},
		{"line", "line-two", "60", false},
		{"line", "unallocated", "50", true},
		{"machine", "m-p", "240", false},
		{"machine", "m-d", "100", false},
		{"machine", "m2", "60", false},
		{"machine", "unallocated", "50", true},
		{"topology", "split", "340", false}, // 200+100+40
		{"topology", "mixed", "60", false},
		{"topology", "unallocated", "50", true},
		{"stageRole", "p", "240", false},
		{"stageRole", "d", "100", false},
		{"stageRole", "mixed", "60", false},
		{"stageRole", "unallocated", "50", true},
	}
	for _, tc := range cases {
		body := doGET(t, mux, "/api/v2/profits/drill?dimension="+tc.dim+"&period=2026-01")
		rows := drillRows(body)
		row, ok := rows[tc.value]
		if !ok {
			t.Fatalf("dimension %s missing row %q (rows=%v)", tc.dim, tc.value, rows)
		}
		if row.L3Cost != tc.amount || row.Unallocated != tc.unalloc {
			t.Fatalf("dimension %s row %s: l3=%s unallocated=%v, want l3=%s unallocated=%v", tc.dim, tc.value, row.L3Cost, row.Unallocated, tc.amount, tc.unalloc)
		}
		// every dimension must reconstitute the factory L3 total (含非请求项).
		sum := ratZero()
		for _, r := range rows {
			sum = ratAdd(sum, ratOrZero(r.L3Cost))
		}
		if ratDec(sum) != "450" {
			t.Fatalf("dimension %s rows sum %s != factory total 450", tc.dim, ratDec(sum))
		}
		totals := body["totals"].(map[string]any)
		if totals["l3Cost"] != "450" || totals["revenue"] != "900" {
			t.Fatalf("dimension %s totals: %v", tc.dim, totals)
		}
	}

	// sales revenue split proportional to attributed cost (R6 cross-model revenue basis)
	sales := doGET(t, mux, "/api/v2/profits/drill?dimension=sales&period=2026-01")
	rows := drillRows(sales)
	// 900 * 200/450 = 400, 900 * 100/450 = 200
	if rows["sales-old"].Revenue != "400" || rows["sales-new"].Revenue != "200" {
		t.Fatalf("sales revenue attribution: old=%s new=%s", rows["sales-old"].Revenue, rows["sales-new"].Revenue)
	}
}
