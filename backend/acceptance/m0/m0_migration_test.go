//go:build m0

package m0

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/migration"
)

// Synthetic, desensitized legacy fixture (no real customer data or secrets).
func migBaseState() map[string]any {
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
		"models":   []any{map[string]any{"id": "m1"}, map[string]any{"id": "m2"}},
		"clusters": []any{map[string]any{"id": "cls-1"}},
		"adapterConfig": map[string]any{
			"providerType": "mock", "accessKey": "AKIA****8F2A", "secretKey": "demo-secret-key",
		},
	}
}

func migWriteState(t *testing.T, dir string, state map[string]any) {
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

func migWriteObjects(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, "objects"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "objects", "bat-1_output.jsonl"), []byte("{\"id\":\"a\"}\n{\"id\":\"b\"}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func migCleanFixture(t *testing.T, dir string) {
	t.Helper()
	migWriteState(t, dir, migBaseState())
	migWriteObjects(t, dir)
}

func migDirtyFixture(t *testing.T, dir string) {
	t.Helper()
	st := migBaseState()
	st["orders"] = append(st["orders"].([]any),
		map[string]any{"id": "ORD-9", "tenantId": "t-ghost", "productId": "sku-excl", "totalPrice": 100, "status": "active"},
		map[string]any{"id": "ORD-10", "project": "孤立项目", "productId": "sku-excl", "totalPrice": 200, "status": "active"},
	)
	st["batches"] = append(st["batches"].([]any),
		map[string]any{"id": "bat-9", "tenantId": "t-gx", "productId": "sku-excl", "outputFile": "missing_out.jsonl", "status": "failed"},
	)
	migWriteState(t, dir, st)
	migWriteObjects(t, dir)
}

func checkPassed(report domain.MigrationReport, name string) (domain.MigrationCheck, bool) {
	for _, c := range report.Checks {
		if c.Name == name {
			return c, true
		}
	}
	return domain.MigrationCheck{}, false
}

func hashTree(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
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

func sameHashes(a, b map[string]string) (string, bool) {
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

func backendRoot(t *testing.T) string {
	t.Helper()
	abs, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	return abs
}

func buildBin(t *testing.T, pkg string) string {
	t.Helper()
	out := filepath.Join(t.TempDir(), filepath.Base(pkg))
	cmd := exec.Command("go", "build", "-o", out, pkg)
	cmd.Dir = backendRoot(t)
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build %s: %v\n%s", pkg, err, b)
	}
	return out
}

func runBin(t *testing.T, bin string, env []string, args ...string) (stdout, stderr string, exit int) {
	t.Helper()
	cmd := exec.Command(bin, args...)
	cmd.Env = append(os.Environ(), env...)
	var so, se bytes.Buffer
	cmd.Stdout, cmd.Stderr = &so, &se
	err := cmd.Run()
	if ee, ok := err.(*exec.ExitError); ok {
		exit = ee.ExitCode()
	} else if err != nil {
		t.Fatalf("run %s: %v", bin, err)
	}
	return so.String(), se.String(), exit
}

// TestMigration verifies 06 §3 migration pre-check, the frozen report schema,
// read-only source handling, idempotent reruns, pending ownership (no privilege
// escalation), divergence blocking, backup/restore and M0 apply rejection.
func TestMigration(t *testing.T) {
	ctx := context.Background()
	mig := migration.New()

	t.Run("report_schema_and_required_checks", func(t *testing.T) {
		src, out := t.TempDir(), t.TempDir()
		migCleanFixture(t, src)
		rep, err := mig.Run(ctx, migration.ModeDryRun, src, out)
		if err != nil {
			t.Fatalf("dry-run: %v", err)
		}
		if !rep.Ready || rep.SchemaVersion != 2 || rep.Mode != migration.ModeDryRun {
			t.Fatalf("unexpected report header: ready=%v schema=%d mode=%s", rep.Ready, rep.SchemaVersion, rep.Mode)
		}
		for _, name := range []string{"manifest", "primaryKeys", "foreignKeys", "counts", "bills", "orders", "balances", "usedQuota", "objects"} {
			c, ok := checkPassed(rep, name)
			if !ok || !c.Passed {
				t.Errorf("required check %s missing or failed: %+v", name, c)
			}
		}
		// report.json on disk conforms to the schema (no unknown fields, arrays non-null).
		raw := fileBytes(t, filepath.Join(out, migration.ReportFile))
		var shape struct {
			SchemaVersion int                     `json:"schemaVersion"`
			BatchID       string                  `json:"batchId"`
			Mode          string                  `json:"mode"`
			SourceDigest  string                  `json:"sourceDigest"`
			Mappings      []domain.IDMapping      `json:"mappings"`
			Pending       []domain.PendingOwner   `json:"pending"`
			Checks        []domain.MigrationCheck `json:"checks"`
			Ready         bool                    `json:"ready"`
		}
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&shape); err != nil {
			t.Fatalf("report.json schema mismatch: %v", err)
		}
		if shape.SchemaVersion != 2 || shape.BatchID != rep.BatchID || shape.SourceDigest != rep.SourceDigest || !shape.Ready {
			t.Errorf("report.json fields mismatch: %+v", shape)
		}
		if bytes.Contains(raw, []byte(`"mappings":null`)) || bytes.Contains(raw, []byte(`"pending":null`)) || bytes.Contains(raw, []byte(`"checks":null`)) {
			t.Error("report arrays must not be null")
		}
		for _, f := range []string{migration.StateFile, migration.MappingFile, migration.ReportFile} {
			if _, err := os.Stat(filepath.Join(out, f)); err != nil {
				t.Errorf("dry-run missing %s: %v", f, err)
			}
		}
	})

	t.Run("check_mode_readonly_no_output", func(t *testing.T) {
		src := t.TempDir()
		out := filepath.Join(t.TempDir(), "must-not-exist")
		migCleanFixture(t, src)
		before := hashTree(t, src)
		rep, err := mig.Run(ctx, migration.ModeCheck, src, out)
		if err != nil {
			t.Fatalf("check: %v", err)
		}
		if rep.Mode != migration.ModeCheck || !rep.Ready {
			t.Fatalf("check mode report: %+v", rep)
		}
		if _, err := os.Stat(out); !os.IsNotExist(err) {
			t.Error("check mode must not create the output directory")
		}
		after := hashTree(t, src)
		if msg, ok := sameHashes(before, after); !ok {
			t.Error("check mode modified source: " + msg)
		}
	})

	t.Run("dry_run_candidate_redacts_secrets", func(t *testing.T) {
		src, out := t.TempDir(), t.TempDir()
		migCleanFixture(t, src)
		if _, err := mig.Run(ctx, migration.ModeDryRun, src, out); err != nil {
			t.Fatal(err)
		}
		cand := fileBytes(t, filepath.Join(out, migration.StateFile))
		if bytes.Contains(cand, []byte("demo-secret-key")) {
			t.Error("candidate state leaked plaintext secret")
		}
		if !bytes.Contains(cand, []byte("***redacted***")) && !bytes.Contains(cand, []byte("redacted")) {
			t.Error("candidate state should redact adapter secret")
		}
		var candMap map[string]any
		if err := json.Unmarshal(cand, &candMap); err != nil {
			t.Fatal(err)
		}
		if ac, ok := candMap["adapterConfig"].(map[string]any); ok {
			if ac["secretKey"] != "***redacted***" {
				t.Errorf("adapterConfig.secretKey not redacted: %v", ac["secretKey"])
			}
		}
	})

	t.Run("idempotent_rerun_identical", func(t *testing.T) {
		src, out1, out2 := t.TempDir(), t.TempDir(), t.TempDir()
		migCleanFixture(t, src)
		if _, err := mig.Run(ctx, migration.ModeDryRun, src, out1); err != nil {
			t.Fatal(err)
		}
		if _, err := mig.Run(ctx, migration.ModeDryRun, src, out2); err != nil {
			t.Fatal(err)
		}
		for _, f := range []string{migration.ReportFile, migration.StateFile, migration.MappingFile} {
			if !bytes.Equal(fileBytes(t, filepath.Join(out1, f)), fileBytes(t, filepath.Join(out2, f))) {
				t.Errorf("%s differs between independent dry-runs", f)
			}
		}
		// Same-batch rerun into out1 is stable (no append/drift).
		before := fileBytes(t, filepath.Join(out1, migration.StateFile))
		if _, err := mig.Run(ctx, migration.ModeDryRun, src, out1); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(before, fileBytes(t, filepath.Join(out1, migration.StateFile))) {
			t.Error("same-batch rerun drifted")
		}
	})

	t.Run("unknown_ownership_pending_no_privilege", func(t *testing.T) {
		src, out := t.TempDir(), t.TempDir()
		migDirtyFixture(t, src)
		rep, err := mig.Run(ctx, migration.ModeDryRun, src, out)
		if err != nil {
			t.Fatal(err)
		}
		if rep.Ready {
			t.Fatal("dirty fixture must not be ready")
		}
		kinds := map[string]bool{}
		for _, p := range rep.Pending {
			kinds[p.Kind+":"+p.OldID] = true
		}
		if !kinds["orders:ORD-9"] {
			t.Errorf("missing unknown-tenant pending ORD-9: %+v", rep.Pending)
		}
		if !kinds["project:孤立项目"] {
			t.Errorf("missing unattributed-project pending: %+v", rep.Pending)
		}
		// Unknown ownership must not grant any access in the candidate state.
		var cand map[string]any
		if err := json.Unmarshal(fileBytes(t, filepath.Join(out, migration.StateFile)), &cand); err != nil {
			t.Fatal(err)
		}
		for _, forbidden := range []string{"grants", "memberships", "roleGrants"} {
			if _, ok := cand[forbidden]; ok {
				t.Errorf("candidate state must not synthesize %s for unknown ownership", forbidden)
			}
		}
		// Missing object and unresolvable ownership are blocked by checks.
		objs, _ := checkPassed(rep, "objects")
		if objs.Passed || !strings.Contains(objs.Actual, "missing object") {
			t.Errorf("objects check should fail with missing object: %+v", objs)
		}
		fk, _ := checkPassed(rep, "foreignKeys")
		if fk.Passed {
			t.Errorf("foreignKeys check should fail for unknown tenant: %+v", fk)
		}
	})

	t.Run("amount_diff_blocks", func(t *testing.T) {
		src := t.TempDir()
		backup := t.TempDir()
		migCleanFixture(t, src)
		if _, err := migration.Backup(ctx, src, backup); err != nil {
			t.Fatalf("backup: %v", err)
		}
		// Tamper the stored manifest's amounts.bills; must fail the manifest check.
		mfPath := filepath.Join(backup, "manifest.json")
		var mf map[string]any
		if err := json.Unmarshal(fileBytes(t, mfPath), &mf); err != nil {
			t.Fatal(err)
		}
		amounts := mf["amounts"].(map[string]any)
		amounts["bills"] = "0.00"
		b, _ := json.Marshal(mf)
		if err := os.WriteFile(mfPath, b, 0o644); err != nil {
			t.Fatal(err)
		}
		out := filepath.Join(t.TempDir(), "out")
		rep, err := mig.Run(ctx, migration.ModeCheck, backup, out)
		if err != nil {
			t.Fatalf("check on tampered backup: %v", err)
		}
		if rep.Ready {
			t.Fatal("amount divergence must block readiness")
		}
		mc, _ := checkPassed(rep, "manifest")
		if mc.Passed || !strings.Contains(mc.Actual, "amounts.bills") {
			t.Errorf("manifest check should report amounts.bills divergence: %+v", mc)
		}
	})

	t.Run("source_digest_and_files_unchanged", func(t *testing.T) {
		src := t.TempDir()
		backup := t.TempDir()
		migCleanFixture(t, src)
		before := hashTree(t, src)

		if _, err := migration.Backup(ctx, src, backup); err != nil {
			t.Fatal(err)
		}
		manifestBytes := fileBytes(t, filepath.Join(backup, "manifest.json"))
		sum := sha256.Sum256(manifestBytes)
		wantDigest := hex.EncodeToString(sum[:])

		outCheck := filepath.Join(t.TempDir(), "c")
		outDry := t.TempDir()
		repCheck, err := mig.Run(ctx, migration.ModeCheck, src, outCheck)
		if err != nil {
			t.Fatal(err)
		}
		repDry, err := mig.Run(ctx, migration.ModeDryRun, src, outDry)
		if err != nil {
			t.Fatal(err)
		}
		if repCheck.SourceDigest != wantDigest || repDry.SourceDigest != wantDigest {
			t.Errorf("sourceDigest must equal sha256(manifest): want %s got check=%s dry=%s", wantDigest, repCheck.SourceDigest, repDry.SourceDigest)
		}
		if repCheck.BatchID != "m0-"+wantDigest || repDry.BatchID != "m0-"+wantDigest {
			t.Errorf("batchId must be m0-<sourceDigest>: %s / %s", repCheck.BatchID, repDry.BatchID)
		}
		after := hashTree(t, src)
		if msg, ok := sameHashes(before, after); !ok {
			t.Error("source files modified: " + msg)
		}
	})

	t.Run("backup_manifest_and_restore", func(t *testing.T) {
		src, backup, target := t.TempDir(), t.TempDir(), t.TempDir()
		migCleanFixture(t, src)
		mf, err := migration.Backup(ctx, src, backup)
		if err != nil {
			t.Fatalf("backup: %v", err)
		}
		if mf.SchemaVersion != 1 || len(mf.Files) == 0 || mf.UsedQuota == 0 {
			t.Errorf("manifest incomplete: %+v", mf)
		}
		if mf.Amounts["bills"] == "" || mf.Amounts["orders"] == "" || mf.Amounts["balances"] == "" {
			t.Errorf("manifest amounts missing: %+v", mf.Amounts)
		}
		foundBatch := false
		for _, f := range mf.BatchFiles {
			if f == "objects/bat-1_output.jsonl" {
				foundBatch = true
			}
		}
		if !foundBatch {
			t.Errorf("manifest batchFiles missing object: %v", mf.BatchFiles)
		}
		for _, f := range mf.Files {
			if f.Path == "state.json" && (f.SHA256 == "" || f.Bytes == 0) {
				t.Errorf("state.json manifest entry incomplete: %+v", f)
			}
		}
		// Tampered backup must refuse restore.
		tampered := filepath.Join(backup, "state.json")
		orig := fileBytes(t, tampered)
		if err := os.WriteFile(tampered, append(bytes.Clone(orig), '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := migration.Restore(ctx, backup, target); err == nil {
			t.Error("restore must refuse tampered backup")
		}
		if err := os.WriteFile(tampered, orig, 0o644); err != nil {
			t.Fatal(err)
		}
		// Clean restore reproduces source bytes (old sample restore).
		if err := migration.Restore(ctx, backup, target); err != nil {
			t.Fatalf("restore: %v", err)
		}
		if !bytes.Equal(fileBytes(t, filepath.Join(src, "state.json")), fileBytes(t, filepath.Join(target, "state.json"))) {
			t.Error("restored state.json differs from source")
		}
		if !bytes.Equal(fileBytes(t, filepath.Join(src, "objects", "bat-1_output.jsonl")), fileBytes(t, filepath.Join(target, "objects", "bat-1_output.jsonl"))) {
			t.Error("restored object differs from source")
		}
	})

	t.Run("apply_rejected_in_m0", func(t *testing.T) {
		src, out := t.TempDir(), filepath.Join(t.TempDir(), "out")
		migCleanFixture(t, src)
		if _, err := mig.Run(ctx, "apply", src, out); err == nil || !strings.Contains(err.Error(), "禁止 apply") {
			t.Errorf("Run(apply) must be rejected, got %v", err)
		}
		if _, err := os.Stat(out); !os.IsNotExist(err) {
			t.Error("apply rejection must not write output")
		}
		// CLI build + reject apply with no writes.
		bin := buildBin(t, "./cmd/migrate")
		_, stderr, exit := runBin(t, bin, nil, "--mode", "apply", "--source", src, "--out", out)
		if exit == 0 {
			t.Error("CLI --mode apply must exit non-zero")
		}
		if !strings.Contains(stderr, "禁止") && !strings.Contains(stderr, "apply") {
			t.Errorf("CLI apply rejection should explain itself: %q", stderr)
		}
		if _, err := os.Stat(out); !os.IsNotExist(err) {
			t.Error("CLI apply rejection must not create output dir")
		}
		// CLI check returns 0 (ready) and JSON report; dirty returns 2.
		outCheck := filepath.Join(t.TempDir(), "check-out")
		stdout, stderr, exit := runBin(t, bin, nil, "--mode", "check", "--source", src, "--out", outCheck)
		if exit != 0 {
			t.Fatalf("CLI check ready should exit 0, got %d: %s", exit, stderr)
		}
		var rep domain.MigrationReport
		if err := json.Unmarshal([]byte(stdout), &rep); err != nil {
			t.Fatalf("CLI stdout report JSON invalid: %v\n%s", err, stdout)
		}
		if !rep.Ready || rep.Mode != migration.ModeCheck {
			t.Errorf("CLI check report: %+v", rep)
		}
		dirtySrc := t.TempDir()
		migDirtyFixture(t, dirtySrc)
		_, _, exit = runBin(t, bin, nil, "--mode", "check", "--source", dirtySrc, "--out", filepath.Join(t.TempDir(), "d"))
		if exit != 2 {
			t.Errorf("CLI check on dirty fixture should exit 2, got %d", exit)
		}
	})

	t.Run("legacy_state_startup_readonly_refuses_write", func(t *testing.T) {
		// A legacy state.json directory must be refused by the server binary
		// without implicit upgrade, seeding or rewriting; message must point to
		// cmd/migrate (read-only precheck).
		src := t.TempDir()
		migCleanFixture(t, src) // valid legacy envelope (users + products)
		before := hashTree(t, src)
		bin := buildBin(t, "./cmd/server")
		legacyPath := filepath.Join(src, "state.json")
		ctxT, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctxT, bin)
		cmd.Env = append(os.Environ(),
			"DATA_FILE="+legacyPath,
			"OBJECT_DIR="+filepath.Join(src, "objects"),
			"PORT=18999",
			"JWT_SECRET=legacy-test-secret-0123456789abcdef",
			"BOOTSTRAP_ADMIN_PASSWORD=bootstrap-pass-123456",
			"APP_ENV=", "ENABLE_DEMO=",
		)
		var out bytes.Buffer
		cmd.Stdout, cmd.Stderr = &out, &out
		err := cmd.Run()
		if err == nil {
			t.Fatal("server must refuse legacy directory")
		}
		if ctxT.Err() != nil {
			t.Fatal("server did not exit promptly on legacy directory")
		}
		if !strings.Contains(out.String(), "migrate") {
			t.Errorf("legacy refusal should point to cmd/migrate: %s", out.String())
		}
		after := hashTree(t, src)
		if msg, ok := sameHashes(before, after); !ok {
			t.Error("legacy startup modified source: " + msg)
		}
		if _, err := os.Stat(filepath.Join(src, "m0")); !os.IsNotExist(err) {
			t.Error("legacy startup must not create m0/")
		}
	})
}
