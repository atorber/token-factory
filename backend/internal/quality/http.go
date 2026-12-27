package quality

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Error codes frozen by M0-CONTRACTS.md and reused verbatim by the M1-Q API.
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

var errIdempotencyConflict = platform.ErrIdempotencyConflict

func nowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func newTraceID() string { return auth.RandomID("trace") }

// traceFromRequest prefers an inbound X-Trace-Id and otherwise mints a new one.
func traceFromRequest(r *http.Request) string {
	if t := r.Header.Get("X-Trace-Id"); t != "" {
		return t
	}
	return newTraceID()
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func errorBody(code, message, traceID string, retryable bool, details map[string]any) platform.APIError {
	if details == nil {
		details = map[string]any{}
	}
	return platform.APIError{Code: code, Message: message, TraceID: traceID, Retryable: retryable, Details: details}
}

func writeAPIError(w http.ResponseWriter, status int, code, message, traceID string, retryable bool, details map[string]any) {
	writeJSON(w, status, errorBody(code, message, traceID, retryable, details))
}

// marshalBody builds a Result body; only safe field names reach here (§2.4).
func marshalBody(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

// requestDigest is the SHA-256 lowercase hex of the structured request (method,
// path, If-Match, query and the decoded body), matching the M0 replay contract.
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

func decodeStrict(r *http.Request, dst any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

// parseIfMatch extracts the revision from an If-Match: "<rev>" header value.
func parseIfMatch(h string) (uint64, bool) {
	h = strings.TrimSpace(h)
	if len(h) < 2 || h[0] != '"' || h[len(h)-1] != '"' {
		return 0, false
	}
	n, err := strconv.ParseUint(h[1:len(h)-1], 10, 64)
	if err != nil {
		return 0, false
	}
	return n, true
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

// ---- pagination (mirrors M0 identity) ----

func encodeCursor(createdAt, id string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(createdAt + "\x00" + id))
}

func decodeCursor(cursor string) (createdAt, id string, ok bool) {
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return "", "", false
	}
	parts := strings.SplitN(string(raw), "\x00", 2)
	if len(parts) != 2 {
		return "", "", false
	}
	return parts[0], parts[1], true
}

func limitFrom(r *http.Request) (int, bool) {
	q := r.URL.Query().Get("limit")
	if q == "" {
		return 50, true
	}
	n, err := strconv.Atoi(q)
	if err != nil || n < 1 || n > 100 {
		return 0, false
	}
	return n, true
}

// paginate sorts ascending by (createdAt, id), seeks past an opaque cursor and
// returns one page plus the next cursor (empty when exhausted).
func paginate[T any](items []T, cursor string, limit int, createdAt, ident func(T) string) ([]T, string) {
	sort.SliceStable(items, func(i, j int) bool {
		ci, cj := createdAt(items[i]), createdAt(items[j])
		if ci != cj {
			return ci < cj
		}
		return ident(items[i]) < ident(items[j])
	})
	start := 0
	if cursor != "" {
		if c, id, ok := decodeCursor(cursor); ok {
			for i := range items {
				ci, ii := createdAt(items[i]), ident(items[i])
				if ci > c || (ci == c && ii > id) {
					start = i
					break
				}
			}
		}
	}
	if start > len(items) {
		start = len(items)
	}
	end := start + limit
	if end > len(items) {
		end = len(items)
	}
	page := items[start:end]
	next := ""
	if end < len(items) {
		next = encodeCursor(createdAt(items[end-1]), ident(items[end-1]))
	}
	if page == nil {
		page = []T{}
	}
	return page, next
}

// writeCommitParameters enforces the common write preconditions: Idempotency-Key
// always, and If-Match for updates (publish / retire).
func writeCommitParameters(w http.ResponseWriter, r *http.Request, needIfMatch bool) (idemKey, ifMatch string, ok bool) {
	idemKey = strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少 Idempotency-Key", newTraceID(), false, nil)
		return "", "", false
	}
	if needIfMatch {
		ifMatch = strings.TrimSpace(r.Header.Get("If-Match"))
		if _, okv := parseIfMatch(ifMatch); !okv {
			writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少或非法的 If-Match", newTraceID(), false, nil)
			return "", "", false
		}
	}
	return idemKey, ifMatch, true
}

func factoryScope() domain.Scope { return domain.Scope{FactoryID: domain.DefaultFactoryID} }

// metadataOf builds the shared Metadata envelope (first revision = 1).
func metadataOf(id string, revision uint64, actor, createdAt string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: revision, CreatedAt: createdAt, UpdatedAt: createdAt, ActorID: actor}
}

func appendAudit(st *domain.IdentityState, now, actor, action, targetID, reason, traceID string, before, after any) {
	b, _ := json.Marshal(before)
	a, _ := json.Marshal(after)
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

// event builds an M1 event envelope with a fresh event id and revision.
func (s *Service) event(base platform.Event, aggregateID string, revision uint64, occurredAt, traceID string) platform.Event {
	base.EventID = auth.RandomID("evt")
	base.SchemaVersion = platform.SchemaVersion
	base.FactoryID = domain.DefaultFactoryID
	base.TenantID = ""
	base.AggregateID = aggregateID
	base.Revision = revision
	base.OccurredAt = occurredAt
	if traceID == "" {
		traceID = newTraceID()
	}
	if base.Payload == nil {
		base.Payload = []byte("{}")
	}
	base.TraceID = traceID
	return base
}
