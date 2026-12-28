package identity

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ---- body decoding ----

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

// ---- commit plumbing ----

// runWrite commits a mutation through the transactions backend. The callback
// re-authorizes inside the transaction (write-time permission re-check) and
// returns the sanitized response body, which is what the store persists as the
// idempotency receipt. Replays skip the callback but the handler re-authorized
// against the latest committed state before calling Commit.
func (s *Service) runWrite(ctx context.Context, scope, key, digest string, fn func(platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return s.db.Commit(ctx, platform.Operation{Scope: scope, Key: key, PayloadDigest: digest}, fn)
}

func (s *Service) writeResult(w http.ResponseWriter, res platform.Result, err error) {
	if err != nil {
		if errors.Is(err, ErrIdempotencyConflict) {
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

// finishWrite post-processes a write result (fresh or replayed) through
// FilterReplayResult so both new responses and replay receipts are re-checked
// against the latest committed permissions and filtered by current fields.
func (s *Service) finishWrite(w http.ResponseWriter, r *http.Request, subject, action string, scope domain.Scope, res platform.Result, err error) {
	if err == nil {
		res = s.FilterReplayResult(r.Context(), subject, action, scope, res)
	}
	s.writeResult(w, res, err)
}

// FilterReplayResult is the identity-side guard for idempotent replay: it
// re-authorizes the subject against the latest committed state and re-filters
// the response body by the current effective fields. A revoked grant turns a
// replay into 403; a narrowed field whitelist strips now-hidden fields so the
// original over-scoped receipt is never returned verbatim.
func (s *Service) FilterReplayResult(_ context.Context, subject, action string, scope domain.Scope, res platform.Result) platform.Result {
	if res.Status < 200 || res.Status >= 300 {
		return res
	}
	var st domain.IdentityState
	s.db.ReadIdentity(func(x domain.IdentityState) { st = x })
	if authorizeState(st, subject, action, scope, nil) != nil {
		return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "权限已变化，重放被拒绝", newTrace(), false, nil))}
	}
	fields, whole, ok := fieldsState(st, subject, action, scope)
	if !ok {
		// No visible fields under the current grants: an empty field whitelist
		// must never expand into the original receipt body.
		return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "当前权限无可访问字段", newTrace(), false, nil))}
	}
	if whole {
		return res
	}
	allowed := make(map[string]struct{}, len(fields))
	for _, f := range fields {
		allowed[f] = struct{}{}
	}
	var v any
	if json.Unmarshal(res.Body, &v) != nil {
		return res
	}
	filtered := filterReplayJSON(v, allowed)
	return platform.Result{Status: res.Status, Body: marshalBody(filtered)}
}

func filterReplayJSON(v any, allowed map[string]struct{}) any {
	switch t := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, val := range t {
			if _, ok := allowed[k]; ok {
				out[k] = val
			}
		}
		return out
	case []any:
		for i := range t {
			t[i] = filterReplayJSON(t[i], allowed)
		}
		return t
	default:
		return v
	}
}

// writeCommitParameters gathers the common write preconditions (idempotency key,
// reason, If-Match for updates/revocations) and reports 422 when missing.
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

// ---- departments ----

func (s *Service) handleCreateDepartment(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireAction(w, r, "department.manage")
	if !ok {
		return
	}
	var req struct {
		Name   string `json:"name"`
		Reason string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "name 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	traceID := traceFromRequest(r)
	res, err := s.runWrite(r.Context(), "identity:department:"+subject+":"+r.Method, idemKey, digest, func(tx platform.Tx) (platform.Result, error) {
		st := tx.Identity()
		if err := authorizeState(*st, subject, "department.manage", factoryScope(), nil); err != nil {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := nowUTC()
		dept := domain.Department{Metadata: metadataOf(auth.RandomID("dept"), 1, subject, now), Name: strings.TrimSpace(req.Name)}
		st.Departments = append(st.Departments, dept)
		appendAudit(st, now, subject, "department.create", dept.ID, req.Reason, traceID, nil, domain.Department{Metadata: dept.Metadata, Name: dept.Name})
		tx.Emit(s.event(platform.Event{Type: "DepartmentCreated"}, dept.ID, 1, now, traceID))
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(dept)}, nil
	})
	s.finishWrite(w, r, subject, "department.manage", factoryScope(), res, err)
}

// ---- members ----

func (s *Service) handleCreateMember(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireAction(w, r, "member.manage")
	if !ok {
		return
	}
	var req struct {
		Subject    string `json:"subject"`
		Department string `json:"department"`
		Enabled    *bool  `json:"enabled"`
		Reason     string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Subject == "" || req.Department == "" || req.Enabled == nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "subject、department、enabled 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	traceID := traceFromRequest(r)
	res, err := s.runWrite(r.Context(), "identity:member:"+subject+":"+r.Method, idemKey, digest, func(tx platform.Tx) (platform.Result, error) {
		st := tx.Identity()
		if err := authorizeState(*st, subject, "member.manage", factoryScope(), nil); err != nil {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := nowUTC()
		for _, m := range st.Members {
			if m.Subject == req.Subject && m.Department == req.Department {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeDuplicate, "成员关系已存在", traceID, false, nil))}, nil
			}
		}
		// The referenced department must exist within the factory.
		deptOK := false
		for _, d := range st.Departments {
			if d.ID == req.Department {
				deptOK = true
				break
			}
		}
		if !deptOK {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "部门不存在", traceID, false, nil))}, nil
		}
		m := domain.Membership{
			Metadata:   metadataOf(auth.RandomID("mem"), 1, subject, now),
			Subject:    req.Subject,
			Department: req.Department,
			Enabled:    *req.Enabled,
		}
		st.Members = append(st.Members, m)
		appendAudit(st, now, subject, "member.create", m.ID, req.Reason, traceID, nil, m)
		tx.Emit(s.event(platform.Event{Type: "MembershipChanged"}, m.ID, 1, now, traceID))
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(m)}, nil
	})
	s.finishWrite(w, r, subject, "member.manage", factoryScope(), res, err)
}

func (s *Service) handleUpdateMember(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireAction(w, r, "member.manage")
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req struct {
		Enabled *bool  `json:"enabled"`
		Reason  string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, ifMatch, _, ok := writeCommitParameters(w, r, true)
	if !ok {
		return
	}
	wantRev, _ := parseIfMatch(ifMatch)
	digest := requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), req)
	traceID := traceFromRequest(r)
	res, err := s.runWrite(r.Context(), "identity:member:"+subject+":"+r.Method+":"+id, idemKey, digest, func(tx platform.Tx) (platform.Result, error) {
		st := tx.Identity()
		if err := authorizeState(*st, subject, "member.manage", factoryScope(), nil); err != nil {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := nowUTC()
		for i := range st.Members {
			m := &st.Members[i]
			if m.ID != id {
				continue
			}
			if m.Revision != wantRev {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"revision": m.Revision}))}, nil
			}
			before := *m
			if req.Enabled != nil {
				m.Enabled = *req.Enabled
			}
			m.Revision++
			m.UpdatedAt = now
			m.ActorID = subject
			appendAudit(st, now, subject, "member.update", m.ID, req.Reason, traceID, before, *m)
			tx.Emit(s.event(platform.Event{Type: "MembershipChanged"}, m.ID, m.Revision, now, traceID))
			return platform.Result{Status: http.StatusOK, Body: marshalBody(*m)}, nil
		}
		return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "成员不存在", traceID, false, nil))}, nil
	})
	s.finishWrite(w, r, subject, "member.manage", factoryScope(), res, err)
}

// ---- role grants ----

func (s *Service) handleCreateGrant(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireAction(w, r, "grant.manage")
	if !ok {
		return
	}
	var req struct {
		Subject    string       `json:"subject"`
		Department string       `json:"department"`
		Role       string       `json:"role"`
		Action     string       `json:"action"`
		Scope      domain.Scope `json:"scope"`
		Fields     []string     `json:"fields"`
		Effect     string       `json:"effect"`
		Reason     string       `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if errMsg := validateGrantRequest(req); errMsg != "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, errMsg, newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	traceID := traceFromRequest(r)
	res, err := s.runWrite(r.Context(), "identity:grant:"+subject+":"+r.Method, idemKey, digest, func(tx platform.Tx) (platform.Result, error) {
		st := tx.Identity()
		if err := authorizeState(*st, subject, "grant.manage", factoryScope(), nil); err != nil {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := nowUTC()
		// A grantor cannot grant themselves an action they do not already hold.
		if req.Subject == subject {
			if err := authorizeState(*st, subject, req.Action, req.Scope, req.Fields); err != nil {
				return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "不得自行越权转授", traceID, false, nil))}, nil
			}
		}
		if req.Scope.FactoryID == "" {
			req.Scope.FactoryID = domain.DefaultFactoryID
		}
		// Validate the target factory exists (unknown factory → deny, per the
		// M0 principle "资源归属从服务端解析，未知归属拒绝"). The historical default
		// factory always exists.
		if _, ok := s.resolveFactory(req.Scope.FactoryID); !ok {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "工厂不存在", traceID, false, nil))}, nil
		}
		// Non-default factories belong to a centre: only a centre administrator may
		// grant actions over them. Cross-centre / non-admin attempts are denied and
		// audited (default-deny + deny-first + immediate revocation unchanged).
		if req.Scope.FactoryID != domain.DefaultFactoryID {
			if err := authorizeState(*st, subject, "center.manage", factoryScope(), nil); err != nil {
				appendAudit(st, now, subject, "grant.denied", req.Subject, req.Reason, traceID, nil, map[string]any{"role": req.Role, "action": req.Action, "scope": req.Scope})
				return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问（无中心管理权限）", traceID, false, nil))}, nil
			}
		}
		fields := req.Fields
		if fields == nil {
			fields = []string{}
		}
		g := domain.RoleGrant{
			Metadata:   metadataOf(auth.RandomID("g"), 1, subject, now),
			Subject:    req.Subject,
			Department: req.Department,
			Role:       req.Role,
			Action:     req.Action,
			Scope:      req.Scope,
			Fields:     fields,
			Effect:     req.Effect,
			Revoked:    false,
		}
		st.Grants = append(st.Grants, g)
		appendAudit(st, now, subject, "grant.create", g.ID, req.Reason, traceID, nil, g)
		tx.Emit(s.event(platform.Event{Type: "RoleGranted"}, g.ID, 1, now, traceID))
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(g)}, nil
	})
	s.finishWrite(w, r, subject, "grant.manage", factoryScope(), res, err)
}

func (s *Service) handleRevokeGrant(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireAction(w, r, "grant.manage")
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req struct {
		Reason string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, ifMatch, _, ok := writeCommitParameters(w, r, true)
	if !ok {
		return
	}
	wantRev, _ := parseIfMatch(ifMatch)
	digest := requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), req)
	traceID := traceFromRequest(r)
	res, err := s.runWrite(r.Context(), "identity:grant:"+subject+":"+r.Method+":"+id, idemKey, digest, func(tx platform.Tx) (platform.Result, error) {
		st := tx.Identity()
		if err := authorizeState(*st, subject, "grant.manage", factoryScope(), nil); err != nil {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := nowUTC()
		for i := range st.Grants {
			g := &st.Grants[i]
			if g.ID != id {
				continue
			}
			if g.Revoked {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeDuplicate, "授权已撤销", traceID, false, nil))}, nil
			}
			if g.Revision != wantRev {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"revision": g.Revision}))}, nil
			}
			before := *g
			g.Revoked = true
			g.Revision++
			g.UpdatedAt = now
			g.ActorID = subject
			appendAudit(st, now, subject, "grant.revoke", g.ID, req.Reason, traceID, before, *g)
			tx.Emit(s.event(platform.Event{Type: "RoleRevoked", Payload: marshalBody(map[string]any{"revoked": true})}, g.ID, g.Revision, now, traceID))
			return platform.Result{Status: http.StatusOK, Body: marshalBody(*g)}, nil
		}
		return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "授权不存在", traceID, false, nil))}, nil
	})
	s.finishWrite(w, r, subject, "grant.manage", factoryScope(), res, err)
}

// ---- validation ----

func factoryScope() domain.Scope { return domain.Scope{FactoryID: domain.DefaultFactoryID} }

func errorBody(code, message, traceID string, retryable bool, details map[string]any) platform.APIError {
	if details == nil {
		details = map[string]any{}
	}
	return platform.APIError{Code: code, Message: message, TraceID: traceID, Retryable: retryable, Details: details}
}

func validateGrantRequest(req struct {
	Subject    string       `json:"subject"`
	Department string       `json:"department"`
	Role       string       `json:"role"`
	Action     string       `json:"action"`
	Scope      domain.Scope `json:"scope"`
	Fields     []string     `json:"fields"`
	Effect     string       `json:"effect"`
	Reason     string       `json:"reason"`
}) string {
	if req.Subject == "" || req.Department == "" || req.Action == "" {
		return "subject、department、action 必填"
	}
	if !validRole(req.Role) {
		return "未知角色"
	}
	if !roleAllows(req.Role, req.Action) {
		return "该角色不可授此动作"
	}
	if req.Effect != "allow" && req.Effect != "deny" {
		return "effect 须为 allow 或 deny"
	}
	switch req.Role {
	case "tenant_admin", "developer", "tenant_finance":
		if req.Scope.TenantID == "" {
			return "企业角色必须指定 scope.tenantId"
		}
	}
	return ""
}