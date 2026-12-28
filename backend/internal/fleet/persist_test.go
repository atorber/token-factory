package fleet

import (
	"path/filepath"
	"testing"

	"token-factory/internal/store"
	"token-factory/internal/v21"
)

// TestPlatformPersisterPersistenceAndRecovery verifies the integration wiring
// end-to-end: a fleet command committed through the platform single-writer
// store persists durably and is recovered on reopen (shared WAL/journal path
// with M0–M4), rather than remaining in the module's in-memory Store alone.
func TestPlatformPersisterPersistenceAndRecovery(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")

	{
		db, err := store.Open(path, nil)
		if err != nil {
			t.Fatalf("open: %v", err)
		}
		st, err := NewPersistentStore(NewPlatformPersister(db))
		if err != nil {
			t.Fatalf("persistent store: %v", err)
		}
		if err := st.Update(func(s *state) error {
			s.Bindings["n1"] = &Binding{
				AgentBinding: v21.AgentBinding{NodeID: "n1", AgentID: "agent-n1", State: v21.TakeoverManaged},
				Health:       v21.HealthHealthy,
			}
			s.Operations = append(s.Operations, &Operation{ID: "op-1", Status: "succeeded"})
			return nil
		}); err != nil {
			t.Fatalf("seed: %v", err)
		}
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

	st, err := NewPersistentStore(NewPlatformPersister(db))
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	var bindingOK, opOK bool
	st.View(func(s *state) {
		if b := s.Bindings["n1"]; b != nil && b.AgentID == "agent-n1" && b.State == v21.TakeoverManaged {
			bindingOK = true
		}
		for _, op := range s.Operations {
			if op.ID == "op-1" {
				opOK = true
			}
		}
	})
	if !bindingOK || !opOK {
		t.Fatalf("fleet state not recovered after reopen (binding=%v op=%v)", bindingOK, opOK)
	}
}