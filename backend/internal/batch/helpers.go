package batch

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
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

const (
	CodeUnauthenticated     = "UNAUTHENTICATED"
	CodeForbidden           = "FORBIDDEN"
	CodeNotFound            = "NOT_FOUND"
	CodeIdempotencyConflict = "IDEMPOTENCY_CONFLICT"
	CodeInvalidArgument     = "INVALID_ARGUMENT"
	CodeUnavailable         = "UNAVAILABLE"
)

// Batch statuses frozen by M3-CONTRACTS.md §2.3.
const (
	taskValidating    = "validating"
	taskQueued        = "queued"
	taskRunning       = "running"
	taskCompleted     = "completed"
	taskPartialFailed = "partialFailed"
	taskCancelled     = "cancelled"

	rowPending   = "pending"
	rowRunning   = "running"
	rowSucceeded = "succeeded"
	rowFailed    = "failed"
	rowSkipped   = "skipped"
	rowCancelled = "cancelled"
)

const factoryID = domain.DefaultFactoryID

func (s *Service) now() time.Time {
	if s.clock == nil {
		return time.Now().UTC()
	}
	return s.clock().UTC()
}

func (s *Service) nowStr() string { return s.now().Format(time.RFC3339) }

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

func errorBody(code, message, traceID string, retryable bool, details map[string]any) platform.APIError {
	if details == nil {
		details = map[string]any{}
	}
	return platform.APIError{Code: code, Message: message, TraceID: traceID, Retryable: retryable, Details: details}
}

func marshalBody(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

func decodeStrict(r *http.Request, dst any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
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

func metadataOf(id string, revision uint64, actor, now string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: factoryID, Revision: revision, CreatedAt: now, UpdatedAt: now, ActorID: actor}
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

func event(payload any, typ, aggregateID string, now, traceID string) platform.Event {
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
		Revision:      1,
		OccurredAt:    now,
		TraceID:       traceID,
		Payload:       raw,
	}
}

func isIdempotencyConflict(err error) bool {
	return errors.Is(err, platform.ErrIdempotencyConflict)
}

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

func writeList[T any](w http.ResponseWriter, items []T, next string) {
	if items == nil {
		items = []T{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": next})
}

func scopeMatches(g, want domain.Scope) bool {
	if g.FactoryID != want.FactoryID {
		return false
	}
	if g.TenantID != "" && g.TenantID != want.TenantID {
		return false
	}
	if g.ProjectID != "" && g.ProjectID != want.ProjectID {
		return false
	}
	if g.ResourceID != "" && g.ResourceID != want.ResourceID {
		return false
	}
	return true
}

func authorizeState(st domain.IdentityState, subject, action string, scope domain.Scope) bool {
	membership := map[string]bool{}
	for _, m := range st.Members {
		if m.Subject == subject && m.Enabled {
			membership[m.Department] = true
		}
	}
	allowed := false
	for _, g := range st.Grants {
		if g.Revoked || g.Subject != subject || g.Action != action {
			continue
		}
		if !membership[g.Department] {
			continue
		}
		if !scopeMatches(g.Scope, scope) {
			continue
		}
		if g.Effect == "deny" {
			if len(g.Fields) == 0 {
				return false
			}
			continue
		}
		allowed = true
	}
	return allowed
}
