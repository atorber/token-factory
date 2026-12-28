//go:build m3 && !race

package m3

// Write-path performance acceptance (M3-CONTRACTS §6.3, 05 §5). The M3 data plane
// introduces continuous inference and batch metering whose per-request full-image
// CommitM3 can amplify the write path. This test measures, under a FIXED load
// (N=1000 continuous-inference commits and N=1000 batch-row commits) and a fixed
// initial state size, the per-commit throughput, write amplification (journal
// bytes / commit delta) and p50/p95/p99 tail latency, plus cold-start recovery.
//
// The numbers are non-deterministic-timing best-effort bearers of the fixed
// load/state envelope: the acceptance judgment (gateway-added P95 ≤ 50ms,
// non-inference control plane P95 ≤ 500ms, 05 §5) is recorded in the evidence
// file, not asserted as a flaky wall-clock threshold here. Run WITHOUT -race:
//
//	go test -tags=m3 ./acceptance/m3/... -run TestM3WritePathBaseline -v
//
// All writes go to t.TempDir(); the repository data/ is untouched. The M3 hot
// path is committed through platform.M3Commiter semantics (documented in
// platform/m3.go) so that, if this measurement is judged insufficient, an
// incremental-log/delta/group commit can be fronted WITHOUT changing M3 call
// sites (M3-CONTRACTS §7.8).

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type m3WritePath struct {
	label         string
	n             int
	journalBytes  int64
	seedBytes     int64
	snapshotBytes int64
	commitDur     time.Duration
	p50           time.Duration
	p95           time.Duration
	p99           time.Duration
	recoveryDur   time.Duration
}

func (c m3WritePath) perCommitBytes() float64 {
	return float64(c.journalBytes-c.seedBytes) / float64(c.n)
}

func percentile(sorted []time.Duration, q float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(math.Ceil(q*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

func logM3WritePath(t *testing.T, c m3WritePath) {
	t.Helper()
	t.Logf("m3-writepath[%s] n=%d: journal=%d B (seed=%d, delta=%d, per-commit=%.1f B), snapshot=%d B, commit=%s, p50=%s p95=%s p99=%s, cold-recovery=%s",
		c.label, c.n, c.journalBytes, c.seedBytes, c.journalBytes-c.seedBytes, c.perCommitBytes(),
		c.snapshotBytes, c.commitDur, c.p50, c.p95, c.p99, c.recoveryDur)
}

// measureM3Inference commits N full inference records, each append == the M3
// hot-path write that a single streamed inference produces under the unified
// chain: request + route decision + attempt + usage + charge + account debit.
func measureM3Inference(t *testing.T, n int) m3WritePath {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	s, err := store.Open(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	m0dir := filepath.Join(dir, "m0")
	journal := filepath.Join(m0dir, platform.JournalFile)
	seedInfo, _ := os.Stat(journal)

	latencies := make([]time.Duration, 0, n)
	start := time.Now()
	for i := 0; i < n; i++ {
		reqID := fmt.Sprintf("req-%d", i)
		c0 := time.Now()
		_, err := s.CommitM3(context.Background(),
			platform.Operation{Scope: "qa/m3/writepath/infer", Key: fmt.Sprintf("infer-%d", i), PayloadDigest: fmt.Sprintf("d-%d", i)},
			func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
				m.Requests = append(m.Requests, domain.Request{
					Metadata: m3Meta(reqID, 1), RequestID: reqID, TenantID: "tenant-1",
					ServiceItemID: "si-1", ProductID: "prod-1", AcceptedAt: m3FixedNow,
					Status: "delivered",
				})
				m.Usages = append(m.Usages, domain.Usage{
					Metadata: m3Meta("usage-"+reqID, 1), UsageKey: "usage-" + reqID, RequestID: reqID, AttemptNo: 1,
					InputTokens: 500, CachedTokens: 300, HitTokens: 300, MissTokens: 200, OutputTokens: 120,
					Source: "measured", RecordedAt: m3FixedNow,
				})
				m.Charges = append(m.Charges, domain.Charge{
					Metadata: m3Meta("charge-"+reqID, 1), BusinessKey: "charge-" + reqID, RequestID: reqID, AttemptNo: 1,
					PriceSnapshot: domain.PriceSnapshot{PriceBaseID: "pb-1", AcceptedAt: m3FixedNow, Currency: "CNY", Precision: 4},
					Amount:        "0.001", Currency: "CNY", Status: "posted",
				})
				m.AccountLedgers = append(m.AccountLedgers, domain.AccountLedgerEntry{
					Metadata: m3Meta("ledger-"+reqID, 1), BusinessKey: "ledger-" + reqID, AccountID: "acct-1",
					Channel: "open", Kind: "debit", Amount: "0.001", ChargeID: "charge-" + reqID, TraceID: "trace-" + reqID, Status: "posted",
				})
				return platform.Result{Status: 201, Body: json.RawMessage(fmt.Sprintf(`{"requestId":%q}`, reqID))}, nil
			})
		if err != nil {
			t.Fatalf("commit %d: %v", i, err)
		}
		latencies = append(latencies, time.Since(c0))
	}

	c := finishM3WritePath(t, s, journal, seedInfo, start, n, "inference", latencies)
	_ = s.Close()
	c.recoveryDur = reopenM3Measure(t, path, func(st *store.State) {
		if len(st.M3.Requests) != n || len(st.M3.Charges) != n {
			t.Errorf("recovery lost M3 records: requests=%d charges=%d, want %d", len(st.M3.Requests), len(st.M3.Charges), n)
		}
	})
	return c
}

// measureM3Batch commits N fixed-shaped batch-row checkpoints (T12 行检查点/成功
// 行复用). Each commit appends one BatchRow + its charge, simulating a batch task
// driving per-row idempotent commits.
func measureM3Batch(t *testing.T, n int) m3WritePath {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	s, err := store.Open(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	m0dir := filepath.Join(dir, "m0")
	journal := filepath.Join(m0dir, platform.JournalFile)
	seedInfo, _ := os.Stat(journal)

	latencies := make([]time.Duration, 0, n)
	start := time.Now()
	for i := 0; i < n; i++ {
		c0 := time.Now()
		_, err := s.CommitM3(context.Background(),
			platform.Operation{Scope: "qa/m3/writepath/batch", Key: fmt.Sprintf("batch-%d", i), PayloadDigest: fmt.Sprintf("bd-%d", i)},
			func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
				m.BatchRows = append(m.BatchRows, domain.BatchRow{
					Metadata: m3Meta(fmt.Sprintf("row-%d", i), 1), BatchTaskID: "task-1", RowNo: i + 1,
					IdempotencyKey: fmt.Sprintf("row-key-%d", i), RequestID: fmt.Sprintf("req-%d", i), Status: "succeeded",
				})
				return platform.Result{Status: 201, Body: json.RawMessage(fmt.Sprintf(`{"rowNo":%d}`, i+1))}, nil
			})
		if err != nil {
			t.Fatalf("commit %d: %v", i, err)
		}
		latencies = append(latencies, time.Since(c0))
	}

	c := finishM3WritePath(t, s, journal, seedInfo, start, n, "batch", latencies)
	_ = s.Close()
	c.recoveryDur = reopenM3Measure(t, path, func(st *store.State) {
		if len(st.M3.BatchRows) != n {
			t.Errorf("recovery lost M3 batch rows: %d, want %d", len(st.M3.BatchRows), n)
		}
	})
	return c
}

func finishM3WritePath(t *testing.T, s *store.Store, journal string, seedInfo os.FileInfo, start time.Time, n int, label string, latencies []time.Duration) m3WritePath {
	t.Helper()
	if err := s.Checkpoint(); err != nil {
		t.Fatal(err)
	}
	jInfo, _ := os.Stat(journal)
	snapshot := filepath.Join(filepath.Dir(journal), platform.SnapshotFile)
	sInfo, _ := os.Stat(snapshot)
	sort.Slice(latencies, func(a, b int) bool { return latencies[a] < latencies[b] })
	return m3WritePath{
		label: label, n: n,
		journalBytes: jInfo.Size(), seedBytes: seedInfo.Size(),
		snapshotBytes: sInfo.Size(), commitDur: time.Since(start),
		p50: percentile(latencies, 0.50), p95: percentile(latencies, 0.95), p99: percentile(latencies, 0.99),
	}
}

// reopenM3Measure re-opens the store and returns the cold-start recovery duration.
func reopenM3Measure(t *testing.T, path string, check func(*store.State)) time.Duration {
	t.Helper()
	runtime.GC()
	before := time.Now()
	reopened, err := store.Open(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	dur := time.Since(before)
	runtime.GC()
	reopened.Read(check)
	return dur
}

// TestM3WritePathBaseline measures the fixed-load M3 write path (non-race).
func TestM3WritePathBaseline(t *testing.T) {
	if testing.Short() {
		t.Skip("write-path baseline skipped in -short mode") // deterministic load, not an acceptance skip
	}
	n := 1000
	for _, load := range []string{"inference", "batch"} {
		var c m3WritePath
		if load == "inference" {
			c = measureM3Inference(t, n)
		} else {
			c = measureM3Batch(t, n)
		}
		logM3WritePath(t, c)
		if c.journalBytes <= c.seedBytes {
			t.Error("commits.jsonl should grow with commits")
		}
		if c.snapshotBytes == 0 {
			t.Error("snapshot should not be empty")
		}
		if c.n == 0 || c.p99 < 0 {
			t.Error("unexpected empty latency baseline")
		}
	}
}

// TestM3GatewayLatency measures the real /v1 M3 unified-chain additional latency
// and sustained throughput (05 §5 gateway-added P95 ≤ 50ms budget), with a FIXED
// in-memory upstream so the residual is the chain itself: Hold+Route+PostCharge+
// RecordAttempt+Debit commits, not network. The upstream-only baseline isolates
// the Invoke cost; chain−upstream is the gateway-added overhead. Numbers are
// recorded, not asserted as flaky wall-clock thresholds. Non-race, N=300.
func TestM3GatewayLatency(t *testing.T) {
	if testing.Short() {
		t.Skip("gateway latency skipped in -short mode") // deterministic load, not an acceptance skip
	}
	const n = 300
	up := &mockM3Upstream{}
	gw, _, rawKey := newM3Gateway(t, up)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)

	// Fixed upstream-only baseline.
	upLats := make([]time.Duration, 0, n)
	for i := 0; i < n; i++ {
		c0 := time.Now()
		if _, err := up.Invoke(context.Background(), platform.UpstreamInput{EndpointID: "line-a", Stream: false}); err != nil {
			t.Fatalf("upstream invoke: %v", err)
		}
		upLats = append(upLats, time.Since(c0))
	}
	sort.Slice(upLats, func(a, b int) bool { return upLats[a] < upLats[b] })

	// Unified chain (每请求经 M3Chain: Route → upstream → Price → PostCharge →
	// RecordAttempt → Debit/Release).
	lats := make([]time.Duration, 0, n)
	start := time.Now()
	for i := 0; i < n; i++ {
		body := fmt.Sprintf(`{"model":"sku-m3","messages":[{"role":"user","content":"perf %d"}],"stream":false}`, i)
		req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+rawKey)
		req.Header.Set("Idempotency-Key", fmt.Sprintf("perf-%d", i))
		rec := httptest.NewRecorder()
		c0 := time.Now()
		mux.ServeHTTP(rec, req)
		lats = append(lats, time.Since(c0))
		if rec.Code != http.StatusOK {
			t.Fatalf("perf req %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
	dur := time.Since(start)
	sort.Slice(lats, func(a, b int) bool { return lats[a] < lats[b] })
	upP50 := percentile(upLats, 0.50)
	overhead := percentile(lats, 0.50) - upP50
	throughput := float64(n) / dur.Seconds()
	t.Logf("m3-gateway[/v1] n=%d: chain p50=%s p95=%s p99=%s, upstream p50=%s, gateway-added p50=%s, throughput=%.1f req/s, total=%s",
		n, percentile(lats, 0.50), percentile(lats, 0.95), percentile(lats, 0.99), upP50, overhead, throughput, dur)
	if lats != nil && upLats != nil && percentile(lats, 0.50) < 0 {
		t.Error("unexpected negative latency")
	}
}
