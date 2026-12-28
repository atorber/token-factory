package billing

import (
	"net/http"
	"strings"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

func seedM3(t *testing.T, st *store.Store, fn func(*domain.M3State)) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		fn(&s.M3)
		return nil
	}); err != nil {
		t.Fatalf("seedM3: %v", err)
	}
}

// t14Fixture seeds M2 (contract/customer/service items/floor group), a BillPeriod
// and M3 Requests/Charges reproducing T14: two service items share a 100,000 floor,
// net consumption 65,000. It returns the M3 charge business keys.
func t14Fixture(t *testing.T, st *store.Store) {
	t.Helper()
	seedM2(t, st, []domain.FloorGroup{{
		Metadata:       domain.Metadata{ID: "fg1", Revision: 1},
		ContractID:     "c1",
		Period:         "2026-01",
		FloorAmount:    "100000",
		ServiceItemIDs: []string{"si1", "si2"},
	}}, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "cust-1", Status: "active"}})
	st.Mutate(func(s *store.State) error {
		s.M2.Customers = append(s.M2.Customers, domain.Customer{Metadata: domain.Metadata{ID: "cust-1"}, Channel: ChannelEnterprise, Status: "active"})
		s.M2.ServiceItems = append(s.M2.ServiceItems,
			domain.ServiceItem{Metadata: domain.Metadata{ID: "si1"}, ContractID: "c1", FloorGroupID: "fg1", Status: "active"},
			domain.ServiceItem{Metadata: domain.Metadata{ID: "si2"}, ContractID: "c1", FloorGroupID: "fg1", Status: "active"},
		)
		return nil
	})
	seedM4(t, st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{
			Metadata: domain.Metadata{ID: "bp1", Revision: 1}, Period: "2026-01", Channel: ChannelEnterprise,
			ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen,
		})
		m.GuaranteeFees = append(m.GuaranteeFees, domain.GuaranteeFee{
			Metadata: domain.Metadata{ID: "gf1", Revision: 1}, ContractID: "c1", ServiceItemID: "si1",
			Amount: "8000", CountsTowardFloor: false, PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "active",
		})
	})
	seedM3(t, st, func(m *domain.M3State) {
		m.Requests = append(m.Requests,
			domain.Request{Metadata: domain.Metadata{ID: "rid1"}, RequestID: "req-1", ContractID: "c1", ServiceItemID: "si1", AcceptedAt: "2026-01-10T10:00:00Z", Status: "delivered"},
			domain.Request{Metadata: domain.Metadata{ID: "rid2"}, RequestID: "req-2", ContractID: "c1", ServiceItemID: "si2", AcceptedAt: "2026-01-12T10:00:00Z", Status: "delivered"},
			// out-of-period request charge must be ignored.
			domain.Request{Metadata: domain.Metadata{ID: "rid3"}, RequestID: "req-3", ContractID: "c1", ServiceItemID: "si1", AcceptedAt: "2026-02-05T10:00:00Z", Status: "delivered"},
		)
		m.Charges = append(m.Charges,
			domain.Charge{Metadata: domain.Metadata{ID: "chg1"}, BusinessKey: "charge:req-1:0", RequestID: "req-1", Amount: "40000", Currency: "CNY", Status: "posted"},
			domain.Charge{Metadata: domain.Metadata{ID: "chg2"}, BusinessKey: "charge:req-2:0", RequestID: "req-2", Amount: "25000", Currency: "CNY", Status: "posted"},
			domain.Charge{Metadata: domain.Metadata{ID: "chg3"}, BusinessKey: "charge:req-3:0", RequestID: "req-3", Amount: "99999", Currency: "CNY", Status: "posted"},
		)
	})
}

// TestT14E2ECloseDerivesConsumptionFromM3 verifies the full M3→M4 path:
// Charge/Request/ServiceItem→consumption BillLines→net 65,000→补差 35,000→应收 108,000.
func TestT14E2ECloseDerivesConsumptionFromM3(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	t14Fixture(t, st)

	w := doReq(mux, "POST", "/api/v2/bills/close", "ik-e2e-1", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	if w.Code != http.StatusOK {
		t.Fatalf("close status=%d body=%s", w.Code, w.Body.String())
	}
	type closeResp struct {
		TaskID string                `json:"taskId"`
		Status string                `json:"status"`
		Bill   domain.SettlementBill `json:"bill"`
	}
	first := decodeBody[closeResp](t, w)

	// out-of-period req-3 (99999) must not leak into Jan.
	bill := first.Bill
	if bill.NetConsumption != "65000" || bill.FloorTopUps != "35000" || bill.GuaranteeFees != "8000" || bill.TotalReceivable != "108000" {
		t.Fatalf("T14 E2E wrong: net=%s floor=%s fee=%s total=%s", bill.NetConsumption, bill.FloorTopUps, bill.GuaranteeFees, bill.TotalReceivable)
	}
	if bill.Outstanding != "108000" {
		t.Fatalf("outstanding want 108000, got %s", bill.Outstanding)
	}
	// Derived consumption lines carry floorGroupId + charge itemKey.
	got := readM4(t, st)
	derived := 0
	for _, ln := range got.BillLines {
		if ln.LineKind == LineConsumption && strings.HasPrefix(ln.ItemKey, "cons:charge:") {
			derived++
			if ln.FloorGroupID != "fg1" || ln.ContractID != "c1" {
				t.Fatalf("derived line missing floor/contract: %+v", ln)
			}
			if ln.ItemKey == "cons:charge:charge:req-3:0" {
				t.Fatalf("out-of-period charge leaked into bill")
			}
		}
	}
	if derived != 2 {
		t.Fatalf("want 2 derived consumption lines, got %d", derived)
	}

	// Re-close is idempotent: no new consumption/top-up lines, same totals.
	w2 := doReq(mux, "POST", "/api/v2/bills/close", "ik-e2e-2", map[string]any{"billPeriodId": "bp1", "reason": "重关"})
	if w2.Code != http.StatusOK {
		t.Fatalf("reclose status=%d body=%s", w2.Code, w2.Body.String())
	}
	second := decodeBody[closeResp](t, w2)
	if second.Bill.TotalReceivable != "108000" {
		t.Fatalf("reclose total drifted: %s", second.Bill.TotalReceivable)
	}
	got2 := readM4(t, st)
	consumptionLinesN, topUpN := 0, 0
	for _, ln := range got2.BillLines {
		switch ln.LineKind {
		case LineConsumption:
			consumptionLinesN++
		case LineFloorTopUp:
			topUpN++
		}
	}
	if consumptionLinesN != 2 || topUpN != 1 {
		t.Fatalf("reclose added lines: consumption=%d topUp=%d", consumptionLinesN, topUpN)
	}
}

// TestReversalReferencesOriginalNoDoubleCount: a negative 冲正 row references the
// original line (不改原价) and both net to zero in net consumption.
func TestReversalReferencesOriginalNoDoubleCount(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	t14Fixture(t, st)
	// Reverse charge:req-1:0 → adds a negative row referencing the original.
	seedM3(t, st, func(m *domain.M3State) {
		m.Charges = append(m.Charges, domain.Charge{
			Metadata: domain.Metadata{ID: "chg-rev"}, BusinessKey: "charge:req-1:0:reverse:3",
			RequestID: "req-1", Amount: "-40000", ReversedRef: "charge:req-1:0", Currency: "CNY", Status: "reversed",
		})
	})

	w := doReq(mux, "POST", "/api/v2/bills/close", "ik-rev", map[string]any{"billPeriodId": "bp1", "reason": "冲正月结"})
	if w.Code != http.StatusOK {
		t.Fatalf("close status=%d body=%s", w.Code, w.Body.String())
	}
	got := readM4(t, st)
	bill := got.Bills[0]
	// net = 40000 - 40000 + 25000 = 25000 (no double count); 补差 = 100000-25000 = 75000.
	if bill.NetConsumption != "25000" {
		t.Fatalf("net consumption want 25000, got %s", bill.NetConsumption)
	}
	if bill.FloorTopUps != "75000" {
		t.Fatalf("floor top-up want 75000, got %s", bill.FloorTopUps)
	}
	var orig, rev *domain.BillLine
	for i := range got.BillLines {
		ln := &got.BillLines[i]
		switch ln.ItemKey {
		case "cons:charge:charge:req-1:0":
			orig = ln
		case "cons:charge:charge:req-1:0:reverse:3":
			rev = ln
		}
	}
	if orig == nil || rev == nil {
		t.Fatalf("original/reversal lines missing")
	}
	// original keeps its price (不改原价); reversal references the original line id.
	if orig.Amount != "40000" || orig.Status != LineStatusPosted {
		t.Fatalf("original line mutated: %+v", orig)
	}
	if rev.Amount != "-40000" || rev.RefLineID != orig.ID {
		t.Fatalf("reversal wrong: ref=%s id=%s amount=%s", rev.RefLineID, orig.ID, rev.Amount)
	}
}

// TestT19FullThreeChannelsDerivedAndElimination: three channels attributed from
// M2 customer / M3 account, independent traceable bills + internal elimination.
func TestT19FullThreeChannelsDerivedAndElimination(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	type chCase struct {
		contract, customer, si, channel, amount, reqID, billPeriod string
	}
	cases := []chCase{
		{"c-open", "cust-open", "si-open", ChannelOpen, "1000", "req-open", "bp-open"},
		{"c-internal", "cust-int", "si-int", ChannelInternal, "2000", "req-int", "bp-int"},
		{"c-ent", "cust-ent", "si-ent", ChannelEnterprise, "3000", "req-ent", "bp-ent"},
	}
	for _, c := range cases {
		seedM2(t, st, nil, []domain.Contract{{Metadata: domain.Metadata{ID: c.contract}, CustomerID: c.customer, Status: "active"}})
		st.Mutate(func(s *store.State) error {
			s.M2.Customers = append(s.M2.Customers, domain.Customer{Metadata: domain.Metadata{ID: c.customer}, Channel: c.channel, Status: "active"})
			s.M2.ServiceItems = append(s.M2.ServiceItems, domain.ServiceItem{Metadata: domain.Metadata{ID: c.si}, ContractID: c.contract, Status: "active"})
			return nil
		})
	}
	// Periods deliberately omit Channel; channel must be derived from M2 customer.
	seedM4(t, st, func(m *domain.M4State) {
		for _, c := range cases {
			m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{
				Metadata: domain.Metadata{ID: c.billPeriod}, Period: "2026-01", ContractID: c.contract,
				StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen,
			})
		}
	})
	seedM3(t, st, func(m *domain.M3State) {
		for _, c := range cases {
			m.Requests = append(m.Requests, domain.Request{
				Metadata: domain.Metadata{ID: "rid-" + c.si}, RequestID: c.reqID, ContractID: c.contract,
				ServiceItemID: c.si, AcceptedAt: "2026-01-10T00:00:00Z", Status: "delivered",
			})
			m.Charges = append(m.Charges, domain.Charge{
				Metadata: domain.Metadata{ID: "chg-" + c.si}, BusinessKey: "charge:" + c.reqID + ":0",
				RequestID: c.reqID, Amount: c.amount, Currency: "CNY", Status: "posted",
			})
		}
		// internal channel revenue elimination data.
		m.Accounts = append(m.Accounts,
			domain.Account{Metadata: domain.Metadata{ID: "acct-open"}, Channel: ChannelOpen, TenantID: "t-open", Currency: "CNY", Status: "active"},
			domain.Account{Metadata: domain.Metadata{ID: "acct-int"}, Channel: ChannelInternal, TenantID: "t-int", CostCenterID: "cc-1", Currency: "CNY", Status: "active"},
		)
		m.AccountLedgers = append(m.AccountLedgers, domain.AccountLedgerEntry{
			Metadata: domain.Metadata{ID: "lgr-int"}, AccountID: "acct-int", Channel: ChannelInternal,
			Kind: "debit", Amount: "-2000", Status: "posted",
		})
	})

	for _, c := range cases {
		w := doReq(mux, "POST", "/api/v2/bills/close", "ik-"+c.billPeriod, map[string]any{"billPeriodId": c.billPeriod, "reason": "月结"})
		if w.Code != http.StatusOK {
			t.Fatalf("close %s status=%d body=%s", c.billPeriod, w.Code, w.Body.String())
		}
	}
	got := readM4(t, st)
	if len(got.Bills) != 3 {
		t.Fatalf("want 3 bills, got %d", len(got.Bills))
	}
	byChannel := map[string]domain.SettlementBill{}
	for _, b := range got.Bills {
		byChannel[b.Channel] = b
	}
	if byChannel[ChannelOpen].TotalReceivable != "1000" || byChannel[ChannelInternal].TotalReceivable != "2000" || byChannel[ChannelEnterprise].TotalReceivable != "3000" {
		t.Fatalf("channel attribution/totals wrong: open=%+v int=%+v ent=%+v", byChannel[ChannelOpen], byChannel[ChannelInternal], byChannel[ChannelEnterprise])
	}
	if byChannel[ChannelOpen].EnterpriseID != "cust-open" || byChannel[ChannelInternal].EnterpriseID != "cust-int" || byChannel[ChannelEnterprise].EnterpriseID != "cust-ent" {
		t.Fatalf("enterpriseId attribution wrong")
	}

	// 内部收入抵消 data verifiable via cost-reconciliation.
	w := doReq(mux, "POST", "/api/v2/cost-reconciliations", "ik-rec19", map[string]any{"channel": ChannelInternal, "periodStart": "2026-01-01", "periodEnd": "2026-02-01", "reason": "对账"})
	if w.Code != http.StatusOK {
		t.Fatalf("reconcile status=%d body=%s", w.Code, w.Body.String())
	}
	rec := decodeBody[domain.CostReconciliation](t, w)
	if rec.InternalEliminated != "-2000" {
		t.Fatalf("internalEliminated want -2000, got %s", rec.InternalEliminated)
	}
}

// TestFeedConsumptionEndpointIdempotent: explicit feed writes derived lines once,
// re-feed skips existing itemKeys, close then reuses them.
func TestFeedConsumptionEndpointIdempotent(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	t14Fixture(t, st)

	w := doReq(mux, "POST", "/api/v2/bills/feed-consumption", "ik-feed-1", map[string]any{"billPeriodId": "bp1", "reason": "喂线"})
	if w.Code != http.StatusOK {
		t.Fatalf("feed status=%d body=%s", w.Code, w.Body.String())
	}
	first := decodeBody[FeedResult](t, w)
	if first.Created != 2 || first.ConsumptionTotal != "65000" {
		t.Fatalf("first feed wrong: %+v", first)
	}
	// second feed with a new idempotency key: existing itemKeys skipped.
	w2 := doReq(mux, "POST", "/api/v2/bills/feed-consumption", "ik-feed-2", map[string]any{"billPeriodId": "bp1", "reason": "重复喂线"})
	if w2.Code != http.StatusOK {
		t.Fatalf("re-feed status=%d body=%s", w2.Code, w2.Body.String())
	}
	second := decodeBody[FeedResult](t, w2)
	if second.Created != 0 || second.Existing != 2 {
		t.Fatalf("second feed must skip existing: %+v", second)
	}
	consumptionN := 0
	for _, ln := range readM4(t, st).BillLines {
		if ln.LineKind == LineConsumption {
			consumptionN++
		}
	}
	if consumptionN != 2 {
		t.Fatalf("feed duplicated lines: got %d", consumptionN)
	}

	// close after feed: same T14 totals, no extra lines.
	w3 := doReq(mux, "POST", "/api/v2/bills/close", "ik-feed-close", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	if w3.Code != http.StatusOK {
		t.Fatalf("close status=%d body=%s", w3.Code, w3.Body.String())
	}
	got := readM4(t, st)
	bill := got.Bills[0]
	if bill.NetConsumption != "65000" || bill.TotalReceivable != "108000" {
		t.Fatalf("post-feed close wrong: net=%s total=%s", bill.NetConsumption, bill.TotalReceivable)
	}
	n := 0
	for _, ln := range got.BillLines {
		if ln.LineKind == LineConsumption {
			n++
		}
	}
	if n != 2 {
		t.Fatalf("close after feed duplicated consumption: %d", n)
	}
}
