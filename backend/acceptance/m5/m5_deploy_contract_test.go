//go:build m5

package m5

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"token-factory/internal/migration"
)

// TestDeploymentContractMatchesCode verifies DEPLOYMENT-CONTRACT.md against the
// actual backend code: the 8 env vars read by cmd/server/main.go match the
// contract table, the independent process entrypoints / readyz / credential
// broker gaps are still gaps (not claimed as implemented), and backup/restore
// exist.
func TestDeploymentContractMatchesCode(t *testing.T) {
	mainSrc, err := os.ReadFile("../../cmd/server/main.go")
	if err != nil {
		t.Fatalf("read main.go: %v", err)
	}
	contract, err := os.ReadFile("../../../docs/v2/DEPLOYMENT-CONTRACT.md")
	if err != nil {
		t.Fatalf("read DEPLOYMENT-CONTRACT.md: %v", err)
	}
	contractStr := string(contract)

	// 1. Env vars: extract from main.go (os.Getenv / envOr) and compare to the 8.
	reGet := regexp.MustCompile(`os\.Getenv\("([A-Z0-9_]+)"\)`)
	reEnvOr := regexp.MustCompile(`envOr\("([A-Z0-9_]+)"`)
	envSet := map[string]bool{}
	for _, m := range reGet.FindAllStringSubmatch(string(mainSrc), -1) {
		envSet[m[1]] = true
	}
	for _, m := range reEnvOr.FindAllStringSubmatch(string(mainSrc), -1) {
		envSet[m[1]] = true
	}
	var envs []string
	for k := range envSet {
		envs = append(envs, k)
	}
	sort.Strings(envs)
	wantEnvs := []string{"APP_ENV", "BOOTSTRAP_ADMIN_PASSWORD", "BOTTLENECK_BUDGETS", "DATA_FILE", "ENABLE_DEMO", "JWT_SECRET", "OBJECT_DIR", "PORT", "WEB_DIST_DIR"}
	if strings.Join(envs, ",") != strings.Join(wantEnvs, ",") {
		t.Fatalf("main.go env reads = %v, contract documents %v", envs, wantEnvs)
	}
	for _, name := range wantEnvs {
		if !strings.Contains(contractStr, "`"+name+"`") {
			t.Fatalf("DEPLOYMENT-CONTRACT.md missing env var %s", name)
		}
	}
	if !strings.Contains(contractStr, "生产必填") || !strings.Contains(contractStr, "ENABLE_DEMO") {
		t.Fatal("contract missing production requirements for env/self-check")
	}

	// 2. Documented gaps must still be actual gaps in code (not silently implemented).
	if !strings.Contains(contractStr, "缺口") {
		t.Fatal("contract does not label gaps with 缺口")
	}
	for _, gapDir := range []string{"../../cmd/gateway", "../../cmd/worker", "../../cmd/analytics"} {
		if _, err := os.Stat(gapDir); err == nil {
			t.Fatalf("independent entrypoint %s now exists — update contract and gap list", gapDir)
		}
	}
	serverSrc, err := os.ReadFile("../../internal/api/server.go")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(serverSrc), "/readyz") {
		t.Fatal("/readyz now exists in api/server.go — update contract and gap list")
	}
	for _, gapText := range []string{"无独立 `/readyz`", "无独立进程入口", "密钥引用未实现", "无外部告警通道"} {
		if !strings.Contains(contractStr, gapText) {
			t.Fatalf("contract missing honest gap statement %q", gapText)
		}
	}

	// 3. Backup/restore capability exists in migration package (contract §4.3).
	src := filepath.Join(t.TempDir(), "legacy")
	if err := os.MkdirAll(src, 0o755); err != nil {
		t.Fatal(err)
	}
	state := map[string]any{
		"tenants":  []any{map[string]any{"id": "t-gx", "name": "示例租户"}},
		"users":    []any{map[string]any{"id": "usr-ops-1", "username": "admin", "role": "platform_admin", "status": "active"}},
		"products": []any{map[string]any{"id": "sku-excl", "code": "tf-excl", "status": "on"}},
	}
	raw, _ := json.MarshalIndent(state, "", "  ")
	if err := os.WriteFile(filepath.Join(src, "state.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	backupDir := filepath.Join(t.TempDir(), "backup")
	mf, err := migration.Backup(context.Background(), src, backupDir)
	if err != nil {
		t.Fatalf("migration.Backup: %v", err)
	}
	if mf == nil || len(mf.Files) == 0 {
		t.Fatalf("backup manifest missing files: %+v", mf)
	}
	if _, err := os.Stat(filepath.Join(backupDir, "manifest.json")); err != nil {
		t.Fatalf("backup manifest.json missing: %v", err)
	}
	target := filepath.Join(t.TempDir(), "restore")
	if err := migration.Restore(context.Background(), backupDir, target); err != nil {
		t.Fatalf("migration.Restore: %v", err)
	}
	got, err := os.ReadFile(filepath.Join(target, "state.json"))
	if err != nil || !bytes.Equal(got, raw) {
		t.Fatalf("restored state.json differs from source: err=%v", err)
	}
}

// TestServerProductionSelfCheckAndDemoDisabled builds the real cmd/server
// binary and asserts the contract's startup rules against the actual process:
// production refuses demo/short secrets, demo only runs with
// APP_ENV=development + ENABLE_DEMO=true (and reports demo=true), production
// starts with valid secrets and demo switch is disabled, and a legacy
// single-file state.json is diagnosed read-only without modification.
func TestServerProductionSelfCheckAndDemoDisabled(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "tf-server")
	build := exec.Command("go", "build", "-o", bin, "./cmd/server")
	build.Dir = "../.."
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("go build server: %v\n%s", err, out)
	}

	runExpectFail := func(name string, env []string, wantSub string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, bin)
		cmd.Env = append(os.Environ(), env...)
		out, err := cmd.CombinedOutput()
		if err == nil {
			t.Fatalf("%s: server must refuse to start, output=%s", name, out)
		}
		if ctx.Err() != nil {
			t.Fatalf("%s: server did not exit promptly", name)
		}
		if !strings.Contains(string(out), wantSub) {
			t.Fatalf("%s: refusal output should mention %q, got: %s", name, wantSub, out)
		}
	}

	longSecret := "m5-deploy-check-secret-0123456789abcdef"
	longPass := "m5-admin-password-123"

	// ENABLE_DEMO=true with non-development APP_ENV → refuse.
	runExpectFail("demo_outside_development", []string{
		"APP_ENV=production", "ENABLE_DEMO=true",
		"JWT_SECRET=" + longSecret, "BOOTSTRAP_ADMIN_PASSWORD=" + longPass,
		"DATA_FILE=" + filepath.Join(dir, "refuse-demo", "state.json"),
		"OBJECT_DIR=" + filepath.Join(dir, "refuse-demo-obj"),
		"WEB_DIST_DIR=" + filepath.Join(dir, "no-web"),
	}, "demo disabled")

	// Short JWT secret → refuse.
	runExpectFail("short_jwt_secret", []string{
		"APP_ENV=production", "JWT_SECRET=short", "BOOTSTRAP_ADMIN_PASSWORD=" + longPass,
		"DATA_FILE=" + filepath.Join(dir, "refuse-secret", "state.json"),
		"OBJECT_DIR=" + filepath.Join(dir, "refuse-secret-obj"),
		"WEB_DIST_DIR=" + filepath.Join(dir, "no-web"),
	}, "JWT_SECRET")

	// Short bootstrap password → refuse.
	runExpectFail("short_password", []string{
		"APP_ENV=production", "JWT_SECRET=" + longSecret, "BOOTSTRAP_ADMIN_PASSWORD=short",
		"DATA_FILE=" + filepath.Join(dir, "refuse-pass", "state.json"),
		"OBJECT_DIR=" + filepath.Join(dir, "refuse-pass-obj"),
		"WEB_DIST_DIR=" + filepath.Join(dir, "no-web"),
	}, "BOOTSTRAP_ADMIN_PASSWORD")

	// Legacy single-file state.json → refusal with migrate hint; source untouched.
	legacyDir := filepath.Join(dir, "legacy")
	if err := os.MkdirAll(legacyDir, 0o755); err != nil {
		t.Fatal(err)
	}
	legacy := map[string]any{
		"tenants":  []any{map[string]any{"id": "t-gx", "name": "示例租户"}},
		"users":    []any{map[string]any{"id": "usr-ops-1", "username": "admin", "role": "platform_admin", "status": "active"}},
		"products": []any{map[string]any{"id": "sku-excl", "code": "tf-excl", "status": "on"}},
	}
	lb, _ := json.MarshalIndent(legacy, "", "  ")
	legacyPath := filepath.Join(legacyDir, "state.json")
	if err := os.WriteFile(legacyPath, lb, 0o644); err != nil {
		t.Fatal(err)
	}
	before := hashTree(t, legacyDir)
	runExpectFail("legacy_state", []string{
		"APP_ENV=production", "JWT_SECRET=" + longSecret, "BOOTSTRAP_ADMIN_PASSWORD=" + longPass,
		"DATA_FILE=" + legacyPath, "OBJECT_DIR=" + filepath.Join(dir, "legacy-obj"),
		"WEB_DIST_DIR=" + filepath.Join(dir, "no-web"),
	}, "cmd/migrate")
	if msg, same := sameTree(before, hashTree(t, legacyDir)); !same {
		t.Fatalf("legacy startup modified source (read-only precheck violated): %s", msg)
	}
	if _, err := os.Stat(filepath.Join(legacyDir, "m0")); err == nil {
		t.Fatal("legacy startup must not create m0/")
	}

	// Start a real server helper: returns healthz body + cleanup.
	startServer := func(env []string) (string, func()) {
		t.Helper()
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		port := ln.Addr().(*net.TCPAddr).Port
		_ = ln.Close()
		cmd := exec.Command(bin)
		cmd.Env = append(os.Environ(), append(env, "PORT="+itoaU64(uint64(port)))...)
		var buf bytes.Buffer
		cmd.Stdout = &buf
		cmd.Stderr = &buf
		if err := cmd.Start(); err != nil {
			t.Fatalf("start server: %v", err)
		}
		url := "http://127.0.0.1:" + itoaU64(uint64(port)) + "/healthz"
		deadline := time.Now().Add(8 * time.Second)
		var body []byte
		for time.Now().Before(deadline) {
			resp, err := http.Get(url)
			if err == nil {
				body, _ = io.ReadAll(resp.Body)
				_ = resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					break
				}
			}
			time.Sleep(50 * time.Millisecond)
		}
		cleanup := func() {
			_ = cmd.Process.Kill()
			_, _ = cmd.Process.Wait()
		}
		if len(body) == 0 {
			cleanup()
			t.Fatalf("server did not become healthy: %s", buf.String())
		}
		return string(body), cleanup
	}

	// Demo branch: APP_ENV=development + ENABLE_DEMO=true with empty secret.
	demoHealth, stopDemo := startServer([]string{
		"APP_ENV=development", "ENABLE_DEMO=true",
		"DATA_FILE=" + filepath.Join(dir, "demo", "state.json"),
		"OBJECT_DIR=" + filepath.Join(dir, "demo-objects"),
		"WEB_DIST_DIR=" + filepath.Join(dir, "no-web"),
	})
	if !strings.Contains(demoHealth, `"demo":true`) {
		stopDemo()
		t.Fatalf("demo healthz = %s, want demo:true", demoHealth)
	}
	stopDemo()

	// Production branch: valid fresh start, demo:false, switch-demo disabled.
	prodPort := func() int {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		p := ln.Addr().(*net.TCPAddr).Port
		_ = ln.Close()
		return p
	}()
	prodDir := filepath.Join(dir, "prod")
	prodEnv := []string{
		"APP_ENV=production", "JWT_SECRET=" + longSecret, "BOOTSTRAP_ADMIN_PASSWORD=" + longPass,
		"DATA_FILE=" + filepath.Join(prodDir, "state.json"),
		"OBJECT_DIR=" + filepath.Join(prodDir, "objects"),
		"WEB_DIST_DIR=" + filepath.Join(dir, "no-web"),
		"PORT=" + itoaU64(uint64(prodPort)),
	}
	cmd := exec.Command(bin)
	cmd.Env = append(os.Environ(), prodEnv...)
	var prodBuf bytes.Buffer
	cmd.Stdout = &prodBuf
	cmd.Stderr = &prodBuf
	if err := cmd.Start(); err != nil {
		t.Fatalf("start prod server: %v", err)
	}
	defer func() { _ = cmd.Process.Kill(); _, _ = cmd.Process.Wait() }()
	base := "http://127.0.0.1:" + itoaU64(uint64(prodPort))
	var health []byte
	for deadline := time.Now().Add(8 * time.Second); time.Now().Before(deadline); {
		resp, err := http.Get(base + "/healthz")
		if err == nil {
			health, _ = io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				break
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	if len(health) == 0 || !strings.Contains(string(health), `"demo":false`) {
		t.Fatalf("prod healthz = %s, want demo:false (log: %s)", health, prodBuf.String())
	}
	// switch-demo must not be available in production.
	sreq, _ := http.NewRequest(http.MethodPost, base+"/api/v1/auth/switch-demo", strings.NewReader(`{}`))
	sreq.Header.Set("Content-Type", "application/json")
	sresp, err := http.DefaultClient.Do(sreq)
	if err != nil {
		t.Fatalf("switch-demo request: %v", err)
	}
	sb, _ := io.ReadAll(sresp.Body)
	_ = sresp.Body.Close()
	if sresp.StatusCode == http.StatusOK {
		t.Fatalf("production demo switch must be disabled: %d %s", sresp.StatusCode, sb)
	}
	// Production fresh seed only contains admin (login admin/password works).
	lreq, _ := http.NewRequest(http.MethodPost, base+"/api/v1/auth/login", strings.NewReader(`{"username":"admin","password":"`+longPass+`"}`))
	lreq.Header.Set("Content-Type", "application/json")
	lresp, err := http.DefaultClient.Do(lreq)
	if err != nil {
		t.Fatalf("admin login: %v", err)
	}
	lb2, _ := io.ReadAll(lresp.Body)
	_ = lresp.Body.Close()
	if lresp.StatusCode != http.StatusOK {
		t.Fatalf("admin login in production: %d %s", lresp.StatusCode, lb2)
	}
}
