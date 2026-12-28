//go:build m4 && m4tracks

package m4

// Business-rule acceptance tests against the real M4-B (billing) and M4-C
// (costing/analytics) tracks. Wired as backend/cmd/server/main.go does: identity
// Service (authorizer + JWT subject resolver) → billing.New / costing.New /
// analytics.New → each Register(*http.ServeMux). All assertions run for real —
// no permanent skip and no dummy stub.
//
// Coverage: T14 / T15 / T16 / T19Full / R5 保底·结算 / R6 成本·利润 /
// TestConservation (收支·收入·成本·分摊守恒) + 横切 (admin 无隐式财务权、动作分授、
// 幂等重放、敏感字段守卫). This file is gated by the additional `m4tracks` tag
// until the integration checkpoint lands; the tag is then dropped (→ `//go:build
// m4`) and every assertion runs under `go test -race -tags=m4 ./acceptance/m4/...`.
//
// Fixtures are seeded into M1/M2/M3/M4 state via st.Mutate (test setup only, not
// the subject under test); every business operation under test goes through the
// HTTP surface and the real CommitM4 write path.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"token-factory/internal/analytics"
	"token-factory/internal/auth"
	"token-factory/internal/billing"
	"token-factory/internal/costing"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/store"
)

const (
	m4FinanceSubj       = "usr-finance"
	m4TenantFinanceSubj = "usr-tenant-finance"
	m4OpsSubj           = "usr-ops"
	m4OwnerSubj         = "usr-owner"
	m4AdminSubj         = "usr-admin"
	m4StrangerSubj      = "usr-stranger"

	deptM4 = "dept-default"
	m4Now  = "2026-01-15T10:00:00Z"
)

// ---- harness (mirrors main.go wiring) ----

type m4env struct {
	st  *store.Store
	mgr *auth.Manager
	svc *identity.Service
	h   http.Handler
}

func newM4Env(t *testing.T) *m4env {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager("m4-qa-acceptance-secret-000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin(m4AdminSubj, "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}

	// Subjects + M4 role actions (M4-CONTRACTS §4.2). admin is seeded with no
	// financial action (admin 无隐式财务权); stranger has none at all.
	seedM4Subject(t, st, m4FinanceSubj, "finance",
		[]string{"bill.close", "bill.read", "bill.reverse", "bill.adjust", "bill.pay", "bill.invoice",
			"reconciliation.read", "reconciliation.write", "cost.import", "cost.allocate", "cost.read",
			"profit.read", "profit.export", "analytics.read", "period.close"})
	seedM4Subject(t, st, m4TenantFinanceSubj, "tenant_finance",
		[]string{"bill.read", "bill.invoice", "reconciliation.read", "profit.read"})
	seedM4Subject(t, st, m4OpsSubj, "ops",
		[]string{"cost.import", "cost.allocate", "cost.read", "profit.read", "analytics.read"})
	seedM4Subject(t, st, m4OwnerSubj, "owner", []string{"profit.read", "analytics.read"})

	fixed := func() time.Time { return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC) }
	bsvc := billing.New(st, svc, st, st, st, billing.WithAuthenticator(mgr), billing.WithClock(fixed))
	csvc := costing.New(st, svc, st, st, costing.WithAuthenticator(mgr), costing.WithClock(fixed))
	asvc := analytics.New(st, svc, analytics.WithAuthenticator(mgr), analytics.WithClock(fixed))

	mux := http.NewServeMux()
	bsvc.Register(mux)
	csvc.Register(mux)
	asvc.Register(mux)
	return &m4env{st: st, mgr: mgr, svc: svc, h: mux}
}

func (e *m4env) token(t *testing.T, subject string) string {
	t.Helper()
	u := &domain.User{ID: subject, Username: subject, DisplayName: subject, Role: domain.Role("developer")}
	tok, _, err := e.mgr.Sign(u, 24*time.Hour)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return tok
}

// doReq performs an HTTP request against the registered mux; subject!="" adds a
// bearer token, idem!="" adds an Idempotency-Key.
func doReq(t *testing.T, env *m4env, method, path, subject, idem string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var rd *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	} else {
		rd = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	if subject != "" {
		req.Header.Set("Authorization", "Bearer "+env.token(t, subject))
	}
	if idem != "" {
		req.Header.Set("Idempotency-Key", idem)
	}
	w := httptest.NewRecorder()
	env.h.ServeHTTP(w, req)
	return w
}

func decodeAny(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var v map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode body: %v\nbody=%s", err, w.Body.String())
	}
	return v
}

// readM4State returns a committed copy of the M4 collections.
func readM4State(t *testing.T, st *store.Store) domain.M4State {
	t.Helper()
	var out domain.M4State
	st.ReadM4(func(s domain.M4State) { out = s })
	return out
}

// seedM4Subject writes membership + role grants for one subject (fixture setup).
func seedM4Subject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		ids := &s.Identity
		has := false
		for _, mm := range ids.Members {
			if mm.Subject == subject && mm.Department == deptM4 {
				has = true
				break
			}
		}
		if !has {
			ids.Members = append(ids.Members, domain.Membership{Metadata: m4Meta("mem-"+subject, 1), Subject: subject, Department: deptM4, Enabled: true})
		}
		for _, a := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{
				Metadata: m4Meta("g-"+subject+"-"+a, 1), Subject: subject, Department: deptM4,
				Role: role, Action: a, Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
				Fields: []string{}, Effect: "allow",
			})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// seedM2 writes M2 contracts + floor groups.
func seedM2(t *testing.T, st *store.Store, contracts []domain.Contract, groups []domain.FloorGroup) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.M2.Contracts = append(s.M2.Contracts, contracts...)
		s.M2.FloorGroups = append(s.M2.FloorGroups, groups...)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// seedM4 writes M4 fixtures (billing periods/lines/fees/prepayments/cost periods/
// rules/entries) before the business operations that close/allocate/import them.
func seedM4(t *testing.T, st *store.Store, fn func(*domain.M4State)) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error { fn(&s.M4); return nil }); err != nil {
		t.Fatal(err)
	}
}

// seedEnterpriceBillFixtures seeds the standard T14 shape (two goods sharing a
// 100,000 floor; net 65,000; +8,000 independent guarantee fee) and returns the
// bill period id.
func seedT14Fixtures(t *testing.T, st *store.Store) string {
	t.Helper()
	seq := func(id string) domain.Metadata {
		return domain.Metadata{ID: id, Revision: 1, FactoryID: domain.DefaultFactoryID}
	}
	seedM2(t, st,
		[]domain.Contract{{Metadata: seq("c1"), CustomerID: "ent-1", Status: "active"}},
		[]domain.FloorGroup{{Metadata: seq("fg1"), ContractID: "c1", Period: "2026-01", FloorAmount: "100000", ServiceItemIDs: []string{"si1", "si2"}}})
	seedM4(t, st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: seq("bp1"), Period: "2026-01", Channel: "enterprise", ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open"})
		m.BillLines = append(m.BillLines,
			domain.BillLine{Metadata: seq("ln1"), LineKind: "consumption", ItemKey: "cons:si1", ContractID: "c1", ServiceItemID: "si1", Amount: "40000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"},
			domain.BillLine{Metadata: seq("ln2"), LineKind: "consumption", ItemKey: "cons:si2", ContractID: "c1", ServiceItemID: "si2", Amount: "25000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"},
		)
		m.GuaranteeFees = append(m.GuaranteeFees, domain.GuaranteeFee{Metadata: seq("gf1"), ContractID: "c1", ServiceItemID: "si1", Amount: "8000", CountsTowardFloor: false, PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "active"})
	})
	return "bp1"
}

// ---- T14: 补差 / 应收 / 重关幂等 ----

func TestT14CloseAndRecloseIdempotent(t *testing.T) {
	env := newM4Env(t)
	bp := seedT14Fixtures(t, env.st)

	// First close.
	w := doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "idem-t14-1",
		map[string]any{"billPeriodId": bp, "reason": "月结"})
	if w.Code != http.StatusOK {
		t.Fatalf("close status=%d body=%s", w.Code, w.Body.String())
	}
	body := decodeAny(t, w)
	bill := body["bill"].(map[string]any)
	if bill["netConsumption"] != "65000" || bill["floorTopUps"] != "35000" ||
		bill["guaranteeFees"] != "8000" || bill["totalReceivable"] != "108000" {
		t.Fatalf("T14 bill wrong: net=%v floor=%v fee=%v total=%v",
			bill["netConsumption"], bill["floorTopUps"], bill["guaranteeFees"], bill["totalReceivable"])
	}
	if bill["outstanding"] != "108000" {
		t.Fatalf("outstanding want 108000, got %v", bill["outstanding"])
	}

	// Re-close with a different key: idempotent by domain (bill already settled),
	// no new floor top-up lines.
	w2 := doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "idem-t14-2",
		map[string]any{"billPeriodId": bp, "reason": "重关"})
	if w2.Code != http.StatusOK {
		t.Fatalf("reclose status=%d body=%s", w2.Code, w2.Body.String())
	}
	body2 := decodeAny(t, w2)
	if body2["bill"].(map[string]any)["totalReceivable"] != "108000" {
		t.Fatalf("reclose total drifted to %v", body2["bill"].(map[string]any)["totalReceivable"])
	}
	topUps := 0
	for _, ln := range readM4State(t, env.st).BillLines {
		if ln.LineKind == "floorTopUp" {
			topUps++
		}
	}
	if topUps != 1 {
		t.Fatalf("re-close must not add new floor top-up lines: got %d", topUps)
	}
}

// ---- T15: 分摊 / sourceId 去重 / 守恒 / 底座一致 ----

func TestT15AllocationDedupConservationAndBaseMatch(t *testing.T) {
	env := newM4Env(t)
	seed := func(id string, rev uint64) domain.Metadata {
		return domain.Metadata{ID: id, Revision: rev, FactoryID: domain.DefaultFactoryID}
	}
	seedM4(t, env.st, func(m *domain.M4State) {
		m.CostPeriods = append(m.CostPeriods, domain.CostPeriod{Metadata: seed("cp1", 1), Period: "2026-01", Status: "estimated"})
		m.AllocationRules = append(m.AllocationRules, domain.AllocationRuleVersion{Metadata: seed("ar1", 1), Version: "v1", CostBasis: "actual", FactorA: "1", FactorB: "1", FactorC: "1", Status: "active"})
	})
	// seed M1 base charges = 180 + 120 = 300 for 汇总与底座费用一致.
	if err := env.st.Mutate(func(s *store.State) error {
		s.M1.TrialRentCosts = append(s.M1.TrialRentCosts,
			domain.TrialRentCost{Amount: "180"}, domain.TrialRentCost{Amount: "120"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	importReq := map[string]any{"sourceKind": "lease", "sourceId": "DOC-1", "amount": "300",
		"currency": "CNY", "stage": "L1", "bucket": "production", "reason": "t15"}
	w := doReq(t, env, "POST", "/api/v2/costs/import", m4OpsSubj, "ik-imp-1", importReq)
	if w.Code != http.StatusOK || decodeAny(t, w)["status"] != "imported" {
		t.Fatalf("import: %d %s", w.Code, w.Body.String())
	}

	// duplicate import → deduplicated, no new cost.
	w = doReq(t, env, "POST", "/api/v2/costs/import", m4OpsSubj, "ik-imp-2", importReq)
	dup := decodeAny(t, w)
	if w.Code != http.StatusOK || dup["status"] != "deduplicated" || dup["added"] != false {
		t.Fatalf("dedup: %d %v", w.Code, dup)
	}

	// allocate 300 with weights 2:1.
	w = doReq(t, env, "POST", "/api/v2/costs/allocate", m4OpsSubj, "ik-alloc-1",
		map[string]any{"costPeriodId": "cp1", "allocationRuleVersion": "v1",
			"weights": []map[string]any{{"requestId": "r1", "missTokens": 2}, {"requestId": "r2", "missTokens": 1}},
			"reason":  "t15"})
	if w.Code != http.StatusOK {
		t.Fatalf("allocate: %d %s", w.Code, w.Body.String())
	}
	alloc := decodeAny(t, w)
	shares := alloc["shares"].([]any)
	if len(shares) != 2 {
		t.Fatalf("want 2 shares, got %v", shares)
	}
	first, second := shares[0].(map[string]any), shares[1].(map[string]any)
	if first["shareAmount"] != "200" || second["shareAmount"] != "100" {
		t.Fatalf("want 200/100, got %s/%s", first["shareAmount"], second["shareAmount"])
	}
	if alloc["poolAmount"] != "300" || alloc["sigmaW"] != "3" {
		t.Fatalf("pool/sigma: %v", alloc)
	}
	if alloc["baseCharges"] != "300" || alloc["matchesBase"] != true {
		t.Fatalf("base charges mismatch: %v", alloc)
	}
	cons := alloc["conservation"].(map[string]any)
	if cons["balanced"] != true || cons["residual"] != "0" {
		t.Fatalf("conservation not balanced: %v", cons)
	}

	ms := readM4State(t, env.st)
	if len(ms.CostSources) != 1 || len(ms.CostEntries) != 1 {
		t.Fatalf("dedup failed: sources=%d entries=%d, want 1/1", len(ms.CostSources), len(ms.CostEntries))
	}
	if len(ms.CostImportBatches) != 2 {
		t.Fatalf("want 2 import batches (1 imported + 1 deduplicated), got %d", len(ms.CostImportBatches))
	}
	if ms.CostImportBatches[1].Status != "deduplicated" {
		t.Fatalf("second batch status want deduplicated, got %s", ms.CostImportBatches[1].Status)
	}
	if ms.CostPeriods[0].Status != "allocated" {
		t.Fatalf("period status want allocated, got %s", ms.CostPeriods[0].Status)
	}
}

func TestT15ZeroWeightSuspends(t *testing.T) {
	env := newM4Env(t)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.CostPeriods = append(m.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: "estimated"})
		m.AllocationRules = append(m.AllocationRules, domain.AllocationRuleVersion{Metadata: domain.Metadata{ID: "ar1", Revision: 1}, Version: "v1", CostBasis: "actual", FactorA: "1", FactorB: "1", FactorC: "1", Status: "active"})
	})
	doReq(t, env, "POST", "/api/v2/costs/import", m4OpsSubj, "ik-i",
		map[string]any{"sourceKind": "lease", "sourceId": "DOC-1", "amount": "300", "stage": "L1", "bucket": "production", "reason": "x"})
	w := doReq(t, env, "POST", "/api/v2/costs/allocate", m4OpsSubj, "ik-a",
		map[string]any{"costPeriodId": "cp1", "allocationRuleVersion": "v1",
			"weights": []map[string]any{{"requestId": "r1"}, {"requestId": "r2"}}, "reason": "x"})
	if w.Code != http.StatusOK || decodeAny(t, w)["status"] != "suspended" {
		t.Fatalf("want suspended, got %d %s", w.Code, w.Body.String())
	}
	if len(readM4State(t, env.st).CostPoolAllocations) != 0 {
		t.Fatalf("suspended pool must emit no allocation")
	}
}

// ---- T16: 零产量闲置保留 / 失败损耗保留 ----

func TestT16ZeroVolumeUnitCostEmptyAndIdleRetention(t *testing.T) {
	env := newM4Env(t)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.CostPeriods = append(m.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: "allocated"})
	})
	doReq(t, env, "POST", "/api/v2/costs/import", m4OpsSubj, "ik-i",
		map[string]any{"sourceKind": "lease", "sourceId": "DOC-1", "amount": "500", "stage": "L1", "bucket": "idle", "reason": "x"})
	w := doReq(t, env, "POST", "/api/v2/cost-periods/cp1/close", m4FinanceSubj, "ik-c", map[string]any{"reason": "close"})
	if w.Code != http.StatusOK {
		t.Fatalf("close: %d %s", w.Code, w.Body.String())
	}
	body := decodeAny(t, w)
	if body["unitCost"] != "" {
		t.Fatalf("zero-volume unitCost must be empty, got %v", body["unitCost"])
	}
	ms := readM4State(t, env.st)
	if ms.CostPeriods[0].Status != "closed" {
		t.Fatalf("want closed, got %s", ms.CostPeriods[0].Status)
	}
	found := false
	for _, e := range ms.CostEntries {
		if e.Bucket == "idle" && e.Amount == "500" {
			found = true
		}
	}
	if !found {
		t.Fatalf("idle fee must remain attributed (闲置保留)")
	}
}

func TestT16FailureLossRetention(t *testing.T) {
	env := newM4Env(t)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.CostPeriods = append(m.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: "allocated"})
	})
	doReq(t, env, "POST", "/api/v2/costs/import", m4OpsSubj, "ik-i",
		map[string]any{"sourceKind": "lease", "sourceId": "DOC-F", "amount": "120", "stage": "L1", "bucket": "failureLoss", "reason": "x"})
	doReq(t, env, "POST", "/api/v2/cost-periods/cp1/close", m4FinanceSubj, "ik-c", map[string]any{"reason": "close"})

	ms := readM4State(t, env.st)
	found := false
	for _, e := range ms.CostEntries {
		if e.Bucket == "failureLoss" && e.Amount == "120" && e.Status != "" {
			found = true // 失败重试损耗保留，不因关账被清零或改属
		}
	}
	if !found {
		t.Fatalf("failure-loss cost must be retained after close")
	}
}

// ---- T19Full: 三渠道月结 + 底座对账/内部抵消 ----

func TestT19FullThreeChannelBillsIndependent(t *testing.T) {
	env := newM4Env(t)
	seedM2(t, env.st, []domain.Contract{
		{Metadata: domain.Metadata{ID: "c-open"}, CustomerID: "cust-open", Status: "active"},
		{Metadata: domain.Metadata{ID: "c-internal"}, CustomerID: "cust-internal", Status: "active"},
		{Metadata: domain.Metadata{ID: "c-ent"}, CustomerID: "cust-ent", Status: "active"},
	}, nil)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods,
			domain.BillPeriod{Metadata: domain.Metadata{ID: "bp-open"}, Period: "2026-01", Channel: "open", ContractID: "c-open", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open"},
			domain.BillPeriod{Metadata: domain.Metadata{ID: "bp-int"}, Period: "2026-01", Channel: "internal", ContractID: "c-internal", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open"},
			domain.BillPeriod{Metadata: domain.Metadata{ID: "bp-ent"}, Period: "2026-01", Channel: "enterprise", ContractID: "c-ent", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open"},
		)
		for _, p := range []struct{ cid, si, amt string }{
			{"c-open", "si-open", "1000"}, {"c-internal", "si-int", "2000"}, {"c-ent", "si-ent", "3000"},
		} {
			m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln" + p.si}, LineKind: "consumption", ItemKey: "cons" + p.si, ContractID: p.cid, ServiceItemID: p.si, Amount: p.amt, Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"})
		}
	})
	for _, bp := range []string{"bp-open", "bp-int", "bp-ent"} {
		w := doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik-"+bp, map[string]any{"billPeriodId": bp, "reason": "月结"})
		if w.Code != http.StatusOK {
			t.Fatalf("close %s status=%d body=%s", bp, w.Code, w.Body.String())
		}
	}
	bills := readM4State(t, env.st).Bills
	if len(bills) != 3 {
		t.Fatalf("want 3 channel bills, got %d", len(bills))
	}
	totals := map[string]string{}
	for _, b := range bills {
		totals[b.Channel] = b.TotalReceivable
	}
	if totals["open"] != "1000" || totals["internal"] != "2000" || totals["enterprise"] != "3000" {
		t.Fatalf("channel totals wrong: %v", totals)
	}
}

func TestT19FullReconciliationInternalElimination(t *testing.T) {
	env := newM4Env(t)
	// M1: two charged deliveries (d1=3000, d2=2000); M3 internal ledger -9000.
	if err := env.st.Mutate(func(s *store.State) error {
		s.M1.TrialRentCosts = []domain.TrialRentCost{
			{Metadata: domain.Metadata{ID: "chg1"}, DeliveryID: "d1", Kind: "rent", Amount: "3000", Currency: "CNY", From: "2026-01-01", To: "2026-02-01"},
			{Metadata: domain.Metadata{ID: "chg2"}, DeliveryID: "d2", Kind: "rent", Amount: "2000", Currency: "CNY", From: "2026-01-01", To: "2026-02-01"},
		}
		s.M3.AccountLedgers = []domain.AccountLedgerEntry{{Metadata: domain.Metadata{ID: "lgr1"}, AccountID: "a-int", Channel: "internal", Kind: "debit", Amount: "-9000", Status: "posted"}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// M4 cost sources: d1 cost 3000 (balanced), d3 cost 500 (provisional).
	seedM4(t, env.st, func(m *domain.M4State) {
		m.CostSources = []domain.CostSource{
			{Metadata: domain.Metadata{ID: "cs1"}, SourceKind: "lease", SourceID: "doc-1", DeliveryID: "d1", Amount: "3000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "imported"},
			{Metadata: domain.Metadata{ID: "cs3"}, SourceKind: "lease", SourceID: "doc-3", DeliveryID: "d3", Amount: "500", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "imported"},
		}
	})

	w := doReq(t, env, "POST", "/api/v2/reconciliations", m4FinanceSubj, "ik-rec",
		map[string]any{"channel": "internal", "periodStart": "2026-01-01", "periodEnd": "2026-02-01", "reason": "对账"})
	if w.Code != http.StatusOK {
		t.Fatalf("reconcile status=%d body=%s", w.Code, w.Body.String())
	}
	rec := decodeAny(t, w)
	if rec["status"] != "unbalanced" {
		t.Fatalf("want unbalanced, got %v", rec["status"])
	}
	kinds := map[string]map[string]any{}
	for _, raw := range rec["items"].([]any) {
		it := raw.(map[string]any)
		kinds[fmt.Sprint(it["kind"])] = it
	}
	if d2, ok := kinds["unknown"]; !ok || d2["diff"] != "unknown" {
		t.Fatalf("d2 (charge without cost) must be unknown, not zero: %v", kinds)
	}
	if d3, ok := kinds["provisional"]; !ok || d3["diff"] != "provisional" {
		t.Fatalf("d3 (cost without charge) must be provisional: %v", kinds)
	}
	if rec["internalEliminated"] != "-9000" {
		t.Fatalf("internalEliminated want -9000, got %v", rec["internalEliminated"])
	}

	// analytics exposes the internal elimination + the stored reconciliation.
	w = doReq(t, env, "GET", "/api/v2/reconciliations?channel=internal", m4FinanceSubj, "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("list reconciliations status=%d", w.Code)
	}
	w = doReq(t, env, "GET", "/api/v2/profits?period=2026-01", m4FinanceSubj, "", nil)
	profit := decodeAny(t, w)
	if profit["internalEliminated"] != "-9000" {
		t.Fatalf("profits internalEliminated want -9000, got %v", profit["internalEliminated"])
	}
}

// ---- R5: 核销 / 重复扣款拒绝 / 支付与开票分离 ----

func TestR5FloorPaymentNettingDuplicateAndInsufficient(t *testing.T) {
	env := newM4Env(t)
	seedM2(t, env.st, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}}, nil)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", Channel: "enterprise", ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open"})
		m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln1"}, LineKind: "consumption", ItemKey: "cons1", ContractID: "c1", ServiceItemID: "si1", Amount: "50000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"})
		m.Prepayments = append(m.Prepayments, domain.Prepayment{Metadata: domain.Metadata{ID: "pre1"}, ContractID: "c1", Amount: "10000", Consumed: "0", Balance: "10000", Currency: "CNY", Status: "active"})
	})
	doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik-close", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	billID := readM4State(t, env.st).Bills[0].ID

	// cash received 20000.
	w := doReq(t, env, "POST", "/api/v2/bills/"+billID+"/payments", m4FinanceSubj, "ik-p1",
		map[string]any{"paymentKind": "cash", "amount": "20000", "businessKey": "bk-1", "reason": "收款"})
	if w.Code != http.StatusOK {
		t.Fatalf("pay status=%d body=%s", w.Code, w.Body.String())
	}
	// 同一 businessKey 再支付 → 409 禁止重复扣款.
	w = doReq(t, env, "POST", "/api/v2/bills/"+billID+"/payments", m4FinanceSubj, "ik-p2",
		map[string]any{"paymentKind": "cash", "amount": "1", "businessKey": "bk-1", "reason": "重复"})
	if w.Code != http.StatusConflict {
		t.Fatalf("duplicate pay want 409, got %d body=%s", w.Code, w.Body.String())
	}
	// prepayment 超余额 → 402.
	w = doReq(t, env, "POST", "/api/v2/bills/"+billID+"/payments", m4FinanceSubj, "ik-p3",
		map[string]any{"paymentKind": "prepayment", "amount": "12000", "businessKey": "bk-2", "reason": "预付款"})
	if w.Code != http.StatusPaymentRequired {
		t.Fatalf("insufficient prepay want 402, got %d body=%s", w.Code, w.Body.String())
	}
	// prepayment 8000 OK.
	w = doReq(t, env, "POST", "/api/v2/bills/"+billID+"/payments", m4FinanceSubj, "ik-p4",
		map[string]any{"paymentKind": "prepayment", "amount": "8000", "businessKey": "bk-3", "reason": "预付款"})
	if w.Code != http.StatusOK {
		t.Fatalf("prepay status=%d body=%s", w.Code, w.Body.String())
	}

	ms := readM4State(t, env.st)
	var bill domain.SettlementBill
	for _, b := range ms.Bills {
		if b.ID == billID {
			bill = b
		}
	}
	if bill.ReceivedApplied != "20000" || bill.PrepaidApplied != "8000" {
		t.Fatalf("applied wrong: received=%s prepaid=%s", bill.ReceivedApplied, bill.PrepaidApplied)
	}
	if bill.Outstanding != "22000" {
		t.Fatalf("outstanding want 22000, got %s", bill.Outstanding)
	}
	var prepay domain.Prepayment
	for _, p := range ms.Prepayments {
		if p.ID == "pre1" {
			prepay = p
		}
	}
	if prepay.Balance != "2000" || prepay.Consumed != "8000" {
		t.Fatalf("prepay wrong: balance=%s consumed=%s", prepay.Balance, prepay.Consumed)
	}
}

func TestR5FloorInvoicePaymentSeparation(t *testing.T) {
	env := newM4Env(t)
	seedM2(t, env.st, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}}, nil)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", Channel: "enterprise", ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open"})
		m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln1"}, LineKind: "consumption", ItemKey: "cons1", ContractID: "c1", ServiceItemID: "si1", Amount: "100000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"})
	})
	doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	billID := readM4State(t, env.st).Bills[0].ID

	// 开票（未收款）：100000 × 6% → 税额 6000.
	w := doReq(t, env, "POST", "/api/v2/bills/"+billID+"/invoices", m4FinanceSubj, "ik-inv",
		map[string]any{"amount": "100000", "taxRate": "0.06", "reason": "开票"})
	if w.Code != http.StatusOK {
		t.Fatalf("invoice status=%d body=%s", w.Code, w.Body.String())
	}
	if inv := decodeAny(t, w); inv["status"] != "issued" || inv["taxAmount"] != "6000" {
		t.Fatalf("invoice wrong: %v", inv)
	}
	// 收款后再看状态分离.
	doReq(t, env, "POST", "/api/v2/bills/"+billID+"/payments", m4FinanceSubj, "ik-pay",
		map[string]any{"paymentKind": "cash", "amount": "50000", "businessKey": "bk-1", "reason": "收款"})
	ms := readM4State(t, env.st)
	if len(ms.BillInvoices) != 1 || len(ms.BillPayments) != 1 {
		t.Fatalf("invoice/payment status must stay separate: invoices=%d payments=%d", len(ms.BillInvoices), len(ms.BillPayments))
	}
}

func TestR5FloorAdjustmentAndLateAdjustmentDoNotRewriteHistory(t *testing.T) {
	env := newM4Env(t)
	seedM2(t, env.st, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}}, nil)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", Channel: "enterprise", ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open"})
		m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln1"}, LineKind: "consumption", ItemKey: "cons1", ContractID: "c1", ServiceItemID: "si1", Amount: "100000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"})
	})
	doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	billID := readM4State(t, env.st).Bills[0].ID

	// 合同调整 credit -1000.
	w := doReq(t, env, "POST", "/api/v2/bills/"+billID+"/adjustments", m4FinanceSubj, "ik-adj",
		map[string]any{"adjustmentType": "credit", "amount": "-1000", "reason": "退款"})
	if w.Code != http.StatusOK {
		t.Fatalf("adjust status=%d body=%s", w.Code, w.Body.String())
	}
	historyTotal := readM4State(t, env.st).Bills[0].TotalReceivable
	if historyTotal != "99000" {
		t.Fatalf("after credit want 99000, got %s", historyTotal)
	}

	// 末期调整 refund -500 引用原行 ln1，不改历史关账总额.
	w = doReq(t, env, "POST", "/api/v2/bills/"+billID+"/late-adjustments", m4FinanceSubj, "ik-late",
		map[string]any{"kind": "refund", "amount": "-500", "refLineId": "ln1", "reason": "末期调整"})
	if w.Code != http.StatusOK {
		t.Fatalf("late adjust status=%d body=%s", w.Code, w.Body.String())
	}
	ms := readM4State(t, env.st)
	if len(ms.FinalPeriodAdjustments) != 1 || len(ms.LateAdjustments) != 1 {
		t.Fatalf("late/final adjustment tickets not written")
	}
	for i := range ms.FinalPeriodAdjustments {
		if ms.FinalPeriodAdjustments[i].RefLineID != "ln1" {
			t.Fatalf("final period adjustment must reference original line")
		}
	}
	if ms.Bills[0].TotalReceivable != historyTotal {
		t.Fatalf("historical close total rewritten by late-adjustment: was %s now %s", historyTotal, ms.Bills[0].TotalReceivable)
	}
	if ms.Bills[0].Outstanding != "98500" {
		t.Fatalf("outstanding after late-adj want 98500, got %s", ms.Bills[0].Outstanding)
	}
}

// TestR5FloorQuarterlyIndependentOfBillingPeriod verifies 保底周期独立于出账周期:
// a quarterly floor ("2026-Q1") produces top-up only at the quarter-end month.
func TestR5FloorQuarterlyIndependentOfBillingPeriod(t *testing.T) {
	env := newM4Env(t)
	seedM2(t, env.st,
		[]domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}},
		[]domain.FloorGroup{{Metadata: domain.Metadata{ID: "fg-q1"}, ContractID: "c1", Period: "2026-Q1", FloorAmount: "100000", ServiceItemIDs: []string{"si1"}}})
	seedM4(t, env.st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods,
			domain.BillPeriod{Metadata: domain.Metadata{ID: "bp-jan"}, Period: "2026-01", Channel: "enterprise", ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open"},
			domain.BillPeriod{Metadata: domain.Metadata{ID: "bp-mar"}, Period: "2026-03", Channel: "enterprise", ContractID: "c1", StartAt: "2026-03-01", EndAt: "2026-04-01", Status: "open"},
		)
		m.BillLines = append(m.BillLines,
			domain.BillLine{Metadata: domain.Metadata{ID: "ln-jan"}, LineKind: "consumption", ItemKey: "cons:jan", ContractID: "c1", ServiceItemID: "si1", Amount: "65000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"},
			domain.BillLine{Metadata: domain.Metadata{ID: "ln-mar"}, LineKind: "consumption", ItemKey: "cons:mar", ContractID: "c1", ServiceItemID: "si1", Amount: "65000", Currency: "CNY", PeriodStart: "2026-03-01", PeriodEnd: "2026-04-01", Status: "posted"},
		)
	})

	// January close: quarterly floor not due → no top-up.
	w := doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik-jan", map[string]any{"billPeriodId": "bp-jan", "reason": "月结"})
	if w.Code != http.StatusOK {
		t.Fatalf("jan close %d %s", w.Code, w.Body.String())
	}
	if got := decodeAny(t, w)["bill"].(map[string]any)["floorTopUps"]; got != "0" {
		t.Fatalf("jan floor top-up want 0 (quarter not due), got %v", got)
	}

	// March close: quarter end → top-up 100000 - 65000 = 35000.
	w = doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik-mar", map[string]any{"billPeriodId": "bp-mar", "reason": "月结"})
	if w.Code != http.StatusOK {
		t.Fatalf("mar close %d %s", w.Code, w.Body.String())
	}
	if got := decodeAny(t, w)["bill"].(map[string]any)["floorTopUps"]; got != "35000" {
		t.Fatalf("mar floor top-up want 35000, got %v", got)
	}
}

// TestR5FloorRoundingDebitSingleLine verifies 尾差单列: exact total with more
// precision than the currency min-unit is rounded and the tail listed in
// roundingDebit.
func TestR5FloorRoundingDebitSingleLine(t *testing.T) {
	env := newM4Env(t)
	seedM2(t, env.st, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}}, nil)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", Channel: "enterprise", ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open"})
		m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln1"}, LineKind: "consumption", ItemKey: "cons1", ContractID: "c1", ServiceItemID: "si1", Amount: "100.005", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"})
	})
	w := doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	if w.Code != http.StatusOK {
		t.Fatalf("close %d %s", w.Code, w.Body.String())
	}
	bill := decodeAny(t, w)["bill"].(map[string]any)
	if bill["totalReceivable"] != "100.01" {
		t.Fatalf("total want 100.01, got %v", bill["totalReceivable"])
	}
	if bill["roundingDebit"] != "0.005" {
		t.Fatalf("roundingDebit want 0.005, got %v", bill["roundingDebit"])
	}
}

// ---- R6: 成本层累计 / 下钻回总额 / 缓存偏差不入账 / 零收入利润率空 ----

func TestR6CostLayersDrillAndCacheDeviation(t *testing.T) {
	env := newM4Env(t)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "closed"})
		m.Bills = append(m.Bills, domain.SettlementBill{Metadata: domain.Metadata{ID: "sb1"}, BillPeriodID: "bp1", ContractID: "ct1", TotalReceivable: "1000", Status: "closed"})
		m.CostReconciliations = append(m.CostReconciliations, domain.CostReconciliation{Metadata: domain.Metadata{ID: "cr1"}, Channel: "internal", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", InternalEliminated: "50", Status: "balanced"})
		m.CostEntries = append(m.CostEntries,
			domain.CostEntry{Metadata: domain.Metadata{ID: "e1"}, Stage: "L1", Bucket: "production", Amount: "300"},
			domain.CostEntry{Metadata: domain.Metadata{ID: "e2"}, Stage: "L2", Bucket: "production", Amount: "200"},
			domain.CostEntry{Metadata: domain.Metadata{ID: "e3"}, Stage: "L3", Bucket: "production", Amount: "100"},
			domain.CostEntry{Metadata: domain.Metadata{ID: "e4"}, Stage: "L1", Bucket: "abnormal", Amount: "40"},
		)
		m.CacheDeviations = append(m.CacheDeviations, domain.CacheDeviation{Metadata: domain.Metadata{ID: "cd1"}, Period: "2026-01", PlannedCost: "120", ActualCost: "100", Deviation: "20", Status: "analysis"})
	})

	// profits: layers cumulative (L2 已含 L1，L3 已含 L2，禁止跨层相加).
	w := doReq(t, env, "GET", "/api/v2/profits?period=2026-01", m4FinanceSubj, "", nil)
	body := decodeAny(t, w)
	if body["revenue"] != "1000" || body["l1Cost"] != "340" || body["l2Cost"] != "540" || body["l3Cost"] != "640" {
		t.Fatalf("layers: rev=%v l1=%v l2=%v l3=%v", body["revenue"], body["l1Cost"], body["l2Cost"], body["l3Cost"])
	}
	if body["grossProfit"] != "460" || body["fullCostProfit"] != "360" {
		t.Fatalf("profits: gross=%v full=%v", body["grossProfit"], body["fullCostProfit"])
	}
	if body["internalEliminated"] != "50" {
		t.Fatalf("internalEliminated: %v", body["internalEliminated"])
	}

	// drill: Σ row l3 == factory total (含非请求项回到工厂总额), 未归属明示.
	w = doReq(t, env, "GET", "/api/v2/profits/drill?dimension=bucket&period=2026-01", m4FinanceSubj, "", nil)
	drill := decodeAny(t, w)
	totals := drill["totals"].(map[string]any)
	if totals["l3Cost"] != "640" {
		t.Fatalf("drill totals l3: %v", totals)
	}
	sawUnallocated := false
	rowSum := 0.0
	for _, r := range drill["rows"].([]any) {
		row := r.(map[string]any)
		if row["dimensionValue"] == "abnormal" && row["unallocated"] == true {
			sawUnallocated = true
		}
		v, err := strconv.ParseFloat(row["l3Cost"].(string), 64)
		if err != nil {
			t.Fatalf("row l3Cost not numeric: %v", row)
		}
		rowSum += v
	}
	if rowSum != 640 {
		t.Fatalf("drill rows sum != total: %v", rowSum)
	}
	if !sawUnallocated {
		t.Fatalf("abnormal must be marked unallocated")
	}
	// cache deviation surfaced but NOT booked into l3.
	if len(drill["cacheDeviations"].([]any)) != 1 {
		t.Fatalf("want 1 cache deviation row")
	}
	if totals["l3Cost"] != "640" {
		t.Fatalf("cache deviation must not be booked: l3=%v", totals["l3Cost"])
	}
}

func TestR6CostZeroRevenueEmptyMargin(t *testing.T) {
	env := newM4Env(t)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.CostEntries = append(m.CostEntries, domain.CostEntry{Metadata: domain.Metadata{ID: "e1"}, Stage: "L1", Bucket: "production", Amount: "300"})
	})
	w := doReq(t, env, "GET", "/api/v2/profits", m4FinanceSubj, "", nil)
	body := decodeAny(t, w)
	if body["revenue"] != "0" || body["grossProfit"] != "-300" || body["fullCostProfit"] != "-300" {
		t.Fatalf("zero revenue profits: %v", body)
	}
	if gm, ok := body["grossMargin"]; ok && gm != "" {
		t.Fatalf("grossMargin must be empty on zero revenue, got %v", gm)
	}
	if fm, ok := body["fullCostMargin"]; ok && fm != "" {
		t.Fatalf("fullCostMargin must be empty on zero revenue, got %v", fm)
	}
}

// ---- TestConservation: 收支/收入/成本/分摊守恒 + 关账后差额入调整期 ----

func TestConservationCloseResidualToAdjustmentPeriod(t *testing.T) {
	env := newM4Env(t)
	seedM4(t, env.st, func(m *domain.M4State) {
		m.CostPeriods = append(m.CostPeriods, domain.CostPeriod{Metadata: domain.Metadata{ID: "cp1", Revision: 1}, Period: "2026-01", Status: "imported"})
		// 未分摊的生产费用：关账后差额应入调整期（残差写末期调整单，引用原行）.
		m.CostEntries = append(m.CostEntries, domain.CostEntry{Metadata: domain.Metadata{ID: "ce1"}, Stage: "L1", Bucket: "production", Amount: "100", Status: "imported"})
	})
	w := doReq(t, env, "POST", "/api/v2/cost-periods/cp1/close", m4FinanceSubj, "ik-c", map[string]any{"reason": "close"})
	if w.Code != http.StatusOK {
		t.Fatalf("close %d %s", w.Code, w.Body.String())
	}
	body := decodeAny(t, w)
	if adj, ok := body["finalPeriodAdjustmentId"].(string); !ok || adj == "" {
		t.Fatalf("residual must flow to the adjustment period: %v", body)
	}
	ms := readM4State(t, env.st)
	if len(ms.FinalPeriodAdjustments) != 1 {
		t.Fatalf("want 1 final period adjustment, got %d", len(ms.FinalPeriodAdjustments))
	}
	fpa := ms.FinalPeriodAdjustments[0]
	if fpa.Amount != "100" || fpa.RefLineID != "cp1" {
		t.Fatalf("final period adjustment must reference the closed period: %+v", fpa)
	}
	// 零产量 → unitCost 空.
	if ms.CostPeriods[0].UnitCost != "" {
		t.Fatalf("zero-output unitCost must be empty, got %q", ms.CostPeriods[0].UnitCost)
	}
	// 重关幂等：再次关账不新增末期调整单（refLineID 仍唯一引用原行）.
	doReq(t, env, "POST", "/api/v2/cost-periods/cp1/close", m4FinanceSubj, "ik-c2", map[string]any{"reason": "重关"})
	if len(readM4State(t, env.st).FinalPeriodAdjustments) != 1 {
		t.Fatalf("re-close must not duplicate the final adjustment")
	}
}

// ---- 横切: admin 无隐式财务权 / 动作分授 / 幂等重放 / 敏感守卫 ----

func TestM4CrossCuttingAuthzIsolationAndReplay(t *testing.T) {
	env := newM4Env(t)
	bp := seedT14Fixtures(t, env.st)

	// finance closes OK.
	if w := doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik-x-1", map[string]any{"billPeriodId": bp, "reason": "月结"}); w.Code != http.StatusOK {
		t.Fatalf("finance close want 200, got %d", w.Code)
	}
	// admin (no implicit financial power) → 403.
	if w := doReq(t, env, "POST", "/api/v2/bills/close", m4AdminSubj, "ik-x-2", map[string]any{"billPeriodId": bp, "reason": "月结"}); w.Code != http.StatusForbidden {
		t.Fatalf("admin close want 403 (无隐式财务权), got %d", w.Code)
	}
	// stranger → 403.
	if w := doReq(t, env, "POST", "/api/v2/bills/close", m4StrangerSubj, "ik-x-3", map[string]any{"billPeriodId": bp, "reason": "月结"}); w.Code != http.StatusForbidden {
		t.Fatalf("stranger close want 403, got %d", w.Code)
	}
	// tenant_finance 无 bill.close → 403，但 bill.read → 200.
	if w := doReq(t, env, "POST", "/api/v2/bills/close", m4TenantFinanceSubj, "ik-x-4", map[string]any{"billPeriodId": bp, "reason": "月结"}); w.Code != http.StatusForbidden {
		t.Fatalf("tenant_finance close want 403, got %d", w.Code)
	}
	if w := doReq(t, env, "GET", "/api/v2/bills", m4TenantFinanceSubj, "", nil); w.Code != http.StatusOK {
		t.Fatalf("tenant_finance bill.read want 200, got %d", w.Code)
	}
	// ops 无 cost.read bill write 之外，但 cost.import 授权；admin 无 cost.import.
	if w := doReq(t, env, "POST", "/api/v2/costs/import", m4AdminSubj, "ik-x-5",
		map[string]any{"sourceKind": "lease", "sourceId": "DOC-X", "amount": "1", "reason": "x"}); w.Code != http.StatusForbidden {
		t.Fatalf("admin cost.import want 403, got %d", w.Code)
	}

	// 幂等重放：同 Idempotency-Key 重放 close 返回原结果（不新增账单行）.
	r1 := doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik-replay", map[string]any{"billPeriodId": bp, "reason": "月结"})
	r2 := doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "ik-replay", map[string]any{"billPeriodId": bp, "reason": "月结"})
	if r1.Code != http.StatusOK || r2.Code != http.StatusOK {
		t.Fatalf("replay close status %d/%d", r1.Code, r2.Code)
	}
	bills := readM4State(t, env.st).Bills
	if len(bills) != 1 {
		t.Fatalf("idempotent replay must not create a second bill: %d", len(bills))
	}

	// 敏感字段守卫：写响应/账单不含裸 key/token/input/output 字段名；账单明细可读.
	w := doReq(t, env, "GET", "/api/v2/bills", m4FinanceSubj, "", nil)
	b := w.Body.String()
	for _, banned := range []string{`"input"`, `"output"`, `"key"`, `"token"`, `"prompt"`, `"content"`} {
		if strings.Contains(b, banned) {
			t.Fatalf("bill list must not leak bare reserved field %s: %s", banned, b)
		}
	}

	// 写请求必带 Idempotency-Key：缺 key → 422.
	w = doReq(t, env, "POST", "/api/v2/bills/close", m4FinanceSubj, "", map[string]any{"billPeriodId": bp, "reason": "月结"})
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("missing Idempotency-Key want 422, got %d", w.Code)
	}
}
