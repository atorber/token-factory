//go:build m3

package m3

// Shared black-box harness for the M3 frozen-surface acceptance tests. It wires
// a real store (as backend/cmd/server/main.go does) in t.TempDir() and exposes
// small helpers for building metadata, event envelopes and idempotency keys.
// Business-rule tests (routing/batch/pricing/accounts HTTP) live in
// m3_tracks_test.go gated by the additional `m3tracks` tag and build their own
// HTTP harness against the merged M3 tracks.

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

const m3FixedNow = "2026-12-28T00:00:00Z"

// newM3Store opens an isolated persistent store in a fresh temp dir, mirroring
// the store data layout used by the real server (state.json + m0/ journal dir).
// It returns the store plus the m0 data directory path for journal inspection.
func newM3Store(t *testing.T) (*store.Store, string) {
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

// m3KeyFor returns a distinct idempotency key within a single test's store.
func m3KeyFor(t *testing.T, i int) string {
	return fmt.Sprintf("qa-m3-%d", i)
}

// m3Meta builds a minimal valid domain.Metadata for M3 aggregates.
func m3Meta(id string, revision uint64) domain.Metadata {
	return domain.Metadata{
		ID:        id,
		FactoryID: domain.DefaultFactoryID,
		Revision:  revision,
		CreatedAt: m3FixedNow,
		UpdatedAt: m3FixedNow,
		ActorID:   "qa",
	}
}

// m3Event builds a valid single-stream event envelope (revision 1 on its stream).
func m3Event(eventID, typ, aggregateID string, payload any) platform.Event {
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
