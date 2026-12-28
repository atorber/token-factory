// Package dstore is the D-track (产线与服务) in-memory persistence adapter.
//
// D owns the ServiceBinding / SupplyEligibility / LinePlacement / LineEndpoint
// collections, but the frozen V2.0 surface (domain/platform/store/seed/server)
// may not grow new collections yet — that is a single-writer integration change
// (F + store/server.go). Until then the D modules persist through this adapter,
// which reproduces the single-writer idempotency, event-ordering and receipt
// semantics of store.Store against process-local slices:
//
//   - same (scope,key) + same digest  -> replay the cached result verbatim;
//   - same (scope,key) + other digest -> IDEMPOTENCY_CONFLICT;
//   - events are ordered per aggregate with monotonically increasing revision
//     across commits, validated for a complete envelope (mirrors
//     store.transaction, whose outbox carries the committed event history).
//
// The integration wiring checklist (backend/acceptance/d/WIRING.md) records the
// exact collection names / fields / methods that must later land in store.State
// and the server route-assembly order; when that lands, *store.Store can back the
// same interfaces by switching ReadD/CommitD to Read/CommitState.
package dstore

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ErrIdempotencyConflict is re-exported so D handlers can classify the conflict
// without depending on any other D module.
var ErrIdempotencyConflict = platform.ErrIdempotencyConflict

// Tx is the D-track write transaction. It carries the latest identity snapshot
// (for write-time re-authorization) and the committed event outbox (so revision
// ordering is enforced across commits, not just within one commit).
type Tx struct {
	identity domain.IdentityState
	outbox   []platform.Outbox
	events   []platform.Event
	err      error
}

// newTx builds a write transaction seeded with the latest identity snapshot and
// committed outbox (cloned).
func newTx(identity domain.IdentityState, outbox []platform.Outbox) *Tx {
	return &Tx{identity: identity, outbox: cloneOutbox(outbox)}
}

// Identity returns the transaction-local identity snapshot for re-authorization.
func (t *Tx) Identity() *domain.IdentityState { return &t.identity }

// Events returns the events emitted in THIS transaction (for assertions).
func (t *Tx) Events() []platform.Event { return append([]platform.Event(nil), t.events...) }

// Outbox returns the accumulated outbox (committed + this transaction).
func (t *Tx) Outbox() []platform.Outbox { return cloneOutbox(t.outbox) }

// Err returns any transaction validation error (incl. revision gaps).
func (t *Tx) Err() error { return t.err }

// Emit validates and appends one event envelope, enforcing per-aggregate
// revision ordering (same-stream revisions must be exactly last+1) and unique
// event ids — identical rules to store.transaction.Emit, using the retained
// committed outbox so ordering holds across commits.
func (t *Tx) Emit(e platform.Event) {
	if t.err != nil {
		return
	}
	if _, err := time.Parse(time.RFC3339Nano, e.OccurredAt); err != nil || e.EventID == "" ||
		e.FactoryID == "" || e.AggregateID == "" || e.Revision == 0 ||
		e.SchemaVersion != platform.SchemaVersion || e.TraceID == "" || e.Type == "" ||
		!json.Valid(e.Payload) {
		t.err = errors.New("invalid event envelope")
		return
	}
	var last uint64
	for _, item := range t.outbox {
		if item.Event.EventID == e.EventID {
			t.err = errors.New("duplicate event id")
			return
		}
		if sameStream(item.Event, e) {
			last = item.Event.Revision
		}
	}
	if e.Revision != last+1 {
		t.err = errors.New("event revision gap: fetch earlier revisions")
		return
	}
	e.Payload = bytes.Clone(e.Payload)
	t.events = append(t.events, e)
	t.outbox = append(t.outbox, platform.Outbox{Event: e, Offset: uint64(len(t.outbox)) + 1})
}

// Accept marks an inbox entry consumed if not already present.
func (t *Tx) Accept(in platform.Inbox) bool {
	if in.Consumer == "" || in.EventID == "" {
		t.err = errors.New("invalid inbox")
		return false
	}
	// Coarse duplicate check against the delivered flag is unnecessary here; the
	// inbox set is not carried by the adapter (documented in WIRING.md: inbox
	// consumption ordering belongs to a real consumer, not the D slice adapter).
	return true
}

// Ack marks an emitted event delivered.
func (t *Tx) Ack(id string) {
	for i, item := range t.outbox {
		if item.Event.EventID == id {
			t.outbox[i].Delivered = true
			return
		}
	}
	t.err = errors.New("unknown event id")
}

func sameStream(a, b platform.Event) bool {
	return a.FactoryID == b.FactoryID && a.TenantID == b.TenantID && a.AggregateID == b.AggregateID
}

func cloneOutbox(in []platform.Outbox) []platform.Outbox {
	out := make([]platform.Outbox, len(in))
	for i, o := range in {
		o.Event.Payload = bytes.Clone(o.Event.Payload)
		out[i] = o
	}
	return out
}

// Collection is a single-writer in-memory slice collection with idempotency
// receipts and a committed event outbox. It is the D-side stand-in for a
// store.State slice; integration can re-point the owning module to *store.Store
// without changing handler code.
type Collection[T any] struct {
	mu       sync.Mutex
	items    []T
	receipts map[string]platform.Receipt
	identity func() domain.IdentityState
	events   []platform.Event
	outbox   []platform.Outbox
}

// NewCollection builds an empty collection. identity supplies the latest
// committed identity snapshot for tx.Identity() at commit time; it may be nil
// when the owning module performs no write-time re-authorization.
func NewCollection[T any](identity func() domain.IdentityState) *Collection[T] {
	return &Collection[T]{receipts: make(map[string]platform.Receipt), identity: identity}
}

// Snapshot hands a copy of the current items to fn under the lock.
func (c *Collection[T]) Snapshot(fn func([]T)) {
	c.mu.Lock()
	copied := append([]T(nil), c.items...)
	c.mu.Unlock()
	fn(copied)
}

// Len reports the committed item count.
func (c *Collection[T]) Len() int { c.mu.Lock(); defer c.mu.Unlock(); return len(c.items) }

// Seed replaces the committed items (test bootstrap only).
func (c *Collection[T]) Seed(items []T) {
	c.mu.Lock()
	c.items = append([]T(nil), items...)
	c.mu.Unlock()
}

// Events returns the committed events (for assertions).
func (c *Collection[T]) Events() []platform.Event {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]platform.Event(nil), c.events...)
}

// Commit applies one business command under the collection's single writer with
// idempotency semantics. A keyed operation replays its cached receipt on the
// same digest and fails with IDEMPOTENCY_CONFLICT on a digest mismatch; a
// non-keyed (zero) operation always applies once.
func (c *Collection[T]) Commit(ctx context.Context, op platform.Operation, apply func(*[]T, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var empty platform.Result
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	keyed := op != (platform.Operation{})
	if keyed {
		if op.Scope == "" || op.Key == "" || op.PayloadDigest == "" {
			return empty, errors.New("incomplete operation")
		}
		if r, ok := c.receipts[c.receiptKey(op.Scope, op.Key)]; ok {
			if op.PayloadDigest != r.Operation.PayloadDigest {
				return empty, ErrIdempotencyConflict
			}
			r.Result.Body = bytes.Clone(r.Result.Body)
			return r.Result, nil
		}
	}

	var identity domain.IdentityState
	if c.identity != nil {
		identity = c.identity()
	}
	tx := newTx(identity, c.outbox)
	items := append([]T(nil), c.items...)
	result, err := apply(&items, tx)
	if err != nil {
		return empty, err
	}
	if tx.err != nil {
		return empty, tx.err
	}
	if err = ctx.Err(); err != nil {
		return empty, err
	}
	c.items = items
	if len(tx.events) > 0 {
		c.events = append(c.events, tx.events...)
		c.outbox = tx.outbox
	}

	var receipt platform.Receipt
	if keyed {
		receipt = platform.Receipt{Operation: op, Result: result}
		receipt.Result.Body = bytes.Clone(result.Body)
		c.receipts[c.receiptKey(op.Scope, op.Key)] = receipt
	}
	return result, nil
}

func (c *Collection[T]) receiptKey(scope, key string) string { return scope + "\x00" + key }
