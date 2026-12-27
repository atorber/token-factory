package migration

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestIntegrationSecretArtifacts(t *testing.T) {
	src, backup := t.TempDir(), t.TempDir()
	cleanFixture(t, src)
	if _, err := Backup(t.Context(), src, backup); err != nil {
		t.Fatal(err)
	}
	check := func(dir, name string) {
		if bytes.Contains(readBytes(t, filepath.Join(dir, name)), []byte("demo-secret-key")) {
			t.Fatalf("credential in %s", name)
		}
	}
	check(backup, "manifest.json")
	for _, mode := range []string{ModeCheck, ModeDryRun} {
		out := t.TempDir()
		report, err := New().Run(t.Context(), mode, backup, out)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(report)
		if err != nil || bytes.Contains(raw, []byte("demo-secret-key")) {
			t.Fatal("unsafe report")
		}
		if mode == ModeDryRun {
			check(out, "report.json")
			check(out, "state.json")
			check(out, "mapping.json")
		}
	}
}

func TestManifestRawBytes(t *testing.T) {
	src, backup := t.TempDir(), t.TempDir()
	cleanFixture(t, src)
	if _, err := Backup(t.Context(), src, backup); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(backup, "manifest.json")
	raw := append(readBytes(t, path), ' ')
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	report, err := New().Run(t.Context(), ModeCheck, backup, t.TempDir())
	if err != nil || !report.Ready || report.SourceDigest != sha256Hex(raw) {
		t.Fatalf("invalid manifest digest %v", err)
	}
	if err := os.WriteFile(path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := New().Run(t.Context(), ModeCheck, backup, t.TempDir()); err == nil {
		t.Fatal("malformed manifest accepted")
	}
}
