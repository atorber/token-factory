package analytics

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

type fakeAuthz struct{ allow bool }

func (f *fakeAuthz) Authorize(_ context.Context, _, _ string, _ domain.Scope, _ []string) error {
	if f.allow {
		return nil
	}
	return errors.New("forbidden")
}

func newHarness(t *testing.T) (*store.Store, *http.ServeMux) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	fixed := func() time.Time { return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC) }
	svc := New(st, &fakeAuthz{allow: true}, WithClock(fixed), WithSubjectResolver(func(*http.Request) (string, bool) { return "tester", true }))
	mux := http.NewServeMux()
	svc.Register(mux)
	return st, mux
}

func seedM4(t *testing.T, st *store.Store, fn func(*domain.M4State)) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error { fn(&s.M4); return nil }); err != nil {
		t.Fatalf("seed m4: %v", err)
	}
}

func doGET(t *testing.T, mux *http.ServeMux, path string) map[string]any {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out
}

func seedScenario(t *testing.T, st *store.Store) {
	t.Helper()
	seedM4(t, st, func(s *domain.M4State) {
		s.BillPeriods = append(s.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "closed"})
		s.Bills = append(s.Bills, domain.SettlementBill{Metadata: domain.Metadata{ID: "sb1"}, BillPeriodID: "bp1", ContractID: "ct1", TotalReceivable: "1000", Status: "closed"})
		s.CostReconciliations = append(s.CostReconciliations, domain.CostReconciliation{Metadata: domain.Metadata{ID: "cr1"}, Channel: "internal", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", InternalEliminated: "50", Status: "balanced"})
		s.CostEntries = append(s.CostEntries,
			domain.CostEntry{Metadata: domain.Metadata{ID: "e1"}, Stage: "L1", Bucket: "production", Amount: "300"},
			domain.CostEntry{Metadata: domain.Metadata{ID: "e2"}, Stage: "L2", Bucket: "production", Amount: "200"},
			domain.CostEntry{Metadata: domain.Metadata{ID: "e3"}, Stage: "L3", Bucket: "production", Amount: "100"},
			domain.CostEntry{Metadata: domain.Metadata{ID: "e4"}, Stage: "L1", Bucket: "abnormal", Amount: "40"},
		)
		s.CacheDeviations = append(s.CacheDeviations, domain.CacheDeviation{Metadata: domain.Metadata{ID: "cd1"}, Period: "2026-01", PlannedCost: "120", ActualCost: "100", Deviation: "20", Status: "analysis"})
	})
}

func TestProfitsCumulativeLayers(t *testing.T) {
	st, mux := newHarness(t)
	seedScenario(t, st)

	body := doGET(t, mux, "/api/v2/profits?period=2026-01")
	if body["revenue"] != "1000" {
		t.Fatalf("revenue: %v", body)
	}
	// L1=300+40(异常池)=340, L2=340+200=540, L3=540+100=600+40=640 (累计，不跨层相加)
	if body["l1Cost"] != "340" || body["l2Cost"] != "540" || body["l3Cost"] != "640" {
		t.Fatalf("layers: l1=%v l2=%v l3=%v", body["l1Cost"], body["l2Cost"], body["l3Cost"])
	}
	if body["grossProfit"] != "460" || body["fullCostProfit"] != "360" {
		t.Fatalf("profits: gross=%v full=%v", body["grossProfit"], body["fullCostProfit"])
	}
	if body["grossMargin"] != "0.46" || body["fullCostMargin"] != "0.36" {
		t.Fatalf("margins: %v / %v", body["grossMargin"], body["fullCostMargin"])
	}
	if body["internalEliminated"] != "50" {
		t.Fatalf("internalEliminated: %v", body["internalEliminated"])
	}
}

// 收入为零 → 利润率空。
func TestZeroRevenueEmptyMargins(t *testing.T) {
	st, mux := newHarness(t)
	seedM4(t, st, func(s *domain.M4State) {
		s.CostEntries = append(s.CostEntries, domain.CostEntry{Metadata: domain.Metadata{ID: "e1"}, Stage: "L1", Bucket: "production", Amount: "300"})
	})
	body := doGET(t, mux, "/api/v2/profits")
	if body["revenue"] != "0" {
		t.Fatalf("revenue: %v", body)
	}
	if gm, ok := body["grossMargin"]; ok && gm != "" {
		t.Fatalf("grossMargin must be empty on zero revenue, got %v", gm)
	}
	if fm, ok := body["fullCostMargin"]; ok && fm != "" {
		t.Fatalf("fullCostMargin must be empty, got %v", fm)
	}
	if body["grossProfit"] != "-300" || body["fullCostProfit"] != "-300" {
		t.Fatalf("zero revenue profits: gross=%v full=%v", body["grossProfit"], body["fullCostProfit"])
	}
}

// 下钻回总额 + 未归属明示 + 缓存偏差不入账。
func TestDrillReconcilesToTotalAndCacheDeviationNotBooked(t *testing.T) {
	st, mux := newHarness(t)
	seedScenario(t, st)

	body := doGET(t, mux, "/api/v2/profits/drill?dimension=bucket&period=2026-01")
	totals := body["totals"].(map[string]any)
	if totals["l3Cost"] != "640" {
		t.Fatalf("totals l3: %v", totals)
	}
	rows := body["rows"].([]any)
	if len(rows) != 2 {
		t.Fatalf("want 2 rows (production + abnormal), got %d", len(rows))
	}
	// Σ row l3Cost must reconstitute the total (含非请求项回到工厂总额)
	sum := ratZero()
	sawUnallocated := false
	for _, r := range rows {
		row := r.(map[string]any)
		if row["dimensionValue"] == "abnormal" && row["unallocated"] == true {
			sawUnallocated = true
		}
		sum = ratAdd(sum, ratOrZero(row["l3Cost"].(string)))
	}
	if ratDec(sum) != "640" {
		t.Fatalf("drill rows sum != total: %s", ratDec(sum))
	}
	if !sawUnallocated {
		t.Fatalf("abnormal must be marked unallocated")
	}
	// cache deviation is analysis-only, surfaced separately and not in cost totals
	cache := body["cacheDeviations"].([]any)
	if len(cache) != 1 {
		t.Fatalf("want 1 cache deviation row, got %d", len(cache))
	}
	// the deviation (20) must not add into l3 (still 640, not 660)
	if totals["l3Cost"] != "640" {
		t.Fatalf("cache deviation must not be booked: l3=%v", totals["l3Cost"])
	}
}

// 内部抵消 (T19) 数据可用。
func TestInternalEliminatedAvailable(t *testing.T) {
	st, mux := newHarness(t)
	seedScenario(t, st)
	body := doGET(t, mux, "/api/v2/profits?period=2026-01")
	if body["internalEliminated"] != "50" {
		t.Fatalf("internalEliminated: %v", body)
	}
}
