package routing

import (
	"context"
	"path/filepath"
	"testing"

	"token-factory/internal/platform"
	"token-factory/internal/routing/dstore"
	"token-factory/internal/store"
)

// TestAttemptAttributionDurableStoreRoundTrip verifies the V21-21 attempt
// provenance wiring: a committed AttemptAttribution persists through the real
// single-writer store (store.DState.AttemptAttributions via dstore.AttemptsSlot)
// and survives a reopen. The HTTP handlers (POST /api/v2/dispatch/attempts and
// GET /api/v2/dispatch/attempts/{requestId}) are covered by the acceptance/d
// suite; this test pins the durable slot the production wiring now backs them
// with.
func TestAttemptAttributionDurableStoreRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}

	col := dstore.NewStoreCollection[AttemptAttribution](st, dstore.AttemptsSlot)
	res, err := col.Commit(context.Background(), platform.Operation{
		Scope: "d:attempt", Key: "attempt:req-a:1", PayloadDigest: "digest-1",
	}, func(items *[]AttemptAttribution, _ platform.Tx) (platform.Result, error) {
		*items = append(*items, NewAttemptAttribution("req-a", 1))
		return platform.Result{Status: 201, Body: []byte(`{"ok":true}`)}, nil
	})
	if err != nil || res.Status != 201 {
		t.Fatalf("commit = %d %v", res.Status, err)
	}

	// Reopen the same DATA_FILE: the attempt row survives via the durable slot.
	if err := st.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	st2, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()

	col2 := dstore.NewStoreCollection[AttemptAttribution](st2, dstore.AttemptsSlot)
	var got []AttemptAttribution
	col2.Snapshot(func(items []AttemptAttribution) { got = items })
	if len(got) != 1 || got[0].RequestID != "req-a" || got[0].AttemptNo != 1 {
		t.Fatalf("durable attempts = %+v, want one req-a/1 row", got)
	}

	// The other D slots stay empty; the new slot does not auto-seed.
	st2.ReadD(func(ds store.DState) {
		if len(ds.ServiceBindings) != 0 || len(ds.SupplyEligibilities) != 0 || len(ds.LinePlacements) != 0 {
			t.Fatalf("other D slots must stay empty: %+v", ds)
		}
	})
}