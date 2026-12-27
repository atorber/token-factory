//go:build m1

package m1

// Shared black-box harness for the M1 business-rule acceptance tests. It wires
// the real S/Q/P/capacity services (as backend/cmd/server/main.go does) onto one
// mux over a real store + identity.Bootstrap, with a deterministic mock
// marketplace, mock QA runner and mock runtime. Everything runs in t.TempDir().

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
	"token-factory/internal/capacity"
	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
	"token-factory/internal/production"
	"token-factory/internal/quality"
	"token-factory/internal/store"
	"token-factory/internal/supply"
)

const (
	testSecret = "m1-qa-acceptance-secret-0000000000000000000000000"
	fixedNow   = "2026-01-01T00:00:00Z"

	// subjects
	plannerID  = "usr-planner"
	engineerID = "usr-engineer"
	qaID       = "usr-qa"
	opsID      = "usr-ops"
	strangerID = "usr-stranger"
	limitedID  = "usr-limited" // demand.submit only, no demand.read/charge.read

	// roles (M0 role codes)
	plannerRole  = "planner"
	engineerRole = "engineer"
	qaRole       = "qa"
	opsRole      = "ops"
)

type m1env struct {
	st  *store.Store
	mgr *auth.Manager
	svc *identity.Service
	mkt *compute.Marketplace
	run *quality.MockRunner
	rt  *production.MockRuntime
	h   http.Handler
}

func fixedClock() func() time.Time {
	return func() time.Time { return time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC) }
}

// newM1Env builds the full integrated M1 stack. cfg configures the mock
// marketplace; an optional fn may pre-seed quality runner scenarios or runtime
// behaviors after construction but before the first request.
func newM1Env(t *testing.T, cfg compute.Config, setup ...func(*m1env)) *m1env {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager(testSecret)
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}

	seedSubject(t, st, plannerID, plannerRole, []string{"demand.submit", "offer.read", "demand.read", "charge.read"})
	seedSubject(t, st, limitedID, plannerRole, []string{"demand.submit"})
	seedSubject(t, st, engineerID, engineerRole, []string{"recipe.write", "recipe.read"})
	seedSubject(t, st, qaID, qaRole, []string{"baseline.publish", "baseline.read"})
	seedSubject(t, st, opsID, opsRole, []string{"line.deploy", "line.read", "capacity.read"})
	seedSubject(t, st, strangerID, plannerRole, nil)

	if cfg.Now == nil {
		cfg.Now = func() string { return fixedNow }
	}
	mkt := compute.NewMarketplace(cfg)
	run := quality.NewMockRunner()
	rt := production.NewMockRuntime(fixedClock())

	supplySvc := supply.New(st, svc, mkt, supply.WithAuthenticator(mgr), supply.WithClock(func() string { return fixedNow }))
	qualSvc := quality.New(st, svc, quality.WithAuthManager(mgr), quality.WithRunner(run), quality.WithNow(func() string { return fixedNow }))
	prodSvc := production.New(st, svc, rt, production.WithSubjectResolver(svc.SubjectFromRequest), production.WithClock(fixedClock()))
	capSvc := capacity.New(st, svc, capacity.WithSubjectResolver(svc.SubjectFromRequest))

	mux := http.NewServeMux()
	supplySvc.Register(mux)
	qualSvc.Register(mux)
	prodSvc.Register(mux)
	capSvc.Register(mux)

	e := &m1env{st: st, mgr: mgr, svc: svc, mkt: mkt, run: run, rt: rt, h: mux}
	for _, fn := range setup {
		fn(e)
	}
	return e
}

// seedSubject writes an enabled membership + grants directly into identity state
// (mirrors the supply/quality track test harness, bypassing grant endpoints).
func seedSubject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	if _, err := st.Commit(context.Background(),
		platform.Operation{Scope: "qa:m1:seed", Key: subject, PayloadDigest: "seed-" + subject},
		func(tx platform.Tx) (platform.Result, error) {
			ids := tx.Identity()
			has := false
			for _, m := range ids.Members {
				if m.Subject == subject && m.Department == "dept-default" {
					has = true
					break
				}
			}
			if !has {
				ids.Members = append(ids.Members, domain.Membership{
					Metadata:   seedMeta("mem-" + subject),
					Subject:    subject,
					Department: "dept-default",
					Enabled:    true,
				})
			}
			for _, a := range actions {
				ids.Grants = append(ids.Grants, domain.RoleGrant{
					Metadata:   seedMeta("g-" + subject + "-" + a),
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

func seedMeta(id string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"}
}

func signToken(t *testing.T, mgr *auth.Manager, id string, role domain.Role) string {
	t.Helper()
	tok, _, err := mgr.Sign(&domain.User{ID: id, Username: id, Role: role}, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func (e *m1env) token(t *testing.T, subject string, role domain.Role) string {
	t.Helper()
	return signToken(t, e.mgr, subject, role)
}

func doReq(t *testing.T, h http.Handler, method, path, token string, body any, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *strings.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = strings.NewReader(string(b))
	} else {
		rdr = strings.NewReader("")
	}
	req := httptest.NewRequest(method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for _, kv := range headers {
		i := strings.IndexByte(kv, ':')
		req.Header.Set(strings.TrimSpace(kv[:i]), strings.TrimSpace(kv[i+1:]))
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func getReq(t *testing.T, h http.Handler, path, token string) *httptest.ResponseRecorder {
	t.Helper()
	return doReq(t, h, http.MethodGet, path, token, nil)
}

func decode(t *testing.T, rec *httptest.ResponseRecorder, dst any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), dst); err != nil {
		t.Fatalf("decode %s: %v", rec.Body.String(), err)
	}
}

func assertErrCode(t *testing.T, rec *httptest.ResponseRecorder, want string) {
	t.Helper()
	var e struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatalf("error body not JSON: %q", rec.Body.String())
	}
	if e.Code != want {
		t.Fatalf("error code = %q, want %q (body %s)", e.Code, want, rec.Body.String())
	}
}

// readM1Snap returns a copy of the committed M1 state.
func (e *m1env) readM1Snap() domain.M1State {
	var m domain.M1State
	e.st.ReadM1(func(s domain.M1State) { m = s })
	return m
}

// pendingEventTypes returns the set of undelivered event types.
func (e *m1env) pendingEventTypes(t *testing.T) map[string]int {
	t.Helper()
	out, err := e.st.Pending(1000)
	if err != nil {
		t.Fatal(err)
	}
	m := map[string]int{}
	for _, o := range out {
		m[o.Event.Type]++
	}
	return m
}

func (e *m1env) pendingEvents(t *testing.T, typ string) []platform.Event {
	t.Helper()
	out, err := e.st.Pending(1000)
	if err != nil {
		t.Fatal(err)
	}
	var evs []platform.Event
	for _, o := range out {
		if o.Event.Type == typ {
			evs = append(evs, o.Event)
		}
	}
	return evs
}
