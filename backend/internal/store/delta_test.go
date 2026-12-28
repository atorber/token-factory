package store

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"token-factory/internal/platform"
)

// TestDeltaCommitRoundTrip proves the delta path is taken (journal carries base/
// delta, state null) and that a reopen reconstructs business state, receipts,
// outbox (including the Ack Delivered flag) and inbox losslessly.
func TestDeltaCommitRoundTrip(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)

	// A keyed commit emitting two events appends a receipt + two outbox items.
	if _, err := s.Commit(t.Context(), op, func(tx platform.Tx) (platform.Result, error) {
		tx.Identity().Factory.Name = "delta"
		tx.Emit(event(1))
		tx.Emit(event(2))
		return platform.Result{Status: 201, Body: json.RawMessage(`{"ok":true}`)}, nil
	}); err != nil {
		t.Fatal(err)
	}
	// Ack event 1 (in-place Delivered mutation) and accept one inbox entry.
	if _, err := s.Commit(t.Context(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
		tx.Ack("1")
		tx.Accept(platform.Inbox{Consumer: "meter", EventID: "1"})
		return platform.Result{}, nil
	}); err != nil {
		t.Fatal(err)
	}
	must(t, s.Close())

	// The journal must actually use the delta encoding (not fall back to full).
	raw, err := os.ReadFile(s.path(platform.JournalFile))
	must(t, err)
	var foundDelta bool
	for _, line := range strings.Split(string(raw), "\n") {
		if strings.Contains(line, `"base":`) {
			foundDelta = true
			if !strings.Contains(line, `"state":null`) {
				t.Fatalf("delta record must carry null state: %s", line)
			}
			if !strings.Contains(line, `"delta":`) {
				t.Fatalf("delta record must carry a delta payload")
			}
		}
	}
	if !foundDelta {
		t.Fatal("no delta records found; the delta path is not being exercised")
	}

	s = openTest(t, path, nil)
	if s.current().Identity.Factory.Name != "delta" {
		t.Fatal("business state lost across delta reopen")
	}
	if len(s.image.Receipts) != 1 {
		t.Fatalf("receipts lost across delta reopen: %d", len(s.image.Receipts))
	}
	pending, err := s.Pending(10)
	must(t, err)
	if len(pending) != 1 || pending[0].Event.EventID != "2" || pending[0].Offset != 2 {
		t.Fatalf("ack/delivered lost across delta reopen: %+v", pending)
	}
	if !slicesContainsInbox(s, platform.Inbox{Consumer: "meter", EventID: "1"}) {
		t.Fatal("inbox lost across delta reopen")
	}
	// Idempotent replay still works post-reopen via the rebuilt receipt index.
	r, err := s.Commit(t.Context(), op, nil)
	must(t, err)
	if r.Status != 201 || string(r.Body) != `{"ok":true}` {
		t.Fatal("receipt replay lost after delta reopen")
	}
}

// TestDeltaLegacyFullLogCompat proves a journal of full-image records (base==0,
// no delta) still replays, mixed with subsequent delta records.
func TestDeltaLegacyFullLogCompat(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	// Seed is full; commit twice through delta, then compact to a full baseline,
	// then commit a delta on top: mixed full/delta journal.
	for i := 0; i < 2; i++ {
		keyedCommit(t, s, i)
	}
	must(t, s.Compact()) // full baseline record
	keyedCommit(t, s, 99)
	must(t, s.Close())
	s = openTest(t, path, nil)
	if len(s.image.Receipts) != 3 {
		t.Fatalf("mixed full/delta log replay lost receipts: %d", len(s.image.Receipts))
	}
	r, err := s.Commit(t.Context(), platform.Operation{Scope: "tenant/user/path", Key: "k1", PayloadDigest: "digest"}, nil)
	must(t, err)
	if string(r.Body) != `{"i":1}` {
		t.Fatal("legacy replay lost")
	}
}
