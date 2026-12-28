# Token 工厂 V2.0 · 导航与浅色高效版最终 QA 验收报告

版本 1.0 · 2026-12-28 · 导航/侧栏/产能台账/演示直达最终黑盒验收（真实 headless Chrome + 隔离临时库，不改生产代码、不碰仓库 `data/`、未推送远端）。

- **最终验收基线 main**：`f42c315`（`fix(v2/ui): QA navigation follow-ups D1-D4`，基于 `62ba4d7`；在浅色高效版 `62ba4d7` 之上升级关闭 D1–D4；后端租户域修复 `7ea82f0` 经 `e0a8dc0`/`ce5f53e` 已合入；前端 `f42c315` 未改 backend/未碰 data/）。
- **QA 分支 / 合并**：`atorber/tf-v2-nav-qa`；已同步合并 `62ba4d7`（`952388d`，首轮全量矩阵与证据 `a32233b`）与最终 `f42c315`（merge commit `b54c834`），本报告与脚本/证据随 QA 提交落库（HEAD 见 `git log -1`）。首轮 92 张截图归档 `archive-62ba4d7/screenshots/`（D1–D4 修复前历史对照）；当前 `screenshots/` 为 f42c315 复验后最终浅色证据（103 张）。
- **视觉版本说明**：本报告只采用浅色高效版（45 项设计确认后版）截图与断言。旧深蓝版 `ce5f53e` 及更早 `236d658` 截图/脚本/结果已移入 `archive-236d658/`、`archive-ce5f53e-deepblue/`，仅作历史线索，**不作为最终证据**。参考设计图：`/Users/luyuchao/.codex/generated_images/01a2b7d2-4ddc-7510-b72d-fe443cd1eab8/exec-20c5288c-60e3-4956-9291-27186a2e7773.png`。
- **环境**：macOS Darwin 25.6.0 · Apple Silicon (darwin/arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3 · 系统 Google Chrome（`--headless=new`，CDP；复用 `web/tests/browser/cdp.mjs` 驱动）· Vite 6.4.6。
- **隔离与种子**：
  - QA 扩展种子：`backend/acceptance/browser/seed/main.go`（QA 夹具，不进入生产启动路径；保留原角色/企业种子，新增 field whitelist 与 12 条真实 M1 产线/机型/拓扑/状态 + 容量快照 + M2 `CapacityLedger` 12 条（2 个时窗：2026H1 / 2026H2）+ `CapacitySlice` + `Reservation`（2 条）+ `MaintenanceWindow`（1 条）；全部经真实 `st.Mutate` 写入隔离临时库）。仅用于隔离演示，不代表生产种子。
  - 运行临时库：`/tmp/tf-v2-navqa-seed`（导航主验收 18082）、`/tmp/tf-v2-navqa-seed2`（字段/租户/UI 18085）、`/tmp/tf-v2-navqa-nondemo`（非演示生产配置 18083）、`/tmp/tf-v2-m5-seed`（既有 M5 浏览器回归 18080，使用原 canonical 种子以避免扩充产能夹具影响 M5 B3 容量冲突断言）。仓库 `data/` 全程未读未写。
  - 企业角色合成令牌：`usr-ent-gx`/`usr-ent-cmb`/`usr-developer`/`usr-tenant-admin`/`usr-tenant-finance` 均按真实企业/租户角色带 `tid`（guosen=t-gx、cmb=t-cmb；合成企业角色绑定 t-gx）；`usr-finance`/`usr-planner` 等按原种子。
  - 预览启动说明：见 [`PREVIEW.md`](PREVIEW.md)（隔离种子与服务启动、`open "http://localhost:18190/?demo=admin&next=/capacity/ledger"` 一次直达浅色版产能台账；企业直达 `?demo=guosen&next=/console/monthly-bills`）。

## 1. 结论与判定

**通过（PASS，D1–D4 全部关闭/记录限制，无未关闭阻塞缺陷）。** 最终 main `f42c315` 在浅色高效版 `62ba4d7` 之上修复 QA 遗留 D1–D4；导航/侧栏/组件风格/产能台账/演示直达与首轮缺陷修复均通过独立真浏览器验收；所有授权角色可达、无白屏/404/console error/死链；权限、字段白名单与租户隔离保持。

- **f42c315 定向复验**（`run-fix-verify.mjs`，D1–D4 + 关键回归）：**16/16 PASS**（详见 §8）：D1 容量管理读取真实 `line-e2e` 快照渲染 `200,000 / 40,000`、`PD 混合`、`无样本`，无白屏/console error；D2 顶级直达/子项/父分组/收起态选中均为品牌蓝 `rgb(31,107,255)`；D3 产能台账页面/趋势/抽屉/弹窗/属性内部话术扫描 **0 命中**；D4 账户/对账金额默认隐藏→勾选显示（隐藏 35→0、2→0，含 ¥），费用明细开关可用，用量查询无金额字段故无 toggle（记录限制），owner 页面直达拒绝 + API 403。
- 主验收（`run-nav-qa.mjs`，15 角色 × 全部可见入口/Tab/页面（116 页面记录）+ 深链/刷新（55 规范路径）+ 旧 61 路由 + 权限/API/字段/文案/帮助/Tab/单项提升/手风琴/收起，62ba4d7 全量矩阵基线）：原始 **461/467**；6 项失败中 5 项为脚本选择器/断言口径（已修正脚本并经 `run-nav-supplement.mjs` **7/7 PASS** 复验）；1 项真实文案残留 D3 已在 f42c315 修复并由定向复验 0 命中关闭。首轮角色/路由矩阵在 f42c315 上由定向回归（7 组/单项提升/旧路由/演示直达/UI 56 项）复核无回退。
- UI 专项（`run-final-ui.mjs`，浅色视觉/滚动条/图标/搜索通知个人中心/窄屏/企业回归/产能台账/演示直达/真实锁定写入；f42c315 重跑）：**56/56 PASS**。
- 字段白名单 + 租户隔离 API（`run-field-boundary.mjs`）：**9/9 PASS**（受限字段仅白名单、越权字段 403、跨租户 403、无敏感字段）。
- 租户域账单/账户隔离（`run-tenant-isolation.mjs`）：**12/12 PASS**。
- 非演示（生产配置）环境（`run-non-demo.mjs`）：**8/8 PASS**（`?demo=` 被忽略、无演示/帮助/流程 chrome、生产登录落地、深链刷新）。
- 补充代表页 + 统一弹窗/表单断言（`run-extra-shots.mjs`）：**6/6 PASS**。
- 构建：`cd web && npm run build` **PASS**（f42c315：`tsc -b && vite build`，71 modules，JS 714.10 kB / gzip 185.24 kB，CSS 51.76 kB / gzip 10.28 kB；62ba4d7 首轮 712.19/184.87 + 51.49/10.24）。
- 后端定向回归：`go test ./internal/billing ./internal/identity ./internal/accounts ./internal/m3integ` 全 PASS；集成全量 go build/vet/test（含 -tags=m5）由协调人集成验证记录为 0 失败（m0–m5 全绿）。
- 既有浏览器回归 `web/tests/browser/run-m5.mjs`（canonical 种子）：44/55 PASS；失败 11 项全部为**旧菜单标签 `nav-not-found` 脚本漂移**（`费用行`→`费用明细`、合并入口/Tab 改名等），其 API 断言 44/44 全通过，等价页面已由本次全量导航/UI 验收逐页覆盖（详见 §10）。
- 缺陷状态：D1（容量管理快照白屏）✅ 关闭；D2（直达项选中文字色）✅ 关闭；D3（产能台账内部技术话术）✅ 关闭；D4（M3 金额开关）✅ 关闭（限制：用量查询无金额字段故无 toggle；费用明细当前种子无费用行时仅验证开关存在/切换）。无未关闭缺陷；既有 `run-m5.mjs` 旧标签漂移与旧视觉线索保留为说明项（§11 D5/D6）。

## 2. 最终导航结构与交互验收

- 最终 7 个顶层业务项顺序固定（源码 `NAV_GROUPS` 与 DOM 双对照）：**经营总览（直达）、商务管理、算力与模型、生产与产能、生产调度、财务管理、系统管理**；多入口分组命名与入口与确认设计一致（商务管理 4 入口、算力与模型 4 入口、生产与产能 3 入口、生产调度 3 入口、财务管理 5 入口、系统管理 3 入口）。企业/租户角色独立显示「企业控制台」（按 grants 过滤入口，不展示工厂内部组）；工厂内部角色不展示企业控制台。
- **空组隐藏**：无权限置空的分组不渲染（`ROLE-*-GROUPS/STRUCT/TENANT-SEP` 全 PASS）。
- **单项可达组自动提升为同级直达项**：无组标题、无折叠箭头、无重复/组名面包屑；`expectedTopLevel` 与 DOM 顶层节点逐角色比对全 PASS。覆盖单项/少项角色：
  - `engineer` / `qa`：仅「配方与评测」直达项（截图 `nav-promoted-engineer-home.jpg`、`nav-promoted-qa-home.jpg` 等）；
  - `planner`：「客户与商机」「算力供应」两个单项直达项 + 「生产与产能」分组（截图 `nav-promoted-planner-home.jpg`）；
  - `admin`：「经营总览」直达项 + 折叠的 6 个多入口分组。
- **默认仅当前组展开 + 手风琴 + 当前组自动展开**：各角色默认展开组与期望完全一致（如 admin 首页直达项 → 所有多入口组折叠；enterprise 角色首页 → 仅「企业控制台」展开；ops/planner 等按当前组展开）；折叠/展开切换与路由跳转/深链后当前组自动展开、面包屑同步（`ROLE-*-DEFAULT-COLLAPSE/COLLAPSE/AUTOEXPAND` 全 PASS）。
- **收起模式**：顶栏折叠按钮切换侧栏宽度 232 → 64px（`side.collapsed`），图标保留、展开恢复；截图 `nav-sidebar-collapsed.jpg`。
- **面包屑**：直达/单项提升无组名/无重复片段；合并入口为「组 / 入口 / Tab（多 Tab 时）」且入口名与 Tab 同名时去重（如 `算力与模型 / 模型仓库`）；全角色逐页对照 PASS。
- **图标**：顶级行/直达项全部为单色线性 SVG（`Icon` 组件，`fill=none`、`stroke=currentColor`、18×18、`viewBox 0 0 24 24`），侧栏零 emoji；子项无图标、缩进统一。`ROLE-*-ICONS` 与 `UI-5` 全 PASS。
- **浅色高效视觉**（`UI-1..UI-8` 全 PASS）：
  - 侧栏浅灰 `rgb(245,246,248)`（`#f5f6f8`）；顶栏/内容/卡片白底 `rgb(255,255,255)`，卡片弱边框、阴影 `none`；
  - 选中态淡蓝背景 `rgb(232,242,255)`（`#e8f2ff`）+ 圆角 8px；子项选中文字品牌蓝 `rgb(31,107,255)`（`#1f6bff`）；主按钮蓝底白字（`rgb(31,107,255)` / 白）；
  - 顶级行统一样式 `height 40px / 14px / 600 / padding-left 11px`；子项统一 `38px / 13.5px / 500 / 44px`；
  - 表格紧凑、`th/td.num` 数值右对齐、状态点 `.sdot`、统一分页 `.pager`、统一弹窗（白底/12px 圆角/阴影）与抽屉、输入/下拉 34px 等高圆角 7px（`modal-unified.jpg`）。
- **搜索 / 通知 / 个人中心 / 演示登录**（`SEARCH-*`、`NOTIFY-*`、`PROFILE-*` 全 PASS）：
  - 搜索 pill（`搜索 ⌘K`，支持 `⌘K`/`Ctrl+K`）：输入「审计」返回真实导航索引结果「授权审计 / 运营审计」，点击跳转 `/system/audit`；无匹配显示「未找到匹配的入口」；截图 `topbar-search-results.jpg`、`topbar-search-empty.jpg`；
  - 通知：点击铃铛真实请求 `GET /api/v1/ops/alerts?status=open`，展示 3 条真实开放告警标题（如「广州推理集群C 节点异常」「ep-qw3-14-gz 产能接近上限」），与 API 一致、无硬编码；截图 `topbar-notifications.jpg`；
  - 个人中心：显示真实用户（王芳 / 平台管理员）+ 演示身份切换/流程演示/实时更新/重置演示数据/退出登录；点击退出登录真实清理本地会话并回到登录页；截图 `topbar-profile.jpg`；
  - 演示登录页：3 个真实演示快捷账号按钮（admin/guosen/cmb），点击「招商银行」快捷登录成功落 `/console/market`；截图 `login-demo-accounts.jpg`。
- **侧栏滚动条隐藏且不占宽、滚动可用、内容区滚动条保留**（`SCROLL-1..SCROLL-8` 全 PASS）：
  - CSS 仅对 `.side-nav` 设置 `scrollbar-width:none` 与 `::-webkit-scrollbar{display:none}`，无全局/内容区隐藏；实测 `scrollHeight 462 > clientHeight 394`、gutter `offsetWidth-clientWidth = 0`、`scrollbarWidth=none`；
  - 滚轮（`Input.dispatchMouseEvent mouseWheel`）scrollTop 0→68；触控手势（`Input.synthesizeScrollGesture touch`）0→68；焦点最后一项滚动 0→68；键盘 ArrowDown×10 焦点下移并滚动 50；Tab×9 焦点下移并滚动 50；
  - 内容区 `.content` 仍可滚动（`scrollbarWidth:auto`，滚轮 scrollTop 0→360），未被全局隐藏。
- **窄屏 360 / 768**（`NARROW-*` 全 PASS）：
  - 360 宽度：`document.scrollWidth = body.scrollWidth = 360` 无横向破版；移动导航按钮显示、桌面折叠按钮隐藏；点击打开抽屉（`mobile-open`，left=0，宽 232，mask）；抽屉内展开「系统管理」→「审计日志」真实跳转 `/system/audit`；
  - 768 宽度：planner 首页无横向溢出；企业角色 360 首页正常渲染无溢出；截图 `narrow-360-admin-home.jpg`、`narrow-360-admin-nav-open.jpg`、`narrow-768-planner-home.jpg`、`narrow-360-guosen-home.jpg`。

## 3. 产能台账专项验收（对照确认设计图）

种子为隔离临时库真实数据（经真实 `/api/v2/*` 读取/写入，UI 无任何伪造数字）；页面实现 `web/src/m2/CapacityPages.tsx` 使用 `GET /api/v2/capacity`、`/api/v2/capacity/maintenance`、`/api/v2/lines`、`/api/v2/lines/{id}`（line.read 时）、`/api/v2/capacity/lines/{id}`、`/api/v2/reservations` 真实 join。

- **三组横向输入/输出真实指标**（`CAP-1`、`CAP-11` PASS）：页面三组「可承诺产能 / 已锁定产能 / 剩余可售」（单位 Token/s，每组并列「输入/输出」）；数值与 API 汇总逐项一致（planner 与 demo 直达 admin 相同）：
  - 可承诺＝Σ`committedInputTps/committedOutputTps` = **496,650 / 99,330**；
  - 已锁定＝Σ`reservedInputTps/reservedOutputTps` = **180,600 / 36,120**；
  - 剩余可售＝Σ`surplusInputTps/surplusOutputTps` = **225,750 / 45,150**。
- **产线明细默认 Tab**（`CAP-3..CAP-6`、`CAP-12`、`CAP-13` PASS）：
  - 列：产线名称 / 机型 / 部署方式 / 可售输入 (Token/s) / 可售输出 (Token/s) / 状态 / 操作；紧凑表格、数值列右对齐（computed `text-align:right`）、状态点 `.sdot`（运行中绿色/维护中橙色等）、操作「详情 + ⋯ 更多菜单」；
  - demo 直达 admin（演示引导 `line.read`）真实 join 产线名 `QA 产线 01..12`、机型 `A100/L40S/A800`、部署方式 `PD 混合 / PD 分离`、状态 `运行中 / 维护中`（line-qa-05 维护窗口）；planner（无 `line.read`）显示真实台账 `line-qa-*` 且机型明确 `-` 并带提示，不伪造；
  - 搜索（`搜索产线`，aria-label）输入 `line-qa-03` 得 1 行；机型筛选 `A100` 得 4 行；状态筛选选项来自真实数据（全部状态/维护中/运行中）；
  - 分页：共 12 条、10/20/50 条/页；第 2 页 2 行（`‹ 1 2 ›`）。
- **锁定记录 Tab**（`CAP-8`、`CAP-15`、`CAP-16` PASS）：内嵌真实 `ReservationPage`，展示种子 2 条真实锁定（`res-line-qa-01/02` + 合同/服务项/时窗/锁定量/状态/详情）。
- **变化趋势 Tab**（`CAP-9` PASS）：按台账时窗聚合 2 个真实时窗（2026H1 / 2026H2）渲染 `MultiLineChart`（3 条线：可承诺输入/已锁定输入/剩余可售输入）+ 真实时窗汇总表 2 行，图例与数值来自真实聚合；**无设计图 80,000/55,000/电动等效线等错误参考线**；≥2 时窗才画线、否则提示样本不足（源码实现）。
- **详情抽屉**（`CAP-10` PASS）：点击「详情」打开白色抽屉 `产能台账详情`，展示真实可承诺/已锁定/剩余可售·输入输出、产线/机型/部署/状态/时间窗/核定/冗余/版本/数据来源；截图 `capacity-ledger-detail.jpg`。
- **+ 锁定产能真实写入与刷新**（`CAP-14`、`CAP-15`、`CAP-16` PASS）：弹窗真实提交 `POST /api/v2/reservations`（contractId=c-bill、serviceItemId=si-bill-1、窗口 2026-01-02~2026-02-02、输入 1000/输出 200、原因必填，仅临时库）；提交后：
  - 锁定数 2→3 条；Σreserved 输入 180,600→**181,600**（+1,000）、输出 36,120→**36,320**（+200）；
  - 页面三组指标与台账行同步刷新并与刷新后 API 汇总完全一致（`1,217,650/243,530`、`181,600/36,320`、`945,750/189,150`）；锁定记录 Tab 行数 3 且包含新记录（1,000/200）；截图 `capacity-lock-modal.jpg`、`capacity-ledger-after-lock.jpg`、`capacity-ledger-reservations-after-lock.jpg`。
- **不照搬设计图示例**（`CAP-2`、`CAP-12` PASS）：页面/趋势/明细中不存在设计图示例值 `80,000 / 55,000 / 25,000 / 42,680 / DeepSeek-V3-01 / Qwen3-02 / GLM-01 / 集群部署`；仅允许真实 API 数据中合法出现的数值（如某台账真实值恰好 16,000 等）。
- **演示直达产能台账**（`CAP-11`、`CAP-12`、`CAP-17` PASS）：无会话直接打开 `/?demo=admin&next=/capacity/ledger` 自动真实登录、清理为规范路径 `/capacity/ledger`，三组指标/多行真实产线/机型/状态可见；fresh 演示种子下走真实 `/api/v2/role-grants` 一次性引导（5 条 `grant.create` 审计，reason「演示直达引导（仅演示环境）：临时授权以展示真实产能台账」）。
- **D1/D3 修复（f42c315）**：第 3 个 Tab「容量管理」按 `{items,nextCursor}` 解包并 normalizeSnapshot（`jointPoints` null/缺测兜底），真实 `line-e2e` 渲染 `200,000 / 40,000`、`PD 混合`、`无样本`、模拟场景 `6,400/4,600` 正常（`FIX-D1-capacity-snapshot/sim` PASS，截图 `fix-02-capacity-snapshot.jpg`）；产能台账页面/趋势/抽屉/弹窗/属性内部话术扫描 0 命中（`FIX-D3-capacity-copy-clean` PASS，截图 `fix-03-capacity-detail-clean.jpg`、`fix-04-lock-modal-clean.jpg`、`fix-capacity-trend-clean.jpg`）。
- 截图：`capacity-ledger-planner.jpg`、`capacity-ledger-planner.jpg`、`design-capacity-ledger.jpg`、`capacity-ledger-admin-preview.jpg`、`capacity-ledger-reservations.jpg`、`capacity-ledger-reservations-after-lock.jpg`、`capacity-ledger-trend.jpg`、`capacity-ledger-detail.jpg`、`capacity-lock-modal.jpg`、`capacity-ledger-after-lock.jpg`、`capacity-ledger-filters.jpg`、`capacity-snapshot-m1-crash.jpg`。

## 4. 演示直达入口与本地预览

- 规则（`/?demo=admin|guosen|cmb&next=<path>`，仅 `demo:true`）：走真实 `POST /api/v1/auth/login`（admin/admin123、guosen/guosen123、cmb/cmb123），成功后 `history.replaceState` 为规范路径；非 demo 忽略并保持登录页（`NONDEMO-0` PASS，无演示快捷账号按钮）。
- 验证结果：`?demo=admin&next=/capacity/ledger` 自动登录 + 落浅色版产能台账并展示真实指标/12 行数据（`CAP-11/12` PASS）；`?demo=guosen&next=/console/monthly-bills` 自动登录 + 落企业月结账单页展示真实本租户月结账单（`CAP-18` PASS，textLen 470，0 错误）；演示登录页 3 快捷账号可点击真实登录（`PROFILE-3/4` PASS）。
- 演示引导授权仅 demo 临时库，写真实审计（`CAP-17` PASS，5 条）；生产不执行（非 demo 校验与集成自测）。
- 预览 worker 可执行 [`PREVIEW.md`](PREVIEW.md) 启动隔离服务（端口 18190、临时 `/tmp/tf-v2-preview-data`）并 `open "http://localhost:18190/?demo=admin&next=/capacity/ledger"` 一次预览，保持服务运行。

## 5. 首轮缺陷回归

| 首轮缺陷（236d658/深蓝线索） | 最终回归结果（62ba4d7 浅色版） |
|---|---|
| 企业市场 `quotaGrants:null` 崩溃白屏 | ✅ 已修复：`web/src/pages/EnterprisePages.tsx` 对 tenant/products/packages/quotaGrants 数组兜底；developer/tenant_admin/tenant_finance 首页与各入口均正常渲染（`ENT-3/4` PASS），旧深蓝版白屏未复现 |
| 企业控制台入口未按 grants 过滤（403 死入口） | ✅ 已修复：`App.tsx enterpriseActions` 按真实所需动作过滤入口；`tenant_finance` 仅商品市场+账单与结算（含企业月结），`tenant_admin` 市场/订单/Key，`developer` 市场/订单/用量；所有可见入口点击 200/无 403（`ENT-4` PASS）；配合租户绑定令牌与 QA 种子 field whitelist 验证 |
| guosen/cmb 企业月结账单 403 | ✅ 已修复（后端 7ea82f0 + 前端）：guosen/cmb/tenant_finance `GET /api/v2/bills` 200 且仅本租户；跨租户详情 403；UI `ENT-1` 与 `CAP-18` PASS；`run-tenant-isolation` 12/12 PASS |
| 动作映射/Tab 门控不一致（admin 对账/价格发布、ops/sales trace、commerce/finance 套餐、finance 供应、owner 成本等 403） | ✅ 已修复：映射改为页面实际读动作（`m1-supply=offer.read`、`m3-price-publish=price.read`、`m3-reconcile=billing.read`、`m3-package=package.manage`、`m4-cost=cost.read` 等）；全角色逐页无 403 死链（NAV 0 FAIL；仅 finance 套餐页 `quota-grants` 可选 403 本地降级并记录 `optional403`） |
| 可选 403 导致整页无权限 | ✅ 已修复：`apiFetch allowForbidden` + 全局 403 仅主 GET；`TracePage` 按 `usage.read` 守卫；`PackagePage` 额度区块本地隐藏；`EntConsolePage` 追踪/月结 allowForbidden；NAV/UI 均无整页被踢 |
| 企业账户/用量卡片死链（跳工厂内部路由） | ✅ 已修复：`m3/EnterprisePages.tsx` 卡片改为企业控制台可达入口（商品市场/订单/Key/用量/账单/月结）并按 canAccess 过滤；`ENT-2` 点击落 `/console/market` 无拒绝 |
| 非演示环境 `/ops-flow` 仍渲染流程演示 chrome | ✅ 已修复：流程 tab 栏仅 `demo && route===FLOW_ROUTE` 渲染；非 demo 无帮助入口/无流程菜单/无流程 chrome；`NONDEMO-*` 8/8 PASS |
| 旧路由 `/ops-flow`、`/help/flow` 演示帮助入口 | ✅ 保持：演示环境主菜单无流程演示，帮助菜单→流程演示 `/help/flow` 可跳转步骤；旧 `/ops-flow` 重定向 `/help/flow`（61 路由全 PASS） |

## 6. 文案审计

- 静态源码扫描（`web/src/**/*.ts(x)`；规则：M0–M5 / S01–S08 / 生产·经营·核算·开发批次 / 契约·冻结面·验收话术 / 费用行 / 低命中压力）：界面文案候选 **0 命中**（仅 3 条代码注释含「不落库/§2.4」等开发注释，不在 UI 展示；已由首轮/最终静态扫描确认）。
- 真浏览器动态渲染审计（全角色可见页面/菜单/面包屑/标题说明/空态/提示/属性 title/aria-label/placeholder/option/侧栏底部 + 流程演示/演示直达/产能台账/弹窗抽屉/窄屏）：
  - **62ba4d7 首轮原始命中 47 组**（已归档对照）：43 组为「角色与授权」页真实 grant 动作编码（鉴权管理必要数据）、2 组为 API Key/在线生产接入文档中真实 `/v1/chat/completions` 调用示例（保留）、1 组为产能台账 `M1` 提示；其余产能台账内部术语（`M1`/`M2`/`line.read`/`GET /api/v2/capacity`/`POST /api/v2/reservations`/committed/reserved/surplus）列入 D3。
  - **f42c315 修复后**：`run-nav-supplement.mjs` **7/7 PASS**，其中 `SUP-COPY-CAPACITY-CLEAN` 对产能台账页面/趋势/抽屉/弹窗/属性扫描 **0 命中**；`run-fix-verify.mjs` `FIX-D3-capacity-copy-clean` 扩展规则（M0–M5/Sxx/权限码/API 路径/内部术语）扫描 **0 命中**；`run-final-ui.mjs` 56/56 中 CAP-2/CAP-12 设计示例排除真实 API 数值后 0 命中；`SUP-COPY-IDENTITY-ALLOWLIST` 确认角色与授权页仅授权动作编码数据（40 项）为鉴权管理必要标识（白名单）。
- 真实业务词保留验证：供应页「交付与费用」Tab 保留「交付批次」（`SUP-COPY-KEEP` PASS，截图 `key-supply-delivery-batch.jpg`）；批量任务、模拟/试租标签保持；`费用明细`、`缓存压力测试` 已生效（`COPY-NAV-1/2` PASS）。
- 流程演示仅演示环境帮助入口（截图 `help-menu-demo.jpg`、`help-flow-demo.jpg`）；非演示环境不存在任何流程演示入口/chrome。

## 7. 验收数据表与证据清单（角色 × 授权功能 / 路由 / 旧路由 / 合并 Tab / 文案 / 深链 / UI 专项 / 截图 / 断言）

### 角色 × 授权功能可达矩阵（摘要）

| 角色 | claims role / 类型 | 期望可见分组（固定顺序） | 单项提升 | 默认展开组 | 期望授权路由数 | 实际遍历通过 / 失败 | 首页落地 | 说明 |
|---|---|---|---|---|---|---|---|---|
| admin | platform_admin / 工厂 | 经营总览 > 商务管理 > 算力与模型 > 生产与产能 > 生产调度 > 财务管理 > 系统管理 | 经营总览 | [] | 28 | 28 / 0 | /overview | OK |
| guosen | enterprise_admin / 企业控制台 | 企业控制台 | — | ["企业控制台"] | 7 | 7 / 0 | /console/market | 企业控制台独立 |
| cmb | enterprise_admin / 企业控制台 | 企业控制台 | — | ["企业控制台"] | 7 | 7 / 0 | /console/market | 企业控制台独立 |
| planner | planner / 工厂 | 商务管理 > 算力与模型 > 生产与产能 | 客户与商机、算力供应 | [] | 7 | 7 / 0 | /customers/requirements | OK |
| engineer | engineer / 工厂 | 算力与模型 | 配方与评测 | [] | 1 | 1 / 0 | /quality/quality | OK |
| qa | qa / 工厂 | 算力与模型 | 配方与评测 | [] | 1 | 1 / 0 | /quality/quality | OK |
| ops | ops / 工厂 | 生产与产能 > 生产调度 > 财务管理 | — | ["生产与产能"] | 13 | 13 / 0 | /production-line/lines | OK |
| commerce | commerce / 工厂 | 商务管理 > 财务管理 | 成本核算 | ["商务管理"] | 10 | 10 / 0 | /customers/clients | OK |
| sales | sales / 工厂 | 商务管理 > 生产与产能 > 生产调度 > 财务管理 | 产能台账、在线生产 | ["商务管理"] | 12 | 12 / 0 | /customers/clients | OK |
| finance | finance / 工厂 | 商务管理 > 财务管理 | — | ["商务管理"] | 13 | 13 / 0 | /sales/contracts | OK |
| owner | owner / 工厂 | 财务管理 | — | ["财务管理"] | 2 | 2 / 0 | /settlement/export | OK |
| dispatcher | dispatcher / 工厂 | 商务管理 > 生产调度 | 价格与折扣 | [] | 5 | 5 / 0 | /pricing/bases | OK |
| developer | developer / 企业控制台 | 企业控制台 | — | ["企业控制台"] | 3 | 3 / 0 | /console/market | 企业控制台独立 |
| tenant_admin | tenant_admin / 企业控制台 | 企业控制台 | — | ["企业控制台"] | 3 | 3 / 0 | /console/market | 企业控制台独立 |
| tenant_finance | tenant_finance / 企业控制台 | 企业控制台 | — | ["企业控制台"] | 4 | 4 / 0 | /console/market | 企业控制台独立 |

### 单项提升直达项与默认折叠矩阵

| 角色 | 期望顶层节点（分组 / 直达项） | 实际顶层节点 | 单项提升项 | 默认展开组 |
|---|---|---|---|---|
| admin | [直达]经营总览 / [组]商务管理 / [组]算力与模型 / [组]生产与产能 / [组]生产调度 / [组]财务管理 / [组]系统管理 | [直达]经营总览 / [组]商务管理 / [组]算力与模型 / [组]生产与产能 / [组]生产调度 / [组]财务管理 / [组]系统管理 | 经营总览 | [] |
| guosen | [组]企业控制台 | [组]企业控制台 | — | ["企业控制台"] |
| cmb | [组]企业控制台 | [组]企业控制台 | — | ["企业控制台"] |
| planner | [直达]客户与商机 / [直达]算力供应 / [组]生产与产能 | [直达]客户与商机 / [直达]算力供应 / [组]生产与产能 | 客户与商机、算力供应 | [] |
| engineer | [直达]配方与评测 | [直达]配方与评测 | 配方与评测 | null |
| qa | [直达]配方与评测 | [直达]配方与评测 | 配方与评测 | null |
| ops | [组]生产与产能 / [组]生产调度 / [组]财务管理 | [组]生产与产能 / [组]生产调度 / [组]财务管理 | — | ["生产与产能"] |
| commerce | [组]商务管理 / [直达]成本核算 | [组]商务管理 / [直达]成本核算 | 成本核算 | ["商务管理"] |
| sales | [组]商务管理 / [直达]产能台账 / [直达]在线生产 / [组]财务管理 | [组]商务管理 / [直达]产能台账 / [直达]在线生产 / [组]财务管理 | 产能台账、在线生产 | ["商务管理"] |
| finance | [组]商务管理 / [组]财务管理 | [组]商务管理 / [组]财务管理 | — | ["商务管理"] |
| owner | [组]财务管理 | [组]财务管理 | — | ["财务管理"] |
| dispatcher | [直达]价格与折扣 / [组]生产调度 | [直达]价格与折扣 / [组]生产调度 | 价格与折扣 | [] |
| developer | [组]企业控制台 | [组]企业控制台 | — | ["企业控制台"] |
| tenant_admin | [组]企业控制台 | [组]企业控制台 | — | ["企业控制台"] |
| tenant_finance | [组]企业控制台 | [组]企业控制台 | — | ["企业控制台"] |

### 路由 / 合并入口 × 角色可达矩阵（全部 61 条）

| # | 分组 | 入口 | 标签页 | 规范路径 | 旧路径 | 授权角色（按期望可见性 oracle） | 实际结果 |
|---|---|---|---|---|---|---|---|
| 1 | 经营总览 | 经营总览 | 经营总览 | `/overview` | `/ops-overview` | admin | admin:PASS |
| 2 | 商务管理 | 客户与商机 | 客户 | `/customers/clients` | `/m2-customer` | commerce, sales | commerce:PASS；sales:PASS |
| 3 | 商务管理 | 客户与商机 | 商机 | `/customers/opportunities` | `/m2-opportunity` | commerce, sales | commerce:PASS；sales:PASS |
| 4 | 商务管理 | 客户与商机 | 需求 | `/customers/requirements` | `/m2-requirement` | planner, commerce, sales | planner:PASS；commerce:PASS；sales:PASS |
| 5 | 商务管理 | 客户与商机 | 企业客户 | `/customers/enterprises` | `/ops-tenant` | admin | admin:PASS |
| 6 | 商务管理 | 报价与合同 | 报价 | `/sales/quotes` | `/m2-quote` | commerce, sales | commerce:PASS；sales:PASS |
| 7 | 商务管理 | 报价与合同 | 合同与开通 | `/sales/contracts` | `/m2-contract` | commerce, sales, finance | commerce:PASS；sales:PASS；finance:PASS |
| 8 | 商务管理 | 报价与合同 | 项目与权益 | `/sales/projects` | `/m2-project` | commerce | commerce:PASS |
| 9 | 商务管理 | 商品管理 | 商品管理 | `/catalog/products` | `/goods-list` | admin | admin:PASS |
| 10 | 商务管理 | 商品管理 | 套餐与额度 | `/catalog/packages` | `/m3-package` | commerce, finance | commerce:PASS；finance:PASS |
| 11 | 商务管理 | 商品管理 | 商品套餐 | `/catalog/product-packages` | `/goods-package` | admin | admin:PASS |
| 12 | 商务管理 | 价格与折扣 | 价格基础 | `/pricing/bases` | `/m2-price` | commerce, sales, finance, dispatcher | commerce:PASS；sales:PASS；finance:PASS；dispatcher:PASS |
| 13 | 商务管理 | 价格与折扣 | 定价管理 | `/pricing/management` | `/goods-price` | admin | admin:PASS |
| 14 | 商务管理 | 价格与折扣 | 价格发布 | `/pricing/publish` | `/m3-price-publish` | commerce, sales, finance, dispatcher | commerce:PASS；sales:PASS；finance:PASS；dispatcher:PASS |
| 15 | 商务管理 | 价格与折扣 | 折扣授权 | `/pricing/discounts` | `/m3-discount` | sales | sales:PASS |
| 16 | 算力与模型 | 算力资源 | 集群与资源池 | `/compute/cluster` | `/res-cluster` | admin | admin:PASS |
| 17 | 算力与模型 | 算力资源 | 节点监控 | `/compute/nodes` | `/res-node` | admin | admin:PASS |
| 18 | 算力与模型 | 算力供应 | 供应与试租 | `/supply/supply` | `/m1-supply` | planner | planner:PASS |
| 19 | 算力与模型 | 模型仓库 | 模型仓库 | `/models/repository` | `/model-list` | admin | admin:PASS |
| 20 | 算力与模型 | 模型仓库 | 模型评测 | `/models/evaluation` | `/model-eval` | admin | admin:PASS |
| 21 | 算力与模型 | 配方与评测 | 配方与评测 | `/quality/quality` | `/m1-quality` | engineer, qa | engineer:PASS；qa:PASS |
| 22 | 生产与产能 | 产线管理 | 产线管理 | `/production-line/lines` | `/m1-line` | ops | ops:PASS |
| 23 | 生产与产能 | 产线管理 | 模型部署 | `/production-line/deploy` | `/model-deploy` | admin | admin:PASS |
| 24 | 生产与产能 | 产线管理 | 推理服务 Endpoint | `/production-line/endpoints` | `/model-endpoint` | admin | admin:PASS |
| 25 | 生产与产能 | 生产计划 | 生产计划 | `/planning/plans` | `/m2-plan` | planner, ops | planner:PASS；ops:PASS |
| 26 | 生产与产能 | 生产计划 | 缓存压力测试 | `/planning/cache-stress` | `/m2-lowhit` | planner, ops | planner:PASS；ops:PASS |
| 27 | 生产与产能 | 产能台账 | 产能台账 | `/capacity/ledger` | `/m2-capacity` | planner, ops | planner:PASS；ops:PASS |
| 28 | 生产与产能 | 产能台账 | 产能锁定 | `/capacity/locks` | `/m2-reservation` | planner, ops, sales | planner:PASS；ops:PASS；sales:PASS |
| 29 | 生产与产能 | 产能台账 | 容量管理 | `/capacity/snapshot` | `/m1-capacity` | planner, ops | planner:PASS；ops:PASS |
| 30 | 生产与产能 | 产能台账 | 产能总览 | `/capacity/overview` | `/prod-capacity` | admin | admin:PASS |
| 31 | 生产调度 | 在线生产 | 在线 Token 生产 | `/dispatch/realtime` | `/prod-realtime` | admin | admin:PASS |
| 32 | 生产调度 | 在线生产 | 请求追踪 | `/dispatch/trace` | `/m3-trace` | admin, ops, sales, dispatcher | admin:PASS；ops:PASS；sales:PASS；dispatcher:PASS |
| 33 | 生产调度 | 批量任务 | 批量任务 | `/dispatch/batch-tasks` | `/m3-batch` | ops | ops:PASS |
| 34 | 生产调度 | 批量任务 | 批量 Token 生产 | `/dispatch/batch-legacy` | `/prod-batch` | admin | admin:PASS |
| 35 | 生产调度 | 智能调度 | 智能调度 | `/dispatch/routing` | `/prod-route` | admin | admin:PASS |
| 36 | 生产调度 | 智能调度 | 策略版本 | `/dispatch/policies` | `/m3-policy` | ops, dispatcher | ops:PASS；dispatcher:PASS |
| 37 | 生产调度 | 智能调度 | 路由回放 | `/dispatch/replay` | `/m3-replay` | ops, dispatcher | ops:PASS；dispatcher:PASS |
| 38 | 财务管理 | 用量与费用 | 用量查询 | `/settlement/usage` | `/m3-usage` | admin, ops, finance | admin:PASS；ops:PASS；finance:PASS |
| 39 | 财务管理 | 用量与费用 | 费用明细 | `/settlement/fees` | `/m3-charge` | finance | finance:PASS |
| 40 | 财务管理 | 用量与费用 | 导出 | `/settlement/export` | `/m3-export` | admin, sales, finance, owner | admin:PASS；sales:PASS；finance:PASS；owner:PASS |
| 41 | 财务管理 | 账户管理 | 账户 | `/settlement/accounts` | `/m3-account` | finance | finance:PASS |
| 42 | 财务管理 | 账单结算 | 账单与保底月结 | `/settlement/bills` | `/m4-bill` | admin, finance | admin:PASS；finance:PASS |
| 43 | 财务管理 | 账单结算 | 对账差异 | `/settlement/reconciliation` | `/m3-reconcile` | finance | finance:PASS |
| 44 | 财务管理 | 账单结算 | 底座/渠道对账 | `/settlement/cost-reconciliation` | `/m4-reconcile` | finance | finance:PASS |
| 45 | 财务管理 | 成本核算 | 成本导入与分摊 | `/cost/cost` | `/m4-cost` | admin, ops, commerce, sales, finance | admin:PASS；ops:PASS；commerce:PASS；sales:PASS；finance:PASS |
| 46 | 财务管理 | 利润分析 | 利润与多维下钻 | `/profit/profit` | `/m4-profit` | admin, ops, finance, owner | admin:PASS；ops:PASS；finance:PASS；owner:PASS |
| 47 | 系统管理 | 组织与权限 | 工厂 | `/system/factory` | `/identity-factory` | admin | admin:PASS |
| 48 | 系统管理 | 组织与权限 | 部门 | `/system/departments` | `/identity-departments` | admin | admin:PASS |
| 49 | 系统管理 | 组织与权限 | 人员 | `/system/members` | `/identity-members` | admin | admin:PASS |
| 50 | 系统管理 | 组织与权限 | 角色与授权 | `/system/roles` | `/identity-roles` | admin | admin:PASS |
| 51 | 系统管理 | 告警中心 | 告警中心 | `/system/alerts` | `/ops-alert` | admin | admin:PASS |
| 52 | 系统管理 | 审计日志 | 授权审计 | `/system/audit` | `/identity-audit` | admin | admin:PASS |
| 53 | 系统管理 | 审计日志 | 运营审计 | `/system/audit/ops` | `/ops-audit` | admin | admin:PASS |
| 54 | 企业控制台 | 商品市场 | 商品市场 | `/console/market` | `/ent-market` | guosen, cmb, developer, tenant_admin, tenant_finance | guosen:PASS；cmb:PASS；developer:PASS；tenant_admin:PASS；tenant_finance:PASS |
| 55 | 企业控制台 | 我的订单 | 我的订单 | `/console/orders` | `/ent-order` | guosen, cmb, developer, tenant_admin | guosen:PASS；cmb:PASS；developer:PASS；tenant_admin:PASS |
| 56 | 企业控制台 | API Key 管理 | API Key 管理 | `/console/keys` | `/ent-key` | guosen, cmb, tenant_admin | guosen:PASS；cmb:PASS；tenant_admin:PASS |
| 57 | 企业控制台 | 用量与账户 | 用量分析 | `/console/usage` | `/ent-usage` | guosen, cmb, developer | guosen:PASS；cmb:PASS；developer:PASS |
| 58 | 企业控制台 | 用量与账户 | 企业账户/用量 | `/console/account-usage` | `/m3-ent-account` | guosen, cmb, tenant_finance | guosen:PASS；cmb:PASS；tenant_finance:PASS |
| 59 | 企业控制台 | 账单与结算 | 账单与充值 | `/console/bills` | `/ent-bill` | guosen, cmb, tenant_finance | guosen:PASS；cmb:PASS；tenant_finance:PASS |
| 60 | 企业控制台 | 账单与结算 | 企业月结账单 | `/console/monthly-bills` | `/m4-ent-bill` | guosen, cmb, tenant_finance | guosen:PASS；cmb:PASS；tenant_finance:PASS |

### 旧路由兼容对照（61 条：`/{旧路由ID}` 深链 → 规范路径）

| # | 旧路由 | 期望规范路径 | 验证角色 | 实际落地 | 结果 | 备注 |
|---|---|---|---|---|---|---|
| 1 | `/ops-overview` | `/overview` | admin | `/overview` | ✅ | 经营总览 |
| 2 | `/ops-flow` | `/help/flow` | admin | `/help/flow` | ✅ | 帮助 / 流程演示 |
| 3 | `/res-cluster` | `/compute/cluster` | admin | `/compute/cluster` | ✅ | 算力与模型 / 算力资源 / 集群与资源池 |
| 4 | `/res-node` | `/compute/nodes` | admin | `/compute/nodes` | ✅ | 算力与模型 / 算力资源 / 节点监控 |
| 5 | `/model-list` | `/models/repository` | admin | `/models/repository` | ✅ | 算力与模型 / 模型仓库 |
| 6 | `/model-deploy` | `/production-line/deploy` | admin | `/production-line/deploy` | ✅ | 生产与产能 / 产线管理 / 模型部署 |
| 7 | `/model-endpoint` | `/production-line/endpoints` | admin | `/production-line/endpoints` | ✅ | 生产与产能 / 产线管理 / 推理服务 Endpoint |
| 8 | `/model-eval` | `/models/evaluation` | admin | `/models/evaluation` | ✅ | 算力与模型 / 模型仓库 / 模型评测 |
| 9 | `/prod-realtime` | `/dispatch/realtime` | admin | `/dispatch/realtime` | ✅ | 生产调度 / 在线生产 / 在线 Token 生产 |
| 10 | `/prod-batch` | `/dispatch/batch-legacy` | admin | `/dispatch/batch-legacy` | ✅ | 生产调度 / 批量任务 / 批量 Token 生产 |
| 11 | `/prod-route` | `/dispatch/routing` | admin | `/dispatch/routing` | ✅ | 生产调度 / 智能调度 |
| 12 | `/prod-capacity` | `/capacity/overview` | admin | `/capacity/overview` | ✅ | 生产与产能 / 产能台账 / 产能总览 |
| 13 | `/goods-list` | `/catalog/products` | admin | `/catalog/products` | ✅ | 商务管理 / 商品管理 |
| 14 | `/goods-price` | `/pricing/management` | admin | `/pricing/management` | ✅ | 商务管理 / 价格与折扣 / 定价管理 |
| 15 | `/goods-package` | `/catalog/product-packages` | admin | `/catalog/product-packages` | ✅ | 商务管理 / 商品管理 / 商品套餐 |
| 16 | `/ent-market` | `/console/market` | guosen | `/console/market` | ✅ | 企业控制台 / 商品市场 |
| 17 | `/ent-order` | `/console/orders` | guosen | `/console/orders` | ✅ | 企业控制台 / 我的订单 |
| 18 | `/ent-key` | `/console/keys` | guosen | `/console/keys` | ✅ | 企业控制台 / API Key 管理 |
| 19 | `/ent-usage` | `/console/usage` | guosen | `/console/usage` | ✅ | 企业控制台 / 用量与账户 / 用量分析 |
| 20 | `/ent-bill` | `/console/bills` | guosen | `/console/bills` | ✅ | 企业控制台 / 账单与结算 / 账单与充值 |
| 21 | `/ops-tenant` | `/customers/enterprises` | admin | `/customers/enterprises` | ✅ | 商务管理 / 客户与商机 / 企业客户 |
| 22 | `/ops-alert` | `/system/alerts` | admin | `/system/alerts` | ✅ | 系统管理 / 告警中心 |
| 23 | `/ops-audit` | `/system/audit/ops` | admin | `/system/audit/ops` | ✅ | 系统管理 / 审计日志 / 运营审计 |
| 24 | `/identity-factory` | `/system/factory` | admin | `/system/factory` | ✅ | 系统管理 / 组织与权限 / 工厂 |
| 25 | `/identity-departments` | `/system/departments` | admin | `/system/departments` | ✅ | 系统管理 / 组织与权限 / 部门 |
| 26 | `/identity-members` | `/system/members` | admin | `/system/members` | ✅ | 系统管理 / 组织与权限 / 人员 |
| 27 | `/identity-roles` | `/system/roles` | admin | `/system/roles` | ✅ | 系统管理 / 组织与权限 / 角色与授权 |
| 28 | `/identity-audit` | `/system/audit` | admin | `/system/audit` | ✅ | 系统管理 / 审计日志 / 授权审计 |
| 29 | `/m1-supply` | `/supply/supply` | planner | `/supply/supply` | ✅ | 算力供应 |
| 30 | `/m1-quality` | `/quality/quality` | engineer | `/quality/quality` | ✅ | 配方与评测 |
| 31 | `/m1-line` | `/production-line/lines` | ops | `/production-line/lines` | ✅ | 生产与产能 / 产线管理 |
| 32 | `/m1-capacity` | `/capacity/snapshot` | planner | `/capacity/snapshot` | ✅ | 生产与产能 / 产能台账 / 容量管理 |
| 33 | `/m2-customer` | `/customers/clients` | commerce | `/customers/clients` | ✅ | 商务管理 / 客户与商机 / 客户 |
| 34 | `/m2-opportunity` | `/customers/opportunities` | commerce | `/customers/opportunities` | ✅ | 商务管理 / 客户与商机 / 商机 |
| 35 | `/m2-requirement` | `/customers/requirements` | planner | `/customers/requirements` | ✅ | 客户与商机 / 需求 |
| 36 | `/m2-quote` | `/sales/quotes` | commerce | `/sales/quotes` | ✅ | 商务管理 / 报价与合同 / 报价 |
| 37 | `/m2-price` | `/pricing/bases` | commerce | `/pricing/bases` | ✅ | 商务管理 / 价格与折扣 / 价格基础 |
| 38 | `/m2-contract` | `/sales/contracts` | commerce | `/sales/contracts` | ✅ | 商务管理 / 报价与合同 / 合同与开通 |
| 39 | `/m2-project` | `/sales/projects` | commerce | `/sales/projects` | ✅ | 商务管理 / 报价与合同 / 项目与权益 |
| 40 | `/m2-plan` | `/planning/plans` | planner | `/planning/plans` | ✅ | 生产与产能 / 生产计划 |
| 41 | `/m2-lowhit` | `/planning/cache-stress` | planner | `/planning/cache-stress` | ✅ | 生产与产能 / 生产计划 / 缓存压力测试 |
| 42 | `/m2-capacity` | `/capacity/ledger` | planner | `/capacity/ledger` | ✅ | 生产与产能 / 产能台账 |
| 43 | `/m2-reservation` | `/capacity/locks` | planner | `/capacity/locks` | ✅ | 生产与产能 / 产能台账 / 产能锁定 |
| 44 | `/m3-trace` | `/dispatch/trace` | admin | `/dispatch/trace` | ✅ | 生产调度 / 在线生产 / 请求追踪 |
| 45 | `/m3-batch` | `/dispatch/batch-tasks` | ops | `/dispatch/batch-tasks` | ✅ | 生产调度 / 批量任务 |
| 46 | `/m3-policy` | `/dispatch/policies` | ops | `/dispatch/policies` | ✅ | 生产调度 / 智能调度 / 策略版本 |
| 47 | `/m3-replay` | `/dispatch/replay` | ops | `/dispatch/replay` | ✅ | 生产调度 / 智能调度 / 路由回放 |
| 48 | `/m3-price-publish` | `/pricing/publish` | commerce | `/pricing/publish` | ✅ | 商务管理 / 价格与折扣 / 价格发布 |
| 49 | `/m3-discount` | `/pricing/discounts` | sales | `/pricing/discounts` | ✅ | 商务管理 / 价格与折扣 / 折扣授权 |
| 50 | `/m3-package` | `/catalog/packages` | commerce | `/catalog/packages` | ✅ | 商务管理 / 商品管理 / 套餐与额度 |
| 51 | `/m3-usage` | `/settlement/usage` | admin | `/settlement/usage` | ✅ | 财务管理 / 用量与费用 / 用量查询 |
| 52 | `/m3-charge` | `/settlement/fees` | finance | `/settlement/fees` | ✅ | 财务管理 / 用量与费用 / 费用明细 |
| 53 | `/m3-account` | `/settlement/accounts` | finance | `/settlement/accounts` | ✅ | 财务管理 / 账户管理 |
| 54 | `/m3-reconcile` | `/settlement/reconciliation` | finance | `/settlement/reconciliation` | ✅ | 财务管理 / 账单结算 / 对账差异 |
| 55 | `/m3-export` | `/settlement/export` | admin | `/settlement/export` | ✅ | 财务管理 / 用量与费用 / 导出 |
| 56 | `/m3-ent-account` | `/console/account-usage` | guosen | `/console/account-usage` | ✅ | 企业控制台 / 用量与账户 / 企业账户/用量 |
| 57 | `/m4-bill` | `/settlement/bills` | admin | `/settlement/bills` | ✅ | 财务管理 / 账单结算 / 账单与保底月结 |
| 58 | `/m4-reconcile` | `/settlement/cost-reconciliation` | finance | `/settlement/cost-reconciliation` | ✅ | 财务管理 / 账单结算 / 底座/渠道对账 |
| 59 | `/m4-cost` | `/cost/cost` | admin | `/cost/cost` | ✅ | 财务管理 / 成本核算 |
| 60 | `/m4-profit` | `/profit/profit` | admin | `/profit/profit` | ✅ | 财务管理 / 利润分析 |
| 61 | `/m4-ent-bill` | `/console/monthly-bills` | guosen | `/console/monthly-bills` | ✅ | 企业控制台 / 账单与结算 / 企业月结账单 |

补充：

- 参数保留（`/m3-charge?foo=bar&x=1#trace`）：`{"ok":true,"url":"http://localhost:18082/settlement/fees?foo=bar&x=1#trace","expectedPath":"/settlement/fees","search":"?foo=bar&x=1","hash":"#trace"}`
- 未知路径 `/no-such-page`：`{"ok":true,"url":"http://localhost:18082/no-such-page","text":"当前权限无法访问此页面，请从左侧选择其他页面。"}`
- hash 形式 `/#/m3-charge` 观察：`{"url":"http://localhost:18082/sales/contracts","pathname":"/sales/contracts","hash":"","route":"商务管理 / 报价与合同 / 合同与开通"}`
- 企业控制台卡片点击：`{"clicked":true,"pathname":"/console/market","crumb":"企业控制台 / 商品市场","denied":false}`

### 合并入口 / 标签页验证

- 合并入口（多标签页）目录：
  - 商务管理 / 客户与商机：客户(`/customers/clients`) / 商机(`/customers/opportunities`) / 需求(`/customers/requirements`) / 企业客户(`/customers/enterprises`)
  - 商务管理 / 报价与合同：报价(`/sales/quotes`) / 合同与开通(`/sales/contracts`) / 项目与权益(`/sales/projects`)
  - 商务管理 / 商品管理：商品管理(`/catalog/products`) / 套餐与额度(`/catalog/packages`) / 商品套餐(`/catalog/product-packages`)
  - 商务管理 / 价格与折扣：价格基础(`/pricing/bases`) / 定价管理(`/pricing/management`) / 价格发布(`/pricing/publish`) / 折扣授权(`/pricing/discounts`)
  - 算力与模型 / 算力资源：集群与资源池(`/compute/cluster`) / 节点监控(`/compute/nodes`)
  - 算力与模型 / 模型仓库：模型仓库(`/models/repository`) / 模型评测(`/models/evaluation`)
  - 生产与产能 / 产线管理：产线管理(`/production-line/lines`) / 模型部署(`/production-line/deploy`) / 推理服务 Endpoint(`/production-line/endpoints`)
  - 生产与产能 / 生产计划：生产计划(`/planning/plans`) / 缓存压力测试(`/planning/cache-stress`)
  - 生产与产能 / 产能台账：产能台账(`/capacity/ledger`) / 产能锁定(`/capacity/locks`) / 容量管理(`/capacity/snapshot`) / 产能总览(`/capacity/overview`)
  - 生产调度 / 在线生产：在线 Token 生产(`/dispatch/realtime`) / 请求追踪(`/dispatch/trace`)
  - 生产调度 / 批量任务：批量任务(`/dispatch/batch-tasks`) / 批量 Token 生产(`/dispatch/batch-legacy`)
  - 生产调度 / 智能调度：智能调度(`/dispatch/routing`) / 策略版本(`/dispatch/policies`) / 路由回放(`/dispatch/replay`)
  - 财务管理 / 用量与费用：用量查询(`/settlement/usage`) / 费用明细(`/settlement/fees`) / 导出(`/settlement/export`)
  - 财务管理 / 账单结算：账单与保底月结(`/settlement/bills`) / 对账差异(`/settlement/reconciliation`) / 底座/渠道对账(`/settlement/cost-reconciliation`)
  - 系统管理 / 组织与权限：工厂(`/system/factory`) / 部门(`/system/departments`) / 人员(`/system/members`) / 角色与授权(`/system/roles`)
  - 系统管理 / 审计日志：授权审计(`/system/audit`) / 运营审计(`/system/audit/ops`)
  - 企业控制台 / 用量与账户：用量分析(`/console/usage`) / 企业账户/用量(`/console/account-usage`)
  - 企业控制台 / 账单与结算：账单与充值(`/console/bills`) / 企业月结账单(`/console/monthly-bills`)

- 浏览器逐角色/逐 Tab 点击验证：共 39 次；通过 39，失败 0。
- 全部角色入口/标签页页面遍历（含单页入口与多标签页）：共 116 个页面记录；通过 116，失败 0。

### 文案审计结果

- 静态源码扫描（`web/src/**/*.ts(x)`，规则：M0–M5 / S01–S08 / 开发交付批次 / 契约验收话术 / 费用行 / 低命中压力）：
  - 界面文案命中（非注释/非代码标识）：**0**
  - 源码命中明细（含注释/代码标识，已分类）：仅 3 条代码注释（不含界面展示），详见 QA-report 说明；界面文案 0 命中。
  - 静态命中分类：`{}`
- 动态渲染页面扫描（真浏览器遍历所有角色可见页面/菜单/面包屑/标题/说明/空态/提示/属性 title,aria-label,placeholder/option + 侧栏底部连接状态）：命中 **47** 组

| 规则 | 命中 | 示例上下文 | 角色/页面 | 次数 |
|---|---|---|---|---|
| action（动作编码（如 x.read）） | `line.read` | 取到机型 更多操作 更多操作 产线资源组机型需 line.read 权限；当前未读取到机型 更多操作 更多操作 产 | planner/产能台账 | 8 |
| action（动作编码（如 x.read）） | `contract.activate` |  usr-commerce commerce contract.activate factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `contract.read` | 销 usr-commerce commerce contract.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `contract.write` | 销 usr-commerce commerce contract.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `cost.read` | 销 usr-commerce commerce cost.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `customer.read` | 销 usr-commerce commerce customer.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `customer.write` | 销 usr-commerce commerce customer.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `entitlement.read` | 销 usr-commerce commerce entitlement.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `opportunity.read` | 销 usr-commerce commerce opportunity.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `opportunity.write` | 销 usr-commerce commerce opportunity.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `package.manage` | 销 usr-commerce commerce package.manage factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `price.publish` | 销 usr-commerce commerce price.publish factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `price.read` | 销 usr-commerce commerce price.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `product.write` | 销 usr-commerce commerce product.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `project.manage` | 销 usr-commerce commerce project.manage factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `quote.read` | 销 usr-commerce commerce quote.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `quote.write` | 销 usr-commerce commerce quote.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `requirement.read` | 销 usr-commerce commerce requirement.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `requirement.write` | 销 usr-commerce commerce requirement.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `batch.read` | usr-developer developer batch.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `batch.write` | usr-developer developer batch.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `entitlement.read` | usr-developer developer entitlement.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `request.read` | usr-developer developer request.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `routing.trace` | usr-developer developer routing.trace factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `policy.publish` | r-dispatcher dispatcher policy.publish factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `price.publish` | r-dispatcher dispatcher price.publish factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `price.read` | r-dispatcher dispatcher price.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `routing.replay` | r-dispatcher dispatcher routing.replay factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `routing.trace` | r-dispatcher dispatcher routing.trace factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `baseline.read` | 销 usr-engineer engineer baseline.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `recipe.read` | 销 usr-engineer engineer recipe.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `recipe.write` | 销 usr-engineer engineer recipe.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `account.manage` |  撤销 usr-finance finance account.manage factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `account.read` |  撤销 usr-finance finance account.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `account.recharge` |  撤销 usr-finance finance account.recharge factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `account.write` |  撤销 usr-finance finance account.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `allocation.write` |  撤销 usr-finance finance allocation.write factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `analytics.read` |  撤销 usr-finance finance analytics.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `bill.close` |  撤销 usr-finance finance bill.close factory:factory-default | admin/组织与权限/角色与授权 | 1 |
| action（动作编码（如 x.read）） | `bill.read` |  撤销 usr-finance finance bill.read factory:factory-default | admin/组织与权限/角色与授权 | 1 |

- 保留业务标识核对：{"supplyHasDeliveryBatch":false,"supplyHasMockMark":true,"batchTaskKept":true}（真实算力「交付批次」、批量任务、模拟/试租标识保留）
- 导航文案核对：`费用明细` / `缓存压力测试` 已改名且无旧词；菜单/标签/流程文案 0 命中；流程演示仅在演示环境帮助入口（见 FLOW 断言与截图）。

### 深链 / 刷新 / 权限 / 字段边界

- 全部规范路径（60 条）直接打开 + 刷新验证：通过 60，失败 0
- 无权限直达拒绝：guosen={"/dispatch/trace":true}；planner={"/settlement/bills":true}；sales={"/profit/profit":true}；finance={"/system/members":true}；developer={"/compute/cluster":true}
- API 权限边界：API-guosen-factories-403:403/期望403；API-finance-bills-200:200/期望200；API-tf-bills-200:200/期望200；API-guosen-bills-200:200/期望200；API-cmb-bills-200:200/期望200；API-guosen-close-403:403/期望403；API-tf-close-403:403/期望403；API-admin-close-403:403/期望403；API-sales-profits-403:403/期望403；API-planner-costs-403:403/期望403；API-guosen-keys-200:200/期望200；API-developer-keys-403:403/期望403；API-tenant-admin-usage-403:403/期望403
- UI 字段守卫：{"account":{"hiddenBefore":true,"checked":false,"hiddenCountBefore":35,"hiddenCountAfter":35,"hasYuanAfter":false},"profit":{"hiddenBefore":true,"checked":true,"hiddenCountBefore":10,"hiddenCountAfter":0}}
- 字段白名单 + 租户隔离 API 复验（独立受限 grant）：9/9 通过；明细：FIELD-API-0 member:PASS, FIELD-API-1 grant:PASS, FIELD-API-2 list-own-tenant-200:PASS, FIELD-API-3 whitelist-fields-only:PASS, FIELD-API-4 tenant-isolated:PASS, FIELD-API-5 cross-tenant-403:PASS, FIELD-API-6 disallowed-field-403:PASS, FIELD-API-7 requested-subset-200:PASS, FIELD-API-8 no-sensitive:PASS
- 非演示（生产配置）环境：8/8 通过（登录落地 `/system/factory`、无演示/流程入口、`/ops-flow` 拒绝、深链刷新）；明细：NONDEMO-0-demo-param-ignored:PASS, NONDEMO-1-login-home:PASS, NONDEMO-2-no-demo-chrome:PASS, NONDEMO-3-system-group:PASS, NONDEMO-4-no-help-flow:PASS, NONDEMO-5-ops-flow-denied:PASS, NONDEMO-7-no-flow-chrome:PASS, NONDEMO-6-deeplink-reload:PASS

### UI 专项断言（滚动/样式/图标/搜索/通知/个人中心/产能台账/窄屏/企业回归）

- 总计 56；通过 56；失败 0
- ✅ UI-1-sidebar-light：sideBg=none sideBgColor=rgb(245, 246, 248) rgb=[245,246,248]
- ✅ UI-2-content-flat-white：contentBg=rgb(255, 255, 255) topBg=rgb(255, 255, 255) cardBg=rgb(255, 255, 255) cardShadow=none
- ✅ UI-3-top-level-consistency：顶级行样式集合=["40/14px/600/11px"]（height/font/weight/padL）；子项样式集合=["38/13.5px/500/44px"]
- ✅ UI-4-child-indent-consistency：子项样式集合=["38/13.5px/500/44px"]
- ✅ UI-5-line-icons-uniform：icons=7 非规范=[] emoji=false iconColors=["rgb(31, 35, 41)"]
- ✅ UI-6-active-light-blue：active={"h":40,"font":"14px","weight":"600","lh":"21px","padL":"11px","padR":"11px","color":"rgb(31, 35, 41)","radius":"8px","bg":"rgb(232, 242, 255)","cls":"nav-item nav-top active"}
- ✅ SCROLL-1-css-scoped：sidebarHide=true globalOrContentHide=false
- ✅ SCROLL-2-no-gutter：scrollH=462>clientH=394 gutter=0 scrollbarWidth=none overflowY=auto
- ✅ SCROLL-3-wheel：wheel 320 → scrollTop=68
- ✅ SCROLL-4-touch：touch gesture scrollTop=68
- ✅ SCROLL-5-focus-scroll：focus last item → scrollTop=68
- ✅ SCROLL-6-keyboard-arrow：ArrowDown×10 → {"scrollTop":50,"active":"系统管理","inside":true}
- ✅ SCROLL-7-keyboard-tab：Tab×9 → {"scrollTop":50,"active":"系统管理","inside":true}
- ✅ SCROLL-8-content-scroll-preserved：content scrollable=true scrollbarWidth=auto scrollTop=360 overflowY=auto
- ✅ SEARCH-1-real-results：搜索"审计" → [{"title":"授权审计","meta":"系统管理 / 审计日志"},{"title":"运营审计","meta":"系统管理 / 审计日志"}]
- ✅ SEARCH-2-click-navigate：点击结果 → /system/audit crumb=系统管理 / 审计日志 / 授权审计
- ✅ SEARCH-3-empty-state：{"results":0,"empty":"未找到匹配的入口"}
- ✅ NOTIFY-1-real-api：API告警=3 标题示例=["广州推理集群C 节点异常","ep-qw3-14-gz 产能接近上限"] 含API标题=true resourceApi=true
- ✅ NOTIFY-2-no-errors：{"http":[],"exc":[],"console":[]}
- ✅ PROFILE-1-real-user：name=王芳 text=王芳 平台管理员 演示身份切换 运营视角 (admin) 企业视角 (国信证券) 流程演示（帮助） 暂停实时更新 重置演示数据 退出登录
- ✅ PROFILE-2-logout：{"hasLogin":true,"token":null,"path":"/","text":"Token 工厂\n企业级 Token 生产、供应、交易与消费一体化平台\n账号\n密"}
- ✅ PROFILE-3-demo-quick-login：{"count":3,"labels":["平台管理员admin / admin123 一键登录 →","企业管理员（国信证券）guosen / guosen123 一键登录 →","企业管理员（招商银行）cmb / cmb123 一键登录 →"]}
- ✅ PROFILE-4-demo-quick-login-click：path=/console/market crumb=企业控制台 / 商品市场 textLen=1239
- ✅ NARROW-360-no-overflow：{"innerW":360,"docW":360,"bodyW":360,"mobileBtn":true,"desktopBtnVisible":false,"crumb":"经营总览","profile":true}
- ✅ NARROW-360-drawer：{"open":true,"left":0,"w":232,"mask":true}
- ✅ NARROW-360-drawer-nav：path=/system/audit crumb=授权审计
- ✅ NARROW-768-no-overflow：{"innerW":768,"docW":768,"bodyW":768,"crumb":"客户与商机 / 需求"}
- ✅ NARROW-360-enterprise：{"innerW":360,"docW":360,"bodyW":360,"textLen":1329,"mobileBtn":true}
- ✅ ENT-1-guosen-monthly-bill：path=/console/monthly-bills textLen=470 http=[]
- ✅ ENT-2-card-no-deadend：卡片=["商品市场","我的订单","API Key 管理","用量分析","账单与充值","企业月结账单"] 点击后=/console/market crumb=企业控制台 / 商品市场 denied=false
- ✅ ENT-3-developer-home：path=/console/market textLen=1329 nodes=企业控制台 exc=[] http=[]
- ✅ ENT-4-developer-entries：可见入口遍历失败=[]
- ✅ ENT-3-tenant_admin-home：path=/console/market textLen=1329 nodes=企业控制台 exc=[] http=[]
- ✅ ENT-4-tenant_admin-entries：可见入口遍历失败=[]
- ✅ ENT-3-tenant_finance-home：path=/console/market textLen=1329 nodes=企业控制台 exc=[] http=[]
- ✅ ENT-4-tenant_finance-entries：可见入口遍历失败=[]
- ✅ CAP-1-metrics-real-api：rowsAPI=12 metrics=[{"label":"可承诺产能 (Token/s)","vals":["496,650","99,330"],"units":["输入","输出"]},{"label":"已锁定产能 (Token/s)","vals":["180,600","36,120"],"units":["输入","输出"]},{"label":"剩余可售 (Token/s)","vals":["225,750","45,150"],"units":["输入","输出"]}] 期望={"committ
- ✅ CAP-2-no-design-example-copy：页面命中设计示例(排除真实API数值)=[]
- ✅ CAP-3-table-columns-rows：headers=["产线名称","机型","部署方式","可售输入 (Token/s)","可售输出 (Token/s)","状态","操作"] rows=10 numAlign=["right","right","right","right"]
- ✅ CAP-4-pagination-initial：pager=共 12 条 10 条/页 20 条/页 50 条/页 ‹ 1 2 ›
- ✅ CAP-5-pagination-page2：第2页行数=2（12 条 / 10 条每页）
- ✅ CAP-6-search-filter：{"count":1,"text":"line-qa-03 line-qa-03 · 2026/1/1 ~ 2026/7/1 - PD 混合 22,000 4,400 已核定 详情 ⋯"}
- ✅ CAP-7-tabs：capTabs=[{"label":"产线明细","selected":true},{"label":"锁定记录","selected":false},{"label":"变化趋势","selected":false}]
- ✅ CAP-8-reservations-tab：tables=1 rows=2 text=产能台账 产能锁定 容量管理 产能台账 按产线与时间窗展示可承诺、已锁定与剩余可售（输入/输出双维度，Token/s） 缓存压力测试 锁定产能 可承诺产能 (Token/s) 496,650 输入 99,330 输出 已锁定产能 (Token/s) 180,600 输入 36,120 输出 剩余可售 (Token/s) 225,750 输入 45,150 输
- ✅ CAP-9-trend-real-no-fake-line：rows=2 svg=1 text=变化趋势（按台账时窗聚合，真实数据） 0 80234 160468 240702 320936 2026/1/1 ~ 2026/7/1 2026/7/1 ~ 2027/1/1 可承诺输入 已锁定输入 剩余可售输入 时窗 台账行 可承诺输入 已锁定输入 剩余可售输入 可承诺输出 已锁定输出 剩余可售输出 2026/1/1 ~ 2026/7/1 6 286,550 104,200 130,250 57,310 20,840 26,050 2 http=[]
- ✅ CAP-10-detail-drawer：{"open":true,"title":"产能台账详情","text":"产能台账详情 line-qa-01 · line-qa-01 ✕ 可承诺·输入 / 输出 66,000 / 13,200 已锁定·输入 / 输出 24,000 / 4,800 剩余可售·输入 / 输出 30,000 / 6,000 产线 line-qa-01 line-qa-01 机型 - 部署方式 PD 混合 状态 已核定 时间窗 2026/1/1 ~ 2026/7/1 核定·输入 / 输出 120,000 / 24,000 Token/
- ✅ CAP-11-demo-preview-direct：ready=true path=/capacity/ledger crumb=生产与产能 / 产能台账 metrics=["496,650","99,330","180,600","36,120","225,750","45,150"] exact=true http=[] exc=[]
- ✅ CAP-12-real-line-meta：designConflict=[] machines=["全部机型","A100","A800","L40S"] status=["全部状态","维护中","运行中"] rows=10 dots=10 sampleRow=["QA 产线 01 line-qa-01 · 2026/1/1 ~ 2026/7/1","A100","PD 混合","30,000","6,000","运行中","详情 ⋯"]
- ✅ CAP-13-machine-filter：A100 行数=4 text=QA 产线 01 line-qa-01 · 2026/1/1 ~ 2026/7/1 A100 PD 混合 30,000 6,000 运行中 详情 ⋯ QA 产线 02 line-qa-02 · 2026/1/1 ~ 2026/7/1 A100 PD 分离 24,000 4,800
- ✅ UI-7-primary-button-blue：primaryBtn={"bg":"rgb(31, 107, 255)","color":"rgb(255, 255, 255)","radius":"8px","h":34}
- ✅ UI-8-child-active-blue：activeChild={"text":"产能台账","bg":"rgb(232, 242, 255)","color":"rgb(31, 107, 255)","radius":"8px"}
- ✅ CAP-14-lock-modal：{"open":true,"title":"锁定产能","text":"锁定产能 ✕ 通过真实锁定接口（POST /api/v2/reservations）按时间窗原子锁定产能；冲突时不产生部分占用。 合同 ID 服务项 ID 开始时间 结束时间 输入 Token/s 输出 Token/s 操作原因 取消 确认锁定","bg":"rgb(255, 255, 255)","radius":"12px"}
- ✅ CAP-15-lock-write-refresh：filled=true closed=true resv 2->3 reservedIn 180600->181600 reservedOut 36120->36320 ui=["1,217,650","243,530","181,600","36,320","945,750","189,150"] exp=["1,217,650","243,530","181,600","36,320","945,750","189,150"]
- ✅ CAP-16-reservations-after-lock：rows=3(期望 3) pager=共 3 条 10 条/页 20 条/页 50 条/页 ‹ 1 › text=产能台账 产能锁定 容量管理 产能总览 产能台账 按产线与时间窗展示可承诺、已锁定与剩余可售（输入/输出双维度，Token/s） 缓存压力测试 锁定产能 可承诺产能 (Token/s) 1,217,650 输入 243,530 输出 已锁定产能 (Token/s) 181,600 输入 36,320 输出 剩余可售 (Token/s) 945,750 输入 
- ✅ CAP-17-demo-grant-audit：演示引导 grant 审计=5 示例=[{"action":"grant.create","target":"g-f9c7a4f3","reason":"演示直达引导（仅演示环境）：临时授权以展示真实产能台账"},{"action":"grant.create","target":"g-7ca4cbb8","reason":"演示直达引导（仅演示环境）：临时授权以展示真实产能台账"}]
- ✅ CAP-18-demo-guosen-monthly-bill：ready=true path=/console/monthly-bills crumb=企业控制台 / 账单与结算 / 企业月结账单 textLen=470 http=[] exc=[]
- 产能台账采集：{}

### 截图清单（`docs/v2/acceptance/navigation/screenshots/`）

| 文件 | 说明 |
|---|---|
| capacity-snapshot-m1-crash.jpg | M1 容量管理 Tab 读取 line-e2e 快照崩溃白屏证据（D1） |
| capacity-ledger-planner.jpg | 产能台账 planner 真实数据（产线明细/指标/分页） |
| key-resource-cluster.jpg | 算力与模型 · 算力资源 · 集群与资源池（补充代表页） |
| key-model-repo.jpg | 算力与模型 · 模型仓库（补充代表页） |
| key-business-requirement.jpg | 商务管理 · 客户与商机 · 需求（补充代表页） |
| key-dispatch-batch.jpg | 生产调度 · 批量任务（补充代表页） |
| key-system-audit.jpg | 系统管理 · 审计日志 · 授权审计（补充代表页） |
| modal-unified.jpg | 统一弹窗/表单/下拉/按钮样式（新增授权弹窗） |
| key-supply-delivery-batch.jpg | 算力供应 · 交付与费用（保留真实「交付批次」） |
| help-menu-demo.jpg | 演示环境帮助入口（帮助菜单→流程演示） |
| help-flow-demo.jpg | 演示环境流程演示页 |
| non-demo-admin-home.jpg | 非演示（生产配置）管理员落地系统管理 |
| non-demo-ops-flow-denied.jpg | 非演示旧流程路由无权限（无流程 chrome） |
| nav-admin-home.jpg | 角色首页/导航分组 |
| nav-sidebar-collapsed.jpg | 证据截图 |
| key-admin-overview.jpg | 关键角色/关键业务页面 |
| key-admin-system-roles.jpg | 关键角色/关键业务页面 |
| nav-guosen-home.jpg | 角色首页/导航分组 |
| key-guosen-market.jpg | 关键角色/关键业务页面 |
| nav-cmb-home.jpg | 角色首页/导航分组 |
| key-cmb-market.jpg | 关键角色/关键业务页面 |
| nav-planner-home.jpg | 角色首页/导航分组 |
| nav-promoted-planner-home.jpg | 角色首页/导航分组 |
| key-planner-plan.jpg | 关键角色/关键业务页面 |
| key-planner-cache-stress.jpg | 关键角色/关键业务页面 |
| key-planner-locks.jpg | 关键角色/关键业务页面 |
| nav-engineer-home.jpg | 角色首页/导航分组 |
| nav-promoted-engineer-home.jpg | 角色首页/导航分组 |
| key-engineer-quality.jpg | 关键角色/关键业务页面 |
| nav-qa-home.jpg | 角色首页/导航分组 |
| nav-promoted-qa-home.jpg | 角色首页/导航分组 |
| key-qa-quality.jpg | 关键角色/关键业务页面 |
| nav-ops-home.jpg | 角色首页/导航分组 |
| key-ops-line.jpg | 关键角色/关键业务页面 |
| nav-commerce-home.jpg | 角色首页/导航分组 |
| key-commerce-projects.jpg | 关键角色/关键业务页面 |
| nav-sales-home.jpg | 角色首页/导航分组 |
| key-sales-quote.jpg | 关键角色/关键业务页面 |
| key-sales-discount.jpg | 关键角色/关键业务页面 |
| nav-finance-home.jpg | 角色首页/导航分组 |
| key-finance-fees.jpg | 关键角色/关键业务页面 |
| key-finance-bills.jpg | 关键角色/关键业务页面 |
| key-finance-cost.jpg | 关键角色/关键业务页面 |
| key-finance-profit.jpg | 关键角色/关键业务页面 |
| nav-owner-home.jpg | 角色首页/导航分组 |
| key-owner-profit.jpg | 关键角色/关键业务页面 |
| nav-dispatcher-home.jpg | 角色首页/导航分组 |
| key-dispatcher-policy.jpg | 关键角色/关键业务页面 |
| nav-developer-home.jpg | 角色首页/导航分组 |
| nav-tenant_admin-home.jpg | 角色首页/导航分组 |
| nav-tenant_finance-home.jpg | 角色首页/导航分组 |
| key-tenant-finance-monthly-bill.jpg | 关键角色/关键业务页面 |
| legacy-m2-lowhit-cache-stress.jpg | 旧路由重定向落地页 |
| legacy-m3-charge-fees.jpg | 旧路由重定向落地页 |
| help-menu-demo.jpg | 演示环境帮助入口/流程演示 |
| help-flow-demo.jpg | 演示环境帮助入口/流程演示 |
| nav-admin-groups-tall.jpg | admin 全部分组（11 组顺序） |
| merged-crm-tabs.jpg | 合并入口与业务标签页 |
| merged-pricing-tabs.jpg | 合并入口与业务标签页 |
| merged-settlement-usage-tabs.jpg | 合并入口与业务标签页 |
| merged-settlement-bills-tabs.jpg | 合并入口与业务标签页 |
| merged-system-audit-tabs.jpg | 合并入口与业务标签页 |
| merged-dispatch-routing-tabs.jpg | 合并入口与业务标签页 |
| merged-capacity-tabs.jpg | 合并入口与业务标签页 |
| tenant-console-usage-tabs.jpg | 企业控制台合并入口/Tab |
| tenant-console-monthly-bill.jpg | 企业控制台合并入口/Tab |
| design-admin-home.jpg | 证据截图（UI 专项） |
| topbar-search-results.jpg | 证据截图（UI 专项） |
| topbar-search-empty.jpg | 证据截图（UI 专项） |
| topbar-notifications.jpg | 证据截图（UI 专项） |
| topbar-profile.jpg | 证据截图（UI 专项） |
| login-demo-accounts.jpg | 证据截图（UI 专项） |
| narrow-360-admin-home.jpg | 证据截图（UI 专项） |
| narrow-360-admin-nav-open.jpg | 证据截图（UI 专项） |
| narrow-768-planner-home.jpg | 证据截图（UI 专项） |
| narrow-360-guosen-home.jpg | 证据截图（UI 专项） |
| enterprise-guosen-monthly-bill.jpg | 证据截图（UI 专项） |
| enterprise-guosen-cards.jpg | 证据截图（UI 专项） |
| regression-enterprise-developer.jpg | 证据截图（UI 专项） |
| regression-enterprise-tenant_admin.jpg | 证据截图（UI 专项） |
| regression-enterprise-tenant_finance.jpg | 证据截图（UI 专项） |
| capacity-ledger-planner.jpg | 证据截图（UI 专项） |
| capacity-ledger-reservations.jpg | 证据截图（UI 专项） |
| capacity-ledger-trend.jpg | 证据截图（UI 专项） |
| capacity-ledger-detail.jpg | 证据截图（UI 专项） |
| capacity-ledger-admin-preview.jpg | 证据截图（UI 专项） |
| capacity-ledger-filters.jpg | 证据截图（UI 专项） |
| capacity-lock-modal.jpg | 证据截图（UI 专项） |
| capacity-ledger-after-lock.jpg | 证据截图（UI 专项） |
| capacity-ledger-reservations-after-lock.jpg | 证据截图（UI 专项） |
| demo-guosen-monthly-bill.jpg | 证据截图（UI 专项） |
| design-capacity-ledger.jpg | 证据截图（UI 专项） |
| nav-promoted-engineer.jpg | 证据截图（UI 专项） |
| nav-promoted-qa.jpg | 证据截图（UI 专项） |
| key-capacity-overview.jpg | 关键角色/关键业务页面（UI 专项） |

### 全部断言汇总

- 总计 467；通过 461；失败 6（失败均为已登记缺陷/脚本旧标签漂移，见 QA-report 缺陷清单）。
| 断言 | 组 | 详情 |
|---|---|---|
| FLOW-2 | help | 帮助菜单含流程演示:  |
| FLOW-3 | help | 流程演示 path=/overview title=运营总览 issues=[] |
| FLOW-5 | help | 步骤跳转 /overview crumb=经营总览 |
| FIELD-1 | field-boundary | finance 账户页默认隐藏=true，勾选显示金额后={"hiddenBefore":true,"checked":false,"hiddenCountBefore":35,"hiddenCountAfter":35,"hasYuanAfter":false} |
| COPY-DYN-1 | copy | 动态渲染文案命中 47 组: [{"rule":"action","desc":"动作编码（如 x.read）","match":"line.read","context":"取到机型 更多操作 更多操作 产线资源组机型需 line.read 权限；当前未读取到机型 更多操作 更多操作 产","role":"planner","route":"m2-capacity","label":"产能台账","count":8},{"rule": |
| COPY-KEEP-1 | copy | 保留真实业务词: {"supplyHasDeliveryBatch":false,"supplyHasMockMark":true,"batchTaskKept":true} |

### 附：主脚本首轮 6 项断言与补充复验说明

- 主脚本 `run-nav-qa.mjs` 原始结果：467 断言 / 461 通过 / 6 失败；其中 5 项为脚本选择器/口径问题，`run-nav-supplement.mjs` 复验 **7/7 全 PASS**：
  - `FLOW-2/3/5`：浅色版帮助按钮为纯图标（`title/aria-label=帮助`），旧脚本按文本找按钮未命中；补充复验按 title/aria 命中，帮助菜单→流程演示 `/help/flow`（685 字，0 文案命中），步骤卡片点击→`/compute/cluster` 正常（`SUP-FLOW-2/3/4/5` PASS，截图 `help-menu-demo.jpg`、`help-flow-demo.jpg`）。
  - `FIELD-1`：脚本假设账户页有金额显隐开关；实际 `m3/SettlementPages.tsx` 文档页无开关、默认全部隐藏（35 处「已隐藏」），属既有字段边界实现；补充复验 `SUP-FIELD-1` PASS（另 `FIELD-2` 利润页勾选后隐藏 35→0 已验证，字段 API 9/9）。
  - `COPY-KEEP-1`：供应页「交付批次」位于内部 Tab「交付与费用」，默认 Tab 报价查询不含该词；补充复验点击该 Tab 后命中「交付批次」与模拟/试租标识（`SUP-COPY-KEEP` PASS，截图 `key-supply-delivery-batch.jpg`）。
  - `COPY-DYN-1`：原始 47 组命中分类：44 组 `action`（其中 43 组为「角色与授权」页真实 grant 动作编码数据，属鉴权管理必要标识；1 组为产能台账 `line.read` 提示）、2 组 `api`（API Key/在线生产接入文档中的 `/v1/chat/completions` 真实调用示例，属保留的业务接入说明）、1 组 `milestone`（产能台账 `M1` 提示）；排除白名单后，**真实文案残留集中于产能台账新页面**（D3，补充审计共 4 类：`M1`/`M2`/`line.read`/`/api/v2`）。


## 8. f42c315 D1–D4 修复定向复验（最终基线）

`run-fix-verify.mjs`（真实 headless Chrome，隔离临时库，fresh 扩展种子）**16/16 PASS**；追加 `run-nav-supplement.mjs` **7/7 PASS**、`run-final-ui.mjs` **56/56 PASS**、非演示 **8/8 PASS**、字段 **9/9 PASS**、租户隔离 **12/12 PASS**。原 62ba4d7 全量角色/路由矩阵与旧路由表保留于 §7（f42c315 仅前端 4 个缺陷修复 + 样式 11 行，无路由/权限/后端改动，关键回归已复核）。

| 缺陷 | 修复复验（期望/实际） | 结果 | 证据 |
|---|---|---|---|
| D1 M1 容量管理快照白屏 | planner `/capacity/snapshot` 输入 `line-e2e` → 读取快照：root 保留、0 异常/0 HTTP 错误；输入吞吐 `200,000 Token/s`、输出 `40,000`、可售净额 `200,000/40,000`、`拓扑：PD 混合`、联合可行点「无样本」；模拟场景 `6,400/4,600` 标签正确。根因修复：`{items}` 信封兼容 + normalizeSnapshot（null/缺测/非数组兜底） | ✅ 关闭（FIX-D1-capacity-snapshot / FIX-D1-sim PASS） | `scripts/fix-verify-results.json`；`screenshots/fix-02-capacity-snapshot.jpg` |
| D2 直达项选中文字色 | admin `/overview` 顶级直达 active：文字/图标/`svg` 均 `rgb(31,107,255)`、浅蓝底 `rgb(232,242,255)`；planner 子项 active 与父分组 `has-active` 文字/图标均 `rgb(31,107,255)`；收起态 `nav-icon-only.active` 同样品牌蓝（宽 64px）；`--brand #1f6bff` | ✅ 关闭（FIX-D2-top-active / child-parent / collapsed PASS） | `screenshots/fix-01-overview-top-active.jpg`、`fix-09-sidebar-collapsed-active.jpg` |
| D3 产能台账内部技术话术 | 产线明细/变化趋势/详情抽屉/锁定产能弹窗 + 全部 title/aria-label/placeholder 扫描规则（M0–M5 / 权限动作码 / `/api/v1|2` / committed·reserved·surplus·CapacityLedger·certified）**0 命中**；modal 占位符改为业务文案（请输入合同 ID 等）、趋势说明/抽屉数据来源/指标 tooltip 均业务化；`SUP-COPY-CAPACITY-CLEAN` 0 命中 | ✅ 关闭（FIX-D3-capacity-copy-clean / SUP-COPY-CAPACITY-CLEAN PASS） | `screenshots/fix-03-capacity-detail-clean.jpg`、`fix-04-lock-modal-clean.jpg`、`fix-capacity-trend-clean.jpg`；`scripts/fix-verify-results.json` |
| D4 M3 金额显隐开关 | finance 账户页默认隐藏 35 处 → 勾选「显示金额（已获财务分授）」后隐藏 0 且出现 ¥；对账差异默认隐藏 2 处 → 0 且出现 ¥；费用明细存在 1 个开关且可切换（当前种子该页无费用行，隐藏计数 0）；用量查询无金额字段故 **无 toggle**（按设计记录，无金额展示）；owner 直达 `/settlement/accounts|fees|reconciliation` 均拒绝 + API 403；m4 利润页 FIELD-2/字段 API 9/9 保持 | ✅ 关闭（限制：用量无 toggle 已记录；费用明细种子无行仅验开关） | `screenshots/fix-05-accounts-amounts.jpg`、`fix-06-charge-amounts.jpg`、`fix-07-reconcile-amounts.jpg`、`fix-08-usage-no-toggle.jpg`；`scripts/fix-verify-results.json` |
| 关键回归 | 7 组顺序 + 经营总览直达、engineer 单项提升「配方与评测」；旧路由 `/m3-charge→/settlement/fees`、`/m2-lowhit→/planning/cache-stress`、`/ent-market→/console/market`；演示直达 admin 产能台账（CAP-11）与 guosen 企业月结（CAP-18）仍 PASS；UI 56/56、supplement 7/7、非 demo 8/8、字段 9/9、租户 12/12 | ✅ 无回退 | `scripts/fix-verify-results.json`、`ui-results.json`、`nav-supplement-results.json`、`field-results.json`、`tenant-isolation-results.json`、`non-demo-results.json` |

## 10. 回归证据与既有脚本漂移

- **构建**：`cd web && npm run build` → `tsc -b && vite build` PASS；f42c315 复跑（71 modules；CSS 51.76 kB / gzip 10.28 kB；JS 714.10 kB / gzip 185.24 kB；日志 `scripts/build-f42c315.log`；62ba4d7 首轮 712.19/184.87 + 51.49/10.24 见 `scripts/build-light-final.log`）。
- **后端修复回归**：`go test ./internal/billing ./internal/identity ./internal/accounts ./internal/m3integ` PASS（2.68s/0.84s/2.75s/3.80s）；租户域账单/账户隔离 12/12（guosen/cmb/tenant_finance bills 200 仅本租户；cmb 跨租户详情 403；guosen 跨租户 ledger 403；guosen 关账 403；guosen accounts 仅 t-gx 1 条）。
- **既有浏览器回归** `web/tests/browser/run-m5.mjs`（canonical `backend/acceptance/browser/seed`，隔离临时库 18080）：**44/55 PASS**；API 断言 44/44 全通过（三渠道/月结 T14/重关幂等/支付/发票/调整/成本/利润/合同终止/并发冲突/admin 403 等）；11 项失败均为旧菜单文案/合并入口标签找不到（`nav-not-found`：账单与保底月结、底座/渠道对账、成本导入与分摊、利润与多维下钻、账户、用量查询、费用行、企业月结账单视图、项目与权益、价格发布），属**旧脚本标签漂移**而非产品回归；对应页面已在本次导航验收的全角色入口/Tab/深链/旧路由中逐页验证通过（见 §7 路由矩阵）。
- **f42c315 定向回归**：`run-fix-verify.mjs` 16/16、`run-nav-supplement.mjs` 7/7、`run-final-ui.mjs` 56/56、`run-non-demo.mjs` 8/8、`run-field-boundary.mjs` 9/9、`run-tenant-isolation.mjs` 12/12；`run-nav-qa.mjs` 全量矩阵与旧 61 路由沿用 62ba4d7 证据（f42c315 只改 4 个前端缺陷 + 样式 11 行，无路由/权限/后端 diff，关键回归已复核）。
- **补充说明**：QA 扩展种子扩充了容量台账/锁定/维护夹具；`run-m5.mjs` 在 canonical 种子运行，避免扩充产能夹具影响 M5 B3「250k 超容并发变更失败」断言。扩展种子仅 QA 夹具，不进入生产启动路径。
- **非演示生产模式**：`APP_ENV` 未设/生产参数 + fresh 目录启动 `cmd/server`；登录 admin/password 落 `/system/factory`；无演示/无帮助/无流程 chrome；`/?demo=admin&next=/capacity/ledger` 被忽略（登录页、无 token、无演示账号按钮）；`/ops-flow` 无权限；深链刷新正常（8/8）。

## 11. 缺陷清单

| # | 严重级 | 归属 | 复现 / 期望 | 实际 | 路由/文件 |
|---|---|---|---|---|---|
| D1 | **中**（✅ **f42c315 已关闭**） | 前端 M1 容量管理页 | planner 登录 → 产能台账 → 「容量管理」Tab（`/capacity/snapshot`）→ 输入产线 ID `line-e2e` → 点击「读取快照」；期望展示真实输入/输出与可售净额（API `inputTps=200000/outputTps=40000/sellable…`，缺/零样本与模拟标签正确） | `root` 被清空（rootChildren=0，正文空白），未捕获 `TypeError: Cannot read properties of undefined (reading 'toLocaleString')`。根因：`GET /api/v2/capacity/lines/{id}` 返回 `{items:[snapshot]}` 信封而页面 `m1Get<CapacitySnapshot>` 当作单对象；且快照 `jointPoints:null` 时 `cur.jointPoints.map` 会空指针。证据 `scripts/m1-capacity-snapshot-probe.json`、`screenshots/capacity-snapshot-m1-crash.jpg` | `/capacity/snapshot`；`web/src/m1/CapacityPages.tsx`（f42c315 已按 `{items}` 解包 + normalizeSnapshot 修复；FIX-D1 PASS，见 §8） |
| D2 | **低**（✅ **f42c315 已关闭**） | 前端样式 | 任意角色位于直达顶级项（如 admin `/overview`「经营总览」）：期望浅蓝选中态文字同为品牌蓝（与子项选中态 `#1f6bff` 一致） | 背景为 `#e8f2ff` 浅蓝且圆角 8px，但文字为深灰 `rgb(31,35,41)`；原因 `web/src/styles.css` 中 `.nav-item.nav-top{color:#1f2329}` 位于 `.nav-item.active{color:var(--brand)}` 之后且同权重，覆盖直达项选中文字颜色（子项 `.nav-child.active` 为 `#1f6bff` 正常）。截图 `nav-admin-home.jpg`、`design-admin-home.jpg` | `web/src/styles.css`（f42c315 补 `.nav-item.nav-top.active/.has-active` 及图标品牌蓝；FIX-D2 PASS，见 §8） |
| D3 | **低-中**（✅ **f42c315 已关闭**） | 前端浅色版（产能台账） | 产能台账页的提示/说明/抽屉/弹窗应使用业务语言，不得残留研发编号/接口路径/权限动作名（M0–M5/Sxx/内部契约话术清理要求）。复现：打开产能台账（可 hover 指标或「-」机型、切变化趋势、打开详情抽屉或锁定产能弹窗） | 可见/提示文本残留：指标 tooltip「…M1 核定快照…」；表格行副标题「· M1 核定快照」；机型占位 tooltip「…需 line.read 权限…」；趋势说明「数据来源：GET /api/v2/capacity 台账时窗聚合…」；抽屉数据来源「M2 产能台账（CapacityLedger）/ M1 容量快照（尚无 M2 台账锁定时）」；锁定弹窗说明「…POST /api/v2/reservations…」。补充审计命中 4 类（`M1`/`M2`/`line.read`/`/api/v2`） | `m2-capacity`（`/capacity/ledger`）；`web/src/m2/CapacityPages.tsx`（f42c315 已清理 tooltip/说明/抽屉/弹窗/占位符；FIX-D3 + SUP-CLEAN 0 命中，见 §8） |
| D4 | 观察（✅ **f42c315 已关闭·限制已记录**） | 前端 M3 结算页 | 授权财务查看账户/用量/费用明细/对账差异金额：期望可按既有「显示金额（已获财务分授）」约定显示/隐藏 | `web/src/m3/SettlementPages.tsx` 四处 `canSeeFinance` 状态未被任何开关绑定，金额始终显示「🔒 已隐藏」；m3 页面无切换开关（m4 利润/账单/对账、m2 报价等均有开关且 `FIELD-2` 验证隐藏 35→0；字段 API 白名单 9/9 PASS）。默认隐藏符合字段边界要求，但授权角色可读性可后续补齐 | `m3-account`/`m3-usage`/`m3-charge`/`m3-reconcile`；`web/src/m3/SettlementPages.tsx`（f42c315 为费用明细/账户/对账差异补显示金额开关；用量查询无金额字段无 toggle；FIX-D4 PASS，见 §8） |
| D5 | 说明（非产品缺陷） | 既有 QA 脚本 | `run-m5.mjs` 旧菜单标签（费用行/合并 Tab 入口名）与新版导航不匹配 | 11 项 `nav-not-found`，API 44/44 通过；等价页面由本次导航验收覆盖。不修改既有验收脚本 | `web/tests/browser/run-m5.mjs` |
| D6 | 说明（旧线索） | QA / 旧版 | 首轮深蓝版/236d658 的缺陷线索（白屏/403/可选403/企业卡片/非 demo chrome） | 均已回归关闭（见 §5）；旧截图与脚本已归档 `archive-236d658/`、`archive-ce5f53e-deepblue/`，不作最终证据 | — |

> 另：`/#/m3-charge` 这类 hash 形式深链不被路由（回落到首页）；旧版本身无 URL 路由，路径形式 `/{旧路由ID}` 61 条全部兼容且保留 `query` 与 `hash` 片段（`LEGACY-QUERY`：`/m3-charge?foo=bar&x=1#trace` → `/settlement/fees?foo=bar&x=1#trace`）；未知路径按无权限处理不扩权。可作为后续可选增强，不计缺陷。

## 12. 未覆盖 / 说明

- 未逐一执行全站所有写操作表单的提交（仅验证关键按钮可见性/入口可达、产能台账真实锁定写入与演示引导 grant 写入、个人中心退出登录、演示快捷登录；其余写路径由现有 M0–M5 Go/API 验收覆盖）。
- 视觉仅重点覆盖侧栏/顶栏/搜索通知个人中心/浅色表面/表格/按钮/弹窗/抽屉/分页/产能台账；个别业务页内部旧 emoji 图标（非侧栏导航）未要求全站清除，沿用既有页面内容。
- 数据为隔离临时种子演示数据，不含真实敏感信息；无外部网络/审批/语义路由依赖。**最终截图共 103 张已持久化入库** `docs/v2/acceptance/navigation/screenshots/`（92 张 62ba4d7 首轮截图经 f42c315 复验更新/替换 + 11 张 D1–D4 修复专项截图；修复前 92 张副本归档 `archive-62ba4d7/screenshots/`，详见 §7 截图清单与 §8）。
- f42c315 已关闭 D1–D4；D4 限制（用量查询无金额字段无 toggle；费用明细当前种子无费用行仅验证开关存在/切换）已记录；无未关闭缺陷。本轮未改生产前端/后端业务代码（仅扩展 QA 种子与验收脚本）。
- 旧深蓝版截图/脚本归档保留，不用于最终证据；如清理 worktree 可删除 `/tmp/tf-v2-*` 临时目录（不影响仓库 `data/`）。
