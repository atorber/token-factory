package planning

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

// Error codes (shared with M0/M1 frozen surface).
const (
	CodeUnauthenticated     = "UNAUTHENTICATED"
	CodeForbidden           = "FORBIDDEN"
	CodeNotFound            = "NOT_FOUND"
	CodeRevisionConflict    = "REVISION_CONFLICT"
	CodeIdempotencyConflict = "IDEMPOTENCY_CONFLICT"
	CodeInvalidArgument     = "INVALID_ARGUMENT"
	CodeUnavailable         = "UNAVAILABLE"
	CodeCapacityConflict    = "CAPACITY_CONFLICT"
)

// M2 planning/capacity status/state values (M2-CONTRACTS §2.3).
const (
	planStatusDraft    = "draft"
	planStatusApproved = "approved"
	planStatusStale    = "stale"

	sliceIdle        = "idle"
	sliceLocked      = "locked"
	sliceGuaranteed  = "guaranteed"
	sliceMaintenance = "maintenance"
	sliceReleased    = "released"

	reservationLocked   = "locked"
	reservationActive   = "active"
	reservationReleased = "released"

	maintPlanned = "planned"
	maintActive  = "active"

	stressRecorded = "recorded"
	stressResolved = "resolved"
)

const factoryID = domain.DefaultFactoryID

func nowUTC() string { return time.Now().UTC().Format(time.RFC3339) }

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

func parseIfMatch(h string) (uint64, bool) {
	h = strings.TrimSpace(h)
	if len(h) < 2 || h[0] != '"' || h[len(h)-1] != '"' {
		return 0, false
	}
	n, err := strconv.ParseUint(h[1:len(h)-1], 10, 64)
	return n, err == nil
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

// stableID derives a deterministic collection id from logical key parts so that
// identical reservations/ledgers/slices reproduce the same id (stable across
// replays, and idempotent at the core Reserve level).
func stableID(prefix string, parts ...string) string {
	h := sha256.Sum256([]byte(strings.Join(parts, "|")))
	return prefix + "-" + hex.EncodeToString(h[:10])
}

// appendAudit records a planning write audit into the identity state within the
// same transaction. `after` may carry full aggregate bodies (composite field
// names only — no bare input/output/key tokens).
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

// event builds a planning event envelope (schemaVersion 2, tenantId empty).
// revision must already be the next revision for its aggregate stream.
func event(e platform.Event, aggregateID string, revision uint64, now, traceID string) platform.Event {
	e.EventID = newTrace() + "-evt"
	e.SchemaVersion = platform.SchemaVersion
	e.FactoryID = factoryID
	e.TenantID = ""
	e.AggregateID = aggregateID
	e.Revision = revision
	e.OccurredAt = now
	if traceID == "" {
		traceID = newTrace()
	}
	if e.Payload == nil {
		e.Payload = []byte("{}")
	}
	e.TraceID = traceID
	return e
}

func writeResult(w http.ResponseWriter, res platform.Result, err error) {
	if err != nil {
		if err == platform.ErrIdempotencyConflict {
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

// writeParams gathers Idempotency-Key and (optionally) If-Match preconditions.
func writeParams(w http.ResponseWriter, r *http.Request, needIfMatch bool) (idemKey string, wantRev uint64, ok bool) {
	idemKey = strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少 Idempotency-Key", newTrace(), false, nil)
		return "", 0, false
	}
	if !needIfMatch {
		return idemKey, 0, true
	}
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	var has bool
	wantRev, has = parseIfMatch(ifMatch)
	if !has {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少或非法的 If-Match", newTrace(), false, nil)
		return "", 0, false
	}
	return idemKey, wantRev, true
}

// ---- pagination (M0: cursor/limit ascending createdAt,id) ----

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

// ---- authorization (re-instantiated inside the write transaction) ----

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

func factoryScope() domain.Scope { return domain.Scope{FactoryID: factoryID} }

// authorizeState mirrors the M0 policy (default deny, deny priority, enabled
// membership) against the identity snapshot, over a whole-object action.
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
