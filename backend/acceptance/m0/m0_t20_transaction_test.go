//go:build m0

package m0

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"token-factory/internal/platform"
	"token-factory/internal/store"
)

func openM0(t *testing.T, path string, hook platform.FaultHook) *store.Store {
	t.Helper()
	s, err := store.Open(path, hook)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	return s
}

func m0Path(t *testing.T) string { return filepath.Join(t.TempDir(), "state.json") }

func m0Event(id, agg string, rev uint64) platform.Event {
	return platform.Event{
		EventID: id, Type: "MembershipChanged", SchemaVersion: 2, FactoryID: domainDefaultFactory(),
		TenantID: "", AggregateID: agg, Revision: rev, OccurredAt: "2026-12-27T00:00:00Z",
		TraceID: "trace-qa", Payload: json.RawMessage(`{"enabled":true}`),
	}
}

func domainDefaultFactory() string { return "factory-default" }

// TestT20 verifies the single-writer store with real durable commits, four
// FaultHook injection points, corruption recovery, event ordering/dedupe,
// idempotency, seed boundaries and failure semantics.
func TestT20(t *testing.T) {
	t.Run("fresh_dir_seeds_and_second_writer_refused", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, nil)
		if !s.Fresh() {
			t.Fatal("fresh dir should set Fresh()")
		}
		s.Read(func(st *store.State) {
			if len(st.Users) == 0 || len(st.Products) == 0 {
				t.Error("fresh dir must seed default data")
			}
		})
		// Second writer on the same directory must be refused.
		if other, err := store.Open(path, nil); err == nil {
			_ = other.Close()
			t.Fatal("second writer must be refused")
		}
		_ = s.Close()
	})

	t.Run("fault_hooks_write_failure_not_success", func(t *testing.T) {
		for _, stage := range []platform.Stage{platform.BeforeAppend, platform.BeforeSync} {
			t.Run(string(stage), func(t *testing.T) {
				path := m0Path(t)
				fired := false
				s := openM0(t, path, func(at platform.Stage) error {
					if at == stage && !fired {
						fired = true
						return os.ErrPermission
					}
					return nil
				})
				op := platform.Operation{Scope: "qa/t20", Key: "k1", PayloadDigest: "d1"}
				res, err := s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
					tx.Identity().Factory.Name = "changed"
					tx.Emit(m0Event("e1", "agg", 1))
					return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
				})
				if err == nil || res.Status != 0 {
					t.Fatal("failed write must not report success")
				}
				s.Read(func(st *store.State) {
					if st.Identity.Factory.Name == "changed" {
						t.Error("failed write must not publish in-memory change")
					}
				})
				// Reopen: nothing committed.
				_ = s.Close()
				s = openM0(t, path, nil)
				s.Read(func(st *store.State) {
					if st.Identity.Factory.Name == "changed" {
						t.Error("failed write must not be durable")
					}
				})
				// Retry the same operation succeeds.
				res, err = s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
					tx.Identity().Factory.Name = "changed"
					tx.Emit(m0Event("e1", "agg", 1))
					return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
				})
				if err != nil || res.Status != http.StatusCreated {
					t.Fatalf("retry after write failure should succeed: %v %+v", err, res)
				}
				_ = s.Close()
			})
		}
	})

	t.Run("fault_after_sync_uncertain_then_recover_and_idempotent_replay", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, func(at platform.Stage) error {
			if at == platform.AfterSync {
				return os.ErrPermission
			}
			return nil
		})
		op := platform.Operation{Scope: "qa/t20", Key: "k2", PayloadDigest: "d2"}
		_, err := s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "after-sync"
			return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
		})
		if err == nil {
			t.Fatal("AfterSync fault must surface an error")
		}
		// The writer is halted until reopened; no further writes are accepted.
		if err := s.Mutate(func(st *store.State) error { return nil }); err == nil {
			t.Error("uncertain writer must refuse further writes")
		}
		_ = s.Close()

		// Reopen recovers the committed record from the journal.
		s = openM0(t, path, nil)
		s.Read(func(st *store.State) {
			if st.Identity.Factory.Name != "after-sync" {
				t.Error("committed AfterSync change should be recovered")
			}
		})
		// Replay returns the original receipt without re-running the callback.
		called := false
		res, err := s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
			called = true
			return platform.Result{Status: 500, Body: json.RawMessage(`{"bad":true}`)}, nil
		})
		if err != nil || called || res.Status != http.StatusCreated || string(res.Body) != `{"ok":true}` {
			t.Fatalf("replay should return original receipt without callback: err=%v called=%v res=%+v", err, called, res)
		}
		// Same key with different digest conflicts.
		conflict := op
		conflict.PayloadDigest = "other"
		if _, err := s.Commit(context.Background(), conflict, nil); !errors.Is(err, store.ErrIdempotencyConflict) {
			t.Errorf("same key different digest should conflict, got %v", err)
		}
		_ = s.Close()
	})

	t.Run("fault_before_rename_keeps_old_checkpoint_and_recovers", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, func(at platform.Stage) error {
			if at == platform.BeforeRename {
				return os.ErrPermission
			}
			return nil
		})
		snapBefore := fileBytes(t, filepath.Join(filepath.Dir(path), "m0", platform.SnapshotFile))
		_, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/t20", Key: "k3", PayloadDigest: "d3"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "before-rename"
			return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
		})
		if err != nil {
			t.Fatalf("commit should succeed (journal durable) before rename fault: %v", err)
		}
		if err := s.Checkpoint(); err == nil {
			t.Fatal("checkpoint should fail on BeforeRename")
		}
		if !bytes.Equal(snapBefore, fileBytes(t, filepath.Join(filepath.Dir(path), "m0", platform.SnapshotFile))) {
			t.Error("failed rename must not replace existing snapshot")
		}
		_ = s.Close()
		s = openM0(t, path, nil)
		s.Read(func(st *store.State) {
			if st.Identity.Factory.Name != "before-rename" {
				t.Error("change must recover from full journal")
			}
		})
		_ = s.Close()
	})

	t.Run("corrupt_double_snapshot_and_tail_isolated", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, nil)
		_, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/t20", Key: "k4", PayloadDigest: "d4"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "committed"
			tx.Emit(m0Event("e-corrupt", "agg", 1))
			return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := s.Checkpoint(); err != nil {
			t.Fatal(err)
		}
		_ = s.Close()

		m0dir := filepath.Join(filepath.Dir(path), "m0")
		if err := os.WriteFile(filepath.Join(m0dir, platform.SnapshotFile), []byte("bad"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(m0dir, platform.PreviousFile), []byte("bad"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(m0dir, "snapshot.tmp"), []byte("partial"), 0600); err != nil {
			t.Fatal(err)
		}
		journal := filepath.Join(m0dir, platform.JournalFile)
		good := fileBytes(t, journal)
		if err := os.WriteFile(journal, append(bytes.Clone(good), []byte(`{"sequence":`)...), 0600); err != nil {
			t.Fatal(err)
		}

		s = openM0(t, path, nil)
		s.Read(func(st *store.State) {
			if st.Identity.Factory.Name != "committed" {
				t.Error("must recover committed state despite corrupt snapshots")
			}
		})
		if !bytes.Equal(good, fileBytes(t, journal)) {
			t.Error("journal tail should be repaired to the committed prefix")
		}
		entries, err := os.ReadDir(filepath.Join(m0dir, "quarantine"))
		if err != nil || len(entries) < 3 {
			t.Errorf("corrupt evidence must be quarantined: %v count=%d", err, len(entries))
		}
		_ = s.Close()
	})

	t.Run("truncated_committed_journal_refused_without_overwrite", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, nil)
		_, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/t20", Key: "k5", PayloadDigest: "d5"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "truncated"
			return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
		})
		if err != nil {
			t.Fatal(err)
		}
		_ = s.Close()
		journal := filepath.Join(filepath.Dir(path), "m0", platform.JournalFile)
		raw := fileBytes(t, journal)
		broken := raw[:len(raw)-20]
		if err := os.WriteFile(journal, broken, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := store.Open(path, nil); err == nil {
			t.Fatal("truncated committed record must refuse to open")
		}
		if !bytes.Equal(broken, fileBytes(t, journal)) {
			t.Error("refused journal must be left untouched as evidence")
		}
	})

	t.Run("out_of_order_and_duplicate_events_rejected", func(t *testing.T) {
		s := openM0(t, m0Path(t), nil)
		// Revision gap: rev 2 with empty outbox.
		_, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/ev", Key: "gap", PayloadDigest: "g"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Emit(m0Event("e-gap", "agg", 2))
			return platform.Result{Status: 200, Body: json.RawMessage(`{}`)}, nil
		})
		if !errors.Is(err, store.ErrRevisionGap) {
			t.Errorf("rev 2 without rev 1 must be ErrRevisionGap, got %v", err)
		}
		// rev 1 succeeds.
		if _, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/ev", Key: "r1", PayloadDigest: "d"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Emit(m0Event("e1", "agg", 1))
			return platform.Result{Status: 200, Body: json.RawMessage(`{}`)}, nil
		}); err != nil {
			t.Fatalf("rev 1: %v", err)
		}
		// Duplicate event id rejected.
		_, err = s.Commit(context.Background(), platform.Operation{Scope: "qa/ev", Key: "dup", PayloadDigest: "d"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Emit(m0Event("e1", "agg", 2))
			return platform.Result{Status: 200, Body: json.RawMessage(`{}`)}, nil
		})
		if err == nil {
			t.Error("duplicate event id must be rejected")
		}
		// rev 2 and rev 3 in one commit succeed and keep offset order.
		if _, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/ev", Key: "r23", PayloadDigest: "d"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Emit(m0Event("e2", "agg", 2))
			tx.Emit(m0Event("e3", "agg", 3))
			return platform.Result{Status: 200, Body: json.RawMessage(`{}`)}, nil
		}); err != nil {
			t.Fatalf("rev 2,3: %v", err)
		}
		pending, err := s.Pending(10)
		if err != nil {
			t.Fatal(err)
		}
		if len(pending) != 3 {
			t.Fatalf("pending events = %d, want 3", len(pending))
		}
		for i, item := range pending {
			if item.Offset != uint64(i+1) || item.Event.EventID != []string{"e1", "e2", "e3"}[i] {
				t.Errorf("pending[%d] = offset %d id %s", i, item.Offset, item.Event.EventID)
			}
		}
		_ = s.Close()
	})

	t.Run("duplicate_journal_record_skipped_on_reopen", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, nil)
		if _, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/dupj", Key: "k", PayloadDigest: "d"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "dedupe"
			tx.Emit(m0Event("e1", "agg", 1))
			return platform.Result{Status: 201, Body: json.RawMessage(`{"ok":true}`)}, nil
		}); err != nil {
			t.Fatal(err)
		}
		_ = s.Close()
		journal := filepath.Join(filepath.Dir(path), "m0", platform.JournalFile)
		raw := fileBytes(t, journal)
		parts := bytes.Split(raw, []byte("\n"))
		// append duplicate copy of the last non-empty record line
		last := parts[len(parts)-2]
		if err := os.WriteFile(journal, append(bytes.Clone(raw), append(bytes.Clone(last), '\n')...), 0600); err != nil {
			t.Fatal(err)
		}
		s = openM0(t, path, nil)
		s.Read(func(st *store.State) {
			if st.Identity.Factory.Name != "dedupe" {
				t.Error("state should remain consistent after duplicate journal record")
			}
		})
		_ = s.Close()
	})

	t.Run("inbox_accept_order_and_dedupe", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, nil)
		if _, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/inbox", Key: "emit", PayloadDigest: "d"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Emit(m0Event("ev-1", "stream-a", 1))
			tx.Emit(m0Event("ev-2", "stream-a", 2))
			return platform.Result{Status: 200, Body: json.RawMessage(`{}`)}, nil
		}); err != nil {
			t.Fatal(err)
		}
		applied := 0
		consume := func(id string) error {
			_, err := s.Commit(context.Background(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
				if tx.Accept(platform.Inbox{Consumer: "qa-consumer", EventID: id}) {
					applied++
					tx.Identity().Factory.Revision++
				}
				return platform.Result{}, nil
			})
			return err
		}
		// Out-of-order consumption returns ErrRevisionGap and applies nothing.
		if err := consume("ev-2"); !errors.Is(err, store.ErrRevisionGap) {
			t.Fatalf("accept ev-2 before ev-1 should be ErrRevisionGap, got %v", err)
		}
		if applied != 0 {
			t.Fatalf("out-of-order accept must not apply, applied=%d", applied)
		}
		if err := consume("ev-1"); err != nil {
			t.Fatal(err)
		}
		if err := consume("ev-2"); err != nil {
			t.Fatal(err)
		}
		if err := consume("ev-2"); err != nil { // duplicate: accepted returns false, no error
			t.Fatal(err)
		}
		if applied != 2 {
			t.Errorf("duplicate inbox must not double-apply, applied=%d", applied)
		}
		_ = s.Close()
		// Duplicate acceptance persists as no-op after restart.
		s = openM0(t, path, nil)
		if err := consume("ev-2"); err != nil {
			t.Fatal(err)
		}
		if applied != 2 {
			t.Errorf("post-restart duplicate accept must be no-op, applied=%d", applied)
		}
		s.Read(func(st *store.State) {
			if st.Identity.Factory.Revision != 2 {
				t.Errorf("persisted revision = %d, want 2 (no duplicate posting)", st.Identity.Factory.Revision)
			}
		})
		_ = s.Close()
	})

	t.Run("duplicate_key_replay_and_receipt_isolation", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, nil)
		op := platform.Operation{Scope: "qa/idem", Key: "idem-1", PayloadDigest: "digest-1"}
		calls := 0
		fn := func(tx platform.Tx) (platform.Result, error) {
			calls++
			tx.Identity().Factory.Name = "idem"
			return platform.Result{Status: http.StatusCreated, Body: json.RawMessage(`{"ok":true}`)}, nil
		}
		r1, err := s.Commit(context.Background(), op, fn)
		if err != nil || r1.Status != http.StatusCreated {
			t.Fatalf("first commit: %v %+v", err, r1)
		}
		r2, err := s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
			t.Fatal("replay must skip the callback")
			return platform.Result{}, nil
		})
		if err != nil || r2.Status != r1.Status || string(r2.Body) != `{"ok":true}` {
			t.Fatalf("replay mismatch: %v %+v", err, r2)
		}
		// Mutating the returned body must not alias the stored receipt.
		r2.Body[0] = 'X'
		r3, _ := s.Commit(context.Background(), op, nil)
		if string(r3.Body) != `{"ok":true}` {
			t.Errorf("receipt body aliased: %s", r3.Body)
		}
		if calls != 1 {
			t.Errorf("callback ran %d times, want 1", calls)
		}
		_ = s.Close()
		// Replay survives restart.
		s = openM0(t, path, nil)
		r4, err := s.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
			t.Fatal("post-restart replay must skip callback")
			return platform.Result{}, nil
		})
		if err != nil || r4.Status != http.StatusCreated || string(r4.Body) != `{"ok":true}` {
			t.Fatalf("post-restart replay: %v %+v", err, r4)
		}
		_ = s.Close()
	})

	t.Run("no_seed_overwrite_and_rollback", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, nil)
		// Failing mutation must roll back in-memory state.
		if err := s.Mutate(func(st *store.State) error {
			st.Users = nil
			return os.ErrInvalid
		}); err == nil {
			t.Fatal("mutate error must propagate")
		}
		s.Read(func(st *store.State) {
			if len(st.Users) == 0 {
				t.Error("failed mutation must not leak state")
			}
		})
		// Failing Commit callback must not publish or advance.
		if _, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/rollback", Key: "k", PayloadDigest: "d"}, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "rolled-back"
			return platform.Result{}, os.ErrInvalid
		}); err == nil {
			t.Fatal("commit callback error must propagate")
		}
		// Successful mutation: remove products.
		if err := s.Mutate(func(st *store.State) error {
			st.Products = nil
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		_ = s.Close()
		// Reopen must not reseed products and must keep Fresh()=false.
		s = openM0(t, path, nil)
		if s.Fresh() {
			t.Error("reopened non-fresh store must not report Fresh")
		}
		s.Read(func(st *store.State) {
			if len(st.Products) != 0 {
				t.Error("existing state must not be overwritten by seed")
			}
			if len(st.Users) == 0 {
				t.Error("seed users should still be present")
			}
			if st.Identity.Factory.Name == "rolled-back" {
				t.Error("rolled-back commit must not persist")
			}
		})
		_ = s.Close()
	})

	t.Run("sensitive_data_guard_and_store_files_clean", func(t *testing.T) {
		path := m0Path(t)
		s := openM0(t, path, nil)
		for _, body := range []string{`{"api_key":"hidden"}`, `{"prompt":"hi"}`, `{"output":"hi"}`, `{"other":"sk-tf-secret-1234567"}`} {
			_, err := s.Commit(context.Background(), platform.Operation{Scope: "qa/sens", Key: "s-" + body, PayloadDigest: "d"}, func(tx platform.Tx) (platform.Result, error) {
				return platform.Result{Status: 201, Body: []byte(body)}, nil
			})
			if !errors.Is(err, store.ErrSensitive) {
				t.Errorf("sensitive body %s should be rejected, got %v", body, err)
			}
			_, err = s.Commit(context.Background(), platform.Operation{Scope: "qa/sens", Key: "e-" + body, PayloadDigest: "d"}, func(tx platform.Tx) (platform.Result, error) {
				e := m0Event("ev-sens-"+body, "agg-sens", 1)
				e.Payload = []byte(body)
				tx.Emit(e)
				return platform.Result{Status: 200, Body: json.RawMessage(`{}`)}, nil
			})
			if !errors.Is(err, store.ErrSensitive) {
				t.Errorf("sensitive event %s should be rejected, got %v", body, err)
			}
		}
		// Credentials in legacy state are never written to journal/snapshot.
		if err := s.Mutate(func(st *store.State) error {
			if len(st.Endpoints) > 0 {
				st.Endpoints[0].Upstream.APIKey = "private-upstream-value"
			}
			st.AdapterConfig.SecretKey = "demo-secret-key"
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if err := s.Checkpoint(); err != nil {
			t.Fatal(err)
		}
		m0dir := filepath.Join(filepath.Dir(path), "m0")
		for _, name := range []string{platform.JournalFile, platform.SnapshotFile} {
			data := fileBytes(t, filepath.Join(m0dir, name))
			for _, bad := range []string{"private-upstream-value", "demo-secret-key", store.DemoGuosenAPIKey} {
				if bytes.Contains(data, []byte(bad)) {
					t.Errorf("%s leaked %q", name, bad)
				}
			}
		}
		_ = s.Close()
	})

	t.Run("legacy_state_boundary_readonly_no_upgrade", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "state.json")
		legacy := []byte(`{"users":[{"id":"u1","passwordHash":"h1"}],"products":[{"id":"p1"}],"objects":[]}`)
		if err := os.WriteFile(path, legacy, 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(dir, "objects"), 0700); err != nil {
			t.Fatal(err)
		}
		if _, err := store.Open(path, nil); !errors.Is(err, store.ErrLegacy) {
			t.Fatalf("legacy state.json must be refused with ErrLegacy, got %v", err)
		}
		if !bytes.Equal(legacy, fileBytes(t, path)) {
			t.Error("legacy state.json must not be modified")
		}
		if _, err := os.Stat(filepath.Join(dir, "m0")); !os.IsNotExist(err) {
			t.Error("legacy dir must not be silently upgraded to m0/")
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 2 {
			t.Errorf("unexpected entries created in legacy dir: %v", entries)
		}
		// ReadLegacy is read-only and does not touch the file.
		if _, err := store.ReadLegacy(path); err != nil {
			t.Errorf("ReadLegacy should parse the legacy sample: %v", err)
		}
		if !bytes.Equal(legacy, fileBytes(t, path)) {
			t.Error("ReadLegacy must be read-only")
		}
		// A non-empty directory without state.json also refuses to seed.
		dir2 := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir2, "unrelated.txt"), []byte("x"), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := store.Open(filepath.Join(dir2, "state.json"), nil); err == nil {
			t.Fatal("non-empty dir without m0 must refuse to seed")
		}
		if strings.Contains(strings.Join(mustReadDirNames(t, dir2), ","), "m0") {
			t.Error("refusing non-empty dir must not create m0/")
		}
	})
}

func mustReadDirNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}
