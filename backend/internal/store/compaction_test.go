package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"testing"

	"token-factory/internal/platform"
)

// keyedCommit appends a distinct-keyed receipt without emitting events, so it
// grows the receipts index (and the journal) without colliding on event ids.
func keyedCommit(t *testing.T, s *Store, i int) {
	t.Helper()
	o := platform.Operation{Scope: "tenant/user/path", Key: fmt.Sprintf("k%d", i), PayloadDigest: "digest"}
	_, err := s.Commit(t.Context(), o, func(tx platform.Tx) (platform.Result, error) {
		return platform.Result{Status: 201, Body: json.RawMessage(`{"i":` + strconv.Itoa(i) + `}`)}, nil
	})
	must(t, err)
}

func TestCompactionCollapsesJournalAndRecovers(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	for i := 0; i < 20; i++ {
		keyedCommit(t, s, i)
	}
	// The full log before compaction holds 21 records (seed + 20 commits).
	before, err := os.Stat(s.path(platform.JournalFile))
	must(t, err)
	if before.Size() < int64(20*len(`{"receipts":[]}`)) {
		t.Fatal("unexpectedly empty journal before compaction")
	}
	must(t, s.Compact())
	after, err := os.Stat(s.path(platform.JournalFile))
	must(t, err)
	if after.Size() >= before.Size() {
		t.Fatalf("compaction did not shrink journal: %d -> %d", before.Size(), after.Size())
	}
	// All 20 receipts survive compaction and are replayable by scope+key.
	if len(s.image.Receipts) != 20 {
		t.Fatalf("received %d receipts, want 20", len(s.image.Receipts))
	}
	r, err := s.Commit(t.Context(), platform.Operation{Scope: "tenant/user/path", Key: "k7", PayloadDigest: "digest"}, nil)
	must(t, err)
	if r.Status != 201 || string(r.Body) != `{"i":7}` {
		t.Fatalf("wrong replay after compaction: %d %s", r.Status, r.Body)
	}
	// Conflicting content still rejects.
	conflict := platform.Operation{Scope: "tenant/user/path", Key: "k7", PayloadDigest: "other"}
	if _, err = s.Commit(t.Context(), conflict, nil); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatal(err)
	}
	must(t, s.Close())
	// Recovery reads the collapsed baseline + snapshot, not the old full log.
	s = openTest(t, path, nil)
	if len(s.image.Receipts) != 20 {
		t.Fatalf("receipts lost across reopen: %d", len(s.image.Receipts))
	}
	r, err = s.Commit(t.Context(), platform.Operation{Scope: "tenant/user/path", Key: "k19", PayloadDigest: "digest"}, nil)
	must(t, err)
	if string(r.Body) != `{"i":19}` {
		t.Fatal("replay lost after reopen")
	}
}

func TestCompactionAutoThresholdKeepsSemantics(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	old := compactThreshold
	compactThreshold = 256 // force several auto-compactions across the run
	defer func() { compactThreshold = old }()
	for i := 0; i < 100; i++ {
		keyedCommit(t, s, i)
	}
	if len(s.image.Receipts) != 100 {
		t.Fatalf("wanted 100 receipts, got %d", len(s.image.Receipts))
	}
	must(t, s.Close())
	s = openTest(t, path, nil)
	if len(s.image.Receipts) != 100 {
		t.Fatalf("auto-compacted receipts lost across reopen: %d", len(s.image.Receipts))
	}
	r, err := s.Commit(t.Context(), platform.Operation{Scope: "tenant/user/path", Key: "k42", PayloadDigest: "digest"}, nil)
	must(t, err)
	if string(r.Body) != `{"i":42}` {
		t.Fatal("replay lost after auto-compaction reopen")
	}
}

func TestCompactionPreservesOutboxAndInbox(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	// Emit two events and accept one, then compact; both indexes must survive.
	if _, err := s.Commit(t.Context(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
		tx.Emit(event(1))
		tx.Emit(event(2))
		return platform.Result{}, nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Commit(t.Context(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
		tx.Accept(platform.Inbox{Consumer: "meter", EventID: "1"})
		return platform.Result{}, nil
	}); err != nil {
		t.Fatal(err)
	}
	must(t, s.Compact())
	must(t, s.Close())
	s = openTest(t, path, nil)
	pending, err := s.Pending(10)
	must(t, err)
	if len(pending) != 2 || pending[0].Offset != 1 || pending[1].Offset != 2 {
		t.Fatalf("outbox offsets lost after compaction: %+v", pending)
	}
	if !slicesContainsInbox(s, platform.Inbox{Consumer: "meter", EventID: "1"}) {
		t.Fatal("inbox entry lost after compaction")
	}
}

func slicesContainsInbox(s *Store, in platform.Inbox) bool {
	for _, item := range s.image.Inbox {
		if item == in {
			return true
		}
	}
	return false
}

func TestCompactionLegacyLayoutImport(t *testing.T) {
	// Simulate a pre-M2-E store: write with compaction disabled (default high
	// threshold), so the journal keeps the full appended layout; then reopen and
	// compact in place. Old records must be read and imported losslessly.
	path := dataPath(t)
	s := openTest(t, path, nil)
	for i := 0; i < 10; i++ {
		keyedCommit(t, s, i)
	}
	must(t, s.Close())
	// No compaction happened while writing (threshold default).
	s = openTest(t, path, nil)
	if len(s.image.Receipts) != 10 {
		t.Fatalf("legacy layout import dropped receipts: %d", len(s.image.Receipts))
	}
	must(t, s.Compact())
	must(t, s.Close())
	s = openTest(t, path, nil)
	r, err := s.Commit(t.Context(), platform.Operation{Scope: "tenant/user/path", Key: "k5", PayloadDigest: "digest"}, nil)
	must(t, err)
	if string(r.Body) != `{"i":5}` {
		t.Fatal("legacy import replay lost")
	}
}

func TestCompactionCrashSafe(t *testing.T) {
	if os.Getenv("TF_COMPACT_CRASH") == "yes" {
		path := os.Getenv("TF_COMPACT_PATH")
		crashN, _ := strconv.Atoi(os.Getenv("TF_COMPACT_RENAME_N"))
		n := 0
		s, err := Open(path, func(at platform.Stage) error {
			if at == platform.BeforeRename {
				n++
				if n == crashN {
					os.Exit(17)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		compactThreshold = 1 // the next commit triggers an automatic compaction
		if _, err = s.Commit(context.Background(), op, change); err != nil {
			t.Fatalf("commit: %v", err)
		}
		t.Fatal("hook missed")
	}
	for _, crashN := range []int{1, 2, 3} {
		t.Run(strconv.Itoa(crashN), func(t *testing.T) {
			path := dataPath(t)
			cmd := exec.Command(os.Args[0], "-test.run=^TestCompactionCrashSafe$")
			cmd.Env = append(os.Environ(),
				"TF_COMPACT_CRASH=yes",
				"TF_COMPACT_PATH="+path,
				"TF_COMPACT_RENAME_N="+strconv.Itoa(crashN))
			var exit *exec.ExitError
			if !errors.As(cmd.Run(), &exit) || exit.ExitCode() != 17 {
				t.Fatal("child did not stop at compaction fault")
			}
			// Whatever the crash window, the committed receipt + outbox must
			// survive and replay identically.
			s := openTest(t, path, nil)
			if len(s.image.Receipts) != 1 {
				t.Fatalf("committed receipt lost after crash window %d", crashN)
			}
			r, err := s.Commit(t.Context(), op, nil)
			must(t, err)
			if r.Status != 201 || string(r.Body) != `{"ok":true}` {
				t.Fatal("wrong replay after compaction crash")
			}
			check(t, s, true)
		})
	}
}
