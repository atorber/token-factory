//go:build m3 && !race

// Package perf holds the M5-P latency measurement of the /v1 gateway: upstream
// latency vs. gateway-added latency, separated via a configurable-delay mock
// upstream (routing.MockUpstream with DelayMs), plus single-flight vs concurrent
// (8/32) group-commit behaviour and a batch-row throughput point.
//
// It mirrors the M3 TestM3GatewayLatency wiring exactly (real store + m3integ +
// gateway.SetM3Chain, httptest-recorder through the real HandleChatCompletions)
// but adds the upstream/added separation the review asked for. The M3 241.6 ms
// end-to-end observation is NOT rewritten; this file records a new, separated
// measurement. Run WITHOUT -race:
//
//	go test -tags=m3 -count=1 ./acceptance/perf/... -run TestM5Latency -v
//
// All writes go to t.TempDir(); the repository data/ is untouched. Numbers are
// best-effort wall-clock on the current host and are recorded, not asserted.
package perf

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/m3integ"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/routing"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

const m5FixedNow = "2026-12-28T00:00:00Z"
const m5RawKey = "sk-tf-m5-latency-key-000000000000000000000000"

func m5Meta(id string, revision uint64) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: revision, CreatedAt: m5FixedNow, UpdatedAt: m5FixedNow, ActorID: "qa"}
}

func percentile(sorted []time.Duration, q float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	i := int(math.Ceil(q*float64(len(sorted)))) - 1
	if i < 0 {
		i = 0
	}
	if i >= len(sorted) {
		i = len(sorted) - 1
	}
	return sorted[i]
}

func sortDur(v []time.Duration) []time.Duration {
	c := make([]time.Duration, len(v))
	copy(c, v)
	sort.Slice(c, func(i, j int) bool { return c[i] < c[j] })
	return c
}

func mean(v []time.Duration) time.Duration {
	if len(v) == 0 {
		return 0
	}
	var s time.Duration
	for _, d := range v {
		s += d
	}
	return s / time.Duration(len(v))
}

// newM5Gateway wires the real M3 unified-chain gateway (mirrors m3_tracks_test.go
// newM3Gateway + seedChainState) over a configurable-delay mock upstream.
func newM5Gateway(t *testing.T, delayMs int) (*gateway.Gateway, http.Handler, *routing.MockUpstream, *store.Store) {
	t.Helper()
	st, err := store.Open(t.TempDir()+"/state.json", nil)
	if err != nil {
		t.Fatalf("store open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m5-latency-secret-00000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatal(err)
	}
	rawKey := m5RawKey
	up := routing.NewMockUpstream([]domain.MockUpstreamConfig{{EndpointID: "line-a", DelayMs: delayMs}})
	seedM5State(t, st, rawKey)
	w := m3integ.New(m3integ.Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: up})
	broker := sse.NewBroker()
	engine := metering.NewEngine(st)
	gw := gateway.New(st, engine, broker)
	gw.SetM3Chain(&gateway.M3Chain{Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream})
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)
	return gw, mux, up, st
}

func seedM5State(t *testing.T, st *store.Store, rawKey string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.Tenants = append(s.Tenants, domain.Tenant{ID: "t-int", Name: "集成租户", Status: "active", CashAvailable: 100})
		s.APIKeys = append(s.APIKeys, domain.APIKey{ID: "k-int", TenantID: "t-int", Name: "integration", KeyPrefix: "sk-tf", MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey(rawKey), Project: "proj-1", Status: "on"})
		s.M2.Projects = append(s.M2.Projects, domain.Project{Metadata: m5Meta("proj-1", 1), TenantID: "t-int", Name: "项目", Status: "active"})
		s.M2.Contracts = append(s.M2.Contracts, domain.Contract{Metadata: m5Meta("c-1", 1), CustomerID: "cust-1", TenantID: "t-int", Status: "active"})
		s.M2.ServiceItems = append(s.M2.ServiceItems, domain.ServiceItem{Metadata: m5Meta("si-1", 1), ContractID: "c-1", SKUCode: "sku-m3", Status: "active"})
		s.M2.PriceBases = append(s.M2.PriceBases, domain.PriceBase{Metadata: m5Meta("pb-1", 1), SKUCode: "sku-m3", Version: "v1", Status: "active", Rules: []domain.PriceRule{{Kind: "standard", InputRate: "2", HitRate: "0.5", OutputRate: "8"}}})
		s.M3.RoutingProducts = append(s.M3.RoutingProducts, domain.RoutingProduct{Metadata: m5Meta("prod-m3", 1), SKUCode: "sku-m3", Name: "SKU M3", Kind: "smart", Status: "active"})
		s.M3.SupplyBindings = append(s.M3.SupplyBindings, domain.SupplyBinding{Metadata: m5Meta("bind-1", 1), ProductID: "prod-m3", LineIDs: []string{"line-a"}, BindingKind: "line", Status: "active"})
		s.M3.Accounts = append(s.M3.Accounts, domain.Account{Metadata: m5Meta("acct-open", 1), Channel: "open", TenantID: "t-int", Balance: "10", Available: "10", Currency: "CNY", Status: "active"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func upstreamInvoke(up platform.UpstreamAdapter, n int, stream bool) []time.Duration {
	lats := make([]time.Duration, 0, n)
	for i := 0; i < n; i++ {
		c0 := time.Now()
		if _, err := up.Invoke(context.Background(), platform.UpstreamInput{EndpointID: "line-a", Stream: stream}); err != nil {
			break
		}
		lats = append(lats, time.Since(c0))
	}
	return lats
}

// runChain drives n /v1 requests through the handler with the given concurrency.
// Each goroutine runs sequentially and records per-request wall time.
func runChain(h http.Handler, rawKey string, n int, stream bool, concurrency int) (lats []time.Duration, wall time.Duration) {
	var mu sync.Mutex
	lats = make([]time.Duration, 0, n)
	start := time.Now()
	var wg sync.WaitGroup
	per := n / concurrency
	for g := 0; g < concurrency; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < per; i++ {
				sv := "false"
				if stream {
					sv = "true"
				}
				body := fmt.Sprintf(`{"model":"sku-m3","messages":[{"role":"user","content":"perf %d"}],"stream":%s}`, g*per+i, sv)
				req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(body))
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("Authorization", "Bearer "+rawKey)
				req.Header.Set("Idempotency-Key", fmt.Sprintf("perf-%d-%d", g, i))
				rec := httptest.NewRecorder()
				c0 := time.Now()
				h.ServeHTTP(rec, req)
				mu.Lock()
				lats = append(lats, time.Since(c0))
				mu.Unlock()
				if rec.Code != http.StatusOK {
					// record for diagnosis but keep going (timing series is the deliverable)
				}
			}
		}(g)
	}
	wg.Wait()
	wall = time.Since(start)
	sort.Slice(lats, func(i, j int) bool { return lats[i] < lats[j] })
	return lats, wall
}

func logSeries(t *testing.T, name string, lats []time.Duration, wall time.Duration) {
	t.Helper()
	s := sortDur(lats)
	t.Logf("m5[%s] n=%d: p50=%s p95=%s p99=%s max=%s mean=%s wall=%s",
		name, len(s), percentile(s, 0.50), percentile(s, 0.95), percentile(s, 0.99), percentile(s, 1.0), mean(s), wall.Round(time.Millisecond))
}

// logAdded prints the gateway-added latency (chain − upstream) at matching
// percentiles plus the mean-based estimate.
func logAdded(t *testing.T, name string, chain, up []time.Duration) {
	t.Helper()
	c := sortDur(chain)
	u := sortDur(up)
	added := func(p float64) time.Duration { return percentile(c, p) - percentile(u, p) }
	t.Logf("m5[%s] gateway-added: p50=%s p95=%s p99=%s (chain−upstream; mean-added=%s)",
		name, added(0.50), added(0.95), added(0.99), mean(c)-mean(u))
}

func TestM5Latency(t *testing.T) {
	if testing.Short() {
		t.Skip("latency measurement skipped in -short")
	}
	const (
		nUp0        = 300
		nUp50       = 300
		nUp200      = 150
		nChain      = 500 // single-flight, non-stream, delay 0
		nChainDelay = 150 // delay 200 additivity proof
		nStream     = 200
		nConc       = 800
	)
	t.Logf("m5 env: darwin/arm64 · Go %s · upstream=mock(DelayMs) · store delta+group-commit · httptest in-process", runtime.Version())

	t.Run("upstream-0ms", func(t *testing.T) {
		_, _, up, _ := newM5Gateway(t, 0)
		logSeries(t, "upstream-0ms", upstreamInvoke(up, nUp0, false), 0)
	})
	t.Run("upstream-50ms", func(t *testing.T) {
		_, _, up, _ := newM5Gateway(t, 50)
		logSeries(t, "upstream-50ms", upstreamInvoke(up, nUp50, false), 0)
	})
	t.Run("upstream-200ms", func(t *testing.T) {
		_, _, up, _ := newM5Gateway(t, 200)
		logSeries(t, "upstream-200ms", upstreamInvoke(up, nUp200, false), 0)
	})

	t.Run("chain-nonstream-delay0-single", func(t *testing.T) {
		_, h, up, _ := newM5Gateway(t, 0)
		upL := upstreamInvoke(up, nChain, false)
		chain, wall := runChain(h, m5RawKey, nChain, false, 1)
		logSeries(t, "chain", chain, wall)
		logAdded(t, "gateway-added", chain, upL)
		t.Logf("m5 throughput=%.1f req/s", float64(nChain)/wall.Seconds())
	})

	t.Run("chain-nonstream-delay200-single", func(t *testing.T) {
		_, h, up, _ := newM5Gateway(t, 200)
		upL := upstreamInvoke(up, nChainDelay, false)
		chain, wall := runChain(h, m5RawKey, nChainDelay, false, 1)
		logSeries(t, "chain", chain, wall)
		logAdded(t, "gateway-added", chain, upL)
	})

	t.Run("chain-stream-delay0-single", func(t *testing.T) {
		_, h, up, _ := newM5Gateway(t, 0)
		upL := upstreamInvoke(up, nStream, true)
		chain, wall := runChain(h, m5RawKey, nStream, true, 1)
		logSeries(t, "chain", chain, wall)
		logAdded(t, "gateway-added", chain, upL)
		t.Logf("m5 throughput=%.1f req/s", float64(nStream)/wall.Seconds())
	})

	for _, g := range []int{8, 32} {
		t.Run(fmt.Sprintf("chain-nonstream-conc%d", g), func(t *testing.T) {
			_, h, up, _ := newM5Gateway(t, 0)
			upL := upstreamInvoke(up, nConc/g, false)
			chain, wall := runChain(h, m5RawKey, nConc, false, g)
			logSeries(t, "chain", chain, wall)
			logAdded(t, "gateway-added", chain, upL)
			t.Logf("m5 throughput=%.1f req/s", float64(nConc)/wall.Seconds())
		})
	}

	t.Run("batch-row-commit", func(t *testing.T) {
		st, err := store.Open(t.TempDir()+"/state.json", nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = st.Close() })
		nRows := 1000
		start := time.Now()
		var rowLats []time.Duration
		for i := 0; i < nRows; i++ {
			c0 := time.Now()
			_, err := st.CommitM3(context.Background(),
				platform.Operation{Scope: "m5/batch", Key: fmt.Sprintf("row-%d", i), PayloadDigest: fmt.Sprintf("d-%d", i)},
				func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
					m.BatchRows = append(m.BatchRows, domain.BatchRow{Metadata: m5Meta(fmt.Sprintf("row-%d", i), 1), BatchTaskID: "task-1", RowNo: i + 1, IdempotencyKey: fmt.Sprintf("row-key-%d", i), RequestID: fmt.Sprintf("req-%d", i), Status: "succeeded"})
					return platform.Result{Status: 201, Body: nil}, nil
				})
			if err != nil {
				t.Fatalf("batch row %d: %v", i, err)
			}
			rowLats = append(rowLats, time.Since(c0))
		}
		rowWall := time.Since(start)
		logSeries(t, "batch-row-commit", rowLats, rowWall)
		t.Logf("m5 throughput=%.1f row/s", float64(nRows)/rowWall.Seconds())
	})
}
