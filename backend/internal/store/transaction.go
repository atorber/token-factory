package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

var (
	ErrIdempotencyConflict = platform.ErrIdempotencyConflict
	ErrRevisionGap         = errors.New("event revision gap: fetch earlier revisions")
	ErrSensitive           = errors.New("sensitive transaction data rejected")
)

type transaction struct {
	st     *State
	image  platform.Snapshot
	events []platform.Event
	err    error
}

func (t *transaction) Identity() *domain.IdentityState { return &t.st.Identity }

func sameStream(a, b platform.Event) bool {
	return a.FactoryID == b.FactoryID && a.TenantID == b.TenantID && a.AggregateID == b.AggregateID
}

func (t *transaction) Emit(e platform.Event) {
	if t.err != nil {
		return
	}
	_, err := time.Parse(time.RFC3339Nano, e.OccurredAt)
	if err != nil || e.EventID == "" || e.FactoryID == "" || e.AggregateID == "" || e.Revision == 0 || e.SchemaVersion != platform.SchemaVersion || e.TraceID == "" || e.Type == "" || !json.Valid(e.Payload) {
		t.err = errors.New("invalid event envelope")
		return
	}
	var last uint64
	for _, item := range t.image.Outbox {
		if item.Event.EventID == e.EventID {
			t.err = errors.New("duplicate event id")
			return
		}
		if sameStream(item.Event, e) {
			last = item.Event.Revision
		}
	}
	if e.Revision != last+1 {
		t.err = ErrRevisionGap
		return
	}
	if err := guard(e); err != nil {
		t.err = err
		return
	}
	e.Payload = bytes.Clone(e.Payload)
	t.events = append(t.events, e)
	t.image.Outbox = append(t.image.Outbox, platform.Outbox{Event: e, Offset: uint64(len(t.image.Outbox)) + 1})
}

// Accept orders local events using the retained outbox. Remote envelopes must
// be ordered by the caller because Inbox carries only consumer and event ID.
func (t *transaction) Accept(in platform.Inbox) bool {
	if in.Consumer == "" || in.EventID == "" {
		t.err = errors.New("invalid inbox")
		return false
	}
	if slices.Contains(t.image.Inbox, in) {
		return false
	}
	var target *platform.Event
	for i := len(t.image.Outbox) - 1; i >= 0; i-- {
		e := t.image.Outbox[i].Event
		if e.EventID == in.EventID {
			target = &e
			continue
		}
		if target != nil && sameStream(e, *target) {
			if !slices.Contains(t.image.Inbox, platform.Inbox{Consumer: in.Consumer, EventID: e.EventID}) {
				t.err = ErrRevisionGap
				return false
			}
			break
		}
	}
	t.image.Inbox = append(t.image.Inbox, in)
	return true
}

func (t *transaction) Ack(id string) {
	for i, item := range t.image.Outbox {
		if item.Event.EventID == id {
			t.image.Outbox[i].Delivered = true
			return
		}
	}
	t.err = errors.New("unknown event id")
}

func (s *Store) Pending(limit int) ([]platform.Outbox, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := []platform.Outbox{}
	for _, item := range s.image.Outbox {
		if !item.Delivered {
			item.Event.Payload = bytes.Clone(item.Event.Payload)
			result = append(result, item)
			if limit > 0 && len(result) == limit {
				break
			}
		}
	}
	return result, nil
}

func (s *Store) Commit(ctx context.Context, op platform.Operation, fn func(platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return s.CommitState(ctx, op, func(_ *State, tx platform.Tx) (platform.Result, error) { return fn(tx) })
}

// CommitM1 runs an M1 business command against the M1 slice of the next state,
// sharing the single-writer, idempotency and event semantics of CommitState.
// The callback receives the transaction-local M1State (mutable copy) plus the
// platform.Tx for identity re-check and event emission.
func (s *Store) CommitM1(ctx context.Context, op platform.Operation, fn func(*domain.M1State, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return s.CommitState(ctx, op, func(st *State, tx platform.Tx) (platform.Result, error) {
		return fn(&st.M1, tx)
	})
}

// CommitM2 runs an M2 business command against the M2 slice of the next state,
// sharing the single-writer, idempotency and event semantics of CommitState.
// The callback receives the transaction-local M2State (mutable copy) plus the
// platform.Tx for identity re-check and event emission.
func (s *Store) CommitM2(ctx context.Context, op platform.Operation, fn func(*domain.M2State, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return s.CommitState(ctx, op, func(st *State, tx platform.Tx) (platform.Result, error) {
		return fn(&st.M2, tx)
	})
}

// CommitM3 runs an M3 business command against the M3 slice of the next state,
// sharing the single-writer, idempotency and event semantics of CommitState.
// The callback receives the transaction-local M3State (mutable copy) plus the
// platform.Tx for identity re-check and event emission.
func (s *Store) CommitM3(ctx context.Context, op platform.Operation, fn func(*domain.M3State, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return s.CommitState(ctx, op, func(st *State, tx platform.Tx) (platform.Result, error) {
		return fn(&st.M3, tx)
	})
}

// CommitM3Group applies several M3 commands under the single writer in ONE
// journal append (group commit / delta record): each command keeps its own
// idempotent receipt keyed by (scope,key), a replayed key returns its cached
// result without re-running Apply, and a payload-digest mismatch on a keyed
// command fails the whole group with ErrIdempotencyConflict. Events/outbox/
// inbox from all commands land in the same commit; if any Apply or the durable
// write fails, no command is reported success (the group returns an error).
// This is the store side of platform.M3Commiter group commit (M3-CONTRACTS §7.8).
func (s *Store) CommitM3Group(ctx context.Context, cmds []platform.M3Command) ([]platform.Result, error) {
	s.writer.Lock()
	defer s.writer.Unlock()
	results := make([]platform.Result, len(cmds))
	if len(cmds) == 0 {
		return results, nil
	}
	if s.stopped != nil {
		return results, s.stopped
	}
	if err := ctx.Err(); err != nil {
		return results, err
	}

	type pendingCmd struct {
		idx int
		cmd platform.M3Command
		key string
	}
	var pending []pendingCmd
	seen := map[string]platform.Operation{}
	for i, cmd := range cmds {
		op := cmd.Operation
		keyed := op != (platform.Operation{})
		if keyed {
			// Client headers must never smuggle a bearer credential into receipt metadata.
			if err := guard([]string{op.Scope, op.Key, op.PayloadDigest}); err != nil {
				return nil, err
			}
			if op.Scope == "" || op.Key == "" || op.PayloadDigest == "" {
				return nil, errors.New("incomplete operation")
			}
			k := receiptKey(op.Scope, op.Key)
			if prev, dup := seen[k]; dup {
				if prev.PayloadDigest != op.PayloadDigest {
					return nil, ErrIdempotencyConflict
				}
			}
			seen[k] = op
			if r, ok := s.receiptIndex[k]; ok {
				if op.PayloadDigest != r.Operation.PayloadDigest {
					return nil, ErrIdempotencyConflict
				}
				r.Result.Body = bytes.Clone(r.Result.Body)
				results[i] = r.Result
				continue
			}
		}
		pending = append(pending, pendingCmd{idx: i, cmd: cmd, key: receiptKey(op.Scope, op.Key)})
	}
	if len(pending) == 0 {
		return results, nil
	}

	tx := &transaction{st: s.current(), image: s.image}
	tx.image.Inbox = slices.Clone(tx.image.Inbox)
	tx.image.Outbox = slices.Clone(tx.image.Outbox)
	tx.image.Receipts = slices.Clone(tx.image.Receipts)

	type addedReceipt struct {
		key     string
		receipt platform.Receipt
	}
	var added []addedReceipt
	for _, pc := range pending {
		res, err := pc.cmd.Apply(&tx.st.M3, tx)
		if err != nil {
			return results, err
		}
		if tx.err != nil {
			return results, tx.err
		}
		if err := ctx.Err(); err != nil {
			return results, err
		}
		results[pc.idx] = res
		if pc.cmd.Operation != (platform.Operation{}) {
			receipt := platform.Receipt{Operation: pc.cmd.Operation, Result: res}
			if err := guard(receipt.Result); err != nil {
				return results, err
			}
			receipt.Result.Body = bytes.Clone(res.Body)
			tx.image.Receipts = append(tx.image.Receipts, receipt)
			added = append(added, addedReceipt{key: pc.key, receipt: receipt})
		}
	}

	next := tx.image
	next.Outbox = slices.Clone(next.Outbox)
	if err := s.publish(tx.st, next, tx.events); err != nil {
		return results, err
	}
	for _, a := range added {
		s.receiptIndex[a.key] = a.receipt
	}
	return results, nil
}

// CommitM4 runs an M4 business command against the M4 slice of the next state,
// sharing the single-writer, idempotency and event semantics of CommitState.
// The callback receives the transaction-local M4State (mutable copy) plus the
// platform.Tx for identity re-check and event emission.
func (s *Store) CommitM4(ctx context.Context, op platform.Operation, fn func(*domain.M4State, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return s.CommitState(ctx, op, func(st *State, tx platform.Tx) (platform.Result, error) {
		return fn(&st.M4, tx)
	})
}

// CommitState lets legacy handlers change business state and emit events
// in the same commit (e.g. KeyRevoked). The callback must not reenter Store.
func (s *Store) CommitState(ctx context.Context, op platform.Operation, fn func(*State, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	s.writer.Lock()
	defer s.writer.Unlock()
	var empty platform.Result
	if s.stopped != nil {
		return empty, s.stopped
	}
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	keyed := op != (platform.Operation{})
	if keyed {
		// Client headers must never smuggle a bearer credential into receipt metadata.
		if err := guard([]string{op.Scope, op.Key, op.PayloadDigest}); err != nil {
			return empty, err
		}
		if op.Scope == "" || op.Key == "" || op.PayloadDigest == "" {
			return empty, errors.New("incomplete operation")
		}
		if r, ok := s.receiptIndex[receiptKey(op.Scope, op.Key)]; ok {
			if op.PayloadDigest != r.Operation.PayloadDigest {
				return empty, ErrIdempotencyConflict
			}
			r.Result.Body = bytes.Clone(r.Result.Body)
			return r.Result, nil
		}
	}
	tx := &transaction{st: s.current(), image: s.image}
	tx.image.Inbox = slices.Clone(tx.image.Inbox)
	tx.image.Outbox = slices.Clone(tx.image.Outbox)
	tx.image.Receipts = slices.Clone(tx.image.Receipts)
	result, err := fn(tx.st, tx)
	if err != nil {
		return empty, err
	}
	if tx.err != nil {
		return empty, tx.err
	}
	if err = ctx.Err(); err != nil {
		return empty, err
	}
	var receipt platform.Receipt
	if keyed {
		receipt = platform.Receipt{Operation: op, Result: result}
		if err = guard(receipt.Result); err != nil {
			return empty, err
		}
		receipt.Result.Body = bytes.Clone(result.Body)
		tx.image.Receipts = append(tx.image.Receipts, receipt)
	}
	next := tx.image
	next.Outbox = slices.Clone(next.Outbox)
	if err = s.publish(tx.st, next, tx.events); err != nil {
		return empty, err
	}
	if keyed {
		s.receiptIndex[receiptKey(op.Scope, op.Key)] = receipt
	}
	return result, nil
}

// Reject instead of changing a persisted response and breaking replay.
// Inspect decoded strings, including JSON unicode escapes and duplicate keys.
var normalizeField = strings.NewReplacer("_", "", "-", "")
var secretPattern = regexp.MustCompile(`(?i)(\bsk-[a-z0-9_-]{10,}|\bbearer\s+\S+|\bAKIA[A-Z0-9]{16})`)

func guard(value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	for dec.InputOffset() < int64(len(data)) {
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		if str, ok := tok.(string); ok {
			if secretPattern.MatchString(str) {
				return ErrSensitive
			}
			if rest := bytes.TrimSpace(data[dec.InputOffset():]); len(rest) > 0 && rest[0] == ':' {
				switch strings.ToLower(normalizeField.Replace(str)) {
				case "rawprompt", "prompttext", "outputtext", "rawoutput", "privatekey", "clientsecret", "auth", "authheader", "xapikey", "plaintextkey", "key", "apikey", "rawkey", "plainkey", "keyhash", "passwordhash", "password", "credential", "credentials", "accesstoken", "refreshtoken", "token", "secret", "secretkey", "accesskey", "authorization", "prompt", "prompts", "sampleprompts", "messages", "content", "input", "output", "completion", "responsebody":
					return ErrSensitive
				}
			}
		}
	}
	return nil
}

// EmitKeyRevoked assigns the next revision from the retained history under
// the same writer lock, including rotations and repeated disable cycles.
func EmitKeyRevoked(tx platform.Tx, e platform.Event) {
	t := tx.(*transaction)
	e.Type = "KeyRevoked"
	e.Revision = 1
	for _, item := range t.image.Outbox {
		if sameStream(item.Event, e) {
			e.Revision = item.Event.Revision + 1
		}
	}
	t.Emit(e)
}
