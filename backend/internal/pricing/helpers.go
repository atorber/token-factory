package pricing

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Error codes / status values frozen by the M0/M2 contracts.
const (
	CodeUnauthenticated     = "UNAUTHENTICATED"
	CodeForbidden           = "FORBIDDEN"
	CodeInvalidArgument     = "INVALID_ARGUMENT"
	CodeConflict            = "CONFLICT"
	CodeIdempotencyConflict = "IDEMPOTENCY_CONFLICT"
	CodeUnavailable         = "UNAVAILABLE"
)

const (
	statusDraft   = "draft"
	statusActive  = "active"
	statusRetired = "retired"
	statusRevoked = "revoked"
)

var factoryID = domain.DefaultFactoryID

// ByKind orders price-base rules by priority: contractFixed > agreement >
// standard (R5 §3.2.2).
type ByKind []domain.PriceRule

var kindPriority = map[string]int{"contractFixed": 3, "agreement": 2, "standard": 1}

// winning returns the highest-priority rule whose rates are present.
func (b ByKind) winning() *domain.PriceRule {
	bestIdx := -1
	bestPri := 0
	hasRate := func(r domain.PriceRule) bool {
		return r.InputRate != "" || r.HitRate != "" || r.OutputRate != ""
	}
	for i := range b {
		if !hasRate(b[i]) {
			continue
		}
		pri := kindPriority[b[i].Kind]
		if pri > bestPri {
			bestPri = pri
			bestIdx = i
		}
	}
	if bestIdx < 0 {
		return nil
	}
	return &b[bestIdx]
}

func newTrace() string { return auth.RandomID("trace") }

func traceFromRequest(r *http.Request) string {
	if t := r.Header.Get("X-Trace-Id"); t != "" {
		return t
	}
	return newTrace()
}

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

func decodeStrict(r *http.Request, dst any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

func metadataOf(id string, revision uint64, actor, now string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: factoryID, Revision: revision, CreatedAt: now, UpdatedAt: now, ActorID: actor}
}

// require authorizes a whole-object action over factory scope.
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

func idempotencyKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	k := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if k == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少 Idempotency-Key", newTrace(), false, nil)
		return "", false
	}
	return k, true
}

func requestDigest(method, path, ifMatch string, query url.Values, body any) string {
	canonical := struct {
		Method  string     `json:"method"`
		Path    string     `json:"path"`
		IfMatch string     `json:"ifMatch,omitempty"`
		Query   url.Values `json:"query,omitempty"`
		Body    any        `json:"body"`
	}{method, path, ifMatch, query, body}
	if len(query) == 0 {
		canonical.Query = nil
	}
	raw, _ := json.Marshal(canonical)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func appendAudit(st *domain.IdentityState, now, actor, action, targetID, reason, traceID string, before, after any) {
	var b, a json.RawMessage
	if before != nil {
		b, _ = json.Marshal(before)
	}
	if after != nil {
		a, _ = json.Marshal(after)
	}
	st.Audits = append([]domain.AuditEntry{{
		Metadata: metadataOf(auth.RandomID("aud"), 1, actor, now),
		Action:   action,
		TargetID: targetID,
		Before:   b,
		After:    a,
		Reason:   reason,
		TraceID:  traceID,
	}}, st.Audits...)
	if len(st.Audits) > 1000 {
		st.Audits = st.Audits[:1000]
	}
}

func event(payload any, typ, aggregateID string, rev uint64, now, traceID string) platform.Event {
	raw, _ := json.Marshal(payload)
	if raw == nil {
		raw = []byte("{}")
	}
	return platform.Event{
		EventID:       newTrace() + "-evt",
		Type:          typ,
		SchemaVersion: platform.SchemaVersion,
		FactoryID:     factoryID,
		TenantID:      "",
		AggregateID:   aggregateID,
		Revision:      rev,
		OccurredAt:    now,
		TraceID:       traceID,
		Payload:       raw,
	}
}

func isIdempotencyConflict(err error) bool { return errors.Is(err, platform.ErrIdempotencyConflict) }
