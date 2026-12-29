//go:build d

package d

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/production"
	"token-factory/internal/quality"
	"token-factory/internal/routing"
	"token-factory/internal/routing/dstore"
	"token-factory/internal/store"
	"token-factory/internal/v21"
)

// dLinkage wires production placement + quality eligibility + routing service
// binding over a real store + identity bootstrap, mirroring TestDSurfaceHTTP.
// It returns the eligibility collection so the test can assert SupplyChanged.
func dLinkage(t *testing.T) (st *store.Store, qualSvc *quality.Service, routeSvc *routing.Service, eligibilities *dstore.Collection[quality.SupplyEligibility], mux *http.ServeMux, tok string) {
	t.Helper()
	const secret = "d-fault-linkage-secret-0000000000000000000000000"
	const subject = "usr-d-ops"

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
	seedSubject(t, st, subject, "ops", []string{
		"binding.read", "binding.manage", "eligibility.read", "eligibility.manage", "placement.read", "placement.manage",
	})

	clock := func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC) }
	now := "2026-01-02T03:04:05Z"

	placements := dstore.NewCollection[production.StoredLinePlacement](nil)
	bindings := dstore.NewCollection[v21.ServiceBinding](nil)
	eligibilities = dstore.NewCollection[quality.SupplyEligibility](nil)

	prodSvc := production.New(st, svc, production.NewMockRuntime(clock),
		production.WithSubjectResolver(svc.SubjectFromRequest), production.WithPlacementsStore(placements), production.WithClock(clock))
	qualSvc = quality.New(st, svc, quality.WithAuthManager(mgr), quality.WithEligibilityStore(eligibilities), quality.WithNow(func() string { return now }))
	routeSvc = routing.New(st, svc, routing.NewMockUpstream(nil), routing.WithAuthenticator(mgr),
		routing.WithBindingsStore(bindings),
		routing.WithSupplyResolver(func(b routing.ServiceBinding) routing.EndpointSupply {
			var sup routing.EndpointSupply
			placements.Snapshot(func(items []production.StoredLinePlacement) {
				for _, p := range items {
					if p.LineRevisionID == b.LineRevisionID {
						sup = routing.EndpointSupply{EndpointID: b.EndpointID, LineRevisionID: b.LineRevisionID, SupplyID: p.ClusterID + ":" + p.LineRevisionID}
					}
				}
			})
			return sup
		}))

	mux = http.NewServeMux()
	prodSvc.RegisterPlacements(mux)
	qualSvc.RegisterEligibility(mux)
	routeSvc.RegisterServiceBindings(mux)

	tok, _, err = mgr.Sign(&domain.User{ID: subject, Username: subject, Role: domain.RoleOpsOperator}, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return st, qualSvc, routeSvc, eligibilities, mux, tok
}

// postJSON posts and unwraps the response body into a map for revision tracking.
func postJSON(t *testing.T, mux *http.ServeMux, tok, path, body, idemKey, ifMatch string) (int, map[string]any) {
	t.Helper()
	rec := dPost(t, mux, tok, path, body, idemKey, ifMatch)
	m := map[string]any{}
	if len(rec.Body.Bytes()) > 0 {
		_ = json.Unmarshal(rec.Body.Bytes(), &m)
	}
	return rec.Code, m
}

func revOf(m map[string]any) uint64 {
	if v, ok := m["revision"].(float64); ok {
		return uint64(v)
	}
	return 0
}

func ifMatch(r uint64) string { return `"` + strconv.FormatUint(r, 10) + `"` }

// TestFaultDisableDrainRecheckLinkage (故障保供 D 侧联动): 物理故障 → quality 原子
// 禁用资格并提升供给版本（SupplyChanged）→ routing 对受影响 ServiceBinding 摘流
// （权重归零）→ 网关不接新请求 → recovery 复检通过后才恢复接流；同时证明 E 写路径
// 的 NOT_ELIGIBLE / SUPPLY_VERSION_STALE 门（影响预览/锁定/显式释放接口）。
func TestFaultDisableDrainRecheckLinkage(t *testing.T) {
	_, qualSvc, _, eligibilities, mux, tok := dLinkage(t)

	// 1) 产线选址（提供稳定供给标识）。
	if code, _ := postJSON(t, mux, tok, "/api/v2/line-placements",
		`{"lineRevisionId":"rev-1","clusterId":"cluster-a","placementVersion":1,"reason":"pin"}`, "lp-1", ""); code != http.StatusCreated {
		t.Fatalf("placement create = %d", code)
	}

	// 2) 服务绑定 → 探测 → 发布（available, weight>0）。
	code, b := postJSON(t, mux, tok, "/api/v2/service-bindings",
		`{"serviceId":"svc","lineRevisionId":"rev-1","endpointId":"ep-a","policyVersion":"p1","weight":10,"reason":"onboard"}`, "sb-1", "")
	if code != http.StatusCreated {
		t.Fatalf("binding create = %d", code)
	}
	bindingID, _ := b["id"].(string)
	if b["supplyId"] != "cluster-a:rev-1" {
		t.Fatalf("binding supplyId = %v, want cluster-a:rev-1", b["supplyId"])
	}
	code, b = postJSON(t, mux, tok, "/api/v2/service-bindings/"+bindingID+"/probe", `{"healthy":true,"reason":"ok"}`, "sb-2", `"1"`)
	if code != http.StatusOK {
		t.Fatalf("binding probe = %d (%v)", code, b)
	}
	code, b = postJSON(t, mux, tok, "/api/v2/service-bindings/"+bindingID+"/publish", `{}`, "sb-3", ifMatch(revOf(b)))
	if code != http.StatusOK {
		t.Fatalf("binding publish = %d (%v)", code, b)
	}

	// 3) 故障：quality 原子禁用供给资格（提升供给版本 + SupplyChanged 事件）。
	code, e := postJSON(t, mux, tok, "/api/v2/supply-eligibility/cluster-a:rev-1/disable", `{"reason":"node fault"}`, "se-1", "")
	if code != http.StatusCreated && code != http.StatusOK {
		t.Fatalf("eligibility disable = %d (%v)", code, e)
	}
	if e["eligible"] != false || e["supplyVersion"] != "1" {
		t.Fatalf("disable snapshot = %v, want eligible=false version=1", e)
	}
	supplyEvents := eligibilities.Events()
	found := false
	for _, ev := range supplyEvents {
		if ev.Type == "SupplyChanged" {
			var payload struct {
				Eligible bool `json:"eligible"`
				Disabled bool `json:"disabled"`
			}
			if err := json.Unmarshal(ev.Payload, &payload); err == nil && payload.Disabled {
				found = true
			}
		}
	}
	if !found {
		t.Fatalf("expected SupplyChanged(disabled=true) event, got %d events", len(supplyEvents))
	}

	// 4) routing 对受影响端点摘流（权重归零）。
	code, b = postJSON(t, mux, tok, "/api/v2/service-bindings/"+bindingID+"/drain", `{}`, "sb-4", ifMatch(revOf(b)))
	if code != http.StatusOK {
		t.Fatalf("binding drain = %d (%v)", code, b)
	}
	if b["status"] != "draining" || b["weight"] != float64(0) {
		t.Fatalf("drained binding = %v, want draining weight=0", b)
	}

	// 5) 网关对受影响端点不接新请求（权重 0 摘流）。
	drained := []gateway.ServiceTarget{{ServiceID: "svc", EndpointID: "ep-a", ClusterID: "cluster-a", SupplyID: "cluster-a:rev-1", Model: "m", Weight: 0, Status: "draining"}}
	if got := gateway.Published(drained); len(got) != 0 {
		t.Fatalf("gateway published after fault = %+v, want none (权重归零不接新请求)", got)
	}

	// 6) 与 E 的写路径接口：禁用资格 → NOT_ELIGIBLE；旧供给版本 → SUPPLY_VERSION_STALE。
	cur, ok := qualSvc.CurrentEligibility("cluster-a:rev-1")
	if !ok || cur.Eligible {
		t.Fatalf("current eligibility = %+v ok=%v, want disabled", cur, ok)
	}
	w := routing.BuildSupplyWindow(routing.EndpointSupply{EndpointID: "ep-a", LineRevisionID: "rev-1", SupplyID: "cluster-a:rev-1"},
		"2026-01-02T03:00:00Z", "2026-01-02T04:00:00Z", cur.SupplyVersion, cur.Eligible, 50000, 10000, 0, 0,
		[]v21.FeasiblePoint{{InputTps: 50000, OutputTps: 10000}})
	if dec := w.CanLock(v21.LockRequest{Version: cur.SupplyVersion, InputTps: 5000, OutputTps: 1000}); dec.OK || dec.Code != v21.CodeNotEligible {
		t.Fatalf("ineligible window must yield NOT_ELIGIBLE, got %+v", dec)
	}
	if dec := w.CanLock(v21.LockRequest{Version: "0", InputTps: 5000, OutputTps: 1000}); dec.OK || dec.Code != v21.CodeSupplyVersionStale {
		t.Fatalf("stale supply version must yield SUPPLY_VERSION_STALE, got %+v", dec)
	}

	// 7) 恢复要复检：复检 healthy → 恢复资格并提升版本。
	code, e = postJSON(t, mux, tok, "/api/v2/supply-eligibility/cluster-a:rev-1/recheck", `{"healthy":true,"reason":"recovered"}`, "se-2", ifMatch(revOf(e)))
	if code != http.StatusOK || e["eligible"] != true || e["supplyVersion"] != "2" {
		t.Fatalf("recheck restore = %d %v, want eligible=true version=2", code, e)
	}
	// 8) 复检通过后才接流：binding 重新探测 healthy → available。
	code, b = postJSON(t, mux, tok, "/api/v2/service-bindings/"+bindingID+"/probe", `{"healthy":true,"reason":"restored"}`, "sb-5", ifMatch(revOf(b)))
	if code != http.StatusOK || b["status"] != "available" {
		t.Fatalf("binding re-probe = %d %v, want available", code, b)
	}
	if got := gateway.Published([]gateway.ServiceTarget{{ServiceID: "svc", EndpointID: "ep-a", ClusterID: "cluster-a", SupplyID: "cluster-a:rev-1", Model: "m", Weight: 10, Status: "available"}}); len(got) != 1 {
		t.Fatal("restored binding must re-enter the published set")
	}
}

// TestFaultRecheckStillUnhealthyKeepsDisabled (故障保供): 复检仍 unhealthy → 保持禁用
// （不得提前接流）；迁移/切换新版本 + 排空旧版，网关只向新版本接流并记录 trace。
func TestFaultRecheckStillUnhealthyKeepsDisabled(t *testing.T) {
	_, _, _, _, mux, tok := dLinkage(t)

	// 首次禁用（upsert 201）→ 复检仍 unhealthy → 仍禁用且版本继续提升。
	code, e := postJSON(t, mux, tok, "/api/v2/supply-eligibility/cluster-b:rev-9/disable", `{"reason":"disk fault"}`, "se-1", "")
	if code != http.StatusCreated {
		t.Fatalf("disable = %d (%v)", code, e)
	}
	code, e = postJSON(t, mux, tok, "/api/v2/supply-eligibility/cluster-b:rev-9/recheck", `{"healthy":false,"reason":"still broken"}`, "se-2", `"1"`)
	if code != http.StatusOK || e["eligible"] != false {
		t.Fatalf("recheck unhealthy = %d %v, want eligible=false (复检不通过不接流)", code, e)
	}
	if e["supplyVersion"] != "2" {
		t.Fatalf("still-disabled version = %v, want 2 (每次拒/变均提升供给版本)", e["supplyVersion"])
	}

	// 迁移/切换新版本：旧端点摘流（权重 0），新端点发布（权重>0），网关只接新版本。
	targets := []gateway.ServiceTarget{
		{ServiceID: "svc", EndpointID: "ep-old", LineRevisionID: "rev-9", ClusterID: "cluster-a", SupplyID: "sup-old", Model: "m", Weight: 0, Status: "draining"},
		{ServiceID: "svc", EndpointID: "ep-new", LineRevisionID: "rev-10", ClusterID: "cluster-a", SupplyID: "sup-new", Model: "m", Weight: 5, Status: "available"},
	}
	pub := gateway.Published(targets)
	if len(pub) != 1 || pub[0].EndpointID != "ep-new" {
		t.Fatalf("published after migration = %+v, want only ep-new (旧版排空)", pub)
	}
	chosen, trace := gateway.SelectTarget(pub, func(n int) int { return 0 })
	if chosen.EndpointID != "ep-new" || trace.ChosenSupply != "sup-new" || trace.ChosenLine != "rev-10" || trace.ChosenModel != "m" {
		t.Fatalf("gateway must route to the new version only, got %+v / %+v", chosen, trace)
	}
}
