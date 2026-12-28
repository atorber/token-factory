package costing

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"token-factory/internal/analytics"
	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// D2 end-to-end: acceptance snapshots on Requests flow into CostPoolAllocation
// and profit drill rows; contract sales reassignment / line rename after the
// fact do not move historical cost/profit attribution.
func TestT16HistoricalAttributionEndToEnd(t *testing.T) {
	st, _, mux := newHarness(t)
	an := analytics.New(st, allowAll, analytics.WithSubjectResolver(func(*http.Request) (string, bool) { return "tester", true }))
	an.Register(mux)

	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: periodEstimated})
		s.AllocationRules = append(s.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar1", Revision: 1}, Version: "v1", CostBasis: BasisActual, FactorA: "1", FactorB: "1", FactorC: "1", Status: ruleActive})
	})
	seedM3Requests(t, st,
		domain.Request{Metadata: domain.Metadata{ID: "rq-old"}, RequestID: "r-old", SalesID: "sales-old", LineID: "line-1", LineName: "old-line", MachineModel: "m-p", Topology: "mixed"},
		domain.Request{Metadata: domain.Metadata{ID: "rq-new"}, RequestID: "r-new", SalesID: "sales-new", LineID: "line-1", LineName: "new-line", MachineModel: "m-p", Topology: "mixed"},
	)
	doJSON(t, mux, "POST", "/api/v2/costs/import",
		`{"sourceKind":"lease","sourceId":"DOC-1","amount":"300","stage":"L1","bucket":"production","stageRole":"mixed","lineId":"line-1","machineModel":"m-p","topology":"mixed","reason":"x"}`, nil)
	code, body := doJSON(t, mux, "POST", "/api/v2/costs/allocate",
		`{"costPeriodId":"cp1","allocationRuleVersion":"v1","weights":[{"requestId":"r-old","missTokens":2},{"requestId":"r-new","missTokens":1}],"reason":"x"}`, nil)
	if code != 200 || body["status"] != "allocated" {
		t.Fatalf("allocate: %d %v", code, body)
	}

	// Reassign sales + rename line after historical allocation.
	if err := st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			s.M2.Contracts[i].SalesID = "sales-final"
		}
		for i := range s.M1.Lines {
			s.M1.Lines[i].Name = "final-line"
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	sales := analyticsDrill(t, mux, "/api/v2/profits/drill?dimension=sales&period=2026-01")
	if sales["sales-old"].L3Cost != "200" || sales["sales-new"].L3Cost != "100" {
		t.Fatalf("sales historical rows: %v", sales)
	}
	if _, leaked := sales["sales-final"]; leaked {
		t.Fatalf("current sales config leaked into history: %v", sales)
	}
	lines := analyticsDrill(t, mux, "/api/v2/profits/drill?dimension=line&period=2026-01")
	if lines["old-line"].L3Cost != "200" || lines["new-line"].L3Cost != "100" {
		t.Fatalf("line historical rows: %v", lines)
	}
	if _, leaked := lines["final-line"]; leaked {
		t.Fatalf("current line name leaked into history: %v", lines)
	}
}

func analyticsDrill(t *testing.T, mux *http.ServeMux, path string) map[string]domain.DimensionDrill {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("drill %s: %d %s", path, rec.Code, rec.Body.String())
	}
	var out struct {
		Rows []domain.DimensionDrill `json:"rows"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode drill: %v", err)
	}
	res := map[string]domain.DimensionDrill{}
	for _, r := range out.Rows {
		res[r.DimensionValue] = r
	}
	return res
}
