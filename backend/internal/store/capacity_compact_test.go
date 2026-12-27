package store

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// M2-E capacity governance self-proof.
//
//   - TestM2ECompactionSubQuadratic (default suite): proves the compacted store
//     grows ~linearly, not quadratically, as retained receipts grow, and that the
//     journal stays bounded to the compaction threshold instead of growing with N.
//
//   - TestM2ECapacityGovernance (opt-in, TF_M2E_CAP=1): reproduces the M0/M1
//     measurement harness for keyed Commit and CommitM1 at 1000/5000 commits and
//     prints a comparison table. Gated so the default suite stays fast; non-race.

type dirStat struct {
	dir                     int64
	journal, snapshot, prev int64
	submit, reopen          time.Duration
	heap, perCommit         int64
}

// dirBytes recursively sums every persisted byte under dir (journal, snapshot,
// previous, head, scratch, quarantine — the whole store data directory).
func dirBytes(dir string) (int64, error) {
	var total int64
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		total += info.Size()
		return nil
	})
	return total, err
}

func fileSize(t testing.TB, path string) int64 {
	info, err := os.Stat(path)
	if os.IsNotExist(err) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	return info.Size()
}

func m2eOffer(i int) domain.Offer {
	return domain.Offer{
		Provider:   "prov-a",
		ExternalID: fmt.Sprintf("ext-%d", i),
		Machine:    "A100",
		Cards:      8,
		Region:     "cn-east",
		Rate:       "1200.00",
		BillFrom:   "2026-12-28T00:00:00Z",
		BillTo:     "2027-01-28T00:00:00Z",
	}
}

// runM2EWorkload executes n commits of the given kind with compaction enabled
// (threshold lowered to honor several compactions) and returns the reopened store
// plus the measured metrics. kind "keyed" drives idempotent keyed Commit
// (accumulating receipts); kind "offer" drives CommitM1 appending one Offer per
// commit.
func runM2EWorkload(t testing.TB, path, kind string, n int) (*Store, dirStat) {
	s, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	for i := 1; i <= n; i++ {
		if kind == "keyed" {
			o := platform.Operation{Scope: "tenant/user/path", Key: fmt.Sprintf("key-%d", i), PayloadDigest: "sha256-fixed"}
			if _, err = s.Commit(context.Background(), o, func(tx platform.Tx) (platform.Result, error) {
				return platform.Result{Status: 200, Body: json.RawMessage(`{"idx":` + strconv.Itoa(i) + `}`)}, nil
			}); err != nil {
				t.Fatal(err)
			}
		} else {
			if _, err = s.CommitM1(context.Background(), platform.Operation{}, func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
				m1.Offers = append(m1.Offers, m2eOffer(i))
				return platform.Result{}, nil
			}); err != nil {
				t.Fatal(err)
			}
		}
	}
	submit := time.Since(start)
	if err = s.Flush(); err != nil { // durable final snapshot for a clean reopen
		t.Fatal(err)
	}
	dir, err := dirBytes(s.dir)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	runtime.GC()
	start = time.Now()
	s2, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	reopen := time.Since(start)
	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return s2, dirStat{
		dir:       dir,
		journal:   fileSize(t, s2.path(platform.JournalFile)),
		snapshot:  fileSize(t, s2.path(platform.SnapshotFile)),
		prev:      fileSize(t, s2.path(platform.PreviousFile)),
		submit:    submit,
		reopen:    reopen,
		heap:      int64(ms.HeapAlloc),
		perCommit: dir / int64(n),
	}
}

func TestM2ECompactionSubQuadratic(t *testing.T) {
	low, high := 100, 400
	run := func(n int) (int64, int64) {
		path := filepath.Join(t.TempDir(), "state.json")
		s, stat := runM2EWorkload(t, path, "keyed", n)
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		if len(s.image.Receipts) != n {
			t.Fatalf("receipts lost: %d != %d", len(s.image.Receipts), n)
		}
		return stat.dir, stat.journal
	}
	dirLow, journalLow := run(low)
	dirHigh, journalHigh := run(high)

	// Without compaction these would grow quadratically (4x commits => ~16x
	// directory bytes and a journal of ~N full records). With compaction the
	// journal is a single baseline record and both metrics stay ~flat in N.
	if dirHigh > dirLow*3 {
		t.Fatalf("total store bytes grew too fast: %d -> %d", dirLow, dirHigh)
	}
	if journalHigh > journalLow*3 {
		t.Fatalf("journal not truncated by compaction: %d -> %d", journalLow, journalHigh)
	}
}

func TestM2ECapacityGovernance(t *testing.T) {
	if os.Getenv("TF_M2E_CAP") != "1" {
		t.Skip("set TF_M2E_CAP=1 to run the M2-E capacity harness (non-race)")
	}
	n := 1000
	if v := os.Getenv("TF_M2E_N"); v != "" {
		var err error
		if n, err = strconv.Atoi(v); err != nil {
			t.Fatal(err)
		}
	}
	fmt.Printf("\nM2-E capacity harness: %d commits/run (compaction ON)\n", n)
	fmt.Printf("%-8s | %14s | %12s | %12s | %12s | %9s | %8s | %9s\n",
		"workload", "dir-B", "journal-B", "snapshot-B", "B/commit", "submit", "reopen", "heap-B")
	for _, kind := range []struct{ name, key string }{
		{"keyed", "keyed"}, {"offer", "offer"},
	} {
		path := filepath.Join(t.TempDir(), "state.json")
		s, st := runM2EWorkload(t, path, kind.name, n)
		if len(s.image.Receipts) != map[string]int{"keyed": n, "offer": 0}[kind.name] {
			t.Fatalf("unexpected receipt count for %s", kind.name)
		}
		if kind.name == "offer" && len(s.current().M1.Offers) != n {
			t.Fatalf("offers lost: %d != %d", len(s.current().M1.Offers), n)
		}
		fmt.Printf("%-8s | %14d | %12d | %12d | %12d | %9s | %8s | %9d\n",
			kind.name, st.dir, st.journal, st.snapshot, st.perCommit,
			st.submit.Round(time.Millisecond), st.reopen.Round(time.Millisecond), st.heap)
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
	}
}
