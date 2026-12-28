package inventory

import (
	"context"
	"encoding/json"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// This file is integration-owned (A-CONTRACTS §4: `inventory` is writable by the
// B track and by integration/F). It lifts the module's self-contained
// copy-on-write Store into the production single-writer without touching the
// business logic in centers.go / nodes.go / leases.go / drafts.go / inventory.go.

// Persister is the durable single-writer sink for the inventory aggregate image.
// Load returns the committed image at assembly time (nil when none has ever been
// committed); Save durably writes a committed image. The production platform
// store satisfies both (PlatformPersister), sharing the same WAL/journal/recovery
// path as M0–M4. It is nil for the in-memory unit/acceptance fixtures.
type Persister interface {
	Load() (*State, error)
	Save(*State) error
}

// PlatformPersister adapts the platform single-writer *store.Store to Persister
// by encoding the inventory State as the store's opaque `inventory` blob.
type PlatformPersister struct {
	db *store.Store
}

// NewPlatformPersister wraps the platform store as an inventory Persister.
func NewPlatformPersister(db *store.Store) *PlatformPersister {
	return &PlatformPersister{db: db}
}

// Load decodes the committed inventory blob. It returns (nil, nil) when the blob
// is absent (legacy V2.0 state, or a fresh store that has never committed).
func (p *PlatformPersister) Load() (*State, error) {
	var raw []byte
	p.db.Read(func(st *store.State) {
		if len(st.Inventory) > 0 {
			raw = append(raw[:0], st.Inventory...)
		}
	})
	if len(raw) == 0 {
		return nil, nil
	}
	st := newState()
	if err := json.Unmarshal(raw, st); err != nil {
		return nil, err
	}
	return st, nil
}

// Save durably writes the committed image through the platform single writer
// (atomic journal append / recovery). It is intentionally called inside the
// Store.Commit critical section, before the live image swap, so a failed durable
// write aborts the commit (see Store.Commit).
func (p *PlatformPersister) Save(st *State) error {
	raw, err := json.Marshal(st)
	if err != nil {
		return err
	}
	return p.db.Mutate(func(s *store.State) error {
		s.Inventory = raw
		return nil
	})
}

// ContextAuthorizer is the identity service's authorizer shape (platform.Authorizer,
// declared here to keep the module free of a platform import).
type ContextAuthorizer interface {
	Authorize(ctx context.Context, subject, action string, scope domain.Scope, fields []string) error
}

// IdentityAuthorizer adapts the identity service to the module's ctx-less
// Authorizer. Default deny / explicit-deny-first / immediate-revocation semantics
// all come from the identity policy engine unchanged.
type IdentityAuthorizer struct {
	Authz ContextAuthorizer
}

// Authorize forwards to the identity policy engine against the latest committed
// identity state (revocation is therefore effective immediately, including on
// idempotent replays, because every call re-reads committed grants).
func (a IdentityAuthorizer) Authorize(subject, action string, scope domain.Scope, fields []string) error {
	return a.Authz.Authorize(context.Background(), subject, action, scope, fields)
}
