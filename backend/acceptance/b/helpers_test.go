//go:build b

// Package b hosts the V2.1 phase-B (中心与节点) black-box acceptance tests. It is
// compiled only under `-tags=b` and never affects the default `go test ./...`
// baseline. All tests use isolated in-memory fixtures (no repository data/, no
// external calls, no real credentials).
//
// Entry point: go test -race -tags=b ./acceptance/b/...
package b

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/inventory"
)

// stack wires the phase-B inventory service over the shared R24 fixture, with a
// grant-based in-memory authorizer and the HTTP routes mounted on a ServeMux.
type stack struct {
	svc    *inventory.Service
	store  *inventory.Store
	authz  *inventory.GrantAuthorizer
	mux    *http.ServeMux
	fields map[string]string // header key -> test field
}

func newStack(t *testing.T, seed *inventory.State, opts ...inventory.Option) *stack {
	t.Helper()
	var st *inventory.Store
	if seed == nil {
		st = inventory.NewStore()
	} else {
		st = inventory.NewStoreWith(seed)
	}
	authz := inventory.NewGrantAuthorizer()
	opts = append([]inventory.Option{
		inventory.WithClock(inventory.FixtureClock()),
		inventory.WithSubjectResolver(func(r *http.Request) (string, bool) {
			s := r.Header.Get("X-Test-Subject")
			return s, s != ""
		}),
	}, opts...)
	svc := inventory.New(st, authz, opts...)
	mux := http.NewServeMux()
	svc.Register(mux)
	return &stack{svc: svc, store: st, authz: authz, mux: mux}
}

func ctx() context.Context { return context.Background() }

func op(key string) inventory.Operation {
	return inventory.Operation{Scope: "acc", Key: key, PayloadDigest: inventory.HashDigest([]byte(key))}
}

// center admin grants (centre manage/read + factory read/bind/create).
func grantCenterAdmin(a *inventory.GrantAuthorizer, subject string) {
	a.Allow(subject, "center.manage", domain.Scope{})
	a.Allow(subject, "center.read", domain.Scope{})
	a.Allow(subject, "factory.read", domain.Scope{})
	a.Allow(subject, "factory.bind", domain.Scope{})
	a.Allow(subject, "factory.create", domain.Scope{})
}

// factory operations grants (delivery accept/release + inventory read + drafts).
func grantFactoryOps(a *inventory.GrantAuthorizer, subject, factoryID string) {
	sc := domain.Scope{FactoryID: factoryID}
	a.Allow(subject, "demand.write", domain.Scope{})
	a.Allow(subject, "node.accept", domain.Scope{})
	a.Allow(subject, "node.release", domain.Scope{})
	a.Allow(subject, "inventory.read", sc)
	a.Allow(subject, "build.write", sc)
	a.Allow(subject, "build.read", sc)
}

// --- HTTP helpers ---

func (s *stack) do(t *testing.T, method, path, subject, idemKey string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, r)
	req.Header.Set("Content-Type", "application/json")
	if subject != "" {
		req.Header.Set("X-Test-Subject", subject)
	}
	if idemKey != "" {
		req.Header.Set("Idempotency-Key", idemKey)
	}
	rec := httptest.NewRecorder()
	s.mux.ServeHTTP(rec, req)
	return rec
}

func decode(t *testing.T, rec *httptest.ResponseRecorder, dst any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), dst); err != nil {
		t.Fatalf("decode %d %s: %v", rec.Code, rec.Body.String(), err)
	}
}

func codeOf(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var m map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	if c, ok := m["code"].(string); ok {
		return c
	}
	return ""
}

// fixedClock is shared with the fixture.
func fixedClock() time.Time { return inventory.FixtureClock()() }

// nilScope is a wildcard factory scope (platform-wide grants).
func nilScope() domain.Scope { return domain.Scope{} }

// inventoryScope scopes an inventory read grant to one factory.
func inventoryScope(factoryID string) domain.Scope {
	return domain.Scope{FactoryID: factoryID}
}
