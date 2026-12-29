package fleet

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"token-factory/internal/domain"
	"token-factory/internal/v21"
)

// Register mounts the fleet management surface (05 §4): node-operation creation
// and operation list/detail/run/retry/cancel/reconcile/events. Agent-channel
// methods (heartbeat/pull/report) are exercised directly by the ClusterAdapter
// orchestration and acceptance tests, not exposed as anonymous HTTP endpoints.
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/node-operations", s.handleCreateNodeOperation)
	mux.HandleFunc("GET /api/v2/operations", s.handleListOperations)
	mux.HandleFunc("GET /api/v2/operations/{id}", s.handleGetOperation)
	mux.HandleFunc("GET /api/v2/operations/{id}/events", s.handleListOperationEvents)
	mux.HandleFunc("POST /api/v2/operations/{id}/run", s.handleRunOperation)
	mux.HandleFunc("POST /api/v2/operations/{id}/retry", s.handleRetryOperation)
	mux.HandleFunc("POST /api/v2/operations/{id}/children/{childId}/retry", s.handleRetryChildOperation)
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

func requestDigest(method, path string, raw []byte) string {
	h := sha256.New()
	h.Write([]byte(method))
	h.Write([]byte("|"))
	h.Write([]byte(path))
	h.Write([]byte("|"))
	h.Write(raw)
	return hex.EncodeToString(h.Sum(nil))
}

func (s *Service) lookupIdemp(scope, key, digest string) (status int, body json.RawMessage, found bool, conflict bool) {
	if key == "" {
		return 0, nil, false, false
	}
	k := scope + "|" + key
	s.store.View(func(st *state) {
		rec, ok := st.Idempotency[k]
		if !ok {
			return
		}
		found = true
		if rec.Digest != digest {
			conflict = true
			return
		}
		status = rec.Status
		body = append(json.RawMessage(nil), rec.Body...)
	})
	return
}

func (s *Service) saveIdemp(scope, key, digest string, status int, body []byte) {
	if key == "" {
		return
	}
	k := scope + "|" + key
	_ = s.store.Update(func(st *state) error {
		st.Idempotency[k] = IdempRecord{
			Scope:     scope,
			Digest:    digest,
			Status:    status,
			Body:      append(json.RawMessage(nil), body...),
			CreatedAt: s.now(),
		}
		return nil
	})
}

func (s *Service) handleCreateNodeOperation(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "operation.create")
	if !ok {
		return
	}
	rawBody, err := io.ReadAll(r.Body)
	if err != nil {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "读取请求体失败", nil)
		return
	}
	var body struct {
		Kind           string      `json:"kind"`
		DesiredVersion string      `json:"desiredVersion"`
		Deadline       string      `json:"deadline"`
		TargetRefs     []TargetRef `json:"targetRefs"`
		Steps          []string    `json:"steps"`
		Reason         string      `json:"reason"`
		Async          bool        `json:"async"`
	}
	if err := json.Unmarshal(rawBody, &body); err != nil {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "请求参数格式错误", nil)
		return
	}
	if body.Kind == "" || len(body.TargetRefs) == 0 {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "kind 与 targetRefs 必填", nil)
		return
	}
	async := body.Async || strings.Contains(strings.ToLower(r.Header.Get("Prefer")), "respond-async")
	idempKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	idempScope := s.factoryID + "|" + subject + "|POST|/api/v2/node-operations"
	digest := requestDigest(r.Method, r.URL.Path, rawBody)
	if status, cached, found, conflict := s.lookupIdemp(idempScope, idempKey, digest); found {
		if conflict {
			writeAPIErr(w, http.StatusConflict, v21.CodeIdempotencyConflict, "Idempotency-Key 冲突：同键异参", nil)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write(cached)
		return
	}

	op, err := s.CreateOperationWithOptions(CreateOpReq{
		Kind:           body.Kind,
		DesiredVersion: body.DesiredVersion,
		Deadline:       body.Deadline,
		ActorID:        subject,
		Targets:        body.TargetRefs,
		Steps:          body.Steps,
		Reason:         body.Reason,
		Async:          async,
	})
	if err != nil {
		writeFleetErr(w, err)
		return
	}
	if async {
		// True async acceptance (A-CONTRACTS §2.5): 202 + queued taskId; execution
		// happens via POST /api/v2/operations/{id}/run (or executor).
		encoded, _ := json.Marshal(op)
		s.saveIdemp(idempScope, idempKey, digest, http.StatusAccepted, encoded)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write(encoded)
		return
	}
	// Synchronous mock execution (M1/M2 adjudicated synchronous path); returns
	// the TRUE persisted status (succeeded/failed/partial/reconcile), never
	// hardcoded completed.
	op, err = s.RunOperation(op.ID)
	if err != nil {
		writeFleetErr(w, err)
		return
	}
	encoded, _ := json.Marshal(op)
	s.saveIdemp(idempScope, idempKey, digest, http.StatusOK, encoded)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(encoded)
}

func (s *Service) handleListOperations(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "operation.read"); !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": s.ListOperations()})
}

func (s *Service) handleGetOperation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "operation.read"); !ok {
		return
	}
	op := s.GetOperation(r.PathValue("id"))
	if op == nil {
		writeAPIErr(w, http.StatusNotFound, v21.CodeNotFound, "任务不存在", nil)
		return
	}
	writeJSON(w, http.StatusOK, op)
}

func (s *Service) handleListOperationEvents(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "operation.read"); !ok {
		return
	}
	id := r.PathValue("id")
	if s.GetOperation(id) == nil {
		writeAPIErr(w, http.StatusNotFound, v21.CodeNotFound, "任务不存在", nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": s.ListOperationEvents(id)})
}

func (s *Service) handleRunOperation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "operation.create"); !ok {
		return
	}
	op, err := s.RunOperation(r.PathValue("id"))
	if err != nil {
		writeFleetErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, op)
}

func (s *Service) handleRetryOperation(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "operation.retry")
	if !ok {
		return
	}
	var body struct {
		ChildIDs []string `json:"childIds"`
		Targets  []string `json:"targets"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&body)
	}
	op, err := s.RetryOperationFiltered(r.PathValue("id"), subject, body.ChildIDs, body.Targets)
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

func (s *Service) handleRetryChildOperation(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "operation.retry")
	if !ok {
		return
	}
	op, err := s.RetryOperationFiltered(r.PathValue("id"), subject, []string{r.PathValue("childId")}, nil)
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
	subject, ok := s.require(w, r, "operation.cancel")
	if !ok {
		return
	}
	var body struct {
		ChildIDs []string `json:"childIds"`
		Targets  []string `json:"targets"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&body)
	}
	op, err := s.CancelOperationFiltered(r.PathValue("id"), subject, body.ChildIDs, body.Targets)
	if err != nil {
		writeFleetErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, op)
}

func (s *Service) handleReconcileOperation(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "operation.reconcile"); !ok {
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
