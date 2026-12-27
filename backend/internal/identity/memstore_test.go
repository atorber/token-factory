package identity

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// memStore is an in-memory platform.Transactions used only by tests. It mirrors
// the single-writer semantics Track B's store provides: replay by (scope,key)
// + digest, conflict on digest mismatch, and deep-copied state handed to the
// commit callback.
type memStore struct {
	mu       sync.Mutex
	state    domain.IdentityState
	receipts map[string]platform.Receipt
	outbox   []platform.Outbox
	seq      uint64
}

func newMemStore() *memStore {
	return &memStore{receipts: make(map[string]platform.Receipt)}
}

func deepCopyState(st domain.IdentityState) domain.IdentityState {
	b, _ := json.Marshal(st)
	var out domain.IdentityState
	_ = json.Unmarshal(b, &out)
	return out
}

func (m *memStore) ReadIdentity(fn func(domain.IdentityState)) {
	m.mu.Lock()
	cp := deepCopyState(m.state)
	m.mu.Unlock()
	fn(cp)
}

func (m *memStore) Commit(_ context.Context, op platform.Operation, fn func(platform.Tx) (platform.Result, error)) (platform.Result, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rid := op.Scope + "\x00" + op.Key
	if r, ok := m.receipts[rid]; ok {
		if r.Operation.PayloadDigest == op.PayloadDigest {
			return r.Result, nil
		}
		return platform.Result{}, ErrIdempotencyConflict
	}
	tx := &memTx{st: deepCopyState(m.state)}
	res, err := fn(tx)
	if err != nil {
		return platform.Result{}, err
	}
	m.state = tx.st
	for _, e := range tx.events {
		m.seq++
		m.outbox = append(m.outbox, platform.Outbox{Event: e, Offset: m.seq})
	}
	m.receipts[rid] = platform.Receipt{Operation: op, Result: res}
	return res, nil
}

func (m *memStore) Pending(limit int) ([]platform.Outbox, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if limit <= 0 || limit > len(m.outbox) {
		limit = len(m.outbox)
	}
	out := append([]platform.Outbox(nil), m.outbox[:limit]...)
	return out, nil
}

func (m *memStore) Checkpoint() error { return nil }

type memTx struct {
	st     domain.IdentityState
	events []platform.Event
}

func (t *memTx) Identity() *domain.IdentityState { return &t.st }
func (t *memTx) Emit(e platform.Event)           { t.events = append(t.events, e) }
func (t *memTx) Accept(platform.Inbox) bool      { return false }
func (t *memTx) Ack(string)                      {}

// ---- helpers ----

func newTestService(t *testing.T, production bool, opts ...Option) (*Service, *memStore, *auth.Manager) {
	t.Helper()
	db := newMemStore()
	mgr := auth.NewManager("test-secret")
	svc := New(db, mgr, production, opts...)
	return svc, db, mgr
}

func signToken(t *testing.T, mgr *auth.Manager, userID, username string, role domain.Role, tenant string) string {
	t.Helper()
	u := &domain.User{ID: userID, Username: username, Role: role, TenantID: tenant}
	tok, _, err := mgr.Sign(u, time.Hour)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return tok
}