// Package batch implements the M3-R batch execution track (T12): batch task
// submission, row checkpoints, idempotent row keys, retry-failed-rows, cancel
// remaining rows and permission-scoped result-file download. It satisfies
// platform.BatchExecutor over platform.M3Store; wire a RowRunner to the real
// routing/pricing/accounts orchestration for production.
package batch

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

var _ platform.BatchExecutor = (*Service)(nil)

// ErrCancel is returned by a RowRunner to stop execution and cancel the
// remaining (not-yet-run) rows; completed rows keep their charges.
var ErrCancel = errors.New("cancel remaining rows")

// RowInput is one batch row handed to the RowRunner (row checkpoints live in
// BatchRow). Integration wires the real inference/metering/pricing/account
// orchestration here.
type RowInput struct {
	TaskID    string
	Row       domain.BatchRow
	TenantID  string
	ProjectID string
	Payload   []byte
}

// RowOutput is the observable result of one row. Usage/Charge (when present) are
// persisted into M3State/共享 store by the Service so completed-row charges are
// retained across retries and cancellation.
type RowOutput struct {
	RequestID string
	Usage     *domain.Usage
	Charge    *domain.Charge
	Output    []byte
	Error     string // non-empty marks the row failed
}

// RowRunner executes one batch row.
type RowRunner interface {
	RunRow(ctx context.Context, in RowInput) (RowOutput, error)
}

// RowSource expands an input file reference into row idempotency keys.
type RowSource func(in platform.BatchSubmitInput, taskID string) ([]string, error)

// Service is the M3-R batch vertical slice.
type Service struct {
	db       platform.M3Store
	authz    platform.Authorizer
	runner   RowRunner
	commiter platform.M3Commiter

	subject func(*http.Request) (string, bool)
	clock   func() time.Time
	rowSrc  RowSource

	mu      sync.Mutex
	objects map[string][]byte // result-file store (no external storage)
}

// Option customizes a Service.
type Option func(*Service)

func WithSubjectResolver(fn func(*http.Request) (string, bool)) Option {
	return func(s *Service) { s.subject = fn }
}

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

func WithClock(fn func() time.Time) Option { return func(s *Service) { s.clock = fn } }

func WithCommiter(c platform.M3Commiter) Option { return func(s *Service) { s.commiter = c } }

func WithRowRunner(r RowRunner) Option { return func(s *Service) { s.runner = r } }

func WithRowSource(fn RowSource) Option { return func(s *Service) { s.rowSrc = fn } }

// New constructs the batch service. runner may be nil (a mock row runner that
// still writes per-row Usage/Charge into M3State is used).
func New(db platform.M3Store, authz platform.Authorizer, runner RowRunner, opts ...Option) *Service {
	s := &Service{db: db, authz: authz, runner: runner, clock: time.Now, objects: map[string][]byte{}}
	for _, o := range opts {
		o(s)
	}
	if s.runner == nil {
		s.runner = MockRowRunner{}
	}
	if s.commiter == nil {
		s.commiter = FullImageCommiter{DB: db}
	}
	return s
}

// FullImageCommiter forwards each command to M3Store.CommitM3 (reference impl).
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

// Register mounts the M3-R /api/v2 batch surface (M3-CONTRACTS.md §4.1).
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/batches", s.handleSubmit)
	mux.HandleFunc("GET /api/v2/batches", s.handleList)
	mux.HandleFunc("GET /api/v2/batches/{id}/rows", s.handleRows)
	mux.HandleFunc("POST /api/v2/batches/{id}/retry", s.handleRetry)
	mux.HandleFunc("POST /api/v2/batches/{id}/cancel", s.handleCancel)
	mux.HandleFunc("GET /api/v2/batches/{id}/output", s.handleOutput)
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

func writeParams(w http.ResponseWriter, r *http.Request) (idemKey string, ok bool) {
	idemKey = strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少 Idempotency-Key", newTrace(), false, nil)
		return "", false
	}
	return idemKey, true
}

func factoryScope() domain.Scope { return domain.Scope{FactoryID: factoryID} }

func (s *Service) m3Snapshot() domain.M3State {
	var out domain.M3State
	s.db.ReadM3(func(st domain.M3State) { out = st })
	return out
}

func firstOrEmpty(res []platform.Result) platform.Result {
	if len(res) == 0 {
		return platform.Result{}
	}
	return res[0]
}

// resultFile writes (or returns) the batch result file content. No repository
// data/ is touched: content lives in-memory keyed by fileRef.
func (s *Service) putObject(fileRef string, data []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.objects[fileRef] = data
}
