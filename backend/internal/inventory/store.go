package inventory

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sync"
)

// Operation is the idempotency envelope (scope+key+payload digest) mirroring
// platform.Operation but owned here so the module stays self-contained.
type Operation struct {
	Scope         string
	Key           string
	PayloadDigest string // lowercase hex SHA-256 of the structured request
}

// Result is a command's HTTP-ish outcome (status + JSON body).
type Result struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

var ErrIdempotencyConflict = errors.New("IDEMPOTENCY_CONFLICT")
var ErrUnavailable = errors.New("store unavailable")
var ErrWriteFault = errors.New("injected write fault")

// FaultHook injects a failure at a store stage for no-orphans testing (V21-01).
// It mirrors platform.FaultHook semantics at the right boundary: the mutation is
// applied to a copy and only the committed image is swapped after the hook passes.
type FaultHook func(stage string) error

// Stage names (mirror the platform store: beforeAppend/beforeSync/beforeRename).
const (
	StageBeforeAppend = "beforeAppend"
	StageBeforeSync   = "beforeSync"
	StageBeforeRename = "beforeRename"
)

type receiptEntry struct {
	digest string
	result Result
}

// Store is a copy-on-write, mutex-protected in-memory aggregate store with the
// same idempotency/replay rules as the platform store: a keyed commit replays
// its cached result on the same digest and rejects a digest mismatch; a fault
// hook aborts a commit before the live image is swapped so no partial/orphan
// state can ever be observed.
type Store struct {
	mu       sync.RWMutex
	live     *State
	receipts map[string]receiptEntry // scope+NUL+key -> {digest, result}
	hook     FaultHook
	stopped  error
}

// NewStore returns an empty store.
func NewStore() *Store {
	return &Store{live: newState(), receipts: map[string]receiptEntry{}}
}

// NewStoreWith returns a store pre-seeded with state (fixtures).
func NewStoreWith(st *State) *Store {
	if st == nil {
		st = newState()
	}
	return &Store{live: st, receipts: map[string]receiptEntry{}}
}

// SetFaultHook installs the write-fault injection knob (used by V21-01).
func (s *Store) SetFaultHook(h FaultHook) { s.hook = h }

func (s *Store) receiptKey(op Operation) string { return op.Scope + "\x00" + op.Key }

// Snapshot returns a deep copy of the committed state for reads.
func (s *Store) Snapshot() *State {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneState(s.live)
}

// Read hands the caller a committed snapshot (read-mostly convenience).
func (s *Store) Read(fn func(*State)) { fn(s.Snapshot()) }

// Commit runs a business command against a cloned state under the single writer.
// If op is keyed (all three fields set), replay semantics apply; otherwise it is
// an un-keyed mutation.
func (s *Store) Commit(ctx context.Context, op Operation, fn func(*State) (Result, error)) (Result, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var empty Result
	if s.stopped != nil {
		return empty, errors.Join(ErrUnavailable, s.stopped)
	}
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	keyed := op.Scope != "" && op.Key != "" && op.PayloadDigest != ""
	if keyed {
		if prev, ok := s.receipts[s.receiptKey(op)]; ok {
			if op.PayloadDigest != prev.digest {
				return empty, ErrIdempotencyConflict
			}
			return prev.result, nil
		}
	}
	next := cloneState(s.live)
	res, err := fn(next)
	if err != nil {
		return empty, err
	}
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	// Fault-hook window: a "disk failure" at append/sync/rename must NOT swap the
	// live image (no orphans, no leak of the partially-built next state).
	if s.hook != nil {
		for _, stage := range []string{StageBeforeAppend, StageBeforeSync, StageBeforeRename} {
			if err := s.hook(stage); err != nil {
				return empty, errors.Join(ErrWriteFault, err)
			}
		}
	}
	s.live = next
	if keyed {
		s.receipts[s.receiptKey(op)] = receiptEntry{digest: op.PayloadDigest, result: res}
	}
	return res, nil
}

// Close marks the store stopped.
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped != nil {
		return s.stopped
	}
	s.stopped = errors.New("closed")
	return nil
}

func cloneState(st *State) *State {
	if st == nil {
		return newState()
	}
	raw, _ := json.Marshal(st)
	out := newState()
	_ = json.Unmarshal(raw, out)
	return out
}

// HashDigest computes the lowercase hex SHA-256 of raw (the structured request
// bytes), matching platform.Operation's PayloadDigest convention.
func HashDigest(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
