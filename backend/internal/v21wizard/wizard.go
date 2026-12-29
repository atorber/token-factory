// Package v21wizard contains the narrow integration bridge used by the V21-25
// first-investment wizard (03-pages §4, steps 3-6) on an empty isolated store.
//
// The C/D/M3 vertical slices already expose their own management surfaces, but
// three cross-track seams have no HTTP entry from an empty store:
//   - node takeover/agent registration (fleet.Bootstrap/Heartbeat) and feeding
//     the accepted inventory node into the cluster node inventory;
//   - registering an active M3 routing product + supply binding for a service;
//   - stamping the certified capacity snapshot validity end for a newly
//     commissioned line so E's capacity lock sees the committed window.
//
// This package only calls exported methods of the owning slices (no Track files
// are modified) and never accepts or returns secret material: credential/host
// fields are virtual reference aliases only. Its routes are additive under
// /api/v2/build-wizard/... and are reported as integration wiring items.
package v21wizard

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/clusters"
	"token-factory/internal/domain"
	"token-factory/internal/fleet"
	"token-factory/internal/inventory"
	"token-factory/internal/platform"
	"token-factory/internal/store"
	"token-factory/internal/v21"
)

// Service bridges the wizard's step 3-6 seams over the shared store.
type Service struct {
	st       *store.Store
	inv      *inventory.Service
	fleet    *fleet.Service
	clusters *clusters.Service

	authz   platform.Authorizer
	subject func(*http.Request) (string, bool)
}

// New constructs the bridge.
func New(st *store.Store, inv *inventory.Service, fl *fleet.Service, cl *clusters.Service, authz platform.Authorizer, subject func(*http.Request) (string, bool)) *Service {
	return &Service{st: st, inv: inv, fleet: fl, clusters: cl, authz: authz, subject: subject}
}

// Register mounts the additive wizard bridge routes.
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/build-wizard/node-onboard", s.handleNodeOnboard)
	mux.HandleFunc("POST /api/v2/build-wizard/capacity-window", s.handleCapacityWindow)
	mux.HandleFunc("POST /api/v2/build-wizard/service-route", s.handleServiceRoute)
}

type apiErr struct {
	status  int
	code    string
	message string
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, e apiErr) {
	writeJSON(w, e.status, map[string]any{"code": e.code, "message": e.message, "retryable": false, "traceId": auth.RandomID("trace")})
}

func decodeStrict(r *http.Request, dst any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

func (s *Service) authorize(r *http.Request, action string, scope domain.Scope) (string, apiErr) {
	if s.subject == nil {
		return "", apiErr{http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录"}
	}
	subject, ok := s.subject(r)
	if !ok {
		return "", apiErr{http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或登录已过期"}
	}
	if s.authz == nil {
		return "", apiErr{http.StatusServiceUnavailable, v21.CodeUnavailable, "授权组件未配置"}
	}
	if err := s.authz.Authorize(r.Context(), subject, action, scope, nil); err != nil {
		return "", apiErr{http.StatusForbidden, "SCOPE_DENIED", "当前账号无权执行该操作"}
	}
	return subject, apiErr{}
}

func defaultFactoryScope() domain.Scope { return domain.Scope{FactoryID: domain.DefaultFactoryID} }

func nowRFC() string { return time.Now().UTC().Format(time.RFC3339) }

// ---- POST /api/v2/build-wizard/node-onboard ----
// Simulated SSH/Agent take-over for one accepted inventory node: bootstrap
// checkpoints + first healthy heartbeat + cluster node inventory registration.

type nodeOnboardReq struct {
	NodeID          string            `json:"nodeId"`
	CredentialRef   string            `json:"credentialRef"`   // reference alias only, never a secret
	HostFingerprint string            `json:"hostFingerprint"` // basis for identity verification
	AgentVersion    string            `json:"agentVersion"`
	DriverVersion   string            `json:"driverVersion"`
	RuntimeVersion  string            `json:"runtimeVersion"`
	Components      map[string]string `json:"components,omitempty"`
}

func (s *Service) handleNodeOnboard(w http.ResponseWriter, r *http.Request) {
	subject, aerr := s.authorize(r, "operation.create", defaultFactoryScope())
	if aerr.status != 0 {
		writeErr(w, aerr)
		return
	}
	var req nodeOnboardReq
	if err := decodeStrict(r, &req); err != nil {
		writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "请求参数格式错误或含未知字段"})
		return
	}
	if strings.TrimSpace(req.NodeID) == "" {
		writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "nodeId 必填"})
		return
	}
	node, deviceIDs, ok := s.inv.NodeForOnboarding(req.NodeID, "")
	if !ok {
		writeErr(w, apiErr{http.StatusNotFound, v21.CodeNotFound, "节点不存在或尚未验收"})
		return
	}
	if len(deviceIDs) == 0 {
		writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "节点缺少已验收设备，无法完成接管自检"})
		return
	}
	version := strings.TrimSpace(req.AgentVersion)
	if version == "" {
		version = "agent-v1"
	}
	credRef := strings.TrimSpace(req.CredentialRef)
	if credRef == "" {
		credRef = "cred-ref-" + node.ID
	}
	fp := strings.TrimSpace(req.HostFingerprint)
	if fp == "" {
		fp = fleet.FakeFingerprint(node.ID)
	}
	res, err := s.fleet.Bootstrap(fleet.BootstrapSpec{
		NodeID: node.ID, CredentialRef: credRef, ExpectedFingerprint: fp, AgentVersion: version,
	})
	if err != nil {
		var be *fleet.BootstrapError
		if errors.As(err, &be) {
			status := http.StatusUnprocessableEntity
			switch be.Code {
			case v21.CodeProfileIncompatible, v21.CodeNotEligible:
				status = http.StatusUnprocessableEntity
			case v21.CodeAdapterUnavailable:
				status = http.StatusServiceUnavailable
			}
			writeErr(w, apiErr{status, be.Code, be.Message})
			return
		}
		writeErr(w, apiErr{http.StatusServiceUnavailable, v21.CodeUnavailable, "接管初始化失败"})
		return
	}
	b := res.Binding
	if b == nil {
		writeErr(w, apiErr{http.StatusServiceUnavailable, v21.CodeUnavailable, "Agent 绑定未建立"})
		return
	}
	// Self-check / first heartbeat marks the node healthy for scheduling.
	comp := map[string]string{}
	if req.DriverVersion != "" {
		comp["driver"] = req.DriverVersion
	}
	if req.RuntimeVersion != "" {
		comp["runtime"] = req.RuntimeVersion
	}
	for k, v := range req.Components {
		if !isCredentialKey(k) {
			comp[k] = v
		}
	}
	if err := s.fleet.Heartbeat(node.ID, fleet.Heartbeat{
		Generation: b.Generation, Seq: 1, AgentVersion: version,
		ComponentVersions: comp, DeviceSummary: fmt.Sprintf("%d cards", len(deviceIDs)),
	}); err != nil {
		writeErr(w, apiErr{http.StatusServiceUnavailable, v21.CodeUnavailable, "Agent 自检上报失败: " + err.Error()})
		return
	}
	s.clusters.RegisterNode(node.ID, node.Machine, deviceIDs)
	writeJSON(w, http.StatusOK, map[string]any{
		"taskId":          "onboard-" + node.ID,
		"nodeId":          node.ID,
		"machine":         node.Machine,
		"agentId":         b.AgentID,
		"generation":      b.Generation,
		"state":           v21.TakeoverManaged,
		"health":          v21.HealthHealthy,
		"certRef":         b.CertRef,
		"hostFingerprint": b.HostFingerprint,
		"version":         version,
		"driverVersion":   req.DriverVersion,
		"runtimeVersion":  req.RuntimeVersion,
		"steps":           fleet.BootstrapSteps,
		"completedSteps":  res.Completed,
		"devices":         deviceIDs,
		"selfCheck":       "passed",
		"actorId":         subject,
		"at":              nowRFC(),
	})
}

func isCredentialKey(k string) bool {
	n := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(k, "_", ""), "-", ""))
	for _, c := range []string{"credential", "password", "secret", "privatekey", "apikey", "accesskey", "token", "kubeconfig"} {
		if strings.Contains(n, c) {
			return true
		}
	}
	return false
}

// ---- POST /api/v2/build-wizard/capacity-window ----
// Stamp the certified capacity snapshot validity end for a commissioned line so
// the E write path sees the committed window. (Production commission currently
// leaves snapshot.end empty; the bridge records the intended validity horizon.)

type capacityWindowReq struct {
	LineID      string `json:"lineId"`
	WindowEnd   string `json:"windowEnd"`
	WindowStart string `json:"windowStart,omitempty"`
	Reason      string `json:"reason"`
}

func (s *Service) handleCapacityWindow(w http.ResponseWriter, r *http.Request) {
	_, aerr := s.authorize(r, "line.deploy", defaultFactoryScope())
	if aerr.status != 0 {
		writeErr(w, aerr)
		return
	}
	var req capacityWindowReq
	if err := decodeStrict(r, &req); err != nil {
		writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "请求参数格式错误或含未知字段"})
		return
	}
	if strings.TrimSpace(req.LineID) == "" || strings.TrimSpace(req.WindowEnd) == "" {
		writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "lineId 与 windowEnd 必填"})
		return
	}
	we, err := time.Parse(time.RFC3339, req.WindowEnd)
	if err != nil {
		writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "windowEnd 不是合法 RFC3339"})
		return
	}
	var ws time.Time
	hasWS := strings.TrimSpace(req.WindowStart) != ""
	if hasWS {
		ws, err = time.Parse(time.RFC3339, req.WindowStart)
		if err != nil || !ws.Before(we) {
			writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "windowStart 非法或时间窗倒置"})
			return
		}
	}
	var out []map[string]any
	foundLine, foundSnap := false, false
	if err := s.st.Mutate(func(st *store.State) error {
		for i := range st.M1.Lines {
			if st.M1.Lines[i].ID == req.LineID {
				foundLine = true
				break
			}
		}
		if !foundLine {
			return errors.New("line not found")
		}
		now := nowRFC()
		for i := range st.M1.CapacitySnapshots {
			snap := &st.M1.CapacitySnapshots[i]
			if snap.LineID != req.LineID {
				continue
			}
			foundSnap = true
			if hasWS && (snap.Start == "" || ws.Format(time.RFC3339) < snap.Start) {
				snap.Start = ws.Format(time.RFC3339)
			}
			if snap.End == "" || snap.End < we.Format(time.RFC3339) {
				snap.End = we.Format(time.RFC3339)
			}
			snap.UpdatedAt = now
			out = append(out, map[string]any{
				"id": snap.ID, "lineId": snap.LineID, "start": snap.Start, "end": snap.End,
				"sellableInputTps": snap.SellableInputTps, "sellableOutputTps": snap.SellableOutputTps,
			})
		}
		if !foundSnap {
			return errors.New("snapshot not found")
		}
		return nil
	}); err != nil {
		if err.Error() == "line not found" {
			writeErr(w, apiErr{http.StatusNotFound, v21.CodeNotFound, "产线不存在"})
			return
		}
		if err.Error() == "snapshot not found" {
			writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "产线尚未生成已认证产能快照"})
			return
		}
		writeErr(w, apiErr{http.StatusServiceUnavailable, v21.CodeUnavailable, "写入失败"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"lineId": req.LineID, "snapshots": out})
}

// ---- POST /api/v2/build-wizard/service-route ----
// Register the active M3 routing product + line supply binding for one service
// so the published endpoint can serve the first live call.

type serviceRouteReq struct {
	ServiceID      string `json:"serviceId"`
	SKUCode        string `json:"skuCode"`
	ModelID        string `json:"modelId"`
	Name           string `json:"name"`
	Kind           string `json:"kind"`
	LineID         string `json:"lineId"`
	LineRevisionID string `json:"lineRevisionId"`
	Reason         string `json:"reason"`
}

func (s *Service) handleServiceRoute(w http.ResponseWriter, r *http.Request) {
	subject, aerr := s.authorize(r, "binding.manage", defaultFactoryScope())
	if aerr.status != 0 {
		writeErr(w, aerr)
		return
	}
	var req serviceRouteReq
	if err := decodeStrict(r, &req); err != nil {
		writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "请求参数格式错误或含未知字段"})
		return
	}
	if strings.TrimSpace(req.SKUCode) == "" || strings.TrimSpace(req.LineID) == "" {
		writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "skuCode 与 lineId 必填"})
		return
	}
	kind := req.Kind
	if kind == "" {
		kind = "smart"
	}
	if kind != "smart" && kind != "designated" {
		writeErr(w, apiErr{http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "kind 须为 smart 或 designated"})
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "生产服务商品"
	}
	var productID, bindingID string
	var lineOK bool
	if err := s.st.Mutate(func(st *store.State) error {
		for i := range st.M1.Lines {
			if st.M1.Lines[i].ID == req.LineID {
				lineOK = true
				break
			}
		}
		if !lineOK {
			return errors.New("line not found")
		}
		now := nowRFC()
		// Reuse an active product for the same SKU (idempotent retry).
		for i := range st.M3.RoutingProducts {
			p := &st.M3.RoutingProducts[i]
			if p.SKUCode == req.SKUCode && p.Status == "active" {
				productID = p.ID
				break
			}
		}
		if productID == "" {
			p := domain.RoutingProduct{
				Metadata: domain.Metadata{ID: auth.RandomID("rp"), FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: subject},
				SKUCode:  req.SKUCode, Name: name, Kind: kind, ModelID: req.ModelID, Status: "active",
			}
			st.M3.RoutingProducts = append(st.M3.RoutingProducts, p)
			productID = p.ID
		}
		for i := range st.M3.SupplyBindings {
			b := &st.M3.SupplyBindings[i]
			if b.ProductID == productID && b.Status == "active" {
				for _, lid := range b.LineIDs {
					if lid == req.LineID {
						bindingID = b.ID
						break
					}
				}
				if bindingID == "" {
					b.LineIDs = append(b.LineIDs, req.LineID)
					b.UpdatedAt = now
					bindingID = b.ID
				}
				break
			}
		}
		if bindingID == "" {
			b := domain.SupplyBinding{
				Metadata:  domain.Metadata{ID: auth.RandomID("m3sb"), FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: subject},
				ProductID: productID, LineIDs: []string{req.LineID}, BindingKind: "line", Status: "active",
			}
			st.M3.SupplyBindings = append(st.M3.SupplyBindings, b)
			bindingID = b.ID
		}
		return nil
	}); err != nil {
		if err.Error() == "line not found" {
			writeErr(w, apiErr{http.StatusNotFound, v21.CodeNotFound, "产线不存在"})
			return
		}
		writeErr(w, apiErr{http.StatusServiceUnavailable, v21.CodeUnavailable, "写入失败"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"serviceId":       req.ServiceID,
		"skuCode":         req.SKUCode,
		"modelId":         req.ModelID,
		"productId":       productID,
		"supplyBindingId": bindingID,
		"lineId":          req.LineID,
		"lineRevisionId":  req.LineRevisionID,
		"kind":            kind,
		"status":          "active",
		"at":              nowRFC(),
	})
}
