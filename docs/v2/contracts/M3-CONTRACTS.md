# M3 共享契约 · schemaVersion 2

以 01 §3 P05/P07/P08/P09、02 商品/消费/核算/状态/一致性、03 页面（生产调度/计量与结算/商品定价/企业控制台）、04 R4/R5、05 §1–5、06 §2 M3 与 T09–T13/T18/T19、以及 `M2-CONTRACTS.md`／`M1-CONTRACTS.md`／`M0-CONTRACTS.md` 为准。本册冻结 M3（交付批次）并行实现的**共享契约与最小可编译骨架**。冻结提交只交付类型、接口、常量、挂载点与必要共享文件，**不实现 M3 业务逻辑**，不推送远端，不删除 worktree，不读写仓库 `data/`。

单机 Go 模块化单体、Mock 底座与 OpenAI 兼容上游适配、无外部数据库/中间件；不接审批流与语义路由（语义路由仅留接口、不调用分类模型）。M0–M2 全部测试与 m0/m1/m2 验收、M2-E 压缩与旧库只读边界、幂等/Key 明文规则不得回退。M3 可独立演示的结果＝规则与动态路由、批量、计量、分时折扣、账户；进入下一批前验证＝流式故障、跨时段价格、重试幂等。

---

## 1. 所有权与合并

路径相对仓库根，Go 包简写相对 `backend/internal`。白名单外默认冻结。各 Track 只改自己目录，**不得修改** `domain/m3.go`、`platform/m3.go`、`store/**`、`api/server.go`、`cmd/server/main.go`、`identity/**`、本目录及其他 Track 文件。需要接线时，各 Track 提供**模块构造/Register 签名与网关接线接口**，由集成统一收口；需要调整共享契约时交集成处理。

| 责任人 | 独占写入 | 交接 |
|---|---|---|
| M3-R 路由/网关/批量/运行时 | `routing/`（新包：候选过滤/评分/缓存亲和/保障回收借用/熔断/策略版本/回放）、`batch/`（新包：批量任务/行检查点/重试/取消/结果文件），以及经本契约白名单分派的 `gateway/` 新文件与 Mock 推理上游适配（可配置流式中断/慢/错/用量缺失/延迟） | 提供 `routing.New(db platform.M3Store, auth platform.Authorizer, ...) *Service` 与 `batch.New(db platform.M3Store, auth platform.Authorizer, ...) *Service`，各自 `(*Service).Register(*http.ServeMux)`；实现 `platform.Router`／`platform.UpstreamAdapter`；负责 `/v1` 请求经「路由→计量→计价→账户」统一链路的**网关接线接口**，由集成在 main.go/server.go 收口 |
| M3-F 计价/计量/结算/账户 | `pricing/`（价格版本/日历/时段/折扣授权/固定价/协议价/阶梯/套餐抵扣/跨午夜拆分/十进制定点与舍入/共享纯函数）、`accounts/`（开放平台充值余额、内部成本中心、企业月结账户/预算/预占/扣款/冲正/账本/渠道追踪/内部收入抵消数据）、`metering` 扩展（Usage 原始唯一键、未知挂账、重试损耗、费用行/账本幂等/取消费用保留/请求→尝试→用量→费用→账本追踪、流式部分/未知用量挂账） | 提供 `pricing.New(db platform.M3Store, ...) *Service`（`Pricer` 纯函数，不落业务态）与 `accounts.New(db platform.M3Store, auth platform.Authorizer, ...) *Service`；实现 `platform.Pricer`／`platform.Accountant`；`metering/` 现有 `Engine` 由 M3-F 扩展、集成收口，**不得改动 M0–M2 既有计量语义** |
| M3-UI 前端 | `web/src/m3/**`，并**独占** `web/src/nav.ts`、`web/src/App.tsx`、`web/src/api.ts`（接管 M2-UI 所有权）；生产调度（实时/批量/策略/回放/追踪）、计量与结算（请求/用量/费用/账户/对账/冲正/导出）、价格发布与折扣授权、企业账户/用量/账单入口；**不动 `backend/**`** | 按 §4 冻结面封装 JSON、Bearer、分页、Idempotency-Key、If-Match；403 清缓存重读成员与授权、409 刷新后人工重试；不自行扩大数据范围 |
| QA | `backend/acceptance/m3/**`（`//go:build m3`）、`web/tests/m3/`、`docs/v2/acceptance/m3/` | 独立黑盒、`t.TempDir()`/脱敏夹具/固定时钟/Mock 上游/金标账单；依赖尚未合并实现的 Go 用例加 `m3` 构建标签；复跑 §6 与 M0–M2 回归 |
| 集成 | 其余既有代码与公共配置：`cmd/server/main.go`、`api/server.go`、`identity/roles.go`、跨模块接线、CORS/错误传播/缓存/限流/任务执行器/构建标签、最终验证 | 合并后按 §7 接线 store/identity/worker/适配器/网关统一链路，检查错误传播与回归；**本冻结提交已交付 `domain/m3.go`、`platform/m3.go`、`store` 的 `M3` 字段与 `ReadM3`/`CommitM3` 访问器** |

### 1.1 冻结的共享文件（本次冻结提交建立，其后默认只读）

- `backend/internal/domain/m3.go`：M3 领域类型、`M3State`、JSON 标签、空集合 `[]` 约定（见 §2）。
- `backend/internal/platform/m3.go`：`M3Store`、`Router`/`RouterInput`、`Pricer`/`PricingInput`、`Accountant`/`HoldInput|DebitInput|ReleaseInput`、`BatchExecutor`/`BatchSubmitInput`、`UpstreamAdapter`/`UpstreamInput|UpstreamResult`、`M3Commiter`/`M3Command` 接口与 DTO。
- `backend/internal/store/store.go`：`State.M3 domain.M3State`（JSON 名 `m3`）与 `ReadM3`；`store/transaction.go`：`CommitM3`。
- `docs/v2/contracts/M3-CONTRACTS.md`：本册。

`api/server.go`、`cmd/server/main.go`、`cmd`、`identity/**` 的既有文件在 M3 冻结阶段**维持只读**（集成接线是后续独立合入，见 §7）。M2-E 的 `store/**` 压缩/索引外置/截断**不得回退**：`State.M3` 字段/`M3State` JSON 标签/`ReadM3`/`CommitM3` 签名成为 M2-E 后续叠加的基线。

---

## 2. 领域模型与 State 扩展

### 2.1 类型总表（`domain/m3.go`）

公共字段沿用 05 §2：`id`、`factoryId`、`revision`、`createdAt`、`updatedAt`、`actorId`（由 `domain.Metadata` 提供，时间 UTC RFC3339，首次 `revision=1`，此后每次变更加一）。金额与系数以十进制字符串交换（`discount`、`factor`、`amount`、`unitInputRate`、`unitHitRate`、`unitOutputRate`、`timeBandFactor`、`tierFactor`、`balance`、`credit`、`budget`、`hold`、`available`、`cost`、`failureRate`），Token/吞吐/次数为非负整数（int64）。除下表注明的并列键外，`id` 全局唯一。时间窗一律**左闭右开**，跨午夜/日历边界按规则切分。

| 类型 | 归属 Track | 本类型 JSON 字段（除 Metadata） | 唯一键 / 引用规则 |
|---|---|---|---|
| `RoutingProduct` | R | `skuCode`、`name`、`kind`(designated/smart)、`modelId`、`status` | `skuCode` 稳定唯一（报价/合同/结算锚点） |
| `SupplyBinding` | R | `productId`、`supplyPoolId`、`lineIds[]`、`bindingKind`(pool/line)、`status` | `productId` 引用 `RoutingProduct`；`lineIds` 引用 M1 `Line` |
| `PolicyVersion` | R | `version`、`digest`、`scoreWeights`、`scoreBounds`、`cacheAffinityTtl`、`minResidence`、`circuitWindow`、`halfOpenProbe`、`recoveryThreshold`、`staticFallback`、`status` | 版本追加不可变；`digest` 发布一致性摘要 |
| `CandidateScore` | R | `groupId`、`lineId`、`normalizedScore`、`cacheEstimate` | 内嵌于 `RouteDecision.candidates` |
| `ExclusionReason` | R | `groupId`、`lineId`、`stage`、`reason` | 内嵌于 `RouteDecision.exclusions`（T09 记录筛选依据） |
| `RouteDecision` | R | `requestId`、`policyVersion`、`candidates[]`、`exclusions[]`、`chosenGroup`、`alternateGroups[]`、`cacheEstimate`、`decidedAt` | `requestId` 引用 `Request` |
| `Request` | R | `requestId`、`tenantId`、`projectId`、`serviceItemId`、`productId`、`contractId`、`priceBaseId`、`snapshot`、`acceptedAt`、`budgetHold`、`status` | `requestId` 幂等/重放安全业务键；`serviceItemId` 引用 M2 `ServiceItem` |
| `Attempt` | R | `requestId`、`attemptNo`、`lineId`、`groupId`、`instanceId`、`outcome`、`partialDelivered`、`ttft`、`tpot`、`usage`、`cost`、`durationMs`、`failureReason` | (`requestId`,`attemptNo`) 唯一；成本追到各次尝试；`usage.source=pending` 标记挂账 |
| `PriceSnapshot` | F | `priceBaseId`、`priceBaseVersion`、`acceptedAt`、`unitInputRate`、`unitHitRate`、`unitOutputRate`、`timeBandFactor`、`tierFactor`、`discount`、`segments[]`、`currency`、`precision` | 内嵌于 `Request`/`Charge`；受理时间锁价 |
| `CalendarDate` | F | `date`、`kind`(special/holiday)、`timeBandId` | 内嵌于 `PriceCalendar` |
| `PriceCalendar` | F | `version`、`timezone`、`weeklyTemplate`、`specialDates[]`、`holidays[]`、`effectiveAt`、`expiresAt`、`status` | 版本追加；冲突/空档阻止发布 |
| `TimeBand` | F | `calendarId`、`code`、`startHhmm`、`endHhmm`、`factor` | 左闭右开 `[startHhmm,endHhmm)`，可跨午夜 |
| `TierStep` | F | `from`、`to`、`factor` | 内嵌于 `PriceTier.steps`；左闭右开累进分段 |
| `PriceTier` | F | `priceBaseId`、`dimension`、`periodKind`、`steps[]`、`status` | `priceBaseId` 引用 M2 `PriceBase`；按持久化结算序号推进 |
| `DiscountAuthorization` | F | `serviceItemId`、`contractId`、`customerId`、`discount`、`effectiveAt`、`expiresAt`、`status` | 授权人＝`Metadata.actorId`（留痕）；按服务项→合同→客户取首个有效 |
| `EmployeeDiscount` | F | `serviceItemId`、`contractId`、`departmentId`、`discount`、`effectiveAt`、`expiresAt`、`status` | 员工折扣，同优先级取首个有效 |
| `Usage` | F | `usageKey`、`requestId`、`attemptNo`、`inputTokens`、`cachedTokens`、`hitTokens`、`missTokens`、`outputTokens`、`source`、`recordedAt` | `usageKey` 原始用量唯一（重放/幂等防重复） |
| `ChargeSegment` | F | `segmentIndex`、`startAt`、`endAt`、`inputTokens`、`hitTokens`、`outputTokens`、`amount` | 内嵌于 `PriceSnapshot.segments`/`Charge` |
| `Charge` | F | `businessKey`、`requestId`、`attemptNo`、`priceSnapshot`、`amount`、`roundingDebit`、`reversedRef`、`currency`、`status` | `businessKey` 费用行唯一；`reversedRef` 引用原行（不改原价） |
| `Account` | F | `channel`、`tenantId`、`costCenterId`、`enterpriseId`、`balance`、`credit`、`budget`、`hold`、`available`、`currency`、`status` | 三渠道（open/internal/enterprise）账户独立可追踪 |
| `AccountLedgerEntry` | F | `businessKey`、`accountId`、`channel`、`kind`、`amount`、`refEntryId`、`requestId`、`chargeId`、`traceId`、`status` | `businessKey` 账本唯一（不可变）；`refEntryId` 冲正/退款引用原行 |
| `UsagePackage` | F | `skuCode`、`accountId`、`totalTokens`、`usedTokens`、`currency`、`validFrom`、`validTo`、`status` | 套餐抵扣；缺省先套餐后阶梯 |
| `ReconciliationItem` | F | `kind`、`itemKey`、`amount`、`diff` | 内嵌于 `Reconciliation.items` |
| `Reconciliation` | F | `channel`、`periodStart`、`periodEnd`、`items[]`、`status` | 三渠道对账；内部收入合并抵消 |
| `BatchTask` | R | `businessKey`、`tenantId`、`projectId`、`inputFileRef`、`outputFileRef`、`totalRows`、`doneRows`、`failedRows`、`status` | `businessKey` 唯一 |
| `BatchRow` | R | `batchTaskId`、`rowNo`、`idempotencyKey`、`requestId`、`status`、`retryCount`、`failureReason` | (`batchTaskId`,`rowNo`) 唯一；`idempotencyKey` 行键 |
| `BatchOutput` | R | `batchTaskId`、`fileRef`、`tenantId`、`projectId`、`allowedSubjectIds[]`、`status` | 结果文件按权限下载（同项目/授权） |
| `MockUpstreamConfig` | R | `endpointId`、`streamAbortAfter`、`delayMs`、`slowMs`、`failureRate`、`omitUsage` | 可配置流式中断/慢/错/用量缺失/延迟 |

> **命名裁定**（延续 M2 §2.1 裁定）：任务清单中的 M3 类型名称与旧数据面 S03/S04 类型避免冲突——M3「商品」落地为 `domain.RoutingProduct`（旧 `domain.TokenProduct` 是 S03 目录商品+Endpoint 列表）；M3「阶梯」为 `domain.PriceTier`（旧 `domain.TierPrice`）；M3「账本」为 `domain.AccountLedgerEntry`（旧 `domain.LedgerEntry` 是 S03 公开账户流水）；M3「套餐」为 `domain.UsagePackage`（旧 `domain.TokenPackage`）；M3「价格版本」沿用 M2 已冻结的 `domain.PriceBase`（`effectiveAt`/`calendarRef`/`tier` 字段已预留）并新增 `domain.PriceSnapshot` 冻结受理快照，避免与旧 `domain.PriceVersion`（S04 目录价格，含浮点 `InPrice/OutPrice`）冲突。同理 M3 `Request` 与旧 `domain.InferenceRequest`（/v1 trace 记录）是不同概念：前者是路由/尝试/费用聚合，后者是数据面追踪投影，二者由集成以 `requestId` 关联。

### 2.2 State 扩展与持久化边界

- `store.State` 新增一个字段 `M3 domain.M3State`（JSON 名 `m3`）。store 是**全量后像**持久化（见 M0/M1/M2 §2.2），故 **M3 集合自动纳入快照、提交、启动恢复，无需改序列化器**。
- 旧 `State` JSON（无 `m3` 键）解码得到零值 `M3State`（各集合 `nil`），`M3State.MarshalJSON` 保证重新编码后各集合为 `[]` 而非 `null`，与 `IdentityState`/`M1State`/`M2State` 空数组约定一致；不隐式升级、不播种、不改写旧文件——**旧 state.json 只读边界不变**（见 M0-CONTRACTS §迁移与回退）。
- `ReadM3(func(domain.M3State))` 与 `CommitM3(ctx, op, func(*domain.M3State, platform.Tx))` 是 M3 模块的唯二持久化入口。`CommitM3` 复用 `CommitState` 的单写者、幂等回执、事件与审计同提交语义；回调内不重入 store、不发 HTTP。
- `platform.Transactions`/`platform.Tx`/`platform/m0.go`/`platform/m1.go`/`platform/m2.go` **保持不动**，`*store.Store` 另以 `var _ platform.M3Store = (*Store)(nil)` 声明满足 M3 持久化面。
- **M2-E 合并顺序**：M2-E 的 store 压缩/索引外置/截断必须以「本冻结提交的 `State.M3` 字段 + `ReadM3`/`CommitM3`」为基线在其上叠加，且不得改变 `State.M3` 字段名/类型、`M3State` JSON 标签与 `ReadM3`/`CommitM3` 签名；M3 业务 Track 不直接改 `store/**`。

### 2.3 状态机（字符串常量由 Track 内定义，冻结枚举如下）

- `RoutingProduct.status`：`draft → active → retired`。
- `SupplyBinding.status`：`active | superseded`。
- `PolicyVersion.status`：`draft → active → superseded`。
- `Request.status`：`accepted → routed → streaming → delivered | partial | failed | cancelled`。
- `Attempt.outcome`：`pending | success | failed | partial`。
- `PriceCalendar.status`：`draft → active → retired`。
- `PriceTier.status`：`draft → active → superseded`。
- `DiscountAuthorization.status`：`active | revoked`。
- `EmployeeDiscount.status`：`active | revoked`。
- `Charge.status`：`posted | pending | reversed`。
- `Account.status`：`active | suspended | closed`。
- `AccountLedgerEntry.status`：`posted | reversed`。
- `UsagePackage.status`：`active | exhausted | expired`。
- `Reconciliation.status`：`running | balanced | unbalanced`。
- `BatchTask.status`：`validating → queued → running → completed | partialFailed | cancelled`。
- `BatchRow.status`：`pending → running → succeeded | failed | skipped | cancelled`。
- `BatchOutput.status`：`ready | revoked`。

### 2.4 敏感字段守卫约束（冻结，Track 必须遵守）

Store 在事件 payload 与 keyed 提交回执上执行敏感字段守卫（`store.guard`，见 `store/transaction.go`）：**JSON 字段名归一化（去 `_`/`-` 并小写）后等于** `input`、`output`、`key`、`token`、`prompt`、`content`、`messages`、`secret`、`credential`、`password`、`accesskey`、`rawkey`、`plainkey`、`keyhash`、`apikey`、`auth`、`authorization`、`completion`、`responsebody` 等保留字时，事件/回执将被拒绝。因此 M3 事件 payload 与提交回执**禁止裸键名 `input`/`output`/`key`/`token`/`prompt`/`content`/`messages` 等**：用量一律用 `inputTokens`/`outputTokens`/`cachedTokens`/`hitTokens`/`missTokens`，键一律用 `businessKey`/`usageKey`/`idempotencyKey`/`apiKeyId`（复合名，归一化后不等于保留字）。M0 的「Key 明文不落盘、回执仅首显、日志无正文、trace/导出无密钥与提示词正文」规则继续适用。

---

## 3. 规则契约（R4/R5 与 T09–T13/T18/T19 的判定规则）

### 3.1 R4 规则与动态路由（T09/T10）

1. **受理**（R4 第 1 步）：校验 Key/权益/预算/RPM/TPM/输入长度/授权范围，预占用量与预算；无权限（401/403）、额度不足（402/409）、超限流（429）分别返回原因。受理时间戳即锁价基准 `Request.acceptedAt`。
2. **指定模型（T09）**：指定商品固定允许的模型版本，**不因该模型失效而换模型**（即使智能商品仍有其他合格候选）——指定请求要么成功要么按原错误返回，绝不跨模型。
3. **智能商品（T09）**：按质量/能力/上下文/客户白名单筛选候选；候选切换**必须记录筛选依据与排除原因**（`RouteDecision.candidates`/`exclusions`，`ExclusionReason.stage` 区分 auth/model/line/instance/circuit）。
4. **产线过滤**（R4 第 3 步）：按地域/隔离/保障/健康/传输/并发过滤；**保障请求先回收借用、再切换合格候选**（T10）。评分越高越好：每项按策略版本固定上下界归一至 0–1，成本/延迟/队列反向计分，按有效权重加权；缺测项剔除后归一，全缺测回退健康候选静态权重；相同分按稳定请求键分流。策略含最短驻留、熔断窗口、半开探测、恢复阈值（`PolicyVersion`）。缓存预测失效用可观测负载并记录估值来源（`cacheEstimate`）。
5. **T10 借用回收**：借用限于**允许共享**且能在承诺回收时限内退出的任务；**专属资源禁止借出**；无法及时回收的任务**事前禁止借用**；保障客户回流在验证时限内收回。回收验证不可静默跳过，未收回进入履约告警。
6. **重试**（R4 末段）：受请求总时限/尝试上限/幂等约束；仅在**尚未向客户端交付内容且可确认安全重试**时切换候选；流式已交付后失败记录部分交付与可核实用量，**禁拼另一模型回答**；失败尝试保留成本（`Attempt.cost`/`partialDelivered`）。语义路由仅留接口（`Router` 候选推荐），首期不调用分类模型。
7. `RouteDecision` 需回放：`POST /routing/replay`（脱敏样本、隔离数据、不发真实推理/不扣费/不占产能，输出筛选依据/评分/差异/覆盖率），不 emit 业务事件。

### 3.2 R5 计价（T13/T18）

1. **受理时间匹配生效价格**（T18 定时发布按生效时间执行）；流式跨时段沿用受理快照（`Request.snapshot`），批量默认**按每行实际受理时间锁价**（提交前展示规则，或合同约定）。日历按**特殊日期 > 节假日 > 周模板**顺序匹配；跨午夜拆两段，**同优先级冲突或空档阻止发布**。
2. **价格优先级**：合同固定成交价 > 协议基价 > 标准价。固定成交价**关闭额外折扣**（固定价商品不叠折）。其余单价 = 基价 × 分时系数 × 阶梯系数 × 授权折扣；各因子可关闭、缺省 1。折扣按 **服务项 → 合同 → 客户**取首个有效值（默认只取一个），保存每项规则 ID。
3. **阶梯**：按合同维度/自然周期累进分段，跨档请求拆行，按持久化结算序号推进累计量；套餐抵扣与阶梯先后写入合同，**缺省先套餐后阶梯**。价格模拟与实际执行共用同一纯函数。
4. **金额公式**（T13 复算）：`金额 = (U×未命中价 + H×命中价 + O×输出价) / 1,000,000`。给定输入 20,000、命中 12,000、输出 5,000、基价 2/0.5/8 元每百万——`U=8,000`，基准 `(8000×2+12000×0.5+5000×8)/1e6 = 0.062` 元；谷时系数 0.5、销售八折 0.8 → `0.062×0.5×0.8 = 0.0248` 元。推理 Token 已在输出内不得重复计费。计量来源记录实测/估计/待核对；缺少必要实测字段时暂估并**挂账**，待核对后结清（T11 未知用量挂账）。
5. **舍入**：价格以定点十进制保存，计算中保乘积精度，按计费行汇总后在合同结算币种最小单位四舍五入，**尾差单列**（`Charge.roundingDebit`）；负向冲正引用原行、不改原价（`Charge.reversedRef`）。

### 3.3 流式/批量/幂等（T11/T12）

- **T11**：流式部分内容后中断，客户端重放/重试**不重复输出、不重复扣费**；`Usage.usageKey`/`Charge.businessKey`/`Request.requestId` 幂等，重放返回原响应；未知用量挂账（`Usage.source=pending`）可核对；成本可追到每次尝试（`Attempt`）；重试仅切候选于「未交付内容且安全重试」时，流式已交付后失败禁拼另一模型回答。
- **T12**：批量执行中重启、重试失败行（成功行复用结果不重复生产）、取消余行（仅停未执行行）、已完成行费用保留、结果下载按权限（同项目/授权；跨租户/未授权拒绝）；行键检查点（`BatchRow.idempotencyKey`）；客户端断线恢复防重复。

### 3.4 账户/渠道（T19）

- 三渠道账户独立可追踪：**开放平台**充值调用（余额/预占/扣款/账单/流水）、**内部成本中心**消费（预算/成本中心账户/内部收入抵消数据）、**企业月结**（信用/月结账户）。
- 内部收入合并抵消口径：内部成本中心消费在合并报表中抵消，`Reconciliation` 记录抵消数据；各渠道经 `Account.channel` + `AccountLedgerEntry.traceId` 全程可追踪。
- **T19 与 M4 边界**：M3 完成账户/扣款/渠道追踪与可核对数据（余额/预占/扣款/冲正/账本/对账），M4 完成月结账单、保底补差、L2/L3 分摊、利润与「保底账单」全域验收（T14–T16/T19 全域）。M3 不实现月结账单生成与成本分摊，但账户数据模型已为其预留（`Account.credit`、`Reconciliation` 抵消项）。

### 3.5 控制面发布

完整快照（商品/授权/路由/价格引用/摘要）**原子切换**、保留最近有效版本、在途请求固定版本、撤销 Key 立即失效、快照过期/预算不可确认拒绝新增受影响调用并记录原因；SSE 仅前端通知、不承担权益发布。价格/策略发布不可变，回滚产生**新版本**、不改旧版。

---

## 4. HTTP 冻结面

沿用 M0 协议：Bearer 登录令牌、`application/json`、`Idempotency-Key`/`If-Match`、审计与事件同提交、幂等重放当前权限 + 字段过滤、Key 明文不落盘；错误体 `{code,message,traceId,retryable,details}`，状态码 401/403/404/409/422/429/503 + 流式故障错误帧/断线语义（SSE 中断以 `error` 帧 + 关闭，非流式以 502/503/504 错误体返回）。列表 `?cursor=&limit=` 默认 `limit=50`，按 `createdAt,id` 升序；写请求必带 `reason` 与 `Idempotency-Key`。

### 4.1 /api/v2 管理面（M3-R/M3-F）

| 方法与完整路径 | 输入要点 | 响应与权限 |
|---|---|---|
| POST /api/v2/prices/publish | `priceBaseId`+生效时间/授权 `reason` | 定时生效 priceBase；`price.publish`（授权后，T18 定时生效+留痕） |
| GET /api/v2/prices/versions | `?skuCode=` | 价格版本列表；`price.read` |
| POST /api/v2/discounts | serviceItem+contract/customer+discount+有效期 `reason` | discountAuthorization；`discount.submit`（越权拒绝且无审批任务） |
| POST /api/v2/policies/publish | 策略摘要/digest+权重/界/熔断 `reason` | policyVersion；`routing.policy`（新增，见 §4.4） |
| GET /api/v2/policies | `?version=` | 策略版本；`routing.policy read` |
| POST /api/v2/routing/replay | 脱敏样本（不扣费/不占产能） | 筛选依据/评分/差异/覆盖率；`routing.replay` |
| GET /api/v2/requests/{id}/trace | `?depth=attempts` | 尝试/用量/价格/成本，按权限隐藏越权字段；`request.read` / `routing.trace` |
| POST /api/v2/batches | 输入文件+窗口/截止 `reason` | 202 `{taskId,status:"queued"}`；`batch.write` |
| GET /api/v2/batches | `?status=` | 分页；`batch.read` |
| POST /api/v2/batches/{id}/retry | `?failedOnly=` | 重试失败行；`batch.write` |
| POST /api/v2/batches/{id}/cancel | `reason` | 取消余行（仅未执行）；`batch.write` |
| GET /api/v2/batches/{id}/output | — | 结果文件（按权限下载）；`batch.read` |
| POST /api/v2/accounts | channel/tenant/costCenter/enterprise `reason` | account；`account.manage` |
| POST /api/v2/accounts/{id}/recharge | amount+渠道 `reason` | 充值（余额/预占/流水）；`account.recharge` |
| POST /api/v2/accounts/{id}/hold | amount+requestId | 预占；`account.write` |
| POST /api/v2/accounts/{id}/debit | amount+chargeId | 扣款；`account.write` |
| POST /api/v2/accounts/{id}/release | amount+requestId `reason` | 冲正/释放；`account.reverse` |
| GET /api/v2/accounts/{id}/ledger | `?cursor=` | 流水（渠道追踪）；`account.read` |
| GET /api/v2/usage | `?tenantId=&requestId=&source=` | 用量查询；`usage.read` |
| GET /api/v2/charges | `?requestId=&status=` | 费用行；`billing.read` |
| GET /api/v2/reconciliations | `?channel=&periodStart=&periodEnd=` | 对账/差异项；`billing.read` |
| GET /api/v2/export | `?kind=usage|charges|ledger&channel=` | 导出（无密钥/正文）；`export` |
| POST /api/v2/packages | SKU/总量/有效期 `reason` | 套餐；`package.manage` |
| GET /api/v2/quota-grants | `?tenantId=` | 额度抵扣（复用 M2 Quota）；`entitlement.read` |

### 4.2 /v1 数据面（保留与扩展）

保留既有 `/v1/models`、`/v1/chat/completions`（流式 SSE/非流式）、`/v1/completions`、`/v1/embeddings`、`/v1/batches`、`/v1/usage`。扩展/接入 M3 路由/计量/计价/账户/批量：密钥鉴权 → 预算预占（`Accountant.Hold`）→ 限流 → 路由（`Router`）→ 保障回收（T10）→ 上游执行（`UpstreamAdapter`）→ 计量（`Usage`）→ 计价（`Pricer`）→ 扣款（`Accountant.Debit`/`Release`），错误/重试/幂等语义按 §3.1/§3.3。Mock 上游可注入流式中断/延迟/用量缺失/失败（`MockUpstreamConfig`）。与旧实现兼容回归（旧 `ResolveRoute`/`proxyOpenAIChat`/`simulateChat` 语义由 M3-R 经网关接线接口演进，集成在保证 M0–M2 回归下替换，旧 `/api/v1` 协议不变）。

### 4.3 权限动作映射（复用 M0/M1/M2 角色与动作 + 新增）

现有 `price.publish`（授权后）、`policy.publish`（dispatcher）与 M0/M1/M2 全部角色/动作不变。M3 新增动作（集成接线时并入 `identity/roles.go` 的 `roleActions`，见 §7）：

| 新动作 | 角色 | 数据范围 / 字段白名单 |
|---|---|---|
| `routing.policy`（读/写） | dispatcher、ops | 策略版本管理；发布留痕 |
| `routing.replay` | dispatcher、ops | 脱敏样本回放，匿名化/隔离数据 |
| `routing.trace` | dispatcher、ops、developer、tenant_admin | 请求追踪；按租户/项目隐藏越权字段 |
| `batch.write` / `batch.read` | developer、tenant_admin、ops | 本租户/本项目；结果按权限下载 |
| `account.manage` | finance、tenant_finance | 本渠道账户；**admin 无隐式财务权** |
| `account.recharge` | finance、tenant_admin | 开放平台充值；额度/上限另校验 |
| `account.write` | finance | 预占/扣款；金额单独授权 |
| `account.reverse` | finance | 冲正/释放；金额单独授权 |
| `account.read` | finance、tenant_finance | 流水/余额；字段白名单 |
| `usage.read` | finance、tenant_finance、ops | 用量；隐藏成本越权字段 |
| `billing.read` | finance、tenant_finance | 费用/对账；金额单独授权 |
| `export` | （沿用 M0/M1/M2，含 usage/charges/ledger） | 导出无密钥与正文 |
| `package.manage` | commerce、finance | 套餐；不影响旧 `TokenPackage` |

成本与财务分授沿用 M2：审计/日志/trace 无密钥与提示词正文；**admin 无隐式财务权**；授权变更留痕**无审批任务**；`discount.submit` 越权拒绝且不产生审批任务（T18）。

---

## 5. 事件与审计

事件信封沿用 M0（`eventId/type/schemaVersion/factoryId/tenantId/aggregateId/revision/occurredAt/traceId/payload`，`schemaVersion=2`）。M3 事件类型（payload 仅最小差异，字段须过 §2.4 守卫，**裸键禁止**）：

| 事件 | aggregate | payload 最小差异 |
|---|---|---|
| `PolicyPublished` | policyVersion | `{version, digest}` |
| `PolicySnapshotSwitched` | policyVersion | `{version, fromVersion}` |
| `PricePublished` | priceBase | `{skuCode, version, effectiveAt}` |
| `PriceCalendarPublished` | priceCalendar | `{version, timezone}` |
| `DiscountAuthorized` | discountAuthorization | `{serviceItemId, contractId, discount}` |
| `DiscountRejected` | — | 拒绝不计事件，仅 403 错误体（无审批任务） |
| `RouteDecided` | routeDecision | `{requestId, policyVersion, chosenGroup}` |
| `RequestRouted` | request | `{requestId, productId, budgetHold}` |
| `UsageRecorded` | usage | `{requestId, inputTokens, hitTokens, outputTokens, source}` |
| `ChargePosted` | charge | `{businessKey, requestId, amount}` |
| `AccountRecharged` | account | `{accountId, channel, amount}` |
| `AccountDebited` | accountLedgerEntry | `{accountId, chargeId, amount}` |
| `AccountAdjusted` | accountLedgerEntry | `{accountId, refEntryId, amount}` |
| `BatchCompleted` | batchTask | `{batchTaskId, doneRows}` |
| `BatchPartialFailed` | batchTask | `{batchTaskId, doneRows, failedRows}` |
| `BatchCancelled` | batchTask | `{batchTaskId, remainingRows}` |

只读模拟/回放（`routing/replay`、价格模拟、策略回放查询）**不发业务事件**。写审计同提交（`actorId/action/targetId/reason/before/after/traceId`），幂等重放按当前权限与字段过滤；导出/日志/trace 无密钥与提示词正文；请求追踪按权限（§4.3 `routing.trace`）。

---

## 6. QA 入口与验收

### 6.1 运行入口

合并后从 backend 执行：

```
go test -race -tags=m3 ./acceptance/m3/...
go test -race -tags=m3 ./acceptance/m3/... -run 'TestT09|TestT10|TestT11|TestT12|TestT13|TestT18|TestT19|TestR4|TestR5'
```

回归必跑（任何一批失败即阻断）：

```
go test ./... && go test -race ./...
go test -race -tags=m0 ./acceptance/m0/...
go test -race -tags=m1 ./acceptance/m1/...
go test -race -tags=m2 ./acceptance/m2/...
cd ../web && npm run build
```

### 6.2 用例必验项

| 用例 | M3 必验项 |
|---|---|
| TestT09 | 指定模型失效**不换模型**（即使智能商品有合格候选）；智能请求可切换并**记录筛选依据与排除原因** |
| TestT10 | 借用任务在验证时限内收回；无法及时回收的任务**事前禁止借用**；专属资源禁借出；保障请求先回收借用再切换候选 |
| TestT11 | 流式部分输出后中断，重放/重试**不重复输出、不重复扣费**；未知用量挂账可核对；成本追到每次尝试；失败尝试成本保留 |
| TestT12 | 批量执行中重启、重试失败行（成功行复用不重复生产）、取消余行（仅未执行）、已完成行费用保留、结果下载按权限（跨租户/未授权拒绝） |
| TestT13 | 20,000 输入/12,000 命中/5,000 输出，基价 2/0.5/8 → 基准 0.062；谷时 0.5、销售八折 → **0.0248**；跨午夜拆段；跨段保持受理价；固定价不叠折；舍入尾差单列 |
| TestT18 | 定时价格按生效时间执行且留痕；越权折扣 `discount.submit` 拒绝；**无审批任务**；冲突/空档阻止发布 |
| TestT19 | 三渠道账户独立可追踪；内部收入合并抵消数据可核对；充值/预占/扣款/冲正/流水全链路 |
| TestR4 | 受理校验/预占、评分归一 0–1、缺测剔除、静态回退、稳定分流、最短驻留/熔断/半开、重试幂等与安全切换（未交付才切） |
| TestR5 | 价格优先级、折扣顺序、阶梯累进/跨档拆行/套餐先抵扣、定点十进制舍入、负向冲正不改原价、计量来源三种口径 |
| 横切/性能 | 幂等/race/权限/隔离/敏感守卫/旧回归；写性能口径见 §6.3 |

夹具固定时钟、Mock 上游（可注入中断/慢/错/用量缺失）、金标账单、脱敏样本、`t.TempDir()`/`/tmp` 隔离；`DATA_FILE`/`OBJECT_DIR` 指向副本；源 `data/` 只读不写。冻结提交不含 m3 验收实现。

### 6.3 写性能验收（05 §5，禁止仅凭磁盘压缩结果认定达标）

**预检结论（已确认）**：持续推理热路径写 p95 实测 222ms，超出 05 §5 网关附加延迟 P95 ≤ 50ms 预算；根因是**全量后像序列化 + 3×fsync**。M3-E 必须**前置增量日志/delta 提交（+组提交/减少 fsync）**，磁盘压缩不足以单独认定达标。复测口径（非 `-race`）：

- **口径**：固定负载（N=1_000 次持续推理 + M=1 个批量任务固定行数）与固定状态规模（初始状态集合大小与提交次数）下，测 delta 提交路径的**吞吐、写放大（日志字节/提交增量）与尾延迟 p50/p95/p99**，必须落入 p95 ≤ 50ms（推理热路径）/ p95 ≤ 500ms（非推理控制面）。
- **测量入口**：`backend/acceptance/m3/...` 加 `//go:build m3` 的 `TestM3WritePathBaseline`（数值非 `-race`），记录 commit 数、日志总大小与每提交均值、p50/p95/p99、恢复时长，证据附 commit/环境/负载规模与状态规模。
- **达标判定**：以「最近有效快照/检查点 + 依次应用 delta 重放」为主线，写放大与尾延迟显著低于全量后像基线，且恢复仍满足「可证明完整已提交前缀、损坏/缺口/乱序拒启」。

### 6.4 M2 跨阶段收口纳入 M3 联验（评审补充 #1）

- **D1 同台账窗口 Move 净额结算**（planning 归属，M3-P/M3-R 修复或集成收口）：同一 `CapacityLedger` 窗口内 Move 只做净额结算，不重复加回源/目标余量、不留历史占用残留；验收断言 Move 前或锁定量与 Move 后合计守恒。修复归属写入验收记录，**不跨 Track 静默改**。
- **D2 commerce Release 后 CapacityLocked/事件 revision 连续性**（B/P 事件归属收口）：`commerce` Release 后 `CapacityLocked` 事件与 `ReservationReleased`/`ContractActivated` 的 revision 在同一流内连续、无 revision gap（沿用 `store` outflow revision 校验，`sameStream` 单调 +1）。验收断言 Release 后无缺口、无重复事件 ID。
- 上述两项作为 m3 验收的「M2 收口回归」，合并后由集成复跑 m2 验收确认。

### 6.5 浏览器/端到端证据补入 M3 联验（评审补充 #2）

- 隔离环境浏览器合同开通全链路（依赖 D2 读端点与 ROLE_ACTIONS 修复已合入）：经营 → 报价 → 签约 → 开通 → 权益可见 的页面轨迹与证据留档。
- **撤销即时生效**：合同终止后权益不可受理、调用拒绝（权益到期/撤销立即生效，406/403 拒绝新增调用）。
- **并发变更失败旧保障仍在**：合同/预留并发变更冲突时，旧锁定/权限不丢（失败无部分占用），断言失败后旧 `Reservation`/`Entitlement` 原样保留。

---

## 7. 集成接线说明（本冻结提交只定义，后续合入）

1. **构造顺序**（`cmd/server/main.go`，参照 M0/M1/M2）：`store.Open(WithSeed)` → `identity.New(...)` → `Bootstrap` → `compute`/`metering`/`gateway`/`worker` 组装 → 新增 M3 模块组装并挂载；`routing`/`batch`/`pricing`/`accounts` 各服务插入 `RoutesWith` 列表。
2. **模块构造签名**（各 Track 提供，集成装配）：`routing.New(db platform.M3Store, auth platform.Authorizer, upstream platform.UpstreamAdapter, ...) *routing.Service`；`batch.New(db platform.M3Store, auth platform.Authorizer, exec platform.BatchExecutor, ...) *batch.Service`；`pricing.New(db platform.M3Store, ...) *pricing.Service`（`Pricer` 纯函数）；`accounts.New(db platform.M3Store, auth platform.Authorizer, ...) *accounts.Service`。每个 `*Service` 实现 `Register(*http.ServeMux)`（即 `platform.RegisterRoutes`）；`routing.Service` 另满足 `var _ platform.Router = (*routing.Service)(nil)`，`accounts.Service` 满足 `var _ platform.Accountant`，`pricing.Service` 满足 `var _ platform.Pricer`。
3. **网关统一链路**：`gateway` 旧 `/v1` 与 V2 由集成串联 M3 阶段（鉴权 → `Accountant.Hold` → 限流 → `Router.Route` → 保障回收 → `UpstreamAdapter.Invoke` → `Usage`/`Charge` → `Accountant.Debit/Release`），`routing`/`pricing`/`accounts` 只提供构造/Register/网关接线接口，**集成负责 main.go/server.go 接线**；旧 `gateway.ResolveRoute`/`proxyOpenAIChat`/`simulateChat` 由集成在保证 M0–M2 回归下演进，不改网关向外的协议。
4. **依赖注入**：`platform.M3Store` 由 `*store.Store` 满足（`ReadM3`/`CommitM3` 已加入）；`platform.Router`/`Pricer`/`Accountant`/`BatchExecutor`/`UpstreamAdapter` 由 M3 Track 各自 `Service` 满足；`platform.Authorizer` 由 `identity.Service` 满足（`Authorize(ctx, subject, action, scope, fields)`）；subject 解析沿用 `identity.Service.SubjectFromRequest` 或 bearer JWT（M0 策略语义不变）。
5. **identity 新动作**：集成在 `identity/roles.go` 的 `roleActions` 补 §4.3 动作（含 legacy 读动作如需要），并复用 `service.Authorize` 写事务内复核；M3 handler 用 `platform.M3Store.CommitM3` + `tx.Identity()` 做写时重审、`FilterReplayResult` 收口幂等重放。**本冻结提交不改 `identity/**`**。
6. **worker/批量**：批量任务沿用 `worker.Engine` 或 `batch.Service` 自备执行器推进（`CommitM3` + `broker.Publish` 模式）；行检查点/取消/重试由 `batch.Service` 内部实现（§3.3）。
7. **控制面快照**：商品/授权/路由/价格引用/摘要原子切换由集成在 `routing`/`pricing` 的 commit 内收口；SSE 仅前端通知，不承担权益发布。
8. **写路径（评审补充 #3，已确认前置）**：M3 推理/批量计量热路径必须经 `platform.M3Commiter.Commit`（或 store 的 delta 提交路径），不得直接全量 `CommitM3`。store 在**单写者**下允许采用更少 fsync 并做**组提交**：
   - **提交点**：journal 记录 `Sync` 落盘后即视为已提交；head/检查点标记可延迟或批量同步，恢复以 journal 完整记录为准（先按已确认提交的 journal 记录重建 head/检查点）。每个命令的响应**必须在其记录 durable 之后才返回**——写失败不得报成功、崩溃后所有已响应提交可恢复。
   - **组提交**：把多个命令合并为一次 journal/head 的 fsync（减少 3×fsync），但单命令响应仍须 await 其 durable 落盘后再返回；组内任一记录写入失败不得把组内其它命令报成功。
   - **Delta/Base**：`platform.Commit` 新增可选 `base`/`delta` 字段（见 `platform/m0.go`）。`delta` 非空表示相对 `base`（最近快照/检查点 sequence）的增量载荷（store 定义内部格式，含业务状态增量、receipt/outbox/inbox 增量与必要索引信息；`state` 可为 null，`receipts`/`outbox`/`inbox` 保持 `[]` 非 null）；`delta` 空/`base=0` 为旧式全量后像，旧日志/快照完全兼容。恢复＝最近有效快照/检查点 + 依次应用 delta 重放，仍要求可证明完整已提交前缀（损坏/缺口/乱序拒启）；`Snapshot` 仍全量；M2-E 压缩/截断与检查点基线的交互由 M3-E 在 store 内收口（截断保留「最后检查点 + 之后 delta」，不回退 M2-E 已合入的压缩/截断语义）。
   - **T20 注入点**：`BeforeAppend/BeforeSync/AfterSync/BeforeRename` 四阶段语义保留（或新增等价注入点），delta/组提交路径下仍可注入故障验证崩溃后已响应提交可恢复、写失败不报成功、无重复入账/无静默丢失。
   - **旧日志/回退**：旧日志、旧检查点回退**不得丢已确认提交、幂等回执或 outbox**；旧全量后像日志与 delta 日志可同存、按 sequence 单调重放；`base`/`delta` 字段零值编码与旧 `Commit` JSON 逐字节一致（`omitempty`），不破坏 M0/M2 契约 JSON 测试与既有全量日志解析。
9. **不改 `data/`、不推送远端、不删 worktree**；旧 `state.json`/`api/v1`/`/v1` 协议与 M0–M2 回归、m0/m1/m2 验收、M2-E 压缩与旧库只读边界不变；CORS/错误传播/缓存/限流/构建标签（`m3`）沿用既有约定。

---

### 风险 / 待定项（非冻结，供 M3 排期）

- **写路径性能**（预检已确认 p95 超预算）：已前置 delta/组提交决策（§6.3/§7.8），`platform.Commit` 已收口 `base`/`delta` 可选字段；store 的 delta/组提交实现由 M3-E 在 `platform.M3Commiter` 语义下回补，本冻结提交只交付平台可选字段与契约，不改 M3 业务调用点。
- 语义路由仅留接口（`Router` 候选推荐），分类模型与真实底座接入不在 M3。
- 月结账单/保底补差/L2/L3 分摊/利润（T14–T16/T19 全域）在 M4，M3 仅完成账户/扣款/渠道追踪与可核对数据。
- 财务字段白名单（成本/金额/毛利）在 trace/export/账单读接口的字段级语义由 M3-F 与集成在 §4.3 表上进一步收口。
---

## 8. 集成裁定（M3 Phase 2 收口）

1. **计价 `PricingInput` 增量字段**：为把 `pricing.resolve()` 接入真实 `/v1`/`/api/v2` 计价路径（D2），`platform.PricingInput` 追加可选字段 `endAt`（跨午夜拆段窗口右端 `[acceptedAt, endAt)`；空=单窗）与 `accountId`（套餐抵扣账户）。零值保持既有行为，`/v1` 网关按受理/结束时间与租户账户填充，M3-F `resolve` 据此设置 `Config.EndAt`、`Config.PackageRemaining`（复用 `UsagePackage`，`accountId` 非空时按账户匹配）。
2. **套餐先抵扣语义**：`pricing.Evaluate.buildSegments` 先以套餐剩余 Token 抵扣输入 Token（先 miss 后 hit）再计费与套梯度；套餐覆盖部分不再计费，`UsagePackage.UsedTokens` 在实际计费提交内递增（耗尽置 `exhausted`）。R5 金标（无套餐）与既有 pricing 测试不变。
3. **阶段合并提交（D1）**：`/v1` M3 统一链路默认走两段合并提交——受理段（`gateway:accept`: Request+RouteDecision+Accountant.Hold）与结算段（`gateway:settle`: ChargePosted+Attempt/Usage+Debit+Release+套餐抵扣），各为一个 keyed `M3Command`（key=requestId，digest 覆盖受理输入/请求号），经 `platform.M3Commiter`；幂等/回放、outbox/事件与审计语义不变。为此 Track 服务新增小型事务内 apply 导出方法（`routing.PlanRoute/ApplyRoute/ApplyAttempt/Commiter`、`metering.ApplyCharge`、`accounts.ApplyHold/ApplyDebit/ApplyRelease`），既有公共方法签名与行为不变。
4. **组提交**：`store.CommitM3Group(ctx, cmds)` 在单写者下一次 journal append（delta 记录，1 次 fsync）应用多条 `M3Command`，逐条保留 keyed 回执/幂等（哈希索引查找、冲突报错、逐条 `guard`）、事件/outbox 同提交；`m3integ.Commiter` 在合并窗口内把并发调用者合并为一次组提交（调用方均等待 durable 后再返回，组内失败不报成功）。M4 契约（`M4State`/`M4Store`/`M4Commiter`）保持冻结未改。
