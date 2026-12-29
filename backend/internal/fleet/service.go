package fleet

import (
	"net/http"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/v21"
)

// certTTL is the virtual agent certificate lifetime (mock; no real TLS).
const certTTL = 24 * time.Hour

// shiftRFC3339 adds d to an RFC3339 UTC timestamp, returning a new RFC3339 string.
func shiftRFC3339(t string, d time.Duration) string {
	ts, err := time.Parse(time.RFC3339, t)
	if err != nil {
		ts = time.Now().UTC()
	}
	return ts.Add(d).UTC().Format(time.RFC3339)
}

// HealthSink is notified on node lost / reconnected transitions (WIRING.md §7c:
// drives D endpoint drain and E capacity recomputation at integration time).
type HealthSink func(nodeID string, lost bool, health string)

// Service is the fleet vertical slice. It is the sole writer of AgentBinding,
// bootstrap checkpoints and operation tasks. It satisfies platform.RegisterRoutes
// (management surface: /api/v2/node-operations, /api/v2/operations).
type Service struct {
	store     *Store
	bootstrap BootstrapAdapter
	ops       OperationsAdapter // nil => ADAPTER_UNAVAILABLE (首期关闭)

	authz      platform.Authorizer
	subject    func(*http.Request) (string, bool)
	healthSink HealthSink

	factoryID string
	clock     func() string // RFC3339 UTC
	hb        HeartbeatConfig
}

// Option customizes a Service.
type Option func(*Service)

// WithAuthorizer injects the cross-module authorization check.
func WithAuthorizer(a platform.Authorizer) Option { return func(s *Service) { s.authz = a } }

// WithSubjectResolver injects subject resolution (tests/integration).
func WithSubjectResolver(fn func(*http.Request) (string, bool)) Option {
	return func(s *Service) { s.subject = fn }
}

// WithHealthSink registers a callback invoked when a node transitions lost/healthy.
func WithHealthSink(fn HealthSink) Option { return func(s *Service) { s.healthSink = fn } }

// WithClock fixes the service clock for deterministic tests.
func WithClock(fn func() string) Option { return func(s *Service) { s.clock = fn } }

// WithHeartbeat overrides liveness thresholds (default 15s / 3 missed).
func WithHeartbeat(hb HeartbeatConfig) Option { return func(s *Service) { s.hb = hb } }

// New constructs the fleet service. Adapters may be nil to model "not configured"
// (bootstrap/ops each answer ADAPTER_UNAVAILABLE when nil).
func New(store *Store, bootstrap BootstrapAdapter, ops OperationsAdapter, opts ...Option) *Service {
	s := &Service{
		store:     store,
		bootstrap: bootstrap,
		ops:       ops,
		factoryID: domain.DefaultFactoryID,
		clock:     nowRFC3339,
		hb:        DefaultHeartbeat(),
	}
	for _, o := range opts {
		o(s)
	}
	return s
}

func (s *Service) now() string { return s.clock() }

// Store exposes the underlying store for tests/integration wiring.
func (s *Service) Store() *Store { return s.store }

// OpsAdapter returns the configured external ops adapter (nil = off).
func (s *Service) OpsAdapter() OperationsAdapter { return s.ops }

// OpsAvailable reports whether the external operations platform is configured.
func (s *Service) OpsAvailable() bool { return s.ops != nil }

var _ = v21.TakeoverManaged // keep vocabulary import for the doc linkage

// Register satisfies platform.RegisterRoutes (wired by the integrator via
// RoutesWith in backend/cmd/server/main.go, A-CONTRACTS §4 routing boundary).
var _ platform.RegisterRoutes = (*Service)(nil).Register
