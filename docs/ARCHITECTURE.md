# Token 工厂管理平台 · 系统架构与演进设计

本文档基于 [Token工厂-SOW-V1.0.md](./Token工厂-SOW-V1.0.md) 与历史交互原型（`prototype/`），定义「单机零中间件闭环起步 → 生产中间件平滑演进」的完整技术架构。

## 1. 架构总览

平台采用 **控制面与数据面分离、控制面模块化单体** 的架构，单进程即可在本地直接跑通从算力接入到账单结算的全部业务闭环，同时通过清晰接口抽象保证未来无缝替换数据库与中间件。

```mermaid
flowchart LR
    Web["Web 前端\n(React + TS + Vite)\n运营后台 / 企业门户"] -->|/api/v1/* + /api/v1/stream| API["Control Plane\n(Go REST API + Auth/RBAC + Audit)"]
    SDK["企业客户端 / OpenAI SDK / curl"] -->|/v1/*| GW["Data Plane\n(OpenAI-Compatible Gateway\n限流/路由/熔断/SSE)"]

    API --> Domain["领域服务与状态机\n(S01~S08)"]
    GW --> Router["三级智能调度 & 熔断器"]
    Router --> Upstream["Inference Upstream Adapter\nMock 模拟 | 真实 OpenAI 兼容上游"]
    GW --> Metering["计量/计费/不可变账本引擎"]
    Domain --> Compute["ComputeProvider Adapter\nMock 算力底座 (预留 K8s/底座 API)"]
    Domain --> Worker["异步 Worker\n(批量推理/部署推进/压测/健康检查)"]
    Domain --> Store["Repository 接口\n(当前: 内存 + 原子 JSON 快照)"]
    Metering --> Store
    Metering --> Bus["EventBus (内存 SSE)\n未来 -> Kafka/Redis PubSub"]
    Bus --> Web
```

## 2. SOW 第十八章七大核心原则落地

1. **模型与 Token 商品分离**：`Model` / `ModelVersion` -> `Deployment` -> `Endpoint` -> `TokenProduct(SKU)` -> `PriceVersion`，多对多解耦。
2. **生产、供应、交易分离**：`production` 负责请求执行、路由、批量任务与产能；`catalog` 负责商品、价格版本与套餐；`billing` 负责订单、计量、计费、账户与账本。
3. **计量、计费、账本三层分离**：
   - `UsageEvent`：以 `request_id` 为幂等键，独立记录 `model_usage`、`billable_usage`、`cost_usage`，支持补记与冲正。
   - `BillingDetail`：绑定请求命中时的 `price_version_id` 与折扣规则快照。
   - `LedgerEntry`：不可变账务流水，严格区分 `CashAccount`（账户可用/冻结余额）与 `TokenQuotaGrant`（多套餐/赠送额度，先到期先扣减）。
4. **产能与额度分离**：`Capacity` 归属生产侧 Endpoint（总产能/已占用/专属预留/可售）；`Quota` 归属消费侧租户/套餐/API Key。
5. **自营与第三方统一建模**：`Supplier` 实体贯穿模型、商品与账单，一期内置 `平台自营` 并预留第三方供应商扩展字段。
6. **交易与生产解耦**：网关推理仅校验租户订阅授权、API Key 权限、限流与可用额度/余额，不耦合订单审批流程。
7. **核心对象版本化**：模型版本、商品版本、价格版本均独立追踪，历史账单可完整回溯。

## 3. 单机起步与中间件演进映射

| 能力抽象接口 | 当前单机实现（零外部依赖） | 后续生产中间件替换 |
|---|---|---|
| `store.Repository` | 内存并发安全状态 + `data/state.json` 原子持久化 | PostgreSQL（业务/账本）+ ClickHouse/TimescaleDB（用量明细） |
| `gateway.RateLimiter` | 进程内滑动窗口 RPM/TPM 限流器 | Redis + Lua 分布式滑动窗口 |
| `sse.Broker` | 进程内 Channel Pub/Sub + SSE | Redis Pub/Sub / NATS / Kafka |
| `worker.BatchEngine` | 进程内 Goroutine Worker 池 + `data/objects/` | Kafka/RabbitMQ + MinIO/S3 + 独立 Worker 集群 |
| `compute.Provider` | `MockComputeProvider`（模拟集群/节点/部署/指标） | 真实资源底座 OpenAPI / Kubernetes GPU Operator |
| `gateway.Upstream` | `mock` 模拟引擎 + `openai_compat` 真实 HTTP/SSE 代理 | 真实 vLLM / SGLang / TEI 集群端点 |

## 4. API 契约概览

- **认证与会话**：`POST /api/v1/auth/login`、`GET /api/v1/auth/me`、`POST /api/v1/auth/switch-demo`
- **实时流推送**：`GET /api/v1/stream`（SSE：请求事件、产能波动、告警、批量任务进度）
- **S01 算力接入**：`/api/v1/compute/{clusters,pools,nodes,adapter,sync}`
- **S02 模型工厂**：`/api/v1/models`、`/api/v1/tokenizers`、`/api/v1/deployments`、`/api/v1/endpoints`（含上游 OpenAI-compatible 端点配置与在线测试）、`/api/v1/evals`
- **S03 Token 生产**：`/api/v1/production/{requests,batches,routes,capacity}`
- **S04 商品与供应**：`/api/v1/catalog/{products,prices,packages}`
- **S05/S06 企业服务与交易结算**：`/api/v1/enterprise/{market,orders,keys,usage,bills,reconciliation,invoices,ledger,recharge}`
- **S07/S08 平台运营与审计**：`/api/v1/ops/{overview,tenants,alerts,audit}`
- **OpenAI 兼容数据面网关（API Key 鉴权）**：
  - `GET /v1/models`
  - `POST /v1/chat/completions`（支持真实 SSE 流式 & 非流式）
  - `POST /v1/completions`
  - `POST /v1/embeddings`
  - `POST /v1/batches` / `GET /v1/batches/{id}`
  - `GET /v1/usage`
