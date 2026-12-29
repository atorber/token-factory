package fleet

import (
	"net/http"
	"sort"

	"token-factory/internal/domain"
	"token-factory/internal/v21"
)

// This file implements the fleet read surface: permission-cropped, read-only
// projections of the node-takeover aggregates (AgentBinding, BootstrapState,
// Operation child steps). It is deliberately the ONLY place fleet reshapes a
// Binding into a wire view — every handler below crops fields so that only
// virtual reference aliases (certRef / hostFingerprint) are exposed, never
// secret or raw credential material. Management addresses are never persisted
// into the store at all (HostIdentity.AddressRef exists only transiently during
// a bootstrap connection check), so no read path can leak one.

// BindingView is the public, field-cropped remainder of an AgentBinding. It
// exposes identity/health/version/reference-alias information only; the runtime
// cert (issuedAt/expiresAt/revoked) and any private material stay out.
type BindingView struct {
	NodeID          string      `json:"nodeId"`
	AgentID         string      `json:"agentId"`
	Generation      int         `json:"generation"`
	State           string      `json:"state"`                // takeover axis (v21.Takeover*)
	Health          string      `json:"health"`               // health axis (v21.Health*)
	SchedState      string      `json:"schedState,omitempty"` // scheduling axis (v21.Sched*)
	Version         string      `json:"version"`
	CertRef         string      `json:"certRef"`         // 凭据/证书引用别名（非秘密）
	HostFingerprint string      `json:"hostFingerprint"` // 虚拟主机指纹引用
	LastSeen        string      `json:"lastSeen"`
	LastSeq         int64       `json:"lastSeq"`
	Missed          int         `json:"missed"` // 连续缺失心跳次数
	CreatedAt       string      `json:"createdAt"`
	UpdatedAt       string      `json:"updatedAt"`
	Audit           []AuditNote `json:"audit,omitempty"`
}

// BootstrapView is the read-side projection of a persisted bootstrap checkpoint:
// the ordered step list plus which steps completed / failed, so a page can render
// 初始化/注册进度 without any credential value.
type BootstrapView struct {
	NodeID          string   `json:"nodeId"`
	AllSteps        []string `json:"allSteps"`       // fleet.BootstrapSteps ordered
	CompletedSteps  []string `json:"completedSteps"` // persisted checkpoints
	FailedStep      string   `json:"failedStep,omitempty"`
	LastErrorCode   string   `json:"lastErrorCode,omitempty"`
	HostFingerprint string   `json:"hostFingerprint,omitempty"`
}

// TakeoverDetail is the full node-takeover read response: derived takeover/health
// axis, the cropped binding, the bootstrap checkpoint and the recent task steps
// targeting this node. Every field is an alias/projection — no secret, no raw
// credential, no management address.
type TakeoverDetail struct {
	NodeID      string         `json:"nodeId"`
	State       string         `json:"state"`  // takeover axis
	Health      string         `json:"health"` // health axis
	Managed     bool           `json:"managed"`
	Binding     *BindingView   `json:"binding,omitempty"`
	Bootstrap   *BootstrapView `json:"bootstrap,omitempty"`
	RecentSteps []ChildTask    `json:"recentSteps,omitempty"` // flattened steps, newest-first
	Operations  []*Operation   `json:"operations,omitempty"`  // parent tasks targeting the node, newest-first
}

// cropBinding reshapes a stored Binding into the field-limited read view. It never
// copies the runtime cert nor any secret-like field.
func (s *Service) cropBinding(b *Binding) *BindingView {
	if b == nil {
		return nil
	}
	return &BindingView{
		NodeID:          b.NodeID,
		AgentID:         b.AgentID,
		Generation:      b.Generation,
		State:           b.State,
		Health:          b.Health,
		SchedState:      b.SchedState,
		Version:         b.Version,
		CertRef:         b.CertRef,
		HostFingerprint: b.HostFingerprint,
		LastSeen:        b.LastSeen,
		LastSeq:         b.LastSeq,
		Missed:          b.Missed,
		CreatedAt:       b.CreatedAt,
		UpdatedAt:       b.UpdatedAt,
		Audit:           b.Audit,
	}
}

// BindingViewOf returns the cropped view for one node (nil if unmanaged).
func (s *Service) BindingViewOf(nodeID string) *BindingView {
	return s.cropBinding(s.GetBinding(nodeID))
}

// ListBindingViews returns cropped views of every binding, optionally filtered to
// one node, in deterministic nodeID order.
func (s *Service) ListBindingViews(nodeID string) []*BindingView {
	var out []*BindingView
	s.store.View(func(st *state) {
		for id, b := range st.Bindings {
			if nodeID != "" && id != nodeID {
				continue
			}
			out = append(out, s.cropBinding(b))
		}
	})
	sort.Slice(out, func(i, j int) bool { return out[i].NodeID < out[j].NodeID })
	if out == nil {
		out = []*BindingView{}
	}
	return out
}

// BootstrapViewOf returns the bootstrap checkpoint projection for a node (nil if
// no bootstrap was ever started).
func (s *Service) BootstrapViewOf(nodeID string) *BootstrapView {
	var out *BootstrapView
	s.store.View(func(st *state) {
		bs, ok := st.Bootstraps[nodeID]
		if !ok {
			return
		}
		out = &BootstrapView{
			NodeID:          bs.NodeID,
			AllSteps:        append([]string{}, BootstrapSteps...),
			CompletedSteps:  append([]string{}, bs.CompletedSteps...),
			FailedStep:      bs.FailedStep,
			LastErrorCode:   bs.LastErrorCode,
			HostFingerprint: bs.HostFingerprint,
		}
	})
	return out
}

// takeoverState derives the takeover axis for a node from its binding and
// bootstrap checkpoint. A managed/revoked binding wins; otherwise a partial
// bootstrap means initializing, and a registered-but-not-yet-managed crash window
// means pending_reg.
func (s *Service) takeoverState(nodeID string) string {
	if b := s.GetBinding(nodeID); b != nil {
		switch b.State {
		case v21.TakeoverManaged, v21.TakeoverRevoked:
			return b.State
		}
		if b.State != "" {
			return b.State
		}
	}
	var done map[string]bool
	s.store.View(func(st *state) {
		if bs, ok := st.Bootstraps[nodeID]; ok {
			done = stringSet(bs.CompletedSteps)
		}
	})
	if done == nil {
		return v21.TakeoverUnmanaged
	}
	if done["register_agent"] || done["revoke_bootstrap_cred"] {
		return v21.TakeoverPendingReg
	}
	return v21.TakeoverInitializing
}

// recentSteps returns the flattened child steps targeting nodeID, newest-first.
func (s *Service) recentSteps(nodeID string) []ChildTask {
	var out []ChildTask
	s.store.View(func(st *state) {
		for _, op := range st.Operations {
			for _, c := range op.Children {
				if c.Target == nodeID {
					out = append(out, *c)
				}
			}
		}
	})
	sort.SliceStable(out, func(i, j int) bool { return out[i].UpdatedAt > out[j].UpdatedAt })
	if out == nil {
		out = []ChildTask{}
	}
	return out
}

// NodeOperations returns the operations that target nodeID (newest-first), with
// each parent's children filtered to that node (its per-node 步骤).
func (s *Service) NodeOperations(nodeID string) []*Operation {
	var out []*Operation
	s.store.View(func(st *state) {
		for i := len(st.Operations) - 1; i >= 0; i-- {
			op := st.Operations[i]
			targeted := false
			for _, t := range op.TargetRefs {
				if t.ID == nodeID {
					targeted = true
					break
				}
			}
			if !targeted {
				continue
			}
			cp := *op
			var kids []*ChildTask
			for _, c := range op.Children {
				if c.Target == nodeID {
					kc := *c
					kids = append(kids, &kc)
				}
			}
			cp.Children = kids
			out = append(out, &cp)
		}
	})
	if out == nil {
		out = []*Operation{}
	}
	return out
}

// Takeover assembles the full, cropped takeover detail for a node. A node fleet
// has never seen reports unmanaged with no binding/bootstrap; this is a valid
// projection (node existence lives in the B inventory track, not fleet), not a
// 404. It is the service-side counterpart of the HTTP handler below.
func (s *Service) Takeover(nodeID string) *TakeoverDetail {
	return &TakeoverDetail{
		NodeID:      nodeID,
		State:       s.takeoverState(nodeID),
		Health:      s.NodeHealth(nodeID),
		Managed:     s.NodeManaged(nodeID),
		Binding:     s.BindingViewOf(nodeID),
		Bootstrap:   s.BootstrapViewOf(nodeID),
		RecentSteps: s.recentSteps(nodeID),
		Operations:  s.NodeOperations(nodeID),
	}
}

// require verifies the caller and authorizes a read action over the factory scope.
// It distinguishes unauthenticated (401 UNAUTHENTICATED) from authenticated-but-
// scope-denied (403 SCOPE_DENIED), per A-CONTRACTS §2.4. On failure it writes the
// frozen error body and returns false.
func (s *Service) require(w http.ResponseWriter, r *http.Request, action string) (string, bool) {
	if s.subject == nil {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未配置令牌校验", nil)
		return "", false
	}
	subject, ok := s.subject(r)
	if !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或登录已过期", nil)
		return "", false
	}
	if s.authz == nil {
		return subject, true
	}
	if err := s.authz.Authorize(r.Context(), subject, action, domain.Scope{FactoryID: s.factoryID}, nil); err != nil {
		writeAPIErr(w, http.StatusForbidden, v21.CodeScopeDenied, "无目标域或动作权限", nil)
		return "", false
	}
	return subject, true
}

// handleGetTakeover serves GET /api/v2/nodes/{nodeId}/takeover: the full cropped
// node-takeover detail. 401/403 are emitted by require; an empty/missing nodeId is
// INVALID_ARGUMENT. A node fleet has never seen is a valid unmanaged projection.
func (s *Service) handleGetTakeover(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "takeover.read"); !ok {
		return
	}
	nodeID := r.PathValue("nodeId")
	if nodeID == "" {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "nodeId 必填", nil)
		return
	}
	writeJSON(w, http.StatusOK, s.Takeover(nodeID))
}

// handleListAgentBindings serves GET /api/v2/agent-bindings (optional ?nodeId=)
// as {"items":[]} of cropped binding views.
func (s *Service) handleListAgentBindings(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "takeover.read"); !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": s.ListBindingViews(r.URL.Query().Get("nodeId"))})
}
