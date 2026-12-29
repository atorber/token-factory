package clusters

import (
	"encoding/json"
	"net/http"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/v21"
)

func nowRFC() string { return time.Now().UTC().Format(time.RFC3339) }

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeAPIErr(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, platform.APIError{Code: code, Message: message, TraceID: auth.RandomID("trace"), Retryable: status == http.StatusServiceUnavailable})
}

func (s *Service) resolveSubject(r *http.Request) (string, bool) {
	if s.subject == nil {
		return "", false
	}
	return s.subject(r)
}

func (s *Service) authorize(r *http.Request, action string) (string, bool) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		return "", false
	}
	if s.authz == nil {
		return subject, true
	}
	if err := s.authz.Authorize(r.Context(), subject, action, domain.Scope{FactoryID: s.factoryID}, nil); err != nil {
		return subject, false
	}
	return subject, true
}

func writeClustersErr(w http.ResponseWriter, err error) {
	if ce, ok := err.(*ClusterError); ok {
		writeAPIErr(w, httpStatusForCode(ce.Code), ce.Code, ce.Message)
		return
	}
	writeAPIErr(w, http.StatusServiceUnavailable, v21.CodeUnavailable, err.Error())
}

func httpStatusForCode(code string) int {
	switch code {
	case v21.CodeUnauthenticated:
		return http.StatusUnauthorized
	case v21.CodeForbidden, v21.CodeScopeDenied:
		return http.StatusForbidden
	case v21.CodeNotFound:
		return http.StatusNotFound
	case v21.CodeRevisionConflict, v21.CodeIdempotencyConflict, codeDuplicate, v21.CodeCapacityConflict,
		v21.CodeDeviceInUse, v21.CodeNodeAlreadyJoined, v21.CodeSupplyVersionStale, v21.CodeSellableZero:
		return http.StatusConflict
	case v21.CodeAdapterUnavailable, v21.CodeStoreUnavailable, v21.CodeUnavailable:
		return http.StatusServiceUnavailable
	default:
		return http.StatusUnprocessableEntity
	}
}
