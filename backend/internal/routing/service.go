// Package routing implements the M3-R track (routing/gateway/batch runtime):
// rule-based & dynamic routing (R4/T09/T10), policy versioning, replay, request
// tracing and a configurable mock inference upstream (T11). It is a vertical
// slice over platform.M3Store and satisfies platform.Router and
// platform.UpstreamAdapter.
package routing

import (
	"context"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/routing/dstore"
	"token-factory/internal/v21"
)

// Compile-time guarantees.
var (
	_ platform.Router          = (*Service)(nil)
	_ platform.UpstreamAdapter = (*Service)(nil) // delegates to the configured upstream
)

// Service is the M3-R routing vertical slice.
type Service struct {
	db       platform.M3Store
	authz    platform.Authorizer
	upstream platform.UpstreamAdapter // inference upstream (mock or integration adapter)
	commiter platform.M3Commiter

	subject func(*http.Request) (string, bool)
	clock   func() time.Time

	// metrics observes per-line scoring input (cost/latency/queue/cache) from an
	// integration-supplied observability source; nil means "metrics unknown".
	metrics func(domain.M3State, []string) map[string]LineMetrics
	// supply observes line supply facts for T10 borrow/reclaim and line filtering.
	supply func(domain.M3State) SupplyView
	// reader observes committed M1/M2 state to capture acceptance-time attribution
	// snapshots (M5-T16); nil falls back to type-asserting db.
	reader AttributionReader

	// circuits is the in-memory per-candidate circuit breaker registry (R4).
	circuits map[string]*circuitState

	// bindings is the D-track ServiceBinding collection. The default is the
	// in-memory adapter; integration swaps in dstore.NewStoreCollection over the
	// shared *store.Store (see backend/acceptance/d/WIRING.md).
	bindings dstore.CollectionStore[v21.ServiceBinding]
	// bindingSupply resolves a binding to its stable physical supply identity
	// (binding → endpoint → lineRevision → placement closure, C3/DIFF-4).
	bindingSupply func(ServiceBinding) EndpointSupply
	// attempts is the D-track immutable attempt-provenance collection (V21-21).
	// The default is the in-memory adapter; a durable store slot may back it when
	// one lands (列集成清单).
	attempts dstore.CollectionStore[AttemptAttribution]
}

// Option customizes a Service. New keeps a frozen three-argument signature; the
// options carry the integration wiring the frozen interfaces do not expose.
type Option func(*Service)

// WithSubjectResolver injects a custom subject resolver (tests and integration).
func WithSubjectResolver(fn func(*http.Request) (string, bool)) Option {
	return func(s *Service) { s.subject = fn }
}

// WithAuthenticator wires bearer-token verification using the shared JWT manager.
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

// WithClock fixes the service clock (UTC) for deterministic timestamps.
func WithClock(fn func() time.Time) Option {
	return func(s *Service) { s.clock = fn }
}

// WithCommiter swaps the M3 write-path commiter (default: full-image forward to
// db.CommitM3). Integration may inject a delta/group commit implementation.
func WithCommiter(c platform.M3Commiter) Option {
	return func(s *Service) { s.commiter = c }
}

// WithMetricsSource injects observable per-line metrics for scoring (R4). Absent
// metrics are treated as 缺测 and excluded from the normalized score.
func WithMetricsSource(fn func(domain.M3State, []string) map[string]LineMetrics) Option {
	return func(s *Service) { s.metrics = fn }
}

// WithSupply injects line supply facts (shared/dedicated/healthy/borrowed) for
// T10 borrow/reclaim and line filtering. A nil supply yields no supply facts.
func WithSupply(fn func(domain.M3State) SupplyView) Option {
	return func(s *Service) { s.supply = fn }
}

// WithAttributionReader injects the read-only M1/M2 state reader used to capture
// the acceptance-time attribution snapshot on Requests/Attempts (M5-T16). When
// unset, New falls back to type-asserting the configured M3Store (*store.Store).
func WithAttributionReader(r AttributionReader) Option {
	return func(s *Service) { s.reader = r }
}

// WithBindingsStore injects the D-track ServiceBinding collection. The default
// is an in-memory adapter so the module works before integration; integration
// swaps in a dstore.NewStoreCollection backed by *store.Store (see
// backend/acceptance/d/WIRING.md).
func WithBindingsStore(c dstore.CollectionStore[v21.ServiceBinding]) Option {
	return func(s *Service) { s.bindings = c }
}

// WithSupplyResolver injects the binding → EndpointSupply closure used for the
// publish impact summary and the stable supply identity (C3/DIFF-4 dedup). The
// default resolves no supply (identity not established; never counted sellable).
func WithSupplyResolver(fn func(ServiceBinding) EndpointSupply) Option {
	return func(s *Service) { s.bindingSupply = fn }
}

// WithAttemptStore injects the D-track immutable attempt-provenance collection
// (V21-21). The default is an in-memory adapter; a durable store slot may back it
// when one lands (listed as an integration TODO).
func WithAttemptStore(c dstore.CollectionStore[AttemptAttribution]) Option {
	return func(s *Service) { s.attempts = c }
}

// New constructs the routing service. db must satisfy platform.M3Store
// (*store.Store), authz platform.Authorizer (identity.Service), upstream
// platform.UpstreamAdapter (routing.MockUpstream or an integration adapter).
func New(db platform.M3Store, authz platform.Authorizer, upstream platform.UpstreamAdapter, opts ...Option) *Service {
	s := &Service{
		db:       db,
		authz:    authz,
		upstream: upstream,
		clock:    time.Now,
	}
	if s.upstream == nil {
		s.upstream = NewMockUpstream(nil)
	}
	for _, o := range opts {
		o(s)
	}
	if s.commiter == nil {
		s.commiter = FullImageCommiter{DB: db}
	}
	if s.reader == nil {
		if r, ok := db.(AttributionReader); ok {
			s.reader = r
		}
	}
	if s.bindings == nil {
		s.bindings = dstore.NewCollection[v21.ServiceBinding](nil)
	}
	if s.bindingSupply == nil {
		s.bindingSupply = func(ServiceBinding) EndpointSupply { return EndpointSupply{} }
	}
	if s.attempts == nil {
		s.attempts = dstore.NewCollection[AttemptAttribution](nil)
	}
	return s
}

// FullImageCommiter forwards each M3 command to M3Store.CommitM3 (the reference
// full-image implementation of platform.M3Commiter).
type FullImageCommiter struct {
	DB platform.M3Store
}

func (c FullImageCommiter) Commit(ctx context.Context, cmds []platform.M3Command) ([]platform.Result, error) {
	out := make([]platform.Result, 0, len(cmds))
	for _, cmd := range cmds {
		res, err := c.DB.CommitM3(ctx, cmd.Operation, cmd.Apply)
		if err != nil {
			return out, err
		}
		out = append(out, res)
	}
	return out, nil
}

// Register mounts the M3-R /api/v2 routing surface (M3-CONTRACTS.md §4.1).
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/policies/publish", s.handlePublishPolicy)
	mux.HandleFunc("GET /api/v2/policies", s.handleListPolicies)
	mux.HandleFunc("POST /api/v2/routing/replay", s.handleReplay)
	mux.HandleFunc("GET /api/v2/requests/{id}/trace", s.handleTrace)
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

func writeParams(w http.ResponseWriter, r *http.Request, needIfMatch bool) (idemKey string, wantRev uint64, ok bool) {
	idemKey = strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少 Idempotency-Key", newTrace(), false, nil)
		return "", 0, false
	}
	if !needIfMatch {
		return idemKey, 0, true
	}
	wantRev, ok = parseIfMatch(strings.TrimSpace(r.Header.Get("If-Match")))
	if !ok {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少或非法的 If-Match", newTrace(), false, nil)
		return "", 0, false
	}
	return idemKey, wantRev, true
}

func factoryScope() domain.Scope { return domain.Scope{FactoryID: factoryID} }

func (s *Service) m3Snapshot() domain.M3State {
	var out domain.M3State
	s.db.ReadM3(func(st domain.M3State) { out = st })
	return out
}
