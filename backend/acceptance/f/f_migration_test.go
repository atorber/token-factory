//go:build f

package f

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"token-factory/internal/migration"
)

// —— V21-23 迁移演练夹具（合成脱敏数据，不含真实客户/密钥）——

// legacyFixture 返回一个含「旧池跨中心」形态的合成旧 state.json（persistedEnvelope 扁平
// 格式）。pool-prod 同时引用杭州/北京两个集群的节点，用于断言：迁移不得把该池整体
// 映射成同一中心的全厂池，也不得虚构节点或新增可售供给。
func legacyState() map[string]any {
	return map[string]any{
		"tenants": []any{
			map[string]any{"id": "t-gx", "name": "示例租户A", "cashAvailable": json.Number("486200"), "cashFrozen": 0},
		},
		"usersWithHash": []any{
			map[string]any{"id": "usr-1", "username": "admin", "role": "platform_admin", "status": "active", "passwordHash": "hash-1"},
		},
		"apiKeysWithHash": []any{
			map[string]any{"id": "k1", "tenantId": "t-gx", "project": "示例项目A", "usedTokens": 1000, "keyHash": "digest-k1", "key": "sk-demo****a91c", "allowedProductIds": []string{}},
		},
		"orders":      []any{},
		"bills":       []any{},
		"products":    []any{},
		"priceVersions": []any{},
		"invoices":    []any{},
		"ledger":      []any{},
		"quotaGrants": []any{},
		"usageEvents": []any{},
		"requests":    []any{},
		"batches":     []any{},
		"packages":    []any{},
		"contracts":   []any{},
		"reservations": []any{},
		"deployments": []any{},
		"endpoints":   []any{},
		"evals":       []any{},
		"models":      []any{},
		// 旧池跨中心：pool-prod 引用杭州 + 北京两个集群（不同 center）。
		"clusters": []any{
			map[string]any{"id": "cls-hz", "name": "杭州集群", "center": "hangzhou"},
			map[string]any{"id": "cls-bj", "name": "北京集群", "center": "beijing"},
		},
		"pools": []any{
			map[string]any{"id": "pool-prod", "name": "生产池(跨中心历史)", "clusterIds": []string{"cls-hz", "cls-bj"}},
		},
		"nodes": []any{
			map[string]any{"id": "node-hz-1", "name": "杭州节点1", "poolId": "pool-prod", "clusterId": "cls-hz", "chip": "A100", "status": "busy"},
			map[string]any{"id": "node-bj-1", "name": "北京节点1", "poolId": "pool-prod", "clusterId": "cls-bj", "chip": "A100", "status": "busy"},
		},
		"adapterConfig": map[string]any{"providerType": "mock", "accessKey": "AKIA****8F2A", "secretKey": "demo-secret-key"},
	}
}

func writeLegacyFixture(t *testing.T, dir string, state map[string]any) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	b, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "state.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
}

func sha256File(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

type mappingJSON struct {
	SchemaVersion int                   `json:"schemaVersion"`
	BatchID       string                `json:"batchId"`
	Mode          string                `json:"mode"`
	Source        map[string]any        `json:"source"`
	Mappings      []map[string]any      `json:"mappings"`
	Entries       []mapEntry            `json:"entries"`
	Pending       []map[string]any      `json:"pending"`
}

type mapEntry struct {
	SourceType  string `json:"sourceType"`
	SourceID    string `json:"sourceId"`
	TargetType  string `json:"targetType"`
	TargetID    string `json:"targetId"`
	EvidenceRef string `json:"evidenceRef"`
	Confidence  string `json:"confidence"`
	Reason      string `json:"reason"`
}

func readMapping(t *testing.T, out string) mappingJSON {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(out, "mapping.json"))
	if err != nil {
		t.Fatal(err)
	}
	var m mappingJSON
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func candidateCollection(t *testing.T, out, coll string) []any {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(out, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cand map[string]any
	if err := json.Unmarshal(b, &cand); err != nil {
		t.Fatal(err)
	}
	infra := cand["infra"].(map[string]any)
	raw, ok := infra[coll]
	if !ok {
		t.Fatalf("candidate infra missing %s", coll)
	}
	arr, ok := raw.([]any)
	if !ok {
		t.Fatalf("candidate infra %s not array, got %T", coll, raw)
	}
	return arr
}

func collectIDs(objs []any) []string {
	var ids []string
	for _, o := range objs {
		if m, ok := o.(map[string]any); ok {
			if id, _ := m["id"].(string); id != "" {
				ids = append(ids, id)
			}
		}
	}
	sort.Strings(ids)
	return ids
}

// TestF_V21_23_CrossCenterPoolPlaybook 跨中心旧池演练：只读盘点 + dry-run + 映射清单
// 逐项字段 + 不虚构节点 + 不新增供给 + 凭据脱敏 + 源摘要稳定。
func TestF_V21_23_CrossCenterPoolPlaybook(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	writeLegacyFixture(t, src, legacyState())
	srcBefore := sha256File(t, filepath.Join(src, "state.json"))

	report, err := migration.New().Run(context.Background(), migration.ModeDryRun, src, out)
	if err != nil {
		t.Fatalf("dry-run: %v", err)
	}
	if !report.Ready {
		t.Fatalf("clean cross-center fixture should be ready; checks=%+v pending=%+v", report.Checks, report.Pending)
	}

	// —— 映射清单逐项字段（06-delivery §2）——
	m := readMapping(t, out)
	if m.SchemaVersion != 2 {
		t.Errorf("mapping schemaVersion=%d, want 2", m.SchemaVersion)
	}
	if m.BatchID == "" {
		t.Error("mapping batchId empty")
	}
	if m.Mode != migration.ModeDryRun {
		t.Errorf("mapping mode=%q, want dry-run", m.Mode)
	}
	if m.Source["digest"] == "" || m.Source["digest"] != report.SourceDigest {
		t.Errorf("source digest mismatch: mapping=%v report=%s", m.Source["digest"], report.SourceDigest)
	}
	if len(m.Entries) == 0 {
		t.Fatal("mapping entries empty")
	}
	for _, e := range m.Entries {
		if e.SourceType == "" || e.TargetType == "" || e.TargetID == "" || e.EvidenceRef == "" || e.Confidence == "" || e.Reason == "" {
			t.Errorf("entry missing required field: %+v", e)
		}
		if e.Confidence != "verified" && e.Confidence != "historical" && e.Confidence != "derived" && e.Confidence != "pending" {
			t.Errorf("entry confidence=%q not in {verified|historical|derived|pending}: %+v", e.Confidence, e)
		}
	}
	// 历史兼容产线映射必须标 historical（不新增可售保障）
	lineHistorical := false
	for _, e := range m.Entries {
		if e.SourceType == "line" {
			lineHistorical = true
			if e.Confidence != "historical" {
				t.Errorf("line mapping confidence=%q, want historical", e.Confidence)
			}
		}
	}

	// —— 不虚构节点：候选 infra nodes 与源一致（同 ID 同数量）——
	srcNodes := legacyState()["nodes"].([]any)
	candNodes := candidateCollection(t, out, "nodes")
	if len(candNodes) != len(srcNodes) {
		t.Fatalf("nodes count changed: src=%d cand=%d", len(srcNodes), len(candNodes))
	}
	srcIDs := collectIDs(srcNodes)
	candIDs := collectIDs(candNodes)
	if strings.Join(srcIDs, ",") != strings.Join(candIDs, ",") {
		t.Errorf("node IDs changed: src=%v cand=%v", srcIDs, candIDs)
	}

	// —— 旧池跨中心保留原样（不得整体映射成同中心工厂池，不新增/丢失）——
	candPools := candidateCollection(t, out, "pools")
	if len(candPools) != 1 {
		t.Fatalf("pools count=%d, want 1 (preserved as history)", len(candPools))
	}
	pool := candPools[0].(map[string]any)
	if pool["id"] != "pool-prod" {
		t.Errorf("pool id=%v, want pool-prod preserved", pool["id"])
	}

	// —— 不新增供给：历史兼容产线一律 sellable=false（本夹具无部署/端点，产线应为空）——
	b, _ := os.ReadFile(filepath.Join(out, "state.json"))
	if !lineHistorical {
		// 无部署 → 无历史产线是预期的（不虚构产线/供给）
		if strings.Contains(string(b), `"Sellable": true`) || strings.Contains(string(b), `"sellable": true`) {
			t.Error("candidate contains sellable=true (禁止新增可售供给)")
		}
	}

	// —— 凭据脱敏：adapterConfig 不落明文密钥 ——
	if strings.Contains(string(b), "demo-secret-key") {
		t.Error("candidate leaked adapter secretKey")
	}

	// —— 只读演练：源文件摘要不变 ——
	if srcBefore != sha256File(t, filepath.Join(src, "state.json")) {
		t.Error("source state.json changed during dry-run (must be read-only)")
	}
}

// TestF_V21_23_RerunStableAndSourceUnchanged 同副本演练两次：映射/占用/账本/未归属稳定
// 且源摘要不变。
func TestF_V21_23_RerunStableAndSourceUnchanged(t *testing.T) {
	src := t.TempDir()
	out1 := t.TempDir()
	out2 := t.TempDir()
	writeLegacyFixture(t, src, legacyState())
	srcBefore := sha256File(t, filepath.Join(src, "state.json"))

	if _, err := migration.New().Run(context.Background(), migration.ModeDryRun, src, out1); err != nil {
		t.Fatal(err)
	}
	if _, err := migration.New().Run(context.Background(), migration.ModeDryRun, src, out2); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"report.json", "state.json", "mapping.json"} {
		a := sha256File(t, filepath.Join(out1, f))
		b := sha256File(t, filepath.Join(out2, f))
		if a != b {
			t.Errorf("%s 两次演练不一致 (源摘要/映射/账本漂移)", f)
		}
	}
	if srcBefore != sha256File(t, filepath.Join(src, "state.json")) {
		t.Error("source state.json changed during rerun")
	}
}

// TestF_V21_23_MissingManifestNoFabrication 缺清单：重算清单仍可演练，不虚构节点/不新增
// 供给（24 章「缺失资料只登记、不虚构」口径）。
func TestF_V21_23_MissingManifestNoFabrication(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	writeLegacyFixture(t, src, legacyState())
	// 明确删除 manifest.json（若有），确保走「无存储清单→重算」分支。
	_ = os.Remove(filepath.Join(src, "manifest.json"))

	report, err := migration.New().Run(context.Background(), migration.ModeDryRun, src, out)
	if err != nil {
		t.Fatalf("dry-run with missing manifest: %v", err)
	}
	if !report.Ready {
		t.Fatalf("missing-manifest dry-run should still be ready (manifest recomputed): %+v", report.Checks)
	}
	// manifest check 必须如实标注来源为重算。
	found := false
	for _, c := range report.Checks {
		if c.Name == "manifest" {
			found = true
			if c.Actual != "no stored manifest (recomputed)" {
				t.Errorf("manifest check actual=%q, want recomputed note", c.Actual)
			}
		}
	}
	if !found {
		t.Error("manifest check missing")
	}
	candNodes := candidateCollection(t, out, "nodes")
	if len(candNodes) != 2 {
		t.Errorf("nodes count=%d, want 2 (不虚构节点)", len(candNodes))
	}
}

// TestF_V21_23_BlockConditions 阻断条件：重复主键 → 不 ready；异批写同一输出目录被拒。
func TestF_V21_23_BlockConditions(t *testing.T) {
	// (a) 重复主键（等价「重复卡/重复 ID」）：两个同名 node → primaryKeys 未通过 → ready=false。
	srcDup := t.TempDir()
	outDup := t.TempDir()
	st := legacyState()
	nodes := st["nodes"].([]any)
	st["nodes"] = append(nodes, map[string]any{"id": "node-hz-1", "name": "重复节点", "poolId": "pool-prod", "status": "idle"})
	writeLegacyFixture(t, srcDup, st)

	report, err := migration.New().Run(context.Background(), migration.ModeDryRun, srcDup, outDup)
	if err != nil {
		t.Fatalf("dry-run dup: %v", err)
	}
	if report.Ready {
		t.Fatal("duplicate primary key fixture should NOT be ready")
	}
	for _, c := range report.Checks {
		if c.Name == "primaryKeys" && c.Passed {
			t.Error("primaryKeys check should fail on duplicate node id")
		}
	}

	// (b) 异批写同一输出目录被拒（拒绝覆盖/追加异批结果，防「已确认写入丢失」）。
	srcA := t.TempDir()
	srcB := t.TempDir()
	outShared := t.TempDir()
	stB := legacyState()
	nodesB := stB["nodes"].([]any)
	stB["nodes"] = append(nodesB, map[string]any{"id": "node-extra", "name": "额外节点", "poolId": "pool-prod", "status": "idle"})
	writeLegacyFixture(t, srcA, legacyState())
	writeLegacyFixture(t, srcB, stB)

	if _, err := migration.New().Run(context.Background(), migration.ModeDryRun, srcA, outShared); err != nil {
		t.Fatal(err)
	}
	if _, err := migration.New().Run(context.Background(), migration.ModeDryRun, srcB, outShared); err == nil {
		t.Fatal("different-batch write to same out dir should be refused")
	} else if !strings.Contains(err.Error(), "拒写异批") {
		t.Errorf("unexpected refusal error: %v", err)
	}
}

// TestF_V21_23_CheckModeReadOnly check 模式不写输出、源只读（沿用 M0 只读预检）。
func TestF_V21_23_CheckModeReadOnly(t *testing.T) {
	src := t.TempDir()
	out := filepath.Join(t.TempDir(), "should-not-exist")
	writeLegacyFixture(t, src, legacyState())
	srcBefore := sha256File(t, filepath.Join(src, "state.json"))

	report, err := migration.New().Run(context.Background(), migration.ModeCheck, src, out)
	if err != nil {
		t.Fatalf("check: %v", err)
	}
	if !report.Ready {
		t.Fatalf("check not ready: %+v", report.Checks)
	}
	if _, err := os.Stat(out); !os.IsNotExist(err) {
		t.Fatalf("check mode must not create output dir")
	}
	if srcBefore != sha256File(t, filepath.Join(src, "state.json")) {
		t.Error("source changed during check")
	}
}