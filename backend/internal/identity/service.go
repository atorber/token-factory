package identity

import (
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Compile-time interface guarantees.
var _ platform.Authorizer = (*Service)(nil)

// Service is the M0 identity & isolation vertical slice. It owns the default
// factory, departments, members, role grants and audit trail; exposes the
// /api/v2 management surface; and protects the legacy /api/v1 and SSE surface
// through Wrap. It satisfies platform.Authorizer and platform.RegisterRoutes.
type Service struct {
	db         platform.Transactions
	authMgr    *auth.Manager
	production bool

	// Bootstrap configuration (integration-supplied).
	bootstrapAdmin string // subject ID bound as first factory admin
	bootstrapName  string

	// Demo API key plaintexts to block on the /v1 data plane in production.
	demoKeys map[string]struct{}
}

type Option func(*Service)

// WithBootstrapAdmin configures the subject bound as the first factory
// administrator by Bootstrap on a fresh database.
func WithBootstrapAdmin(subjectID, displayName string) Option {
	return func(s *Service) {
		s.bootstrapAdmin = subjectID
		s.bootstrapName = displayName
	}
}

// WithDemoKeys registers demo API key plaintexts whose hashes must be refused on
// the /v1 data plane when running in production.
func WithDemoKeys(keys ...string) Option {
	return func(s *Service) {
		for _, k := range keys {
			if k != "" {
				s.demoKeys[auth.HashAPIKey(k)] = struct{}{}
			}
		}
	}
}

// New constructs the identity service. db must implement platform.Transactions
// (Track B's *store.Store). In production, demo identity switching and demo
// keys are disabled through Wrap and the /v2 surface.
func New(db platform.Transactions, authMgr *auth.Manager, production bool, opts ...Option) *Service {
	s := &Service{
		db:         db,
		authMgr:    authMgr,
		production: production,
		demoKeys:   make(map[string]struct{}),
	}
	for _, o := range opts {
		o(s)
	}
	return s
}

// subjectFromRequest verifies the bearer token and returns the principal
// (User.ID). It returns ok=false when unauthenticated.
func (s *Service) subjectFromRequest(r *http.Request) (string, bool) {
	token := extractBearerToken(r)
	if token == "" {
		return "", false
	}
	claims, err := s.authMgr.Verify(token)
	if err != nil || claims.UserID == "" {
		return "", false
	}
	return claims.UserID, true
}

func extractBearerToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	if q := r.URL.Query().Get("token"); q != "" {
		return q
	}
	return ""
}

// Register mounts the /api/v2 management surface. It implements
// platform.RegisterRoutes so it can be passed to Server.RoutesWith.
func (s *Service) Register(mux *http.ServeMux) {
	// Identity context
	mux.HandleFunc("GET /api/v2/me", s.handleMe)
	// Factory
	mux.HandleFunc("GET /api/v2/factories", s.handleListFactories)
	// Departments
	mux.HandleFunc("GET /api/v2/departments", s.handleListDepartments)
	mux.HandleFunc("POST /api/v2/departments", s.handleCreateDepartment)
	// Members
	mux.HandleFunc("GET /api/v2/members", s.handleListMembers)
	mux.HandleFunc("POST /api/v2/members", s.handleCreateMember)
	mux.HandleFunc("PATCH /api/v2/members/{id}", s.handleUpdateMember)
	// Role grants
	mux.HandleFunc("GET /api/v2/role-grants", s.handleListGrants)
	mux.HandleFunc("GET /api/v2/role-grants/{id}", s.handleGetGrant)
	mux.HandleFunc("POST /api/v2/role-grants", s.handleCreateGrant)
	mux.HandleFunc("DELETE /api/v2/role-grants/{id}", s.handleRevokeGrant)
	// Audit
	mux.HandleFunc("GET /api/v2/audits", s.handleListAudits)
}

// Wrap protects the legacy /api/v1 and /v1 surface. It is the single guard for
// old management routes, exports, downloads and SSE, enforced before the inner
// handler runs and, for streams and /me, on the response as well.
func (s *Service) Wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path

		// Production never performs demo identity switching; strip the demo-key
		// echo from /me so demo secrets cannot leak into the console.
		if s.production {
			if r.Method == http.MethodPost && (path == "/api/v1/auth/switch-demo" || path == "/api/v1/system/reset") {
				writeAPIError(w, http.StatusForbidden, CodeForbidden, "生产环境已禁用演示身份切换", newTrace(), false, nil)
				return
			}
			if r.Method == http.MethodGet && path == "/api/v1/auth/me" {
				s.serveStrippedMe(w, r, next)
				return
			}
		}

		// SSE: same authorization policy as management/export, plus per-event
		// scope filtering and immediate disconnect on revocation.
		if path == "/api/v1/stream" {
			s.serveStream(w, r, next)
			return
		}

		// Legacy sensitive read/export routes are checked against the identity
		// grants for the effective (factory, tenant) scope.
		if action, ok := legacyReadAction(path); ok {
			if !s.authorizeLegacyPath(w, r, action) {
				return
			}
		}

		// Production refuses demo API keys on the data plane.
		if s.production && strings.HasPrefix(path, "/v1/") {
			if token := extractBearerToken(r); token != "" {
				if _, demo := s.demoKeys[auth.HashAPIKey(token)]; demo {
					writeAPIError(w, http.StatusForbidden, CodeForbidden, "生产环境已禁用演示密钥", newTrace(), false, nil)
					return
				}
			}
		}

		next.ServeHTTP(w, r)
	})
}

// legacyReadAction maps a legacy GET route to the identity action required to
// read or export it. Unknown paths are left untouched by Wrap (the inner
// handler still applies its legacy role checks).
func legacyReadAction(path string) (string, bool) {
	switch {
	case path == "/api/v1/production/requests":
		return "request.read", true
	case path == "/api/v1/enterprise/usage":
		return "request.read", true
	case path == "/api/v1/enterprise/billing":
		return "bill.read", true
	case path == "/api/v1/ops/audit":
		return "audit.read", true
	case strings.HasPrefix(path, "/api/v1/production/batches/") && strings.HasSuffix(path, "/download"):
		return "export", true
	case path == "/api/v1/ops/tenants":
		return "factory.read", true
	default:
		return "", false
	}
}

// effectiveScope derives the (factory, tenant) scope that a legacy request
// targets, mirroring the legacy resolveTenantScope behavior so an operator may
// still pass ?tenantId= while consumer principals stay pinned to their tenant.
func (s *Service) effectiveScope(r *http.Request, subject string) domain.Scope {
	scope := domain.Scope{FactoryID: domain.DefaultFactoryID}
	claims, err := s.authMgr.Verify(extractBearerToken(r))
	if err != nil || claims == nil {
		return scope
	}
	if claims.Role.IsOps() {
		if q := r.URL.Query().Get("tenantId"); q != "" {
			scope.TenantID = q
		} else {
			scope.TenantID = "t-gx"
		}
	} else {
		scope.TenantID = claims.TenantID
	}
	if p := r.URL.Query().Get("project"); p != "" {
		scope.ProjectID = p
	}
	return scope
}

// authorizeLegacyPath authorizes a legacy read/export request and writes a 403
// error without leaking data when denied.
func (s *Service) authorizeLegacyPath(w http.ResponseWriter, r *http.Request, action string) bool {
	subject, ok := s.subjectFromRequest(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "请先登录", newTrace(), false, nil)
		return false
	}
	scope := s.effectiveScope(r, subject)
	if err := s.Authorize(r.Context(), subject, action, scope, nil); err != nil {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return false
	}
	return true
}
