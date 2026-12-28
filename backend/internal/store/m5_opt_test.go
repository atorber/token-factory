package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

func groupCmds(n int) []platform.M3Command {
	cmds := make([]platform.M3Command, 0, n)
	for i := 0; i < n; i++ {
		id := fmt.Sprintf("gr-%d", i)
		cmds = append(cmds, platform.M3Command{
			Operation: platform.Operation{Scope: "m5/group", Key: id, PayloadDigest: "d-" + id},
			Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
				m.Usages = append(m.Usages, domain.Usage{Metadata: domain.Metadata{ID: id}, UsageKey: id, RequestID: id})
				return platform.Result{Status: 201, Body: json.RawMessage(`{"id":"` + id + `"}`)}, nil
			},
		})
	}
	return cmds
}

func TestGroupCommitIdempotentAndReplay(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	res, err := s.CommitM3Group(t.Context(), groupCmds(3))
	must(t, err)
	if len(res) != 3 || res[2].Status != 201 || string(res[2].Body) != `{"id":"gr-2"}` {
		t.Fatalf("group results: %+v", res)
	}
	// Replay: same keys+digests return cached results without re-running Apply.
	called := 0
	replay := make([]platform.M3Command, 0, 3)
	for _, c := range groupCmds(3) {
		orig := c.Apply
		c.Apply = func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			called++
			return orig(m, tx)
		}
		replay = append(replay, c)
	}
	res, err = s.CommitM3Group(t.Context(), replay)
	must(t, err)
	if called != 0 || string(res[1].Body) != `{"id":"gr-1"}` {
		t.Fatalf("replay re-ran or wrong body: called=%d res=%+v", called, res)
	}
	// Payload-digest mismatch conflicts the whole group.
	bad := groupCmds(1)[0]
	bad.Operation.Key = "gr-1"
	bad.Operation.PayloadDigest = "other"
	if _, err = s.CommitM3Group(t.Context(), []platform.M3Command{bad}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("want conflict, got %v", err)
	}
	must(t, s.Close())
	// Reopen: all three commits, their receipts and replay semantics survive.
	s = openTest(t, path, nil)
	var usages int
	s.ReadM3(func(m domain.M3State) { usages = len(m.Usages) })
	if usages != 3 {
		t.Fatalf("group state lost across reopen: %d", usages)
	}
	called = 0
	res, err = s.CommitM3Group(t.Context(), replay)
	must(t, err)
	if called != 0 || string(res[0].Body) != `{"id":"gr-0"}` {
		t.Fatalf("group replay lost across reopen: called=%d res=%+v", called, res)
	}
}

// TestGroupCommitCrashRecovery kills a subprocess at each T20 stage during a
// group commit: BeforeAppend/BeforeSync leave the group uncommitted (no success
// reported, retry succeeds), AfterSync leaves the durable record recoverable with
// receipts + idempotent replay preserved.
func TestGroupCommitCrashRecovery(t *testing.T) {
	if p := os.Getenv("TF_GROUP_CRASH_PATH"); p != "" && os.Getenv("TF_GROUP_CRASH") == "yes" {
		s := openTest(t, p, func(at platform.Stage) error {
			if string(at) == os.Getenv("TF_GROUP_CRASH_STAGE") {
				os.Exit(17)
			}
			return nil
		})
		_, _ = s.CommitM3Group(context.Background(), groupCmds(3))
		t.Fatal("hook missed")
	}
	for _, stage := range []platform.Stage{platform.BeforeAppend, platform.BeforeSync, platform.AfterSync} {
		t.Run(string(stage), func(t *testing.T) {
			path := dataPath(t)
			cmd := exec.Command(os.Args[0], "-test.run=^TestGroupCommitCrashRecovery$")
			cmd.Env = append(os.Environ(),
				"TF_GROUP_CRASH=yes", "TF_GROUP_CRASH_PATH="+path, "TF_GROUP_CRASH_STAGE="+string(stage))
			var exit *exec.ExitError
			if !errors.As(cmd.Run(), &exit) || exit.ExitCode() != 17 {
				t.Fatal("child did not stop at group commit stage")
			}
			s := openTest(t, path, nil)
			committed := stage == platform.AfterSync
			var usages int
			s.ReadM3(func(m domain.M3State) { usages = len(m.Usages) })
			if (usages == 3) != committed {
				t.Fatalf("stage %s: usages=%d committed=%v", stage, usages, committed)
			}
			if committed {
				called := 0
				replay := make([]platform.M3Command, 0, 3)
				for _, c := range groupCmds(3) {
					orig := c.Apply
					c.Apply = func(m *domain.M3State, tx platform.Tx) (platform.Result, error) { called++; return orig(m, tx) }
					replay = append(replay, c)
				}
				res, err := s.CommitM3Group(t.Context(), replay)
				must(t, err)
				if called != 0 || len(res) != 3 || string(res[0].Body) != `{"id":"gr-0"}` {
					t.Fatalf("post-crash replay wrong: called=%d res=%+v", called, res)
				}
			} else {
				if _, err := s.CommitM3Group(t.Context(), groupCmds(3)); err != nil {
					t.Fatalf("retry after %s: %v", stage, err)
				}
			}
		})
	}
}

func TestGroupCommitFailureReportsNoSuccess(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, func(at platform.Stage) error {
		if at == platform.BeforeSync {
			return os.ErrPermission
		}
		return nil
	})
	if _, err := s.CommitM3Group(t.Context(), groupCmds(3)); err == nil {
		t.Fatal("group commit reported success despite write failure")
	}
	must(t, s.Close())
	s = openTest(t, path, nil)
	var usages int
	s.ReadM3(func(m domain.M3State) { usages = len(m.Usages) })
	if usages != 0 {
		t.Fatalf("failed group commit leaked state: %d", usages)
	}
	// Retrying the same keys after a clean restart succeeds.
	res, err := s.CommitM3Group(t.Context(), groupCmds(3))
	must(t, err)
	if len(res) != 3 || res[0].Status != 201 {
		t.Fatalf("retry results: %+v", res)
	}
}

func TestDeltaWriteAmplificationBounded(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	for i := 0; i < 200; i++ {
		id := fmt.Sprintf("wa-%d", i)
		_, err := s.CommitM3(t.Context(), platform.Operation{Scope: "m5/wa", Key: id, PayloadDigest: "d"}, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			m.Usages = append(m.Usages, domain.Usage{Metadata: domain.Metadata{ID: id}, UsageKey: id, RequestID: id, InputTokens: 100})
			return platform.Result{Status: 200, Body: json.RawMessage(`{}`)}, nil
		})
		must(t, err)
	}
	raw := file(t, s.path(platform.JournalFile))
	lines := strings.Split(strings.TrimRight(string(raw), "\n"), "\n")
	last := len(lines[len(lines)-1])
	stateLen := len(s.image.State)
	if stateLen < 10000 {
		t.Fatalf("state too small for write-amplification check: %d", stateLen)
	}
	if last*10 > stateLen {
		t.Fatalf("journal delta line %d B is not O(delta) vs state %d B", last, stateLen)
	}
	must(t, s.Close())
	s = openTest(t, path, nil)
	var usages int
	s.ReadM3(func(m domain.M3State) { usages = len(m.Usages) })
	if usages != 200 {
		t.Fatalf("delta recovery lost usages: %d", usages)
	}
}

// TestScrubKeepsLiveCredentialsButNotDisk verifies the in-place scrub used by the
// hot path still keeps process-local credentials in the live state while never
// persisting them to the journal or snapshot.
func TestScrubKeepsLiveCredentialsButNotDisk(t *testing.T) {
	path := dataPath(t)
	s := openTest(t, path, nil)
	keyedCommit(t, s, 0)
	var secret string
	s.Read(func(st *State) { secret = st.AdapterConfig.SecretKey })
	if secret != "demo-secret-key" {
		t.Fatalf("live state lost process-local credential: %q", secret)
	}
	for _, name := range []string{platform.JournalFile, platform.SnapshotFile} {
		if bytes.Contains(file(t, s.path(name)), []byte("demo-secret-key")) {
			t.Fatalf("credential leaked to %s", name)
		}
	}
}
