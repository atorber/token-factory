//go:build f

package f

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// —— V21-24 崩溃 / 回执丢失 / 检查点损坏（store WAL / fault hook ）——

// nodeWriteOp 返回一个幂等写操作（写入一台节点）及其回调；invocations 统计回调被真正
// 执行的次数（= 外部动作执行次数，回放同键不得再次执行）。
func nodeWriteOp(nodeID string, invocations *atomic.Int32) (platform.Operation, func(platform.Tx) (platform.Result, error)) {
	op := platform.Operation{Scope: "f/v21-24", Key: "node-" + nodeID, PayloadDigest: "digest-" + nodeID}
	fn := func(tx platform.Tx) (platform.Result, error) {
		invocations.Add(1)
		// 通过 tx.Identity 无法改 Nodes；此处仅证明回调被调用。真正状态写入由
		// CommitState 变体完成（见下方 nodeCommit）。
		return platform.Result{Status: 201, Body: json.RawMessage(`{"nodeId":"` + nodeID + `"}`)}, nil
	}
	return op, fn
}

// commitNode 通过 CommitState 在原子上追加一台节点（真实业务状态），返回错误。
func commitNode(st *store.Store, nodeID string, invocations *atomic.Int32) error {
	op := platform.Operation{Scope: "f/v21-24", Key: "node-" + nodeID, PayloadDigest: "digest-" + nodeID}
	_, err := st.CommitState(context.Background(), op, func(s *store.State, tx platform.Tx) (platform.Result, error) {
		invocations.Add(1)
		s.Nodes = append(s.Nodes, domain.ComputeNode{ID: nodeID, Name: "节点-" + nodeID, Status: "idle"})
		return platform.Result{Status: 201, Body: json.RawMessage(`{"nodeId":"` + nodeID + `"}`)}, nil
	})
	return err
}

func nodeCount(st *store.Store) int {
	n := 0
	st.Read(func(s *store.State) { n = len(s.Nodes) })
	return n
}

// failStage 构造只对指定 stage 且前 n 次触发的 fault hook。
func failStage(stage platform.Stage, times *int32) platform.FaultHook {
	return func(s platform.Stage) error {
		if s == stage && *times > 0 {
			*times -= 1
			return &faultError{stage: s}
		}
		return nil
	}
}

type faultError struct{ stage platform.Stage }

func (f *faultError) Error() string { return "injected fault at " + string(f.stage) }

// TestF_V21_24_BeforeCommitCrashNoGhost 提交前崩溃（BeforeSync 落盘前）：不丢已确认
// 交易、不产生幽灵交易（未确认写入不得出现）。
func TestF_V21_24_BeforeCommitCrashNoGhost(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	var invocations atomic.Int32
	var remaining int32 = 1
	st, err := store.Open(path, failStage(platform.BeforeSync, &remaining))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	base := nodeCount(st)
	err = commitNode(st, "node-crash-before", &invocations)
	if err == nil {
		st.Close()
		t.Fatal("expected BeforeSync fault to surface an error")
	}
	if invocations.Load() != 1 {
		t.Fatalf("apply invoked %d times, want 1", invocations.Load())
	}
	_ = st.Close()

	// 重启（无故障），提交前崩溃的交易不得存在（节点数回到基线上）。
	st2, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	if nodeCount(st2) != base {
		t.Fatalf("ghost transaction present after before-commit crash: nodes=%d, want base=%d", nodeCount(st2), base)
	}
}

// TestF_V21_24_AfterCommitCrashRecovers 提交成功后崩溃（未到 checkpoint）：重开从 WAL
// 恢复，已确认交易不丢失。
func TestF_V21_24_AfterCommitCrashRecovers(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	var invocations atomic.Int32
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	base := nodeCount(st)
	if err := commitNode(st, "node-confirmed", &invocations); err != nil {
		t.Fatalf("commit: %v", err)
	}
	// 立即关闭（Close 仅写 head 下界，不写快照 checkpoint）模拟「提交后、检查点前」崩溃。
	_ = st.Close()

	st2, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	if nodeCount(st2) != base+1 {
		t.Fatalf("confirmed transaction lost after crash: nodes=%d, want %d", nodeCount(st2), base+1)
	}
	st2.Read(func(s *store.State) {
		if s.Nodes[len(s.Nodes)-1].ID != "node-confirmed" {
			t.Fatalf("recovered tail node mismatch: %+v", s.Nodes[len(s.Nodes)-1])
		}
	})
}

// TestF_V21_24_IdempotentReplayNoDuplicateExternal 外部成功但回执丢失：同键重放返回缓存
// 结果且不再执行外部动作（不重复外部动作）。
func TestF_V21_24_IdempotentReplayNoDuplicateExternal(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.json"), nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer st.Close()

	var invocations atomic.Int32
	op, fn := nodeWriteOp("ext-write", &invocations)
	res1, err := st.Commit(context.Background(), op, fn)
	if err != nil {
		t.Fatalf("commit 1: %v", err)
	}
	if invocations.Load() != 1 {
		t.Fatalf("apply invocations=%d, want 1", invocations.Load())
	}

	// 同键同 digest 重放：不执行 fn，返回缓存结果，状态码一致。
	res2, err := st.Commit(context.Background(), op, fn)
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if invocations.Load() != 1 {
		t.Fatalf("replay re-executed external action: invocations=%d, want 1", invocations.Load())
	}
	if res2.Status != res1.Status || !jsonEqual(res2.Body, res1.Body) {
		t.Errorf("replay result mismatch: %+v vs %+v", res2, res1)
	}

	// 同键异参数 → IDEMPOTENCY_CONFLICT（防换键绕过/重复执行不同动作）。
	opB := platform.Operation{Scope: op.Scope, Key: op.Key, PayloadDigest: "different-digest"}
	if _, err := st.Commit(context.Background(), opB, fn); err == nil {
		t.Fatal("same key different digest should conflict")
	}
}

func jsonEqual(a, b json.RawMessage) bool {
	return string(a) == string(b)
}

// TestF_V21_24_CorruptCheckpointIsolatedAndRecovered 检查点损坏：隔离损坏快照并从 WAL
// 恢复，不误释放设备（状态逐字保留）。
func TestF_V21_24_CorruptCheckpointIsolatedAndRecovered(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	var invocations atomic.Int32
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	base := nodeCount(st)
	if err := commitNode(st, "node-steady", &invocations); err != nil {
		t.Fatalf("commit: %v", err)
	}
	if err := st.Checkpoint(); err != nil {
		t.Fatalf("checkpoint: %v", err)
	}
	if nodeCount(st) != base+1 {
		t.Fatalf("pre-corruption node count=%d, want %d", nodeCount(st), base+1)
	}
	_ = st.Close()

	// 损坏 snapshot.json 中的 checksum 字段。
	snapPath := filepath.Join(dir, "m0", platform.SnapshotFile)
	corruptChecksum(t, snapPath)

	st2, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("reopen after corrupt checkpoint: %v", err)
	}
	defer st2.Close()
	if nodeCount(st2) != base+1 {
		t.Fatalf("device/nodes released after corrupt-checkpoint recovery: nodes=%d, want %d", nodeCount(st2), base+1)
	}
	// 损坏快照被隔离（quarantine 目录生成证据文件）。
	q := filepath.Join(dir, "m0", "quarantine")
	entries, err := os.ReadDir(q)
	if err != nil {
		t.Fatalf("quarantine dir missing after isolating corrupt snapshot: %v", err)
	}
	found := false
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "snapshot.json-") {
			found = true
		}
	}
	if !found {
		t.Error("corrupt snapshot not quarantined")
	}
}

// TestF_V21_24_CorruptJournalRefusesOpen 日志损坏：拒开且不误当成新库（corrupt 保留现场
// 而非重新播种），已确认状态不被误释放/误判为空。
func TestF_V21_24_CorruptJournalRefusesOpen(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	var invocations atomic.Int32
	st, err := store.Open(path, nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := commitNode(st, "node-journal", &invocations); err != nil {
		t.Fatalf("commit: %v", err)
	}
	if err := st.Checkpoint(); err != nil {
		t.Fatalf("checkpoint: %v", err)
	}
	_ = st.Close()

	// 损坏日志 checksum（结构仍为合法 JSON，但摘要不匹配 → corrupt 拒开）。
	corruptChecksum(t, filepath.Join(dir, "m0", platform.JournalFile))

	if _, err := store.Open(path, nil); err == nil {
		t.Fatal("corrupt journal should refuse to open")
	}
	// 现场保留（不得误当成空数据目录重新播种）。
	if _, err := os.Stat(filepath.Join(dir, "m0", platform.JournalFile)); err != nil {
		t.Errorf("journal removed on corrupt — cannot preserve forensic evidence: %v", err)
	}
}

// corruptChecksum 把文件中第一处 "checksum":"<hex>" 的一个 hex 字符替换为另一字符，
// 使摘要校验失败但 JSON 结构保持合法。
func corruptChecksum(t *testing.T, path string) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	needle := []byte(`"checksum":"`)
	i := strings.Index(string(b), string(needle))
	if i < 0 {
		t.Fatalf("no checksum field to corrupt in %s", path)
	}
	j := i + len(needle)
	for ; j < len(b); j++ {
		c := b[j]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') {
			if c == '0' {
				c = '1'
			} else {
				c = '0'
			}
			b[j] = c
			break
		}
	}
	if err := os.WriteFile(path, b, 0o600); err != nil {
		t.Fatal(err)
	}
}