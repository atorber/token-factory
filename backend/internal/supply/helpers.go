package supply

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

// Error codes frozen by M0-CONTRACTS.md.
const (
	CodeUnauthenticated     = "UNAUTHENTICATED"
	CodeForbidden           = "FORBIDDEN"
	CodeNotFound            = "NOT_FOUND"
	CodeRevisionConflict    = "REVISION_CONFLICT"
	CodeIdempotencyConflict = "IDEMPOTENCY_CONFLICT"
	CodeDuplicate           = "DUPLICATE"
	CodeInvalidArgument     = "INVALID_ARGUMENT"
	CodeUnavailable         = "UNAVAILABLE"
)

// Demand status values (docs/v2/contracts/M1-CONTRACTS.md §2.3).
const (
	statusDraft              = "draft"
	statusSubmitted          = "submitted"
	statusAccepted           = "accepted"
	statusPartiallyDelivered = "partiallyDelivered"
	statusFulfilled          = "fulfilled"
	statusReleased           = "released"
)

// Delivery status values (§2.3).
const (
	statusDelivering        = "delivering"
	statusPartiallyAccepted = "partiallyAccepted"
	statusDeliveryAccepted  = "accepted"
	statusDeliveryReleased  = "released"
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

// requestDigest computes the SHA-256 (lowercase hex) of a structured request
// including If-Match, the query string and the decoded body (matching M0).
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

// appendAudit records a supply write audit into the identity state within the
// same transaction (M0: audit and events committed with the business write).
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

// event builds a supply event envelope (schemaVersion 2, tenantId empty). The
// event revision for a delivery stream is delivery.Revision-1 because each
// business change bumps the delivery revision by exactly one and emits exactly
// one event (first event on a stream must be revision 1).
func event(base platform.Event, aggregateID string, revision uint64, now, traceID string) platform.Event {
	base.EventID = newTrace() + "-evt"
	base.SchemaVersion = platform.SchemaVersion
	base.FactoryID = factoryID
	base.TenantID = ""
	base.AggregateID = aggregateID
	base.Revision = revision
	base.OccurredAt = now
	if traceID == "" {
		traceID = newTrace()
	}
	if base.Payload == nil {
		base.Payload = []byte("{}")
	}
	base.TraceID = traceID
	return base
}

// deliveryEventBase returns the first event revision for a delivery change whose
// metadata revision is rev (rev >= 2). Each change emits the primary event
// (DeliveryAccepted or ResourceReleased) followed by one TrialCostRecorded per
// newly recorded charge line, so the stream revisions are consecutive starting
// at 2·rev-3. The first event on a stream must be revision 1: a delivery is
// created at revision 1, its first accept bumps to rev 2 and emits revisions 1
// and 2.
func deliveryEventBase(rev uint64) uint64 { return 2*rev - 3 }

// emitTrialCost emits a TrialCostRecorded event (M1-CONTRACTS §5) for one
// recorded charge line. The payload carries only the minimal difference
// {kind, amount, from, to}; none of these field names collide with the store's
// sensitive-field guard.
func emitTrialCost(tx platform.Tx, deliveryID string, c domain.TrialRentCost, revision uint64, now, traceID string) {
	tx.Emit(event(platform.Event{Type: "TrialCostRecorded", Payload: marshalBody(map[string]any{
		"kind":   c.Kind,
		"amount": c.Amount,
		"from":   c.From,
		"to":     c.To,
	})}, deliveryID, revision, now, traceID))
}

// ---- pagination (matches M0: cursor/limit, ascending createdAt,id) ----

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
//
// M1-S read/write actions are whole-object actions (empty fields = whole
// action), so no field whitelist is applied here.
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

// authorizeState mirrors the M0 policy (default deny, deny priority, enabled
// membership) against a state snapshot, over a whole-object action.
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
				return false // whole-action deny
			}
			continue
		}
		allowed = true
	}
	return allowed
}
