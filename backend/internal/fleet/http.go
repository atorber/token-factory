package fleet

import (
	"encoding/json"
	"net/http"

	"token-factory/internal/domain"
	"token-factory/internal/v21"
)

// Register mounts the fleet management surface (05 §4): node-operation creation
// and operation list/detail/retry/cancel/reconcile. Agent-channel methods
// (heartbeat/pull/report) are exercised directly by the ClusterAdapter orchestration
// and acceptance tests, not exposed as anonymous HTTP endpoints.
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/node-operations", s.handleCreateNodeOperation)
	mux.HandleFunc("GET /api/v2/operations", s.handleListOperations)
	mux.HandleFunc("GET /api/v2/operations/{id}", s.handleGetOperation)
	mux.HandleFunc("POST /api/v2/operations/{id}/retry", s.handleRetryOperation)
	mux.HandleFunc("POST /api/v2/operations/{id}/cancel", s.handleCancelOperation)
	mux.HandleFunc("POST /api/v2/operations/{id}/reconcile", s.handleReconcileOperation)
	// read-only node-takeover surface (field-cropped; no secret/raw credential).
	mux.HandleFunc("GET /api/v2/nodes/{nodeId}/takeover", s.handleGetTakeover)
	mux.HandleFunc("GET /api/v2/agent-bindings", s.handleListAgentBindings)
}

// resolveSubject resolves the authenticated subject from the request (nil resolver
// => unauthorized, mirroring planning.Service.require).
func (s *Service) resolveSubject(r *http.Request) (string, bool) {
	if s.subject == nil {
		return "", false
	}
	return s.subject(r)
}

// authorize checks the action over the factory scope; nil authorizer => permissive
// (unit-test / integration wiring omits it intentionally).
func (s *Service) authorize(r *http.Request, action string) (string, bool) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		return "", false
	}
	if s.authz == nil {
		return subject, true
	}
	if err := s.authz.Authorize(r.Context(), subject, action, domain.Scope{FactoryID: s.factoryID}, nil); err != nil {
		return subject, false
	}
	return subject, true
}

func (s *Service) handleCreateNodeOperation(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.authorize(r, "operation.create")
	if !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无运维任务权限", nil)
		return
	}
	var body struct {
		Kind           string      `json:"kind"`
		DesiredVersion string      `json:"desiredVersion"`
		Deadline       string      `json:"deadline"`
		TargetRefs     []TargetRef `json:"targetRefs"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "请求参数格式错误", nil)
		return
	}
	if body.Kind == "" || len(body.TargetRefs) == 0 {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "kind 与 targetRefs 必填", nil)
		return
	}
	op, err := s.CreateOperation(body.Kind, body.DesiredVersion, body.Deadline, subject, body.TargetRefs)
	if err != nil {
		writeFleetErr(w, err)
		return
	}
	// Synchronous mock execution (M1/M2 adjudicated synchronous path); real external
	// ops is off by default (ADAPTER_UNAVAILABLE above).
	op, err = s.RunOperation(op.ID)
	if err != nil {
		writeFleetErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, op)
}

func (s *Service) handleListOperations(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "operation.read"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无任务查看权限", nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": s.ListOperations()})
}

func (s *Service) handleGetOperation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "operation.read"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无任务查看权限", nil)
		return
	}
	op := s.GetOperation(r.PathValue("id"))
	if op == nil {
		writeAPIErr(w, http.StatusNotFound, v21.CodeNotFound, "任务不存在", nil)
		return
	}
	writeJSON(w, http.StatusOK, op)
}

func (s *Service) handleRetryOperation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "operation.retry"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无重试权限", nil)
		return
	}
	op, err := s.RetryOperation(r.PathValue("id"))
	if err != nil {
		writeFleetErr(w, err)
		return
	}
	if op == nil {
		writeAPIErr(w, http.StatusNotFound, v21.CodeNotFound, "任务不存在", nil)
		return
	}
	writeJSON(w, http.StatusOK, op)
}

func (s *Service) handleCancelOperation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "operation.cancel"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无取消权限", nil)
		return
	}
	op, err := s.CancelOperation(r.PathValue("id"))
	if err != nil {
		writeAPIErr(w, http.StatusNotFound, v21.CodeNotFound, "任务不存在", nil)
		return
	}
	writeJSON(w, http.StatusOK, op)
}

func (s *Service) handleReconcileOperation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "operation.reconcile"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无核对权限", nil)
		return
	}
	op, err := s.ReconcileOperation(r.PathValue("id"))
	if err != nil {
		writeFleetErr(w, err)
		return
	}
	if op == nil {
		writeAPIErr(w, http.StatusNotFound, v21.CodeNotFound, "任务不存在", nil)
		return
	}
	writeJSON(w, http.StatusOK, op)
}

// writeFleetErr maps fleet/service errors to HTTP + frozen codes.
func writeFleetErr(w http.ResponseWriter, err error) {
	switch e := err.(type) {
	case *BootstrapError:
		writeAPIErr(w, httpStatusForCode(e.Code), e.Code, e.Message, nil)
	case *AgentError:
		writeAPIErr(w, httpStatusForCode(e.Code), e.Code, e.Message, nil)
	default:
		writeAPIErr(w, http.StatusServiceUnavailable, v21.CodeUnavailable, err.Error(), nil)
	}
}

func httpStatusForCode(code string) int {
	switch code {
	case v21.CodeUnauthenticated:
		return http.StatusUnauthorized
	case v21.CodeForbidden, v21.CodeScopeDenied:
		return http.StatusForbidden
	case v21.CodeNotFound:
		return http.StatusNotFound
	case v21.CodeRevisionConflict, v21.CodeIdempotencyConflict, v21.CodeCapacityConflict,
		v21.CodeDeviceInUse, v21.CodeNodeAlreadyJoined, v21.CodeSupplyVersionStale, v21.CodeSellableZero:
		return http.StatusConflict
	case v21.CodeAdapterUnavailable, v21.CodeStoreUnavailable, v21.CodeUnavailable:
		return http.StatusServiceUnavailable
	case v21.CodeInvalidArgument, v21.CodeInventoryMismatch, v21.CodeProfileIncompatible, v21.CodeNotEligible:
		return http.StatusUnprocessableEntity
	default:
		return http.StatusUnprocessableEntity
	}
}
