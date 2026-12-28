package compute

import (
	"errors"
	"fmt"
	"math"
	"math/rand"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// ErrPlacementRequired is returned by the legacy AllocateDeployment write path:
// the switched scope must allocate through the Placement entrypoint (唯一物理分配
// 入口), never by independently deducting pool cards (06-delivery §1; C track
// rejects the bypass). The old read/telemetry surface stays compatible.
var ErrPlacementRequired = errors.New("compute: 旧分配写路径已切换，须经 Placement 物理分配（clusters/placements 唯一入口）")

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
	// Switched write path: allocation must go through clusters.Placement (the
	// unique physical allocation entrypoint). The legacy pool-card deduction is a
	// bypass and is rejected (C track). Read surface (TestConnection/SyncResources/
	// telemetry) and node isolation remain compatible.
	_ = poolID
	_ = cards
	_ = deployName
	return "", "", "", ErrPlacementRequired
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
