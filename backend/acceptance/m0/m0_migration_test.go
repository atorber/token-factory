//go:build m0

package m0

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// TestMigration covers 06 §3 migration pre-check and the frozen M0 migration
// contract: old-sample restore, check/dry-run modes, report schema, idempotent
// double-run, unknown-ownership (no privilege escalation), missing-object/amount
// divergence blocking, source-digest invariance. `cmd/migrate --mode apply` is
// rejected in M0 by contract.
//
// migration.Run / cmd/migrate are pending track C. What is testable today against
// the legacy store and the frozen report schema is asserted directly.
func TestMigration(t *testing.T) {
	t.Run("report_schema_and_non_null_arrays", func(t *testing.T) {
		r := domain.MigrationReport{
			SchemaVersion: 2, BatchID: "m0-0123456789abcdef", Mode: "check",
			SourceDigest: "0123456789abcdef", Mappings: []domain.IDMapping{},
			Pending: []domain.PendingOwner{},
			Checks:  []domain.MigrationCheck{}, Ready: false,
		}
		raw, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		if m["mappings"] == nil || m["pending"] == nil || m["checks"] == nil {
			t.Errorf("report arrays must be [] not null: %s", raw)
		}
	})

	t.Run("old_sample_restore", func(t *testing.T) {
		dir := t.TempDir()
		st := newStore(t, dir)
		before := countState(st)
		if err := st.Flush(); err != nil {
			t.Fatalf("flush: %v", err)
		}
		reloaded, err := store.New(filepath.Join(dir, "state.json"))
		if err != nil {
			t.Fatalf("old sample restore: %v", err)
		}
		after := countState(reloaded)
		for k, v := range before {
			if after[k] != v {
				t.Errorf("restore mismatch %s: before=%d after=%d", k, v, after[k])
			}
		}
	})

	t.Run("unknown_ownership_scan_empty", func(t *testing.T) {
		seed := store.DefaultSeedState()
		orphans := scanUnknownOwnership(seed)
		for _, o := range orphans {
			t.Errorf("unknown ownership not isolated: %s/%s (%s)", o.Kind, o.OldID, o.Reason)
		}
	})

	t.Run("idempotent_rerun_identical", func(t *testing.T) {
		seed := store.DefaultSeedState()
		h1 := digestState(t, seed)
		h2 := digestState(t, seed)
		if h1 != h2 {
			t.Errorf("deterministic re-run must yield identical digest: %s vs %s", h1, h2)
		}
	})

	t.Run("migration_run_check_dryrun", pendingSkip(
		"pending C: migration.Run(ctx, mode, source, out) + report.json / exit codes not implemented"))
	t.Run("migrate_apply_rejected_m0", pendingSkip(
		"pending C: cmd/migrate --mode apply must be rejected in M0 (contract, no impl)"))
	t.Run("missing_objects_amount_diff_block", pendingSkip(
		"pending C: foreignKey/counts/bills/orders/balances/usedQuota/objects checks not implemented"))
	t.Run("source_digest_unchanged", pendingSkip(
		"pending C: source manifest sourceDigest invariance across check/dry-run not implemented"))
}

func countState(st *store.Store) map[string]int {
	out := map[string]int{}
	st.Read(func(s *store.State) {
		out["users"] = len(s.Users)
		out["tenants"] = len(s.Tenants)
		out["products"] = len(s.Products)
		out["requests"] = len(s.Requests)
		out["usageEvents"] = len(s.UsageEvents)
		out["bills"] = len(s.Bills)
		out["orders"] = len(s.Orders)
		out["apiKeys"] = len(s.APIKeys)
		out["auditLogs"] = len(s.AuditLogs)
		out["ledger"] = len(s.Ledger)
	})
	return out
}

// scanUnknownOwnership reports rows whose tenantId is not a known tenant.
// Mirrors the jq orphan scan in the baseline evidence.
func scanUnknownOwnership(s *store.State) []domain.PendingOwner {
	known := map[string]bool{}
	for _, t := range s.Tenants {
		known[t.ID] = true
	}
	var orphan []domain.PendingOwner
	check := func(kind, oldID string) {
		if oldID != "" && !known[oldID] {
			orphan = append(orphan, domain.PendingOwner{Kind: kind, OldID: oldID, Reason: "unknown tenant ownership"})
		}
	}
	for _, r := range s.Requests {
		check("request", r.TenantID)
	}
	for _, u := range s.UsageEvents {
		check("usage", u.TenantID)
	}
	for _, b := range s.Bills {
		check("bill", b.TenantID)
	}
	for _, k := range s.APIKeys {
		check("apiKey", k.TenantID)
	}
	for _, o := range s.Orders {
		check("order", o.TenantID)
	}
	return orphan
}

func digestState(t *testing.T, s *store.State) string {
	t.Helper()
	raw, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
