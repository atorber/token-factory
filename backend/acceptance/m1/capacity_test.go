//go:build m1

package m1

// M1 capacity rerun. The store code (store.go / transaction.go / disk.go) is
// unchanged from the M0 baseline (d8b7f8c), while the frozen State gains the
// `m1 := domain.M1State` field. This test re-measures:
//
//  1. the M0 keyed-Commit workload (accumulating receipts -> O(n²) log growth)
//     against the new State envelope that now embeds the empty `m1` collections,
//     to quantify the constant per-commit overhead the field adds; and
//  2. an M1 workload that appends one Offer per CommitM1, showing how M1's own
//     collections participate in the same full-image (后像) mechanism — the log
//     is linear in records but the state payload grows with N, i.e. superlinear
//     total bytes if every aggregate is embedded in every commit.
//
// Numbers are logged to the test output and summarized in
// docs/v2/acceptance/m1/M1-RESULTS.md. Run without -race for the stable numbers:
//
//	go test -tags=m1 ./acceptance/m1/... -run TestM1CapacityBaseline -v
//
// All writes go to t.TempDir(); the repository data/ is untouched.

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type m1Capacity struct {
	N             int
	JournalBytes  int64
	SeedBytes     int64
	SnapshotBytes int64
	CommitDur     time.Duration
	RecoveryDur   time.Duration
	EmptyM1Bytes  int64 // size of the empty `m1` envelope embedded in every state
}

func (c m1Capacity) perCommit() float64 {
	return float64(c.JournalBytes-c.SeedBytes) / float64(c.N)
}

func logM1Cap(t *testing.T, label string, c m1Capacity) {
	t.Helper()
	t.Logf("m1-capacity[%s] n=%d: journal=%d B (seed=%d, delta=%d, per-commit=%.1f B), snapshot=%d B, empty-m1-envelope=%d B, commit=%s, cold-recovery=%s",
		label, c.N, c.JournalBytes, c.SeedBytes, c.JournalBytes-c.SeedBytes, c.perCommit(),
		c.SnapshotBytes, c.EmptyM1Bytes, c.CommitDur, c.RecoveryDur)
}

// measureKeyedCommit replicates the M0 keyed-Commit workload (unique operation
// per commit, accumulating receipts) against the M1 State envelope.
func measureKeyedCommit(t *testing.T, n int) m1Capacity {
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
	start := time.Now()
	for i := 0; i < n; i++ {
		_, err := s.Commit(context.Background(),
			platform.Operation{Scope: "qa/m1/capacity", Key: fmt.Sprintf("cap-%d", i), PayloadDigest: fmt.Sprintf("d-%d", i)},
			func(tx platform.Tx) (platform.Result, error) {
				tx.Identity().Factory.Revision = uint64(i + 1)
				tx.Identity().Factory.Name = fmt.Sprintf("capacity-%d", i)
				return platform.Result{Status: 200, Body: json.RawMessage(`{"ok":true}`)}, nil
			})
		if err != nil {
			t.Fatalf("commit %d: %v", i, err)
		}
	}
	c := finishCapacity(t, s, journal, seedInfo, start, n)
	_ = s.Close()
	c.RecoveryDur = reopenMeasure(t, path, func(st *store.State) {
		if st.Identity.Factory.Name != fmt.Sprintf("capacity-%d", n-1) {
			t.Errorf("recovery lost last commit: %q", st.Identity.Factory.Name)
		}
	})
	return c
}

// measureM1Commit appends one fixed-size Offer per CommitM1, exercising the M1
// write path and the growth of the M1 collections themselves in the full image.
func measureM1Commit(t *testing.T, n int) m1Capacity {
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
	start := time.Now()
	for i := 0; i < n; i++ {
		_, err := s.CommitM1(context.Background(),
			platform.Operation{Scope: "qa/m1/capacity-m1", Key: fmt.Sprintf("m1cap-%d", i), PayloadDigest: fmt.Sprintf("m1d-%d", i)},
			func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
				m.Offers = append(m.Offers, domain.Offer{
					Provider: "mock", ExternalID: fmt.Sprintf("ext-%d", i), Machine: "A100",
					Cards: 8, Region: "cn-north", Rate: "1.25",
					BillFrom: "2026-12-28T00:00:00Z", BillTo: "2027-01-28T00:00:00Z",
				})
				return platform.Result{Status: 201, Body: json.RawMessage(`{"id":"offer"}`)}, nil
			})
		if err != nil {
			t.Fatalf("commitM1 %d: %v", i, err)
		}
	}
	c := finishCapacity(t, s, journal, seedInfo, start, n)
	_ = s.Close()
	c.RecoveryDur = reopenMeasure(t, path, func(st *store.State) {
		if len(st.M1.Offers) != n {
			t.Errorf("recovery lost M1 offers: %d, want %d", len(st.M1.Offers), n)
		}
	})
	return c
}

func finishCapacity(t *testing.T, s *store.Store, journal string, seedInfo os.FileInfo, start time.Time, n int) m1Capacity {
	t.Helper()
	if err := s.Checkpoint(); err != nil {
		t.Fatal(err)
	}
	jInfo, _ := os.Stat(journal)
	snapshot := filepath.Join(filepath.Dir(journal), platform.SnapshotFile)
	sInfo, _ := os.Stat(snapshot)
	empty, _ := json.Marshal(domain.M1State{})
	return m1Capacity{
		N: n, JournalBytes: jInfo.Size(), SeedBytes: seedInfo.Size(),
		SnapshotBytes: sInfo.Size(), CommitDur: time.Since(start), EmptyM1Bytes: int64(len(empty)),
	}
}

// reopenMeasure re-opens the store and returns the cold-start recovery duration.
func reopenMeasure(t *testing.T, path string, check func(*store.State)) time.Duration {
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
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	t.Logf("m1-capacity heapAlloc after reopen = %d B", ms.HeapAlloc)
	return dur
}

// TestM1CapacityBaseline re-measures the single-machine store under fixed 100 /
// 1000 commits, across the legacy keyed path (cross-check M0-RESULTS §3) and the
// M1 CommitM1 path. Timing figures are best-effort on a shared developer host.
func TestM1CapacityBaseline(t *testing.T) {
	if testing.Short() {
		t.Skip("capacity baseline skipped in -short mode") // deterministic numbers, not an acceptance skip
	}
	empty, _ := json.Marshal(domain.M1State{})
	t.Logf("empty `m1` State envelope encoded size = %d B", len(empty))
	for _, n := range []int{100, 1000} {
		k := measureKeyedCommit(t, n)
		logM1Cap(t, "keyed-commit", k)
		m := measureM1Commit(t, n)
		logM1Cap(t, "commit-m1-offer", m)
		if k.JournalBytes <= k.SeedBytes || m.JournalBytes <= m.SeedBytes {
			t.Error("commits.jsonl should grow with commits")
		}
		if k.SnapshotBytes == 0 || m.SnapshotBytes == 0 {
			t.Error("snapshot should not be empty")
		}
	}
}
