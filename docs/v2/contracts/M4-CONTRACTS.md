# M4 共享契约 · schemaVersion 2

以 01 §3 P09/P10/P11、02 核算/消费/交易/状态/一致性、03 页面（计量与结算/成本与利润/企业控制台）、04 R5/R6、05 §2–5、06 §2 M4 与 T14/T15/T16/T19、以及 `M3-CONTRACTS.md`／`M2-CONTRACTS.md`／`M1-CONTRACTS.md`／`M0-CONTRACTS.md` 为准。本册冻结 M4（核算批次）并行实现的**共享契约与最小可编译骨架**。冻结提交只交付类型、接口、常量、挂载点与必要共享文件，**不实现 M4 业务逻辑**，不推送远端，不删除 worktree，不读写仓库 `data/`。

单机 Go 模块化单体、Mock 底座/模拟费用导入、无外部数据库/中间件；不接审批流与语义路由。M0–M3 全部测试与 m0/m1/m2/m3 验收、M3-W delta 写路径/旧库只读/幂等/Key 明文规则不得回退。M4 可独立演示的结果＝保底月结、底座对账、L2/L3 分摊与经营分析；进入下一批前验证＝收支守恒、利润下钻及末期调整。

---

## 1. 所有权与合并

路径相对仓库根，Go 包简写相对 `backend/internal`。白名单外默认冻结。各 Track 只改自己目录，**不得修改** `domain/m4.go`、`platform/m4.go`、`store/**`、`api/server.go`、`cmd/server/main.go`、`identity/**`、本目录及其他 Track 文件。需要接线时，各 Track 提供**模块构造/Register 签名与网关接线接口**，由集成统一收口；需要调整共享契约时交集成处理。

| 责任人 | 独占写入 | 交接 |
|---|---|---|
| M4-B 账单/保底/对账结算 | `billing/`（新包：账单周期、保底组补差/保障费/调整/抵扣核销/账单关账/末期调整、底座对账、计费差异、支付/开票状态分离、月结、内部收入抵消合并账单） | 提供 `billing.New(db platform.M4Store, auth platform.Authorizer, m1 platform.M1Store, m2 platform.M2Store, m3 platform.M3Store, ...) *billing.Service` 与 `(*Service).Register(*http.ServeMux)`；挂 `/api/v2/bills/**`、`/api/v2/reconciliations/**`、`/api/v2/payments/**`、`/api/v2/invoices/**`（或按 §4 冻结面） |
| M4-C 成本与利润分析 | `costing/`（新包：费用导入/去重、费用拆分归集（批次/资源组/重叠时间→有效生产/保障预留/闲置/故障/失败损耗/测试/建设/异常池）、分摊规则版本、请求权重分摊、L2/L3 成本层、零产量单位成本空、闲置保留、P/D 跨机型不重复、失败重试、销售归属快照、缓存偏差分析、成本期间关账与调整）、`analytics/`（新包：经营视图/多维利润下钻、收入/成本/分摊守恒、L1–L3 累计不跨层相加、内部收入抵消、尺寸/维度分析） | 提供 `costing.New(db platform.M4Store, auth platform.Authorizer, m1 platform.M1Store, m3 platform.M3Store, ...) *costing.Service` 与 `analytics.New(db platform.M4Store, auth platform.Authorizer, ...) *analytics.Service`，各自 `Register(*http.ServeMux)`；挂 `/api/v2/costs/**`、`/api/v2/profits/**`、`/api/v2/cost-periods/**` 等 |
| M4-UI 前端 | `web/src/m4/**` 并**独占** `web/src/nav.ts`、`web/src/App.tsx`、`web/src/api.ts`（接管 M3-UI 所有权）；账单与保底月结、对账/调整/付款/开票、成本导入/分摊/费用池/成本期间、利润 L2/L3/分布/下钻/缓存偏差/闲置/末期调整、企业月结账单视图；**不动 `backend/**`** | 按 §4 冻结面封装 JSON、Bearer、分页、Idempotency-Key、If-Match；403 清缓存重读成员与授权、409 刷新后人工重试；不自行扩大数据范围 |
| QA | `backend/acceptance/m4/**`（`//go:build m4`）、`web/tests/m4/`、`docs/v2/acceptance/m4/` | 独立黑盒、`t.TempDir()`/脱敏夹具/固定时钟/Mock 底座与模拟费用导入/金标账单；依赖尚未合并实现的 Go 用例加 `m4` 构建标签；复跑 §6 与 M0–M3 回归 |
| 集成 | 其余既有代码与公共配置：`cmd/server/main.go`、`api/server.go`、`identity/roles.go`、跨模块接线、共享契约收口、CORS/错误传播/缓存/构建标签、最终验证 | 合并后按 §7 接线 store/identity/worker/共享契约收口；**本冻结提交已交付 `domain/m4.go`、`platform/m4.go`、`store` 的 `M4` 字段与 `ReadM4`/`CommitM4` 访问器** |

### 1.1 冻结的共享文件（本次冻结提交建立，其后默认只读）

- `backend/internal/domain/m4.go`：M4 领域类型、`M4State`、JSON 标签、空集合 `[]` 约定（见 §2）。
- `backend/internal/platform/m4.go`：`M4Store`、`M4Commiter`/`M4Command`、模块构造/挂载点签名。
- `backend/internal/store/store.go`：`State.M4 domain.M4State`（JSON 名 `m4`）与 `ReadM4`；`store/transaction.go`：`CommitM4`。
- `docs/v2/contracts/M4-CONTRACTS.md`：本册。

`api/server.go`、`cmd/server/main.go`、`cmd`、`identity/**` 的既有文件在 M4 冻结阶段**维持只读**（集成接线是后续独立合入，见 §7）。M3-W 的 `store/**` delta 提交/压缩/index 外置/截断**不得回退**：`State.M4` 字段/`M4State` JSON 标签/`ReadM4`/`CommitM4` 签名成为 M3-W 后续叠加的基线。

---

## 2. 领域模型与 State 扩展

### 2.1 类型总表（`domain/m4.go`）

公共字段沿用 05 §2：`id`、`factoryId`、`revision`、`createdAt`、`updatedAt`、`actorId`（由 `domain.Metadata` 提供，时间 UTC RFC3339，首次 `revision=1`，此后每次变更加一）。金额与系数以十进制字符串交换（`amount`、`balance`、`netConsumption`、`floorTopUps`、`guaranteeFees`、`otherAdjustments`、`totalReceivable`、`outstanding`、`weight`、`shareAmount`、`taxRate`、`deviation`、`factorA/B/C` 等），Token/吞吐/次数为非负整数（int64）。除下表注明的并列键外，`id` 全局唯一。时间窗一律**左闭右开**，跨月末/日历边界按规则切分。

| 类型 | 归属 Track | 本类型 JSON 字段（除 Metadata） | 唯一键 / 引用规则 |
|---|---|---|---|
| `SettlementBill` | B | `billPeriodId`、`contractId`、`enterpriseId`、`channel`、`netConsumption`、`floorTopUps`、`guaranteeFees`、`otherAdjustments`、`roundingDebit`、`totalReceivable`、`prepaidApplied`、`balanceApplied`、`receivedApplied`、`outstanding`、`currency`、`status` | `contractId` 引用 M2 `Contract`；`billPeriodId` 引用 `BillPeriod`；月结账单 |
| `BillLine` | B | `billId`、`lineKind`、`itemKey`、`contractId`、`serviceItemId`、`floorGroupId`、`refLineId`、`amount`、`currency`、`periodStart/End`、`status` | `itemKey` 行唯一；`refLineId` 冲正引用原行；`floorGroupId` 复用 M2 `FloorGroup` |
| `BillPeriod` | B | `period`、`channel`、`contractId`、`startAt`、`endAt`、`status` | 出账周期；保底周期独立于出账周期 |
| `BillAdjustment` | B | `billId`、`adjustmentType`、`amount`、`refLineId`、`reason`、`status` | 末期/合同调整；负向冲正引用原行不改历史 |
| `BillPayment` | B | `billId`、`paymentKind`、`amount`、`appliedAmount`、`businessKey`、`channel`、`currency`、`status` | `businessKey` 支付唯一（核销防重、禁止重复扣款）；与开票状态分离 |
| `BillInvoice` | B | `billId`、`invoiceNo`、`amount`、`taxRate`、`taxAmount`、`currency`、`status` | 开票状态独立于支付 |
| `GuaranteeFee` | B | `billId`、`contractId`、`serviceItemId`、`amount`、`countsTowardFloor`、`periodStart/End`、`status` | 独立保障费；是否计入保底由合同显式配置 |
| `Prepayment` | B | `contractId`、`enterpriseId`、`amount`、`consumed`、`balance`、`currency`、`status` | 预付款；核销应收，禁止重复扣款 |
| `BalanceOffset` | B | `billId`、`sourceKind`、`sourceId`、`amount`、`status` | 预付款/已扣余额/已收款核销应收 |
| `CostReconciliation` | B | `channel`、`costPeriodId`、`periodStart/End`、`items[]`、`internalEliminated`、`status` | 底座费用对账/差异项/内部收入抵消；区别于 M3 `Reconciliation` |
| `CostSource` | C | `sourceKind`、`sourceId`、`deliveryId`、`allocationId`、`chargeId`、`amount`、`currency`、`periodStart/End`、`status` | `sourceId` 外部单据号（去重锚点）；引用 M1 Delivery/Allocation/TrialRentCost |
| `CostImportBatch` | C | `sourceId`、`importedAt`、`totalAmount`、`currency`、`status` | `sourceId` 按单去重；重复导入不新增 |
| `CostEntry` | C | `importBatchId`、`sourceId`、`stage`、`bucket`、`amount`、`currency`、`periodStart/End`、`resourceBatchId`、`resourceGroupId`、`overlapStart/End`、`status` | `sourceId` 按单去重；每个资源时间份额只归一个 bucket；`stage` L1/L2/L3 |
| `AllocationRuleVersion` | C | `version`、`costBasis`、`factorA/B/C`、`effectiveAt`、`status` | 版本追加不可变；标准/边际/实际口径 |
| `CostPoolAllocation` | C | `costPeriodId`、`allocationRuleVersion`、`poolId`、`requestId`、`weight`、`shareAmount`、`bucket`、`stage` | 分摊 = 可分费用 × w/Σw；权重和为零挂起 |
| `RequestCostWeight` | C | `requestId`、`period`、`stage`、`missTokens`、`hitTokens`、`outputTokens`、`factorA/B/C`、`weight` | `w = U×a + H×b + O×c`（U=missTokens, H=hitTokens, O=outputTokens） |
| `CostPeriod` | C | `period`、`startAt`、`endAt`、`unitCost`、`status` | 预估→已导入→已分摊→已核对→已关账；零产量单位成本空 |
| `ProfitView` | C | `period`、`costPeriodId`、`kind`、`revenue`、`l1Cost`、`l2Cost`、`l3Cost`、`grossProfit`、`fullCostProfit`、`internalEliminated`、`status` | 经营视图；生产毛利=收入−L2，完全成本=收入−L3 |
| `ProfitLine` | C | `period`、`costPeriodId`、`dimension`、`dimensionValue`、`layer`、`revenue`、`cost`、`grossProfit`、`fullCostProfit` | L1/L2/L3 累计、禁止跨层相加 |
| `DimensionDrill` | C | `dimension`、`dimensionValue`、`period`、`costPeriodId`、`revenue`、`l1Cost`、`l2Cost`、`l3Cost`、`grossProfit`、`fullCostProfit`、`internalEliminated`、`unallocated` | 维度（时间/客户/合同/销售/渠道/商品/模型/机型/资源批次/产线/策略/峰谷）；含非请求项回到工厂总额，未归属/未分配明示 |
| `LateAdjustment` | C/B | `kind`、`targetBillId`、`targetCostPeriodId`、`relatedAdjustmentId`、`amount`、`status` | 迟到用量/退款/成本纠正，写关联调整单不改历史关账 |
| `FinalPeriodAdjustment` | C/B | `costPeriodId`、`billId`、`kind`、`amount`、`refLineId`、`status` | 末期调整引用原行不改历史关账 |
| `CacheDeviation` | C | `period`、`machineModel`、`leasePriceId`、`trafficVolume`、`plannedCost`、`actualCost`、`deviation`、`status` | 同流量/同机型/同租价计划 vs 实际；仅分析指标、禁止重复入账 |
| `DemandSupply` | C | `period`、`dimension`、`supplyCost`、`demand`、`note`、`status` | 成本-利润供需分析占位（冻结最小面，M4-C 按需扩展） |

> **命名裁定**（延续 M3 §2.1 裁定）：M4「账单」落地为 `domain.SettlementBill`（旧 `domain.Bill` 是 S03 公开账单）；M4「底座对账」为 `domain.CostReconciliation`／`CostReconciliationItem`（旧 `domain.Reconciliation`/`ReconciliationItem` 是 M3 三渠道对账）；M4「保底组」**不新建类型**，直接复用 M2 已冻结的 `domain.FloorGroup`（M4 各类型用 `floorGroupId` 引用其 `ID`）。M4 不重定义 M0–M3 的任何既有类型。

### 2.2 State 扩展与持久化边界

- `store.State` 新增一个字段 `M4 domain.M4State`（JSON 名 `m4`）。store 是**全量后像**持久化（见 M0/M1/M2/M3 §2.2），故 **M4 集合自动纳入快照、提交、启动恢复，无需改序列化器**。
- 旧 `State` JSON（无 `m4` 键）解码得到零值 `M4State`（各集合 `nil`），`M4State.MarshalJSON` 保证重新编码后各集合为 `[]` 而非 `null`，与 `IdentityState`/`M1State`/`M2State`/`M3State` 空数组约定一致；不隐式升级、不播种、不改写旧文件——**旧 state.json 只读边界不变**（见 M0-CONTRACTS §迁移与回退）。
- `ReadM4(func(domain.M4State))` 与 `CommitM4(ctx, op, func(*domain.M4State, platform.Tx))` 是 M4 模块的唯二持久化入口。`CommitM4` 复用 `CommitState` 的单写者、幂等回执、事件与审计同提交语义；回调内不重入 store、不发 HTTP。
- `platform.Transactions`/`platform.Tx`/`platform/m0.go`/`platform/m1.go`/`platform/m2.go`/`platform/m3.go` **保持不动**，`*store.Store` 另以 `var _ platform.M4Store = (*Store)(nil)` 声明满足 M4 持久化面。
- **M4 与 M3-W delta/压缩兼容**：`State.M4` 字段 + `ReadM4`/`CommitM4` 在 M3-W delta 提交/压缩/检查点基线上叠加，不得改变 `State.M4` 字段名/类型、`M4State` JSON 标签与 `ReadM4`/`CommitM4` 签名；M4 业务 Track 不直接改 `store/**`。

### 2.3 状态机（字符串常量由 Track 内定义，冻结枚举如下）

- `SettlementBill.status`：`draft → closed → adjusted | finalized`。
- `BillLine.status`：`posted | reversed`（负向冲正引用原行不改原价）。
- `BillPeriod.status`：`open → closing → closed | reopened`。
- `BillAdjustment.status`：`pending | applied`。
- `BillPayment.status`：`posted | applied | reversed`。
- `BillInvoice.status`：`draft | issued | voided`。
- `GuaranteeFee.status`：`active | applied`。
- `Prepayment.status`：`active | exhausted | reversed`。
- `BalanceOffset.status`：`applied | reversed`。
- `CostReconciliation.status`：`running | balanced | unbalanced`。
- `CostSource.status`：`pending | imported | verified`。
- `CostImportBatch.status`：`imported | deduplicated`（重复单据标记不计入）。
- `CostEntry.status`：`provisional | imported | allocated | verified | closed`。
- `AllocationRuleVersion.status`：`draft | active | superseded`。
- `CostPeriod.status`：`estimated → imported → allocated → verified → closed`。
- `ProfitView.status`：`open | closed`。
- `LateAdjustment.status` / `FinalPeriodAdjustment.status`：`pending | applied`。
- `CacheDeviation.status`：`analysis`（仅分析，不入账）。
- `DemandSupply.status`：`projected`。

### 2.4 敏感字段守卫约束（冻结，Track 必须遵守）

Store 在事件 payload 与 keyed 提交回执上执行敏感字段守卫（`store.guard`，见 `store/transaction.go`）：**JSON 字段名归一化（去 `_`/`-` 并小写）后等于** `input`、`output`、`key`、`token`、`prompt`、`content`、`messages`、`secret`、`credential`、`password`、`accesskey`、`rawkey`、`plainkey`、`keyhash`、`apikey`、`auth`、`authorization`、`completion`、`responsebody` 等保留字时，事件/回执将被拒绝。因此 M4 事件 payload 与提交回执**禁止裸键名 `input`/`output`/`key`/`token`/`prompt`/`content`/`messages` 等**：用量一律用 `inputTokens`/`outputTokens`/`hitTokens`/`missTokens`，键一律用 `businessKey`/`itemKey`/`idempotencyKey`。M0 的「Key 明文不落盘、回执仅首显、日志无正文、trace/导出无密钥与提示词正文」规则继续适用。

---

## 3. 规则契约（R5 保底/结算、R6 成本与利润、底座对账）

### 3.1 R5 保底/结算（T14/T19）

1. **补差**：保底组内 `补差 = max(0, 有效保底 − 合资格净消费)`；每行只属一个保底组；`周期应收 = 全部净消费 + 各组补差 + 独立保障费 + 其他合同调整`。
2. **核销**：预付款、已扣余额、已收款核销应收（`prepaidApplied`/`balanceApplied`/`receivedApplied`），**禁止重复扣款**（`BillPayment.businessKey` 唯一）。
3. **保底周期独立于出账周期**：季度保底只在季度末补差；首尾月折算、结转、税率、保障费是否计入保底按合同显式配置。
4. **幂等**：再次关账无新增补差（重关以已存在补差行幂等返回）；账单关账幂等。
5. **末期调整/迟到用量/退款/成本纠正**：写关联调整单（`LateAdjustment`/`FinalPeriodAdjustment`/`BillAdjustment`），**不改历史关账**。
6. **舍入/尾差/冲正**：金额按计费行汇总后在合同结算币种最小单位四舍五入，**尾差单列**（`roundingDebit`）；负向冲正引用原行、不改原价（`BillLine.refLineId`）。
7. **T14 复算**：两商品共用 100,000 保底、净消费 65,000、额外保障费 8,000 → 补差 **35,000**、应收 **108,000**；再次关账无新增补差。

### 3.2 R6 成本与利润（T15/T16）

1. **成本层**：L1 = GPU 租金；L2 = L1 + CPU/网络/存储/推理基础设施（默认生产毛利口径）；L3 = L2 + 授权/研发/运维/销售/管理分摊。各层**累计展示、禁止跨层相加**。
2. **口径**：标准成本（售前，基线产量×预计利用率）、边际成本（调度，新增租赁+增量资源费）、实际成本（底座费用×生产记录结算）。
3. **费用拆分归集**：每条费用按批次/资源组/重叠时间拆分，每个资源时间份额只归一个桶（`bucket`：有效生产 `production`/保障预留 `reserve`/闲置 `idle`/故障 `fault`/失败损耗 `failureLoss`/测试 `test`/建设 `build`）；预留归未实际使用的保障份额，已借用部分计实际使用；未归属进异常池 `abnormal`。
4. **分离线**按 P/D/传输阶段独立归集；**混合线**优先引擎实际消耗、无精细遥测用 QA 校准权重。请求权重 `w = U×a + H×b + O×c`，同池分摊 = 可分费用 × w/Σw，权重和为零挂起检查。
5. **T15**：300 元可分费用、两请求权重 2:1 → 分摊 **200/100**；重复导入同单据不新增；汇总与底座费用一致。
6. **零产量**：单位成本空（`CostPeriod.unitCost` 空），但整笔费用仍归属（闲置保留 `idle`）；P/D 跨机型分摊不重复；失败重试损耗分类保留（`failureLoss`）；销售调岗/产线改名历史归属不变（请求固定 `salesId`/资源快照）。
7. **内部业务**按成本中心归集、合并报表抵消内部交易（`internalEliminated`）；缓存偏差损益用同流量/同机型/同租价计划与实际比较，**仅分析指标、禁止重复入账**（`CacheDeviation`）。
8. **利润**：生产毛利 = 确认收入 − L2；完全成本利润 = 确认收入 − L3；收入为零时利润率空。多维分析含非请求项后回到工厂总额，未归属/未分配明示（`DimensionDrill.unallocated`）。

### 3.3 底座对账

- 租赁账单按交付批次核对（M1 `ListCharges`/`Offers`/`Delivery`/`Allocation` 与费用导入）；差异项、缺费用显示**暂估**（provisional），缺成本显示**未知不填零**（`CostReconciliationItem.diff`）。
- 费用导入按 `sourceId` 去重（`CostImportBatch.deduplicated`）；关账后差额入调整期（`FinalPeriodAdjustment`）。

### 3.4 M3/M4 边界落地

- M3 账户/用量/费用行/扣款/流水/对账数据为 M4 输入（经 `platform.M3Store` 只读）；M4 生成月结账单/保底补差/调整/收付款核销/发票状态、成本分摊/利润与 T19 全域（企业月结账单、三渠道对账/内部抵消）。
- M3 已完成账户/扣款/渠道追踪与可核对数据；M4 完成月结账单与「保底账单」全域验收（T14–T16/T19 全域）。

---

## 4. HTTP 冻结面

沿用 M0 协议：Bearer 登录令牌、`application/json`、`Idempotency-Key`/`If-Match`、审计与事件同提交、幂等重放当前权限 + 字段过滤、Key 明文不落盘；错误体 `{code,message,traceId,retryable,details}`，状态码 401/403/404/409/422/429/503。列表 `?cursor=&limit=` 默认 `limit=50`，按 `createdAt,id` 升序；写请求必带 `reason` 与 `Idempotency-Key`。

### 4.1 /api/v2 管理面（M4-B / M4-C）

| 方法与完整路径 | 输入要点 | 响应与权限 |
|---|---|---|
| POST /api/v2/bills/close | `billPeriodId` + 分组/规则版本 `reason` | 202 `{taskId, status}`；账单关账幂等/重关无新增补差；`bill.close` |
| GET /api/v2/bills | `?period=&contractId=&status=` | 账单列表；`bill.read` |
| GET /api/v2/bills/{id} | — | 明细/保底进度/补差/保障费/调整/核销/应付；`bill.read` |
| POST /api/v2/bills/{id}/adjustments | `adjustmentType`+`amount`+`refLineId?` `reason` | 调整单；`bill.adjust` |
| POST /api/v2/bills/{id}/payments | `paymentKind`+`amount`+`businessKey` `reason` | 登记支付/核销；`bill.pay` |
| POST /api/v2/bills/{id}/invoices | `amount`+`taxRate?` `reason` | 开票状态分开；`bill.invoice` |
| POST /api/v2/bills/{id}/late-adjustments | `kind`+`amount`+`refLineId?` `reason` | 迟到用量/退款/成本纠正；`bill.adjust` |
| GET /api/v2/cost-reconciliations | `?channel=&periodStart=&periodEnd=` | 底座/渠道对账、差异项、内部抵消；`reconciliation.read` |
| POST /api/v2/cost-reconciliations | `channel`+窗口 `reason` | 发起对账；`reconciliation.write` |
| POST /api/v2/costs/import | 费用单据/底座批次 + `sourceId` | sourceId 去重、暂估/未知标签；`cost.import` |
| POST /api/v2/costs/allocate | `costPeriodId`+分组/规则版本 `reason` | 分摊摘要/差异/守恒核对；`cost.allocate` |
| GET /api/v2/costs | `?period=&bucket=&group=&stage=` | 费用/分摊/池；`cost.read` |
| POST /api/v2/cost-periods/{id}/close | `reason` | 成本期间关账（关账后差额入调整期）；`period.close` |
| GET /api/v2/profits | `?period=&dimension=&dim=...&cursor=&limit=` | L2/L3/毛利/完全成本，分页；`profit.read` |
| GET /api/v2/profits/drill | `?dimension=&period=` | 下钻请求/非请求分录/分摊来源/成本层级/缓存偏差/闲置/末期调整；`profit.read` |
| GET /api/v2/operations/{id} | — | 任务状态查询（M4 补 `/api/v2/operations/{id}`，纳入本范围）；`*.read` |

> 命名：任务状态统一 `GET /api/v2/operations/{id}`；成本期间可用 `/api/v2/cost-periods`（列表）与 `/api/v2/cost-periods/{id}/close`。零产量/未归属/未分摊/缺成本标签写入响应 `details`。
>
> **集成裁定（M4 联验）**：M3 已冻结 `GET /api/v2/reconciliations`（三渠道 usage/charge/ledger 对账，`billing.read`，见 M3-CONTRACTS §4）。M4-B 底座对账（`CostReconciliation`）为不同资源，改用 `/api/v2/cost-reconciliations`（GET 列表 + POST 发起）以保留双方接口且不回退 M3 协议；动作仍为 `reconciliation.read`/`reconciliation.write`。

### 4.2 权限动作映射（复用 M0–M3 角色/动作 + 新增）

现有全部角色/动作不变。M4 新增动作（集成接线时并入 `identity/roles.go` 的 `roleActions`，见 §7）：

| 新动作 | 角色 | 数据范围 / 字段白名单 |
|---|---|---|
| `bill.close` / `bill.read` / `bill.reverse` | finance、tenant_finance | 本渠道账单；金额单独授权 |
| `bill.adjust` | finance | 调整单；金额单独授权 |
| `bill.pay` | finance | 付款登记/核销；金额单独授权 |
| `bill.invoice` | finance、tenant_finance | 开票状态；金额单独授权 |
| `reconciliation.read` / `reconciliation.write` | finance、tenant_finance | 对账/差异项/内部抵消；金额单独授权 |
| `cost.import` / `cost.allocate` / `cost.read` | finance、ops | 费用导入/分摊/读取；成本字段白名单 |
| `profit.read` / `profit.export` / `analytics.read` | finance、tenant_finance、owner、ops | 利润与经营分析；字段白名单分授 |
| `period.close` | finance | 成本期间关账/末期调整 |

财务字段（成本/金额/毛利）在 trace/export/账单/利润读接口的字段级语义由 M4-C 与集成在 §4.3 表上进一步收口；**admin 无隐式财务权**；授权变更留痕**无审批任务**；审计/日志/trace 无密钥与提示词正文。

---

## 5. 事件与审计

事件信封沿用 M0（`eventId/type/schemaVersion/factoryId/tenantId/aggregateId/revision/occurredAt/traceId/payload`，`schemaVersion=2`）。M4 事件类型（payload 仅最小差异，字段须过 §2.4 守卫，**裸键禁止**）：

| 事件 | aggregate | payload 最小差异 |
|---|---|---|
| `BillClosed` | settlementBill | `{billId, billPeriodId, totalReceivable}` |
| `BillAdjusted` | billAdjustment | `{billId, adjustmentType, amount}` |
| `BillPaymentApplied` | billPayment | `{billId, businessKey, amount}` |
| `InvoiceUpdated` | billInvoice | `{billId, invoiceNo, amount}` |
| `ReconciliationCompleted` | costReconciliation | `{channel, periodStart, periodEnd, internalEliminated}` |
| `CostImported` | costImportBatch | `{sourceId, totalAmount}` |
| `CostAllocated` | costPoolAllocation | `{costPeriodId, poolId, shareAmount}` |
| `CostPeriodClosed` | costPeriod | `{period, status}` |
| `ProfitAdjustmentPosted` | finalPeriodAdjustment | `{billId, amount}` |
| `InternalRevenueEliminated` | settlementBill | `{billId, internalEliminated}` |

只读模拟/分析查询（利润下钻、缓存偏差分析、成本层级查看）**不发业务事件**。写审计同提交（`actorId/action/targetId/reason/before/after/traceId`），幂等重放按当前权限与字段过滤；导出/日志/trace 无密钥正文；财务字段分授。

---

## 6. QA 入口与验收

### 6.1 运行入口

合并后从 backend 执行：

```
go test -race -tags=m4 ./acceptance/m4/...
go test -race -tags=m4 ./acceptance/m4/... -run 'TestT14|TestT15|TestT16|TestT19Full|TestR5Floor|TestR6Cost|TestConservation'
```

回归必跑（任何一批失败即阻断）：

```
go test ./... && go test -race ./...
go test -race -tags=m0 ./acceptance/m0/...
go test -race -tags=m1 ./acceptance/m1/...
go test -race -tags=m2 ./acceptance/m2/...
go test -race -tags=m3 ./acceptance/m3/...
cd ../web && npm run build
```

### 6.2 用例必验项

| 用例 | M4 必验项 |
|---|---|
| TestT14 | 两商品共用 100,000 保底、净消费 65,000、额外保障费 8,000 → 补差 **35,000**、应收 **108,000**；再次关账无新增补差 |
| TestT15 | 300 元可分费用、权重 2:1 → 分摊 **200/100**；重复导入同单据无新增；汇总与底座费用一致 |
| TestT16 | 零产量闲置保留、P/D 跨机型分摊不重复、失败重试损耗保留、销售调岗历史归属可查 |
| TestT19Full | 三渠道月结账单、内部收入合并抵消、全链路追踪（企业月结/三渠道对账/内部收入抵消） |
| TestR5Floor | 保底组内补差公式、每行一个保底组、周期应收、保底周期独立于出账、预付款/余额/收款核销应收禁止重复扣款、尾差单列、负向冲正引用原行、末期调整不改历史 |
| TestR6Cost | L1–L3 累计不跨层相加、桶归属唯一、权重分摊与守恒、下钻回到工厂总额、缓存偏差不重复入账、P/D 分离线/混合线、零产量 |
| TestConservation | 收支守恒、利润下钻及末期调整、收入/成本/分摊守恒 |
| 横切/性能 | 幂等/race/权限/隔离/敏感守卫/旧回归；写性能口径见 §6.3 |

夹具固定时钟、Mock 底座与模拟费用导入、可重复 QA 样本、金标账单、脱敏样本、`t.TempDir()`/`/tmp` 隔离；`DATA_FILE`/`OBJECT_DIR` 指向副本；源 `data/` 只读不写。冻结提交不含 m4 验收实现；浏览器企业月结/财务关账证据与写路径/性能回归口径在 M4 联验补入。

### 6.3 写性能口径（沿用 M3-W，禁止仅凭磁盘压缩结果认定达标）

M4 月结/分摊/关账默认走 `M4Commiter.Commit`（或 `store.CommitM4`），纳入 M3-W delta/组提交路径：以「最近有效快照/检查点 + 依次应用 delta 重放」为主线，写放大与尾延迟须不劣于全量后像基线，恢复仍满足「可证明完整已提交前缀、损坏/缺口/乱序拒启」；`State.M4` + `ReadM4`/`CommitM4` 不改变 M3-W 的 delta/压缩/index 语义。

---

## 7. 集成接线说明（本冻结提交只定义，后续合入）

1. **构造顺序**（`cmd/server/main.go`，参照 M0/M1/M2/M3）：`store.Open(WithSeed)` → `identity.New(...)` → `Bootstrap` → `compute`/`metering`/`gateway`/`worker`/`m3integ` 组装 → 新增 M4 模块组装并挂载；`billing`/`costing`/`analytics` 各服务插入 `RoutesWith` 列表。
2. **模块构造签名**（各 Track 提供，集成装配）：
   - `billing.New(db platform.M4Store, auth platform.Authorizer, m1 platform.M1Store, m2 platform.M2Store, m3 platform.M3Store, ...) *billing.Service`
   - `costing.New(db platform.M4Store, auth platform.Authorizer, m1 platform.M1Store, m3 platform.M3Store, ...) *costing.Service`
   - `analytics.New(db platform.M4Store, auth platform.Authorizer, ...) *analytics.Service`
   每个 `*Service` 实现 `Register(*http.ServeMux)`（即 `platform.RegisterRoutes`）；M4 写路径经 `platform.M4Commiter` 收口（等价 `store.CommitM4`）。
3. **跨模块读**：M4 只读 M3 `Usage`/`Charge`/`AccountLedgerEntry`/`Account`（`platform.M3Store`）、M2 `Contract`/`ServiceItem`/`FloorGroup`（`platform.M2Store`）、M1 `TrialRentCost`/`Delivery`/`Allocation`/`Offer`（`platform.M1Store`）；M4 不拥有跨模块写。
4. **依赖注入**：`platform.M4Store` 由 `*store.Store` 满足（`ReadM4`/`CommitM4` 已加入）；`platform.Authorizer` 由 `identity.Service` 满足（`Authorize(ctx, subject, action, scope, fields)`）；subject 解析沿用 `identity.Service.SubjectFromRequest` 或 bearer JWT（M0 策略语义不变）。
5. **identity 新动作**：集成在 `identity/roles.go` 的 `roleActions` 补 §4.2 动作（含 legacy 读动作如需要），并复用 `service.Authorize` 写事务内复核；M4 handler 用 `platform.M4Store.CommitM4` + `tx.Identity()` 做写时重审、`FilterReplayResult` 收口幂等重放。**本冻结提交不改 `identity/**`**。
6. **worker/任务**：月结/分摊/对账为周期任务，沿用 `worker.Engine` 推进（`M4Commiter` + `broker.Publish` 模式）；`GET /api/v2/operations/{id}` 查询任务状态。
7. **不改 `data/`、不推送远端、不删 worktree**；旧 `state.json`/`api/v1`/`/v1` 协议与 M0–M3 回归、m0/m1/m2/m3 验收、M3-W delta 写路径/旧库只读/幂等/Key 明文规则不变；CORS/错误传播/缓存/限流/构建标签（`m4`）沿用既有约定。

---

### 风险 / 待定项（非冻结，供 M4 排期）

- `DemandSupply` 与利润分析的财务字段白名单（成本/金额/毛利）语义由 M4-C 与集成在 §4.2/§5 上进一步收口。
- 月结账单的合并/抵消精确口径（内部收入抵消合并账单的展示与入账粒度）由 M4-B 在保底账单联验时细化；本冻结只定义 `internalEliminated` 汇总字段。