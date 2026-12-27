package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"token-factory/internal/auth"
	"token-factory/internal/store"
)

func serverEnv(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "state.json")
	t.Setenv("DATA_FILE", path)
	t.Setenv("OBJECT_DIR", "")
	// Fail bind deterministically after wiring. No external network listener.
	t.Setenv("PORT", "65536")
	t.Setenv("APP_ENV", "production")
	t.Setenv("ENABLE_DEMO", "false")
	t.Setenv("JWT_SECRET", strings.Repeat("j", 36))
	t.Setenv("BOOTSTRAP_ADMIN_PASSWORD", "test-password-only")
	return path
}
func TestLegacyDirectoryReadOnly(t *testing.T) {
	path := serverEnv(t)
	for _, old := range []string{`{"users":[{"id":"old"}],"products":[{"id":"p"}]}`, "{broken"} {
		if err := os.WriteFile(path, []byte(old), 0600); err != nil {
			t.Fatal(err)
		}
		err := run()
		if !errors.Is(err, store.ErrLegacy) || !strings.Contains(err.Error(), "dry-run") || !strings.Contains(err.Error(), "forbids apply") {
			t.Fatalf("unexpected rejection %v", err)
		}
		contents, err := os.ReadFile(path)
		if err != nil || string(contents) != old {
			t.Fatal("changed legacy file")
		}
		files, err := os.ReadDir(filepath.Dir(path))
		if err != nil || len(files) != 1 {
			t.Fatal("created new files")
		}
	}
}
func TestProductionGuard(t *testing.T) {
	for _, pair := range [][2]string{{"JWT_SECRET", ""}, {"JWT_SECRET", devSecret}, {"BOOTSTRAP_ADMIN_PASSWORD", ""}, {"ENABLE_DEMO", "true"}} {
		path := serverEnv(t)
		t.Setenv(pair[0], pair[1])
		if err := run(); err == nil {
			t.Fatal("accepted incomplete config")
		}
		files, err := os.ReadDir(filepath.Dir(path))
		if err != nil || len(files) != 0 {
			t.Fatal("initialized with invalid config")
		}
	}
}
func TestProductionStartAndRecover(t *testing.T) {
	path := serverEnv(t)
	for range 2 {
		err := run()
		if err == nil || !strings.Contains(err.Error(), "65536") {
			t.Fatalf("startup failed before bind: %v", err)
		}
		st, err := store.Open(path, nil)
		if err != nil {
			t.Fatal(err)
		}
		st.Read(func(state *store.State) {
			if len(state.Users) != 1 || !auth.VerifyPassword("test-password-only", state.Users[0].PasswordHash) || len(state.APIKeys) != 0 || len(state.Identity.Members) != 1 {
				t.Error("invalid production seed")
			}
		})
		if err := st.Close(); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(path), "m0", "commits.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{"test-password-only", store.DemoGuosenAPIKey, auth.HashAPIKey(store.DemoGuosenAPIKey), auth.HashPassword("admin123")} {
		if bytes.Contains(raw, []byte(v)) {
			t.Fatal("credential or demo seed in production journal")
		}
	}
}
