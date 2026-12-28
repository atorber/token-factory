package production

// D-track production line placement + endpoint surface (A-CONTRACTS §2.2 /
// §3.5, docs/v2.1/02-domain.md LinePlacementExt). D-14 pins a line revision to
// exactly one cluster; moving to another cluster is a NEW revision (cut flow +
// drain old). The placement preview is read-only (V21-11 整机/专属卡位 guard)
// and the actual device occupation stays a production deploy command, matching
// §2.2 "预览只读，实际占用走产线部署命令".

import (
	"errors"
	"net/http"
	"sort"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// D-track permission actions (documented in backend/acceptance/d/WIRING.md).
const (
	ActionPlacementRead   = "placement.read"
	ActionPlacementManage = "placement.manage"
)

// V2.1-specific error codes (A-CONTRACTS §2.4).
const (
	codeScopeDenied         = "SCOPE_DENIED"
	codeProfileIncompatible = "PROFILE_INCOMPATIBLE"
	codeDeviceInUse         = "DEVICE_IN_USE"
)

// StoredLinePlacement is the persisted D-side placement record. It embeds the
// pure LinePlacement (cluster pin + acceptance ref) and adds the metadata and
// assignment/exclusion results needed by the HTTP surface.
type StoredLinePlacement struct {
	LinePlacement
	ID          string            `json:"id"`
	Revision    uint64            `json:"revision"`
	CreatedAt   string            `json:"createdAt"`
	UpdatedAt   string            `json:"updatedAt"`
	ActorID     string            `json:"actorId,omitempty"`
	DeviceIDs   []string          `json:"deviceIds,omitempty"`
	Assignments []GroupAssignment `json:"assignments,omitempty"`
	Exclusions  []GroupExclusion  `json:"exclusions,omitempty"`
}

// GroupAssignment is one resource group → cluster group suggestion.
type GroupAssignment struct {
	ResourceGroupID string `json:"resourceGroupId"`
	ClusterGroupID  string `json:"clusterGroupId"`
	Role            string `json:"role"`
}

// GroupExclusion is a resource group rejected at the card/isolation guard.
type GroupExclusion struct {
	ResourceGroupID string `json:"resourceGroupId"`
	Reason          string `json:"reason"` // isolation | fragment | profile
	Detail          string `json:"detail"`
}

// RegisterPlacements mounts the D-track /api/v2/line-placements, /api/v2/
// line-placements/preview and /api/v2/line-endpoints surfaces (platform.RegisterRoutes).
func (s *Service) RegisterPlacements(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/line-placements", s.handleCreatePlacement)
	mux.HandleFunc("GET /api/v2/line-placements", s.handleListPlacements)
	mux.HandleFunc("GET /api/v2/line-placements/{id}", s.handleGetPlacement)
	mux.HandleFunc("POST /api/v2/line-placements/{id}/accept", s.handleAcceptPlacement)
	mux.HandleFunc("POST /api/v2/line-placements/{id}/migrate-check", s.handleMigrateCheck)
	// D 产线选址预览 (V21-11 卡位/整机/专属隔离 guard) 挂在 /line-placements 命名空间下；
	// /api/v2/placement-previews 归 C 物理分配（唯一物理分配入口预览，A-CONTRACTS §2.2）。
	mux.HandleFunc("POST /api/v2/line-placements/preview", s.handlePlacementPreview)
	mux.HandleFunc("GET /api/v2/line-endpoints", s.handleListLineEndpoints)
	mux.HandleFunc("POST /api/v2/line-endpoints/{id}/withdraw", s.handleWithdrawEndpoint)
}

type createPlacementReq struct {
	LineRevisionID   string   `json:"lineRevisionId"`
	ClusterID        string   `json:"clusterId"`
	PlacementVersion int      `json:"placementVersion"`
	DeviceIDs        []string `json:"deviceIds"`
	Reason           string   `json:"reason"`
}

func (s *Service) handleCreatePlacement(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requirePlacementScope(w, r, ActionPlacementManage)
	if !ok {
		return
	}
	var req createPlacementReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.LineRevisionID) == "" || strings.TrimSpace(req.ClusterID) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "lineRevisionId 与 clusterId 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	now := s.now()
	res, err := s.placements.Commit(r.Context(), platform.Operation{
		Scope: "d:placement:" + subject, Key: idemKey,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req),
	}, func(items *[]StoredLinePlacement, tx platform.Tx) (platform.Result, error) {
		for _, p := range *items {
			if p.LineRevisionID == req.LineRevisionID {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeDuplicate, "该产线版本已选址", traceID, false, map[string]any{"placementId": p.ID}))}, nil
			}
			for _, d := range p.DeviceIDs {
				for _, nd := range req.DeviceIDs {
					if d == nd {
						return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(codeDeviceInUse, "设备已被其它分配占用", traceID, false, map[string]any{"deviceId": d, "placementId": p.ID}))}, nil
					}
				}
			}
		}
		p := StoredLinePlacement{
			LinePlacement: LinePlacement{
				LineRevisionID:   req.LineRevisionID,
				ClusterID:        req.ClusterID,
				PlacementVersion: req.PlacementVersion,
			},
			ID:        auth.RandomID("lp"),
			Revision:  1,
			CreatedAt: now,
			UpdatedAt: now,
			ActorID:   subject,
			DeviceIDs: req.DeviceIDs,
		}
		*items = append(*items, p)
		appendAudit(tx.Identity(), "placement.create", p.ID, subject, req.Reason, traceID, now, nil, p)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(p)}, nil
	})
	s.writePlacementResult(w, r, subject, ActionPlacementManage, res, err)
}

func (s *Service) handleListPlacements(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requirePlacementScope(w, r, ActionPlacementRead); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	cluster := r.URL.Query().Get("clusterId")
	var all []StoredLinePlacement
	s.placements.Snapshot(func(items []StoredLinePlacement) {
		all = make([]StoredLinePlacement, 0, len(items))
		for _, p := range items {
			if cluster != "" && p.ClusterID != cluster {
				continue
			}
			all = append(all, p)
		}
	})
	sort.SliceStable(all, func(i, j int) bool { return all[i].CreatedAt < all[j].CreatedAt })
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(p StoredLinePlacement) string { return p.CreatedAt },
		func(p StoredLinePlacement) string { return p.ID })
	writeList(w, page, next)
}

func (s *Service) handleGetPlacement(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requirePlacementScope(w, r, ActionPlacementRead); !ok {
		return
	}
	id := r.PathValue("id")
	var found *StoredLinePlacement
	s.placements.Snapshot(func(items []StoredLinePlacement) {
		for i := range items {
			if items[i].ID == id {
				p := items[i]
				found = &p
				return
			}
		}
	})
	if found == nil {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "产线分配不存在", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, *found)
}

// handleAcceptPlacement records the joint acceptance reference (联合验收). It
// emits PlacementConfirmed as the confirmation evidence.
func (s *Service) handleAcceptPlacement(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requirePlacementScope(w, r, ActionPlacementManage)
	if !ok {
		return
	}
	var req struct {
		AcceptanceRef string `json:"acceptanceRef"`
		Reason        string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.AcceptanceRef) == "" || strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "acceptanceRef 与 reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, true)
	if !ok {
		return
	}
	id := r.PathValue("id")
	traceID := traceFromRequest(r)
	now := s.now()
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	wantRev, _ := parseIfMatch(ifMatch)
	res, err := s.placements.Commit(r.Context(), platform.Operation{
		Scope: "d:placement:" + subject, Key: idemKey,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), req),
	}, func(items *[]StoredLinePlacement, tx platform.Tx) (platform.Result, error) {
		for i := range *items {
			p := &(*items)[i]
			if p.ID != id {
				continue
			}
			if p.Revision != wantRev {
				return conflictPlacement(traceID, CodeRevisionConflict, "版本已变化", map[string]any{"revision": p.Revision}), nil
			}
			emitEvent(tx, "PlacementConfirmed", p.ID, p.Revision, now, traceID, map[string]any{"placementId": p.ID, "acceptanceRef": req.AcceptanceRef, "clusterId": p.ClusterID, "lineRevisionId": p.LineRevisionID})
			p.AcceptanceRef = req.AcceptanceRef
			p.Revision++
			p.UpdatedAt = now
			appendAudit(tx.Identity(), "placement.accept", p.ID, subject, req.Reason, traceID, now, nil, p)
			return platform.Result{Status: http.StatusOK, Body: marshalBody(p)}, nil
		}
		return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "产线分配不存在", traceID, false, nil))}, nil
	})
	s.writePlacementResult(w, r, subject, ActionPlacementManage, res, err)
}

// handleMigrateCheck reports whether moving a revision to another cluster
// requires a NEW revision (D-14) — never rewriting history.
func (s *Service) handleMigrateCheck(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requirePlacementScope(w, r, ActionPlacementRead); !ok {
		return
	}
	var req struct {
		TargetClusterID string `json:"targetClusterId"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	id := r.PathValue("id")
	var cur *LinePlacement
	s.placements.Snapshot(func(items []StoredLinePlacement) {
		for i := range items {
			if items[i].ID == id {
				lp := items[i].LinePlacement
				cur = &lp
				return
			}
		}
	})
	if cur == nil {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "产线分配不存在", newTrace(), false, nil)
		return
	}
	needNew := MigrateClassification(cur, req.TargetClusterID)
	writeJSON(w, http.StatusOK, map[string]any{"needNewRevision": needNew, "currentClusterId": cur.ClusterID, "targetClusterId": req.TargetClusterID})
}

// handlePlacementPreview is the read-only V21-11 guard: it does not occupy any
// device, only proposes assignments and reports exclusions (isolation /
// fragment).
func (s *Service) handlePlacementPreview(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requirePlacementScope(w, r, ActionPlacementRead); !ok {
		return
	}
	type groupReq struct {
		ResourceGroupID string `json:"resourceGroupId"`
		ClusterGroupID  string `json:"clusterGroupId"`
		Role            string `json:"role"`
		CardsPerReplica int    `json:"cardsPerReplica"`
		Replicas        int    `json:"replicas"`
		Machine         string `json:"machine"`
	}
	var req struct {
		LineRevisionID       string        `json:"lineRevisionId"`
		Tenant               string        `json:"tenant,omitempty"`
		CrossMachineVerified bool          `json:"crossMachineVerified,omitempty"`
		Groups               []groupReq    `json:"groups"`
		Machines             []MachinePool `json:"machines"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	var assigned []GroupAssignment
	var excluded []GroupExclusion
	for _, g := range req.Groups {
		if g.ResourceGroupID == "" {
			continue
		}
		okDeny, denial := CheckCardPlacement(ReplicaPlacement{
			CardsPerReplica: g.CardsPerReplica, Replicas: g.Replicas, Tenant: req.Tenant, CrossMachineVerified: req.CrossMachineVerified,
		}, req.Machines)
		if okDeny {
			assigned = append(assigned, GroupAssignment{ResourceGroupID: g.ResourceGroupID, ClusterGroupID: g.ClusterGroupID, Role: g.Role})
		} else {
			excluded = append(excluded, GroupExclusion{ResourceGroupID: g.ResourceGroupID, Reason: denial.Reason, Detail: denial.Detail})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"lineRevisionId": req.LineRevisionID, "assignments": assigned, "exclusions": excluded})
}

// handleListLineEndpoints returns the technical endpoint view (read-only over
// the existing M1 LineEndpoints collection).
func (s *Service) handleListLineEndpoints(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requirePlacementScope(w, r, ActionPlacementRead); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	status := r.URL.Query().Get("status")
	var all []domain.LineEndpoint
	s.db.ReadM1(func(m domain.M1State) {
		all = make([]domain.LineEndpoint, 0, len(m.LineEndpoints))
		for _, e := range m.LineEndpoints {
			if status != "" && e.Status != status {
				continue
			}
			all = append(all, e)
		}
	})
	sort.SliceStable(all, func(i, j int) bool { return all[i].CreatedAt < all[j].CreatedAt })
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(e domain.LineEndpoint) string { return e.CreatedAt },
		func(e domain.LineEndpoint) string { return e.ID })
	writeList(w, page, next)
}

// handleWithdrawEndpoint drains an endpoint via the M1 write seam (emitting the
// frozen EndpointWithdrawn event).
func (s *Service) handleWithdrawEndpoint(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requirePlacementScope(w, r, ActionPlacementManage)
	if !ok {
		return
	}
	reason := strings.TrimSpace(r.URL.Query().Get("reason"))
	if reason == "" {
		reason = "withdraw"
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, true)
	if !ok {
		return
	}
	id := r.PathValue("id")
	traceID := traceFromRequest(r)
	now := s.now()
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	wantRev, _ := parseIfMatch(ifMatch)
	res, err := s.db.CommitM1(r.Context(), platform.Operation{
		Scope: "d:endpoint:" + subject, Key: idemKey,
		PayloadDigest: requestDigest(r.Method, r.URL.Path, ifMatch, r.URL.Query(), struct{}{}),
	}, func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
		for i := range m1.LineEndpoints {
			e := &m1.LineEndpoints[i]
			if e.ID != id {
				continue
			}
			if e.Revision != wantRev {
				return conflictPlacement(traceID, CodeRevisionConflict, "版本已变化", map[string]any{"revision": e.Revision}), nil
			}
			emitEvent(tx, "EndpointWithdrawn", e.ID, e.Revision, now, traceID, map[string]any{"endpointId": e.ID, "reason": reason})
			e.Status = "offline"
			e.Revision++
			e.UpdatedAt = now
			appendAudit(tx.Identity(), "endpoint.withdraw", e.ID, subject, reason, traceID, now, nil, e)
			return platform.Result{Status: http.StatusOK, Body: marshalBody(e)}, nil
		}
		return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "端点不存在", traceID, false, nil))}, nil
	})
	s.writePlacementResult(w, r, subject, ActionPlacementManage, res, err)
}

func (s *Service) requirePlacementScope(w http.ResponseWriter, r *http.Request, action string) (string, bool) {
	subject, ok := s.subject(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未登录或登录已过期", newTrace(), false, nil)
		return "", false
	}
	if s.auth == nil {
		writeAPIError(w, http.StatusForbidden, codeScopeDenied, "未配置鉴权", newTrace(), false, nil)
		return "", false
	}
	if err := s.auth.Authorize(r.Context(), subject, action, factoryScope(), nil); err != nil {
		writeAPIError(w, http.StatusForbidden, codeScopeDenied, "无目标域或动作权限", newTrace(), false, nil)
		return "", false
	}
	return subject, true
}

func (s *Service) writePlacementResult(w http.ResponseWriter, r *http.Request, subject, action string, res platform.Result, err error) {
	if err != nil {
		if errors.Is(err, errIdempotencyConflict) {
			writeAPIError(w, http.StatusConflict, CodeIdempotencyConflict, "幂等键内容冲突", newTrace(), false, nil)
		} else {
			writeAPIError(w, http.StatusServiceUnavailable, CodeUnavailable, "存储暂不可用", newTrace(), true, nil)
		}
		return
	}
	if res.Status >= 200 && res.Status < 300 {
		if s.auth != nil && s.auth.Authorize(r.Context(), subject, action, factoryScope(), nil) != nil {
			writeAPIError(w, http.StatusForbidden, codeScopeDenied, "权限已变化，重放被拒绝", newTrace(), false, nil)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(res.Status)
	_, _ = w.Write(res.Body)
	_, _ = w.Write([]byte("\n"))
}

func conflictPlacement(traceID, code, msg string, details map[string]any) platform.Result {
	return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(code, msg, traceID, false, details))}
}
