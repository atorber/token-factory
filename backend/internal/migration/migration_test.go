package migration

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 合成脱敏夹具：所有 ID/名称/金额均为示例值，不含真实客户数据或密钥。

func writeState(t *testing.T, dir string, state map[string]any) {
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

func baseState() map[string]any {
	return map[string]any{
		"tenants": []any{
			map[string]any{"id": "t-gx", "name": "示例租户A", "cashAvailable": 486200, "cashFrozen": 12000},
			map[string]any{"id": "t-cmb", "name": "示例租户B", "cashAvailable": json.Number("132540.50"), "cashFrozen": 0},
		},
		"users": []any{
			map[string]any{"id": "usr-ops-1", "username": "admin", "role": "platform_admin", "status": "active"},
		},
		"usersWithHash": []any{
			map[string]any{"id": "usr-ops-1", "username": "admin", "role": "platform_admin", "status": "active", "passwordHash": "hash-ops-1"},
			map[string]any{"id": "usr-ent-gx", "username": "gx", "role": "enterprise_admin", "tenantId": "t-gx", "status": "active", "passwordHash": "hash-ent-gx"},
		},
		"apiKeys": []any{},
		"apiKeysWithHash": []any{
			map[string]any{"id": "k1", "tenantId": "t-gx", "project": "示例项目A", "usedTokens": 182000000, "keyHash": "digest-k1", "key": "sk-demo****a91c", "allowedProductIds": []string{"sku-excl"}},
			map[string]any{"id": "k2", "tenantId": "t-cmb", "project": "示例项目B", "usedTokens": 5000, "keyHash": "digest-k2", "key": "sk-demo****b11d", "allowedProductIds": []string{"sku-general"}},
		},
		"orders": []any{
			map[string]any{"id": "ORD-1", "tenantId": "t-gx", "project": "示例项目A", "productId": "sku-excl", "packageId": "pkg-1", "totalPrice": 2160000, "priceVersion": "v1.0", "status": "active", "tokenAmount": 200000000},
			map[string]any{"id": "ORD-2", "tenantId": "t-cmb", "project": "示例项目B", "productId": "sku-general", "totalPrice": json.Number("3800.00"), "priceVersion": "v1.2", "status": "active", "tokenAmount": 200000000},
		},
		"bills": []any{
			map[string]any{"id": "BILL-1", "tenantId": "t-gx", "amount": 186420, "status": "paid", "inputTokens": 84200000, "outputTokens": 21800000, "cachedTokens": 12400000},
			map[string]any{"id": "BILL-2", "tenantId": "t-cmb", "amount": json.Number("92180.50"), "status": "unpaid", "inputTokens": 41000000, "outputTokens": 10000000, "cachedTokens": 6000000},
		},
		"products": []any{
			map[string]any{"id": "sku-excl", "code": "tf-excl", "status": "on"},
			map[string]any{"id": "sku-general", "code": "tf-general", "status": "on"},
			map[string]any{"id": "sku-review", "code": "tf-review", "status": "review"},
		},
		"priceVersions": []any{
			map[string]any{"id": "pv-1", "productId": "sku-excl", "version": "v1.0", "status": "active"},
			map[string]any{"id": "pv-review", "productId": "sku-general", "version": "v1.3", "status": "review"},
		},
		"invoices": []any{
			map[string]any{"id": "INV-1", "tenantId": "t-gx", "billId": "BILL-1", "amount": 186420, "status": "issued"},
			map[string]any{"id": "INV-2", "tenantId": "t-cmb", "billId": "BILL-2", "amount": 92180.50, "status": "review"},
		},
		"ledger": []any{
			map[string]any{"id": "ldg-1", "tenantId": "t-gx", "type": "冲正退回", "cashDelta": json.Number("-1284.20"), "quotaDelta": -21400000, "cashBalance": 486200, "referenceId": "BILL-1"},
			map[string]any{"id": "ldg-2", "tenantId": "t-gx", "type": "消费扣减", "cashDelta": -92180, "quotaDelta": 0, "cashBalance": 394020, "referenceId": "BILL-1"},
		},
		"quotaGrants": []any{
			map[string]any{"id": "qg-1", "tenantId": "t-gx", "productId": "sku-excl", "totalTokens": 50000000, "usedTokens": 31200000, "remainingTokens": 18800000, "status": "active"},
			map[string]any{"id": "qg-2", "tenantId": "t-cmb", "productId": "sku-general", "totalTokens": 10000000, "usedTokens": 1200, "remainingTokens": 9998800, "status": "active"},
		},
		"usageEvents": []any{
			map[string]any{"id": "ue-1", "idempotencyKey": "req-1", "requestId": "req-1", "tenantId": "t-gx", "project": "示例项目A", "apiKeyId": "k1", "productId": "sku-excl", "endpointId": "ep-1", "billableUsage": 1000, "billableAmount": json.Number("0.012"), "priceVersionId": "pv-1", "isAdjustment": false},
			map[string]any{"id": "ue-2", "idempotencyKey": "req-2", "requestId": "req-2", "tenantId": "t-cmb", "project": "示例项目B", "apiKeyId": "k2", "productId": "sku-general", "endpointId": "ep-1", "billableUsage": 2000, "billableAmount": json.Number("0.024"), "priceVersionId": "pv-1", "isAdjustment": false},
		},
		"requests": []any{
			map[string]any{"id": "req-1", "tenantId": "t-gx", "project": "示例项目A", "apiKeyId": "k1", "productId": "sku-excl", "ep": "ep-1", "billedAmount": json.Number("0.012"), "priceVersionId": "pv-1"},
			map[string]any{"id": "req-2", "tenantId": "t-cmb", "project": "示例项目B", "apiKeyId": "k2", "productId": "sku-general", "ep": "ep-1", "billedAmount": json.Number("0.024"), "priceVersionId": "pv-1"},
		},
		"batches": []any{
			map[string]any{"id": "bat-1", "tenantId": "t-gx", "productId": "sku-excl", "outputFile": "bat-1_output.jsonl", "status": "done"},
		},
		"packages": []any{
			map[string]any{"id": "pkg-1", "productId": "sku-excl", "tokenAmount": 200000000, "sold": 5, "price": 3800},
		},
		"contracts": []any{
			map[string]any{"id": "ctr-1", "tenantId": "t-gx", "productId": "sku-excl"},
		},
		"reservations": []any{
			map[string]any{"id": "res-1", "endpointId": "ep-1", "tenantId": "t-gx"},
		},
		"deployments": []any{
			map[string]any{"id": "dep-1", "modelId": "m1", "endpoint": "ep-1", "status": "running"},
			map[string]any{"id": "dep-2", "modelId": "m1", "status": "running", "envVars": map[string]string{"tf_topology_role": "prefill", "tf_topology_id": "line-split"}},
			map[string]any{"id": "dep-3", "modelId": "m1", "status": "running", "envVars": map[string]string{"tf_topology_role": "decode", "tf_topology_id": "line-split"}},
			map[string]any{"id": "dep-4", "modelId": "m2", "status": "stopped"},
		},
		"endpoints": []any{
			map[string]any{"id": "ep-1", "deploymentId": "dep-1", "modelId": "m1", "published": true, "status": "healthy"},
		},
		"evals": []any{
			map[string]any{"id": "ev-1", "modelId": "m1", "type": "上架准入", "result": "pass"},
		},
		"models": []any{
			map[string]any{"id": "m1"}, map[string]any{"id": "m2"},
		},
		"clusters": []any{
			map[string]any{"id": "cls-1"},
		},
		"adapterConfig": map[string]any{"providerType": "mock", "accessKey": "AKIA****8F2A", "secretKey": "demo-secret-key"},
	}
}

func writeObjects(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, "objects"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "objects", "bat-1_output.jsonl"), []byte("{\"id\":\"a\"}\n{\"id\":\"b\"}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func cleanFixture(t *testing.T, dir string) {
	t.Helper()
	writeState(t, dir, baseState())
	writeObjects(t, dir)
}

func dirtyFixture(t *testing.T, dir string) {
	t.Helper()
	st := baseState()
	st["orders"] = append(st["orders"].([]any),
		map[string]any{"id": "ORD-9", "tenantId": "t-ghost", "productId": "sku-excl", "totalPrice": 100, "status": "active"},
		map[string]any{"id": "ORD-10", "project": "孤立项目", "productId": "sku-excl", "totalPrice": 200, "status": "active"},
	)
	st["batches"] = append(st["batches"].([]any),
		map[string]any{"id": "bat-9", "tenantId": "t-gx", "productId": "sku-excl", "outputFile": "missing_out.jsonl", "status": "failed"},
	)
	writeState(t, dir, st)
	writeObjects(t, dir)
}

func checkByName(t *testing.T, report map[string]any, name string) map[string]any {
	t.Helper()
	checks := report["checks"].([]any)
	for _, c := range checks {
		cm := c.(map[string]any)
		if cm["name"] == name {
			return cm
		}
	}
	t.Fatalf("check %s not found", name)
	return nil
}

func reportMap(t *testing.T, dir string) map[string]any {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, ReportFile))
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func candidateMap(t *testing.T, dir string) map[string]any {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, StateFile))
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func businessObjs(t *testing.T, dir, coll string) []any {
	t.Helper()
	return candidateMap(t, dir)["business"].(map[string]any)[coll].([]any)
}

func strField(t *testing.T, m map[string]any, k string) string {
	t.Helper()
	v, ok := m[k]
	if !ok || v == nil {
		return ""
	}
	s, _ := v.(string)
	return s
}

// TestDryRunCleanReady 全流程：干净夹具 → dry-run → ready 且核心校验全部通过。
func TestDryRunCleanReady(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	cleanFixture(t, src)

	report, err := New().Run(context.Background(), ModeDryRun, src, out)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !report.Ready {
		t.Fatalf("expected ready=true, got false; checks=%+v pending=%+v", report.Checks, report.Pending)
	}
	if report.SchemaVersion != 2 {
		t.Fatalf("schemaVersion=%d", report.SchemaVersion)
	}
	if len(report.Pending) != 0 {
		t.Fatalf("pending not empty: %+v", report.Pending)
	}
	names := map[string]bool{}
	for _, c := range report.Checks {
		names[c.Name] = c.Passed
	}
	for _, required := range []string{"manifest", "primaryKeys", "foreignKeys", "counts", "bills", "orders", "balances", "usedQuota", "objects"} {
		if _, ok := names[required]; !ok {
			t.Fatalf("missing required check %s", required)
		}
	}
	// 三种产线拓扑分支都已生成
	rm := reportMap(t, out)
	cand := candidateMap(t, out)
	topo := map[string]string{}
	for _, l := range cand["productionLines"].([]any) {
		lm := l.(map[string]any)
		topo[strField(t, lm, "id")] = strField(t, lm, "topology")
	}
	if topo["line-dep-1"] != "mixed" {
		t.Errorf("dep-1 topology = %q, want mixed", topo["line-dep-1"])
	}
	if topo["line-line-split"] != "separate" {
		t.Errorf("separate topology = %q, want separate", topo["line-line-split"])
	}
	if topo["line-dep-4"] != "" {
		t.Errorf("dep-4 topology = %q, want unknown(empty)", topo["line-dep-4"])
	}
	_ = rm
}

// TestCheckModeReadOnly 只读预检：check 不写输出，源文件摘要不变。
func TestCheckModeReadOnly(t *testing.T) {
	src := t.TempDir()
	out := filepath.Join(t.TempDir(), "not-created")
	cleanFixture(t, src)
	before := sha256Hex(readBytes(t, filepath.Join(src, "state.json")))

	report, err := New().Run(context.Background(), ModeCheck, src, out)
	if err != nil {
		t.Fatalf("check: %v", err)
	}
	if report.Mode != ModeCheck {
		t.Fatalf("mode=%q", report.Mode)
	}
	if !report.Ready {
		t.Fatalf("ready=false: %+v", report.Checks)
	}
	if _, err := os.Stat(out); !os.IsNotExist(err) {
		t.Fatalf("check 模式不应创建输出目录，但存在 %s", out)
	}
	after := sha256Hex(readBytes(t, filepath.Join(src, "state.json")))
	if before != after {
		t.Fatalf("源文件被改动：%s -> %s", before, after)
	}
}

// TestIdempotentRerun 幂等重跑：同一源两次 dry-run 结果逐字节一致；同批重跑不追加。
func TestIdempotentRerun(t *testing.T) {
	src := t.TempDir()
	out1 := t.TempDir()
	out2 := t.TempDir()
	cleanFixture(t, src)

	if _, err := New().Run(context.Background(), ModeDryRun, src, out1); err != nil {
		t.Fatal(err)
	}
	if _, err := New().Run(context.Background(), ModeDryRun, src, out2); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{ReportFile, StateFile, MappingFile} {
		a := string(readBytes(t, filepath.Join(out1, f)))
		b := string(readBytes(t, filepath.Join(out2, f)))
		if a != b {
			t.Fatalf("%s 两次运行不一致", f)
		}
	}
	// 同批重跑不追加：第二次写入 out1 后文件数不变且字节一致
	before := string(readBytes(t, filepath.Join(out1, StateFile)))
	if _, err := New().Run(context.Background(), ModeDryRun, src, out1); err != nil {
		t.Fatal(err)
	}
	after := string(readBytes(t, filepath.Join(out1, StateFile)))
	if before != after {
		t.Fatalf("同批重跑结果漂移")
	}
}

// TestUnknownOwnershipPending 未知归属进入待补全清单且不授予额外访问权。
func TestUnknownOwnershipPending(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	dirtyFixture(t, src)

	report, err := New().Run(context.Background(), ModeDryRun, src, out)
	if err != nil {
		t.Fatal(err)
	}
	if report.Ready {
		t.Fatal("dirty fixture 不应 ready")
	}
	kinds := map[string]bool{}
	for _, p := range report.Pending {
		kinds[p.Kind+":"+p.OldID] = true
	}
	if !kinds["orders:ORD-9"] {
		t.Errorf("缺少悬空租户 pending（ORD-9），pending=%+v", report.Pending)
	}
	if !kinds["project:孤立项目"] {
		t.Errorf("缺少未归因项目 pending（孤立项目），pending=%+v", report.Pending)
	}
	// 不授予额外访问权：候选产物不含任何 grants/memberships
	cand := candidateMap(t, out)
	if _, ok := cand["grants"]; ok {
		t.Error("候选状态不应生成 grants")
	}
}

// TestPendingApprovalToDraft 待审批转草稿且原状态入审计。
func TestPendingApprovalToDraft(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	cleanFixture(t, src)

	if _, err := New().Run(context.Background(), ModeDryRun, src, out); err != nil {
		t.Fatal(err)
	}
	prods := businessObjs(t, out, "products")
	statusOf := func(id string) string {
		for _, p := range prods {
			if strField(t, p.(map[string]any), "id") == id {
				return strField(t, p.(map[string]any), "status")
			}
		}
		return ""
	}
	if statusOf("sku-review") != "draft" {
		t.Errorf("sku-review status=%q, want draft", statusOf("sku-review"))
	}
	if statusOf("sku-excl") != "on" {
		t.Errorf("sku-excl status=%q, want on(unchanged)", statusOf("sku-excl"))
	}
	cand := candidateMap(t, out)
	saw := false
	for _, a := range cand["audit"].([]any) {
		am := a.(map[string]any)
		if strField(t, am, "action") == approvalAction && strField(t, am, "oldStatus") == "review" {
			saw = true
		}
	}
	if !saw {
		t.Errorf("audit 未记录 pending_to_draft(review->draft)")
	}
}

// TestLegacyAmountsPreserved 旧价格/账单/余额/冲正保留旧口径（精确十进制）。
func TestLegacyAmountsPreserved(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	cleanFixture(t, src)

	report, err := New().Run(context.Background(), ModeDryRun, src, out)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range report.Checks {
		if c.Name == "bills" || c.Name == "orders" || c.Name == "balances" {
			if !c.Passed {
				t.Errorf("check %s failed: expected=%s actual=%s", c.Name, c.Expected, c.Actual)
			}
		}
	}
	// 候选状态原始文本须逐字保留精确十进制（不损失尾零）
	candRaw := string(readBytes(t, filepath.Join(out, StateFile)))
	for _, want := range []string{"92180.50", "132540.50", "-1284.20", "3800.00"} {
		if !strings.Contains(candRaw, want) {
			t.Errorf("候选状态未逐字保留金额 %s", want)
		}
	}
}

// TestMissingObjectDetected 缺失对象可检出。
func TestMissingObjectDetected(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	dirtyFixture(t, src)

	report, err := New().Run(context.Background(), ModeDryRun, src, out)
	if err != nil {
		t.Fatal(err)
	}
	objs := checkByName(t, reportMap(t, out), "objects")
	if objs["passed"].(bool) {
		t.Fatalf("objects check 应失败（缺失对象），actual=%v", objs["actual"])
	}
	if !strings.Contains(objs["actual"].(string), "missing object") {
		t.Errorf("objects 失败详情应包含 missing object，got %v", objs["actual"])
	}
	_ = report
}

// TestCorruptInputDetected 损坏输入可检出，且不覆盖目标。
func TestCorruptInputDetected(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	cleanFixture(t, src)
	// 先成功产出目标
	if _, err := New().Run(context.Background(), ModeDryRun, src, out); err != nil {
		t.Fatal(err)
	}
	reportBefore := string(readBytes(t, filepath.Join(out, ReportFile)))
	stateBefore := string(readBytes(t, filepath.Join(out, StateFile)))

	// 损坏快照
	if err := os.WriteFile(filepath.Join(src, "state.json"), []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := New().Run(context.Background(), ModeDryRun, src, out); err == nil {
		t.Fatal("corrupt state.json 应报错")
	}
	// 目标文件未被覆盖
	if string(readBytes(t, filepath.Join(out, ReportFile))) != reportBefore {
		t.Error("report.json 被覆盖")
	}
	if string(readBytes(t, filepath.Join(out, StateFile))) != stateBefore {
		t.Error("state.json 被覆盖")
	}
}

// TestForeignBatchRefused 输出目录异批拒写。
func TestForeignBatchRefused(t *testing.T) {
	srcA := t.TempDir()
	srcB := t.TempDir()
	out := t.TempDir()
	cleanFixture(t, srcA)
	stB := baseState()
	stB["tenants"] = append(stB["tenants"].([]any), map[string]any{"id": "t-c", "name": "示例租户C", "cashAvailable": 1, "cashFrozen": 0})
	writeState(t, srcB, stB)
	writeObjects(t, srcB)

	if _, err := New().Run(context.Background(), ModeDryRun, srcA, out); err != nil {
		t.Fatal(err)
	}
	if _, err := New().Run(context.Background(), ModeDryRun, srcB, out); err == nil {
		t.Fatal("异批写同一输出目录应被拒绝")
	}
}

// TestRunRejectsApply M0 禁止 apply。
func TestRunRejectsApply(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	cleanFixture(t, src)
	_, err := New().Run(context.Background(), "apply", src, out)
	if err == nil || !strings.Contains(err.Error(), "禁止 apply") {
		t.Fatalf("apply 应被拒绝，got %v", err)
	}
}

// TestValidateDirs 源/目标隔离校验。
func TestValidateDirs(t *testing.T) {
	a := t.TempDir()
	b := t.TempDir()
	if err := validateDirs(a, a); err == nil {
		t.Error("同一目录应拒绝")
	}
	sub := filepath.Join(a, "sub")
	if err := validateDirs(a, sub); err == nil {
		t.Error("嵌套目录应拒绝")
	}
	if err := validateDirs(a, b); err != nil {
		t.Errorf("合法目录不应拒绝：%v", err)
	}
}

// TestReportSchemaShape 报告符合契约（无额外字段，required 齐全）。
func TestReportSchemaShape(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	cleanFixture(t, src)
	if _, err := New().Run(context.Background(), ModeDryRun, src, out); err != nil {
		t.Fatal(err)
	}
	raw := readBytes(t, filepath.Join(out, ReportFile))
	type mappingItem struct {
		Kind  string `json:"kind"`
		OldID string `json:"oldId"`
		NewID string `json:"newId"`
	}
	type pendingItem struct {
		Kind   string `json:"kind"`
		OldID  string `json:"oldId"`
		Reason string `json:"reason"`
	}
	type checkItem struct {
		Name     string `json:"name"`
		Expected string `json:"expected"`
		Actual   string `json:"actual"`
		Passed   bool   `json:"passed"`
	}
	type reportShape struct {
		SchemaVersion int           `json:"schemaVersion"`
		BatchID       string        `json:"batchId"`
		Mode          string        `json:"mode"`
		SourceDigest  string        `json:"sourceDigest"`
		Mappings      []mappingItem `json:"mappings"`
		Pending       []pendingItem `json:"pending"`
		Checks        []checkItem   `json:"checks"`
		Ready         bool          `json:"ready"`
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	var rs reportShape
	if err := dec.Decode(&rs); err != nil {
		t.Fatalf("报告含未知字段或结构不符：%v", err)
	}
	if rs.SchemaVersion != 2 || rs.Mode != ModeDryRun || rs.BatchID == "" || rs.SourceDigest == "" {
		t.Errorf("报告字段缺失/不合法：%+v", rs)
	}
}

// TestBackupAndRestore 备份清单校验 + 篡改检出 + 回滚恢复。
func TestBackupAndRestore(t *testing.T) {
	src := t.TempDir()
	backup := t.TempDir()
	cleanFixture(t, src)

	mf, err := Backup(context.Background(), src, backup)
	if err != nil {
		t.Fatalf("Backup: %v", err)
	}
	if len(mf.Files) == 0 {
		t.Fatal("清单文件为空")
	}
	// 备份目录含 manifest.json，check 校验通过
	out := t.TempDir()
	report, err := New().Run(context.Background(), ModeCheck, backup, out)
	if err != nil {
		t.Fatalf("check backup: %v", err)
	}
	if m := checkByName(t, reportAsMap(t, report), "manifest"); !m["passed"].(bool) {
		t.Fatalf("备份清单校验失败：%v", m["actual"])
	}

	// 篡改备份中的 state.json → backup 清单校验失败
	tamper := filepath.Join(backup, "state.json")
	b := readBytes(t, tamper)
	b = append(b, '\n') // 追加换行改变摘要但保持 JSON 合法
	os.WriteFile(tamper, b, 0o644)
	report2, err := New().Run(context.Background(), ModeCheck, backup, out)
	if err != nil {
		t.Fatal(err)
	}
	if m := checkByName(t, reportAsMap(t, report2), "manifest"); m["passed"].(bool) {
		t.Fatal("篡改后清单校验应失败")
	}

	// 恢复流程（用未篡改备份）：从新源备份再恢复
	src2 := t.TempDir()
	cleanFixture(t, src2)
	backup2 := t.TempDir()
	if _, err := Backup(context.Background(), src2, backup2); err != nil {
		t.Fatal(err)
	}
	target := t.TempDir()
	if err := Restore(context.Background(), backup2, target); err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if string(readBytes(t, filepath.Join(target, "state.json"))) != string(readBytes(t, filepath.Join(src2, "state.json"))) {
		t.Error("恢复内容与源不一致")
	}
}

func reportAsMap(t *testing.T, report any) map[string]any {
	t.Helper()
	b, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func readBytes(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// TestDecimalSum 精确十进制求和。
func TestDecimalSum(t *testing.T) {
	cases := []struct {
		in   []string
		want string
	}{
		{[]string{"186420", "92180"}, "278600"},
		{[]string{"1.00", "0.20"}, "1.20"},
		{[]string{"1.20", "2.30"}, "3.50"},
		{[]string{"-1284.20", "200"}, "-1084.20"},
		{[]string{"132540.50"}, "132540.50"},
		{[]string{"0.1", "0.2"}, "0.3"},
	}
	for _, c := range cases {
		if got := decimalSum(c.in); got != c.want {
			t.Errorf("decimalSum(%v)=%q, want %q", c.in, got, c.want)
		}
	}
}

// TestUnknownFieldsDetected 未知顶层字段进入失败报告，不静默丢弃。
func TestUnknownFieldsDetected(t *testing.T) {
	st := baseState()
	st["futureCollection"] = []any{map[string]any{"id": "x"}}
	src := t.TempDir()
	out := t.TempDir()
	writeState(t, src, st)
	writeObjects(t, src)

	report, err := New().Run(context.Background(), ModeDryRun, src, out)
	if err != nil {
		t.Fatal(err)
	}
	m := checkByName(t, reportAsMap(t, report), "unknownFields")
	if m["passed"].(bool) {
		t.Fatalf("unknownFields 应失败，actual=%v", m["actual"])
	}
	if report.Ready {
		t.Fatal("未知字段存在时不应 ready")
	}
}

// TestSecretRedaction 候选产物不包含明文凭据。
func TestSecretRedaction(t *testing.T) {
	src := t.TempDir()
	out := t.TempDir()
	cleanFixture(t, src)
	if _, err := New().Run(context.Background(), ModeDryRun, src, out); err != nil {
		t.Fatal(err)
	}
	cand := candidateMap(t, out)
	ac := cand["adapterConfig"].(map[string]any)
	if ac["secretKey"] != "***redacted***" {
		t.Errorf("secretKey 未脱敏：%v", ac["secretKey"])
	}
	raw := string(readBytes(t, filepath.Join(out, StateFile)))
	if strings.Contains(raw, "demo-secret-key") {
		t.Error("候选状态泄露明文 demo-secret-key")
	}
}
