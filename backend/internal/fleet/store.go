package fleet

import (
	"encoding/json"
	"fmt"
	"sync"
)

// TaskEvent is an immutable, aggregate-ordered, sanitized event recorded by
// fleet for audit and cross-module observability (05-architecture §5).
type TaskEvent struct {
	EventID       string         `json:"eventId"`
	Type          string         `json:"type"`
	SchemaVersion int            `json:"schemaVersion"`
	FactoryID     string         `json:"factoryId"`
	AggregateID   string         `json:"aggregateId"`
	Revision      uint64         `json:"revision"`
	OccurredAt    string         `json:"occurredAt"`
	ActorID       string         `json:"actorId,omitempty"`
	Reason        string         `json:"reason,omitempty"`
	Payload       map[string]any `json:"payload,omitempty"`
}

// IdempRecord stores an HTTP write command's idempotency result inside the
// opaque fleet blob (same key + digest replays; same key + diff digest → 409).
type IdempRecord struct {
	Scope     string          `json:"scope"`
	Digest    string          `json:"digest"`
	Status    int             `json:"status"`
	Body      json.RawMessage `json:"body"`
	CreatedAt string          `json:"createdAt"`
}

// state is the single mutable image of fleet-owned aggregates. It is guarded by
// Store; nothing outside the Store ever sees a pointer into it.
type state struct {
	Bindings    map[string]*Binding       `json:"bindings"`
	Bootstraps  map[string]BootstrapState `json:"bootstraps"`
	Operations  []*Operation              `json:"operations"`
	Children    map[string]*ChildTask     `json:"children"`
	ChildOrder  map[string][]string       `json:"childOrder"`
	Events      []TaskEvent               `json:"events,omitempty"`
	Idempotency map[string]IdempRecord    `json:"idempotency,omitempty"`
	Seq         int64                     `json:"seq"`
}

func newState() *state {
	return &state{
		Bindings:    map[string]*Binding{},
		Bootstraps:  map[string]BootstrapState{},
		Operations:  []*Operation{},
		Children:    map[string]*ChildTask{},
		ChildOrder:  map[string][]string{},
		Events:      []TaskEvent{},
		Idempotency: map[string]IdempRecord{},
	}
}

// Store is fleet's single-writer in-memory persistence. It deliberately does NOT
// touch store.State or data/: fleet owns its aggregates end-to-end (A-CONTRACTS
// §4). Snapshot/Restore provide the isolated temp-storage image used to simulate
// a process restart in crash-recovery tests (V21-08/V21-24). An optional
// Persister (integration-owned, see persist.go) lifts the committed image onto
// the production single-writer after each successful Update; the nil path keeps
// the self-contained in-memory fixture behaviour byte-for-byte unchanged.
type Store struct {
	mu      sync.RWMutex
	st      *state
	persist Persister
}

func NewStore() *Store { return &Store{st: newState()} }

// NewPersistentStore builds a Store backed by a durable Persister. Assembly
// loads the committed image at open time; Load errors fail fast so callers never
// start empty silently.
func NewPersistentStore(p Persister) (*Store, error) {
	s := &Store{st: newState(), persist: p}
	if p == nil {
		return s, nil
	}
	raw, err := p.Load()
	if err != nil {
		return nil, err
	}
	if len(raw) > 0 {
		if err := s.Restore(raw); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// View runs fn against a shared read image. fn must not retain the pointer.
func (s *Store) View(fn func(*state)) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	fn(s.st)
}

// Update runs fn as one atomic writer transaction. Returning an error aborts and
// discards the mutation (the in-memory image is left as-is). With a Persister,
// a successful mutation is then serialized and durably written through the
// single writer; a durable-write failure propagates as the returned error and
// the in-memory image may run ahead of the durable image (recovered in full on
// the next restart from the last durable commit).
func (s *Store) Update(fn func(*state) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := fn(s.st); err != nil {
		return err
	}
	if s.persist != nil {
		b, err := json.Marshal(s.st)
		if err != nil {
			return err
		}
		if err := s.persist.Save(b); err != nil {
			return err
		}
	}
	return nil
}

// Snapshot serializes the committed image (simulates a checkpoint).
func (s *Store) Snapshot() ([]byte, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return json.Marshal(s.st)
}

// Restore replaces the image with a snapshot (simulates recovery from a WAL
// checkpoint). It is used against a freshly-constructed Store in crash tests.
func (s *Store) Restore(b []byte) error {
	nst := newState()
	if err := json.Unmarshal(b, nst); err != nil {
		return fmt.Errorf("fleet: restore: %w", err)
	}
	if nst.Bindings == nil {
		nst.Bindings = map[string]*Binding{}
	}
	if nst.Bootstraps == nil {
		nst.Bootstraps = map[string]BootstrapState{}
	}
	if nst.Operations == nil {
		nst.Operations = []*Operation{}
	}
	if nst.Children == nil {
		nst.Children = map[string]*ChildTask{}
	}
	if nst.ChildOrder == nil {
		nst.ChildOrder = map[string][]string{}
	}
	if nst.Events == nil {
		nst.Events = []TaskEvent{}
	}
	if nst.Idempotency == nil {
		nst.Idempotency = map[string]IdempRecord{}
	}
	s.mu.Lock()
	s.st = nst
	s.mu.Unlock()
	return nil
}

// nextID allocates a process-unique id (random suffix, monotonic enough for keys).
func (s *Store) nextID(prefix string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.st.Seq++
	return fmt.Sprintf("%s-%d", prefix, s.st.Seq)
}

// idAlloc is a prefix id helper usable inside an Update transaction (non-locking,
// caller already holds the write lock).
func idAlloc(st *state, prefix string) string {
	st.Seq++
	return fmt.Sprintf("%s-%d", prefix, st.Seq)
}

// appendEvent appends a sanitized, aggregate-ordered event inside an Update tx.
func appendEvent(st *state, factoryID, eventType, aggregateID string, revision uint64, actorID, reason, occurredAt string, payload map[string]any) {
	st.Events = append(st.Events, TaskEvent{
		EventID:       idAlloc(st, "evt"),
		Type:          eventType,
		SchemaVersion: 2,
		FactoryID:     factoryID,
		AggregateID:   aggregateID,
		Revision:      revision,
		OccurredAt:    occurredAt,
		ActorID:       actorID,
		Reason:        reason,
		Payload:       payload,
	})
}
