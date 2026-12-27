package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"token-factory/internal/domain"
)

// serveStream applies the same authorization policy to the legacy SSE surface:
// the connection is authorized for the stream action, every event frame is
// re-filtered against the subject's current tenant scope, and a revocation is
// detected on the next frame to drop the affected subscription immediately.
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
	dropped     bool
}

func (w *sseFilterWriter) Flush() {
	w.httpFlusher.Flush()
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
		if w.sseLineAllowed(line) {
			out.WriteString(line)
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

// sseLineAllowed decides whether a single SSE line may reach the subscriber and
// cancels the connection the moment the subject loses stream access.
func (w *sseFilterWriter) sseLineAllowed(line string) bool {
	// Control / event lines and heartbeats carry no business payload.
	if line == "" || strings.HasPrefix(line, ":") || strings.HasPrefix(line, "event:") {
		return true
	}
	if !strings.HasPrefix(line, "data:") {
		return true
	}
	payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
	if payload == "" || payload == "[DONE]" {
		return true
	}

	wildcard, tenants := w.s.streamTenants(w.subject)
	if !wildcard && len(tenants) == 0 {
		// Grant revoked or membership disabled: drop the subscription.
		w.cancel()
		return false
	}

	var ev map[string]json.RawMessage
	if json.Unmarshal([]byte(payload), &ev) != nil {
		return false
	}
	// Control payloads (e.g. the "connected" greeting) have no payload envelope.
	rawPayload, hasPayload := ev["payload"]
	if !hasPayload {
		return true
	}
	tenant := tenantOfEvent(rawPayload)
	if tenant == "" {
		// Events without a tenant are platform-scoped: only factory-wide
		// subscribers (wildcard stream grant) may see them.
		return wildcard
	}
	if wildcard {
		return true
	}
	return tenants[tenant]
}

// tenantOfEvent extracts the tenant of a broker event payload. Data-plane
// request/batch events carry tenantId; identity events carry scope.tenantId.
func tenantOfEvent(raw json.RawMessage) string {
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return ""
	}
	if v, ok := m["tenantId"]; ok {
		var s string
		if json.Unmarshal(v, &s) == nil {
			return s
		}
	}
	if sc, ok := m["scope"]; ok {
		var o domain.Scope
		if json.Unmarshal(sc, &o) == nil {
			return o.TenantID
		}
	}
	return ""
}

// streamTenants returns the tenant visibility of the subject's current stream
// grants. wildcard=true means the subject holds a factory-wide stream grant.
func (s *Service) streamTenants(subject string) (wildcard bool, tenants map[string]bool) {
	tenants = make(map[string]bool)
	s.db.ReadIdentity(func(st domain.IdentityState) {
		enabled := make(map[string]bool)
		for _, m := range st.Members {
			if m.Subject == subject && m.Enabled {
				enabled[m.Department] = true
			}
		}
		for _, g := range st.Grants {
			if g.Revoked || g.Subject != subject || g.Action != "stream" || g.Effect == "deny" || !enabled[g.Department] {
				continue
			}
			if g.Scope.FactoryID != "" && g.Scope.FactoryID != domain.DefaultFactoryID {
				continue
			}
			if g.Scope.TenantID == "" {
				wildcard = true
			} else {
				tenants[g.Scope.TenantID] = true
			}
		}
	})
	return wildcard, tenants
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