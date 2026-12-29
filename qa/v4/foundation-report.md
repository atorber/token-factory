# V4.0 基础骨架 + 统一隔离 Mock 引擎 · 交付证据

日期：2026-12-29 · 分支/工作区：`main` 工作区（不 push）

## 1. 构建与预览

- 构建：`cd web && npm run build:v4` → `tsc -b && vite build --config vite.v4.config.ts` 通过；产物 `web/dist-v4/`（不提交，已本地 `.git/info/exclude` 忽略）。
- 预览：`nohup ./node_modules/.bin/vite preview --config vite.v4.config.ts --port 18390 --strictPort`（PID 见回报，监听 `127.0.0.1:18390`）。
- 直达校验（curl）：`/overview`、`/`、`/production/ledger`、未知路径均返回 200（History API fallback 到 `v4.html`，未知路径在 V4 内显示可恢复提示）。

## 2. 自动化冒烟与自检

脚本：`qa/v4/smoke-foundation.mjs`（真实 headless Chrome + CDP，使用独立端口 9437；`TF_BASE=http://127.0.0.1:18390 node qa/v4/smoke-foundation.mjs`）。

覆盖并通过项：
- `/` 重定向 `/overview`；默认 `ops` 场景；顶栏工厂名“杭州一厂”、`模拟环境`、模拟时间。
- `window.__v4SelfCheck()` **22/22 通过**（见下表）。
- 31 个页面路由直达可达、非空、无渲染异常。
- 未知路由 V4 提示并可返回总览。
- 权限：查看者隐藏操作日志/用户管理且直达显示无权限；操作员可看操作日志、不可进用户管理。
- 演示控制：场景切换（fresh 空厂投建指引 / ops 重置确认）、重置仅当前场景、`+1 小时` 到 09:00、`故障注入`（L02：有效产能 100k/20k、轮询仅 L01、产生告警）、`恢复故障`（产能恢复、告警自动已恢复）、角色下拉切换、⌘K 搜索菜单与对象。
- 刷新后保留路由、场景、时钟与故障记录。
- 无 `/api`、`/v1`、`/healthz` 请求；无 console/page error。

自检项（`mock/selfcheck.ts`，通过 `window.__v4SelfCheck()` 运行，自检前快照存储并在结束后恢复用户进度）：
1. ops 独立存储键与 active-scenario 键。
2. fresh 重置不影响 ops 数据；非当前场景重置被阻止。
3. ops seed：5 节点 40 卡、部署率 80%、08:00。
4. AS03 已入 K02/G02 且空闲无占用（G02 成员含 AS03、关联 L02、整机排他规则），可被 L02 扩容选中。
5. 容量：L01 100k/20k、L02 80k/16k、PL01 180k/36k。
6. 小时成本速率：总 310 = 生产 260 + 闲置 50；卡时 40 = 生产 32 + 闲置 8。
7. C01 全天 80k/16k；C02 需求 09:00–18:00 1,440 RPM × 5,000/1,000 → 120k/24k。
8. C02 评估：08:00 剩余 100k/20k，需求缺口 20k/4k，无已保障缺口。
9. L02 扩产预热：AS03 占用，有效产能仍 80k/16k。
10. L02 联验：120k/24k，全线 220k/44k；小时成本 310 全为生产、闲置 0。
11. C02 复评可确认并确认：08:00 保障 80k/16k；09:00 保障 200k/40k、剩余 20k/4k；预留记录含“已预留，网关未启用客户优先调度”。
12. L02 整线故障：有效 100k/20k、保障 200k/40k、缺口 100k/20k、剩余 0、轮询仅 L01、告警待确认、成本生产 160/故障 150、风险项含保障缺口。
13. 恢复前禁止关闭告警；恢复后自动已恢复、空原因被阻止、填写原因关闭、故障时段保留（可查）。
14. 推进 18:00：C02 到期，保障 80k/16k、有效 220k/44k、剩余 140k/28k；AS03 仍占用，生产 310、闲置 0。
15. 独立成本对照：08:00–09:00 1 亿 Token（输入 6,000 万/命中 3,600 万/输出 4,000 万）、卡时 40/32/8、成本 260/310、单位成本 2.60/3.10、总览当前小时口径一致。
16. 零处理量：费用 260/310 保留、单位成本为空。
17. 总览聚合：今日/近 7 日/近 30 日/自定义窗口非空且口径一致。
18. fresh 空态：无工厂/节点/模型/产线/客户/请求；机型目录 ≥2；投建指引 9 步；总览 `empty` 且产能/处理量 0。
19. 模拟调用：输入 1,000 / 命中 600 / 输出 200 → 处理量 1,200、未命中 400；统计增量正确；重看不增加处理量；审计记录操作员“李操作”结果成功。
20. 权限：查看者写/`tx` 被拒、日志为空；操作员仅本人日志；管理员管理用户；查看者演示控制可用。
21. 刷新持久化：推进时钟、场景切换、`reloadFromStorage` 保留时钟/序号/角色。
22. 非 `tf-v4:` 存储键（含 V3）前后一致。

## 3. 实际可用 `data-testid`

- 顶栏：`factory-name`、`env-badge`、`sim-clock`、`scenario-fresh`、`scenario-ops`、`role-select`、`advance-clock`、`inject-fault`、`recover-fault`（有活动故障时显示）、`demo-reset`、`alert-bell`、`global-search`、`profile-button`、`demo-notice`、`alert-panel`、`profile-modal`。
- 重置确认：`demo-reset` → `demo-reset-modal` → `demo-reset-confirm` / `demo-reset-cancel`。
- 侧栏/导航：`v4-sidebar`、`open-sidebar`、`nav-group-<groupId>`（overview/compute/models/production/scheduling/monitoring/analytics/system）、`nav-group-toggle-<groupId>`、`nav-item-<pageId>`（如 `nav-item-overview`、`nav-item-system-audit`）。
- 搜索：`command-palette`、`search-input`、`search-result-<n>`。
- 页面：`v4-content`、`page-P02` … `page-P31`、`overview-fresh`/`overview-ops`、`fresh-step-1..9`；错误/恢复：`page-error`、`page-error-home`、`page-no-permission`、`no-permission-home`、`page-not-found`、`not-found-home`。

## 4. `window.__v4` / `window.__v4SelfCheck`

`window.__v4 = { version, getState, getScenario, switchScenario, resetScenario, reloadFromStorage, advanceClock, setClock, getRole, setRole, injectFault, recoverFault, restoreLine, setFaultInjection, actions, selectors, call, tx, storageKeys }`。
`selectors` 为纯函数：`selectors.ledgerAt(getState(), 'PL01', iso)`、`selectors.overviewSummary(getState(), 'today')`、`selectors.costForWindow`、`selectors.unitCostsForWindow`、`selectors.riskItems`、`selectors.searchObjects` 等。
`actions` 已绑定当前 store：`actions.expandLine('L02')`、`actions.validateLine('L02')`、`actions.confirmDemand('D-C02')`、`actions.closeAlert(id, reason)`、`actions.call('C02','PL01')`。
`window.__v4SelfCheck()` → `{ ok, total, passed, failed, finishedAt, results }`。

## 5. 域模块 stub 清单（交接）

- `mock/compute.ts`：`computeSelectors` + `registerCenter/createFactory/registerNode/assignNodeToFactory/takeOverNode/createCluster/createGroup`。
- `mock/models.ts`：`modelsSelectors` + `addModel/addImage/addRecipe/addQaRecord/publishStandardBaseline`。
- `mock/production.ts`：`productionSelectors` + `createCustomer/createDemand/evaluateDemand/confirmDemand/expandLine`（同集群/同机型/已分组且在产线资源组范围内/空闲整机排他）/`validateLine` + `convertDemandSpec`（五类折算）。
- `mock/scheduling.ts`：`schedulingSelectors`（可用目标受故障/健康/绑定过滤）+ `call/callSimulated`（轮询/加权/指定；写入请求、尝试与当前小时用量桶）。
- `mock/ops.ts`：`opsSelectors` + `ackAlert/closeAlert/toggleAlertRule/injectL02Fault/recoverL02Fault`。
- `mock/system.ts`：`systemSelectors`（含按角色过滤日志）+ `updateFactorySettings/setUserStatus/setUserRole`（admin）。
- 详见 `web/src/v4/mock/API.md`。

## 6. 已知缺口与留给各 Track 的事项（不阻塞）

- P01 仅占位 stub（基础指标 + 投建指引 + 风险列表）；趋势图、资源环形图、产品线下钻与整体视觉精修由 gg 负责。
- P02–P31 为可路由、非空占位 stub；业务视图与交互由各归属 Track 在各自页面目录与域文件实现。
- fresh 步骤 1–9 的完整动作链（登记/接管/建群/划组/配方送评/建线/建产品线/发布策略/首笔调用）仅提供基础 action 与调度调用；建产品线、建生产线、策略发布等完整动作由对应 Track 补齐。
- 实时可持续产能 `R`、实时保障风险缺口、分离部署 P/D 联合瓶颈、5 类成本中的评测/维护/待核对细分、监控时间桶切换、告警重复合并等高级规则未在基线实现，选择器预留字段与提示（`realtimeGapNote` 等）。
- 场景切换前未保存表单提示已预留 `window.__v4Dirty = true` 约定（Topbar 会 `confirm`），基线页面尚无表单。
- `web/dist-v4/` 为构建产物（运行 18390 预览所需），未提交；通过本地 `.git/info/exclude` 忽略，未改动仓库 `.gitignore`。