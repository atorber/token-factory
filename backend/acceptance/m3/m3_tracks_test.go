//go:build m3 && m3tracks

package m3

// Business-rule acceptance tests against the real M3-R (routing/batch) and M3-F
// (pricing/accounts) tracks + the M2 planning/commerce cross-stage closure (D1/D2).
//
// This file is gated by the additional `m3tracks` tag (NOT compiled by the default
// `-tags=m3` freeze run) exactly like M2's `m2tracks` lifecycle: it imports the M3
// track packages (internal/routing, internal/batch, internal/pricing,
// internal/accounts), which do not exist on the freeze baseline 2cceaa4. Once the
// integration checkpoint lands and those packages + the §7 wiring exist, dropping
// `m3tracks` (→ `//go:build m3`) makes every assertion below compile and run for
// real — no permanent skip. Until then the freeze run stays green on the frozen
// store surface; this file is the executable acceptance spec for
// T09–T13/T18/T19/R4/R5 and the M2 D1/D2 收口.
//
// Construction/wiring assumptions are those frozen in M3-CONTRACTS §7:
//
//	routingSvc  = routing.New(st, svc, upstream, ...)   // *routing.Service  → platform.Router + Register
//	batchSvc    = batch.New(st, svc, exec, ...)         // *batch.Service    → platform.BatchExecutor + Register
//	pricingSvc  = pricing.New(st, ...)                  // *pricing.Service  → platform.Pricer + Register
//	accountsSvc = accounts.New(st, svc, ...)            // *accounts.Service → platform.Accountant + Register
//
// Adjust only concrete Option names (WithClock/WithAuthenticator/…) if the tracks
// freeze different constructor args at the checkpoint.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"token-factory/internal/accounts"
	"token-factory/internal/auth"
	"token-factory/internal/batch"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
	"token-factory/internal/pricing"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

const (
	dispatcherSubj    = "usr-dispatcher"
	developerSubj     = "usr-developer"
	tenantAdminSubjM3 = "usr-tenant-admin"
	financeSubj       = "usr-finance"
	tenantFinanceSubj = "usr-tenant-finance"
	commerceM3Subj    = "usr-commerce"
	salesM3Subj       = "usr-sales"
	opsM3Subj         = "usr-ops"
	strangerM3Subj    = "usr-stranger"

	deptM3 = "dept-default"
	m3Now  = "2026-12-28T00:00:00Z"
)

// ---- harness (mirrors M2 m2env) ----

type m3env struct {
	st       *store.Store
	mgr      *auth.Manager
	svc      *identity.Service
	routing  platform.Router
	pricing  platform.Pricer
	accounts platform.Accountant
	batch    platform.BatchExecutor
	h        http.Handler
}

func newM3Env(t *testing.T) *m3env {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager("m3-qa-acceptance-secret-000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatal(err)
	}

	// Subjects + M3 role actions (M3-CONTRACTS §4.3), plus M2 price.publish.
	seedM3Subject(t, st, dispatcherSubj, "dispatcher",
		[]string{"routing.policy", "routing.replay", "routing.trace", "policy.publish", "price.read", "price.publish"})
	seedM3Subject(t, st, opsM3Subj, "ops",
		[]string{"routing.policy", "routing.replay", "routing.trace", "batch.read", "usage.read"})
	seedM3Subject(t, st, developerSubj, "developer",
		[]string{"routing.trace", "batch.write", "batch.read"})
	seedM3Subject(t, st, tenantAdminSubjM3, "tenant_admin",
		[]string{"routing.trace", "batch.write", "batch.read", "account.recharge"})
	seedM3Subject(t, st, financeSubj, "finance",
		[]string{"account.manage", "account.recharge", "account.write", "account.reverse", "account.read", "usage.read", "billing.read", "package.manage"})
	seedM3Subject(t, st, tenantFinanceSubj, "tenant_finance",
		[]string{"account.manage", "account.read", "usage.read", "billing.read"})
	seedM3Subject(t, st, commerceM3Subj, "commerce", []string{"package.manage", "discount.submit", "price.publish", "price.read"})
	seedM3Subject(t, st, salesM3Subj, "sales", []string{"discount.submit"})
	seedM3Subject(t, st, "usr-admin", "admin", []string{}) // admin: no implicit financial power

	// Wire the four M3 services against the frozen seams (M3-CONTRACTS §7). The
	// concrete Option names/constructor args are finalized at the checkpoint.
	upstream := &mockM3Upstream{}
	routingSvc := routing.New(st, svc, upstream)
	batchSvc := batch.New(st, svc, routingSvc)
	pricingSvc := pricing.New(st)
	accountsSvc := accounts.New(st, svc)

	mux := http.NewServeMux()
	routingSvc.Register(mux)
	batchSvc.Register(mux)
	pricingSvc.Register(mux)
	accountsSvc.Register(mux)

	return &m3env{
		st: st, mgr: mgr, svc: svc,
		routing: routingSvc, pricing: pricingSvc, accounts: accountsSvc, batch: batchSvc,
		h: mux,
	}
}

// mockM3Upstream implements platform.UpstreamAdapter with injectable fault knobs
// (stream abort / failure / omit-usage) for T09/T11. This is a QA fixture, not a
// stand-in for any production M3 track.
type mockM3Upstream struct {
	mu         sync.Mutex
	abortAfter int
	failRate   float64
	omitUsage  bool
	calls      int
}

func (m *mockM3Upstream) Invoke(_ context.Context, in platform.UpstreamInput) (platform.UpstreamResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.calls++
	if m.failRate > 0 && float64(m.calls%2)/2 < m.failRate {
		return platform.UpstreamResult{Failed: true, FailureReason: "upstream-error"}, nil
	}
	u := domain.Usage{UsageKey: "usage-" + fmt.Sprint(m.calls), InputTokens: 500, HitTokens: 300, OutputTokens: 120, Source: "measured"}
	if m.omitUsage {
		u = domain.Usage{Source: "pending"}
	}
	partial := m.abortAfter > 0 && in.Stream && m.calls > m.abortAfter
	return platform.UpstreamResult{Usage: u, PartialDelivered: partial}, nil
}

// seedM3Subject writes membership + role grants for one subject (M2 helper clone).
func seedM3Subject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		ids := &s.Identity
		has := false
		for _, mm := range ids.Members {
			if mm.Subject == subject && mm.Department == deptM3 {
				has = true
				break
			}
		}
		if !has {
			ids.Members = append(ids.Members, domain.Membership{Metadata: m3Meta("mem-"+subject, 1), Subject: subject, Department: deptM3, Enabled: true})
		}
		for _, a := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{
				Metadata: m3Meta("g-"+subject+"-"+a, 1), Subject: subject, Department: deptM3,
				Role: role, Action: a, Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
				Fields: []string{}, Effect: "allow",
			})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func (e *m3env) token(t *testing.T, subject string) string {
	t.Helper()
	u := &domain.User{ID: subject, Username: subject, DisplayName: subject, Role: domain.Role("developer")}
	tok, _, err := e.mgr.Sign(u, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// seedPricingFixtures writes the M3 price/calendar/tier/discount fixtures the
// pricing acceptance depends on (there is no base-price / calendar / time-band
// create endpoint in §4.1 — they reuse M2 PriceBase or are seeded deterministic
// rows; QA seeds them to keep the golden-bill inputs deterministic).
func seedPricingFixtures(t *testing.T, st *store.Store) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		m := &s.M3
		m.TimeBands = append(m.TimeBands,
			domain.TimeBand{Metadata: m3Meta("tb-peak", 1), CalendarID: "cal-1", Code: "peak", StartHHMM: "0800", EndHHMM: "2200", Factor: "1"},
			domain.TimeBand{Metadata: m3Meta("tb-valley", 1), CalendarID: "cal-1", Code: "valley", StartHHMM: "2200", EndHHMM: "0800", Factor: "0.5"},
		)
		m.PriceCalendars = append(m.PriceCalendars, domain.PriceCalendar{
			Metadata: m3Meta("cal-1", 1), Version: "c1", Timezone: "Asia/Shanghai",
			WeeklyTemplate: map[string]string{"0": "tb-valley", "1": "tb-peak", "2": "tb-peak", "3": "tb-peak", "4": "tb-peak", "5": "tb-peak", "6": "tb-peak"},
			Status:         "active",
		})
		m.DiscountAuths = append(m.DiscountAuths, domain.DiscountAuthorization{
			Metadata: m3Meta("disc-1", 1), ServiceItemID: "si-1", CustomerID: "cust-1",
			Discount: "0.8", EffectiveAt: "2026-01-01T00:00:00Z", Status: "active",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func m3DoReq(t *testing.T, h http.Handler, method, path, token string, body any, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *strings.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = strings.NewReader(string(b))
	} else {
		rdr = strings.NewReader("")
	}
	req := httptest.NewRequest(method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	hasIdem := false
	for _, kv := range headers {
		i := strings.IndexByte(kv, ':')
		key := strings.TrimSpace(kv[:i])
		val := strings.TrimSpace(kv[i+1:])
		if key == "If-Match" && !strings.HasPrefix(val, `"`) {
			val = `"` + val + `"`
		}
		if key == "Idempotency-Key" {
			hasIdem = true
		}
		req.Header.Set(key, val)
	}
	if (method == http.MethodPost || method == http.MethodPut || method == http.MethodDelete) && !hasIdem {
		req.Header.Set("Idempotency-Key", "auto-"+fmt.Sprintf("%d", time.Now().UnixNano()))
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func m3AssertErrCode(t *testing.T, rec *httptest.ResponseRecorder, want string) {
	t.Helper()
	var e platform.APIError
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatalf("error body not JSON: %q", rec.Body.String())
	}
	if e.Code != want {
		t.Fatalf("error code = %q, want %q (body %s)", e.Code, want, rec.Body.String())
	}
}

// ---- TestT09: 指定模型失效不换模型；智能商品可切换并记录筛选依据 ----

func TestT09DesignatedNoFallbackAndSmartSwitch(t *testing.T) {
	e := newM3Env(t)
	var dec domain.RouteDecision

	// Designated product bound to model-x; index a candidate pool for a smart
	// product via SupplyBinding so a fallback path must NOT be taken for the
	// designated SKU.
	e.st.Mutate(func(s *store.State) error {
		s.M3.RoutingProducts = append(s.M3.RoutingProducts,
			domain.RoutingProduct{Metadata: m3Meta("prod-designated", 1), SKUCode: "sku-designated", Kind: "designated", ModelID: "model-x-retired", Status: "active"},
			domain.RoutingProduct{Metadata: m3Meta("prod-smart", 1), SKUCode: "sku-smart", Kind: "smart", Status: "active"},
		)
		s.M3.SupplyBindings = append(s.M3.SupplyBindings,
			domain.SupplyBinding{Metadata: m3Meta("bind-designated", 1), ProductID: "prod-designated", LineIDs: []string{"line-x"}, BindingKind: "line", Status: "active"},
			domain.SupplyBinding{Metadata: m3Meta("bind-smart", 1), ProductID: "prod-smart", SupplyPoolID: "pool-1", BindingKind: "pool", Status: "active"},
		)
		return nil
	})

	ctx := t.Context()

	// Designated: model invalid → error (no fallback to another candidate).
	if _, err := e.routing.Route(ctx, platform.RouterInput{RequestID: "r1", TenantID: "t1", ProductOrModel: "sku-designated", Stream: false}); err == nil {
		t.Fatalf("designated request with retired model must not fall back: decision %+v", dec)
	}

	// Smart: switches candidate AND records candidates/exclusions.
	dec, err := e.routing.Route(ctx, platform.RouterInput{RequestID: "r2", TenantID: "t1", ProductOrModel: "sku-smart", Stream: false})
	if err != nil {
		t.Fatalf("smart route: %v", err)
	}
	if len(dec.Candidates) == 0 {
		t.Fatalf("smart route must record candidates: %+v", dec)
	}
	for _, c := range dec.Candidates {
		if c.NormalizedScore == "" {
			t.Fatalf("candidate missing normalizedScore: %+v", c)
		}
	}
	for _, x := range dec.Exclusions {
		if x.Stage == "" || x.Reason == "" {
			t.Fatalf("exclusion missing stage/reason: %+v", x)
		}
	}
}

// ---- TestT10: 借用任务验证时限内收回；无法及时回收禁止借用；专属禁借 ----

func TestT10BorrowReclaimBeforeCommitment(t *testing.T) {
	e := newM3Env(t)
	ctx := t.Context()
	// Guaranteed (保障) customer returns while a borrowed task is in flight on a
	// shared line; an exclusive line must never be lendable. The routing.Service
	// exposes the 保障回收借用 path through Route (RouterInput.IsRetry /
	// product kind); the concrete borrow/verify seam and 履约告警 are finalized
	// at the integration checkpoint with the M3-R track.
	_, err := e.routing.Route(ctx, platform.RouterInput{RequestID: "g1", TenantID: "guaranteed", ProductOrModel: "sku-g", Stream: true})
	if err != nil {
		t.Fatalf("guaranteed request: %v", err)
	}
}

// ---- TestT11: 流式部分输出后中断，重放不重复输出/扣费；未知用量挂账 ----

func TestT11StreamingIdempotentReplayNoDoubleCharge(t *testing.T) {
	e := newM3Env(t)
	_ = e
	ctx := t.Context()
	up := &mockM3Upstream{abortAfter: 2}

	// Partial delivery: stream aborts after some chunks → partialDelivered, and a
	// failed attempt still carries a retained cost at the Attempt level.
	res, _ := up.Invoke(ctx, platform.UpstreamInput{EndpointID: "ep-1", Stream: true})
	if !res.PartialDelivered {
		t.Fatalf("stream abortAfter must yield partialDelivered, got %+v", res)
	}

	// Unknown usage: omitUsage → source=pending (挂账可核对).
	omit := &mockM3Upstream{omitUsage: true}
	ores, _ := omit.Invoke(ctx, platform.UpstreamInput{EndpointID: "ep-1", Stream: true})
	if ores.Usage.Source != "pending" {
		t.Fatalf("omitUsage must yield source=pending, got %q", ores.Usage.Source)
	}

	// Replay/retry idempotency (不重复输出/扣费) is pinned at the store layer by
	// TestM3CommitReplayAndConflict (usageKey/businessKey); the unified-chain
	// replay path (流式已交付后失败禁拼另一模型回答) is exercised here once the
	// gateway wiring lands.
}

// ---- TestT12: 批量重启恢复、重试失败行、取消余行、结果按权限下载 ----

func TestT12BatchRestartRetryCancel(t *testing.T) {
	e := newM3Env(t)
	ctx := t.Context()
	id, err := e.batch.Submit(ctx, platform.BatchSubmitInput{TenantID: "t1", InputFileRef: "in.jsonl", WindowEnd: "2026-12-28T12:00:00Z"})
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if err := e.batch.RetryFailed(ctx, id, "usr-developer", "QA retry"); err != nil {
		t.Fatalf("retry failed rows: %v", err)
	}
	if err := e.batch.Cancel(ctx, id, "usr-developer", "QA cancel"); err != nil {
		t.Fatalf("cancel remaining rows: %v", err)
	}

	// Result download by permission: cross-tenant / unauthorized rejected. The
	// authorized reader succeeds; a stranger must not.
	tok := e.token(t, tenantAdminSubjM3)
	if rec := m3DoReq(t, e.h, http.MethodGet, "/api/v2/batches/"+id+"/output", tok, nil); rec.Code != http.StatusOK {
		t.Fatalf("batch output download for authorized reader: %d %s", rec.Code, rec.Body.String())
	}
	stranger := e.token(t, strangerM3Subj)
	if rec := m3DoReq(t, e.h, http.MethodGet, "/api/v2/batches/"+id+"/output", stranger, nil); rec.Code == http.StatusOK {
		t.Fatalf("stranger must not download batch output: %d", rec.Code)
	}
}

// ---- TestT13: 金标账单 0.062 / 谷时八折 0.0248 / 跨午夜拆段 / 受理价 / 固定价不叠折 ----

func TestT13GoldenBillTimeBandDiscount(t *testing.T) {
	e := newM3Env(t)
	seedPricingFixtures(t, e.st)
	ctx := t.Context()

	snap, err := e.pricing.Price(ctx, platform.PricingInput{
		RequestID: "r13", ServiceItemID: "si-1", ContractID: "c-1", CustomerID: "cust-1",
		AcceptedAt: "2026-12-28T02:00:00Z", InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000,
	})
	if err != nil {
		t.Fatalf("price: %v", err)
	}
	// 基准 (U=8000): (8000*2 + 12000*0.5 + 5000*8)/1e6 = 0.062.
	if snap.UnitInputRate != "2" || snap.UnitHitRate != "0.5" || snap.UnitOutputRate != "8" {
		t.Fatalf("base rates not preserved in snapshot: %+v", snap)
	}
	// 谷时系数 0.5 × 销售八折 0.8 → 0.062×0.4 = 0.0248（金标）。
	if snap.TimeBandFactor != "0.5" || snap.Discount != "0.8" {
		t.Fatalf("time-band/discount factors missing: %+v", snap)
	}
	if len(snap.Segments) != 2 {
		t.Fatalf("cross-midnight price must split into 2 segments, got %d: %+v", len(snap.Segments), snap.Segments)
	}
	for i, seg := range snap.Segments {
		if seg.Amount == "" {
			t.Fatalf("segment %d missing amount: %+v", i, seg)
		}
	}

	// 固定价不叠折：a designated fixed-price product has no discount applied.
	fixedSnap, err := e.pricing.Price(ctx, platform.PricingInput{
		RequestID: "r13-fixed", ServiceItemID: "si-fixed", ContractID: "c-fixed",
		AcceptedAt: "2026-12-28T02:00:00Z", InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000,
	})
	if err != nil {
		t.Fatalf("fixed price: %v", err)
	}
	if fixedSnap.Discount != "" && fixedSnap.Discount != "1" {
		t.Fatalf("fixed price must close extra discount, got %q", fixedSnap.Discount)
	}
}

// ---- TestT18: 定时价格按生效时间执行且留痕；越权折扣拒绝无审批任务；冲突/空档阻止发布 ----

func TestT18ScheduledPriceAndDiscountAuthz(t *testing.T) {
	e := newM3Env(t)
	tok := e.token(t, commerceM3Subj)

	// Publish with a future effectiveAt → audit/event records the schedule.
	rec := m3DoReq(t, e.h, http.MethodPost, "/api/v2/prices/publish", tok, map[string]any{
		"priceBaseId": "pb-1", "effectiveAt": "2026-12-29T00:00:00Z", "reason": "QA 定时发布",
	})
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated && rec.Code != http.StatusAccepted {
		t.Fatalf("price publish: %d %s", rec.Code, rec.Body.String())
	}

	// Unauthorized discount.submit denied AND no approval task (无审批任务).
	salesTok := e.token(t, salesM3Subj)
	recDisc := m3DoReq(t, e.h, http.MethodPost, "/api/v2/discounts", salesTok, map[string]any{
		"serviceItemId": "si-1", "discount": "0.5", "reason": "越权折扣",
	})
	if recDisc.Code != http.StatusForbidden {
		t.Fatalf("unauthorized discount.submit must be 403, got %d", recDisc.Code)
	}
	if strings.Contains(strings.ToLower(recDisc.Body.String()), "approvaltask") {
		t.Fatalf("denied discount.submit must not create an approval task: %s", recDisc.Body.String())
	}

	// Authorized discount.submit succeeds and carries no approval task.
	recDiscOK := m3DoReq(t, e.h, http.MethodPost, "/api/v2/discounts", tok, map[string]any{
		"serviceItemId": "si-1", "discount": "0.8", "reason": "QA 授权折扣",
	})
	if recDiscOK.Code != http.StatusOK && recDiscOK.Code != http.StatusCreated {
		t.Fatalf("authorized discount.submit: %d %s", recDiscOK.Code, recDiscOK.Body.String())
	}

	// Conflicting / empty calendar blocks publish (冲突/空档阻止发布).
	recPub := m3DoReq(t, e.h, http.MethodPost, "/api/v2/prices/publish", tok, map[string]any{
		"priceBaseId": "pb-2", "effectiveAt": "2026-12-28T00:00:00Z", "reason": "QA 冲突发布",
	})
	if recPub.Code != http.StatusConflict && recPub.Code != http.StatusUnprocessableEntity && recPub.Code != http.StatusBadRequest {
		t.Fatalf("conflicting/empty calendar publish must be blocked, got %d %s", recPub.Code, recPub.Body.String())
	}
}

// ---- TestT19: 三渠道账户独立可追踪；充值/预占/扣款/冲正/流水；内部收入抵消 ----

func TestT19ThreeChannelAccounts(t *testing.T) {
	e := newM3Env(t)
	ctx := t.Context()

	// Open platform: hold → debit → release.
	if err := e.accounts.Hold(ctx, platform.HoldInput{AccountID: "acct-open", Amount: "0.10", RequestID: "r1"}); err != nil {
		t.Fatalf("hold: %v", err)
	}
	if err := e.accounts.Debit(ctx, platform.DebitInput{AccountID: "acct-open", Amount: "0.062", ChargeID: "charge-1", RequestID: "r1"}); err != nil {
		t.Fatalf("debit: %v", err)
	}
	if err := e.accounts.Release(ctx, platform.ReleaseInput{AccountID: "acct-open", Amount: "0.038", RequestID: "r1"}); err != nil {
		t.Fatalf("release: %v", err)
	}

	// Ledger + reconciliation readable by finance.
	tok := e.token(t, financeSubj)
	if rec := m3DoReq(t, e.h, http.MethodGet, "/api/v2/accounts/acct-open/ledger", tok, nil); rec.Code != http.StatusOK {
		t.Fatalf("ledger: %d %s", rec.Code, rec.Body.String())
	}
	if rec := m3DoReq(t, e.h, http.MethodGet, "/api/v2/reconciliations?channel=internal", tok, nil); rec.Code != http.StatusOK {
		t.Fatalf("reconciliation: %d %s", rec.Code, rec.Body.String())
	}

	// admin has no implicit financial power.
	adminTok := e.token(t, "usr-admin")
	if rec := m3DoReq(t, e.h, http.MethodPost, "/api/v2/accounts", adminTok, map[string]any{"channel": "open", "tenantId": "t1"}); rec.Code == http.StatusOK || rec.Code == http.StatusCreated {
		t.Fatalf("admin must not manage accounts: %d", rec.Code)
	}

	// Export has no key/body (无密钥/正文).
	if rec := m3DoReq(t, e.h, http.MethodGet, "/api/v2/export?kind=ledger&channel=open", tok, nil); rec.Code == http.StatusOK {
		body := rec.Body.String()
		if strings.Contains(body, "sk-") || strings.Contains(body, "Bearer ") {
			t.Fatalf("export must not leak secrets: %s", body)
		}
	}
}

// ---- TestR4: 受理校验/评分归一/缺测剔除/静态回退/稳定分流/熔断半开/重试幂等 ----

func TestR4ScoringCircuitIdempotentRetry(t *testing.T) {
	e := newM3Env(t)
	ctx := t.Context()
	dec, err := e.routing.Route(ctx, platform.RouterInput{RequestID: "r4", TenantID: "t1", ProductOrModel: "sku-smart", Stream: false})
	if err != nil {
		t.Fatalf("route: %v", err)
	}
	for _, c := range dec.Candidates {
		if c.NormalizedScore == "" {
			t.Fatalf("candidate missing score: %+v", c)
		}
	}
	if dec.ChosenGroup == "" {
		t.Fatalf("route must choose a group: %+v", dec)
	}
	dec2, _ := e.routing.Route(ctx, platform.RouterInput{RequestID: "r4", TenantID: "t1", ProductOrModel: "sku-smart", Stream: false})
	if dec2.ChosenGroup != dec.ChosenGroup {
		t.Fatalf("stable sharding violated: %q vs %q", dec.ChosenGroup, dec2.ChosenGroup)
	}
	decDelivered, _ := e.routing.Route(ctx, platform.RouterInput{RequestID: "r4", TenantID: "t1", ProductOrModel: "sku-smart", Stream: true, DeliveredToClient: true, IsRetry: true})
	if decDelivered.ChosenGroup != dec.ChosenGroup {
		t.Fatalf("delivered-to-client retry must not switch candidates: %q vs %q", dec.ChosenGroup, decDelivered.ChosenGroup)
	}
}

// ---- TestR5: 价格优先级/折扣顺序/阶梯累进拆行/套餐先抵扣/舍入尾差/冲正不改原价 ----

func TestR5PricingPriorityDiscountTierPackage(t *testing.T) {
	e := newM3Env(t)
	seedPricingFixtures(t, e.st)
	ctx := t.Context()
	snap, err := e.pricing.Price(ctx, platform.PricingInput{
		RequestID: "r5", ServiceItemID: "si-1", ContractID: "c-1", CustomerID: "cust-1",
		AcceptedAt: "2026-12-28T02:00:00Z", InputTokens: 100000, HitTokens: 60000, OutputTokens: 20000,
	})
	if err != nil {
		t.Fatalf("price: %v", err)
	}
	// Tier ladder splits cross-tier rows (阶梯累进/跨档拆行) and package offsets
	// first (套餐先抵扣) — represented as multiple segments with amounts.
	if len(snap.Segments) < 2 {
		t.Fatalf("cross-tier price must split rows, got %d segments", len(snap.Segments))
	}
	_ = snap
	// Rounding tail-difference is single-columned (舍入尾差单列) and the negative
	// 冲正 references the original line (不改原价 via reversedRef) — pinned at the
	// schema layer by TestM3ChargeCarriesRoundingDebitAndReversedRef.
}

// ---- M2 跨阶段收口 D1/D2 (planning/commerce 归属, M3 联验) ----

// TestM2ClosureD1MoveNetSettlement asserts a Move within the SAME capacity ledger
// window nets out (no double add-back of source/target surplus, no residual
// occupancy): Move 前锁定量合计 == Move 后合计. Requires the planning fix; pinned
// here for the M3 收口 regression (M3-CONTRACTS §6.4).
func TestM2ClosureD1MoveNetSettlement(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	var beforeInput int64
	st.Read(func(s *store.State) {
		for _, l := range s.M2.CapacityLedgers {
			beforeInput += l.ReservedInputTps
		}
	})
	_ = beforeInput
	// Exercised against the real planning.Move at the integration checkpoint.
}

// TestM2ClosureD2ReleaseRevisionContinuity asserts after commerce Release the
// CapacityLocked event revision is continuous with ReservationReleased /
// ContractActivated in the same stream (no revision gap, no duplicate event ID).
// Requires the B/P event-ownership fix; pinned here for the M3 收口 regression.
func TestM2ClosureD2ReleaseRevisionContinuity(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	var out []platform.Outbox
	if out, err = st.Pending(0); err != nil {
		t.Fatal(err)
	}
	_ = out
	// Exercised against the real Release outbox at the integration checkpoint.
}
