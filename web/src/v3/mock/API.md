# V3.0 Mock 引擎 API（`web/src/v3/mock/**`）

> 面向 6 个页面 Track 的稳定契约。所有状态为纯 JSON，持久化到独立命名空间 `tf.v3.mock.v1.*`；**不调用任何 `/api`、`/v1`、`/healthz` 或后端**，不需要登录，不读写旧应用 key。

## 1. 快速开始

```ts
import { useV3Store, actions, selectors } from '../../mock'; // Track 页面目录中相对路径按实际层级调整
// 或 import { useV3, useV3Store, actions, selectors, tx } from '../../mock/store';

function MyPage({ navigate, notify, query }: PageProps) {
  const { state, identity, identityInfo, actions, selectors, tx } = useV3Store();
  // 读取：selectors.computeServiceCapacity(state, 'S01')
  // 写入：actions.scaleLine({ lineId: 'L02', addNodeIds: ['AS-03'] })
  // 或：const res = actions.simulateCall({ appId: 'A03', serviceId: 'S01', requestNo: 'REQ-1' });
  // if (!res.ok) notify(res.error!, 'err');
  return <div className="v3-page" data-testid="page-P12">…</div>;
}
```

- `useV3(): V3State` — 返回当前场景状态；任何 action / `tx` / 时钟推进 / 场景切换 / 重置后经 `useSyncExternalStore` 即时重渲染所有订阅页面。
- `useV3Store()` — 返回 `{ state, scenario, identity, identityInfo, identityEpoch, actions, call, selectors, tx, setIdentity, switchScenario, resetScenario, guideVisit }`。
- `useV3Snapshot()` — 返回 `{ state, scenario, identity, identityEpoch }`。
- `actions` — 所有内置动作的对象，每个方法接收 payload，返回 `ActionResult`（`{ ok, error?, code?, data? }`）。
- `call(name, payload?)` — 与 `actions[name]` 等价的函数式入口。
- **失败语义**：任何动作失败时保留原状态（仅追加一条 `result: 'fail'` 的脱敏审计），并返回 `{ ok:false, error, code }`；重复提交/幂等动作返回 `ok:true` 并带 `data.idempotent === true` 或 `data.unchanged === true`。
- **动作执行流程**（`store.ts`）：`deepClone(当前状态) → 动作函数 → reconcileState(派生维护) → 持久化当前场景 → 通知订阅者`。成功后再 `useMemo` 派生 selector 自动反映到所有页面。

## 2. 持久化与场景

| localStorage key | 内容 |
|---|---|
| `tf.v3.mock.v1.scenario.ops` | 日常运营场景完整状态 JSON |
| `tf.v3.mock.v1.scenario.fresh` | 从零建厂场景完整状态 JSON |
| `tf.v3.mock.v1.active` | 当前场景 `'ops'` / `'fresh'`；默认 `ops`，之后保留 |
| `tf.v3.mock.v1.identity` | 演示身份 `'operator'` / `'appowner'`（默认 operator） |

- 未找到时使用 seed；解析失败/结构校验失败时回退 seed 并写入 `persistWarning`，App 启动时通过 `consumePersistWarning()` 以 toast 提示。
- 每个成功动作立即持久化当前场景；重置仅重置当前场景（清空新增对象、请求、告警、任务、审计与故障开关，时钟回到该场景 seed），不清 `active`，不影响另一场景。
- 切换场景保留各场景进度，身份不随场景重置。
- `resetScenario()` 回到 `createSeed(getScenario())`。

## 3. 状态结构（`types.ts` → `V3State`）

顶层字段（全部纯数据）：

| 字段 | 说明 |
|---|---|
| `version` / `scenario` / `clock` | `version: 1`；`clock` 为 Asia/Shanghai ISO（如 `2027-01-02T08:00:00+08:00`） |
| `factory` | 唯一工厂 `F01 杭州一厂`（fresh 为 `null`，建厂后生成唯一池含义） |
| `centers` / `nodes` | 算力中心与节点（`factoryId / clusterId / groupId` 归属、租期、`hourlyRate`、健康/隔离标签、`history`） |
| `clusters` / `groups` | 集群（同厂同型号，`status: planned/initializing/ready/failed/maintenance/destroyed`）与资源组 |
| `models` / `recipes` / `baselines` / `recipeTemplates` | 模型含 `versions`（`pending/valid/invalid/disabled`）；配方含 `source/topology/roleSpec/inference/status/baselineId`；基线含测试规模、输入/命中/输出、状态 `draft/published/replaced/disabled`；模板库在 fresh 也保留（R01/R04 模板） |
| `lines` | 产线：固定模型版本/配方/基线快照/集群/拓扑/节点分配/端点/`serviceId`/`pendingScale`/`failure`/`scaleHistory` |
| `services` | 模型服务：调用标识、`modelId/versionId`、`lineIds`、`status`、`policy{type,weights,pinnedLineId,version}`、`gatewayUrl` |
| `policyVersions` | 策略版本快照历史；新请求记录新 `version`，历史请求保留原值 |
| `apps` / `grants` / `guarantees` | 应用与 Key（`keys[]`，`value` 仅用于模拟网关校验，展示/审计自动脱敏为尾号）；授权 `app×service`（模式、限流、借用许可、有效期）；保障记录（时段、双维量、`demandId`、`allowBorrow`、状态） |
| `demands` | 生产需求（模式、双维量、时窗、`status`、`evalResult` 逐窗评估、`guaranteeId`、`version`） |
| `requests` | 请求记录（含拒绝事件、样本汇总、追踪号、策略版本、路由依据、用量、延迟、并发区间由 `timestamp+durationMs` 推导） |
| `occupancy` | `{nodeId, lineId, role, start, end|null}`：节点整机占用段；无活动段=闲置；`end` 在释放/下线/清理时闭合 |
| `lineBindings` | `{lineId, serviceId, from, to|null}`：产线服务归属时间切段，用于成本归属（切段时未绑定=待归属部署成本） |
| `realtimeUsage` | 应用实时用量快照（A01: `20000/4000`；`guaranteeRecover` 开启时为 `42000/8400`），用于可借上限 |
| `borrows` | 借用记录（借出方、借入方、量、`active/reclaiming/returned`） |
| `faults` | 演示开关：`l02Fault / weightUnreachable / warmupFail / endpointFail / guaranteeRecover` |
| `alerts` / `tasks` / `audit` | 告警、模拟任务（步骤）、操作日志（脱敏前后值、任务号、失败原因；保留最近 600 条） |
| `users` | 用户/角色/范围/状态（保护最后一位有效管理员） |
| `usageDays` | 昨日汇总底稿 `2027-01-01` 四行明细（单位 Token，1 亿 = 1e8） |
| `deviceCatalog` / `formExamples` | 机型字典与表单示例（fresh 可用“一键填入样例”） |
| `settings` / `config` | 工厂时区/网关/锁定状态；`extensionEfficiency=1`（模拟假设）、默认样例请求 `1000/700/200` |
| `guide` | 导览 `{open, dismissed, completed}` |
| `routeCursors` / `seq` | 策略稳定顺序游标与 ID 序号 |

> `seed.ts` 导出 `createSeed('ops'|'fresh')`、`deepClone`。fresh 仅含身份、机型字典、R01/R04 配方模板、表单示例，其余为空，时钟同为 `2027-01-02 08:00`。

## 4. 内置 Action（`actions.<name>(payload)` / `call(name, payload)`）

所有动作：输入校验、失败保留原状态、写脱敏审计（`audit` 数组）、成功自动 `reconcileState`。

### 4.1 演示 / 时钟 / 故障

| Action | payload | 说明 |
|---|---|---|
| `advanceClock` | `{minutes}` | 正整数分钟；推进后自动结算跨窗成本、到期保障释放、借用回收归还、缺口/租期告警；不可倒退 |
| `jumpClock` | `{target:'09:00'\|'18:00'}` | 跳到今日目标时刻；已过则返回 `BACKWARD` 错误 |
| `setFault` | `{fault:'l02Fault'\|'weightUnreachable'\|'warmupFail'\|'endpointFail'\|'guaranteeRecover', on:boolean}` | 演示开关（详见 §7） |
| `injectL02Fault` / `recoverL02` | `{}` | 注入 L02 故障 / 恢复 L02（复检恢复，告警记 `recoveredAt` + 任务完成） |
| `setGuide` | `{open?, dismissed?, manualClosedScript?, completed?}` | 演示指引折叠/关闭/恢复 |
| `guideVisit(path)`（store 函数，非 action） | `path` | 访问 `/overview`、`/capacity/ledger` 自动勾选访问类步骤（不写审计） |

场景：`switchScenario('ops'|'fresh')`、`resetScenario()`、`setIdentity('operator'|'appowner')` 在 `store.ts` 导出（App 壳使用）。

### 4.2 算力中心 / 工厂 / 节点 / 集群 / 资源组

| Action | payload | 校验/结果 |
|---|---|---|
| `registerCenter` | `{name, code?, region?, room?, operator?}` | 名称/编码唯一；code 缺省 `DC0x` |
| `updateCenter` | `{centerId, patch}` | 修改基本信息 |
| `createFactory` | `{name, code?, centerId, owner?, timezone?, gatewayUrl?}` | 单厂模式；中心须存在且无厂；新建 F01 并锁定归属前状态；仅支持 Asia/Shanghai |
| `updateFactorySettings` | `{name?, code?, owner?, centerId?, timezone?, gatewayUrl?, factoryNote?}` | 已投产（`ownershipLocked/timezoneLocked`）保护归属中心与时区 |
| `registerNodes` | `{centerId?, nodes?: NodeInput[]}` 或单节点字段 | 单/批；整批原子校验，逐行错误文本（重号、IP 重复、机型不在字典、租期非法） |
| `allocateNodes` | `{nodeIds, factoryId?}` | 必须已建厂；拒绝已分配/租约不覆盖/故障隔离；记 `assignedAt` |
| `reclaimNodes` | `{nodeIds}` | 拒绝仍被产线占用、仍在集群/资源组的节点 |
| `isolateNode` | `{nodeId, isolated?, note?}` | 隔离/复检；占用中拒绝隔离 |
| `createCluster` | `{name?, nodeIds, envTemplate?, autoInit?, vendor?, model?}` | 同厂同型号；拒绝异构/已占用/已在集群；默认立即模拟初始化并置 `ready`（`autoInit:false` 为 planned）；id 按型号自动 `K-NV`/`K-AS` |
| `initCluster` / `retryClusterInit` | `{clusterId}` | 模拟初始化任务，已就绪幂等返回 |
| `addClusterMembers` / `removeClusterMember` | `{clusterId, nodeIds}` / `{clusterId, nodeId}` | 仅同厂同型号可加入；移除需无组/无占用并返回关联原因 |
| `destroyCluster` | `{clusterId}` | 有节点/资源组/未下线产线时拒绝 |
| `createGroup` | `{clusterId, name?, nodeIds?}` | 集群须就绪；节点同集群未入组未占用；id 缺省自动 `G-A…` |
| `renameGroup` | `{groupId, name}` | 同步更新节点与产线分配中的 `groupId` 引用 |
| `moveNodesToGroup` | `{nodeIds, groupId}` | 同集群、未占用；被占用给出关联产线 |
| `removeNodeFromGroup` | `{nodeId}` | 占用中拒绝 |
| `deleteGroup` | `{groupId}` | 有成员节点或关联产线时拒绝 |

### 4.3 模型 / 配方 / 基线

| Action | payload | 校验/结果 |
|---|---|---|
| `createModel` | `{name, provider?, params?, maxContext?, description?}` | 名称唯一；id `M0x` |
| `addModelVersion` | `{modelId, version, weightUri, format?, sizeGb?, precision?}` | 版本唯一；`pending` 待校验 |
| `editModelVersion` | `{modelId, versionId, weightUri?, format?, sizeGb?, precision?}` | 被已发布配方引用时拒绝修改；改后回到 `pending` |
| `validateModelVersion` | `{modelId, versionId}` | `ok:true` + `data:{status:'valid'\|'invalid', message}`；`weightUnreachable` 开关开启或地址非 `mock://weights/…` 时失败并给出可读原因，可改地址重校验 |
| `toggleModelVersion` | `{modelId, versionId, enabled}` | 被运行中产线引用时禁止停用 |
| `createRecipeFromTemplate` | `{templateId, modelId, versionId, name?}` | 复制模板生成 `pending_eval` 配方（无基线，不可直接投产） |
| `createRecipe` | `{name, modelId, versionId, vendor?, chipModel?, engine?, topology?, roleSpec?, inference?, description?}` | 引擎与机型兼容校验；上下文不超模型上限；`draft` |
| `copyRecipe` | `{recipeId, modelId?, versionId?, name?}` | 复制为新配方（`draft`、无基线，需独立 QA）；`selectors.compareRecipes(a,b)` 纯函数比较差异 |
| `submitRecipeEval` | `{recipeId}` | 需模型版本 `valid` 且引擎兼容 → `pending_eval` |
| `approveRecipe` | `{recipeId}` | 模拟评测通过 `pending_eval → approved` |
| `publishRecipe` | `{recipeId}` | **无有效已发布基线时拒绝** |
| `disableRecipe` | `{recipeId}` | `disabled`，产线失去资格（可用产能扣减并说明原因） |
| `reviseRecipe` | `{recipeId, patch?}` | 复制生成 `version+1` 的新配方（`draft`、无基线），旧版本保留 |
| `saveBaselineDraft` | `{recipeId, inputThroughput, hitRatePct, outputThroughput, testScale?, qualityResult?, reportRef?, testedBy?, testedAt?, loadConditions?, code?}` | 双维吞吐>0、命中率 0–100；测试规模与配方拓扑/单元一致；`draft` |
| `publishBaseline` / `replaceBaseline` | `{baselineId}` | 同配方版本仅一组有效基线：新基线发布时旧基线置 `replaced`（旧产线保留快照）；版本不一致/质量未过拒绝；自动将配方置 `published` 并更新 `baselineId` |
| `disableBaseline` | `{baselineId}` | 停用有效基线 → 配方 `approved` 待新基线；已投产线保留快照 |

### 4.4 生产需求 / 保障 / 借用

| Action | payload | 校验/结果 |
|---|---|---|
| `createDemand` | `{name, dept?, appId, modelId, versionId, serviceId, mode?, input, output, hitRatePct, startDate, endDate, dailyStart, dailyEnd, concurrency?, contextLen?, qualityNote?, status?}` | 服务固定模型版本须一致；双维量>0；时段合法；返回含需求号（重复提交沿用同一 `demandId` 由 UI 保存） |
| `evaluateDemand` | `{demandId}` | **只读不占资源**；按 04 逐窗（每日时段 + 保障边界）计算 `C/L_other/S/G`，写入 `evalResult`；`status → deliverable/gap` |
| `previewDemandChange(state, demandId, patch)`（纯函数，selector 同名暴露） | — | 变更前影响预览（替换本应用原保障后重算） |
| `changeDemand` | `{demandId, patch, expectedVersion?, commit?}` | 版本冲突 `CONFLICT`；已开通需求先扣旧再评新，**失败保留原保障**；成功整体更新保障+需求并版本+1 |
| `activateDemand` | `{demandId}` | 检查应用授权、重评可行；缺口时拒绝；**开通锁一次**（已开通幂等返回 `idempotent:true`，不重复写保障）；写入保障记录并保留原授权（A03 共享模式保留供窗口外使用） |
| `endDemand` | `{demandId}` | 释放关联保障，需求 `ended` |
| `releaseGuarantee` / `adjustGuarantee` | `{guaranteeId}` / `{guaranteeId, patch}` | 调整前排除自身重评，不可行拒绝并保留旧保障 |
| `createGuarantee` | `{appId, serviceId, input, output, hitRatePct?, dailyStart?, dailyEnd?, startDate?, endDate?, allowBorrow?}` | 需已有授权；超余量拒绝（`GAP`） |

### 4.5 产线

| Action | payload | 说明 |
|---|---|---|
| `createLine` | `{name?, modelId, versionId, recipeId, clusterId, topology?, assignments:[{nodeId, role?}], autoDeploy?}` | 校验：配方已发布且有有效基线、集群就绪同厂、节点同集群/已入组/空闲/健康/租期覆盖/型号匹配、角色完整；`autoDeploy` 默认 `true`（失败时仍返回 `ok:true` 且 `data.line.status='failed'`、`data.task.status='failed'`、`data.warning`，需清理后重试） |
| `deployLine` | `{lineId}` | 草稿/清理后的产线部署；失败产线需先清理 |
| `cleanupFailedDeployment` | `{lineId}` | 关闭失败/扩容新增占用段（计费至清理时刻），失败产线回到 `draft/stopped`，恢复原标准吞吐 |
| `retryDeployLine` | `{lineId}` | 开关未关时拒绝；重新校验并部署 |
| `scaleLine` | `{lineId, addNodeIds?, roles?, removeNodeIds?}` | 扩容：校验同集群空闲节点；`warmupFail/weightUnreachable` 时启动新节点占用、生成失败任务与 `pendingScale`（**原供给不变**），清理后重试；成功追加分配并重算标准/可用吞吐。分离线只加 D 时按 `min(P,D,KV,联测)` 规则不增产能。缩容：关闭占用段转闲置，角色不足时保持原分配 |
| `stopLine` / `startLine` / `restartLine` | `{lineId}` | 停止保留节点与占用（继续计费、可用=0）；启动/重启恢复 `running`（受故障开关约束） |
| `offlineLine` | `{lineId}` | 必须先摘除服务绑定与释放/迁移受影响保障；释放所有节点占用（转闲置计费）、置 `offline` |

### 4.6 模型服务 / 应用 / 授权 / Key / 调用

| Action | payload | 说明 |
|---|---|---|
| `createService` | `{name?, displayName?, callId?, modelId, versionId, description?, lineIds?}` | 调用标识唯一且小写合法；`draft`；初始策略 `capacity` v1 |
| `bindServiceLine` / `unbindServiceLine` | `{serviceId, lineId}` | 仅同模型版本、运行中、未绑其他服务的产线；一产线同一时刻至多归属一个服务；绑定/摘除写入 `lineBindings` 时间切段（成本按段归属） |
| `publishService` | `{serviceId}` | 至少一条同版本运行中健康端点产线；`enabled` |
| `toggleServiceStatus` | `{serviceId, enabled}` | 停用/启用（启用走 publish 校验） |
| `setServicePolicy` / `setPolicy` | `{serviceId, policy:{type, weights?, pinnedLineId?}}` | `round_robin / weighted / capacity / pinned`；加权权重须全为正整数；指定产线须属于服务；版本+1 并记录 `policyVersions`；新请求用新策略，历史保留原版本 |
| `previewPolicy`（亦可直接调用纯函数 `selectors.previewPolicy`） | `{serviceId, policy?}` | 策略预览/比例/异常提示（不落库） |
| `createApp` / `updateApp` / `toggleAppStatus` | `{name, dept?, owner?, ...}` 等 | 应用无成本字段 |
| `grantServiceAccess` | `{appId, serviceId, mode?, allowBorrow?, rpm?, tpm?, maxConcurrency?, validFrom?, validTo?, guarantee?}` | 授权唯一（重复拒绝）；服务须启用；带 `guarantee` 时校验余量并创建保障；A03 对 S01/S02 各自独立记录 |
| `updateGrant` | `{grantId, patch:{allowBorrow?, mode?, limits?, validTo?}}` | TPM 低于保障需求下限时冲突拒绝；借用许可同步保障记录 |
| `revokeGrant` | `{grantId? , appId?, serviceId?}` | 撤销并释放关联保障、将相关借用置 `reclaiming`；应用负责人权限动态失效 |
| `setBorrowPolicy` | `{grantId, allowBorrow}` | 仅保障授权可配置借用 |
| `issueApiKey` / `rotateApiKey` / `disableApiKey` | `{appId, name?}` / `{appId, keyId}` | 新 Key 存 `value`（`tf-demo-…`），审计自动只记前缀/尾号；轮换旧 Key 置 `rotated` |
| `simulateCall` | `{appId?, serviceId, key?, requestNo?, prompt?, inputTokens?, hitTokens?, outputTokens?, streaming?, streamInterrupted?}` | 统一网关模拟：Key → 应用状态 → 授权/有效期 → 服务启用 → RPM/TPM/并发限流 → 健康端点筛选 → 策略选线；返回 `ok:true` + `data:{request, accepted, deduplicated?, reason?}`（被拒绝也记录 `status:'rejected'` 事件与可读 `rejectCode/rejectReason`，无用量、不入成功率分母；同请求号去重；`streamInterrupted` 记 `failed` 并保留实际用量；`hit` 必须 0..input）。默认用量 `1000/700/200` |
| `onlineTrial` | `{appId, serviceId, prompt?, ...}` | `simulateCall` 的流式别名 |

### 4.7 用户 / 告警 / 系统

| Action | payload | 说明 |
|---|---|---|
| `createUser` / `updateUser` | `{name, dept?, email?, roles?, scope?, status?}` 等 | 邮箱唯一；角色白名单 `admin/compute_admin/model_engineer/qa/planner/ops/app_owner/sys_admin` |
| `grantRole` / `revokeRole` | `{userId, role}` | 撤销最后一位有效管理员角色拒绝（`LAST_ADMIN`） |
| `toggleUserStatus` | `{userId, enabled}` | 停用最后一位有效管理员拒绝 |
| `ackAlert` | `{alertId}` | 确认仅置 `ack`，保留 `recoveredAt=null` 风险提示；幂等 |
| `recheckAlert` | `{alertId}` | 复检；未恢复返回 `data:{recovered:false, message}`，恢复写 `recoveredAt`；不自动关闭 |
| `closeAlert` | `{alertId}` | 故障/端点/缺口/借用/任务类告警未恢复时拒绝；恢复后可关闭 |
| `updateFactorySettings` | 见 §4.2 | — |

## 5. 选择器（`selectors.*`，纯函数，可直接 import）

| Selector | 返回/说明 |
|---|---|
| `computeLineCapacity(state, lineId)` | 标准/可用输入输出、可调度、原因、`configuredUnits/availableUnits`、混合/分离单元明细（`breakdown`），基线缺失→`pending_confirm` |
| `computeServiceCapacity(state, serviceId)` | 汇总同模型版本兼容产线（lineIds 唯一），`schedulableLineIds`、标准/可用双维 |
| `computeLedger(state, {serviceId, fromMs?, toMs?, excludeGuaranteeId?, lineId?})` | 逐窗 `C/L/S/G` 双维与 `guarantees/borrows/lines`；默认整日 `[00:00,24:00)`，`current` 为包含 `clock` 的窗口 |
| `computeBorrowCap(state, appId, serviceId)` | 未使用保障 `unused`、`maxBorrow`（=min(unused, S) 且需允许借用、无缺口、未停止新增）、在借/回收中、`stopNewBorrow`、原因 |
| `evaluateDemand(state, draft, excludeGuaranteeId?)` / `evaluateDemandRecord(state, demand)` | 需求逐窗评估 `windows/gapInput/gapOutput/feasible/summary`（只读） |
| `previewPolicy(state, serviceId, draftPolicy?)` | 四种策略逐线健康/权重/比例/百分比/警告；按产能权重 = `min(可用输入/1000, 可用输出/200)` |
| `capacitySampleSequence(state, serviceId, n)` | 平滑加权轮询样例（S01 n=9 → L01 5 次、L02 4 次） |
| `computeCostBreakdown(state, from, to)` | 唯一费用来源整机租赁，按租约/分配/占用/绑定切段：`total/deployed/idle/pendingService/unassigned`、卡时、`byService`（含同期产量与每百万成本）、`byLine`、`byNode` 明细与 `factoryCostPerMillion` |
| `computeUsageForRange(state, from, to, filter?)` | 期间用量汇总（`accepted/success/failed/rejected/running/input/hit/output/total/successRate/hitRate/rows`）；今日来自真实请求、昨日来自汇总底稿、更早日期确定性生成（`simulated:true`） |
| `computeDayUsage(state, day, filter?)` | 单日明细行 |
| `computeHourlyUsage(state, day, filter?)` / `yesterdayHourly` | 24 小时趋势（昨日按 00–08 20% / 08–16 50% / 16–24 30%，段内均分、段末补齐） |
| `computeRequestStats(state, from, to, filter?)` | 成功率（成功/已完成受理）、入口拒绝、执行中、命中率、首 Token 样本均值、峰值并发、实际吞吐、按产线/应用/服务汇总 |
| `filterRequests(state, opts)` | 按时间/应用/服务/产线/状态过滤（默认排除汇总样本） |
| `computeUtilization(state, serviceId, fromMs, toMs, appIds?)` | 按占用段积分可用产能 × 秒数，输入/输出利用率（零请求为 0，无产能为 `null`） |
| `resourceOccupancyRate(state, fromMs, toMs)` | 部署卡时 ÷ 工厂在租卡时 |
| `computeOverview(state, period)` | `today/yesterday/7d/30d` 总览：期间用量/成本/趋势 + 当前快照（节点/卡/在产产线/可用服务/部署/闲置/组内空闲/未分组/分机型）+ 服务产能分配 + 告警计数 |
| `overviewRange(state, period)` | 时间窗 |
| `nodePoolInfo(state, node)` | 五类池状态：`occupied/unschedulable/available/in_cluster_ungrouped/idle_in_group`（+ unassigned 中心）；独立健康/故障/到期标签 |
| `lineFaultInfo` / `lineEndpointHealthy` | 产线故障原因/端点健康（含 L02 故障、L01 端点失效） |
| `computeAlertImpact(state, alert)` | 告警实时影响（受影响服务、当前缺口、受影响应用、说明） |
| `guideSteps(state, scenario)` | 05 两条脚本步骤及自动完成状态 |
| `searchObjects(state, q)` | 对象搜索索引（App 的 `permissions.scopedSearch` 再按身份过滤） |
| `labelStatus` / `compareRecipes` / `previewDemandChange` | 中文状态名 / 配方差异 / 变更预览 |
| `clockDay` | 当前模拟日期 `YYYY-MM-DD` |

## 6. 权限与路由（`permissions.ts` / `router.ts` / `nav.ts`）

- `IDENTITY_META`：`operator`（综合操作员：全部 21 页/全部动作/成本可见，默认 `/overview`）；`appowner`（林晓 · 应用负责人，绑定 A01 智能客服：默认 `/services/apps`）。
- 应用负责人允许页面：`/services/apps`、`/services/requests`、`/analytics/usage`、`/services/bindings`；导航/搜索仅展示允许项（空组隐藏、组内仅一项提升为一级直达）；其他路径深链渲染无权限页（含授权范围与可访问页面入口），不跳旧版、不白屏。
- 撤销 A01 对服务授权后：`authorizedServiceIds` 动态为空 → 不可见该服务（搜索/绑定页）、不能在线体验（`canTrialService=false`）、网关调用返回 `NOT_AUTHORIZED`；请求记录与用量仍只含 A01 自身数据，不泄露其他应用。
- `appScopeIds(state, identity)` / `appIdsForIdentity`、`allowedServiceIds`、`authorizedServiceIds`、`canAccessPath`、`canViewCost`、`canTrialService`、`canManageApp`、`canConfigureService`、`filterAppsForIdentity / filterServicesForIdentity / filterGrantsForIdentity / filterRequestsForIdentity`、`visibleNav(identity)`、`scopedSearch(state, identity, q)`、`scopeHint`。**Track 必须通过同一套 helper 过滤数据**。
- 路由：`resolveRoute(state, identity, pathname, search)` → `{kind:'page'|'no_permission'|'not_found', page, path, query, fullPath, forbiddenPath?, redirectTo?, notice?}`。支持 21 个规范路径、带对象 ID 的尾段或 `?id=`、旧入口/旧路由映射（`router.ts LEGACY_EXACT`）、对象不存在/无权查看时回列表并 toast 原因。`selected` 页面容器由 App 以 `identityEpoch + pageId` 为 key 重新挂载，切换身份自动清空页面状态。

## 7. 关键不变量与演示开关口径

- **05 底稿数值**（自检 147 项，详见 `selfcheck.ts`，浏览器 `window.__v3SelfCheck()`）：
  - 昨日：受理 1,000,000 / 成功 999,800 / 输入 72 亿 / 命中 50.4 亿 / 输出 14.4 亿 / 产量 86.4 亿；成功率 99.98%、命中率 70%；小时趋势 20%/50%/30% 与合计一致。
  - 昨日成本：L01 384 卡时 3,840；L02 384 卡时 2,400；L03 384 卡时 3,840；闲置 384 卡时 2,400；S01 768 卡时 6,240 / 产量 60 亿 / 1.04 元每百万；S02 3,840 / 26.4 亿 / 1.45；工厂 1,536 卡时 12,480 / 86.4 亿 / 1.44。
  - 今日 08:00：累计 4,160（部署 3,360 + 闲置 800）；每小时总租金 520（部署 420 + 闲置 100）。
  - S01 标准/可用 180,000/36,000、剩余 100,000/20,000；A01 可借上限 30,000/6,000；A02 禁借；A03 共享独立记录。
  - 演示二：需求 120,000/24,000（A03 09:00–18:00）缺口 20,000/4,000；扩产 L02（AS-03）后 C=220,000/44,000、分流 5:11 / 6:11（5:6）；开通后 09:00 保障 200,000/40,000、剩余 20,000/4,000；09:00 累计租金 4,680（部署 3,830 + 闲置 850）、S01 累计 2,390（最后一小时 310，原 260）；注入 L02 故障后 C=100,000/20,000、缺口 100,000/20,000、故障继续计费；恢复后告警可关闭；18:00 后保障 80,000/16,000、剩余 140,000/28,000。
  - 策略：按产能 9 次 = 5:4；轮询 4 次 = 2:2；加权 3:1 完整周期 = 3:1；指定产线不可用时明确失败。
  - 新请求 `1000/700/200` 计 1,200 Token、命中率 70%；重复请求号去重不重复计量。
- **faults 口径**（05/04 未逐一指定对象处由底座裁定，Track UI 展示同口径）：
  - `l02Fault`：L02 故障不可调度（AS-01/02 标签故障），占用继续计费；告警 `L02-FAULT`（critical）+ 处理任务 `fault_repair`；缺口按当前台账实时算；`recoverL02` 置 `recoveredAt` 并完成任务，告警此时才可关闭。
  - `endpointFail`：L01 端点失效，网关/台账将其从候选剔除（S01 仅剩 L02），告警 `L01-ENDPOINT`；关闭恢复。
  - `warmupFail` / `weightUnreachable`：下一次部署/扩容在“预热”/“加载权重”步骤失败（新增节点占用已开始并计费，清理后释放；原供给不变），告警 `WARMUP-FAIL`/`WEIGHT-UNREACHABLE` 或任务失败告警；关闭后清理并重试可成功。运行中产线不受影响。
  - `guaranteeRecover`：A01 实时用量 20,000/4,000 → 42,000/8,400；停止新增借用（maxBorrow=0、availableNow=0），活动借用置 `reclaiming` 并生成 `BORROW-RECLAIM` 告警；推进 ≥15 分钟后借用置 `returned`（`returnedInput/Output`）；关闭开关恢复原用量与借用状态。
- **假设**：扩展效率 1（模拟假设）；分离线 KV/联测上限由配方 `roleSpec.pd.kvSupportedUnits`（默认 1）表达；U 维度按 `1000/200`（5:1）样例请求计算按产能权重；历史 7/30 天中早于昨日的数据以昨日结构确定性缩放并标记模拟；审计密钥字段自动脱敏；同请求号按 `appId+requestNo` 去重。

## 8. 受控通用事务 `tx(fn, meta?)`

坐标 Track 若缺专用动作，可经 `useV3Store().tx` / `tx` 补充，自动获得深拷贝、回滚、对账、持久化、订阅通知与审计：

```ts
const res = tx(
  (draft) => {
    const line = draft.lines.find((l) => l.id === 'L04');
    if (!line) return { ok: false, error: '产线不存在' };
    line.scaleHistory = [...(line.scaleHistory || []), { at: draft.clock, action: '备注', nodeIds: [], detail: '自定义变更' }];
    return { ok: true, data: line.id };
  },
  { action: 'line.note', actionLabel: '自定义备注', objectType: 'line', objectId: 'L04', objectName: 'L04', before: { note: '' }, after: { note: '自定义变更' } },
);
if (!res.ok) notify(res.error!, 'err');
```

- `fn` 接收草案深拷贝，可直接修改；返回 `{ok:false,error,code?}` 或抛错 → 回滚并返回失败（`meta.audit !== false` 时写失败审计）。
- `meta`: `{ action?, actionLabel?, objectType?, objectId?, objectName?, audit?: boolean (默认 true), reconcile?: boolean (默认 true), before?, after?, result?, reason?, taskId? }`。
- 成功后自动 `reconcileState(draft)`、持久化当前场景并触发订阅重渲染。**仍建议优先使用内置 action**，以保证 04 规则的校验与幂等。

## 9. 底座文件清单

- 入口：`web/v3.html`、`web/vite.v3.config.ts`（含 v3.html SPA fallback 插件）、`web/src/v3/main.tsx`、`web/src/v3/App.tsx`
- 壳与 UI：`web/src/v3/shell/{Sidebar,Topbar,SearchModal,DemoDrawer,ui}.tsx`、`web/src/v3/components/Icon.tsx`、`web/src/v3/styles.css`、`web/src/v3/format.ts`
- 路由/权限/契约/导航：`router.ts`、`permissions.ts`、`nav.ts`、`contract.ts`
- Mock：`web/src/v3/mock/{types,time,seed,selectors,costing,usage,reconcile,actions-utils,actions-infra,actions-flow,store,index,selfcheck}.ts`
- 页面 stub：`web/src/v3/pages/{overview,compute,models,production,services,analytics,system}/index.tsx`（Track 整体替换各自目录）

## 10. 已知边界

- 历史利用率/故障时间线：成本按占用段与绑定段精确切分；利用率按占用段积分当前可用产能，故障开关视为当前状态（不回溯历史窗口）。昨日及以前费用由 seed 占用段起算（自 2026-12-01，覆盖近 30 天）。
- 跳过“配额/并发”真实排队：`running` 状态请求可由 Track 用 `tx` 或扩展 payload 模拟；当前 `simulateCall` 同步完成或拒绝。
- 每页视觉与业务交互由 6 个 Track 在各自 `pages/<dir>/` 内实现；底座不实现 21 个业务页面。