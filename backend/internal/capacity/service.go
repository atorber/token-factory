package capacity

import (
	"encoding/json"
	"net/http"
	"sort"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// SubjectResolver resolves an authenticated principal (User.ID) from a request.
type SubjectResolver func(*http.Request) (string, bool)

// Service is the M1-P capacity read service (capacity.read).
type Service struct {
	db      platform.M1Store
	auth    platform.Authorizer
	subject SubjectResolver
	clock   func() time.Time
}

type Option func(*Service)

func WithSubjectResolver(fn SubjectResolver) Option {
	return func(s *Service) { s.subject = fn }
}

func WithClock(fn func() time.Time) Option {
	return func(s *Service) { s.clock = fn }
}

func New(db platform.M1Store, auth platform.Authorizer, opts ...Option) *Service {
	s := &Service{
		db:      db,
		auth:    auth,
		subject: func(*http.Request) (string, bool) { return "", false },
		clock:   func() time.Time { return time.Now().UTC() },
	}
	for _, o := range opts {
		o(s)
	}
	return s
}

func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v2/capacity/lines/{id}", s.handleGetLineCapacity)
}

func (s *Service) handleGetLineCapacity(w http.ResponseWriter, r *http.Request) {
	lineID := r.PathValue("id")
	subject, ok := s.subject(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "未登录或登录已过期")
		return
	}
	if err := s.auth.Authorize(r.Context(), subject, "capacity.read", domain.Scope{FactoryID: domain.DefaultFactoryID, ResourceID: lineID}, nil); err != nil {
		writeAPIError(w, http.StatusForbidden, "FORBIDDEN", "越权访问")
		return
	}
	scenario := r.URL.Query().Get("scenario")
	start := r.URL.Query().Get("start")
	end := r.URL.Query().Get("end")
	var snaps []domain.CapacitySnapshot
	s.db.ReadM1(func(m1 domain.M1State) {
		for _, c := range m1.CapacitySnapshots {
			if c.LineID != lineID {
				continue
			}
			if scenario != "" && c.Scenario != scenario {
				continue
			}
			if start != "" && c.Start != start {
				continue
			}
			if end != "" && c.End != end {
				continue
			}
			snaps = append(snaps, c)
		}
	})
	sort.SliceStable(snaps, func(i, j int) bool { return snaps[i].Start < snaps[j].Start })
	if snaps == nil {
		snaps = []domain.CapacitySnapshot{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": snaps, "nextCursor": ""})
}

// ---- minimal HTTP helpers (kept local to avoid a production import cycle) ----

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeAPIError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"code":      code,
		"message":   message,
		"traceId":   auth.RandomID("trace"),
		"retryable": false,
		"details":   map[string]any{},
	})
}