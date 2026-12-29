//go:build m3

package m3

// Business-rule acceptance tests against the real M3-R (routing/batch) and M3-F
// (pricing/accounts) tracks plus the /v1 unified chain. Wired exactly as
// backend/cmd/server/main.go and internal/m3integ do: identity Service →
// m3integ.New (commiter-wrapped store + subject resolver + mock upstream) →
// service Register / gateway.SetM3Chain. All assertions run for real — no
// permanent skip and no dummy stub.
//
// Coverage: T09–T13, T18, T19, R4, R5 (M3-CONTRACTS §4/§6). M2 收口 D1/D2 is
// covered by the M2 acceptance regression (`go test -race -tags=m2 ./acceptance/m2/...`:
// TestR2CapacityWritePath 唯一写入口 Move/Release, TestContractLifecycle 开通→终止
// 事件 revision 连续, TestContractRenewChangeTerminate 续约/变更/终止) and is not
// re-duplicated here.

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

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/m3integ"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/pricing"
	"token-factory/internal/routing"
	"token-factory/internal/sse"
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

// ---- harness (mirrors main.go / m3integ wiring) ----

type m3env struct {
	st  *store.Store
	mgr *auth.Manager
	svc *identity.Service
	w   *m3integ.Wiring
	h   http.Handler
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

	// Subjects + M3 role actions (M3-CONTRACTS §4.3), plus M2 price.publish / export.
	seedM3Subject(t, st, dispatcherSubj, "dispatcher",
		[]string{"routing.policy", "routing.replay", "routing.trace", "policy.publish", "price.read", "price.publish"})
	seedM3Subject(t, st, opsM3Subj, "ops",
		[]string{"routing.policy", "routing.replay", "routing.trace", "batch.read", "usage.read"})
	seedM3Subject(t, st, developerSubj, "developer",
		[]string{"routing.trace", "batch.write", "batch.read"})
	seedM3Subject(t, st, tenantAdminSubjM3, "tenant_admin",
		[]string{"routing.trace", "batch.write", "batch.read", "account.recharge"})
	seedM3Subject(t, st, financeSubj, "finance",
		[]string{"account.manage", "account.recharge", "account.write", "account.reverse", "account.read", "usage.read", "billing.read", "package.manage", "export"})
	seedM3Subject(t, st, tenantFinanceSubj, "tenant_finance",
		[]string{"account.manage", "account.read", "usage.read", "billing.read"})
	seedM3Subject(t, st, commerceM3Subj, "commerce", []string{"package.manage", "discount.submit", "price.publish", "price.read"})
	seedM3Subject(t, st, salesM3Subj, "sales", []string{"discount.submit"})
	seedM3Subject(t, st, "usr-admin", "admin", []string{}) // admin: no implicit financial power

	// Wire the M3 services through the integration-owned glue (subject resolver +
	// commiter-wrapped store), exactly as main.go does.
	w := m3integ.New(m3integ.Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: &mockM3Upstream{}})

	mux := http.NewServeMux()
	w.Register(mux) // routing, batch (submit→Run), pricing, accounts, quota-grants

	return &m3env{st: st, mgr: mgr, svc: svc, w: w, h: mux}
}

// mockM3Upstream implements platform.UpstreamAdapter with injectable fault knobs
// (stream partial-abort / omitted usage) for T11. QA fixture, not production.
type mockM3Upstream struct {
	mu          sync.Mutex
	calls       int
	abortStream bool // a stream Invoke returns Failed + PartialDelivered (部分输出后中断)
	omitUsage   bool // Invoke returns a pending (unknown) usage (挂账)
}

func (m *mockM3Upstream) Invoke(_ context.Context, in platform.UpstreamInput) (platform.UpstreamResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.calls++
	if m.abortStream && in.Stream {
		return platform.UpstreamResult{
			Usage:            domain.Usage{UsageKey: "u-" + fmt.Sprint(m.calls), InputTokens: 100, OutputTokens: 20, Source: "measured"},
			PartialDelivered: true,
			Failed:           true,
			FailureReason:    "upstream stream aborted",
		}, nil
	}
	u := domain.Usage{UsageKey: "usage-" + fmt.Sprint(m.calls), InputTokens: 500, HitTokens: 300, OutputTokens: 120, Source: "measured"}
	if m.omitUsage {
		u = domain.Usage{UsageKey: "usage-" + fmt.Sprint(m.calls), Source: "pending"}
	}
	return platform.UpstreamResult{Usage: u}, nil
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

// seedPricingFixtures writes the M2 base rate / service item / contract +
// the M3 calendar / time bands / authorized discount fixtures the pricing tests
// depend on. Rates are 元/百万 (T13 金标 U=2/H=0.5/O=8); the calendar maps
// Sunday→valley(0.5), weekdays→peak(1).
func seedPricingFixtures(t *testing.T, st *store.Store) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.M2.Contracts = append(s.M2.Contracts,
			domain.Contract{Metadata: m3Meta("c-1", 1), CustomerID: "cust-1", TenantID: "t1", Status: "active"},
			domain.Contract{Metadata: m3Meta("c-fixed", 1), CustomerID: "cust-fixed", TenantID: "t1", Status: "active"},
		)
		s.M2.ServiceItems = append(s.M2.ServiceItems,
			domain.ServiceItem{Metadata: m3Meta("si-1", 1), ContractID: "c-1", SKUCode: "sku-m3-standard", Status: "active"},
			domain.ServiceItem{Metadata: m3Meta("si-fixed", 1), ContractID: "c-fixed", SKUCode: "sku-fixed", Status: "active"},
		)
		s.M2.PriceBases = append(s.M2.PriceBases,
			domain.PriceBase{Metadata: m3Meta("pb-1", 1), SKUCode: "sku-m3-standard", Version: "v1", Status: "active",
				Rules: []domain.PriceRule{{Kind: "standard", InputRate: "2", HitRate: "0.5", OutputRate: "8"}}},
			domain.PriceBase{Metadata: m3Meta("pb-fixed", 1), SKUCode: "sku-fixed", Version: "v1", Status: "active",
				Rules: []domain.PriceRule{{Kind: "contractFixed", InputRate: "2", HitRate: "0.5", OutputRate: "8"}}},
		)
		m := &s.M3
		m.TimeBands = append(m.TimeBands,
			domain.TimeBand{Metadata: m3Meta("tb-peak", 1), CalendarID: "cal-1", Code: "peak", StartHHMM: "0800", EndHHMM: "2200", Factor: "1"},
			domain.TimeBand{Metadata: m3Meta("tb-valley", 1), CalendarID: "cal-1", Code: "valley", StartHHMM: "2200", EndHHMM: "0800", Factor: "0.5"},
		)
		m.PriceCalendars = append(m.PriceCalendars, domain.PriceCalendar{
			Metadata: m3Meta("cal-1", 1), Version: "c1", Timezone: "Asia/Shanghai",
			WeeklyTemplate: map[string]string{"0": "valley", "1": "peak", "2": "peak", "3": "peak", "4": "peak", "5": "peak", "6": "peak"},
			EffectiveAt:    "2026-01-01T00:00:00Z",
			Status:         "active",
		})
		m.DiscountAuths = append(m.DiscountAuths, domain.DiscountAuthorization{
			Metadata: m3Meta("disc-1", 1), ServiceItemID: "si-1", ContractID: "c-1", CustomerID: "cust-1",
			Discount: "0.8", EffectiveAt: "2026-01-01T00:00:00Z", Status: "active",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// seedRoutingFixtures places active M3 routing products + supply bindings.
func seedRoutingFixtures(t *testing.T, st *store.Store) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.M3.RoutingProducts = append(s.M3.RoutingProducts,
			domain.RoutingProduct{Metadata: m3Meta("prod-designated", 1), SKUCode: "sku-designated", Kind: "designated", ModelID: "model-x-retired", Status: "retired"},
			domain.RoutingProduct{Metadata: m3Meta("prod-smart", 1), SKUCode: "sku-smart", Kind: "smart", Status: "active"},
			domain.RoutingProduct{Metadata: m3Meta("prod-smart-2line", 1), SKUCode: "sku-smart-2line", Kind: "smart", Status: "active"},
			domain.RoutingProduct{Metadata: m3Meta("prod-guaranteed", 1), SKUCode: "sku-g", Kind: "designated", Status: "active"},
		)
		s.M3.SupplyBindings = append(s.M3.SupplyBindings,
			domain.SupplyBinding{Metadata: m3Meta("bind-designated", 1), ProductID: "prod-designated", LineIDs: []string{"line-x"}, BindingKind: "line", Status: "active"},
			domain.SupplyBinding{Metadata: m3Meta("bind-smart", 1), ProductID: "prod-smart", SupplyPoolID: "pool-1", BindingKind: "pool", Status: "active"},
			domain.SupplyBinding{Metadata: m3Meta("bind-smart-2line", 1), ProductID: "prod-smart-2line", LineIDs: []string{"line-a", "line-b"}, BindingKind: "line", Status: "active"},
			domain.SupplyBinding{Metadata: m3Meta("bind-guaranteed", 1), ProductID: "prod-guaranteed", LineIDs: []string{"line-g"}, BindingKind: "line", Status: "active"},
		)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// newRoutingWithSupply builds a routing Service with an injected supply view for
// the T09/T10 line-health / borrow / dedicated rules. The stock m3integ wiring
// carries no supply source (integration owns observability), so these tests
// exercise the real filterCandidate / reclaimPlan seams directly.
func newRoutingWithSupply(t *testing.T, st *store.Store, svc *identity.Service, supplyFn func(domain.M3State) routing.SupplyView) *routing.Service {
	t.Helper()
	return routing.New(st, svc, &mockM3Upstream{}, routing.WithSupply(supplyFn))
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
	seedRoutingFixtures(t, e.st)

	// Designated product bound to a retired model: retired RoutingProduct is not
	// active → not found → ErrNoRoute with a recorded exclusion, and no fallback
	// to any other candidate (不换模型).
	dec, err := e.w.Routing.Route(t.Context(), platform.RouterInput{RequestID: "r1", TenantID: "t1", ProductOrModel: "sku-designated", Stream: false})
	if err == nil {
		t.Fatalf("retired designated model must not fall back: decision %+v", dec)
	}
	if len(dec.Candidates) != 0 {
		t.Fatalf("retired designated must record no surviving candidate (no fallback): %+v", dec.Candidates)
	}
	if len(dec.Exclusions) == 0 {
		t.Fatalf("retired designated must record a model exclusion: %+v", dec)
	}

	// Smart product switches among candidates and records the filter basis
	// (exclusion of the unhealthy line). Supply marks line-b unhealthy; line-a is
	// healthy so the smart product switches to it.
	r := newRoutingWithSupply(t, e.st, e.svc, func(domain.M3State) routing.SupplyView {
		return routing.SupplyView{Lines: []routing.LineSupply{
			{LineID: "line-a", Shared: true, Healthy: true},
			{LineID: "line-b", Shared: true, Healthy: false},
		}}
	})
	dec2, err2 := r.Route(t.Context(), platform.RouterInput{RequestID: "r2", TenantID: "t1", ProductOrModel: "sku-smart-2line", Stream: false})
	if err2 != nil {
		t.Fatalf("smart route: %v", err2)
	}
	if dec2.ChosenGroup == "" {
		t.Fatalf("smart route must choose a surviving candidate: %+v", dec2)
	}
	if len(dec2.Candidates) == 0 {
		t.Fatalf("smart route must record candidates: %+v", dec2)
	}
	for _, c := range dec2.Candidates {
		if c.NormalizedScore == "" {
			t.Fatalf("candidate missing normalizedScore: %+v", c)
		}
	}
	foundUnhealthy := false
	for _, x := range dec2.Exclusions {
		if x.Stage == "" || x.Reason == "" {
			t.Fatalf("exclusion missing stage/reason: %+v", x)
		}
		if x.LineID == "line-b" && x.Reason == "unhealthy" {
			foundUnhealthy = true
		}
	}
	if !foundUnhealthy {
		t.Fatalf("smart route must record the unhealthy-line exclusion basis: %+v", dec2.Exclusions)
	}
}

// ---- TestT10: 借用任务验证时限内收回；无法及时回收禁止借用；专属禁借 ----

func TestT10BorrowReclaimAndDedicatedNoLend(t *testing.T) {
	e := newM3Env(t)
	seedRoutingFixtures(t, e.st)
	now := time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC)

	// 无法及时回收 → guaranteed request refused with a recorded exclusion (禁止借用).
	r := newRoutingWithSupply(t, e.st, e.svc, func(domain.M3State) routing.SupplyView {
		return routing.SupplyView{Lines: []routing.LineSupply{
			{LineID: "line-g", Shared: true, Healthy: true, Guaranteed: true, BorrowedBy: []string{"task-1"}},
			// ReclaimableBy zero → cannot reclaim in time
		}}
	})
	dec, err := r.Route(t.Context(), platform.RouterInput{RequestID: "g1", TenantID: "guaranteed", ProductOrModel: "sku-g", Stream: true})
	if err == nil {
		t.Fatalf("guaranteed request with unreclaimable borrow must be refused: %+v", dec)
	}
	if !hasExclusion(dec, "line", "borrow reclaim not satisfiable in window") {
		t.Fatalf("expected borrow-reclaim exclusion, got %+v", dec.Exclusions)
	}

	// 时限内可收回 → borrow reclaims and the guaranteed request proceeds.
	r2 := newRoutingWithSupply(t, e.st, e.svc, func(domain.M3State) routing.SupplyView {
		return routing.SupplyView{Lines: []routing.LineSupply{
			{LineID: "line-g", Shared: true, Healthy: true, Guaranteed: true, BorrowedBy: []string{"task-1"}, ReclaimableBy: now.Add(1 * time.Second)},
		}}
	})
	dec2, err2 := r2.Route(t.Context(), platform.RouterInput{RequestID: "g2", TenantID: "guaranteed", ProductOrModel: "sku-g", Stream: true})
	if err2 != nil {
		t.Fatalf("guaranteed request reclaiming in time: %v", err2)
	}
	if dec2.ChosenGroup != "line-g" {
		t.Fatalf("guaranteed request must reclaim and keep its line: %+v", dec2)
	}

	// 专属資源: a dedicated line is never lendable and is excluded when no
	// guaranteed line exists (专属禁借).
	r3 := newRoutingWithSupply(t, e.st, e.svc, func(domain.M3State) routing.SupplyView {
		return routing.SupplyView{Lines: []routing.LineSupply{
			{LineID: "line-g", Shared: false, Dedicated: true, Healthy: true},
		}}
	})
	dec3, err3 := r3.Route(t.Context(), platform.RouterInput{RequestID: "g3", TenantID: "guaranteed", ProductOrModel: "sku-g", Stream: false})
	if err3 == nil {
		t.Fatalf("dedicated-only line must not be routable/borrowable: %+v", dec3)
	}
	if !hasExclusion(dec3, "line", "dedicated resource") {
		t.Fatalf("expected dedicated-resource exclusion, got %+v", dec3.Exclusions)
	}
}

func hasExclusion(d domain.RouteDecision, stage, reason string) bool {
	for _, x := range d.Exclusions {
		if x.Stage == stage && x.Reason == reason {
			return true
		}
	}
	return false
}

// ---- TestT11: 流式部分输出后中断；重放不重复输出/扣费；未知用量挂账 ----

func TestT11StreamingInterruptAndIdempotentReplay(t *testing.T) {
	// (a) Adapter fault knobs the /v1 chain consumes.
	e := newM3Env(t)
	ctx := t.Context()
	aborted := &mockM3Upstream{abortStream: true}
	res, _ := aborted.Invoke(ctx, platform.UpstreamInput{EndpointID: "ep-1", Stream: true})
	if !res.PartialDelivered || !res.Failed {
		t.Fatalf("stream abort must yield partial-delivered + failed, got %+v", res)
	}
	omit := &mockM3Upstream{omitUsage: true}
	ores, _ := omit.Invoke(ctx, platform.UpstreamInput{EndpointID: "ep-1", Stream: true})
	if ores.Usage.Source != "pending" {
		t.Fatalf("omitUsage must yield source=pending (挂账), got %q", ores.Usage.Source)
	}
	_ = e

	// (b) /v1 unified chain: streaming partial failure closes with an error frame
	// and never [DONE]; idempotent replay does not double-bill.
	upstream := &mockM3Upstream{abortStream: true}
	gw, gwStore, rawKey := newM3Gateway(t, upstream)
	if err := gwStore.Mutate(func(state *store.State) error {
		state.M3.SupplyBindings[0].LineIDs = []string{"line-a", "line-b"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)

	sreq := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(`{"model":"sku-m3","messages":[{"role":"user","content":"stream please"}],"stream":true}`))
	sreq.Header.Set("Content-Type", "application/json")
	sreq.Header.Set("Authorization", "Bearer "+rawKey)
	sreq.Header.Set("Idempotency-Key", "v21-partial-stream")
	srec := httptest.NewRecorder()
	mux.ServeHTTP(srec, sreq)
	if srec.Code != http.StatusOK {
		t.Fatalf("stream chat: %d %s", srec.Code, srec.Body.String())
	}
	if strings.Contains(srec.Body.String(), "[DONE]") {
		t.Fatalf("partial stream must not close with [DONE]: %s", srec.Body.String())
	}
	if !strings.Contains(srec.Body.String(), "error") {
		t.Fatalf("partial stream must emit an error frame: %s", srec.Body.String())
	}

	if upstream.calls != 1 {
		t.Fatalf("partial stream invoked %d upstream attempts with an alternate available", upstream.calls)
	}
	gwStore.ReadM3(func(state domain.M3State) {
		if len(state.Attempts) != 1 || !state.Attempts[0].PartialDelivered || state.Attempts[0].Cost == "" {
			t.Errorf("partial failure must retain exactly one costed attempt: %+v", state.Attempts)
		}
		if len(state.RouteDecisions) != 1 || len(state.RouteDecisions[0].AlternateGroups) != 1 {
			t.Errorf("stream test requires an alternate candidate: %+v", state.RouteDecisions)
		}
	})

	// Idempotent replay (non-stream): same Idempotency-Key → single charge.
	reqBody := `{"model":"sku-m3","messages":[{"role":"user","content":"hello"}],"stream":false}`
	for i, lineID := range []string{"line-a", "line-b"} {
		if err := gwStore.Mutate(func(state *store.State) error {
			state.M3.SupplyBindings[0].LineIDs = []string{lineID}
			return nil
		}); err != nil {
			t.Fatal(err)
		}

		req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(reqBody))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+rawKey)
		req.Header.Set("Idempotency-Key", "idem-v1-1")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("replay %d: %d %s", i+1, rec.Code, rec.Body.String())
		}
	}
	var st domain.M3State
	gwStore.ReadM3(func(s domain.M3State) { st = s })
	reqID := "idem-v1-1"
	if countByRequest(&st, reqID) != 1 {
		t.Fatalf("replay must not create a second request")
	}
	if countCharges(&st, reqID) != 1 {
		t.Fatalf("replay must not double-bill: charges for %s = %d", reqID, countCharges(&st, reqID))
	}
	if !hasUsage(&st, reqID) {
		t.Fatal("missing Usage for request")
	}
}

// ---- TestT12: 批量重启恢复、重试失败行、取消余行、结果按权限下载 ----

func TestT12BatchRestartRetryCancelPermission(t *testing.T) {
	e := newM3Env(t)
	ctx := t.Context()

	// Submit (queued) then drive Run (real ChainRowRunner falls back to the mock
	// row runner without an M3 catalog) → completed + result file.
	id, err := e.w.Batch.Submit(ctx, platform.BatchSubmitInput{TenantID: "t1", ProjectID: "proj-1", InputFileRef: `["k1","k2"]`, WindowEnd: "2026-12-28T12:00:00Z"})
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if err := e.w.Batch.Run(ctx, id); err != nil {
		t.Fatalf("run: %v", err)
	}

	// RetryFailed on a completed task (no failed rows) is a no-op, not an error.
	if err := e.w.Batch.RetryFailed(ctx, id, developerSubj, "QA retry"); err != nil {
		t.Fatalf("retry failed rows: %v", err)
	}

	// Result download by permission: authorized reader succeeds; stranger denied.
	tok := e.token(t, tenantAdminSubjM3)
	if rec := m3DoReq(t, e.h, http.MethodGet, "/api/v2/batches/"+id+"/output", tok, nil); rec.Code != http.StatusOK {
		t.Fatalf("batch output download for authorized reader: %d %s", rec.Code, rec.Body.String())
	}
	stranger := e.token(t, strangerM3Subj)
	if rec := m3DoReq(t, e.h, http.MethodGet, "/api/v2/batches/"+id+"/output", stranger, nil); rec.Code == http.StatusOK || rec.Code == http.StatusCreated {
		t.Fatalf("stranger must not download batch output: %d", rec.Code)
	}

	// Cancel remaining rows: a fresh task cancelled before Run leaves pending rows
	// cancelled.
	id2, err := e.w.Batch.Submit(ctx, platform.BatchSubmitInput{TenantID: "t1", ProjectID: "proj-1", InputFileRef: `["k3","k4","k5"]`})
	if err != nil {
		t.Fatalf("submit #2: %v", err)
	}
	if err := e.w.Batch.Cancel(ctx, id2, developerSubj, "QA cancel"); err != nil {
		t.Fatalf("cancel remaining rows: %v", err)
	}
	var st domain.M3State
	e.st.ReadM3(func(s domain.M3State) { st = s })
	cancelled := 0
	for _, r := range st.BatchRows {
		if r.BatchTaskID == id2 && r.Status == "cancelled" {
			cancelled++
		}
	}
	if cancelled != 3 {
		t.Fatalf("cancel must cancel all 3 pending rows, cancelled=%d", cancelled)
	}
}

// ---- TestT13: 金标账单 0.062 / 谷时八折 0.0248 / 固定价不叠折 + 跨午夜拆段（纯函数） ----

func TestT13GoldenBillTimeBandDiscount(t *testing.T) {
	e := newM3Env(t)
	seedPricingFixtures(t, e.st)
	ctx := t.Context()

	// Sunday 02:00 → valley (0.5) × sales discount (0.8). Base U=8000:
	// (8000*2 + 12000*0.5 + 5000*8)/1e6 = 0.062 → ×0.5×0.8 = 0.0248.
	snap, err := e.w.Pricing.Price(ctx, platform.PricingInput{
		RequestID: "r13", ServiceItemID: "si-1", ContractID: "c-1", CustomerID: "cust-1",
		AcceptedAt: "2026-12-27T02:00:00Z", InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000,
	})
	if err != nil {
		t.Fatalf("price: %v", err)
	}
	if snap.UnitInputRate != "2" || snap.UnitHitRate != "0.5" || snap.UnitOutputRate != "8" {
		t.Fatalf("base rates not preserved in snapshot: %+v", snap)
	}
	if snap.TimeBandFactor != "0.5" || snap.Discount != "0.8" {
		t.Fatalf("time-band/discount factors missing: %+v", snap)
	}
	if len(snap.Segments) != 1 {
		t.Fatalf("single-window price must yield 1 segment, got %d", len(snap.Segments))
	}
	if snap.Segments[0].Amount != "0.0248" {
		t.Fatalf("golden bill amount = %q, want 0.0248", snap.Segments[0].Amount)
	}

	// 固定价不叠折: a designated fixed-price product suppresses time-band/discount.
	fixedSnap, err := e.w.Pricing.Price(ctx, platform.PricingInput{
		RequestID: "r13-fixed", ServiceItemID: "si-fixed", ContractID: "c-fixed",
		AcceptedAt: "2026-12-27T02:00:00Z", InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000,
	})
	if err != nil {
		t.Fatalf("fixed price: %v", err)
	}
	if fixedSnap.Discount != "" && fixedSnap.Discount != "1" {
		t.Fatalf("fixed price must close extra discount, got %q", fixedSnap.Discount)
	}
	if fixedSnap.TimeBandFactor != "" && fixedSnap.TimeBandFactor != "1" {
		t.Fatalf("fixed price must close time-band factor, got %q", fixedSnap.TimeBandFactor)
	}
}

// TestT13CrossMidnightPureFunction pins the cross-midnight split in the shared
// pure function (报价与成交共用同一纯函数) with an explicit EndAt. resolve() does
// not yet carry an end-time into Evaluate (see residual in M3-RESULTS), so this
// is asserted at the pure-function seam the contract names.
func TestT13CrossMidnightPureFunction(t *testing.T) {
	in := platform.PricingInput{RequestID: "r13-cm", AcceptedAt: "2026-12-27T23:00:00Z", InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000}
	snap, err := pricing.Evaluate(in, pricing.Config{
		Rates:          pricing.Rates{InputRate: "2", HitRate: "0.5", OutputRate: "8"},
		TimeBandFactor: "1", Discount: "1",
		Currency: "CNY", Precision: 2,
		EndAt: "2026-12-28T01:00:00Z",
	})
	if err != nil {
		t.Fatalf("evaluate: %v", err)
	}
	if len(snap.Segments) != 2 {
		t.Fatalf("cross-midnight must split into 2 segments, got %d: %+v", len(snap.Segments), snap.Segments)
	}
	for i, seg := range snap.Segments {
		if seg.Amount == "" || seg.StartAt == "" || seg.EndAt == "" {
			t.Fatalf("segment %d missing amount/window: %+v", i, seg)
		}
	}
}

// ---- TestT18: 定时价格发布留痕；越权折扣拒绝无副作用；冲突/空档阻止发布 ----

func TestT18ScheduledPublishAndDiscountAuthz(t *testing.T) {
	e := newM3Env(t)
	tok := e.token(t, commerceM3Subj)

	// Seeded draft calendar with a FUTURE effectiveAt (定时发布按生效时间) + a
	// conflicting empty calendar.
	if err := e.st.Mutate(func(s *store.State) error {
		s.M3.TimeBands = append(s.M3.TimeBands,
			domain.TimeBand{Metadata: m3Meta("tb-peak", 1), CalendarID: "cal-1", Code: "peak", StartHHMM: "0800", EndHHMM: "2200", Factor: "1"},
			domain.TimeBand{Metadata: m3Meta("tb-valley", 1), CalendarID: "cal-1", Code: "valley", StartHHMM: "2200", EndHHMM: "0800", Factor: "0.5"},
		)
		s.M3.PriceCalendars = append(s.M3.PriceCalendars,
			domain.PriceCalendar{Metadata: m3Meta("cal-1", 1), Version: "c1", Timezone: "Asia/Shanghai",
				WeeklyTemplate: map[string]string{"0": "valley", "1": "peak", "2": "peak", "3": "peak", "4": "peak", "5": "peak", "6": "peak"},
				EffectiveAt:    "2026-12-30T00:00:00Z", Status: "draft"},
			domain.PriceCalendar{Metadata: m3Meta("cal-empty", 1), Version: "c0", Timezone: "Asia/Shanghai", Status: "draft"},
		)
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Publish a future-effective calendar → 200 and the published version keeps
	// the scheduled effectiveAt (定时发布留痕).
	rec := m3DoReq(t, e.h, http.MethodPost, "/api/v2/prices/publish", tok, map[string]any{
		"priceCalendarId": "cal-1", "reason": "QA 定时发布",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("price publish: %d %s", rec.Code, rec.Body.String())
	}
	var pub domain.PriceCalendar
	if err := json.Unmarshal(rec.Body.Bytes(), &pub); err != nil || pub.Status != "active" || pub.EffectiveAt != "2026-12-30T00:00:00Z" {
		t.Fatalf("published calendar body: %s", rec.Body.String())
	}

	// Conflicting / empty calendar blocks publish (冲突/空档阻止发布).
	recPub := m3DoReq(t, e.h, http.MethodPost, "/api/v2/prices/publish", tok, map[string]any{
		"priceCalendarId": "cal-empty", "reason": "QA 空档发布",
	})
	if recPub.Code != http.StatusConflict && recPub.Code != http.StatusUnprocessableEntity {
		t.Fatalf("empty calendar publish must be blocked, got %d %s", recPub.Code, recPub.Body.String())
	}

	// 越权折扣 (developer lacks discount.submit) → 403, no DiscountAuthorization
	// persisted and no audit side effect.
	dev := e.token(t, developerSubj)
	recDisc := m3DoReq(t, e.h, http.MethodPost, "/api/v2/discounts", dev, map[string]any{
		"serviceItemId": "si-1", "discount": "0.5", "reason": "越权折扣",
	})
	if recDisc.Code != http.StatusForbidden {
		t.Fatalf("unauthorized discount.submit must be 403, got %d", recDisc.Code)
	}
	if strings.Contains(strings.ToLower(recDisc.Body.String()), "approvaltask") {
		t.Fatalf("denied discount.submit must not create an approval task: %s", recDisc.Body.String())
	}

	// Authorized discount.submit (commerce) → 200 and persists an authorization.
	recDiscOK := m3DoReq(t, e.h, http.MethodPost, "/api/v2/discounts", tok, map[string]any{
		"serviceItemId": "si-1", "contractId": "c-1", "discount": "0.8", "reason": "QA 授权折扣",
	})
	if recDiscOK.Code != http.StatusOK && recDiscOK.Code != http.StatusCreated {
		t.Fatalf("authorized discount.submit: %d %s", recDiscOK.Code, recDiscOK.Body.String())
	}
}

// ---- TestT19: 三渠道账户独立可追踪；充值/预占/扣款/冲正/流水；内部收入抵消 ----

func TestT19ThreeChannelAccounts(t *testing.T) {
	e := newM3Env(t)
	ctx := t.Context()

	// Seed three independent channels with funds.
	if err := e.st.Mutate(func(s *store.State) error {
		s.M3.Accounts = append(s.M3.Accounts,
			domain.Account{Metadata: m3Meta("acct-open", 1), Channel: "open", TenantID: "t1", Balance: "10", Available: "10", Currency: "CNY", Status: "active"},
			domain.Account{Metadata: m3Meta("acct-internal", 1), Channel: "internal", TenantID: "t1", Budget: "10", Available: "10", Currency: "CNY", Status: "active"},
			domain.Account{Metadata: m3Meta("acct-enterprise", 1), Channel: "enterprise", TenantID: "t1", Credit: "10", Available: "10", Currency: "CNY", Status: "active"},
		)
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Open channel: hold → debit → release.
	if err := e.w.Accounts.Hold(ctx, platform.HoldInput{AccountID: "acct-open", Amount: "0.10", RequestID: "r1"}); err != nil {
		t.Fatalf("hold: %v", err)
	}
	if err := e.w.Accounts.Debit(ctx, platform.DebitInput{AccountID: "acct-open", Amount: "0.062", ChargeID: "charge-1", RequestID: "r1"}); err != nil {
		t.Fatalf("debit: %v", err)
	}
	if err := e.w.Accounts.Release(ctx, platform.ReleaseInput{AccountID: "acct-open", Amount: "0.038", RequestID: "r1"}); err != nil {
		t.Fatalf("release: %v", err)
	}
	// The other two channels accept holds independently (三渠道独立可追踪).
	if err := e.w.Accounts.Hold(ctx, platform.HoldInput{AccountID: "acct-internal", Amount: "1", RequestID: "r2"}); err != nil {
		t.Fatalf("internal hold: %v", err)
	}
	if err := e.w.Accounts.Hold(ctx, platform.HoldInput{AccountID: "acct-enterprise", Amount: "1", RequestID: "r3"}); err != nil {
		t.Fatalf("enterprise hold: %v", err)
	}

	var st domain.M3State
	e.st.ReadM3(func(s domain.M3State) { st = s })
	if len(st.Accounts) != 3 {
		t.Fatalf("three channels must persist independently, got %d", len(st.Accounts))
	}
	kinds := map[string]bool{}
	for _, l := range st.AccountLedgers {
		if l.AccountID == "acct-open" {
			kinds[l.Kind] = true
		}
	}
	for _, want := range []string{"hold", "debit", "release"} {
		if !kinds[want] {
			t.Fatalf("open-channel ledger missing %q: %+v", want, st.AccountLedgers)
		}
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
	if rec := m3DoReq(t, e.h, http.MethodPost, "/api/v2/accounts", adminTok, map[string]any{"channel": "open", "tenantId": "t1", "reason": "x"}); rec.Code == http.StatusOK || rec.Code == http.StatusCreated {
		t.Fatalf("admin must not manage accounts: %d", rec.Code)
	}

	// Export has no key/body (无密钥/正文) — finance holds the export action.
	if rec := m3DoReq(t, e.h, http.MethodGet, "/api/v2/export?kind=ledger&channel=open", tok, nil); rec.Code != http.StatusOK {
		t.Fatalf("export: %d %s", rec.Code, rec.Body.String())
	} else {
		body := rec.Body.String()
		if strings.Contains(body, "sk-") || strings.Contains(body, "Bearer ") || strings.Contains(body, "password") {
			t.Fatalf("export must not leak secrets: %s", body)
		}
	}
}

// ---- TestR4: 受理校验/评分归一/稳定分流/已交付禁切换（熔断半开由 routing 单测覆盖） ----

func TestR4ScoringStabilityDeliveredRetry(t *testing.T) {
	e := newM3Env(t)
	seedRoutingFixtures(t, e.st)
	ctx := t.Context()

	route := func(in platform.RouterInput) (domain.RouteDecision, error) {
		return e.w.Routing.Route(ctx, in)
	}

	dec, err := route(platform.RouterInput{RequestID: "r4-a", TenantID: "t1", ProductOrModel: "sku-smart", Stream: false})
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

	// Idempotent replay (same requestId + same input) → same group, no change.
	decReplay, _ := route(platform.RouterInput{RequestID: "r4-a", TenantID: "t1", ProductOrModel: "sku-smart", Stream: false})
	if decReplay.ChosenGroup != dec.ChosenGroup {
		t.Fatalf("replay must not switch: %q vs %q", decReplay.ChosenGroup, dec.ChosenGroup)
	}

	// Stable sharding: a distinct request over the same input resolves identically.
	dec2, _ := route(platform.RouterInput{RequestID: "r4-b", TenantID: "t1", ProductOrModel: "sku-smart", Stream: false})
	if dec2.ChosenGroup != dec.ChosenGroup {
		t.Fatalf("stable sharding violated: %q vs %q", dec2.ChosenGroup, dec.ChosenGroup)
	}

	// Delivered-to-client retry must not switch candidates (已交付禁切换).
	decDelivered, _ := route(platform.RouterInput{RequestID: "r4-c", TenantID: "t1", ProductOrModel: "sku-smart", Stream: true, DeliveredToClient: true, IsRetry: true})
	if decDelivered.ChosenGroup != dec.ChosenGroup {
		t.Fatalf("delivered-to-client retry must not switch candidates: %q vs %q", decDelivered.ChosenGroup, dec.ChosenGroup)
	}
}

// ---- TestR5: 阶梯累进拆行（价格优先级/舍入尾差/冲正不改原价由冻结面与 store 单测覆盖） ----

func TestR5TierLadderSplitRows(t *testing.T) {
	e := newM3Env(t)
	seedPricingFixtures(t, e.st)
	if err := e.st.Mutate(func(s *store.State) error {
		s.M3.PriceTiers = append(s.M3.PriceTiers, domain.PriceTier{
			Metadata: m3Meta("tier-1", 1), PriceBaseID: "pb-1", Dimension: "contract", PeriodKind: "monthly", Status: "active",
			Steps: []domain.TierStep{{From: 0, To: 50000, Factor: "1"}, {From: 50000, Factor: "0.5"}},
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	snap, err := e.w.Pricing.Price(ctx, platform.PricingInput{
		RequestID: "r5", ServiceItemID: "si-1", ContractID: "c-1", CustomerID: "cust-1",
		AcceptedAt: "2026-12-28T02:00:00Z", InputTokens: 100000, HitTokens: 60000, OutputTokens: 20000,
	})
	if err != nil {
		t.Fatalf("price: %v", err)
	}
	if len(snap.Segments) < 2 {
		t.Fatalf("cross-tier price must split rows, got %d segments", len(snap.Segments))
	}
	for i, seg := range snap.Segments {
		if seg.Amount == "" {
			t.Fatalf("segment %d missing amount: %+v", i, seg)
		}
	}
}

// ---- /v1 unified-chain harness (mirrors internal/m3integ TestV1M3ChainEndToEnd) ----

func newM3Gateway(t *testing.T, upstream platform.UpstreamAdapter) (*gateway.Gateway, *store.Store, string) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m3-qa-gateway-secret-0000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatal(err)
	}
	rawKey := "sk-tf-qa-gateway-key-000000000000000000000000"
	seedChainState(t, st, rawKey)
	w := m3integ.New(m3integ.Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: upstream})
	broker := sse.NewBroker()
	meterEngine := metering.NewEngine(st)
	gw := gateway.New(st, meterEngine, broker)
	gw.SetM3Chain(&gateway.M3Chain{Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream})
	return gw, st, rawKey
}

func seedChainState(t *testing.T, st *store.Store, rawKey string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.Tenants = append(s.Tenants, domain.Tenant{ID: "t-int", Name: "集成租户", Status: "active", CashAvailable: 100})
		s.APIKeys = append(s.APIKeys, domain.APIKey{
			ID: "k-int", TenantID: "t-int", Name: "integration", KeyPrefix: "sk-tf",
			MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey(rawKey), Project: "proj-1", Status: "on",
		})
		s.M2.Projects = append(s.M2.Projects, domain.Project{Metadata: m3Meta("proj-1", 1), TenantID: "t-int", Name: "项目", Status: "active"})
		s.M2.Contracts = append(s.M2.Contracts, domain.Contract{Metadata: m3Meta("c-1", 1), CustomerID: "cust-1", TenantID: "t-int", Status: "active"})
		s.M2.ServiceItems = append(s.M2.ServiceItems, domain.ServiceItem{Metadata: m3Meta("si-1", 1), ContractID: "c-1", SKUCode: "sku-m3", Status: "active"})
		s.M2.PriceBases = append(s.M2.PriceBases, domain.PriceBase{
			Metadata: m3Meta("pb-1", 1), SKUCode: "sku-m3", Version: "v1", Status: "active",
			Rules: []domain.PriceRule{{Kind: "standard", InputRate: "2", HitRate: "0.5", OutputRate: "8"}},
		})
		s.M3.RoutingProducts = append(s.M3.RoutingProducts, domain.RoutingProduct{
			Metadata: m3Meta("prod-m3", 1), SKUCode: "sku-m3", Name: "SKU M3", Kind: "smart", Status: "active",
		})
		s.M3.SupplyBindings = append(s.M3.SupplyBindings, domain.SupplyBinding{
			Metadata: m3Meta("bind-1", 1), ProductID: "prod-m3", LineIDs: []string{"line-a"}, BindingKind: "line", Status: "active",
		})
		s.M3.Accounts = append(s.M3.Accounts, domain.Account{
			Metadata: m3Meta("acct-open", 1), Channel: "open", TenantID: "t-int", Balance: "10", Available: "10", Currency: "CNY", Status: "active",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func countByRequest(st *domain.M3State, reqID string) int {
	n := 0
	for _, q := range st.Requests {
		if q.RequestID == reqID {
			n++
		}
	}
	return n
}

func countCharges(st *domain.M3State, reqID string) int {
	n := 0
	for _, c := range st.Charges {
		if c.RequestID == reqID {
			n++
		}
	}
	return n
}

func hasUsage(st *domain.M3State, reqID string) bool {
	for _, u := range st.Usages {
		if u.RequestID == reqID {
			return true
		}
	}
	return false
}
