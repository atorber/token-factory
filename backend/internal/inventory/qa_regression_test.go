package inventory

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"token-factory/internal/domain"
)

// D-B-01: list/read endpoints resolve an empty factoryId to the historical default
// factory (matching the identity grant API default that maps empty scope.factoryId
// to factory-default). A subject holding a factory-default inventory.read grant can
// query without an explicit factoryId; an explicit unauthorized factory still
// default-denies; a subject with no grant still gets 403.
func TestReadEndpointsResolveEmptyFactoryToDefault(t *testing.T) {
	st := newState()
	now := "2027-01-01T00:00:00Z"
	st.Factories = append(st.Factories, &Factory{ID: domain.DefaultFactoryID, Name: "历史兼容工厂", Legacy: true, Status: CenterActive})
	st.Nodes = append(st.Nodes, &Node{ID: "node-d", FactoryID: domain.DefaultFactoryID, Machine: "H800-8", Revision: 1, CreatedAt: now})
	st.Leases = append(st.Leases, &Lease{ID: "lease-d", NodeID: "node-d", FactoryID: domain.DefaultFactoryID, Start: now, Status: LeaseActive, Revision: 1})

	ga := NewGrantAuthorizer()
	ga.Allow("u-def", "inventory.read", domain.Scope{FactoryID: domain.DefaultFactoryID})
	svc := New(NewStoreWith(st), ga, WithClock(FixtureClock()))

	nodes, err := svc.ListNodes(ctx(), "u-def", "")
	if err != nil {
		t.Fatalf("list nodes with empty factoryId: %v", err)
	}
	if len(nodes) != 1 || nodes[0].ID != "node-d" {
		t.Fatalf("want the factory-default node, got %+v", nodes)
	}

	leases, err := svc.ListLeases(ctx(), "u-def", "")
	if err != nil || len(leases) != 1 || leases[0].ID != "lease-d" {
		t.Fatalf("list leases with empty factoryId: %+v err=%v", leases, err)
	}

	sum, err := svc.Inventory(ctx(), "u-def", "", time.Time{})
	if err != nil {
		t.Fatalf("inventory with empty factoryId: %v", err)
	}
	if sum.FactoryID != domain.DefaultFactoryID {
		t.Fatalf("inventory factoryId should resolve to default, got %q", sum.FactoryID)
	}

	// Explicit other factory without grant → still 403.
	if _, err := svc.ListNodes(ctx(), "u-def", "factory-other"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("explicit unauthorized factory must be forbidden, got %v", err)
	}
	// No grant at all → still 403 (even with empty factoryId).
	if _, err := svc.ListNodes(ctx(), "u-stranger", ""); !errors.Is(err, ErrForbidden) {
		t.Fatalf("no grant must be forbidden, got %v", err)
	}
}

// D-B-01 (HTTP-level): the list endpoints return 200 for a factory-default-scoped
// subject without an explicit factoryId, and still deny an explicit unauthorized
// factory or a subject with no grant.
func TestListEndpointsHTTPResolveEmptyFactory(t *testing.T) {
	st := newState()
	now := "2027-01-01T00:00:00Z"
	st.Nodes = append(st.Nodes, &Node{ID: "node-d", FactoryID: domain.DefaultFactoryID, Machine: "H800-8", Revision: 1, CreatedAt: now})
	st.Leases = append(st.Leases, &Lease{ID: "lease-d", NodeID: "node-d", FactoryID: domain.DefaultFactoryID, Start: now, Status: LeaseActive, Revision: 1})

	ga := NewGrantAuthorizer()
	ga.Allow("u-def", "inventory.read", domain.Scope{FactoryID: domain.DefaultFactoryID})
	svc := New(NewStoreWith(st), ga,
		WithClock(FixtureClock()),
		WithSubjectResolver(func(r *http.Request) (string, bool) {
			s := r.Header.Get("X-Test-Subject")
			return s, s != ""
		}))
	mux := http.NewServeMux()
	svc.Register(mux)

	do := func(subject, path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if subject != "" {
			req.Header.Set("X-Test-Subject", subject)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	// No factoryId → resolves to factory-default → 200 with the default node.
	rec := do("u-def", "/api/v2/nodes")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v2/nodes without factoryId: %d %s", rec.Code, rec.Body.String())
	}
	var nodes struct {
		Items []Node `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &nodes); err != nil || len(nodes.Items) != 1 || nodes.Items[0].ID != "node-d" {
		t.Fatalf("unexpected nodes body: %s", rec.Body.String())
	}

	rec = do("u-def", "/api/v2/node-leases")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v2/node-leases without factoryId: %d %s", rec.Code, rec.Body.String())
	}
	rec = do("u-def", "/api/v2/inventory")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v2/inventory without factoryId: %d %s", rec.Code, rec.Body.String())
	}
	var inv InventorySummary
	if err := json.Unmarshal(rec.Body.Bytes(), &inv); err != nil || inv.FactoryID != domain.DefaultFactoryID {
		t.Fatalf("unexpected inventory body: %s", rec.Body.String())
	}

	// Explicit other factory without grant → 403.
	if rec := do("u-def", "/api/v2/nodes?factoryId=factory-other"); rec.Code != http.StatusForbidden {
		t.Fatalf("explicit unauthorized factory should be 403, got %d", rec.Code)
	}
	// No grant → 403.
	if rec := do("u-stranger", "/api/v2/nodes"); rec.Code != http.StatusForbidden {
		t.Fatalf("no grant should be 403, got %d", rec.Code)
	}
	// Anonymous → 401.
	if rec := do("", "/api/v2/nodes"); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous should be 401, got %d", rec.Code)
	}
}

// D-B-03: bind-factory materializes the historical factory-default projection on
// an empty store (no st.Factories entry), producing a unique pool + attribution
// without auto-seeding demo data. Repeat bind is idempotent; a second centre
// cannot re-bind the now-attributed factory.
func TestBindLegacyFactoryDefaultOnEmptyStore(t *testing.T) {
	st := newState()
	st.Centers = append(st.Centers,
		&Center{ID: "center-x", Code: "cx", Status: CenterActive, Revision: 1, CreatedAt: "2027-01-01T00:00:00Z"},
		&Center{ID: "center-y", Code: "cy", Status: CenterActive, Revision: 1, CreatedAt: "2027-01-01T00:00:00Z"},
	)
	ga := NewGrantAuthorizer()
	ga.Allow("u-admin", "factory.bind", domain.Scope{})
	svc := New(NewStoreWith(st), ga, WithClock(FixtureClock()))

	f, err := svc.BindFactory(ctx(), testOp("b1"), "u-admin", "center-x", domain.DefaultFactoryID, "绑定存量默认厂")
	if err != nil {
		t.Fatalf("bind legacy factory-default on empty store: %v", err)
	}
	if f.ID != domain.DefaultFactoryID || f.CenterID != "center-x" {
		t.Fatalf("bad bound factory: %+v", f)
	}

	var pools, factories int
	svc.Store().Read(func(st *State) {
		factories = len(st.Factories)
		for _, p := range st.Pools {
			if p.FactoryID == domain.DefaultFactoryID {
				pools++
			}
		}
	})
	if factories != 1 {
		t.Fatalf("want 1 materialized factory, got %d", factories)
	}
	if pools != 1 {
		t.Fatalf("want one unique pool for factory-default, got %d", pools)
	}

	// Re-bind same centre → idempotent, still one factory + one pool.
	if _, err := svc.BindFactory(ctx(), testOp("b2"), "u-admin", "center-x", domain.DefaultFactoryID, "重复绑定"); err != nil {
		t.Fatalf("re-bind same centre: %v", err)
	}
	svc.Store().Read(func(st *State) {
		factories = len(st.Factories)
		pools = len(st.Pools)
	})
	if factories != 1 || pools != 1 {
		t.Fatalf("re-bind must not duplicate: factories=%d pools=%d", factories, pools)
	}

	// Cross-centre re-bind of the attributed factory → conflict.
	if _, err := svc.BindFactory(ctx(), testOp("b3"), "u-admin", "center-y", domain.DefaultFactoryID, "跨中心绑定"); err == nil {
		t.Fatal("cross-centre bind of attributed factory-default must conflict")
	} else {
		var ae *APIError
		if !errors.As(err, &ae) || ae.Status != 409 {
			t.Fatalf("cross-centre bind should be 409, got %v", err)
		}
	}
}