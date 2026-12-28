package routing

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// fakeAuthz is a tenant-aware contract double for platform.Authorizer.
type fakeAuthz struct {
	tenantOf func(subject string) string // empty => factory-wide allow
	deny     map[string]bool
}

func (f fakeAuthz) Authorize(_ context.Context, subject, action string, scope domain.Scope, _ []string) error {
	if f.deny != nil && f.deny[action] {
		return errors.New("forbidden")
	}
	if f.tenantOf == nil {
		return nil // allow-all
	}
	t := f.tenantOf(subject)
	if t == "" {
		return nil // platform operator / factory-wide
	}
	if scope.TenantID != "" && scope.TenantID != t {
		return errors.New("forbidden")
	}
	return nil
}

func openRouting(t *testing.T, seed func(*domain.M3State), opts ...Option) (*Service, *store.Store) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if seed != nil {
		if err := st.Mutate(func(s *store.State) error { seed(&s.M3); return nil }); err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	svc := New(st, fakeAuthz{}, NewMockUpstream(nil), opts...)
	return svc, st
}

func activeP(sku, kind, model string) domain.RoutingProduct {
	return domain.RoutingProduct{Metadata: domain.Metadata{ID: "p-" + sku, CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z"}, SKUCode: sku, Name: sku, Kind: kind, ModelID: model, Status: prodActive}
}

func bindingOf(id, product string, lineIDs []string) domain.SupplyBinding {
	return domain.SupplyBinding{Metadata: domain.Metadata{ID: id}, ProductID: product, BindingKind: "line", LineIDs: lineIDs, Status: bindingActive}
}

func TestT09DesignatedModelDoesNotSwitch(t *testing.T) {
	seed := func(m *domain.M3State) {
		m.RoutingProducts = append(m.RoutingProducts,
			activeP("des-1", "designated", "m1"),
			activeP("smart-1", "smart", ""))
		m.SupplyBindings = append(m.SupplyBindings,
			bindingOf("b1", "p-des-1", []string{"line-dead"}),
			bindingOf("b2", "p-smart-1", []string{"line-ok"}))
	}
	svc, _ := openRouting(t, seed,
		WithSupply(func(domain.M3State) SupplyView {
			return SupplyView{Lines: []LineSupply{
				{LineID: "line-dead", GroupID: "g1", Healthy: false},
				{LineID: "line-ok", GroupID: "g1", Healthy: true},
			}}
		}),
	)

	// 指定模型失效：不得换到智能商品的合格候选。
	dec, err := svc.Route(context.Background(), platform.RouterInput{RequestID: "r1", ProductOrModel: "des-1"})
	if err == nil {
		t.Fatalf("expected no route for dead designated model, got decision %+v", dec)
	}
	if dec.ChosenGroup != "" {
		t.Fatalf("designated request must not switch candidates, chosen=%q", dec.ChosenGroup)
	}
	var excluded bool
	for _, e := range dec.Exclusions {
		if e.Stage == "line" && e.LineID == "line-dead" {
			excluded = true
		}
	}
	if !excluded {
		t.Fatalf("expected line exclusion recorded, got %+v", dec.Exclusions)
	}

	// 智能商品仍可切换到合格候选。
	dec2, err := svc.Route(context.Background(), platform.RouterInput{RequestID: "r2", ProductOrModel: "smart-1"})
	if err != nil {
		t.Fatalf("smart route failed: %v", err)
	}
	if dec2.ChosenGroup != "line-ok" {
		t.Fatalf("smart chose %q, want line-ok", dec2.ChosenGroup)
	}
}

func TestT09SmartSwitchingRecordsBasisAndExclusions(t *testing.T) {
	seed := func(m *domain.M3State) {
		m.RoutingProducts = append(m.RoutingProducts, activeP("smart-1", "smart", ""))
		m.SupplyBindings = append(m.SupplyBindings, bindingOf("b1", "p-smart-1", []string{"line-a", "line-b"}))
	}
	svc, _ := openRouting(t, seed,
		WithSupply(func(domain.M3State) SupplyView {
			return SupplyView{Lines: []LineSupply{
				{LineID: "line-a", GroupID: "g1", Healthy: false},
				{LineID: "line-b", GroupID: "g1", Healthy: true},
			}}
		}),
		WithMetricsSource(func(_ domain.M3State, keys []string) map[string]LineMetrics {
			return map[string]LineMetrics{
				"line-a": {Cost: "10", Latency: "100", Queue: "5", CacheHit: "0.8"},
				"line-b": {Cost: "40", Latency: "400", Queue: "2", CacheHit: "0.6"},
			}
		}),
	)

	dec, err := svc.Route(context.Background(), platform.RouterInput{RequestID: "r1", ProductOrModel: "smart-1"})
	if err != nil {
		t.Fatalf("route: %v", err)
	}
	if len(dec.Candidates) != 1 || dec.Candidates[0].LineID != "line-b" {
		t.Fatalf("candidates = %+v, want only line-b", dec.Candidates)
	}
	if len(dec.Exclusions) != 1 || dec.Exclusions[0].LineID != "line-a" || dec.Exclusions[0].Stage != "line" {
		t.Fatalf("exclusions = %+v, want line-a at line stage", dec.Exclusions)
	}
	if dec.ChosenGroup != "line-b" {
		t.Fatalf("chosen = %q", dec.ChosenGroup)
	}
}

func TestR4ScoringNormalizationAndFallback(t *testing.T) {
	policy := defaultPolicy()
	policy.ScoreWeights = map[string]string{"cost": "0.5", "latency": "0.5"}
	policy.ScoreBounds = map[string]string{"cost": "0,100", "latency": "0,1000"}
	policy.StaticFallback = map[string]string{"line-x": "0.75"}

	// cost 10/100 → 0.1 → reverse 0.9; latency 100/1000 → 0.1 → reverse 0.9 → score 0.9
	score, _, reasons := scoreCandidate(policy, LineMetrics{Cost: "10", Latency: "100"})
	if reasons != nil {
		t.Fatalf("unexpected all-missing: %v", reasons)
	}
	if score < 0.89 || score > 0.91 {
		t.Fatalf("score = %v, want ~0.9", score)
	}

	// 缺失 latency 时剔除后归一：只有 cost → 0.9
	score2, _, reasons := scoreCandidate(policy, LineMetrics{Cost: "10"})
	if reasons != nil {
		t.Fatalf("partial miss must not be all-missing: %v", reasons)
	}
	if score2 < 0.89 || score2 > 0.91 {
		t.Fatalf("partial-miss score = %v, want ~0.9", score2)
	}

	// 全缺测 → 静态权重回退
	_, _, reasons = scoreCandidate(policy, LineMetrics{})
	if reasons == nil {
		t.Fatalf("expected all-missing sentinel")
	}
	if got := staticFallback(policy, "line-x"); got != 0.75 {
		t.Fatalf("static fallback = %v, want 0.75", got)
	}
}

func TestR4StableSharding(t *testing.T) {
	seed := func(m *domain.M3State) {
		m.RoutingProducts = append(m.RoutingProducts, activeP("smart-1", "smart", ""))
		m.SupplyBindings = append(m.SupplyBindings, bindingOf("b1", "p-smart-1", []string{"line-a", "line-b"}))
	}
	svc, _ := openRouting(t, seed,
		WithMetricsSource(func(_ domain.M3State, _ []string) map[string]LineMetrics {
			return map[string]LineMetrics{
				"line-a": {Cost: "10"},
				"line-b": {Cost: "10"},
			}
		}),
	)
	dec1, err := svc.Route(context.Background(), platform.RouterInput{RequestID: "req-key", ProductOrModel: "smart-1"})
	if err != nil {
		t.Fatalf("route1: %v", err)
	}
	dec2, err := svc.Route(context.Background(), platform.RouterInput{RequestID: "req-key", ProductOrModel: "smart-1"})
	if err != nil {
		t.Fatalf("route2: %v", err)
	}
	if dec1.ChosenGroup == "" || dec1.ChosenGroup != dec2.ChosenGroup {
		t.Fatalf("stable split broken: %q vs %q", dec1.ChosenGroup, dec2.ChosenGroup)
	}
}

func TestR4CircuitBreakerHalfOpen(t *testing.T) {
	seed := func(m *domain.M3State) {
		m.RoutingProducts = append(m.RoutingProducts, activeP("smart-1", "smart", ""))
		m.SupplyBindings = append(m.SupplyBindings, bindingOf("b1", "p-smart-1", []string{"line-a", "line-b"}))
	}
	svc, _ := openRouting(t, seed,
		WithMetricsSource(func(_ domain.M3State, _ []string) map[string]LineMetrics {
			return map[string]LineMetrics{"line-a": {Cost: "10"}, "line-b": {Cost: "10"}}
		}),
	)
	now := time.Now().UTC()
	svc.openCircuit("line-a", now)

	dec, err := svc.Route(context.Background(), platform.RouterInput{RequestID: "r1", ProductOrModel: "smart-1"})
	if err != nil {
		t.Fatalf("route: %v", err)
	}
	var circEx bool
	for _, e := range dec.Exclusions {
		if e.LineID == "line-a" && e.Stage == "circuit" {
			circEx = true
		}
	}
	if !circEx {
		t.Fatalf("expected circuit exclusion for line-a, got %+v", dec.Exclusions)
	}
	if dec.ChosenGroup != "line-b" {
		t.Fatalf("chosen=%q, want line-b", dec.ChosenGroup)
	}

	// half-open unit: after cooldown the open circuit admits a probe.
	c := svc.circuit("line-a")
	c.recordFailure(now, 0)
	c.recordFailure(now, 0)
	if c.state != circuitOpen {
		t.Fatalf("state=%s, want open", c.state)
	}
	state, excluded := c.verdict(now.Add(20*time.Second), 1, 10*time.Second)
	if state != circuitHalfOpen || excluded {
		t.Fatalf("half-open verdict = %s excluded=%v", state, excluded)
	}
	c.recordSuccess(0.5)
	if c.state != circuitClosed {
		t.Fatalf("after probe success state=%s, want closed", c.state)
	}
}

func TestT10BorrowReclaim(t *testing.T) {
	need := time.Now().UTC().Add(5 * time.Second)
	late := time.Now().UTC().Add(60 * time.Second)

	if canBorrow(LineSupply{Dedicated: true, Shared: true, Healthy: true, ReclaimableBy: need}, need) {
		t.Fatalf("dedicated must not be borrowed")
	}
	if canBorrow(LineSupply{Shared: false, Healthy: true, ReclaimableBy: need}, need) {
		t.Fatalf("not-shared must not be borrowed")
	}
	if canBorrow(LineSupply{Shared: true, Healthy: true, ReclaimableBy: late}, need) {
		t.Fatalf("cannot reclaim in promised window must be rejected up front")
	}
	if !canBorrow(LineSupply{Shared: true, Healthy: true, ReclaimableBy: need}, need) {
		t.Fatalf("shared+reclaimable-in-time must be borrowable")
	}

	v := SupplyView{Lines: []LineSupply{
		{LineID: "g1", Shared: true, BorrowedBy: []string{"task-x"}, ReclaimableBy: need},
		{LineID: "g2", Shared: true, BorrowedBy: []string{"task-y"}, ReclaimableBy: late},
	}}
	if _, ok := reclaimPlan(v, need); ok {
		t.Fatalf("reclaimPlan must fail when a loan cannot be recovered in time")
	}
	if r, ok := reclaimPlan(SupplyView{Lines: v.Lines[:1]}, need); !ok || len(r) != 1 || r[0].LineID != "g1" {
		t.Fatalf("reclaimPlan on satisfiable view = %+v ok=%v", r, ok)
	}
}

func TestT10GuaranteedRequestReclaimsBeforeSwitch(t *testing.T) {
	seed := func(m *domain.M3State) {
		m.RoutingProducts = append(m.RoutingProducts, activeP("smart-g", "smart", ""))
		m.SupplyBindings = append(m.SupplyBindings, bindingOf("b1", "p-smart-g", []string{"line-g"}))
	}
	svc, _ := openRouting(t, seed,
		WithSupply(func(domain.M3State) SupplyView {
			return SupplyView{Lines: []LineSupply{
				{LineID: "line-g", GroupID: "g1", Shared: true, Guaranteed: true, BorrowedBy: []string{"task-x"}},
			}}
		}),
		WithMetricsSource(func(_ domain.M3State, _ []string) map[string]LineMetrics {
			return map[string]LineMetrics{"line-g": {Cost: "10"}}
		}),
	)
	// 保障请求：借用无法在验证时限内回收 → 事前禁止，不切换。
	dec, err := svc.Route(context.Background(), platform.RouterInput{RequestID: "r1", ProductOrModel: "smart-g"})
	if err == nil {
		t.Fatalf("expected no route when borrow reclaim is unsatisfiable")
	}
	found := false
	for _, e := range dec.Exclusions {
		if strings.Contains(e.Reason, "reclaim") {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected reclaim exclusion, got %+v", dec.Exclusions)
	}
}

func TestT11PartialDeliveryAndUnknownUsage(t *testing.T) {
	seed := func(m *domain.M3State) {}
	svc, _ := openRouting(t, seed)

	// stream abort from the mock upstream → partial delivered
	mock := NewMockUpstream([]domain.MockUpstreamConfig{
		{EndpointID: "e1", StreamAbortAfter: 3},
	})
	res, err := mock.Invoke(context.Background(), platform.UpstreamInput{EndpointID: "e1", Stream: true})
	if err != nil {
		t.Fatalf("invoke: %v", err)
	}
	if !res.PartialDelivered || !res.Failed {
		t.Fatalf("stream abort should be partial+failed: %+v", res)
	}

	att, err := svc.RecordAttempt(context.Background(), AttemptRecord{RequestID: "r1", AttemptNo: 1, Cost: "0.5", Result: res})
	if err != nil {
		t.Fatalf("record: %v", err)
	}
	if att.Outcome != attemptPartial || !att.PartialDelivered {
		t.Fatalf("attempt = %+v, want partial", att)
	}
	if att.Cost != "0.5" {
		t.Fatalf("failed attempt must keep cost, got %q", att.Cost)
	}

	// omit usage → pending 挂账
	mock2 := NewMockUpstream([]domain.MockUpstreamConfig{{EndpointID: "e2", OmitUsage: true}})
	res2, _ := mock2.Invoke(context.Background(), platform.UpstreamInput{EndpointID: "e2"})
	if res2.Usage.Source != usagePending {
		t.Fatalf("omit-usage source = %q, want pending", res2.Usage.Source)
	}
	att2, err := svc.RecordAttempt(context.Background(), AttemptRecord{RequestID: "r2", AttemptNo: 1, Result: res2})
	if err != nil {
		t.Fatalf("record2: %v", err)
	}
	if att2.Usage.Source != usagePending {
		t.Fatalf("recorded usage source = %q, want pending", att2.Usage.Source)
	}
}

func TestPolicyPublishReplayTrace(t *testing.T) {
	seed := func(m *domain.M3State) {
		m.RoutingProducts = append(m.RoutingProducts, activeP("smart-1", "smart", ""))
		m.SupplyBindings = append(m.SupplyBindings, bindingOf("b1", "p-smart-1", []string{"line-a", "line-b"}))
	}
	svc, st := openRouting(t, seed,
		WithMetricsSource(func(_ domain.M3State, _ []string) map[string]LineMetrics {
			return map[string]LineMetrics{"line-a": {Cost: "10"}, "line-b": {Cost: "20"}}
		}),
	)

	// seed identity for in-transaction authorizeState (routing.policy).
	if err := st.Mutate(func(s *store.State) error {
		s.Identity.Members = append(s.Identity.Members, domain.Membership{Subject: "usr-ops", Department: "ops", Enabled: true})
		s.Identity.Grants = append(s.Identity.Grants, domain.RoleGrant{Metadata: domain.Metadata{ID: "g1"}, Subject: "usr-ops", Department: "ops", Action: "routing.policy", Scope: domain.Scope{FactoryID: factoryID}, Effect: "allow"})
		s.Identity.Grants = append(s.Identity.Grants, domain.RoleGrant{Metadata: domain.Metadata{ID: "g2"}, Subject: "usr-ops", Department: "ops", Action: "routing.replay", Scope: domain.Scope{FactoryID: factoryID}, Effect: "allow"})
		s.Identity.Grants = append(s.Identity.Grants, domain.RoleGrant{Metadata: domain.Metadata{ID: "g3"}, Subject: "usr-ops", Department: "ops", Action: "routing.trace", Scope: domain.Scope{FactoryID: factoryID}, Effect: "allow"})
		return nil
	}); err != nil {
		t.Fatalf("seed identity: %v", err)
	}

	mux := http.NewServeMux()
	svc.Register(mux)
	svc.subject = func(*http.Request) (string, bool) { return "usr-ops", true }

	// publish policy
	body := `{"version":"v2","scoreWeights":{"cost":"0.5","latency":"0.5"},"scoreBounds":{"cost":"0,100","latency":"0,1000"},"reason":"调整权重"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v2/policies/publish", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "pol-1")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("publish code=%d body=%s", rec.Code, rec.Body.String())
	}

	// replay must not persist any request (只读隔离、无事件).
	replayBody := `{"samples":[{"requestId":"rp1","productOrModel":"smart-1"}]}`
	rReq := httptest.NewRequest(http.MethodPost, "/api/v2/routing/replay", strings.NewReader(replayBody))
	rReq.Header.Set("Content-Type", "application/json")
	rRec := httptest.NewRecorder()
	mux.ServeHTTP(rRec, rReq)
	if rRec.Code != http.StatusOK {
		t.Fatalf("replay code=%d body=%s", rRec.Code, rRec.Body.String())
	}
	var reqCount int
	st.ReadM3(func(m domain.M3State) { reqCount = len(m.Requests) })
	if reqCount != 0 {
		t.Fatalf("replay must not create requests, found %d", reqCount)
	}

	// trace hides price/cost fields when caller lacks billing.read/usage.read.
	if _, err := svc.Route(context.Background(), platform.RouterInput{RequestID: "trace-1", ProductOrModel: "smart-1"}); err != nil {
		t.Fatalf("route trace-1: %v", err)
	}
	if _, err := svc.RecordAttempt(context.Background(), AttemptRecord{RequestID: "trace-1", AttemptNo: 1, Cost: "0.5", Result: platform.UpstreamResult{Usage: domain.Usage{Source: usageMeasured, InputTokens: 10}}}); err != nil {
		t.Fatalf("record attempt: %v", err)
	}
	svc.authz = fakeAuthz{deny: map[string]bool{"billing.read": true, "usage.read": true}}
	tReq := httptest.NewRequest(http.MethodGet, "/api/v2/requests/trace-1/trace", nil)
	tRec := httptest.NewRecorder()
	mux.ServeHTTP(tRec, tReq)
	if tRec.Code != http.StatusOK {
		t.Fatalf("trace code=%d body=%s", tRec.Code, tRec.Body.String())
	}
	if strings.Contains(tRec.Body.String(), `"cost":"0.5"`) {
		t.Fatalf("trace must hide over-scope cost field: %s", tRec.Body.String())
	}
}
