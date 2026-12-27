package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Ownership is the server-resolved owner boundary of a legacy resource.
type Ownership struct {
	FactoryID  string
	TenantID   string
	ProjectID  string
	Department string
	ResourceID string
}

// OwnershipResolver maps a legacy resource (kind, id) to its owner boundary by
// reading the business store. Integration wires it via SetOwnershipResolver.
type OwnershipResolver func(kind, id string) (Ownership, bool)

// SetOwnershipResolver installs the server-side ownership resolver used to
// authorize single-resource legacy routes (batch downloads, request detail,
// price versions). Without it, unknown ownership is denied (fail closed).
func (s *Service) SetOwnershipResolver(r OwnershipResolver) {
	s.ownership = r
}

// RecordAudit appends a sanitized audit entry to the identity audit trail. It is
// exported so API handlers and integration can record authorization decisions
// (e.g. price.publish / discount.submit) against the same audit stream.
func (s *Service) RecordAudit(ctx context.Context, subject, action, targetID, reason, traceID string, before, after any) error {
	if traceID == "" {
		traceID = newTrace()
	}
	op := platform.Operation{
		Scope:         "identity:audit:" + subject,
		Key:           auth.RandomID("audit"),
		PayloadDigest: auth.RandomID("digest"),
	}
	_, err := s.db.Commit(ctx, op, func(tx platform.Tx) (platform.Result, error) {
		st := tx.Identity()
		appendAudit(st, nowUTC(), subject, action, targetID, reason, traceID, sanitizeAuditValue(before), sanitizeAuditValue(after))
		return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"ok": true})}, nil
	})
	return err
}

// sanitizeAuditValue removes credentials / prompt / output body fields from
// audit before/after payloads so they never reach persistent audit or logs.
func sanitizeAuditValue(v any) any {
	if v == nil {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	var generic any
	if err := json.Unmarshal(b, &generic); err != nil {
		return nil
	}
	return stripSensitive(generic)
}

var sensitiveKeys = map[string]struct{}{
	"prompt": {}, "messages": {}, "content": {}, "output": {}, "text": {},
	"plaintext": {}, "apikey": {}, "keyhash": {}, "passwordhash": {},
	"secretkey": {}, "password": {}, "token": {}, "authorization": {},
}

func stripSensitive(v any) any {
	switch t := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, val := range t {
			if _, secret := sensitiveKeys[strings.ToLower(k)]; secret {
				continue
			}
			out[k] = stripSensitive(val)
		}
		return out
	case []any:
		for i := range t {
			t[i] = stripSensitive(t[i])
		}
		return t
	default:
		return v
	}
}

// ---- legacy route policy ----

type listSpec struct {
	Key     string // JSON array key in the legacy response
	Scoped  bool   // rows carry their own tenant/project scope and must be filtered
	StatsOf string // optional: recompute a sibling stats object from filtered rows
}

type legacyRule struct {
	Method        string
	Pattern       string
	Actions       []string // any of these permits the request, unless RequireAll
	RequireAll    bool     // every action is required (e.g. export + request.read)
	Resource      string   // ownership kind resolved from the path {id}
	Lists         []listSpec
	VerifyTenant  bool // the response must belong to the authorized tenant
	FactoryWide   bool // requires a factory-wide (wildcard tenant) grant
	AuditAction   string
	BufferRequest bool
}

var legacyRules = []legacyRule{
	{Method: "GET", Pattern: "/api/v1/production/requests", Actions: []string{"request.read"},
		Lists: []listSpec{{Key: "requests", Scoped: true, StatsOf: "stats"}}},
	{Method: "POST", Pattern: "/api/v1/production/requests/{id}/adjust", Actions: []string{"request.read"}, Resource: "request"},
	{Method: "GET", Pattern: "/api/v1/enterprise/usage", Actions: []string{"request.read"}, VerifyTenant: true,
		Lists: []listSpec{{Key: "breakdown", Scoped: false}, {Key: "quotaGrants", Scoped: true}}},
	{Method: "GET", Pattern: "/api/v1/enterprise/billing", Actions: []string{"bill.read"}, VerifyTenant: true,
		Lists: []listSpec{{Key: "bills", Scoped: true}, {Key: "usageDetails", Scoped: true}, {Key: "invoices", Scoped: true}, {Key: "ledger", Scoped: true}}},
	{Method: "GET", Pattern: "/api/v1/enterprise/orders", Actions: []string{"project.manage", "request.read"},
		Lists: []listSpec{{Key: "orders", Scoped: true}}},
	{Method: "GET", Pattern: "/api/v1/enterprise/keys", Actions: []string{"key.manage", "project.manage"},
		Lists: []listSpec{{Key: "keys", Scoped: true}}},
	{Method: "GET", Pattern: "/api/v1/production/batches", Actions: []string{"request.read"},
		Lists: []listSpec{{Key: "batches", Scoped: true}}},
	{Method: "GET", Pattern: "/api/v1/production/batches/{id}/download", Actions: []string{"export", "request.read"}, RequireAll: true, Resource: "batch"},
	{Method: "GET", Pattern: "/api/v1/ops/audit", Actions: []string{"audit.read"}, FactoryWide: true,
		Lists: []listSpec{{Key: "logs", Scoped: true}}},
	{Method: "GET", Pattern: "/api/v1/ops/tenants", Actions: []string{"factory.read"}, FactoryWide: true,
		Lists: []listSpec{{Key: "tenants", Scoped: false}}},
	{Method: "POST", Pattern: "/api/v1/catalog/pricing/adjust", Actions: []string{"price.publish"}, AuditAction: "price.publish", BufferRequest: true},
	{Method: "POST", Pattern: "/api/v1/catalog/pricing/versions/{id}/approve", Actions: []string{"price.publish"}, AuditAction: "price.publish", BufferRequest: true, Resource: "priceVersion"},
}

func matchLegacyRule(method, path string) (*legacyRule, map[string]string) {
	for i := range legacyRules {
		r := &legacyRules[i]
		if r.Method != method {
			continue
		}
		if params, ok := matchPattern(r.Pattern, path); ok {
			return r, params
		}
	}
	return nil, nil
}

func matchPattern(pattern, path string) (map[string]string, bool) {
	ps := strings.Split(strings.Trim(pattern, "/"), "/")
	xs := strings.Split(strings.Trim(path, "/"), "/")
	if len(ps) != len(xs) {
		return nil, false
	}
	params := map[string]string{}
	for i := range ps {
		if strings.HasPrefix(ps[i], "{") && strings.HasSuffix(ps[i], "}") {
			params[strings.Trim(ps[i], "{}")] = xs[i]
			continue
		}
		if ps[i] != xs[i] {
			return nil, false
		}
	}
	return params, true
}

func (s *Service) resolveOwnership(kind, id string) (Ownership, bool) {
	if s.ownership != nil {
		if own, ok := s.ownership(kind, id); ok {
			if own.FactoryID == "" {
				own.FactoryID = domain.DefaultFactoryID
			}
			return own, true
		}
	}
	// Price versions are factory-scoped configuration; only factory-wide grants
	// will be able to act on them, so resolving to the default factory is safe.
	if kind == "priceVersion" {
		return Ownership{FactoryID: domain.DefaultFactoryID}, true
	}
	return Ownership{}, false
}

// serveLegacyRule enforces the identity policy for a matched legacy route:
// boundary check, server-resolved ownership, action authorization, field
// authorization, per-row/field response filtering, and optional audit.
func (s *Service) serveLegacyRule(w http.ResponseWriter, r *http.Request, next http.Handler, rule *legacyRule, params map[string]string) {
	subject, ok := s.subjectFromRequest(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "请先登录", newTrace(), false, nil)
		return
	}
	var state domain.IdentityState
	s.db.ReadIdentity(func(st domain.IdentityState) { state = st })

	scope := s.effectiveScope(r, subject)

	// Reject cross-boundary declarations (tenant/project/department/resource)
	// server-side; consumer principals stay pinned to their token tenant.
	if !s.boundaryAllowed(&state, r, subject, rule, scope) {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return
	}

	if rule.Resource != "" {
		own, found := s.resolveOwnership(rule.Resource, params["id"])
		if !found {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "资源归属未知，拒绝访问", newTrace(), false, nil)
			return
		}
		if claims, err := s.authMgr.Verify(extractBearerToken(r)); err == nil && claims != nil && !claims.Role.IsOps() && claims.TenantID != "" && own.TenantID != "" && claims.TenantID != own.TenantID {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
			return
		}
		scope = domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: own.TenantID, ProjectID: own.ProjectID, ResourceID: own.ResourceID}
	}

	action, fieldPolicy, allowed := s.authorizeRuleState(&state, subject, rule, scope, rule.Resource == "" && scope.ProjectID == "" && scope.ResourceID == "")
	if !allowed {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return
	}

	// Explicit field request: deny any field outside the whitelist.
	requested, okReq := requestedFieldOverride(r, fieldPolicy)
	if !okReq {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "请求了无权访问的字段", newTrace(), false, nil)
		return
	}

	// Price writes need the request body for audit and the response for the
	// before/after diff; buffer both. Lists only need the response.
	if len(rule.Lists) == 0 && rule.AuditAction == "" && !rule.VerifyTenant {
		next.ServeHTTP(w, r)
		return
	}

	var reqBody []byte
	if rule.BufferRequest && r.Body != nil {
		reqBody, _ = io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(reqBody))
	}

	bw := &bufferedWriter{ResponseWriter: w}
	next.ServeHTTP(bw, r)

	status := bw.status
	if status == 0 {
		status = http.StatusOK
	}

	if rule.AuditAction != "" {
		s.auditLegacyWrite(r, subject, rule, params, reqBody, bw.body, status)
	}

	if len(rule.Lists) == 0 && !rule.VerifyTenant {
		w.WriteHeader(status)
		_, _ = w.Write(bw.body)
		return
	}

	contentType := bw.Header().Get("Content-Type")
	if !strings.Contains(contentType, "json") || status < 200 || status >= 300 {
		w.WriteHeader(status)
		_, _ = w.Write(bw.body)
		return
	}

	var payload any
	if err := json.Unmarshal(bw.body, &payload); err != nil {
		w.WriteHeader(status)
		_, _ = w.Write(bw.body)
		return
	}
	root, _ := payload.(map[string]any)
	if root == nil {
		w.WriteHeader(status)
		_, _ = w.Write(bw.body)
		return
	}

	if rule.VerifyTenant && !responseTenantAllowed(root, scope) {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return
	}

	for _, ls := range rule.Lists {
		rawList, exists := root[ls.Key]
		if !exists {
			continue
		}
		arr, _ := rawList.([]any)
		filtered := make([]any, 0, len(arr))
		statsRows := make([]any, 0, len(arr))
		for _, item := range arr {
			row, _ := item.(map[string]any)
			if row == nil {
				continue
			}
			rowPolicy, rowOK := s.rowAuthorizeState(&state, subject, action, row, fieldPolicy, ls.Scoped)
			if !rowOK {
				continue // unknown ownership or cross-boundary row is dropped
			}
			if ls.StatsOf != "" {
				statsRows = append(statsRows, row)
			}
			filtered = append(filtered, filterRowFields(row, rowPolicy, requested))
		}
		// Recompute request stats from the scoped rows so aggregates do not
		// leak cross-tenant totals.
		if ls.StatsOf != "" {
			if stats, ok := root[ls.StatsOf].(map[string]any); ok {
				recomputeRequestStats(stats, statsRows)
			}
		}
		root[ls.Key] = filtered
	}

	out, err := json.Marshal(root)
	if err != nil {
		w.WriteHeader(status)
		_, _ = w.Write(bw.body)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(out)
}

// boundaryAllowed checks that any explicitly requested boundary (tenantId,
// projectId, department, resourceId) is within the principal's authorized scope.
func (s *Service) boundaryAllowed(state *domain.IdentityState, r *http.Request, subject string, rule *legacyRule, scope domain.Scope) bool {
	q := r.URL.Query()
	if f := q.Get("factoryId"); f != "" && f != domain.DefaultFactoryID {
		return false
	}
	qTenant := q.Get("tenantId")
	qProject := q.Get("projectId")
	if qProject == "" {
		qProject = q.Get("project")
	}
	qResource := q.Get("resourceId")
	qDept := q.Get("department")

	// Consumer principals are pinned to their token tenant.
	if claims, err := s.authMgr.Verify(extractBearerToken(r)); err == nil && claims != nil && !claims.Role.IsOps() && claims.TenantID != "" {
		if qTenant != "" && qTenant != claims.TenantID {
			return false
		}
	}

	if qTenant != "" || qProject != "" || qResource != "" {
		probe := scope
		if qTenant != "" {
			probe.TenantID = qTenant
		}
		if qProject != "" {
			probe.ProjectID = qProject
		}
		if qResource != "" {
			probe.ResourceID = qResource
		}
		ignoreNarrow := qProject == "" && qResource == ""
		if _, _, ok := s.authorizeRuleState(state, subject, rule, probe, ignoreNarrow); !ok {
			return false
		}
	}
	if qDept != "" && !departmentAllowed(state, subject, rule.Actions, qDept) {
		return false
	}
	return true
}

func departmentAllowed(state *domain.IdentityState, subject string, actions []string, dept string) bool {
	enabled := false
	for _, m := range state.Members {
		if m.Subject == subject && m.Department == dept && m.Enabled {
			enabled = true
			break
		}
	}
	if !enabled {
		return false
	}
	for _, g := range state.Grants {
		if g.Revoked || g.Subject != subject || g.Department != dept || g.Effect == "deny" {
			continue
		}
		for _, a := range actions {
			if g.Action == a {
				return true
			}
		}
	}
	return false
}

// authorizeRuleState evaluates the rule's required action(s) against a state
// snapshot and returns the matched action and the field policy for it.
// ignoreNarrow relaxes project/resource matching for request-level list checks
// so narrowed grants can list and per-row filtering enforces the boundary.
func (s *Service) authorizeRuleState(state *domain.IdentityState, subject string, rule *legacyRule, scope domain.Scope, ignoreNarrow bool) (string, fieldSet, bool) {
	authFocus := func(a string) error {
		if ignoreNarrow {
			return authorizeStateTop(*state, subject, a, scope, nil)
		}
		return authorizeState(*state, subject, a, scope, nil)
	}
	fieldsFocus := func(a string) ([]string, bool, bool) {
		if ignoreNarrow {
			return fieldsStateTop(*state, subject, a, scope)
		}
		return fieldsState(*state, subject, a, scope)
	}
	if rule.FactoryWide && !factoryWideAllowed(state, subject, rule.Actions) {
		return "", fieldSet{}, false
	}
	if rule.RequireAll {
		var fs *fieldSet
		for _, a := range rule.Actions {
			if err := authFocus(a); err != nil {
				return "", fieldSet{}, false
			}
			f, whole, ok := fieldsFocus(a)
			if !ok || !whole {
				cur := toFieldSet(f, whole, ok)
				if fs == nil {
					fs = &cur
				} else {
					inter := intersectFieldSets(*fs, cur)
					fs = &inter
				}
			}
		}
		if fs == nil {
			return rule.Actions[0], fieldSet{whole: true}, true
		}
		return rule.Actions[0], *fs, true
	}
	for _, a := range rule.Actions {
		if err := authFocus(a); err == nil {
			f, whole, ok := fieldsFocus(a)
			if !ok {
				continue
			}
			return a, toFieldSet(f, whole, ok), true
		}
	}
	return "", fieldSet{}, false
}

func factoryWideAllowed(state *domain.IdentityState, subject string, actions []string) bool {
	enabled := map[string]bool{}
	for _, m := range state.Members {
		if m.Subject == subject && m.Enabled {
			enabled[m.Department] = true
		}
	}
	for _, g := range state.Grants {
		if g.Revoked || g.Subject != subject || g.Effect == "deny" || !enabled[g.Department] {
			continue
		}
		if g.Scope.FactoryID != "" && g.Scope.FactoryID != domain.DefaultFactoryID {
			continue
		}
		if g.Scope.TenantID != "" || g.Scope.ProjectID != "" || g.Scope.ResourceID != "" {
			continue
		}
		for _, a := range actions {
			if g.Action == a {
				return true
			}
		}
	}
	return false
}

// rowAuthorizeState evaluates per-row permission: for scoped rows it resolves
// the row's owner boundary and requires the action to cover it (unknown
// ownership is denied; factory-level rows require a factory-wide grant). For
// aggregate rows it inherits the request-level field policy.
func (s *Service) rowAuthorizeState(state *domain.IdentityState, subject, action string, row map[string]any, reqPolicy fieldSet, scoped bool) (fieldSet, bool) {
	if !scoped {
		return reqPolicy, true
	}
	rowScope, hasTenant := rowScopeOf(row)
	if !hasTenant {
		// Factory-level rows (e.g. platform audit entries) require a
		// factory-wide grant and are then field-filtered under that scope.
		if !factoryWideAllowed(state, subject, []string{action}) {
			return fieldSet{}, false
		}
		f, whole, ok := fieldsState(*state, subject, action, domain.Scope{FactoryID: domain.DefaultFactoryID})
		if !ok {
			return fieldSet{}, false
		}
		return toFieldSet(f, whole, ok), true
	}
	f, whole, ok := fieldsState(*state, subject, action, rowScope)
	if !ok {
		return fieldSet{}, false
	}
	return toFieldSet(f, whole, ok), true
}

func rowScopeOf(row map[string]any) (domain.Scope, bool) {
	sc := domain.Scope{FactoryID: domain.DefaultFactoryID}
	if v, ok := row["factoryId"].(string); ok && v != "" {
		sc.FactoryID = v
	}
	hasTenant := false
	if v, ok := row["tenantId"]; ok {
		if s, ok := v.(string); ok {
			sc.TenantID = s
		}
		hasTenant = true
	}
	if v, ok := row["projectId"].(string); ok {
		sc.ProjectID = v
	}
	if v, ok := row["resourceId"].(string); ok {
		sc.ResourceID = v
	}
	if m, ok := row["scope"].(map[string]any); ok {
		if !hasTenant {
			if v, ok := m["tenantId"].(string); ok {
				sc.TenantID = v
				hasTenant = true
			}
		}
		if v, ok := m["projectId"].(string); ok && sc.ProjectID == "" {
			sc.ProjectID = v
		}
		if v, ok := m["resourceId"].(string); ok && sc.ResourceID == "" {
			sc.ResourceID = v
		}
	}
	return sc, hasTenant
}

// ---- field policy ----

type fieldSet struct {
	whole   bool
	allowed map[string]struct{}
}

func toFieldSet(fields []string, whole, ok bool) fieldSet {
	if whole {
		return fieldSet{whole: true}
	}
	m := make(map[string]struct{}, len(fields))
	for _, f := range fields {
		m[f] = struct{}{}
	}
	return fieldSet{whole: false, allowed: m}
}

func (f fieldSet) permits(key string) bool {
	if f.whole {
		return true
	}
	_, ok := f.allowed[key]
	return ok
}

func intersectFieldSets(a, b fieldSet) fieldSet {
	if a.whole {
		return b
	}
	if b.whole {
		return a
	}
	out := fieldSet{allowed: map[string]struct{}{}}
	for k := range a.allowed {
		if _, ok := b.allowed[k]; ok {
			out.allowed[k] = struct{}{}
		}
	}
	return out
}

// requestedFieldOverride parses ?fields=a,b. It returns ok=false when the
// request explicitly asks for a field outside the current whitelist, and a
// narrowing set otherwise (nil when no explicit fields were requested).
func requestedFieldOverride(r *http.Request, policy fieldSet) (map[string]struct{}, bool) {
	raw := r.URL.Query().Get("fields")
	if raw == "" {
		return nil, true
	}
	out := map[string]struct{}{}
	for _, part := range strings.Split(raw, ",") {
		f := strings.TrimSpace(part)
		if f == "" {
			continue
		}
		if !policy.permits(f) {
			return nil, false
		}
		out[f] = struct{}{}
	}
	return out, true
}

func filterRowFields(row map[string]any, policy fieldSet, requested map[string]struct{}) map[string]any {
	out := make(map[string]any, len(row))
	for k, v := range row {
		if _, sensitive := sensitiveKeys[strings.ToLower(k)]; sensitive {
			continue
		}
		if requested != nil {
			if _, ok := requested[k]; !ok {
				continue
			}
			if !policy.permits(k) {
				continue
			}
			out[k] = v
			continue
		}
		if policy.permits(k) {
			out[k] = v
		}
	}
	return out
}

func recomputeRequestStats(stats map[string]any, rows []any) {
	var total, success, timeout, failed int
	var inTok, outTok float64
	var ttftSum float64
	var ttftN int
	for _, item := range rows {
		row, _ := item.(map[string]any)
		if row == nil {
			continue
		}
		total++
		switch row["status"] {
		case "success":
			success++
		case "timeout":
			timeout++
		default:
			failed++
		}
		if v, ok := row["in"].(float64); ok {
			inTok += v
		}
		if v, ok := row["out"].(float64); ok {
			outTok += v
		}
		if v, ok := row["ttft"].(float64); ok && v > 0 {
			ttftSum += v
			ttftN++
		}
	}
	avgTTFT := 0.0
	if ttftN > 0 {
		avgTTFT = float64(int(ttftSum/float64(ttftN)*100+0.5)) / 100
	}
	stats["total"] = total
	stats["success"] = success
	stats["timeout"] = timeout
	stats["failed"] = failed
	stats["inputTokens"] = inTok
	stats["outputTokens"] = outTok
	stats["avgTtft"] = avgTTFT
}

func responseTenantAllowed(root map[string]any, scope domain.Scope) bool {
	tenantID := ""
	switch t := root["tenant"].(type) {
	case map[string]any:
		if v, ok := t["id"].(string); ok {
			tenantID = v
		}
	case string:
		tenantID = t
	}
	if tenantID == "" {
		if v, ok := root["tenantId"].(string); ok {
			tenantID = v
		}
	}
	if tenantID == "" {
		return false
	}
	return tenantID == scope.TenantID || scope.TenantID == ""
}

// ---- audit for legacy price writes (T18) ----

func (s *Service) auditLegacyWrite(r *http.Request, subject string, rule *legacyRule, params map[string]string, reqBody, respBody []byte, status int) {
	if status < 200 || status >= 300 {
		return
	}
	var req map[string]any
	_ = json.Unmarshal(reqBody, &req)
	targetID := params["id"]
	if targetID == "" {
		if v, ok := req["productId"].(string); ok {
			targetID = v
		}
	}
	reason, _ := req["reason"].(string)
	var after map[string]any
	_ = json.Unmarshal(respBody, &after)
	// Keep only sanitized commercial fields; never persist raw secrets/bodies.
	before := map[string]any{
		"inPrice":     req["inPrice"],
		"outPrice":    req["outPrice"],
		"cachedPrice": req["cachedPrice"],
	}
	if after == nil {
		after = map[string]any{"status": "applied"}
	}
	traceID := traceFromRequest(r)
	_ = s.RecordAudit(r.Context(), subject, rule.AuditAction, targetID, reason, traceID, before, after)
}

// ---- buffered response writer ----

type bufferedWriter struct {
	http.ResponseWriter
	status int
	body   []byte
}

func (b *bufferedWriter) WriteHeader(code int) { b.status = code }

func (b *bufferedWriter) Write(p []byte) (int, error) {
	if b.status == 0 {
		b.status = http.StatusOK
	}
	b.body = append(b.body, p...)
	return len(p), nil
}

func (b *bufferedWriter) Flush() {}