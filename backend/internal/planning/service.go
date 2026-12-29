// Package planning implements the M2-P track: capacity ledger/reservation/planning
// vertical slice. It owns the unique capacity write path (Reserve/Move/Release) and
// the /api/v2 plans/capacity/reservations surface, reading M1 lines/capacity/
// baselines/offers through platform.M1Store.
package planning

import (
	"net/http"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Service is the M2-P planning & capacity vertical slice. It satisfies both
// platform.CapacityLocker (the cross-module capacity write entrypoint) and
// platform.RegisterRoutes (the /api/v2 planning surface).
type Service struct {
	db      platform.M2Store
	m1      platform.M1Store
	authz   platform.Authorizer
	subject func(*http.Request) (string, bool)
	clock   func() string // RFC3339 UTC string

	// Declared shared bottleneck budgets (C3): budget id → budget, line id → budget.
	budgets         map[string]BottleneckBudget
	budgetOf        map[string]string
	missingBudgetOf map[string]string

	// supplyQualifier overrides a supply's write-path eligibility/supply version
	// from the D-track eligibility snapshot (quality.SupplyEligibility). It returns
	// (version, eligible, ok) for a stable supplyId; ok=false means "no D record,
	// fall back to the line-status/SHA derivation". A disabled D eligibility wins
	// over a serving line; a bumped D supply version makes a prior preview stale.
	supplyQualifier func(supplyID string) (version string, eligible bool, ok bool)
}

// var _ platform.CapacityLocker = (*Service)(nil) — planning is the sole owner of
// the capacity write path (CapacitySlice/Reservation).
var _ platform.CapacityLocker = (*Service)(nil)

// Option customizes a Service. New must remain callable with the frozen
// two-argument signature; options carry the integration wiring.
type Option func(*Service)

// WithM1Store injects the M1 read surface (lines/capacity/baselines/offers).
func WithM1Store(m1 platform.M1Store) Option {
	return func(s *Service) { s.m1 = m1 }
}

// WithSubjectResolver injects a request-principal resolver (tests / integration).
func WithSubjectResolver(fn func(*http.Request) (string, bool)) Option {
	return func(s *Service) { s.subject = fn }
}

// WithAuthenticator wires bearer-token verification through the shared JWT manager.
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
		return claims.UserID, true
	})
}

// WithClock fixes the service clock (RFC3339 UTC) for deterministic timestamps.
func WithClock(fn func() string) Option {
	return func(s *Service) { s.clock = fn }
}

// WithSupplyQualifier injects the D-track supply eligibility/version resolver so
// the planning write/read path honours a disabled or bumped supply (A-CONTRACTS
// §3.3 C2 / DIFF-3). ok=false falls back to the pre-D line-status/SHA
// derivation, so existing callers without D data behave unchanged.
func WithSupplyQualifier(fn func(supplyID string) (version string, eligible bool, ok bool)) Option {
	return func(s *Service) { s.supplyQualifier = fn }
}

// New constructs the planning service. db must satisfy platform.M2Store
// (*store.Store); auth platform.Authorizer (identity.Service).
func New(db platform.M2Store, authz platform.Authorizer, opts ...Option) *Service {
	s := &Service{db: db, authz: authz, clock: nowUTC}
	for _, o := range opts {
		o(s)
	}
	return s
}

// nowUnix returns the service clock as a time.Time (for the CapacityLocker
// interface, which receives time.Time). It tolerates an unset clock.
func (s *Service) nowTime() time.Time {
	if s.clock != nil {
		if t, err := time.Parse(time.RFC3339, s.clock()); err == nil {
			return t
		}
	}
	return time.Now().UTC()
}

// Register mounts the M2-P /api/v2 surface (M2-CONTRACTS §4.3).
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/plans/simulate", s.handleSimulatePlan)
	mux.HandleFunc("POST /api/v2/plans", s.handleCreatePlan)
	mux.HandleFunc("GET /api/v2/plans", s.handleListPlans)
	mux.HandleFunc("GET /api/v2/plans/{id}", s.handleGetPlan)
	mux.HandleFunc("GET /api/v2/plans/{id}/supply-demand", s.handleSupplyDemand)
	mux.HandleFunc("GET /api/v2/capacity", s.handleListCapacity)
	mux.HandleFunc("GET /api/v2/capacity/maintenance", s.handleListMaintenance)
	// V2.1 ledger read surface (A-CONTRACTS §3.5 frozen paths). Specific literals:
	// no overlap with the M1 route GET /api/v2/capacity/lines/{id}.
	mux.HandleFunc("GET /api/v2/capacity/ledgers", s.handleListLedgerPoints)
	mux.HandleFunc("GET /api/v2/capacity/ledgers/{ledgerId}", s.handleGetLedgerPoint)
	mux.HandleFunc("GET /api/v2/capacity/ledgers/{ledgerId}/slices", s.handleListLedgerSlices)
	mux.HandleFunc("GET /api/v2/capacity/supply", s.handleListSupply)
	mux.HandleFunc("GET /api/v2/capacity/summary", s.handleCapacitySummary)
	mux.HandleFunc("GET /api/v2/capacity/gaps", s.handleGapAudit)
	mux.HandleFunc("POST /api/v2/capacity/gaps/preview", s.handleGapPreview)
	mux.HandleFunc("POST /api/v2/reservations", s.handleReserve)
	mux.HandleFunc("GET /api/v2/reservations", s.handleListReservations)
	mux.HandleFunc("GET /api/v2/reservations/{id}", s.handleGetReservation)
	mux.HandleFunc("GET /api/v2/reservations/{id}/slices", s.handleListReservationSlices)
	mux.HandleFunc("POST /api/v2/reservations/{id}/move", s.handleMoveReservation)
	mux.HandleFunc("POST /api/v2/reservations/{id}/release", s.handleReleaseReservation)
	mux.HandleFunc("POST /api/v2/capacity/low-hit-stress", s.handleRecordLowHitStress)
	mux.HandleFunc("GET /api/v2/capacity/low-hit-stress", s.handleListLowHitStress)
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
// factory scope. On failure it writes the standard error body and returns false.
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
