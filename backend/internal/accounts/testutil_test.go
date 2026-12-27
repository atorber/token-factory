package accounts

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"token-factory/internal/domain"
)

type fakeAuthz struct{ allow map[string]bool }

func (f *fakeAuthz) Authorize(_ context.Context, subject, action string, _ domain.Scope, _ []string) error {
	if f.allow[subject+"/"+action] {
		return nil
	}
	return errors.New("forbidden")
}

func joinTemp(t *testing.T) string {
	t.Helper()
	return filepath.Join(t.TempDir(), "state.json")
}
