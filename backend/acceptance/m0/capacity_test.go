//go:build m0

package m0

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// TestCapacityBaseline records legacy single-machine store capacity/recovery
// observables under a fixed commit count (architecture-review supplement 3).
// The commits.jsonl growth / replay-latency half is pending track B; the legacy
// state.json snapshot size, flush latency and cold-start load are measured here
// and logged for the M0 evidence. This is an independent, non-mutating-of-repo
// measurement.
func TestCapacityBaseline(t *testing.T) {
	const commits = 500

	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	st, err := store.New(path)
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}

	start := time.Now()
	for i := 0; i < commits; i++ {
		if err := st.Mutate(func(s *store.State) error {
			s.Requests = append([]domain.InferenceRequest{{
				ID:         "req-bench-1",
				TenantID:   "t-gx",
				TenantName: "国信证券",
				Status:     "success",
			}}, s.Requests...)
			if len(s.Requests) > 5000 {
				s.Requests = s.Requests[:5000]
			}
			return nil
		}); err != nil {
			t.Fatalf("mutate: %v", err)
		}
	}
	flushStart := time.Now()
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	flushDur := time.Since(flushStart)

	fi, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat snapshot: %v", err)
	}

	loadStart := time.Now()
	if _, err := store.New(path); err != nil {
		t.Fatalf("cold-start reload: %v", err)
	}
	loadDur := time.Since(loadStart)

	var m runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&m)

	t.Logf("legacy store: %d commits, snapshot=%d bytes, flush=%s, cold-load=%s, total=%s, heapAlloc=%d",
		commits, fi.Size(), flushDur, loadDur, time.Since(start), m.HeapAlloc)

	if fi.Size() == 0 {
		t.Error("snapshot must not be empty after commits")
	}
}
