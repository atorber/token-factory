//go:build m2 && !race

package m2

// M2 capacity rerun. The frozen State now carries the `m2 := domain.M2State`
// field on top of M1. This test re-measures three single-machine store workloads
// against the M2 envelope:
//
//  1. the legacy keyed-Commit workload (accumulating receipts -> O(n²) log
//     growth), to quantify the constant per-commit overhead the `m2` field adds;
//  2. the M1 workload that appends one Offer per CommitM1 (same full-image
//     后像 mechanism); and
//  3. the M2 workload that appends one Requirement per CommitM2, showing how
//     M2's own collections participate in the same mechanism.
//
// It records日志/快照/上一快照/全量 store 目录磁盘占用 + 提交耗时 + 冷启恢复耗时,
// to be compared against the M0/M1 baselines (docs/v2/acceptance/m1/M1-RESULTS.md
// §3) and against the post-M2-E numbers. Run WITHOUT -race for stable figures:
//
//	go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v       # 100/1000
//	M2_QA_HEAVY=1 go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v  # +5000
//
// N=5000 is opt-in because pre-M2-E the log grows O(n²) (≈GBs and minutes per
// run); after M2-E compaction/truncation lands it is expected to become cheap and
// should be made the default. All writes go to t.TempDir(); the repository data/
// is untouched.
//
// Compaction/truncation crash-window and rollback semantics are covered separately
// by TestCapacityCompaction*/TestCapacityTruncation* once M2-E lands (see the
// m2tracks-gated files and docs/v2/acceptance/m2/README.md).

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

type m2Capacity struct {
	N             int
	JournalBytes  int64
	SeedBytes     int64
	SnapshotBytes int64
	PrevBytes     int64
	DirBytes      int64
	DirFiles      map[string]int64
	CommitDur     time.Duration
	RecoveryDur   time.Duration
	EmptyM2Bytes  int64 // size of the empty `m2` envelope embedded in every state
}

func (c m2Capacity) perCommit() float64 {
	return float64(c.JournalBytes-c.SeedBytes) / float64(c.N)
}

func logM2Cap(t *testing.T, label string, c m2Capacity) {
	t.Helper()
	t.Logf("m2-capacity[%s] n=%d: journal=%d B (seed=%d, delta=%d, per-commit=%.1f B), snapshot=%d B, prev=%d B, dir-total=%d B, empty-m2-envelope=%d B, commit=%s, cold-recovery=%s",
		label, c.N, c.JournalBytes, c.SeedBytes, c.JournalBytes-c.SeedBytes, c.perCommit(),
		c.SnapshotBytes, c.PrevBytes, c.DirBytes, c.EmptyM2Bytes, c.CommitDur, c.RecoveryDur)
	for _, f := range []string{platform.JournalFile, platform.SnapshotFile, platform.PreviousFile, "head"} {
		if sz, ok := c.DirFiles[f]; ok {
			t.Logf("m2-capacity[%s]   file %-16s = %d B", label, f, sz)
		}
	}
}

// measureKeyedCommit replicates the M0/M1 keyed-Commit workload (unique operation
// per commit, accumulating receipts) against the M2 State envelope.
func measureKeyedCommit(t *testing.T, n int) m2Capacity {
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
			platform.Operation{Scope: "qa/m2/capacity", Key: fmt.Sprintf("cap-%d", i), PayloadDigest: fmt.Sprintf("d-%d", i)},
			func(tx platform.Tx) (platform.Result, error) {
				tx.Identity().Factory.Revision = uint64(i + 1)
				tx.Identity().Factory.Name = fmt.Sprintf("capacity-%d", i)
				return platform.Result{Status: 200, Body: json.RawMessage(`{"ok":true}`)}, nil
			})
		if err != nil {
			t.Fatalf("commit %d: %v", i, err)
		}
	}
	c := finishM2Capacity(t, s, m0dir, journal, seedInfo, start, n)
	_ = s.Close()
	c.RecoveryDur = reopenM2Measure(t, path, func(st *store.State) {
		if st.Identity.Factory.Name != fmt.Sprintf("capacity-%d", n-1) {
			t.Errorf("recovery lost last commit: %q", st.Identity.Factory.Name)
		}
	})
	return c
}

// measureM1Commit appends one fixed-size Offer per CommitM1.
func measureM1Commit(t *testing.T, n int) m2Capacity {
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
			platform.Operation{Scope: "qa/m2/capacity-m1", Key: fmt.Sprintf("m1cap-%d", i), PayloadDigest: fmt.Sprintf("m1d-%d", i)},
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
	c := finishM2Capacity(t, s, m0dir, journal, seedInfo, start, n)
	_ = s.Close()
	c.RecoveryDur = reopenM2Measure(t, path, func(st *store.State) {
		if len(st.M1.Offers) != n {
			t.Errorf("recovery lost M1 offers: %d, want %d", len(st.M1.Offers), n)
		}
	})
	return c
}

// measureM2Commit appends one Requirement (dual-dim normalized spec) per
// CommitM2, exercising M2's own write path and the growth of its collections.
func measureM2Commit(t *testing.T, n int) m2Capacity {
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
		_, err := s.CommitM2(context.Background(),
			platform.Operation{Scope: "qa/m2/capacity-m2", Key: fmt.Sprintf("m2cap-%d", i), PayloadDigest: fmt.Sprintf("m2d-%d", i)},
			func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
				m.Requirements = append(m.Requirements, domain.Requirement{
					Metadata: domain.Metadata{
						ID: fmt.Sprintf("req-%d", i), FactoryID: domain.DefaultFactoryID, Revision: 1,
						CreatedAt: m2FixedNow, UpdatedAt: m2FixedNow, ActorID: "qa",
					},
					CustomerID: "cust-cap", Status: "normalized",
					Source: domain.RequirementInput{Kind: "independent", InputTps: 50000, OutputTps: 10000},
					Spec:   domain.ServiceSpec{InputTps: 50000, OutputTps: 10000, Derivation: "independent", RuleVersion: "v1"},
				})
				return platform.Result{Status: 201, Body: json.RawMessage(`{"id":"req"}`)}, nil
			})
		if err != nil {
			t.Fatalf("commitM2 %d: %v", i, err)
		}
	}
	c := finishM2Capacity(t, s, m0dir, journal, seedInfo, start, n)
	_ = s.Close()
	c.RecoveryDur = reopenM2Measure(t, path, func(st *store.State) {
		if len(st.M2.Requirements) != n {
			t.Errorf("recovery lost M2 requirements: %d, want %d", len(st.M2.Requirements), n)
		}
	})
	return c
}

// finishM2Capacity checkpoints, then records journal/snapshot/prev/total-dir sizes.
func finishM2Capacity(t *testing.T, s *store.Store, m0dir, journal string, seedInfo os.FileInfo, start time.Time, n int) m2Capacity {
	t.Helper()
	if err := s.Checkpoint(); err != nil {
		t.Fatal(err)
	}
	jInfo, _ := os.Stat(journal)
	sInfo, _ := os.Stat(filepath.Join(m0dir, platform.SnapshotFile))
	var prev int64
	if p, err := os.Stat(filepath.Join(m0dir, platform.PreviousFile)); err == nil {
		prev = p.Size()
	}
	files, total := dirUsage(m0dir)
	empty, _ := json.Marshal(domain.M2State{})
	return m2Capacity{
		N: n, JournalBytes: jInfo.Size(), SeedBytes: seedInfo.Size(),
		SnapshotBytes: sInfo.Size(), PrevBytes: prev, DirBytes: total, DirFiles: files,
		CommitDur: time.Since(start), EmptyM2Bytes: int64(len(empty)),
	}
}

// dirUsage walks a directory and returns per-file sizes plus the byte total.
func dirUsage(dir string) (map[string]int64, int64) {
	files := map[string]int64{}
	var total int64
	entries, err := os.ReadDir(dir)
	if err != nil {
		return files, total
	}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		files[e.Name()] = info.Size()
		total += info.Size()
	}
	return files, total
}

// reopenM2Measure re-opens the store and returns the cold-start recovery duration.
func reopenM2Measure(t *testing.T, path string, check func(*store.State)) time.Duration {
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
	t.Logf("m2-capacity heapAlloc after reopen = %d B", ms.HeapAlloc)
	return dur
}

// TestM2CapacityBaseline re-measures the single-machine store under fixed 100 /
// 1000 commits (5000 under M2_QA_HEAVY=1), across the keyed path, the M1 CommitM1
// path and the M2 CommitM2 path. Timing figures are best-effort on a shared host.
func TestM2CapacityBaseline(t *testing.T) {
	if testing.Short() {
		t.Skip("capacity baseline skipped in -short mode") // deterministic numbers, not an acceptance skip
	}
	empty, _ := json.Marshal(domain.M2State{})
	t.Logf("empty `m2` State envelope encoded size = %d B", len(empty))

	ns := []int{100, 1000}
	if os.Getenv("M2_QA_HEAVY") == "1" {
		ns = append(ns, 5000)
	}
	for _, n := range ns {
		k := measureKeyedCommit(t, n)
		logM2Cap(t, "keyed-commit", k)
		m1 := measureM1Commit(t, n)
		logM2Cap(t, "commit-m1-offer", m1)
		m2 := measureM2Commit(t, n)
		logM2Cap(t, "commit-m2-requirement", m2)
		for _, c := range []m2Capacity{k, m1, m2} {
			if c.JournalBytes <= c.SeedBytes {
				t.Error("commits.jsonl should grow with commits")
			}
			if c.SnapshotBytes == 0 {
				t.Error("snapshot should not be empty")
			}
		}
	}
}
