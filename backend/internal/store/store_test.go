package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"

	"token-factory/internal/platform"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func openTest(t *testing.T, path string, hook platform.FaultHook) *Store {
	t.Helper()
	s, err := Open(path, hook)
	must(t, err)
	t.Cleanup(func() { must(t, s.Close()) })
	return s
}
func file(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	must(t, err)
	return b
}
func write(t *testing.T, path string, b []byte) { t.Helper(); must(t, os.WriteFile(path, b, 0600)) }
func dataPath(t *testing.T) string              { return filepath.Join(t.TempDir(), "state.json") }
func event(n uint64) platform.Event {
	return platform.Event{EventID: fmt.Sprint(n), Type: "MembershipChanged", SchemaVersion: 2, FactoryID: "factory-default", AggregateID: "member", TraceID: "trace", OccurredAt: "2026-12-27T00:00:00Z", Revision: n, Payload: json.RawMessage(`{"enabled":true}`)}
}

var op = platform.Operation{Scope: "tenant/user/path", Key: "test", PayloadDigest: "digest"}

func change(tx platform.Tx) (platform.Result, error) {
	tx.Identity().Factory.Name = "updated"
	tx.Emit(event(1))
	return platform.Result{Status: 201, Body: json.RawMessage(`{"ok":true}`)}, nil
}
func check(t *testing.T, s *Store, updated bool) {
	t.Helper()
	pending, err := s.Pending(1)
	must(t, err)
	if (s.current().Identity.Factory.Name == "updated") != updated || (len(pending) == 1) != updated || (len(s.image.Receipts) == 1) != updated {
		t.Fatal("inconsistent state, outbox or receipt")
	}
}
func TestT20Failures(t *testing.T) {
	for _, stage := range []platform.Stage{platform.BeforeAppend, platform.BeforeSync, platform.AfterSync} {
		t.Run(string(stage), func(t *testing.T) {
			path := dataPath(t)
			s := openTest(t, path, func(at platform.Stage) error {
				if at == stage {
					return os.ErrPermission
				}
				return nil
			})
			result, err := s.Commit(t.Context(), op, change)
			if err == nil || result.Status != 0 {
				t.Fatal("false success")
			}
			check(t, s, false)
			if stage == platform.AfterSync && s.Reset() == nil {
				t.Fatal("uncertain writer continued")
			}
			must(t, s.Close())
			s = openTest(t, path, nil)
			check(t, s, stage == platform.AfterSync)
			_, err = s.Commit(t.Context(), op, change)
			must(t, err)
			check(t, s, true)
		})
	}
}
func TestT20Crash(t *testing.T) {
	if p := os.Getenv("TF_CHILD_CRASH_PATH"); p != "" && os.Getenv("TF_CHILD_CRASH") == "yes" {
		s := openTest(t, p, func(at platform.Stage) error {
			if string(at) == os.Getenv("TF_CRASH_STAGE") {
				os.Exit(17)
			}
			return nil
		})
		_, _ = s.Commit(context.Background(), op, change)
		_ = s.Checkpoint()
		t.Fatal("hook missed")
	}
	for _, stage := range []platform.Stage{platform.BeforeAppend, platform.BeforeSync, platform.AfterSync, platform.BeforeRename} {
		t.Run(string(stage), func(t *testing.T) {
			path := dataPath(t)
			cmd := exec.Command(os.Args[0], "-test.run=^TestT20Crash$")
			cmd.Env = append(os.Environ(), "TF_CHILD_CRASH_PATH="+path, "TF_CHILD_CRASH=yes", "TF_CRASH_STAGE="+string(stage))
			var exit *exec.ExitError
			if !errors.As(cmd.Run(), &exit) || exit.ExitCode() != 17 {
				t.Fatal("child did not stop at sync")
			}
			s := openTest(t, path, nil)
			if stage == platform.BeforeAppend || stage == platform.BeforeSync {
				check(t, s, false)
				_, err := s.Commit(t.Context(), op, change)
				must(t, err)
			}
			check(t, s, true)
			r, err := s.Commit(t.Context(), op, nil)
			must(t, err)
			if r.Status != 201 || string(r.Body) != `{"ok":true}` {
				t.Fatal("wrong replay")
			}
			r.Body[0] = 'X'
			checkOp := op
			checkOp.PayloadDigest = "other"
			if _, err = s.Commit(t.Context(), checkOp, nil); !errors.Is(err, ErrIdempotencyConflict) {
				t.Fatal(err)
			}
			r, err = s.Commit(t.Context(), op, nil)
			must(t, err)
			if r.Body[0] != '{' {
				t.Fatal("receipt alias")
			}
		})
	}
}
func TestT20Snapshots(t *testing.T) {
	for _, both := range []bool{false, true} {
		path := dataPath(t)
		s := openTest(t, path, nil)
		must(t, s.Checkpoint())
		_, err := s.Commit(t.Context(), op, change)
		must(t, err)
		must(t, s.Checkpoint())
		must(t, s.Close())
		write(t, s.path(platform.SnapshotFile), []byte("bad"))
		if both {
			write(t, s.path(platform.PreviousFile), []byte("bad"))
		}
		write(t, s.path("snapshot.tmp"), []byte("partial"))
		journal := s.path(platform.JournalFile)
		raw := file(t, journal)
		write(t, journal, append(raw, []byte(`{"sequence":`)...))
		s = openTest(t, path, nil)
		check(t, s, true)
		if !bytes.Equal(raw, file(t, journal)) {
			t.Fatal("tail not repaired")
		}
		entries, err := os.ReadDir(s.path("quarantine"))
		must(t, err)
		if len(entries) < 3 {
			t.Fatal("no evidence")
		}
	}
}
func TestT20Rename(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, func(stage platform.Stage) error {
		if stage == platform.BeforeRename {
			return os.ErrPermission
		}
		return nil
	})
	before := file(t, s.path(platform.SnapshotFile))
	_, err := s.Commit(t.Context(), op, change)
	must(t, err)
	if s.Checkpoint() == nil || !bytes.Equal(before, file(t, s.path(platform.SnapshotFile))) {
		t.Fatal("replaced checkpoint")
	}
	must(t, s.Close())
	check(t, openTest(t, path, nil), true)
}
func TestT20Journal(t *testing.T) {
	for _, kind := range []string{"truncated", "corrupt", "duplicate", "reverse", "gap", "conflict", "unknown"} {
		t.Run(kind, func(t *testing.T) {
			path := dataPath(t)
			s := openTest(t, path, nil)
			_, err := s.Commit(t.Context(), op, change)
			must(t, err)
			must(t, s.Close())
			name := s.path(platform.JournalFile)
			raw := file(t, name)
			first, second, _ := bytes.Cut(raw, []byte{'\n'})
			switch kind {
			case "truncated":
				raw = raw[:len(raw)-5]
			case "corrupt":
				raw[20] ^= 1
			case "duplicate":
				raw = append(raw, second...)
			case "reverse":
				raw = append(append(bytes.Clone(second), first...), '\n')
			default:
				var c platform.Commit
				must(t, json.Unmarshal(second, &c))
				switch kind {
				case "gap":
					c.Sequence++
				case "conflict":
					c.Sequence--
				case "unknown":
					c.SchemaVersion++
				}
				c.Checksum = ""
				c.Checksum, err = digest(c)
				must(t, err)
				data, err := json.Marshal(c)
				must(t, err)
				raw = append(append(append(bytes.Clone(first), '\n'), data...), '\n')
			}
			write(t, name, raw)
			if kind == "duplicate" {
				check(t, openTest(t, path, nil), true)
				return
			}
			if _, err = New(path); err == nil {
				t.Fatal("accepted broken journal")
			}
			if !bytes.Equal(raw, file(t, name)) {
				t.Fatal("original changed")
			}
		})
	}
}
func TestT20Inbox(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	_, err := s.Commit(t.Context(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
		tx.Emit(event(1))
		tx.Emit(event(2))
		return platform.Result{}, nil
	})
	must(t, err)
	consume := func(id string) error {
		_, err := s.Commit(t.Context(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
			if tx.Accept(platform.Inbox{Consumer: "meter", EventID: id}) {
				tx.Identity().Factory.Revision++
			}
			return platform.Result{}, nil
		})
		return err
	}
	if !errors.Is(consume("2"), ErrRevisionGap) {
		t.Fatal("out of order")
	}
	must(t, consume("1"))
	must(t, s.Close())
	s = openTest(t, path, nil)
	must(t, consume("1"))
	must(t, consume("2"))
	must(t, consume("2"))
	if s.current().Identity.Factory.Revision != 2 {
		t.Fatal("duplicate posting")
	}
	pending, err := s.Pending(1)
	must(t, err)
	pending[0].Event.Payload[0] = '!'
	_, err = s.Commit(t.Context(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) { tx.Ack("1"); return platform.Result{}, nil })
	must(t, err)
	must(t, s.Close())
	s = openTest(t, path, nil)
	pending, err = s.Pending(10)
	must(t, err)
	if len(pending) != 1 || pending[0].Offset != 2 {
		t.Fatal("bad ack")
	}
}
func TestT20Isolation(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	if !s.Fresh() {
		t.Fatal("missing fresh flag")
	}
	if other, err := New(path); err == nil {
		other.Close()
		t.Fatal("second writer")
	}
	orig := s.current()
	s.Read(func(st *State) { st.Users[0].PasswordHash = "" })
	if s.Mutate(func(st *State) error { st.APIKeys = nil; return os.ErrInvalid }) == nil {
		t.Fatal("ignored error")
	}
	must(t, s.Mutate(func(st *State) error { st.Products = nil; return nil }))
	must(t, s.Close())
	s = openTest(t, path, nil)
	st := s.current()
	if s.Fresh() || len(st.Products) != 0 || st.Users[0].PasswordHash != orig.Users[0].PasswordHash || st.APIKeys[0].KeyHash != orig.APIKeys[0].KeyHash {
		t.Fatal("reseed or digest loss")
	}
}
func TestT20Legacy(t *testing.T) {
	path := dataPath(t)
	raw, err := encode(DefaultSeedState())
	must(t, err)
	write(t, path, raw)
	if _, err = New(path); !errors.Is(err, ErrLegacy) {
		t.Fatal(err)
	}
	st, err := ReadLegacy(path)
	must(t, err)
	entries, err := os.ReadDir(filepath.Dir(path))
	must(t, err)
	if len(entries) != 1 || !bytes.Equal(raw, file(t, path)) || st.Users[0].PasswordHash == "" {
		t.Fatal("legacy changed")
	}
	must(t, os.Rename(path, path+".tmp"))
	if _, err = New(path); err == nil {
		t.Fatal("seeded nonempty directory")
	}
}
func TestT20Concurrency(t *testing.T) {
	s := openTest(t, dataPath(t), nil)
	var group sync.WaitGroup
	for range 12 {
		group.Add(1)
		go func() {
			defer group.Done()
			s.Read(func(st *State) { st.Users = nil })
			_, err := s.Commit(t.Context(), op, change)
			if err != nil {
				t.Error(err)
			}
			_, _ = s.Pending(2)
		}()
	}
	group.Wait()
	check(t, s, true)
}
func TestT20Sensitive(t *testing.T) {
	s := openTest(t, dataPath(t), nil)
	for _, body := range []string{`{"nested":[{},{"api_key":"hidden"}]}`, `{"prompt":"hi"}`, `{"output":"hi"}`, `{"other":"sk-tf-secret-1234567"}`} {
		for _, emit := range []bool{true, false} {
			_, err := s.Commit(t.Context(), op, func(tx platform.Tx) (platform.Result, error) {
				if emit {
					e := event(1)
					e.Payload = []byte(body)
					tx.Emit(e)
					return platform.Result{}, nil
				}
				return platform.Result{Status: 201, Body: []byte(body)}, nil
			})
			if !errors.Is(err, ErrSensitive) {
				t.Fatal(err)
			}
		}
	}
	must(t, s.Mutate(func(st *State) error { st.Endpoints[0].Upstream.APIKey = "private-value"; return nil }))
	must(t, s.Checkpoint())
	for _, name := range []string{platform.JournalFile, platform.SnapshotFile} {
		data := file(t, s.path(name))
		for _, bad := range []string{"private-value", "demo-secret-key", DemoGuosenAPIKey} {
			if bytes.Contains(data, []byte(bad)) {
				t.Fatal("secret leaked")
			}
		}
	}
}

func TestT20Delivery(t *testing.T) {
	s := openTest(t, dataPath(t), nil)
	_, err := s.Commit(t.Context(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
		tx.Emit(event(1))
		tx.Emit(event(2))
		return platform.Result{}, nil
	})
	must(t, err)
	item := platform.Inbox{Consumer: "c", EventID: "2"}
	calls, queued := 0, 0
	err = s.Deliver(t.Context(), item, func(tx platform.Tx, e platform.Event) error {
		calls++
		tx.Identity().Factory.Revision++
		return os.ErrInvalid
	}, func(key platform.Inbox, err error) error {
		if key.EventID != "1" {
			t.Fatal("skipped revision")
		}
		queued++
		return nil
	})
	if err == nil || calls != 3 || queued != 1 || s.current().Identity.Factory.Revision != 0 {
		t.Fatal("failed application not rolled back")
	}
	apply := func(tx platform.Tx, e platform.Event) error {
		tx.Identity().Factory.Revision++
		if tx.Identity().Factory.Revision != e.Revision {
			t.Fatal("order")
		}
		return nil
	}
	must(t, s.Deliver(t.Context(), item, apply, nil))
	item.EventID = "1"
	must(t, s.Deliver(t.Context(), item, apply, nil))
	pending, err := s.Pending(10)
	must(t, err)
	if len(pending) != 0 || s.current().Identity.Factory.Revision != 2 {
		t.Fatal("drift")
	}
}

func TestT20AtomicLegacyEvent(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	id := s.current().APIKeys[0].ID
	revoke := func(st *State, tx platform.Tx) (platform.Result, error) {
		st.APIKeys[0].Status = "off"
		e := event(1)
		e.Type = "KeyRevoked"
		e.AggregateID = id
		e.Payload = []byte(`{"revoked":true}`)
		tx.Emit(e)
		return platform.Result{Status: 200, Body: e.Payload}, nil
	}
	_, err := s.CommitState(t.Context(), op, revoke)
	must(t, err)
	must(t, s.Close())
	s = openTest(t, path, nil)
	for _, n := range []uint64{1, 3} {
		_, err = s.Commit(t.Context(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
			tx.Identity().Factory.Name = "drift"
			e := event(n)
			e.AggregateID = id
			tx.Emit(e)
			return platform.Result{}, nil
		})
		if err == nil {
			t.Fatal("accepted duplicate or gap")
		}
	}
	pending, err := s.Pending(10)
	must(t, err)
	if len(pending) != 1 || pending[0].Event.Type != "KeyRevoked" || s.current().APIKeys[0].Status != "off" || s.current().Identity.Factory.Name == "drift" {
		t.Fatal("split mutation")
	}
}
