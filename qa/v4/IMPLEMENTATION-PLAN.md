# Token 工厂 V4.0 实施协作契约（2026-12-29）

本文件是 V4.0 首期开发的分工、文件归属、技术契约与验收基线。产品定义以 `docs/v4.0/README.md` 与 `01–06` 七册为准，视觉以 `docs/v4.0/prototypes/overview.html` / `overview.png` 为准，架构以 `architecture.png` 为准。

## 1. 基线与隔离红线

- 本地共同基线：`main` @ `a5f0d94`（tag `v4.0-design-baseline-2026-12-29`），包含 README.md、`docs/v4.0/` 七册与 `prototypes/` 全部图与首页原型；工作区已核对干净。
- V4 使用独立入口与独立存储，不触碰旧版：
  - 新增：`web/v4.html`、`web/vite.v4.config.ts`、`web/src/v4/**`、`web/dist-v4/**`（构建产物，不提交）。
  - `web/package.json` 仅新增 `build:v4` 脚本；不改动已有脚本/依赖（不新增第三方依赖）。
  - 禁止改动：`web/index.html`、`web/v3.html`、`web/vite.config.ts`、`web/vite.v3.config.ts`、`web/src/App.tsx`、`web/src/v3/**`、`web/src/v21/**`、`web/src/pages/**`、`web/src/styles.css`、`web/dist/**`、`web/dist-v3/**`、`backend/**`、`data/**`、`docs/v4.0/**` 现有七册与原型、旧 V3 预览（18290）。
  - 不改旧版运行数据、不接实机/真实集群/真实凭据、不推远端、不做性能专项、不删除既有 worktree。
- V4 端口：`18390`（V3 预览保留在 18290）。
- 存储隔离：localStorage 前缀 `tf-v4:`，两套场景各自独立 key：`tf-v4:scenario:fresh:v1`、`tf-v4:scenario:ops:v1`，当前场景 `tf-v4:active-scenario:v1`。重置只影响当前场景；刷新保留场景、页面与进度。

## 2. 目录与技术约定

- `web/v4.html`：V4 独立 HTML 入口，加载 `/src/v4/main.tsx`。
- `web/vite.v4.config.ts`：独立 Vite 配置，`base: '/'`，`outDir: 'dist-v4'`，`rollupOptions.input: 'v4.html'`，History API SPA fallback 到 `v4.html`（参照 `vite.v3.config.ts`），preview `127.0.0.1:18390`。不代理 `/api`、`/v1`、`/healthz`。
- `web/package.json`：新增 `"build:v4": "tsc -b && vite build --config vite.v4.config.ts"`。
- 技术栈沿用 React 19 + TypeScript + Vite 6，不引入新依赖，纯前端 + Mock。
- 页面路由使用 History API，路径见第 3 节；根路径 `/` 重定向到 `/overview`；未知路径在 V4 内给出可恢复提示或回 `/overview`，不跳旧版。
- 默认进入 `ops` 日常运营场景（有可看数据），`fresh` 从零建厂场景独立重置后为空厂投建指引。场景切换前若存在未保存表单应提示；刷新保留当前路由与数据。

## 3. 导航、页面与文件映射（8 一级 / 30 二级 / 31 页）

| 一级入口 | 二级菜单 / 页面 | 路由 | 页面模块 | 归属 |
|---|---|---|---|---|
| 生产总览 | P01 生产总览（直达） | `/overview` | `pages/overview/index.tsx` | gg |
| 算力管理 | P02 算力中心 | `/compute/centers` | `pages/compute/P02.tsx` | 算力与模型 |
| 算力管理 | P03 算力池 | `/compute/pool` | `pages/compute/P03.tsx` | 算力与模型 |
| 算力管理 | P04 计算集群 | `/compute/clusters` | `pages/compute/P04.tsx` | 算力与模型 |
| 算力管理 | P05 资源组 | `/compute/groups` | `pages/compute/P05.tsx` | 算力与模型 |
| 模型管理 | P06 模型仓库 | `/models/repository` | `pages/models/P06.tsx` | 算力与模型 |
| 模型管理 | P07 推理镜像 | `/models/images` | `pages/models/P07.tsx` | 算力与模型 |
| 模型管理 | P08 生产配方 | `/models/recipes` | `pages/models/P08.tsx` | 算力与模型 |
| 模型管理 | P09 QA 评测 | `/models/qa` | `pages/models/P09.tsx` | 算力与模型 |
| 生产管理 | P10 产品线 | `/production/products` | `pages/production/P10.tsx` | 生产与调度 |
| 生产管理 | P11 生产线 | `/production/lines` | `pages/production/P11.tsx` | 生产与调度 |
| 生产管理 | P12 客户管理 | `/production/customers` | `pages/production/P12.tsx` | 生产与调度 |
| 生产管理 | P13 生产需求 | `/production/demands` | `pages/production/P13.tsx` | 生产与调度 |
| 生产管理 | P14 产能台账 | `/production/ledger` | `pages/production/P14.tsx` | 生产与调度 |
| 生产调度 | P15 推理网关 | `/scheduling/gateway` | `pages/scheduling/P15.tsx` | 生产与调度 |
| 生产调度 | P16 调度策略 | `/scheduling/policies` | `pages/scheduling/P16.tsx` | 生产与调度 |
| 生产调度 | P17 请求记录 | `/scheduling/requests` | `pages/scheduling/P17.tsx` | 生产与调度 |
| 生产监控 | P18 算力监控 | `/monitoring/compute` | `pages/monitoring/P18.tsx` | 监控分析与系统 |
| 生产监控 | P19 集群监控 | `/monitoring/clusters` | `pages/monitoring/P19.tsx` | 监控分析与系统 |
| 生产监控 | P20 生产线监控 | `/monitoring/lines` | `pages/monitoring/P20.tsx` | 监控分析与系统 |
| 生产监控 | P21 产品线监控 | `/monitoring/products` | `pages/monitoring/P21.tsx` | 监控分析与系统 |
| 生产监控 | P22 网关监控 | `/monitoring/gateway` | `pages/monitoring/P22.tsx` | 监控分析与系统 |
| 生产监控 | P23 告警中心 | `/monitoring/alerts` | `pages/monitoring/P23.tsx` | 监控分析与系统 |
| 运营分析 | P24 生产分析 | `/analytics/production` | `pages/analytics/P24.tsx` | 监控分析与系统 |
| 运营分析 | P25 效率分析 | `/analytics/efficiency` | `pages/analytics/P25.tsx` | 监控分析与系统 |
| 运营分析 | P26 质量分析 | `/analytics/quality` | `pages/analytics/P26.tsx` | 监控分析与系统 |
| 运营分析 | P27 成本分析 | `/analytics/cost` | `pages/analytics/P27.tsx` | 监控分析与系统 |
| 运营分析 | P28 客户分析 | `/analytics/customers` | `pages/analytics/P28.tsx` | 监控分析与系统 |
| 系统管理 | P29 工厂设置 | `/system/factory` | `pages/system/P29.tsx` | 监控分析与系统（系统页） |
| 系统管理 | P30 用户与权限 | `/system/users` | `pages/system/P30.tsx` | 监控分析与系统（系统页） |
| 系统管理 | P31 操作日志 | `/system/audit` | `pages/system/P31.tsx` | 监控分析与系统（系统页） |

- `web/src/v4/nav.ts` 导出 `PageId`、`PAGE_META`、`NAV_GROUPS`（7 个二级组 + 生产总览直达，共 8 个一级入口）、`PAGE_BY_ID/PATH`、`pageMetaOfPath`；`pages/registry.ts` 按 PageId 汇总默认导出组件。
- 导航：浅灰侧栏、单色图标、浅蓝选中、白底内容、紧凑表格；只展开当前组；权限过滤后空组隐藏；支持搜索（⌘K）；窄屏抽屉导航。
- 顶栏必须显示：工厂名、`模拟环境`、当前角色、模拟时间、场景切换（从零建厂 / 日常运营）、故障注入、重置、告警通知、个人信息、功能搜索。演示控制保留 `data-testid`：`scenario-fresh`、`scenario-ops`、`demo-reset`、`demo-reset-confirm`、`advance-clock`、`role-select`、`inject-fault`（具体控件名可由 gg 调整，但需在交付说明列出实际选择器）。

## 4. 文件归属（硬边界，禁止越界修改）

| 归属 | 文件范围 | 交付重点 |
|---|---|---|
| 基础/Mock 引擎 worker | `web/v4.html`、`web/vite.v4.config.ts`、`web/package.json`（仅加 build:v4）、`web/src/v4/main.tsx`、`App.tsx`（基线壳层）、`router.ts`、`nav.ts`、`format.ts`、`permissions.ts`、`styles.css`（基线）、`shell/**`（基线）、`components/ui.tsx`（基线）、`pages/**`（31 个 stub）、`mock/**`（types/store/seed/time/core/index/selfcheck 与域 stub）、`qa/v4/IMPLEMENTATION-PLAN.md` 不改 | 独立入口、31 页路由与 stub、两场景完整 seed、统一可重置隔离 store、核心产能/成本/总览选择器、演示控制、构建与 18390 预览、自检 |
| bot:gg | `web/src/v4/App.tsx`、`web/src/v4/shell/**`、`web/src/v4/components/**`、`web/src/v4/styles.css`、`web/src/v4/pages/overview/**` | P01 生产总览视觉与体验（按 overview.html/png）；公共视觉组件与壳层；趋势输入/输出/利用率切换与悬停；风险→产品线→产能台账时间窗下钻；不碰 mock/router/nav/其他页面；不做杂项/全量 QA |
| bot:cc（生产与调度） | `web/src/v4/pages/production/**`、`web/src/v4/pages/scheduling/**`、`web/src/v4/mock/production.ts`、`web/src/v4/mock/scheduling.ts`（可新增同目录子文件） | P10–P17 页面与领域 Mock：产品线/生产线分离、建线与扩缩预热联验、客户级预留、需求五类折算、逐窗台账、扩产复评确认保障、基础网关无运行时保供承诺提示、轮询/加权/指定产线、模拟调用与追踪、请求记录、06 运营主线与故障恢复成本联动 |
| worker 算力与模型 | `web/src/v4/pages/compute/**`、`web/src/v4/pages/models/**`、`web/src/v4/mock/compute.ts`、`web/src/v4/mock/models.ts` | P02–P09：登记中心/工厂/节点、接管、建集群划组、模型/版本/权重、镜像、配方配方校验送评、QA 基线发布；支持 06 fresh 步骤 1–5；非文本模型可登记不可投产 |
| worker 监控分析与系统 | `web/src/v4/pages/monitoring/**`、`web/src/v4/pages/analytics/**`、`web/src/v4/pages/system/**`、`web/src/v4/mock/ops.ts`、`web/src/v4/mock/system.ts` | P18–P31：监控 5 分钟/15 分钟/1 小时/6 小时/24 小时切换、告警规则/处理/恢复/关闭、生产/效率/质量/成本/客户分析、五类成本守恒与统一单位成本、工厂设置/用户权限/操作日志；P18–P28 与系统 3 页归属同一 worker |

共享文件禁令：除表内归属外，任何 Track 不得修改 `mock/store.ts`、`mock/types.ts`、`mock/seed.ts`、`mock/time.ts`、`mock/core.ts`、`mock/index.ts`、`mock/selfcheck.ts`、`nav.ts`、`router.ts`、`pages/registry.ts`、`App.tsx`、`shell/**`、`components/**`、`styles.css`、`web/package.json`。若发现契约缺口，在回报中列明，不自行改共享文件。

## 5. Mock 引擎契约

- `mock/types.ts`：覆盖 01 册全部业务对象：center/factory/pool/node/card/agent/cluster/group、model/modelVersion/weight/image/recipe/qaRecord/qaBaseline/sceneBaseline、productLine/lineBinding/productionLine/instance、customer/demand/reservation、gateway/policy/request/attempt、alert/alertRule/auditLog/user/settings、usage/cost 等。状态带 `version`、`scenario`、`clock`、`seq`。
- `mock/store.ts`：
  - `getState()`、`useV4<T>(selector)`、`useV4Store()`、`tx(fn, meta?)`（写操作统一入口，写操作日志/审计，防重复提交）、`subscribeStore`。
  - `getScenario()`、`switchScenario(scenario)`、`resetScenario(scenario?)`（仅当前场景）、`advanceClock(ms|toIso)`、`setClock`、`getRole()`、`setRole(role)`、`setFaultInjection`/`injectFault`。
  - 持久化到 `tf-v4:` 独立 key，`isValidState` 校验，刷新保留；不改 V3 任何 key。
- `mock/seed.ts`：
  - `fresh`（从零建厂）：仅预置身份、机型目录/表单样例；无中心/工厂/节点/模型/产线/客户/请求；总览显示投建指引。
  - `ops`（日常运营）：模拟日 2026-12-29 08:00（北京时间），杭州一厂 F01，5 台节点每台 8 卡：NV01/NV02（H800，租金 80 元/时/台，L01），AS01/AS02（昇腾 910B，租金 50 元/时/台，L02），AS03 空闲（50 元/时）；两个同构集群；L01 标准/有效产能 100,000 / 20,000 Token/s，L02 80,000 / 16,000；PL01 关联 L01、L02，标准/有效 180,000 / 36,000；客户 C01 全天保障 80,000 / 16,000；小时租金 310 元 = 生产 260 + 闲置 50；全厂 40 卡部署率 80%。预置模型/版本/权重/镜像/配方/QA-01 标准基线（命中率 60%）、调度策略（轮询）、网关、昨日/近 7 日/近 30 日历史统计与请求样本、告警规则与示例告警历史、三个角色账号与少量操作日志。
- 06 验收关键数值（必须自检）：
  - C02 申请 09:00–18:00 保障，1,440 RPM × 5,000/1,000 → 120,000 / 24,000；08:00 剩余 100,000 / 20,000，缺口 20,000 / 4,000；尚无已保障缺口。
  - L02 2→3 台（AS03）预热期间原有效产能不变，通过联验后 L02 120,000 / 24,000，全线 220,000 / 44,000。
  - 复评确认后：08:00 保障 80,000/16,000；09:00 起保障 200,000 / 40,000，剩余 20,000 / 4,000；09:00 全厂小时租金 310 不变，生产 310、闲置 0。
  - L02 整线故障：有效产能降为 100,000 / 20,000，保障 200,000 / 40,000 不变，缺口 100,000 / 20,000；P23 产生告警，轮询仅可选 L01；恢复并复验后恢复全部能力，告警自动恢复，操作员记录原因后关闭；故障时段可查。
  - 推进 18:00：C02 到期，剩余 140,000 / 28,000，AS03 仍占用计租不自动缩容。
  - 独立成本对照：重置 ops，08:00–09:00 不扩容无故障，累计处理 1 亿 Token（输入/输出/命中按 05 口径），40 卡时中生产 32、闲置 8；生产成本 260、总租金 310，单位成本 2.60 / 3.10 元/百万 Token；零处理量费用保留、单位成本为空。
  - 基础网关不执行客户级抢占/优先调度/严格吞吐兜底；确认保障界面必须展示“已预留，网关未启用客户优先调度”。
  - fresh 主线：步骤见 06 §2，标准输入 50,000、输出 10,000、命中 60%；首笔调用输入 1,000、命中 600、输出 200 → 处理量 1,200、未命中输入 400；重看请求不增加处理量。
- 域 Mock 文件归属：`mock/compute.ts`、`mock/models.ts`、`mock/production.ts`、`mock/scheduling.ts`、`mock/ops.ts`、`mock/system.ts`。基线 stub 可编译；对应 Track 在自己的分支内替换/扩展，导出统一从 `mock/index.ts` 透出。Track 新增的函数直接放在自己拥有的域文件里即可。
- 权限：`permissions.ts` 导出角色 `admin | operator | viewer`（管理员/操作员/查看者）与 `can(role, action)`；读操作三角色可见（操作日志除外：管理员全厂、操作员仅本人、查看者无），写操作管理员/操作员可操作，系统设置编辑与用户角色管理仅管理员。页面写操作必须走权限校验与 `tx`，查看者不显示可触发写操作的快捷入口。
- QA 钩子：`main.tsx` 挂 `window.__v4 = { getState, getScenario, switchScenario, resetScenario, advanceClock, setRole, actions, selectors, call, tx }` 与 `window.__v4SelfCheck()`；不得请求 `/api`、`/v1`、`/healthz`；不接后端。

## 6. 共享组件与视觉基线

- 基线 `components/ui.tsx` 至少提供（签名可加可选参数，删除/改必选参数禁止）：`PageHeader`、`Panel`、`Btn`、`Tabs`、`Badge`、`StatusBadge`、`Metric`、`Modal`、`EmptyState`、`Field`。基线 `styles.css` 定义中性配色与字体，gg 负责按原型升级视觉，但必须保持导出名、props 兼容、现有 `data-testid` 不被破坏。
- 视觉基准（`overview.html` / `overview.png`）：浅灰侧栏 `#f6f8fb`、蓝色主色 `#2366e8`、浅蓝选中 `#e6efff`、白底卡片/表格、圆角 8–10px、紧凑表格 13px、数值右对齐、状态用文字+颜色、趋势图输入/输出/利用率切换与悬停采样、资源部署环形图与机型分布、异常与待办三项入口、页面最大宽度约 1840px、响应式断点 1180/970/610px。顶栏包含模拟环境标签与演示控制。
- 其他页面使用同一视觉语言与基线组件；页面局部样式放各自目录 CSS 或内联，不污染全局；如需全局 token 使用 `styles.css` 已定义变量（基线提供 `--v4-blue`、`--v4-line`、`--v4-mut`、`--v4-bg` 等）。

## 7. 协作流程与验收

1. 基础/Mock 引擎 worker 在 `main` 工作区完成基线提交并启动 18390 预览（首个可用预览）。
2. 各 Track 从基线提交创建独立分支/worktree，仅改自己归属文件；`cd web && npm run build:v4` 通过、`window.__v4SelfCheck()` 通过、自身页面定向验证通过；提交本地 commit，不 push；工作区干净；回报分支/HEAD、改动文件、验证结果、未覆盖项。
3. 集成：按依赖合并到 `main`，冲突由集成者处理；合并后统一构建、桌面冒烟与截图（真实 headless Chrome 可用 `web/tests/browser/cdp.mjs`，参考 `qa/v3` 脚本），证据放 `qa/v4/`，截图放 `qa/v4/screenshots/`。最终 18390 预览保持可用。
4. 主线验收（优先）：P01 首页可点击；fresh 步骤 1–9 从零建厂到首笔调用；ops 客户 C02 需求缺口 → 扩产 → 复评确认 → 09:00 保障生效 → L02 故障告警 → 恢复复验关闭 → 18:00 到期；独立成本对照；两场景独立重置与刷新保留。
5. 全量范围：8 个一级入口、30 个二级菜单、31 页可达、无空白页、无越权写操作、无 `/api` 请求；未完成与未验项如实列出。