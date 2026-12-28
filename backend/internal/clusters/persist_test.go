package clusters

import (
	"path/filepath"
	"testing"

	"token-factory/internal/store"
	"token-factory/internal/v21"
)

// TestPlatformPersisterPersistenceAndRecovery verifies the integration wiring
// end-to-end: a clusters command committed through the platform single-writer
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
			s.Clusters["c1"] = &Cluster{ComputeCluster: v21.ComputeCluster{Name: "c1", Status: "ready"}}
			s.Groups["g1"] = &Group{ClusterGroup: v21.ClusterGroup{Name: "g1", Status: "available"}}
			s.Placements["p1"] = &Placement{Placement: v21.Placement{InstanceID: "inst-1", State: "running"}}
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
	var clusterOK, groupOK, placementOK bool
	st.View(func(s *state) {
		if c := s.Clusters["c1"]; c != nil && c.Name == "c1" && c.Status == "ready" {
			clusterOK = true
		}
		if g := s.Groups["g1"]; g != nil && g.Name == "g1" {
			groupOK = true
		}
		if p := s.Placements["p1"]; p != nil && p.InstanceID == "inst-1" {
			placementOK = true
		}
	})
	if !clusterOK || !groupOK || !placementOK {
		t.Fatalf("clusters state not recovered after reopen (cluster=%v group=%v placement=%v)", clusterOK, groupOK, placementOK)
	}
}