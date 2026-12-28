package fleet

import (
	"context"

	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// This file is integration-owned (A-CONTRACTS §4: `fleet` is writable by the C
// track and by integration/F). It lifts the module's self-contained single-writer
// Store into the production single-writer without touching the business logic in
// bootstrap.go / agent.go / operations.go / orchestration.go / read.go.

// Persister is the durable single-writer sink for the fleet aggregate image.
// Load returns the committed raw JSON image at assembly time (nil when none has
// ever been committed); Save durably writes a committed image. Production
// satisfies both via PlatformPersister, sharing the same WAL/journal/recovery
// path as M0–M4 through Store.ReadC / Store.CommitC. It is nil for the
// in-memory unit/acceptance fixtures.
type Persister interface {
	Load() ([]byte, error)
	Save([]byte) error
}

// PlatformPersister adapts the platform single-writer *store.Store to Persister
// by encoding the fleet state as the store's opaque `fleet` blob.
type PlatformPersister struct {
	db *store.Store
}

// NewPlatformPersister wraps the platform store as a fleet Persister.
func NewPlatformPersister(db *store.Store) *PlatformPersister {
	return &PlatformPersister{db: db}
}

// Load decodes the committed `fleet` blob. It returns (nil, nil) when the blob
// is absent (legacy V2.0 state, or a fresh store that has never committed).
func (p *PlatformPersister) Load() ([]byte, error) {
	var raw []byte
	p.db.ReadC(func(cs store.CState) {
		if len(cs.Fleet) > 0 {
			raw = append(raw[:0], cs.Fleet...)
		}
	})
	if len(raw) == 0 {
		return nil, nil
	}
	return raw, nil
}

// Save durably writes the committed image through the platform single writer
// (atomic journal append / recovery) via Store.CommitC, so event/audit semantics
// and idempotency (when keyed) are shared with M0–M4. The write is un-keyed here
// because the C management surface does not carry an Idempotency-Key.
func (p *PlatformPersister) Save(b []byte) error {
	_, err := p.db.CommitC(context.Background(), platform.Operation{}, func(cs *store.CState, _ platform.Tx) (platform.Result, error) {
		cs.Fleet = append([]byte(nil), b...)
		return platform.Result{Status: 200, Body: []byte(`{}`)}, nil
	})
	return err
}