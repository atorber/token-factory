//go:build e

package e

// Commerce rules owned by phase E (docs/v2.1/04-rules.md R23/R24, 06-delivery
// V21-13/14/15/18): contract activation commits the service items, rights,
// quotas, locks, events and receipt together and re-verifies the supply; cross-SKU
// contention admits only a feasible set; a terminated contract's rights stop at
// once without touching other contracts; a hit-ratio drop is borne by the factory.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"testing"

	"token-factory/internal/store"

	"token-factory/internal/domain"
)

// eSignedContract creates a signed one-item guarantee contract worth n units over
// [eW0,eW1) through the commerce HTTP surface and returns its id.
func eSignedContract(t *testing.T, e *eenv, tag string, n int64) string {
	t.Helper()
	cus := eDo(t, e, http.MethodPost, "/api/v2/customers", eCommerce, map[string]any{
		"name": "客户-" + tag, "channel": "外部企业", "tenantId": "t-" + tag, "reason": "E 验收",
	})
	var c struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(cus.Body.Bytes(), &c)
	price := eDo(t, e, http.MethodPost, "/api/v2/prices", eCommerce, map[string]any{
		"skuCode": "sku-" + tag, "version": "v1",
		"rules": []map[string]any{{"kind": "standard", "inputRate": "0.40", "hitRate": "0.04", "outputRate": "0.60"}}, "reason": "E 验收",
	})
	var p struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(price.Body.Bytes(), &p)
	ct := eDo(t, e, http.MethodPost, "/api/v2/contracts", eCommerce, map[string]any{"customerId": c.ID, "reason": "E 验收"})
	if ct.Code != http.StatusCreated {
		t.Fatalf("create contract: %d %s", ct.Code, ct.Body.String())
	}
	var contract struct {
		ID       string `json:"id"`
		Revision uint64 `json:"revision"`
	}
	_ = json.Unmarshal(ct.Body.Bytes(), &contract)
	in, out := units(n)
	ver := eDo(t, e, http.MethodPost, "/api/v2/contracts/"+contract.ID+"/versions", eCommerce, map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-" + tag, "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": in, "outputTps": out},
			"spec":   map[string]any{"sla": "99.9%"}, "validFrom": eW0, "validTo": eW1,
		}},
		"priceBaseIds": []string{p.ID}, "changeReason": "v1",
		"floorGroup": map[string]any{"name": "保底", "period": "monthly", "floorAmount": "100000"},
	})
	if ver.Code != http.StatusCreated {
		t.Fatalf("add version: %d %s", ver.Code, ver.Body.String())
	}
	rev, _ := eContractState(e, contract.ID)
	sign := eDo(t, e, http.MethodPost, "/api/v2/contracts/"+contract.ID+"/sign", eCommerce, map[string]any{"reason": "签署"}, ifMatch(rev))
	if sign.Code != http.StatusOK {
		t.Fatalf("sign: %d %s", sign.Code, sign.Body.String())
	}
	return contract.ID
}

func ifMatch(rev uint64) string { return fmt.Sprintf(`If-Match: "%d"`, rev) }

func eContractState(e *eenv, id string) (uint64, string) {
	var rev uint64
	var status string
	e.st.ReadM2(func(st domain.M2State) {
		for _, c := range st.Contracts {
			if c.ID == id {
				rev, status = c.Revision, c.Status
			}
		}
	})
	return rev, status
}

// eActivate activates a signed contract, optionally bound to one supply and to a
// previewed supply version, and asserts the answer.
func eActivate(t *testing.T, e *eenv, contractID, lineID, version string, wantStatus int, wantCode string) map[string]any {
	t.Helper()
	rev, _ := eContractState(e, contractID)
	body := map[string]any{"reason": "开通"}
	if lineID != "" {
		body["lineId"] = lineID
	}
	if version != "" {
		body["supplyVersion"] = version
	}
	rec := eDo(t, e, http.MethodPost, "/api/v2/contracts/"+contractID+"/activate", eCommerce, body, ifMatch(rev))
	if rec.Code != wantStatus {
		t.Fatalf("activate %s: %d %s, want %d %s", contractID, rec.Code, rec.Body.String(), wantStatus, wantCode)
	}
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	if wantCode != "" {
		if code, _ := out["code"].(string); code != wantCode {
			t.Fatalf("activate code = %q, want %q (%s)", code, wantCode, rec.Body.String())
		}
	}
	return out
}

// ---- Activation: one commit, supply re-verified, only feasible combinations ----

func TestE_ActivationSameCommitWithSupplyProvenance(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	v, _ := supplyVersionOf(t, e, "ln-b", eW0, eW1)
	ct := eSignedContract(t, e, "act", 2)
	revBefore, _ := eContractState(e, ct)
	out := eActivate(t, e, ct, "ln-b", v, http.StatusOK, "")

	if out["supplyVersion"] != v || out["eligible"] != true {
		t.Fatalf("activation receipt must carry the committed supply version and eligibility: %v", out)
	}
	if out["version"] != "v1" || len(out["reservationIds"].([]any)) != 1 || len(out["entitlements"].([]any)) != 1 {
		t.Fatalf("activation receipt = %v", out)
	}
	// Service items, rights, quota, lock and ledger all landed in the SAME commit.
	st := eState(t, e)
	var items, ents, quotas int
	for _, it := range st.ServiceItems {
		if it.ContractID == ct && it.Status == "active" {
			items++
		}
	}
	for _, en := range st.Entitlements {
		if en.ContractID == ct && en.Status == "active" {
			ents++
		}
	}
	for _, q := range st.Quotas {
		if q.Status == "active" {
			quotas++
		}
	}
	if items != 1 || ents != 1 || quotas != 1 || len(st.Reservations) != 1 || len(st.CapacitySlices) != 1 || len(st.CapacityLedgers) != 1 {
		t.Fatalf("same-commit activation: items=%d entitlements=%d quotas=%d reservations=%d slices=%d ledgers=%d", items, ents, quotas, len(st.Reservations), len(st.CapacitySlices), len(st.CapacityLedgers))
	}
	if st.CapacityLedgers[0].LineID != "ln-b" || st.CapacityLedgers[0].ReservedInputTps != 10000 {
		t.Fatalf("activation lock landed on %+v", st.CapacityLedgers)
	}
	if revAfter, _ := eContractState(e, ct); revAfter != revBefore+1 {
		t.Fatalf("contract revision %d → %d, want exactly one bump", revBefore, revAfter)
	}
	if acts := eAuditActions(t, e, ct); len(acts) == 0 || acts[0] != "contract.activate" { // newest first
		t.Fatalf("activation audit = %v", acts)
	}
}

func TestE_ActivationCrossSKUContention(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e) // B holds 4 units
	a := eSignedContract(t, e, "ska", 3)
	b := eSignedContract(t, e, "skb", 3)
	// Concurrent activation of two 3-unit guarantees: only one fits.
	var wg sync.WaitGroup
	codes := make([]int, 2)
	activate := func(i int, id string) {
		defer wg.Done()
		rev, _ := eContractState(e, id)
		codes[i] = eDo(t, e, http.MethodPost, "/api/v2/contracts/"+id+"/activate", eCommerce, map[string]any{"reason": "开通", "lineId": "ln-b"}, ifMatch(rev)).Code
	}
	wg.Add(2)
	go activate(0, a)
	go activate(1, b)
	wg.Wait()
	won, lost := 0, 0
	for i, c := range codes {
		switch c {
		case http.StatusOK:
			won++
		case http.StatusConflict:
			lost++
		default:
			t.Fatalf("activation %d: unexpected status %d", i, c)
		}
	}
	if won != 1 || lost != 1 {
		t.Fatalf("exactly one activation may win, got %d won / %d lost (%v)", won, lost, codes)
	}
	st := eState(t, e)
	if len(st.Reservations) != 1 || len(st.Entitlements) != 1 || len(st.CapacityLedgers) != 1 {
		t.Fatalf("contention left partial state: reservations=%d entitlements=%d ledgers=%d", len(st.Reservations), len(st.Entitlements), len(st.CapacityLedgers))
	}
	for _, c := range st.Contracts {
		want := "signed"
		if len(c.CurrentVersionID) > 0 && c.Status == "active" {
			want = "active"
		}
		if c.Status != want {
			t.Fatalf("contract %s status = %s, want %s", c.ID, c.Status, want)
		}
	}
}

func TestE_V21_18_ContractTerminationStopsRightsOnlyForThatContract(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	a := eSignedContract(t, e, "t18a", 1)
	b := eSignedContract(t, e, "t18b", 1)
	eActivate(t, e, a, "ln-b", "", http.StatusOK, "")
	eActivate(t, e, b, "ln-a", "", http.StatusOK, "")
	st := eState(t, e)
	if len(st.Entitlements) != 2 || len(st.Quotas) != 2 || len(st.Reservations) != 2 {
		t.Fatalf("setup: entitlements=%d quotas=%d reservations=%d", len(st.Entitlements), len(st.Quotas), len(st.Reservations))
	}
	// Terminate contract A.
	rev, _ := eContractState(e, a)
	rec := eDo(t, e, http.MethodPost, "/api/v2/contracts/"+a+"/terminate", eCommerce, map[string]any{"reason": "客户退订"}, ifMatch(rev))
	if rec.Code != http.StatusOK {
		t.Fatalf("terminate: %d %s", rec.Code, rec.Body.String())
	}
	st = eState(t, e)
	var aEnts, bEnts, aQuotas, bQuotas int
	for _, en := range st.Entitlements {
		switch en.ContractID {
		case a:
			aEnts++
			if en.Status != "expired" {
				t.Fatalf("terminated contract's entitlement is %s, want expired (撤销即时生效)", en.Status)
			}
		case b:
			bEnts++
			if en.Status != "active" {
				t.Fatalf("other contract's entitlement is %s, want active", en.Status)
			}
		}
	}
	for _, q := range st.Quotas {
		for _, en := range st.Entitlements {
			if q.EntitlementID == en.ID {
				if en.ContractID == a {
					aQuotas++
					if q.Status != "expired" {
						t.Fatalf("terminated contract's quota is %s, want expired", q.Status)
					}
				} else if en.ContractID == b {
					bQuotas++
					if q.Status != "active" {
						t.Fatalf("other contract's quota is %s, want active", q.Status)
					}
				}
			}
		}
	}
	if aEnts != 1 || aQuotas != 1 || bEnts != 1 || bQuotas != 1 {
		t.Fatalf("entitlements/quotas A=%d/%d B=%d/%d", aEnts, aQuotas, bEnts, bQuotas)
	}
	// The terminated contract's guarantee is released (its supply sells again);
	// the other contract's lock is untouched.
	var live int
	for _, r := range st.Reservations {
		if r.ContractID == a && r.Status != "released" {
			t.Fatalf("terminated contract's lock is %s, want released", r.Status)
		}
		if r.ContractID == b {
			live++
			if r.Status != "locked" && r.Status != "active" {
				t.Fatalf("other contract's lock is %s", r.Status)
			}
		}
	}
	if live != 1 {
		t.Fatalf("other contract's locks = %d, want 1", live)
	}
	for _, p := range eLedgers(t, e) {
		if p.LineID == "ln-b" && (p.LockedIn != 0 || p.SellableIn != 20000) {
			t.Fatalf("released supply = %+v, want L 0 and S 20000", p)
		}
		if p.LineID == "ln-a" && p.LockedIn != 5000 {
			t.Fatalf("other contract's supply = %+v, want L 5000", p)
		}
	}
	// No new consumption can attach to the terminated contract: its rights are
	// expired, and it cannot be activated again.
	rev, _ = eContractState(e, a)
	rec = eDo(t, e, http.MethodPost, "/api/v2/contracts/"+a+"/activate", eCommerce, map[string]any{"reason": "重复开通"}, ifMatch(rev))
	if rec.Code == http.StatusOK || len(eState(t, e).Entitlements) != 2 {
		t.Fatalf("terminated contract was re-activated: %d %s", rec.Code, rec.Body.String())
	}
	if _, status := eContractState(e, b); status != "active" {
		t.Fatalf("other contract status = %s, want active", status)
	}
}

// ---- V21-15: hit ratio 70% → 40% is borne by the factory ----

func TestE_V21_15_LowHitStressBorneByFactory(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	lockUnits(t, e, "ln-b", "si-b1", eW0, eW1, 4, nil)
	priceBefore := eDo(t, e, http.MethodGet, "/api/v2/prices", eCommerce, nil).Body.String()

	rec := eDo(t, e, http.MethodPost, "/api/v2/capacity/low-hit-stress", ePlanner, map[string]any{
		"planId": "p-15", "scenario": "stress", "inputTps": 50000,
		"targetHitRatio": "0.70", "measuredHitRatio": "0.40", "reason": "命中率下降",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("low-hit record: %d %s", rec.Code, rec.Body.String())
	}
	var rec15 domain.LowHitStress
	if err := json.Unmarshal(rec.Body.Bytes(), &rec15); err != nil {
		t.Fatal(err)
	}
	if rec15.MissTpsBaseline != 15000 || rec15.MissTpsActual != 30000 {
		t.Fatalf("miss = %d → %d, want 15000 → 30000", rec15.MissTpsBaseline, rec15.MissTpsActual)
	}
	if rec15.Status != "recorded" {
		t.Fatalf("status = %s", rec15.Status)
	}
	// 不加价、不调低已承诺保障.
	if got := eDo(t, e, http.MethodGet, "/api/v2/prices", eCommerce, nil).Body.String(); got != priceBefore {
		t.Fatal("a hit-ratio drop must not reprice the contract")
	}
	if _, l, _, _ := totals(eLedgers(t, e)); l != [2]int64{20000, 4000} {
		t.Fatalf("a hit-ratio drop must not change the committed guarantee: %v", l)
	}
	for _, p := range eLedgers(t, e) {
		if p.GapIn != 0 || p.GapOut != 0 {
			t.Fatalf("low-hit record created a gap: %+v", p)
		}
	}
}

// ---- DIFF-1/读面: a display fallback is never an authoritative sellable value ----

func TestE_DisplayFallbackIsNotAuthoritative(t *testing.T) {
	e := newEEnv(t)
	seedE(t, e, []domain.Line{eLine("ln-d", "mixed", "serving")}, []eSnap{{
		id: "cs-d", line: "ln-d", start: eW0, end: eW1, sellIn: 10000, sellOut: 2000,
		joints: [][2]int64{{10000, 2000}},
	}})
	lockUnits(t, e, "ln-d", "si-1", eW0, eW1, 1, nil)

	// The certified snapshot goes away (retired / no longer covering the window).
	if err := e.st.Mutate(func(s *store.State) error {
		s.M1.CapacitySnapshots = nil
		s.M1.Baselines = append(s.M1.Baselines, domain.Baseline{ // historical baseline
			Metadata: eMeta("bl-d"), Topology: "mixed", Status: "certified",
			Evidence: domain.BaselineEvidence{
				FeasiblePoints: []domain.FeasiblePoint{{InputTps: 50000, HitTps: 35000, OutputTps: 10000, WindowStart: eW0, WindowEnd: eW1}},
				JointPoints:    []domain.JointPoint{{InputTps: 50000, OutputTps: 10000}},
			},
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	pts := eLedgers(t, e)
	if len(pts) != 1 || pts[0].Authoritative {
		t.Fatalf("a ledger without a current certified snapshot must not be authoritative: %+v", pts)
	}
	// The read-only plan simulation may display the historical baseline, but the
	// ledger read surface lists no sellable supply and the write path refuses.
	if got := ePoints(t, e, "/api/v2/capacity/supply?lineId=ln-d"); len(got) != 0 {
		t.Fatalf("supply preview must not list a supply without certified capacity: %+v", got)
	}
	lockUnitsWant(t, e, "ln-d", "si-2", eW0, eW1, 1, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT", nil)
	// The legacy list keeps answering for V2.0 readers.
	if rec := eDo(t, e, http.MethodGet, "/api/v2/capacity?limit=100", ePlanner, nil); rec.Code != http.StatusOK {
		t.Fatalf("legacy ledger list: %d", rec.Code)
	}
}
