//go:build m5

package m5

// M5-T16 closure acceptance (D1/D2/D3): independent black-box assertions on the
// real main implementation wired exactly like cmd/server/main.go:
//
//   - D1: P/D/transport stage pools, mixed-line QA factorA/B/C weights and
//     engine actualConsumed precedence, fee conservation across pools,
//     failureLoss retained after close, failed Attempt.Cost retained.
//   - D2: acceptance-time Request snapshot (sales/line/resource/machine/topology)
//     frozen across sales reassignment + line rename + machine change; historical
//     CostPoolAllocation + /api/v2/profits/drill attribution does not drift;
//     legacy data missing snapshots lands in unallocated/unknown, never backfilled.
//   - Zero-output period: unitCost stays empty while cost attribution is retained.
//   - D3 (ProfitView/ProfitLine not persisted, DemandSupply placeholder) remains
//     a documented remaining gap — not asserted as supported.

import (
	"encoding/json"
	"math/big"
	"net/http"
	"strings"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

// seedM5T16Fixtures extends the standard M5 fixtures with the M1 line / P-D
// resource groups / delivery allocation / instance needed for acceptance
// snapshots, and sets the contract sales owner to sales-old.
func seedM5T16Fixtures(t *testing.T, e *m5env) {
	t.Helper()
	seedM5Fixtures(t, e.st, m5RawKey)
	meta := func(id string) domain.Metadata {
		return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: m5Now, UpdatedAt: m5Now, ActorID: "qa"}
	}
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			if s.M2.Contracts[i].ID == "c-1" {
				s.M2.Contracts[i].SalesID = "sales-old"
			}
		}
		s.M1.Lines = append(s.M1.Lines, domain.Line{
			Metadata: meta("line-a"), Name: "old-line", ModelID: "model-16", RecipeVersionID: "rv-16",
			Topology: "split", Status: "serving",
		})
		s.M1.RecipeVersions = append(s.M1.RecipeVersions, domain.RecipeVersion{
			Metadata: meta("rv-16"), Topology: "split", Status: "certified",
			GroupSpecs: []domain.GroupSpec{{Role: "p", Machine: "m-p"}, {Role: "d", Machine: "m-d"}},
		})
		s.M1.ResourceGroups = append(s.M1.ResourceGroups,
			domain.ResourceGroup{Metadata: meta("rg-p"), LineID: "line-a", Role: "p", Machine: "m-p"},
			domain.ResourceGroup{Metadata: meta("rg-d"), LineID: "line-a", Role: "d", Machine: "m-d"},
		)
		s.M1.Deliveries = append(s.M1.Deliveries, domain.Delivery{Metadata: meta("DEL-1"), Machine: "m-p", Status: "active"})
		s.M1.Allocations = append(s.M1.Allocations, domain.Allocation{
			Metadata: meta("al-1"), DeliveryID: "DEL-1", ResourceGroupID: "rg-p", Machine: "m-p",
		})
		s.M1.Instances = append(s.M1.Instances, domain.Instance{
			Metadata: meta("inst-1"), ResourceGroupID: "rg-p", LineID: "line-a",
			ExternalID: "ext-1", Status: "running", Health: "healthy",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func m5CostPeriod(t *testing.T, e *m5env, id, period, status string) {
	t.Helper()
	if err := e.st.Mutate(func(s *store.State) error {
		s.M4.CostPeriods = append(s.M4.CostPeriods, domain.CostPeriod{
			Metadata: m5Meta(id), Period: period, Status: status,
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func m5AllocationRule(t *testing.T, e *m5env, id, version, a, b, c string) {
	t.Helper()
	if err := e.st.Mutate(func(s *store.State) error {
		s.M4.AllocationRules = append(s.M4.AllocationRules, domain.AllocationRuleVersion{
			Metadata: m5Meta(id), Version: version, CostBasis: "actual",
			FactorA: a, FactorB: b, FactorC: c, Status: "active",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func m5T16Embed(t *testing.T, e *m5env, idem string) {
	t.Helper()
	rec := doRaw(t, e.h, http.MethodPost, "/v1/embeddings", m5RawKey, idem, map[string]any{
		"model": "sku-m3", "input": "t16 attribution snapshot",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("/v1/embeddings %s: %d %s", idem, rec.Code, rec.Body.String())
	}
}

func m5FindRequest(st domain.M3State, id string) (domain.Request, bool) {
	for _, r := range st.Requests {
		if r.RequestID == id {
			return r, true
		}
	}
	return domain.Request{}, false
}

func m5FindAttempt(st domain.M3State, id string) (domain.Attempt, bool) {
	for _, a := range st.Attempts {
		if a.RequestID == id {
			return a, true
		}
	}
	return domain.Attempt{}, false
}

func m5ImportCost(t *testing.T, e *m5env, idem string, body map[string]any) map[string]any {
	t.Helper()
	body["reason"] = "t16 test"
	rec := doAPI(t, e, http.MethodPost, "/api/v2/costs/import", m5FinanceSubj, idem, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("costs/import %s: %d %s", idem, rec.Code, rec.Body.String())
	}
	return decodeMap(t, rec)
}

func m5Allocate(t *testing.T, e *m5env, idem string, body map[string]any) map[string]any {
	t.Helper()
	body["reason"] = "t16 test"
	rec := doAPI(t, e, http.MethodPost, "/api/v2/costs/allocate", m5FinanceSubj, idem, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("costs/allocate %s: %d %s", idem, rec.Code, rec.Body.String())
	}
	return decodeMap(t, rec)
}

func m5ShareSum(body map[string]any, requestID string) string {
	total := "0"
	shares, _ := body["shares"].([]any)
	for _, raw := range shares {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if requestID == "" || m["requestId"] == requestID {
			amt, _ := m["shareAmount"].(string)
			total = m5AddDec(total, amt)
		}
	}
	return total
}

func m5AddDec(a, b string) string {
	// small helper: reuse big.Rat via decEq's parser is unnecessary; use
	// float-free concatenation through big.Rat comparison path below.
	return m5DecAdd(a, b)
}

func m5DecAdd(a, b string) string {
	ra, ok1 := new(big.Rat).SetString(strings.TrimSpace(a))
	rb, ok2 := new(big.Rat).SetString(strings.TrimSpace(b))
	if !ok1 || !ok2 {
		return a
	}
	ra.Add(ra, rb)
	const prec = 40
	out := ra.FloatString(prec)
	out = strings.TrimRight(strings.TrimRight(out, "0"), ".")
	if out == "" || out == "-" {
		return "0"
	}
	return out
}

type drillRow struct {
	DimensionValue string `json:"dimensionValue"`
	Revenue        string `json:"revenue"`
	L1Cost         string `json:"l1Cost"`
	L2Cost         string `json:"l2Cost"`
	L3Cost         string `json:"l3Cost"`
	Unallocated    bool   `json:"unallocated"`
}

func m5Drill(t *testing.T, e *m5env, dim, period string) (map[string]drillRow, map[string]any) {
	t.Helper()
	rec := doAPI(t, e, http.MethodGet, "/api/v2/profits/drill?dimension="+dim+"&period="+period, m5FinanceSubj, "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("profits/drill %s: %d %s", dim, rec.Code, rec.Body.String())
	}
	var out struct {
		Totals map[string]any    `json:"totals"`
		Rows   []json.RawMessage `json:"rows"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode drill %s: %v", dim, err)
	}
	rows := map[string]drillRow{}
	for _, raw := range out.Rows {
		var r drillRow
		if err := json.Unmarshal(raw, &r); err != nil {
			t.Fatalf("decode drill row: %v", err)
		}
		rows[r.DimensionValue] = r
	}
	return rows, out.Totals
}

func assertSnapshot(t *testing.T, label string, req domain.Request, sales, lineName, machine string) {
	t.Helper()
	if req.SalesID != sales || req.CustomerID != "cust-1" || req.ContractID != "c-1" || req.Channel != "open" {
		t.Fatalf("%s sales/contract snapshot: %+v", label, req)
	}
	if req.LineID != "line-a" || req.LineName != lineName || req.Topology != "split" {
		t.Fatalf("%s line snapshot: %+v", label, req)
	}
	if req.ResourceGroupID != "rg-p" || req.ResourceGroupRole != "p" || req.ResourceBatchID != "DEL-1" {
		t.Fatalf("%s resource snapshot: %+v", label, req)
	}
	if req.MachineModel != machine || req.PolicyVersion == "" || req.GroupID == "" {
		t.Fatalf("%s machine/policy snapshot: %+v", label, req)
	}
}

// TestM5T16SplitLinePoolsConservationAndFailureRetention covers D1 split-line
// P/D/transport independent pools, fee conservation, failureLoss retention and
// zero-output-safe close on the real M5 main implementation.
func TestM5T16SplitLinePoolsConservationAndFailureRetention(t *testing.T) {
	e := newM5Env(t)
	seedM5T16Fixtures(t, e)
	m5CostPeriod(t, e, "cp-split", "2026-01", "estimated")
	m5AllocationRule(t, e, "ar-split", "v1", "1", "1", "1")

	// Two real /v1 requests on the split line → acceptance snapshots + attempts.
	m5T16Embed(t, e, "t16-split-old")
	m5T16Embed(t, e, "t16-split-new")

	st := readM3(t, e.st)
	for _, id := range []string{"t16-split-old", "t16-split-new"} {
		req, ok := m5FindRequest(st, id)
		if !ok {
			t.Fatalf("missing Request %s", id)
		}
		assertSnapshot(t, id, req, "sales-old", "old-line", "m-p")
		att, ok := m5FindAttempt(st, id)
		if !ok {
			t.Fatalf("missing Attempt %s", id)
		}
		if att.InstanceID != "inst-1" || att.LineID == "" || att.GroupID == "" || att.Outcome != "success" {
			t.Fatalf("attempt %s attribution: %+v", id, att)
		}
	}

	// Import P/D/transport production fees + failureLoss bucket.
	for _, tc := range []struct {
		idem, src, amount, role, bucket string
	}{
		{"t16-imp-p", "DOC-P", "300", "p", "production"},
		{"t16-imp-d", "DOC-D", "150", "d", "production"},
		{"t16-imp-t", "DOC-T", "60", "transport", "production"},
		{"t16-imp-f", "DOC-F", "120", "p", "failureLoss"},
	} {
		body := m5ImportCost(t, e, tc.idem, map[string]any{
			"sourceKind": "lease", "sourceId": tc.src, "amount": tc.amount,
			"stage": "L1", "bucket": tc.bucket, "stageRole": tc.role,
			"lineId": "line-a", "machineModel": "m-" + tc.role, "topology": "split",
		})
		if body["status"] != "imported" {
			t.Fatalf("import %s status=%v", tc.src, body["status"])
		}
	}

	body := m5Allocate(t, e, "t16-alloc-split", map[string]any{
		"costPeriodId": "cp-split", "allocationRuleVersion": "v1",
		"weights": []map[string]any{
			{"requestId": "t16-split-old", "missTokens": 2, "outputTokens": 3},
			{"requestId": "t16-split-new", "missTokens": 1},
		},
	})
	if body["status"] != "allocated" {
		t.Fatalf("allocate status=%v body=%v", body["status"], body)
	}
	assertDec(t, "poolAmount", body["poolAmount"].(string), "510")
	assertDec(t, "sigmaW", body["sigmaW"].(string), "6")
	pools, _ := body["pools"].([]any)
	if len(pools) != 3 {
		t.Fatalf("want 3 P/D/transport pools, got %d: %v", len(pools), pools)
	}
	wantPool := map[string]string{"p": "300", "d": "150", "transport": "60"}
	for _, raw := range pools {
		p := raw.(map[string]any)
		role, _ := p["stageRole"].(string)
		want, ok := wantPool[role]
		if !ok {
			t.Fatalf("unexpected pool stageRole %q: %v", role, p)
		}
		assertDec(t, "pool "+role+" amount", p["amount"].(string), want)
		delete(wantPool, role)
	}
	if len(wantPool) != 0 {
		t.Fatalf("missing pools: %v", wantPool)
	}
	shares, _ := body["shares"].([]any)
	if len(shares) != 6 {
		t.Fatalf("want 3 pools × 2 requests = 6 shares, got %d", len(shares))
	}
	assertDec(t, "shares old", m5ShareSum(body, "t16-split-old"), "425")
	assertDec(t, "shares new", m5ShareSum(body, "t16-split-new"), "85")
	assertDec(t, "shares total", m5ShareSum(body, ""), "510")
	cons := body["conservation"].(map[string]any)
	if cons["balanced"] != true {
		t.Fatalf("conservation not balanced: %v", cons)
	}
	assertDec(t, "residual", cons["residual"].(string), "0")
	assertDec(t, "allocated", cons["allocated"].(string), "510")
	assertDec(t, "otherBuckets", cons["otherBuckets"].(string), "120")
	assertDec(t, "total", cons["total"].(string), "630")

	m4 := readM4(t, e.st)
	if len(m4.CostPoolAllocations) != 6 {
		t.Fatalf("CostPoolAllocations = %d, want 6", len(m4.CostPoolAllocations))
	}
	poolIDs := map[string]bool{}
	for _, a := range m4.CostPoolAllocations {
		poolIDs[a.PoolID] = true
		if a.SalesID != "sales-old" || a.LineID != "line-a" || a.LineName != "old-line" ||
			a.MachineModel != "m-p" || a.Topology != "split" || a.Channel != "open" || a.ContractID != "c-1" {
			t.Fatalf("allocation snapshot drift: %+v", a)
		}
		switch a.StageRole {
		case "p", "d", "transport":
		default:
			t.Fatalf("unexpected allocation stageRole %q: %+v", a.StageRole, a)
		}
	}
	if len(poolIDs) != 3 {
		t.Fatalf("distinct pool ids = %d, want 3: %v", len(poolIDs), poolIDs)
	}
	prodAllocated, failureKept := 0, false
	for _, ce := range m4.CostEntries {
		switch ce.Bucket {
		case "production":
			if ce.Status != "allocated" {
				t.Fatalf("production entry not allocated: %+v", ce)
			}
			prodAllocated++
		case "failureLoss":
			if ce.Amount == "120" && ce.Status == "imported" {
				failureKept = true
			}
		}
	}
	if prodAllocated != 3 || !failureKept {
		t.Fatalf("entries: production allocated=%d failureLoss kept=%v", prodAllocated, failureKept)
	}

	// Reassign sales + rename line after allocation: stored snapshots stay frozen.
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			s.M2.Contracts[i].SalesID = "sales-after"
		}
		for i := range s.M1.Lines {
			s.M1.Lines[i].Name = "after-line"
		}
		for i := range s.M1.ResourceGroups {
			if s.M1.ResourceGroups[i].ID == "rg-p" {
				s.M1.ResourceGroups[i].Machine = "m-after"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, a := range readM4(t, e.st).CostPoolAllocations {
		if a.SalesID != "sales-old" || a.LineName != "old-line" || a.MachineModel != "m-p" {
			t.Fatalf("historical allocation drifted after reassignment/rename: %+v", a)
		}
	}

	// Close: production 510 / output tokens 3 = 170; failureLoss 120 retained.
	rec := doAPI(t, e, http.MethodPost, "/api/v2/cost-periods/cp-split/close", m5FinanceSubj, "t16-close-split", map[string]any{"reason": "close"})
	if rec.Code != http.StatusOK {
		t.Fatalf("period close: %d %s", rec.Code, rec.Body.String())
	}
	closeBody := decodeMap(t, rec)
	if closeBody["status"] != "closed" {
		t.Fatalf("period close status=%v", closeBody["status"])
	}
	assertDec(t, "unitCost", closeBody["unitCost"].(string), "170")
	afterClose := readM4(t, e.st)
	kept := false
	for _, ce := range afterClose.CostEntries {
		if ce.Bucket == "failureLoss" && ce.Amount == "120" {
			kept = true
		}
	}
	if !kept {
		t.Fatal("failureLoss must be retained after close")
	}
	if len(afterClose.FinalPeriodAdjustments) != 0 {
		t.Fatalf("balanced period close must not emit final adjustments: %d", len(afterClose.FinalPeriodAdjustments))
	}
}

// TestM5T16MixedLineWeightsAndEngineActual verifies mixed-line allocation:
// QA-calibrated w = U×factorA + H×factorB + O×factorC by default, engine
// actualConsumed takes precedence when provided.
func TestM5T16MixedLineWeightsAndEngineActual(t *testing.T) {
	t.Run("qa_calibrated_factors", func(t *testing.T) {
		e := newM5Env(t)
		seedM5T16Fixtures(t, e)
		m5CostPeriod(t, e, "cp-qa", "2026-01", "estimated")
		m5AllocationRule(t, e, "ar-qa", "v-qa", "2", "4", "8")
		m5T16Embed(t, e, "t16-mix-a")
		m5T16Embed(t, e, "t16-mix-b")
		m5ImportCost(t, e, "t16-imp-mix", map[string]any{
			"sourceKind": "lease", "sourceId": "DOC-M", "amount": "300",
			"stage": "L1", "bucket": "production", "stageRole": "mixed",
			"topology": "mixed", "lineId": "line-a", "machineModel": "m-full",
		})
		body := m5Allocate(t, e, "t16-alloc-qa", map[string]any{
			"costPeriodId": "cp-qa", "allocationRuleVersion": "v-qa",
			"weights": []map[string]any{
				{"requestId": "t16-mix-a", "missTokens": 1, "hitTokens": 1},
				{"requestId": "t16-mix-b", "hitTokens": 1},
			},
		})
		if body["status"] != "allocated" {
			t.Fatalf("allocate status=%v body=%v", body["status"], body)
		}
		assertDec(t, "poolAmount", body["poolAmount"].(string), "300")
		assertDec(t, "sigmaW", body["sigmaW"].(string), "10")
		assertDec(t, "share a", m5ShareSum(body, "t16-mix-a"), "180")
		assertDec(t, "share b", m5ShareSum(body, "t16-mix-b"), "120")
		pools := body["pools"].([]any)
		if len(pools) != 1 || pools[0].(map[string]any)["stageRole"] != "mixed" {
			t.Fatalf("mixed pools: %v", pools)
		}
		cons := body["conservation"].(map[string]any)
		if cons["balanced"] != true {
			t.Fatalf("conservation: %v", cons)
		}
		assertDec(t, "residual", cons["residual"].(string), "0")
		m4 := readM4(t, e.st)
		byReq := map[string]domain.RequestCostWeight{}
		for _, w := range m4.RequestCostWeights {
			byReq[w.RequestID] = w
		}
		wa, wb := byReq["t16-mix-a"], byReq["t16-mix-b"]
		if wa.WeightSource != "qaCalibrated" || wb.WeightSource != "qaCalibrated" {
			t.Fatalf("weight source: a=%+v b=%+v", wa, wb)
		}
		assertDec(t, "weight a", wa.Weight, "6") // 1*2 + 1*4
		assertDec(t, "weight b", wb.Weight, "4")
	})

	t.Run("engine_actual_precedence", func(t *testing.T) {
		e := newM5Env(t)
		seedM5T16Fixtures(t, e)
		m5CostPeriod(t, e, "cp-act", "2026-01", "estimated")
		m5AllocationRule(t, e, "ar-act", "v-act", "100", "100", "100")
		m5T16Embed(t, e, "t16-act-a")
		m5T16Embed(t, e, "t16-act-b")
		m5ImportCost(t, e, "t16-imp-act", map[string]any{
			"sourceKind": "lease", "sourceId": "DOC-M2", "amount": "300",
			"stage": "L1", "bucket": "production", "stageRole": "mixed", "topology": "mixed",
		})
		body := m5Allocate(t, e, "t16-alloc-act", map[string]any{
			"costPeriodId": "cp-act", "allocationRuleVersion": "v-act",
			"weights": []map[string]any{
				{"requestId": "t16-act-a", "missTokens": 1, "actualConsumed": "3"},
				{"requestId": "t16-act-b", "missTokens": 1, "actualConsumed": "1"},
			},
		})
		if body["status"] != "allocated" {
			t.Fatalf("allocate status=%v body=%v", body["status"], body)
		}
		assertDec(t, "share a", m5ShareSum(body, "t16-act-a"), "225")
		assertDec(t, "share b", m5ShareSum(body, "t16-act-b"), "75")
		cons := body["conservation"].(map[string]any)
		if cons["balanced"] != true {
			t.Fatalf("conservation: %v", cons)
		}
		byReq := map[string]domain.RequestCostWeight{}
		for _, w := range readM4(t, e.st).RequestCostWeights {
			byReq[w.RequestID] = w
		}
		wa, wb := byReq["t16-act-a"], byReq["t16-act-b"]
		if wa.WeightSource != "engineActual" || wb.WeightSource != "engineActual" ||
			wa.ActualConsumed != "3" || wb.ActualConsumed != "1" {
			t.Fatalf("engine actual provenance: a=%+v b=%+v", wa, wb)
		}
		assertDec(t, "weight a", wa.Weight, "3")
		assertDec(t, "weight b", wb.Weight, "1")
	})

	t.Run("negative_actual_consumed_rejected", func(t *testing.T) {
		e := newM5Env(t)
		seedM5T16Fixtures(t, e)
		m5CostPeriod(t, e, "cp-bad", "2026-01", "estimated")
		m5AllocationRule(t, e, "ar-bad", "v1", "1", "1", "1")
		rec := doAPI(t, e, http.MethodPost, "/api/v2/costs/allocate", m5FinanceSubj, "t16-alloc-bad", map[string]any{
			"costPeriodId": "cp-bad", "allocationRuleVersion": "v1",
			"weights": []map[string]any{{"requestId": "r-bad", "actualConsumed": "-1"}},
			"reason":  "t16 bad",
		})
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("negative actualConsumed: %d %s, want 422", rec.Code, rec.Body.String())
		}
	})
}

// TestM5T16SnapshotFrozenAndHistoricalAttribution covers D2 end-to-end:
// acceptance snapshots on real /v1 Requests stay frozen across sales
// reassignment / line rename / machine change; allocations and profit drill
// dimensions keep historical attribution and reconstitute the factory total.
func TestM5T16SnapshotFrozenAndHistoricalAttribution(t *testing.T) {
	e := newM5Env(t)
	seedM5T16Fixtures(t, e)
	m5CostPeriod(t, e, "cp-hist", "2026-01", "estimated")
	m5AllocationRule(t, e, "ar-hist", "v1", "1", "1", "1")
	if err := e.st.Mutate(func(s *store.State) error {
		s.M4.BillPeriods = append(s.M4.BillPeriods, domain.BillPeriod{
			Metadata: m5Meta("bp-hist"), Period: "2026-01", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "closed",
		})
		s.M4.Bills = append(s.M4.Bills, domain.SettlementBill{
			Metadata: m5Meta("sb-hist"), BillPeriodID: "bp-hist", ContractID: "c-1",
			TotalReceivable: "900", Status: "closed",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	m5T16Embed(t, e, "t16-hist-old")
	oldBefore, _ := m5FindRequest(readM3(t, e.st), "t16-hist-old")
	assertSnapshot(t, "t16-hist-old", oldBefore, "sales-old", "old-line", "m-p")

	// Reassign sales owner + rename line + change machine before the new request.
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			s.M2.Contracts[i].SalesID = "sales-new"
		}
		for i := range s.M1.Lines {
			s.M1.Lines[i].Name = "new-line"
		}
		for i := range s.M1.ResourceGroups {
			if s.M1.ResourceGroups[i].ID == "rg-p" {
				s.M1.ResourceGroups[i].Machine = "m-p-new"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	m5T16Embed(t, e, "t16-hist-new")
	st := readM3(t, e.st)
	oldAfter, _ := m5FindRequest(st, "t16-hist-old")
	assertSnapshot(t, "t16-hist-old after change", oldAfter, "sales-old", "old-line", "m-p")
	newReq, _ := m5FindRequest(st, "t16-hist-new")
	assertSnapshot(t, "t16-hist-new", newReq, "sales-new", "new-line", "m-p-new")

	m5ImportCost(t, e, "t16-imp-hist", map[string]any{
		"sourceKind": "lease", "sourceId": "DOC-HIST", "amount": "300",
		"stage": "L1", "bucket": "production", "stageRole": "mixed",
		"lineId": "line-a", "machineModel": "m-p", "topology": "split",
	})
	body := m5Allocate(t, e, "t16-alloc-hist", map[string]any{
		"costPeriodId": "cp-hist", "allocationRuleVersion": "v1",
		"weights": []map[string]any{
			{"requestId": "t16-hist-old", "missTokens": 2},
			{"requestId": "t16-hist-new", "missTokens": 1},
		},
	})
	if body["status"] != "allocated" {
		t.Fatalf("allocate status=%v body=%v", body["status"], body)
	}
	assertDec(t, "share old", m5ShareSum(body, "t16-hist-old"), "200")
	assertDec(t, "share new", m5ShareSum(body, "t16-hist-new"), "100")

	// Mutate config again after allocation: allocations must remain frozen.
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			s.M2.Contracts[i].SalesID = "sales-final"
		}
		for i := range s.M1.Lines {
			s.M1.Lines[i].Name = "final-line"
		}
		for i := range s.M1.ResourceGroups {
			if s.M1.ResourceGroups[i].ID == "rg-p" {
				s.M1.ResourceGroups[i].Machine = "m-p-final"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	byReq := map[string]domain.CostPoolAllocation{}
	for _, a := range readM4(t, e.st).CostPoolAllocations {
		byReq[a.RequestID] = a
	}
	if a := byReq["t16-hist-old"]; a.SalesID != "sales-old" || a.LineName != "old-line" || a.MachineModel != "m-p" || a.StageRole != "mixed" {
		t.Fatalf("old allocation snapshot drifted: %+v", a)
	}
	if a := byReq["t16-hist-new"]; a.SalesID != "sales-new" || a.LineName != "new-line" || a.MachineModel != "m-p-new" || a.StageRole != "mixed" {
		t.Fatalf("new allocation snapshot drifted: %+v", a)
	}

	// Drill dimensions: historical attribution unchanged, no current config leak,
	// every dimension reconstitutes the factory L3 total 300.
	checks := []struct {
		dim  string
		want map[string]string
	}{
		{"sales", map[string]string{"sales-old": "200", "sales-new": "100"}},
		{"line", map[string]string{"old-line": "200", "new-line": "100"}},
		{"machine", map[string]string{"m-p": "200", "m-p-new": "100"}},
		{"topology", map[string]string{"split": "300"}},
		{"stageRole", map[string]string{"mixed": "300"}},
	}
	for _, tc := range checks {
		rows, totals := m5Drill(t, e, tc.dim, "2026-01")
		sum := "0"
		for _, row := range rows {
			sum = m5DecAdd(sum, row.L3Cost)
		}
		assertDec(t, "drill "+tc.dim+" sum", sum, "300")
		assertDec(t, "drill "+tc.dim+" totals.l3Cost", totals["l3Cost"].(string), "300")
		assertDec(t, "drill "+tc.dim+" totals.revenue", totals["revenue"].(string), "900")
		for val, want := range tc.want {
			row, ok := rows[val]
			if !ok {
				t.Fatalf("drill %s missing row %q: %v", tc.dim, val, rows)
			}
			assertDec(t, "drill "+tc.dim+"/"+val, row.L3Cost, want)
			if row.Unallocated {
				t.Fatalf("drill %s/%s unexpectedly unallocated", tc.dim, val)
			}
		}
		for _, leaked := range []string{"sales-final", "final-line", "m-p-final"} {
			if _, ok := rows[leaked]; ok {
				t.Fatalf("drill %s leaked current config row %q", tc.dim, leaked)
			}
		}
	}
	rows, _ := m5Drill(t, e, "sales", "2026-01")
	assertDec(t, "sales-old revenue", rows["sales-old"].Revenue, "600")
	assertDec(t, "sales-new revenue", rows["sales-new"].Revenue, "300")
}

// TestM5T16OldDataUnknownAndZeroVolumeUnitCost verifies:
//   - old Requests/CostEntries without snapshot fields allocate to empty/unknown
//     and land in "unallocated" drill rows, never backfilled from current config;
//   - new cost import captures the M1 line/resource snapshot and stays frozen;
//   - a zero-output cost period closes with empty unitCost while costs keep
//     their attribution (idle retained, production attributed).
func TestM5T16OldDataUnknownAndZeroVolumeUnitCost(t *testing.T) {
	e := newM5Env(t)
	seedM5T16Fixtures(t, e)
	// Current config differs from legacy data — must not be used to backfill.
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			s.M2.Contracts[i].SalesID = "sales-current"
		}
		for i := range s.M1.Lines {
			s.M1.Lines[i].Name = "current-line"
		}
		for i := range s.M1.ResourceGroups {
			if s.M1.ResourceGroups[i].ID == "rg-p" {
				s.M1.ResourceGroups[i].Machine = "m-p-current"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	m5CostPeriod(t, e, "cp-old", "2026-01", "estimated")
	m5AllocationRule(t, e, "ar-old", "v-old", "1", "1", "1")

	// Legacy request (no snapshot fields) + legacy production entry (no snapshot).
	if err := e.st.Mutate(func(s *store.State) error {
		s.M3.Requests = append(s.M3.Requests, domain.Request{
			Metadata: m5Meta("rq-legacy-old"), RequestID: "t16-legacy-old",
		})
		s.M4.CostEntries = append(s.M4.CostEntries, domain.CostEntry{
			Metadata: m5Meta("ce-legacy"), SourceID: "OLD-DOC", Stage: "L1",
			Bucket: "production", Amount: "300", Status: "imported",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	body := m5Allocate(t, e, "t16-alloc-old", map[string]any{
		"costPeriodId": "cp-old", "allocationRuleVersion": "v-old",
		"weights": []map[string]any{{"requestId": "t16-legacy-old", "missTokens": 1}},
	})
	if body["status"] != "allocated" {
		t.Fatalf("allocate legacy: %v", body)
	}
	cons := body["conservation"].(map[string]any)
	if cons["balanced"] != true {
		t.Fatalf("legacy conservation: %v", cons)
	}
	assertDec(t, "residual", cons["residual"].(string), "0")
	m4 := readM4(t, e.st)
	if len(m4.CostPoolAllocations) != 1 {
		t.Fatalf("allocations = %d, want 1", len(m4.CostPoolAllocations))
	}
	a := m4.CostPoolAllocations[0]
	if a.SalesID != "" || a.CustomerID != "" || a.Channel != "" || a.LineID != "" ||
		a.LineName != "" || a.MachineModel != "" || a.Topology != "" || a.StageRole != "" || a.ContractID != "" {
		t.Fatalf("legacy request snapshot must stay empty (no backfill): %+v", a)
	}
	for _, ce := range m4.CostEntries {
		if ce.SourceID == "OLD-DOC" && (ce.StageRole != "" || ce.LineID != "" || ce.MachineModel != "" || ce.Topology != "") {
			t.Fatalf("legacy cost entry must stay unknown: %+v", ce)
		}
	}
	for _, dim := range []string{"sales", "line", "machine", "topology", "stageRole"} {
		rows, totals := m5Drill(t, e, dim, "2026-01")
		row, ok := rows["unallocated"]
		if !ok || !row.Unallocated {
			t.Fatalf("legacy data must drill to unallocated row for %s: %v", dim, rows)
		}
		assertDec(t, "legacy unallocated "+dim, row.L3Cost, "300")
		assertDec(t, "legacy totals "+dim, totals["l3Cost"].(string), "300")
		for _, cur := range []string{"sales-current", "current-line", "m-p-current"} {
			if _, leaked := rows[cur]; leaked {
				t.Fatalf("drill %s backfilled current config %q for legacy data", dim, cur)
			}
		}
	}

	// New import without explicit snapshot fields captures then-current M1 state.
	imp := m5ImportCost(t, e, "t16-imp-idle", map[string]any{
		"sourceKind": "lease", "sourceId": "DOC-IDLE", "amount": "40",
		"bucket": "idle", "resourceGroupId": "rg-p",
	})
	if imp["status"] != "imported" {
		t.Fatalf("idle import status=%v", imp["status"])
	}
	var idleEntry domain.CostEntry
	for _, ce := range readM4(t, e.st).CostEntries {
		if ce.SourceID == "DOC-IDLE" {
			idleEntry = ce
		}
	}
	if idleEntry.StageRole != "p" || idleEntry.LineID != "line-a" || idleEntry.LineName != "current-line" ||
		idleEntry.MachineModel != "m-p-current" || idleEntry.Topology != "split" || idleEntry.ResourceBatchID != "DEL-1" {
		t.Fatalf("import snapshot not captured: %+v", idleEntry)
	}
	// Rename/change after import: persisted snapshot stays frozen.
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M1.Lines {
			s.M1.Lines[i].Name = "renamed-after"
		}
		for i := range s.M1.ResourceGroups {
			if s.M1.ResourceGroups[i].ID == "rg-p" {
				s.M1.ResourceGroups[i].Machine = "m-after"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, ce := range readM4(t, e.st).CostEntries {
		if ce.SourceID == "DOC-IDLE" && (ce.LineName != "current-line" || ce.MachineModel != "m-p-current") {
			t.Fatalf("import snapshot drifted after rename: %+v", ce)
		}
	}

	// Zero-output period: no weight output tokens → unitCost empty; costs keep attribution.
	rec := doAPI(t, e, http.MethodPost, "/api/v2/cost-periods/cp-old/close", m5FinanceSubj, "t16-close-old", map[string]any{"reason": "close zero output"})
	if rec.Code != http.StatusOK {
		t.Fatalf("close cp-old: %d %s", rec.Code, rec.Body.String())
	}
	closeBody := decodeMap(t, rec)
	if closeBody["status"] != "closed" {
		t.Fatalf("close status: %v", closeBody["status"])
	}
	if uc, ok := closeBody["unitCost"].(string); !ok || uc != "" {
		t.Fatalf("zero-output unitCost must be empty, got %v", closeBody["unitCost"])
	}
	// Idle fee remains attributed (via its captured snapshot) and legacy production remains unallocated.
	rows, totals := m5Drill(t, e, "line", "2026-01")
	if r, ok := rows["current-line"]; !ok || r.Unallocated {
		t.Fatalf("idle fee lost line attribution: %v", rows)
	} else {
		assertDec(t, "idle current-line l3", r.L3Cost, "40")
	}
	if r, ok := rows["unallocated"]; !ok || !r.Unallocated {
		t.Fatalf("legacy production lost unallocated attribution: %v", rows)
	} else {
		assertDec(t, "legacy unallocated l3", r.L3Cost, "300")
	}
	assertDec(t, "post-close totals.l3Cost", totals["l3Cost"].(string), "340")
	for _, ce := range readM4(t, e.st).CostEntries {
		if ce.SourceID == "OLD-DOC" && ce.Amount != "300" {
			t.Fatalf("legacy production entry altered by close: %+v", ce)
		}
		if ce.SourceID == "DOC-IDLE" && (ce.Amount != "40" || ce.Bucket != "idle") {
			t.Fatalf("idle entry altered by close: %+v", ce)
		}
	}
}

// TestM5T16FailedAttemptCostRetained verifies the failed/retried attempt keeps
// its cost (Attempt.Cost) while a terminal failure posts no Charge.
func TestM5T16FailedAttemptCostRetained(t *testing.T) {
	up := routing.NewMockUpstream([]domain.MockUpstreamConfig{{EndpointID: "line-a", FailureRate: "1"}})
	e := newM5EnvWithUpstream(t, up)
	seedM5T16Fixtures(t, e)

	rec := doRaw(t, e.h, http.MethodPost, "/v1/chat/completions", m5RawKey, "t16-fail-attempt", map[string]any{
		"model": "sku-m3", "messages": []map[string]any{{"role": "user", "content": "failed attempt"}}, "stream": false,
	})
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("terminal upstream failure: %d %s, want 502", rec.Code, rec.Body.String())
	}
	st := readM3(t, e.st)
	req, ok := m5FindRequest(st, "t16-fail-attempt")
	if !ok {
		t.Fatal("missing Request for failed attempt")
	}
	assertSnapshot(t, "t16-fail-attempt", req, "sales-old", "old-line", "m-p")
	att, ok := m5FindAttempt(st, "t16-fail-attempt")
	if !ok {
		t.Fatal("missing Attempt for failed attempt")
	}
	if att.Outcome != "failed" || att.InstanceID != "inst-1" || att.LineID == "" || att.GroupID == "" {
		t.Fatalf("failed attempt attribution: %+v", att)
	}
	if att.Cost == "" || decEq(att.Cost, "0") {
		t.Fatalf("failed attempt cost must be retained, got cost=%q: %+v", att.Cost, att)
	}
	if countCharges(st, "t16-fail-attempt") != 0 {
		t.Fatalf("terminal failure must not post a Charge: %d", countCharges(st, "t16-fail-attempt"))
	}
}
