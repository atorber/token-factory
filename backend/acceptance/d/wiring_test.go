//go:build d

package d

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
	"token-factory/internal/production"
	"token-factory/internal/quality"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

// TestDTrackWiringCoexists proves the D-owned services (production / quality /
// routing) mount together over a real single-writer store + identity bootstrap in
// an isolated temp dir, and that their read surfaces still answer — i.e. the new
// D-track files integrate without regressing the frozen /api/v2 contract.
func TestDTrackWiringCoexists(t *testing.T) {
	const secret = "d-track-acceptance-secret-00000000000000000000000"
	const subject = "usr-d-ops"

	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager(secret)
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	seedSubject(t, st, subject, "ops", []string{"line.read", "recipe.read", "routing.policy"})

	prodSvc := production.New(st, svc, production.NewMockRuntime(func() time.Time {
		return time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	}), production.WithSubjectResolver(svc.SubjectFromRequest))
	qualSvc := quality.New(st, svc, quality.WithAuthManager(mgr))
	routeSvc := routing.New(st, svc, routing.NewMockUpstream(nil), routing.WithAuthenticator(mgr))

	mux := http.NewServeMux()
	prodSvc.Register(mux)
	qualSvc.Register(mux)
	routeSvc.Register(mux)

	tok, _, err := mgr.Sign(&domain.User{ID: subject, Username: subject, Role: domain.RoleOpsOperator}, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct{ method, path, action string }{
		{http.MethodGet, "/api/v2/lines", "line.read"},
		{http.MethodGet, "/api/v2/recipes", "recipe.read"},
		{http.MethodGet, "/api/v2/policies", "routing.policy"},
	} {
		rec := doGet(t, mux, tc.path, tok)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s = %d (%s), want 200 (action %s)", tc.method, tc.path, rec.Code, rec.Body.String(), tc.action)
		}
	}
}

func doGet(t *testing.T, h http.Handler, path, token string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, strings.NewReader(""))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// seedSubject writes an enabled membership + grants directly into identity state
// (mirrors the M1/M2 acceptance harness).
func seedSubject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	now := "2026-01-01T00:00:00Z"
	if _, err := st.Commit(context.Background(),
		platform.Operation{Scope: "qa:d:seed", Key: subject, PayloadDigest: "seed-" + subject},
		func(tx platform.Tx) (platform.Result, error) {
			ids := tx.Identity()
			ids.Members = append(ids.Members, domain.Membership{
				Metadata:   domain.Metadata{ID: "mem-" + subject, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "system"},
				Subject:    subject,
				Department: "dept-default",
				Enabled:    true,
			})
			for _, a := range actions {
				ids.Grants = append(ids.Grants, domain.RoleGrant{
					Metadata:   domain.Metadata{ID: "g-" + subject + "-" + a, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "system"},
					Subject:    subject,
					Department: "dept-default",
					Role:       role,
					Action:     a,
					Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID},
					Fields:     []string{},
					Effect:     "allow",
				})
			}
			return platform.Result{Status: http.StatusOK, Body: json.RawMessage(`{"ok":true}`)}, nil
		}); err != nil {
		t.Fatal(err)
	}
}
