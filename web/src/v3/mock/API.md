# V3.0 Mock 引擎 API（`web/src/v3/mock/**`）

> 面向 6 个页面 Track 的稳定契约。所有状态为纯 JSON，持久化到独立命名空间 `tf.v3.mock.v1.*`（键名不变，state.version 升级为 3）；**不调用任何 `/api`、`/v1`、`/healthz` 或后端**，不需要登录，不读写旧应用 key。
>
> **V3 改版（去业务应用 + 推理镜像底座）要点**：业务应用 P13 退役；新业务维度为**部门 dept + 模型服务 serviceId**；新增 **P22 推理镜像**（`/models/images`），配方从“已启用且匹配机型/推理框架”的镜像版本派生推理框架与运行环境；在线体验可直接按服务调用（无需 appId/key）；旧 v1 本地 Mock 自动迁移、不强制重置。
>
> **V3 模型类别改版（新增模型）要点**：模型仓库统一“新增模型”，类别在表单必选；类别白名单固定 8 类（文本生成/图像生成/视频生成/语音合成/语音识别/向量嵌入/重排序/其他）。仅 `text_generation`（文本生成）可进入生产配方、QA 与在线推理投产；其他类别仅支持登记与权重版本管理。旧 v1/v2 本地 Mock 缺 `category` 的模型自动归一为 `text_generation`，不重置用户数据。

## 1. 快速开始

```ts
import { useV3Store, actions, selectors } from '../../mock';
// 或 import { useV3, useV3Store, actions, selectors, tx } from '../../mock/store';

function MyPage({ navigate, notify, query }: PageProps) {
  const { state, identity, identityInfo, actions, selectors, tx } = useV3Store();
  // 读取镜像/配方：
  // const imgs = selectors.filterImageVersions(state, { engine: 'vLLM', chipModel: 'H800' });
  // const compat = selectors.compatibleImages(state, { vendor: 'NVIDIA', chipModel: 'H800' }); // 先选机型再选镜像
  // const check = selectors.validateRecipeImage(state, recipe); // { ok, reason }
  // 写入（部门主维度）：
  // actions.createDemand({ name: '办公室 S01 时段保障', dept: '办公室', modelId: 'M01', versionId: 'V1',
  //   serviceId: 'S01', input: 120000, output: 24000, hitRatePct: 70,
  //   startDate: '2027-01-02', endDate: '2027-01-02', dailyStart: '09:00', dailyEnd: '18:00' });
  // 在线体验直接按服务调用（不传 appId/key）：
  // const res = actions.onlineTrial({ serviceId: 'S01', dept: '办公室' });
  // 推理镜像生命周期：
  // actions.registerImageVersion({ name, repoUrl, tag, version, vendor, chipModel, engine, engineVersion, runtime, runtimeVersion });
  // actions.validateImageVersion({ imageVersionId }); actions.enableImageVersion({ imageVersionId });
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

## 2. 持久化、迁移与场景

| localStorage key | 内容 |
|---|---|
| `tf.v3.mock.v1.scenario.ops` | 日常运营场景完整状态 JSON（v1/v2 旧快照加载时自动迁移为 v3 并写回） |
| `tf.v3.mock.v1.scenario.fresh` | 从零建厂场景完整状态 JSON（同样自动迁移） |
| `tf.v3.mock.v1.active` | 当前场景 `'ops'` / `'fresh'`；默认 `ops`，之后保留 |
| `tf.v3.mock.v1.identity` | 演示身份 `'operator'` / `'appowner'`（默认 operator；内部 id 不变，文案见 §6） |

- **旧 v1/v2 本地 Mock 迁移（禁止重置）**：`store.ts` 加载 `version` 为 1、2 或 3 的状态：补齐缺失顶层字段 → `migrateState(parsed)` → **写回 localStorage**。解析失败/结构校验失败才回退 seed 并写入 `persistWarning`（原逻辑不变）。
- **纯函数 `migrateState(raw)`**（`web/src/v3/mock/migrate.ts`，导出自 `mock/index.ts`）：不读写 localStorage、不抛业务异常、幂等；返回新对象。迁移规则：
  0) **模型类别归一**：`models` 中缺 `category`（或非法值）的旧模型（含 M01/M02/M03 与用户自定义旧模型）一律归一为 `text_generation`，保留其余字段与全部用户数据；有合法 category 的模型保持不变；
  1) 缺少 `imageVersions` / `images` 时补齐预置镜像 IV-01 / IV-02（均已启用）；若只有 `images` 则采纳为 `imageVersions`；同步 `images` 别名；
  2) 旧配方/模板缺 `imageVersionId` 时按 `vendor/chipModel/engine`（厂商别名 NVIDIA/华为↔Ascend，忽略旧 `engineVersion`）匹配已启用镜像并回填 `imageVersionId` 及派生字段（`engine/engineVersion/runtime/runtimeVersion`）：R01/R03/R04→IV-01（vLLM 0.7.2 / CUDA 12.4），R02/R05→IV-02（MindIE 2.0.RC1 / CANN 8.0）；未知自定义配方匹配则回填，否则 `imageVersionId=null` 留空待补选，不阻断加载；
  3) 旧 `grants/guarantees/demands/requests/borrows` 缺 `dept` 时按 `appId` 映射（A01→客服部、A02→产品部、A03→办公室；未知 appId 用 apps 的 dept/名称或“未分配部门”）补齐，**保留旧 `appId` 字段**；`usageDays` 行缺 dept 同样兜底；`borrows` 补 `lenderDept/borrowerDept`；
  4) 旧 `realtimeUsage` 的 `A01` 键补 `客服部` 别名；旧 app_owner 用户 `scope.appIds` 补 `scope.depts`；
  5) 保留所有既有对象、请求、需求、保障、时钟、开关、审计、告警、进度不变；不对旧重复 ID 做破坏性处理，仅 `syncSeq` 对齐后续新 ID 不冲突；`version → 3`；
  6) 多场景分别迁移，幂等。旧状态 fixture 在 `selfcheck.ts` 内存构造（不写 `data/`）。
- 每个成功动作立即持久化当前场景；重置仅重置当前场景（`resetScenario()` 回到 `createSeed(getScenario())`），不清 `active`，不影响另一场景。切换场景保留各场景进度，身份不随场景重置。

## 3. 状态结构（`types.ts` → `V3State`）

顶层字段（全部纯数据），v2/v3 变更如下（v3 新增 `models[].category` 与 `version: 3`）：

| 字段 | 说明 |
|---|---|
| `version` / `scenario` / `clock` | `version: 3`（加载兼容 1/2，迁移写回 3）；`clock` 为 Asia/Shanghai ISO（如 `2027-01-02T08:00:00+08:00`） |
| `factory` | 唯一工厂 `F01 杭州一厂`（fresh 为 `null`，建厂后生成唯一池含义） |
| `centers` / `nodes` | 算力中心与节点（`factoryId / clusterId / groupId` 归属、租期、`hourlyRate`、健康/隔离标签、`history`） |
| `clusters` / `groups` | 集群（同厂同型号，`status: planned/initializing/ready/failed/maintenance/destroyed`）与资源组 |
| `models` / `recipes` / `baselines` / `recipeTemplates` | 模型含 `category: ModelCategory`（v3 新增，必填白名单 8 类；旧数据迁移默认 `text_generation`）、`versions`；`maxContext` 仅 `text_generation` 适用（非文本类别存 0，语义为不适用）；配方含 `source/topology/roleSpec/inference/status/baselineId`，并新增 `imageVersionId`、`runtime`、`runtimeVersion`（由镜像派生的只读运行环境）；`engine`=推理框架名、`engineVersion`=推理框架版本（仅此两字段作为框架唯一来源）；模板库 fresh 也保留（TPL-R01/R04 已绑定 IV-01） |
| `imageVersions` / `images` | **推理镜像版本**（规范字段 `imageVersions: ImageVersion[]`；`images` 为兼容别名，动作/reconcile 自动同步）。`ImageVersion`：`id(IV-01…)/name/repoUrl/tag/version/vendor/chipModel/engine/engineVersion/runtime(CUDA/CANN)/runtimeVersion/status(draft/valid/invalid/enabled/disabled)/validationMessage?/source(preset/custom)/createdAt/updatedAt`。预置 IV-01（NVIDIA H800 vLLM 0.7.2 / CUDA 12.4）与 IV-02（华为 910B MindIE 2.0.RC1 / CANN 8.0），ops 与 fresh 均预置且 `enabled` |
| `lines` | 产线：固定模型版本/配方版本/基线快照/集群/拓扑/节点分配/端点/`serviceId`/`pendingScale`/`failure`/`scaleHistory`。镜像停用不改写产线快照，既有运行中产线继续运行/计费/服务 |
| `services` | 模型服务：调用标识、`modelId/versionId`、`lineIds`、`status`、`policy{type,weights,pinnedLineId,version}`、`gatewayUrl` |
| `policyVersions` | 策略版本快照历史；新请求记录新 `version`，历史请求保留原值 |
| `apps` | **旧数据兼容保留**（智能客服 A01/知识问答 A02/智能办公 A03），新流程不创建/不选择/不展示；搜索不索引 app；页面不展示应用名 |
| `grants` / `guarantees` | 新增 `dept?: string`（主维度；缺省按 `appId` 兜底）。`grants` 保留 `appId`（新记录可为 `''`）、`mode(guarantee/shared)`、`allowBorrow`、`limits{rpm,tpm,maxConcurrency}`、有效期；`guarantees` 保留时段、双维量、`demandId`、`allowBorrow`、状态。种子：客服部/S01 保障全天 50,000/10,000 允许借用；产品部/S01 30,000/6,000 禁借；办公室/S01、S02 共享 0/0 使用共享余量 |
| `demands` | 以 `dept + serviceId` 为主；`appId: string` 仅兼容（新记录可为 `''`，不再必填/选择）；含模式、双维量、时窗、`status`、`evalResult`、`guaranteeId`、`version` |
| `requests` | 以 `serviceId + dept + line + 用量/策略/追踪` 为主；`appId: string` 兼容（新直连调用为 `''`）；`dept` 新增。拒绝事件含 `rejectCode/rejectReason`；同 requestNo 去重：旧 appId 按 `appId+requestNo`，无 appId 按 `serviceId+requestNo` |
| `occupancy` / `lineBindings` | 节点整机占用段 / 产线服务归属时间切段（成本归属） |
| `realtimeUsage` | 实时用量快照（canonical `客服部: 20000/4000`，兼容保留 `A01` 同值；`guaranteeRecover` 开启时 42000/8400），用于可借上限 |
| `borrows` | 新增 `lenderDept/borrowerDept`（保留 `lenderAppId/borrowerAppId`）；种子：客服部借出 → 办公室借入 10,000/2,000 |
| `faults` | 演示开关：`l02Fault / weightUnreachable / warmupFail / endpointFail / guaranteeRecover` |
| `alerts` / `tasks` / `audit` | 告警、模拟任务、操作日志（脱敏前后值、任务号、失败原因；保留最近 600 条）。审计旧数据保留 |
| `users` | 用户/角色/范围/状态；`scope` 为 `'all' \| { appIds: string[]; depts?: string[] }`（u-appowner 客服部，depts:['客服部']） |
| `usageDays` | 昨日汇总底稿 `2027-01-01` 四行按 `dept + serviceId`（客服部/S01 400000/399920/2.5e9/1.75e9/5e8；产品部/S01 250000/249950/1.5e9/1.05e9/3e8；办公室/S01 150000/149970/1e9/7e8/2e8；办公室/S02 200000/199960/2.2e9/1.54e9/4.4e8；`appId:''`），数值与 05 底稿完全一致 |
| `deviceCatalog` / `formExamples` | 机型字典与表单示例（含 `imageVersion` 示例） |
| `settings` / `config` | 工厂时区/网关/锁定状态；`extensionEfficiency=1`、默认样例请求 `1000/700/200` |
| `guide` / `routeCursors` / `seq` | 导览；策略稳定顺序游标；ID 序号（新增 `imageVersion`） |

> `seed.ts` 导出 `createSeed('ops'|'fresh')`、`IMAGE_PRESETS`、`RECIPE_TEMPLATES`、`deepClone`。fresh 仅含身份、机型字典、预置镜像 IV-01/IV-02、R01/R04 配方模板、表单示例，其余业务对象为空，时钟同为 `2027-01-02 08:00`。
> **部门兼容 helper**（`depts.ts`，导出自 `mock/index.ts`）：`LEGACY_APP_DEPT`、`normalizeVendor`、`normalizeEngine`、`normalizeChipModel`、`deptForAppId`、`resolveDept`、`deptOfGrant/deptOfGuarantee/deptOfDemand/deptOfRequest/deptOfUsageRow`、`lenderDeptOf/borrowerDeptOf`。**Track 展示/筛选必须用这些 helper 解析部门，不展示旧应用名**。

## 4. 内置 Action（`actions.<name>(payload)` / `call(name, payload)`）

所有动作：输入校验、失败保留原状态、写脱敏审计（`audit` 数组）、成功自动 `reconcileState`。

### 4.1 推理镜像（P22 底座契约）

镜像仓库与推理框架严格分开：`repoUrl`（如 `harbor.mock.local/token-factory/vllm-runtime` 或 `mock://images/...`）、`tag`、`version` 是镜像字段；`engine`（推理框架名称）与 `engineVersion`（推理框架版本）是框架字段（唯一来源，不新增重复字段）；另有 `vendor`（NVIDIA/华为，匹配时别名归一）、`chipModel`（H800/910B 等具体加速卡型号）、`runtime`（CUDA/CANN）与 `runtimeVersion`。

| Action | payload | 校验/结果 |
|---|---|---|
| `registerImageVersion` | `{name, repoUrl, tag, version, vendor, chipModel, engine, engineVersion, runtime, runtimeVersion}` | 全部必填（缺失报“请补全推理镜像必填字段：推理框架名称、推理框架版本…”，**登记必填推理框架名称+版本**）；`repoUrl+tag+version` 唯一；`runtime` 归一为 CUDA/CANN；创建 `draft`（id `IV-03…`，source custom） |
| `updateImageVersionDraft` | `{imageVersionId, patch}` | **仅 `draft/invalid` 可编辑**；已 `valid/enabled/disabled` 拒绝并提示“请基于此版本新建版本（draft）后重新校验启用”；已被配方/产线引用时不可原地修改 `engine/engineVersion/vendor/chipModel/runtime/runtimeVersion`（`LOCKED`）；必填与唯一校验同登记；修改后置 `draft`、`validationMessage='草稿已修改，待重新校验'` |
| `createImageVersionFrom` | `{sourceImageVersionId, patch?}` | **“基于此版本新建版本”**：复制字段 + overrides 生成新 `draft` 新 ID（需改 tag/version 以通过唯一校验）；用于已启用/已发布版本改推理框架或任何已发布字段 |
| `validateImageVersion` | `{imageVersionId}` | 模拟校验（仅 draft/invalid；valid 幂等；enabled/disabled 拒绝）：必填完整、`repoUrl` 匹配 `harbor.mock.local/...` 或 `mock://images/...`、`tag` 合法（`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`）、`runtime` 为 CUDA/CANN、`repo+tag+version` 唯一；失败给可读原因置 `invalid`，成功置 `valid`；返回 `data:{status:'valid'\|'invalid', message, imageVersion}`（失败也走 `ok:true` 并记录 `result:'fail'` 审计，便于 UI 展示原因） |
| `enableImageVersion` | `{imageVersionId}` | 仅 `valid → enabled`；已 enabled 幂等；draft/invalid/disabled 明确拒绝（disabled 需新建版本） |
| `disableImageVersion` | `{imageVersionId}` | 仅 `enabled → disabled`；已 disabled 幂等；**不修改配方/产线**（运行中产线继续运行/计费/服务，历史配方/产线引用保留）；审计带受影响配方/产线数与说明 |
| `deleteImageVersionDraft` | `{imageVersionId}` | 可选：仅 draft/invalid 且未被配方/产线引用可删除 |

- **匹配规则**（`imageMatchesRecipe`）：`vendor`（别名归一）一致、`chipModel` 一致、`engine`（推理框架名）一致、`engineVersion`（推理框架版本）一致，且 `status==='enabled'`。
- **`compatibleImages(state, recipeDraftOrRecipe)`**：只返 `enabled` 且匹配的镜像。配方表单**先选机型（vendor+chipModel）**时只传机型 → 返回该机型全部已启用镜像（供镜像下拉，选项展示 `engine + engineVersion` 及 `runtime + runtimeVersion`）；同时传 `engine/engineVersion` 时再按框架名+版本匹配。
- **配方派生**：选中镜像后自动带出并只读展示 `engine`（推理框架）、`engineVersion`、`runtime`、`runtimeVersion`，由镜像派生，配方不独立配置。切换镜像同步刷新；切换机型清空不兼容镜像并清空派生字段；清除镜像选择清空派生字段（值为 `''`，`imageVersionId=null`）。`updateRecipe` 可用于草稿表单联动编辑。
- 无匹配镜像时 UI 可跳转登记（`/models/images`）后返回流程继续；Mock 侧允许草稿 `imageVersionId=null`，提交评测/发布/部署时给出明确原因。

### 4.2 演示 / 时钟 / 故障

| Action | payload | 说明 |
|---|---|---|
| `advanceClock` | `{minutes}` | 正整数分钟；推进后自动结算跨窗成本、到期保障释放、借用回收归还、缺口/租期告警；不可倒退 |
| `jumpClock` | `{target:'09:00'\|'18:00'}` | 跳到今日目标时刻；已过则返回 `BACKWARD` 错误 |
| `setFault` | `{fault:'l02Fault'\|'weightUnreachable'\|'warmupFail'\|'endpointFail'\|'guaranteeRecover', on:boolean}` | 演示开关（详见 §7；`guaranteeRecover` 文案与影响对象为客服部/办公室，并同步 `realtimeUsage.客服部`） |
| `injectL02Fault` / `recoverL02` | `{}` | 注入 L02 故障 / 恢复 L02（复检恢复，告警记 `recoveredAt` + 任务完成） |
| `setGuide` | `{open?, dismissed?, manualClosedScript?, completed?}` | 演示指引折叠/关闭/恢复 |
| `guideVisit(path)`（store 函数） | `path` | 访问 `/overview`、`/capacity/ledger` 自动勾选访问类步骤（不写审计） |

场景：`switchScenario('ops'|'fresh')`、`resetScenario()`、`setIdentity('operator'|'appowner')` 在 `store.ts` 导出。

### 4.3 算力中心 / 工厂 / 节点 / 集群 / 资源组

同前（§4.2 旧表不变）：`registerCenter` / `updateCenter` / `createFactory` / `updateFactorySettings` / `registerNodes` / `allocateNodes` / `reclaimNodes` / `isolateNode` / `createCluster` / `initCluster` / `retryClusterInit` / `addClusterMembers` / `removeClusterMember` / `destroyCluster` / `createGroup` / `renameGroup` / `moveNodesToGroup` / `removeNodeFromGroup` / `deleteGroup`。校验规则、错误码与幂等语义保持不变。

### 4.4 模型 / 推理镜像联动 / 配方 / 基线

| Action | payload | 校验/结果 |
|---|---|---|
| `createModel` | `{name, category, provider?, params?, maxContext?, description?}` | 名称唯一；**`category` 必填且须在 8 类白名单内**（`text_generation/image_generation/video_generation/speech_synthesis/speech_recognition/embedding/rerank/other`，缺失/非法拒绝）；`text_generation` 校验 `maxContext` 为正整数（缺省默认 32768，非法拒绝）；**非文本类别忽略 `maxContext` 存 0，不因缺少 context 失败**；id `M0x` |
| `addModelVersion` | `{modelId, version, weightUri, format?, sizeGb?, precision?}` | 版本唯一；`pending` 待校验；所有类别共用（不被类别限制） |
| `editModelVersion` | `{modelId, versionId, weightUri?, format?, sizeGb?, precision?}` | 被已发布配方引用时拒绝修改；改后回到 `pending` |
| `validateModelVersion` | `{modelId, versionId}` | `ok:true` + `data:{status, message}`；`weightUnreachable` 或地址非 `mock://weights/…` 失败 |
| `toggleModelVersion` | `{modelId, versionId, enabled}` | 被运行中产线引用时禁止停用 |
| `createRecipeFromTemplate` | `{templateId, modelId, versionId, name?, imageVersionId?}` | **范围准入**：目标模型须为 `text_generation`，否则返回 `MODEL_SCOPE` 与可读原因（如“仅文本生成类模型支持生产配方、QA 与在线推理投产；当前类别「视频生成」仅支持登记与权重版本管理”）；从模板 + 指定/模板镜像（须存在、已启用、匹配模板机型）派生 `engine/engineVersion/runtime/runtimeVersion/imageRef`；无匹配镜像拒绝（`NO_IMAGE`）；生成 `pending_eval` 配方（无基线） |
| `createRecipe` | `{name, modelId, versionId, vendor?, chipModel?, imageVersionId?, engine?, engineVersion?, runtime?, runtimeVersion?, topology?, roleSpec?, inference?, description?}` | **范围准入**：目标模型须为 `text_generation`，否则 `MODEL_SCOPE` 拒绝；**以 `imageVersionId` 为准派生** `engine/engineVersion/runtime/runtimeVersion`（忽略客户端不一致值；仅客户端未传镜像且无自动匹配时回退旧字段）；镜像须存在、已启用、匹配机型（`vendor/chipModel`，厂商别名归一）；派生推理框架须与机型字典兼容；**文本生成仍校验上下文 ≤ `model.maxContext`**；`draft`。传未启用/停用镜像拒绝并给可读原因 |
| `copyRecipe` | `{recipeId, modelId?, versionId?, name?, imageVersionId?}` | **范围准入**：目标模型须为 `text_generation`，否则 `MODEL_SCOPE` 拒绝；复制为新配方（`draft`、无基线，需独立 QA）；指定 `imageVersionId` 时须已启用且匹配源机型并派生；`null` 清除镜像与派生字段；未传则保留源镜像引用 |
| `updateRecipe` | `{recipeId, patch}` | **仅 `draft` 配方可原地编辑**；已提交评测/已发布/已停用/被产线引用/已有基线的配方镜像引用锁定，调用返回 `INVALID_STATE/LOCKED` 并提示用 `reviseRecipe` 改版；切换 `modelId/versionId` 时目标模型须为 `text_generation`（否则 `MODEL_SCOPE`）；支持切换镜像（刷新派生字段）、切换机型（清空不兼容镜像与派生字段）、清除镜像（`imageVersionId:null` 清空派生字段）；忽略客户端对派生字段的直接改写 |
| `submitRecipeEval` | `{recipeId}` | **范围准入**：配方模型须为 `text_generation`（否则 `MODEL_SCOPE`）；复核模型版本 `valid`、引擎兼容，**且复核镜像必须存在/启用/匹配机型与推理框架（`validateRecipeImage`）** → `pending_eval`；失败原因可读（“无匹配推理镜像”“镜像版本已停用，请启用或改选镜像…”“镜像与机型/引擎不匹配”） |
| `approveRecipe` | `{recipeId}` | 模拟评测通过 `pending_eval → approved` |
| `publishRecipe` | `{recipeId}` | **范围准入（仅 text_generation）**；**复核镜像（同 submitRecipeEval）**；无有效已发布基线时拒绝；发布成功 `published` |
| `disableRecipe` | `{recipeId}` | `disabled`，产线失去资格（可用产能扣减并说明原因） |
| `reviseRecipe` | `{recipeId, patch?}` | **范围准入**：源/目标模型须为 `text_generation`（否则 `MODEL_SCOPE`）；**生成 `version+1` 的新配方（新 id、`draft`、无基线、需重新 QA）**；接受 `patch.imageVersionId` 并派生；未传时保留匹配新机型的原镜像引用，切换机型导致不兼容则清空镜像与派生字段；旧配方版本保留原 `imageVersionId`/基线/产线快照，运行产线不受影响 |
| `saveBaselineDraft` | 同前 | **范围准入（仅 text_generation）**；双维吞吐>0、命中率 0–100；测试规模与拓扑/单元一致；`draft` |
| `publishBaseline` / `replaceBaseline` | `{baselineId}` | **范围准入（仅 text_generation）**；同配方版本仅一组有效基线（旧基线 `replaced`）；**发布前复核配方镜像（停用/不匹配拒绝）**；自动将配方置 `published` 并更新 `baselineId` |
| `disableBaseline` | `{baselineId}` | 停用有效基线 → 配方 `approved` 待新基线；已投产线保留快照 |

- **历史引用锁定**：已提交评测（`pending_eval/approved`）、已发布、已被产线引用、已有基线的配方不可原地改 `imageVersionId`（`updateRecipe` 拒绝），只能用 `reviseRecipe` 生成新配方版本；旧配方版本保留原镜像引用/基线/产线快照。
- **镜像停用不破坏运行产线**：`disableImageVersion` 仅改镜像状态；`createLine` / `deployLine` / `retryDeployLine` / `scaleLine`（新增节点）等新部署路径会复核镜像必须存在、启用、匹配当前配方机型/引擎，失败给明确原因且原供给不变；已在运行产线继续运行/计费/可服务（`validateRecipeImage` 不参与 `computeLineCapacity` / 网关路由）。

### 4.5 生产需求 / 保障 / 借用（部门主维度）

| Action | payload | 校验/结果 |
|---|---|---|
| `createDemand` | `{name, dept?, appId?, modelId, versionId, serviceId, mode?, input, output, hitRatePct, startDate, endDate, dailyStart, dailyEnd, concurrency?, contextLen?, qualityNote?, status?}` | 以 `dept` + `serviceId` 为主；`dept` 缺省时按 `appId`（兼容旧数据）映射，均无则拒绝“请选择需求部门”；`appId` 可选兼容（新记录为空 `''`）；服务固定模型版本须一致；双维量>0；时段合法 |
| `evaluateDemand` | `{demandId}` | 只读不占资源；逐窗计算 `C/L_other/S/G` 写入 `evalResult`；`status → deliverable/gap` |
| `previewDemandChange(state, demandId, patch)`（纯函数） | — | 变更前影响预览（排除本需求原保障后重算） |
| `changeDemand` | `{demandId, patch, expectedVersion?, commit?}` | 版本冲突 `CONFLICT`；已开通先扣旧再评新，失败保留旧保障；整体更新并版本+1 |
| `activateDemand` | `{demandId}` | 校验**部门对服务有有效授权**（按 dept 匹配 grants，兼容旧 appId）；缺口拒绝；**开通锁一次**（幂等）；写保障记录（含 `dept`）并保留原授权（共享模式 `fallbackMode='shared'` 供窗口外使用） |
| `endDemand` | `{demandId}` | 释放关联保障，需求 `ended` |
| `releaseGuarantee` / `adjustGuarantee` | `{guaranteeId}` / `{guaranteeId, patch}` | 调整前排除自身重评；不可行拒绝并保留旧保障 |
| `createGuarantee` | `{dept?, appId?, serviceId, input, output, hitRatePct?, dailyStart?, dailyEnd?, startDate?, endDate?, allowBorrow?}` | 以 `dept` 为主（缺省按 appId 映射）；需部门已有有效授权；超余量拒绝（`GAP`）；保障记录带 `dept` |

### 4.6 产线

| Action | payload | 说明 |
|---|---|---|
| `createLine` | `{name?, modelId, versionId, recipeId, clusterId, topology?, assignments:[{nodeId, role?}], autoDeploy?}` | **范围准入（配方模型须为 text_generation）**；校验配方已发布且有有效基线、**镜像存在/启用/匹配机型与推理框架**、集群就绪同厂、节点同集群/已入组/空闲/健康/租期覆盖/型号匹配、角色完整；`autoDeploy` 默认 `true`（失败时仍返回 `ok:true` 且 `data.line.status='failed'`、`data.warning`） |
| `deployLine` | `{lineId}` | 草稿/清理后的新部署；复核镜像；失败产线需先清理 |
| `cleanupFailedDeployment` | `{lineId}` | 关闭失败/扩容新增占用段（计费至清理时刻），失败产线回 `draft/stopped`，恢复原标准吞吐 |
| `retryDeployLine` | `{lineId}` | 开关未关时拒绝；复核镜像并重新校验部署 |
| `scaleLine` | `{lineId, addNodeIds?, roles?, removeNodeIds?}` | 扩容（新增节点）前**复核镜像**，停用/不匹配拒绝且原供给不变；校验同集群空闲节点；`warmupFail/weightUnreachable` 时启动占用、生成失败任务与 `pendingScale`；成功追加分配并重算吞吐；分离线只加 D 时按 `min(P,D,KV,联测)`；缩容释放占用转闲置，角色不足保持原分配 |
| `stopLine` / `startLine` / `restartLine` | `{lineId}` | 停止保留节点与占用（继续计费、可用=0）；启动/重启恢复 `running`（受故障开关约束；停用镜像不阻断既有线重启运行） |
| `offlineLine` | `{lineId}` | 必须先摘除服务绑定并释放/迁移受影响保障；释放所有节点占用、置 `offline` |

### 4.7 模型服务 / 部门授权 / 调用（去应用）

| Action | payload | 说明 |
|---|---|---|
| `createService` | `{name?, displayName?, callId?, modelId, versionId, description?, lineIds?}` | 调用标识唯一且小写合法；`draft`；初始策略 `capacity` v1 |
| `bindServiceLine` / `unbindServiceLine` | `{serviceId, lineId}` | 仅同模型版本、运行中、未绑其他服务的产线；一产线同一时刻至多归属一个服务；绑定/摘除写入 `lineBindings` 时间切段 |
| `publishService` | `{serviceId}` | 至少一条同版本运行中健康端点产线；`enabled` |
| `toggleServiceStatus` | `{serviceId, enabled}` | 停用/启用（启用走 publish 校验） |
| `setServicePolicy` / `setPolicy` | `{serviceId, policy:{type, weights?, pinnedLineId?}}` | `round_robin / weighted / capacity / pinned`；加权权重须全为正整数；指定产线须属于服务；版本+1 并记录 `policyVersions` |
| `previewPolicy` | `{serviceId, policy?}` | 策略预览/比例/异常提示（不落库） |
| `grantServiceAccess` | `{dept?, appId?, serviceId, mode?, allowBorrow?, rpm?, tpm?, maxConcurrency?, validFrom?, validTo?, guarantee?}` | **按部门授权**（新流程传 `dept`，不传 appId）；`appId` 仅兼容旧数据。同部门+服务唯一；服务须启用；带 `guarantee` 校验余量并创建保障；新授权 id 形如 `GR-{dept}-{serviceId}`（旧 appId 调用保持 `GR-A01-S01` 形式兼容） |
| `updateGrant` | `{grantId, patch:{allowBorrow?, mode?, limits?, validTo?}}` | TPM 低于保障需求下限时冲突拒绝；借用许可同步保障记录 |
| `revokeGrant` | `{grantId?, appId?, dept?, serviceId?}` | 按 grantId / 旧 appId / 部门撤销；释放关联保障、相关借用置 `reclaiming`；部门负责人权限动态失效 |
| `setBorrowPolicy` | `{grantId, allowBorrow}` | 仅保障授权可配置借用 |
| `simulateCall` | **新**：`{serviceId, prompt?, inputTokens?, hitTokens?, outputTokens?, streaming?, requestNo?, dept?}`；**旧兼容**：`{appId?, key?, ...}` | **新直连路径**（不传 `appId/key`）：校验服务存在且启用 → 健康端点/调度策略（产能/轮询/加权/指定产线）→ 记录 `policyVersion/policyType/routeBasis/lineId/endpointId/endpointUrl/traceId` → 写入用量；`dept` 缺省 `'平台演示'`（不选部门/应用也可调用）；默认样例 `1000/700/200`；同 `requestNo` 按 `serviceId+requestNo` 去重。拒绝不改状态且记录 `status:'rejected'` 事件与可读 `rejectCode/rejectReason`（`SERVICE_DISABLED` 服务停用、`NO_HEALTHY_ENDPOINT` 无健康端点、`PINNED_LINE_UNAVAILABLE` 指定产线不可用等）；`streamInterrupted` 记 `failed` 保留实际用量；`hit` 须 `0..input`。**旧路径**（传 `appId`/`key`）：保留 Key/主体/授权/限流校验与旧请求兼容 |
| `onlineTrial` | `{serviceId, dept?, prompt?, requestNo?, inputTokens?, hitTokens?, outputTokens?, appId?}` | `simulateCall` 的流式别名；新 UI 只传 `serviceId`（+可选 `dept`） |
| `issueApiKey` / `rotateApiKey` / `disableApiKey` | 旧应用兼容动作，新流程不使用 | 保留以兼容旧脚本/旧数据 |

### 4.8 用户 / 告警 / 系统

同前：`createUser` / `updateUser` / `grantRole` / `revokeRole` / `toggleUserStatus` / `ackAlert` / `recheckAlert` / `closeAlert` / `updateFactorySettings`。`scope` 可继续用 `{appIds}`，新部门范围可带 `{depts}`。

## 5. 选择器（`selectors.*`，纯函数，可直接 import；`mock/index.ts` 也直接导出）

| Selector | 返回/说明 |
|---|---|
| `MODEL_CATEGORIES` / `MODEL_CATEGORY_VALUES` | 模型类别白名单（固定顺序与中文 label）：`text_generation` 文本生成、`image_generation` 图像生成、`video_generation` 视频生成、`speech_synthesis` 语音合成、`speech_recognition` 语音识别、`embedding` 向量嵌入、`rerank` 重排序、`other` 其他 |
| `labelModelCategory(value)` / `normalizeModelCategory(value)` | 类别中文 label；归一规则：缺失/空 → `text_generation`（旧数据兼容），合法值原样，未知值 → `other` |
| `isTextGenerationModel(model)` / `isRecipeEligibleModel(model)` | 是否文本生成类 / 是否具备进入生产配方、QA、在线推理投产资格（**仅 `category==='text_generation'`**） |
| `MODEL_SCOPE_HINT` / `recipeScopeError(model)` | 统一范围提示“当前仅支持登记与权重版本管理；生产配方、QA 与在线推理投产仅支持文本生成类模型” / 可读拒绝原因（如“仅文本生成类模型支持生产配方、QA 与在线推理投产；当前类别「视频生成」仅支持登记与权重版本管理”） |
| `compatibleImages(state, recipeDraftOrRecipe)` | 只返 `status==='enabled'` 且厂商/卡型/推理框架（名称+版本）匹配的镜像版本；配方草稿只给 `{vendor, chipModel}` 时返回该机型全部已启用镜像（先选机型后镜像下拉）；带 `engine/engineVersion` 再按框架过滤 |
| `filterImageVersions(state, {q?, engine?, engineVersion?, vendor?, chipModel?, runtime?, status?})` | 镜像列表/筛选项：支持按推理框架名称/版本、厂商、具体加速卡型号、运行环境、状态与关键词（名称/repo/tag/版本/框架/状态）筛选；厂商别名归一 |
| `imageVersionById(state, id)` | 按 id 取镜像版本或 null |
| `imageVersionRelatedRecipes(state, imageVersionId)` | `[{id, version, name, status, activeLineCount, runningLineCount}]` 关联配方（含在用产线数） |
| `imageVersionUsageLines(state, imageVersionId)` | `[{lineId, name, status, recipeId, recipeVersion, serviceId, schedulable, reason}]` 引用该镜像的产线及可调度状态 |
| `validateRecipeImage(state, recipe)` | `{ok, reason}`：镜像必须存在、`enabled`、匹配当前配方 `vendor/chipModel/engine/engineVersion/runtime/runtimeVersion`；失败原因如“未选择推理镜像（无匹配推理镜像…）”“镜像版本已停用，请启用或改选镜像…” “镜像与机型/引擎不匹配…” |
| `computeLineCapacity(state, lineId)` | 标准/可用双维、可调度、原因、单元明细、基线缺失 `pending_confirm`；**不因镜像停用而失效**（运行中产线继续服务） |
| `computeServiceCapacity(state, serviceId)` | 汇总同模型版本兼容产线、`schedulableLineIds`、标准/可用双维 |
| `computeLedger(state, {serviceId, fromMs?, toMs?, excludeGuaranteeId?, lineId?})` | 逐窗 `C/L/S/G` 双维与 `guarantees/borrows/lines`；按部门保障聚合 |
| `computeBorrowCap(state, deptOrAppId, serviceId)` | 返回含 `dept`；按部门匹配 grants/guarantees/借用（兼容传入旧 `A01`，自动映射客服部）；客服部可借上限 30,000/6,000、产品部禁借；`guaranteeRecover` 时客服部停止新增借用 |
| `evaluateDemand(state, draft, excludeGuaranteeId?)` / `evaluateDemandRecord` | 需求逐窗评估；`draft` 接受 `dept`/`appId?` |
| `previewPolicy(state, serviceId, draftPolicy?)` | 四种策略逐线健康/权重/比例/警告 |
| `capacitySampleSequence(state, serviceId, n)` | 按产能分配样例（S01 n=9 → L01 5 次、L02 4 次） |
| `computeCostBreakdown(state, from, to)` | 整机租赁成本按租约/分配/占用/绑定切段；`byService/byLine/byNode`、卡时、单位成本 |
| `computeUsageForRange(state, from, to, filter?)` | 用量汇总；`UsageFilter` 新增 `depts?: string[]`（保留 `appIds` 兼容，会按 appId→部门映射命中新部门行）；今日请求按 `dept+service` 汇总；昨日/历史来自 `usageDays` 部门行；更早日期确定性模拟 |
| `computeDayUsage(state, day, filter?)` | 单日明细行（含 `dept`、`serviceId`） |
| `computeHourlyUsage(state, day, filter?)` / `yesterdayHourly` | 24 小时趋势（昨日 20/50/30） |
| `computeRequestStats(state, from, to, filter?)` | 成功率、入口拒绝、命中率、首 Token、峰值并发、吞吐、`byLine/byApp(兼容)/byDept/byService` |
| `filterRequests(state, opts)` | 按时间/`depts`/`appIds`(兼容)/服务/产线/状态过滤（默认排除汇总样本） |
| `computeUtilization(state, serviceId, fromMs, toMs, depts?)` | 按占用段积分可用产能 × 秒数；第 5 参为部门范围（传旧 appId 自动映射部门） |
| `resourceOccupancyRate` / `computeOverview` / `overviewRange` | 资源占用率与总览（数值口径不变） |
| `nodePoolInfo` / `lineFaultInfo` / `lineEndpointHealthy` | 节点五类池状态 / 产线故障原因（不检查镜像停用）/ 端点健康 |
| `computeAlertImpact(state, alert)` | 实时影响：`affectedDepts`（新口径，页面展示部门）、`affectedAppIds`（兼容）、服务、缺口、说明 |
| `guideSteps(state, scenario)` | 05 两条脚本步骤（fresh 11 步：含确认推理镜像、去应用创建，在线体验直接从模型服务调用；ops 9 步：办公室/客服部口径；文案不含应用名） |
| `searchObjects(state, q)` | 对象搜索索引：**移除 app 对象**，新增推理镜像（名称/repo/tag/版本/厂商/卡型/推理框架/运行环境/状态）；**模型 sub 展示类别 label**（`provider · params · 文本生成`）；需求/请求按部门展示 |
| `labelStatus` / `compareRecipes` / `previewDemandChange` / `clockDay` | 中文状态名 / 配方差异 / 变更预览 / 当前模拟日 |

## 6. 权限与路由（`permissions.ts` / `router.ts` / `nav.ts`）

- **身份文案**（内部 id 保持兼容）：`operator` 综合操作员（全部 21 页/全部动作/成本可见，默认 `/overview`）；`appowner` **部门负责人（客服部）**（林晓，`defaultPath: '/services/bindings'`，不再出现“应用负责人/业务应用/授权应用”文案）。
- **允许页面**：部门负责人 `APP_OWNER_ALLOWED_PATHS = ['/services/bindings','/services/requests','/analytics/usage']`；导航/搜索只展示允许项（空组隐藏、组内仅一项提升为一级直达）。
- **数据范围**：`deptScopeIds(state, identity)` → operator `null`；appowner `['客服部']`（来自用户 `scope.depts` / `dept`）。`authorizedServiceIds(state, deptOrAppId)`、`allowedServiceIds(state, identity)` 按部门动态匹配有效授权（兼容旧 appId）。`canTrialService` 仅已授权服务可在线体验。撤权/无授权时 bindings 无服务可试，请求/用量仅含本人部门且不泄露其他部门。
- 导出 helper：`deptScopeIds`、`appScopeIds`/`appIdsForIdentity`（兼容）、`authorizedServiceIds`、`allowedServiceIds`、`canAccessPath`、`canViewCost`、`canTrialService`、`canManageApp`、`canConfigureService`、`filterAppsForIdentity`、`filterServicesForIdentity`、`filterGrantsForIdentity(state, identity, grants)`、`filterRequestsForIdentity(state, identity, requests)`（按部门）、`canAccessObject`、`visibleNav`、`scopedSearch`、`scopeHint`。**Track 必须通过同一套 helper 过滤数据**。
- **导航/页号**（7 个一级入口 / 20 个二级菜单 / 21 个业务页面，编号稳定）：
  - P01 `/overview`（一级直达）；
  - 算力管理 P02–P05 不变（4）；
  - 模型管理（4）：`/models/repository`(P06 模型仓库)、`/models/images`(**P22 推理镜像**)、`/models/recipes`(P07 生产配方)、`/models/baselines`(P08 QA 基线)；
  - 生产管理 P09–P11 不变（3）；
  - 服务管理（2）：`/services/bindings`(P12 模型服务)、`/services/requests`(P14 请求记录)；**P13 业务应用退役**；
  - 运营分析 P15–P17、系统管理 P18–P21 不变。
  - `pageIdForPath('/models/images') === 'P22'`；新页面根元素 `data-testid="page-P22"`（当前 `pages/models/index.tsx` 提供最简 stub，页面 Track 整体替换）。
- **旧链接安全跳转**：`/services/apps`、`/services/apps/...`、`?app=A01`、`?id=A01` 等由 `router.resolveRoute` 路由级重定向：
  - 目标 `/services/bindings`（replace），notice/toast 固定 `业务应用入口已下线，已转到模型服务`；
  - 若 query/路径含 app 且当前身份能识别其关联服务（如旧 A01/客服部 → S01）**且该身份有权访问该服务**，跳 `/services/bindings?service=S01`；否则回到 `/services/bindings`（不带 service）；
  - 若该身份不能访问 bindings，则跳转到其允许的默认落地页/返回无权限提示，不白屏、不跳旧 V2、不循环；
  - 请求记录/操作日志等旧深链带 `?app=` 时安全转换为 `?dept=部门` 并给出说明（或移除 app 筛选并提示），不泄露其他部门。
  - 路由解析结果 `{kind:'page'|'no_permission'|'not_found', page, path, query, fullPath, forbiddenPath?, redirectTo?, notice?, noticeTone?}`；对象深链 `?id=`/尾段 ID 校验存在性与权限，不存在/无权回列表并 toast 原因；`App` 以 `identityEpoch + pageId` 为 key 重挂载页面。
  - `/models/images?id=IV-01` 等镜像对象深链纳入 `OBJECT_TYPES`（operator 可见）。

## 7. 关键不变量与演示开关口径

- **05 底稿数值全部保持不变**（自检 238 项，详见 `selfcheck.ts`，浏览器 `window.__v3SelfCheck()`）：
  - 昨日：受理 1,000,000 / 成功 999,800 / 输入 72 亿 / 命中 50.4 亿 / 输出 14.4 亿 / 产量 86.4 亿；成功率 99.98%、命中率 70%；小时趋势 20%/50%/30% 与合计一致。
  - 昨日部门四行：客服部/S01 400000/399920/2.5e9/1.75e9/5e8；产品部/S01 250000/249950/1.5e9/1.05e9/3e8；办公室/S01 150000/149970/1e9/7e8/2e8；办公室/S02 200000/199960/2.2e9/1.54e9/4.4e8（合计与旧应用四行完全一致）。
  - 昨日成本：L01 384 卡时 3,840；L02 384 卡时 2,400；L03 384 卡时 3,840；闲置 384 卡时 2,400；S01 768 卡时 6,240 / 产量 60 亿 / 1.04 元每百万；S02 3,840 / 26.4 亿 / 1.45；工厂 1,536 卡时 12,480 / 86.4 亿 / 1.44。
  - 今日 08:00：累计 4,160（部署 3,360 + 闲置 800）；每小时总租金 520（部署 420 + 闲置 100）。
  - S01 标准/可用 180,000/36,000、剩余 100,000/20,000；客服部可借上限 30,000/6,000；产品部禁借；办公室共享独立记录（S01/S02）。
  - 演示二（主体改为部门）：办公室 S01 09:00–18:00 需求 120,000/24,000、缺口 20,000/4,000；扩产 L02（AS-03）后 C=220,000/44,000、分流 5:11 / 6:11（5:6）；开通后 09:00 保障 200,000/40,000、剩余 20,000/4,000（保留原共享回退）；09:00 累计租金 4,680（部署 3,830 + 闲置 850）、S01 累计 2,390（最后一小时 310，原 260）；注入 L02 故障后 C=100,000/20,000、缺口 100,000/20,000、故障继续计费；恢复后告警可关闭；18:00 后保障 80,000/16,000、剩余 140,000/28,000。
  - 策略：按产能 9 次 = 5:4；轮询 4 次 = 2:2；加权 3:1 完整周期 = 3:1；指定产线不可用时明确失败。
  - 新请求/直连调用默认 `1000/700/200` 计 1,200 Token（输入 1000 + 输出 200，命中 700 为输入子集）、命中率 70%；重复请求号去重不重复计量。
- **模型类别与范围准入不变量（v3）**：8 类白名单与中文 label 固定；`createModel` 必填 category；`text_generation` 的 `maxContext` 为正整数（缺省 32768）且配方仍校验 context ≤ 上限；非文本类别忽略/存 0、不因缺少 context 失败，权重版本登记/校验/启停对所有类别共用；**仅 `text_generation` 可创建/复制/改版/编辑切换配方并进入评测、基线、发布与产线投产**（`MODEL_SCOPE`）；旧 v1/v2 无 category 模型迁移为 `text_generation` 且数据保留。
- **推理镜像不变量**：预置 IV-01/IV-02 均在 fresh/ops 中已启用；现有/模板配方全部可匹配（R01/R03/R04/T01/T04→IV-01，R02/R05→IV-02）；已启用/已发布镜像不可原地改推理框架，必须新建版本；停用不改写配方/产线，运行产线继续服务；历史配方/产线保留原镜像引用与快照。窗口/引擎匹配严格按 `vendor+chipModel+engine+engineVersion+enabled`；运行环境由镜像派生。
- **faults 口径**：
  - `l02Fault`：L02 故障不可调度（AS-01/02 标签故障），占用继续计费；告警 `L02-FAULT`（critical）+ 处理任务 `fault_repair`；缺口按当前台账实时算；`recoverL02` 置 `recoveredAt` 并完成任务，告警此时才可关闭。
  - `endpointFail`：L01 端点失效，网关/台账将其从候选剔除（S01 仅剩 L02），告警 `L01-ENDPOINT`；关闭恢复。
  - `warmupFail` / `weightUnreachable`：下一次部署/扩容在“预热”/“加载权重”步骤失败（新增节点占用已开始计费，清理后释放；原供给不变），告警 `WARMUP-FAIL`/`WEIGHT-UNREACHABLE` 或任务失败告警；关闭后清理并重试可成功。运行中产线不受影响。
  - `guaranteeRecover`：**客服部**实时用量 20,000/4,000 → 42,000/8,400（同步 `realtimeUsage.客服部` 与兼容 `A01`）；停止新增借用（maxBorrow=0、availableNow=0），**办公室**活动借用置 `reclaiming` 并生成 `BORROW-RECLAIM` 告警；推进 ≥15 分钟后借用置 `returned`；关闭开关恢复原用量与借用状态。
- **假设**：扩展效率 1；分离线 KV/联测上限由 `roleSpec.pd.kvSupportedUnits`；U 维度按 `1000/200`（5:1）样例；历史 7/30 天模拟缩放；审计密钥/地址字段自动脱敏；新直连去重按 `serviceId+requestNo`，旧 appId 调用按 `appId+requestNo`。

## 8. 受控通用事务 `tx(fn, meta?)`

同前：`const res = tx((draft) => { ... }, meta)` 自动获得深拷贝、回滚、`reconcileState`（含 `images` 别名同步）、持久化、订阅通知与审计；`meta`: `{ action?, actionLabel?, objectType?, objectId?, objectName?, audit?, reconcile?, before?, after?, result?, reason?, taskId? }`。仍建议优先使用内置 action 以获得 04/镜像规则校验与幂等。

## 9. 底座文件清单

- 入口：`web/v3.html`、`web/vite.v3.config.ts`、`web/src/v3/main.tsx`、`web/src/v3/App.tsx`
- 壳与 UI：`web/src/v3/shell/{Sidebar,Topbar,SearchModal,DemoDrawer,ui}.tsx`、`components/Icon.tsx`、`styles.css`、`format.ts`
- 路由/权限/契约/导航：`router.ts`、`permissions.ts`、`nav.ts`、`contract.ts`
- Mock：`web/src/v3/mock/{types,time,depts,image-utils,seed,migrate,selectors,costing,usage,reconcile,actions-utils,actions-infra,actions-flow,actions-images,store,index,selfcheck}.ts`、`API.md`
- 模型类别改版（v3）：`types.ts`（`ModelCategory` + `ModelRecord.category`）、`seed.ts`（M01–M03 均为 `text_generation`、`version: 3`）、`migrate.ts`（缺 category 归一 + version 3）、`store.ts`（接受 v1/v2/v3）、`selectors.ts`（`MODEL_CATEGORIES`、`labelModelCategory`、`isTextGenerationModel`、`isRecipeEligibleModel`、`recipeScopeError`、`MODEL_SCOPE_HINT`、`searchObjects` 类别 label）、`actions-infra.ts` / `actions-flow.ts`（`createModel` 类别必填与范围准入）、`pages/models/{p06,p07,p08}.tsx`（新增模型类别表单/筛选/列/范围提示；P07 下拉仅文本生成）
- 页面 stub：`pages/{overview,compute,models,production,services,analytics,system}/index.tsx`（`pages/models/index.tsx` 含 `/models/images` P22 占位；`pages/services/index.tsx` 已移除 `/services/apps`；Track 整体替换各自目录）

## 10. 已知边界

- 历史利用率/故障时间线：成本按占用段与绑定段精确切分；利用率按占用段积分当前可用产能，故障开关视为当前状态（不回溯历史窗口）。昨日及以前费用由 seed 占用段起算。
- 旧页面 Track 尚未替换：`pages/production/**`、`pages/services/P12/P13/P14`、`pages/analytics/**`、`pages/system/**` 等旧实现仍引用旧 app 字段/文案（共享底座仅保证其可编译构建；页面 Track 将整体替换为部门/镜像口径）；`pages/models/index.tsx` 的 `/models/images` 与 `pages/services/index.tsx` 已按冻结决策做最小 stub 更新。
- 跳过“配额/并发”真实排队：`running` 状态请求可由 Track 用 `tx` 或扩展 payload 模拟；`simulateCall` 同步完成或拒绝。
- 镜像仓库/tag 校验为模拟（`harbor.mock.local/...` 或 `mock://images/...`），不访问网络。
- 旧本地 Mock 中已被用户修改过的 `apps` 对象保留原样（不删除/不清零），但新 UI、搜索、引导与权限展示统一改用部门。