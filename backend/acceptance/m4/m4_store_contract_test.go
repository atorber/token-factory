//go:build m4

package m4

// Frozen-surface contract tests: store.CommitM4/ReadM4 idempotency + replay +
// conflict, single-writer event/audit same-commit for the M4 accounting plane
// (BillClosed/CostImported/CostAllocated), M4State 24-collection [] marshaling,
// and persistence across checkpoint/reopen. All real assertions against the
// shared contracts frozen in main 123bd60 (no billing/costing/analytics packages
// needed).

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

// TestM4CommitReplayAndConflict verifies the idempotency contract for the M4
// write path: same (scope,key) + same digest replays the original result WITHOUT
// re-running the command, a changed digest returns ErrIdempotencyConflict, and
// neither mutates state. This is what makes bill close / cost import / allocate
// replay-safe (T14 重关幂等 / T15 sourceId 去重的地基).
func TestM4CommitReplayAndConflict(t *testing.T) {
	st, _ := newM4Store(t)
	ctx := context.Background()
	op := platform.Operation{Scope: "qa/m4/replay", Key: "bill-1", PayloadDigest: "digest-a"}
	runs := 0

	res1, err := st.CommitM4(ctx, op, func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
		runs++
		m.Bills = append(m.Bills, domain.SettlementBill{
			Metadata:        m4Meta("bill-1", 1),
			BillPeriodID:    "bp-1",
			ContractID:      "c-1",
			Channel:         "enterprise",
			NetConsumption:  "65000",
			FloorTopUps:     "35000",
			GuaranteeFees:   "8000",
			TotalReceivable: "108000",
			Currency:        "CNY",
			Status:          "closed",
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"billId":"bill-1"}`)}, nil
	})
	if err != nil {
		t.Fatalf("first commit: %v", err)
	}
	if res1.Status != 201 || runs != 1 {
		t.Fatalf("first commit status=%d runs=%d, want 201/1", res1.Status, runs)
	}

	// Replay: same key + same digest -> original result, callback NOT re-run.
	res2, err := st.CommitM4(ctx, op, func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
		runs++
		return platform.Result{Status: 500, Body: json.RawMessage(`{}`)}, nil
	})
	if err != nil {
		t.Fatalf("replay commit: %v", err)
	}
	if res2.Status != 201 || runs != 1 {
		t.Fatalf("replay status=%d runs=%d, want 201/1 (no re-run)", res2.Status, runs)
	}
	var bills int
	st.ReadM4(func(m domain.M4State) { bills = len(m.Bills) })
	if bills != 1 {
		t.Fatalf("replay must not re-apply: bills=%d, want 1", bills)
	}

	// Conflict: same key, different digest -> ErrIdempotencyConflict, no state change.
	conflict := op
	conflict.PayloadDigest = "digest-b"
	if _, err := st.CommitM4(ctx, conflict, func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
		runs++
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); !errors.Is(err, store.ErrIdempotencyConflict) {
		t.Fatalf("conflict err=%v, want ErrIdempotencyConflict", err)
	}
	if runs != 1 {
		t.Fatalf("conflict must not run callback: runs=%d", runs)
	}
	st.ReadM4(func(m domain.M4State) { bills = len(m.Bills) })
	if bills != 1 {
		t.Fatalf("conflict must not mutate state: bills=%d, want 1", bills)
	}
}

// TestM4CommitM4PersistsAcrossReopen verifies ReadM4/CommitM4 round-trip through
// checkpoint + reopen, i.e. M4 collections are part of the durable state image
// (月结账单/成本期间/分摊跨重启保留的前提).
func TestM4CommitM4PersistsAcrossReopen(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}

	op := platform.Operation{Scope: "qa/m4/persist", Key: "cp-p", PayloadDigest: "d-p"}
	if _, err := st.CommitM4(context.Background(), op, func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
		m.CostPeriods = append(m.CostPeriods, domain.CostPeriod{
			Metadata: m4Meta("cp-p", 1), Period: "2026-01", StartAt: "2026-01-01", EndAt: "2026-02-01",
			UnitCost: "50", Status: "closed",
		})
		m.CostEntries = append(m.CostEntries, domain.CostEntry{
			Metadata: m4Meta("ce-p", 1), ImportBatchID: "cib-p", SourceID: "doc-p", Stage: "L1",
			Bucket: "production", Amount: "300", Currency: "CNY", Status: "closed",
		})
		m.CostPoolAllocations = append(m.CostPoolAllocations, domain.CostPoolAllocation{
			Metadata: m4Meta("cpa-p", 1), CostPeriodID: "cp-p", PoolID: "cp-p:production",
			RequestID: "req-1", Weight: "2", ShareAmount: "200", Bucket: "production", Stage: "L1",
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"costPeriodId":"cp-p"}`)}, nil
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
	var got domain.M4State
	reopened.ReadM4(func(m domain.M4State) { got = m })
	if len(got.CostPeriods) != 1 || got.CostPeriods[0].Period != "2026-01" || got.CostPeriods[0].UnitCost != "50" {
		t.Fatalf("reopened M4 cost period = %+v, want 1 cp-p unitCost 50", got.CostPeriods)
	}
	if len(got.CostEntries) != 1 || got.CostEntries[0].Amount != "300" || got.CostEntries[0].Bucket != "production" {
		t.Fatalf("reopened cost entry lost: %+v", got.CostEntries)
	}
	if len(got.CostPoolAllocations) != 1 || got.CostPoolAllocations[0].ShareAmount != "200" {
		t.Fatalf("reopened allocation lost: %+v", got.CostPoolAllocations)
	}
}

// TestM4EventAndAuditSameCommit nails the "审计与事件同提交" requirement at the
// store surface for the M4 accounting plane: a single CommitM4 writes the
// business mutations (bill + bill line + cost source + import batch + cost entry
// + allocation), the emitted events (BillClosed + CostImported + CostAllocated)
// and the identity audit entry into the SAME journaled commit record — with
// compound (guard-safe) field names, per M4-CONTRACTS §2.4/§5.
func TestM4EventAndAuditSameCommit(t *testing.T) {
	st, m0dir := newM4Store(t)
	ctx := context.Background()

	evtClosed := m4Event("evt-bill-closed", "BillClosed", "bill-1", map[string]any{
		"billId": "bill-1", "billPeriodId": "bp-1", "totalReceivable": "108000",
	})
	evtImported := m4Event("evt-cost-imported", "CostImported", "cib-1", map[string]any{
		"sourceId": "doc-1", "totalAmount": "300",
	})
	evtAllocated := m4Event("evt-cost-allocated", "CostAllocated", "cpa-1", map[string]any{
		"costPeriodId": "cp-1", "poolId": "cp-1:production", "shareAmount": "200",
	})

	res, err := st.CommitM4(ctx,
		platform.Operation{Scope: "qa/m4/event-audit", Key: "accept-1", PayloadDigest: "d-accept"},
		func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
			tx.Emit(evtClosed)
			tx.Emit(evtImported)
			tx.Emit(evtAllocated)
			tx.Identity().Audits = append(tx.Identity().Audits, domain.AuditEntry{
				Metadata: m4Meta("audit-1", 1),
				Action:   "bill.close",
				TargetID: "bill-1",
				Reason:   "QA 验收：M4 核算面同提交",
				TraceID:  "trace-accept-1",
			})
			m.Bills = append(m.Bills, domain.SettlementBill{
				Metadata: m4Meta("bill-1", 1), BillPeriodID: "bp-1", ContractID: "c-1",
				Channel: "enterprise", NetConsumption: "65000", FloorTopUps: "35000",
				GuaranteeFees: "8000", TotalReceivable: "108000", Currency: "CNY", Status: "closed",
			})
			m.BillLines = append(m.BillLines, domain.BillLine{
				Metadata: m4Meta("bline-1", 1), BillID: "bill-1", LineKind: "floorTopUp",
				ItemKey: "floorTopUp:fg1", ContractID: "c-1", FloorGroupID: "fg1",
				Amount: "35000", Currency: "CNY", Status: "posted",
			})
			m.CostSources = append(m.CostSources, domain.CostSource{
				Metadata: m4Meta("csrc-1", 1), SourceKind: "lease", SourceID: "doc-1",
				Amount: "300", Currency: "CNY", Status: "imported",
			})
			m.CostImportBatches = append(m.CostImportBatches, domain.CostImportBatch{
				Metadata: m4Meta("cib-1", 1), SourceID: "doc-1", ImportedAt: m4FixedNow,
				TotalAmount: "300", Currency: "CNY", Status: "imported",
			})
			m.CostEntries = append(m.CostEntries, domain.CostEntry{
				Metadata: m4Meta("ce-1", 1), ImportBatchID: "cib-1", SourceID: "doc-1",
				Stage: "L1", Bucket: "production", Amount: "300", Currency: "CNY", Status: "imported",
			})
			m.CostPoolAllocations = append(m.CostPoolAllocations, domain.CostPoolAllocation{
				Metadata: m4Meta("cpa-1", 1), CostPeriodID: "cp-1", PoolID: "cp-1:production",
				RequestID: "req-1", Weight: "2", ShareAmount: "200", Bucket: "production", Stage: "L1",
			})
			return platform.Result{Status: 201, Body: json.RawMessage(`{"billId":"bill-1","share":"200"}`)}, nil
		})
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	if res.Status != 201 {
		t.Fatalf("status=%d, want 201", res.Status)
	}

	// All three events are in the outbox (undelivered).
	out, err := st.Pending(100)
	if err != nil {
		t.Fatalf("pending: %v", err)
	}
	seen := map[string]bool{}
	for _, item := range out {
		seen[item.Event.EventID] = true
	}
	for _, want := range []string{"evt-bill-closed", "evt-cost-imported", "evt-cost-allocated"} {
		if !seen[want] {
			t.Fatalf("event %s not found in outbox: %+v", want, out)
		}
	}

	// Audit entry + all M4 collections committed.
	var sawAudit, sawBill, sawLine, sawSource, sawEntry, sawAlloc bool
	st.Read(func(s *store.State) {
		for _, a := range s.Identity.Audits {
			if a.ID == "audit-1" && a.Action == "bill.close" {
				sawAudit = true
			}
		}
		sawBill = len(s.M4.Bills) == 1 && s.M4.Bills[0].TotalReceivable == "108000"
		sawLine = len(s.M4.BillLines) == 1 && s.M4.BillLines[0].FloorGroupID == "fg1"
		sawSource = len(s.M4.CostSources) == 1 && s.M4.CostSources[0].SourceID == "doc-1"
		sawEntry = len(s.M4.CostEntries) == 1 && s.M4.CostEntries[0].Bucket == "production"
		sawAlloc = len(s.M4.CostPoolAllocations) == 1 && s.M4.CostPoolAllocations[0].ShareAmount == "200"
	})
	if !sawAudit || !sawBill || !sawLine || !sawSource || !sawEntry || !sawAlloc {
		t.Fatalf("sawAudit=%v bill=%v line=%v source=%v entry=%v alloc=%v, want all true",
			sawAudit, sawBill, sawLine, sawSource, sawEntry, sawAlloc)
	}

	// All business mutations + events + audit landed in ONE journal record (the last one).
	assertSameCommitJournal(t, filepath.Join(m0dir, platform.JournalFile),
		"evt-bill-closed", "evt-cost-imported", "evt-cost-allocated",
		"audit-1", "bill-1", "bline-1", "csrc-1", "cib-1", "ce-1", "cpa-1")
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

// TestM4StateEmptyCollectionsMarshal checks the frozen M4State JSON contract:
// every collection encodes as [] (never null), and an absent "m4" key yields nil
// collections that re-encode as [].
func TestM4StateEmptyCollectionsMarshal(t *testing.T) {
	b, err := json.Marshal(domain.M4State{})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	s := string(b)
	collections := []string{
		"bills", "billLines", "billPeriods", "billAdjustments", "billPayments", "billInvoices",
		"guaranteeFees", "prepayments", "balanceOffsets",
		"costReconciliations", "costSources", "costImportBatches", "costEntries",
		"allocationRuleVersions", "costPoolAllocations", "requestCostWeights", "costPeriods",
		"profitViews", "profitLines", "dimensionDrills",
		"lateAdjustments", "finalPeriodAdjustments", "cacheDeviations", "demandSupplies",
	}
	if len(collections) != 24 {
		t.Fatalf("M4State should have 24 collections, listed %d", len(collections))
	}
	for _, c := range collections {
		if !strings.Contains(s, `"`+c+`":[]`) {
			t.Errorf("collection %q not [] in M4State: %s", c, s)
		}
	}
	if strings.Contains(s, "null") {
		t.Errorf("M4State must not contain null collections: %s", s)
	}

	// Old state JSON without the "m4" key decodes to nil collections...
	var decoded domain.M4State
	if err := json.Unmarshal([]byte(`{}`), &decoded); err != nil {
		t.Fatalf("unmarshal {}: %v", err)
	}
	if decoded.Bills != nil || decoded.CostEntries != nil || decoded.CostPeriods != nil {
		t.Fatalf("absent m4 key must decode to nil collections, got %+v", decoded)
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
