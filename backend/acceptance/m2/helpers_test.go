//go:build m2

package m2

// Shared black-box harness for the M2 frozen-surface acceptance tests. It wires
// a real store (as backend/cmd/server/main.go does) in t.TempDir() and exposes
// small helpers for building metadata, event envelopes and idempotency keys.
// Business-rule tests (commerce/planning HTTP) live in separate files gated by
// the additional `m2tracks` tag and build their own HTTP harness.

import (
	"fmt"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

const (
	m2TestSecret = "m2-qa-acceptance-secret-0000000000000000000000000"
	m2FixedNow   = "2026-12-28T00:00:00Z"
)

// newM2Store opens an isolated persistent store in a fresh temp dir, mirroring
// the store data layout used by the real server (state.json + m0/ journal dir).
// It returns the store plus the m0 data directory path for journal inspection.
func newM2Store(t *testing.T) (*store.Store, string) {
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

// m2KeyFor returns a distinct idempotency key within a single test's store.
func m2KeyFor(t *testing.T, i int) string {
	return fmt.Sprintf("qa-m2-%d", i)
}

// m2Meta builds a minimal valid domain.Metadata for M2 aggregates.
func m2Meta(id string, revision uint64) domain.Metadata {
	return domain.Metadata{
		ID:        id,
		FactoryID: domain.DefaultFactoryID,
		Revision:  revision,
		CreatedAt: m2FixedNow,
		UpdatedAt: m2FixedNow,
		ActorID:   "qa",
	}
}

// m2Event builds a valid single-stream event envelope (revision 1 on its stream).
func m2Event(eventID, typ, aggregateID string, payload any) platform.Event {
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
