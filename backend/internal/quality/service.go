// Package quality is the M1-Q vertical slice: recipe versioning, QA baseline
// runs, baseline publish/retire and the R1 metering & feasibility rules. It is
// self-contained behind platform.M1Store + platform.Authorizer and exposes the
// /api/v2 recipes / baseline-runs / baselines surface via Register.
//
// It never touches domain/m1.go, platform/**, store/**, api/server.go, cmd,
// identity/** or the on-disk data/ directory; those are frozen by M1-CONTRACTS.
package quality

import (
	"context"
	"errors"
	"net/http"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/routing/dstore"
)

// Service owns recipes, QA baseline runs and baselines.
type Service struct {
	db      platform.M1Store
	authz   platform.Authorizer
	authMgr *auth.Manager // optional bearer verifier; see WithAuthManager
	runner  Runner
	now     func() string

	// eligibility is the D-track supply-version/eligibility collection
	// (in-memory adapter by default; integration swaps in dstore.NewStoreCollection
	// over the shared *store.Store).
	eligibility dstore.CollectionStore[SupplyEligibility]
}

// Option configures a Service at construction time.
type Option func(*Service)

// WithAuthManager supplies the shared JWT manager used to verify the Bearer
// token and resolve the principal (User.ID) from a request. The integration
// wiring must pass it alongside the Authorizer so /api/v2 quality routes can
// authenticate; without it, requests are rejected 401 UNAUTHENTICATED.
func WithAuthManager(m *auth.Manager) Option {
	return func(s *Service) { s.authMgr = m }
}

// WithRunner overrides the scenario mock runner (used by tests and QA fixtures).
func WithRunner(r Runner) Option {
	return func(s *Service) { s.runner = r }
}

// WithNow overrides the clock for deterministic timestamps in tests.
func WithNow(fn func() string) Option {
	return func(s *Service) { s.now = fn }
}

// WithEligibilityStore injects the D-track supply-eligibility collection
// (default: an in-memory adapter).
func WithEligibilityStore(c dstore.CollectionStore[SupplyEligibility]) Option {
	return func(s *Service) { s.eligibility = c }
}

// New constructs the quality service. db satisfies platform.M1Store
// (*store.Store) and auth satisfies platform.Authorizer (identity.Service). Pass
// WithAuthManager with the shared auth.Manager so handlers can authenticate.
func New(db platform.M1Store, authz platform.Authorizer, opts ...Option) *Service {
	s := &Service{
		db:     db,
		authz:  authz,
		runner: NewMockRunner(),
		now:    nowUTC,
	}
	for _, o := range opts {
		o(s)
	}
	if s.eligibility == nil {
		s.eligibility = dstore.NewCollection[SupplyEligibility](nil)
	}
	return s
}

// Register mounts the /api/v2 recipe and QA surface. It implements
// platform.RegisterRoutes so integration can pass it to Server.RoutesWith.
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/recipes", s.handleCreateRecipe)
	mux.HandleFunc("GET /api/v2/recipes", s.handleListRecipes)
	mux.HandleFunc("GET /api/v2/recipes/{id}", s.handleGetRecipe)
	mux.HandleFunc("POST /api/v2/recipes/{id}/baseline-runs", s.handleCreateBaselineRun)
	mux.HandleFunc("GET /api/v2/baseline-runs/{id}", s.handleGetBaselineRun)
	mux.HandleFunc("POST /api/v2/baselines/{id}/publish", s.handlePublishBaseline)
	mux.HandleFunc("POST /api/v2/baselines/{id}/retire", s.handleRetireBaseline)
	mux.HandleFunc("GET /api/v2/baselines", s.handleListBaselines)
}

// subjectFromRequest verifies the bearer token and returns the principal
// (User.ID). It returns ok=false when unauthenticated or when no verifier was
// configured at construction time.
func (s *Service) subjectFromRequest(r *http.Request) (string, bool) {
	token := extractBearerToken(r)
	if token == "" || s.authMgr == nil {
		return "", false
	}
	claims, err := s.authMgr.Verify(token)
	if err != nil || claims.UserID == "" {
		return "", false
	}
	*r = *r.WithContext(auth.WithClaims(r.Context(), claims))
	return claims.UserID, true
}

// requireAction authenticates and authorizes the factory-wide action; on failure
// it writes the standard M0 error body.
func (s *Service) requireAction(w http.ResponseWriter, r *http.Request, action string) (string, bool) {
	subject, ok := s.subjectFromRequest(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未登录或登录已过期", newTraceID(), false, nil)
		return "", false
	}
	if err := s.authz.Authorize(r.Context(), subject, action, factoryScope(), nil); err != nil {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTraceID(), false, nil)
		return "", false
	}
	return subject, true
}

// runWrite commits a mutation through CommitM1. The callback re-authorizes
// inside the transaction (write-time permission re-check) using the latest
// committed identity state and returns the sanitized response body, which is what
// the store persists as the idempotency receipt. Replays skip the callback but
// the handler re-authorized before calling Commit.
func (s *Service) runWrite(ctx context.Context, scope, key, digest string, fn func(*domain.M1State, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return s.db.CommitM1(ctx, platform.Operation{Scope: scope, Key: key, PayloadDigest: digest}, fn)
}

func (s *Service) writeResult(w http.ResponseWriter, r *http.Request, subject, action string, res platform.Result, err error) {
	if err != nil {
		if errors.Is(err, errIdempotencyConflict) {
			writeAPIError(w, http.StatusConflict, CodeIdempotencyConflict, "幂等键内容冲突", newTraceID(), false, nil)
		} else {
			writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTraceID(), true, nil)
		}
		return
	}
	// Idempotent replay re-check: cover both fresh results and replayed receipts
	// through the latest committed authorization. A grant revoked or changed
	// since the original write turns the replay into 403.
	if res.Status >= 200 && res.Status < 300 {
		if s.authz.Authorize(r.Context(), subject, action, factoryScope(), nil) != nil {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "权限已变化，重放被拒绝", newTraceID(), false, nil)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(res.Status)
	_, _ = w.Write(res.Body)
	_, _ = w.Write([]byte("\n"))
}

func writeList[T any](w http.ResponseWriter, items []T, next string) {
	if items == nil {
		items = []T{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": next})
}

// denyResult builds a 403 result body inside a write transaction. It commits a
// no-op receipt so a later replay of a now-unauthorized write is also denied.
func denyResult(traceID string) platform.Result {
	return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}
}

func invalidResult(traceID, msg string) platform.Result {
	return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, msg, traceID, false, nil))}
}

func notFoundResult(traceID, msg string) platform.Result {
	return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, msg, traceID, false, nil))}
}

func conflictResult(traceID, code, msg string, details map[string]any) platform.Result {
	return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(code, msg, traceID, false, details))}
}
