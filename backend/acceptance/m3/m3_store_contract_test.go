//go:build m3

package m3

// Frozen-surface contract tests: store.CommitM3/ReadM3 idempotency + replay +
// conflict, single-writer event/audit same-commit for the M3 data plane
// (RouteDecided/UsageRecorded/ChargePosted/AccountDebited), M3State 21-collection
// [] marshaling, and persistence across checkpoint/reopen. All real assertions
// against the shared contracts frozen in main 2cceaa4 (no routing/batch/pricing/
// accounts packages needed).

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// TestM3CommitReplayAndConflict verifies the idempotency contract for the M3
// write path: same (scope,key) + same digest replays the original result WITHOUT
// re-running the command, a changed digest returns ErrIdempotencyConflict, and
// neither mutates state. This is what makes M3 reasoning/batch metering requests
// replay-safe (T11/T12 重放/重试不重复扣费).
func TestM3CommitReplayAndConflict(t *testing.T) {
	st, _ := newM3Store(t)
	ctx := context.Background()
	op := platform.Operation{Scope: "qa/m3/replay", Key: "usage-1", PayloadDigest: "digest-a"}
	runs := 0

	res1, err := st.CommitM3(ctx, op, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
		runs++
		m.Usages = append(m.Usages, domain.Usage{
			Metadata: m3Meta("usage-1", 1), UsageKey: "usage-1", RequestID: "req-1",
			AttemptNo: 1, InputTokens: 20000, CachedTokens: 12000, HitTokens: 12000, OutputTokens: 5000,
			Source: "measured", RecordedAt: m3FixedNow,
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"usageKey":"usage-1"}`)}, nil
	})
	if err != nil {
		t.Fatalf("first commit: %v", err)
	}
	if res1.Status != 201 || runs != 1 {
		t.Fatalf("first commit status=%d runs=%d, want 201/1", res1.Status, runs)
	}

	// Replay: same key + same digest -> original result, callback NOT re-run.
	res2, err := st.CommitM3(ctx, op, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
		runs++
		return platform.Result{Status: 500, Body: json.RawMessage(`{}`)}, nil
	})
	if err != nil {
		t.Fatalf("replay commit: %v", err)
	}
	if res2.Status != 201 || runs != 1 {
		t.Fatalf("replay status=%d runs=%d, want 201/1 (no re-run)", res2.Status, runs)
	}
	var usages int
	st.ReadM3(func(m domain.M3State) { usages = len(m.Usages) })
	if usages != 1 {
		t.Fatalf("replay must not re-apply: usages=%d, want 1", usages)
	}

	// Conflict: same key, different digest -> ErrIdempotencyConflict, no state change.
	conflict := op
	conflict.PayloadDigest = "digest-b"
	if _, err := st.CommitM3(ctx, conflict, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
		runs++
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); !errors.Is(err, store.ErrIdempotencyConflict) {
		t.Fatalf("conflict err=%v, want ErrIdempotencyConflict", err)
	}
	if runs != 1 {
		t.Fatalf("conflict must not run callback: runs=%d", runs)
	}
	st.ReadM3(func(m domain.M3State) { usages = len(m.Usages) })
	if usages != 1 {
		t.Fatalf("conflict must not mutate state: usages=%d, want 1", usages)
	}
}

// TestM3CommitM3PersistsAcrossReopen verifies ReadM3/CommitM3 round-trip through
// checkpoint + reopen, i.e. M3 collections are part of the durable state image
// (批量为执行中重启恢复、路由决策/费用行/账户跨重启保留的前提).
func TestM3CommitM3PersistsAcrossReopen(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}

	op := platform.Operation{Scope: "qa/m3/persist", Key: "req-p", PayloadDigest: "d-p"}
	if _, err := st.CommitM3(context.Background(), op, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
		m.Requests = append(m.Requests, domain.Request{
			Metadata: m3Meta("req-p", 1), RequestID: "req-p", TenantID: "tenant-p",
			ServiceItemID: "si-p", ProductID: "prod-p", AcceptedAt: m3FixedNow, Status: "accepted",
		})
		m.RouteDecisions = append(m.RouteDecisions, domain.RouteDecision{
			Metadata: m3Meta("rd-p", 1), RequestID: "req-p", PolicyVersion: "v2",
			Candidates:  []domain.CandidateScore{{GroupID: "g-1", NormalizedScore: "0.9"}},
			Exclusions:  []domain.ExclusionReason{{GroupID: "g-2", Stage: "instance", Reason: "circuit-open"}},
			ChosenGroup: "g-1", DecidedAt: m3FixedNow,
		})
		m.Charges = append(m.Charges, domain.Charge{
			Metadata: m3Meta("chg-p", 1), BusinessKey: "charge-p", RequestID: "req-p",
			PriceSnapshot: domain.PriceSnapshot{PriceBaseID: "pb-1", AcceptedAt: m3FixedNow,
				UnitInputRate: "2", UnitHitRate: "0.5", UnitOutputRate: "8", Currency: "CNY", Precision: 4},
			Amount: "0.062", Currency: "CNY", Status: "posted",
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"requestId":"req-p"}`)}, nil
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
	var got domain.M3State
	reopened.ReadM3(func(m domain.M3State) { got = m })
	if len(got.Requests) != 1 || got.Requests[0].RequestID != "req-p" {
		t.Fatalf("reopened M3 requests = %+v, want 1 request req-p", got.Requests)
	}
	if len(got.RouteDecisions) != 1 || len(got.RouteDecisions[0].Candidates) != 1 || len(got.RouteDecisions[0].Exclusions) != 1 {
		t.Fatalf("reopened route decision candidates/exclusions lost: %+v", got.RouteDecisions)
	}
	if len(got.Charges) != 1 || got.Charges[0].Amount != "0.062" {
		t.Fatalf("reopened charge lost: %+v", got.Charges)
	}
}

// TestM3EventAndAuditSameCommit nails the "审计与事件同提交" requirement at the
// store surface for the M3 data plane: a single CommitM3 writes the business
// mutation (request + route decision + usage + charge + account ledger entry),
// the emitted events (RequestRouted + RouteDecided + UsageRecorded + ChargePosted
// + AccountDebited) and the identity audit entry into the SAME journaled commit
// record — with compound (guard-safe) field names, per M3-CONTRACTS §2.4.
func TestM3EventAndAuditSameCommit(t *testing.T) {
	st, m0dir := newM3Store(t)
	ctx := context.Background()

	evtRouted := m3Event("evt-routed-1", "RequestRouted", "req-1", map[string]any{
		"requestId": "req-1", "productId": "prod-1", "budgetHold": "0.11",
	})
	evtDecided := m3Event("evt-decided-1", "RouteDecided", "rd-1", map[string]any{
		"requestId": "req-1", "policyVersion": "v2", "chosenGroup": "g-1",
	})
	evtUsage := m3Event("evt-usage-1", "UsageRecorded", "usage-1", map[string]any{
		"requestId": "req-1", "inputTokens": 20000, "hitTokens": 12000, "outputTokens": 5000, "source": "measured",
	})
	evtCharge := m3Event("evt-charge-1", "ChargePosted", "charge-1", map[string]any{
		"businessKey": "charge-1", "requestId": "req-1", "amount": "0.062",
	})
	evtDebit := m3Event("evt-debit-1", "AccountDebited", "ledger-1", map[string]any{
		"accountId": "acct-1", "chargeId": "charge-1", "amount": "0.062",
	})

	res, err := st.CommitM3(ctx,
		platform.Operation{Scope: "qa/m3/event-audit", Key: "accept-1", PayloadDigest: "d-accept"},
		func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			tx.Emit(evtRouted)
			tx.Emit(evtDecided)
			tx.Emit(evtUsage)
			tx.Emit(evtCharge)
			tx.Emit(evtDebit)
			tx.Identity().Audits = append(tx.Identity().Audits, domain.AuditEntry{
				Metadata: m3Meta("audit-1", 1),
				Action:   "request.accept",
				TargetID: "req-1",
				Reason:   "QA 验收：M3 数据面同提交",
				TraceID:  "trace-accept-1",
			})
			m.Requests = append(m.Requests, domain.Request{
				Metadata: m3Meta("req-1", 1), RequestID: "req-1", TenantID: "tenant-1",
				ServiceItemID: "si-1", ProductID: "prod-1", AcceptedAt: m3FixedNow,
				BudgetHold: "0.11", Status: "routed",
			})
			m.RouteDecisions = append(m.RouteDecisions, domain.RouteDecision{
				Metadata: m3Meta("rd-1", 1), RequestID: "req-1", PolicyVersion: "v2",
				Candidates:  []domain.CandidateScore{{GroupID: "g-1", NormalizedScore: "0.9"}},
				ChosenGroup: "g-1", DecidedAt: m3FixedNow,
			})
			m.Usages = append(m.Usages, domain.Usage{
				Metadata: m3Meta("usage-1", 1), UsageKey: "usage-1", RequestID: "req-1", AttemptNo: 1,
				InputTokens: 20000, CachedTokens: 12000, HitTokens: 12000, OutputTokens: 5000,
				Source: "measured", RecordedAt: m3FixedNow,
			})
			m.Charges = append(m.Charges, domain.Charge{
				Metadata: m3Meta("charge-1", 1), BusinessKey: "charge-1", RequestID: "req-1", AttemptNo: 1,
				PriceSnapshot: domain.PriceSnapshot{PriceBaseID: "pb-1", AcceptedAt: m3FixedNow,
					UnitInputRate: "2", UnitHitRate: "0.5", UnitOutputRate: "8", Currency: "CNY", Precision: 4},
				Amount: "0.062", Currency: "CNY", Status: "posted",
			})
			m.Accounts = append(m.Accounts, domain.Account{
				Metadata: m3Meta("acct-1", 1), Channel: "open", TenantID: "tenant-1",
				Balance: "0.11", Available: "0.048", Currency: "CNY", Status: "active",
			})
			m.AccountLedgers = append(m.AccountLedgers, domain.AccountLedgerEntry{
				Metadata: m3Meta("ledger-1", 1), BusinessKey: "ledger-1", AccountID: "acct-1",
				Channel: "open", Kind: "debit", Amount: "0.062", ChargeID: "charge-1",
				RequestID: "req-1", TraceID: "trace-accept-1", Status: "posted",
			})
			return platform.Result{Status: 201, Body: json.RawMessage(`{"requestId":"req-1","charge":"0.062"}`)}, nil
		})
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	if res.Status != 201 {
		t.Fatalf("status=%d, want 201", res.Status)
	}

	// All five events are in the outbox (undelivered).
	out, err := st.Pending(100)
	if err != nil {
		t.Fatalf("pending: %v", err)
	}
	seen := map[string]bool{}
	for _, item := range out {
		seen[item.Event.EventID] = true
	}
	for _, want := range []string{"evt-routed-1", "evt-decided-1", "evt-usage-1", "evt-charge-1", "evt-debit-1"} {
		if !seen[want] {
			t.Fatalf("event %s not found in outbox: %+v", want, out)
		}
	}

	// Audit entry + all M3 collections committed.
	var sawAudit, sawRequest, sawDecision, sawUsage, sawCharge, sawAccount bool
	var ledgerCount int
	st.Read(func(s *store.State) {
		for _, a := range s.Identity.Audits {
			if a.ID == "audit-1" && a.Action == "request.accept" {
				sawAudit = true
			}
		}
		sawRequest = len(s.M3.Requests) == 1 && s.M3.Requests[0].RequestID == "req-1"
		sawDecision = len(s.M3.RouteDecisions) == 1 && s.M3.RouteDecisions[0].ChosenGroup == "g-1"
		sawUsage = len(s.M3.Usages) == 1 && s.M3.Usages[0].UsageKey == "usage-1"
		sawCharge = len(s.M3.Charges) == 1 && s.M3.Charges[0].Amount == "0.062"
		sawAccount = len(s.M3.Accounts) == 1 && s.M3.Accounts[0].Channel == "open"
		ledgerCount = len(s.M3.AccountLedgers)
	})
	if !sawAudit || !sawRequest || !sawDecision || !sawUsage || !sawCharge || !sawAccount || ledgerCount != 1 {
		t.Fatalf("sawAudit=%v request=%v decision=%v usage=%v charge=%v account=%v ledger=%d, want all true/1",
			sawAudit, sawRequest, sawDecision, sawUsage, sawCharge, sawAccount, ledgerCount)
	}

	// All business mutations + events + audit landed in ONE journal record (the last one).
	assertSameCommitJournal(t, filepath.Join(m0dir, platform.JournalFile),
		"evt-routed-1", "evt-decided-1", "evt-usage-1", "evt-charge-1", "evt-debit-1",
		"audit-1", "req-1", "rd-1", "usage-1", "charge-1", "acct-1", "ledger-1")
}

// assertSameCommitJournal re-reads commits.jsonl and requires all the given
// markers to appear together inside a single (last) platform.Commit record.
func assertSameCommitJournal(t *testing.T, path string, markers ...string) {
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
	body := string(mustJSON(last))
	for _, marker := range markers {
		if !strings.Contains(body, marker) {
			t.Fatalf("last commit missing marker %q\ncommit=%s", marker, body)
		}
	}
}

// TestM3StateEmptyCollectionsMarshal checks the frozen M3State JSON contract:
// every collection encodes as [] (never null), and an absent "m3" key yields nil
// collections that re-encode as [].
func TestM3StateEmptyCollectionsMarshal(t *testing.T) {
	b, err := json.Marshal(domain.M3State{})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	s := string(b)
	collections := []string{
		"routingProducts", "supplyBindings", "policyVersions", "routeDecisions", "requests",
		"attempts", "priceCalendars", "timeBands", "priceTiers", "discountAuthorizations",
		"employeeDiscounts", "usages", "charges", "accounts", "accountLedgers",
		"usagePackages", "reconciliations", "batchTasks", "batchRows", "batchOutputs",
		"mockUpstreams",
	}
	if len(collections) != 21 {
		t.Fatalf("M3State should have 21 collections, listed %d", len(collections))
	}
	for _, c := range collections {
		if !strings.Contains(s, `"`+c+`":[]`) {
			t.Errorf("collection %q not [] in M3State: %s", c, s)
		}
	}
	if strings.Contains(s, "null") {
		t.Errorf("M3State must not contain null collections: %s", s)
	}

	// Old state JSON without the "m3" key decodes to nil collections...
	var decoded domain.M3State
	if err := json.Unmarshal([]byte(`{}`), &decoded); err != nil {
		t.Fatalf("unmarshal {}: %v", err)
	}
	if decoded.RoutingProducts != nil || decoded.Requests != nil || decoded.Accounts != nil {
		t.Fatalf("absent m3 key must decode to nil collections, got %+v", decoded)
	}
	// ...and re-encodes as [].
	re, err := json.Marshal(decoded)
	if err != nil {
		t.Fatalf("re-marshal: %v", err)
	}
	if strings.Contains(string(re), "null") {
		t.Errorf("re-encode of decoded {} must not contain null: %s", re)
	}
}
