//go:build m0

package m0

import (
	"path/filepath"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/metering"
	"token-factory/internal/store"
)

func abs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

// TestT20 covers single-writer transactions & recovery per M0-CONTRACTS:
// store.Open + four FaultHook injection points, corrupt double-snapshot,
// truncation, out-of-order/duplicate events, duplicate key, restart retry,
// committed-events recovery, no double-booking, no seed-overwrite, no
// success-on-failure.
//
// The frozen baseline has no append journal (commits.jsonl) and no store.Open;
// those sub-tests are pending track B. What is testable today against the legacy
// store and metering engine is asserted directly.
func TestT20(t *testing.T) {
	t.Run("metering_idempotent_no_double_bill", func(t *testing.T) {
		st := newStore(t, t.TempDir())
		m := metering.NewEngine(st)

		cashBefore := 0.0
		st.Read(func(s *store.State) {
			for _, tn := range s.Tenants {
				if tn.ID == "t-gx" {
					cashBefore = tn.CashAvailable
				}
			}
		})

		in := metering.RecordInput{
			RequestID: "req-qa-idem-1", TenantID: "t-gx", TenantName: "国信证券",
			Project: "QA 智能投研", APIKeyID: "k1", ProductID: "sku-general",
			ModelName: "Qwen3-32B", EndpointID: "ep-qw3-32-bj",
			// Large enough that the fēn-level (2-decimal) cash ledger moves.
			InputTokens: 1_000_000, OutputTokens: 1_000_000, Status: "success",
		}
		ev1, err := m.RecordUsage(in)
		if err != nil {
			t.Fatalf("first RecordUsage: %v", err)
		}
		ev2, err := m.RecordUsage(in)
		if err != nil {
			t.Fatalf("repeat RecordUsage: %v", err)
		}
		if ev1.ID != ev2.ID {
			t.Errorf("duplicate RequestID must return the original event, got %s vs %s", ev1.ID, ev2.ID)
		}

		var count int
		var cashAfter float64
		st.Read(func(s *store.State) {
			for _, u := range s.UsageEvents {
				if u.IdempotencyKey == "req-qa-idem-1" && !u.IsAdjustment {
					count++
				}
			}
			for _, tn := range s.Tenants {
				if tn.ID == "t-gx" {
					cashAfter = tn.CashAvailable
				}
			}
		})
		if count != 1 {
			t.Errorf("expected exactly 1 usage event for the idempotency key, got %d", count)
		}
		// Cash deducted exactly once (delta equals the single billable amount).
		if d := cashBefore - cashAfter; abs(d-ev1.BillableAmount) > 0.0005 {
			t.Errorf("cash deducted once expected delta %.6f, got %.6f", ev1.BillableAmount, d)
		}
	})

	t.Run("valid_snapshot_roundtrip_no_reseed", func(t *testing.T) {
		dir := t.TempDir()
		st := newStore(t, dir)
		if err := st.Mutate(func(s *store.State) error {
			s.Tenants = append(s.Tenants, domain.Tenant{ID: "qa-marker-1", Name: "QA 标记租户"})
			return nil
		}); err != nil {
			t.Fatalf("mutate: %v", err)
		}
		if err := st.Flush(); err != nil {
			t.Fatalf("flush: %v", err)
		}

		reloaded, err := store.New(filepath.Join(dir, "state.json"))
		if err != nil {
			t.Fatalf("reload: %v", err)
		}
		found := false
		reloaded.Read(func(s *store.State) {
			for _, tn := range s.Tenants {
				if tn.ID == "qa-marker-1" {
					found = true
				}
			}
			if len(s.Users) == 0 || len(s.Products) == 0 {
				t.Error("reloaded snapshot lost seed users/products")
			}
		})
		if !found {
			t.Error("committed marker lost on reload (unexpected reseed/overwrite)")
		}
	})

	t.Run("fresh_directory_seeds", func(t *testing.T) {
		st := newStore(t, t.TempDir())
		st.Read(func(s *store.State) {
			if len(s.Users) == 0 || len(s.Products) == 0 || len(s.Tenants) == 0 {
				t.Error("fresh directory must initialize seed")
			}
		})
	})

	t.Run("corrupt_snapshot_isolated_not_overwritten", pendingSkip(
		"pending B: store.Open must quarantine corrupt snapshots; legacy store.New reseeds and overwrites (gap listed in QA-PLAN)"))
	t.Run("write_failure_not_success", pendingSkip(
		"pending B: store.Mutate currently swallows saveLocked error returning nil (gap listed in QA-PLAN)"))
	t.Run("fault_hook_four_stages", pendingSkip(
		"pending B: store.Open(file, platform.FaultHook) + beforeAppend/beforeSync/afterSync/beforeRename not implemented"))
	t.Run("out_of_order_and_duplicate_events", pendingSkip(
		"pending B: commits.jsonl replay with out-of-order/duplicate/truncation detection not implemented"))
	t.Run("restart_retry_committed_recovery", pendingSkip(
		"pending B: snapshot checkpoint + journal replay recovery; legacy snapshot restore covered above"))
}
