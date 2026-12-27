# M2 共享契约 · schemaVersion 2

以 01 §3 P01/P02/P05/P06/P08、02 交易/计划/商品/消费/核算/状态/一致性、03 页面、04 R2/R3/R5、05 §2–5、06 §2 M2 与 T01/T06/T07/T08 为准。本册冻结 M2（经营批次）并行实现的**共享契约与最小可编译骨架**。冻结提交只交付类型、接口、常量、挂载点与必要共享文件，**不实现 M2 业务逻辑**，不推送远端，不删除 worktree，不读写仓库 `data/`。

单机 Go 模块化单体、Mock 底座、无外部数据库/中间件；不接审批流与语义路由。M0/M1 全部测试与 m0/m1 验收不得回退。M2 可独立演示的结果＝商机到计划、报价、签约、产能保障和项目开通；进入下一批前验证＝跨商品抢占、低命中压力、合同变更。

---

## 1. 所有权与合并

路径相对仓库根，Go 包简写相对 `backend/internal`。白名单外默认冻结。各 Track 只改自己目录，**不得修改** `domain/m2.go`、`platform/m2.go`、`store/**`、`api/server.go`、`cmd/server/main.go`、`identity/**`、本目录及其他 Track 文件。需要接线时，各 Track 提供**模块注册函数与依赖构造签名**，由集成统一收口；需要调整共享契约时交集成处理。

| 责任人 | 独占写入 | 交接 |
|---|---|---|
| M2-B 经营与商务 | `commerce/`（新包，含本包 API handler 与 `Register`；客户/商机/需求/标准化/报价模拟/价格基础/合同版本/服务项/保底组/项目开通/权益） | 提供 `commerce.New(db platform.M2Store, auth platform.Authorizer, ...) *Service` 与 `(*Service).Register(*http.ServeMux)`，挂 `/api/v2/customers/**`、`/api/v2/requirements/**`、`/api/v2/quotes/**`、`/api/v2/contracts/**`、`/api/v2/projects/**`；报价与成交共用同一纯函数，模拟不落业务态 |
| M2-P 计划与产能 | `planning/`（新包，含本包 capacity ledger / reservation / low-hit API handler 与 `Register`；唯一产能写入口 Reserve/Move/Release） | 提供 `planning.New(db platform.M2Store, auth platform.Authorizer, ...) *Service` 与 `(*Service).Register(*http.ServeMux)`，挂 `/api/v2/plans/**`、`/api/v2/reservations/**`、`/api/v2/capacity/**`（M2 扩展产能台账/分片/锁定/维护窗口/低命中成本压力）；跨模块读 M1 lines/capacity/baselines/offers |
| M2-E 平台容量治理 | `store/**` 中与持久化索引/日志压缩相关的文件/测试及必要契约文件（receipts/outbox/inbox 与大集合索引外置/分段、达阈值 compaction、检查点截断） | 解决 M0/M1 实测 keyed Commit O(n²) 与 `CommitM1` 超线性增长；兼容 M0/M1 恢复/幂等/回放/outbox 语义、旧数据只读边界；评估后给出演进建议，集成只做接线与最终验证 |
| M2-UI 前端 | `web/src/m2/**`，并**独占** `web/src/nav.ts`、`web/src/App.tsx`、`web/src/api.ts`（接管 M1-UI 所有权）；经营/销售页、报价与合同、生产计划、产能台账/锁定 | 按 §4 冻结面封装 JSON、Bearer、分页、Idempotency-Key、If-Match；403 清缓存重读成员与授权、409 刷新后人工重试；不自行扩大数据范围；不动 `backend/**` |
| QA | `backend/acceptance/m2/**`（`//go:build m2`）、`web/tests/m2/`、`docs/v2/acceptance/m2/` | 独立黑盒、`t.TempDir()`/脱敏夹具；依赖尚未合并实现的 Go 用例加 `m2` 构建标签；复跑 §6 与 M0/M1 回归 |
| 集成 | 其余既有代码与公共配置：`cmd/server/main.go`、`api/server.go`、`worker/`、`identity/roles.go` 接线、跨模块调用、CORS/错误传播/任务执行器/构建标签、M2-E 合并收口 | 合并后按 §7 接线 store/identity/worker/适配器，检查错误传播与回归；**本冻结提交已交付 `domain/m2.go`、`platform/m2.go`、`store` 的 `M2` 字段与 `ReadM2`/`CommitM2` 访问器** |

### 1.1 冻结的共享文件（本次冻结提交建立，其后默认只读）

- `backend/internal/domain/m2.go`：M2 领域类型、`M2State`、JSON 标签、空集合 `[]` 约定（见 §2）。
- `backend/internal/platform/m2.go`：`M2Store` 接口签名 + 跨模块产能契约 `CapacityLocker` 与 DTO（`CapacityRequest`/`CapacityVector`/`CapacityConflict`）。
- `backend/internal/store/store.go`：`State.M2 domain.M2State`（JSON 名 `m2`）与 `ReadM2`。
- `backend/internal/store/transaction.go`：`CommitM2`。
- `docs/v2/contracts/M2-CONTRACTS.md`：本册。

`api/server.go`、`cmd/server/main.go`、`cmd`、`identity/**` 的既有文件在 M2 冻结阶段**维持只读**（集成接线是后续独立合入，见 §7）。M2-E 需改 `store/**` 时，由 M2 契约先定义改动与平台接口收口（见 §6 容量契约），本冻结提交不改 store 序列化。

---

## 2. 领域模型与 State 扩展

### 2.1 类型总表（`domain/m2.go`）

公共字段沿用 05 §2：`id`、`factoryId`、`revision`、`createdAt`、`updatedAt`、`actorId`（由 `domain.Metadata` 提供，时间 UTC RFC3339，首次 `revision=1`，此后每次变更加一）。金额与系数以十进制字符串交换（`rate`、`amount`、`cost`、`profit`、`hitRatio`、`burstRatio`、`factor`、`discount`、`floorAmount`、`thresholds`），Token 与吞吐为非负整数（int64，t/s 口径）。除下表注明的并列键外，`id` 全局唯一。时间窗一律**左闭右开**，跨午夜/日历边界按规则切分。

| 类型 | 归属 Track | 本类型 JSON 字段（除 Metadata） | 唯一键 / 引用规则 |
|---|---|---|---|
| `Customer` | B | `tenantId`、`name`、`channel`、`department`、`salesId`、`status` | `tenantId` 唯一；`salesId` 引用 sales 主体做本人客户过滤 |
| `Opportunity` | B | `customerId`、`salesId`、`modelId`、`concurrency`、`inputPeakTps`、`outputPeakTps`、`serviceWindowStart/End`、`growthHint`、`isolation`、`ttft`、`outputSpeed`、`probability`、`status` | `customerId` 引用 `Customer`；P01 收集完成凭据 |
| `RequirementInput` | B | `kind`（independent/ratio/units）、`inputTps`、`outputTps`、`ioRatio`、`units`、`unitInputTps`、`unitOutputTps` | T01 三规格原始商务输入；结构化字段、禁裸 `input`/`output` 键 |
| `ServiceSpec` | B | `inputTps`、`outputTps`、`hitTps`、`timezone`、`calendarRef`、`windowStart/End`、`burstRatio`、`concurrency`、`contextLen`、`isolation`、`sla`、`derivation`、`ruleVersion` | 标准化双维折算值，可被 `Requirement`/`ServiceItem` 复用 |
| `Requirement` | B | `customerId`、`opportunityId`、`source`(RequirementInput)、`spec`(ServiceSpec)、`status` | 三商务规格标准化生成相同双维，保留 `source` 原始规格与 `spec.derivation/ruleVersion` |
| `QuoteScenario` | B | `kind`（economic/conservative/stress）、`hitRatio`、`leadTimeDays`、`earliestDelivery`、`cost`、`profit`、`assumptions`、`shortfall`、`validUntil` | 三种缓存情景交期/成本/毛利/假设与有效期 |
| `Quote` | B | `requirementId`、`opportunityId`、`version`、`priceBaseId`、`scenarios[]`、`status` | 报价草稿/版本；模拟只读不长期落库，saved 才持久化 |
| `PriceRule` | B | `kind`、`inputRate`、`hitRate`、`outputRate`、`factor`、`discount`、`calendarRef`、`effectiveAt`、`expiresAt`、`stepFrom` | 嵌套于 `PriceBase`；固定成交价关闭额外折扣，空/缺省因子为 1 |
| `PriceBase` | B | `skuCode`、`version`、`scope`、`effectiveAt`、`expiresAt`、`rules[]`、`status` | `(skuCode, version)` 唯一；定时生效/日历/阶梯执行留 M3，字段已预留 |
| `Contract` | B | `customerId`、`tenantId`、`salesId`、`currentVersionId`、`status` | `customerId` 引用 `Customer` |
| `ContractVersion` | B | `contractId`、`version`、`effectiveAt`、`expiresAt`、`serviceItemIds[]`、`priceBaseIds[]`、`changeReason`、`status` | `contractId` 内版本追加不可变；变更先校验新方案再替换旧分配 |
| `ServiceItem` | B | `contractId`、`skuCode`、`floorGroupId`、`guarantee`、`source`(RequirementInput)、`spec`(ServiceSpec)、`validFrom/To`、`status` | 原始规格 + 折算值 + 时区/日历/时限；`guarantee` 决定是否锁定产能 |
| `FloorGroup` | B | `contractId`、`name`、`period`、`floorAmount`、`serviceItemIds[]` | 保底组可跨服务项；每行只属一个保底组 |
| `Project` | B | `tenantId`、`customerId`、`name`、`status` | `tenantId` 引用 `Tenant` |
| `Entitlement` | B | `projectId`、`contractId`、`serviceItemId`、`validFrom/To`、`status` | 项目权益＝服务项子集 |
| `Quota` | B | `projectId`、`entitlementId`、`skuCode`、`limitInputTps`、`limitOutputTps`、`status` | 额度与时窗保障、预算分别分账（02 消费） |
| `Plan` | P | `name`、`scenario`、`windowStart/End`、`status` | 预测按渠道/服务项/时窗/负载类型聚合 |
| `SupplyDemand` | P | `planId`、`windowStart/End`、`loadType`、`protectedInputTps`、`openInputTps`、`probInputTps`、`servingInputTps`、`confirmedInputTps`、`unconfirmedInputTps`、`protectedOutputTps`、`openOutputTps`、`servingOutputTps`、`confirmedOutputTps` | 输入/输出分别算差额再做联合校验；已签保障取 max(保障, 同口径预测) |
| `CapacityLedger` | P | `lineId`、`windowStart/End`、`certifiedInputTps`、`redundantInputTps`、`committedInputTps`、`reservedInputTps`、`certifiedOutputTps`、`committedOutputTps`、`reservedOutputTps`、`surplusInputTps`、`surplusOutputTps`、`version` | `(lineId, window, version)`；余量=承诺−占用，负数保留为缺口 |
| `CapacitySlice` | P | `ledgerId`、`lineId`、`windowStart/End`、`inputTps`、`outputTps`、`state`、`version` | 分片落到 line+时间区间，输入输出同时约束；state ∈ idle/locked/guaranteed/maintenance/released |
| `Reservation` | P | `contractId`、`serviceItemId`、`windowStart/End`、`lockedInputTps`、`lockedOutputTps`、`sliceIds[]`、`version`、`status` | 待分配/已锁定/生效/释放；锁定时窗与合同服务项；move/release 校验版本 |
| `MaintenanceWindow` | P | `lineId`、`windowStart/End`、`reason`、`status` | 维护缺口不得被锁定覆盖 |
| `LowHitStress` | P | `planId`、`scenario`、`inputTps`、`targetHitRatio`、`measuredHitRatio`、`targetHitTps`、`measuredHitTps`、`missTpsBaseline`、`missTpsActual`、`extraCost`、`ensureAction`、`threshold`、`sampleNote`、`costBaselinePoint`、`status` | T08 命中偏差与保供动作记录可查；成本基于 M1 实测基线/可行点 |

> **命名裁定**：任务清单里的 M2 `PriceVersion` 落地为 `domain.PriceBase`，避免与旧版 `domain.PriceVersion`（S04 目录价格版本，含 `InPrice/OutPrice` 浮点）冲突——两者概念不同：前者是报价/合同固定价/协议价/折扣的价格基础，后者是旧数据面目录价格。JSON 键一并固定为 `priceBase`/`priceBases`。同理 M2 `Reservation` 与旧 `domain.CapacityReservation`（S03 旧预留）不同：前者是 M2 保障锁定的时窗产能锁，后者是旧端点预留。

### 2.2 State 扩展与持久化边界

- `store.State` 新增一个字段 `M2 domain.M2State`（JSON 名 `m2`）。store 是**全量后像**持久化（见 M0/M1 §2.2），故 **M2 集合自动纳入快照、提交、启动恢复，无需改序列化器**。
- 旧 `State` JSON（无 `m2` 键）解码得到零值 `M2State`（各集合 `nil`），`M2State.MarshalJSON` 保证重新编码后各集合为 `[]` 而非 `null`，与 `IdentityState`/`M1State` 空数组约定一致；不隐式升级、不播种、不改写旧文件——**旧 state.json 只读边界不变**（见 M0-CONTRACTS §迁移与回退）。
- `ReadM2(func(domain.M2State))` 与 `CommitM2(ctx, op, func(*domain.M2State, platform.Tx))` 是 M2 模块的唯二持久化入口。`CommitM2` 复用 `CommitState` 的单写者、幂等回执、事件与审计同提交语义；回调内不重入 store、不发 HTTP。
- `platform.Transactions`/`platform.Tx`/`platform/m0.go` **保持不动**，`*store.Store` 另以 `var _ platform.M2Store = (*Store)(nil)` 声明满足 M2 持久化面，identity 的内存测试替身不受影响。
- **M2-E 合并顺序**：若 M2-E 同时改 store（日志压缩/索引外置/截断），必须以「本冻结提交的 `State.M2` 字段 + `ReadM2`/`CommitM2`」为基线在其上叠加，且不得改变 `State.M2` 字段名/类型、`M2State` JSON 标签与 `ReadM2`/`CommitM2` 签名；平台接口如需扩展由 M2 契约先行定义或由集成收口（见 §6）。

### 2.3 状态机（字符串常量由 Track 内定义，冻结枚举如下）

- `Opportunity.status`：`draft → qualified → quoted → won | lost`。
- `Requirement.status`：`draft → normalized → quoted → contracted`。
- `Quote.status`：`draft → signed | expired`（模拟只读→不产生 Quote 行）。
- `PriceBase.status`：`draft → active → retired`。
- `Contract.status`：`draft → signed → delivering → active → expired | terminated`。
- `ContractVersion.status`：`draft → signed → superseded | terminated`。
- `ServiceItem.status`：`draft → active → superseded`。
- `Project.status`：`active | suspended | closed`。
- `Entitlement.status`：`pending → active → suspended | expired`。
- `Plan.status`：`draft → approved → stale`。
- `CapacitySlice.state`：`idle → locked | guaranteed | maintenance → released`。
- `Reservation.status`：`pending → locked → active → released`。
- `MaintenanceWindow.status`：`planned | active | completed | cancelled`。
- `LowHitStress.status`：`recorded | resolved`。

### 2.4 敏感字段守卫约束（冻结，Track 必须遵守）

Store 在事件 payload 与 keyed 提交回执上执行敏感字段守卫（`store.guard`）：**JSON 字段名归一化（去 `_`/`-` 并小写）后等于** `input`、`output`、`key`、`token`、`prompt`、`content`、`messages`、`secret`、`credential`、`password`、`accesskey` 等保留字时，事件/回执将被拒绝。因此 M2 事件 payload 与提交回执**禁止裸键名 `input`/`output`/`key`/`token` 等**：用量一律用 `inputTps`/`outputTps`/`hitTps`/`ioRatio`/`missTps*` 等复合名（本册全部类型标签已按此命名）。`RequirementInput` 的原始商务规格亦结构化（`kind` + 复合名），禁止以裸 `input`/`output` 键或自由文本正文入事件与回执。M0 的「Key 明文不落盘、回执仅首显、日志无正文」规则继续适用。

---

## 3. 规则契约（R2/R3/R5 的 M2 部分）

以下为 M2 必须在业务层实现的判定规则，测试按此断言（§6）。

### 3.1 T01/P01 需求标准化与报价模拟

1. 三种商务规格标准化生成**相同双维** (输入 50,000, 输出 10,000)：独立 50,000/10,000；输出 10,000 比例 5:1；10 单元 × (5,000, 1,000)。保留 `Requirement.source` 原始规格与 `Requirement.spec.derivation/ruleVersion`。
2. 工作日 09:00–18:00，时区/日历版本入库；额外允许突发 20%（`burstRatio="0.20"`）——窗口内锁定基础量，突发部分仅在合同明确保障时另锁。窗口按合同/租赁/维护/保障/日历边界切分；峰值窗口内禁止用日均产量代替所需吞吐。
3. 报价模拟（`/plans/simulate`/`/quotes/simulate`）**不占正式产能、不改变业务状态**；给出三种缓存情景的交期/成本/毛利与缺口（经济=历史加权均值、保守=低位实测、压力=最差合同负载及零命中，见 R3）。
4. 缺必填条款（时窗/规格/价格版本/保底/SLA 中任一未满足）**禁止正式生效**（返回 422 或 CAPACITY_CONFLICT 类明确错误，不得静默草签）。

### 3.2 T06/R2 共享产能与原子锁定

1. 商品共享物理产能、同一物理资源跨 SKU 并发争抢最后一个可售单元**只能成功一次**（Go race 下也成立）；重复同键（Idempotency-Key）返回原结果；失败无部分占用。所有时段**原子写入**：同一合同所有必需时窗锁定成功才整体生效。
2. 相同负载按比例分片到多条**合格线**；禁止把两条互不连通的混合线分别当 P 和 D 拼接（T05 联合瓶颈沿用）；分离线同时校验 P/D/KV 传输限制。
3. 智能商品优先保留指定模型需求的稀缺候选，允许重排可迁移分片；求解失败返回冲突窗口、瓶颈组及待补量（05 §3 冲突示例结构）。
4. **唯一产能写入口为 `Reserve`/`Move`/`Release`**；锁定/释放/变更校验版本（If-Match）与幂等。

### 3.3 T07 窗口与维护

1. 相邻窗口首尾相接不冲突（左闭右开：`[a,b)` 与 `[b,c)` 不冲突）。
2. 跨维护窗口的锁定返回**具体冲突时段**（`start/end`）、瓶颈与待补量（05 §3 冲突示例结构）；维护缺口不得被锁定覆盖。

### 3.4 T08/R3 低命中压力与成本

1. 输入 50,000 t/s，命中率 70%→40% 时，未命中从 15,000 升至 30,000 t/s（R3 公式重算）。
2. 额外生产成本**由工厂承担**：禁止降低保障量、增收风险附加费或追溯改价。
3. 记录命中偏差（`LowHitStress`）与保供动作（`ensureAction`），可查（阈值/样本口径写清）。
4. 成本计算基于 **M1 实测基线/可行点**与已知供应报价（`costBaselinePoint`），禁止对已含命中影响的基线再放大。

### 3.5 合同 / 报价 / 价格基础

1. 报价与成交共用**同一纯函数**（模拟与实际执行同算法）；固定成交价**关闭额外折扣**；空/缺省因子为 1；金额十进制精确保留（R5 §6）。
2. 合同版本/变更：先校验新方案再替换旧分配；续约/变更**仅占新增时段**；`ContractVersion` 追加不可变。
3. **T18 定时生效/折扣执行留 M3**：M2 只做报价/合同价格基础与权限动作底座，不实现价格日历调度/实际分时折扣扣费。

---

## 4. HTTP 冻结面（/api/v2）

沿用 M0 协议：Bearer 登录令牌、`application/json`、`Idempotency-Key`/`If-Match`、审计与事件同提交、幂等重放当前权限 + 字段过滤、Key 明文不落盘；错误体 `{code,message,traceId,retryable,details}`，状态码与 M0 §HTTP 冻结面一致（401/403/404/409/422/429/503）。列表 `?cursor=&limit=`，默认 `limit=50`（1–100），按 `createdAt,id` 升序。写请求必带 `reason` 与 `Idempotency-Key`。模拟操作不改变业务状态。

**异步约定**：沿用 M1——长任务（project 开通等）POST 返回 `202 {taskId,status:"queued"}` 或采用**同步写命令**（命令事务内写状态/事件/任务，立即返回 200/201，`task.status` 由 worker 推进）；`/api/v2/operations/{id}` 查询约定随独立 task 存储/外部队列演进（M2-E 起）。幂等重放沿用 M0：同键同摘要回放原状态码与响应，异内容或版本过期 409。

### 4.1 客户 / 商机 / 需求 / 报价（M2-B）

| 方法与完整路径 | 输入要点 | 响应与权限 |
|---|---|---|
| POST /api/v2/customers | 名称/渠道/部门/销售归属 `reason` | customer；`customer.write`（sales/commerce） |
| GET /api/v2/customers | `?channel=&salesId=` | 分页列表（本人客户过滤）；`customer.read` |
| GET /api/v2/customers/{id} | — | customer；`customer.read` |
| POST /api/v2/opportunities | P01 收集项（并发/上下文/峰值/时窗/隔离/模型/TTFT/输出速度/增长） | opportunity；`opportunity.write` |
| GET /api/v2/opportunities | `?status=&customerId=` | 分页；`opportunity.read` |
| POST /api/v2/requirements | `source`(三规格其一)+业务约束 `reason` | requirement（标准化双维）；`requirement.write` |
| POST /api/v2/requirements/normalize | `source` | **只读模拟**：返回 `ServiceSpec`（三规格→同双维），不落业务态；`requirement.read` |
| POST /api/v2/quotes/simulate | requirement+价格版本+时窗 | **只读模拟**：三缓存情景（交期/成本/毛利/假设/缺口/有效期），不落业务态、不占产能；`quote.read` |
| POST /api/v2/quotes | requirement+priceBaseId+版本 `reason` | quote 草稿；`quote.write` |
| GET /api/v2/quotes/{id} | — | quote + scenarios；`quote.read` |
| POST /api/v2/prices | SKU 价格基础 + rules + `reason` | priceBase；`price.publish`（授权后） |
| GET /api/v2/prices | `?skuCode=&version=` | 价格基础版本；`price.read` |

### 4.2 合同 / 开通（M2-B）

| 方法与完整路径 | 输入要点 | 响应与权限 |
|---|---|---|
| POST /api/v2/contracts | 客户/销售/条款 `reason` | contract（draft）；`contract.write` |
| POST /api/v2/contracts/{id}/versions | 服务项/价格版本/生效范围/变更原因 | contractVersion（追加）；`contract.write` |
| POST /api/v2/contracts/{id}/sign | expectedVersion | 已签署；缺必填条款禁止正式生效；`contract.sign` |
| POST /api/v2/contracts/{id}/activate | `serviceItems`、`expectedVersions` | 校验版本/权限/健康产能/时窗冲突；**全部时窗锁定成功**才返回 `{entitlements[], reservationIds[], version}`；冲突返回 `CAPACITY_CONFLICT`（`details.start/end/required/available/shortfall`，最早不足时段+瓶颈+待补量）；`contract.activate` |
| POST /api/v2/contracts/{id}/renew | 新增时段服务项 | 续约仅占新增时段；`contract.write` |
| POST /api/v2/contracts/{id}/change | 新方案+expectedVersion | 先校验新方案再替换旧分配；`contract.write` |
| POST /api/v2/contracts/{id}/terminate | `reason` | 终止 + 释放锁定；`contract.write` |
| POST /api/v2/projects | tenantId/名称 | 项目开通；`project.manage` |
| GET /api/v2/projects/{id}/entitlements | — | 权益/额度列表；`entitlement.read` |

### 4.3 计划 / 产能（M2-P）

| 方法与完整路径 | 输入要点 | 响应与权限 |
|---|---|---|
| POST /api/v2/plans/simulate | 服务项负载+时窗+价格版本 | **只读模拟**：候选方案、缺口、成本及毛利；`plan.read` |
| POST /api/v2/plans | 情景/时窗 `reason` | plan；`plan.write` |
| GET /api/v2/plans/{id}/supply-demand | `?windowStart=&windowEnd=` | 供需/预测（分列在产/确定/未确认，输入输出分算）；`plan.read` |
| GET /api/v2/capacity | `?lineId=&windowStart=&windowEnd=` | 产能台账查询（分片、核定、冗余、承诺、占用、余缺、维护窗口）；`capacity.read` |
| POST /api/v2/reservations | contractServiceItem+时窗 | **Reserve**（唯一产能写入口之一）；锁定全部时窗成功才返回；`reservation.write` |
| GET /api/v2/reservations | `?contractId=&status=` | 锁定列表；`reservation.read` |
| GET /api/v2/reservations/{id} | — | 锁定详情+分片；`reservation.read` |
| POST /api/v2/reservations/{id}/move | 目标分片/时窗+expectedVersion | **Move**：迁移整套分配为单位校验切换，失败保留旧分配；`reservation.write` |
| POST /api/v2/reservations/{id}/release | `reason`+expectedVersion | **Release**：释放分片回 idle；`reservation.write` |
| POST /api/v2/capacity/low-hit-stress | planId+输入+目标/实测命中率 | 低命中压力模拟/偏差记录查询（如适用）；`capacity.read` |
| GET /api/v2/capacity/low-hit-stress | `?planId=` | 偏差记录列表（阈值/样本口径）；`capacity.read` |

### 4.4 权限动作映射（复用 M0/M1 角色与动作）

写动作复用 M0/M1，**不新增角色**：`sales → customer.write/quote.write`（本人客户）、`commerce → customer.write/price.publish/contract.write`、`ops → reservation.write`（或 planner 分授）、`planner → plan.write/reservation.write`、`tenant_admin → project.manage`。读/写动作新增（集成接线时并入 `identity` 的 `roleActions`，见 §7）：

| 新动作 | 角色 | 数据范围 / 字段白名单 |
|---|---|---|
| `customer.read` | sales、commerce | 本人客户过滤；sales 仅本人客户 |
| `opportunity.read` | sales、commerce | 本人/授权部门商机 |
| `requirement.read` | sales、commerce、planner | 本人/授权池需求 |
| `quote.read` | sales、commerce | 本人/授权商机报价；**成本/毛利单独授权** |
| `price.read` | sales、commerce、finance | 指定商品；金额单独授权 |
| `contract.read` | sales、commerce、finance | 本人/授权合同；金额单独授权 |
| `entitlement.read` | tenant_admin、developer | 本租户授权项目 |
| `plan.read` | planner、ops | 指定池/线；隐藏客户合同价格 |
| `capacity.read` | ops、planner | 指定线；隐藏客户合同价格 |
| `reservation.read` | ops、planner、sales（本客户） | 指定锁定；隐藏成本/利润 |
| `quote.write` | sales、commerce | 本人客户；折扣限额另校验 |
| `contract.write` | sales、commerce | 本人/授权合同 |
| `reservation.write` | ops、planner | 指定池/线；唯一产能写入口 |
| `contract.sign` | commerce、sales | 本人/授权合同 |
| `contract.activate` | commerce、ops | 校验版本/权限/健康产能 |

新增动作均为**非字段类动作**（整对象读，`fields` 空即整动作）；只读财务维度（成本/毛利/金额）仅在 `quote.read`/`contract.read`/`price.read` 的「分授」场景以字段白名单或独立授权开放，**admin 无隐式财务权**、授权变更留痕**无审批任务**。集成在 `identity/roles.go` 的 `roleActions` 与 `legacyReadActions`（如需）中补齐后收口，**本冻结提交不改 `identity/**`**。`contract.activate` 的产能原子锁经 `platform.CapacityLocker` 完成（见 §7.5），锁失败返回 `CAPACITY_CONFLICT`，不写入 `CapacitySlice`/`Reservation`。

---

## 5. 事件与审计

事件信封沿用 M0（`eventId/type/schemaVersion/factoryId/tenantId/aggregateId/revision/occurredAt/traceId/payload`，`schemaVersion=2`）。M2 事件类型（payload 仅最小差异，字段须过 §2.4 守卫）：

| 事件 | aggregate | payload 最小差异 |
|---|---|---|
| `RequirementNormalized` | requirement | `{customerId, inputTps, outputTps, ruleVersion}` |
| `QuoteSaved` | quote | `{requirementId, version, priceBaseId}` |
| `ContractSigned` | contractVersion | `{contractId, version}` |
| `ContractActivated` | contract | `{contractId, entitlementCount, reservationCount}` |
| `ContractChanged` | contractVersion | `{contractId, version, changeReason}` |
| `ReservationLocked` | reservation | `{contractId, serviceItemId, windowStart, windowEnd, lockedInputTps, lockedOutputTps}` |
| `ReservationMoved` | reservation | `{reservationId, fromSliceIds, toSliceIds}` |
| `ReservationReleased` | reservation | `{reservationId, windowStart, windowEnd}` |
| `ProjectActivated` | project | `{tenantId, name}` |
| `CapacityLocked` | capacityLedger | `{lineId, windowStart, windowEnd, reservedInputTps, reservedOutputTps}` |
| `LowHitStressRecorded` | lowHitStress | `{planId, inputTps, targetHitRatio, measuredHitRatio, missTpsActual}` |

（`QuoteSimulated`/`QuoteSimulate` 若只读模拟则**不发事件**；若需要可挂 `QuoteSaved`。`CapacityConflict`/`PlanSimulated` 等只读/冲突路径默认不发事件，冲突结果以 409/422 错误体返回。）写审计同提交（`actorId/action/targetId/reason/before/after/traceId`），幂等重放按当前权限与字段过滤。tenantId 不适用填空串；`aggregateId` 为对应聚合 id，`revision` 单调递增。禁止泄露凭据/正文/成本越权字段。

---

## 6. QA 入口、容量契约与验收

### 6.1 运行入口

合并后从 backend 执行：

```
go test -race -tags=m2 ./acceptance/m2/...
go test -race -tags=m2 ./acceptance/m2/... -run 'TestT01|TestT06|TestT07|TestT08|TestR2|TestCapacity'
```

回归必跑（任何一批失败即阻断）：

```
go test ./... && go test -race ./...
go test -race -tags=m0 ./acceptance/m0/...
go test -race -tags=m1 ./acceptance/m1/...
```

### 6.2 用例必验项

| 用例 | M2 必验项 |
|---|---|
| TestT01 | 三规格（独立 50k/10k、比例 5:1、10×5k/1k）标准化生成同双维 (50k,10k)，保留原始规格与折算来源；报价三缓存情景、模拟不占产能；缺必填条款禁止正式生效 |
| TestT06 | 跨 SKU 并发争抢最后一个可售单元只成功一次（Go race）；同键幂等返回原结果；失败无部分占用；原子锁定时窗 |
| TestT07 | 相邻窗口首尾相接不冲突；跨维护窗口返回具体冲突时段/瓶颈/待补量，维护缺口不得被锁定覆盖 |
| TestT08 | 70→40 未命中 15k→30k；额外成本工厂承担、无风险费/保障不下调/不追溯改价；偏差与保供动作记录 |
| TestR2 | 原子锁定时窗、分片、分离线联合约束（P/D/KV）、智能保留稀缺候选、唯一写入口 Reserve/Move/Release、版本校验与幂等 |
| TestContract | 合同变更（先校验后替换）/续约（仅新增时段）/终止/项目开通与权益 |
| TestCapacity / M2-E | 容量目标与恢复（见 §6.3）；M2-E 不破坏 M0/M1 恢复/幂等/outbox/inbox 语义、旧数据只读 |
| 横切 | 权限/隔离/审计/事件/幂等重放/敏感字段守卫 |

夹具固定时钟、已知供应报价、可重复 QA 样本；`t.TempDir()`/`/tmp` 隔离；`DATA_FILE`/`OBJECT_DIR` 指向副本；源 `data/` 只读不写。冻结提交不含 m2 验收实现。

### 6.3 M2-E 容量契约

- **基线（M0/M1 实测，见 `docs/v2/acceptance/m1/M1-RESULTS.md` §3，非 `-race`）**：keyed Commit 1000 次日志 117,536,283 B（每提交均值 117,480.7 B）、提交耗时 17.80 s、冷启恢复 964.6 ms；`CommitM1` 每提交追加 1 Offer 1000 次日志 207,506,495 B、提交 22.51 s、恢复 1.61 s；M0 §3 外推 10k 次约 1.2 GB。**根因**：keyed 提交回执与后像全量内嵌呈 O(n²) 超线性增长。
- **目标（固定 1000/5000 提交后上限或显著下降）**：日志压缩/检查点截断/索引外置后，以相同负载复测——1000 次 keyed Commit 日志大小与每提交均值**显著低于基线**（目标量级：日志总量 ∝ O(n) 或分段定长，而非每提交随 N 增长）；1000/5000 提交后启动恢复耗时与提交耗时声明上限并实测；快照截断保留「最后已提交检查点 + 之后增量」可恢复。
- **兼容约束**：恢复/幂等/回放/outbox/inbox 语义与 M0/M1 一致；`State`/`M1State`/`M2State` JSON 标签不变；旧 `state.json` 只读并兼容导入；「只有可证明完整已提交前缀且无已提交数据缺失时才恢复」不放松；压缩/截断不得丢已提交 receipts/outbox/inbox 语义。
- **测试入口与证据**：`backend/acceptance/m2/...` 加 `//go:build m2` 的 `TestM2CapacityBaseline`（数值用非 `-race`）；证据附 commit、环境、负载规模、日志/快照大小、耗时与恢复时长。

---

## 7. 集成接线说明（本冻结提交只定义，后续合入）

1. **构造顺序**（`cmd/server/main.go`，参照 M0/M1）：`store.Open(WithSeed)` → `identity.New(...)` → `Bootstrap` → `compute`/`metering`/`gateway`/`worker` 组装 → 新增 M2 模块组装并挂载。
2. **模块构造签名**（各 Track 提供，集成装配）：`commerce.New(db platform.M2Store, auth platform.Authorizer, ...) *commerce.Service`；`planning.New(db platform.M2Store, auth platform.Authorizer, ...) *planning.Service`。`...` 为可选项（沿用 M1 `supply.Option` 模式）。**冻结的跨模块 Option**（签名/语义见 §7.5）：
   - `commerce.WithCapacityLocker(platform.CapacityLocker)`：注入产能锁定实现（integration 传 `planningSvc`）。
   - `commerce.WithM1Store(platform.M1Store)`、`planning.WithM1Store(platform.M1Store)`：读取 M1 基线/供给快照（integration 传 `st`）。
   - `commerce.WithAuthenticator(...)` / `planning.WithSubjectResolver(...)`：subject 解析（沿用 M1 `supply.WithAuthenticator/WithSubjectResolver` 模式）。
   每个 `*Service` 实现 `Register(*http.ServeMux)`（即 `platform.RegisterRoutes`）；`planning.Service` 另满足 `var _ platform.CapacityLocker = (*planning.Service)(nil)`。
3. **路由挂载**：`svc.Wrap(srv.RoutesWith(svc.Register, supplySvc.Register, qualitySvc.Register, prodSvc.Register, capSvc.Register, commerceSvc.Register, planningSvc.Register, srv.RegisterDiscountSubmit(svc)))`（新增模块插入 `RoutesWith` 参数列表，保持在 `svc.Wrap` 之内，CORS 由 `withCORS` 统一处理，补 `Idempotency-Key`、`If-Match`、`DELETE` 头）。
4. **依赖注入与 Authorizer/Subject 解析**：`platform.M2Store` 由 `*store.Store` 满足（`ReadM2`/`CommitM2` 已在本次冻结加入）；`platform.Authorizer` 由 `identity.Service` 满足（`Authorize(ctx, subject, action, scope, fields)`）；`platform.CapacityLocker` 由 `planning.Service` 满足；`platform.M1Store` 由 `*store.Store` 满足（integration 复用同一 `st`）。集成按 `commerce.New(st, svc, commerce.WithCapacityLocker(planningSvc), commerce.WithM1Store(st), commerce.WithAuthenticator(mgr))`、`planning.New(st, svc, planning.WithM1Store(st), planning.WithSubjectResolver(svc.SubjectFromRequest))` 装配；subject 解析沿用 `identity.Service.SubjectFromRequest` 或 bearer JWT，`scope` 四键工厂必相等、资源归属服务端解析、未知归属拒绝（M0 策略语义不变）。
5. **跨模块依赖与原子锁定**：`planning` 读 M1 `lines`/`capacity`/`baselines`/`offers`（经 `platform.M1Store.ReadM1`）与 M2 `commerce` 的 `requirements`/`contracts`（经自身 `M2Store`）；`commerce` 读 `planning` 的模拟/锁定结果。**唯一产能写入口只在 `planning`**：`platform.CapacityLocker.Reserve/Release` 是共享的产能写接口（`CapacitySlice`/`Reservation` 归 planning），`commerce.activate` 经 `WithCapacityLocker` 调用 `Reserve` 原子锁定全部时窗，不直接写 `CapacitySlice`/`Reservation`。失败语义：`Reserve` 任一时窗不足返回 `*platform.CapacityConflict`（earliest 不足时段+required/available/shortfall，映射 422/409 `CAPACITY_CONFLICT`）且**不产生部分占用**（由 Commit 回调丢弃副本保证）；`Release` 释放该 contract 名下锁定并回 `idle`。
6. **identity 新读动作**：集成在 `identity/roles.go` 的 `roleActions` 补 §4.4 的读/写动作（含 legacy 读动作如需要），并复用 `service.Authorize` 在写事务内复核；M2 handler 用 `platform.M2Store.CommitM2` + `tx.Identity()` 做写时重审、`FilterReplayResult` 收口幂等重放。
7. **worker/任务**：project 开通等长任务沿用 `worker.Engine` 或 M2-B/M2-P 自备执行器推进（`st.Mutate/CommitM2` + `broker.Publish` 模式）；同步写命令与 05 §3「异步 202」的差异沿用 M1 §7.7 裁定。
8. **M2-E 合并顺序**：M2-E 的 store 压缩/索引外置/截断改动**最后合入**并做最终验证（以 §6.3 为验收基线）；与 §2.2 的 `State.M2` 字段叠加时不得破坏 M0/M1/M2 访问器与标签。
9. **不改 `data/`、不推送远端、不删 worktree**；旧 `state.json`/`api/v1`/`/v1` 协议与 M0/M1 回归不变。
10. **commerce 激活提交的事件/审计归属**：`CapacityLocker.Reserve/Release` **不 emit 事件、不写审计**；`commerce.activate` 在**同一 `CommitM2` 回调内**、`Reserve` 成功后 emit `ContractActivated`（aggregate=contract）+ 每锁定项 `ReservationLocked`（aggregate=reservation，含 sliceIds）+ `CapacityLocked`（aggregate=capacityLedger），并写审计（`action=contract.activate`）；`ContractSigned` 由 `contract.sign` 路径独立 emit（见 §5）。`Reserve` 返回的 `[]domain.Reservation`（含 `Version`/`SliceIDs`）供调用方填入事件与权益；冲突/错误时不 emit 任何事件、不写审计，仅返回 `CAPACITY_CONFLICT`/错误。`planning` 自身 `/api/v2/reservations` 的 Reserve/Move/Release 入口独立实现（复用同一内部写路径），其事件 `ReservationLocked/Moved/Released`/`CapacityLocked` 由 planning 在自己的提交内 emit。

---

### 风险 / 待定项（非冻结，供 M2 排期）

- **M2-E 容量治理是 M2 批唯一触碰 store 的 Track**，与 commerce/planning 并行时以本冻结提交为共同基线；store 序列化改动必须收口在集成阶段，避免与 M0/M1 回退边界冲突。
- `operations/{id}`/独立 task 存储/外部队列查询约定的完整实现留 M2 起（M1 已裁定同步写命令可接受）。
- 定时生效/日历/阶梯执行价（T18）与语义路由、审批流、真实底座租赁均不在 M2（M3/M4）。
- 财务维度（成本/毛利）在报价/合同读接口的字段白名单语义由 M2-B 与集成在 §4.4 表上进一步收口，冻结不展开字段级清单。