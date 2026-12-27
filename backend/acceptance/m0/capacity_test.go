//go:build m0

package m0

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type capacityNumbers struct {
	N             int
	JournalBytes  int64
	SeedBytes     int64
	PerCommit     float64
	SnapshotBytes int64
	CommitDur     time.Duration
	RecoveryDur   time.Duration
	HeapBytes     uint64
}

func capacityLog(t *testing.T, label string, c capacityNumbers) {
	t.Helper()
	t.Logf("capacity[%s] n=%d: commits.jsonl total=%d B (seed=%d B, delta=%d B, per-commit=%.1f B), snapshot=%d B, commit=%s, cold-recovery=%s, heapAlloc=%d B",
		label, c.N, c.JournalBytes, c.SeedBytes, c.JournalBytes-c.SeedBytes, c.PerCommit,
		c.SnapshotBytes, c.CommitDur, c.RecoveryDur, c.HeapBytes)
}

// measureMutate mirrors Track B's fixed-size legacy Mutate workload (no new
// indexes/receipts) so the numbers can be cross-checked against B's report.
func measureMutate(t *testing.T, n int) capacityNumbers {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	s, err := store.Open(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	m0dir := filepath.Join(dir, "m0")
	journal := filepath.Join(m0dir, platform.JournalFile)
	snapshot := filepath.Join(m0dir, platform.SnapshotFile)
	seedInfo, err := os.Stat(journal)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	for i := 1; i <= n; i++ {
		if err := s.Mutate(func(st *store.State) error {
			st.APIKeys[0].UsedTokens = int64(i)
			return nil
		}); err != nil {
			t.Fatalf("mutate %d: %v", i, err)
		}
	}
	commitDur := time.Since(start)
	if err := s.Checkpoint(); err != nil {
		t.Fatal(err)
	}
	jInfo, _ := os.Stat(journal)
	sInfo, _ := os.Stat(snapshot)
	nums := capacityNumbers{
		N: n, JournalBytes: jInfo.Size(), SeedBytes: seedInfo.Size(),
		PerCommit:     float64(jInfo.Size()-seedInfo.Size()) / float64(n),
		SnapshotBytes: sInfo.Size(), CommitDur: commitDur,
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	runtime.GC()
	before := time.Now()
	reopened, err := store.Open(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	nums.RecoveryDur = time.Since(before)
	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	nums.HeapBytes = ms.HeapAlloc
	reopened.Read(func(st *store.State) {
		if st.APIKeys[0].UsedTokens != int64(n) {
			t.Errorf("lost update: %d", st.APIKeys[0].UsedTokens)
		}
	})
	if err := reopened.Close(); err != nil {
		t.Fatal(err)
	}
	return nums
}

// measureKeyedCommit exercises the real identity write path: keyed Commit with
// unique operation (scope,key) and a receipt per commit. Receipts accumulate in
// the snapshot/commit image, so per-commit journal bytes grow with N.
func measureKeyedCommit(t *testing.T, n int) capacityNumbers {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	s, err := store.Open(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	m0dir := filepath.Join(dir, "m0")
	journal := filepath.Join(m0dir, platform.JournalFile)
	snapshot := filepath.Join(m0dir, platform.SnapshotFile)
	seedInfo, err := os.Stat(journal)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	for i := 0; i < n; i++ {
		_, err := s.Commit(context.Background(),
			platform.Operation{Scope: "qa/capacity", Key: fmt.Sprintf("cap-%d", i), PayloadDigest: fmt.Sprintf("d-%d", i)},
			func(tx platform.Tx) (platform.Result, error) {
				tx.Identity().Factory.Revision = uint64(i + 1)
				tx.Identity().Factory.Name = fmt.Sprintf("capacity-%d", i)
				return platform.Result{Status: 200, Body: json.RawMessage(`{}`)}, nil
			})
		if err != nil {
			t.Fatalf("commit %d: %v", i, err)
		}
	}
	commitDur := time.Since(start)
	if err := s.Checkpoint(); err != nil {
		t.Fatal(err)
	}
	jInfo, _ := os.Stat(journal)
	sInfo, _ := os.Stat(snapshot)
	nums := capacityNumbers{
		N: n, JournalBytes: jInfo.Size(), SeedBytes: seedInfo.Size(),
		PerCommit:     float64(jInfo.Size()-seedInfo.Size()) / float64(n),
		SnapshotBytes: sInfo.Size(), CommitDur: commitDur,
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	runtime.GC()
	before := time.Now()
	reopened, err := store.Open(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	nums.RecoveryDur = time.Since(before)
	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	nums.HeapBytes = ms.HeapAlloc
	reopened.Read(func(st *store.State) {
		if st.Identity.Factory.Name != fmt.Sprintf("capacity-%d", n-1) {
			t.Errorf("recovery lost last commit: %q", st.Identity.Factory.Name)
		}
	})
	if err := reopened.Close(); err != nil {
		t.Fatal(err)
	}
	return nums
}

// TestCapacityBaseline independently measures the single-machine store under a
// fixed 100 and 1000 update commits (architecture-review supplement 3), for
// both the legacy Mutate workload (cross-check with Track B) and the keyed
// Commit workload (real write path, receipts accumulate).
func TestCapacityBaseline(t *testing.T) {
	for _, n := range []int{100, 1000} {
		m := measureMutate(t, n)
		capacityLog(t, "mutate", m)
		k := measureKeyedCommit(t, n)
		capacityLog(t, "keyed-commit", k)
		if m.JournalBytes <= m.SeedBytes || k.JournalBytes <= k.SeedBytes {
			t.Error("commits.jsonl should grow with commits")
		}
		if m.SnapshotBytes == 0 || k.SnapshotBytes == 0 {
			t.Error("snapshot should not be empty")
		}
	}
}
