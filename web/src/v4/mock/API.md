# V4 Mock 引擎 API（契约冻结版 · 2026-12-29）

本文件说明 `web/src/v4/mock/**` 的共享契约。**共享文件**（`types.ts`、`store.ts`、`seed.ts`、`time.ts`、`core.ts`、`index.ts`、`selfcheck.ts`）由基础设施 Track 冻结，域 Track 不得修改；域 Track 只在自己的域文件与页面目录内扩展。

## 1. 存储与隔离

| localStorage key | 说明 |
|---|---|
| `tf-v4:scenario:ops:v1` | 日常运营场景完整 `V4State` |
| `tf-v4:scenario:fresh:v1` | 从零建厂场景完整 `V4State` |
| `tf-v4:active-scenario:v1` | 当前场景：`ops` / `fresh`（默认 `ops`） |
| `tf-v4:role:v1` | 当前演示角色：`admin` / `operator` / `viewer`（默认 `admin`） |

- 全部 key 以 `tf-v4:` 为前缀，不读写 V3 任何 key。
- 每次 `tx` 成功后立即持久化当前场景；刷新保留场景、路由（History API）、时钟与数据。
- `resetScenario()` 只重置当前场景；传其他场景会抛错。
- 状态校验：`isValidState(raw)` / `normalizeState(raw, scenario)`；缺失字段由 `emptyStateShell` 补齐，不重置已有数据。

## 2. Store API（`mock/store.ts`）

```ts
getState(): V4State
useV4<T>(selector: (state: V4State) => T): T   // React hook（useSyncExternalStore）
useV4Store(): V4State                           // React hook，返回完整 state
subscribeStore(listener: () => void): () => void

getScenario(): Scenario
switchScenario(scenario: Scenario): V4State
resetScenario(scenario?: Scenario): V4State     // 仅当前场景

getRole(): Role
setRole(role: Role): void                       // 触发壳层重渲染，不改变业务数据

tx<T>(fn: (draft: V4State) => T, meta?: TxMeta): T
```

### `tx` 约定

- `fn` 接收当前状态的深拷贝 `draft`，直接修改 `draft` 并返回结果；成功后 `seq + 1`、写入操作日志、持久化并通知订阅者。
- 权限（角色）：`meta.permission` 默认 `'write'`（管理员/操作员）；`'system:edit'`、`'user:manage'` 仅管理员；`'demo:control'` 三类角色均可（演示时钟/故障/场景控制/重置）。查看者业务写入抛 `TxPermissionError`。
- 权限（有效账号）：执行**业务写操作**（`meta.permission` 非 `'demo:control'`，包括默认 `write` 与 `system:edit`/`user:manage` 等）前，`tx` 必须校验当前演示角色存在同工厂/场景下 `status='正常'` 且 `role` 匹配的有效账号（fresh 场景 `factoryId=null` 沿用 `inFactory` 规则，见 `core.findActiveAccount/userInFactory`）；撤权/停用后无有效账号时抛 `TxPermissionError`（“当前演示身份已停用或撤权”），不产生业务变更，也不写入 `ROLE-<role>` 放行日志。`demo:control`（模拟器控制，以及系统域在事务内自行校验的系统事务）不受有效账号前置校验限制，避免演示锁死；读操作/路由权限保持按演示角色，操作日志由 system 按有效账号过滤（无有效账号为空）。
- 写前身份捕获：进入 `fn` 前从原始 state 与当前 role 捕获 actor（id/name/account）与 role，成功/失败审计均使用该快照；事务内修改当前账号自身角色/状态时日志仍归属操作前身份。`meta.actorName` 可覆盖显示名（仍会脱敏）。
- 审计脱敏：`appendAudit` 在写入状态与持久化前统一脱敏 `action/objectType/objectId/objectName/taskId/reason/before/after/result`（含失败 message）。命中 `password/passwd/secret/credential/authorization/api key/access token/request body/bearer/private key/口令/密码/密钥/凭据/请求正文/环境变量`、`sk-…`/`ghp_…`/`github_pat_…`/`AKIA…`、含 `://user@` 的文本整字段标为“（已脱敏）”；超过 300 字的文本截断并标“（已截断）”；正常业务文本（数字、产品线、客户名、`Token` 等）保持可读。`normalizeState` 载入历史日志时同样清洗，确保 `state.auditLogs` 与 localStorage 不含明文凭据。
- 防重复：嵌套 `tx` 抛错；`meta.dedupeKey` 相同键处理中抛错。
- 失败：不提交业务修改，保留原状态（追加脱敏后的失败日志，日志人员仍为事务开始前身份）并抛出异常；抛给调用方的原始错误消息不被改写。

```ts
interface TxMeta {
  action: string;               // 操作日志动作
  objectType?: string;
  objectId?: string;
  objectName?: string;
  reason?: string;
  before?: string;              // 变更前后摘要（勿写凭据/请求正文）
  after?: string;
  permission?: Action;          // 'write' | 'system:edit' | 'user:manage' | 'demo:control' | ...
  taskId?: string;
  dedupeKey?: string;
  skipAudit?: boolean;
  actorName?: string;
}
```

### 时钟与故障

```ts
advanceClock(msOrToIso: number | string): V4State  // number=增量毫秒；字符串=ISO 或 'HH:mm'，只能向前
setClock(iso: string): V4State                     // 任意方向设置
injectFault(target?: FaultTarget | string): FaultRecord  // 默认 ops：L02 整线故障；重复注入返回已有活动故障
recoverFault(targetOrFaultId?: string): FaultRecord[]    // 省略则恢复全部活动故障；自动把相关告警置为已恢复
setFaultInjection(target: boolean | string | FaultTarget): FaultRecord | FaultRecord[] | null
restoreLine(lineId?: string): FaultRecord[]        // recoverFault 别名
clearFaultsSilently(): void                        // 仅测试/演示清理

interface FaultTarget { targetType: 'line' | 'node' | 'card'; targetId: string; reason?: string }
```

- 故障以 `state.faults` 记录（`startedAt` / `recoveredAt` 保留，可查故障时段）。
- 整线故障：对应产线 `health='故障'`、实例 `异常`、网关 `healthyTargets` 减少、生成待确认告警（`R-INST-ABN`，等级严重，`impactCustomers` 取当前有效保障客户）。
- 注入/恢复在 `L02` 整线场景下与 06 主线数值一致：有效产能 100k/20k、保障 200k/40k、缺口 100k/20k、轮询仅 L01；恢复后 220k/44k、告警自动恢复。

## 3. Seed（`mock/seed.ts`）

- `buildSeed(scenario)`、`buildOpsSeed()`、`buildFreshSeed()`、`emptyStateShell(scenario)`、`buildCatalog()`、`buildBuiltinAlertRules()`。
- `ops` 基线（模拟日 `2026-12-29 08:00 +08:00`；今日 `usage` 含 00:00–08:00 八个已实现历史小时桶 + 08:00–09:00 两桶，后者仅 09:00 后计入）：
  - 中心 `DC01`、工厂 `F01` 杭州一厂、总池 `POOL-F01`；节点 `NV01/NV02`（H800，¥80/时，L01）、`AS01/AS02`（昇腾 910B，¥50/时，L02）、`AS03`（空闲，¥50/时）；5 节点 40 卡，占用 32 卡（部署率 80%）。
  - 集群 `K01/K02`、资源组 `G01/G02`（AS03 已入 `K02/G02`、空闲未占用，可被 L02 扩容选中）；模型 `M01/M02/M03`、版本 `MV01–03`、权重 `W01–04`、镜像 `IMG-H800-VLLM` / `IMG-ASC-MINDIE` / 草稿镜像、配方 `R01/R02/R03`、QA `QA-01–03`、基线 `QB-01–03`。
  - `L01` 标准/有效 100,000/20,000；`L02` 80,000/16,000；`PL01` 180,000/36,000；客户 `C01` 全天保障 80,000/16,000（`RES-01`）；`C02` 需求 `D-C02`（09:00–18:00，1,440 RPM × 5,000/1,000 → 120,000/24,000，状态待满足，评估缺口 20,000/4,000）；`C03` 共享需求草稿。
  - 小时租金 310 = 生产 260 + 闲置 50；卡时 40 = 生产 32 + 闲置 8。
  - 用量：今日 `00:00–08:00` 八桶合计 8 亿 Token / 48,000 请求；`08:00–09:00` 桶合计 1 亿 Token / 6,000 请求（输入 6,000 万、命中 3,600 万、输出 4,000 万，按 L01/L02 拆分），仅 09:00 后计入；历史 `history.daily` 30 天（昨日 1 亿、6,200 请求）。请求样本 13 条（含 1 条两次尝试）。
  - 告警规则 13 条（含示例规则输出产能利用率 90%/80%），历史告警 3 条（已关闭）；用户 3 人；操作日志 6 条；监控样本 40 卡 × 2 时点。
- 资源组准入（seed 与 `expandLine` 一致）：整机排他、每节点最多一组；未分组节点不可调度；扩容选机要求同集群/同机型/已分组且在产线 `groupIds` 允许范围内。
- `fresh`：`factory: null`，所有业务数组为空；仅预置 3 个角色账号、`catalog.machineModels`（H800 / 昇腾 910B）、`catalog.formSamples`、`catalog.freshSteps`（9 步投建指引）。

## 4. 核心选择器（`mock/core.ts`，纯函数，第一个参数为 `state`）

| 选择器 | 说明 |
|---|---|
| `plantCapacityAt(state, atIso)` | 全厂标准/有效产能（按已启用产品线分别汇总） |
| `productLineCapacityAt(state, plcId, atIso)` | 产品线标准/有效产能与逐产线明细（绑定、故障、暂停、预热按 `scale` 计算） |
| `lineCapacityDetailAt(state, line, atIso)` | 单产线标准/有效、故障影响、暂停标记 |
| `ledgerAt(state, plcId, atIso)` | 时刻台账：已保障 `G`、有效 `E`、剩余 `max(E-G,0)`、保障缺口 `max(G-E,0)`、待满足需求 `D`、新增需求缺口 `max(D-剩余,0)`、客户/产线/需求明细 |
| `productLineLedger(state, plcId, startIso, endIso)` | 逐窗台账（按保障/需求/故障/占用/关联起止切窗，左闭右开） |
| `costForWindow(state, startIso, endIso)` | 窗口五类成本归集（维护→故障→评测→生产→闲置）、卡时、最小明细段 |
| `costRateAt(state, atIso)` | 小时成本速率（`[t, t+1h)` 归集） |
| `unitCostsForWindow(state, startIso, endIso)` | 生产/综合单位成本（元/百万 Token）；仅计已实现小时桶，零处理量为 `null` |
| `isUsageBucketRealized(state, usage)` | 桶是否已实现：`u.live === true` 立即可计入；非 live 需 `bucketEnd <= state.clock` |
| `usageInWindow(state, startIso, endIso, includeCurrentHour?)` | 已实现用量桶聚合：非 live 要求 `bucketEnd <= state.clock && start <= bucketStart < end`；live 要求 `bucketStart <= clock` 且立即可计入；`includeCurrentHour` 控制是否允许 live 桶落在窗口右端整点（`bucketStart === end`，累计至当前时刻的周期传 `true`，已关闭的左闭右开子窗口如 `[08:00,09:00)` 传 `false`）；输入/命中/输出/处理量/未命中/请求/成功失败 |
| `hourlyBucketsInRange(state, startIso, endIso)` | **新增**：已到时钟整点边界的小时槽列表（`HourlyBucketSlot`：`hourStartIso/hourEndIso/label/input/hit/output/processed/requests/success/failed/timeout/ttftAvgMs/tpotAvgMs/covered/missingReason`）。仅返回 `hourEnd <= min(end, clock)` 的小时；08:00 返回 00–08 共 8 槽、不返回未实现的 08–09（即使 08–09 已有 live 增量桶，趋势槽仍只 8 个已完成槽）；09:00 返回 00–09 共 9 槽（08–09 槽合并种子 1 亿 + live 增量）。无已实现桶的小时 `covered=false`、数值全为 `null`、`missingReason='缺测：该小时暂无用量桶记录'`（`HOURLY_MISSING_REASON`），不得以 0 填充。历史日无分时桶时各槽均缺测/null（不补零），历史日汇总仍用 `history.daily` |
| `requestStatsInWindow(state, startIso, endIso, includeCurrentHour?)` | 请求统计（已实现桶 + 历史日；含成功率、平均 TTFT/TPOT，无样本为 `null`；缺省时仅在 `end === clock && start <= 今日 00:00` 时包含右端整点 live 增量） |
| `aggregateUsageAndHistory(state, startIso, endIso, includeCurrentHour?)` | 历史日统计（`history.daily` 整日）+ 今日已实现用量桶（非 live：`bucketEnd <= clock`；live：`bucketStart <= clock` 立即可计入，`includeCurrentHour` 控制右端整点 `bucketStart === end` 是否计入）合并 |
| `resolveRange(state, kind, custom?)` | `today/yesterday/last7/last30/custom` 时间范围 |
| `overviewSummary(state, kind?, custom?)` | **周期累计**：所选周期内已实现用量与对应周期成本/单位成本/请求/命中率/产能/部署率（today 在 08:00 为 00:00–08:00 累计 8 亿，09:00 为 00:00–09:00 累计 9 亿）；`currentHour` 为独立的**当前小时费率快照**（见下）；`empty` 标记空厂 |
| `riskItems(state)` / `todoItems(state)` | 风险与待办：保障缺口、需求缺口、待评估需求、故障、活动告警、空闲计租、待接管、待评测配方、未关联产线 |
| `searchObjects(state, query, role)` | 按角色权限过滤的菜单 + 业务对象搜索 |
| 辅助 | `vAdd/vSub/vSubClampZero/vScale/vMin/vMax/vEq`、`classifyNodeAt`、`activeReservationsAt`、`pendingGuaranteedDemandsAt`、`currentActor`、`userInFactory`、`findActiveAccount`、`factoryDisplayName`、`fmtVec`、`formatInt`；store 导出 `sanitizeAuditText` |

实现口径备注（产品评审修正 · 2026-12-29）：
- **已实现小时桶与 live 增量**：
  - 种子/历史整小时桶不带 `live`：仅当 `bucketEnd <= state.clock` 时计入，并保持左闭右开 `start <= bucketStart < end`；在 08:00 不包含种子 08–09 桶（即使 seed 中已保存），推进到 09:00 后才自动计入。
  - `UsageRecord.live?: boolean` 为“实际已发生、可即时计入的增量用量”（如模拟调用）：`live=true` 时在 `bucketStart <= clock` 下立即可计入，不受 `bucketEnd <= clock` 限制；窗口成员为 `start <= bucketStart` 且 `(bucketStart < end || (u.live && includeCurrentHour && bucketStart <= end))`。写入约定（生产/调度 Track）：`scheduling.call` 的模拟调用增量应写入独立的 **live 桶**（`live: true`，`bucketStart` 为调用时刻所在整点、`bucketEnd` 为下一整点，按客户/产线分桶），**不得修改种子预置的 08:00–09:00 桶**（种子桶 `live` 必须保持未设置）。在 08:00 首笔调用后：今日立即为 800,001,200 Token / 48,001 请求（累计至当前时刻的周期传 `includeCurrentHour=true`，`bucketStart=08:00 <= 今日窗口右端 08:00`），`usageInWindow(08:00,09:00)` 立即含 live 1,200 / 1 请求而种子 1 亿仍不计入，`overviewSummary('today').currentHour.processedTokens` 含 live 1,200，`hourlyBucketsInRange` 仍只返回 8 个已完成槽；推进 09:00 后种子 08–09 桶（1 亿）realized，08–09 窗口为 100,001,200 / 6,001，今日 900,001,200 / 54,001；若在 09:00 再发起模拟调用（`bucketStart=09:00`），已关闭子窗口 `[08:00,09:00)` 传 `includeCurrentHour=false` 不会串入该笔调用。
  - `includeCurrentHour` 仅控制 `live` 记录在右端点 `bucketStart === end` 的归属，不会提前纳入未实现的非 live 整小时种子桶。
- **周期累计 vs 当前小时费率（两套口径，不混用）**：
  - 周期累计：`overviewSummary.kind` 选定周期的 `processed/input/hit/output/requests/successRate/productionCost/totalCost/productionUnitCost/totalUnitCost`。`today` 在 08:00 为 `[00:00, 08:00)` 累计（8 亿 Token、48,000 请求、成本 2,480 = 生产 2,080 + 闲置 400、单位成本 2.60 / 3.10 元/百万 Token）；09:00（未扩容）为 9 亿、54,000 请求、总 2,790 = 生产 2,340 + 闲置 450、单位成本仍 2.60 / 3.10。
  - `currentHour`：时钟所在整点小时 `[hourStart, hourStart+1h)` 的**费率快照**（`productionCost/totalCost/idleCost/cardHours*` 来自 `costForWindow(hourStart, hourStart+1h)`）与其中已实现用量（`processedTokens`，含该小时内的 live 增量；无已实现用量时为 0，相应单位成本为 `null`）。它不参与、也不等于周期累计；08:00 未调用时费率快照为 260 / 310 / 50 且 `processedTokens=0`，08:00 调用后 `processedTokens=1200`（种子 08–09 的 1 亿仍不计入），09:00 未扩容为 260 / 310 / 50，先扩容后为 310 / 310 / 0。
- **显式窗口**：`costForWindow / unitCostsForWindow('2026-12-29T08:00+08:00','2026-12-29T09:00+08:00')` 在时钟 09:00 及以后为 1 亿 Token、成本 260 / 310、单位成本 2.60 / 3.10；在时钟 08:00 未调用时因种子 08–09 桶尚未实现，处理量为 0、费用仍 260 / 310、单位成本为 `null`；08:00 若已有 live 模拟调用，该窗口仅含 live 增量（如 1,200），种子 1 亿仍不计入。
- 历史日采用 `history.daily` 整日统计（自定义窗口跨部分日时按整日近似）；昨日/近 7 日/近 30 日无分时桶时 `hourlyBucketsInRange` 各槽 `covered=false`/数值 `null`（UI 显示“暂无分时桶”），不得补零。今日成本用 `costForWindow` 实时归集。
- 扩产在整点生效（如 08:00 扩容）：08–09 成本归集变为生产 310 / 闲置 0；推进 09:00 后今日累计为 9 亿、总 2,790、生产 2,390 / 闲置 400（生产单位成本 2390/900 ≈ 2.6556，综合 3.10）。
- `mock/seed.ts` 的 ops `usage` 预置今日 00:00–08:00 八个已实现小时桶（均不带 `live`）（L01/L02 两份，C01），每小时处理量 72/68/85/95/105/115/130/130 百万 Token（合计 8 亿、输入 4.8 亿、命中 2.88 亿、输出 3.2 亿、未命中 1.92 亿、请求 48,000），并保留 08:00–09:00 两桶（合计 1 亿、6,000 请求）仅在 09:00 后计入。
- 实时可持续产能 `R` 与实时保障风险缺口首期未建模，`ledgerAt().realtimeGapNote` 明确提示“待评估”。

## 5. 域模块与扩展约定

所有域文件从 `mock/index.ts` 透出 `selectors` 与 `actions`。修改只发生在本 Track 归属的文件内。

| 文件 | 当前 stub 导出 | 后续归属 |
|---|---|---|
| `compute.ts` | `computeSelectors`（centers/factory/pools/nodes/cards/agents/clusters/groups/nodeById/resourceSummary）；`computeActions`：`registerCenter`、`createFactory`、`registerNode`、`assignNodeToFactory`、`takeOverNode`、`createCluster`、`createGroup` | 算力与模型（P02–P05） |
| `models.ts` | `modelsSelectors`（models/modelVersions/weights/images/recipes/qaRecords/qaBaselines/sceneBaselines/...）；`modelsActions`：`addModel`、`addImage`、`addRecipe`、`addQaRecord`、`publishStandardBaseline` | 算力与模型（P06–P09） |
| `production.ts` | `productionSelectors`；`productionActions`：`createCustomer`、`createDemand`、`evaluateDemand`、`confirmDemand`、`expandLine`（校验同集群/同机型/已分组且在产线资源组范围/空闲整机排他）、`validateLine`；`convertDemandSpec`（五类规格折算） | 生产与调度（P10–P14） |
| `scheduling.ts` | `schedulingSelectors`（gateway/policies/requests/activePolicyOf/policyTargetsAt/availablePolicyTargets/...）；`schedulingActions`：`call`/`callSimulated`（轮询/加权/指定；写入请求、尝试与当前小时用量桶）；`call` 也挂在 `window.__v4.call` | 生产与调度（P15–P17） |
| `ops.ts` | `opsSelectors`（alerts/alertRules/activeAlerts/currentAlerts/historyAlerts/alertById/activeFaults/monitorSamples/riskItems/todoItems）；`opsActions`：`ackAlert`、`closeAlert(alertId, reason)`（恢复前禁止关闭、原因必填）、`toggleAlertRule`、`injectL02Fault`、`recoverL02Fault` | 监控分析与系统（P18–P23） |
| `system.ts` | `systemSelectors`（users/auditLogs/settings/auditLogsForRole/visibleUsers）；`systemActions`：`updateFactorySettings`（admin）、`setUserStatus`（admin，保留至少一名可用管理员）、`setUserRole`（admin） | 监控分析与系统（P29–P31） |

### 扩展原则（避免修改共享文件）

1. 新状态字段放入 `state.flags` / `state.meta` / `state.ext`（`Record<string, unknown>`）中，以自己的命名空间 key 存放（如 `ext.rr` 已被轮询游标使用；生产 Track 可用 `ext.production`）。
2. 新增对象优先复用 `types.ts` 中已有可选字段或数组；确需新类型时在本 Track 页面/域文件内本地声明，不强改共享 `types.ts`。
3. 所有写操作必须经 `tx(fn, meta)`，并在 `meta` 中给出 `action`、对象与理由；涉及权限的写操作设置 `permission`。
4. 读操作/选择器保持纯函数 `(state, ...args)` 或直接在 `selectors` 上扩展。
5. 不要修改 `mock/store.ts`、`mock/types.ts`、`mock/seed.ts`、`mock/time.ts`、`mock/core.ts`、`mock/index.ts`、`mock/selfcheck.ts`、`nav.ts`、`router.ts`、`pages/registry.ts`、`App.tsx`、`shell/**`、`components/**`、`styles.css`、`web/package.json`。发现契约缺口在回报中列明。

## 6. QA 钩子

`window.__v4`：

```ts
{
  version, getState, getScenario, switchScenario, resetScenario, reloadFromStorage,
  advanceClock, setClock, getRole, setRole,
  injectFault, recoverFault, restoreLine, setFaultInjection,
  actions, selectors, call, tx, storageKeys
}
```

- `selectors` 为纯函数集合，调用时传入 `getState()`，例如：
  `__v4.selectors.ledgerAt(__v4.getState(), 'PL01', '2026-12-29T09:00:00+08:00')`
- `actions` 已绑定当前 store，例如：`__v4.actions.expandLine('L02')`、`__v4.actions.validateLine('L02')`、`__v4.actions.confirmDemand('D-C02')`。
- `window.__v4SelfCheck()` 返回 `{ ok, total, passed, failed, finishedAt, results: [{ name, pass, detail }] }`；自检前快照 `tf-v4` 存储键并在结束后恢复，不破坏用户进度。

## 7. 权限（`permissions.ts` + `store.ts` 有效账号校验）

角色 `admin | operator | viewer`；`can(role, action)` 动作：`view`、`write`、`view:audit`、`audit:all`、`audit:own`、`system:edit`、`user:manage`、`demo:control`。
页面访问 `canAccessPage(role, pageId)`：`system-audit` 仅管理员/操作员；`system-users` 仅管理员；其余三角色可见。
操作日志读取 `systemSelectors.auditLogsForRole(state, role)`：管理员全厂 / 操作员仅本人 / 查看者空；有效账号校验缺失时返回空。

共享 `tx` 的两层校验：
1. 角色能力：`can(roleAtEntry, meta.permission || 'write')`。
2. 业务写操作有效账号：`meta.permission !== 'demo:control'` 时必须存在 `findActiveAccount(state, roleAtEntry)`（同工厂/场景、`status='正常'`、角色匹配）。停用或降权某角色唯一账号后，即使顶栏仍切换到该演示角色，共享 `tx` 业务写也会被 `TxPermissionError` 拒绝且不改变业务数据。
3. `demo:control` 仅用于演示控制（时钟/故障/场景/重置）与系统域在事务内自行做权限检查的系统事务；`system.ts` 的 `systemTx` 保持 `permission='demo:control'` + 事务内 `can`/有效账号校验，不影响其拒绝日志与 `meta.actorName` 覆盖。
4. 身份与审计：`tx` 在进入 `fn` 前捕获 actor/role；日志 `role` 为事务开始时角色；`meta.actorName` 可覆盖显示名；所有审计字段落盘前统一脱敏（见 `tx` 约定）。
