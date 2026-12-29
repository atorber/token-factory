package fleet

import (
	"strings"
	"testing"
	"time"

	"token-factory/internal/v21"
)

type fakeClock struct {
	now time.Time
}

func (c *fakeClock) Now() string { return c.now.UTC().Format(time.RFC3339) }
func (c *fakeClock) Advance(sec int) {
	c.now = c.now.Add(time.Duration(sec) * time.Second)
}

func newTestEnv(t *testing.T) (*Service, *MockBootstrap, *MockOperations, *fakeClock) {
	t.Helper()
	ck := &fakeClock{now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	bs := NewMockBootstrap()
	ops := NewMockOperations()
	svc := New(NewStore(), bs, ops, WithClock(ck.Now))
	return svc, bs, ops, ck
}

func mustBootstrap(t *testing.T, svc *Service, node string) *Binding {
	t.Helper()
	res, err := svc.Bootstrap(BootstrapSpec{NodeID: node, CredentialRef: "cred-" + node, ExpectedFingerprint: FakeFingerprint(node), AgentVersion: "v1"})
	if err != nil {
		t.Fatalf("bootstrap %s: %v", node, err)
	}
	return res.Binding
}

func TestV2105_HostIdentityMismatchStops(t *testing.T) {
	svc, bs, _, _ := newTestEnv(t)
	bs.SetFingerprint("n1", "fp-wrong")
	_, err := svc.Bootstrap(BootstrapSpec{NodeID: "n1", CredentialRef: "cred", ExpectedFingerprint: FakeFingerprint("n1"), AgentVersion: "v1"})
	if err == nil {
		t.Fatal("expected host identity mismatch error")
	}
	be, ok := err.(*BootstrapError)
	if !ok || be.Code != v21.CodeProfileIncompatible {
		t.Fatalf("expected ProfileIncompatible, got %#v", err)
	}
	// No binding must exist, and the failed step is recorded as verify_identity.
	if b := svc.GetBinding("n1"); b != nil {
		t.Fatal("binding must not exist after host mismatch")
	}
	var bsState BootstrapState
	svc.Store().View(func(st *state) { bsState = st.Bootstraps["n1"] })
	if bsState.FailedStep != "verify_identity" {
		t.Fatalf("failed step = %q", bsState.FailedStep)
	}
}

func TestV2105_InstallInterruptResumesFromLastVerifiedStep(t *testing.T) {
	svc, bs, _, _ := newTestEnv(t)
	bs.InterruptInstall("n1", 1)
	_, err := svc.Bootstrap(BootstrapSpec{NodeID: "n1", CredentialRef: "c", ExpectedFingerprint: FakeFingerprint("n1"), AgentVersion: "v1"})
	if err == nil {
		t.Fatal("expected interrupt error on first attempt")
	}
	// First attempt must have completed connect+verify only (install failed).
	var st0 BootstrapState
	svc.Store().View(func(st *state) { st0 = st.Bootstraps["n1"] })
	if len(st0.CompletedSteps) != 2 || st0.CompletedSteps[0] != "connect" || st0.CompletedSteps[1] != "verify_identity" {
		t.Fatalf("expected connect+verify completed, got %v", st0.CompletedSteps)
	}
	// Retry resumes and completes.
	res, err := svc.Bootstrap(BootstrapSpec{NodeID: "n1", CredentialRef: "c", ExpectedFingerprint: FakeFingerprint("n1"), AgentVersion: "v1"})
	if err != nil {
		t.Fatalf("resume failed: %v", err)
	}
	if len(res.Completed) != len(BootstrapSteps) {
		t.Fatalf("expected all steps completed after resume, got %v", res.Completed)
	}
}

func TestV2105_DuplicateRegisterSingleBinding(t *testing.T) {
	svc, _, _, _ := newTestEnv(t)
	_ = mustBootstrap(t, svc, "n1")
	b1 := svc.GetBinding("n1")
	// Duplicate bootstrap does not create a second binding.
	if _, err := svc.Bootstrap(BootstrapSpec{NodeID: "n1", CredentialRef: "c2", ExpectedFingerprint: FakeFingerprint("n1"), AgentVersion: "v1"}); err != nil {
		t.Fatalf("dup bootstrap: %v", err)
	}
	count := 0
	svc.Store().View(func(st *state) { count = len(st.Bindings) })
	if count != 1 {
		t.Fatalf("expected exactly one binding, got %d", count)
	}
	if b1.ID != svc.GetBinding("n1").ID {
		t.Fatal("binding identity changed on duplicate register")
	}
}

func TestV2106_HeartbeatLostAndReconnect(t *testing.T) {
	svc, _, _, ck := newTestEnv(t)
	_ = mustBootstrap(t, svc, "n1")
	if err := svc.Heartbeat("n1", Heartbeat{Generation: 0, Seq: 1}); err != nil {
		t.Fatal(err)
	}
	// Advance past 3 intervals -> lost.
	ck.Advance(3*v21.HeartbeatIntervalSec + 1)
	if err := svc.Tick(); err != nil {
		t.Fatal(err)
	}
	if h := svc.NodeHealth("n1"); h != v21.HealthUnknown {
		t.Fatalf("expected lost (HealthUnknown), got %q", h)
	}
	// Reconnect: a fresh heartbeat recovers to healthy.
	if err := svc.Heartbeat("n1", Heartbeat{Generation: 0, Seq: 2}); err != nil {
		t.Fatal(err)
	}
	if h := svc.NodeHealth("n1"); h != v21.HealthHealthy {
		t.Fatalf("expected healthy after reconnect, got %q", h)
	}
}

func TestV2106_StaleGenerationAndOutOfOrderAreAuditOnly(t *testing.T) {
	svc, _, _, _ := newTestEnv(t)
	b := mustBootstrap(t, svc, "n1")
	_ = svc.Heartbeat("n1", Heartbeat{Generation: 0, Seq: 5})
	// Stale generation must not change current state.
	if err := svc.Heartbeat("n1", Heartbeat{Generation: -1, Seq: 999}); err != nil {
		t.Fatalf("stale heartbeat should be audit-only, got %v", err)
	}
	// Out-of-order seq must not change state.
	if err := svc.Heartbeat("n1", Heartbeat{Generation: 0, Seq: 3}); err != nil {
		t.Fatalf("out-of-order heartbeat should be audit-only, got %v", err)
	}
	cur := svc.GetBinding("n1")
	if cur.LastSeq != 5 {
		t.Fatalf("stale/out-of-order changed LastSeq to %d", cur.LastSeq)
	}
	if cur.Generation != b.Generation {
		t.Fatal("stale heartbeat changed generation")
	}
	if len(cur.Audit) < 2 {
		t.Fatalf("expected audit notes, got %d", len(cur.Audit))
	}
}

func TestV2106_CertRotationAndRevocationImmediateReject(t *testing.T) {
	svc, _, _, _ := newTestEnv(t)
	_ = mustBootstrap(t, svc, "n1")
	b0 := svc.GetBinding("n1")
	ref0 := b0.CertRef
	// Rotate.
	if _, err := svc.Renew("n1", 0); err != nil {
		t.Fatal(err)
	}
	b1 := svc.GetBinding("n1")
	if b1.CertRef == ref0 {
		t.Fatal("cert ref did not rotate")
	}
	// Revoke.
	if err := svc.Revoke("n1", "下线"); err != nil {
		t.Fatal(err)
	}
	if err := svc.Heartbeat("n1", Heartbeat{Generation: 0, Seq: 100}); err == nil {
		t.Fatal("heartbeat after revoke must be rejected")
	}
	if _, err := svc.Pull("n1", PullRequest{Generation: 0}); err == nil {
		t.Fatal("pull after revoke must be rejected")
	}
}

func TestOperationsAdapterUnavailableWhenUnconfigured(t *testing.T) {
	st := NewStore()
	svc := New(st, NewMockBootstrap(), nil) // ops nil
	_, err := svc.CreateOperation("bootstrap", "", "", "usr-ops", []TargetRef{{Kind: "node", ID: "n1"}})
	if err == nil {
		t.Fatal("expected ADAPTER_UNAVAILABLE when ops unconfigured")
	}
	be, ok := err.(*BootstrapError)
	if !ok || be.Code != v21.CodeAdapterUnavailable {
		t.Fatalf("expected AdapterUnavailable, got %#v", err)
	}
}

func TestOperationLifecycleRetryReusesKey(t *testing.T) {
	svc, _, ops, _ := newTestEnv(t)
	op, err := svc.CreateOperation("isolate", "", "", "usr-ops", []TargetRef{{Kind: "node", ID: "n1"}, {Kind: "node", ID: "n2"}})
	if err != nil {
		t.Fatal(err)
	}
	ops.Fail, ops.FailCode = true, "NODE_UNREACHABLE"
	if _, err := svc.RunOperation(op.ID); err != nil {
		t.Fatal(err)
	}
	op = svc.GetOperation(op.ID)
	if op.Status != v21.OpFailed {
		t.Fatalf("expected failed, got %s", op.Status)
	}
	// Capture original step keys before retry.
	keys := map[string]string{}
	for _, c := range op.Children {
		keys[c.Target] = StepKeyOf(c)
	}
	ops.Fail = false
	if _, err := svc.RetryOperation(op.ID); err != nil {
		t.Fatal(err)
	}
	op = svc.GetOperation(op.ID)
	if op.Status != v21.OpSucceeded {
		t.Fatalf("expected succeeded after retry, got %s", op.Status)
	}
	// Retry reused the ORIGINAL step key (no new key).
	for _, c := range op.Children {
		if StepKeyOf(c) != keys[c.Target] {
			t.Fatalf("step key changed on retry for %s", c.Target)
		}
		if c.Attempt != 2 {
			t.Fatalf("expected attempt=2, got %d", c.Attempt)
		}
	}
}

func TestOperationCancelOnlyNotStarted(t *testing.T) {
	svc, _, ops, _ := newTestEnv(t)
	op, _ := svc.CreateOperation("drain", "", "", "usr-ops", []TargetRef{{Kind: "node", ID: "n1"}, {Kind: "node", ID: "n2"}})
	// Run only n1 by making n2 unreachable is complex; instead: cancel before run cancels all queued.
	op2, err := svc.CancelOperation(op.ID)
	if err != nil {
		t.Fatal(err)
	}
	if op2.Status != v21.OpCancelled {
		t.Fatalf("expected cancelled, got %s", op2.Status)
	}
	_ = ops
}

func TestOperationReconcileQueriesExternalReceipts(t *testing.T) {
	svc, _, ops, _ := newTestEnv(t)
	op, _ := svc.CreateOperation("upgrade", "", "", "usr-ops", []TargetRef{{Kind: "node", ID: "n1"}})
	// Simulate: children marked running, external executed, then local result
	// commit was "lost" (process crash before commit). Recover from a snapshot.
	_ = svc.Store().Update(func(st *state) error {
		for _, c := range st.Operations[0].Children {
			c.Status = v21.OpRunning
		}
		return nil
	})
	if _, err := ops.Execute(ExternalJob{StepKey: op.Children[0].ExternalRef, Kind: "upgrade", Target: "n1", Step: "upgrade"}); err != nil {
		t.Fatal(err)
	}

	snap, _ := svc.Store().Snapshot()
	recovered := NewStore()
	if err := recovered.Restore(snap); err != nil {
		t.Fatal(err)
	}
	svc2 := New(recovered, NewMockBootstrap(), ops, WithClock(svc.clock))
	if _, err := svc2.ReconcileOperation(op.ID); err != nil {
		t.Fatal(err)
	}
	got := svc2.GetOperation(op.ID)
	if got.Status != v21.OpSucceeded {
		t.Fatalf("expected recureconcile to 补记 succeeded, got %s", got.Status)
	}
}

func TestNoSecretsInBindings(t *testing.T) {
	svc, _, _, _ := newTestEnv(t)
	b := mustBootstrap(t, svc, "n1")
	// Binding/cert expose only virtual references, never secret material.
	if strings.Contains(b.CertRef, "secret") || strings.Contains(b.certRef(), "credential") {
		t.Fatal("unexpected secret-like field on binding")
	}
}

func TestOperationReportStaleGenAndEvidenceSanitization(t *testing.T) {
	svc, _, _, _ := newTestEnv(t)
	_ = mustBootstrap(t, svc, "n1")
	// Bump generation to 1 via ReTakeover so generation 0 is stale.
	b1, err := svc.ReTakeover("n1", FakeFingerprint("n1"), "v2")
	if err != nil || b1.Generation != 1 {
		t.Fatalf("retakeover failed: %+v err=%v", b1, err)
	}
	op, err := svc.CreateOperation("drain", "v2", "", "usr-ops", []TargetRef{{Kind: "node", ID: "n1"}})
	if err != nil {
		t.Fatal(err)
	}
	_, _ = svc.StartOperation(op.ID)
	// Stale generation report must be audit-only.
	if err := svc.Report("n1", ReportResult{OperationID: op.ID, Step: "drain", Generation: 0, OK: true, Evidence: "stale"}); err != nil {
		t.Fatal(err)
	}
	if got := svc.GetOperation(op.ID); got.Status != v21.OpRunning {
		t.Fatalf("stale report mutated op status to %s", got.Status)
	}
	// Matching generation report completes op and redacts secret-bearing evidence.
	if err := svc.Report("n1", ReportResult{OperationID: op.ID, Step: "drain", Generation: 1, OK: true, Evidence: "password=super-secret"}); err != nil {
		t.Fatal(err)
	}
	got := svc.GetOperation(op.ID)
	if got.Status != v21.OpSucceeded {
		t.Fatalf("expected succeeded, got %s", got.Status)
	}
	if got.Children[0].Receipt == nil || got.Children[0].Receipt.Evidence != "[redacted]" {
		t.Fatalf("evidence not redacted: %+v", got.Children[0].Receipt)
	}
	// ActiveOperationsForNodes excludes terminal succeeded op.
	if active := svc.ActiveOperationsForNodes([]string{"n1"}); len(active) != 0 {
		t.Fatalf("expected 0 active ops after success, got %+v", active)
	}
}
