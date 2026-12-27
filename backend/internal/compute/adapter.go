package compute

import (
	"fmt"
	"math"
	"math/rand"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// Provider abstracts S01 Compute Resource Hub operations.
// Currently backed by MockProvider; later replaceable by Kubernetes / Resource Hub OpenAPI adapter.
type Provider interface {
	TestConnection(cfg domain.AdapterConfig) (map[string]any, error)
	SyncResources() (map[string]any, error)
	AllocateDeployment(poolID string, cards int, deployName string) (clusterID, clusterName, nodeName string, err error)
	ReleaseDeployment(poolID string, cards int) error
	IsolateNode(nodeID string) error
	RecoverNode(nodeID string) error
	TickTelemetry()
}

type MockProvider struct {
	st *store.Store
}

func NewMockProvider(st *store.Store) *MockProvider {
	return &MockProvider{st: st}
}

func (m *MockProvider) TestConnection(cfg domain.AdapterConfig) (map[string]any, error) {
	if cfg.BaseURL == "" {
		return nil, fmt.Errorf("平台地址不能为空")
	}
	var clusters, nodes, pools int
	m.st.Read(func(st *store.State) {
		clusters = len(st.Clusters)
		nodes = len(st.Nodes)
		pools = len(st.Pools)
	})
	return map[string]any{
		"ok":        true,
		"provider":  cfg.ProviderType,
		"version":   cfg.Version,
		"latencyMs": 14 + rand.Intn(18),
		"summary":   fmt.Sprintf("集群 %d 个 · 节点 %d 台 · 资源池 %d 个", clusters, nodes, pools),
	}, nil
}

func (m *MockProvider) SyncResources() (map[string]any, error) {
	now := domain.NowTimeStr()
	var gpuTotal, npuTotal, clusterCount int
	err := m.st.Mutate(func(st *store.State) error {
		st.AdapterConfig.LastSyncAt = now
		st.AdapterConfig.Status = "healthy"
		for i := range st.SyncTasks {
			st.SyncTasks[i].LastRunAt = now
			st.SyncTasks[i].Status = "success"
		}
		for i := range st.Clusters {
			gpuTotal += st.Clusters[i].GPUTotal
			npuTotal += st.Clusters[i].NPUTotal
		}
		clusterCount = len(st.Clusters)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"syncedAt": now,
		"clusters": clusterCount,
		"gpuTotal": gpuTotal,
		"npuTotal": npuTotal,
	}, nil
}

func (m *MockProvider) AllocateDeployment(poolID string, cards int, deployName string) (string, string, string, error) {
	var clusterID, clusterName, nodeName string
	err := m.st.Mutate(func(st *store.State) error {
		var pool *domain.ResourcePool
		for i := range st.Pools {
			if st.Pools[i].ID == poolID || st.Pools[i].Name == poolID {
				pool = &st.Pools[i]
				break
			}
		}
		if pool == nil && len(st.Pools) > 0 {
			pool = &st.Pools[0]
		}
		if pool == nil {
			return fmt.Errorf("未找到可用资源池")
		}
		if pool.AvailCards < cards {
			return fmt.Errorf("资源池「%s」可用算力不足（需要 %d 卡，可用 %d 卡）", pool.Name, cards, pool.AvailCards)
		}
		pool.UsedCards += cards
		pool.AvailCards -= cards

		for i := range st.Clusters {
			if st.Clusters[i].PoolID == pool.ID {
				clusterID = st.Clusters[i].ID
				clusterName = st.Clusters[i].Name
				st.Clusters[i].GPUUsed = min(st.Clusters[i].GPUTotal, st.Clusters[i].GPUUsed+cards)
				if st.Clusters[i].GPUTotal > 0 {
					st.Clusters[i].UsedRatio = math.Round(float64(st.Clusters[i].GPUUsed)/float64(st.Clusters[i].GPUTotal)*100) / 100
				}
				break
			}
		}
		nodeName = "auto-node-01"
		for i := range st.Nodes {
			if st.Nodes[i].ClusterID == clusterID && (st.Nodes[i].Status == "idle" || st.Nodes[i].Status == "busy") {
				nodeName = st.Nodes[i].Name
				if st.Nodes[i].Status == "idle" {
					st.Nodes[i].Status = "busy"
					st.Nodes[i].Deployment = deployName
					st.Nodes[i].GPUUtil = 0.72
					st.Nodes[i].VRAMUtil = 0.68
				}
				break
			}
		}
		return nil
	})
	return clusterID, clusterName, nodeName, err
}

func (m *MockProvider) ReleaseDeployment(poolID string, cards int) error {
	return m.st.Mutate(func(st *store.State) error {
		for i := range st.Pools {
			if st.Pools[i].ID == poolID {
				st.Pools[i].UsedCards = max(0, st.Pools[i].UsedCards-cards)
				st.Pools[i].AvailCards = min(st.Pools[i].TotalCards, st.Pools[i].AvailCards+cards)
				break
			}
		}
		return nil
	})
}

func (m *MockProvider) IsolateNode(nodeID string) error {
	return m.st.Mutate(func(st *store.State) error {
		for i := range st.Nodes {
			if st.Nodes[i].ID == nodeID {
				st.Nodes[i].Status = "isolated"
				st.Nodes[i].GPUUtil = 0
				st.Nodes[i].VRAMUtil = 0
				st.Nodes[i].Deployment = "已隔离"
				return nil
			}
		}
		return fmt.Errorf("节点不存在: %s", nodeID)
	})
}

func (m *MockProvider) RecoverNode(nodeID string) error {
	return m.st.Mutate(func(st *store.State) error {
		for i := range st.Nodes {
			if st.Nodes[i].ID == nodeID {
				st.Nodes[i].Status = "idle"
				st.Nodes[i].GPUUtil = 0.08
				st.Nodes[i].VRAMUtil = 0.12
				st.Nodes[i].TempC = 45
				st.Nodes[i].Deployment = "-"
				return nil
			}
		}
		return fmt.Errorf("节点不存在: %s", nodeID)
	})
}

func (m *MockProvider) TickTelemetry() {
	m.st.MutateNoFlush(func(st *store.State) {
		for i := range st.Nodes {
			if st.Nodes[i].Status == "busy" {
				delta := (rand.Float64() - 0.5) * 0.04
				st.Nodes[i].GPUUtil = math.Min(0.98, math.Max(0.35, math.Round((st.Nodes[i].GPUUtil+delta)*100)/100))
				st.Nodes[i].TempC = 55 + int(st.Nodes[i].GPUUtil*28)
			}
		}
		for i := range st.Capacity {
			delta := (rand.Float64() - 0.49) * 0.025
			st.Capacity[i].Util = math.Min(0.99, math.Max(0.22, math.Round((st.Capacity[i].Util+delta)*100)/100))
			st.Capacity[i].UsedTPS = int(float64(st.Capacity[i].TotalTPS) * st.Capacity[i].Util)
			st.Capacity[i].AvailTPS = max(0, st.Capacity[i].TotalTPS-st.Capacity[i].UsedTPS-st.Capacity[i].ReservedTPS)
		}
		for i := range st.Endpoints {
			st.Endpoints[i].LastHealthCheck = time.Now().Format("15:04:05")
		}
	})
}
