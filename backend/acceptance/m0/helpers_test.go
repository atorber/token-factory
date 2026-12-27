//go:build m0

// Package m0 hosts black-box M0 acceptance tests. It is compiled only under
// `-tags=m0` and never affects the default `go test ./...` baseline.
//
// Entry points follow docs/v2/contracts/M0-CONTRACTS.md "QA 入口与验收":
//
//	go test -race -tags=m0 ./acceptance/m0/... -run 'TestT17|TestT18|TestT20|TestMigration'
package m0

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/gateway"
	"token-factory/internal/metering"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/worker"
)

// newServerWithStore builds a Server wired to an in-memory store (empty path)
// or a persistent store under dir (temp data dir). dir == "" keeps memory-only.
func newTestServer(t *testing.T, dir string) http.Handler {
	t.Helper()
	st := newStore(t, dir)
	authMgr := auth.NewManager("qa-m0-test-secret")
	broker := sse.NewBroker()
	comp := compute.NewMockProvider(st)
	meter := metering.NewEngine(st)
	gw := gateway.New(st, meter, broker)
	wk := worker.New(st, comp, broker, filepath.Join(t.TempDir(), "objects"))
	srv := api.NewServer(st, authMgr, comp, meter, gw, wk, broker, "")
	return srv.Routes()
}

func newStore(t *testing.T, dir string) *store.Store {
	t.Helper()
	var path string
	if dir != "" {
		path = filepath.Join(dir, "state.json")
	}
	st, err := store.New(path)
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	return st
}

func doJSON(t *testing.T, h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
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
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// pendingSkip returns a sub-test func that skips with a greppable "pending:" marker.
// Use for contract behaviors whose implementation (track A/B/C) is not yet merged.
func pendingSkip(reason string) func(*testing.T) {
	return func(t *testing.T) {
		t.Skipf("pending: %s", reason)
	}
}

func login(t *testing.T, h http.Handler, user, pass string) string {
	t.Helper()
	rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", "", map[string]string{
		"username": user, "password": pass,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login %s failed: %d %s", user, rec.Code, rec.Body.String())
	}
	var out struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Token
}
