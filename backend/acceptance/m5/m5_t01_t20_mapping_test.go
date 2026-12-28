//go:build m5

package m5

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/migration"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// TestM5T01EndToEndSpotCheck is the M5 end-to-end spot check for T01: the
// three commercial specs normalize to the same dual-dimension demand
// (50,000 input / 10,000 output) and quote simulation is read-only.
func TestM5T01EndToEndSpotCheck(t *testing.T) {
	e := newM5Env(t)
	seedM5Capacity(t, e.st)

	inputs := []map[string]any{
		{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
		{"kind": "ratio", "outputTps": 10000, "ioRatio": "5:1"},
		{"kind": "units", "units": 10, "unitInputTps": 5000, "unitOutputTps": 1000},
	}
	for i, in := range inputs {
		rec := doAPI(t, e, http.MethodPost, "/api/v2/requirements/normalize", m5CommerceSubj, "norm-"+itoaU64(uint64(i)), map[string]any{"source": in})
		if rec.Code != http.StatusOK {
			t.Fatalf("normalize %d: %d %s", i, rec.Code, rec.Body.String())
		}
		var spec domain.ServiceSpec
		if err := json.Unmarshal(rec.Body.Bytes(), &spec); err != nil {
			t.Fatalf("decode spec %d: %v", i, err)
		}
		if spec.InputTps != 50000 || spec.OutputTps != 10000 {
			t.Fatalf("spec %d = (%d,%d), want (50000,10000)", i, spec.InputTps, spec.OutputTps)
		}
		if spec.Derivation != in["kind"] || spec.RuleVersion == "" {
			t.Fatalf("spec %d missing derivation/ruleVersion: %+v", i, spec)
		}
	}

	// Fixtures for the read-only quote simulation (customers/prices/requirements
	// created via the real HTTP surface).
	rec := doAPI(t, e, http.MethodPost, "/api/v2/customers", m5CommerceSubj, "t01-cus", map[string]any{
		"name": "T01客户", "channel": "外部企业", "tenantId": "t-t01", "salesId": m5CommerceSubj, "reason": "r",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("customer: %d %s", rec.Code, rec.Body.String())
	}
	cus := decodeMap(t, rec)["id"].(string)
	rec = doAPI(t, e, http.MethodPost, "/api/v2/prices", m5CommerceSubj, "t01-price", map[string]any{
		"skuCode": "sku-1", "version": "p1",
		"rules":  []map[string]any{{"kind": "standard", "inputRate": "0.40", "hitRate": "0.04", "outputRate": "0.60"}},
		"reason": "price",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("price: %d %s", rec.Code, rec.Body.String())
	}
	priceID := decodeMap(t, rec)["id"].(string)
	rec = doAPI(t, e, http.MethodPost, "/api/v2/requirements", m5CommerceSubj, "t01-req", map[string]any{
		"customerId":  cus,
		"source":      map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
		"constraints": map[string]any{"sla": "99.9%", "windowStart": "2026-01-01T00:00:00Z", "windowEnd": "2026-01-01T01:00:00Z"},
		"reason":      "req",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("requirement: %d %s", rec.Code, rec.Body.String())
	}
	reqID := decodeMap(t, rec)["id"].(string)

	var before domain.M2State
	e.st.ReadM2(func(s domain.M2State) { before = s })
	rec = doAPI(t, e, http.MethodPost, "/api/v2/quotes/simulate", m5CommerceSubj, "t01-sim", map[string]any{
		"requirementId": reqID, "priceBaseId": priceID,
		"from": "2026-01-01T00:00:00Z", "to": "2026-01-01T01:00:00Z",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("simulate: %d %s", rec.Code, rec.Body.String())
	}
	var sim struct {
		Scenarios []domain.QuoteScenario `json:"scenarios"`
		InputTps  int64                  `json:"inputTps"`
		OutputTps int64                  `json:"outputTps"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &sim); err != nil {
		t.Fatal(err)
	}
	if len(sim.Scenarios) != 3 || sim.InputTps != 50000 || sim.OutputTps != 10000 {
		t.Fatalf("simulate scenarios=%d (%d,%d), want 3/(50000,10000)", len(sim.Scenarios), sim.InputTps, sim.OutputTps)
	}
	kinds := map[string]bool{}
	for _, s := range sim.Scenarios {
		kinds[s.Kind] = true
	}
	for _, want := range []string{"economic", "conservative", "stress"} {
		if !kinds[want] {
			t.Fatalf("simulate missing scenario %q", want)
		}
	}
	var after domain.M2State
	e.st.ReadM2(func(s domain.M2State) { after = s })
	if len(after.Quotes) != len(before.Quotes) || len(after.CapacitySlices) != len(before.CapacitySlices) || len(after.Reservations) != len(before.Reservations) {
		t.Fatalf("simulate persisted state: quotes %d→%d slices %d→%d reservations %d→%d",
			len(before.Quotes), len(after.Quotes), len(before.CapacitySlices), len(after.CapacitySlices), len(before.Reservations), len(after.Reservations))
	}
}

// TestM5T17RoleRevocationSpotCheck verifies T17's role-revocation immediate
// effect on the M5 baseline (independent from M0's full T17 suite).
func TestM5T17RoleRevocationSpotCheck(t *testing.T) {
	e := newM5Env(t)
	seedM5Fixtures(t, e.st, m5RawKey)
	if r := doAPI(t, e, http.MethodGet, "/api/v2/accounts/acct-open/ledger", m5FinanceSubj, "", nil); r.Code != http.StatusOK {
		t.Fatalf("finance ledger before revoke: %d %s", r.Code, r.Body.String())
	}
	if err := e.st.Mutate(func(s *store.State) error {
		grants := s.Identity.Grants[:0]
		for _, g := range s.Identity.Grants {
			if g.Subject == m5FinanceSubj && g.Action == "account.read" {
				continue
			}
			grants = append(grants, g)
		}
		s.Identity.Grants = grants
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if r := doAPI(t, e, http.MethodGet, "/api/v2/accounts/acct-open/ledger", m5FinanceSubj, "", nil); r.Code != http.StatusForbidden {
		t.Fatalf("finance ledger after revoke: %d %s, want 403 (role revocation immediate)", r.Code, r.Body.String())
	}
	// The same identity cannot read another tenant's resources via status tokens.
	if r := doAPI(t, e, http.MethodGet, "/api/v2/accounts/acct-open/ledger", m5AdminSubj, "", nil); r.Code != http.StatusForbidden {
		t.Fatalf("admin must not implicitly read account ledger: %d %s", r.Code, r.Body.String())
	}
}

// TestM5T20CrashRecoveryAndLegacyReadOnlySpotCheck verifies T20 on the M5
// baseline: write failure is never success, after-sync uncertainty recovers via
// reopen, corrupt snapshots + journal tail are quarantined and committed state
// is recovered, duplicate/out-of-order events are rejected, second writer is
// refused, and a legacy single-file state.json is opened read-only (ErrLegacy,
// byte-identical) with migrate apply refused and zero output writes.
func TestM5T20CrashRecoveryAndLegacyReadOnlySpotCheck(t *testing.T) {
	t.Run("fresh_second_writer_refused", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "state.json")
		s, err := store.Open(path, nil)
		if err != nil {
			t.Fatal(err)
		}
		if !s.Fresh() {
			t.Fatal("new dir must be Fresh()")
		}
		if other, err := store.Open(path, nil); err == nil {
			_ = other.Close()
			t.Fatal("second process writer must be refused")
		}
		_ = s.Close()
	})

	t.Run("write_failure_never_success_and_retry", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "state.json")
		fired := false
		s, err := store.Open(path, func(at platform.Stage) error {
			if at == platform.BeforeAppend && !fired {
				fired = true
				return os.ErrPermission
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		op := platform.Operation{Scope: "qa/m5/t20", Key: "k1", PayloadDigest: "d1"}
		res, err := s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "changed"
			return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
		})
		if err == nil || res.Status != 0 {
			t.Fatalf("failed write reported success: err=%v res=%+v", err, res)
		}
		s.Read(func(st *store.State) {
			if st.Identity.Factory.Name == "changed" {
				t.Fatal("failed write leaked into in-memory state")
			}
		})
		_ = s.Close()
		s, err = store.Open(path, nil)
		if err != nil {
			t.Fatal(err)
		}
		s.Read(func(st *store.State) {
			if st.Identity.Factory.Name == "changed" {
				t.Fatal("failed write became durable")
			}
		})
		res, err = s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "changed"
			return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
		})
		if err != nil || res.Status != http.StatusCreated {
			t.Fatalf("retry after failed write: %v %+v", err, res)
		}
		_ = s.Close()
	})

	t.Run("after_sync_uncertain_recovers_and_replays", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "state.json")
		s, err := store.Open(path, func(at platform.Stage) error {
			if at == platform.AfterSync {
				return os.ErrPermission
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		op := platform.Operation{Scope: "qa/m5/t20", Key: "k2", PayloadDigest: "d2"}
		if _, err := s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "after-sync"
			return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
		}); err == nil {
			t.Fatal("AfterSync fault must surface error")
		}
		if err := s.Mutate(func(*store.State) error { return nil }); err == nil {
			t.Fatal("uncertain writer must refuse further writes")
		}
		_ = s.Close()
		s, err = store.Open(path, nil)
		if err != nil {
			t.Fatal(err)
		}
		s.Read(func(st *store.State) {
			if st.Identity.Factory.Name != "after-sync" {
				t.Fatalf("reopen did not recover committed after-sync state: %q", st.Identity.Factory.Name)
			}
		})
		called := false
		res, err := s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
			called = true
			return platform.Result{Status: 500, Body: json.RawMessage(`{"bad":true}`)}, nil
		})
		if err != nil || called || res.Status != http.StatusCreated || string(res.Body) != `{"ok":true}` {
			t.Fatalf("idempotent replay wrong: err=%v called=%v res=%+v", err, called, res)
		}
		conflict := op
		conflict.PayloadDigest = "other"
		if _, err := s.Commit(context.Background(), conflict, nil); !errors.Is(err, store.ErrIdempotencyConflict) {
			t.Fatalf("same key different digest should conflict: %v", err)
		}
		_ = s.Close()
	})

	t.Run("corrupt_snapshot_and_tail_quarantined", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "state.json")
		s, err := store.Open(path, nil)
		if err != nil {
			t.Fatal(err)
		}
		ev := func(id, agg string, rev uint64) platform.Event {
			return platform.Event{EventID: id, Type: "MembershipChanged", SchemaVersion: platform.SchemaVersion, FactoryID: domain.DefaultFactoryID, AggregateID: agg, Revision: rev, OccurredAt: "2026-12-28T00:00:00Z", TraceID: "trace", Payload: json.RawMessage(`{"enabled":true}`)}
		}
		if _, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/m5/t20", Key: "k4", PayloadDigest: "d4"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "committed"
			tx.Emit(ev("e-corrupt", "agg", 1))
			return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
		}); err != nil {
			t.Fatal(err)
		}
		if err := s.Checkpoint(); err != nil {
			t.Fatal(err)
		}
		_ = s.Close()
		m0dir := filepath.Join(filepath.Dir(path), "m0")
		must := func(err error) {
			t.Helper()
			if err != nil {
				t.Fatal(err)
			}
		}
		must(os.WriteFile(filepath.Join(m0dir, platform.SnapshotFile), []byte("bad"), 0600))
		must(os.WriteFile(filepath.Join(m0dir, platform.PreviousFile), []byte("bad"), 0600))
		must(os.WriteFile(filepath.Join(m0dir, "snapshot.tmp"), []byte("partial"), 0600))
		journal := filepath.Join(m0dir, platform.JournalFile)
		good, err := os.ReadFile(journal)
		must(err)
		must(os.WriteFile(journal, append(bytes.Clone(good), []byte(`{"sequence":`)...), 0600))

		s, err = store.Open(path, nil)
		must(err)
		s.Read(func(st *store.State) {
			if st.Identity.Factory.Name != "committed" {
				t.Fatalf("committed state not recovered: %q", st.Identity.Factory.Name)
			}
		})
		repaired, err := os.ReadFile(journal)
		must(err)
		if !bytes.Equal(good, repaired) {
			t.Fatal("journal tail was not repaired to committed prefix")
		}
		entries, err := os.ReadDir(filepath.Join(m0dir, "quarantine"))
		if err != nil || len(entries) < 3 {
			t.Fatalf("corrupt evidence not quarantined: err=%v count=%d", err, len(entries))
		}
		// Duplicate / out-of-order events rejected after recovery.
		if _, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/m5/ev", Key: "dup", PayloadDigest: "d"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Emit(ev("e-duplicate", "agg", 1))
			return platform.Result{Status: 200, Body: json.RawMessage(`{}`)}, nil
		}); err == nil {
			t.Fatal("duplicate event id / revision must be rejected")
		}
		_ = s.Close()
	})

	t.Run("legacy_state_readonly_and_apply_refused", func(t *testing.T) {
		src := filepath.Join(t.TempDir(), "legacy")
		if err := os.MkdirAll(src, 0o755); err != nil {
			t.Fatal(err)
		}
		legacy := map[string]any{
			"tenants":   []any{map[string]any{"id": "t-gx", "name": "示例租户"}},
			"users":     []any{map[string]any{"id": "usr-ops-1", "username": "admin", "role": "platform_admin", "status": "active"}},
			"products":  []any{map[string]any{"id": "sku-excl", "code": "tf-excl", "status": "on"}},
			"apiKeys":   []any{},
			"orders":    []any{},
			"bills":     []any{},
			"invoices":  []any{},
			"ledger":    []any{},
			"packages":  []any{},
			"contracts": []any{},
			"batches":   []any{},
		}
		b, _ := json.MarshalIndent(legacy, "", "  ")
		if err := os.WriteFile(filepath.Join(src, "state.json"), b, 0o644); err != nil {
			t.Fatal(err)
		}
		before := hashTree(t, src)

		// store.Open must refuse with ErrLegacy and leave the source untouched.
		if _, err := store.Open(filepath.Join(src, "state.json"), nil); !errors.Is(err, store.ErrLegacy) {
			t.Fatalf("store.Open on legacy state: err=%v, want ErrLegacy", err)
		}
		if msg, same := sameTree(before, hashTree(t, src)); !same {
			t.Fatalf("legacy open modified source: %s", msg)
		}

		// migrate apply is refused in M0/M5 and creates no output.
		out := filepath.Join(t.TempDir(), "out")
		_, err := migration.New().Run(context.Background(), "apply", src, out)
		if err == nil || !strings.Contains(err.Error(), "禁止 apply") {
			t.Fatalf("migration apply must be refused, got %v", err)
		}
		if _, statErr := os.Stat(out); statErr == nil {
			t.Fatal("refused apply must not create output dir")
		}
		if msg, same := sameTree(before, hashTree(t, src)); !same {
			t.Fatalf("migration apply attempt modified source: %s", msg)
		}
	})
}

func hashTree(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(dir, path)
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(b)
		out[filepath.ToSlash(rel)] = hex.EncodeToString(sum[:])
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func sameTree(a, b map[string]string) (string, bool) {
	if len(a) != len(b) {
		return "file count changed", false
	}
	var keys []string
	for k := range a {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if b[k] != a[k] {
			return "file changed: " + k, false
		}
	}
	return "", true
}
