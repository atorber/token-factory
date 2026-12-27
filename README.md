# Token 工厂管理平台

基于 [Token工厂-SOW-V1.0.md](docs/Token工厂-SOW-V1.0.md) 与原交互原型（已归档至 `prototype/`）升级建设的**企业级 Token 生产、供应、交易与消费一体化管理平台**。

当前版本采用 **Go 零外部依赖模块化单体（控制面 + OpenAI-compatible 推理网关 + 异步 Worker）+ React 19 / TypeScript / Vite 前端**，**单机免数据库、免中间件一键启动**，通过清晰的接口抽象支持后续平滑接入 PostgreSQL、Redis、ClickHouse、Kafka 与真实算力底座。

## 核心能力

- **全链路 23 个业务页面（前后端真实打通）**：
  - **S01 算力资源接入**：Mock 算力底座适配器（`ComputeProvider` 接口）、集群/资源池管理、节点监控与隔离恢复
  - **S02 模型工厂**：模型仓库、Tokenizer 与后端实时 Token 预估、模型部署与扩缩容、**可配置真实 OpenAI-compatible 上游端点**（vLLM / SGLang / DeepSeek / 通义千问 / OpenAI）的 Endpoint 管理与在线流式测试、模型评测与准入
  - **S03 Token 生产工厂**：实时在线 Token 生产（SSE 实时推送 + 全链路追踪 + 计量冲正）、离线批量 JSONL 推理引擎（Worker 异步执行 + 断点重试 + 结果文件下载）、三级智能调度与自动熔断、产能管理与专属预留
  - **S04 商品与供应**：Token 商品 SKU（与模型解耦）、版本化定价管理（标准价/阶梯价/客户合同价/审批生效）、套餐管理
  - **S05/S06 企业服务与交易结算**：商品市场、采购订单状态机、SHA-256 哈希 API Key 管理、多维用量分析、账单/充值/发票、**请求日志 / Usage / 账单三方实时对账**与不可变账本流水
  - **S07/S08 平台运营与安全底座**：运营驾驶舱、10 步业务闭环演示、企业客户准入与额度发放、告警中心、不可篡改审计日志、JWT + RBAC 多租户权限隔离
- **真实 OpenAI-Compatible 数据面网关（`/v1/*`）**：
  - `GET /v1/models`
  - `POST /v1/chat/completions`（支持真实流式 SSE 与非流式）
  - `POST /v1/completions`
  - `POST /v1/embeddings`
  - `POST /v1/batches` / `GET /v1/batches/{id}`
  - `GET /v1/usage`

## 目录结构

```text
token-factory/
├── backend/              # Go 1.24 后端（零第三方依赖，内嵌存储与推理网关）
│   ├── cmd/server/       # 启动入口（同时托管编译后的前端静态产物）
│   └── internal/
│       ├── domain/       # 核心领域实体与状态机（遵循 SOW 第十八章七大原则）
│       ├── store/        # 并发安全内存存储 + data/state.json 原子持久化
│       ├── auth/         # HS256 JWT + RBAC + API Key SHA-256 哈希与 CIDR 白名单
│       ├── compute/      # S01 ComputeProvider 接口 + Mock 算力底座实现
│       ├── gateway/      # S03 OpenAI-compatible 网关 + 三级路由 + 滑动窗口限流 + 熔断 + 真实上游代理
│       ├── metering/     # S05 幂等计量 + 三口径分离 + 套餐优先扣减 + 不可变账本 + 三方对账
│       ├── worker/       # 异步部署推进、批量 JSONL 执行、定时指标采集
│       ├── sse/          # 进程内 EventBus + SSE 实时推送
│       └── api/          # S01-S08 全域控制面 REST API
├── web/                  # React 19 + TypeScript + Vite 前端（全部 23 个页面）
├── docs/
│   ├── Token工厂-SOW-V1.0.md  # 功能需求基线（SOW）
│   └── ARCHITECTURE.md        # 架构设计与中间件演进映射
├── prototype/            # 历史单文件交互原型归档
└── Makefile              # 一键构建、启动与测试
```

## 快速启动（单机零依赖）

前置环境：Go 1.24+、Node 20+。无需安装 MySQL / PostgreSQL / Redis / Kafka。

### 方式一：单进程一键构建并运行（推荐体验）

```bash
make run
```

启动后直接访问：<http://localhost:8080>

### 方式二：前后端开发热更新模式

终端 1（启动 Go 后端 + 推理网关，监听 `:8080`）：

```bash
make dev-api
```

终端 2（启动 Vite 前端，监听 `:5173` 并自动代理 `/api` 与 `/v1`）：

```bash
make dev-web
```

## 内置演示账号与实测 API Key

| 账号 | 密码 | 角色 | 说明 |
|---|---|---|---|
| `admin` | `admin123` | 平台运营管理员 | 拥有 S01–S08 全部管理与运营视角权限 |
| `guosen` | `guosen123` | 企业管理员（国信证券） | 仅可见企业服务门户，多租户数据隔离 |
| `cmb` | `cmb123` | 企业管理员（招商银行） | 仅可见招商银行订单、密钥、用量与账单 |

系统预置了可直接调用 `/v1/*` 推理网关的演示 API Key（国信证券）：

```bash
curl http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer sk-tf-demo-guosen-8f3a9b2c1d4e5f6a91c" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "tf-general",
    "messages": [{"role": "user", "content": "介绍一下 Token 工厂的核心架构"}],
    "stream": false
  }'
```

### 对接真实 OpenAI-compatible 模型端点

1. 进入左侧菜单 **「模型工厂 → 推理服务 Endpoint」**；
2. 点击任意 Endpoint 的 **「上游配置」**，切换为 **「真实 OpenAI-compatible 上游端点」**；
3. 填写上游 `Base URL`（如本地 `http://localhost:8000/v1`、DeepSeek 或通义千问兼容端点）、`API Key` 与上游模型名并保存；
4. 点击 **「测试」** 或使用 OpenAI SDK 调用本平台 `/v1/chat/completions`，即可完成真实流式代理、TTFT 观测、Usage 提取、额度扣减与账单生成。

## 测试与验证

```bash
make test
```

数据默认持久化到 `data/state.json`（删除该文件或点击右上角「重置数据」即可恢复初始基线）。详细架构与后续数据库/中间件演进指南见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
