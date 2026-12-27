package production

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

	"token-factory/internal/auth"
	"token-factory/internal/platform"
)

// Error codes frozen by M0-CONTRACTS.md, reused by M1 handlers.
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

var errIdempotencyConflict = platform.ErrIdempotencyConflict

func newTrace() string { return auth.RandomID("trace") }

func traceFromRequest(r *http.Request) string {
	if t := r.Header.Get("X-Trace-Id"); t != "" {
		return t
	}
	return auth.RandomID("trace")
}

func marshalBody(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

func errorBody(code, message, traceID string, retryable bool, details map[string]any) platform.APIError {
	if details == nil {
		details = map[string]any{}
	}
	return platform.APIError{Code: code, Message: message, TraceID: traceID, Retryable: retryable, Details: details}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeAPIError(w http.ResponseWriter, status int, code, message, traceID string, retryable bool, details map[string]any) {
	writeJSON(w, status, errorBody(code, message, traceID, retryable, details))
}

func writeResult(w http.ResponseWriter, res platform.Result, err error) {
	if err != nil {
		if errors.Is(err, errIdempotencyConflict) {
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

// requestDigest is the SHA-256 (lowercase hex) of the structured request:
// method, path, If-Match, query and decoded body (contract §HTTP 冻结面).
func requestDigest(method, path, ifMatch string, query url.Values, body any) string {
	canonical := struct {
		Method  string     `json:"method"`
		Path    string     `json:"path"`
		IfMatch string     `json:"ifMatch,omitempty"`
		Query   url.Values `json:"query,omitempty"`
		Body    any        `json:"body"`
	}{method, path, ifMatch, query, body}
	raw, _ := json.Marshal(canonical)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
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
	if err != nil {
		return 0, false
	}
	return n, true
}

// writeCommitParameters gathers Idempotency-Key and reason preconditions for
// write commands; If-Match is required for revision-gated updates.
func writeCommitParameters(w http.ResponseWriter, r *http.Request, needIfMatch bool) (idemKey, ifMatch, reason string, ok bool) {
	idemKey = strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少 Idempotency-Key", newTrace(), false, nil)
		return "", "", "", false
	}
	ifMatch = strings.TrimSpace(r.Header.Get("If-Match"))
	if needIfMatch {
		if _, okv := parseIfMatch(ifMatch); !okv {
			writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "缺少或非法的 If-Match", newTrace(), false, nil)
			return "", "", "", false
		}
	}
	return idemKey, ifMatch, "", true
}

// ---- pagination (ascending by createdAt,id; opaque cursor) ----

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