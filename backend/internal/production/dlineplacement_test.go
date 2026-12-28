package production

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/routing/dstore"
)

type fakeAuthorizer struct{ deny map[string]bool }

func (f fakeAuthorizer) Authorize(_ context.Context, _, action string, _ domain.Scope, _ []string) error {
	if f.deny[action] {
		return errors.New("denied")
	}
	return nil
}

func newPlacementHTTP(t *testing.T) (*Service, *http.ServeMux, *dstore.Collection[StoredLinePlacement]) {
	t.Helper()
	col := dstore.NewCollection[StoredLinePlacement](nil)
	svc := New(nil, fakeAuthorizer{}, NewMockRuntime(func() time.Time {
		return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	}), WithSubjectResolver(func(*http.Request) (string, bool) { return "usr-d", true }), WithPlacementsStore(col))
	mux := http.NewServeMux()
	svc.RegisterPlacements(mux)
	return svc, mux, col
}

func pReq(t *testing.T, h http.Handler, method, path, body string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func pDecode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
	return v
}

func TestLinePlacementLifecycle(t *testing.T) {
	_, mux, col := newPlacementHTTP(t)

	body := `{"lineRevisionId":"rev-1","clusterId":"cluster-a","placementVersion":1,"reason":"pin to cluster"}`
	rec := pReq(t, mux, http.MethodPost, "/api/v2/line-placements", body, map[string]string{"Idempotency-Key": "k1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d (%s)", rec.Code, rec.Body.String())
	}
	p := pDecode[StoredLinePlacement](t, rec)
	if p.ClusterID != "cluster-a" || p.Revision != 1 {
		t.Fatalf("placement = %+v", p)
	}
	id := p.ID

	// duplicate revision → 409 DUPLICATE
	rec = pReq(t, mux, http.MethodPost, "/api/v2/line-placements", body, map[string]string{"Idempotency-Key": "k2"})
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "DUPLICATE") {
		t.Fatalf("duplicate = %d (%s)", rec.Code, rec.Body.String())
	}

	// accept with wrong If-Match → 409 REVISION_CONFLICT
	rec = pReq(t, mux, http.MethodPost, "/api/v2/line-placements/"+id+"/accept",
		`{"acceptanceRef":"qa-1","reason":"joint"}`, map[string]string{"Idempotency-Key": "k3", "If-Match": `"99"`})
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "REVISION_CONFLICT") {
		t.Fatalf("accept conflict = %d (%s)", rec.Code, rec.Body.String())
	}

	// accept correct → 200, acceptanceRef set, PlacementConfirmed emitted
	rec = pReq(t, mux, http.MethodPost, "/api/v2/line-placements/"+id+"/accept",
		`{"acceptanceRef":"qa-1","reason":"joint"}`, map[string]string{"Idempotency-Key": "k4", "If-Match": `"1"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("accept = %d (%s)", rec.Code, rec.Body.String())
	}
	accepted := pDecode[StoredLinePlacement](t, rec)
	if accepted.AcceptanceRef != "qa-1" || accepted.Revision != 2 {
		t.Fatalf("accepted = %+v", accepted)
	}
	events := col.Events()
	if len(events) != 1 || events[0].Type != "PlacementConfirmed" {
		t.Fatalf("events = %+v", events)
	}

	// migrate-check → new revision needed for another cluster
	rec = pReq(t, mux, http.MethodPost, "/api/v2/line-placements/"+id+"/migrate-check",
		`{"targetClusterId":"cluster-b"}`, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("migrate = %d", rec.Code)
	}
	mc := pDecode[struct {
		NeedNewRevision bool `json:"needNewRevision"`
	}](t, rec)
	if !mc.NeedNewRevision {
		t.Fatalf("migrate should require a new revision")
	}
}

func TestLinePlacementDeviceInUse(t *testing.T) {
	_, mux, _ := newPlacementHTTP(t)
	rec := pReq(t, mux, http.MethodPost, "/api/v2/line-placements",
		`{"lineRevisionId":"rev-1","clusterId":"cluster-a","deviceIds":["dev-1"],"reason":"r"}`,
		map[string]string{"Idempotency-Key": "k1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("first = %d", rec.Code)
	}
	// another placement (different revision) pinning the same device → DEVICE_IN_USE
	rec = pReq(t, mux, http.MethodPost, "/api/v2/line-placements",
		`{"lineRevisionId":"rev-2","clusterId":"cluster-b","deviceIds":["dev-1"],"reason":"r"}`,
		map[string]string{"Idempotency-Key": "k2"})
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "DEVICE_IN_USE") {
		t.Fatalf("device in use = %d (%s)", rec.Code, rec.Body.String())
	}
}

func TestPlacementPreviewV21_11Guard(t *testing.T) {
	_, mux, _ := newPlacementHTTP(t)

	// fragment: 8-card replica across two 4-card machines, no verified cross-machine interconnect
	body := `{"lineRevisionId":"rev-1","tenant":"t-me","groups":[{"resourceGroupId":"rg-full","clusterGroupId":"cg-a","role":"full","cardsPerReplica":8,"replicas":1}],"machines":[{"nodeId":"n1","cardsPerNode":8,"freeCards":4},{"nodeId":"n2","cardsPerNode":8,"freeCards":4}]}`
	rec := pReq(t, mux, http.MethodPost, "/api/v2/line-placements/preview", body, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("preview = %d", rec.Code)
	}
	prev := pDecode[struct {
		Assignments []GroupAssignment `json:"assignments"`
		Exclusions  []GroupExclusion  `json:"exclusions"`
	}](t, rec)
	if len(prev.Assignments) != 0 || len(prev.Exclusions) != 1 || prev.Exclusions[0].Reason != "fragment" {
		t.Fatalf("fragment preview = %+v", prev)
	}

	// isolation: exclusive machine belongs to another tenant
	body = `{"lineRevisionId":"rev-1","tenant":"t-me","groups":[{"resourceGroupId":"rg-full","clusterGroupId":"cg-a","role":"full","cardsPerReplica":8,"replicas":1}],"machines":[{"nodeId":"n1","cardsPerNode":8,"freeCards":8,"exclusiveTenant":"t-other"}]}`
	rec = pReq(t, mux, http.MethodPost, "/api/v2/line-placements/preview", body, nil)
	prev = pDecode[struct {
		Assignments []GroupAssignment `json:"assignments"`
		Exclusions  []GroupExclusion  `json:"exclusions"`
	}](t, rec)
	if len(prev.Exclusions) != 1 || prev.Exclusions[0].Reason != "isolation" {
		t.Fatalf("isolation preview = %+v", prev)
	}

	// healthy: one 8-card machine with 8 free cards → assigned
	body = `{"lineRevisionId":"rev-1","tenant":"t-me","groups":[{"resourceGroupId":"rg-full","clusterGroupId":"cg-a","role":"full","cardsPerReplica":8,"replicas":1}],"machines":[{"nodeId":"n1","cardsPerNode":8,"freeCards":8}]}`
	rec = pReq(t, mux, http.MethodPost, "/api/v2/line-placements/preview", body, nil)
	prev = pDecode[struct {
		Assignments []GroupAssignment `json:"assignments"`
		Exclusions  []GroupExclusion  `json:"exclusions"`
	}](t, rec)
	if len(prev.Assignments) != 1 || len(prev.Exclusions) != 0 {
		t.Fatalf("healthy preview = %+v", prev)
	}
}

func TestPlacementScopeDenied(t *testing.T) {
	col := dstore.NewCollection[StoredLinePlacement](nil)
	deny := New(nil, fakeAuthorizer{deny: map[string]bool{ActionPlacementRead: true}},
		NewMockRuntime(nil), WithSubjectResolver(func(*http.Request) (string, bool) { return "usr-d", true }), WithPlacementsStore(col))
	mux := http.NewServeMux()
	deny.RegisterPlacements(mux)
	rec := pReq(t, mux, http.MethodGet, "/api/v2/line-placements", "{}", nil)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "SCOPE_DENIED") {
		t.Fatalf("scope denied = %d (%s)", rec.Code, rec.Body.String())
	}
}
