package dstore

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type rec struct {
	ID string `json:"id"`
	V  int    `json:"v"`
}

// TestStoreCollectionDurableRoundTrip proves the D collection adapter persists
// through the single-writer store: an append commits to State.ServiceBindings,
// idempotent replay returns the cached result, a digest mismatch conflicts, a
// valid event lands in the outbox, and a reopened store recovers the item.
func TestStoreCollectionDurableRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}

	// Fresh store carries no auto-seeded D collections.
	st.ReadD(func(ds store.DState) {
		if len(ds.ServiceBindings) != 0 || len(ds.SupplyEligibilities) != 0 || len(ds.LinePlacements) != 0 || len(ds.AttemptAttributions) != 0 {
			t.Fatalf("fresh store must not auto-seed D collections: %+v", ds)
		}
	})

	col := NewStoreCollection[rec](st, ServiceBindingsSlot)
	op := platform.Operation{Scope: "d:test", Key: "k1", PayloadDigest: "digest-1"}
	res, err := col.Commit(context.Background(), op, func(items *[]rec, tx platform.Tx) (platform.Result, error) {
		*items = append(*items, rec{ID: "r1", V: 1})
		tx.Emit(platform.Event{
			EventID:       "evt-1",
			Type:          "SupplyChanged",
			SchemaVersion: platform.SchemaVersion,
			FactoryID:     "factory-default",
			AggregateID:   "r1",
			Revision:      1,
			OccurredAt:    "2026-01-01T00:00:00Z",
			TraceID:       "trace-1",
			Payload:       json.RawMessage(`{"ok":true}`),
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"id":"r1"}`)}, nil
	})
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	if res.Status != 201 {
		t.Fatalf("status = %d, want 201", res.Status)
	}

	// Idempotent replay returns the cached result without re-applying.
	replay, err := col.Commit(context.Background(), op, func(items *[]rec, tx platform.Tx) (platform.Result, error) {
		t.Fatal("replay must not re-run the callback")
		return platform.Result{}, nil
	})
	if err != nil || replay.Status != 201 {
		t.Fatalf("replay = %d %v", replay.Status, err)
	}
	// Same key + different digest conflicts.
	if _, err := col.Commit(context.Background(), platform.Operation{Scope: "d:test", Key: "k1", PayloadDigest: "digest-2"},
		func(items *[]rec, tx platform.Tx) (platform.Result, error) { return platform.Result{}, nil }); !errors.Is(err, platform.ErrIdempotencyConflict) {
		t.Fatalf("digest mismatch err = %v, want ErrIdempotencyConflict", err)
	}

	// The event landed in the outbox.
	evs, err := st.Pending(0)
	if err != nil || len(evs) != 1 || evs[0].Event.Type != "SupplyChanged" {
		t.Fatalf("outbox = %+v (err %v), want one SupplyChanged", evs, err)
	}

	// Snapshot reflects the committed item; the other slots stay empty.
	col.Snapshot(func(items []rec) {
		if len(items) != 1 || items[0].ID != "r1" {
			t.Fatalf("snapshot = %+v, want [r1]", items)
		}
	})

	if err := st.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	// Reopen the same DATA_FILE: recovery restores the D collection.
	st2, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	col2 := NewStoreCollection[rec](st2, ServiceBindingsSlot)
	col2.Snapshot(func(items []rec) {
		if len(items) != 1 || items[0].ID != "r1" || items[0].V != 1 {
			t.Fatalf("recovered snapshot = %+v, want [r1 v1]", items)
		}
	})
}

// TestStateWithoutDCollectionsReadsEmpty proves a persisted state.json that has
// never committed any D collection (the field is omitempty) opens cleanly, reads
// empty D collections, and is not rewritten with D keys on open.
func TestStateWithoutDCollectionsReadsEmpty(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open fresh: %v", err)
	}
	// Persist one non-D change so the store artifacts exist on disk.
	if err := st.Mutate(func(s *store.State) error { return nil }); err != nil {
		t.Fatalf("mutate: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	// The store writes its snapshot/journal under <parent>/m0; no D collection
	// key is present when no D commit happened (additive, omitempty).
	m0 := filepath.Join(filepath.Dir(path), "m0")
	entries, err := os.ReadDir(m0)
	if err != nil {
		t.Fatalf("read store dir %s: %v", m0, err)
	}
	for _, ent := range entries {
		if ent.IsDir() {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(m0, ent.Name()))
		if err != nil {
			t.Fatalf("read %s: %v", ent.Name(), err)
		}
		for _, key := range []string{"serviceBindings", "supplyEligibilities", "linePlacements", "attemptAttributions"} {
			if bytesContains(raw, key) {
				t.Fatalf("store artifact %s must not carry %q when no D commit happened", ent.Name(), key)
			}
		}
	}
	// Reopen: the state without D fields loads and reads empty D collections.
	st2, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	st2.ReadD(func(ds store.DState) {
		if len(ds.ServiceBindings) != 0 || len(ds.SupplyEligibilities) != 0 || len(ds.LinePlacements) != 0 || len(ds.AttemptAttributions) != 0 {
			t.Fatalf("state without D fields must read empty D collections: %+v", ds)
		}
	})
}

func bytesContains(haystack []byte, needle string) bool {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if string(haystack[i:i+len(needle)]) == needle {
			return true
		}
	}
	return false
}
