package store

import (
	"token-factory/internal/auth"
	"token-factory/internal/domain"
)

const (
	DemoGuosenAPIKey = "sk-tf-demo-guosen-8f3a9b2c1d4e5f6a91c"
	DemoCMBAPIKey    = "sk-tf-demo-cmb-2c7e4a8b9d1f3e57b2e"
	DemoEmbedAPIKey  = "sk-tf-demo-embed-6b1d3f5a7c9e2a7f32"
)

func DefaultSeedState() *State {
	nowTime := domain.NowTimeStr()
	nowDateTime := domain.NowDateTimeStr()

	return &State{
		Users: []domain.User{
			{
				ID:           "usr-ops-1",
				Username:     "admin",
				PasswordHash: auth.HashPassword("admin123"),
				DisplayName:  "王芳",
				Email:        "wangfang@token-factory.local",
				Role:         domain.RolePlatformAdmin,
				TenantName:   "平台运营",
				Avatar:       "王",
				Status:       "active",
			},
			{
				ID:           "usr-ent-gx",
				Username:     "guosen",
				PasswordHash: auth.HashPassword("guosen123"),
				DisplayName:  "张明远",
				Email:        "zhangmy@guosen.com.cn",
				Role:         domain.RoleEnterpriseAdmin,
				TenantID:     "t-gx",
				TenantName:   "国信证券",
				Avatar:       "张",
				Status:       "active",
			},
			{
				ID:           "usr-ent-cmb",
				Username:     "cmb",
				PasswordHash: auth.HashPassword("cmb123"),
				DisplayName:  "李思涵",
				Email:        "lish@cmbchina.com",
				Role:         domain.RoleEnterpriseAdmin,
				TenantID:     "t-cmb",
				TenantName:   "招商银行",
				Avatar:       "李",
				Status:       "active",
			},
		},

		AdapterConfig: domain.AdapterConfig{
			ProviderType: "mock",
			BaseURL:      "https://openapi.resource-hub.example/v2",
			AccessKey:    "AKIA**************8F2A",
			SecretKey:    "demo-secret-key",
			Version:      "v2.4.1",
			SyncInterval: 300,
			TimeoutSec:   30,
			RetryCount:   3,
			Status:       "healthy",
			LastSyncAt:   nowTime,
		},

		SyncTasks: []domain.SyncTask{
			{ID: "sync-1", Name: "集群与节点同步", Schedule: "每 5 分钟", LastRunAt: nowTime, Duration: "1.2s", Status: "success"},
			{ID: "sync-2", Name: "GPU/NPU 指标采集", Schedule: "每 1 分钟", LastRunAt: nowTime, Duration: "0.8s", Status: "success"},
			{ID: "sync-3", Name: "部署状态同步", Schedule: "事件驱动", LastRunAt: "17:40:12", Duration: "0.3s", Status: "success"},
			{ID: "sync-4", Name: "资源成本采集", Schedule: "每小时", LastRunAt: "19:00:00", Duration: "2.4s", Status: "success"},
		},

		Clusters: []domain.Cluster{
			{ID: "cls-hz-01", Name: "杭州·异构集群A", Region: "华东-杭州", Status: "healthy", GPUType: "H20", GPUTotal: 64, GPUUsed: 52, NPUType: "昆仑芯", NPUTotal: 32, NPUUsed: 26, UsedRatio: 0.82, CPU: "1024C", Memory: "8TB", NodeCount: 16, PoolID: "pool-prod", PoolName: "生产资源池", PowerKW: 412.6, GPUHourlyCost: 42.8},
			{ID: "cls-bj-01", Name: "北京·异构集群B", Region: "华北-北京", Status: "healthy", GPUType: "H20", GPUTotal: 32, GPUUsed: 22, NPUType: "昆仑芯", NPUTotal: 0, NPUUsed: 0, UsedRatio: 0.64, CPU: "512C", Memory: "4TB", NodeCount: 8, PoolID: "pool-prod", PoolName: "生产资源池", PowerKW: 198.4, GPUHourlyCost: 42.8},
			{ID: "cls-gz-01", Name: "广州·推理集群C", Region: "华南-广州", Status: "warn", GPUType: "A800", GPUTotal: 48, GPUUsed: 45, NPUType: "昆仑芯", NPUTotal: 16, NPUUsed: 16, UsedRatio: 0.95, CPU: "768C", Memory: "6TB", NodeCount: 12, PoolID: "pool-share", PoolName: "共享资源池", PowerKW: 356.2, GPUHourlyCost: 34.5},
			{ID: "cls-hz-02", Name: "杭州·专属集群D", Region: "华东-杭州", Status: "healthy", GPUType: "H20", GPUTotal: 16, GPUUsed: 6, NPUType: "昆仑芯", NPUTotal: 0, NPUUsed: 0, UsedRatio: 0.38, CPU: "256C", Memory: "2TB", NodeCount: 4, PoolID: "pool-excl", PoolName: "专属资源池", PowerKW: 96.8, GPUHourlyCost: 46.0},
		},

		Pools: []domain.ResourcePool{
			{ID: "pool-prod", Name: "生产资源池", Type: "共享", ClusterNames: "杭州·异构集群A / 北京·异构集群B", TotalCards: 96, UsedCards: 74, AvailCards: 22, TenantName: "多租户共享", SLA: "99.9%", ReserveRatio: 0.1, AllowIdleBatch: false, ClusterIDs: []string{"cls-hz-01", "cls-bj-01"}},
			{ID: "pool-share", Name: "共享资源池", Type: "共享", ClusterNames: "广州·推理集群C", TotalCards: 64, UsedCards: 61, AvailCards: 3, TenantName: "多租户共享", SLA: "99.5%", ReserveRatio: 0, AllowIdleBatch: true, ClusterIDs: []string{"cls-gz-01"}},
			{ID: "pool-excl", Name: "专属资源池", Type: "专属", ClusterNames: "杭州·专属集群D", TotalCards: 16, UsedCards: 6, AvailCards: 10, TenantID: "t-gx", TenantName: "国信证券", SLA: "99.95%", ReserveRatio: 0.2, AllowIdleBatch: false, ClusterIDs: []string{"cls-hz-02"}},
		},

		Nodes: []domain.ComputeNode{
			{ID: "node-hz-01", Name: "hz-a-node-01", ClusterID: "cls-hz-01", Cluster: "杭州·异构集群A", Chip: "H20 ×8", VRAM: "96GB×8", Status: "busy", GPUUtil: 0.91, VRAMUtil: 0.84, TempC: 71, TenantName: "平台自营", Deployment: "deepseek-v3-671b"},
			{ID: "node-hz-02", Name: "hz-a-node-02", ClusterID: "cls-hz-01", Cluster: "杭州·异构集群A", Chip: "H20 ×8", VRAM: "96GB×8", Status: "busy", GPUUtil: 0.78, VRAMUtil: 0.72, TempC: 66, TenantName: "平台自营", Deployment: "qwen3-72b"},
			{ID: "node-hz-03", Name: "hz-a-node-03", ClusterID: "cls-hz-01", Cluster: "杭州·异构集群A", Chip: "H20 ×8", VRAM: "96GB×8", Status: "idle", GPUUtil: 0.12, VRAMUtil: 0.18, TempC: 48, TenantName: "-", Deployment: "-"},
			{ID: "node-bj-01", Name: "bj-b-node-01", ClusterID: "cls-bj-01", Cluster: "北京·异构集群B", Chip: "H20 ×8", VRAM: "96GB×8", Status: "busy", GPUUtil: 0.66, VRAMUtil: 0.59, TempC: 62, TenantName: "平台自营", Deployment: "qwen3-32b"},
			{ID: "node-gz-01", Name: "gz-c-node-01", ClusterID: "cls-gz-01", Cluster: "广州·推理集群C", Chip: "A800 ×8", VRAM: "80GB×8", Status: "busy", GPUUtil: 0.97, VRAMUtil: 0.93, TempC: 82, TenantName: "多租户", Deployment: "bge-m3 / qwen3-14b"},
			{ID: "node-gz-02", Name: "gz-c-node-02", ClusterID: "cls-gz-01", Cluster: "广州·推理集群C", Chip: "A800 ×8", VRAM: "80GB×8", Status: "error", GPUUtil: 0.0, VRAMUtil: 0.0, TempC: 41, TenantName: "-", Deployment: "节点异常"},
		},

		Models: []domain.Model{
			{ID: "m-ds-v3", Name: "DeepSeek-V3", Version: "v3.2", Vendor: "DeepSeek", Source: "开源", RepoURI: "hf://deepseek-ai/DeepSeek-V3", Arch: "MoE", Params: "671B", ContextLen: "128K", Quant: "FP8", Modal: "文本", TokenizerID: "deepseek-v3", Status: "deployed", License: "MIT", Tags: []string{"通用", "推理", "代码"}, DeployCount: 2, Eval: &domain.ModelEvalSummary{TTFT: 0.42, TPS: 38.6, Score: 87.4}, CreatedAt: "2026-11-01"},
			{ID: "m-qw3-72", Name: "Qwen3-72B", Version: "v3.0", Vendor: "通义千问", Source: "开源", RepoURI: "hf://Qwen/Qwen3-72B-Instruct", Arch: "Dense", Params: "72B", ContextLen: "128K", Quant: "BF16", Modal: "文本", TokenizerID: "qwen3", Status: "deployed", License: "Apache-2.0", Tags: []string{"通用", "中文"}, DeployCount: 2, Eval: &domain.ModelEvalSummary{TTFT: 0.28, TPS: 52.1, Score: 84.1}, CreatedAt: "2026-11-03"},
			{ID: "m-qw3-32", Name: "Qwen3-32B", Version: "v3.0", Vendor: "通义千问", Source: "开源", RepoURI: "hf://Qwen/Qwen3-32B-Instruct", Arch: "Dense", Params: "32B", ContextLen: "128K", Quant: "BF16", Modal: "文本", TokenizerID: "qwen3", Status: "deployed", License: "Apache-2.0", Tags: []string{"通用", "低成本"}, DeployCount: 1, Eval: &domain.ModelEvalSummary{TTFT: 0.19, TPS: 74.3, Score: 79.6}, CreatedAt: "2026-11-05"},
			{ID: "m-qw3-14", Name: "Qwen3-14B", Version: "v3.0", Vendor: "通义千问", Source: "开源", RepoURI: "hf://Qwen/Qwen3-14B-Instruct", Arch: "Dense", Params: "14B", ContextLen: "32K", Quant: "INT8", Modal: "文本", TokenizerID: "qwen3", Status: "deployed", License: "Apache-2.0", Tags: []string{"轻量", "高吞吐"}, DeployCount: 1, Eval: &domain.ModelEvalSummary{TTFT: 0.12, TPS: 118.5, Score: 73.2}, CreatedAt: "2026-11-10"},
			{ID: "m-bge-m3", Name: "BGE-M3", Version: "v1.5", Vendor: "智源", Source: "开源", RepoURI: "hf://BAAI/bge-m3", Arch: "Encoder", Params: "568M", ContextLen: "8K", Quant: "FP16", Modal: "向量", TokenizerID: "bge", Status: "deployed", License: "MIT", Tags: []string{"Embedding", "RAG"}, DeployCount: 1, Eval: &domain.ModelEvalSummary{TTFT: 0.03, TPS: 2100, Score: 81.0}, CreatedAt: "2026-11-12"},
			{ID: "m-qw-vl", Name: "Qwen3-VL-72B", Version: "v1.0", Vendor: "通义千问", Source: "开源", RepoURI: "hf://Qwen/Qwen3-VL-72B", Arch: "MoE", Params: "72B", ContextLen: "32K", Quant: "BF16", Modal: "多模态", TokenizerID: "qwen3-vl", Status: "verified", License: "Apache-2.0", Tags: []string{"视觉", "多模态"}, DeployCount: 0, Eval: &domain.ModelEvalSummary{TTFT: 0.61, TPS: 24.8, Score: 82.7}, CreatedAt: "2026-12-01"},
			{ID: "m-ll-70", Name: "Llama-3.3-70B", Version: "v3.3", Vendor: "Meta", Source: "开源", RepoURI: "hf://meta-llama/Llama-3.3-70B", Arch: "Dense", Params: "70B", ContextLen: "128K", Quant: "BF16", Modal: "文本", TokenizerID: "llama3", Status: "draft", License: "Llama License", Tags: []string{"通用", "英文"}, DeployCount: 0, Eval: nil, CreatedAt: "2026-12-10"},
		},

		Tokenizers: []domain.Tokenizer{
			{ID: "deepseek-v3", Name: "deepseek-v3", Version: "v3.2", VocabSize: 129280, SpecialTokens: 16, SpecialTokenStr: "<|begin_of_sentence|> <|end_of_sentence|>", MeteringRule: "input+output+reasoning", UsageDeviation: 0.02, DeviationThresh: 0.5, ModelNames: []string{"DeepSeek-V3"}, Status: "ok"},
			{ID: "qwen3", Name: "qwen3", Version: "v3.0", VocabSize: 151936, SpecialTokens: 24, SpecialTokenStr: "<|im_start|> <|im_end|> <|endoftext|>", MeteringRule: "input+output+cached", UsageDeviation: 0.01, DeviationThresh: 0.5, ModelNames: []string{"Qwen3-72B", "Qwen3-32B", "Qwen3-14B"}, Status: "ok"},
			{ID: "bge", Name: "bge", Version: "v1.5", VocabSize: 250002, SpecialTokens: 5, SpecialTokenStr: "<s> </s> <pad>", MeteringRule: "input only", UsageDeviation: 0.0, DeviationThresh: 0.5, ModelNames: []string{"BGE-M3"}, Status: "ok"},
			{ID: "qwen3-vl", Name: "qwen3-vl", Version: "v1.0", VocabSize: 151936, SpecialTokens: 32, SpecialTokenStr: "<|vision_start|> <|vision_end|>", MeteringRule: "input+image_tokens", UsageDeviation: 0.48, DeviationThresh: 0.5, ModelNames: []string{"Qwen3-VL-72B"}, Status: "warn"},
			{ID: "llama3", Name: "llama3", Version: "v3.3", VocabSize: 128256, SpecialTokens: 18, SpecialTokenStr: "<|begin_of_text|> <|eot_id|>", MeteringRule: "input+output", UsageDeviation: 0.0, DeviationThresh: 0.5, ModelNames: []string{"Llama-3.3-70B"}, Status: "ghost"},
		},

		Deployments: []domain.Deployment{
			{ID: "dep-001", ModelID: "m-ds-v3", ModelName: "DeepSeek-V3", Version: "v3.2", Engine: "vLLM 0.7.3", Image: "registry.resource-hub.example/infer/vllm:0.7.3", ClusterID: "cls-hz-01", Cluster: "杭州·异构集群A", PoolID: "pool-prod", NodeName: "hz-a-node-01", GPUSpec: "H20 ×8", GPUCount: 8, TP: 8, PP: 1, Quant: "FP8", Replicas: 2, AutoScale: true, Status: "running", CreatedAt: "2026-11-18 10:22", EndpointID: "ep-ds-v3-hz", Owner: "平台自营", Logs: []string{"[10:22:02] Deploy request submitted", "[10:22:07] Resource allocated: hz-a-node-01, H20 ×8", "[10:25:18] Model DeepSeek-V3 (FP8) loaded, KV Cache initialized", "[10:26:01] Health check passed, Endpoint ep-ds-v3-hz published"}},
			{ID: "dep-002", ModelID: "m-qw3-72", ModelName: "Qwen3-72B", Version: "v3.0", Engine: "vLLM 0.7.3", Image: "registry.resource-hub.example/infer/vllm:0.7.3", ClusterID: "cls-hz-01", Cluster: "杭州·异构集群A", PoolID: "pool-prod", NodeName: "hz-a-node-02", GPUSpec: "H20 ×8", GPUCount: 8, TP: 8, PP: 1, Quant: "BF16", Replicas: 2, AutoScale: true, Status: "running", CreatedAt: "2026-11-20 14:05", EndpointID: "ep-qw3-72-hz", Owner: "平台自营", Logs: []string{"[14:05:01] Deploy request submitted", "[14:08:40] Model Qwen3-72B (BF16) loaded", "[14:09:12] Endpoint ep-qw3-72-hz published"}},
			{ID: "dep-003", ModelID: "m-qw3-32", ModelName: "Qwen3-32B", Version: "v3.0", Engine: "SGLang 0.4", Image: "registry.resource-hub.example/infer/sglang:0.4", ClusterID: "cls-bj-01", Cluster: "北京·异构集群B", PoolID: "pool-prod", NodeName: "bj-b-node-01", GPUSpec: "H20 ×8", GPUCount: 8, TP: 4, PP: 1, Quant: "BF16", Replicas: 1, AutoScale: false, Status: "running", CreatedAt: "2026-11-25 09:30", EndpointID: "ep-qw3-32-bj", Owner: "平台自营", Logs: []string{"[09:30:10] SGLang 0.4 started", "[09:33:22] Endpoint ep-qw3-32-bj published"}},
			{ID: "dep-004", ModelID: "m-qw3-14", ModelName: "Qwen3-14B", Version: "v3.0", Engine: "vLLM 0.7.3", Image: "registry.resource-hub.example/infer/vllm:0.7.3", ClusterID: "cls-gz-01", Cluster: "广州·推理集群C", PoolID: "pool-share", NodeName: "gz-c-node-01", GPUSpec: "A800 ×4", GPUCount: 4, TP: 2, PP: 1, Quant: "INT8", Replicas: 3, AutoScale: true, Status: "running", CreatedAt: "2026-12-02 16:48", EndpointID: "ep-qw3-14-gz", Owner: "平台自营", Logs: []string{"[16:48:04] vLLM started on A800 ×4", "[16:50:19] Endpoint ep-qw3-14-gz published"}},
			{ID: "dep-005", ModelID: "m-bge-m3", ModelName: "BGE-M3", Version: "v1.5", Engine: "TEI 1.4", Image: "registry.resource-hub.example/infer/tei:1.4", ClusterID: "cls-gz-01", Cluster: "广州·推理集群C", PoolID: "pool-share", NodeName: "gz-c-node-01", GPUSpec: "A800 ×1", GPUCount: 1, TP: 1, PP: 1, Quant: "FP16", Replicas: 2, AutoScale: false, Status: "running", CreatedAt: "2026-12-03 11:12", EndpointID: "ep-bge-gz", Owner: "平台自营", Logs: []string{"[11:12:03] TEI 1.4 started", "[11:12:48] Endpoint ep-bge-gz published"}},
			{ID: "dep-006", ModelID: "m-qw-vl", ModelName: "Qwen3-VL-72B", Version: "v1.0", Engine: "vLLM 0.7.3", Image: "registry.resource-hub.example/infer/vllm:0.7.3", ClusterID: "cls-hz-02", Cluster: "杭州·专属集群D", PoolID: "pool-excl", NodeName: "-", GPUSpec: "H20 ×8", GPUCount: 8, TP: 8, PP: 1, Quant: "BF16", Replicas: 1, AutoScale: false, Status: "deploying", CreatedAt: "2026-12-12 17:40", EndpointID: "-", Owner: "国信证券", Logs: []string{"[17:40:02] Submitting deploy request to resource hub...", "[17:40:05] Resource allocated: 杭州·专属集群D, H20 ×8", "[17:42:10] Container started, loading model weights..."}},
		},

		Endpoints: []domain.Endpoint{
			{
				ID: "ep-ds-v3-hz", Name: "deepseek-v3-hz", DeploymentID: "dep-001", ModelID: "m-ds-v3", ModelName: "DeepSeek-V3", Version: "v3.2",
				URL: "https://infer-hz.resource-hub.internal/v1/ep-ds-v3-hz", Protocol: "OpenAI-compatible", Status: "healthy",
				QPS: 38, MaxQPS: 60, MaxConcurrency: 128, TTFT: 0.42, TPS: 38.6, P95: 2.18, ErrRate: 0.12, PoolID: "pool-prod", PoolName: "生产资源池", Published: true,
				Upstream:        domain.UpstreamConfig{Mode: "mock", BaseURL: "", UpstreamModel: "deepseek-chat", TimeoutSec: 60},
				LastHealthCheck: nowTime, Availability24h: 99.95, UnitCostPer1M: 2.18,
			},
			{
				ID: "ep-qw3-72-hz", Name: "qwen3-72b-hz", DeploymentID: "dep-002", ModelID: "m-qw3-72", ModelName: "Qwen3-72B", Version: "v3.0",
				URL: "https://infer-hz.resource-hub.internal/v1/ep-qw3-72-hz", Protocol: "OpenAI-compatible", Status: "healthy",
				QPS: 52, MaxQPS: 80, MaxConcurrency: 160, TTFT: 0.28, TPS: 52.1, P95: 1.64, ErrRate: 0.08, PoolID: "pool-prod", PoolName: "生产资源池", Published: true,
				Upstream:        domain.UpstreamConfig{Mode: "mock", BaseURL: "", UpstreamModel: "qwen-max", TimeoutSec: 60},
				LastHealthCheck: nowTime, Availability24h: 99.96, UnitCostPer1M: 1.42,
			},
			{
				ID: "ep-qw3-32-bj", Name: "qwen3-32b-bj", DeploymentID: "dep-003", ModelID: "m-qw3-32", ModelName: "Qwen3-32B", Version: "v3.0",
				URL: "https://infer-bj.resource-hub.internal/v1/ep-qw3-32-bj", Protocol: "OpenAI-compatible", Status: "healthy",
				QPS: 26, MaxQPS: 40, MaxConcurrency: 96, TTFT: 0.19, TPS: 74.3, P95: 1.12, ErrRate: 0.05, PoolID: "pool-prod", PoolName: "生产资源池", Published: true,
				Upstream:        domain.UpstreamConfig{Mode: "mock", BaseURL: "", UpstreamModel: "qwen-plus", TimeoutSec: 60},
				LastHealthCheck: nowTime, Availability24h: 99.98, UnitCostPer1M: 0.86,
			},
			{
				ID: "ep-qw3-14-gz", Name: "qwen3-14b-gz", DeploymentID: "dep-004", ModelID: "m-qw3-14", ModelName: "Qwen3-14B", Version: "v3.0",
				URL: "https://infer-gz.resource-hub.internal/v1/ep-qw3-14-gz", Protocol: "OpenAI-compatible", Status: "degraded",
				QPS: 88, MaxQPS: 90, MaxConcurrency: 128, TTFT: 0.35, TPS: 118.5, P95: 3.42, ErrRate: 1.86, PoolID: "pool-share", PoolName: "共享资源池", Published: true,
				Upstream:        domain.UpstreamConfig{Mode: "mock", BaseURL: "", UpstreamModel: "qwen-turbo", TimeoutSec: 60},
				HealthFailCount: 2, CircuitOpen: false, CircuitTrips24h: 1, LastHealthCheck: nowTime, Availability24h: 97.2, UnitCostPer1M: 0.41,
			},
			{
				ID: "ep-bge-gz", Name: "bge-m3-gz", DeploymentID: "dep-005", ModelID: "m-bge-m3", ModelName: "BGE-M3", Version: "v1.5",
				URL: "https://infer-gz.resource-hub.internal/v1/ep-bge-gz", Protocol: "OpenAI-compatible", Status: "healthy",
				QPS: 120, MaxQPS: 200, MaxConcurrency: 256, TTFT: 0.03, TPS: 2100, P95: 0.21, ErrRate: 0.02, PoolID: "pool-share", PoolName: "共享资源池", Published: true,
				Upstream:        domain.UpstreamConfig{Mode: "mock", BaseURL: "", UpstreamModel: "text-embedding-3-small", TimeoutSec: 30},
				LastHealthCheck: nowTime, Availability24h: 99.99, UnitCostPer1M: 0.06,
			},
		},

		Evals: []domain.EvalReport{
			{ID: "ev-01", ModelID: "m-ds-v3", ModelName: "DeepSeek-V3", Version: "v3.2", EndpointID: "ep-ds-v3-hz", Type: "性能压测", Concurrency: 64, InLen: "2K", OutLen: "1K", TTFT: 0.42, TPS: 38.6, Throughput: 2470, ErrRate: 0.12, QualityScore: 87.4, UnitCostPer1M: 2.18, Date: "2026-11-19", Result: "pass"},
			{ID: "ev-02", ModelID: "m-qw3-72", ModelName: "Qwen3-72B", Version: "v3.0", EndpointID: "ep-qw3-72-hz", Type: "性能压测", Concurrency: 64, InLen: "2K", OutLen: "1K", TTFT: 0.28, TPS: 52.1, Throughput: 3334, ErrRate: 0.08, QualityScore: 84.1, UnitCostPer1M: 1.42, Date: "2026-11-21", Result: "pass"},
			{ID: "ev-03", ModelID: "m-qw3-32", ModelName: "Qwen3-32B", Version: "v3.0", EndpointID: "ep-qw3-32-bj", Type: "质量评测", Concurrency: 32, InLen: "4K", OutLen: "2K", TTFT: 0.19, TPS: 74.3, Throughput: 2378, ErrRate: 0.05, QualityScore: 79.6, UnitCostPer1M: 0.86, Date: "2026-11-26", Result: "pass"},
			{ID: "ev-04", ModelID: "m-qw3-14", ModelName: "Qwen3-14B", Version: "v3.0", EndpointID: "ep-qw3-14-gz", Type: "性能压测", Concurrency: 128, InLen: "1K", OutLen: "512", TTFT: 0.12, TPS: 118.5, Throughput: 15168, ErrRate: 0.31, QualityScore: 73.2, UnitCostPer1M: 0.41, Date: "2026-12-03", Result: "pass"},
			{ID: "ev-05", ModelID: "m-qw-vl", ModelName: "Qwen3-VL-72B", Version: "v1.0", Type: "上架准入", Concurrency: 16, InLen: "8K", OutLen: "1K", TTFT: 0.61, TPS: 24.8, Throughput: 397, ErrRate: 0.42, QualityScore: 82.7, UnitCostPer1M: 3.05, Date: "2026-12-10", Result: "review"},
		},

		Requests: []domain.InferenceRequest{
			{ID: "req-8f3a21", CreatedAt: "2026-12-12 19:12:04", TimeStr: "19:12:04", TenantID: "t-gx", TenantName: "国信证券", Project: "智能投研", APIKeyID: "k1", APIKeyMasked: "sk-tf-demo****a91c", ProductID: "sku-excl", ProductName: "专属 Token · 国信证券", ProductCode: "tf-exclusive-gx", ModelName: "DeepSeek-V3", EndpointID: "ep-ds-v3-hz", RouteStrategy: "指定资源池", RouteReason: "专属池亲和路由 · 健康", InputTokens: 1840, OutputTokens: 612, CachedTokens: 0, LatencySec: 1.84, TTFTSec: 0.42, Stream: true, UpstreamMode: "mock", Status: "success", ClientIP: "10.24.3.18", BilledAmount: 0.01176, PriceVersionID: "pv-excl-1"},
			{ID: "req-8f3a20", CreatedAt: "2026-12-12 19:12:03", TimeStr: "19:12:03", TenantID: "t-cmb", TenantName: "招商银行", Project: "智能客服", APIKeyID: "k5", APIKeyMasked: "sk-tf-demo****7b2e", ProductID: "sku-general", ProductName: "通用 Token", ProductCode: "tf-general", ModelName: "Qwen3-72B", EndpointID: "ep-qw3-72-hz", RouteStrategy: "延迟优先", RouteReason: "延迟优先 · 负载 65%", InputTokens: 920, OutputTokens: 348, CachedTokens: 256, LatencySec: 0.96, TTFTSec: 0.27, Stream: true, UpstreamMode: "mock", Status: "success", ClientIP: "10.31.2.9", BilledAmount: 0.00243, PriceVersionID: "pv-gen-12"},
			{ID: "req-8f3a1f", CreatedAt: "2026-12-12 19:11:58", TimeStr: "19:11:58", TenantID: "t-sgcc", TenantName: "国家电网", Project: "设备巡检助手", APIKeyID: "k1", APIKeyMasked: "sk-****c4d1", ProductID: "sku-general", ProductName: "通用 Token", ProductCode: "tf-general", ModelName: "Qwen3-32B", EndpointID: "ep-qw3-32-bj", RouteStrategy: "成本优先", RouteReason: "成本优先 · 北京实例负载 47%", InputTokens: 2410, OutputTokens: 1205, CachedTokens: 0, LatencySec: 2.31, TTFTSec: 0.19, Stream: true, UpstreamMode: "mock", Status: "success", ClientIP: "10.52.1.4", BilledAmount: 0.00723, PriceVersionID: "pv-gen-12"},
			{ID: "req-8f3a1e", CreatedAt: "2026-12-12 19:11:55", TimeStr: "19:11:55", TenantID: "t-csa", TenantName: "南方航空", Project: "行程推荐", APIKeyID: "k1", APIKeyMasked: "sk-****3f08", ProductID: "sku-perf", ProductName: "高性能 Token", ProductCode: "tf-perf", ModelName: "Qwen3-72B", EndpointID: "ep-qw3-72-hz", RouteStrategy: "延迟优先", RouteReason: "低延迟路由 · TTFT 0.26s", InputTokens: 640, OutputTokens: 288, CachedTokens: 128, LatencySec: 0.78, TTFTSec: 0.26, Stream: true, UpstreamMode: "mock", Status: "success", ClientIP: "10.66.4.12", BilledAmount: 0.00276, PriceVersionID: "pv-perf-1"},
			{ID: "req-8f3a1d", CreatedAt: "2026-12-12 19:11:52", TimeStr: "19:11:52", TenantID: "t-gx", TenantName: "国信证券", Project: "智能投研", APIKeyID: "k1", APIKeyMasked: "sk-tf-demo****a91c", ProductID: "sku-excl", ProductName: "专属 Token · 国信证券", ProductCode: "tf-exclusive-gx", ModelName: "DeepSeek-V3", EndpointID: "ep-ds-v3-hz", RouteStrategy: "指定资源池", RouteReason: "请求超时中断", InputTokens: 3120, OutputTokens: 0, CachedTokens: 0, LatencySec: 30.02, TTFTSec: 0, Stream: true, UpstreamMode: "mock", Status: "timeout", ErrorMessage: "upstream request timeout after 30s", ClientIP: "10.24.3.18", BilledAmount: 0, PriceVersionID: "pv-excl-1"},
			{ID: "req-8f3a1c", CreatedAt: "2026-12-12 19:11:47", TimeStr: "19:11:47", TenantID: "t-gx", TenantName: "国信证券", Project: "知识库问答", APIKeyID: "k3", APIKeyMasked: "sk-tf-demo****7f32", ProductID: "sku-embed", ProductName: "向量 Token", ProductCode: "tf-embed", ModelName: "BGE-M3", EndpointID: "ep-bge-gz", RouteStrategy: "吞吐优先", RouteReason: "向量吞吐路由 · 健康", InputTokens: 512, OutputTokens: 0, CachedTokens: 0, LatencySec: 0.08, TTFTSec: 0.03, Stream: false, UpstreamMode: "mock", Status: "success", ClientIP: "10.24.8.11", BilledAmount: 0.00005, PriceVersionID: "pv-emb-1"},
		},

		UsageEvents: []domain.UsageEvent{
			{ID: "ue-8f3a21", IdempotencyKey: "req-8f3a21", RequestID: "req-8f3a21", TenantID: "t-gx", TenantName: "国信证券", Project: "智能投研", Department: "投研部", APIKeyID: "k1", ProductID: "sku-excl", ProductName: "专属 Token · 国信证券", ModelName: "DeepSeek-V3", EndpointID: "ep-ds-v3-hz", InputTokens: 1840, OutputTokens: 612, CachedTokens: 0, ModelUsage: 2452, BillableUsage: 2452, CostUsage: 2452, CostAmount: 0.00534, BillableAmount: 0.01176, PriceVersionID: "pv-excl-1", CreatedAt: "2026-12-12 19:12:04"},
			{ID: "ue-8f3a20", IdempotencyKey: "req-8f3a20", RequestID: "req-8f3a20", TenantID: "t-cmb", TenantName: "招商银行", Project: "智能客服", Department: "客服部", APIKeyID: "k5", ProductID: "sku-general", ProductName: "通用 Token", ModelName: "Qwen3-72B", EndpointID: "ep-qw3-72-hz", InputTokens: 920, OutputTokens: 348, CachedTokens: 256, ModelUsage: 1268, BillableUsage: 1268, CostUsage: 1268, CostAmount: 0.00180, BillableAmount: 0.00243, PriceVersionID: "pv-gen-12", CreatedAt: "2026-12-12 19:12:03"},
			{ID: "ue-8f3a1f", IdempotencyKey: "req-8f3a1f", RequestID: "req-8f3a1f", TenantID: "t-sgcc", TenantName: "国家电网", Project: "设备巡检助手", Department: "技术部", APIKeyID: "k1", ProductID: "sku-general", ProductName: "通用 Token", ModelName: "Qwen3-32B", EndpointID: "ep-qw3-32-bj", InputTokens: 2410, OutputTokens: 1205, CachedTokens: 0, ModelUsage: 3615, BillableUsage: 3615, CostUsage: 3615, CostAmount: 0.00311, BillableAmount: 0.00723, PriceVersionID: "pv-gen-12", CreatedAt: "2026-12-12 19:11:58"},
			{ID: "ue-8f3a1e", IdempotencyKey: "req-8f3a1e", RequestID: "req-8f3a1e", TenantID: "t-csa", TenantName: "南方航空", Project: "行程推荐", Department: "技术部", APIKeyID: "k1", ProductID: "sku-perf", ProductName: "高性能 Token", ModelName: "Qwen3-72B", EndpointID: "ep-qw3-72-hz", InputTokens: 640, OutputTokens: 288, CachedTokens: 128, ModelUsage: 928, BillableUsage: 928, CostUsage: 928, CostAmount: 0.00132, BillableAmount: 0.00276, PriceVersionID: "pv-perf-1", CreatedAt: "2026-12-12 19:11:55"},
			{ID: "ue-8f3a1d", IdempotencyKey: "req-8f3a1d", RequestID: "req-8f3a1d", TenantID: "t-gx", TenantName: "国信证券", Project: "智能投研", Department: "投研部", APIKeyID: "k1", ProductID: "sku-excl", ProductName: "专属 Token · 国信证券", ModelName: "DeepSeek-V3", EndpointID: "ep-ds-v3-hz", InputTokens: 3120, OutputTokens: 0, CachedTokens: 0, ModelUsage: 3120, BillableUsage: 0, CostUsage: 3120, CostAmount: 0.00680, BillableAmount: 0, PriceVersionID: "pv-excl-1", CreatedAt: "2026-12-12 19:11:52"},
			{ID: "ue-8f3a1c", IdempotencyKey: "req-8f3a1c", RequestID: "req-8f3a1c", TenantID: "t-gx", TenantName: "国信证券", Project: "知识库问答", Department: "技术部", APIKeyID: "k3", ProductID: "sku-embed", ProductName: "向量 Token", ModelName: "BGE-M3", EndpointID: "ep-bge-gz", InputTokens: 512, OutputTokens: 0, CachedTokens: 0, ModelUsage: 512, BillableUsage: 512, CostUsage: 512, CostAmount: 0.00003, BillableAmount: 0.00005, PriceVersionID: "pv-emb-1", CreatedAt: "2026-12-12 19:11:47"},
		},

		Batches: []domain.BatchJob{
			{ID: "bat-20261212-01", Name: "全网舆情情感分析-12月", TenantID: "t-cmb", TenantName: "招商银行", ProductID: "sku-batch", ProductName: "批量 Token", ModelName: "Qwen3-14B", EndpointID: "ep-qw3-14-gz", InputFile: "sentiment_202612.jsonl", TotalItems: 1200000, DoneItems: 842000, FailedItems: 3120, RunningItems: 12000, Concurrency: 32, Priority: "高", Status: "running", CreatedAt: "2026-12-12 09:00", ETA: "约 3 小时", EstimatedCost: 2450.0, ActualCost: 1840.20, RetryCount: 2, Resumable: true},
			{ID: "bat-20261211-04", Name: "历史工单结构化抽取", TenantID: "t-sgcc", TenantName: "国家电网", ProductID: "sku-batch", ProductName: "批量 Token", ModelName: "Qwen3-32B", EndpointID: "ep-qw3-32-bj", InputFile: "tickets_202611.jsonl", OutputFile: "tickets_202611_out.jsonl", TotalItems: 860000, DoneItems: 860000, FailedItems: 1240, RunningItems: 0, Concurrency: 32, Priority: "中", Status: "done", CreatedAt: "2026-12-11 14:20", ETA: "-", EstimatedCost: 760.0, ActualCost: 742.60, RetryCount: 2, Resumable: true},
			{ID: "bat-20261211-02", Name: "研报摘要批量生成", TenantID: "t-gx", TenantName: "国信证券", ProductID: "sku-flagship", ProductName: "旗舰推理 Token", ModelName: "DeepSeek-V3", EndpointID: "ep-ds-v3-hz", InputFile: "reports_q4.jsonl", TotalItems: 180000, DoneItems: 164200, FailedItems: 860, RunningItems: 14940, Concurrency: 16, Priority: "高", Status: "running", CreatedAt: "2026-12-11 20:05", ETA: "约 1.5 小时", EstimatedCost: 4200.0, ActualCost: 3921.40, RetryCount: 2, Resumable: true},
			{ID: "bat-20261210-07", Name: "多语种商品描述翻译", TenantID: "t-gwm", TenantName: "长城汽车", ProductID: "sku-batch", ProductName: "批量 Token", ModelName: "Qwen3-14B", EndpointID: "ep-qw3-14-gz", InputFile: "catalog_i18n.jsonl", TotalItems: 2400000, DoneItems: 0, FailedItems: 0, RunningItems: 0, Concurrency: 32, Priority: "低", Status: "queued", CreatedAt: "2026-12-10 18:30", ETA: "等待资源", EstimatedCost: 1480.0, ActualCost: 0, RetryCount: 2, Resumable: true},
			{ID: "bat-20261209-03", Name: "设备故障归因分析", TenantID: "t-sgcc", TenantName: "国家电网", ProductID: "sku-general", ProductName: "通用 Token", ModelName: "Qwen3-72B", EndpointID: "ep-qw3-72-hz", InputFile: "faults_202612.jsonl", TotalItems: 320000, DoneItems: 298100, FailedItems: 21900, RunningItems: 0, Concurrency: 16, Priority: "中", Status: "failed", CreatedAt: "2026-12-09 11:15", ETA: "-", EstimatedCost: 1320.0, ActualCost: 1205.80, RetryCount: 2, Resumable: true},
		},

		Routes: []domain.RoutingRule{
			{ID: "rt-01", Name: "成本优先路由", ProductID: "sku-batch", Scope: "批量 Token", Strategy: "成本优先", AllowedModels: []string{"Qwen3-14B", "Qwen3-32B"}, AllowedDisplay: "Qwen3-14B / Qwen3-32B", FallbackPolicy: "同商品内切换", CircuitThreshold: 3, Priority: 20, Enabled: true, State: "on", HitCount: 4260, HitRatio: "42.6%"},
			{ID: "rt-02", Name: "低延迟路由", ProductID: "sku-perf", Scope: "高性能 Token", Strategy: "延迟优先", AllowedModels: []string{"Qwen3-72B"}, AllowedDisplay: "Qwen3-72B @ 杭州", FallbackPolicy: "北京实例", CircuitThreshold: 3, Priority: 30, Enabled: true, State: "on", HitCount: 2130, HitRatio: "21.3%"},
			{ID: "rt-03", Name: "专属资源亲和", ProductID: "sku-excl", Scope: "专属 Token · 国信证券", Strategy: "指定资源池", AllowedModels: []string{"DeepSeek-V3"}, AllowedDisplay: "DeepSeek-V3 @ 生产资源池", TargetPool: "生产资源池", FallbackPolicy: "拒绝跨池切换", CircuitThreshold: 3, Priority: 50, Enabled: true, State: "on", HitCount: 2810, HitRatio: "28.1%"},
			{ID: "rt-04", Name: "向量服务路由", ProductID: "sku-embed", Scope: "向量 Token", Strategy: "吞吐优先", AllowedModels: []string{"BGE-M3"}, AllowedDisplay: "BGE-M3 @ 广州", FallbackPolicy: "无", CircuitThreshold: 3, Priority: 15, Enabled: true, State: "on", HitCount: 800, HitRatio: "8.0%"},
			{ID: "rt-05", Name: "闲时低价生产", ProductID: "sku-general", Scope: "通用 Token", Strategy: "成本优先", AllowedModels: []string{"Qwen3-32B", "Qwen3-72B"}, AllowedDisplay: "Qwen3-32B / Qwen3-72B", FallbackPolicy: "同商品内切换", CircuitThreshold: 3, Priority: 10, Enabled: true, State: "on", HitCount: 1540, HitRatio: "15.4%"},
		},

		Capacity: []domain.CapacityRecord{
			{EndpointID: "ep-ds-v3-hz", ModelName: "DeepSeek-V3", PoolName: "生产资源池", TotalTPS: 2470, UsedTPS: 1810, ReservedTPS: 200, AvailTPS: 460, Unit: "Tokens/s", Util: 0.73, TTFT: 0.42, OnlineMode: "实时", BaselineNote: "64并发 · 2K/1K · FP8"},
			{EndpointID: "ep-qw3-72-hz", ModelName: "Qwen3-72B", PoolName: "生产资源池", TotalTPS: 3334, UsedTPS: 2400, ReservedTPS: 300, AvailTPS: 634, Unit: "Tokens/s", Util: 0.72, TTFT: 0.28, OnlineMode: "实时", BaselineNote: "64并发 · 2K/1K · BF16"},
			{EndpointID: "ep-qw3-32-bj", ModelName: "Qwen3-32B", PoolName: "生产资源池", TotalTPS: 2378, UsedTPS: 1120, ReservedTPS: 0, AvailTPS: 1258, Unit: "Tokens/s", Util: 0.47, TTFT: 0.19, OnlineMode: "实时", BaselineNote: "32并发 · 4K/2K · BF16"},
			{EndpointID: "ep-qw3-14-gz", ModelName: "Qwen3-14B", PoolName: "共享资源池", TotalTPS: 15168, UsedTPS: 14820, ReservedTPS: 0, AvailTPS: 348, Unit: "Tokens/s", Util: 0.98, TTFT: 0.35, OnlineMode: "实时+批量", BaselineNote: "128并发 · 1K/512 · INT8"},
			{EndpointID: "ep-bge-gz", ModelName: "BGE-M3", PoolName: "共享资源池", TotalTPS: 210000, UsedTPS: 84000, ReservedTPS: 0, AvailTPS: 126000, Unit: "Tokens/s", Util: 0.40, TTFT: 0.03, OnlineMode: "实时", BaselineNote: "256并发 · Embedding"},
		},

		Reservations: []domain.CapacityReservation{
			{ID: "resv-01", EndpointID: "ep-ds-v3-hz", TenantID: "t-gx", TenantName: "国信证券", Reserved: 200, ValidUntil: "2027-12-01", AutoRelease: true, CreatedAt: "2026-12-01"},
			{ID: "resv-02", EndpointID: "ep-qw3-72-hz", TenantID: "t-cmb", TenantName: "招商银行", Reserved: 300, ValidUntil: "2027-06-01", AutoRelease: true, CreatedAt: "2026-11-15"},
		},

		Products: []domain.TokenProduct{
			{ID: "sku-flagship", Name: "旗舰推理 Token", Code: "tf-flagship", Category: "高质量", DeliveryType: "在线推理", ModelIDs: []string{"m-ds-v3"}, ModelDisplay: "DeepSeek-V3", ModelVer: "v3.2", EndpointIDs: []string{"ep-ds-v3-hz"}, ContextLen: "128K", MaxOut: "8K", SLA: "99.95%", PoolID: "pool-prod", PoolName: "生产资源池", InPrice: 4.00, OutPrice: 12.00, CachedPrice: 1.00, ReasoningPrice: 18.00, PriceVersion: "v1.2", ProductVersion: "v1.0", Status: "on", Supplier: "平台自营", SellableCap: 2470, Specs: []string{"推理", "代码", "长文本", "流式"}, Description: "基于 DeepSeek-V3 的旗舰推理服务，适用于复杂分析、代码生成与深度推理场景。", SalesAmount: 1284600, HotRank: 1, RetainBody: false},
			{ID: "sku-general", Name: "通用 Token", Code: "tf-general", Category: "通用", DeliveryType: "在线推理", ModelIDs: []string{"m-qw3-72", "m-qw3-32"}, ModelDisplay: "Qwen3-72B / Qwen3-32B", ModelVer: "v3.0", EndpointIDs: []string{"ep-qw3-72-hz", "ep-qw3-32-bj"}, ContextLen: "128K", MaxOut: "8K", SLA: "99.9%", PoolID: "pool-prod", PoolName: "生产资源池", InPrice: 1.20, OutPrice: 3.60, CachedPrice: 0.30, ReasoningPrice: 5.40, PriceVersion: "v1.2", ProductVersion: "v1.0", Status: "on", Supplier: "平台自营", SellableCap: 5712, Specs: []string{"通用", "中文", "流式", "工具调用"}, Description: "面向企业日常文本处理的通用 Token 服务，兼顾质量与成本，支持自动模型路由。", SalesAmount: 962340, HotRank: 2, RetainBody: false},
			{ID: "sku-perf", Name: "高性能 Token", Code: "tf-perf", Category: "高性能", DeliveryType: "在线推理", ModelIDs: []string{"m-qw3-72"}, ModelDisplay: "Qwen3-72B", ModelVer: "v3.0", EndpointIDs: []string{"ep-qw3-72-hz"}, ContextLen: "128K", MaxOut: "4K", SLA: "99.95%", PoolID: "pool-prod", PoolName: "生产资源池", InPrice: 1.80, OutPrice: 5.40, CachedPrice: 0.45, ReasoningPrice: 8.10, PriceVersion: "v1.0", ProductVersion: "v1.0", Status: "on", Supplier: "平台自营", SellableCap: 3334, Specs: []string{"低延迟", "高吞吐", "流式"}, Description: "首 Token 延迟 < 300ms 的高性能服务，适用于实时对话、在线 Agent 等对时延敏感的场景。", SalesAmount: 548920, HotRank: 3, RetainBody: false},
			{ID: "sku-batch", Name: "批量 Token", Code: "tf-batch", Category: "批量", DeliveryType: "批量推理", ModelIDs: []string{"m-qw3-14"}, ModelDisplay: "Qwen3-14B", ModelVer: "v3.0", EndpointIDs: []string{"ep-qw3-14-gz"}, ContextLen: "32K", MaxOut: "4K", SLA: "99.5%", PoolID: "pool-share", PoolName: "共享资源池", InPrice: 0.40, OutPrice: 1.20, CachedPrice: 0.10, ReasoningPrice: 1.80, PriceVersion: "v1.1", ProductVersion: "v1.0", Status: "on", Supplier: "平台自营", SellableCap: 15168, Specs: []string{"异步", "JSONL", "断点续跑"}, Description: "大规模异步批量推理，利用闲时算力降低成本，适用于数据处理、翻译、抽取等离线任务。", SalesAmount: 386450, HotRank: 4, RetainBody: false},
			{ID: "sku-embed", Name: "向量 Token", Code: "tf-embed", Category: "Embedding", DeliveryType: "在线推理", ModelIDs: []string{"m-bge-m3"}, ModelDisplay: "BGE-M3", ModelVer: "v1.5", EndpointIDs: []string{"ep-bge-gz"}, ContextLen: "8K", MaxOut: "-", SLA: "99.9%", PoolID: "pool-share", PoolName: "共享资源池", InPrice: 0.10, OutPrice: 0, CachedPrice: 0, ReasoningPrice: 0, PriceVersion: "v1.0", ProductVersion: "v1.0", Status: "on", Supplier: "平台自营", SellableCap: 210000, Specs: []string{"向量", "RAG", "1024维"}, Description: "BGE-M3 向量生成服务，用于企业知识库检索、RAG 与语义搜索。", SalesAmount: 124300, HotRank: 5, RetainBody: false},
			{ID: "sku-excl", Name: "专属 Token · 国信证券", Code: "tf-exclusive-gx", Category: "专属", DeliveryType: "专属服务", ModelIDs: []string{"m-ds-v3"}, ModelDisplay: "DeepSeek-V3", ModelVer: "v3.2", EndpointIDs: []string{"ep-ds-v3-hz"}, ContextLen: "128K", MaxOut: "8K", SLA: "99.95%", PoolID: "pool-excl", PoolName: "专属资源池", InPrice: 3.20, OutPrice: 9.60, CachedPrice: 0.80, ReasoningPrice: 14.40, PriceVersion: "v1.0", ProductVersion: "v1.0", Status: "on", Supplier: "平台自营", SellableCap: 1200, Specs: []string{"专属资源", "数据隔离", "私有化"}, Description: "为国信证券定制的专属算力与模型服务，独立资源池、独立数据环境，签订 SLA 保障。", SalesAmount: 2160000, HotRank: 0, RetainBody: false},
		},

		PriceVersions: []domain.PriceVersion{
			{ID: "pv-gen-12", Version: "v1.2", ProductID: "sku-general", ProductName: "通用 Token", InPrice: 1.20, OutPrice: 3.60, CachedPrice: 0.30, ReasoningPrice: 5.40, EffectiveFrom: "2026-11-01", EffectiveTo: "长期", ChangedBy: "运营-王芳", Status: "active", Reason: "季度调价"},
			{ID: "pv-gen-11", Version: "v1.1", ProductID: "sku-general", ProductName: "通用 Token", InPrice: 1.35, OutPrice: 4.05, CachedPrice: 0.34, ReasoningPrice: 6.00, EffectiveFrom: "2026-08-01", EffectiveTo: "2026-10-31", ChangedBy: "运营-王芳", Status: "expired", Reason: "成本下降让利"},
			{ID: "pv-gen-10", Version: "v1.0", ProductID: "sku-general", ProductName: "通用 Token", InPrice: 1.50, OutPrice: 4.50, CachedPrice: 0.38, ReasoningPrice: 6.75, EffectiveFrom: "2026-05-01", EffectiveTo: "2026-07-31", ChangedBy: "运营-李强", Status: "expired", Reason: "首次定价"},
			{ID: "pv-bat-11", Version: "v1.1", ProductID: "sku-batch", ProductName: "批量 Token", InPrice: 0.40, OutPrice: 1.20, CachedPrice: 0.10, ReasoningPrice: 1.80, EffectiveFrom: "2026-10-01", EffectiveTo: "长期", ChangedBy: "运营-王芳", Status: "active", Reason: "闲时资源降价"},
			{ID: "pv-flag-13", Version: "v1.3", ProductID: "sku-flagship", ProductName: "旗舰推理 Token", InPrice: 4.20, OutPrice: 12.60, CachedPrice: 1.05, ReasoningPrice: 18.90, EffectiveFrom: "2027-01-01", EffectiveTo: "-", ChangedBy: "运营-王芳", Status: "review", Reason: "待审批 · GPU 成本上涨"},
		},

		TierPrices: []domain.TierPrice{
			{ID: "tp-1", ProductID: "sku-general", ProductName: "通用 Token", TierName: "T1", RangeLabel: "0 ~ 1 亿", MinTokens: 0, MaxTokens: 100_000_000, InPrice: 1.20, OutPrice: 3.60, Discount: "-", Status: "ok"},
			{ID: "tp-2", ProductID: "sku-general", ProductName: "通用 Token", TierName: "T2", RangeLabel: "1 亿 ~ 10 亿", MinTokens: 100_000_000, MaxTokens: 1_000_000_000, InPrice: 1.08, OutPrice: 3.24, Discount: "9 折", Status: "ok"},
			{ID: "tp-3", ProductID: "sku-general", ProductName: "通用 Token", TierName: "T3", RangeLabel: "10 亿以上", MinTokens: 1_000_000_000, MaxTokens: 0, InPrice: 0.96, OutPrice: 2.88, Discount: "8 折", Status: "ok"},
			{ID: "tp-4", ProductID: "sku-batch", ProductName: "批量 Token", TierName: "T1", RangeLabel: "0 ~ 5 亿", MinTokens: 0, MaxTokens: 500_000_000, InPrice: 0.40, OutPrice: 1.20, Discount: "-", Status: "ok"},
			{ID: "tp-5", ProductID: "sku-batch", ProductName: "批量 Token", TierName: "T2", RangeLabel: "5 亿以上", MinTokens: 500_000_000, MaxTokens: 0, InPrice: 0.34, OutPrice: 1.02, Discount: "8.5 折", Status: "ok"},
			{ID: "tp-6", ProductID: "sku-flagship", ProductName: "旗舰推理 Token", TierName: "T1", RangeLabel: "0 ~ 5,000 万", MinTokens: 0, MaxTokens: 50_000_000, InPrice: 4.00, OutPrice: 12.00, Discount: "-", Status: "ok"},
			{ID: "tp-7", ProductID: "sku-flagship", ProductName: "旗舰推理 Token", TierName: "T2", RangeLabel: "5,000 万以上", MinTokens: 50_000_000, MaxTokens: 0, InPrice: 3.60, OutPrice: 10.80, Discount: "9 折", Status: "ok"},
		},

		Contracts: []domain.ContractPrice{
			{ID: "cp-1", TenantID: "t-gx", TenantName: "国信证券", ProductID: "sku-excl", ProductName: "专属 Token · 国信证券", ContractIn: 3.20, ContractOut: 9.60, StandardIn: 4.00, DiscountLabel: "8 折", DiscountRate: 0.8, ContractNo: "HT-2026-GX-001", ValidRange: "2026-12-01 ~ 2027-12-01"},
			{ID: "cp-2", TenantID: "t-cmb", TenantName: "招商银行", ProductID: "sku-general", ProductName: "通用 Token", ContractIn: 1.02, ContractOut: 3.06, StandardIn: 1.20, DiscountLabel: "8.5 折", DiscountRate: 0.85, ContractNo: "HT-2026-CMB-012", ValidRange: "2026-10-01 ~ 2027-10-01"},
			{ID: "cp-3", TenantID: "t-sgcc", TenantName: "国家电网", ProductID: "sku-general", ProductName: "通用 Token", ContractIn: 1.08, ContractOut: 3.24, StandardIn: 1.20, DiscountLabel: "9 折", DiscountRate: 0.9, ContractNo: "HT-2026-SGCC-004", ValidRange: "2026-10-01 ~ 2027-10-01"},
		},

		Packages: []domain.TokenPackage{
			{ID: "pkg-1", Name: "通用 Token 体验包", ProductID: "sku-general", ProductName: "通用 Token", TokenAmount: 5_000_000, AmountLabel: "500 万 Token", Price: 120, ValidDays: 30, ValidLabel: "30 天", Scope: "输入/输出通用", Stock: 999, Sold: 412, Status: "on"},
			{ID: "pkg-2", Name: "通用 Token 季度包", ProductID: "sku-general", ProductName: "通用 Token", TokenAmount: 200_000_000, AmountLabel: "2 亿 Token", Price: 3800, ValidDays: 90, ValidLabel: "90 天", Scope: "输入/输出通用", Stock: 999, Sold: 186, Status: "on"},
			{ID: "pkg-3", Name: "旗舰推理 季度包", ProductID: "sku-flagship", ProductName: "旗舰推理 Token", TokenAmount: 50_000_000, AmountLabel: "5,000 万 Token", Price: 6400, ValidDays: 90, ValidLabel: "90 天", Scope: "输入/输出通用", Stock: 50, Sold: 38, Status: "on"},
			{ID: "pkg-4", Name: "批量生产 百万条包", ProductID: "sku-batch", ProductName: "批量 Token", TokenAmount: 100_000_000, AmountLabel: "1 亿 Token", Price: 1600, ValidDays: 180, ValidLabel: "180 天", Scope: "仅批量任务", Stock: 999, Sold: 94, Status: "on"},
			{ID: "pkg-5", Name: "向量服务 年包", ProductID: "sku-embed", ProductName: "向量 Token", TokenAmount: 1_000_000_000, AmountLabel: "10 亿 Token", Price: 7200, ValidDays: 365, ValidLabel: "365 天", Scope: "仅 Embedding", Stock: 999, Sold: 61, Status: "on"},
		},

		Tenants: []domain.Tenant{
			{ID: "t-gx", Name: "国信证券", Industry: "证券", Level: "战略客户", Contact: "张明远", Phone: "138****6621", Status: "active", CertStatus: "已认证", PoolID: "pool-excl", PoolName: "专属资源池", IsolationMode: "资源隔离", ProductIDs: []string{"sku-excl", "sku-embed", "sku-general", "sku-flagship", "sku-perf", "sku-batch"}, Products: []string{"专属 Token · 国信证券", "向量 Token", "通用 Token"}, CashAvailable: 486200, CashFrozen: 12000, TotalSpent: 2160000, MonthlyBudget: 120000, UserCount: 28, Since: "2026-09"},
			{ID: "t-cmb", Name: "招商银行", Industry: "银行", Level: "KA 客户", Contact: "李思涵", Phone: "139****2087", Status: "active", CertStatus: "已认证", PoolID: "pool-prod", PoolName: "生产资源池", IsolationMode: "共享服务", ProductIDs: []string{"sku-general", "sku-batch"}, Products: []string{"通用 Token", "批量 Token"}, CashAvailable: 132540, CashFrozen: 0, TotalSpent: 962340, MonthlyBudget: 100000, UserCount: 41, Since: "2026-10"},
			{ID: "t-sgcc", Name: "国家电网", Industry: "能源", Level: "KA 客户", Contact: "王建国", Phone: "136****5512", Status: "active", CertStatus: "已认证", PoolID: "pool-prod", PoolName: "生产资源池", IsolationMode: "共享服务", ProductIDs: []string{"sku-general", "sku-batch"}, Products: []string{"通用 Token", "批量 Token"}, CashAvailable: 78300, CashFrozen: 0, TotalSpent: 618420, MonthlyBudget: 80000, UserCount: 19, Since: "2026-10"},
			{ID: "t-csa", Name: "南方航空", Industry: "航空", Level: "标准客户", Contact: "陈晓雯", Phone: "137****9043", Status: "active", CertStatus: "已认证", PoolID: "pool-prod", PoolName: "生产资源池", IsolationMode: "共享服务", ProductIDs: []string{"sku-perf"}, Products: []string{"高性能 Token"}, CashAvailable: 24860, CashFrozen: 0, TotalSpent: 208150, MonthlyBudget: 50000, UserCount: 11, Since: "2026-11"},
			{ID: "t-gwm", Name: "长城汽车", Industry: "汽车", Level: "标准客户", Contact: "赵鹏飞", Phone: "135****3318", Status: "active", CertStatus: "已认证", PoolID: "pool-share", PoolName: "共享资源池", IsolationMode: "共享服务", ProductIDs: []string{"sku-batch", "sku-embed"}, Products: []string{"批量 Token", "向量 Token"}, CashAvailable: 9120, CashFrozen: 0, TotalSpent: 124300, MonthlyBudget: 30000, UserCount: 8, Since: "2026-11"},
			{ID: "t-zj", Name: "浙江某市政务云", Industry: "政务", Level: "KA 客户", Contact: "孙志强", Phone: "188****7745", Status: "pending", CertStatus: "待审核", PoolName: "-", IsolationMode: "专属部署", ProductIDs: []string{}, Products: []string{}, CashAvailable: 0, CashFrozen: 0, TotalSpent: 0, MonthlyBudget: 0, UserCount: 0, Since: "2026-12"},
		},

		QuotaGrants: []domain.TokenQuotaGrant{
			{ID: "qg-gx-1", TenantID: "t-gx", ProductID: "sku-excl", ProductName: "专属 Token · 国信证券", SourceType: "exclusive", SourceRef: "ORD-20261212-0091", TotalTokens: 200_000_000, UsedTokens: 92_000_000, RemainingTokens: 108_000_000, ExpiresAt: "2027-12-01", CreatedAt: "2026-12-01", Status: "active"},
			{ID: "qg-gx-2", TenantID: "t-gx", ProductID: "sku-embed", ProductName: "向量 Token", SourceType: "package", SourceRef: "ORD-20261020-0041", TotalTokens: 1_000_000_000, UsedTokens: 240_000_000, RemainingTokens: 760_000_000, ExpiresAt: "2027-10-20", CreatedAt: "2026-10-20", Status: "active"},
			{ID: "qg-cmb-1", TenantID: "t-cmb", ProductID: "sku-general", ProductName: "通用 Token", SourceType: "package", SourceRef: "ORD-20261210-0087", TotalTokens: 200_000_000, UsedTokens: 48_000_000, RemainingTokens: 152_000_000, ExpiresAt: "2027-03-10", CreatedAt: "2026-12-10", Status: "active"},
		},

		APIKeys: []domain.APIKey{
			{ID: "k1", TenantID: "t-gx", TenantName: "国信证券", Name: "生产环境主密钥", KeyPrefix: DemoGuosenAPIKey[:12], MaskedKey: auth.MaskAPIKey(DemoGuosenAPIKey), KeyHash: auth.HashAPIKey(DemoGuosenAPIKey), Project: "智能投研", AllowedProductIDs: []string{"sku-excl", "sku-general", "sku-flagship", "sku-perf", "sku-batch"}, ProductDisplay: "专属 Token · 国信证券 / 通用 Token", RPM: 600, TPM: 2000000, QuotaTokens: 0, UsedTokens: 182_000_000, Status: "on", CreatedAt: "2026-09-12", ExpiresAt: "2027-09-12", IPWhitelist: "不限"},
			{ID: "k2", TenantID: "t-gx", TenantName: "国信证券", Name: "投研 Agent 专用", KeyPrefix: "sk-tf-2c7e00", MaskedKey: "sk-tf-2c7e****d04b", KeyHash: auth.HashAPIKey("sk-tf-2c7e0000000000d04b"), Project: "智能投研", AllowedProductIDs: []string{"sku-excl"}, ProductDisplay: "专属 Token · 国信证券", RPM: 300, TPM: 1000000, QuotaTokens: 50_000_000, UsedTokens: 31_200_000, Status: "on", CreatedAt: "2026-10-08", ExpiresAt: "2027-04-08", IPWhitelist: "10.24.8.0/24"},
			{ID: "k3", TenantID: "t-gx", TenantName: "国信证券", Name: "知识库检索", KeyPrefix: DemoEmbedAPIKey[:12], MaskedKey: auth.MaskAPIKey(DemoEmbedAPIKey), KeyHash: auth.HashAPIKey(DemoEmbedAPIKey), Project: "知识库问答", AllowedProductIDs: []string{"sku-embed"}, ProductDisplay: "向量 Token", RPM: 1200, TPM: 5000000, QuotaTokens: 1_000_000_000, UsedTokens: 240_000_000, Status: "on", CreatedAt: "2026-10-20", ExpiresAt: "2027-10-20", IPWhitelist: "不限"},
			{ID: "k4", TenantID: "t-gx", TenantName: "国信证券", Name: "测试环境", KeyPrefix: "sk-tf-9a4f00", MaskedKey: "sk-tf-9a4f****1c68", KeyHash: auth.HashAPIKey("sk-tf-9a4f00000000001c68"), Project: "智能投研", AllowedProductIDs: []string{"sku-excl"}, ProductDisplay: "专属 Token · 国信证券", RPM: 60, TPM: 100000, QuotaTokens: 10_000_000, UsedTokens: 4_120_000, Status: "off", CreatedAt: "2026-11-15", ExpiresAt: "2026-12-31", IPWhitelist: "192.168.1.0/24"},
			{ID: "k5", TenantID: "t-cmb", TenantName: "招商银行", Name: "招商银行智能客服主密钥", KeyPrefix: DemoCMBAPIKey[:12], MaskedKey: auth.MaskAPIKey(DemoCMBAPIKey), KeyHash: auth.HashAPIKey(DemoCMBAPIKey), Project: "智能客服", AllowedProductIDs: []string{"sku-general", "sku-batch"}, ProductDisplay: "通用 Token / 批量 Token", RPM: 600, TPM: 2000000, QuotaTokens: 0, UsedTokens: 68_400_000, Status: "on", CreatedAt: "2026-10-15", ExpiresAt: "2027-10-15", IPWhitelist: "不限"},
		},

		Orders: []domain.Order{
			{ID: "ORD-20261212-0091", TenantID: "t-gx", TenantName: "国信证券", Project: "智能投研", ProductID: "sku-excl", ProductName: "专属 Token · 国信证券", OrderType: "专属服务", AmountLabel: "2 亿 Token", TokenAmount: 200_000_000, TotalPrice: 2160000, PriceDisplay: "¥2,160,000", PriceVersion: "v1.0", Status: "active", CreatedAt: "2026-12-01", ExpireAt: "2027-12-01", PayMethod: "对公转账", ContractNo: "HT-2026-GX-001"},
			{ID: "ORD-20261210-0087", TenantID: "t-cmb", TenantName: "招商银行", Project: "智能客服", ProductID: "sku-general", ProductName: "通用 Token 季度包", PackageID: "pkg-2", OrderType: "套餐", AmountLabel: "2 亿 Token", TokenAmount: 200_000_000, TotalPrice: 3800, PriceDisplay: "¥3,800", PriceVersion: "v1.2", Status: "active", CreatedAt: "2026-12-10", ExpireAt: "2027-03-10", PayMethod: "线上支付", ContractNo: "HT-2026-CMB-012"},
			{ID: "ORD-20261209-0083", TenantID: "t-sgcc", TenantName: "国家电网", Project: "设备巡检助手", ProductID: "sku-general", ProductName: "通用 Token", OrderType: "按量", AmountLabel: "按实际用量", TokenAmount: 0, TotalPrice: 0, PriceDisplay: "¥1.2 / ¥3.6 每百万", PriceVersion: "v1.2", Status: "active", CreatedAt: "2026-12-09", ExpireAt: "长期", PayMethod: "对公转账", ContractNo: "HT-2026-SGCC-004"},
			{ID: "ORD-20261208-0079", TenantID: "t-csa", TenantName: "南方航空", Project: "行程推荐", ProductID: "sku-perf", ProductName: "高性能 Token", OrderType: "按量", AmountLabel: "按实际用量", TokenAmount: 0, TotalPrice: 0, PriceDisplay: "¥1.8 / ¥5.4 每百万", PriceVersion: "v1.0", Status: "active", CreatedAt: "2026-12-08", ExpireAt: "长期", PayMethod: "线上支付", ContractNo: "HT-2026-CSA-002"},
			{ID: "ORD-20261211-0089", TenantID: "t-gx", TenantName: "国信证券", Project: "知识库问答", ProductID: "sku-batch", ProductName: "批量生产 百万条包", PackageID: "pkg-4", OrderType: "套餐", AmountLabel: "1 亿 Token", TokenAmount: 100_000_000, TotalPrice: 1600, PriceDisplay: "¥1,600", PriceVersion: "v1.1", Status: "pending", CreatedAt: "2026-12-11", ExpireAt: "-", PayMethod: "待支付", ContractNo: "-"},
			{ID: "ORD-20261205-0071", TenantID: "t-cmb", TenantName: "招商银行", Project: "智能客服", ProductID: "sku-general", ProductName: "通用 Token 体验包", PackageID: "pkg-1", OrderType: "套餐", AmountLabel: "500 万 Token", TokenAmount: 5_000_000, TotalPrice: 120, PriceDisplay: "¥120", PriceVersion: "v1.2", Status: "expired", CreatedAt: "2026-12-05", ExpireAt: "2026-12-12", PayMethod: "线上支付", ContractNo: "-"},
		},

		Bills: []domain.Bill{
			{ID: "BILL-202611-GX", Period: "2026-11", TenantID: "t-gx", TenantName: "国信证券", InputTokens: 84_200_000, OutputTokens: 21_800_000, CachedTokens: 12_400_000, Amount: 186420.00, Status: "paid", IssuedAt: "2026-12-01", Type: "月账单"},
			{ID: "BILL-202612-GX", Period: "2026-12（至今）", TenantID: "t-gx", TenantName: "国信证券", InputTokens: 41_800_000, OutputTokens: 10_900_000, CachedTokens: 6_200_000, Amount: 92180.00, Status: "unpaid", IssuedAt: "-", Type: "实时累计"},
			{ID: "BILL-202611-CMB", Period: "2026-11", TenantID: "t-cmb", TenantName: "招商银行", InputTokens: 124_000_000, OutputTokens: 31_800_000, CachedTokens: 28_600_000, Amount: 84320.00, Status: "paid", IssuedAt: "2026-12-01", Type: "月账单"},
			{ID: "BILL-202611-SGCC", Period: "2026-11", TenantID: "t-sgcc", TenantName: "国家电网", InputTokens: 68_200_000, OutputTokens: 29_400_000, CachedTokens: 0, Amount: 56140.00, Status: "paid", IssuedAt: "2026-12-01", Type: "月账单"},
		},

		Invoices: []domain.Invoice{
			{ID: "INV-202612-001", TenantID: "t-gx", BillID: "BILL-202611-GX", Amount: 186420.00, InvoiceType: "增值税专用发票", Title: "国信证券股份有限公司", TaxNo: "91440300192235XXXX", Email: "finance@guosen.com.cn", AppliedAt: "2026-12-02", Status: "issued"},
			{ID: "INV-202612-002", TenantID: "t-gx", BillID: "BILL-202612-GX", Amount: 92180.00, InvoiceType: "增值税专用发票", Title: "国信证券股份有限公司", TaxNo: "91440300192235XXXX", Email: "finance@guosen.com.cn", AppliedAt: "2026-12-12", Status: "review"},
		},

		Ledger: []domain.LedgerEntry{
			{ID: "ldg-01", Time: "2026-12-12 18:42", TenantID: "t-gx", TenantName: "国信证券", Type: "消费扣减", Description: "Token 消耗（智能投研）", CashDelta: -1284.20, QuotaDelta: -21_400_000, CashBalance: 486200.00, ReferenceID: "BILL-202612-GX", ImmutableRef: "sha256:8f3a21"},
			{ID: "ldg-02", Time: "2026-12-12 12:10", TenantID: "t-gx", TenantName: "国信证券", Type: "额度冻结", Description: "批量任务预授权", CashDelta: -12000.00, QuotaDelta: 0, CashBalance: 487484.20, ReferenceID: "bat-20261212-01", ImmutableRef: "sha256:9c2b10"},
			{ID: "ldg-03", Time: "2026-12-11 09:30", TenantID: "t-gx", TenantName: "国信证券", Type: "充值", Description: "对公转账到账", CashDelta: 500000.00, QuotaDelta: 0, CashBalance: 499484.20, ReferenceID: "PAY-20261211-003", ImmutableRef: "sha256:7d1e44"},
			{ID: "ldg-04", Time: "2026-12-01 10:00", TenantID: "t-gx", TenantName: "国信证券", Type: "额度发放", Description: "专属 Token 年度额度", CashDelta: -2160000.00, QuotaDelta: 200_000_000, CashBalance: -515.80, ReferenceID: "ORD-20261212-0091", ImmutableRef: "sha256:4a9c02"},
			{ID: "ldg-05", Time: "2026-11-30 23:59", TenantID: "t-gx", TenantName: "国信证券", Type: "账单支付", Description: "11 月账单", CashDelta: -186420.00, QuotaDelta: 0, CashBalance: 2159484.20, ReferenceID: "BILL-202611-GX", ImmutableRef: "sha256:1b8e99"},
		},

		Alerts: []domain.Alert{
			{ID: "al-01", Level: "err", Title: "广州推理集群C 节点异常", Detail: "gz-c-node-02 GPU 掉卡，节点已隔离", Time: "19:04", Target: "算力接入", Status: "open", CreatedAt: nowDateTime},
			{ID: "al-02", Level: "warn", Title: "ep-qw3-14-gz 产能接近上限", Detail: "利用率 98%，可售产能不足 400 Tokens/s", Time: "18:52", Target: "Token 生产", Status: "open", CreatedAt: nowDateTime},
			{ID: "al-03", Level: "warn", Title: "长城汽车 账户余额不足", Detail: "可用余额 ¥9,120，低于阈值 ¥10,000", Time: "17:30", Target: "企业客户", Status: "open", CreatedAt: nowDateTime},
			{ID: "al-04", Level: "info", Title: "Qwen3-VL-72B 部署中", Detail: "专属集群D 已分配 8 卡，预计 20 分钟完成", Time: "17:40", Target: "模型工厂", Status: "ack", CreatedAt: nowDateTime},
			{ID: "al-05", Level: "warn", Title: "国信证券 批量任务超时率偏高", Detail: "bat-20261211-02 失败率 0.48%", Time: "16:12", Target: "Token 生产", Status: "ack", CreatedAt: nowDateTime},
		},

		AuditLogs: []domain.AuditLog{
			{ID: "aud-1", Time: "19:10:22", CreatedAt: nowDateTime, User: "张明远（国信证券）", TenantID: "t-gx", Category: "用户操作", Action: "创建 API Key", Target: "生产环境主密钥", IP: "10.24.3.18", Result: "成功", TraceID: "trace-8f3a2101"},
			{ID: "aud-2", Time: "18:45:06", CreatedAt: nowDateTime, User: "运营-王芳", Category: "管理员操作", Action: "商品价格调整", Target: "通用 Token 输出价 ¥3.6", IP: "10.0.1.24", Result: "已审批", TraceID: "trace-8f3a2102"},
			{ID: "aud-3", Time: "17:40:12", CreatedAt: nowDateTime, User: "平台管理员", Category: "管理员操作", Action: "模型部署", Target: "Qwen3-VL-72B → 专属集群D", IP: "10.0.1.5", Result: "进行中", TraceID: "trace-8f3a2103"},
			{ID: "aud-4", Time: "16:20:41", CreatedAt: nowDateTime, User: "李思涵（招商银行）", TenantID: "t-cmb", Category: "用户操作", Action: "提交批量任务", Target: "全网舆情情感分析-12月", IP: "10.31.2.9", Result: "成功", TraceID: "trace-8f3a2104"},
			{ID: "aud-5", Time: "15:02:33", CreatedAt: nowDateTime, User: "运营-王芳", Category: "管理员操作", Action: "企业资质审核", Target: "浙江某市政务云", IP: "10.0.1.24", Result: "待处理", TraceID: "trace-8f3a2105"},
			{ID: "aud-6", Time: "14:11:08", CreatedAt: nowDateTime, User: "系统", TenantID: "t-gx", Category: "计量冲正", Action: "用量冲正", Target: "req-8f3a1d 超时请求补记", IP: "-", Result: "成功", TraceID: "trace-8f3a2106"},
		},
	}
}
