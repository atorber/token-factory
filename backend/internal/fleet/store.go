package fleet

import (
	"encoding/json"
	"fmt"
	"sync"
)

// state is the single mutable image of fleet-owned aggregates. It is guarded by
// Store; nothing outside the Store ever sees a pointer into it.
type state struct {
	Bindings   map[string]*Binding       `json:"bindings"`
	Bootstraps map[string]BootstrapState `json:"bootstraps"`
	Operations []*Operation              `json:"operations"`
	Children   map[string]*ChildTask     `json:"children"`
	ChildOrder map[string][]string       `json:"childOrder"`
	Seq        int64                     `json:"seq"`
}

func newState() *state {
	return &state{
		Bindings:   map[string]*Binding{},
		Bootstraps: map[string]BootstrapState{},
		Operations: []*Operation{},
		Children:   map[string]*ChildTask{},
		ChildOrder: map[string][]string{},
	}
}

// Store is fleet's single-writer in-memory persistence. It deliberately does NOT
// touch store.State or data/: fleet owns its aggregates end-to-end (A-CONTRACTS
// §4). Snapshot/Restore provide the isolated temp-storage image used to simulate
// a process restart in crash-recovery tests (V21-08/V21-24).
type Store struct {
	mu sync.RWMutex
	st *state
}

func NewStore() *Store { return &Store{st: newState()} }

// View runs fn against a shared read image. fn must not retain the pointer.
func (s *Store) View(fn func(*state)) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	fn(s.st)
}

// Update runs fn as one atomic writer transaction. Returning an error aborts.
func (s *Store) Update(fn func(*state) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return fn(s.st)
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
