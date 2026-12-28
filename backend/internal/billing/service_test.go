package billing

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

type permissiveAuthz struct{ deny map[string]bool }

func (f *permissiveAuthz) Authorize(_ context.Context, subject, action string, _ domain.Scope, _ []string) error {
	if f.deny != nil && f.deny[subject+"/"+action] {
		return errors.New("forbidden")
	}
	return nil
}

var testNow = time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC)

func newBilling(t *testing.T, deny map[string]bool) (*store.Store, *Service, *http.ServeMux) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := New(st, &permissiveAuthz{deny: deny}, st, st, st,
		WithClock(func() time.Time { return testNow }),
		WithSubjectResolver(func(*http.Request) (string, bool) { return "fin-1", true }),
	)
	mux := http.NewServeMux()
	svc.Register(mux)
	return st, svc, mux
}

// seedM2 writes M2 floor groups/contracts into the store.
func seedM2(t *testing.T, st *store.Store, groups []domain.FloorGroup, contracts []domain.Contract) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.M2.FloorGroups = append(s.M2.FloorGroups, groups...)
		s.M2.Contracts = append(s.M2.Contracts, contracts...)
		return nil
	}); err != nil {
		t.Fatalf("seedM2: %v", err)
	}
}

// seedM4 wires raw M4 fixtures (bill period, consumption lines, guarantee fees,
// prepayments) that the close/flow consumes.
func seedM4(t *testing.T, st *store.Store, fn func(*domain.M4State)) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		fn(&s.M4)
		return nil
	}); err != nil {
		t.Fatalf("seedM4: %v", err)
	}
}

func readM4(t *testing.T, st *store.Store) domain.M4State {
	t.Helper()
	var out domain.M4State
	st.ReadM4(func(s domain.M4State) { out = s })
	return out
}

func doReq(mux *http.ServeMux, method, path, idem string, body any) *httptest.ResponseRecorder {
	var rd *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	} else {
		rd = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	if idem != "" {
		req.Header.Set("Idempotency-Key", idem)
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	return w
}

func decodeBody[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode body: %v\nbody=%s", err, w.Body.String())
	}
	return v
}

// ---- T14: two goods share a 100,000 floor; net 65,000; +8,000 fee → 补差 35,000 / 应收 108,000 ----

func TestT14CloseAndRecloseIdempotent(t *testing.T) {
	st, _, mux := newBilling(t, nil)

	seedM2(t, st, []domain.FloorGroup{{
		Metadata:       domain.Metadata{ID: "fg1", Revision: 1},
		ContractID:     "c1",
		Period:         "2026-01",
		FloorAmount:    "100000",
		ServiceItemIDs: []string{"si1", "si2"},
	}}, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}})

	period := domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1", Revision: 1}, Period: "2026-01", Channel: ChannelEnterprise, ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen}
	seedM4(t, st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, period)
		m.BillLines = append(m.BillLines,
			domain.BillLine{Metadata: domain.Metadata{ID: "ln1", Revision: 1}, LineKind: LineConsumption, ItemKey: "cons:si1", ContractID: "c1", ServiceItemID: "si1", Amount: "40000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: LineStatusPosted},
			domain.BillLine{Metadata: domain.Metadata{ID: "ln2", Revision: 1}, LineKind: LineConsumption, ItemKey: "cons:si2", ContractID: "c1", ServiceItemID: "si2", Amount: "25000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: LineStatusPosted},
		)
		m.GuaranteeFees = append(m.GuaranteeFees, domain.GuaranteeFee{Metadata: domain.Metadata{ID: "gf1", Revision: 1}, BillID: "", ContractID: "c1", ServiceItemID: "si1", Amount: "8000", CountsTowardFloor: false, PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "active"})
	})

	// First close.
	w := doReq(mux, "POST", "/api/v2/bills/close", "idem-1", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	if w.Code != http.StatusOK {
		t.Fatalf("close status=%d body=%s", w.Code, w.Body.String())
	}
	type closeResp struct {
		TaskID string                `json:"taskId"`
		Status string                `json:"status"`
		Bill   domain.SettlementBill `json:"bill"`
	}
	first := decodeBody[closeResp](t, w)
	bill := first.Bill
	if bill.NetConsumption != "65000" || bill.FloorTopUps != "35000" || bill.GuaranteeFees != "8000" || bill.TotalReceivable != "108000" {
		t.Fatalf("T14 bill wrong: net=%s floor=%s fee=%s total=%s", bill.NetConsumption, bill.FloorTopUps, bill.GuaranteeFees, bill.TotalReceivable)
	}
	if bill.Outstanding != "108000" {
		t.Fatalf("outstanding want 108000, got %s", bill.Outstanding)
	}

	// Re-close: idempotent — same bill, no new top-up lines.
	w2 := doReq(mux, "POST", "/api/v2/bills/close", "idem-2", map[string]any{"billPeriodId": "bp1", "reason": "重关"})
	if w2.Code != http.StatusOK {
		t.Fatalf("reclose status=%d body=%s", w2.Code, w2.Body.String())
	}
	type recloseResp struct {
		TaskID string                `json:"taskId"`
		Status string                `json:"status"`
		Bill   domain.SettlementBill `json:"bill"`
	}
	second := decodeBody[recloseResp](t, w2)
	if second.Bill.TotalReceivable != "108000" {
		t.Fatalf("reclose total drifted to %s", second.Bill.TotalReceivable)
	}
	topUpCount := 0
	for _, ln := range readM4(t, st).BillLines {
		if ln.LineKind == LineFloorTopUp {
			topUpCount++
		}
	}
	if topUpCount != 1 {
		t.Fatalf("re-close must not add new floor top-up lines: got %d", topUpCount)
	}
}

// ---- T19 三渠道月结账单独立可追踪 ----

func TestT19ThreeChannelBillsIndependent(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	seedM2(t, st, nil, []domain.Contract{
		{Metadata: domain.Metadata{ID: "c-open"}, CustomerID: "cust-open", Status: "active"},
		{Metadata: domain.Metadata{ID: "c-internal"}, CustomerID: "cust-internal", Status: "active"},
		{Metadata: domain.Metadata{ID: "c-ent"}, CustomerID: "cust-ent", Status: "active"},
	})
	seedM4(t, st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods,
			domain.BillPeriod{Metadata: domain.Metadata{ID: "bp-open"}, Period: "2026-01", Channel: ChannelOpen, ContractID: "c-open", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen},
			domain.BillPeriod{Metadata: domain.Metadata{ID: "bp-int"}, Period: "2026-01", Channel: ChannelInternal, ContractID: "c-internal", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen},
			domain.BillPeriod{Metadata: domain.Metadata{ID: "bp-ent"}, Period: "2026-01", Channel: ChannelEnterprise, ContractID: "c-ent", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen},
		)
		for _, p := range []struct{ cid, si, amt string }{
			{"c-open", "si-open", "1000"}, {"c-internal", "si-int", "2000"}, {"c-ent", "si-ent", "3000"},
		} {
			m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln" + p.si}, LineKind: LineConsumption, ItemKey: "cons" + p.si, ContractID: p.cid, ServiceItemID: p.si, Amount: p.amt, Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: LineStatusPosted})
		}
	})
	for _, bp := range []string{"bp-open", "bp-int", "bp-ent"} {
		w := doReq(mux, "POST", "/api/v2/bills/close", "ik-"+bp, map[string]any{"billPeriodId": bp, "reason": "月结"})
		if w.Code != http.StatusOK {
			t.Fatalf("close %s status=%d body=%s", bp, w.Code, w.Body.String())
		}
	}
	bills := readM4(t, st).Bills
	if len(bills) != 3 {
		t.Fatalf("want 3 channel bills, got %d", len(bills))
	}
	totals := map[string]string{}
	for _, b := range bills {
		totals[b.Channel] = b.TotalReceivable
	}
	if totals[ChannelOpen] != "1000" || totals[ChannelInternal] != "2000" || totals[ChannelEnterprise] != "3000" {
		t.Fatalf("channel totals wrong: %v", totals)
	}
}

// ---- R5 核销：预付款/余额/收款，禁止重复扣款，支付与开票分离 ----

func TestPaymentNettingDuplicateAndInsufficient(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	seedM2(t, st, nil, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}})
	seedM4(t, st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", Channel: ChannelEnterprise, ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen})
		m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln1"}, LineKind: LineConsumption, ItemKey: "cons1", ContractID: "c1", ServiceItemID: "si1", Amount: "50000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: LineStatusPosted})
		m.Prepayments = append(m.Prepayments, domain.Prepayment{Metadata: domain.Metadata{ID: "pre1"}, ContractID: "c1", Amount: "10000", Consumed: "0", Balance: "10000", Currency: "CNY", Status: "active"})
	})
	doReq(mux, "POST", "/api/v2/bills/close", "ik-close", map[string]any{"billPeriodId": "bp1", "reason": "月结"})

	billID := readM4(t, st).Bills[0].ID

	// cash received 20000 → receivedApplied 20000.
	w := doReq(mux, "POST", "/api/v2/bills/"+billID+"/payments", "ik-p1", map[string]any{"paymentKind": "cash", "amount": "20000", "businessKey": "bk-1", "reason": "收款"})
	if w.Code != http.StatusOK {
		t.Fatalf("pay status=%d body=%s", w.Code, w.Body.String())
	}
	// 同一 businessKey 再次支付 → 禁止重复扣款 (409)。
	w = doReq(mux, "POST", "/api/v2/bills/"+billID+"/payments", "ik-p2", map[string]any{"paymentKind": "cash", "amount": "1", "businessKey": "bk-1", "reason": "重复"})
	if w.Code != http.StatusConflict {
		t.Fatalf("duplicate pay want 409, got %d body=%s", w.Code, w.Body.String())
	}
	// prepayment 超余额 → 402。
	w = doReq(mux, "POST", "/api/v2/bills/"+billID+"/payments", "ik-p3", map[string]any{"paymentKind": "prepayment", "amount": "12000", "businessKey": "bk-2", "reason": "预付款"})
	if w.Code != http.StatusPaymentRequired {
		t.Fatalf("insufficient prepay want 402, got %d body=%s", w.Code, w.Body.String())
	}
	// prepayment 8000 OK → prepay balance 2000。
	w = doReq(mux, "POST", "/api/v2/bills/"+billID+"/payments", "ik-p4", map[string]any{"paymentKind": "prepayment", "amount": "8000", "businessKey": "bk-3", "reason": "预付款"})
	if w.Code != http.StatusOK {
		t.Fatalf("prepay status=%d body=%s", w.Code, w.Body.String())
	}

	got := readM4(t, st)
	var bill domain.SettlementBill
	for _, b := range got.Bills {
		if b.ID == billID {
			bill = b
		}
	}
	if bill.ReceivedApplied != "20000" || bill.PrepaidApplied != "8000" {
		t.Fatalf("applied wrong: received=%s prepaid=%s", bill.ReceivedApplied, bill.PrepaidApplied)
	}
	if bill.Outstanding != "22000" {
		t.Fatalf("outstanding want 22000 (50000-20000-8000), got %s", bill.Outstanding)
	}
	var prepay domain.Prepayment
	for _, p := range got.Prepayments {
		if p.ID == "pre1" {
			prepay = p
		}
	}
	if prepay.Balance != "2000" || prepay.Consumed != "8000" {
		t.Fatalf("prepay wrong: balance=%s consumed=%s", prepay.Balance, prepay.Consumed)
	}
}

func TestInvoiceAndPaymentStatusSeparation(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	seedM2(t, st, nil, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}})
	seedM4(t, st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", Channel: ChannelEnterprise, ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen})
		m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln1"}, LineKind: LineConsumption, ItemKey: "cons1", ContractID: "c1", ServiceItemID: "si1", Amount: "100000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: LineStatusPosted})
	})
	doReq(mux, "POST", "/api/v2/bills/close", "ik", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	billID := readM4(t, st).Bills[0].ID

	// 开票（未收款）：金额 100000，税率 6% → 税额 6000。
	w := doReq(mux, "POST", "/api/v2/bills/"+billID+"/invoices", "ik-inv", map[string]any{"amount": "100000", "taxRate": "0.06", "reason": "开票"})
	if w.Code != http.StatusOK {
		t.Fatalf("invoice status=%d body=%s", w.Code, w.Body.String())
	}
	inv := decodeBody[domain.BillInvoice](t, w)
	if inv.Status != "issued" || inv.TaxAmount != "6000" {
		t.Fatalf("invoice wrong: %+v", inv)
	}
	// 收款之后再开一张发票，二者状态独立。
	doReq(mux, "POST", "/api/v2/bills/"+billID+"/payments", "ik-pay", map[string]any{"paymentKind": "cash", "amount": "50000", "businessKey": "bk-1", "reason": "收款"})
	got := readM4(t, st)
	if len(got.BillInvoices) != 1 || len(got.BillPayments) != 1 {
		t.Fatalf("invoice/payment status must stay separate: invoices=%d payments=%d", len(got.BillInvoices), len(got.BillPayments))
	}

	// 查询端点：GET /payments 与 GET /invoices 按 billId 过滤。
	for _, p := range []string{"/api/v2/payments?billId=" + billID, "/api/v2/invoices?billId=" + billID} {
		w := doReq(mux, "GET", p, "", nil)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), billID) {
			t.Fatalf("query %s failed: %d %s", p, w.Code, w.Body.String())
		}
	}
}

func TestAdjustmentAndLateAdjustmentDonotRewriteHistory(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	seedM2(t, st, nil, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}})
	seedM4(t, st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", Channel: ChannelEnterprise, ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen})
		m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln1"}, LineKind: LineConsumption, ItemKey: "cons1", ContractID: "c1", ServiceItemID: "si1", Amount: "100000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: LineStatusPosted})
	})
	doReq(mux, "POST", "/api/v2/bills/close", "ik", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	billID := readM4(t, st).Bills[0].ID

	// 合同调整（credit -1000）。
	w := doReq(mux, "POST", "/api/v2/bills/"+billID+"/adjustments", "ik-adj", map[string]any{"adjustmentType": "credit", "amount": "-1000", "reason": "退款"})
	if w.Code != http.StatusOK {
		t.Fatalf("adjust status=%d body=%s", w.Code, w.Body.String())
	}
	afterAdj := readM4(t, st).Bills[0]
	if afterAdj.TotalReceivable != "99000" {
		t.Fatalf("after credit want 99000, got %s", afterAdj.TotalReceivable)
	}
	historyTotal := afterAdj.TotalReceivable

	// 末期调整（迟到用量退款 -500，引用原行 ln1）不改历史关账总额。
	w = doReq(mux, "POST", "/api/v2/bills/"+billID+"/late-adjustments", "ik-late", map[string]any{"kind": "refund", "amount": "-500", "refLineId": "ln1", "reason": "末期调整"})
	if w.Code != http.StatusOK {
		t.Fatalf("late adjust status=%d body=%s", w.Code, w.Body.String())
	}
	got := readM4(t, st)
	if len(got.FinalPeriodAdjustments) != 1 || len(got.LateAdjustments) != 1 {
		t.Fatalf("late/final adjustment tickets not written")
	}
	for i := range got.FinalPeriodAdjustments {
		if got.FinalPeriodAdjustments[i].RefLineID != "ln1" {
			t.Fatalf("final period adjustment must reference original line")
		}
	}
	// 末期调整不改历史关账 TotalReceivable；差额入调整期（Outstanding）。
	if got.Bills[0].TotalReceivable != historyTotal {
		t.Fatalf("historical close total rewritten by late-adjustment: was %s now %s", historyTotal, got.Bills[0].TotalReceivable)
	}
	if got.Bills[0].Outstanding != "98500" {
		t.Fatalf("outstanding after late-adj want 98500 (99000-500), got %s", got.Bills[0].Outstanding)
	}
}

// ---- 底座对账：差异/缺成本未知不填零/暂估/内部抵消 ----

func TestReconciliationDiffUnknownProvisionalInternalEliminated(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	// M1: two charged deliveries (d1 with 3000, d2 with 2000).
	st.Mutate(func(s *store.State) error {
		s.M1.TrialRentCosts = []domain.TrialRentCost{
			{Metadata: domain.Metadata{ID: "chg1"}, DeliveryID: "d1", Kind: "rent", Amount: "3000", Currency: "CNY", From: "2026-01-01", To: "2026-02-01"},
			{Metadata: domain.Metadata{ID: "chg2"}, DeliveryID: "d2", Kind: "rent", Amount: "2000", Currency: "CNY", From: "2026-01-01", To: "2026-02-01"},
		}
		// 内部渠道已扣内部收入。
		s.M3.AccountLedgers = []domain.AccountLedgerEntry{{Metadata: domain.Metadata{ID: "lgr1"}, AccountID: "a-int", Channel: ChannelInternal, Kind: "debit", Amount: "-9000", Status: "posted"}}
		return nil
	})
	// M4 cost sources: d1 cost 3000 (balanced), d3 cost 500 (provisional, no charge).
	seedM4(t, st, func(m *domain.M4State) {
		m.CostSources = []domain.CostSource{
			{Metadata: domain.Metadata{ID: "cs1"}, SourceKind: "lease", SourceID: "doc-1", DeliveryID: "d1", Amount: "3000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "imported"},
			{Metadata: domain.Metadata{ID: "cs3"}, SourceKind: "lease", SourceID: "doc-3", DeliveryID: "d3", Amount: "500", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "imported"},
		}
	})

	w := doReq(mux, "POST", "/api/v2/cost-reconciliations", "ik-rec", map[string]any{"channel": ChannelInternal, "periodStart": "2026-01-01", "periodEnd": "2026-02-01", "reason": "对账"})
	if w.Code != http.StatusOK {
		t.Fatalf("reconcile status=%d body=%s", w.Code, w.Body.String())
	}
	rec := decodeBody[domain.CostReconciliation](t, w)
	if rec.Status != RecUnbalanced {
		t.Fatalf("want unbalanced, got %s", rec.Status)
	}
	kinds := map[string]domain.CostReconciliationItem{}
	for _, it := range rec.Items {
		kinds[it.Kind] = it
	}
	// d2 has charge but no cost → 未知 (not zero).
	d2, ok := kinds["unknown"]
	if !ok || d2.Diff != "unknown" || d2.ActualAmount != "" {
		t.Fatalf("d2 must be unknown with no fabricated zero: %+v", kinds)
	}
	// d3 cost without charge → 暂估.
	if d3, ok := kinds["provisional"]; !ok || d3.Diff != "provisional" {
		t.Fatalf("d3 must be provisional: %+v", kinds)
	}
	// internal eliminated -9000.
	if rec.InternalEliminated != "-9000" {
		t.Fatalf("internalEliminated want -9000, got %s", rec.InternalEliminated)
	}

	// GET lists the stored reconciliation.
	w = doReq(mux, "GET", "/api/v2/cost-reconciliations?channel=internal", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("get reconciliations status=%d", w.Code)
	}
	list := decodeBody[struct {
		Items []domain.CostReconciliation `json:"items"`
	}](t, w)
	if len(list.Items) != 1 {
		t.Fatalf("want 1 stored reconciliation, got %d", len(list.Items))
	}
}

// ---- 权限 / 403：admin 无隐式财务权、动作分授 ----

func TestAuthzForbidden(t *testing.T) {
	st, _, mux := newBilling(t, map[string]bool{"fin-1/bill.close": true})
	seedM4(t, st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", Channel: ChannelEnterprise, ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen})
	})
	w := doReq(mux, "POST", "/api/v2/bills/close", "ik", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	if w.Code != http.StatusForbidden {
		t.Fatalf("want 403, got %d body=%s", w.Code, w.Body.String())
	}
}

func TestListAndGetBillEndpoints(t *testing.T) {
	st, _, mux := newBilling(t, nil)
	seedM2(t, st, nil, []domain.Contract{{Metadata: domain.Metadata{ID: "c1"}, CustomerID: "ent-1", Status: "active"}})
	seedM4(t, st, func(m *domain.M4State) {
		m.BillPeriods = append(m.BillPeriods, domain.BillPeriod{Metadata: domain.Metadata{ID: "bp1"}, Period: "2026-01", Channel: ChannelEnterprise, ContractID: "c1", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: PeriodOpen})
		m.BillLines = append(m.BillLines, domain.BillLine{Metadata: domain.Metadata{ID: "ln1"}, LineKind: LineConsumption, ItemKey: "cons1", ContractID: "c1", ServiceItemID: "si1", Amount: "100000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: LineStatusPosted})
	})
	doReq(mux, "POST", "/api/v2/bills/close", "ik", map[string]any{"billPeriodId": "bp1", "reason": "月结"})
	billID := readM4(t, st).Bills[0].ID

	w := doReq(mux, "GET", "/api/v2/bills", "", nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), billID) {
		t.Fatalf("list bills failed: %d %s", w.Code, w.Body.String())
	}
	w = doReq(mux, "GET", "/api/v2/bills/"+billID, "", nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "lines") {
		t.Fatalf("get bill failed: %d %s", w.Code, w.Body.String())
	}
	w = doReq(mux, "GET", "/api/v2/bills/does-not-exist", "", nil)
	if w.Code != http.StatusNotFound {
		t.Fatalf("missing bill want 404, got %d", w.Code)
	}
}
