//go:build d

package d

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
	"token-factory/internal/production"
	"token-factory/internal/quality"
	"token-factory/internal/routing"
	"token-factory/internal/routing/dstore"
	"token-factory/internal/store"
	"token-factory/internal/v21"
)

// TestDSurfaceHTTP wires routing/production/quality D surfaces over a REAL
// store + identity bootstrap in an isolated temp dir, exercises the whole
// business flow (placement → binding → publish → eligibility disable/recheck/
// promote), and proves the new paths do not shadow the frozen capacity routes.
func TestDSurfaceHTTP(t *testing.T) {
	const secret = "d-http-acceptance-secret-0000000000000000000000000"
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
		"binding.read", "binding.manage", "eligibility.read", "eligibility.manage", "placement.read", "placement.manage", "routing.replay",
	})

	clock := func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC) }
	now := "2026-01-02T03:04:05Z"

	placements := dstore.NewStoreCollection[production.StoredLinePlacement](st, dstore.LinePlacementsSlot)
	bindings := dstore.NewStoreCollection[v21.ServiceBinding](st, dstore.ServiceBindingsSlot)
	eligibilities := dstore.NewStoreCollection[quality.SupplyEligibility](st, dstore.SupplyEligibilitiesSlot)

	prodSvc := production.New(st, svc, production.NewMockRuntime(clock),
		production.WithSubjectResolver(svc.SubjectFromRequest), production.WithPlacementsStore(placements), production.WithClock(clock))
	qualSvc := quality.New(st, svc, quality.WithAuthManager(mgr), quality.WithEligibilityStore(eligibilities), quality.WithNow(func() string { return now }))
	routeSvc := routing.New(st, svc, routing.NewMockUpstream(nil), routing.WithAuthenticator(mgr),
		routing.WithBindingsStore(bindings),
		// The binding → endpoint → lineRevision → placement closure (C3/DIFF-4).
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

	mux := http.NewServeMux()
	// Frozen capacity read surface — proves the D routes register alongside.
	mux.HandleFunc("GET /api/v2/capacity/lines/{id}", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("GET /api/v2/capacity/ledgers/{ledgerId}/slices", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	prodSvc.RegisterPlacements(mux)
	qualSvc.RegisterEligibility(mux)
	routeSvc.RegisterServiceBindings(mux)
	routeSvc.Register(mux)

	tok, _, err := mgr.Sign(&domain.User{ID: subject, Username: subject, Role: domain.RoleOpsOperator}, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	post := func(path, body string, hdr map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+tok)
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	if _, err := st.CommitM1(t.Context(), platform.Operation{}, func(state *domain.M1State, _ platform.Tx) (platform.Result, error) {
		state.LineRevisions = append(state.LineRevisions, domain.LineRevision{Metadata: domain.Metadata{ID: "rev-1"}, LineID: "line-a", Status: "active"})
		state.LineEndpoints = append(state.LineEndpoints, domain.LineEndpoint{Metadata: domain.Metadata{ID: "ep-a"}, LineID: "line-a", LineRevisionID: "rev-1", Status: "healthy"})
		return platform.Result{Status: http.StatusOK}, nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CommitM3(t.Context(), platform.Operation{}, func(state *domain.M3State, _ platform.Tx) (platform.Result, error) {
		state.RoutingProducts = append(state.RoutingProducts, domain.RoutingProduct{Metadata: domain.Metadata{ID: "product-a"}, SKUCode: "sku-a", Kind: "designated", ModelID: "model-a", Status: "active"})
		state.RoutingProducts = append(state.RoutingProducts, domain.RoutingProduct{Metadata: domain.Metadata{ID: "product-smart"}, SKUCode: "sku-smart", Kind: "smart", Status: "active"})
		state.SupplyBindings = append(state.SupplyBindings,
			domain.SupplyBinding{ProductID: "product-a", BindingKind: "line", LineIDs: []string{"line-a"}, Status: "active"},
			domain.SupplyBinding{ProductID: "product-smart", BindingKind: "line", LineIDs: []string{"line-a", "line-b"}, Status: "active"},
		)
		return platform.Result{Status: http.StatusOK}, nil
	}); err != nil {
		t.Fatal(err)
	}

	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	assertRoute := func(wantAvailable bool) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, server.URL+"/api/v2/routing/replay",
			strings.NewReader(`{"samples":[{"productOrModel":"sku-a"},{"productOrModel":"sku-smart"}]}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		var payload struct {
			Samples []struct {
				Deliverable bool
				Decision    domain.RouteDecision
			}
		}
		if err := json.Unmarshal(body, &payload); resp.StatusCode != http.StatusOK || err != nil || len(payload.Samples) != 2 {
			t.Fatalf("routing replay = %d (%s)", resp.StatusCode, body)
		}
		sample := payload.Samples[0]
		if sample.Deliverable != wantAvailable || (sample.Decision.ChosenGroup == "line-a") != wantAvailable {
			t.Fatalf("routing availability = %+v, want %v", sample, wantAvailable)
		}
		if !wantAvailable && (len(sample.Decision.Exclusions) != 1 || sample.Decision.Exclusions[0].Reason != "no published eligible endpoint") {
			t.Fatalf("missing eligibility exclusion: %+v", sample.Decision)
		}
		smart := payload.Samples[1]
		if smart.Decision.PolicyVersion == "" || !smart.Deliverable {
			t.Fatalf("smart routing must keep an available candidate and record its policy: %+v", smart)
		}
		if !wantAvailable && (smart.Decision.ChosenGroup != "line-b" || len(smart.Decision.Exclusions) != 1 || smart.Decision.Exclusions[0].LineID != "line-a") {
			t.Fatalf("smart routing should switch to the other bound line: %+v", smart)
		}

	}

	// 1) Production: pin the line revision to a cluster + joint acceptance.
	rec := post("/api/v2/line-placements", `{"lineRevisionId":"rev-1","clusterId":"cluster-a","placementVersion":1,"reason":"pin"}`, map[string]string{"Idempotency-Key": "lp-1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("placement create = %d (%s)", rec.Code, rec.Body.String())
	}
	var lp struct {
		ID       string `json:"id"`
		Revision uint64 `json:"revision"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &lp)
	rec = post("/api/v2/line-placements/"+lp.ID+"/accept", `{"acceptanceRef":"qa-1","reason":"joint"}`, map[string]string{"Idempotency-Key": "lp-2", "If-Match": `"1"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("placement accept = %d (%s)", rec.Code, rec.Body.String())
	}

	// 2) Routing: create + probe + publish a binding for that revision.
	rec = post("/api/v2/service-bindings", `{"serviceId":"svc","lineRevisionId":"rev-1","endpointId":"ep-a","policyVersion":"p1","weight":10,"reason":"onboard"}`, map[string]string{"Idempotency-Key": "sb-1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("binding create = %d (%s)", rec.Code, rec.Body.String())
	}
	var sb struct {
		ID       string `json:"id"`
		SupplyID string `json:"supplyId"`
		Revision uint64 `json:"revision"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &sb)
	if sb.SupplyID != "cluster-a:rev-1" {
		t.Fatalf("binding supplyId = %q, want the placement closure value", sb.SupplyID)
	}
	rec = post("/api/v2/service-bindings/"+sb.ID+"/probe", `{"healthy":true,"reason":"ok"}`, map[string]string{"Idempotency-Key": "sb-2", "If-Match": `"1"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("binding probe = %d (%s)", rec.Code, rec.Body.String())
	}
	rec = post("/api/v2/service-bindings/"+sb.ID+"/publish", `{}`, map[string]string{"Idempotency-Key": "sb-3", "If-Match": `"2"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("binding publish = %d (%s)", rec.Code, rec.Body.String())
	}

	assertRoute(true)

	// 3) Quality: disable → recheck → promote the supply.
	rec = post("/api/v2/supply-eligibility/cluster-a:rev-1/disable", `{"reason":"node fault"}`, map[string]string{"Idempotency-Key": "se-1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("eligibility disable = %d (%s)", rec.Code, rec.Body.String())
	}
	assertRoute(false)
	rec = post("/api/v2/supply-eligibility/cluster-a:rev-1/recheck", `{"healthy":false,"reason":"fault persists"}`, map[string]string{"Idempotency-Key": "se-failed", "If-Match": `"1"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("failed eligibility recheck = %d (%s)", rec.Code, rec.Body.String())
	}
	assertRoute(false)
	rec = post("/api/v2/supply-eligibility/cluster-a:rev-1/recheck", `{"healthy":true,"reason":"recovered"}`, map[string]string{"Idempotency-Key": "se-2", "If-Match": `"2"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("eligibility recheck = %d (%s)", rec.Code, rec.Body.String())
	}
	var re struct {
		SupplyVersion string `json:"supplyVersion"`
		Revision      uint64 `json:"revision"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &re)
	if re.SupplyVersion != "3" {
		t.Fatalf("supply version after recheck = %q", re.SupplyVersion)
	}
	rec = post("/api/v2/supply-eligibility/cluster-a:rev-1/promote", `{}`, map[string]string{"Idempotency-Key": "se-3", "If-Match": `"3"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("eligibility promote = %d (%s)", rec.Code, rec.Body.String())
	}

	assertRoute(true)

	rec = post("/api/v2/service-bindings/"+sb.ID+"/drain", `{"reason":"maintenance"}`, map[string]string{"Idempotency-Key": "sb-drain", "If-Match": `"3"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("binding drain = %d (%s)", rec.Code, rec.Body.String())
	}
	assertRoute(false)

	// 4) The D read surfaces answer and the frozen capacity paths are unshadowed.
	for _, p := range []string{
		"/api/v2/service-bindings",
		"/api/v2/supply-eligibility",
		"/api/v2/line-placements",
		"/api/v2/capacity/lines/l1",
		"/api/v2/capacity/ledgers/ld1/slices",
	} {
		if got := doGet(t, mux, p, tok).Code; got != http.StatusOK {
			t.Fatalf("GET %s = %d, want 200", p, got)
		}
	}
}

// TestDirectedDispatchGuards restates the V21-16/V21-17 dispatch invariants the
// data plane must not regress (指定模型不擅换 / 流式与批量重试护栏).
func TestDirectedDispatchGuards(t *testing.T) {
	if ok, _ := routing.ModelSwitchAllowed("designated", "m1", "m2", nil); ok {
		t.Fatal("designated model must not switch model")
	}
	if !routing.RetryAllowed(false, 1, 3) {
		t.Fatal("a not-yet-delivered first attempt may retry")
	}
	if routing.RetryAllowed(true, 1, 3) {
		t.Fatal("a partially streamed attempt must not be re-run (torn output)")
	}
	if !routing.BatchRowReusable("succeeded") || routing.BatchRowReusable("failed") {
		t.Fatal("only a succeeded batch row is reusable on retry")
	}
}
