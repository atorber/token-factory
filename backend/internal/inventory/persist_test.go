package inventory

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// TestPlatformPersisterPersistenceAndRecovery verifies the integration wiring
// end-to-end: an inventory command committed through the platform single-writer
// store persists durably and is recovered on reopen (shared WAL/journal path with
// M0–M4), rather than remaining in the module's in-memory Store alone.
func TestPlatformPersisterPersistenceAndRecovery(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")

	var centerID, code string
	{
		db, err := store.Open(path, nil)
		if err != nil {
			t.Fatalf("open: %v", err)
		}
		authz := NewGrantAuthorizer()
		authz.Allow("usr-admin", "center.manage", domain.Scope{})
		svc := New(mustPersistentStore(t, db), authz,
			WithClock(func() time.Time { return time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC) }))
		got, err := svc.RegisterCenter(context.Background(),
			Operation{Scope: "svc", Key: "k1", PayloadDigest: "d1"}, "usr-admin",
			CenterInput{Code: "hz-01", Region: "hangzhou", Reason: "recovery test"})
		if err != nil {
			t.Fatalf("register: %v", err)
		}
		centerID, code = got.ID, got.Code
		if err := db.Flush(); err != nil {
			t.Fatalf("flush: %v", err)
		}
		if err := db.Close(); err != nil {
			t.Fatalf("close: %v", err)
		}
	}

	db, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer db.Close()

	inv, err := NewPersistentStore(NewPlatformPersister(db))
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	var found bool
	inv.Read(func(st *State) {
		if c := findCenter(st, centerID); c != nil && c.Code == code {
			found = true
		}
	})
	if !found {
		t.Fatalf("center %s (%s) not recovered after reopen", centerID, code)
	}
}

func mustPersistentStore(t *testing.T, db *store.Store) *Store {
	t.Helper()
	inv, err := NewPersistentStore(NewPlatformPersister(db))
	if err != nil {
		t.Fatalf("new persistent store: %v", err)
	}
	return inv
}
