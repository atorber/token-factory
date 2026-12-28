package routing

// D-track ServiceBinding HTTP surface (A-CONTRACTS §2.2 / §3.5). One service may
// bind several cluster endpoints; one endpoint may serve several products but its
// capacity counts once (C3 / DIFF-4). The gateway only routes to published,
// positive-weight endpoints (权重 0 不接新请求). New actions adopt POST; single
// object transitions carry If-Match; every write carries Idempotency-Key.
//
// This file registers NET-NEW paths under /api/v2/service-bindings/…, a different
// namespace from the frozen M1 /api/v2/capacity/* and M3 /api/v2/policies surfaces
// — it must not shadow them (A-CONTRACTS §3.5 route freeze).

import (
	"net/http"
	"sort"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/platform"
	"token-factory/internal/v21"
)

// D-track permission actions (documented in backend/acceptance/d/WIRING.md).
const (
	ActionBindingRead   = "binding.read"
	ActionBindingManage = "binding.manage"
)

// V2.1-specific error code used by the D-track surface (A-CONTRACTS §2.4).
const codeScopeDenied = "SCOPE_DENIED"

// RegisterServiceBindings mounts the D-track /api/v2/service-bindings surface.
// It implements platform.RegisterRoutes so integration passes it to
// Server.RoutesWith (see backend/acceptance/d/WIRING.md for the exact order).
func (s *Service) RegisterServiceBindings(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/service-bindings", s.handleCreateServiceBinding)
	mux.HandleFunc("GET /api/v2/service-bindings", s.handleListServiceBindings)
	mux.HandleFunc("GET /api/v2/service-bindings/{id}", s.handleGetServiceBinding)
	mux.HandleFunc("POST /api/v2/service-bindings/{id}/probe", s.handleProbeBinding)
	mux.HandleFunc("POST /api/v2/service-bindings/{id}/publish", s.handlePublishBinding)
	mux.HandleFunc("POST /api/v2/service-bindings/{id}/drain", s.handleDrainBinding)
	mux.HandleFunc("POST /api/v2/service-bindings/{id}/rollback", s.handleRollbackBinding)
}

type createBindingReq struct {
	ServiceID      string `json:"serviceId"`
	LineRevisionID string `json:"lineRevisionId"`
	EndpointID     string `json:"endpointId"`
	PolicyVersion  string `json:"policyVersion"`
	Weight         int    `json:"weight"`
	Reason         string `json:"reason"`
}

// bindingImpact is the 影响摘要 returned next to a binding on write actions
// (A-CONTRACTS §2.2: serviceId/endpointId/weight/policyVersion/影响摘要).
type bindingImpact struct {
	ServiceID      string `json:"serviceId"`
	EndpointID     string `json:"endpointId"`
	SupplyID       string `json:"supplyId,omitempty"`
	BottleneckID   string `json:"bottleneckId,omitempty"`
	PublishedCount int    `json:"publishedCount"`
	TotalWeight    int    `json:"totalWeight"`
	Status         string `json:"status"`
}

func (s *Service) handleCreateServiceBinding(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireScope(w, r, ActionBindingManage)
	if !ok {
		return
	}
	var req createBindingReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if msg := validateBindingInput(req.ServiceID, req.LineRevisionID, req.EndpointID, req.PolicyVersion); msg != "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, msg, newTrace(), false, nil)
		return
	}
	if req.Weight < 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "weight 不可为负", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	now := s.nowStr()
	res, err := s.bindings.Commit(r.Context(), platform.Operation{
		Scope: "d:binding:" + subject, Key: idemKey,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req),
	}, func(items *[]v21.ServiceBinding, tx platform.Tx) (platform.Result, error) {
		for _, b := range *items {
			if b.EndpointID == req.EndpointID && b.ServiceID == req.ServiceID {
				return conflict(traceID, CodeDuplicate, "同一服务的同一端点已存在绑定", map[string]any{"bindingId": b.ID}), nil
			}
		}
		b := v21.ServiceBinding{
			Metadata:       v21.Metadata{ID: auth.RandomID("sb"), FactoryID: factoryID, Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: subject},
			ServiceID:      req.ServiceID,
			LineRevisionID: req.LineRevisionID,
			EndpointID:     req.EndpointID,
			PolicyVersion:  req.PolicyVersion,
			Weight:         req.Weight,
			Status:         v21.BindingPending, // 先探测后发布
		}
		*items = append(*items, b)
		appendAudit(tx.Identity(), now, subject, "binding.create", b.ID, req.Reason, traceID, nil, b)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(s.bindingView(*items, b))}, nil
	})
	s.writeBindingResult(w, r, subject, ActionBindingManage, res, err)
}

func (s *Service) handleListServiceBindings(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireScope(w, r, ActionBindingRead); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	service := r.URL.Query().Get("serviceId")
	status := r.URL.Query().Get("status")
	var all []v21.ServiceBinding
	s.bindings.Snapshot(func(items []v21.ServiceBinding) {
		all = make([]v21.ServiceBinding, 0, len(items))
		for _, b := range items {
			if service != "" && b.ServiceID != service {
				continue
			}
			if status != "" && b.Status != status {
				continue
			}
			all = append(all, b)
		}
	})
	sort.SliceStable(all, func(i, j int) bool { return all[i].CreatedAt < all[j].CreatedAt })
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(b v21.ServiceBinding) string { return b.CreatedAt },
		func(b v21.ServiceBinding) string { return b.ID })
	writeList(w, page, next)
}

func (s *Service) handleGetServiceBinding(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireScope(w, r, ActionBindingRead); !ok {
		return
	}
	id := r.PathValue("id")
	var found *v21.ServiceBinding
	s.bindings.Snapshot(func(items []v21.ServiceBinding) {
		for i := range items {
			if items[i].ID == id {
				b := items[i]
				found = &b
				return
			}
		}
	})
	if found == nil {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "服务绑定不存在", newTrace(), false, nil)
		return
	}
	s.bindings.Snapshot(func(items []v21.ServiceBinding) {
		writeJSON(w, http.StatusOK, s.bindingView(items, *found))
	})
}

func (s *Service) handleProbeBinding(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Healthy bool   `json:"healthy"`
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
	s.commitBindingTransition(w, r, req.Reason, "probe", req, func(b *v21.ServiceBinding) {
		p := toPureBinding(*b).Probe(req.Healthy, s.nowStr())
		applyTransition(b, p, s.nowStr())
	})
}

func (s *Service) handlePublishBinding(w http.ResponseWriter, r *http.Request) {
	reason := strings.TrimSpace(r.URL.Query().Get("reason"))
	if reason == "" {
		reason = "publish"
	}
	s.commitBindingTransition(w, r, reason, "publish", nil, func(b *v21.ServiceBinding) {
		p := toPureBinding(*b).Publish(s.nowStr())
		applyTransition(b, p, s.nowStr())
	})
}

func (s *Service) handleDrainBinding(w http.ResponseWriter, r *http.Request) {
	reason := strings.TrimSpace(r.URL.Query().Get("reason"))
	if reason == "" {
		reason = "drain"
	}
	s.commitBindingTransition(w, r, reason, "drain", nil, func(b *v21.ServiceBinding) {
		p := toPureBinding(*b).Drain(s.nowStr())
		applyTransition(b, p, s.nowStr())
	})
}

// commitBindingTransition runs one single-object state transition under the
// single writer with Idempotency-Key + If-Match.
func (s *Service) commitBindingTransition(w http.ResponseWriter, r *http.Request, reason, kind string, body any, mutate func(*v21.ServiceBinding)) {
	subject, ok := s.requireScope(w, r, ActionBindingManage)
	if !ok {
		return
	}
	idemKey, wantRev, ok := writeParams(w, r, true)
	if !ok {
		return
	}
	id := r.PathValue("id")
	traceID := traceFromRequest(r)
	now := s.nowStr()
	res, err := s.bindings.Commit(r.Context(), platform.Operation{
		Scope: "d:binding:" + subject, Key: idemKey,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), body),
	}, func(items *[]v21.ServiceBinding, tx platform.Tx) (platform.Result, error) {
		for i := range *items {
			b := &(*items)[i]
			if b.ID != id {
				continue
			}
			if b.Revision != wantRev {
				return conflict(traceID, CodeRevisionConflict, "版本已变化", map[string]any{"revision": b.Revision}), nil
			}
			mutate(b)
			appendAudit(tx.Identity(), now, subject, "binding."+kind, b.ID, reason, traceID, nil, b)
			return platform.Result{Status: http.StatusOK, Body: marshalBody(s.bindingViewWithReason(*items, *b, reason))}, nil
		}
		return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "服务绑定不存在", traceID, false, nil))}, nil
	})
	s.writeBindingResult(w, r, subject, ActionBindingManage, res, err)
}

func (s *Service) handleRollbackBinding(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireScope(w, r, ActionBindingManage)
	if !ok {
		return
	}
	idemKey, wantRev, ok := writeParams(w, r, true)
	if !ok {
		return
	}
	id := r.PathValue("id")
	traceID := traceFromRequest(r)
	now := s.nowStr()
	res, err := s.bindings.Commit(r.Context(), platform.Operation{
		Scope: "d:binding:" + subject, Key: idemKey,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), struct{}{}),
	}, func(items *[]v21.ServiceBinding, tx platform.Tx) (platform.Result, error) {
		var failed *v21.ServiceBinding
		for i := range *items {
			if (*items)[i].ID == id {
				b := (*items)[i]
				failed = &b
				break
			}
		}
		if failed == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "服务绑定不存在", traceID, false, nil))}, nil
		}
		if failed.Revision != wantRev {
			return conflict(traceID, CodeRevisionConflict, "版本已变化", map[string]any{"revision": failed.Revision}), nil
		}
		// 失败端点摘流；同服务其余已发布端点保持可用（回退上一可用版本）。
		for i := range *items {
			b := &(*items)[i]
			if b.ServiceID != failed.ServiceID || b.EndpointID != failed.EndpointID {
				continue
			}
			p := toPureBinding(*b).Drain(now)
			applyTransition(b, p, now)
		}
		fallback := s.fallbackEndpoint(*items, failed.ServiceID, failed.EndpointID)
		// Re-read the drained binding (the failed copy captured above is stale).
		for i := range *items {
			if (*items)[i].ID == id {
				drained := (*items)[i]
				failed = &drained
			}
		}
		v := s.bindingView(*items, *failed)
		v.FallbackEndpointID = fallback
		v.Reason = "rollback"
		return platform.Result{Status: http.StatusOK, Body: marshalBody(v)}, nil
	})
	s.writeBindingResult(w, r, subject, ActionBindingManage, res, err)
}

// requireScope authenticates + authorizes a D-track action. On failure it emits
// the V2.1 403 SCOPE_DENIED body (A-CONTRACTS §2.4, unlike V2.0 FORBIDDEN).
func (s *Service) requireScope(w http.ResponseWriter, r *http.Request, action string) (string, bool) {
	if s.subject == nil {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未配置令牌校验", newTrace(), false, nil)
		return "", false
	}
	subject, ok := s.subject(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未登录或登录已过期", newTrace(), false, nil)
		return "", false
	}
	if s.authz == nil {
		writeAPIError(w, http.StatusForbidden, codeScopeDenied, "未配置鉴权", newTrace(), false, nil)
		return "", false
	}
	if err := s.authz.Authorize(r.Context(), subject, action, factoryScope(), nil); err != nil {
		writeAPIError(w, http.StatusForbidden, codeScopeDenied, "无目标域或动作权限", newTrace(), false, nil)
		return "", false
	}
	return subject, true
}

func (s *Service) writeBindingResult(w http.ResponseWriter, r *http.Request, subject, action string, res platform.Result, err error) {
	if err != nil {
		if isIdempotencyConflict(err) {
			writeAPIError(w, http.StatusConflict, CodeIdempotencyConflict, "幂等键内容冲突", newTrace(), false, nil)
		} else {
			writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTrace(), true, nil)
		}
		return
	}
	if res.Status >= 200 && res.Status < 300 {
		// 幂等重放重验当前权限（A-CONTRACTS §2.5）。
		if s.authz != nil && s.authz.Authorize(r.Context(), subject, action, factoryScope(), nil) != nil {
			writeAPIError(w, http.StatusForbidden, codeScopeDenied, "权限已变化，重放被拒绝", newTrace(), false, nil)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(res.Status)
	_, _ = w.Write(res.Body)
	_, _ = w.Write([]byte("\n"))
}

func conflict(traceID, code, msg string, details map[string]any) platform.Result {
	return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(code, msg, traceID, false, details))}
}

// ---- conversion & views ----

func toPureBinding(b v21.ServiceBinding) ServiceBinding {
	return ServiceBinding{
		ServiceID:      b.ServiceID,
		LineRevisionID: b.LineRevisionID,
		EndpointID:     b.EndpointID,
		PolicyVersion:  b.PolicyVersion,
		Weight:         b.Weight,
		Status:         b.Status,
		HealthAt:       b.HealthAt,
	}
}

// applyTransition copies a state-machine result back onto the stored binding and
// bumps its revision + updated timestamp (mutation only inside the single writer).
func applyTransition(b *v21.ServiceBinding, p ServiceBinding, now string) {
	b.ServiceID, b.LineRevisionID, b.EndpointID = p.ServiceID, p.LineRevisionID, p.EndpointID
	b.PolicyVersion, b.Weight, b.Status, b.HealthAt = p.PolicyVersion, p.Weight, p.Status, p.HealthAt
	b.Revision++
	b.UpdatedAt = now
}

type bindingViewJSON struct {
	v21.ServiceBinding
	SupplyID           string `json:"supplyId,omitempty"`
	BottleneckID       string `json:"bottleneckId,omitempty"`
	PublishedCount     int    `json:"publishedCount"`
	TotalWeight        int    `json:"totalWeight"`
	Reason             string `json:"reason,omitempty"`
	FallbackEndpointID string `json:"fallbackEndpointId,omitempty"`
}

func (s *Service) bindingView(items []v21.ServiceBinding, b v21.ServiceBinding) bindingViewJSON {
	es := s.resolveEndpointSupply(b)
	return bindingViewJSON{
		ServiceBinding: b,
		SupplyID:       es.SupplyID,
		BottleneckID:   es.BottleneckID,
		PublishedCount: s.publishedCount(items, b.ServiceID, b.EndpointID),
		TotalWeight:    s.publishedWeight(items, b.ServiceID),
	}
}

func (s *Service) bindingViewWithReason(items []v21.ServiceBinding, b v21.ServiceBinding, reason string) bindingViewJSON {
	v := s.bindingView(items, b)
	v.Reason = reason
	return v
}

// resolveEndpointSupply resolves one binding through the injected D closure
// (binding → endpoint → lineRevision → placement). The zero EndpointSupply (empty
// SupplyID) means "identity not established; never counted sellable" (C3).
func (s *Service) resolveEndpointSupply(b v21.ServiceBinding) EndpointSupply {
	return s.bindingSupply(toPureBinding(b))
}

func (s *Service) publishedCount(items []v21.ServiceBinding, serviceID, endpointID string) int {
	n := 0
	for _, o := range items {
		if o.ServiceID != serviceID || o.EndpointID == endpointID {
			continue
		}
		if toPureBinding(o).AcceptsNew() {
			n++
		}
	}
	// include self when published
	for _, o := range items {
		if o.ServiceID == serviceID && o.EndpointID == endpointID && toPureBinding(o).AcceptsNew() {
			n++
			break
		}
	}
	return n
}

func (s *Service) publishedWeight(items []v21.ServiceBinding, serviceID string) int {
	w := 0
	for _, o := range items {
		if o.ServiceID != serviceID || !toPureBinding(o).AcceptsNew() {
			continue
		}
		w += o.Weight
	}
	return w
}

// fallbackEndpoint returns the highest-weight remaining published endpoint (not
// the failed one) for a service, or "" if none (回退上一可用版本).
func (s *Service) fallbackEndpoint(items []v21.ServiceBinding, serviceID, excludeEndpoint string) string {
	best := ""
	bestWeight := -1
	for _, b := range items {
		if b.ServiceID != serviceID || b.EndpointID == excludeEndpoint {
			continue
		}
		if !toPureBinding(b).AcceptsNew() {
			continue
		}
		if b.Weight > bestWeight {
			bestWeight = b.Weight
			best = b.EndpointID
		}
	}
	return best
}

func validateBindingInput(serviceID, lineRevisionID, endpointID, policyVersion string) string {
	if strings.TrimSpace(serviceID) == "" {
		return "serviceId 必填"
	}
	if strings.TrimSpace(lineRevisionID) == "" {
		return "lineRevisionId 必填"
	}
	if strings.TrimSpace(endpointID) == "" {
		return "endpointId 必填"
	}
	if strings.TrimSpace(policyVersion) == "" {
		return "policyVersion 必填"
	}
	return ""
}
