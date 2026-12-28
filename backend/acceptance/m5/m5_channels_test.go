//go:build m5

package m5

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/store"
)

const (
	m5OpenKey       = "sk-tf-m5-open-channel-000000000000000000"
	m5InternalKey   = "sk-tf-m5-internal-channel-00000000000000"
	m5EnterpriseKey = "sk-tf-m5-enterprise-monthly-000000000000"
)

// seedThreeChannelFixtures seeds three independent tenants/accounts/skus:
// open (recharge balance), internal (cost-center budget) and enterprise
// (monthly credit + floor group + prepayment + bill period).
func seedThreeChannelFixtures(t *testing.T, e *m5env) {
	t.Helper()
	if err := e.st.Mutate(func(s *store.State) error {
		type ch struct{ tenant, key, sku, contract, si, priceBase, product, binding, accountID string }
		chs := []ch{
			{"t-open", m5OpenKey, "sku-open", "c-open", "si-open", "pb-open", "prod-open", "bind-open", "acct-open"},
			{"t-internal", m5InternalKey, "sku-internal", "c-internal", "si-internal", "pb-internal", "prod-internal", "bind-internal", "acct-internal"},
			{"t-enterprise", m5EnterpriseKey, "sku-enterprise", "c-enterprise", "si-enterprise", "pb-enterprise", "prod-enterprise", "bind-enterprise", "acct-enterprise"},
		}
		for i, c := range chs {
			s.Tenants = append(s.Tenants, domain.Tenant{ID: c.tenant, Name: c.tenant, Status: "active", CashAvailable: 100})
			s.APIKeys = append(s.APIKeys, domain.APIKey{
				ID: "k-" + c.tenant, TenantID: c.tenant, Name: "m5-" + c.tenant, KeyPrefix: "sk-tf",
				MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey(c.key), Project: "proj-" + c.tenant, Status: "on",
			})
			s.M2.Contracts = append(s.M2.Contracts, domain.Contract{Metadata: m5Meta(c.contract), CustomerID: "cust-" + c.tenant, TenantID: c.tenant, Status: "active"})
			s.M2.ServiceItems = append(s.M2.ServiceItems, domain.ServiceItem{Metadata: m5Meta(c.si), ContractID: c.contract, SKUCode: c.sku, Status: "active"})
			s.M2.PriceBases = append(s.M2.PriceBases, domain.PriceBase{
				Metadata: m5Meta(c.priceBase), SKUCode: c.sku, Version: "v1", Status: "active",
				Rules: []domain.PriceRule{{Kind: "standard", InputRate: "1000000", HitRate: "0", OutputRate: "0"}},
			})
			s.M3.RoutingProducts = append(s.M3.RoutingProducts, domain.RoutingProduct{
				Metadata: m5Meta(c.product), SKUCode: c.sku, Name: c.sku, Kind: "smart", Status: "active",
			})
			s.M3.SupplyBindings = append(s.M3.SupplyBindings, domain.SupplyBinding{
				Metadata: m5Meta(c.binding), ProductID: c.product, LineIDs: []string{"line-a"}, BindingKind: "line", Status: "active",
			})
			switch i {
			case 0:
				s.M3.Accounts = append(s.M3.Accounts, domain.Account{Metadata: m5Meta(c.accountID), Channel: "open", TenantID: c.tenant, Balance: "1000", Available: "1000", Currency: "CNY", Status: "active"})
			case 1:
				s.M3.Accounts = append(s.M3.Accounts, domain.Account{Metadata: m5Meta(c.accountID), Channel: "internal", TenantID: c.tenant, CostCenterID: "cc-1", Budget: "1000", Available: "1000", Currency: "CNY", Status: "active"})
			case 2:
				s.M3.Accounts = append(s.M3.Accounts, domain.Account{Metadata: m5Meta(c.accountID), Channel: "enterprise", TenantID: c.tenant, EnterpriseID: "ent-1", Credit: "1000000", Available: "1000000", Currency: "CNY", Status: "active"})
			}
		}
		// Enterprise monthly settlement fixtures.
		s.M2.FloorGroups = append(s.M2.FloorGroups, domain.FloorGroup{
			Metadata: m5Meta("fg-ent"), ContractID: "c-enterprise", Name: "企业保底", Period: "2026-01",
			FloorAmount: "100000", ServiceItemIDs: []string{"si-enterprise"},
		})
		s.M4.BillPeriods = append(s.M4.BillPeriods, domain.BillPeriod{
			Metadata: m5Meta("bp-ent"), Period: "2026-01", Channel: "enterprise", ContractID: "c-enterprise",
			StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open",
		})
		s.M4.Prepayments = append(s.M4.Prepayments, domain.Prepayment{
			Metadata: m5Meta("pre-ent"), ContractID: "c-enterprise", Amount: "10000", Consumed: "0", Balance: "10000",
			Currency: "CNY", Status: "active",
		})
		// Reconciliation fixture: one delivered base charge + matching imported
		// cost (3000 = 3000 → diff 0 balanced).
		s.M1.TrialRentCosts = append(s.M1.TrialRentCosts, domain.TrialRentCost{
			Metadata: m5Meta("trc-1"), DeliveryID: "d1", Kind: "rent", Amount: "3000", Currency: "CNY",
			From: "2026-01-01", To: "2026-02-01",
		})
		s.M4.CostSources = append(s.M4.CostSources, domain.CostSource{
			Metadata: m5Meta("cs-1"), SourceKind: "lease", SourceID: "doc-1", DeliveryID: "d1", Amount: "3000",
			Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "imported",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func m5ChatCall(t *testing.T, e *m5env, rawKey, idem, model string) int {
	t.Helper()
	rec := doRaw(t, e.h, http.MethodPost, "/v1/chat/completions", rawKey, idem, map[string]any{
		"model": model, "messages": []map[string]any{{"role": "user", "content": "三渠道联验"}}, "stream": false,
	})
	return rec.Code
}

// TestM5ThreeChannelsEndToEnd runs the three customer channels end-to-end on
// the M5 baseline:
//
//	open: 充值 → /v1 调用扣费 → 余额/流水/用量/费用可追踪
//	internal: 成本中心预算消费 → 预算扣减/内部收入抵消数据
//	enterprise: /v1 真实 Charge → 月结保底补差 → 核销收款 → 对账
//
// and asserts all three accounts stay independent, plus real Charge→bill close
// conservation and idempotent re-close.
func TestM5ThreeChannelsEndToEnd(t *testing.T) {
	e := newM5Env(t)
	seedThreeChannelFixtures(t, e)

	// ---- open channel: recharge + call + trace ----
	rec := doAPI(t, e, http.MethodPost, "/api/v2/accounts/acct-open/recharge", m5FinanceSubj, "recharge-open-1",
		map[string]any{"amount": "500", "reason": "开放平台充值"})
	if rec.Code != http.StatusOK {
		t.Fatalf("open recharge: %d %s", rec.Code, rec.Body.String())
	}
	if got := accountByID(readM3(t, e.st), "acct-open"); !decEq(got.Balance, "1500") || !decEq(got.Available, "1500") {
		t.Fatalf("open after recharge: balance=%q available=%q, want 1500/1500", got.Balance, got.Available)
	}
	if code := m5ChatCall(t, e, m5OpenKey, "open-call-1", "sku-open"); code != http.StatusOK {
		t.Fatalf("open channel /v1 call: %d", code)
	}

	// ---- internal channel: cost-center budget consumption ----
	if code := m5ChatCall(t, e, m5InternalKey, "internal-call-1", "sku-internal"); code != http.StatusOK {
		t.Fatalf("internal channel /v1 call: %d", code)
	}

	// ---- enterprise channel: /v1 call feeds the real M4 bill ----
	if code := m5ChatCall(t, e, m5EnterpriseKey, "enterprise-call-1", "sku-enterprise"); code != http.StatusOK {
		t.Fatalf("enterprise channel /v1 call: %d", code)
	}

	st := readM3(t, e.st)
	// Default MockUpstream usage: input 10, output 5; rates input=1 CNY/token,
	// hit/output=0 → each chat call posts Charge 10.
	const wantCharge = "10.00"
	charges := map[string]domain.Charge{}
	for _, c := range st.Charges {
		charges[c.RequestID] = c
	}
	for _, reqID := range []string{"open-call-1", "internal-call-1", "enterprise-call-1"} {
		c, ok := charges[reqID]
		if !ok {
			t.Fatalf("missing real Charge for %s: %+v", reqID, st.Charges)
		}
		if !decEq(c.Amount, wantCharge) || c.Status == "" {
			t.Fatalf("charge %s = %q status=%q, want %q", reqID, c.Amount, c.Status, wantCharge)
		}
		if countUsages(st, reqID) != 1 {
			t.Fatalf("missing Usage for %s", reqID)
		}
	}

	// Three accounts independent: each only reflects its own channel.
	open := accountByID(st, "acct-open")
	internal := accountByID(st, "acct-internal")
	enterprise := accountByID(st, "acct-enterprise")
	if !decEq(open.Balance, "1490") {
		t.Fatalf("open balance = %q, want 1490 (1500-10)", open.Balance)
	}
	if !decEq(internal.Budget, "990") || internal.Balance != "" {
		t.Fatalf("internal budget = %q balance=%q, want budget 990 and no open balance", internal.Budget, internal.Balance)
	}
	if !decEq(enterprise.Credit, "999990") || enterprise.Balance != "" {
		t.Fatalf("enterprise credit = %q balance=%q, want credit 999990", enterprise.Credit, enterprise.Balance)
	}
	// Ledger traceability per channel account.
	for id, ch := range map[string]string{"acct-open": "open", "acct-internal": "internal", "acct-enterprise": "enterprise"} {
		kinds := ledgerKinds(st, id)
		if len(kinds["debit"]) != 1 || len(kinds["hold"]) != 1 || len(kinds["release"]) != 1 {
			t.Fatalf("%s ledger incomplete: hold=%d debit=%d release=%d", id, len(kinds["hold"]), len(kinds["debit"]), len(kinds["release"]))
		}
		if kinds["debit"][0].Channel != ch || !decEq(kinds["debit"][0].Amount, "-"+wantCharge) {
			t.Fatalf("%s debit ledger wrong: %+v", id, kinds["debit"][0])
		}
		for _, l := range st.AccountLedgers {
			if l.AccountID != id && l.BusinessKey == kinds["debit"][0].BusinessKey {
				t.Fatalf("ledger debit duplicated across accounts: %+v", l)
			}
		}
	}
	openKinds := ledgerKinds(st, "acct-open")
	if len(openKinds["recharge"]) != 1 || !decEq(openKinds["recharge"][0].Amount, "500") {
		t.Fatalf("open recharge ledger missing: %+v", openKinds["recharge"])
	}

	// Open channel trace via HTTP: ledger, usage, charges readable by finance.
	for _, path := range []string{
		"/api/v2/accounts/acct-open/ledger",
		"/api/v2/usage",
		"/api/v2/charges",
	} {
		r := doAPI(t, e, http.MethodGet, path, m5FinanceSubj, "", nil)
		if r.Code != http.StatusOK {
			t.Fatalf("GET %s: %d %s", path, r.Code, r.Body.String())
		}
	}

	// ---- enterprise monthly settlement: close → 补差 → 核销/收款 → 对账 ----
	closeRec := doAPI(t, e, http.MethodPost, "/api/v2/bills/close", m5FinanceSubj, "close-ent-1",
		map[string]any{"billPeriodId": "bp-ent", "reason": "企业月结"})
	if closeRec.Code != http.StatusOK {
		t.Fatalf("enterprise bill close: %d %s", closeRec.Code, closeRec.Body.String())
	}
	bill := readM4(t, e.st).Bills
	if len(bill) != 1 {
		t.Fatalf("bills = %d, want 1", len(bill))
	}
	b := bill[0]
	if !decEq(b.NetConsumption, wantCharge) || !decEq(b.FloorTopUps, "99990") || !decEq(b.TotalReceivable, "100000") {
		t.Fatalf("enterprise bill wrong: net=%q topUp=%q total=%q (want 10/99990/100000)", b.NetConsumption, b.FloorTopUps, b.TotalReceivable)
	}
	// Conservation: net + topUp + guaranteeFees == totalReceivable.
	if !decEq(b.TotalReceivable, "100000") || !decEq(b.FloorTopUps, "99990") {
		t.Fatalf("floor conservation violated: %+v", b)
	}
	// 核销（预付款）+ 收款：60000 cash + 10000 prepayment, then 30000 cash → outstanding 0.
	for _, p := range []struct{ idem, kind, amount, bk string }{
		{"pay-1", "cash", "60000", "bk-cash-1"},
		{"pay-2", "prepayment", "10000", "bk-pre-1"},
		{"pay-3", "cash", "30000", "bk-cash-2"},
	} {
		r := doAPI(t, e, http.MethodPost, "/api/v2/bills/"+b.ID+"/payments", m5FinanceSubj, p.idem,
			map[string]any{"paymentKind": p.kind, "amount": p.amount, "businessKey": p.bk, "reason": "核销/收款"})
		if r.Code != http.StatusOK {
			t.Fatalf("payment %s: %d %s", p.idem, r.Code, r.Body.String())
		}
	}
	var bAfter domain.SettlementBill
	for _, x := range readM4(t, e.st).Bills {
		if x.ID == b.ID {
			bAfter = x
		}
	}
	if !decEq(bAfter.ReceivedApplied, "90000") || !decEq(bAfter.PrepaidApplied, "10000") || !decEq(bAfter.Outstanding, "0") {
		t.Fatalf("bill after payment/netting: received=%q prepaid=%q outstanding=%q", bAfter.ReceivedApplied, bAfter.PrepaidApplied, bAfter.Outstanding)
	}
	m4 := readM4(t, e.st)
	if len(m4.BalanceOffsets) == 0 {
		t.Fatalf("expected balance-offset (核销) rows after prepayment + received payments")
	}
	for _, pre := range m4.Prepayments {
		if pre.ID == "pre-ent" && (!decEq(pre.Balance, "0") || !decEq(pre.Consumed, "10000")) {
			t.Fatalf("prepayment not consumed: balance=%q consumed=%q", pre.Balance, pre.Consumed)
		}
	}

	// Re-close is idempotent: no new top-up line, no new consumption, same total,
	// and M3 charges still 1 per request (no double billing).
	reclose := doAPI(t, e, http.MethodPost, "/api/v2/bills/close", m5FinanceSubj, "close-ent-2",
		map[string]any{"billPeriodId": "bp-ent", "reason": "重关"})
	if reclose.Code != http.StatusOK {
		t.Fatalf("re-close: %d %s", reclose.Code, reclose.Body.String())
	}
	m4After := readM4(t, e.st)
	if len(m4After.Bills) != 1 {
		t.Fatalf("re-close created another bill: %d", len(m4After.Bills))
	}
	topUps := 0
	for _, ln := range m4After.BillLines {
		if ln.LineKind == "floorTopUp" {
			topUps++
		}
	}
	if topUps != 1 {
		t.Fatalf("re-close must not add floorTopUp lines: %d", topUps)
	}
	stAfter := readM3(t, e.st)
	for _, reqID := range []string{"open-call-1", "internal-call-1", "enterprise-call-1"} {
		if countCharges(stAfter, reqID) != 1 {
			t.Fatalf("re-close double-billed %s: charges=%d", reqID, countCharges(stAfter, reqID))
		}
	}
	// Enterprise bill close did not touch open/internal accounts.
	if !decEq(accountByID(stAfter, "acct-open").Balance, "1490") || !decEq(accountByID(stAfter, "acct-internal").Budget, "990") {
		t.Fatalf("enterprise close altered other channels: open=%+v internal=%+v",
			accountByID(stAfter, "acct-open"), accountByID(stAfter, "acct-internal"))
	}

	// Internal reconciliation: internal revenue elimination data (-10).
	recRec := doAPI(t, e, http.MethodPost, "/api/v2/cost-reconciliations", m5FinanceSubj, "rec-internal-1",
		map[string]any{"channel": "internal", "periodStart": "2026-01-01", "periodEnd": "2026-02-01", "reason": "内部对账"})
	if recRec.Code != http.StatusOK {
		t.Fatalf("internal reconciliation: %d %s", recRec.Code, recRec.Body.String())
	}
	recBody := decodeMap(t, recRec)
	if got, _ := recBody["internalEliminated"].(string); !decEq(got, "-10") {
		t.Fatalf("internalEliminated = %v, want -%s (内部收入抵消数据)", recBody["internalEliminated"], wantCharge)
	}
	// Enterprise reconciliation: charge 3000 vs imported cost 3000 → balanced/diff 0.
	entRec := doAPI(t, e, http.MethodPost, "/api/v2/cost-reconciliations", m5FinanceSubj, "rec-ent-1",
		map[string]any{"channel": "enterprise", "periodStart": "2026-01-01", "periodEnd": "2026-02-01", "reason": "企业底座对账"})
	if entRec.Code != http.StatusOK {
		t.Fatalf("enterprise reconciliation: %d %s", entRec.Code, entRec.Body.String())
	}
	entBody := decodeMap(t, entRec)
	if entBody["status"] != "balanced" {
		t.Fatalf("enterprise reconciliation status = %v, want balanced (%s)", entBody["status"], entRec.Body.String())
	}
	// Profits surface carries the internal elimination (analytics read).
	profit := doAPI(t, e, http.MethodGet, "/api/v2/profits?period=2026-01", m5FinanceSubj, "", nil)
	if profit.Code != http.StatusOK {
		t.Fatalf("profits: %d %s", profit.Code, profit.Body.String())
	}
	if got, _ := decodeMap(t, profit)["internalEliminated"].(string); !decEq(got, "-10") {
		t.Fatalf("profits internalEliminated = %v, want -%s", decodeMap(t, profit)["internalEliminated"], wantCharge)
	}
	// Export must not leak secrets.
	exp := doAPI(t, e, http.MethodGet, "/api/v2/export?kind=ledger&channel=open", m5FinanceSubj, "", nil)
	if exp.Code != http.StatusOK {
		t.Fatalf("export: %d %s", exp.Code, exp.Body.String())
	}
	for _, banned := range []string{"sk-tf-m5", "Bearer ", "password"} {
		if strings.Contains(exp.Body.String(), banned) {
			t.Fatalf("export leaked secret %q", banned)
		}
	}
}

// TestM5InternalBudgetInsufficient asserts the internal cost-center channel
// enforces its budget at Hold (402), records nothing, and leaves the budget
// untouched.
func TestM5InternalBudgetInsufficient(t *testing.T) {
	e := newM5Env(t)
	seedThreeChannelFixtures(t, e)
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M3.Accounts {
			if s.M3.Accounts[i].ID == "acct-internal" {
				s.M3.Accounts[i].Budget = "0.01"
				s.M3.Accounts[i].Available = "0.01"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	rec := doRaw(t, e.h, http.MethodPost, "/v1/chat/completions", m5InternalKey, "internal-budget-fail", map[string]any{
		"model": "sku-internal", "messages": []map[string]any{{"role": "user", "content": "budget"}}, "stream": false,
	})
	if rec.Code != http.StatusPaymentRequired {
		t.Fatalf("internal budget insufficient: %d %s, want 402", rec.Code, rec.Body.String())
	}
	st := readM3(t, e.st)
	if countCharges(st, "internal-budget-fail") != 0 || countUsages(st, "internal-budget-fail") != 0 {
		t.Fatalf("budget-rejected call posted consumption: charge=%d usage=%d", countCharges(st, "internal-budget-fail"), countUsages(st, "internal-budget-fail"))
	}
	if acct := accountByID(st, "acct-internal"); !decEq(acct.Budget, "0.01") || !decEq(acct.Available, "0.01") {
		t.Fatalf("budget changed on rejected call: %+v", acct)
	}
}

// TestM5EnterpriseBillJSONHasNoSecrets asserts bill responses carry no bare
// key/token/input/output/prompt/content fields (sensitive field guard).
func TestM5EnterpriseBillJSONHasNoSecrets(t *testing.T) {
	e := newM5Env(t)
	seedThreeChannelFixtures(t, e)
	if code := m5ChatCall(t, e, m5EnterpriseKey, "enterprise-sec-1", "sku-enterprise"); code != http.StatusOK {
		t.Fatalf("call: %d", code)
	}
	doAPI(t, e, http.MethodPost, "/api/v2/bills/close", m5FinanceSubj, "close-sec-1", map[string]any{"billPeriodId": "bp-ent", "reason": "月结"})
	r := doAPI(t, e, http.MethodGet, "/api/v2/bills", m5FinanceSubj, "", nil)
	if r.Code != http.StatusOK {
		t.Fatalf("list bills: %d %s", r.Code, r.Body.String())
	}
	body := r.Body.String()
	for _, banned := range []string{`"input"`, `"output"`, `"key"`, `"token"`, `"prompt"`, `"content"`} {
		if strings.Contains(body, banned) {
			t.Fatalf("bill list leaked reserved field %s: %s", banned, body)
		}
	}
	var raw map[string]any
	if err := json.Unmarshal(r.Body.Bytes(), &raw); err != nil {
		t.Fatalf("bills body not JSON: %v", err)
	}
}
