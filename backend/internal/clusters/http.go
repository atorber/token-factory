package clusters

import (
	"encoding/json"
	"net/http"

	"token-factory/internal/v21"
)

// Register mounts the clusters management surface (05 §4): compute clusters,
// cluster groups and the placement preview/reserve/confirm/release entrypoint.
func (s *Service) Register(mux *http.ServeMux) {
	// compute clusters
	mux.HandleFunc("POST /api/v2/compute-clusters", s.handleCreateCluster)
	mux.HandleFunc("GET /api/v2/compute-clusters", s.handleListClusters)
	mux.HandleFunc("GET /api/v2/compute-clusters/{id}", s.handleGetCluster)
	mux.HandleFunc("POST /api/v2/compute-clusters/{id}/join", s.handleJoinNodes)
	mux.HandleFunc("POST /api/v2/compute-clusters/{id}/drain", s.handleDrainNode)
	mux.HandleFunc("POST /api/v2/compute-clusters/{id}/leave", s.handleLeaveNode)
	mux.HandleFunc("POST /api/v2/compute-clusters/{id}/upgrade", s.handleUpgradeCluster)
	mux.HandleFunc("POST /api/v2/compute-clusters/{id}/retire", s.handleRetireCluster)
	mux.HandleFunc("POST /api/v2/compute-clusters/{id}/reconcile", s.handleReconcileCluster)
	mux.HandleFunc("POST /api/v2/compute-clusters/{id}/preview-impact", s.handlePreviewImpact)
	mux.HandleFunc("POST /api/v2/compute-clusters/{id}/detect-drift", s.handleDetectDrift)
	// cluster groups
	mux.HandleFunc("POST /api/v2/cluster-groups", s.handleCreateGroup)
	mux.HandleFunc("GET /api/v2/cluster-groups", s.handleListGroups)
	mux.HandleFunc("GET /api/v2/cluster-groups/{id}", s.handleGetGroup)
	mux.HandleFunc("GET /api/v2/cluster-groups/{id}/devices", s.handleGroupDevices)
	mux.HandleFunc("POST /api/v2/cluster-groups/{id}/assign", s.handleAssignDevices)
	mux.HandleFunc("POST /api/v2/cluster-groups/{id}/unassign", s.handleUnassignDevices)
	mux.HandleFunc("POST /api/v2/cluster-groups/{id}/freeze", s.handleFreezeGroup)
	mux.HandleFunc("POST /api/v2/cluster-groups/{id}/drain", s.handleDrainGroup)
	mux.HandleFunc("POST /api/v2/cluster-groups/{id}/archive", s.handleArchiveGroup)
	// placement (唯一物理分配入口)
	mux.HandleFunc("GET /api/v2/placements", s.handleListPlacements)
	mux.HandleFunc("POST /api/v2/placement-previews", s.handlePreviewPlacement)
	mux.HandleFunc("POST /api/v2/placements/reserve", s.handleReservePlacement)
	mux.HandleFunc("POST /api/v2/placements/{id}/confirm", s.handleConfirmPlacement)
	mux.HandleFunc("POST /api/v2/placements/{id}/release", s.handleReleasePlacement)
}

func (s *Service) handleCreateCluster(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群管理权限")
		return
	}
	var req CreateClusterReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "请求参数格式错误")
		return
	}
	c, err := s.CreateCluster(req)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Service) handleListClusters(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.read"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群查看权限")
		return
	}
	var items []*Cluster
	s.store.View(func(st *state) {
		for _, c := range st.Clusters {
			cp := *c
			items = append(items, &cp)
		}
	})
	if items == nil {
		items = []*Cluster{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) handleGetCluster(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.read"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群查看权限")
		return
	}
	c := s.GetCluster(r.PathValue("id"))
	if c == nil {
		writeAPIErr(w, http.StatusNotFound, v21.CodeNotFound, "集群不存在")
		return
	}
	c.NodeRefs = nil // members served via Members()
	writeJSON(w, http.StatusOK, map[string]any{"cluster": c, "members": s.Members(c.ID)})
}

func (s *Service) handleJoinNodes(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群管理权限")
		return
	}
	var body struct {
		NodeIDs []string `json:"nodeIds"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	c, err := s.JoinNodes(r.PathValue("id"), body.NodeIDs)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Service) handleDrainNode(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群管理权限")
		return
	}
	var body struct {
		NodeID string `json:"nodeId"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	c, err := s.DrainNode(r.PathValue("id"), body.NodeID)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Service) handleLeaveNode(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群管理权限")
		return
	}
	var body struct {
		NodeID string `json:"nodeId"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	c, err := s.LeaveNode(r.PathValue("id"), body.NodeID)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Service) handleUpgradeCluster(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群管理权限")
		return
	}
	var body struct {
		Version string `json:"version"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	c, err := s.UpgradeCluster(r.PathValue("id"), body.Version)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Service) handleRetireCluster(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群管理权限")
		return
	}
	c, err := s.RetireCluster(r.PathValue("id"))
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Service) handleReconcileCluster(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.reconcile"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无核对权限")
		return
	}
	c, err := s.ReconcileCluster(r.PathValue("id"))
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Service) handlePreviewImpact(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.read"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群查看权限")
		return
	}
	var body struct {
		Action string `json:"action"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	writeJSON(w, http.StatusOK, s.PreviewImpact(r.PathValue("id"), body.Action))
}

func (s *Service) handleDetectDrift(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "cluster.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无集群管理权限")
		return
	}
	var body struct {
		Observed map[string][]string `json:"observed"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	drifted, err := s.DetectDrift(r.PathValue("id"), body.Observed)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"drifted": drifted, "cluster": s.GetCluster(r.PathValue("id"))})
}

func (s *Service) handleCreateGroup(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "clusterGroup.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无资源组管理权限")
		return
	}
	var body struct {
		ClusterID string   `json:"clusterId"`
		Name      string   `json:"name"`
		Purpose   string   `json:"purpose"`
		Isolation string   `json:"isolation"`
		TenantRef string   `json:"tenantRef"`
		Selector  []string `json:"selector"`
		Quota     int      `json:"quota"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "请求参数格式错误")
		return
	}
	g, err := s.CreateGroup(body.ClusterID, body.Name, body.Purpose, body.Isolation, body.TenantRef, body.Selector, body.Quota)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func (s *Service) handleListGroups(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "clusterGroup.read"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无资源组查看权限")
		return
	}
	var items []*Group
	s.store.View(func(st *state) {
		for _, g := range st.Groups {
			cp := *g
			items = append(items, &cp)
		}
	})
	if items == nil {
		items = []*Group{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) handleGetGroup(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "clusterGroup.read"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无资源组查看权限")
		return
	}
	g := s.GetGroup(r.PathValue("id"))
	if g == nil {
		writeAPIErr(w, http.StatusNotFound, v21.CodeNotFound, "资源组不存在")
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func (s *Service) handleGroupDevices(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "clusterGroup.read"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无资源组查看权限")
		return
	}
	id := r.PathValue("id")
	var members, candidates []string
	s.store.View(func(st *state) {
		for did, gd := range st.GroupDevices {
			if gd.ClusterGroupID == id && gd.State == GDassigned {
				members = append(members, did)
			}
		}
		candidates = s.Candidates(id)
	})
	if members == nil {
		members = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": members, "candidates": candidates})
}

func (s *Service) handleAssignDevices(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "clusterGroup.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无资源组管理权限")
		return
	}
	var body struct {
		DeviceIDs []string `json:"deviceIds"`
		From      string   `json:"from"`
		To        string   `json:"to"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	results, err := s.AssignDevices(r.PathValue("id"), body.DeviceIDs, body.From, body.To)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": results})
}

func (s *Service) handleUnassignDevices(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "clusterGroup.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无资源组管理权限")
		return
	}
	var body struct {
		DeviceIDs []string `json:"deviceIds"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	results, err := s.UnassignDevices(r.PathValue("id"), body.DeviceIDs)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": results})
}

func (s *Service) handleFreezeGroup(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "clusterGroup.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无资源组管理权限")
		return
	}
	g, err := s.FreezeGroup(r.PathValue("id"))
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func (s *Service) handleDrainGroup(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "clusterGroup.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无资源组管理权限")
		return
	}
	g, err := s.DrainGroup(r.PathValue("id"))
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func (s *Service) handleArchiveGroup(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "clusterGroup.manage"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无资源组管理权限")
		return
	}
	g, err := s.ArchiveGroup(r.PathValue("id"))
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func (s *Service) handleListPlacements(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "placement.read"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无分配查看权限")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": s.ListPlacements()})
}

func (s *Service) handlePreviewPlacement(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "placement.preview"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无分配预览权限")
		return
	}
	var req PlacementPreviewReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "请求参数格式错误")
		return
	}
	writeJSON(w, http.StatusOK, s.Preview(req))
}

func (s *Service) handleReservePlacement(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "placement.reserve"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无分配预占权限")
		return
	}
	var req PlacementPreviewReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeAPIErr(w, http.StatusUnprocessableEntity, v21.CodeInvalidArgument, "请求参数格式错误")
		return
	}
	ps, prev, err := s.ReservePlacement(req)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"placements": ps, "preview": prev})
}

func (s *Service) handleConfirmPlacement(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "placement.reserve"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无分配确认权限")
		return
	}
	p, err := s.ConfirmPlacement(r.PathValue("id"))
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Service) handleReleasePlacement(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(r, "placement.reserve"); !ok {
		writeAPIErr(w, http.StatusUnauthorized, v21.CodeUnauthenticated, "未登录或无分配释放权限")
		return
	}
	var body struct {
		Confirmed bool   `json:"confirmed"`
		Receipt   string `json:"receipt"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	p, err := s.ReleasePlacement(r.PathValue("id"), body.Confirmed, body.Receipt)
	if err != nil {
		writeClustersErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}
