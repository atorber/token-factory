package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/domain"
)

// serveStream applies the same authorization policy to the legacy SSE surface:
// the connection is authorized for the stream action, every event frame is
// re-evaluated against the subject's current grants for that event's scope and
// fields, and a revocation immediately cancels the affected connection (both on
// the next frame and via a lightweight periodic re-check).
func (s *Service) serveStream(w http.ResponseWriter, r *http.Request, next http.Handler) {
	subject, ok := s.subjectFromRequest(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "请先登录", newTrace(), false, nil)
		return
	}
	connScope := domain.Scope{FactoryID: domain.DefaultFactoryID}
	if claims, err := s.authMgr.Verify(extractBearerToken(r)); err == nil && claims != nil {
		connScope.TenantID = claims.TenantID
	}
	if err := s.Authorize(r.Context(), subject, "stream", connScope, nil); err != nil {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "无权订阅实时事件", newTrace(), false, nil)
		return
	}

	ctx, cancel := context.WithCancel(r.Context())
	sw := &sseFilterWriter{
		ResponseWriter: w,
		httpFlusher:    w.(http.Flusher),
		ctx:            ctx,
		cancel:         cancel,
		s:              s,
		subject:        subject,
	}

	// Periodic re-check so a revoked grant disconnects an idle subscription.
	interval := s.streamRevokeInterval
	if interval <= 0 {
		interval = 150 * time.Millisecond
	}
	go func() {
		t := time.NewTicker(interval)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if err := s.Authorize(ctx, subject, "stream", connScope, nil); err != nil {
					cancel()
					return
				}
			}
		}
	}()

	next.ServeHTTP(sw, r.WithContext(ctx))
}

type sseFilterWriter struct {
	http.ResponseWriter
	httpFlusher http.Flusher
	ctx         context.Context
	cancel      context.CancelFunc
	s           *Service
	subject     string
	buf         []byte
}

func (w *sseFilterWriter) Flush() {
	if w.httpFlusher != nil {
		w.httpFlusher.Flush()
	}
}

func (w *sseFilterWriter) Write(p []byte) (int, error) {
	w.buf = append(w.buf, p...)
	var out bytes.Buffer
	for {
		idx := bytes.IndexByte(w.buf, '\n')
		if idx < 0 {
			break
		}
		line := strings.TrimRight(string(w.buf[:idx]), "\r")
		w.buf = w.buf[idx+1:]
		if rewritten, keep := w.processLine(line); keep {
			out.WriteString(rewritten)
			out.WriteByte('\n')
		}
	}
	if out.Len() > 0 {
		if _, err := w.ResponseWriter.Write(out.Bytes()); err != nil {
			return len(p), err
		}
	}
	return len(p), nil
}

// processLine re-evaluates each SSE line: control frames pass through, and
// business events are filtered by the subject's current stream scope/fields.
func (w *sseFilterWriter) processLine(line string) (string, bool) {
	if line == "" || strings.HasPrefix(line, ":") || strings.HasPrefix(line, "event:") {
		return line, true
	}
	if !strings.HasPrefix(line, "data:") {
		return line, true
	}
	payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
	if payload == "" || payload == "[DONE]" {
		return line, true
	}
	var ev map[string]json.RawMessage
	if json.Unmarshal([]byte(payload), &ev) != nil {
		return "", false
	}
	rawPayload, hasPayload := ev["payload"]
	if !hasPayload {
		return line, true // connected greeting / control envelope
	}

	var st domain.IdentityState
	w.s.db.ReadIdentity(func(s domain.IdentityState) { st = s })

	scope := eventScopeOf(rawPayload, w.ctx)
	policy, ok := streamFieldPolicy(&st, w.subject, scope)
	if !ok {
		// The event is outside the subject's current stream scope. If the
		// subject has lost all stream access, drop the subscription too.
		if !streamAnyAccess(&st, w.subject) {
			w.cancel()
		}
		return "", false
	}
	if policy.whole {
		return line, true
	}
	filtered, ok := filterEventPayload(rawPayload, policy)
	if !ok {
		return "", false
	}
	ev["payload"] = filtered
	rewritten, err := json.Marshal(ev)
	if err != nil {
		return "", false
	}
	return "data: " + string(rewritten), true
}

func streamFieldPolicy(st *domain.IdentityState, subject string, scope domain.Scope) (fieldSet, bool) {
	f, whole, ok := fieldsState(*st, subject, "stream", scope)
	if !ok {
		return fieldSet{}, false
	}
	return toFieldSet(f, whole, ok), true
}

func streamAnyAccess(st *domain.IdentityState, subject string) bool {
	enabled := map[string]bool{}
	for _, m := range st.Members {
		if m.Subject == subject && m.Enabled {
			enabled[m.Department] = true
		}
	}
	for _, g := range st.Grants {
		if g.Revoked || g.Subject != subject || g.Action != "stream" || g.Effect == "deny" || !enabled[g.Department] {
			continue
		}
		if g.Scope.FactoryID == "" || g.Scope.FactoryID == domain.DefaultFactoryID {
			return true
		}
	}
	return false
}

func eventScopeOf(raw json.RawMessage, _ context.Context) domain.Scope {
	sc := domain.Scope{FactoryID: domain.DefaultFactoryID}
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return sc
	}
	readStr := func(key string) string {
		if v, ok := m[key]; ok {
			var s string
			if json.Unmarshal(v, &s) == nil {
				return s
			}
		}
		return ""
	}
	if v := readStr("factoryId"); v != "" {
		sc.FactoryID = v
	}
	sc.TenantID = readStr("tenantId")
	sc.ProjectID = readStr("projectId")
	sc.ResourceID = readStr("resourceId")
	if sub, ok := m["scope"]; ok {
		var nested domain.Scope
		if json.Unmarshal(sub, &nested) == nil {
			if sc.TenantID == "" {
				sc.TenantID = nested.TenantID
			}
			if sc.ProjectID == "" {
				sc.ProjectID = nested.ProjectID
			}
			if sc.ResourceID == "" {
				sc.ResourceID = nested.ResourceID
			}
			if nested.FactoryID != "" {
				sc.FactoryID = nested.FactoryID
			}
		}
	}
	return sc
}

func filterEventPayload(raw json.RawMessage, policy fieldSet) (json.RawMessage, bool) {
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil {
		return nil, false
	}
	out := make(map[string]any, len(obj))
	for k, v := range obj {
		if _, sensitive := sensitiveKeys[strings.ToLower(k)]; sensitive {
			continue
		}
		if policy.permits(k) {
			out[k] = v
		}
	}
	b, err := json.Marshal(out)
	if err != nil {
		return nil, false
	}
	return b, true
}

// serveStrippedMe serves /api/v1/auth/me in production with the demo API key
// echo removed so demo secrets cannot leak into the console.
func (s *Service) serveStrippedMe(w http.ResponseWriter, r *http.Request, next http.Handler) {
	cw := &captureWriter{ResponseWriter: w}
	next.ServeHTTP(cw, r)
	if cw.status != http.StatusOK {
		w.WriteHeader(cw.status)
		_, _ = w.Write(cw.body.Bytes())
		return
	}
	var out map[string]any
	if json.Unmarshal(cw.body.Bytes(), &out) != nil {
		w.WriteHeader(cw.status)
		_, _ = w.Write(cw.body.Bytes())
		return
	}
	delete(out, "demoApiKeys")
	b, _ := json.Marshal(out)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(cw.status)
	_, _ = w.Write(b)
}

type captureWriter struct {
	http.ResponseWriter
	status int
	body   bytes.Buffer
}

func (c *captureWriter) WriteHeader(code int) { c.status = code }

func (c *captureWriter) Write(p []byte) (int, error) {
	if c.status == 0 {
		c.status = http.StatusOK
	}
	return c.body.Write(p)
}