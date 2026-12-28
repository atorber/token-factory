package costing

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// ---- test harness ----

type fakeAuthz struct{ allowMap map[string]bool }

func (f *fakeAuthz) Authorize(_ context.Context, subject, action string, _ domain.Scope, _ []string) error {
	if f.allowMap == nil || f.allowMap[action] || f.allowMap["*"] {
		return nil
	}
	return errors.New("forbidden")
}

var allowAll = &fakeAuthz{allowMap: map[string]bool{"*": true}}

func joinTemp(t *testing.T) string {
	t.Helper()
	return filepath.Join(t.TempDir(), "state.json")
}

func newHarness(t *testing.T) (*store.Store, *Service, *http.ServeMux) {
	t.Helper()
	st, err := store.Open(joinTemp(t), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	fixed := func() time.Time { return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC) }
	svc := New(st, allowAll, st, st, WithClock(fixed), WithSubjectResolver(func(*http.Request) (string, bool) { return "tester", true }))
	mux := http.NewServeMux()
	svc.Register(mux)
	return st, svc, mux
}

func seedM4(t *testing.T, st *store.Store, fn func(*domain.M4State)) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error { fn(&s.M4); return nil }); err != nil {
		t.Fatalf("seed m4: %v", err)
	}
}

// ikSeq makes each request's Idempotency-Key unique so idempotent replay does
// not mask the business dedup logic (sourceId dedup is a distinct concern from
// the idempotency-key receipt).
var ikSeq int

func doJSON(t *testing.T, mux *http.ServeMux, method, path, body string, extra map[string]string) (int, map[string]any) {
	t.Helper()
	ikSeq++
	var rd *bytes.Reader
	if body == "" {
		rd = bytes.NewReader(nil)
	} else {
		rd = bytes.NewReader([]byte(body))
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "ik-"+time.Now().Format("150405")+"-"+itoa(ikSeq))
	for k, v := range extra {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	var b [20]byte
	p := len(b)
	for i > 0 {
		p--
		b[p] = byte('0' + i%10)
		i /= 10
	}
	return string(b[p:])
}

func m4State(t *testing.T, st *store.Store) domain.M4State {
	t.Helper()
	var out domain.M4State
	st.Read(func(s *store.State) { out = s.M4 })
	return out
}

// ---- pure rule tests ----

func TestComputeWeight(t *testing.T) {
	w, ok := computeWeight(0, 0, 0, "1", "1", "1")
	if !ok || w != "0" {
		t.Fatalf("zero tokens: w=%s ok=%v", w, ok)
	}
	// U=2,H=3,O=5 with a=b=c=1 → w=10
	w, ok = computeWeight(2, 3, 5, "1", "1", "1")
	if !ok || w != "10" {
		t.Fatalf("want 10, got %s", w)
	}
	// U=2,H=0,O=0 → w=2
	w, _ = computeWeight(2, 0, 0, "1", "1", "1")
	if w != "2" {
		t.Fatalf("want 2, got %s", w)
	}
	if _, ok := computeWeight(0, 0, 0, "x", "1", "1"); ok {
		t.Fatalf("invalid factor should fail")
	}
}

func TestAllocShare(t *testing.T) {
	s, ok := allocShare("300", "2", "3")
	if !ok || s != "200" {
		t.Fatalf("want 200, got %s ok=%v", s, ok)
	}
	s, ok = allocShare("300", "1", "3")
	if !ok || s != "100" {
		t.Fatalf("want 100, got %s ok=%v", s, ok)
	}
	if _, ok := allocShare("300", "2", "0"); ok {
		t.Fatalf("zero sigma should suspend")
	}
}

// ---- T15 ----

func TestT15AllocationAndDedup(t *testing.T) {
	st, _, mux := newHarness(t)
	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: periodEstimated})
		s.AllocationRules = append(s.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar1", Revision: 1}, Version: "v1", CostBasis: BasisActual, FactorA: "1", FactorB: "1", FactorC: "1", Status: ruleActive})
	})

	// import 300 可分费用
	code, body := doJSON(t, mux, "POST", "/api/v2/costs/import",
		`{"sourceKind":"lease","sourceId":"DOC-1","amount":"300","currency":"CNY","stage":"L1","bucket":"production","reason":"t15"}`, nil)
	if code != 200 || body["status"] != "imported" {
		t.Fatalf("import: %d %v", code, body)
	}

	// duplicate import → deduplicated, no new cost
	code, body = doJSON(t, mux, "POST", "/api/v2/costs/import",
		`{"sourceKind":"lease","sourceId":"DOC-1","amount":"300","currency":"CNY","stage":"L1","bucket":"production","reason":"t15-dup"}`, nil)
	if code != 200 || body["status"] != "deduplicated" || body["added"] != false {
		t.Fatalf("dedup: %d %v", code, body)
	}

	// allocate 300 with weights 2:1
	code, body = doJSON(t, mux, "POST", "/api/v2/costs/allocate",
		`{"costPeriodId":"cp1","allocationRuleVersion":"v1","weights":[{"requestId":"r1","missTokens":2},{"requestId":"r2","missTokens":1}],"reason":"t15"}`, nil)
	if code != 200 {
		t.Fatalf("allocate: %d %v", code, body)
	}
	shares := body["shares"].([]any)
	if len(shares) != 2 {
		t.Fatalf("want 2 shares, got %v", shares)
	}
	first := shares[0].(map[string]any)
	second := shares[1].(map[string]any)
	if first["shareAmount"] != "200" || second["shareAmount"] != "100" {
		t.Fatalf("want 200/100, got %s/%s", first["shareAmount"], second["shareAmount"])
	}
	if body["poolAmount"] != "300" || body["sigmaW"] != "3" {
		t.Fatalf("pool/sigma: %v", body)
	}

	// dedup: exactly one CostSource and one production CostEntry, two import batches
	ms := m4State(t, st)
	if len(ms.CostSources) != 1 {
		t.Fatalf("want 1 cost source, got %d", len(ms.CostSources))
	}
	if len(ms.CostEntries) != 1 {
		t.Fatalf("want 1 cost entry, got %d", len(ms.CostEntries))
	}
	if len(ms.CostImportBatches) != 2 {
		t.Fatalf("want 2 import batches, got %d", len(ms.CostImportBatches))
	}
	if ms.CostImportBatches[1].Status != importBatchDeduplicated {
		t.Fatalf("second batch status want deduplicated, got %s", ms.CostImportBatches[1].Status)
	}
	// period advanced to allocated
	if ms.CostPeriods[0].Status != periodAllocated {
		t.Fatalf("period status want allocated, got %s", ms.CostPeriods[0].Status)
	}
	// conservation: 可分费用 = 已分摊 + 未归属/异常/闲置
	cons := body["conservation"].(map[string]any)
	if cons["balanced"] != true || cons["residual"] != "0" {
		t.Fatalf("conservation not balanced: %v", cons)
	}
}

// 汇总与底座费用一致：imported production cost == M1 charges.
func TestImportMatchesBaseCharges(t *testing.T) {
	st, _, mux := newHarness(t)
	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: periodEstimated})
		s.AllocationRules = append(s.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar1", Revision: 1}, Version: "v1", CostBasis: BasisActual, FactorA: "1", FactorB: "1", FactorC: "1", Status: ruleActive})
	})
	// seed M1 charges = 300
	if err := st.Mutate(func(s *store.State) error {
		s.M1.TrialRentCosts = append(s.M1.TrialRentCosts, domain.TrialRentCost{Amount: "180"}, domain.TrialRentCost{Amount: "120"})
		return nil
	}); err != nil {
		t.Fatalf("seed m1: %v", err)
	}

	doJSON(t, mux, "POST", "/api/v2/costs/import", `{"sourceKind":"lease","sourceId":"DOC-1","amount":"300","stage":"L1","bucket":"production","reason":"x"}`, nil)
	_, body := doJSON(t, mux, "POST", "/api/v2/costs/allocate",
		`{"costPeriodId":"cp1","allocationRuleVersion":"v1","weights":[{"requestId":"r1","missTokens":2},{"requestId":"r2","missTokens":1}],"reason":"x"}`, nil)
	if body["baseCharges"] != "300" || body["matchesBase"] != true {
		t.Fatalf("base charges mismatch: %v", body)
	}
}

func TestZeroWeightSuspends(t *testing.T) {
	st, _, mux := newHarness(t)
	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: periodEstimated})
		s.AllocationRules = append(s.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar1", Revision: 1}, Version: "v1", CostBasis: BasisActual, FactorA: "1", FactorB: "1", FactorC: "1", Status: ruleActive})
	})
	doJSON(t, mux, "POST", "/api/v2/costs/import", `{"sourceKind":"lease","sourceId":"DOC-1","amount":"300","stage":"L1","bucket":"production","reason":"x"}`, nil)
	// both requests zero tokens → Σw=0 → suspended
	code, body := doJSON(t, mux, "POST", "/api/v2/costs/allocate",
		`{"costPeriodId":"cp1","allocationRuleVersion":"v1","weights":[{"requestId":"r1"},{"requestId":"r2"}],"reason":"x"}`, nil)
	if code != 200 || body["status"] != "suspended" {
		t.Fatalf("want suspended, got %d %v", code, body)
	}
	ms := m4State(t, st)
	if len(ms.CostPoolAllocations) != 0 {
		t.Fatalf("suspended pool must emit no allocation, got %d", len(ms.CostPoolAllocations))
	}
}

// ---- T16 ----

// 零产量：单位成本空，但整笔费用归属（idle 保留）。
func TestZeroVolumeUnitCostEmpty(t *testing.T) {
	st, _, mux := newHarness(t)
	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: periodAllocated})
	})
	// 整笔费用归 idle（闲置保留），无 production 输出
	doJSON(t, mux, "POST", "/api/v2/costs/import", `{"sourceKind":"lease","sourceId":"DOC-1","amount":"500","stage":"L1","bucket":"idle","reason":"x"}`, nil)
	code, body := doJSON(t, mux, "POST", "/api/v2/cost-periods/cp1/close", `{"reason":"close"}`, nil)
	if code != 200 {
		t.Fatalf("close: %d %v", code, body)
	}
	ms := m4State(t, st)
	p := ms.CostPeriods[0]
	if p.Status != periodClosed {
		t.Fatalf("want closed, got %s", p.Status)
	}
	if p.UnitCost != "" {
		t.Fatalf("zero volume unitCost must be empty, got %q", p.UnitCost)
	}
	// 整笔费用仍在归属（idle 未分摊到 production）
	found := false
	for _, e := range ms.CostEntries {
		if e.Bucket == BucketIdle && e.Amount == "500" {
			found = true
		}
	}
	if !found {
		t.Fatalf("idle fee must remain attributed")
	}
}

// 有产量时单位成本 = 生产成本 / 产量。
func TestUnitCostWithVolume(t *testing.T) {
	st, _, mux := newHarness(t)
	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: periodEstimated})
		s.AllocationRules = append(s.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar1", Revision: 1}, Version: "v1", CostBasis: BasisActual, FactorA: "1", FactorB: "1", FactorC: "1", Status: ruleActive})
	})
	doJSON(t, mux, "POST", "/api/v2/costs/import", `{"sourceKind":"lease","sourceId":"DOC-1","amount":"300","stage":"L1","bucket":"production","reason":"x"}`, nil)
	doJSON(t, mux, "POST", "/api/v2/costs/allocate",
		`{"costPeriodId":"cp1","allocationRuleVersion":"v1","weights":[{"requestId":"r1","missTokens":2,"outputTokens":4},{"requestId":"r2","missTokens":1,"outputTokens":2}],"reason":"x"}`, nil)
	// outputTokens total = 6 → unitCost = 300/6 = 50
	_, body := doJSON(t, mux, "POST", "/api/v2/cost-periods/cp1/close", `{"reason":"close"}`, nil)
	if body["unitCost"] != "50" {
		t.Fatalf("want unitCost 50, got %v", body["unitCost"])
	}
}

// If-Match 不匹配 → 409 并发守卫。
func TestCloseIfMatchConflict(t *testing.T) {
	st, _, mux := newHarness(t)
	seedM4(t, st, func(s *domain.M4State) {
		s.CostPeriods = append(s.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: periodAllocated})
	})
	// revision is 1; send If-Match "99" → conflict
	code, _ := doJSON(t, mux, "POST", "/api/v2/cost-periods/cp1/close", `{"reason":"x"}`, map[string]string{"If-Match": "99"})
	if code != http.StatusConflict {
		t.Fatalf("want 409 for If-Match mismatch, got %d", code)
	}
}

// 缺费用 → provisional，不填零。
func TestImportProvisional(t *testing.T) {
	st, _, mux := newHarness(t)
	code, body := doJSON(t, mux, "POST", "/api/v2/costs/import",
		`{"sourceKind":"lease","sourceId":"DOC-P","stage":"L1","bucket":"production","reason":"x"}`, nil)
	if code != 200 {
		t.Fatalf("import: %d %v", code, body)
	}
	ms := m4State(t, st)
	if len(ms.CostEntries) != 1 {
		t.Fatalf("want 1 entry")
	}
	if ms.CostEntries[0].Status != entryProvisional {
		t.Fatalf("want provisional, got %s", ms.CostEntries[0].Status)
	}
	if ms.CostEntries[0].Amount != "" {
		t.Fatalf("missing cost must not be zero-filled, got %q", ms.CostEntries[0].Amount)
	}
}

func TestRegisterRoutesPresent(t *testing.T) {
	_, svc, _ := newHarness(t)
	_ = svc
	var _ platform.RegisterRoutes = (*Service)(nil).Register
}
