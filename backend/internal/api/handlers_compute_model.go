package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/metering"
	"token-factory/internal/store"
)

// ============ S01 Compute Resource Access ============

func (s *Server) handleComputeOverview(w http.ResponseWriter, r *http.Request) {
	var resp map[string]any
	s.st.Read(func(st *store.State) {
		var gpuTotal, npuTotal, availCards, totalNodes, errNodes int
		var utilSum float64
		for _, c := range st.Clusters {
			gpuTotal += c.GPUTotal
			npuTotal += c.NPUTotal
			totalNodes += c.NodeCount
			utilSum += c.UsedRatio
		}
		for _, p := range st.Pools {
			availCards += p.AvailCards
		}
		for _, n := range st.Nodes {
			if n.Status == "error" || n.Status == "isolated" {
				errNodes++
			}
		}
		avgUtil := 0.0
		if len(st.Clusters) > 0 {
			avgUtil = math.Round(utilSum/float64(len(st.Clusters))*1000) / 10
		}
		cfg := st.AdapterConfig
		if cfg.SecretKey != "" {
			cfg.SecretKey = "••••••••••••••••"
		}
		resp = map[string]any{
			"kpi": map[string]any{
				"clusterCount": len(st.Clusters),
				"gpuTotal":     gpuTotal,
				"npuTotal":     npuTotal,
				"avgUtil":      avgUtil,
				"availCards":   availCards,
				"totalNodes":   totalNodes,
				"errNodes":     errNodes,
			},
			"clusters":  st.Clusters,
			"pools":     st.Pools,
			"nodes":     st.Nodes,
			"adapter":   cfg,
			"syncTasks": st.SyncTasks,
		}
	})
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleComputeSync(w http.ResponseWriter, r *http.Request) {
	res, err := s.compute.SyncResources()
	if err != nil {
		writeFailure(w, http.StatusInternalServerError, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "同步算力底座资源", "Resource Adapter", r.RemoteAddr, "成功", nil, res); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleUpdateAdapter(w http.ResponseWriter, r *http.Request) {
	var req domain.AdapterConfig
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	err := s.st.Mutate(func(st *store.State) error {
		if req.ProviderType != "" {
			st.AdapterConfig.ProviderType = req.ProviderType
		}
		if req.BaseURL != "" {
			st.AdapterConfig.BaseURL = req.BaseURL
		}
		if req.AccessKey != "" {
			st.AdapterConfig.AccessKey = req.AccessKey
		}
		if req.SecretKey != "" && !strings.Contains(req.SecretKey, "••") {
			st.AdapterConfig.SecretKey = req.SecretKey
		}
		if req.Version != "" {
			st.AdapterConfig.Version = req.Version
		}
		if req.SyncInterval > 0 {
			st.AdapterConfig.SyncInterval = req.SyncInterval
		}
		if req.TimeoutSec > 0 {
			st.AdapterConfig.TimeoutSec = req.TimeoutSec
		}
		st.AdapterConfig.RetryCount = req.RetryCount
		return nil
	})
	if err != nil {
		writeFailure(w, http.StatusInternalServerError, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "更新算力底座连接配置", req.BaseURL, r.RemoteAddr, "成功", nil, nil); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTestAdapter(w http.ResponseWriter, r *http.Request) {
	var req domain.AdapterConfig
	_ = json.NewDecoder(r.Body).Decode(&req)
	if req.BaseURL == "" {
		s.st.Read(func(st *store.State) { req = st.AdapterConfig })
	}
	res, err := s.compute.TestConnection(req)
	if err != nil {
		writeFailure(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleUpdatePool(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req domain.ResourcePool
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Pools {
			if st.Pools[i].ID == id {
				if req.Name != "" {
					st.Pools[i].Name = req.Name
				}
				if req.Type != "" {
					st.Pools[i].Type = req.Type
				}
				if req.TenantName != "" {
					st.Pools[i].TenantName = req.TenantName
				}
				if req.SLA != "" {
					st.Pools[i].SLA = req.SLA
				}
				if req.TotalCards > 0 {
					st.Pools[i].TotalCards = req.TotalCards
					st.Pools[i].AvailCards = max(0, st.Pools[i].TotalCards-st.Pools[i].UsedCards)
				}
				st.Pools[i].AllowIdleBatch = req.AllowIdleBatch
				return nil
			}
		}
		return fmt.Errorf("资源池不存在: %s", id)
	})
	if err != nil {
		writeFailure(w, http.StatusNotFound, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "修改资源池配置", id, r.RemoteAddr, "成功", nil, req); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleIsolateNode(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.compute.IsolateNode(id); err != nil {
		writeFailure(w, http.StatusNotFound, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "隔离计算节点", id, r.RemoteAddr, "成功", nil, nil); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRecoverNode(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.compute.RecoverNode(id); err != nil {
		writeFailure(w, http.StatusNotFound, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "恢复计算节点", id, r.RemoteAddr, "成功", nil, nil); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ============ S02 Model Factory ============

func (s *Server) handleListModels(w http.ResponseWriter, r *http.Request) {
	var models []domain.Model
	var tokenizers []domain.Tokenizer
	s.st.Read(func(st *store.State) {
		models = append([]domain.Model(nil), st.Models...)
		tokenizers = append([]domain.Tokenizer(nil), st.Tokenizers...)
	})
	writeJSON(w, http.StatusOK, map[string]any{"models": models, "tokenizers": tokenizers})
}

func (s *Server) handleCreateModel(w http.ResponseWriter, r *http.Request) {
	var req domain.Model
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		writeError(w, http.StatusBadRequest, "模型名称不能为空")
		return
	}
	req.ID = auth.RandomID("m")
	if req.Version == "" {
		req.Version = "v1.0"
	}
	if req.Source == "" {
		req.Source = "开源"
	}
	if req.Status == "" {
		req.Status = "verified"
	}
	if req.Modal == "" {
		req.Modal = "文本"
	}
	req.CreatedAt = domain.NowDateStr()
	if err := s.st.Mutate(func(st *store.State) error {
		st.Models = append([]domain.Model{req}, st.Models...)
		return nil
	}); err != nil {
		writeFailure(w, 503, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "注册模型", req.Name, r.RemoteAddr, "成功", nil, req); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusCreated, req)
}

func (s *Server) handleListTokenizers(w http.ResponseWriter, r *http.Request) {
	var list []domain.Tokenizer
	s.st.Read(func(st *store.State) {
		list = append([]domain.Tokenizer(nil), st.Tokenizers...)
	})
	writeJSON(w, http.StatusOK, map[string]any{"tokenizers": list})
}

func (s *Server) handleUpdateTokenizer(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req domain.Tokenizer
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Tokenizers {
			if st.Tokenizers[i].ID == id {
				if req.Version != "" {
					st.Tokenizers[i].Version = req.Version
				}
				if req.MeteringRule != "" {
					st.Tokenizers[i].MeteringRule = req.MeteringRule
				}
				if req.SpecialTokenStr != "" {
					st.Tokenizers[i].SpecialTokenStr = req.SpecialTokenStr
				}
				if req.DeviationThresh > 0 {
					st.Tokenizers[i].DeviationThresh = req.DeviationThresh
				}
				return nil
			}
		}
		return fmt.Errorf("Tokenizer 不存在")
	})
	if err != nil {
		writeFailure(w, http.StatusNotFound, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleCalcTokens(w http.ResponseWriter, r *http.Request) {
	var req struct {
		TokenizerID string `json:"tokenizerId"`
		Text        string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	inTok := metering.EstimateTokens(req.Text)
	chars := len([]rune(req.Text))
	ratio := 0.0
	if chars > 0 {
		ratio = math.Round(float64(inTok)/float64(chars)*100) / 100
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"tokenizerId":     req.TokenizerID,
		"inputTokens":     inTok,
		"estimatedOutput": int64(math.Round(float64(inTok) * 1.8)),
		"charCount":       chars,
		"ratio":           ratio,
	})
}

func (s *Server) handleListDeployments(w http.ResponseWriter, r *http.Request) {
	var list []domain.Deployment
	s.st.Read(func(st *store.State) {
		list = append([]domain.Deployment(nil), st.Deployments...)
	})
	writeJSON(w, http.StatusOK, map[string]any{"deployments": list})
}

func (s *Server) handleCreateDeployment(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ModelID   string `json:"modelId"`
		Engine    string `json:"engine"`
		Image     string `json:"image"`
		Quant     string `json:"quant"`
		TP        int    `json:"tp"`
		PP        int    `json:"pp"`
		GPUModel  string `json:"gpuModel"`
		GPUCount  int    `json:"gpuCount"`
		PoolID    string `json:"poolId"`
		Replicas  int    `json:"replicas"`
		AutoScale bool   `json:"autoScale"`
		Owner     string `json:"owner"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	if req.GPUCount <= 0 {
		req.GPUCount = 8
	}
	if req.Replicas <= 0 {
		req.Replicas = 1
	}
	if req.TP <= 0 {
		req.TP = req.GPUCount
	}
	if req.PP <= 0 {
		req.PP = 1
	}
	if req.Engine == "" {
		req.Engine = "vLLM 0.7.3"
	}
	if req.GPUModel == "" {
		req.GPUModel = "H20"
	}
	if req.Owner == "" {
		req.Owner = "平台自营"
	}

	var model domain.Model
	found := false
	s.st.Read(func(st *store.State) {
		for _, m := range st.Models {
			if m.ID == req.ModelID || m.Name == req.ModelID {
				model = m
				found = true
				break
			}
		}
	})
	if !found {
		writeError(w, http.StatusNotFound, "模型不存在")
		return
	}

	totalCards := req.GPUCount * req.Replicas
	clusterID, clusterName, nodeName, err := s.compute.AllocateDeployment(req.PoolID, totalCards, strings.ToLower(model.Name))
	if err != nil {
		writeFailure(w, http.StatusConflict, err)
		return
	}

	dep := domain.Deployment{
		ID:         auth.RandomID("dep"),
		ModelID:    model.ID,
		ModelName:  model.Name,
		Version:    model.Version,
		Engine:     req.Engine,
		Image:      req.Image,
		ClusterID:  clusterID,
		Cluster:    clusterName,
		PoolID:     req.PoolID,
		NodeName:   nodeName,
		GPUSpec:    fmt.Sprintf("%s ×%d", req.GPUModel, req.GPUCount),
		GPUCount:   req.GPUCount,
		TP:         req.TP,
		PP:         req.PP,
		Quant:      req.Quant,
		Replicas:   req.Replicas,
		AutoScale:  req.AutoScale,
		Status:     "deploying",
		CreatedAt:  time.Now().Format("2006-01-02 15:04"),
		EndpointID: "-",
		Owner:      req.Owner,
		Logs: []string{
			fmt.Sprintf("[%s] Submitting deploy request to Mock Resource Hub...", domain.NowTimeStr()),
			fmt.Sprintf("[%s] Resource allocated: %s / %s (%s ×%d)", domain.NowTimeStr(), clusterName, nodeName, req.GPUModel, totalCards),
			fmt.Sprintf("[%s] Container started with %s, loading weights...", domain.NowTimeStr(), req.Engine),
		},
	}
	if err := s.st.Mutate(func(st *store.State) error {
		st.Deployments = append([]domain.Deployment{dep}, st.Deployments...)
		return nil
	}); err != nil {
		writeFailure(w, 503, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "模型部署", fmt.Sprintf("%s → %s", model.Name, clusterName), r.RemoteAddr, "进行中", nil, dep); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusCreated, dep)
}

func (s *Server) handleScaleDeployment(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req struct {
		Replicas int `json:"replicas"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Replicas < 1 || req.Replicas > 32 {
		writeError(w, http.StatusBadRequest, "副本数需在 1~32 之间")
		return
	}
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Deployments {
			if st.Deployments[i].ID == id {
				st.Deployments[i].Replicas = req.Replicas
				st.Deployments[i].Logs = append(st.Deployments[i].Logs, fmt.Sprintf("[%s] Scaled replicas to %d", domain.NowTimeStr(), req.Replicas))
				return nil
			}
		}
		return fmt.Errorf("部署不存在")
	})
	if err != nil {
		writeFailure(w, http.StatusNotFound, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "部署扩缩容", fmt.Sprintf("%s -> %d 副本", id, req.Replicas), r.RemoteAddr, "成功", nil, req); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleOfflineDeployment(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var poolID string
	var releaseCards int
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Deployments {
			if st.Deployments[i].ID == id {
				st.Deployments[i].Status = "stopped"
				poolID = st.Deployments[i].PoolID
				releaseCards = st.Deployments[i].GPUCount * st.Deployments[i].Replicas
				st.Deployments[i].Logs = append(st.Deployments[i].Logs, fmt.Sprintf("[%s] Deployment stopped & resources released", domain.NowTimeStr()))
				return nil
			}
		}
		return fmt.Errorf("部署不存在")
	})
	if err != nil {
		writeFailure(w, http.StatusNotFound, err)
		return
	}
	if poolID != "" && releaseCards > 0 {
		if err := s.compute.ReleaseDeployment(poolID, releaseCards); err != nil {
			writeFailure(w, 503, err)
			return
		}
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "下线模型部署", id, r.RemoteAddr, "成功", nil, nil); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListEndpoints(w http.ResponseWriter, r *http.Request) {
	type epView struct {
		domain.Endpoint
		Products []string `json:"products"`
	}
	var list []epView
	s.st.Read(func(st *store.State) {
		for _, ep := range st.Endpoints {
			epCopy := ep
			epCopy.Upstream.HasAPIKey = ep.Upstream.APIKey != ""
			epCopy.Upstream.APIKey = "" // never expose upstream secret to frontend
			var prods []string
			for _, p := range st.Products {
				for _, eid := range p.EndpointIDs {
					if eid == ep.ID {
						prods = append(prods, p.Name)
						break
					}
				}
			}
			list = append(list, epView{Endpoint: epCopy, Products: prods})
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"endpoints": list})
}

func (s *Server) handleCreateEndpoint(w http.ResponseWriter, r *http.Request) {
	var req struct {
		DeploymentID   string                `json:"deploymentId"`
		Name           string                `json:"name"`
		Protocol       string                `json:"protocol"`
		URL            string                `json:"url"`
		MaxQPS         int                   `json:"maxQps"`
		MaxConcurrency int                   `json:"maxConcurrency"`
		Upstream       domain.UpstreamConfig `json:"upstream"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		writeError(w, http.StatusBadRequest, "Endpoint 名称不能为空")
		return
	}
	if req.Protocol == "" {
		req.Protocol = "OpenAI-compatible"
	}
	if req.MaxQPS <= 0 {
		req.MaxQPS = 40
	}
	if req.MaxConcurrency <= 0 {
		req.MaxConcurrency = 64
	}
	if req.Upstream.Mode == "" {
		req.Upstream.Mode = "mock"
	}
	if req.Upstream.TimeoutSec <= 0 {
		req.Upstream.TimeoutSec = 60
	}

	var created domain.Endpoint
	err := s.st.Mutate(func(st *store.State) error {
		var dep *domain.Deployment
		for i := range st.Deployments {
			if st.Deployments[i].ID == req.DeploymentID {
				dep = &st.Deployments[i]
				break
			}
		}
		modelID, modelName, ver, poolID, poolName := "m-qw3-72", "Qwen3-72B", "v3.0", "pool-prod", "生产资源池"
		if dep != nil {
			modelID = dep.ModelID
			modelName = dep.ModelName
			ver = dep.Version
			poolID = dep.PoolID
			for _, p := range st.Pools {
				if p.ID == poolID {
					poolName = p.Name
					break
				}
			}
		}
		epID := "ep-" + strings.ToLower(strings.ReplaceAll(req.Name, " ", "-"))
		if req.URL == "" {
			req.URL = "https://infer.resource-hub.internal/v1/" + epID
		}
		created = domain.Endpoint{
			ID: epID, Name: req.Name, DeploymentID: req.DeploymentID,
			ModelID: modelID, ModelName: modelName, Version: ver,
			URL: req.URL, Protocol: req.Protocol, Status: "healthy",
			QPS: 0, MaxQPS: req.MaxQPS, MaxConcurrency: req.MaxConcurrency,
			TTFT: 0.25, TPS: 60.0, P95: 1.2, ErrRate: 0.0,
			PoolID: poolID, PoolName: poolName, Published: true,
			Upstream: req.Upstream, LastHealthCheck: domain.NowTimeStr(),
			Availability24h: 100.0, UnitCostPer1M: 1.2,
		}
		st.Endpoints = append([]domain.Endpoint{created}, st.Endpoints...)
		st.Capacity = append(st.Capacity, domain.CapacityRecord{
			EndpointID: epID, ModelName: modelName, PoolName: poolName,
			TotalTPS: req.MaxQPS * 60, UsedTPS: 0, ReservedTPS: 0, AvailTPS: req.MaxQPS * 60,
			Unit: "Tokens/s", Util: 0.05, TTFT: 0.25, OnlineMode: "实时", BaselineNote: "新发布基线",
		})
		if dep != nil {
			dep.EndpointID = epID
		}
		return nil
	})
	if err != nil {
		writeFailure(w, http.StatusInternalServerError, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "发布 Endpoint", created.Name, r.RemoteAddr, "成功", nil, nil); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

// handleUpdateEndpointUpstream allows configuring real OpenAI-compatible upstream (baseUrl, apiKey, upstreamModel) per Endpoint!
func (s *Server) handleUpdateEndpointUpstream(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req domain.UpstreamConfig
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	if req.Mode != "mock" && req.Mode != "openai_compat" {
		writeError(w, http.StatusBadRequest, "mode 必须为 mock 或 openai_compat")
		return
	}
	if req.Mode == "openai_compat" && strings.TrimSpace(req.BaseURL) == "" {
		writeError(w, http.StatusBadRequest, "openai_compat 模式必须填写 Base URL")
		return
	}
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Endpoints {
			if st.Endpoints[i].ID == id {
				st.Endpoints[i].Upstream.Mode = req.Mode
				st.Endpoints[i].Upstream.BaseURL = strings.TrimSpace(req.BaseURL)
				st.Endpoints[i].Upstream.UpstreamModel = strings.TrimSpace(req.UpstreamModel)
				if req.APIKey != "" && !strings.Contains(req.APIKey, "••") {
					st.Endpoints[i].Upstream.APIKey = req.APIKey
				}
				if req.TimeoutSec > 0 {
					st.Endpoints[i].Upstream.TimeoutSec = req.TimeoutSec
				}
				return nil
			}
		}
		return fmt.Errorf("Endpoint 不存在: %s", id)
	})
	if err != nil {
		writeFailure(w, http.StatusNotFound, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "配置上游推理端点", fmt.Sprintf("%s (%s %s)", id, req.Mode, req.BaseURL), r.RemoteAddr, "成功", nil, nil); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleHealthCheckEndpoint(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var ep domain.Endpoint
	found := false
	s.st.Read(func(st *store.State) {
		for _, e := range st.Endpoints {
			if e.ID == id {
				ep = e
				found = true
				break
			}
		}
	})
	if !found {
		writeError(w, http.StatusNotFound, "Endpoint 不存在")
		return
	}
	healthy := true
	detail := "Mock 健康探测通过"
	if ep.Upstream.Mode == "openai_compat" && ep.Upstream.BaseURL != "" {
		client := &http.Client{Timeout: 8 * time.Second}
		hreq, _ := http.NewRequest(http.MethodGet, strings.TrimRight(ep.Upstream.BaseURL, "/")+"/models", nil)
		if ep.Upstream.APIKey != "" {
			hreq.Header.Set("Authorization", "Bearer "+ep.Upstream.APIKey)
		}
		resp, err := client.Do(hreq)
		if err != nil {
			healthy = false
			detail = "上游连接失败: " + err.Error()
		} else {
			_ = resp.Body.Close()
			if resp.StatusCode >= 400 {
				healthy = false
				detail = fmt.Sprintf("上游返回 HTTP %d", resp.StatusCode)
			} else {
				detail = fmt.Sprintf("上游 OpenAI-compatible 端点连通正常 (HTTP %d)", resp.StatusCode)
			}
		}
	}
	if err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Endpoints {
			if st.Endpoints[i].ID == id {
				st.Endpoints[i].LastHealthCheck = domain.NowTimeStr()
				if healthy {
					st.Endpoints[i].Status = "healthy"
					st.Endpoints[i].HealthFailCount = 0
					st.Endpoints[i].CircuitOpen = false
				} else {
					st.Endpoints[i].HealthFailCount++
					st.Endpoints[i].Status = "degraded"
				}
			}
		}
		return nil
	}); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"healthy": healthy, "detail": detail})
}

func (s *Server) handleResetCircuit(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Endpoints {
			if st.Endpoints[i].ID == id {
				st.Endpoints[i].CircuitOpen = false
				st.Endpoints[i].HealthFailCount = 0
				st.Endpoints[i].Status = "healthy"
				st.Endpoints[i].ErrRate = 0.05
				return nil
			}
		}
		return fmt.Errorf("Endpoint 不存在")
	})
	if err != nil {
		writeFailure(w, http.StatusNotFound, err)
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	if err := s.recordAudit(c.DisplayName, "", "管理员操作", "重置熔断状态", id, r.RemoteAddr, "成功", nil, nil); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTogglePublishEndpoint(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req struct {
		Published bool `json:"published"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Endpoints {
			if st.Endpoints[i].ID == id {
				st.Endpoints[i].Published = req.Published
				if !req.Published {
					st.Endpoints[i].Status = "offline"
				} else {
					st.Endpoints[i].Status = "healthy"
				}
				return nil
			}
		}
		return fmt.Errorf("Endpoint 不存在")
	})
	if err != nil {
		writeFailure(w, http.StatusNotFound, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTestEndpoint(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req struct {
		Prompt      string   `json:"prompt"`
		Stream      bool     `json:"stream"`
		Temperature *float64 `json:"temperature"`
		MaxTokens   int      `json:"maxTokens"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	if req.Prompt == "" {
		req.Prompt = "用三句话说明什么是 Token 工厂。"
	}
	chatReq := gateway.ChatCompletionRequest{
		Model:       id,
		Messages:    []gateway.ChatMessage{{Role: "user", Content: req.Prompt}},
		Stream:      req.Stream,
		Temperature: req.Temperature,
		MaxTokens:   req.MaxTokens,
	}
	b, _ := json.Marshal(chatReq)
	r.Body = io.NopCloser(bytes.NewReader(b))
	s.gw.ServeChatCompletion(w, r, nil, nil, true)
}

func (s *Server) handleListEvals(w http.ResponseWriter, r *http.Request) {
	var list []domain.EvalReport
	s.st.Read(func(st *store.State) {
		list = append([]domain.EvalReport(nil), st.Evals...)
	})
	writeJSON(w, http.StatusOK, map[string]any{"evals": list})
}

func (s *Server) handleCreateEval(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ModelID     string `json:"modelId"`
		Type        string `json:"type"`
		Concurrency int    `json:"concurrency"`
		InLen       string `json:"inLen"`
		OutLen      string `json:"outLen"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	if req.Concurrency <= 0 {
		req.Concurrency = 64
	}
	if req.Type == "" {
		req.Type = "性能压测"
	}
	if req.InLen == "" {
		req.InLen = "2K"
	}
	if req.OutLen == "" {
		req.OutLen = "1K"
	}
	var report domain.EvalReport
	if err := s.st.Mutate(func(st *store.State) error {
		modelName, ver := "Qwen3-72B", "v3.0"
		for _, m := range st.Models {
			if m.ID == req.ModelID || m.Name == req.ModelID {
				modelName = m.Name
				ver = m.Version
				break
			}
		}
		report = domain.EvalReport{
			ID: auth.RandomID("ev"), ModelID: req.ModelID, ModelName: modelName, Version: ver,
			Type: req.Type, Concurrency: req.Concurrency, InLen: req.InLen, OutLen: req.OutLen,
			TTFT: 0.24, TPS: 58.4, Throughput: req.Concurrency * 52, ErrRate: 0.06,
			QualityScore: 85.2, UnitCostPer1M: 1.28, Date: domain.NowDateStr(), Result: "pass",
		}
		st.Evals = append([]domain.EvalReport{report}, st.Evals...)
		return nil
	}); err != nil {
		writeFailure(w, 503, err)
		return
	}
	writeJSON(w, http.StatusCreated, report)
}
