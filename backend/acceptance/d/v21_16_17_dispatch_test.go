//go:build d

package d

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

// dRoutingDispatch builds a real store + identity bootstrap + routing service
// with the D-track dispatch surface mounted, returning the pieces the test needs.
func dRoutingDispatch(t *testing.T) (st *store.Store, mux *http.ServeMux, routeSvc *routing.Service, tok string) {
	t.Helper()
	const secret = "d-v2116-acceptance-secret-0000000000000000000000"
	const subject = "usr-d-route"

	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager(secret)
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	seedSubject(t, st, subject, "ops", []string{"routing.replay", "attempt.read"})

	routeSvc = routing.New(st, svc, routing.NewMockUpstream(nil), routing.WithAuthenticator(mgr),
		routing.WithClock(func() time.Time { return time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC) }))
	mux = http.NewServeMux()
	routeSvc.RegisterDispatch(mux)

	tok, _, err = mgr.Sign(&domain.User{ID: subject, Username: subject, Role: domain.RoleOpsOperator}, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return st, mux, routeSvc, tok
}

// TestV2116DispatchReplayHTTP (V21-16 / R25): 指定模型不换模型、智能仅在授权集内
// 切换，记录排除原因/策略版本/尝试轨迹（endpoint/line/cluster/model/exclusion）；
// 无可用端点明确拒绝并释放预占。
func TestV2116DispatchReplayHTTP(t *testing.T) {
	_, mux, _, tok := dRoutingDispatch(t)

	post := func(body string) (int, routing.DispatchDecision) {
		rec := dPost(t, mux, tok, "/api/v2/dispatch/replay", body, "", "")
		var d routing.DispatchDecision
		if rec.Code == http.StatusOK {
			if err := json.Unmarshal(rec.Body.Bytes(), &d); err != nil {
				t.Fatal(err)
			}
		}
		return rec.Code, d
	}

	// 指定模型不换模型：model-x 的端点存活，model-y 的端点必须被排除。
	code, d := post(`{"kind":"designated","designatedModel":"model-x","policyVersion":"p1","candidates":[
		{"endpointId":"ep-x","lineId":"rev-1","clusterId":"c1","model":"model-x","weight":10,"status":"available"},
		{"endpointId":"ep-y","lineId":"rev-2","clusterId":"c2","model":"model-y","weight":20,"status":"available"}]}`)
	if code != http.StatusOK || !d.Deliverable || d.ReleasedHold {
		t.Fatalf("designated replay = %d %+v, want deliverable no-hold", code, d)
	}
	if d.ChosenEndpoint != "ep-x" {
		t.Fatalf("chosen = %q, want ep-x (model-y 不擅换)", d.ChosenEndpoint)
	}
	if d.PolicyVersion != "p1" || d.AttemptTrace.ChosenModel != "model-x" || d.AttemptTrace.ChosenLine != "rev-1" || d.AttemptTrace.ChosenCluster != "c1" {
		t.Fatalf("trace = %+v policy=%q, want model-x/rev-1/c1/p1", d.AttemptTrace, d.PolicyVersion)
	}
	if len(d.Exclusions) != 1 || d.Exclusions[0].Stage != "model" || d.Exclusions[0].GroupID != "ep-y" {
		t.Fatalf("exclusions = %+v, want model-stage exclusion for ep-y", d.Exclusions)
	}

	// 指定模型失效（无同模型可用端点）→ 明确拒绝并释放预占。
	code, d = post(`{"kind":"designated","designatedModel":"model-x","policyVersion":"p1","candidates":[
		{"endpointId":"ep-y","lineId":"rev-2","clusterId":"c2","model":"model-y","weight":20,"status":"available"}]}`)
	if code != http.StatusOK || d.Deliverable || !d.ReleasedHold {
		t.Fatalf("designated-dead replay = %d %+v, want reject + releasedHold", code, d)
	}
	if d.ChosenEndpoint != "" || len(d.Exclusions) != 1 || d.Exclusions[0].Stage != "model" {
		t.Fatalf("dead designated decision = %+v", d)
	}

	// 智能仅在授权集内切换：m3 不在授权集 → model 排除；draining 端点 → line 排除。
	code, d = post(`{"kind":"smart","policyVersion":"p2","authorizedModels":["m1","m2"],"candidates":[
		{"endpointId":"ep-1","lineId":"rev-1","clusterId":"c1","model":"m1","weight":10,"status":"available"},
		{"endpointId":"ep-3","lineId":"rev-3","clusterId":"c2","model":"m3","weight":30,"status":"available"},
		{"endpointId":"ep-2","lineId":"rev-2","clusterId":"c1","model":"m2","weight":20,"status":"draining"}]}`)
	if code != http.StatusOK || !d.Deliverable || d.ChosenEndpoint != "ep-1" {
		t.Fatalf("smart replay = %d %+v, want ep-1", code, d)
	}
	stages := map[string]string{}
	for _, e := range d.Exclusions {
		stages[e.GroupID] = e.Stage
	}
	if stages["ep-3"] != "model" || stages["ep-2"] != "line" {
		t.Fatalf("smart exclusions = %+v, want ep-3 model + ep-2 line", d.Exclusions)
	}
	if len(d.Candidates) != 1 || d.Candidates[0].EndpointID != "ep-1" {
		t.Fatalf("survivors = %+v, want only ep-1", d.Candidates)
	}
}

// TestV2116GatewayModelFilterAndTrace (V21-16): the gateway data plane applies
// the same model guard over service targets and records per-endpoint exclusions
// plus the enriched attempt trace (endpoint/line/cluster/model).
func TestV2116GatewayModelFilterAndTrace(t *testing.T) {
	targets := []gateway.ServiceTarget{
		{ServiceID: "svc", EndpointID: "ep-x", LineRevisionID: "rev-1", ClusterID: "c1", SupplyID: "sup-1", Model: "model-x", PolicyVersion: "p1", Weight: 10, Status: "available"},
		{ServiceID: "svc", EndpointID: "ep-y", LineRevisionID: "rev-2", ClusterID: "c2", SupplyID: "sup-2", Model: "model-y", PolicyVersion: "p1", Weight: 20, Status: "available"},
	}
	kept, excl := gateway.FilterTargetsByModel("designated", "model-x", nil, targets)
	if len(kept) != 1 || kept[0].EndpointID != "ep-x" {
		t.Fatalf("kept = %+v, want only ep-x", kept)
	}
	if len(excl) != 1 || excl[0].EndpointID != "ep-y" || excl[0].Reason == "" {
		t.Fatalf("exclusions = %+v, want ep-y with reason", excl)
	}

	chosen, trace := gateway.SelectTarget(kept, func(n int) int { return 0 })
	if chosen.EndpointID != "ep-x" || trace.ChosenModel != "model-x" || trace.ChosenLine != "rev-1" || trace.ChosenCluster != "c1" || trace.PolicyVersion != "p1" {
		t.Fatalf("trace = %+v chosen=%+v, want model-x/rev-1/c1/p1", trace, chosen)
	}
}

// TestV2117RetryPlanHTTP (V21-17 / R25): 流式已交付内容禁止拼接（不重试）；未交付
// 且有余量可重试；批量成功行复用、失败行重跑；跨集群重试沿用同一 requestId。
func TestV2117RetryPlanHTTP(t *testing.T) {
	_, mux, _, tok := dRoutingDispatch(t)

	post := func(body string) routing.RetryPlan {
		rec := dPost(t, mux, tok, "/api/v2/dispatch/retry-plan", body, "", "")
		if rec.Code != http.StatusOK {
			t.Fatalf("retry-plan = %d (%s)", rec.Code, rec.Body.String())
		}
		var p routing.RetryPlan
		if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}

	// 流式已交付部分内容 → 禁止重试（禁止拼接其他输出）。
	p := post(`{"requestId":"req-1","attempt":1,"maxAttempts":3,"partialDelivered":true}`)
	if p.StreamRetryAllowed {
		t.Fatalf("partial-delivered stream must not retry (%+v)", p)
	}
	// 未交付且有余量 → 可重试。
	p = post(`{"requestId":"req-2","attempt":1,"maxAttempts":3,"partialDelivered":false}`)
	if !p.StreamRetryAllowed || !p.SameRequestID {
		t.Fatalf("undelivered retry = %+v, want retryAllowed + sameRequestId", p)
	}
	// 批量：成功行复用（不重复计费），失败/待处理行重跑（失败成本已保留）。
	p = post(`{"requestId":"req-3","attempt":2,"maxAttempts":3,"partialDelivered":false,"batchRows":[
		{"rowNo":1,"status":"succeeded"},{"rowNo":2,"status":"failed"},{"rowNo":3,"status":"pending"},{"rowNo":4,"status":"running"}]}`)
	if !p.SameRequestID {
		t.Fatal("cross-cluster retry must reuse the same requestId")
	}
	if len(p.ReusableRows) != 1 || p.ReusableRows[0] != 1 {
		t.Fatalf("reusable = %v, want only row 1", p.ReusableRows)
	}
	if len(p.RerunRows) != 3 {
		t.Fatalf("rerun = %v, want rows 2,3,4", p.RerunRows)
	}
}

// TestV2117CrossClusterIdempotentRoute (V21-17): 跨集群重试沿用同一 requestId → 真实
// 路由写路径幂等受理，M3 状态只保留一份 Request/RouteDecision（账本不重复扣费）。
func TestV2117CrossClusterIdempotentRoute(t *testing.T) {
	st, _, routeSvc, _ := dRoutingDispatch(t)

	// 种子：一个 smart 商品 + 一条产线绑定。
	if _, err := st.CommitM3(context.Background(), platform.Operation{Scope: "qa:d:v21-17", Key: "seed-m3", PayloadDigest: "seed-m3"},
		func(m3 *domain.M3State, tx platform.Tx) (platform.Result, error) {
			m3.RoutingProducts = append(m3.RoutingProducts, domain.RoutingProduct{
				Metadata: dMeta("product-1", 1, "system", "2026-01-01T00:00:00Z"),
				SKUCode:  "p-smart", Name: "smart", Kind: "smart", Status: "active",
			})
			m3.SupplyBindings = append(m3.SupplyBindings, domain.SupplyBinding{
				Metadata:  dMeta("binding-1", 1, "system", "2026-01-01T00:00:00Z"),
				ProductID: "product-1", LineIDs: []string{"line-a"}, BindingKind: "line", Status: "active",
			})
			return platform.Result{Status: http.StatusOK, Body: json.RawMessage(`{"ok":true}`)}, nil
		}); err != nil {
		t.Fatal(err)
	}

	in := platform.RouterInput{RequestID: "req-cross-cluster", TenantID: "t1", ProductOrModel: "p-smart"}
	if _, err := routeSvc.Route(context.Background(), in); err != nil {
		t.Fatalf("first route = %v", err)
	}
	if _, err := routeSvc.Route(context.Background(), in); err != nil {
		t.Fatalf("second (cross-cluster retry) route = %v", err)
	}

	var requests, decisions int
	st.ReadM3(func(m3 domain.M3State) {
		requests = len(m3.Requests)
		decisions = len(m3.RouteDecisions)
	})
	if requests != 1 || decisions != 1 {
		t.Fatalf("requests=%d decisions=%d, want 1/1 (跨集群重试不得重复受理/重复扣费)", requests, decisions)
	}
}

// TestV2121AttemptTraceImmutableHTTP (V21-21): 物理追溯字段追加记录成不可变快照；
// 换卡/跨集群重试只追加新 attempt 不改写旧 attempt，未知不回填，失败尝试成本保留。
func TestV2121AttemptTraceImmutableHTTP(t *testing.T) {
	_, mux, _, tok := dRoutingDispatch(t)

	record := func(body string) (int, map[string]any) {
		rec := dPost(t, mux, tok, "/api/v2/dispatch/attempts", body, "", "")
		m := map[string]any{}
		if len(rec.Body.Bytes()) > 0 {
			_ = json.Unmarshal(rec.Body.Bytes(), &m)
		}
		return rec.Code, m
	}
	list := func(requestID string) map[string]any {
		rec := doGet(t, mux, "/api/v2/dispatch/attempts/"+requestID, tok)
		if rec.Code != http.StatusOK {
			t.Fatalf("attempts list = %d (%s)", rec.Code, rec.Body.String())
		}
		m := map[string]any{}
		_ = json.Unmarshal(rec.Body.Bytes(), &m)
		return m
	}

	// attempt 1 on cluster-a (original attribution).
	if code, _ := record(`{"requestId":"req-a","attemptNo":1,"endpointId":"ep-1","lineRevisionId":"rev-1","clusterId":"cluster-a","clusterGroupIds":["cg-1"],"placementVersion":"pv1","role":"p","instanceId":"inst-1","machineModel":"A100","leaseId":"lease-1","executedAt":"2026-01-01T00:00:00Z","model":"m","policyVersion":"p1","outcome":"success"}`); code != http.StatusCreated {
		t.Fatalf("record attempt 1 = %d", code)
	}
	// cross-cluster retry: same requestId, attempt 2 on cluster-b.
	if code, _ := record(`{"requestId":"req-a","attemptNo":2,"endpointId":"ep-2","lineRevisionId":"rev-1","clusterId":"cluster-b","clusterGroupIds":["cg-1"],"placementVersion":"pv2","role":"p","instanceId":"inst-2","machineModel":"A100","executedAt":"2026-01-01T00:00:01Z","model":"m","policyVersion":"p1","outcome":"failed","failureReason":"timeout"}`); code != http.StatusCreated {
		t.Fatalf("record attempt 2 = %d", code)
	}

	view := list("req-a")
	attempts, _ := view["attempts"].([]any)
	if len(attempts) != 2 {
		t.Fatalf("attempts = %v, want 2 (跨集群重试 append-only)", view["attempts"])
	}
	a0 := attempts[0].(map[string]any)
	a1 := attempts[1].(map[string]any)
	if a0["attemptNo"] != float64(1) || a0["clusterId"] != "cluster-a" || a0["instanceId"] != "inst-1" || a0["machineModel"] != "A100" {
		t.Fatalf("attempt 1 历史归属被改写: %v", a0)
	}
	if a1["attemptNo"] != float64(2) || a1["clusterId"] != "cluster-b" || a1["outcome"] != "failed" || a1["failureReason"] != "timeout" {
		t.Fatalf("attempt 2 = %v, want cross-cluster retry + 失败成本保留", a1)
	}

	// 未知不回填 + 幂等重放不重复：同 attemptNo 相同 body → 仍 2 条；同 attemptNo
	// 不同 body → 409（不可改历史）。
	if code, _ := record(`{"requestId":"req-a","attemptNo":1,"endpointId":"ep-1","lineRevisionId":"rev-1","clusterId":"cluster-a","clusterGroupIds":["cg-1"],"placementVersion":"pv1","role":"p","instanceId":"inst-1","machineModel":"A100","leaseId":"lease-1","executedAt":"2026-01-01T00:00:00Z","model":"m","policyVersion":"p1","outcome":"success"}`); code != http.StatusCreated {
		t.Fatalf("replay same attempt = %d, want 201 (幂等重放)", code)
	}
	if got := len(list("req-a")["attempts"].([]any)); got != 2 {
		t.Fatalf("after replay attempts = %d, want 2 (不重复)", got)
	}
	if code, _ := record(`{"requestId":"req-a","attemptNo":1,"endpointId":"ep-x","clusterId":"cluster-c","outcome":"success"}`); code != http.StatusConflict {
		t.Fatalf("different body same attemptNo = %d, want 409 (历史不可改写)", code)
	}
}
