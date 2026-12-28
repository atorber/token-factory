package analytics

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

const (
	CodeUnauthenticated = "UNAUTHENTICATED"
	CodeForbidden       = "FORBIDDEN"
	CodeInvalidArgument = "INVALID_ARGUMENT"
)

var factoryID = domain.DefaultFactoryID

func newTrace() string { return auth.RandomID("trace") }

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeAPIError(w http.ResponseWriter, status int, code, message, traceID string, retryable bool, details map[string]any) {
	if details == nil {
		details = map[string]any{}
	}
	writeJSON(w, status, platform.APIError{Code: code, Message: message, TraceID: traceID, Retryable: retryable, Details: details})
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
	if s.authz == nil || s.authz.Authorize(r.Context(), subject, action, scope, nil) != nil {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return "", false
	}
	return subject, true
}

// Service is the M4-C analytics vertical slice (read-only operating view).
type Service struct {
	db      platform.M4Store
	authz   platform.Authorizer
	subject func(*http.Request) (string, bool)
	clock   func() time.Time
}

// Option customizes a Service.
type Option func(*Service)

// WithSubjectResolver injects the caller principal resolver (tests/integration).
func WithSubjectResolver(fn func(*http.Request) (string, bool)) Option {
	return func(s *Service) { s.subject = fn }
}

// WithAuthenticator wires bearer-token verification via the shared JWT manager.
func WithAuthenticator(mgr *auth.Manager) Option {
	return WithSubjectResolver(func(r *http.Request) (string, bool) {
		token := strings.TrimSpace(r.Header.Get("Authorization"))
		if len(token) > 7 && strings.EqualFold(token[:7], "bearer ") {
			token = strings.TrimSpace(token[7:])
		} else {
			token = r.URL.Query().Get("token")
		}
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

// WithClock fixes the service clock (UTC) for deterministic timestamps.
func WithClock(fn func() time.Time) Option { return func(s *Service) { s.clock = fn } }

// New constructs the analytics service. db satisfies platform.M4Store; revenue
// is read from the billing-produced SettlementBill/CostReconciliation M4 state.
func New(db platform.M4Store, authz platform.Authorizer, opts ...Option) *Service {
	s := &Service{db: db, authz: authz, clock: time.Now}
	for _, o := range opts {
		o(s)
	}
	return s
}

var _ interface{ Register(*http.ServeMux) } = (*Service)(nil)
