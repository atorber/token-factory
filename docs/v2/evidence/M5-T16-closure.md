# M5-T16 收口证据（D1/D2/守恒/历史归属）

分支：`atorber/tf-v2-m5-t16`（base `main` `9f505ef`，不推送、不合并 main、不删 worktree、未碰 `data/`）。时间：2026-12-28。

## 1. 改动文件

- 契约补充：`docs/v2/contracts/M5-T16-AMENDMENTS.md`
- 领域（仅新增 omitempty 可选字段；不改既有字段/JSON 标签）：`backend/internal/domain/m3.go`（Request 受理快照）、`backend/internal/domain/m4.go`（CostEntry/CostPoolAllocation/RequestCostWeight 可选阶段与归属字段）
- 路由：`backend/internal/routing/snapshot.go`（新增，受理快照解析 + Attempt 实例解析）、`service.go`（`WithAttributionReader` + 自动探测）、`route.go`（`ApplyRoute` 写入 Request 快照）、`upstream.go`（`ApplyAttempt` 补 `InstanceID`）、`t16_snapshot_test.go`
- M3 接线最小改动：`backend/internal/m3integ/m3integ.go` 单行 `routing.WithAttributionReader(d.Store)`；新增 `t16_snapshot_test.go`
- 成本：`backend/internal/costing/service.go`（stage role 常量）、`t16.go`（新增：导入快照/M1 映射、请求快照读取、分池）、`handlers.go`（import 可选字段+快照捕获、allocate 多池分离/引擎实际消耗/QACalibrated 权重/守恒）、`t16_test.go`、`t16_integration_test.go`
- 分析：`backend/internal/analytics/handlers.go`（下钻按 Request 快照归属 sales/line/machine/topology/customer/channel/stageRole 等，旧数据 unallocated）、`t16_history_test.go`
- `backend/internal/gateway/m3*.go`：**0 改动**（验收路径均经 routing 的 ApplyRoute/ApplyAttempt；无网关流程重写，与并行延迟优化 worker 无冲突）。

## 2. 新增字段/填入口径（详见 M5-T16-AMENDMENTS.md）

- Request（M3）：`salesId`、`customerId`、`contractId`（既有字段现填值）、`channel`、`lineId`、`lineName`、`groupId`、`resourceGroupId`、`resourceGroupRole`、`resourceBatchId`、`machineModel`、`topology`、`policyVersion`。
- CostEntry（M4）：`stageRole`、`lineId`、`lineName`、`machineModel`、`topology`、`salesId`、`customerId`、`channel`、`contractId`、`policyVersion`（仅新导入按显式值或导入时刻 M1 快照固化）。
- CostPoolAllocation（M4）：`stageRole`、`salesId`、`customerId`、`channel`、`lineId`、`lineName`、`machineModel`、`topology`、`contractId`、`policyVersion`、`acceptedAt`（分摊时从 M3 Request 快照复制；缺失保持空）。
- RequestCostWeight（M4）：`actualConsumed`、`weightSource`。

填入口径：
- **/v1、/v1/completions、/v1/embeddings、/api/v2/batches 行执行**：统一在 `routing.Service.ApplyRoute` 受理提交时调用 `snapshotFor` 固化（读取当时 M2 Contract/ServiceItem、M3 Account、M1 Line/ResourceGroup/Recipe/Delivery/Allocation）；`m3integ.New` 注入原始只读 store（`WithAttributionReader`），直接构造 `routing.New(*store.Store)` 时自动类型断言，二者均可获得快照。
- **Attempt**：`ApplyAttempt` 在网关/批量链路记录 line/group 的基础上补 `InstanceID`（M1 实例解析）；失败重试尝试保留 `cost`。批量行 `ChainRowRunner` 与 embeddings 均验证。
- **费用导入**：新导入若显式给出 `stageRole/lineId/machineModel/topology` 则优先采用；否则按当时的 `resourceGroupId`/`lineId` 从 M1 `ResourceGroup`/`Line`/`RecipeVersion`/`Allocation` 捕获并固化（`kv`→`transport`、`full`→`mixed`）。
- **分摊**：生产费用按 `(Stage, stageRole, lineId, machineModel, topology)` 分池；每池独立按权重分摊；池内 `share = pool × w/Σw`；跨池合计恒等于生产费用；`failureLoss`/`idle` 等其他桶不进入生产池。
- **混合线权重**：`weights[].actualConsumed` 有效时优先作为 `w`（`engineActual`）；否则 `w = U×factorA + H×factorB + O×factorC`（`qaCalibrated`，与 QA 基线/T15 一致）；Σw=0 仍挂起。

## 3. D1 / D2 / D3 状态

| 项 | 状态 | 说明与验证 |
|---|---|---|
| D1 P/D/传输独立归集 + 混合线 QA 权重 | **已完成** | 生产费用按阶段/角色/资源快照分池；P/D/transport 各池分摊，跨池合计守恒=510（P300+D150+T60），失败损耗 120 保留未分配；混合线 QA 权重（factorA/B/C）与 `actualConsumed` 优先均通过；每条费用仅入一个池。 |
| D2 销售调岗/产线改名历史快照 | **已完成** | 受理快照固化于 Request，分摊固化于 CostPoolAllocation；调岗（改 `Contract.SalesID`）与产线改名（改 `Line.Name`）后历史请求/分摊/下钻仍归原销售/原产线名；`/profits/drill` 新增 sales/line/machine/topology/stageRole 等维度；旧数据缺快照归 `unallocated` 且 `unallocated=true`，不回填当前配置。 |
| D3 ProfitView/ProfitLine 落库 + DemandSupply | **未落库（明确登记）** | `/api/v2/profits` 仍为查询时计算，`ProfitView/ProfitLine` 不写入 `M4State`；`DemandSupply` 保持冻结占位。影响：经营视图非持久化、历史查询依赖当期 M4 状态重算；守恒/下钻/内部抵消口径已验证，不阻塞 T16。后续如需落库，应在 `/profits` 查询/关账流程经 `CommitM4` 按契约状态 upsert（需集成确认只读查询不产生业务事件的前提下以独立 `Scope` 提交）。 |
| T16 其他 | **完成/保持** | 零产量 `unitCost` 空且 idle 保留；失败重试成本保留（`failureLoss` 120 关账后仍在，`Attempt.Cost` 失败尝试保留）；P/D 跨机型分池不重复；L1/L2/L3 累计不跨层、下钻含非请求项回到工厂总额（测试维度 `Σ row L3 = 450 = 工厂总额`）、内部抵消 `50` 单列、缓存偏差不入账。 |

## 4. 测试与回归精确数字

新增 T16 测试（均在 `t.TempDir()`，不碰 `data/`）：

- `routing`：`TestT16AcceptanceSnapshotFrozenAcrossSalesReassignAndLineRename`
- `m3integ`：`TestT16EmbeddingsAcceptanceSnapshotAndHistoryFreeze`、`TestT16BatchRowAcceptanceSnapshot`
- `costing`：`TestT16SplitLinePoolsConservationAndFailureLoss`、`TestT16MixedLineQAWeightsAndEngineActualPrecedence`、`TestT16OldDataMissingSnapshotStaysUnknown`、`TestT16ImportCapturesM1SnapshotAndStaysFrozen`、`TestT16HistoricalAttributionEndToEnd`
- `analytics`：`TestT16HistoricalSalesLineMachineTopologyAndUnallocated`

本轮复跑结果（全部 PASS，0 失败/0 跳过）：

| 命令 | 结果 |
|---|---|
| `go build ./...` | PASS |
| `go test ./...` | PASS（全部包 ok；含 api 4.482s、store 20.840s 等） |
| `go test -race ./internal/domain ./internal/routing ./internal/gateway ./internal/m3integ ./internal/costing ./internal/analytics ./internal/billing ./internal/commerce` | PASS（routing 3.791s、m3integ 9.684s、costing 6.594s、analytics 4.004s、billing 8.502s、commerce 15.214s；domain/gateway 无测试文件） |
| `go test -race -tags=m4 ./acceptance/m4/...` | PASS（11.627s） |
| `go test -race -tags=m5 ./acceptance/m5/...` | PASS（18.383s） |
| `go test -race -tags=m3 ./acceptance/m3/...` | PASS（9.923s） |
| `go test -tags=m0 ./acceptance/m0/...` | PASS（26.245s） |
| `go test -tags=m1 ./acceptance/m1/...` | PASS（29.023s） |
| `go test -tags=m2 ./acceptance/m2/...` | PASS（44.557s） |

关键数值断言：分离线池 P=300/D=150/transport=60 按 w r1=5、r2=1（Σ6）分摊为 r1 425 / r2 85，总 510，conservation `allocated=510, otherBuckets=120, total=630, residual=0, balanced=true`；混合 QA 权重 factor 2/4/8 得 180/120；引擎实际消耗 3:1 得 225/75；关账 `unitCost=170`（510/3）；历史下钻 sales-old=200、sales-new=100、unallocated=150（50 旧数据 + 40 idle + 60 非请求 L2），各维度 `Σ L3=450` 回工厂总额；旧数据快照字段为空不回填。

## 5. 给集成/QA 的接线与验收入口

- 集成：本分支无需改 `api/server.go`/`cmd/server/main.go`/`store/**`；仅 `m3integ.New` 新增 `routing.WithAttributionReader(d.Store)`，请随分支合并保留。若其他构造方直接 `routing.New(*store.Store)` 自动生效；若传入自定义 `platform.M3Store` 包装，请加 `routing.WithAttributionReader(rawStore)`。
- QA 验收：
  1. 调用 `/v1/embeddings` 或 `/v1/chat/completions` 或 `/api/v2/batches` 行执行后，检查 `GET /api/v2/requests/{id}/trace`/state 的 Request 快照字段（salesId/lineId/lineName/resourceGroupId/machineModel/topology/resourceBatchId）与 Attempt.InstanceID。
  2. 调岗（改 M2 Contract.SalesID）与产线改名（改 M1 Line.Name）后重复上述调用：旧 Request 不变、新 Request 取新值；随后做费用导入/分摊与 `GET /api/v2/profits/drill?dimension=sales|line|machine|topology&period=...`，历史行保持旧快照，旧数据缺快照行值为 `unallocated` 且 `unallocated=true`，各维度行合计等于 `/profits` 工厂总额。
  3. `POST /api/v2/costs/import` 用 `stageRole=p|d|transport|mixed`（或给 `resourceGroupId` 由 M1 角色映射）+ `bucket=production` 导入多条费用，再 `POST /api/v2/costs/allocate`：响应 `pools[]` 按阶段/资源分池、`shares` 总和=生产费用总和、`conservation.balanced=true`、`failureLoss` 不进生产池且关账保留、`unitCost` 零产量为空。
  4. 混合线：同池无 `actualConsumed` 时按规则版本 `factorA/B/C` 验证 `w=U×a+H×b+O×c` 分摊；提供 `actualConsumed` 时验证其优先。

## 6. 剩余风险/限制

1. **D3 未落库**：见上表；需集成/产品确认是否要求持久化经营视图（本轮不阻塞 T16）。
2. **混合线引擎实际消耗输入**：当前由分摊请求的可选 `actualConsumed` 提供；仓库尚无引擎遥测字段/采集接口，若后续有真实遥测需由采集侧写入或扩展 Attempt/分摊输入（不影响现有 fallback QA 权重）。
3. **拆分产线 Request 主资源组**：Request 快照记录路由选定候选对应的主资源组（full→p→d→kv 优先），P/D/transport 的逐阶段实际资源归集由 CostEntry/CostPoolAllocation 的 `stageRole` 与快照字段承担；若需 Request 级多组列表可后续追加可选字段。
4. **resourceBatchId 口径**：取 M1 `Allocation.DeliveryID`（同资源组多交付时按 ID 排序取首个）；如需底座外部批次号（`Delivery.ExternalID`）可由后续契约补充映射，不改写既有快照。
5. **多期间分摊/关账**：本轮保持既有单期间口径；`allocate` 仍限制同一成本期间不可重复分摊；`close` 的 productionCost 沿用既有跨条目汇总逻辑（未改共享语义）。如后续需要多期间隔离的 unitCost，建议在集成口独立评估。
6. **下钻 period 过滤**：沿用既有 `/profits/drill` 口径（成本条目按当前维度汇总；Revenue 按 period 过滤）；本轮未改变既有过滤语义，多期间下钻如需严格按期间切分需另立契约。

## 7. 集成复核（main 收口 checkpoint）

- `atorber/tf-v2-m5-t16 @ 2eb6719` 已合入 main（merge `e72b9ea`，与并行的延迟优化 `2dc5784` 无冲突；`gateway/m3*.go` 0 改动，`m3integ.New` 的 `routing.WithAttributionReader(d.Store)` 保留）。
- main 复跑：`go build ./...` / `go vet ./...` clean；`go test ./...` 与 `go test -race ./...` exit 0 无失败；T16 新增测试全部 PASS（`routing` 1.5s、`costing` 5 测试 2.6s、`analytics` 1.6s、`m3integ` T16+既有 7 函数 3.6s，`-race`）；M0–M5 验收套件全绿（m4 7.1s、m5 10.7s，17 函数/23 叶 0 fail/0 skip）。
- 结论：D1（P/D/transport 分池 + 混合线 QA/actualConsumed 权重 + 守恒/failureLoss）与 D2（受理快照固化 + 历史归属 + 旧数据 unallocated 不回填）已完成；D3 `ProfitView/ProfitLine` 仍不落库、`DemandSupply` 占位（明确登记，不宣称已支持）。T01–T20 中 T16 的矩阵更新由后续 QA 最终验收完成（预期 D1/D2 缺口关闭；D3 作为明确登记的残余项，不阻塞 T16 守恒/历史归属断言）。
