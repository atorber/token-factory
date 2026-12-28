package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/worker"
)

type Server struct {
	demo       bool
	st         *store.Store
	authMgr    *auth.Manager
	compute    compute.Provider
	meter      *metering.Engine
	gw         *gateway.Gateway
	worker     *worker.Engine
	broker     *sse.Broker
	webDistDir string
}

func NewServer(
	st *store.Store,
	authMgr *auth.Manager,
	comp compute.Provider,
	meter *metering.Engine,
	gw *gateway.Gateway,
	wk *worker.Engine,
	broker *sse.Broker,
	webDistDir string,
) *Server {
	return &Server{
		st:         st,
		authMgr:    authMgr,
		compute:    comp,
		meter:      meter,
		gw:         gw,
		worker:     wk,
		broker:     broker,
		webDistDir: webDistDir,
	}
}

// EnableDemo is only called for an explicitly configured dev deployment.
func (s *Server) EnableDemo() { s.demo = true }

func (s *Server) Routes() http.Handler {
	return s.RoutesWith()
}

// RoutesWith mounts additional modules before applying the common HTTP wrapper.
func (s *Server) RoutesWith(modules ...platform.RegisterRoutes) http.Handler {
	mux := http.NewServeMux()
	for _, register := range modules {
		register(mux)
	}

	// Health
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "time": domain.NowDateTimeStr(), "demo": s.demo})
	})

	// M4 accounting task status (月结/分摊/对账, M4-CONTRACTS.md §4.1). All M4
	// accounting writes execute synchronously under the single writer and return a
	// completed receipt inline, so an operation id resolves to "completed" without a
	// separate task registry (minimal integration probe; UI m4Task polls this).
	mux.HandleFunc("GET /api/v2/operations/{id}", s.requireAuth(s.handleGetOperation))

	// Auth & Session
	mux.HandleFunc("POST /api/v1/auth/login", s.handleLogin)
	mux.HandleFunc("GET /api/v1/auth/me", s.requireAuth(s.handleMe))
	mux.HandleFunc("POST /api/v1/auth/switch-demo", s.handleSwitchDemo)
	mux.HandleFunc("POST /api/v1/system/reset", s.requireOps(s.handleReset))

	// SSE real-time stream
	mux.HandleFunc("GET /api/v1/stream", s.handleSSEStream)

	// S01 Compute Resource Access
	mux.HandleFunc("GET /api/v1/compute/overview", s.requireOps(s.handleComputeOverview))
	mux.HandleFunc("POST /api/v1/compute/sync", s.requireOps(s.handleComputeSync))
	mux.HandleFunc("PUT /api/v1/compute/adapter", s.requireOps(s.handleUpdateAdapter))
	mux.HandleFunc("POST /api/v1/compute/adapter/test", s.requireOps(s.handleTestAdapter))
	mux.HandleFunc("PUT /api/v1/compute/pools/{id}", s.requireOps(s.handleUpdatePool))
	mux.HandleFunc("POST /api/v1/compute/nodes/{id}/isolate", s.requireOps(s.handleIsolateNode))
	mux.HandleFunc("POST /api/v1/compute/nodes/{id}/recover", s.requireOps(s.handleRecoverNode))

	// S02 Model Factory
	mux.HandleFunc("GET /api/v1/models", s.requireAuth(s.handleListModels))
	mux.HandleFunc("POST /api/v1/models", s.requireOps(s.handleCreateModel))
	mux.HandleFunc("GET /api/v1/tokenizers", s.requireAuth(s.handleListTokenizers))
	mux.HandleFunc("PUT /api/v1/tokenizers/{id}", s.requireOps(s.handleUpdateTokenizer))
	mux.HandleFunc("POST /api/v1/tokenizers/calc", s.requireAuth(s.handleCalcTokens))
	mux.HandleFunc("GET /api/v1/deployments", s.requireOps(s.handleListDeployments))
	mux.HandleFunc("POST /api/v1/deployments", s.requireOps(s.handleCreateDeployment))
	mux.HandleFunc("POST /api/v1/deployments/{id}/scale", s.requireOps(s.handleScaleDeployment))
	mux.HandleFunc("POST /api/v1/deployments/{id}/offline", s.requireOps(s.handleOfflineDeployment))
	mux.HandleFunc("GET /api/v1/endpoints", s.requireAuth(s.handleListEndpoints))
	mux.HandleFunc("POST /api/v1/endpoints", s.requireOps(s.handleCreateEndpoint))
	mux.HandleFunc("PUT /api/v1/endpoints/{id}/upstream", s.requireOps(s.handleUpdateEndpointUpstream))
	mux.HandleFunc("POST /api/v1/endpoints/{id}/healthcheck", s.requireOps(s.handleHealthCheckEndpoint))
	mux.HandleFunc("POST /api/v1/endpoints/{id}/reset-circuit", s.requireOps(s.handleResetCircuit))
	mux.HandleFunc("POST /api/v1/endpoints/{id}/publish", s.requireOps(s.handleTogglePublishEndpoint))
	mux.HandleFunc("POST /api/v1/endpoints/{id}/test", s.requireAuth(s.handleTestEndpoint))
	mux.HandleFunc("GET /api/v1/evals", s.requireOps(s.handleListEvals))
	mux.HandleFunc("POST /api/v1/evals", s.requireOps(s.handleCreateEval))

	// S03 Token Production Factory
	mux.HandleFunc("GET /api/v1/production/requests", s.requireOps(s.handleListRequests))
	mux.HandleFunc("POST /api/v1/production/requests/{id}/adjust", s.requireOps(s.handleAdjustUsage))
	mux.HandleFunc("POST /api/v1/production/try", s.requireAuth(s.handlePlaygroundTry))
	mux.HandleFunc("GET /api/v1/production/batches", s.requireAuth(s.handleListBatches))
	mux.HandleFunc("POST /api/v1/production/batches", s.requireAuth(s.handleCreateBatch))
	mux.HandleFunc("POST /api/v1/production/batches/{id}/cancel", s.requireAuth(s.handleCancelBatch))
	mux.HandleFunc("POST /api/v1/production/batches/{id}/retry", s.requireAuth(s.handleRetryBatch))
	mux.HandleFunc("GET /api/v1/production/batches/{id}/download", s.requireAuth(s.handleDownloadBatch))
	mux.HandleFunc("GET /api/v1/production/routes", s.requireOps(s.handleListRoutes))
	mux.HandleFunc("POST /api/v1/production/routes", s.requireOps(s.handleSaveRoute))
	mux.HandleFunc("PUT /api/v1/production/routes/{id}", s.requireOps(s.handleSaveRoute))
	mux.HandleFunc("POST /api/v1/production/routes/{id}/toggle", s.requireOps(s.handleToggleRoute))
	mux.HandleFunc("GET /api/v1/production/capacity", s.requireOps(s.handleGetCapacity))
	mux.HandleFunc("POST /api/v1/production/capacity/reserve", s.requireOps(s.handleReserveCapacity))
	mux.HandleFunc("POST /api/v1/production/capacity/stress-test", s.requireOps(s.handleStressTestCapacity))

	// S04 Catalog & Pricing
	mux.HandleFunc("GET /api/v1/catalog/products", s.requireAuth(s.handleListProducts))
	mux.HandleFunc("POST /api/v1/catalog/products", s.requireOps(s.handleSaveProduct))
	mux.HandleFunc("PUT /api/v1/catalog/products/{id}", s.requireOps(s.handleSaveProduct))
	mux.HandleFunc("POST /api/v1/catalog/products/{id}/status", s.requireOps(s.handleProductStatus))
	mux.HandleFunc("GET /api/v1/catalog/pricing", s.requireOps(s.handleGetPricing))
	mux.HandleFunc("POST /api/v1/catalog/pricing/adjust", s.requireOps(s.handleAdjustPrice))
	mux.HandleFunc("POST /api/v1/catalog/pricing/versions/{id}/approve", s.requireOps(s.handleApprovePriceVersion))
	mux.HandleFunc("GET /api/v1/catalog/packages", s.requireAuth(s.handleListPackages))
	mux.HandleFunc("POST /api/v1/catalog/packages", s.requireOps(s.handleSavePackage))
	mux.HandleFunc("PUT /api/v1/catalog/packages/{id}", s.requireOps(s.handleSavePackage))
	mux.HandleFunc("POST /api/v1/catalog/packages/{id}/status", s.requireOps(s.handlePackageStatus))

	// S05/S06 Enterprise Service & Trading/Billing
	mux.HandleFunc("GET /api/v1/enterprise/market", s.requireAuth(s.handleEnterpriseMarket))
	mux.HandleFunc("GET /api/v1/enterprise/orders", s.requireAuth(s.handleListOrders))
	mux.HandleFunc("POST /api/v1/enterprise/orders", s.requireAuth(s.handleCreateOrder))
	mux.HandleFunc("POST /api/v1/enterprise/orders/{id}/pay", s.requireAuth(s.handlePayOrder))
	mux.HandleFunc("POST /api/v1/enterprise/orders/{id}/cancel", s.requireAuth(s.handleCancelOrder))
	mux.HandleFunc("POST /api/v1/enterprise/orders/{id}/renew", s.requireAuth(s.handleRenewOrder))
	mux.HandleFunc("GET /api/v1/enterprise/keys", s.requireAuth(s.handleListAPIKeys))
	mux.HandleFunc("POST /api/v1/enterprise/keys", s.requireAuth(s.handleCreateAPIKey))
	mux.HandleFunc("POST /api/v1/enterprise/keys/{id}/toggle", s.requireAuth(s.handleToggleAPIKey))
	mux.HandleFunc("POST /api/v1/enterprise/keys/{id}/reset", s.requireAuth(s.handleResetAPIKey))
	mux.HandleFunc("DELETE /api/v1/enterprise/keys/{id}", s.requireAuth(s.handleDeleteAPIKey))
	mux.HandleFunc("GET /api/v1/enterprise/usage", s.requireAuth(s.handleEnterpriseUsage))
	mux.HandleFunc("GET /api/v1/enterprise/billing", s.requireAuth(s.handleEnterpriseBilling))
	mux.HandleFunc("POST /api/v1/enterprise/bills/{id}/pay", s.requireAuth(s.handlePayBill))
	mux.HandleFunc("POST /api/v1/enterprise/recharge", s.requireAuth(s.handleRecharge))
	mux.HandleFunc("POST /api/v1/enterprise/invoices", s.requireAuth(s.handleApplyInvoice))

	// S07/S08 Platform Ops, Alerts, Audit
	mux.HandleFunc("GET /api/v1/ops/overview", s.requireOps(s.handleOpsOverview))
	mux.HandleFunc("GET /api/v1/ops/tenants", s.requireOps(s.handleListTenants))
	mux.HandleFunc("POST /api/v1/ops/tenants", s.requireOps(s.handleCreateTenant))
	mux.HandleFunc("POST /api/v1/ops/tenants/{id}/approve", s.requireOps(s.handleApproveTenant))
	mux.HandleFunc("POST /api/v1/ops/tenants/{id}/reject", s.requireOps(s.handleRejectTenant))
	mux.HandleFunc("POST /api/v1/ops/tenants/{id}/grant-quota", s.requireOps(s.handleGrantQuota))
	mux.HandleFunc("GET /api/v1/ops/alerts", s.requireOps(s.handleListAlerts))
	mux.HandleFunc("POST /api/v1/ops/alerts/{id}/ack", s.requireOps(s.handleAckAlert))
	mux.HandleFunc("POST /api/v1/ops/alerts/ack-all", s.requireOps(s.handleAckAllAlerts))
	mux.HandleFunc("GET /api/v1/ops/audit", s.requireOps(s.handleListAudit))

	// OpenAI-Compatible Data Plane Gateway (/v1/*)
	mux.HandleFunc("GET /v1/models", s.gw.HandleModels)
	mux.HandleFunc("POST /v1/chat/completions", s.gw.HandleChatCompletions)
	mux.HandleFunc("POST /v1/completions", s.gw.HandleCompletions)
	mux.HandleFunc("POST /v1/embeddings", s.gw.HandleEmbeddings)
	// M5-A: legacy /v1/batches submit/query ride the unified admission/idempotency/
	// same-tenant isolation path (gateway.HandleLegacyBatch*); row-level usage/charge
	// remains on the M3 /api/v2/batches data-plane batch path.
	mux.HandleFunc("POST /v1/batches", s.gw.HandleLegacyBatchCreateV1)
	mux.HandleFunc("GET /v1/batches/{id}", s.gw.HandleLegacyBatchGetV1)
	mux.HandleFunc("GET /v1/usage", s.gw.HandleUsage)

	// Static SPA fallback if web/dist exists
	if s.webDistDir != "" {
		if info, err := os.Stat(s.webDistDir); err == nil && info.IsDir() {
			mux.Handle("/", s.spaHandler(s.webDistDir))
		}
	}

	return withCORS(mux)
}

func (s *Server) spaHandler(dir string) http.Handler {
	fs := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/v1/") {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		target := filepath.Join(dir, filepath.Clean(r.URL.Path))
		if info, err := os.Stat(target); err == nil && !info.IsDir() {
			fs.ServeHTTP(w, r)
			return
		}
		http.ServeFile(w, r, filepath.Join(dir, "index.html"))
	})
}

// ============ Auth & Middleware ============

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数格式错误")
		return
	}
	var user *domain.User
	s.st.Read(func(st *store.State) {
		for i := range st.Users {
			if st.Users[i].Username == body.Username && auth.VerifyPassword(body.Password, st.Users[i].PasswordHash) {
				u := st.Users[i]
				user = &u
				break
			}
		}
	})
	if user == nil {
		writeError(w, http.StatusUnauthorized, "用户名或密码错误")
		return
	}
	token, claims, err := s.authMgr.Sign(user, 24*time.Hour)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "签发凭证失败")
		return
	}
	if err := s.recordAudit(user.DisplayName, user.TenantID, "用户操作", "登录平台", user.Username, r.RemoteAddr, "成功", nil, nil); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"token": token,
		"user":  claims,
	})
}

func (s *Server) handleSwitchDemo(w http.ResponseWriter, r *http.Request) {
	if !s.demo {
		writeError(w, 403, "演示功能已关闭")
		return
	}
	var body struct {
		Username string `json:"username"` // admin, guosen, cmb
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if body.Username == "" {
		body.Username = "admin"
	}
	var user *domain.User
	s.st.Read(func(st *store.State) {
		for i := range st.Users {
			if st.Users[i].Username == body.Username {
				u := st.Users[i]
				user = &u
				break
			}
		}
	})
	if user == nil {
		writeError(w, http.StatusNotFound, "演示账号不存在")
		return
	}
	token, claims, err := s.authMgr.Sign(user, 24*time.Hour)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "签发凭证失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"token": token,
		"user":  claims,
	})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromContext(r.Context())
	if !s.demo {
		writeJSON(w, 200, map[string]any{"user": claims})
		return
	}
	var accounts []map[string]any
	s.st.Read(func(st *store.State) {
		for _, u := range st.Users {
			accounts = append(accounts, map[string]any{
				"username":    u.Username,
				"displayName": u.DisplayName,
				"role":        u.Role,
				"tenantId":    u.TenantID,
				"tenantName":  u.TenantName,
			})
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"user":         claims,
		"demoAccounts": accounts,
		"demoApiKeys": map[string]string{
			"guosen": store.DemoGuosenAPIKey,
			"cmb":    store.DemoCMBAPIKey,
			"embed":  store.DemoEmbedAPIKey,
		},
	})
}

// handleGetOperation resolves an M4 accounting task id to its status. The M4
// write path (bills close / cost import/allocate / reconciliation) commits
// synchronously under the single writer and returns a completed receipt inline,
// so the task is always already complete by the time a caller polls it.
func (s *Server) handleGetOperation(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if id == "" {
		writeError(w, http.StatusNotFound, "任务不存在")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "status": "completed"})
}

func (s *Server) handleReset(w http.ResponseWriter, r *http.Request) {
	if !s.demo {
		writeError(w, 403, "演示功能已关闭")
		return
	}
	if err := s.st.Reset(); err != nil {
		writeFailure(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "数据已重置为初始基线"})
}

func (s *Server) handleSSEStream(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	ch, unsub := s.broker.Subscribe()
	defer unsub()

	_, _ = fmt.Fprintf(w, "event: connected\ndata: {\"time\":\"%s\"}\n\n", domain.NowTimeStr())
	flusher.Flush()

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case msg, open := <-ch:
			if !open {
				return
			}
			_, _ = fmt.Fprintf(w, "data: %s\n\n", msg)
			flusher.Flush()
		case <-heartbeat.C:
			_, _ = fmt.Fprintf(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := extractToken(r)
		if token == "" {
			writeError(w, http.StatusUnauthorized, "请先登录")
			return
		}
		claims, err := s.authMgr.Verify(token)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "登录已过期或凭证无效")
			return
		}
		next(w, r.WithContext(auth.WithClaims(r.Context(), claims)))
	}
}

func (s *Server) requireOps(next http.HandlerFunc) http.HandlerFunc {
	return s.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		c := auth.ClaimsFromContext(r.Context())
		if c == nil || !c.Role.IsOps() {
			writeError(w, http.StatusForbidden, "需要平台运营权限")
			return
		}
		next(w, r)
	})
}

func (s *Server) resolveTenantScope(r *http.Request) string {
	c := auth.ClaimsFromContext(r.Context())
	if c == nil {
		return "t-gx"
	}
	if c.Role.IsOps() {
		if q := r.URL.Query().Get("tenantId"); q != "" {
			return q
		}
		return "t-gx"
	}
	return c.TenantID
}

func (s *Server) recordAudit(user, tenantID, category, action, target, ip, result string, before, after any) error {
	return s.st.Mutate(func(st *store.State) error {
		appendAudit(st, user, tenantID, category, action, target, ip, result, before, after)
		return nil
	})
}

func appendAudit(st *store.State, user, tenantID, category, action, target, ip, result string, before, after any) {
	st.AuditLogs = append([]domain.AuditLog{{
		ID:        auth.RandomID("aud"),
		Time:      domain.NowTimeStr(),
		CreatedAt: domain.NowDateTimeStr(),
		User:      user,
		TenantID:  tenantID,
		Category:  category,
		Action:    action,
		Target:    target,
		IP:        ip,
		Result:    result,
		TraceID:   auth.RandomID("trace"),
		Before:    before,
		After:     after,
	}}, st.AuditLogs...)
	if len(st.AuditLogs) > 500 {
		st.AuditLogs = st.AuditLogs[:500]
	}
}

func writeFailure(w http.ResponseWriter, status int, err error) {
	if errors.Is(err, platform.ErrIdempotencyConflict) {
		writeError(w, 409, "IDEMPOTENCY_CONFLICT")
		return
	}
	if errors.Is(err, store.ErrUnavailable) || status == 503 {
		writeError(w, 503, "存储暂不可用")
		return
	}
	writeError(w, status, err.Error())
}

func extractToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(h), "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	if q := r.URL.Query().Get("token"); q != "" {
		return q
	}
	return ""
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-API-Key, Idempotency-Key, If-Match")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}

// Build the audit from the final business result, before publishing either.
func (s *Server) mutateAudited(change func(*store.State) error, audit func(*store.State)) error {
	return s.st.Mutate(func(st *store.State) error {
		if err := change(st); err != nil {
			return err
		}
		audit(st)
		return nil
	})
}
func ownsTenant(r *http.Request, tenant string) bool {
	c := auth.ClaimsFromContext(r.Context())
	return c != nil && tenant != "" && (c.Role.IsOps() || tenant == c.TenantID)
}
