package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
)

// RegisterDiscountSubmit mounts the T18 M0 permission entry for discount
// submission. M0 only enforces the discount.submit authorization and records an
// audit trail; it never creates an approval task or executes a discount
// (execution is deferred to M3).
//
// Integration mounts it alongside the identity routes:
//
//	srv.AttachIdentity(svc)
//	h := svc.Wrap(srv.RoutesWith(svc.Register, srv.RegisterDiscountSubmit(svc)))
func (s *Server) RegisterDiscountSubmit(svc *identity.Service) platform.RegisterRoutes {
	return func(mux *http.ServeMux) {
		mux.HandleFunc("POST /api/v1/pricing/discounts", func(w http.ResponseWriter, r *http.Request) {
			s.handleDiscountSubmit(svc, w, r)
		})
	}
}

func (s *Server) handleDiscountSubmit(svc *identity.Service, w http.ResponseWriter, r *http.Request) {
	traceID := strings.TrimSpace(r.Header.Get("X-Trace-Id"))
	if traceID == "" {
		traceID = auth.RandomID("trace")
	}
	token := extractToken(r)
	if token == "" {
		writeIdentityError(w, http.StatusUnauthorized, identity.CodeUnauthenticated, "未登录", traceID)
		return
	}
	claims, err := s.authMgr.Verify(token)
	if err != nil || claims == nil {
		writeIdentityError(w, http.StatusUnauthorized, identity.CodeUnauthenticated, "登录已过期或凭证无效", traceID)
		return
	}
	var body struct {
		FactoryID  string `json:"factoryId"`
		TenantID   string `json:"tenantId"`
		ProjectID  string `json:"projectId"`
		ResourceID string `json:"resourceId"`
		Reason     string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeIdentityError(w, http.StatusUnprocessableEntity, identity.CodeInvalidArgument, "请求体非法", traceID)
		return
	}
	if strings.TrimSpace(body.Reason) == "" {
		writeIdentityError(w, http.StatusUnprocessableEntity, identity.CodeInvalidArgument, "reason 必填", traceID)
		return
	}
	if body.FactoryID != "" && body.FactoryID != domain.DefaultFactoryID {
		writeIdentityError(w, http.StatusUnprocessableEntity, identity.CodeInvalidArgument, "scope.factoryId 必须为默认工厂", traceID)
		return
	}
	scope := domain.Scope{
		FactoryID:  domain.DefaultFactoryID,
		TenantID:   body.TenantID,
		ProjectID:  body.ProjectID,
		ResourceID: body.ResourceID,
	}
	targetID := body.ProjectID
	if targetID == "" {
		targetID = body.TenantID
	}
	if targetID == "" {
		targetID = "discount-submit"
	}

	if authErr := svc.Authorize(r.Context(), claims.UserID, "discount.submit", scope, nil); authErr != nil {
		// Denied attempts are audited; no approval task is created.
		_ = svc.RecordAudit(r.Context(), claims.UserID, "discount.submit", targetID, body.Reason, traceID, nil,
			map[string]any{"decision": "denied", "approvalTask": false, "scope": scope})
		writeIdentityError(w, http.StatusForbidden, identity.CodeForbidden, "无权提交折扣", traceID)
		return
	}
	// Authorized: record the authorization decision only. Actual discount
	// execution and timing are deferred to M3.
	_ = svc.RecordAudit(r.Context(), claims.UserID, "discount.submit", targetID, body.Reason, traceID, nil,
		map[string]any{"decision": "authorized", "approvalTask": false, "execution": "deferred-m3", "scope": scope})
	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "authorized",
		"approvalTask": false,
		"execution":    "deferred-m3",
		"traceId":      traceID,
	})
}

func writeIdentityError(w http.ResponseWriter, status int, code, message, traceID string) {
	writeJSON(w, status, platform.APIError{
		Code:      code,
		Message:   message,
		TraceID:   traceID,
		Retryable: false,
		Details:   map[string]any{},
	})
}