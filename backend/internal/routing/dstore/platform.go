package dstore

// Store-backed adapter: lifts the D collections (service bindings / supply
// eligibility / line placements) from the in-memory Collection[T] adapter onto
// the production single-writer *store.Store via Store.ReadD / Store.CommitD.
// The handler code in routing / quality / production is unchanged — it depends
// only on CollectionStore[T] (Commit + Snapshot), which both Collection[T] (the
// in-memory fixture path) and StoreCollection[T] (the durable production path)
// satisfy.

import (
	"context"
	"encoding/json"
	"errors"

	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// CollectionStore is the single-writer surface one D module needs for exactly
// one collection. Both the in-memory Collection[T] and the durable
// StoreCollection[T] satisfy it, so WithBindingsStore / WithEligibilityStore /
// WithPlacementsStore accept either without touching handler code.
type CollectionStore[T any] interface {
	Commit(context.Context, platform.Operation, func(*[]T, platform.Tx) (platform.Result, error)) (platform.Result, error)
	Snapshot(func([]T))
}

// DStore is the platform-store surface the D collections persist into.
// *store.Store satisfies it via ReadD / CommitD. nil keeps the in-memory path.
type DStore interface {
	ReadD(func(store.DState))
	CommitD(context.Context, platform.Operation, func(*store.DState, platform.Tx) (platform.Result, error)) (platform.Result, error)
}

// Slot selects one D collection inside store.DState for read/write. The get/set
// functions stay opaque here so this package never imports quality/production
// (which import this package — importing them back would form a cycle).
type Slot struct {
	get func(store.DState) json.RawMessage
	set func(*store.DState, json.RawMessage)
}

// The D collection slots. Exported so routing/quality/production (and the
// integration wiring) can bind their collection to the right durable slice.
var (
	ServiceBindingsSlot = Slot{
		get: func(ds store.DState) json.RawMessage { return ds.ServiceBindings },
		set: func(ds *store.DState, raw json.RawMessage) { ds.ServiceBindings = raw },
	}
	SupplyEligibilitiesSlot = Slot{
		get: func(ds store.DState) json.RawMessage { return ds.SupplyEligibilities },
		set: func(ds *store.DState, raw json.RawMessage) { ds.SupplyEligibilities = raw },
	}
	LinePlacementsSlot = Slot{
		get: func(ds store.DState) json.RawMessage { return ds.LinePlacements },
		set: func(ds *store.DState, raw json.RawMessage) { ds.LinePlacements = raw },
	}
	AttemptsSlot = Slot{
		get: func(ds store.DState) json.RawMessage { return ds.AttemptAttributions },
		set: func(ds *store.DState, raw json.RawMessage) { ds.AttemptAttributions = raw },
	}
)

// StoreCollection is the durable single-writer collection backed by *store.Store.
// It decodes/encodes one D slice into the store's opaque blob slot per commit.
type StoreCollection[T any] struct {
	db   DStore
	slot Slot
}

// NewStoreCollection binds a D collection to its durable store slot.
func NewStoreCollection[T any](db DStore, slot Slot) *StoreCollection[T] {
	return &StoreCollection[T]{db: db, slot: slot}
}

// Snapshot decodes the committed slice and hands it to fn.
func (c *StoreCollection[T]) Snapshot(fn func([]T)) {
	if c.db == nil {
		fn(nil)
		return
	}
	c.db.ReadD(func(ds store.DState) {
		raw := c.slot.get(ds)
		var items []T
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &items); err != nil {
				fn(nil)
				return
			}
		}
		fn(items)
	})
}

// Commit decodes the slice, runs the business command under the store's single
// writer, and writes the decoded slice back as the durable blob. Idempotency
// receipts, event ordering and audit semantics all come from Store.CommitD.
func (c *StoreCollection[T]) Commit(ctx context.Context, op platform.Operation, apply func(*[]T, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	if c.db == nil {
		return platform.Result{}, errors.New("store unavailable")
	}
	return c.db.CommitD(ctx, op, func(ds *store.DState, tx platform.Tx) (platform.Result, error) {
		raw := c.slot.get(*ds)
		var items []T
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &items); err != nil {
				return platform.Result{}, err
			}
		}
		res, err := apply(&items, tx)
		if err != nil {
			return res, err
		}
		b, err := json.Marshal(items)
		if err != nil {
			return platform.Result{}, err
		}
		c.slot.set(ds, b)
		return res, nil
	})
}

// compile-time guard: the in-memory adapter already satisfies the shared
// interface, so modules can accept CollectionStore[T] and still use Collection[T]
// in fixtures.
var _ CollectionStore[json.RawMessage] = (*Collection[json.RawMessage])(nil)