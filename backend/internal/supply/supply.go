// Package supply implements the M1-S track: base compute supply offers, demand,
// batch delivery acceptance, trial rent costs and release.
package supply

import (
	"net/http"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Service is the M1-S supply & trial-rent vertical slice.
type Service struct {
	db      platform.M1Store
	authz   platform.Authorizer
	mkt     platform.ComputeMarketplace
	subject func(*http.Request) (string, bool)
	clock   func() string
}

// Option customizes a Service. New must remain callable with the frozen
// three-argument signature; options carry the integration wiring (bearer-token
// verification) that platform.Authorizer does not expose.
type Option func(*Service)

// WithAuthenticator wires bearer-token verification using the shared JWT
// manager, so handlers can identify the caller subject before authorizing.
func WithAuthenticator(mgr *auth.Manager) Option {
	return WithSubjectResolver(func(r *http.Request) (string, bool) {
		token := extractBearerToken(r)
		if token == "" {
			return "", false
		}
		claims, err := mgr.Verify(token)
		if err != nil || claims.UserID == "" {
			return "", false
		}
		*r = *r.WithContext(auth.WithClaims(r.Context(), claims))
		return claims.UserID, true
	})
}

// WithSubjectResolver injects a custom subject resolver (used by tests and by
// integration stacks that already have a request principal).
func WithSubjectResolver(fn func(*http.Request) (string, bool)) Option {
	return func(s *Service) { s.subject = fn }
}

// WithClock fixes the service clock (RFC3339 UTC) for deterministic timestamps.
func WithClock(fn func() string) Option {
	return func(s *Service) { s.clock = fn }
}

// New constructs the supply service. db must satisfy platform.M1Store
// (*store.Store), auth platform.Authorizer (identity.Service), mkt
// platform.ComputeMarketplace (compute.Marketplace or another adapter).
func New(db platform.M1Store, authz platform.Authorizer, mkt platform.ComputeMarketplace, opts ...Option) *Service {
	s := &Service{db: db, authz: authz, mkt: mkt, clock: nowUTC}
	for _, o := range opts {
		o(s)
	}
	return s
}

// Register mounts the M1-S /api/v2 surface (docs/v2/contracts/M1-CONTRACTS.md
// §4.1). It implements platform.RegisterRoutes.
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v2/supply/offers", s.handleListOffers)
	mux.HandleFunc("POST /api/v2/compute-demands", s.handleCreateDemand)
	mux.HandleFunc("GET /api/v2/compute-demands/{id}", s.handleGetDemand)
	mux.HandleFunc("POST /api/v2/deliveries/{id}/accept", s.handleAcceptDelivery)
	mux.HandleFunc("POST /api/v2/deliveries/{id}/release", s.handleReleaseDelivery)
	mux.HandleFunc("GET /api/v2/deliveries/{id}/charges", s.handleListCharges)
}

func extractBearerToken(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if len(h) > 7 && (h[:7] == "Bearer " || h[:7] == "bearer ") {
		return h[7:]
	}
	if q := r.URL.Query().Get("token"); q != "" {
		return q
	}
	return ""
}

// require verifies the caller and authorizes a whole-object action over the
// given scope. On failure it writes the standard error body and returns false.
func (s *Service) require(w http.ResponseWriter, r *http.Request, action string, scope domain.Scope) (string, bool) {
	if s.subject == nil {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未配置令牌校验", newTrace(), false, nil)
		return "", false
	}
	subject, ok := s.subject(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未登录或登录已过期", newTrace(), false, nil)
		return "", false
	}
	if err := s.authz.Authorize(r.Context(), subject, action, scope, nil); err != nil {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return "", false
	}
	return subject, true
}
