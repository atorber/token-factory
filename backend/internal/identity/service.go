package identity

import (
	"net/http"
	"strings"
	"time"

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

	// Server-resolved ownership for legacy single-resource routes.
	ownership OwnershipResolver

	// Server-resolved factory registry for scoped role grants. Absent a resolver,
	// only the historical default factory is resolvable (fail-closed).
	factoryResolver FactoryResolver

	// How often an active SSE connection re-checks its stream grant so a
	// revocation disconnects even when no further event arrives.
	streamRevokeInterval time.Duration
}

// FactoryResolver resolves a factory id to its owning center id. ok is false
// when the factory does not exist. Integration wires it to the inventory module's
// factory registry; without it non-default factories are rejected (fail closed).
type FactoryResolver func(factoryID string) (centerID string, ok bool)

// SetFactoryResolver installs the server-side factory registry used to validate
// the scope of role grants for non-default factories.
func (s *Service) SetFactoryResolver(r FactoryResolver) {
	s.factoryResolver = r
}

// resolveFactory reports whether a factory exists. The historical default factory
// always exists; any other factory must be resolved through the wired registry.
func (s *Service) resolveFactory(factoryID string) (centerID string, ok bool) {
	if factoryID == "" || factoryID == domain.DefaultFactoryID {
		return "", true
	}
	if s.factoryResolver == nil {
		return "", false
	}
	return s.factoryResolver(factoryID)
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

// WithStreamRevokeInterval overrides the revocation re-check interval for
// active SSE connections (default 150ms).
func WithStreamRevokeInterval(d time.Duration) Option {
	return func(s *Service) {
		if d > 0 {
			s.streamRevokeInterval = d
		}
	}
}

// New constructs the identity service. db must implement platform.Transactions
// (Track B's *store.Store). In production, demo identity switching and demo
// keys are disabled through Wrap and the /v2 surface.
func New(db platform.Transactions, authMgr *auth.Manager, production bool, opts ...Option) *Service {
	s := &Service{
		db:                   db,
		authMgr:              authMgr,
		production:           production,
		demoKeys:             make(map[string]struct{}),
		streamRevokeInterval: 150 * time.Millisecond,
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
	// Expose verified claims to downstream Authorize calls (tenant scope
	// resolution) on the same request. Drop any client-supplied claims first by
	// overwriting the context value with the server-verified token.
	*r = *r.WithContext(auth.WithClaims(r.Context(), claims))
	return claims.UserID, true
}

// SubjectFromRequest is the read-only principal resolver M1 modules wire as
// their SubjectResolver (production.WithSubjectResolver /
// capacity.WithSubjectResolver). It reuses the shared JWT manager so the M1
// /api/v2 surface resolves the same caller identity as the M0 identity layer.
func (s *Service) SubjectFromRequest(r *http.Request) (string, bool) {
	return s.subjectFromRequest(r)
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

		// Attach the server-verified bearer claims to the request context so
		// /api/v2 handlers and the policy engine can resolve the caller's
		// tenant boundary without re-parsing the token. Invalid/missing tokens
		// stay unauthenticated and are rejected by the target handler.
		if token := extractBearerToken(r); token != "" {
			if claims, err := s.authMgr.Verify(token); err == nil && claims != nil && claims.UserID != "" {
				r = r.WithContext(auth.WithClaims(r.Context(), claims))
			}
		}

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

		// Legacy sensitive read/list/detail/export/download routes and the
		// price-publish write entry are enforced against the identity policy
		// with server-resolved ownership and per-row/per-field filtering.
		if rule, params := matchLegacyRule(r.Method, path); rule != nil {
			s.serveLegacyRule(w, r, next, rule, params)
			return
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
