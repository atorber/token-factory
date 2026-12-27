//go:build m1

package m1

// Frozen-surface contract tests: store.CommitM1/ReadM1 idempotency + replay +
// conflict, single-writer event/audit same-commit, M1State [] marshaling, and
// persistence across checkpoint/reopen. All real assertions against the shared
// contracts frozen in main (no M1 track packages required).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// newM1Store opens an isolated persistent store in a fresh temp dir, mirroring
// the store data layout used by the real server (state.json + m0/ journal).
func newM1Store(t *testing.T) (*store.Store, string) {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("store open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st, filepath.Join(dir, "m0")
}

// keyFor returns a distinct idempotency key derived from the current test name
// and index, isolating idempotency scopes within a shared store.
func keyFor(t *testing.T, i int) string {
	return fmt.Sprintf("qa-m1-%d", i) // stable within one test; each test uses a fresh store
}

func m1Meta(id string, revision uint64) domain.Metadata {
	now := "2026-12-28T00:00:00Z"
	return domain.Metadata{
		ID:        id,
		FactoryID: domain.DefaultFactoryID,
		Revision:  revision,
		CreatedAt: now,
		UpdatedAt: now,
		ActorID:   "qa",
	}
}

// m1Event builds a valid single-stream event envelope (revision 1 on its stream).
func m1Event(eventID, typ, aggregateID string, payload any) platform.Event {
	raw, _ := json.Marshal(payload)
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
		Payload:       raw,
	}
}

// TestM1CommitReplayAndConflict verifies the idempotency contract carried over
// from M0 for the M1 write path: same (scope,key) + same digest replays the
// original result WITHOUT re-running the command, while a changed digest returns
// ErrIdempotencyConflict and neither mutates state.
func TestM1CommitReplayAndConflict(t *testing.T) {
	st, _ := newM1Store(t)
	ctx := context.Background()
	op := platform.Operation{Scope: "qa/m1/replay", Key: "offer-1", PayloadDigest: "digest-a"}
	runs := 0

	res1, err := st.CommitM1(ctx, op, func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
		runs++
		m.Offers = append(m.Offers, domain.Offer{
			Provider: "mock", ExternalID: "ext-1", Machine: "A100", Cards: 8,
			Region: "cn-north", Rate: "1.20", BillFrom: "2026-12-28T00:00:00Z", BillTo: "2027-01-28T00:00:00Z",
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"id":"offer-1"}`)}, nil
	})
	if err != nil {
		t.Fatalf("first commit: %v", err)
	}
	if res1.Status != 201 || runs != 1 {
		t.Fatalf("first commit status=%d runs=%d, want 201/1", res1.Status, runs)
	}

	// Replay: same key + same digest -> original result, callback NOT re-run.
	res2, err := st.CommitM1(ctx, op, func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
		runs++
		return platform.Result{Status: 500, Body: json.RawMessage(`{}`)}, nil
	})
	if err != nil {
		t.Fatalf("replay commit: %v", err)
	}
	if res2.Status != 201 || runs != 1 {
		t.Fatalf("replay status=%d runs=%d, want 201/1 (no re-run)", res2.Status, runs)
	}
	var offers int
	st.ReadM1(func(m domain.M1State) { offers = len(m.Offers) })
	if offers != 1 {
		t.Fatalf("replay must not re-apply: offers=%d, want 1", offers)
	}

	// Conflict: same key, different digest -> ErrIdempotencyConflict, no state change.
	conflict := op
	conflict.PayloadDigest = "digest-b"
	if _, err := st.CommitM1(ctx, conflict, func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
		runs++
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); !errors.Is(err, store.ErrIdempotencyConflict) {
		t.Fatalf("conflict err=%v, want ErrIdempotencyConflict", err)
	}
	if runs != 1 {
		t.Fatalf("conflict must not run callback: runs=%d", runs)
	}
	st.ReadM1(func(m domain.M1State) { offers = len(m.Offers) })
	if offers != 1 {
		t.Fatalf("conflict must not mutate state: offers=%d, want 1", offers)
	}
}

// TestM1CommitM1PersistsAcrossReopen verifies ReadM1/CommitM1 round-trip through
// checkpoint + reopen, i.e. M1 collections are part of the durable state image.
func TestM1CommitM1PersistsAcrossReopen(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}

	op := platform.Operation{Scope: "qa/m1/persist", Key: "offer-p", PayloadDigest: "d-p"}
	if _, err := st.CommitM1(context.Background(), op, func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
		m.Offers = append(m.Offers, domain.Offer{Provider: "mock", ExternalID: "ext-p", Machine: "H100", Cards: 16, Region: "cn-east", Rate: "2.40"})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"id":"offer-p"}`)}, nil
	}); err != nil {
		t.Fatalf("commit: %v", err)
	}
	if err := st.Checkpoint(); err != nil {
		t.Fatalf("checkpoint: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	reopened, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer reopened.Close()
	var got domain.M1State
	reopened.ReadM1(func(m domain.M1State) { got = m })
	if len(got.Offers) != 1 || got.Offers[0].ExternalID != "ext-p" || got.Offers[0].Cards != 16 {
		t.Fatalf("reopened M1 offers = %+v, want 1 offer ext-p/16", got.Offers)
	}
}

// TestM1EventAndAuditSameCommit asserts that a single CommitM1 writes the
// business mutation, the emitted event and the identity audit entry into the SAME
// journaled commit record (single-writer, event+audit same-commit semantics).
func TestM1EventAndAuditSameCommit(t *testing.T) {
	st, m0dir := newM1Store(t)
	ctx := context.Background()

	evt := m1Event("evt-delivery-1", "DeliveryAccepted", "delivery-1",
		map[string]any{"demandId": "dm-1", "acceptedCards": 4, "remainingCards": 0})

	res, err := st.CommitM1(ctx,
		platform.Operation{Scope: "qa/m1/event-audit", Key: "accept-1", PayloadDigest: "d-accept"},
		func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
			tx.Emit(evt)
			tx.Identity().Audits = append(tx.Identity().Audits, domain.AuditEntry{
				Metadata: m1Meta("audit-1", 1),
				Action:   "demand.submit",
				TargetID: "delivery-1",
				Reason:   "QA 验收",
				TraceID:  "trace-ev1",
			})
			m.Deliveries = append(m.Deliveries, domain.Delivery{
				Metadata:      m1Meta("delivery-1", 1),
				DemandID:      "dm-1",
				ExternalID:    "batch-1",
				Machine:       "A100",
				TotalCards:    4,
				AcceptedCards: 4,
				Status:        "partiallyAccepted",
			})
			return platform.Result{Status: 201, Body: json.RawMessage(`{"id":"delivery-1"}`)}, nil
		})
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	if res.Status != 201 {
		t.Fatalf("status=%d, want 201", res.Status)
	}

	// Event is in the outbox (undelivered).
	out, err := st.Pending(10)
	if err != nil {
		t.Fatalf("pending: %v", err)
	}
	foundEvent := false
	for _, item := range out {
		if item.Event.EventID == "evt-delivery-1" {
			foundEvent = true
			if item.Event.Type != "DeliveryAccepted" {
				t.Errorf("event type=%s", item.Event.Type)
			}
		}
	}
	if !foundEvent {
		t.Fatalf("emitted event not found in outbox: %+v", out)
	}

	// Audit entry and business mutation are in the committed identity/M1 state.
	var sawAudit, sawDelivery bool
	st.Read(func(s *store.State) {
		for _, a := range s.Identity.Audits {
			if a.ID == "audit-1" && a.Action == "demand.submit" {
				sawAudit = true
			}
		}
		for _, d := range s.M1.Deliveries {
			if d.ID == "delivery-1" && d.AcceptedCards == 4 {
				sawDelivery = true
			}
		}
	})
	if !sawAudit || !sawDelivery {
		t.Fatalf("sawAudit=%v sawDelivery=%v, want both true", sawAudit, sawDelivery)
	}

	// The event, audit and mutation all landed in one journal record (same commit).
	assertSameCommitJournal(t, filepath.Join(m0dir, platform.JournalFile), "evt-delivery-1", "audit-1", "delivery-1")
}

// assertSameCommitJournal re-reads commits.jsonl and requires all three markers
// to appear inside a single platform.Commit record (the last one).
func assertSameCommitJournal(t *testing.T, path, eventID, auditID, deliveryID string) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read journal: %v", err)
	}
	lines := strings.Split(strings.TrimRight(string(raw), "\n"), "\n")
	var last platform.Commit
	if err := json.Unmarshal([]byte(lines[len(lines)-1]), &last); err != nil {
		t.Fatalf("parse last commit: %v", err)
	}
	body := string(mustJSON(t, last))
	has := func(s string) bool { return strings.Contains(body, s) }
	if !has(eventID) || !has(auditID) || !has(deliveryID) {
		t.Fatalf("last commit missing one of {event,audit,delivery}: event=%v audit=%v delivery=%v\ncommit=%s",
			has(eventID), has(auditID), has(deliveryID), body)
	}
}

// TestM1StateEmptyCollectionsMarshal checks the frozen M1State JSON contract:
// every collection encodes as [] (never null), and decoding an absent "m1" key
// yields nil collections that re-encode as [].
func TestM1StateEmptyCollectionsMarshal(t *testing.T) {
	// Zero value marshals as empty arrays.
	b, err := json.Marshal(domain.M1State{})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	s := string(b)
	collections := []string{
		"offers", "computeDemands", "deliveries", "allocations", "trialRentCosts",
		"recipeVersions", "baselineRuns", "baselines", "lines", "lineRevisions",
		"resourceGroups", "instances", "lineEndpoints", "lineAcceptances", "capacitySnapshots",
	}
	for _, c := range collections {
		if !jsonishHas(s, `"`+c+`":[]`) {
			t.Errorf("collection %q not [] in M1State: %s", c, s)
		}
	}
	if strings.Contains(s, "null") {
		t.Errorf("M1State must not contain null collections: %s", s)
	}

	// Old state JSON without the "m1" key decodes to nil collections.
	var decoded domain.M1State
	if err := json.Unmarshal([]byte(`{}`), &decoded); err != nil {
		t.Fatalf("unmarshal {}: %v", err)
	}
	if decoded.Offers != nil || decoded.Lines != nil || decoded.CapacitySnapshots != nil {
		t.Fatalf("absent m1 key must decode to nil collections, got %+v", decoded)
	}
	// ...and re-encodes as [] (the MarshalJSON coercion is defined on the value type).
	re, err := json.Marshal(decoded)
	if err != nil {
		t.Fatalf("re-marshal: %v", err)
	}
	if strings.Contains(string(re), "null") {
		t.Errorf("re-encode of decoded {} must not contain null: %s", re)
	}
}

// jsonishHas reports whether raw JSON contains the exact substring, ignoring
// whitespace differences (used only on the compact Go-produced encodings).
func jsonishHas(haystack, needle string) bool { return strings.Contains(haystack, needle) }

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	return b
}
