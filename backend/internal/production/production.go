// Package production implements the M1-P production line vertical slice
// (docs/v2/contracts/M1-CONTRACTS.md §4.3): line creation, scaling, preheat,
// commission, rollback, drain and release. It owns backend/internal/production
// only and depends on the frozen domain/m1.go, platform/m1.go and the
// platform.M1Store / platform.Authorizer / platform.RuntimeAdapter seams.
package production

import (
	"net/http"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/routing/dstore"
)

// Line status enum (M1-CONTRACTS §2.3). Frozen values; the transition order is
// planned → allocated → deploying → preheating → accepting → serving →
// draining → offline.
const (
	LinePlanned    = "planned"
	LineAllocated  = "allocated"
	LineDeploying  = "deploying"
	LinePreheating = "preheating"
	LineAccepting  = "accepting"
	LineServing    = "serving"
	LineDraining   = "draining"
	LineOffline    = "offline"

	RevDeploying  = "deploying"
	RevPreheating = "preheating"
	RevAccepting  = "accepting"
	RevActive     = "active"
	RevRetired    = "retired"

	InstPending    = "pending"
	InstRunning    = "running"
	InstDrained    = "drained"
	InstTerminated = "terminated"

	HealthHealthy   = "healthy"
	HealthDegraded  = "degraded"
	HealthUnhealthy = "unhealthy"
)

// SubjectResolver resolves an authenticated principal (User.ID) from a request.
// Integration wires this to identity's bearer-token verification; the default
// refuses every request so nothing is reachable until wiring (default deny).
type SubjectResolver func(*http.Request) (string, bool)

// Service is the M1-P production line service. It satisfies platform.RegisterRoutes.
type Service struct {
	db   platform.M1Store
	auth platform.Authorizer
	rt   platform.RuntimeAdapter

	subject SubjectResolver
	clock   func() time.Time

	// placements is the D-track line-placement collection (cluster pinning,
	// joint acceptance) — in-memory adapter by default; integration swaps in
	// dstore.NewStoreCollection over the shared *store.Store.
	placements dstore.CollectionStore[StoredLinePlacement]
}

// Option configures a Service.
type Option func(*Service)

// WithSubjectResolver injects the principal resolver (integration wiring point).
func WithSubjectResolver(fn SubjectResolver) Option {
	return func(s *Service) { s.subject = fn }
}

// WithClock injects a fixed clock for deterministic timestamps and IDs in tests.
func WithClock(fn func() time.Time) Option {
	return func(s *Service) { s.clock = fn }
}

// WithPlacementsStore injects the D-track line-placement collection (default:
// an in-memory adapter).
func WithPlacementsStore(c dstore.CollectionStore[StoredLinePlacement]) Option {
	return func(s *Service) { s.placements = c }
}

// New constructs the production line service. db must implement
// platform.M1Store; rt is the runtime adapter (MockRuntime in M1).
func New(db platform.M1Store, auth platform.Authorizer, rt platform.RuntimeAdapter, opts ...Option) *Service {
	s := &Service{
		db:      db,
		auth:    auth,
		rt:      rt,
		subject: func(*http.Request) (string, bool) { return "", false },
		clock:   func() time.Time { return time.Now().UTC() },
	}
	for _, o := range opts {
		o(s)
	}
	if s.placements == nil {
		s.placements = dstore.NewCollection[StoredLinePlacement](nil)
	}
	return s
}

func (s *Service) now() string { return s.clock().Format(time.RFC3339) }

// Register mounts the /api/v2/lines surface (M1-CONTRACTS §4.3).
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/lines", s.handleCreateLine)
	mux.HandleFunc("GET /api/v2/lines", s.handleListLines)
	mux.HandleFunc("GET /api/v2/lines/{id}", s.handleGetLine)
	mux.HandleFunc("POST /api/v2/lines/{id}/scale", s.handleScale)
	mux.HandleFunc("POST /api/v2/lines/{id}/preheat", s.handlePreheat)
	mux.HandleFunc("POST /api/v2/lines/{id}/commission", s.handleCommission)
	mux.HandleFunc("POST /api/v2/lines/{id}/rollback", s.handleRollback)
	mux.HandleFunc("POST /api/v2/lines/{id}/drain", s.handleDrain)
	mux.HandleFunc("POST /api/v2/lines/{id}/release", s.handleRelease)
}

// lineScope returns the authorization scope for a single production line.
func lineScope(lineID string) domain.Scope {
	return domain.Scope{FactoryID: domain.DefaultFactoryID, ResourceID: lineID}
}

// factoryScope returns the top-level scope used for list actions.
func factoryScope() domain.Scope {
	return domain.Scope{FactoryID: domain.DefaultFactoryID}
}
