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
// group-devices/placements/decommissions. It satisfies platform.RegisterRoutes.
type Service struct {
	store     *Store
	adapter   ClusterAdapter
	managed   ManagedProbe
	opsProbe  OperationProbe
	revoker   AgentRevoker
	endpoints EndpointProbe
	locks     LockProbe
	leases    LeaseProbe
	leaseFeed LeaseFeeder
	billing   BillingHook
	handover  HandoverAdapter
	factoryID string
	clock     func() string

	authz   platform.Authorizer
	subject func(*http.Request) (string, bool)
}

// Option customizes a Service.
type Option func(*Service)

// WithManagedProbe injects the fleet managed/health probe.
func WithManagedProbe(m ManagedProbe) Option { return func(s *Service) { s.managed = m } }

// WithOperationProbe injects the fleet active-operations probe (V21-19).
func WithOperationProbe(p OperationProbe) Option { return func(s *Service) { s.opsProbe = p } }

// WithAgentRevoker injects the fleet agent revocation hook (V21-20).
func WithAgentRevoker(r AgentRevoker) Option { return func(s *Service) { s.revoker = r } }

// WithEndpointProbe injects the D-track endpoint impact/withdraw seam (V21-19/20).
func WithEndpointProbe(p EndpointProbe) Option { return func(s *Service) { s.endpoints = p } }

// WithLockProbe injects the E-track active-locks seam (V21-19).
func WithLockProbe(p LockProbe) Option { return func(s *Service) { s.locks = p } }

// WithLeaseProbe injects the B-track lease summary seam (V21-20).
func WithLeaseProbe(p LeaseProbe) Option { return func(s *Service) { s.leases = p } }

// WithLeaseFeeder injects the B-track lease-ref feeder for Placement (WIRING §7a).
func WithLeaseFeeder(f LeaseFeeder) Option { return func(s *Service) { s.leaseFeed = f } }

// WithBillingHook injects the B/E billing/cost handoff sink (V21-20).
func WithBillingHook(h BillingHook) Option { return func(s *Service) { s.billing = h } }

// WithHandoverAdapter injects the base-platform handover receipt adapter (V21-20).
func WithHandoverAdapter(a HandoverAdapter) Option { return func(s *Service) { s.handover = a } }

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
