package billing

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

const (
	CodeUnauthenticated     = "UNAUTHENTICATED"
	CodeForbidden           = "FORBIDDEN"
	CodeNotFound            = "NOT_FOUND"
	CodeInvalidArgument     = "INVALID_ARGUMENT"
	CodeIdempotencyConflict = "IDEMPOTENCY_CONFLICT"
	CodeUnavailable         = "UNAVAILABLE"
	CodeConflict            = "CONFLICT"
	CodeInsufficientFunds   = "INSUFFICIENT_FUNDS"
	CodeInsufficientBalance = "INSUFFICIENT_BALANCE"
	CodeDuplicatePayment    = "DUPLICATE_PAYMENT"
	CodeVersionConflict     = "VERSION_CONFLICT"
)

var factoryID = domain.DefaultFactoryID

// requestScope resolves the authorization scope for a billing request. A
// tenant-bound caller (token tid) is evaluated inside its own tenant so
// tenant-scoped grants match (M0-CONTRACTS: 企业必须指定租户); factory-level
// callers keep an empty tenantId ("不适用"/全选).
func requestScope(r *http.Request) domain.Scope {
	return domain.Scope{FactoryID: factoryID, TenantID: auth.TenantScope(r.Context())}
}

// billTenantID resolves a settlement bill's owner tenant server-side through
// the M2 contract (then customer) it references. Unknown ownership returns "".
func billTenantID(m2 domain.M2State, b domain.SettlementBill) string {
	if b.ContractID == "" {
		return ""
	}
	if c := findContract(m2.Contracts, b.ContractID); c != nil {
		if c.TenantID != "" {
			return c.TenantID
		}
		if cust := findCustomer(m2.Customers, c.CustomerID); cust != nil {
			return cust.TenantID
		}
	}
	return ""
}

// billAllowedByTenant reports whether a tenant-bound caller may access a bill.
// Factory-level callers (tenant=="") keep the pre-existing factory scope.
func billAllowedByTenant(m2 domain.M2State, b domain.SettlementBill, tenant string) bool {
	return tenant == "" || billTenantID(m2, b) == tenant
}

func billForbiddenResult() platform.Result {
	return platform.Result{Status: http.StatusForbidden, Body: marshalBody(map[string]any{"code": CodeForbidden, "message": "越权访问"})}
}

// periodAllowedByTenant resolves a bill period's owner tenant(s) server-side
// before a tenant-bound caller closes it. Unknown/missing periods fall through
// to the handler's normal 404; channel-wide periods spanning several tenants
// are refused for tenant-bound callers.
func periodAllowedByTenant(m2 domain.M2State, st domain.M4State, periodID, tenant string) bool {
	if tenant == "" {
		return true
	}
	var period *domain.BillPeriod
	for i := range st.BillPeriods {
		if st.BillPeriods[i].ID == periodID {
			period = &st.BillPeriods[i]
			break
		}
	}
	if period == nil {
		return true
	}
	if period.ContractID != "" {
		c := findContract(m2.Contracts, period.ContractID)
		if c == nil {
			return false
		}
		if c.TenantID != "" {
			return c.TenantID == tenant
		}
		cust := findCustomer(m2.Customers, c.CustomerID)
		return cust != nil && cust.TenantID == tenant
	}
	sc := scopeForPeriod(m2, period)
	if sc.wildcard || len(sc.contracts) == 0 {
		return false
	}
	for id := range sc.contracts {
		c := findContract(m2.Contracts, id)
		if c == nil || c.TenantID != tenant {
			return false
		}
	}
	return true
}

func newTrace() string { return auth.RandomID("trace") }

func traceFromRequest(r *http.Request) string {
	if t := r.Header.Get("X-Trace-Id"); t != "" {
		return t
	}
	return newTrace()
}

func metadataOf(id string, revision uint64, actor, now string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: factoryID, Revision: revision, CreatedAt: now, UpdatedAt: now, ActorID: actor}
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

// require authenticates and authorizes the caller; returns the subject on success.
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

// operation builds a keyed operation whose payload digest is the canonical
// request (idempotency reclaims an existing receipt on replay).
func operation(scope, key string, payload any) platform.Operation {
	raw, _ := json.Marshal(payload)
	sum := sha256.Sum256(raw)
	return platform.Operation{Scope: scope, Key: key, PayloadDigest: hex.EncodeToString(sum[:])}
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

// event builds an M0 event envelope. Payload keys must be composite (billId,
// businessKey, itemKey, …); store.guard rejects bare key/token/input/output/….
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

func marshalBody(v any) json.RawMessage { b, _ := json.Marshal(v); return b }

func extractBearerToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return r.URL.Query().Get("token")
}
