//go:build m4 && !race

package m4

// Write-path performance acceptance (M4-CONTRACTS §6.3). The M4 accounting batch
// introduces bill close / cost import / allocation whose per-command full-image
// CommitM4 can amplify the write path. This test measures, under a FIXED load
// (N=1000 bill-close commits and N=1000 cost-import commits) and a fixed initial
// state size, the per-commit throughput, write amplification (journal bytes /
// commit delta) and p50/p95/p99 tail latency, plus cold-start recovery.
//
// The numbers are non-deterministic-timing best-effort bearers of the fixed
// load/state envelope: the acceptance judgment (non-inference control plane
// P95 ≤ 500ms, 05 §5) is recorded in the evidence file, not asserted as a flaky
// wall-clock threshold here. Run WITHOUT -race:
//
//	go test -tags=m4 ./acceptance/m4/... -run TestM4WritePathBaseline -v
//
// All writes go to t.TempDir(); the repository data/ is untouched. The M4 write
// path is committed through platform.M4Commiter semantics (documented in
// platform/m4.go) so that, if this measurement is judged insufficient, an
// incremental-log/delta/group commit can be fronted WITHOUT changing M4 call
// sites (M4-CONTRACTS §7.2).

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type m4WritePath struct {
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

func (c m4WritePath) perCommitBytes() float64 {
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

func logM4WritePath(t *testing.T, c m4WritePath) {
	t.Helper()
	t.Logf("m4-writepath[%s] n=%d: journal=%d B (seed=%d, delta=%d, per-commit=%.1f B), snapshot=%d B, commit=%s, p50=%s p95=%s p99=%s, cold-recovery=%s",
		c.label, c.n, c.journalBytes, c.seedBytes, c.journalBytes-c.seedBytes, c.perCommitBytes(),
		c.snapshotBytes, c.commitDur, c.p50, c.p95, c.p99, c.recoveryDur)
}

// measureM4BillClose commits N bill-close records, each append == the M4
// accounting write a monthly settlement produces: settlement bill + floor top-up
// billing line.
func measureM4BillClose(t *testing.T, n int) m4WritePath {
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
		billID := fmt.Sprintf("bill-%d", i)
		c0 := time.Now()
		_, err := s.CommitM4(context.Background(),
			platform.Operation{Scope: "qa/m4/writepath/close", Key: fmt.Sprintf("close-%d", i), PayloadDigest: fmt.Sprintf("d-%d", i)},
			func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
				m.Bills = append(m.Bills, domain.SettlementBill{
					Metadata: m4Meta(billID, 1), BillPeriodID: "bp-1", ContractID: "c-1",
					Channel: "enterprise", NetConsumption: "65000", FloorTopUps: "35000",
					GuaranteeFees: "8000", TotalReceivable: "108000", Currency: "CNY", Status: "closed",
				})
				m.BillLines = append(m.BillLines, domain.BillLine{
					Metadata: m4Meta("bline-"+billID, 1), BillID: billID, LineKind: "floorTopUp",
					ItemKey: "floorTopUp:fg1-" + billID, ContractID: "c-1", FloorGroupID: "fg1",
					Amount: "35000", Currency: "CNY", Status: "posted",
				})
				return platform.Result{Status: 200, Body: json.RawMessage(fmt.Sprintf(`{"billId":%q}`, billID))}, nil
			})
		if err != nil {
			t.Fatalf("commit %d: %v", i, err)
		}
		latencies = append(latencies, time.Since(c0))
	}

	c := finishM4WritePath(t, s, journal, seedInfo, start, n, "bill-close", latencies)
	_ = s.Close()
	c.recoveryDur = reopenM4Measure(t, path, func(st *store.State) {
		if len(st.M4.Bills) != n || len(st.M4.BillLines) != n {
			t.Errorf("recovery lost M4 billing records: bills=%d lines=%d, want %d", len(st.M4.Bills), len(st.M4.BillLines), n)
		}
	})
	return c
}

// measureM4CostImport commits N cost-import records, each append == the M4 cost
// write a single document import produces: cost source + import batch + entry.
func measureM4CostImport(t *testing.T, n int) m4WritePath {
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
		docID := fmt.Sprintf("doc-%d", i)
		c0 := time.Now()
		_, err := s.CommitM4(context.Background(),
			platform.Operation{Scope: "qa/m4/writepath/import", Key: fmt.Sprintf("import-%d", i), PayloadDigest: fmt.Sprintf("bd-%d", i)},
			func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
				m.CostSources = append(m.CostSources, domain.CostSource{
					Metadata: m4Meta("csrc-"+docID, 1), SourceKind: "lease", SourceID: docID,
					Amount: "300", Currency: "CNY", Status: "imported",
				})
				m.CostImportBatches = append(m.CostImportBatches, domain.CostImportBatch{
					Metadata: m4Meta("cib-"+docID, 1), SourceID: docID, ImportedAt: m4FixedNow,
					TotalAmount: "300", Currency: "CNY", Status: "imported",
				})
				m.CostEntries = append(m.CostEntries, domain.CostEntry{
					Metadata: m4Meta("ce-"+docID, 1), ImportBatchID: "cib-" + docID, SourceID: docID,
					Stage: "L1", Bucket: "production", Amount: "300", Currency: "CNY", Status: "imported",
				})
				return platform.Result{Status: 200, Body: json.RawMessage(fmt.Sprintf(`{"sourceId":%q}`, docID))}, nil
			})
		if err != nil {
			t.Fatalf("commit %d: %v", i, err)
		}
		latencies = append(latencies, time.Since(c0))
	}

	c := finishM4WritePath(t, s, journal, seedInfo, start, n, "cost-import", latencies)
	_ = s.Close()
	c.recoveryDur = reopenM4Measure(t, path, func(st *store.State) {
		if len(st.M4.CostSources) != n || len(st.M4.CostEntries) != n {
			t.Errorf("recovery lost M4 cost records: sources=%d entries=%d, want %d", len(st.M4.CostSources), len(st.M4.CostEntries), n)
		}
	})
	return c
}

func finishM4WritePath(t *testing.T, s *store.Store, journal string, seedInfo os.FileInfo, start time.Time, n int, label string, latencies []time.Duration) m4WritePath {
	t.Helper()
	if err := s.Checkpoint(); err != nil {
		t.Fatal(err)
	}
	jInfo, _ := os.Stat(journal)
	snapshot := filepath.Join(filepath.Dir(journal), platform.SnapshotFile)
	sInfo, _ := os.Stat(snapshot)
	sort.Slice(latencies, func(a, b int) bool { return latencies[a] < latencies[b] })
	return m4WritePath{
		label: label, n: n,
		journalBytes: jInfo.Size(), seedBytes: seedInfo.Size(),
		snapshotBytes: sInfo.Size(), commitDur: time.Since(start),
		p50: percentile(latencies, 0.50), p95: percentile(latencies, 0.95), p99: percentile(latencies, 0.99),
	}
}

// reopenM4Measure re-opens the store and returns the cold-start recovery duration.
func reopenM4Measure(t *testing.T, path string, check func(*store.State)) time.Duration {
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

// TestM4WritePathBaseline measures the fixed-load M4 write path (non-race).
func TestM4WritePathBaseline(t *testing.T) {
	if testing.Short() {
		t.Skip("write-path baseline skipped in -short mode") // deterministic load, not an acceptance skip
	}
	n := 1000
	for _, load := range []string{"bill-close", "cost-import"} {
		var c m4WritePath
		if load == "bill-close" {
			c = measureM4BillClose(t, n)
		} else {
			c = measureM4CostImport(t, n)
		}
		logM4WritePath(t, c)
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
