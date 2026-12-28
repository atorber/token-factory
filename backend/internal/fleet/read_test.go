package fleet

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/v21"
)

// denyAuthorizer denies every action, modelling a scope-denied caller.
type denyAuthorizer struct{}

func (denyAuthorizer) Authorize(context.Context, string, string, domain.Scope, []string) error {
	return errors.New("denied")
}

func newReadEnv(subject func(*http.Request) (string, bool), authz platform.Authorizer) (*Service, http.Handler) {
	svc := New(NewStore(), NewMockBootstrap(), NewMockOperations(),
		WithClock(func() string { return "2026-01-01T00:00:00Z" }),
		WithSubjectResolver(subject),
	)
	if authz != nil {
		WithAuthorizer(authz)(svc)
	}
	mux := http.NewServeMux()
	svc.Register(mux)
	return svc, mux
}

func seedBootstrap(t *testing.T, svc *Service, node string) {
	t.Helper()
	if _, err := svc.Bootstrap(BootstrapSpec{NodeID: node, CredentialRef: "cred-" + node, ExpectedFingerprint: FakeFingerprint(node), AgentVersion: "v1"}); err != nil {
		t.Fatalf("bootstrap %s: %v", node, err)
	}
}

func TestTakeoverDetailCropsFieldsAndNoSecrets(t *testing.T) {
	svc, _ := newReadEnv(func(*http.Request) (string, bool) { return "usr-ops", true }, nil)
	seedBootstrap(t, svc, "n1")
	if err := svc.Heartbeat("n1", Heartbeat{Generation: 0, Seq: 1, AgentVersion: "v1"}); err != nil {
		t.Fatal(err)
	}

	d := svc.Takeover("n1")
	if d.State != v21.TakeoverManaged {
		t.Fatalf("state = %q, want managed", d.State)
	}
	if d.Health != v21.HealthHealthy {
		t.Fatalf("health = %q, want healthy", d.Health)
	}
	if !d.Managed {
		t.Fatal("managed should be true")
	}
	if d.Binding == nil {
		t.Fatal("binding view missing")
	}
	if d.Binding.Generation != 0 || d.Binding.AgentID != "agent-n1" {
		t.Fatalf("unexpected binding view: %+v", d.Binding)
	}
	if d.Binding.CertRef != "cert-n1-g0" {
		t.Fatalf("certRef = %q", d.Binding.CertRef)
	}
	if d.Bootstrap == nil || len(d.Bootstrap.CompletedSteps) != len(BootstrapSteps) {
		t.Fatalf("bootstrap progress missing/incomplete: %+v", d.Bootstrap)
	}
	if d.Bootstrap.FailedStep != "" || d.Bootstrap.LastErrorCode != "" {
		t.Fatalf("unexpected bootstrap failure: %+v", d.Bootstrap)
	}

	// Field-cropping: the runtime cert (issuedAt/expiresAt/revoked) must not leak,
	// and no bare secret key may appear in the serialized read surface.
	raw, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	body := string(raw)
	for _, forbiddenKey := range []string{`"secret"`, `"password"`, `"privateKey"`, `"token"`, `"credential"`, `"kubeconfig"`, `"key"`} {
		if strings.Contains(body, forbiddenKey) {
			t.Fatalf("read surface leaked forbidden key %s in %s", forbiddenKey, body)
		}
	}
	for _, forbiddenField := range []string{`"issuedAt"`, `"expiresAt"`, `"revoked"`, `"addressRef"`, `"serialRef"`} {
		if strings.Contains(body, forbiddenField) {
			t.Fatalf("read surface leaked runtime/identity field %s in %s", forbiddenField, body)
		}
	}
}

func TestTakeoverDetailUnmanagedForUnknownNode(t *testing.T) {
	svc, _ := newReadEnv(func(*http.Request) (string, bool) { return "usr-ops", true }, nil)
	d := svc.Takeover("ghost")
	if d.State != v21.TakeoverUnmanaged {
		t.Fatalf("state = %q, want unmanaged", d.State)
	}
	if d.Binding != nil || d.Bootstrap != nil {
		t.Fatalf("unknown node should have no binding/bootstrap: %+v", d)
	}
}

func TestTakeoverInitializingFromPartialBootstrap(t *testing.T) {
	boot := NewMockBootstrap()
	svc := New(NewStore(), boot, NewMockOperations(), WithClock(func() string { return "2026-01-01T00:00:00Z" }))
	boot.InterruptInstall("n1", 1)
	_, err := svc.Bootstrap(BootstrapSpec{NodeID: "n1", CredentialRef: "c", ExpectedFingerprint: FakeFingerprint("n1"), AgentVersion: "v1"})
	if err == nil {
		t.Fatal("expected install interrupt")
	}
	d := svc.Takeover("n1")
	if d.State != v21.TakeoverInitializing {
		t.Fatalf("state = %q, want initializing", d.State)
	}
	if d.Bootstrap == nil || d.Bootstrap.FailedStep != "install_agent" {
		t.Fatalf("bootstrap checkpoint not reflected: %+v", d.Bootstrap)
	}
}

func TestListBindingViewsDeterministic(t *testing.T) {
	svc, _ := newReadEnv(func(*http.Request) (string, bool) { return "usr-ops", true }, nil)
	seedBootstrap(t, svc, "b-node")
	seedBootstrap(t, svc, "a-node")
	items := svc.ListBindingViews("")
	if len(items) != 2 || items[0].NodeID != "a-node" || items[1].NodeID != "b-node" {
		t.Fatalf("expected sorted [a-node b-node], got %v", items)
	}
	one := svc.ListBindingViews("a-node")
	if len(one) != 1 || one[0].NodeID != "a-node" {
		t.Fatalf("filter failed: %v", one)
	}
}

// ---------- HTTP smoke: routes / status / permission / field cropping ----------

func doGet(t *testing.T, h http.Handler, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestHTTPTakeoverDetailRead(t *testing.T) {
	svc, h := newReadEnv(func(*http.Request) (string, bool) { return "usr-ops", true }, nil)
	seedBootstrap(t, svc, "n1")

	rec := doGet(t, h, "/api/v2/nodes/n1/takeover")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var d TakeoverDetail
	if err := json.Unmarshal(rec.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	if d.State != v21.TakeoverManaged || d.Binding == nil {
		t.Fatalf("unexpected detail: %+v", d)
	}
}

func TestHTTPAgentBindingsRead(t *testing.T) {
	svc, h := newReadEnv(func(*http.Request) (string, bool) { return "usr-ops", true }, nil)
	seedBootstrap(t, svc, "n1")
	seedBootstrap(t, svc, "n2")

	rec := doGet(t, h, "/api/v2/agent-bindings")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var list struct {
		Items []BindingView `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 2 {
		t.Fatalf("expected 2 bindings, got %d", len(list.Items))
	}

	rec = doGet(t, h, "/api/v2/agent-bindings?nodeId=n1")
	_ = json.Unmarshal(rec.Body.Bytes(), &list)
	if len(list.Items) != 1 || list.Items[0].NodeID != "n1" {
		t.Fatalf("nodeId filter failed: %+v", list.Items)
	}
}

func TestHTTPUnauthenticatedReturns401(t *testing.T) {
	// No subject resolver configured => unauthenticated (401), not scope-denied.
	_, h := newReadEnv(nil, nil)
	rec := doGet(t, h, "/api/v2/nodes/n1/takeover")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401 body=%s", rec.Code, rec.Body.String())
	}
	var e struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if e.Code != v21.CodeUnauthenticated {
		t.Fatalf("code = %q, want UNAUTHENTICATED", e.Code)
	}
}

func TestHTTPScopeDeniedReturns403ScopeDenied(t *testing.T) {
	// Subject resolves but authorizer denies => 403 SCOPE_DENIED (A-CONTRACTS §2.4).
	_, h := newReadEnv(func(*http.Request) (string, bool) { return "usr-ops", true }, denyAuthorizer{})
	rec := doGet(t, h, "/api/v2/nodes/n1/takeover")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 body=%s", rec.Code, rec.Body.String())
	}
	var e struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if e.Code != v21.CodeScopeDenied {
		t.Fatalf("code = %q, want SCOPE_DENIED", e.Code)
	}
}

func TestHTTPTakeoverMissingNodeIdInvalidArgument(t *testing.T) {
	svc, _ := newReadEnv(func(*http.Request) (string, bool) { return "usr-ops", true }, nil)
	// Call the handler directly (no mux path-value) to exercise the empty-nodeId guard.
	req := httptest.NewRequest(http.MethodGet, "/api/v2/nodes//takeover", nil)
	rec := httptest.NewRecorder()
	svc.handleGetTakeover(rec, req)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422 body=%s", rec.Code, rec.Body.String())
	}
}
