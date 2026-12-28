//go:build c

package c

import (
	"strings"
	"sync"
	"testing"
	"time"

	"token-factory/internal/fleet"
	"token-factory/internal/v21"
)

// ---------- V21-05 BootstrapAdapter fault injection ----------

func TestV2105Bootstrap_D3(t *testing.T) {
	fSvc, boot, _, _, _ := newServices(t)

	// 主机身份不符：停止并要求核对，禁止自动信任新指纹。
	boot.SetFingerprint("n1", "fp-evil")
	if _, err := fSvc.Bootstrap(fleet.BootstrapSpec{NodeID: "n1", CredentialRef: "cred", ExpectedFingerprint: fleet.FakeFingerprint("n1"), AgentVersion: "v1"}); err == nil {
		t.Fatal("host mismatch must stop")
	}
	if fSvc.GetBinding("n1") != nil {
		t.Fatal("no binding after host mismatch")
	}
	// 人工核对后接管成功。
	boot.SetFingerprint("n1", fleet.FakeFingerprint("n1"))
	if _, err := fSvc.Bootstrap(fleet.BootstrapSpec{NodeID: "n1", CredentialRef: "cred", ExpectedFingerprint: fleet.FakeFingerprint("n1"), AgentVersion: "v1"}); err != nil {
		t.Fatalf("bootstrap after manual verify: %v", err)
	}

	// 安装中断：从最后核实步骤继续。
	boot.InterruptInstall("n2", 1)
	if _, err := fSvc.Bootstrap(fleet.BootstrapSpec{NodeID: "n2", CredentialRef: "c", ExpectedFingerprint: fleet.FakeFingerprint("n2"), AgentVersion: "v1"}); err == nil {
		t.Fatal("expected install interruption")
	}
	if _, err := fSvc.Bootstrap(fleet.BootstrapSpec{NodeID: "n2", CredentialRef: "c", ExpectedFingerprint: fleet.FakeFingerprint("n2"), AgentVersion: "v1"}); err != nil {
		t.Fatalf("resume from last verified step: %v", err)
	}

	// 重复注册：仅一个有效绑定，身份不变。
	first := fSvc.GetBinding("n2")
	if _, err := fSvc.Bootstrap(fleet.BootstrapSpec{NodeID: "n2", CredentialRef: "c2", ExpectedFingerprint: fleet.FakeFingerprint("n2"), AgentVersion: "v2"}); err != nil {
		t.Fatalf("duplicate bootstrap: %v", err)
	}
	if got := fSvc.GetBinding("n2"); got == nil || got.ID != first.ID {
		t.Fatal("duplicate registration must not create a second binding")
	}

	// 日志/绑定无秘密：仅虚拟引用。
	b := fSvc.GetBinding("n2")
	for _, forbidden := range []string{"secret", "password", "privatekey", "kubeconfig"} {
		if strings.Contains(strings.ToLower(b.CertRef), forbidden) || strings.Contains(strings.ToLower(b.HostFingerprint), forbidden) {
			t.Fatalf("unexpected secret-like field: %s in %q/%q", forbidden, b.CertRef, b.HostFingerprint)
		}
	}
}

// ---------- V21-06 AgentTransport fault injection ----------

type clockHolder struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clockHolder) Now() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now.UTC().Format(time.RFC3339)
}
func (c *clockHolder) advance(sec int) {
	c.mu.Lock()
	c.now = c.now.Add(time.Duration(sec) * time.Second)
	c.mu.Unlock()
}

func TestV2106Agent_D3(t *testing.T) {
	ck := &clockHolder{now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	boot := fleet.NewMockBootstrap()
	ops := fleet.NewMockOperations()
	fSvc := fleet.New(fleet.NewStore(), boot, ops, fleet.WithClock(ck.Now))

	if _, err := fSvc.Bootstrap(fleet.BootstrapSpec{NodeID: "n1", CredentialRef: "cred", ExpectedFingerprint: fleet.FakeFingerprint("n1"), AgentVersion: "v1"}); err != nil {
		t.Fatal(err)
	}
	if err := fSvc.Heartbeat("n1", fleet.Heartbeat{Generation: 0, Seq: 1}); err != nil {
		t.Fatal(err)
	}

	// 失联：连续 3 次缺失(默认15s)标记未知健康（禁新增调度由集群侧读取健康）。
	ck.advance(3*v21.HeartbeatIntervalSec + 1)
	if err := fSvc.Tick(); err != nil {
		t.Fatal(err)
	}
	if h := fSvc.NodeHealth("n1"); h != v21.HealthUnknown {
		t.Fatalf("expected lost (unknown), got %s", h)
	}

	// 重连：恢复健康。
	if err := fSvc.Heartbeat("n1", fleet.Heartbeat{Generation: 0, Seq: 2}); err != nil {
		t.Fatal(err)
	}
	if h := fSvc.NodeHealth("n1"); h != v21.HealthHealthy {
		t.Fatalf("expected healthy after reconnect, got %s", h)
	}

	// 旧代次乱序：仅审计不改现状。
	cur := fSvc.GetBinding("n1")
	_ = fSvc.Heartbeat("n1", fleet.Heartbeat{Generation: -1, Seq: 999})
	_ = fSvc.Heartbeat("n1", fleet.Heartbeat{Generation: 0, Seq: 1})
	if fSvc.GetBinding("n1").LastSeq != cur.LastSeq {
		t.Fatal("stale/out-of-order changed LastSeq")
	}

	// 证书轮换 + 撤销即时拒绝。
	ref := fSvc.GetBinding("n1").CertRef
	if _, err := fSvc.Renew("n1", 0); err != nil {
		t.Fatal(err)
	}
	if fSvc.GetBinding("n1").CertRef == ref {
		t.Fatal("cert did not rotate")
	}
	if err := fSvc.Revoke("n1", "退租"); err != nil {
		t.Fatal(err)
	}
	if err := fSvc.Heartbeat("n1", fleet.Heartbeat{Generation: 0, Seq: 100}); err == nil {
		t.Fatal("revoked identity must be rejected immediately")
	}
}

// ---------- V21-24 operations crash / receipt loss ----------

func TestV2124OperationsCrash_D3(t *testing.T) {
	fSvc, _, ops, _, _ := newServices(t)

	// 场景A：外部成功且回执存在 → 崩溃恢复补记成功。
	op, err := fSvc.CreateOperation("isolate", "", "", "usr-ops", []fleet.TargetRef{{Kind: "node", ID: "n1"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fSvc.StartOperation(op.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := ops.Execute(fleet.ExternalJob{StepKey: op.Children[0].ExternalRef, Kind: "isolate", Target: "n1", Step: "isolate"}); err != nil {
		t.Fatal(err)
	}
	snap, _ := fSvc.Store().Snapshot()
	recovered := fleet.NewStore()
	if err := recovered.Restore(snap); err != nil {
		t.Fatal(err)
	}
	f2 := fleet.New(recovered, fleet.NewMockBootstrap(), ops, fleet.WithClock(fixedClock()))
	if _, err := f2.ReconcileOperation(op.ID); err != nil {
		t.Fatal(err)
	}
	if got := f2.GetOperation(op.ID); got.Status != v21.OpSucceeded {
		t.Fatalf("expected 补记 succeeded, got %s", got.Status)
	}

	// 场景B：回执丢失（无证据）→ 转待核对，不误释放为成功。
	op2, err := f2.CreateOperation("upgrade", "", "", "usr-ops", []fleet.TargetRef{{Kind: "node", ID: "n1"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f2.StartOperation(op2.ID); err != nil {
		t.Fatal(err)
	}
	ops.LoseReceipt = true
	if _, err := ops.Execute(fleet.ExternalJob{StepKey: op2.Children[0].ExternalRef, Kind: "upgrade", Target: "n1", Step: "upgrade"}); err != nil {
		t.Fatal(err)
	}
	ops.LoseReceipt = false
	snap2, _ := f2.Store().Snapshot()
	rec2 := fleet.NewStore()
	if err := rec2.Restore(snap2); err != nil {
		t.Fatal(err)
	}
	f3 := fleet.New(rec2, fleet.NewMockBootstrap(), ops, fleet.WithClock(fixedClock()))
	if _, err := f3.ReconcileOperation(op2.ID); err != nil {
		t.Fatal(err)
	}
	if got := f3.GetOperation(op2.ID); got.Status != v21.OpReconcile {
		t.Fatalf("expected reconcile (无证据不释放), got %s", got.Status)
	}
}
