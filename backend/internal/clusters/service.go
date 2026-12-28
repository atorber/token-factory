package clusters

import (
	"net/http"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ManagedProbe reports whether a node is still managed/healthy (supplied by the
// fleet track in integration). Join/scale reject unmanaged nodes.
type ManagedProbe interface {
	NodeManaged(nodeID string) bool
	NodeHealth(nodeID string) string
}

// Service is the clusters vertical slice: sole writer of clusters/members/groups/
// group-devices/placements. It satisfies platform.RegisterRoutes.
type Service struct {
	store     *Store
	adapter   ClusterAdapter
	managed   ManagedProbe
	factoryID string
	clock     func() string

	authz   platform.Authorizer
	subject func(*http.Request) (string, bool)
}

// Option customizes a Service.
type Option func(*Service)

// WithManagedProbe injects the fleet managed/health probe.
func WithManagedProbe(m ManagedProbe) Option { return func(s *Service) { s.managed = m } }

// WithClock fixes the service clock.
func WithClock(fn func() string) Option { return func(s *Service) { s.clock = fn } }

// WithAuthorizer injects the authorization check.
func WithAuthorizer(a platform.Authorizer) Option { return func(s *Service) { s.authz = a } }

// WithSubjectResolver injects subject resolution.
func WithSubjectResolver(fn func(*http.Request) (string, bool)) Option {
	return func(s *Service) { s.subject = fn }
}

// New constructs the clusters service.
func New(store *Store, adapter ClusterAdapter, opts ...Option) *Service {
	s := &Service{
		store:     store,
		adapter:   adapter,
		factoryID: domain.DefaultFactoryID,
		clock:     nowRFC,
	}
	for _, o := range opts {
		o(s)
	}
	return s
}

func (s *Service) now() string { return s.clock() }

// Store exposes the store (tests/integration).
func (s *Service) Store() *Store { return s.store }

// SetManaged injects the managed probe at runtime (used where WithManagedProbe is
// inconvenient).
func (s *Service) SetManaged(m ManagedProbe) { s.managed = m }

// Register satisfies platform.RegisterRoutes (wired by the integrator via
// RoutesWith; A-CONTRACTS §4).
var _ platform.RegisterRoutes = (*Service)(nil).Register
