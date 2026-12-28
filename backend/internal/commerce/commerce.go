// Package commerce implements the M2-B track (经营与商务): customer,
// opportunity, requirement normalization, quote simulation, price base, contract
// versioning/activation, project activation and entitlements. It is a vertical
// slice over platform.M2Store and depends on platform.CapacityLocker for the
// physical-capacity lock during contract activation.
package commerce

import (
	"context"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Service is the M2-B commerce vertical slice.
type Service struct {
	db      platform.M2Store
	authz   platform.Authorizer
	m1      platform.M1Store        // read-only M1 baselines/offers for quote cost
	locker  platform.CapacityLocker // capacity lock write entrypoint (planning)
	subject func(*http.Request) (string, bool)
	clock   func() time.Time
}

// Option customizes a Service. New keeps a frozen two-argument signature; the
// options carry the integration wiring (bearer verification, capacity locker,
// M1 store, clock) that platform.Authorizer/M2Store do not expose.
type Option func(*Service)

// WithAuthenticator wires bearer-token verification using the shared JWT
// manager, mirroring supply.WithAuthenticator.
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

// WithSubjectResolver injects a custom subject resolver (tests and integration).
func WithSubjectResolver(fn func(*http.Request) (string, bool)) Option {
	return func(s *Service) { s.subject = fn }
}

// WithCapacityLocker wires the capacity write entrypoint (planning.Service).
func WithCapacityLocker(locker platform.CapacityLocker) Option {
	return func(s *Service) { s.locker = locker }
}

// WithM1Store wires the read-only M1 snapshot (baselines/offers) consumed as
// capacity-lock input and quote cost basis.
func WithM1Store(m1 platform.M1Store) Option {
	return func(s *Service) { s.m1 = m1 }
}

// WithClock fixes the service clock (UTC) for deterministic timestamps.
func WithClock(fn func() time.Time) Option {
	return func(s *Service) { s.clock = fn }
}

// New constructs the commerce service. db must satisfy platform.M2Store
// (*store.Store), auth platform.Authorizer (identity.Service). Options carry the
// cross-module wiring (see docs/v2/contracts/M2-CONTRACTS.md §7).
func New(db platform.M2Store, authz platform.Authorizer, opts ...Option) *Service {
	s := &Service{db: db, authz: authz, clock: time.Now}
	for _, o := range opts {
		o(s)
	}
	return s
}

// Register mounts the M2-B /api/v2 surface (docs/v2/contracts/M2-CONTRACTS.md
// §4.1/§4.2). It implements platform.RegisterRoutes.
func (s *Service) Register(mux *http.ServeMux) {
	// customers / opportunities / requirements / quotes / prices (§4.1)
	mux.HandleFunc("POST /api/v2/customers", s.handleCreateCustomer)
	mux.HandleFunc("GET /api/v2/customers", s.handleListCustomers)
	mux.HandleFunc("GET /api/v2/customers/{id}", s.handleGetCustomer)
	mux.HandleFunc("POST /api/v2/opportunities", s.handleCreateOpportunity)
	mux.HandleFunc("GET /api/v2/opportunities", s.handleListOpportunities)
	mux.HandleFunc("GET /api/v2/opportunities/{id}", s.handleGetOpportunity)
	mux.HandleFunc("POST /api/v2/requirements", s.handleCreateRequirement)
	mux.HandleFunc("POST /api/v2/requirements/normalize", s.handleNormalize)
	mux.HandleFunc("GET /api/v2/requirements", s.handleListRequirements)
	mux.HandleFunc("GET /api/v2/requirements/{id}", s.handleGetRequirement)
	mux.HandleFunc("POST /api/v2/quotes/simulate", s.handleSimulateQuote)
	mux.HandleFunc("POST /api/v2/quotes", s.handleSaveQuote)
	mux.HandleFunc("GET /api/v2/quotes", s.handleListQuotes)
	mux.HandleFunc("GET /api/v2/quotes/{id}", s.handleGetQuote)
	mux.HandleFunc("POST /api/v2/prices", s.handleCreatePriceBase)
	mux.HandleFunc("GET /api/v2/prices", s.handleListPriceBases)
	mux.HandleFunc("GET /api/v2/prices/{id}", s.handleGetPriceBase)

	// contracts / projects (§4.2)
	mux.HandleFunc("POST /api/v2/contracts", s.handleCreateContract)
	mux.HandleFunc("GET /api/v2/contracts", s.handleListContracts)
	mux.HandleFunc("GET /api/v2/contracts/{id}", s.handleGetContract)
	mux.HandleFunc("GET /api/v2/contracts/{id}/service-items", s.handleListContractServiceItems)
	mux.HandleFunc("GET /api/v2/contracts/{id}/versions", s.handleListContractVersions)
	mux.HandleFunc("POST /api/v2/contracts/{id}/versions", s.handleAddContractVersion)
	mux.HandleFunc("POST /api/v2/contracts/{id}/sign", s.handleSignContract)
	mux.HandleFunc("POST /api/v2/contracts/{id}/activate", s.handleActivateContract)
	mux.HandleFunc("POST /api/v2/contracts/{id}/renew", s.handleRenewContract)
	mux.HandleFunc("POST /api/v2/contracts/{id}/change", s.handleChangeContract)
	mux.HandleFunc("POST /api/v2/contracts/{id}/terminate", s.handleTerminateContract)
	mux.HandleFunc("POST /api/v2/projects", s.handleCreateProject)
	mux.HandleFunc("GET /api/v2/projects", s.handleListProjects)
	mux.HandleFunc("GET /api/v2/projects/{id}", s.handleGetProject)
	mux.HandleFunc("GET /api/v2/projects/{id}/entitlements", s.handleListEntitlements)
	mux.HandleFunc("GET /api/v2/projects/{id}/quotas", s.handleListProjectQuotas)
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

// require verifies the caller and authorizes a whole-object action over the
// given scope, mirroring supply.Service.require.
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

// writeResult writes a platform.Result or maps the two soft failures stored by
// the single writer (idempotency conflict / storage unavailable).
func (s *Service) writeResult(w http.ResponseWriter, res platform.Result, err error) {
	if err != nil {
		if isIdempotencyConflict(err) {
			writeAPIError(w, http.StatusConflict, CodeIdempotencyConflict, "幂等键内容冲突", newTrace(), false, nil)
		} else {
			writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTrace(), true, nil)
		}
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(res.Status)
	_, _ = w.Write(res.Body)
	_, _ = w.Write([]byte("\n"))
}

// writeParams gathers Idempotency-Key and (optionally) If-Match preconditions.
func writeParams(w http.ResponseWriter, r *http.Request, needIfMatch bool) (idemKey string, wantRev uint64, ok bool) {
	idemKey = strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少 Idempotency-Key", newTrace(), false, nil)
		return "", 0, false
	}
	if !needIfMatch {
		return idemKey, 0, true
	}
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	var has bool
	wantRev, has = parseIfMatch(ifMatch)
	if !has {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少或非法的 If-Match", newTrace(), false, nil)
		return "", 0, false
	}
	return idemKey, wantRev, true
}

func factoryScope() domain.Scope { return domain.Scope{FactoryID: factoryID} }

// backgroundContext is used for read-time authorization re-checks that only
// inspect the latest identity state (the identity service ignores the ctx).
func backgroundContext() context.Context { return context.Background() }

// m1Snapshot returns a committed M1 copy for the capacity locker; a nil-with-no
// M1 store yields an empty read-only state (matching the zero-copy contract).
func (s *Service) m1Snapshot() domain.M1State {
	if s.m1 == nil {
		return domain.M1State{}
	}
	var out domain.M1State
	s.m1.ReadM1(func(st domain.M1State) { out = st })
	return out
}
