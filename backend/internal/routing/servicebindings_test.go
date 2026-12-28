package routing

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
	"token-factory/internal/v21"
)

type fakeAuthorizer struct{ deny map[string]bool }

func (f fakeAuthorizer) Authorize(_ context.Context, _, action string, _ domain.Scope, _ []string) error {
	if f.deny[action] {
		return errors.New("denied")
	}
	return nil
}

func newBindingHTTP(t *testing.T) (*Service, *http.ServeMux, *dstore.Collection[v21.ServiceBinding]) {
	t.Helper()
	col := dstore.NewCollection[v21.ServiceBinding](nil)
	svc := New(nil, fakeAuthorizer{}, nil,
		WithBindingsStore(col),
		WithSubjectResolver(func(*http.Request) (string, bool) { return "usr-d", true }),
		WithClock(func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC) }))
	mux := http.NewServeMux()
	svc.RegisterServiceBindings(mux)
	return svc, mux, col
}

func doReq(t *testing.T, h http.Handler, method, path, body string, hdr map[string]string) *httptest.ResponseRecorder {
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

func decode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode body %q: %v", rec.Body.String(), err)
	}
	return v
}

func createBinding(t *testing.T, mux *http.ServeMux, key, endpoint string) v21.ServiceBinding {
	t.Helper()
	body := `{"serviceId":"svc","lineRevisionId":"rev-1","endpointId":"` + endpoint + `","policyVersion":"p1","weight":10,"reason":"onboard"}`
	rec := doReq(t, mux, http.MethodPost, "/api/v2/service-bindings", body, map[string]string{"Idempotency-Key": key})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d (%s)", rec.Code, rec.Body.String())
	}
	var parsed struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return v21.ServiceBinding{Metadata: v21.Metadata{ID: parsed.ID}, Status: parsed.Status}
}

func TestServiceBindingLifecycle(t *testing.T) {
	_, mux, _ := newBindingHTTP(t)

	b := createBinding(t, mux, "k-create", "ep-a")
	if b.Status != v21.BindingPending {
		t.Fatalf("new binding status = %q, want pending_verify", b.Status)
	}
	id := b.ID

	// probe healthy: pending → available (accepting)
	rec := doReq(t, mux, http.MethodPost, "/api/v2/service-bindings/"+id+"/probe",
		`{"healthy":true,"reason":"healthcheck ok"}`, map[string]string{"Idempotency-Key": "k-probe1", "If-Match": `"1"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("probe = %d (%s)", rec.Code, rec.Body.String())
	}

	// publish: sets healthAt, stays available
	rec = doReq(t, mux, http.MethodPost, "/api/v2/service-bindings/"+id+"/publish", `{}`,
		map[string]string{"Idempotency-Key": "k-pub", "If-Match": `"2"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("publish = %d (%s)", rec.Code, rec.Body.String())
	}
	v := decode[struct {
		Status         string `json:"status"`
		PublishedCount int    `json:"publishedCount"`
		TotalWeight    int    `json:"totalWeight"`
		Revision       uint64 `json:"revision"`
	}](t, rec)
	if v.Status != v21.BindingAvailable || v.Revision != 3 {
		t.Fatalf("after publish status=%q revision=%d", v.Status, v.Revision)
	}

	// drain: weight 0, no longer accepting
	rec = doReq(t, mux, http.MethodPost, "/api/v2/service-bindings/"+id+"/drain", `{}`,
		map[string]string{"Idempotency-Key": "k-drain", "If-Match": `"3"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("drain = %d (%s)", rec.Code, rec.Body.String())
	}
	d := decode[struct {
		Status      string `json:"status"`
		Weight      int    `json:"weight"`
		TotalWeight int    `json:"totalWeight"`
	}](t, rec)
	if d.Status != v21.BindingDraining || d.Weight != 0 || d.TotalWeight != 0 {
		t.Fatalf("after drain status=%q weight=%d totalWeight=%d", d.Status, d.Weight, d.TotalWeight)
	}
}

func TestServiceBindingIdempotencyAndConflict(t *testing.T) {
	_, mux, _ := newBindingHTTP(t)

	body := `{"serviceId":"svc","lineRevisionId":"rev-1","endpointId":"ep-a","policyVersion":"p1","weight":10,"reason":"onboard"}`
	r1 := doReq(t, mux, http.MethodPost, "/api/v2/service-bindings", body, map[string]string{"Idempotency-Key": "k1"})
	if r1.Code != http.StatusCreated {
		t.Fatalf("create = %d", r1.Code)
	}
	// replay same key+body returns the same 201 body.
	r2 := doReq(t, mux, http.MethodPost, "/api/v2/service-bindings", body, map[string]string{"Idempotency-Key": "k1"})
	if r2.Code != http.StatusCreated || r2.Body.String() != r1.Body.String() {
		t.Fatalf("replay = %d body mismatch", r2.Code)
	}
	// same key + different body → 409 IDEMPOTENCY_CONFLICT.
	other := `{"serviceId":"svc","lineRevisionId":"rev-1","endpointId":"ep-b","policyVersion":"p1","weight":10,"reason":"onboard"}`
	r3 := doReq(t, mux, http.MethodPost, "/api/v2/service-bindings", other, map[string]string{"Idempotency-Key": "k1"})
	if r3.Code != http.StatusConflict {
		t.Fatalf("idempotency conflict = %d, want 409", r3.Code)
	}
	if !strings.Contains(r3.Body.String(), "IDEMPOTENCY_CONFLICT") {
		t.Fatalf("conflict body = %s", r3.Body.String())
	}
}

func TestServiceBindingIfMatchAndScopeDenied(t *testing.T) {
	_, mux, _ := newBindingHTTP(t)
	b := createBinding(t, mux, "k-c", "ep-a")

	// wrong If-Match → 409 REVISION_CONFLICT
	rec := doReq(t, mux, http.MethodPost, "/api/v2/service-bindings/"+b.ID+"/probe",
		`{"healthy":true,"reason":"h"}`, map[string]string{"Idempotency-Key": "k-p", "If-Match": `"99"`})
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "REVISION_CONFLICT") {
		t.Fatalf("if-match conflict = %d (%s)", rec.Code, rec.Body.String())
	}

	// denying authorizer → 403 SCOPE_DENIED
	col := dstore.NewCollection[v21.ServiceBinding](nil)
	deny := New(nil, fakeAuthorizer{deny: map[string]bool{ActionBindingRead: true}}, nil,
		WithBindingsStore(col),
		WithSubjectResolver(func(*http.Request) (string, bool) { return "usr-d", true }))
	mux2 := http.NewServeMux()
	deny.RegisterServiceBindings(mux2)
	rec = doReq(t, mux2, http.MethodGet, "/api/v2/service-bindings", "{}", nil)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "SCOPE_DENIED") {
		t.Fatalf("scope denied = %d (%s)", rec.Code, rec.Body.String())
	}
}

func TestServiceBindingRollbackFallsBack(t *testing.T) {
	_, mux, _ := newBindingHTTP(t)
	a := createBinding(t, mux, "k-a", "ep-a")
	b := createBinding(t, mux, "k-b", "ep-b")
	_ = a

	// publish both (probe healthy then publish).
	for id, rev := range map[string]string{b.ID: "1", a.ID: "1"} {
		doReq(t, mux, http.MethodPost, "/api/v2/service-bindings/"+id+"/probe", `{"healthy":true,"reason":"h"}`,
			map[string]string{"Idempotency-Key": "kp-" + id, "If-Match": `"` + rev + `"`})
		doReq(t, mux, http.MethodPost, "/api/v2/service-bindings/"+id+"/publish", `{}`,
			map[string]string{"Idempotency-Key": "pb-" + id, "If-Match": `"2"`})
	}

	rec := doReq(t, mux, http.MethodPost, "/api/v2/service-bindings/"+b.ID+"/rollback", `{}`,
		map[string]string{"Idempotency-Key": "k-rb", "If-Match": `"3"`})
	if rec.Code != http.StatusOK {
		t.Fatalf("rollback = %d (%s)", rec.Code, rec.Body.String())
	}
	v := decode[struct {
		Status             string `json:"status"`
		FallbackEndpointID string `json:"fallbackEndpointId"`
	}](t, rec)
	if v.Status != v21.BindingDraining {
		t.Fatalf("rollback status = %q", v.Status)
	}
	if v.FallbackEndpointID != "ep-a" {
		t.Fatalf("fallback endpoint = %q, want ep-a", v.FallbackEndpointID)
	}
}

// TestResolveSuppliesViaResolver exercises the cross-module supply identity seam.
func TestResolveSuppliesViaResolver(t *testing.T) {
	col := dstore.NewCollection[v21.ServiceBinding](nil)
	svc := New(nil, fakeAuthorizer{}, nil,
		WithBindingsStore(col),
		WithSubjectResolver(func(*http.Request) (string, bool) { return "usr-d", true }),
		WithSupplyResolver(func(b ServiceBinding) EndpointSupply {
			return EndpointSupply{EndpointID: b.EndpointID, SupplyID: "sup-" + b.EndpointID}
		}))
	mux := http.NewServeMux()
	svc.RegisterServiceBindings(mux)
	rec := doReq(t, mux, http.MethodPost, "/api/v2/service-bindings",
		`{"serviceId":"svc","lineRevisionId":"rev-1","endpointId":"ep-a","policyVersion":"p1","weight":10,"reason":"onboard"}`,
		map[string]string{"Idempotency-Key": "k"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d", rec.Code)
	}
	v := decode[struct {
		SupplyID string `json:"supplyId"`
	}](t, rec)
	if v.SupplyID != "sup-ep-a" {
		t.Fatalf("supplyId = %q", v.SupplyID)
	}
}
