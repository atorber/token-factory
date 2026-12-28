# 独立部署契约与测试环境适配器说明（M5-D）

版本 1.0 · 2026-12-28 · 依据 **当前代码实际能力**（base `1d55a53`，含 M0–M4）逐项核对。本文档为 M5-D 交付物，不修改后端生产实现、前端、QA 测试与 M0–M4 契约正文；凡当前实现未提供运行时配置入口的能力，均如实标注为「缺口/仅代码层可注入」，不虚构支持。

关联：[设计总览](README.md) · [05 技术架构](05-architecture.md) · [06 交付与验收](06-delivery.md) · [M0–M4 契约](contracts/) · 配置模板见 [`deploy/`](../../deploy/README.md)。

---

## 1. 目标部署形态与模块/数据所有权

### 1.1 当前默认：单机单进程（零外部中间件）

- 一个 Go 进程 `backend/cmd/server` 内同时承载：控制面 API（`/api/v1/*`、`/api/v2/*`）、OpenAI-compatible 数据面网关（`/v1/*`）、异步 Worker（遥测/部署推进/批量推理，进程内 goroutine 池）、SSE（进程内 `sse.Broker`）、本地单写存储（`internal/store`）、以及 M0–M4 全部领域服务与 Mock 适配器。
- 前端 React 静态产物由同一进程经 SPA fallback 托管（存在 `WEB_DIST_DIR` 时），否则仅提供 API。
- 数据落盘为本地目录：`DATA_FILE` 所在父目录下的 `m0/` 子目录（`commits.jsonl` 日志 + `snapshot.json`/`snapshot.prev.json` 快照 + `head` 下界 + `quarantine/` 隔离区），与对象/批量产物目录 `OBJECT_DIR`。

### 1.2 演进契约：控制面 / 网关 / Worker 独立部署（目标形态，尚未实现）

模块与数据所有权沿用 05-architecture §1 表，逐模块对应当前 Go 包：

| 模块 | 数据所有权 | 当前实现路径 | 独立部署入口现状 |
|---|---|---|---|
| identity | 工厂/部门/租户/项目/角色绑定 | `internal/identity`（包内包外分别收敛授权/写路径） | 无独立进程，随控制面 |
| supply | 供应快照/需求单/交付/分配 | `internal/supply` + `internal/compute.Marketplace` | 无独立进程 |
| quality / production | 配方/测试/基线/产线/资源组 | `internal/quality`、`internal/production`（RuntimeAdapter：Deploy/Scale/Drain/Inspect/Rollback） | 无独立进程 |
| planning | 产能快照/分片锁定 | `internal/planning`（唯一产能写入口 CapacityLocker） | 无独立进程 |
| commerce | 客户/SKU/合同/价格权益 | `internal/commerce`（Quote/Activate/PublishSnapshot，报价成交共用纯函数） | 无独立进程 |
| gateway / routing | 鉴权/限额预占/请求/决策/尝试 | `internal/gateway`、`internal/routing`（`/v1/*`） | 无独立进程，随控制面同进程 |
| metering / billing | 用量/计费行/账单/账户/冲正 | `internal/metering`、`internal/billing` | 无独立进程 |
| costing / analytics | 费用/分摊/利润视图 | `internal/costing`、`internal/analytics` | 无独立进程 |
| worker / events | 任务/检查点/事件/订阅游标 | `internal/worker`（进程内）+ `internal/sse`（仅前端通知） | Worker 逻辑在进程内 goroutine，无独立 `cmd/worker` |
| store | 全量状态 | `internal/store`（内存读模型 + JSON 快照 + 追加事件） | 单进程内，无独立存储服务 |

**当前共享单写者 store 的多进程限制（关键约束）**：`internal/store` 通过 `Flock(LOCK_EX|LOCK_NB)` 对 `DATA_FILE` 父目录加**独占目录锁**（`store/disk.go` `OpenWithSeed`），同一数据目录只允许一个进程打开；`Store.writer sync.Mutex` 串行化所有写操作。因此：

- 多进程独立部署前必须替换本地单写 store（PostgreSQL 事务存储 + Redis 共享配额 + 消息队列/MQ），否则第二个进程会因 `exclusive store lock` 直接拒绝启动。
- 同一数据目录不得并行启动两个写服务；即使指向不同 `DATA_FILE` 但落在同一父目录，也会因目录锁冲突而拒启。
- 单一进程内已满足「隔离副本校验、业务数据/幂等收据/待投递事件同一次提交」（`Store.publish` 追加带校验的 commit 记录并 `fsync` 落盘后才发布内存版本）。

### 1.3 事件 / 存储 / API 契约

- 存储文件与 schema version 见 `internal/platform/m0.go`：`SchemaVersion = 2`、`JournalFile = commits.jsonl`、`SnapshotFile = snapshot.json`、`PreviousFile = snapshot.prev.json`。
- 写入语义：同键同内容返回首次结果（幂等收据按 `scope+NUL+key`），同键异内容返回 409；修订使用 `If-Match`；写入使用 `Idempotency-Key`。错误体含 `code/message/traceId/retryable/details`。
- 控制面在途请求固定快照 / 撤销 Key 立即失效 / 控制面快照发布：为 05-architecture §4 的目标契约；当前 `gateway` 对请求按 Key 鉴权、限流、路由决策在单进程内存内完成，**尚无跨进程「控制面快照发布 → 网关原子切换」的独立实现**（单进程内状态即发布即生效）。独立部署落地前需在 gateway 与 control-plane 之间补快照发布/订阅通道。

---

## 2. 配置清单（逐项对照 `backend/cmd/server/main.go` 实际读取）

生产代码实际读取的环境变量（`envOr`/`os.Getenv`，见 `main.go` 49–55 行 + `envOr`）：

| 环境变量 | 默认值 | 说明（按实现） | 生产必填/约束 |
|---|---|---|---|
| `APP_ENV` | — | 仅当值为 `development` 且 `ENABLE_DEMO=true` 才进入 demo 分支；否则一律按生产自检 | 生产：不设为 `development`（或不设） |
| `ENABLE_DEMO` | — | 为 `true` 时配合 `APP_ENV=development` 启 demo；若 `APP_ENV` 非 development 但 `ENABLE_DEMO=true`，触发生产自检并**拒启** | 生产：必须非 `true`（或删除） |
| `JWT_SECRET` | — | HS256 JWT 签名密钥；`strings.TrimSpace` 后校验 | 生产必填，`len ≥ 32` 且不得等于内置 dev secret `token-factory-local-dev-secret-2026` |
| `BOOTSTRAP_ADMIN_PASSWORD` | — | 首启创建平台管理员（`usr-admin`/`admin`/平台管理员）的密码，经 `auth.HashPassword` 只存摘要 | 生产必填，`len(TrimSpace) ≥ 12` |
| `PORT` | `8080` | HTTP 监听端口（`:PORT`，绑定所有网卡） | 生产按需 |
| `DATA_FILE` | `../data/state.json` | 状态文件路径；实际数据写入其父目录下 `m0/` 子目录，并对父目录加独占锁 | 生产建议指向独立卷/目录（见 §5 备份） |
| `OBJECT_DIR` | `<DATA_FILE 目录>/objects` | 批量子结果/对象输出目录，`MkdirAll 0700` | 生产建议独立目录 |
| `WEB_DIST_DIR` | `../web/dist` | 前端静态产物目录；存在且为目录时挂 SPA fallback | 可选；纯 API 部署可指向不存在路径 |
| `BOTTLENECK_BUDGETS` | — | 可选 JSON 声明：`{"<瓶颈ID>":{"inputTps":N,"outputTps":N,"feasible":[{"inputTps":N,"outputTps":N}]}}`，为 V2.1 C3 共享瓶颈联合核算（`planning.WithBottleneckGroups`，A-CONTRACTS §3.3）提供可审计上限来源。缺省/空声明安全（共享瓶颈不联合核算，锁路径按 supply 独立核算）；畸形声明记录日志并忽略（回退独立核算，绝不虚构预算）。成员归属由已持久化的 M1 容量快照 `Bottleneck` 归因推导 | 可选（V2.1 共享瓶颈联合扣减用）；不影响启动自检 |

生产模式禁用项与启动自检（`main.go` 53–68 行）与拒启行为：

1. 非 demo 分支下，若 `ENABLE_DEMO=true`、或 `JWT_SECRET` 为空/小于 32 字节/等于 dev secret、或 `BOOTSTRAP_ADMIN_PASSWORD` 去空格后小于 12 字节，则**拒绝启动**：先对 `DATA_FILE` 做 `Lstat` 判定是否遗留旧版单文件快照，是则执行只读迁移预检（`migration.ModeCheck`，见 §5）并返回 `store.ErrLegacy`；否则返回 `require JWT_SECRET (32+ bytes), BOOTSTRAP_ADMIN_PASSWORD (12+ bytes) and demo disabled`。
2. demo 分支（`APP_ENV=development && ENABLE_DEMO=true`）：允许空 `JWT_SECRET`（回退到 dev secret），主题固定为 `usr-ops-1`；种子使用 `DefaultSeedState`（含演示账号 `admin/admin123`、`guosen/guosen123`、`cmb/cmb123` 与演示 API Key `sk-tf-demo-*`、旧版 S01–S08 基线），并 `EnableDemo()` 打开 `POST /api/v1/auth/switch-demo`。
3. 生产首启（fresh store）种子仅含单个管理员 `usr-admin`（username `admin`），**不含**演示账号、演示 API Key 与旧版基线；`identity.New(..., !demo, WithBootstrapAdmin(...))` 使生产模式不调用 `SeedDemoIdentities`。

> **生产安全注意**：`DefaultSeedState`（`store/seed.go`）内的演示密码与演示 API Key 仅在 demo 分支落地；生产 fresh 种子不含它们。但若使用 inherit 自 demo 迁移来的数据目录，或曾经以 demo 模式写入过，残留的演示账号/Key 摘要仍在状态文件中——生产上线前必须旋转/禁用残余演示主体与 Key。

其他（只读/不生效）环境变量均属测试专用，生产进程不读取（详见 §3.3 缺口清单）。

计算底座 / OpenAI 上游 / SSE / 导出 / CORS 现状：

- **计算底座**：`MockComputeProvider`（`compute/adapter.go`）为默认，仅内存/状态内模拟，无外部底座配置入口；真实底座适配器未实现。
- **OpenAI-compatible 上游**：真实上游通过控制面 `PUT /api/v1/endpoints/{id}/upstream`（S02 Endpoint 上游配置：Base URL / API Key / 上游模型名）**经管理接口**配置并持久化；上游 `APIKey` 在持久化时被 `store.publish` 置空（`HasAPIKey` 单独标记），不落盘明文。无「通过环境变量配置上游」的入口。
- **Mock 运行时/市场/上游**：Mock 行为 knobs 当前仅代码层/测试层可注入（见 §3.2 与 §3.3），**无运行时 env/API 配置入口**。
- **SSE**：`GET /api/v1/stream`（`text/event-stream`）仅在单进程内 `sse.Broker` 广播，用于前端通知；订阅与查询走同一授权策略。
- **导出**：批量下载返回 `application/x-ndjson`（`handlers_prod_catalog.go`）。
- **CORS 头**：`withCORS` 包装全部路由，`Access-Control-Allow-Origin: *`，允许头 `Authorization, Content-Type, X-API-Key, Idempotency-Key, If-Match`，方法 `GET/POST/PUT/PATCH/DELETE/OPTIONS`；`OPTIONS` 返回 204。（当前无按域名收紧的生产开关，收紧需改代码。）

---

## 3. 测试环境适配器契约

> 总原则：所有 Mock 适配器均为**确定性**（固定时钟 + 已知输入 → 已知输出），测试数据隔离用 `t.TempDir()`/临时 `DATA_DIR`，**禁止写仓库 `data/`**。

### 3.1 Mock ComputeProvider（`compute/adapter.go`，`platform.ComputeProvider` 实现 `MockProvider`）

- 接口：`TestConnection / SyncResources / AllocateDeployment / ReleaseDeployment / IsolateNode / RecoverNode / TickTelemetry`。
- 行为：纯状态内确定性；`TestConnection` 需 `BaseURL` 非空；`AllocateDeployment` 不足卡报错并回滚；`TickTelemetry` 用 `MutateNoFlush`（不 fsync，仅供遥测）。
- 注入方式：**仅代码层**（构造 `compute.NewMockProvider(st)`），无运行时配置。

### 3.2 Mock ComputeMarketplace（`compute/marketplace.go`，`platform.ComputeMarketplace`）

- 接口：`QueryOffers / SubmitDemand / GetDelivery / Release / ListCharges`。
- 可配置 `Config` 与注入语义：
  - `Catalog []domain.Offer`（报价书，缺省为空目录）、`Certified map[string]bool`（标记「可售/租金」，缺失即「待测量」仅可试租）、`BatchPlan map[string][]int`（分批交付卡片，缺省单批 `min(offer.Cards, quantity)`）、`Alternatives`（主供不足/缺货时上报替代机型）、`OutOfStock`（整单缺货只报替代不给需求号）、`BillFromLagSec`（计费起点滞后秒数）、`TrialHours`/`RentHours`（计量窗口，认证后重算交期）、`Now func() string`（固定时钟）。
  - `SetCertified(machine, bool)` 建模 QA 认证（认证后交付重算租期）。
  - 计费起点：`BillFrom = shiftTime(baseTime, BillFromLagSec)`；`ListCharges` 产出 `trial|rent` + 释放后 `release` 结算行，金额为 `rate × cards`（十进制串，无浮点）。
- 注入方式：**仅代码层/测试**。`main.go` 当前硬编码 `compute.NewMarketplace(compute.Config{Now: realtime})`（**空目录**），无运行时入口加载 `Catalog/BatchPlan/Alternatives/OutOfStock`。

### 3.3 Mock RuntimeAdapter（`production/runtime.go`，`platform.RuntimeAdapter`）

- 接口：`Deploy / Scale / Drain / Inspect / Rollback`，另有 `PreheatHealthy` 观测。
- 故障注入 `LineBehavior`：`PreheatFail`（预热失败，组健康置 unhealthy、ready=0）、`KVSaturated`/`KVCapTps`/`KVThroughputTps`（KV 传输饱和/吞吐上限，Inspect 时作为联合瓶颈）、`DUnhealthy`（D 组独立不健康）。
- 注入方式：`MockRuntime.SetBehavior(lineID, LineBehavior)`，**仅代码层/测试**；`main.go` 用 `production.NewMockRuntime(realtime)` 且不设置任何 behavior。

### 3.4 Mock UpstreamAdapter（`routing/upstream.go`，`platform.UpstreamAdapter`，OpenAI-compatible）

- `NewMockUpstream(configs []domain.MockUpstreamConfig)`，按 `EndpointID` 键控；`domain.MockUpstreamConfig` 字段：`StreamAbortAfter`（流式中断注入，`>0` 触发部分交付后中断）、`DelayMs`（延迟）、`FailureRate`（`0..1` 失败率）、`OmitUsage`（用量缺失 → `source=pending` 挂账）。
- 注入方式：**仅代码层/测试**。`main.go` 与 `m3integ.New` 均调用 `routing.NewMockUpstream(nil)`（全部默认成功），`domain.M3State.MockUpstreams` 字段虽存在于状态 schema，但**未接线到运行时**（`NewMockUpstream` 从不读取 `state.MockUpstreams`）——因此上游故障/延迟/用量缺失无法通过 env 或 API 在运行态注入。

### 3.5 费用导入 / 金标账单夹具（M4）

- 金标账单与分摊断言分布于 `backend/internal/billing`、`backend/internal/costing`、`accounts` 及 acceptance（`m1/m2/m3`）测试内，作为 Go 测试内联 fixture，**无运行时费用导入 CLI/端点模板**；测试数据同样走临时目录。
- 浏览器 E2E 提供 Go 种子入口 `backend/acceptance/browser/seed`（`--data <空目录>/state.json`），用真实 `store`/`identity` 包预置 M2/M3 全链路所需状态，合同本身经真实 `/api/v2` 走通写路径；它**不接生产启动路径**，且只写指定空目录。

### 3.6 固定时钟

- 各模块通过 `WithClock(func() time.Time)`/`Now func() string`/`MockRuntime(clock)` 注入固定时钟；`main.go` 生产装配未注入（用真实时间），仅测试/QA 注入。

### 3.7 测试数据隔离

- Go 测试：`t.TempDir()` 或临时 `DATA_DIR`；`perfprobe`（`backend/cmd/perfprobe`）用一次性临时目录驱动真实 `store.Open`，不触碰仓库 `data/`。
- `migrate` CLI 的 `guardDataDir` 拒绝把默认生产 `data/` 用作输出/恢复目标（源目录只读不受影响）。
- 浏览器/acceptance：`backend/acceptance/browser/seed` 要求 `--data` 指向空目录；acceptance 用例各自建临时目录。
- 开发脚本（`deploy/scripts/*`）默认将 `DATA_FILE` 指向 `/tmp`（见 `deploy/`），不写仓库 `data/`。

### 3.8 缺口清单（当前无运行时配置入口，诚实列出）

| 项 | 现状 | 未来建议 |
|---|---|---|
| Mock Marketplace 目录/分批/替代/缺货/计费滞后 | 仅代码/测试 `Config` 注入，`main.go` 空目录 | 增加 `MARKETPLACE_JSON`（从文件加载 `Config`）或管理接口样例 |
| Mock Runtime 预热失败/KV 饱和/D 不健康 | 仅 `SetBehavior` 代码/测试注入 | 增加运行时行为注入端点或 `MOCK_RUNTIME_BEHAVIORS` 文件 |
| Mock Upstream 流式中断/延迟/失败/用量缺失 | `state.MockUpstreams` 字段存在但未接线 | 把 `MockUpstreams` 接入 `m3integ`/gateway 的 `NewMockUpstream` |
| 固定时钟 | 未注入，生产用真实时间 | 增加 `CLOCK_FIXED`（测试用）env |
| CORS 按域收紧 | 全源 `*` 硬编码 | 增加 `CORS_ORIGINS` |

---

## 4. 安全、观测与备份/恢复

### 4.1 安全（按当前实现核对）

- **Key 只存摘要**：用户密码 `auth.HashPassword` 摘要、API Key `auth.HashAPIKey`（SHA-256）摘要持久化；`store.publish` 在每次落盘前清除适配器 `AccessKey/SecretKey`、Endpoint 上游 `APIKey/HasAPIKey/ExtraHeaders`、批量 `SamplePrompts`、Deployment `EnvVars`（guard 判定）与旧审计正文（guard 判定）；`appendRecord` 命中 `secretPattern` 时返回 `ErrSensitive` 拒绝写入。
- **日志脱敏**：无原始提示词/正文/凭据写日志；`store`/`migration` 均有 `redaction` 逻辑（`migration/redaction_integration_test.go`）。
- **审计字段**：审计记录动作、操作者、时间、原因、差异摘要与追踪号（`mutateAudited` 在业务结果落库前组装审计）。
- **密钥引用（后续）**：外部凭据（底座 AccessKey/上游 API Key）当前按「进程内可读、落盘清空」处理，尚无「外部凭据经密钥引用服务获取」的运行时实现——列为缺口/后续演进。

### 4.2 健康检查与就绪 / 观测

- **`GET /healthz`**：返回 `{"status":"ok","time":...,"demo":bool}`，仅表示 HTTP 可达，**不探测 store 可用性/未完成待核对数**。
- **无独立 `/readyz`、无存活探针**（缺口）：就绪需额外探 `store` 可写，建议未来按 `Store.Mutate` 探测。
- **SSE**：仅前端通知用途（`/api/v1/stream`），非监控渠道。
- **写失败/恢复/quarantine**：写盘失败不返回成功（`appendRecord` 失败即截断回滚并置 `stopped`，或 `AfterSync` 后 fault 置 `commit outcome uncertain, reopen store`）；启动恢复把损坏/临时/尾随文件隔离到 `m0/quarantine/` 并告警日志，**不静默覆盖**；损坏时 `corrupt()` 保留原始文件并拒绝启动。
- **告警**：目前仅有进程内 `log.Printf`（如 recovery 隔离、恢复中止）；无外部告警通道（缺口）。
- **未恢复项**：用量待核对、事件积压、写放大等仅可从状态内和 `perfprobe` 报告观察，无运行时指标端点（缺口）。

### 4.3 备份 / 恢复 / 迁移（只读预检、禁止 apply）

- **备份**：`go run ./cmd/migrate backup --source <源目录> --out <备份目录>` 生成一致性快照副本 + `manifest.json`（记录校验值、数量、金额、余额、用量、文件引用）。
- **恢复/回滚**：`go run ./cmd/migrate rollback --backup <备份目录> --target <目标目录>` 按 manifest 校验后恢复。
- **迁移**：`go run ./cmd/migrate --mode check|dry-run --source <源> --out <隔离目录>`；**`--mode apply` 在 M0 被严格拒绝**（`cmd/migrate/main.go` 直接报错退出，未产生目标写入）。`guardDataDir` 拒绝把默认 `data/` 作为输出/恢复目标；源目录严格只读。
- **备份/恢复只读预检/禁止 apply 流程**（执行顺序）：先停服 → `migrate backup` 到隔离目录并核对 manifest 校验值 → `migrate --mode check` 只读演练 → 人工核验差异清零 → 才可切换；失败时保留故障副本并回滚，禁止覆盖新流水。

---

## 5. 独立部署拆分顺序与切前影子比对

### 5.1 拆分顺序（沿用 05-architecture §5）

1. **先固化接口与事件契约**：`platform` 包（`m0.go`–`m4.go`）的 `ComputeProvider / ComputeMarketplace / RuntimeAdapter / UpstreamAdapter / Transactions / M1Store–M4Store / Authorizer` 与事件信封已定义；下一步是把「控制面快照发布 → 网关原子切换」「在途请求固定快照」「撤销 Key 跨进程立即失效」从目标契约落成可测的边界。
2. **再替换事务存储与共享配额**：`internal/store` 单写内存+JSON → PostgreSQL（业务/账本）+ Redis（分布式限流/共享配额）+ 消息队列（事件投递/订阅游标）+ 对象存储（`OBJECT_DIR` 批量子产物）+ 列式分析库（`ClickHouse/TimescaleDB` 用量明细）。切换前用**影子比对**账单、产能与路由决策结果一致，保持单一计费写入口，异常切回上一个已核对检查点。
3. **随后独立网关/Worker/分析服务**：从单进程拆出 `cmd/gateway`、`cmd/worker`、`cmd/analytics` 等独立入口——**当前这些入口尚不存在**（缺口），拆分需按上表逐模块解耦，而非复用 `cmd/server`。

### 5.2 各角色启动所需最小配置 / 健康 / 入口（现状诚实标注）

| 角色 | 当前入口 | 最小配置 | 健康/入口 | 缺口 |
|---|---|---|---|---|
| 控制面 + 数据面 + Worker（单进程） | `backend/cmd/server`（`make run`/`make dev-api`） | `PORT`、`DATA_FILE`、`OBJECT_DIR`、`WEB_DIST_DIR`、`APP_ENV`、`ENABLE_DEMO`、`JWT_SECRET`、`BOOTSTRAP_ADMIN_PASSWORD`、`BOTTLENECK_BUDGETS`（可选） | `GET /healthz`；`/api/v1/*`、`/v1/*` | 无 ready/live 探针 |
| 独立网关 | **无** | 尚无独立 cmd | — | 需新建 `cmd/gateway`（当前无） |
| 独立 Worker | **无**（逻辑在进程内 goroutine） | 尚无独立 cmd | — | 需新建 `cmd/worker`（当前无） |
| 独立分析/核算服务 | **无**（M4 同步写入，无独立任务服务） | 尚无独立 cmd | `GET /api/v2/operations/{id}` 恒返回 completed | 需新建 `cmd/analytics`（当前无） |
| 迁移/预检 CLI | `backend/cmd/migrate` | `--mode check|dry-run|backup|rollback` | 退出码 0 ready / 2 差异 / 1 错误 | 仅 check/dry-run，禁 apply |
| 性能探针 CLI | `backend/cmd/perfprobe` | `-run all -out <file>.md` | 只写临时目录 | 一次性探测，非服务 |

### 5.3 部署前检查清单

1. 生产 env 完整且满足 §2 自检（`JWT_SECRET≥32` 非 dev secret、`BOOTSTRAP_ADMIN_PASSWORD≥12`、`ENABLE_DEMO≠true`）。
2. `DATA_FILE` 父目录为独立可 fsync 目录且非仓库 `data/`；`OBJECT_DIR` 独立；目录权限 0700。
3. 同一数据目录无其他进程持有锁（`Flock` 保证，冲突即拒启）。
4. 若有遗留旧版单文件 `state.json`，先 `migrate --mode check` 只读预检，**不可 apply**。
5. `WEB_DIST_DIR` 存在则已构建（`make build`），否则纯 API 部署。
6. 演示账号/演示 Key 已旋转或确认未残留（继承来的数据目录）。
7. 数据面上游 API Key 非明文落盘（已由 store 清空，`HasAPIKey` 标记）。

### 5.4 回滚 / 恢复步骤

1. 停服（SIGINT/SIGTERM 触发 `httpServer.Shutdown` + `wk` 停止 + `st.Flush` + `st.Close`，5s 优雅关停）。
2. 若启动失败：查看 `m0/quarantine/` 隔离证据，定位是「坏快照/坏日志尾/非连续序号/checksum 不符」；修复前不重启写入，避免静默覆盖。
3. 用 `migrate rollback --backup <manifest 目录> --target <隔离目标>` 恢复，核对 manifest 校验值后切换。
4. 已产生新交易时先导出增量逐笔核对补录，禁止直接覆盖新流水。

---

## 6. 与主文档现状差异标注（契约/未来项 vs 现状）

| 文档所述（目标契约） | 当前实现现状 | 差异/缺口 |
|---|---|---|
| 05 §1「控制面、网关、任务执行器分别部署」 | 单进程内组装全部模块 | 无独立进程入口 |
| 05 §4「控制面快照发布、网关摘要校验原子切换、在途请求固定版本、撤销 Key 立即失效」 | 单进程内存态即生效，无跨进程快照发布 | 独立部署前需补 |
| 05 §4「外部 HTTP 调用放事务外」「按请求唯一键写 Usage、无法确认入待核对」 | 已实现（`routing.RecordAttempt` 幂等、`source=pending` 挂账） | 一致 |
| 05 §5「Key 仅存摘要、外部凭据密钥引用」 | Key/密码存摘要、凭据落盘清空；**密钥引用未实现** | 密钥引用为缺口 |
| 05 §1 表「sse 仅承担前端通知」 | 进程内 broker，控制面事件广播 | 一致 |
| 06 §5「独立部署契约、测试环境适配器」 | 本文档 + `deploy/` 补齐 | 本文档即该交付物 |
| ARCHITECTURE §3「PostgreSQL/Redis/Kafka/MinIO/ClickHouse 演进映射」 | 全为演进目标，当前零外部依赖 | 一致（均未引入） |

> 本文档中标注为「缺口/未来项」的内容均未在代码中实现，QA/验收不得据此宣称已支持；M5 证据与 QA 注意事项随 M5-D 回报一并给出（见协调人回报）。

---

## 7. 单机首期交付边界——逐项状态表

产品/架构评审结论：首期以**单机单进程**为交付边界，下列「独立部署形态」相关项一律为**单机首期范围外/后续演进**（不虚报已支持，也不当作阻塞）；「影响实际交付」的项已由现有机制覆盖并给出证据。逐项核对（证据均位于 M5 最终 main `9f505ef`）：

| 项 | 现状 | 单机首期裁定 | 证据或阻塞 | 后续建议 |
|---|---|---|---|---|
| 独立 `cmd/gateway` / `cmd/worker` / `cmd/analytics` 进程入口 | 不存在（逻辑均在 `cmd/server` 单进程内装配） | **首期外** | 阻塞：多进程前必先替换本地单写 store（见 §1.2 目录独占锁）；`acceptance/m5/m5_deploy_contract_test.go` 断言这些目录不存在即契约一致 | 拆分顺序见 §5.1：先固化接口/事件契约 → 替换事务存储与共享配额 → 独立网关/Worker/分析 |
| `GET /healthz` 仅 liveness、无 `/readyz` | `/healthz` 只回 `{status,time,demo}`，不探 store 可写 | **首期外**（`/healthz` 已够单机冒烟） | 阻塞：就绪无法探 store；`api/server.go` 无 `/readyz` 路由 | 加 store 可写/待核对数就绪探测 |
| 外部告警通道/运行时指标端点 | 仅进程内 `log.Printf`（recovery 隔离/中止）；无指标端点 | **首期外** | 证据：`store/recovery.go` `log.Printf("store recovery halted/quarantined…")`；无 Prometheus/告警 | 按 05 §5 接告警/积压/落盘耗时监控 |
| 外部凭据引用服务（密钥引用/broker） | 凭据落盘被 `store.publish` 清空（`AccessKey/SecretKey/Upstream.APIKey/HasAPIKey/ExtraHeaders`），仅进程内可读 | **首期外**（单机「进程内可读、落盘清空」已覆盖当前交付） | 证据：`store/store.go` `publish()` 清理块；`HasAPIKey` 标记 | 生产接密钥引用服务获取底座/上游凭据 |
| 运行时 Mock 注入（故障/延迟/缺用量） | Marketplace/Runtime/Upstream knobs 仅代码/测试层注入；`state.MockUpstreams` 字段存在但未接线 | **首期外**（测试覆盖已闭环） | 阻塞：无法经 env/API 运行时注入故障；证据：`main.go` `NewMarketplace(Config{空})`/`NewMockRuntime`/`NewMockUpstream(nil)` | 补 `MARKETPLACE_JSON`/`MOCK_UPSTREAM_CONFIGS`/`MOCK_RUNTIME_BEHAVIORS`（见 §3.8） |
| 固定时钟 | 未注入，生产用真实时间；测试/QA 经 `WithClock/Now/SetBehavior` 注入 | **首期外**（测试层已固定） | 证据：`main.go` 装配用 `time.Now`；测试用固定时钟 | 补 `CLOCK_FIXED`（测试用） |
| CORS 按域收紧 | `withCORS` 全源 `*` 硬编码 | **首期外** | 证据：`api/server.go` `withCORS`；无 `CORS_ORIGINS` env | 补 `CORS_ORIGINS` |
| 跨进程控制面快照发布 / 在途固定版本 / 撤销 Key 即时失效 | 单进程内存态即发布即生效，无跨进程通道 | **首期外** | 阻塞：独立部署前提；单机内不影响正确性 | 拆分序第 1 步固化该边界 |
| 多进程共享单写 store | 目录 `Flock` 独占锁，第二写者拒启 | **首期约束（非缺陷）** | 证据：`store/disk.go` `OpenWithSeed` `LOCK_EX|LOCK_NB`；`TestM5T20` 断言第二写者拒启 | 多进程前替换 PostgreSQL/Redis（§5.1） |
| 备份/恢复 | `cmd/migrate backup/rollback` + `manifest.json` 校验、逐字节还原 | **已覆盖（影响交付）** | 证据：`cmd/migrate/main.go` + `migration.Backup/Restore`；`m5_deploy_contract_test.go` §3 逐字节还原断言 | — |
| 旧库只读预检（禁 apply） | `migrate --mode check/dry-run`；`--mode apply` 拒绝；源目录只读不建 `m0/` | **已覆盖（影响交付）** | 证据：`cmd/migrate/main.go` apply 拒绝；`TestM5T20`/`TestServerProductionSelfCheckAndDemoDisabled` 断言源 sha256 不变、不建 `m0/` | — |
| 生产自检/拒启 | `JWT_SECRET≥32` 非 dev secret、`BOOTSTRAP_ADMIN_PASSWORD≥12`、`ENABLE_DEMO≠true`（demo 仅 `APP_ENV=development && ENABLE_DEMO=true`） | **已覆盖（影响交付）** | 证据：`TestServerProductionSelfCheckAndDemoDisabled` 真实二进制验证三拒启 + demo:true + 生产 switch-demo 禁用 + admin 登录 | — |
| `ENABLE_DEMO=true` dev 种子（演示账号/Key/旧基线） | demo 分支 `DefaultSeedState`；生产 fresh 仅单个 admin | **已覆盖（影响交付）** | 证据：`main.go` demo 分支 `store.Open` + `SeedDemoIdentities`；`identity/bootstrap.go` | 生产继承数据需旋转残余演示主体/Key |
| Go 性能/写路径/延迟夹具 | `perfprobe` + `acceptance/perf/m5_latency_test.go` + `TestM3/M4WritePathBaseline` | **已覆盖（影响交付）** | 证据：临时目录、不触碰 `data/`；`docs/v2/evidence/M5-latency.md`（50ms 未达标如实单列） | 性能优化后续 |
| 浏览器种子夹具 | `acceptance/browser/seed`（`--data <空目录>`），合同经真实 `/api/v2` 走通 | **已覆盖（影响交付）** | 证据：`backend/acceptance/browser/seed/main.go`（只写指定空目录，不接生产路径） | — |
| 测试数据隔离 | `t.TempDir()`/临时 `DATA_DIR`；禁止写仓库 `data/` | **已覆盖（影响交付）** | 证据：全 M0–M5 acceptance + `perfprobe`；`migrate.guardDataDir` 拒写默认 `data/` | — |

## 8. M5-A 端到端证据路径（legacy `/v1/batches` 与 `/v1/embeddings`）

评审要求明确 legacy 路径的能力边界与归属，避免重复实现。结论：**不新增重复实现**——legacy `/v1/batches` 仅做受理侧，行级能力由 `/api/v2/batches`（M3 批量任务检查点/权限）覆盖。

### 8.1 legacy `/v1/batches`（`POST /v1/batches`、`GET /v1/batches/{id}`）——受理侧

- 代码：`backend/internal/gateway/m3_batch_legacy.go`（`HandleLegacyBatchCreateV1`/`HandleLegacyBatchGetV1`），接线于 `backend/internal/api/server.go`（`POST /v1/batches`/`GET /v1/batches/{id}`）。
- 已覆盖（受理侧）：Key 鉴权（401）、模型映射 active M3 商品时校验有效 ServiceItem（终止 403 `service_item_unavailable`）与有效账户（402）、`Idempotency-Key` 幂等创建（重放同 ID 单 job）、同租户 GET 200 且 `SamplePrompts` 置空（敏感守卫）、跨租户 GET 404、legacy 未映射模型保留旧行为、响应形态保持。
- 证据：`backend/acceptance/m5/m5_batches_test.go` `TestM5LegacyBatchesAdmissionIdempotencyIsolation`、`TestM5APIServerLegacyBatchWiring`（真实 `api.NewServer().Routes()`）；`backend/internal/m3integ/m5_legacy_test.go` `TestLegacyBatchUnifiedAdmissionAndIsolation`。
- **明确边界（不虚报）**：legacy `/v1/batches` 无行执行，故**不做行级计量/扣款**，且 `cancel|retry|output|result` 子路径 404/405，创建批次后 M3 Usage/Charge/Ledger 均为 0。

### 8.2 行级计量 / 取消 / 重试 / 下载 —— 由 `/api/v2/batches` 覆盖

- 代码：M3 `batch.Service` + `ChainRowRunner`（`backend/internal/m3integ/chainrunner.go`），权限经 M3 授权链。
- 覆盖矩阵证据：`backend/acceptance/m5/m5_batches_test.go` `TestM5V2BatchSurfaceCoverageMatrix`（submit 202/幂等/缺 Idem 422；rows；cancel 路由；retry 200；output 授权 200 / stranger 拒绝）＋ M3 回归 `backend/acceptance/m3/m3_tracks_test.go` `TestT12BatchRestartRetryCancelPermission`（取消 3 待执行行、重试 no-op 不报错、按权限下载）。
- 结论：行级能力归 `/api/v2/batches`，与 legacy `/v1/batches`（受理侧）职责不重叠，**无需再新增实现**。

### 8.3 `/v1/embeddings` 统一链路（全步骤）

- 代码：`backend/internal/gateway/m3_embed.go` `serveM3Embeddings`（模型命中 active M3 RoutingProduct 时走 M3 统一链：准入 → `Accountant.Hold` → 限流 → `Router.Route` → Mock 上游 → Usage(embeddings 口径，输入计费/输出 0) → Price → Charge → Debit/Release；两段组合提交 + 请求级幂等；未命中 M3 商品回退 legacy M0–M2 路径）。
- 证据：`backend/acceptance/m5/m5_embeddings_test.go` `TestM5EmbeddingsFullChain`（200/上游 m3/Charge 精确/Debit/Release/幂等重放不重复扣费）、`TestM5EmbeddingsRejectionGates`（Key 401/终止 403/预算 402 事务回滚）、`TestM5EmbeddingsUpstreamFailureReleasesHold`（上游失败 502 无 Charge、hold+release 等额恢复）；`backend/internal/m3integ/m5_legacy_test.go` `TestV1EmbeddingsUnifiedChain`、`TestV1EmbeddingsBudgetAndTermination`。
- 结论：`/v1/embeddings` 统一链路全步骤已由 M5-A + M5 QA 覆盖，无新增缺口（回退 legacy 路径未新增独立断言见 `M5-ACCEPTANCE-REPORT.md` M5-G7，属残余覆盖项）。