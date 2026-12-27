# M1 共享契约 · schemaVersion 2

以 01 §3 P02/P03/P04、02 领域/状态/一致性、03 页面、04 R1/R2/R3、05 §1–5、06 §2 M1 与 T02–T05 为准。本册冻结 M1（生产批次）并行实现的**共享契约与最小可编译骨架**。冻结提交只交付类型、接口、常量、挂载点与必要共享文件，**不实现 M1 业务逻辑**，不推送远端，不删除 worktree，不读写仓库 `data/`。

单机 Go 模块化单体、Mock 底座、无外部数据库/中间件；不接审批流与语义路由。M0 全部测试与 m0 验收不得回退。

---

## 1. 所有权与合并

路径相对仓库根，Go 包简写相对 `backend/internal`。白名单外默认冻结。各 Track 只改自己目录，**不得修改** `domain/m1.go`、`platform/m1.go`、`store/**`、`api/server.go`、`cmd/server/main.go`、`go.mod`、本目录及其他 Track 文件。需要接线时，各 Track 提供**模块注册函数与依赖构造签名**，由集成统一收口；需要调整共享契约时交集成处理。

| 责任人 | 独占写入 | 交接 |
|---|---|---|
| M1-S 供应与试租 | `supply/`（新包，含本包 API handler 与 `Register`）、`compute/marketplace.go`（Mock ComputeProvider 扩展：QueryOffers/SubmitDemand/GetDelivery/Release/ListCharges）；不改 `compute/adapter.go` 既有 `Provider` 方法 | 提供 `supply.New(db platform.M1Store, auth platform.Authorizer, mkt platform.ComputeMarketplace) *Service`，`(*Service).Register(*http.ServeMux)` 挂 `/api/v2/supply/**`、`/api/v2/compute-demands/**`、`/api/v2/deliveries/**` |
| M1-Q 配方与 QA | `quality/`（新包，含 recipe/baseline API handler 与 `Register`） | 提供 `quality.New(db platform.M1Store, auth platform.Authorizer) *Service`，`(*Service).Register(*http.ServeMux)` 挂 `/api/v2/recipes/**`、`/api/v2/baseline-runs/**`、`/api/v2/baselines/**` |
| M1-P 产线与容量 | `production/`、`capacity/`（新包，含 line/capacity API handler 与 `Register`） | 提供 `production.New(db platform.M1Store, auth platform.Authorizer, rt platform.RuntimeAdapter) *Service` 与 `capacity.New(db platform.M1Store, auth platform.Authorizer) *Service`，各自 `Register(*http.ServeMux)` 挂 `/api/v2/lines/**` 与 `/api/v2/capacity/**` |
| M1-UI 前端 | `web/src/m1/**`，并**独占** `web/src/nav.ts`、`web/src/App.tsx`、`web/src/api.ts`（接管 M0 时期 A 对这三者的所有权）；不动 `backend/**` | 按 §4 冻结面封装 JSON、Bearer、分页、Idempotency-Key、If-Match；403 清缓存重读成员与授权、409 刷新后人工重试；不自行扩大数据范围 |
| QA | `backend/acceptance/m1/**`（`//go:build m1`）、`web/tests/m1/`、`docs/v2/acceptance/m1/` | 独立黑盒、`t.TempDir()`/脱敏夹具；依赖尚未合并实现的 Go 用例加 `m1` 构建标签；复跑 §6 与 M0 回归 |
| 集成 | 其余既有代码与公共配置：`cmd/server/main.go`、`api/server.go`、`worker/`、`identity/` 接线、跨模块调用、CORS/错误传播/任务执行器/构建标签 | 合并后按 §7 接线 `store`/`identity`/`worker`/适配器，检查错误传播与回归；**本冻结提交已交付 `domain/m1.go`、`platform/m1.go`、`store` 的 `M1` 字段与 `ReadM1`/`CommitM1` 访问器** |

### 1.1 冻结的共享文件（本次冻结提交建立，其后默认只读）

- `backend/internal/domain/m1.go`：M1 领域类型、`M1State`、JSON 标签、空集合 `[]` 约定（见 §2）。
- `backend/internal/platform/m1.go`：`M1Store`、`ComputeMarketplace`、`RuntimeAdapter` 接口签名。
- `backend/internal/store/store.go`：`State.M1 domain.M1State`（JSON 名 `m1`）与 `ReadM1`；`store/transaction.go`：`CommitM1`。
- `docs/v2/contracts/M1-CONTRACTS.md`：本册。

`api/server.go`、`cmd/server/main.go`、`cmd`、`identity/**`、`compute/**` 的既有文件在 M1 冻结阶段**维持只读**（集成接线是后续独立合入，见 §7）。

---

## 2. 领域模型与 State 扩展

### 2.1 类型总表（`domain/m1.go`）

公共字段沿用 05 §2：`id`、`factoryId`、`revision`、`createdAt`、`updatedAt`、`actorId`（由 `domain.Metadata` 提供，时间 UTC RFC3339，首次 `revision=1`，此后每次变更加一）。金额与系数以十进制字符串交换（`rate`、`amount`、`ioRatio`、`errorRate`、`targetHitRatio`、`measuredHitRatio`、`latencyP50/P95/P99`、`thresholds`），Token 与吞吐为非负整数（int64，t/s 口径）。除下表注明的并列键外，`id` 全局唯一。

| 类型 | 归属 Track | 本类型 JSON 字段（除 Metadata） | 唯一键 / 引用规则 |
|---|---|---|---|
| `Offer` | S | `provider`、`externalId`、`machine`、`cards`、`region`、`rate`、`billFrom`、`billTo` | `provider`+`externalId` 唯一；只读报价快照 |
| `ComputeDemand` | S | `planId`、`offerId`、`quantity`、`alternatives`（替代机型 offerId）、`status` | `offerId` 引用 `Offer`；`alternatives` 供工厂确认，禁自动改 |
| `Delivery` | S | `demandId`、`externalId`（底座批次号）、`machine`、`totalCards`、`acceptedCards`、`region`、`billFrom`、`billTo`、`status`、`releaseReceipt` | `demandId` 引用 `ComputeDemand`；底座外部批次号唯一 |
| `Allocation` | S/P | `deliveryId`、`resourceGroupId`、`cards`、`machine` | 同一 `deliveryId` 的分配卡数之和 ≤ 该批 `acceptedCards`（相交窗口） |
| `TrialRentCost` | S | `deliveryId`、`kind`（trial/rent/release）、`amount`、`currency`、`from`、`to` | `deliveryId` 引用 `Delivery`；`ListCharges` 只读投影 |
| `RecipeVersion` | Q | `modelDigest`、`engineDigest`、`imageRef`、`tokenizerRef`、`topology`、`precision`、`parallelism`、`cacheConfig`、`contextConfig`、`groupSpecs[]`、`status` | 版本追加制；`(modelDigest, engineDigest)` 组合可多版本共存 |
| `GroupSpec` | Q | `role`（full/p/d/kv）、`machine`、`cardsPerReplica`、`replicas`、`precision` | 配方内嵌规格，运行副本数由产线修订记录 |
| `BaselineRun` | Q | `recipeVersionId`、`scenario`、`modelVersion`、`tokenizerVersion`、`engineDigest`、`machine`、`cardCount`、`precision`、`parallel`、`cacheConfig`、`contextDist`、`ioRatio`、`concurrency`、`warmup`、`observedWindow`、`repetitions`、`errorRate`、`qualityResult`、`latencyP50/P95/P99`、`targetHitRatio`、`measuredHitRatio`、`feasiblePoints[]`、`status` | 绑 `recipeVersionId`；多次运行保留原始结果 |
| `FeasiblePoint` | Q | `inputTps`、`hitTps`、`outputTps`、`windowStart`、`windowEnd` | 约束 `0 ≤ hitTps ≤ inputTps`（R1） |
| `JointPoint` | Q/P | `inputTps`、`outputTps`、`kvThroughputTps`（可选） | 同时可行点；分离线含 KV 传输带宽 |
| `BaselineEvidence` | Q | `machine`、`engineDigest`、`modelDigest`、`topology`、`feasiblePoints[]`、`jointPoints[]` | 发布后**不可变** |
| `Baseline` | Q | `recipeVersionId`、`modelDigest`、`engineDigest`、`topology`、`scenario`、`evidence`、`thresholds`、`status`、`retireReason` | `(recipeVersionId, scenario)` 有效版本唯一；停用触发在用产线复核 |
| `Line` | P | `name`、`modelId`、`recipeVersionId`、`topology`、`baselineId`、`status` | 稳定 ID + 逻辑服务地址；`baselineId` 只有验收后回填 |
| `LineRevision` | P | `lineId`、`topology`、`recipeVersionId`、`baselineId`、`status` | `lineId` 内多修订共存（滚动升级），重发同目标不重复加卡 |
| `ResourceGroup` | P | `lineId`、`lineRevisionId`、`role`（full/p/d/kv）、`machine`、`cardsPerReplica`、`replicas`、`endpointRef` | `lineRevisionId` 引用 `LineRevision`；混合单组、分离至少 P/D 各一组 |
| `Instance` | P | `resourceGroupId`、`lineId`、`externalId`、`status`、`health` | `externalId` 唯一不复用 |
| `LineEndpoint` | P | `lineId`、`lineRevisionId`、`url`、`protocol`、`status` | 一修订一逻辑地址；历史引用保持可解析 |
| `LineAcceptance` | P | `lineId`、`lineRevisionId`、`baselineId`、`feasiblePoints[]`、`status` | 联合验收通过后更新供给与待开通合同 |
| `CapacitySnapshot` | P | `lineId`、`scenario`、`start`、`end`、`topology`、`inputTps`、`outputTps`、`bottleneck`、`jointPoints[]`、`sellableInputTps`、`sellableOutputTps` | `(lineId, scenario, start, end)` 唯一；`bottleneck` ∈ p/d/kv/mixed |
| `LineDeploySpec` / `LineRuntimeState` / `GroupRuntime` | P | 见 m1.go | RuntimeAdapter 参数/返回 DTO，不落业务库 |

> `Endpoint`（任务清单用名）落地为 `LineEndpoint`，避免与旧版 `domain.Endpoint`（OpenAI 兼容服务端点）冲突，两个概念不同：前者是产线逻辑服务地址，后者是旧数据面端点。JSON 键一并固定为 `lineEndpoint`/`lineEndpoints`。

### 2.2 State 扩展与持久化边界

- `store.State` 新增一个字段 `M1 domain.M1State`（JSON 名 `m1`）。store 是**全量后像**持久化：`publish` 用 `encode(st)` 序列化整个 `State` 信封，`snapshot.json`/`commits.jsonl` 的 `state` 均为同一信封，故 **M1 集合自动纳入快照、提交、启动恢复，无需改序列化器**。
- 旧 `State` JSON（无 `m1` 键）解码得到零值 `M1State`（各集合 `nil`），`M1State.MarshalJSON` 保证重新编码后各集合为 `[]` 而非 `null`，与 `IdentityState` 空数组约定一致；不隐式升级、不播种、不改写旧文件——**旧 state.json 只读边界不变**（见 M0-CONTRACTS §迁移与回退）。
- `ReadM1(func(domain.M1State))` 与 `CommitM1(ctx, op, func(*domain.M1State, platform.Tx))` 是 M1 模块的唯二持久化入口。`CommitM1` 复用 `CommitState` 的单写者、幂等回执、事件与审计同提交语义；回调内不重入 store、不发 HTTP。
- `platform.Transactions`/`platform.Tx`/`platform/m0.go` **保持不动**，`*store.Store` 另以 `var _ platform.M1Store = (*Store)(nil)` 声明满足 M1 持久化面，identity 的内存测试替身不受影响。

### 2.3 状态机（字符串常量由 Track 内定义，冻结枚举如下）

- `ComputeDemand.status`：`draft → submitted → accepted → partiallyDelivered|fulfilled → released`（缺货生成替代候选待工厂确认；每批可独立拒收/释放；未交部分可撤销）。
- `Delivery.status`：`delivering → partiallyAccepted → accepted → released`。
- `RecipeVersion.status`：`draft → testing → certified → retired`。
- `BaselineRun.status`：`running → passed | failed`。
- `Baseline.status`：`draft → testing → certified → retired`（未通过记录原因并新建测试；精度/机型/引擎/拓扑变更需匹配新基线；停用触发在用产线复核）。
- `Line.status`：`planned → allocated → deploying → preheating → accepting → serving → draining → offline`（部署/预热失败回收本次新增分配；降级冻结新增销售，恢复后复测）。
- `LineRevision.status`：`deploying → preheating → accepting → active → retired`。
- `Instance.status`：`pending → running → drained | terminated`；`Instance.health`：`healthy | degraded | unhealthy`。
- `LineAcceptance.status`：`pending → passed | failed`。

### 2.4 敏感字段守卫约束（冻结，Track 必须遵守）

Store 在事件 payload 与 keyed 提交回执上执行敏感字段守卫（`store.guard`，见 `store/transaction.go`）：**JSON 字段名归一化（去 `_`/`-` 并小写）后等于** `input`、`output`、`key`、`token`、`prompt`、`content`、`messages`、`secret`、`credential`、`password`、`accesskey` 等保留字时，事件/回执将被拒绝。因此 M1 事件 payload 与提交回执**禁止裸键名 `input`/`output`/`key`/`token` 等**：用量一律用 `inputTps`/`outputTps`/`hitTps`/`ioRatio` 等复合名（本册全部类型标签已按此命名）。派生 DTO 若含「原始提示词/输出正文」类字段（如 `rawPrompt`、`outputText`）同样禁止入事件与回执。M0 的「Key 明文不落盘、回执仅首显、日志无正文」规则继续适用。

---

## 3. 规则契约（R1/R2/R3 的 M1 部分）

以下为 M1 必须在业务层实现的判定规则，测试按此断言（§6）。

### 3.1 R1 计量与 QA 基线

1. 输入总量 `I` 含命中 `H`，未命中 `U = I − H`，输出 `O`，恒有 `0 ≤ H ≤ I`；聚合命中率 `ΣH/ΣI`，零输入（`ΣI=0`）展示「无样本」。上游缺 H 记 `unknown`，禁止把未知计为全未命中（映射 `hit` 为 `Quant`；M1 用 `HitTps` + `feasiblePoints`，缺测用 `measuredHitRatio=""`/`unknown`）。
2. TTFT = 请求受理到首个输出；TPOT =（末个输出 − 首个输出）/(输出数 − 1)，输出不足两个时无样本。
3. `BaselineRun` 必填字段（§2.1 已列全）：模型与 Tokenizer 版本、引擎摘要、机型、卡数、精度、并行度、缓存、上下文、输入输出比、并发、预热、观察区间、重复次数、错误率、质量结果、时延分位数、目标与实测命中率。
4. 混合线保留**同一压测窗口内同时达标**的输入/输出点；分离线记录 P、D、KV 传输带宽及联测结果；任何单项峰值不可与另一场测试拼接销售。
5. 认证产能由实测可行点构成。保守默认仅接受同一场景点可同时覆盖的负载，未验证区间补测。规模外推只用于规划：预估吞吐 = 单副本同条件基线 × 就绪副本数 × 实测扩展效率；基线已覆盖整组时禁止再乘副本数。候选配置须在质量、时延、稳定性门槛内。

### 3.2 R2 产能账（M1 子集）

1. 按已验证资源组合选取合格产能点；若核定已按健康实例/含冗余给出，不重复扣减。
2. 基础余量 = 可承诺 − 相交锁定量；负数保留为缺口；锁定转实际不二次扣减可售。**M1 只做基础供给净额 `sellableInputTps/sellableOutputTps`**；完整预留/抢占/分片锁定留 M2。
3. 分离线必须同时满足 P、D 与传输限制；禁止把两条互不连通的混合线分别当 P 和 D。联合瓶颈 = `min(P、D、KV 传输)`；**D 不健康或 KV 饱和时不得按 P 峰值新增保障**（T05）。
4. 替代机型需工厂确认后变更需求单，新增基线认证后才可计入供给；无基线机型只进试租方案。

### 3.3 R3 缓存风险、选型与试租

1. 低命中额外生产成本由工厂承担：禁止降低保障量、增收风险附加费或追溯改价；命中率从 70% 跌至 40% 时未命中量按 R1 公式重算，禁止对已含命中影响的基线再放大。
2. 试租成本（`TrialRentCost`，kind=trial）可查、**待测量不入可售**；认证后重算交期（T02）。
3. 部分交付逐批登记卡数与计费起点（`Delivery.totalCards/acceptedCards/billFrom`）；资源释放按底座回执核对末笔费用。

---

## 4. HTTP 冻结面（/api/v2）

沿用 M0 协议：Bearer 登录令牌、`application/json`、`Idempotency-Key`/`If-Match`、审计与事件同提交、幂等重放当前权限 + 字段过滤、Key 明文不落盘；错误体 `{code,message,traceId,retryable,details}`，状态码与 M0 §HTTP 冻结面一致（401/403/404/409/422/429/503）。列表 `?cursor=&limit=`，默认 `limit=50`（1–100），按 `createdAt,id` 升序。写请求必带 `reason` 与 `Idempotency-Key`。

**异步约定**：部署/扩缩容/排空/预热等长任务 POST 返回 `202 {taskId, status:"queued"}`，`GET /api/v2/operations/{id}` 查询任务状态（task/查询约定由 M1-P 提供，见 05 §3 建议）；为兼容 05 §4「单写者同一提交」，M1-P 允许先采用**同步写命令**（命令事务内校验并写状态/事件/任务，立即返回 200/201，`task.status` 由 worker 推进）——与 05 建议的异步 202 的差异及后续演进在 §7 注明。幂等重放沿用 M0：同键同摘要回放原状态码与响应，异内容或版本过期 409。

### 4.1 供应与试租（M1-S）

| 方法与完整路径 | 输入要点 | 响应与权限 |
|---|---|---|
| GET /api/v2/supply/offers | `?region=&from=&to=&machine=` | 可租规格/价格/有效期/交期；`offer.read` |
| POST /api/v2/compute-demands | `{planId, offerId, quantity, alternatives[], reason}` | 202 + `{taskId, demandId}`（或同步 201 + demand）；`demand.submit`（planner） |
| GET /api/v2/compute-demands/{id} | — | demand 明细；`demand.read` |
| POST /api/v2/deliveries/{id}/accept | `{acceptedCards, inspection}` | 已验收批次 + 剩余量；`demand.submit` |
| POST /api/v2/deliveries/{id}/release | `{reason}` | 释放回执 + 末笔费用提示；`demand.submit` |
| GET /api/v2/deliveries/{id}/charges | — | 试租/租金/释放回执费用列表；`charge.read` |

`ComputeMarketplace` 接口（`platform/m1.go`）：`QueryOffers / SubmitDemand / GetDelivery / Release / ListCharges`。Mock 可配置**替代机型**（首选不可用时报替代 offerId）、**部分交付**（一需求多批次、逐批 `acceptedCards`）、**计费起点**（`billFrom` 滞后于验收）。

### 4.2 配方与 QA（M1-Q）

| 方法与完整路径 | 输入要点 | 响应与权限 |
|---|---|---|
| POST /api/v2/recipes | 版本化配方（§2.1 `RecipeVersion`）+ `reason` | recipe；`recipe.write`（engineer） |
| GET /api/v2/recipes | `?modelDigest=&status=` | 分页列表；`recipe.read` |
| GET /api/v2/recipes/{id} | — | recipe；`recipe.read` |
| POST /api/v2/recipes/{id}/baseline-runs | 负载情景（scenario）+ 必填测试字段 | 202 + `{taskId, baselineRunId}`；`baseline.publish`（qa） |
| GET /api/v2/baseline-runs/{id} | — | 测试运行 + `feasiblePoints`；`baseline.read` |
| POST /api/v2/baselines/{id}/publish | `{evidence, thresholds}` | 认证版本；`baseline.publish`（qa） |
| POST /api/v2/baselines/{id}/retire | `{reason}` | 停用；`baseline.publish`（qa，`retired=true` 保留历史） |
| GET /api/v2/baselines | `?scenario=&status=&recipeVersionId=` | 基线矩阵；`baseline.read` |

发布/验收证据（`BaselineEvidence`）发布后不可变；旧基线失效条件（精度/机型/引擎/拓扑变化）由业务层判定并写入 `retireReason`，同时在用产线进入复核。

### 4.3 产线与容量（M1-P）

| 方法与完整路径 | 输入要点 | 响应与权限 |
|---|---|---|
| POST /api/v2/lines | 模型/配方/拓扑/组规格 | 202 + `{taskId, lineId}`；`line.deploy`（ops） |
| GET /api/v2/lines | `?topology=&status=` | 分页列表；`line.read` |
| GET /api/v2/lines/{id} | — | 线 + 当前修订 + groups + instances + endpoint（统一详情）；`line.read` |
| POST /api/v2/lines/{id}/scale | `{groupIds, targetReplicas, reason}` | 202 扩缩容任务；`line.deploy` |
| POST /api/v2/lines/{id}/preheat | `{revisionId}` | 预热（或等价阶段推进）；`line.deploy` |
| POST /api/v2/lines/{id}/commission | `{revisionId, acceptanceId}` | 生效供给版本；`line.deploy` |
| POST /api/v2/lines/{id}/rollback | `{revisionId, reason}` | 回滚任务；`line.deploy` |
| POST /api/v2/lines/{id}/drain | `{reason}` | 排空任务；`line.deploy` |
| POST /api/v2/lines/{id}/release | `{reason}` | 资源释放 + 回执核对；`line.deploy` |
| GET /api/v2/capacity/lines/{id} | — | `CapacitySnapshot` 联合瓶颈/输入输出有效产能/可售净额；`capacity.read` |

`GET /api/v2/lines/{id}/groups|instances` 可合并进统一详情，不单独强制路径。分离线 P/D 组独立扩缩容（D 扩容保留 P）；混合预热失败回收本次增量；联合验收后更新供给；D 不健康/KV 饱和按联合瓶颈（T04/T05）。隔离/释放走 `line.isolate`/`line.deploy` 权限。

`RuntimeAdapter` 接口（`platform/m1.go`）：`Deploy / Scale / Drain / Inspect / Rollback`，返回 taskID。Mock 可配置**预热度失败**、**KV 饱和**、**D 不健康**。

### 4.4 权限动作映射（复用 M0 角色与动作）

写动作复用 M0，**不新增角色**：`planner → demand.submit`、`engineer → recipe.write`、`qa → baseline.publish`、`ops → line.deploy/line.isolate/line.switch`、`admin → factory.read`。读动作新增（集成接线时并入 `identity` 的 `roleActions`，见 §7）：

| 新动作 | 角色 | 数据范围 / 字段白名单 |
|---|---|---|
| `offer.read` | planner | 指定资源池与模型；整对象读，无字段白名单 |
| `demand.read` | planner | 本人/授权池相关需求单 |
| `charge.read` | planner、finance（分授） | 本人/授权池试租与释放费用；金额单独授权 |
| `recipe.read` | engineer、qa | 指定资源池与模型 |
| `baseline.read` | qa、engineer（读） | 指定资源池与模型 |
| `line.read` | ops、dispatcher | 指定产线；隐藏合同价格 |
| `capacity.read` | ops、planner（读） | 指定产线；隐藏客户合同价格 |

新增动作均为**非字段类动作**（整对象读，`fields` 空即整动作）；不沿用 M0 字段类动作（`request.read` 等）的「空 fields 即无字段」语义。写与读动作均须列出；集成在 `identity/roles.go` 的 `roleActions` 与 `legacyReadActions`（如需）中补齐后收口，**本冻结提交不改 `identity/**`**。

---

## 5. 事件与审计

事件信封沿用 M0（`eventId/type/schemaVersion/factoryId/tenantId/aggregateId/revision/occurredAt/traceId/payload`，`schemaVersion=2`）。M1 事件类型（payload 仅最小差异，字段须过 §2.4 守卫）：

| 事件 | aggregate | payload 最小差异 |
|---|---|---|
| `DeliveryAccepted` | delivery | `{demandId, acceptedCards, remainingCards}` |
| `TrialCostRecorded` | delivery | `{kind, amount, from, to}` |
| `RecipeCreated` | recipeVersion | `{modelDigest, engineDigest, topology}` |
| `BaselinePublished` | baseline | `{scenario, recipeVersionId}` |
| `BaselineRetired` | baseline | `{retireReason}` |
| `LineDeployed` | line | `{revisionId, topology}` |
| `LineScaled` | line | `{revisionId, groups:{groupId,replicas}}` |
| `LineCommissioned` | line | `{revisionId, acceptanceId, baselineId}` |
| `LinePreheatFailed` | line | `{revisionId, reason}` |
| `LineDrained` | line | `{revisionId}` |
| `ResourceReleased` | line/delivery | `{revisionId, releaseReceipt}` |

（`OfferQueried` 只读查询不发事件；试租/释放费用以 `TrialCostRecorded` 计。）写审计同提交（`actorId/action/targetId/reason/before/after/traceId`），幂等重放按当前权限与字段过滤。tenantId 不适用填空串；`aggregateId` 为对应聚合 id，`revision` 单调递增。

---

## 6. QA 入口与验收

合并后从 backend 执行：

```
go test -race -tags=m1 ./acceptance/m1/...
go test -race -tags=m1 ./acceptance/m1/... -run 'TestT02|TestT03|TestT04|TestT05'
```

回归必跑（任何一批失败即阻断）：

```
go test ./... && go test -race ./...
go test -race -tags=m0 ./acceptance/m0/...
```

| 用例 | M1 必验项 |
|---|---|
| TestT02 | 首选机型部分交付 + 底座报无基线替代机型：**待测量不入可售、试租成本可查、认证后重算交期**；逐批 `acceptedCards`/`billFrom` 正确 |
| TestT03 | 同模型换精度/机型/引擎：**旧基线不可直接投产**，新报告含输入(`inputTps`)、命中(`hitTps`)、输出(`outputTps`)与命目标/实测命中率 |
| TestT04 | 混合线预热失败回收本次增量；分离线仅 D 扩容**保留 P**；联合验收后更新供给 |
| TestT05 | KV 饱和 / D 不健康：产能以**联合瓶颈**为准，无法仅凭 P 峰值新增保障（`bottleneck` 判定） |
| TestR1 | R1 计算/可行点/保守覆盖/规模外推/基线组去重（`0≤H≤I`、零输入无样本、禁止跨场拼接、整组基线不重复乘副本） |
| TestRelease | 资源释放回执与独立扩缩容（D 扩容不动 P、释放后卡数回收） |

夹具固定时钟、已知供应报价、可重复 QA 样本；`t.TempDir()`/`/tmp` 隔离；`DATA_FILE`/`OBJECT_DIR` 指向副本；源 `data/` 只读不写。每条证据附 commit、环境、traceId、通过/失败计数与日志路径（QA-PLAN §9）。冻结提交不含 m1 验收实现。

---

## 7. 集成接线说明（本冻结提交只定义，后续合入）

1. **构造顺序**（`cmd/server/main.go`，参照 M0）：`store.Open(WithSeed)` → `identity.New(...)` → `Bootstrap` → `compute`/`metering`/`gateway`/`worker` 组装 → 新增 M1 模块组装并挂载。
2. **模块构造签名**（各 Track 提供，集成装配）：`supply.New(db platform.M1Store, auth platform.Authorizer, mkt platform.ComputeMarketplace) *supply.Service`；`quality.New(db platform.M1Store, auth platform.Authorizer) *quality.Service`；`production.New(db platform.M1Store, auth platform.Authorizer, rt platform.RuntimeAdapter) *production.Service`；`capacity.New(db platform.M1Store, auth platform.Authorizer) *capacity.Service`。每个 `*Service` 实现 `Register(*http.ServeMux)`（即 `platform.RegisterRoutes`）。
3. **路由挂载**：`svc.Wrap(srv.RoutesWith(svc.Register, supplySvc.Register, qualitySvc.Register, prodSvc.Register, capSvc.Register, srv.RegisterDiscountSubmit(svc)))`（新增模块插入 `RoutesWith` 参数列表，保持在 `svc.Wrap` 之内，CORS 由 `withCORS` 统一处理，补 `Idempotency-Key`、`If-Match`、`DELETE` 头）。
4. **依赖注入**：`platform.M1Store` 由 `*store.Store` 满足（`ReadM1`/`CommitM1` 已在本次冻结加入）；`platform.Authorizer` 由 `identity.Service` 满足（`Authorize(ctx, subject, action, scope, fields)`）；`platform.ComputeMarketplace`/`platform.RuntimeAdapter` 由 M1-S/M1-P 的 Mock 适配器满足并发给 `worker` 做任务推进。
5. **worker**：M1 部署/预热/验收/扩缩容/排空任务由 `worker.Engine` 或 M1-P 自备执行器推进（沿用 `st.Mutate/CommitM1` + `broker.Publish` 模式）；Mock 适配器在任务循环中推进 `Line.status`/`Instance.status`，预热失败/KV 饱和/D 不健康按注入配置触发。
6. **权限接线**：集成在 `identity/roles.go` 的 `roleActions` 补 §4.4 的新读动作映射（含 legacy 读动作如需要），并复用 `service.Authorize` 在写事务内复核；M1 handler 用 `platform.M1Store.CommitM1` + `tx.Identity()` 做写时重审、`FilterReplayResult` 收口幂等重放。
7. **构建标签与差异**：QA 用 `//go:build m1`；M0/m1 标签互斥不影响主包编译。同步写命令与 05 §3「异步 202」的差异：M1 先以**同步命令 + worker 推进 task 状态**保证单写者一致性与可演示性，异步只停/查任务的演进（独立 task 存储、外部队列、检查点）留 M2 起；文档在 M1-CONTRACTS 相应 §4.3 已注明。
8. **不改 `data/`、不推送远端、不删 worktree**；旧 `state.json`/`api/v1`/`/v1` 协议与 M0 回归不变。

---

### 风险 / 待定项（非冻结，供 M1 排期）

- M0 容量复测发现 keyed 提交回执全量内嵌呈 **O(n²) 日志增长**（见 M0-RESULTS §3），建议 M1 引入日志压缩/检查点截断或索引外置；本冻结不改 store 序列化，仅标注。
- 完整预留/抢占/分片锁定（R2 全量）留 M2；M1 `CapacitySnapshot` 只提供基础供给净额。
- 语义路由、审批流、真实底座租赁、实机 P/D 性能均不在 M1。

### M1 集成裁定（2026-12-28 收口）

M1 集成完成后按本册执行的最终裁定，证据见 [evidence/M1-integration.md](../evidence/M1-integration.md)：

1. **`TrialCostRecorded` 事件缺口关闭**：QA 首轮判定 S 未单独 emit `TrialCostRecorded{kind,amount,from,to}`，S 以 `e23b0d9` 补发（aggregate=delivery，revision 连续，幂等重放不重复 emit）；§5 事件表语义如期成立。
2. **S 替代机型「确认后变更需求单」无写端点**：§4.1 本身未定义确认路径，S 仅在 `ComputeDemand.alternatives` 报告候选、绝不自动改 `offerId`。裁定为范围内（契约语义如此，非缺陷）。
3. **P `rollback` 无专用事件、`/operations/{id}` 未实现**：§5 事件表无 rollback 事件，§7.7 明确 M1 采用同步写命令 + worker 推进 task 状态。任务状态经 `MockRuntime.Tasks`/产线状态观察，`/operations/{id}` 查询约定随独立 task 存储/外部队列留 M2 起。裁定为范围内（非缺陷）。
4. **容量风险**：keyed Commit O(n²) 与 `CommitM1` 后像随 N 增长经 QA 复测确认；M1 本批不做日志压缩/截断/索引外置（工程量超范围，且不改 store 序列化以保 M0 回退边界），该项归入 **M2-E 平台容量治理**（receipts/outbox/inbox 与大集合索引外置/分段、达阈值 compaction、快照截断）。