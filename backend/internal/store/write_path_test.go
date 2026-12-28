package store

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// M3-W write-path governance self-proof.
//
// TestM3WritePathPerf reproduces the QA write-path baseline (measureM3Inference /
// measureM3Batch, N=1000) against the real store to observe p50/p95/p99, journal
// write amplification and cold recovery. It is gated by TF_M3W_PERF=1 so the
// default suite stays fast; numbers are non-race.
//
// TestReceiptIndexConsistency pins the receipt hash index (idempotency hot path)
// against the slice-of-truth across a reopen.

const m3wFixedNow = "2026-12-28T00:00:00Z"

func m3wMeta(id string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: m3wFixedNow, UpdatedAt: m3wFixedNow, ActorID: "qa"}
}

func m3wPercentile(sorted []time.Duration, q float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	i := int(math.Ceil(q*float64(len(sorted)))) - 1
	if i < 0 {
		i = 0
	}
	if i >= len(sorted) {
		i = len(sorted) - 1
	}
	return sorted[i]
}

func m3wInference(s *Store, i int) (time.Duration, error) {
	reqID := fmt.Sprintf("req-%d", i)
	c0 := time.Now()
	_, err := s.CommitM3(context.Background(),
		platform.Operation{Scope: "qa/m3/writepath/infer", Key: fmt.Sprintf("infer-%d", i), PayloadDigest: fmt.Sprintf("d-%d", i)},
		func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			m.Requests = append(m.Requests, domain.Request{Metadata: m3wMeta(reqID), RequestID: reqID, TenantID: "tenant-1", ServiceItemID: "si-1", ProductID: "prod-1", AcceptedAt: m3wFixedNow, Status: "delivered"})
			m.Usages = append(m.Usages, domain.Usage{Metadata: m3wMeta("usage-" + reqID), UsageKey: "usage-" + reqID, RequestID: reqID, AttemptNo: 1, InputTokens: 500, CachedTokens: 300, HitTokens: 300, MissTokens: 200, OutputTokens: 120, Source: "measured", RecordedAt: m3wFixedNow})
			m.Charges = append(m.Charges, domain.Charge{Metadata: m3wMeta("charge-" + reqID), BusinessKey: "charge-" + reqID, RequestID: reqID, AttemptNo: 1, PriceSnapshot: domain.PriceSnapshot{PriceBaseID: "pb-1", AcceptedAt: m3wFixedNow, Currency: "CNY", Precision: 4}, Amount: "0.001", Currency: "CNY", Status: "posted"})
			m.AccountLedgers = append(m.AccountLedgers, domain.AccountLedgerEntry{Metadata: m3wMeta("ledger-" + reqID), BusinessKey: "ledger-" + reqID, AccountID: "acct-1", Channel: "open", Kind: "debit", Amount: "0.001", ChargeID: "charge-" + reqID, TraceID: "trace-" + reqID, Status: "posted"})
			return platform.Result{Status: 201, Body: json.RawMessage(fmt.Sprintf(`{"requestId":%q}`, reqID))}, nil
		})
	return time.Since(c0), err
}

func m3wBatch(s *Store, i int) (time.Duration, error) {
	c0 := time.Now()
	_, err := s.CommitM3(context.Background(),
		platform.Operation{Scope: "qa/m3/writepath/batch", Key: fmt.Sprintf("batch-%d", i), PayloadDigest: fmt.Sprintf("bd-%d", i)},
		func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			m.BatchRows = append(m.BatchRows, domain.BatchRow{Metadata: m3wMeta(fmt.Sprintf("row-%d", i)), BatchTaskID: "task-1", RowNo: i + 1, IdempotencyKey: fmt.Sprintf("row-key-%d", i), RequestID: fmt.Sprintf("req-%d", i), Status: "succeeded"})
			return platform.Result{Status: 201, Body: json.RawMessage(fmt.Sprintf(`{"rowNo":%d}`, i+1))}, nil
		})
	return time.Since(c0), err
}

func TestM3WritePathPerf(t *testing.T) {
	if os.Getenv("TF_M3W_PERF") != "1" {
		t.Skip("set TF_M3W_PERF=1 to run the M3-W write-path perf harness (non-race)")
	}
	n := 1000
	fmt.Printf("M3-W write-path harness (delta commit + deferred head ON, N=%d): N=%d\n", n, n)
	fmt.Printf("%-9s | %12s | %12s | %11s | %9s | %9s | %9s | %8s\n",
		"load", "journal-B", "per-commit", "snapshot-B", "p50", "p95", "p99", "recover")
	for _, load := range []string{"inference", "batch"} {
		run := m3wInference
		if load == "batch" {
			run = m3wBatch
		}
		dir := t.TempDir()
		path := filepath.Join(dir, "state.json")
		s, err := New(path)
		if err != nil {
			t.Fatal(err)
		}
		journal := s.path(platform.JournalFile)
		seed, _ := os.Stat(journal)
		lats := make([]time.Duration, 0, n)
		for i := 0; i < n; i++ {
			d, err := run(s, i)
			if err != nil {
				t.Fatal(err)
			}
			lats = append(lats, d)
		}
		if err = s.Checkpoint(); err != nil {
			t.Fatal(err)
		}
		j, _ := os.Stat(journal)
		snap, _ := os.Stat(s.path(platform.SnapshotFile))
		sort.Slice(lats, func(a, b int) bool { return lats[a] < lats[b] })
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
		runtime.GC()
		rb := time.Now()
		s2, err := New(path)
		if err != nil {
			t.Fatal(err)
		}
		recover := time.Since(rb)
		_ = s2
		fmt.Printf("%-9s | %12d | %12.1f | %11d | %9s | %9s | %9s | %8s\n",
			load, j.Size(), float64(j.Size()-seed.Size())/float64(n), snap.Size(),
			m3wPercentile(lats, 0.50).Round(time.Millisecond), m3wPercentile(lats, 0.95).Round(time.Millisecond),
			m3wPercentile(lats, 0.99).Round(time.Millisecond), recover.Round(time.Millisecond))
		if err = s2.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestReceiptIndexConsistency(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	for i := 0; i < 200; i++ {
		keyedCommit(t, s, i)
	}
	if len(s.receiptIndex) != 200 || len(s.image.Receipts) != 200 {
		t.Fatalf("index/slice drift: index=%d receipts=%d", len(s.receiptIndex), len(s.image.Receipts))
	}
	// Index lookup must return the identical result as a slice scan would.
	if r, ok := s.receiptIndex[receiptKey("tenant/user/path", "k99")]; !ok || string(r.Result.Body) != `{"i":99}` {
		t.Fatalf("index lookup wrong: %+v", r)
	}
	must(t, s.Close())
	s = openTest(t, path, nil)
	if len(s.receiptIndex) != 200 {
		t.Fatalf("index not rebuilt on reopen: %d", len(s.receiptIndex))
	}
	if _, err := s.Commit(t.Context(), platform.Operation{Scope: "tenant/user/path", Key: "k42", PayloadDigest: "digest"}, nil); err != nil {
		t.Fatalf("index-based replay failed after reopen: %v", err)
	}
}
