//go:build m4

package m4

// Shared black-box harness for the M4 frozen-surface acceptance tests. It wires
// a real store (as backend/cmd/server/main.go does) in t.TempDir() and exposes
// small helpers for building metadata, event envelopes and idempotency keys.
// Business-rule tests (billing/costing/analytics HTTP) live in
// m4_tracks_test.go gated by the additional `m4tracks` tag and build their own
// HTTP harness against the merged M4 tracks.

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

const m4FixedNow = "2026-01-15T10:00:00Z"

// newM4Store opens an isolated persistent store in a fresh temp dir, mirroring
// the store data layout used by the real server (state.json + m0/ journal dir).
// It returns the store plus the m0 data directory path for journal inspection.
func newM4Store(t *testing.T) (*store.Store, string) {
	t.Helper()
	dir := t.TempDir()
	path := dir + "/state.json"
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("store open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st, dir + "/m0"
}

// m4KeyFor returns a distinct idempotency key within a single test's store.
func m4KeyFor(t *testing.T, i int) string {
	return fmt.Sprintf("qa-m4-%d", i)
}

// m4Meta builds a minimal valid domain.Metadata for M4 aggregates.
func m4Meta(id string, revision uint64) domain.Metadata {
	return domain.Metadata{
		ID:        id,
		FactoryID: domain.DefaultFactoryID,
		Revision:  revision,
		CreatedAt: m4FixedNow,
		UpdatedAt: m4FixedNow,
		ActorID:   "qa",
	}
}

// m4Event builds a valid single-stream event envelope (revision 1 on its stream).
func m4Event(eventID, typ, aggregateID string, payload any) platform.Event {
	return platform.Event{
		EventID:       eventID,
		Type:          typ,
		SchemaVersion: platform.SchemaVersion,
		FactoryID:     domain.DefaultFactoryID,
		TenantID:      "",
		AggregateID:   aggregateID,
		Revision:      1,
		OccurredAt:    time.Now().UTC().Format(time.RFC3339Nano),
		TraceID:       "trace-" + eventID,
		Payload:       mustJSON(payload),
	}
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}
