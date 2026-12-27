//go:build m2

package m2

// Frozen-surface contract tests: store.CommitM2/ReadM2 idempotency + replay +
// conflict, single-writer event/audit/entitlement/cross-SKU-lock same-commit,
// M2State [] marshaling, persistence across checkpoint/reopen, and the
// sensitive-field guard carried over from M0/M1. All real assertions against the
// shared contracts frozen in main 9be7cb8 (no commerce/planning packages needed).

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

// TestM2CommitReplayAndConflict verifies the idempotency contract for the M2
// write path: same (scope,key) + same digest replays the original result WITHOUT
// re-running the command, while a changed digest returns ErrIdempotencyConflict
// and neither mutates state.
func TestM2CommitReplayAndConflict(t *testing.T) {
	st, _ := newM2Store(t)
	ctx := context.Background()
	op := platform.Operation{Scope: "qa/m2/replay", Key: "contract-1", PayloadDigest: "digest-a"}
	runs := 0

	res1, err := st.CommitM2(ctx, op, func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
		runs++
		m.Contracts = append(m.Contracts, domain.Contract{
			Metadata: m2Meta("contract-1", 1), CustomerID: "cust-1", TenantID: "tenant-1",
			SalesID: "usr-sales", Status: "draft",
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"id":"contract-1"}`)}, nil
	})
	if err != nil {
		t.Fatalf("first commit: %v", err)
	}
	if res1.Status != 201 || runs != 1 {
		t.Fatalf("first commit status=%d runs=%d, want 201/1", res1.Status, runs)
	}

	// Replay: same key + same digest -> original result, callback NOT re-run.
	res2, err := st.CommitM2(ctx, op, func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
		runs++
		return platform.Result{Status: 500, Body: json.RawMessage(`{}`)}, nil
	})
	if err != nil {
		t.Fatalf("replay commit: %v", err)
	}
	if res2.Status != 201 || runs != 1 {
		t.Fatalf("replay status=%d runs=%d, want 201/1 (no re-run)", res2.Status, runs)
	}
	var contracts int
	st.ReadM2(func(m domain.M2State) { contracts = len(m.Contracts) })
	if contracts != 1 {
		t.Fatalf("replay must not re-apply: contracts=%d, want 1", contracts)
	}

	// Conflict: same key, different digest -> ErrIdempotencyConflict, no state change.
	conflict := op
	conflict.PayloadDigest = "digest-b"
	if _, err := st.CommitM2(ctx, conflict, func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
		runs++
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); !errors.Is(err, store.ErrIdempotencyConflict) {
		t.Fatalf("conflict err=%v, want ErrIdempotencyConflict", err)
	}
	if runs != 1 {
		t.Fatalf("conflict must not run callback: runs=%d", runs)
	}
	st.ReadM2(func(m domain.M2State) { contracts = len(m.Contracts) })
	if contracts != 1 {
		t.Fatalf("conflict must not mutate state: contracts=%d, want 1", contracts)
	}
}

// TestM2CommitM2PersistsAcrossReopen verifies ReadM2/CommitM2 round-trip through
// checkpoint + reopen, i.e. M2 collections are part of the durable state image.
func TestM2CommitM2PersistsAcrossReopen(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}

	op := platform.Operation{Scope: "qa/m2/persist", Key: "req-p", PayloadDigest: "d-p"}
	if _, err := st.CommitM2(context.Background(), op, func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
		m.Requirements = append(m.Requirements, domain.Requirement{
			Metadata: m2Meta("req-p", 1), CustomerID: "cust-p", Status: "normalized",
			Source: domain.RequirementInput{Kind: "independent", InputTps: 50000, OutputTps: 10000},
			Spec:   domain.ServiceSpec{InputTps: 50000, OutputTps: 10000, Derivation: "independent", RuleVersion: "v1"},
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"id":"req-p"}`)}, nil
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
	var got domain.M2State
	reopened.ReadM2(func(m domain.M2State) { got = m })
	if len(got.Requirements) != 1 || got.Requirements[0].Spec.InputTps != 50000 || got.Requirements[0].Source.Kind != "independent" {
		t.Fatalf("reopened M2 requirements = %+v, want 1 requirement independent/(50k,10k)", got.Requirements)
	}
}

// TestM2EventAndAuditSameCommit nails the architecture-review requirement "合同、
// 权益与跨 SKU 产能锁定必须同一次提交" at the store surface: a single CommitM2
// writes the business mutation (contract + entitlement + two cross-SKU
// reservations + locked slices), the emitted events (ContractActivated +
// ReservationLocked ×2 + CapacityLocked) and the identity audit entry into the
// SAME journaled commit record.
func TestM2EventAndAuditSameCommit(t *testing.T) {
	st, m0dir := newM2Store(t)
	ctx := context.Background()

	evtActivate := m2Event("evt-activate-1", "ContractActivated", "contract-1",
		map[string]any{"contractId": "contract-1", "entitlementCount": 1, "reservationCount": 2})
	evtLockA := m2Event("evt-lock-a", "ReservationLocked", "resv-a",
		map[string]any{"contractId": "contract-1", "serviceItemId": "si-a", "windowStart": "2026-12-28T09:00:00Z", "windowEnd": "2026-12-28T18:00:00Z", "lockedInputTps": 25000, "lockedOutputTps": 5000})
	evtLockB := m2Event("evt-lock-b", "ReservationLocked", "resv-b",
		map[string]any{"contractId": "contract-1", "serviceItemId": "si-b", "windowStart": "2026-12-28T09:00:00Z", "windowEnd": "2026-12-28T18:00:00Z", "lockedInputTps": 25000, "lockedOutputTps": 5000})
	evtCap := m2Event("evt-cap-1", "CapacityLocked", "ledger-line-1",
		map[string]any{"lineId": "line-1", "windowStart": "2026-12-28T09:00:00Z", "windowEnd": "2026-12-28T18:00:00Z", "reservedInputTps": 50000, "reservedOutputTps": 10000})

	metaNow := m2FixedNow
	res, err := st.CommitM2(ctx,
		platform.Operation{Scope: "qa/m2/event-audit", Key: "activate-1", PayloadDigest: "d-activate"},
		func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
			tx.Emit(evtActivate)
			tx.Emit(evtLockA)
			tx.Emit(evtLockB)
			tx.Emit(evtCap)
			tx.Identity().Audits = append(tx.Identity().Audits, domain.AuditEntry{
				Metadata: m2Meta("audit-1", 1),
				Action:   "contract.activate",
				TargetID: "contract-1",
				Reason:   "QA 验收：同提交开通",
				TraceID:  "trace-activate-1",
			})
			m.Contracts = append(m.Contracts, domain.Contract{
				Metadata: m2Meta("contract-1", 1), CustomerID: "cust-1", TenantID: "tenant-1",
				SalesID: "usr-sales", CurrentVersionID: "cv-1", Status: "active",
			})
			m.ContractVersions = append(m.ContractVersions, domain.ContractVersion{
				Metadata: m2Meta("cv-1", 1), ContractID: "contract-1", Version: "1",
				ServiceItemIDs: []string{"si-a", "si-b"}, Status: "signed",
			})
			m.Entitlements = append(m.Entitlements, domain.Entitlement{
				Metadata: m2Meta("ent-1", 1), ProjectID: "proj-1", ContractID: "contract-1",
				ServiceItemID: "si-a", ValidFrom: metaNow, Status: "active",
			})
			m.Reservations = append(m.Reservations,
				domain.Reservation{Metadata: m2Meta("resv-a", 1), ContractID: "contract-1", ServiceItemID: "si-a", WindowStart: "2026-12-28T09:00:00Z", WindowEnd: "2026-12-28T18:00:00Z", LockedInputTps: 25000, LockedOutputTps: 5000, SliceIDs: []string{"slice-a"}, Version: 1, Status: "locked"},
				domain.Reservation{Metadata: m2Meta("resv-b", 1), ContractID: "contract-1", ServiceItemID: "si-b", WindowStart: "2026-12-28T09:00:00Z", WindowEnd: "2026-12-28T18:00:00Z", LockedInputTps: 25000, LockedOutputTps: 5000, SliceIDs: []string{"slice-b"}, Version: 1, Status: "locked"},
			)
			m.CapacitySlices = append(m.CapacitySlices,
				domain.CapacitySlice{Metadata: m2Meta("slice-a", 1), LedgerID: "ledger-line-1", LineID: "line-1", WindowStart: "2026-12-28T09:00:00Z", WindowEnd: "2026-12-28T18:00:00Z", InputTps: 25000, OutputTps: 5000, State: "locked", Version: 1},
				domain.CapacitySlice{Metadata: m2Meta("slice-b", 1), LedgerID: "ledger-line-1", LineID: "line-1", WindowStart: "2026-12-28T09:00:00Z", WindowEnd: "2026-12-28T18:00:00Z", InputTps: 25000, OutputTps: 5000, State: "locked", Version: 1},
			)
			return platform.Result{Status: 201, Body: json.RawMessage(`{"entitlements":["ent-1"],"reservationIds":["resv-a","resv-b"],"version":1}`)}, nil
		})
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	if res.Status != 201 {
		t.Fatalf("status=%d, want 201", res.Status)
	}

	// All four events are in the outbox (undelivered).
	out, err := st.Pending(100)
	if err != nil {
		t.Fatalf("pending: %v", err)
	}
	seen := map[string]bool{}
	for _, item := range out {
		seen[item.Event.EventID] = true
	}
	for _, want := range []string{"evt-activate-1", "evt-lock-a", "evt-lock-b", "evt-cap-1"} {
		if !seen[want] {
			t.Fatalf("event %s not found in outbox: %+v", want, out)
		}
	}

	// Audit entry, contract, entitlement, reservations and slices all committed.
	var sawAudit, sawContract, sawEntitlement bool
	var resvCount, sliceCount int
	st.Read(func(s *store.State) {
		for _, a := range s.Identity.Audits {
			if a.ID == "audit-1" && a.Action == "contract.activate" {
				sawAudit = true
			}
		}
		for _, c := range s.M2.Contracts {
			if c.ID == "contract-1" && c.Status == "active" {
				sawContract = true
			}
		}
		for _, e := range s.M2.Entitlements {
			if e.ID == "ent-1" && e.Status == "active" {
				sawEntitlement = true
			}
		}
		resvCount = len(s.M2.Reservations)
		sliceCount = len(s.M2.CapacitySlices)
	})
	if !sawAudit || !sawContract || !sawEntitlement || resvCount != 2 || sliceCount != 2 {
		t.Fatalf("sawAudit=%v sawContract=%v sawEntitlement=%v resv=%d slices=%d, want true/true/true/2/2",
			sawAudit, sawContract, sawEntitlement, resvCount, sliceCount)
	}

	// Contract + entitlement + cross-SKU locks + events + audit all landed in ONE
	// journal record (the last one).
	assertSameCommitJournal(t, filepath.Join(m0dir, platform.JournalFile),
		"evt-activate-1", "audit-1", "contract-1", "ent-1", "resv-a", "resv-b", "slice-a")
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

// TestM2StateEmptyCollectionsMarshal checks the frozen M2State JSON contract:
// every collection encodes as [] (never null), and an absent "m2" key yields nil
// collections that re-encode as [].
func TestM2StateEmptyCollectionsMarshal(t *testing.T) {
	b, err := json.Marshal(domain.M2State{})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	s := string(b)
	collections := []string{
		"customers", "opportunities", "requirements", "quotes", "priceBases",
		"contracts", "contractVersions", "serviceItems", "floorGroups", "projects",
		"entitlements", "quotas", "plans", "supplyDemands", "capacityLedgers",
		"capacitySlices", "reservations", "maintenanceWindows", "lowHitStresses",
	}
	for _, c := range collections {
		if !strings.Contains(s, `"`+c+`":[]`) {
			t.Errorf("collection %q not [] in M2State: %s", c, s)
		}
	}
	if strings.Contains(s, "null") {
		t.Errorf("M2State must not contain null collections: %s", s)
	}

	// Old state JSON without the "m2" key decodes to nil collections...
	var decoded domain.M2State
	if err := json.Unmarshal([]byte(`{}`), &decoded); err != nil {
		t.Fatalf("unmarshal {}: %v", err)
	}
	if decoded.Customers != nil || decoded.Contracts != nil || decoded.CapacitySlices != nil {
		t.Fatalf("absent m2 key must decode to nil collections, got %+v", decoded)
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
