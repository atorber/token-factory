# M5-T16 契约补充 · 归属快照与 P/D/传输/混合阶段归集

本补充记录 M5-T16 收口对 M3/M4 共享领域类型的**向后兼容增量**（不改六册正文、不改变 frozen 既有字段/JSON 标签）。所有新增字段均为 `omitempty`：旧 `state.json` 解码后为零值空串，语义为**未知/未归属（unknown / unallocated）**，禁止用当前 M2 合同或 M1 产线/资源组配置回填历史。

## 1. 领域字段增量

### 1.1 `domain.Request`（M3，`backend/internal/domain/m3.go`）

受理时固化，之后不随销售调岗或产线改名/机型变更漂移：

| 字段（JSON） | 类型 | 填充来源（受理时） | 说明 |
|---|---|---|---|
| `salesId` | string | M2 `Contract.SalesID`（经 `ServiceItem.ContractID`） | 历史销售归属锚点 |
| `customerId` | string | M2 `Contract.CustomerID` | 可选利润归属 |
| `contractId`（已有字段，现填值） | string | M2 `ServiceItem.ContractID` | 历史字段此前未填充；现受理时固化 |
| `channel` | string | M3 `Account.Channel`（open→enterprise→internal 优先） | 客户渠道 |
| `lineId` | string | RouteDecision 选定候选的 lineID 或 M1 `ResourceGroup.LineID` | 产线锚点 |
| `lineName` | string | M1 `Line.Name` 受理时值 | 产线改名安全标签 |
| `groupId` | string | RouteDecision.ChosenGroup（候选 line/group） | 路由选定组 |
| `resourceGroupId` / `resourceGroupRole` | string | M1 `ResourceGroup.ID/Role`（选定组；否则产线主组 full→p→d→kv） | 资源组及角色 raw（full/p/d/kv） |
| `resourceBatchId` | string | M1 `Allocation.DeliveryID`（该资源组关联交付批次，按 ID 排序取首个） | 资源批次锚点 |
| `machineModel` | string | M1 `ResourceGroup.Machine`；缺省回退 Recipe `GroupSpec.Machine` / `Delivery.Machine` | 机型快照 |
| `topology` | string | M1 `Line.Topology`；缺省回退 `RecipeVersion.Topology`；再缺省按资源组角色推断 mixed/split | mixed / split |
| `policyVersion` | string | RouteDecision.PolicyVersion | 路由策略版本快照 |

尝试仍记录 `Attempt.LineID/GroupID/InstanceID`：`InstanceID` 缺省时由 routing 从 M1 `Instance`（优先 running+healthy，稳定 ID 排序）解析；失败重试尝试保留 `Attempt.Cost`。

### 1.2 `domain.CostEntry`（M4，`backend/internal/domain/m4.go`）

新增可选阶段/归属快照字段（仅新导入时按显式值或当时 M1 快照捕获；历史条目缺字段保持空 = 未知）：

| 字段（JSON） | 说明 |
|---|---|
| `stageRole` | `p` / `d` / `transport` / `mixed`（导入别名 `kv`→`transport`、`full`→`mixed`）；空 = 未知 |
| `lineId` / `lineName` | 产线快照（导入时来自 M1 Line；显式优先） |
| `machineModel` / `topology` | 机型/拓扑快照 |
| `resourceBatchId` | 导入时若未显式给出，可由 M1 Allocation 捕获并固化 |
| `salesId` / `customerId` / `channel` / `contractId` | 可选成本侧归属快照（显式导入值） |
| `policyVersion` | 可选策略快照 |

### 1.3 `domain.CostPoolAllocation`（M4）

新增可选归属/阶段字段（分摊时固化；旧数据为空 = 未归属）：

| 字段（JSON） | 填充来源 |
|---|---|
| `stageRole` | 所属池的归一化阶段角色（p/d/transport/mixed） |
| `salesId` / `customerId` / `channel` / `contractId` / `policyVersion` / `acceptedAt` | 对应 `RequestID` 的 M3 Request 受理快照（缺失则空，不回填） |
| `lineId` / `lineName` / `machineModel` / `topology` | 对应 Request 受理快照（缺失则空，不回填） |

### 1.4 `domain.RequestCostWeight`（M4）

新增可选 `actualConsumed`（引擎实际消耗，优先级高于公式权重）与 `weightSource`（`engineActual` | `qaCalibrated`）。

## 2. 语义与分摊规则

1. **池分离**：`POST /api/v2/costs/allocate` 将每个 `production` + `imported` 且有已知金额的 `CostEntry` 按 `(Stage 层, 归一化 stageRole, lineId, machineModel, topology)` 分组为独立池；每条费用只会进入一个池（同一资源时间份额仍只归一个 bucket），跨池分摊合计 == 生产费用合计，守恒残差为 0。
2. **分离线**：P/D/传输阶段各自成池，各池分别按请求权重 `w` 分摊（share = 池可分摊金额 × w/Σw），同一请求跨阶段池累加，不重复计入任何费用。
3. **混合线**：优先引擎实际消耗——请求权重输入提供 `actualConsumed`（非负十进制）时直接作为 `w`（`weightSource=engineActual`）；无遥测时使用 `AllocationRuleVersion.factorA/B/C` 的 QA 校准权重 `w = U×a + H×b + O×c`（`weightSource=qaCalibrated`，与既有 T15 一致）。权重和为零仍挂起。
4. **失败重试损耗**：`failureLoss` 桶保留且不进入生产池；关账后不灭失、不改属。`Attempt.Cost` 对失败尝试保留。
5. **零产量**：`CostPeriod.unitCost` 仍为空；费用仍归属原桶（闲置保留）。
6. **历史归属（D2）**：成本/利润按 Request 受理快照归属；销售调岗（改 `Contract.SalesID`）或产线改名（改 `Line.Name`）后历史请求/分摊/下钻不变。`/api/v2/profits/drill` 支持 `dimension=sales|customer|channel|line|machine|topology|stageRole|contract|policy|time|resourceGroup|resourceBatch|bucket`（及既有 bucket 口径）：
   - 已分摊生产成本取 `CostPoolAllocation` 快照；未分摊/非生产费用取 `CostEntry` 自身快照；两者合计回到工厂总额（含非请求项）；
   - 缺少快照字段的旧数据进入 `dimensionValue="unallocated"` 且 `unallocated=true`，显式展示；
   - 收入按归属 L3 成本比例分摊（R6 跨机型默认口径）；内部抵消 `internalEliminated` 保持单列。
7. **旧数据规则**：M3 Request / M4 CostEntry / CostPoolAllocation 缺字段解码为空；分析中归入 unallocated/unknown；不复用当前配置反推。新导入可在导入时刻捕获 M1 快照并固化（之后改名/改机型不影响已固化条目）。

## 3. 兼容性

- 全部新增字段 `omitempty`，旧 JSON 解码/重编码保持不变；M0–M4 既有测试、M3/M4/M5 验收均无回退（见 `docs/v2/evidence/M5-T16-closure.md`）。
- HTTP 请求体：`POST /api/v2/costs/import` 新增可选字段 `stageRole`/`lineId`/`machineModel`/`topology`/`salesId`/`customerId`/`channel`/`contractId`（旧请求体仍合法）；`POST /api/v2/costs/allocate` 的 `weights[]` 新增可选 `actualConsumed`；响应新增 `pools[]`（旧字段 `poolId`/`poolAmount`/`sigmaW`/`shares`/`conservation` 保持，单池时行为与 T15 数值一致）。
- 事件 payload 仍只用组合键（无敏感裸键），未改事件类型与权限映射。
- 未新增任何外部依赖/中间件；未触碰 `store/**`、`identity/**`、`api/server.go`、`cmd/server/main.go`、六册正文和仓库 `data/`。
- 未修改 `backend/internal/gateway/m3*.go`：所有 M3 统一链路受理路径（`/v1`、`/v1/embeddings`、`/api/v2/batches` 行执行）均经 `routing.PlanRoute/ApplyRoute/Route/RecordAttempt` 创建 Request/Attempt；`m3integ.New` 仅新增一行 `routing.WithAttributionReader(d.Store)` 注入原始只读 store 以读取 M1/M2 快照。

## 4. D3 状态（未落库，明确登记）

`ProfitView`/`ProfitLine` 仍为 `/api/v2/profits` 查询时只读计算，不持久化到 `M4State`；`DemandSupply` 仍为冻结占位。守恒/下钻口径正确且不阻塞 T16；影响与后续入口见证据文档。
