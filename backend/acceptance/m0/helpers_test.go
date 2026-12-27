//go:build m0

// Package m0 hosts black-box M0 acceptance tests. It is compiled only under
// `-tags=m0` and never affects the default `go test ./...` baseline.
//
// Entry points follow docs/v2/contracts/M0-CONTRACTS.md "QA 入口与验收":
//
//	go test -race -tags=m0 ./acceptance/m0/... -run 'TestT17|TestT18|TestT20|TestMigration'
package m0

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/worker"
)

// Field whitelists for field-bearing read actions (empty fields on these
// actions means "no fields visible" per the M0 contract).
var (
	requestReadFields = []string{"id", "tenantId", "tenant", "project", "model", "status", "createdAt", "inputTokens", "outputTokens", "cachedTokens", "billedAmount", "priceVersionId"}
	billReadFields    = []string{"id", "period", "tenantId", "tenant", "amount", "status", "issuedAt"}
)

// m0Stack wires the real integration surface: store.Open -> identity.New ->
// svc.Wrap(srv.RoutesWith(svc.Register)), matching backend/cmd/server/main.go.
type m0Stack struct {
	st          *store.Store
	h           http.Handler
	authMgr     *auth.Manager
	svc         *identity.Service
	dir         string // parent temp dir (m0/ lives under it)
	statePath   string // DATA_FILE-equivalent path
	production  bool
	adminSubj   string
	idemCounter int
}

// newM0Stack builds a fresh isolated stack. production mirrors main.go: a
// custom seed with a single bootstrap admin and demo disabled.
func newM0Stack(t *testing.T, production bool) *m0Stack {
	t.Helper()
	dir := t.TempDir()
	statePath := filepath.Join(dir, "state.json")

	var (
		st      *store.Store
		err     error
		subject string
	)
	if production {
		subject = "usr-admin"
		st, err = store.OpenWithSeed(statePath, nil, func() *store.State {
			return &store.State{Users: []domain.User{{
				ID: subject, Username: "admin", DisplayName: "管理员",
				PasswordHash: auth.HashPassword("qa-prod-pass-123"), Role: domain.RolePlatformAdmin, Status: "active",
			}}}
		})
	} else {
		subject = "usr-ops-1"
		st, err = store.Open(statePath, nil)
	}
	if err != nil {
		t.Fatalf("store open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	authMgr := auth.NewManager("qa-m0-test-secret-0123456789abcdef")
	svc := identity.New(st, authMgr, production,
		identity.WithBootstrapAdmin(subject, "管理员"),
		identity.WithDemoKeys(store.DemoGuosenAPIKey, store.DemoCMBAPIKey, store.DemoEmbedAPIKey),
	)
	if st.Fresh() {
		if err := svc.Bootstrap(context.Background()); err != nil {
			t.Fatalf("bootstrap: %v", err)
		}
		if !production {
			if err := svc.SeedDemoIdentities(context.Background()); err != nil {
				t.Fatalf("seed demo identities: %v", err)
			}
		}
	}

	broker := sse.NewBroker()
	comp := compute.NewMockProvider(st)
	meter := metering.NewEngine(st)
	gw := gateway.New(st, meter, broker)
	wk := worker.New(st, comp, broker, filepath.Join(t.TempDir(), "objects"))
	srv := api.NewServer(st, authMgr, comp, meter, gw, wk, broker, "")
	srv.AttachIdentity(svc)
	if !production {
		srv.EnableDemo()
	}
	h := svc.Wrap(srv.RoutesWith(svc.Register, srv.RegisterDiscountSubmit(svc)))

	return &m0Stack{
		st: st, h: h, authMgr: authMgr, svc: svc,
		dir: dir, statePath: statePath, production: production, adminSubj: subject,
	}
}

func (s *m0Stack) nextIdem(prefix string) string {
	s.idemCounter++
	return fmt.Sprintf("qa-%s-%d", prefix, s.idemCounter)
}

// tokens
func (s *m0Stack) token(t *testing.T, subject string, role domain.Role, tenant string) string {
	t.Helper()
	tok, _, err := s.authMgr.Sign(&domain.User{ID: subject, Username: subject, Role: role, TenantID: tenant}, time.Hour)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return tok
}
func (s *m0Stack) adminToken(t *testing.T) string {
	return s.token(t, s.adminSubj, domain.RolePlatformAdmin, "")
}
func (s *m0Stack) guosenToken(t *testing.T) string {
	return s.token(t, "usr-ent-gx", domain.RoleEnterpriseAdmin, "t-gx")
}
func (s *m0Stack) cmbToken(t *testing.T) string {
	return s.token(t, "usr-ent-cmb", domain.RoleEnterpriseAdmin, "t-cmb")
}

// HTTP helpers
func doJSON(t *testing.T, h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	return doJSONH(t, h, method, path, token, body, nil)
}

func doJSONH(t *testing.T, h http.Handler, method, path, token string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, r)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func login(t *testing.T, h http.Handler, user, pass string) string {
	t.Helper()
	rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", "", map[string]string{
		"username": user, "password": pass,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login %s failed: %d %s", user, rec.Code, rec.Body.String())
	}
	var out struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Token
}

func decodeMap(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("decode body: %v: %s", err, rec.Body.String())
	}
	return m
}

// v2 write helpers
type grantSpec struct {
	Subject    string
	Department string
	Role       string
	Action     string
	Scope      domain.Scope
	Fields     []string
	Effect     string
	Reason     string
}

func (s *m0Stack) createDepartment(t *testing.T, adminTok, name string) string {
	t.Helper()
	rec := doJSONH(t, s.h, http.MethodPost, "/api/v2/departments", adminTok,
		map[string]any{"name": name, "reason": "QA 测试"},
		map[string]string{"Idempotency-Key": s.nextIdem("dept")})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create department: %d %s", rec.Code, rec.Body.String())
	}
	return decodeMap(t, rec)["id"].(string)
}

func (s *m0Stack) createMember(t *testing.T, adminTok, subject, dept string, enabled bool) (string, int) {
	t.Helper()
	rec := doJSONH(t, s.h, http.MethodPost, "/api/v2/members", adminTok,
		map[string]any{"subject": subject, "department": dept, "enabled": enabled, "reason": "QA 测试"},
		map[string]string{"Idempotency-Key": s.nextIdem("mem")})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create member: %d %s", rec.Code, rec.Body.String())
	}
	m := decodeMap(t, rec)
	return m["id"].(string), int(m["revision"].(float64))
}

func (s *m0Stack) createGrant(t *testing.T, adminTok string, g grantSpec) (string, int) {
	t.Helper()
	if g.Effect == "" {
		g.Effect = "allow"
	}
	if g.Fields == nil {
		g.Fields = []string{}
	}
	body := map[string]any{
		"subject": g.Subject, "department": g.Department, "role": g.Role,
		"action": g.Action, "scope": g.Scope, "fields": g.Fields,
		"effect": g.Effect, "reason": g.Reason,
	}
	rec := doJSONH(t, s.h, http.MethodPost, "/api/v2/role-grants", adminTok, body,
		map[string]string{"Idempotency-Key": s.nextIdem("grant")})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create grant: %d %s", rec.Code, rec.Body.String())
	}
	m := decodeMap(t, rec)
	return m["id"].(string), int(m["revision"].(float64))
}

func (s *m0Stack) listGrants(t *testing.T, adminTok, query string) []domain.RoleGrant {
	t.Helper()
	rec := doJSON(t, s.h, http.MethodGet, "/api/v2/role-grants?limit=100&"+query, adminTok, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list grants: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Items []domain.RoleGrant `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Items
}

func (s *m0Stack) revokeGrant(t *testing.T, adminTok, grantID string, revision int) {
	t.Helper()
	rec := doJSONH(t, s.h, http.MethodDelete, "/api/v2/role-grants/"+grantID, adminTok,
		map[string]any{"reason": "QA 撤销"},
		map[string]string{
			"Idempotency-Key": s.nextIdem("revoke"),
			"If-Match":        fmt.Sprintf("\"%d\"", revision),
		})
	if rec.Code != http.StatusOK {
		t.Fatalf("revoke grant %s: %d %s", grantID, rec.Code, rec.Body.String())
	}
}

func (s *m0Stack) listAudits(t *testing.T, adminTok, query string) []domain.AuditEntry {
	t.Helper()
	rec := doJSON(t, s.h, http.MethodGet, "/api/v2/audits?limit=100&"+query, adminTok, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list audits: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Items []domain.AuditEntry `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Items
}

func (s *m0Stack) revokeGrantsForAction(t *testing.T, adminTok, subject, action string) int {
	t.Helper()
	n := 0
	for _, g := range s.listGrants(t, adminTok, "subject="+subject) {
		if g.Action == action && !g.Revoked {
			s.revokeGrant(t, adminTok, g.ID, int(g.Revision))
			n++
		}
	}
	return n
}

// store file paths for journal/snapshot evidence checks.
func (s *m0Stack) journalPath() string  { return filepath.Join(s.dir, "m0", "commits.jsonl") }
func (s *m0Stack) snapshotPath() string { return filepath.Join(s.dir, "m0", "snapshot.json") }

func fileContains(t *testing.T, path string, needle string) bool {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return bytes.Contains(b, []byte(needle))
}

func fileBytes(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return b
}
