package inventory

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

// SubjectResolver resolves the authenticated principal from a request (wired to
// the shared JWT manager in integration, or a test resolver in unit tests).
type SubjectResolver func(*http.Request) (string, bool)

// WithSubjectResolver injects the subject resolver used by the HTTP handlers.
func WithSubjectResolver(fn SubjectResolver) Option { return func(s *Service) { s.subject = fn } }

// Register mounts the /api/v2 phase-B surface. It implements
// platform.RegisterRoutes so the integration can pass it to Server.RoutesWith.
func (s *Service) Register(mux *http.ServeMux) {
	// Centers & factories.
	mux.HandleFunc("GET /api/v2/compute-centers", s.handleListCenters)
	mux.HandleFunc("POST /api/v2/compute-centers", s.handleRegisterCenter)
	mux.HandleFunc("GET /api/v2/compute-centers/{id}", s.handleGetCenter)
	mux.HandleFunc("POST /api/v2/compute-centers/{id}/validate", s.handleValidateCenter)
	mux.HandleFunc("GET /api/v2/compute-centers/{id}/factories", s.handleListCenterFactories)
	mux.HandleFunc("POST /api/v2/compute-centers/{id}/bind-factory", s.handleBindFactory)
	mux.HandleFunc("POST /api/v2/compute-centers/{id}/archive", s.handleArchiveCenter)
	mux.HandleFunc("POST /api/v2/compute-factories", s.handleCreateFactory)

	// Deliveries, nodes, devices, leases.
	mux.HandleFunc("POST /api/v2/deliveries", s.handleRegisterDelivery)
	mux.HandleFunc("POST /api/v2/deliveries/{id}/accept-nodes", s.handleAcceptNodes)
	mux.HandleFunc("GET /api/v2/nodes", s.handleListNodes)
	mux.HandleFunc("GET /api/v2/nodes/{id}", s.handleGetNode)
	mux.HandleFunc("GET /api/v2/nodes/{id}/devices", s.handleListDevices)
	mux.HandleFunc("POST /api/v2/node-leases/return", s.handleReturnNodes)
	mux.HandleFunc("POST /api/v2/node-leases/renew", s.handleRenewLease)
	mux.HandleFunc("GET /api/v2/node-leases", s.handleListLeases)
	mux.HandleFunc("GET /api/v2/inventory", s.handleInventory)
	mux.HandleFunc("POST /api/v2/substitutes", s.handleSubstitute)

	// Build wizard drafts (first two steps).
	mux.HandleFunc("POST /api/v2/build-drafts", s.handleCreateDraft)
	mux.HandleFunc("GET /api/v2/build-drafts/{id}", s.handleGetDraft)
	mux.HandleFunc("PATCH /api/v2/build-drafts/{id}", s.handleUpdateDraft)
}

// --- HTTP plumbing ---

func (s *Service) resolveSubject(r *http.Request) (string, bool) {
	if s.subject == nil {
		return "", false
	}
	return s.subject(r)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, err error) {
	var ae *APIError
	if errors.As(err, &ae) {
		writeJSON(w, ae.Status, map[string]any{
			"code": ae.Code, "message": ae.Message, "traceId": ae.TraceID,
			"retryable": ae.Retryable, "details": ae.Details,
		})
		return
	}
	switch {
	case errors.Is(err, ErrForbidden):
		writeJSON(w, http.StatusForbidden, map[string]any{"code": CodeForbidden, "message": "越权访问", "retryable": false})
	case errors.Is(err, ErrIdempotencyConflict):
		writeJSON(w, http.StatusConflict, map[string]any{"code": CodeIdempotencyConflict, "message": "幂等键参数不一致", "retryable": false})
	case errors.Is(err, ErrUnavailable):
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"code": CodeUnavailable, "message": "存储暂不可用", "retryable": true})
	case errors.Is(err, ErrWriteFault):
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"code": CodeUnavailable, "message": "写入失败，请按原幂等键重试", "retryable": true})
	default:
		writeJSON(w, http.StatusInternalServerError, map[string]any{"code": CodeUnavailable, "message": err.Error(), "retryable": false})
	}
}

func writeResult(w http.ResponseWriter, res Result) {
	if res.Status == 0 {
		res.Status = http.StatusOK
	}
	if res.Body == nil {
		res.Body = json.RawMessage(`{"ok":true}`)
	}
	var anyBody any
	if err := json.Unmarshal(res.Body, &anyBody); err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(res.Status)
		_, _ = w.Write(res.Body)
		return
	}
	writeJSON(w, res.Status, anyBody)
}

// opFor builds the idempotency Operation from a request: key from the
// Idempotency-Key header, digest over method+path+If-Match+query+decoded body.
func opFor(r *http.Request, subject string, body []byte) Operation {
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key == "" {
		return Operation{}
	}
	canonical := struct {
		Method  string          `json:"method"`
		Path    string          `json:"path"`
		IfMatch string          `json:"ifMatch,omitempty"`
		Query   string          `json:"query,omitempty"`
		Body    json.RawMessage `json:"body"`
	}{
		Method: r.Method, Path: r.URL.Path, IfMatch: r.Header.Get("If-Match"),
		Query: r.URL.RawQuery, Body: json.RawMessage(body),
	}
	raw, _ := json.Marshal(canonical)
	scope := subject + "|" + r.Method + "|" + r.URL.Path
	return Operation{Scope: scope, Key: key, PayloadDigest: HashDigest(raw)}
}

func readBody(r *http.Request) ([]byte, error) {
	if r.Body == nil {
		return []byte("{}"), nil
	}
	b, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if len(b) == 0 {
		return []byte("{}"), nil
	}
	return b, nil
}

func decodeBody(raw []byte, dst any) error {
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

// --- handlers ---

func (s *Service) handleListCenters(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	items, err := s.ListCenters(r.Context(), subject)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

func (s *Service) handleRegisterCenter(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in CenterInput
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.RegisterCenter(r.Context(), opFor(r, subject, raw), subject, in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (s *Service) handleGetCenter(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	out, err := s.GetCenter(r.Context(), subject, r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleValidateCenter(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in struct {
		Verified bool   `json:"verified"`
		Reason   string `json:"reason"`
	}
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.ValidateCenter(r.Context(), opFor(r, subject, raw), subject, r.PathValue("id"), in.Verified, in.Reason)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleListCenterFactories(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	items, err := s.ListFactories(r.Context(), subject, r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

func (s *Service) handleBindFactory(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in struct {
		FactoryID string `json:"factoryId"`
		Reason    string `json:"reason"`
	}
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.BindFactory(r.Context(), opFor(r, subject, raw), subject, r.PathValue("id"), in.FactoryID, in.Reason)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleArchiveCenter(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in struct {
		Reason string `json:"reason"`
	}
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.ArchiveCenter(r.Context(), opFor(r, subject, raw), subject, r.PathValue("id"), in.Reason)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleCreateFactory(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in FactoryInput
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.CreateFactory(r.Context(), opFor(r, subject, raw), subject, in)
	if err != nil {
		writeError(w, err)
		return
	}
	// Service returns the factory; include the pool projection when present.
	var pool *Pool
	s.store.Read(func(st *State) { pool = findPool(st, out.ID) })
	writeJSON(w, http.StatusCreated, map[string]any{"factory": out, "pool": pool})
}

func (s *Service) handleRegisterDelivery(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in NodeDeliveryInput
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.RegisterNodeDelivery(r.Context(), opFor(r, subject, raw), subject, in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (s *Service) handleAcceptNodes(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in AcceptNodesInput
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.AcceptNodes(r.Context(), opFor(r, subject, raw), subject, r.PathValue("id"), in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleListNodes(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	factoryID := r.URL.Query().Get("factoryId")
	items, err := s.ListNodes(r.Context(), subject, factoryID)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

func (s *Service) handleGetNode(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	out, err := s.NodeDetail(r.Context(), subject, r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleListDevices(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	items, err := s.ListDevices(r.Context(), subject, r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

func (s *Service) handleReturnNodes(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in ReleaseNodesInput
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.ReturnNode(r.Context(), opFor(r, subject, raw), subject, in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleRenewLease(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in RenewLeaseInput
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.RenewLease(r.Context(), opFor(r, subject, raw), subject, in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (s *Service) handleListLeases(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	factoryID := r.URL.Query().Get("factoryId")
	items, err := s.ListLeases(r.Context(), subject, factoryID)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

func (s *Service) handleInventory(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	factoryID := r.URL.Query().Get("factoryId")
	var at time.Time
	if q := r.URL.Query().Get("at"); q != "" {
		if t, err := time.Parse(time.RFC3339, q); err == nil {
			at = t
		}
	}
	out, err := s.Inventory(r.Context(), subject, factoryID, at)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleSubstitute(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	var in SubstituteInput
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.HandleSubstitute(r.Context(), opFor(r, subject, raw), subject, in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleCreateDraft(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	if err := ValidateDraftPayload(raw); err != nil {
		writeError(w, err)
		return
	}
	var in DraftInput
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.CreateDraft(r.Context(), opFor(r, subject, raw), subject, in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (s *Service) handleGetDraft(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	factoryID := r.URL.Query().Get("factoryId")
	out, err := s.GetDraft(r.Context(), subject, factoryID, r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleUpdateDraft(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.resolveSubject(r)
	if !ok {
		writeError(w, apiErr(http.StatusUnauthorized, CodeUnauthenticated, "未登录", nil))
		return
	}
	factoryID := r.URL.Query().Get("factoryId")
	raw, err := readBody(r)
	if err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体读取失败"))
		return
	}
	if err := ValidateDraftPayload(raw); err != nil {
		writeError(w, err)
		return
	}
	var in DraftInput
	if err := decodeBody(raw, &in); err != nil {
		writeError(w, errInvalid(CodeInvalidArgument, "请求体格式错误"))
		return
	}
	out, err := s.UpdateDraft(r.Context(), opFor(r, subject, raw), subject, factoryID, r.PathValue("id"), in)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
