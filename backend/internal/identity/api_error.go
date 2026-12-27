package identity

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/platform"
)

// Error codes frozen by M0-CONTRACTS.md.
const (
	CodeUnauthenticated     = "UNAUTHENTICATED"
	CodeForbidden           = "FORBIDDEN"
	CodeNotFound            = "NOT_FOUND"
	CodeRevisionConflict    = "REVISION_CONFLICT"
	CodeIdempotencyConflict = "IDEMPOTENCY_CONFLICT"
	CodeDuplicate           = "DUPLICATE"
	CodeInvalidArgument     = "INVALID_ARGUMENT"
	CodeRateLimited         = "RATE_LIMITED"
	CodeUnavailable         = "UNAVAILABLE"
)

// ErrIdempotencyConflict is returned by the transactions backend when the same
// idempotency scope+key is replayed with a different payload digest. Track B's
// store should surface this (or a wrapped/typed variant) so the handler can map
// it to a 409 IDEMPOTENCY_CONFLICT response.
var ErrIdempotencyConflict = errors.New("idempotency conflict")

func nowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}

// traceFromRequest prefers an inbound X-Trace-Id and otherwise mints a new one.
func traceFromRequest(r *http.Request) string {
	if t := r.Header.Get("X-Trace-Id"); t != "" {
		return t
	}
	return auth.RandomID("trace")
}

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
	writeJSON(w, status, platform.APIError{
		Code:      code,
		Message:   message,
		TraceID:   traceID,
		Retryable: retryable,
		Details:   details,
	})
}

// requestDigest computes the SHA-256 (lowercase hex) of a structured request as
// required by the contract: it must include If-Match, the query string and the
// decoded body. JSON map keys are sorted by encoding/json, so the digest is
// deterministic.
func requestDigest(method, path, ifMatch string, query url.Values, body any) string {
	canonical := struct {
		Method  string     `json:"method"`
		Path    string     `json:"path"`
		IfMatch string     `json:"ifMatch,omitempty"`
		Query   url.Values `json:"query,omitempty"`
		Body    any        `json:"body"`
	}{method, path, ifMatch, query, body}
	raw, err := json.Marshal(canonical)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// marshalBody is a small helper for building Result bodies.
func marshalBody(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}