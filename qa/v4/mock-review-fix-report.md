# V4 Mock 修正（首页产品评审）：今日历史小时桶、已实现小时桶口径、周期成本与缺测语义

日期：2026-12-29 · 分支：`main`（不 push） · 归属：基础/Mock 共享契约

## 1. 改动摘要

- `web/src/v4/mock/seed.ts`：ops `usage` 补齐 `2026-12-29T00:00`–`08:00` 八个已实现小时桶（每小时 L01 55% / L02 45% 两份，`productLineId=PL01`，客户 `C01`），每小时处理量依次 `72/68/85/95/105/115/130/130` 百万 Token（合计 8 亿）；每桶输入 60%、输出 40%、命中 = 输入 60%、请求数按每亿 6,000 请求同口径；`08:00–09:00` 原有两桶（合计 1 亿、6,000 请求）保留在 seed，但 08:00 不计入，09:00 后自动计入。
- `web/src/v4/mock/core.ts`：
  - `usageInWindow` / `aggregateUsageAndHistory` / `requestStatsInWindow` / `overviewSummary` / `unitCostsForWindow` 统一仅统计**已实现小时桶**（`bucketEnd <= state.clock` 且 `start <= bucketStart < end`）；`includeCurrentHour` 参数保留兼容但已废弃忽略。
  - 新增 `hourlyBucketsInRange(state, startIso, endIso)`（返回已到时钟整点边界的小时槽；08:00 返回 00–08 共 8 槽、不返回 08–09；09:00 返回 00–09 共 9 槽；无桶小时 `covered=false`、数值全 `null`、`missingReason='缺测：该小时暂无用量桶记录'`）、`isUsageBucketRealized`、`HOURLY_MISSING_REASON`。
  - `overviewSummary.currentHour` 明确为 `[clock 所在整点, +1h)` 的**当前小时费率快照**（成本/卡时 + 该小时已实现用量；未到整点边界时 `processedTokens=0`、单位成本 `null`），与周期累计 `processed/productionCost/totalCost/*UnitCost` 分离。
- `web/src/v4/mock/index.ts`：透出 `hourlyBucketsInRange`、`isUsageBucketRealized`、`HOURLY_MISSING_REASON` 与 `HourlyBucketSlot` 类型（`selectors` 同步）。
- `web/src/v4/mock/selfcheck.ts`：保留原 26 项并按新口径调整（独立成本对照改为时钟 09:00 已实现后核对显式 08–09；模拟调用在 08:00 写入当前小时桶、推进 09:00 后计入 08–09 窗口），新增 4 项（共 **30 项**），见下。
- `web/src/v4/mock/API.md`：更新已实现桶、周期累计 vs 当前小时费率、缺测语义、新增选择器与 seed 说明。
- 未改动 `App.tsx`/`shell/**`/`components/**`/`styles.css`/`pages/**`/`store.ts` 权限逻辑/`system.ts`/其他域/V3/data/backend；`qa/v4/smoke-foundation.mjs` 无需改动即通过。

## 2. 关键核对数值（浏览器实测）

| 时钟 | 今日周期处理量 | 请求 | 生产 / 总成本 | 闲置 | 生产 / 综合单位成本 | 已实现小时槽 | 显式 08–09 窗口 |
|---|---:|---:|---:|---:|---:|---:|---|
| 08:00（未扩容） | 800,000,000 | 48,000 | 2,080 / 2,480 | 400 | 2.60 / 3.10 | 8 个（00–08，全 covered，不含 08–09） | 0 Token / 成本 260/310 / 单位成本 `null`（未实现） |
| 09:00（未扩容） | 900,000,000 | 54,000 | 2,340 / 2,790 | 450 | 2.60 / 3.10 | 9 个（含 08–09：1 亿/6,000） | 100,000,000 / 260 / 310 / 2.60 / 3.10 |
| 09:00（08:00 扩容） | 900,000,000 | 54,000 | 2,390 / 2,790 | 400 | 2.6556 / 3.10 | 9 个 | 100,000,000 / 310 / 310 / 3.10 / 3.10（08–09 费率生产 310、闲置 0） |

- 08:00 今日明细：输入 480,000,000、命中 288,000,000、输出 320,000,000、未命中 192,000,000；8 槽序列 `72/68/85/95/105/115/130/130` 百万。
- `currentHour` 费率快照：08:00 为 `[08:00,09:00)` 260/310/50（`processedTokens=0`、单位成本 `null`）；09:00 未扩容为 `[09:00,10:00)` 260/310/50，先扩容为 310/310/0；不混入周期累计。
- 缺测：从状态移除 04–05 桶后，`hourlyBucketsInRange` 仍返回 8 槽，04–05 `covered=false`、数值全 `null`、`missingReason='缺测：该小时暂无用量桶记录'`；今日已实现合计 695,000,000（800M − 105M，不补零）；昨日 24 槽全部缺测/null，但 `overviewSummary('yesterday')` 仍按 `history.daily` 为 100,000,000。

## 3. 自检与冒烟

- `cd web && npm run build:v4`：通过（`tsc -b` + vite build，产物 `web/dist-v4/` 不提交）。
- 18390 预览（PID 59146）真实 headless Chrome：`window.__v4SelfCheck()` **30/30 通过**（原 26 项全部保留并适配 + 新增 4 项）。
- `TF_BASE=http://127.0.0.1:18390 node qa/v4/smoke-foundation.mjs`：**27/27 通过**；31 页可达非空，无 console/page error，无 `/api|/v1|/healthz` 请求。

新增/调整自检项：
1. `08:00 今日已实现 8 小时桶：8 亿 Token / 48,000 请求，08–09 未提前计入；周期成本 2,480（生产 2,080/闲置 400），单位成本 2.60/3.10`。
2. `推进 09:00（未扩容）：08–09 计入 → 今日 9 亿/54,000 请求，总租金 2,790（生产 2,340/闲置 450），显式 08–09 窗口 1 亿/260/310/2.60/3.10`（含 `currentHour` 费率与周期累计分开断言）。
3. `先扩容后推进 09:00：今日 9 亿、总 2,790、生产 2,390/闲置 400；08–09 小时费率生产 310、闲置 0`。
4. `缺测语义：移除 04–05 桶后该小时 covered=false 且数值 null，不补零；昨日仅按 history.daily 汇总`。
5. 调整：`独立成本对照` 改为 09:00 已实现后核对显式 08–09，并先断言 08:00 显式窗口为 0/null；`ops 模拟调用` 断言 08:00 当前小时桶暂不计入、推进 09:00 后 08–09 已实现桶为 100,001,200/6,001 且 1200/400、唯一请求与审计不变；`总览聚合` 沿用自定义 08–09 于 09:00 口径。

## 4. 给集成与其他 Track 的接口变更提醒

- `hourlyBucketsInRange(state, startIso, endIso)` 为新增选择器（`selectors.hourlyBucketsInRange` / `window.__v4.selectors.hourlyBucketsInRange`），P01 与监控分析 Track 可直接替换自算分时逻辑；缺测小时必须渲染 `null`/缺测原因，不得按 0 展示；整段无 covered 槽时显示“暂无分时桶”。
- `overviewSummary.currentHour.processedTokens` 语义变为“当前小时已实现用量”（08:00/09:00 种子下为 0、对应单位成本 `null`）；当前小时费率仍在 `productionCost/totalCost/idleCost`。首页如展示“当前小时单位成本”需改用周期累计的 `productionUnitCost/totalUnitCost`（今日 08:00 为 2.60/3.10）或明确标注为费率快照。
- `includeCurrentHour` 参数已废弃（保留签名不报错）；`unitCostsForWindow` / 显式 08–09 窗口在时钟 09:00 后才含 08–09 的 1 亿 Token。
- 模拟调用（`scheduling.call`）写入当前小时桶（`bucketEnd` 为下一整点），按已实现口径需推进到下一整点后才计入统计；生产/调度 Track 若需调用后即时可见，应改为写入已实现增量（`bucketEnd <= clock`）或验收时推进时钟后核对；当前 selfcheck 已按推进 09:00 后核对 1200/400。
- 已持久化旧 ops 数据的浏览器需重置 ops 场景（`demo-reset`）才能加载新的 00–08 小时桶 seed。