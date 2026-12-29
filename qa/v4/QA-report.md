# V4.0 最终集成验收报告（Phase 2B2）

- 验收日期：2026-12-29
- 验收方式：真实 headless Chrome + 18390 预览（最终构建）；隔离 Mock，无任何 `/api`、`/v1`、`/healthz` 请求。
- 最终 main 提交链：
  - `e864dca` qa(v4): phase2b1 integration evidence (compute-models + monitoring-analytics)
  - `df2ada5` merge(v4): integrate production and scheduling tracks (feat/v4-prod-sched 534405b)
  - `3c091f5` fix(v4): align live usage window semantics and final integration assertions
  - 本报告所在证据提交（`qa(v4): final integration acceptance, screenshots and report`，最终 HEAD 见 `git log -1`）

## 1. 合入范围与冲突

| 分支 | 提交 | 合并提交 | 冲突 | 文件数 | 范围 |
| --- | --- | --- | --- | ---: | --- |
| `feat/v4-prod-sched` | `534405b` | `df2ada5` | 无（ort 自动合并） | 28（另含合并基线已合入的 P10–P17/mock 归属文件） | `web/src/v4/mock/production.ts`、`mock/scheduling.ts`、`pages/production/**`、`pages/scheduling/**`、`qa/v4/cc/**` |

- 合并前核对 `git diff --stat main...feat/v4-prod-sched` 仅归属文件，未触碰共享 store/types/seed/core/index/selfcheck/App/router/nav/registry/shell/components/styles。
- 合入后构建：`cd web && npm run build:v4` 通过，产物 `dist-v4/assets/v4-BIdVxXfB.js`、`dist-v4/assets/v4-B0_yegxn.css`（tsc -b + vite build 成功）。
- 最终共享/装配最小修复（`3c091f5`）：
  1. `web/src/v4/mock/selfcheck.ts`：按 cc 新语义改写「ops 模拟调用」项——不再手动 tx 标记 live；断言 `scheduling.call` 直接写入独立 `live:true` 增量桶（1,000/600/200 → 1,200/未命中 400），种子 `USE-20261229-08-L01` 08:00 仍未 realized，`hourlyBucketsInRange` 仍 8 槽不含 08–09；推进 09:00 后 08–09=100,001,200/6,001、今日 900,001,200/54,001、9 槽；保留请求唯一/重看不增/审计断言。
  2. `web/src/v4/mock/ops.ts`：`usageRecordsInWindow` 对齐 shared core 的 live 口径（live 桶立即可计入、右端可等于窗口 end；非 live 仍需 bucketEnd ≤ 时钟），修复 fresh 08:00 模拟调用在 P24/P28（及 P25 等分析/监控选择器）中不可见的跨 Track 口径缺口。
  3. `qa/v4/gg/verify-overview.mjs`：在 `validateLine('L02')` 与 `confirmDemand('D-C02')` 之间补 `evaluateDemand('D-C02')`，对齐生产 Track「复评确认」契约（1 行断言流调整，不改业务语义）。

## 2. 自检与各冒烟脚本结果

| 项目 | 端口 | 结果 |
| --- | --- | --- |
| `window.__v4SelfCheck()` | 18390 / 18396 / 18390 spotcheck | **30/30**，failed=0 |
| `qa/v4/smoke-foundation.mjs` | 18390 | **27/27**（31 页可达、无 console/page error、无 `/api|/v1|/healthz`） |
| `qa/v4/gg/verify-overview.mjs` | 18390 | **18/18** |
| `qa/v4/compute-models/browser.mjs` | 18396（临时） | **PASS**（P02–P09、fresh steps 1–5、ops domain checks、no /api；输出 selfcheck 30/30） |
| `qa/v4/monitoring-analytics/run.mjs` | 18396（临时） | **60/60** |
| `qa/v4/cc/smoke-domain.mjs` | 18396（临时） | **31/31** |
| `qa/v4/cc/smoke-ui.mjs` | 18396（临时） | **52/52** |
| `qa/v4/system/browser.mjs` | 18396（临时） | **P29–P31 通过**（self-check + 权限/日志/撤权 + 窄屏） |
| `qa/v4/acceptance-mainline.mjs`（新增） | 18390 | **57/57** |
| 最终 18390 页面抽查（P01/P11/P13/P14/P15/P17/P23/P27） | 18390 | **17/17**（全部非 stub、可见非空、无 console/page error、无后端请求、无横向溢出） |

所有临时端口服务器（18396）已停止；18390（PID 59146）与 18290（PID 38487）保持监听；18390 `/overview` = HTTP 200。

## 3. 端到端主线结果（18390，真实 UI 点击 + `__v4` 校验数值）

脚本：`qa/v4/acceptance-mainline.mjs`（57/57），截图写入 `qa/v4/screenshots/`，详细结果见 `qa/v4/screenshots/acceptance-mainline-result.json`。

### A. 06 ops 日常运营主线 — 全部通过

- 08:00 基线 P01：8.00 亿 / 8 个已实现小时桶（00–07，覆盖 8/8，不含 08–09）；40 卡 / 已部署 32 / 空闲 8；生产 ¥2,080 / 总租 ¥2,480；单位 ¥2.60 / 综合 ¥3.10；费率 ¥260/时另标；缺口条仅「未满足需求客户（1）：青禾智能」；待办 1 客户。
- P13 D-C02（120k/24k）：08:00 E=180k/36k、G=80k/16k、剩余 100k/20k、缺口 20k/4k → 缺口入口进 P11 自动选中 L02/AS03 → 扩容预热（AS03 占用，有效不变 180k/36k）→ 联验通过（L02 120k/24k、全线 220k/44k、小时生产 310 / 闲置 0）→ 回 P13 复评确认（弹窗含网关边界提示“……已预留，网关未启用客户优先调度；基础网关不执行客户级抢占、优先调度或严格吞吐兜底……”，未勾选不可提交；08:00 G=80k/16k，09:00 G=200k/40k、剩余 20k/4k）。
- 推进 09:00：P01 9.00 亿 / 9 槽、生产 ¥2,390 / 总租 ¥2,790、单位 ¥2.66 / ¥3.10、费率 ¥310/时；P14 09:00 窗 E=220k/44k、G=200k/40k、剩余 20k/4k；P27 小时成本生产 310 / 闲置 0 / 总 310。
- 注入 L02 整线故障（09:00）：E=100k/20k、G=200k/40k、缺口 100k/20k、剩余 0；P01 banner「已保障客户（2）：星河云科技、青禾智能」与待办 2 客户一致；P23 告警待确认（严重）；P15/P16 仅 L01 可选（L02 已摘除/健康检查同步）；P15 模拟调用走 L01（1,000/600/200 → 1,200/未命中 400，返回追踪号 TR-…），P17 追踪显示实例/v1/轮询调度依据；P27 故障期生产 160 + 故障 150 = 310；P21/P14 有效台账缺口 100k/20k 与实时风险 R 待评估分列。
- 推进 10:00 并恢复复验：E=220k/44k、缺口 0、剩余 20k/4k；告警自动已恢复；空原因关闭被阻（弹窗提示必填原因，状态保持已恢复），填写原因关闭成功并记录处置结论；P14 09:00–10:00 故障窗口可查（缺口 100k/20k，R 待评估）。
- 推进 18:00：C02 到期 G=80k/16k、剩余 140k/28k；AS03 仍占用计租（生产 310 / 闲置 0），不自动缩容。
- 独立成本对照：08:00 时种子 08–09 不提前计入（08–09 窗 0，趋势 8 槽）；09:00 显式 08:00–09:00：1 亿 Token（输入 60,000,000 / 命中 36,000,000 / 输出 40,000,000，6,000 请求）、40 卡时 = 生产 32 + 闲置 8、生产 260 / 总 310、单位 2.60 / 3.10；零处理量窗口费用保留 260/310、单位成本 null。
- 场景独立 / 刷新 / 存储：切 fresh 并重置不影响 ops 进度；ops 重置不影响 fresh（fresh 时钟与已建中心保留）；刷新保留路由 `/monitoring/alerts`、场景 ops、时钟 09:00、故障/告警进度；旧 V3 存储键哨兵不变、V4 存储键完整；390 窄屏无横向溢出。

### B. 06 fresh 从零建厂到首笔调用 — 全部通过

- 步骤 1–5：中心 DC01 / 工厂 F01 / 2×H800（16 卡）/ 工厂分配 / 接管 / 集群 K01 / 资源组 G01 / 文本模型 MV01 / 权重 BF16 / H800 镜像 vLLM 0.7.2 CUDA 12.4 / 混合配方 R01（1 台 × 8 卡）/ QA-01 标准基线 50,000 / 10,000 命中 60% 全部完成（对应真实 UI 表单流程另由 `qa/v4/compute-models/browser.mjs` 在临时端口全量验证）。
- 步骤 6–7：P11 五步建线向导部署 L01 → 1 台占用 1 台空闲、有效 50k/10k、未关联产品线；P10 建 PL01 待投产（未接入前产品线有效产能 0）→ 接入 L01 准入通过 → P16 发布轮询策略 v1（目标 L01）→ 启用 PL01，有效 50,000/10,000。
- 步骤 8–9：P12 建客户 C01 → P15 选 C01/PL01 模拟调用 1,000/600/200 → 处理量 1,200/未命中 400 返回追踪号 TR-…；live 独立桶 08:00 即时可见（08–09 窗 1,200 / 1 请求，今日 1,200，调用前 0）；P17 追踪详情显示实例/v1/轮询调度依据/1,200/未命中 400，客户交付视图仅确认 1,200；重看不增；P24/P28 核对输入 1,000 / 命中 600 / 输出 200 / 处理量 1,200 / 命中率 60%；推进 09:00 后仍 1,200（请求 1，不重复计入）。

## 4. 截图索引（`qa/v4/screenshots/`）

主线验收截图（由 `acceptance-mainline.mjs` 在最终 18390 重截）：

- `P01-ops-1440.png` — P01 ops 08:00 基线 1440×900 首屏
- `P01-ops-fault-1440.png` — P01 ops 09:00 L02 故障（已保障客户 2 / 缺口条）
- `P01-fresh-1440.png` — P01 fresh 空厂 9 步投建指引
- `P01-ops-390.png` — P01 ops 390×844 窄屏
- `P13-demand-gap.png` — P13 D-C02 缺口 20,000 / 4,000 与去扩产入口
- `P11-AS03-scale-preview.png` — P11 AS03 扩容预览（自动选中 L02/AS03）
- `P10-fresh-enabled.png` — P10 fresh 启用 PL01 → 有效 50,000/10,000
- `P14-0900.png` — P14 09:00 窗口 E=220k/44k、G=200k/40k、剩余 20k/4k
- `P14-fault-window.png` — P14 09:00–10:00 故障窗口（缺口 100k/20k，R 待评估）
- `P15-gateway-fault.png` — P15 故障期仅 L01 可接流与模拟调用结果
- `P15-fresh-first-call.png` — P15 fresh 首笔模拟调用与追踪号
- `P16-policies-ops.png` — P16 策略（ops）
- `P17-trace-fault.png` — P17 故障期调用追踪（L01 / v1 / 轮询）
- `P17-trace-fresh.png` — P17 fresh 首笔调用追踪（v1 / 轮询 / 1,200）
- `P23-alerts-fault.png` — P23 L02 整线故障告警（严重 · 待确认）
- `P23-alert-center.png` — P23 告警中心（Track 存档）
- `P24-fresh-first-call.png` — P24 fresh 首笔调用（1,000/600/200/1,200/60%）
- `P28-fresh-first-call.png` — P28 fresh 首笔调用客户分析
- `P27-cost-ops-0900.png` — P27 09:00 小时成本 310（生产 310 / 闲置 0）
- `P27-cost-fault.png` — P27 故障期 160 + 150 = 310
- `P27-cost-analytics.png` — P27 成本分析（Track 存档）
- 其余 Track 存档归档：`P01-overview-review-fixes-1440.png`、`P10-products-ops.png`、`P11-lines-ops.png`、`P11-lines-after-validate.png`、`P12-customers-ops.png`、`P13-demands-ops.png`、`P14-ledger-ops.png`、`P15-gateway-ops.png`、`P15-fault-result.png`、`P17-requests-ops.png`、`P17-trace-ops.png`、`P18-compute-monitor.png`、`P21-product-monitor-fault.png`、`P28-customer-analytics.png`
- `acceptance-mainline-result.json` — 57 项逐条结果

其他证据：
- `qa/v4/integration/phase2b2-spotcheck-evidence.json` — 最终 18390 八页抽查（17/17）
- `qa/v4/integration/phase2b1-*.png|json` — Phase 2B1 证据
- `qa/v4/cc/screenshots/*`、`qa/v4/monitoring-analytics/screenshots/*` — Track 原始截图

## 5. 红线核对

- `data/state.json`：mtime `1798384253`（Dec 27 23:10:53 2026）、sha256 `27a185002208950c4e97835e0f98231e80f5d4fb209d9516f94668fba5085bcf`，全程未变。
- V3 既有文件 / `web/dist-v3` / `backend` / `docs` / `prototypes`：`git diff --name-only e864dca..HEAD` 为 0 改动。
- 18290 仍监听（PID 38487）；18390（PID 59146）监听且 `/overview` HTTP 200，服务最终构建 `v4-BIdVxXfB.js` / `v4-B0_yegxn.css`；临时端口 18396 已停止。
- 未 push；未删除 worktree（`git worktree list` 13 条不变）；`feat/v4-prod-sched` 未被改动/删除，已合并进 main（534405b）。
- 工作区提交后干净。

## 6. 后续闭环与剩余 MVP 限制项（2026-12-30 更新）

### 已在本轮补齐并验证（提交 `8c45741` 及本次 Batch 2）
- **P09 标准基线生效窗联动共享产能与台账/分析**：`core.ts` 新增 `lineBaselineAt` / `baselineMarkTimes`，`productLineLedger` 与 `ops.ts` `capacityIntegral` 均按基线生效/过期时点切窗，时间窗切换后 `productLineCapacityAt` 实时生效。
- **最小完整单元单卡降级**：`core.ts` `nodeLossFraction` 按配方 `cardsPerNode` / `nodesPerInstance` 计算单卡故障折算损失，整机/跨机实例任一卡故障整机不可用。
- **域准入与心跳过期联动 P11 建线/扩容**：`production.ts` 已接入 `computeSelectors.eligibility`（覆盖 Agent 15 分钟心跳过期、租期、健康卡数/显存、集群初始化状态、资源组角色）；修复 `P11.tsx` `expandLine` 透传 `role` 与 `P13.tsx` `goEntry` 支持 `confirm` 入口；修复多日每日需求窗口在台账中的跨日重叠计算。
- **节点租价变更与历史分段计费**：`core.ts`（`nodePriceChanges` / `hourlyPriceAt` / `costForWindow` 切段）、`compute.ts`（`changeNodePrice` + `leaseSegments` 按价切段）与 `P02.tsx`（详情弹窗「修改租价」及「单价」列），禁止回溯改写历史时段。
- **产品线全部关联产线失效告警**：`store.ts` `syncProductLineAvailabilityAlerts` 在已启用产品线全部关联产线失效时自动生成紧急 `R-GW-NO-TARGET` 告警，恢复任一产线后自动恢复，且单线故障不误触发。
- **04 高级供需规则页面控件**：`P13.tsx` 增加 `supplyKey` 物理供给去重输入与展示；`P14.tsx` 全厂表支持点击切换产品线并增加「共享传输预算（04 规则）」配置控件；`P11.tsx` 成本 Tab 增加「联合可行点（04 规则 · 防拼峰）」配置控件。
- **分离部署 P/D 角色同步与 KV 传输瓶颈上限**：`production.ts` 新增 `syncSeparatedRoles` 与 `setLineTransportLimit`，`validateLine` 对超出传输上限的 P/D 目标规模抛出瓶颈错误并支持 `rejectLinePending` 仅回收本次新增占用。
- 新增定向脚本 `qa/v4/smoke-batch2.mjs`：**8/8 passed**；全量 8 套回归脚本（`smoke-foundation` 27/27、`__v4SelfCheck` 30/30、`verify-overview` 18/18、`monitoring-analytics` 60/60、`cc/smoke-domain` 31/31、`cc/smoke-ui` 52/52、`compute-models/browser` PASS、`system/browser` PASS、`acceptance-mainline` 57/57）全部通过。

### 仍保留的 MVP 边界限制
1. **实时可持续产能 `R` 未建模**：台账（P14）、产品线监控（P21）与分析页统一按有效台账口径 `E` 展示，`R` 与实时风险缺口显示「待评估」并分列（不以未知作零推导，且契约测试要求默认 `ops` 保持 `realtimeRiskGap === null`）。
2. **预置场景仍为混合部署**：`ops` / `fresh` 种子产线未预置分离部署配方与自动续跳的心跳模拟器（可手动通过 `setLineTransportLimit` 与分离配方验证规则）。
3. **历史日仅有工厂级整日汇总**：`history.daily` 不含分时桶与产线/客户级拆分，缺测诚实显示「—」不零填充；跨场景/跨机型/跨配方分析仅提示口径差异，不做等效算力换算。
4. **纯前端隔离 Mock 与演示权限模型**：全部状态存于浏览器 `localStorage`（`tf-v4:*`），无后端 `/api`、无真机 GPU/SSH、无性能压测；演示角色映射为同工厂首个有效账号（非真实多用户登录）；未实现刷新后滚动条位置恢复。
5. **共享权限与审计状态**：`eff5b92` 已修复撤权/停用写拒绝、写前身份捕获与审计写入前脱敏（以本报告与最终代码为准）。