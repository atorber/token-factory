//go:build c

package c

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"token-factory/internal/clusters"
	"token-factory/internal/fleet"
)

const fixedNow = "2026-01-01T00:00:00Z"

func fixedClock() func() string { return func() string { return fixedNow } }

// cenv is the fully-wired C-track stack: fleet (bootstrap/agent/ops) + clusters
// (cluster/group/placement) with fleet surfacing its ManagedProbe to clusters.
type cenv struct {
	fleet    *fleet.Service
	clusters *clusters.Service
	boot     *fleet.MockBootstrap
	ops      *fleet.MockOperations
	cluster  *clusters.MockCluster
	h        http.Handler
}

// newServices returns service-level handles sharing adapters.
func newServices(t *testing.T) (*fleet.Service, *fleet.MockBootstrap, *fleet.MockOperations, *clusters.Service, *clusters.MockCluster) {
	t.Helper()
	boot := fleet.NewMockBootstrap()
	ops := fleet.NewMockOperations()
	fSvc := fleet.New(fleet.NewStore(), boot, ops, fleet.WithClock(fixedClock()))
	cAdapter := clusters.NewMockCluster()
	cSvc := clusters.New(clusters.NewStore(), cAdapter, clusters.WithClock(fixedClock()), clusters.WithManagedProbe(fSvc))
	return fSvc, boot, ops, cSvc, cAdapter
}

// newHTTPEnv builds the same stack plus an HTTP mux mounting both Register
// surfaces with a fixed permissive subject resolver.
func newHTTPEnv(t *testing.T) *cenv {
	t.Helper()
	boot := fleet.NewMockBootstrap()
	ops := fleet.NewMockOperations()
	cAdapter := clusters.NewMockCluster()
	subject := func(*http.Request) (string, bool) { return "usr-ops", true }
	fSvc := fleet.New(fleet.NewStore(), boot, ops,
		fleet.WithClock(fixedClock()),
		fleet.WithSubjectResolver(subject),
	)
	cSvc := clusters.New(clusters.NewStore(), cAdapter,
		clusters.WithClock(fixedClock()),
		clusters.WithManagedProbe(fSvc),
		clusters.WithSubjectResolver(subject),
	)
	mux := http.NewServeMux()
	fSvc.Register(mux)
	cSvc.Register(mux)
	return &cenv{fleet: fSvc, clusters: cSvc, boot: boot, ops: ops, cluster: cAdapter, h: mux}
}

func doReq(t *testing.T, h http.Handler, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *strings.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = strings.NewReader(string(b))
	} else {
		rdr = strings.NewReader("")
	}
	req := httptest.NewRequest(method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func decodeErrCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var e struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatalf("error body not JSON: %q", rec.Body.String())
	}
	return e.Code
}

// movingClock returns a clock fixed at 2026-01-01T00:00:00Z + sec seconds, so
// liveness tests can advance time deterministically.
func movingClock(sec int) func() string {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration(sec) * time.Second)
	return func() string { return base.UTC().Format(time.RFC3339) }
}
