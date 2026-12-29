# V3 改版集成 · 快速冒烟报告（tf-v3b-int）

> 本轮为 **V3 改版（移除业务应用 + 推理镜像/框架固定 + 部门化 + 旧数据迁移）** 的集成收口与快速冒烟。
> 旧 `qa/v3/QA-report.md` 及旧脚本（demo1/demo2/extras/rules）仍保留作历史证据，其中针对旧「业务应用 / 应用 Key / A03 应用页」的断言已被本次改版取代，**不要求全跑旧套件**；本轮由 `qa/v3/revamp-smoke.mjs` 覆盖改版主线与防回归。

## 1. 合入与构建

- 基线：`main @ 9b0c3d5`（干净）
- 依序 `--no-ff` 合入 6 个已交付分支（均无冲突，全部本地，不 push）：
  1. `92d1eec` Merge branch 'atorber/tf-v3b-base'（`df2a907`）
  2. `33fd485` Merge branch 'atorber/tf-v3b-docs'（`65e9537`）
  3. `5b68ef6` Merge branch 'atorber/tf-v3b-models'（`1fdabd5`）
  4. `e3c9e37` Merge branch 'atorber/tf-v3b-services'（`0a71cb6`）
  5. `be5adfd` Merge branch 'atorber/tf-v3b-production'（`b84d8d9`）
  6. `ff4bdd8` Merge branch 'atorber/tf-v3b-views'（`e9a3941`）
- 构建：
  - `cd web && npm run build:v3` ✅（tsc + vite，产物 `web/dist-v3/assets/v3-*.js` / `v3-*.css`）
  - `cd web && npm run build`（旧版）✅
- `window.__v3SelfCheck()`：**238/238 PASS**（`pass: true, total: 238, failed: 0`，在 18290 最新构建上验证）

### 跨 Track 接线 / 文案残留核查
- 全局 grep `web/src/v3/pages/**`、`shell/**`、`nav.ts`、`router.ts`、`permissions.ts`：无「业务应用/应用负责人/授权应用/应用 Key/选择应用」现行文案；仅剩 `system/Alerts.tsx`、`system/Audit.tsx` 的旧数据展示脱敏替换，`router.ts` 的旧入口注释/重定向，以及 `permissions.ts` 对旧 `app` 类型的兼容映射。
- P14 已消费 P16 下钻参数及其他深链：`service/serviceId/dept/from/to/lineId/status/requestNo/id/request`；P16 按钮链接 `/services/requests?service=&dept=&from=&to=` 可正确过滤（冒烟 4.21 / 5.6 已验）。
- P10 `/capacity/ledger?service=&lineId=&window=&tab=&from=&to=&timeFrom=&timeTo=`、P11 `?id=/create/scale/expand/service/model/demand/groupId`、P09 `?demand=/create/change=` 深链均已处理，冒烟 4.20 / 4.21 / 7.6b 已验证。
- P12 `?id=`/`?service=` 可定位服务详情；P11 → P12 链接额外带的 `lineId` 未被 P12 读取（服务详情已按 service 打开，不阻断，记录为小缺口）。
- **本轮未发现需要修改业务代码的跨 Track 缺陷，无修复 commit。**

## 2. 快速冒烟脚本与结果

- 脚本：`qa/v3/revamp-smoke.mjs`（可重跑；`TF_BASE` 可配，默认 `http://127.0.0.1:18290`；`TF_SECTIONS` 可选段；使用真实 headless Chrome/CDP + 每次全新临时 profile，零新增依赖）
- 机读结果：`qa/v3/revamp-smoke-results.json`
- 截图：`qa/v3/screenshots-revamp/`（12 张）
- 结果：
  - 临时预览 18498（调试）：**125/125 PASS**
  - 最终预览 18290（最新构建）：**125/125 PASS**
  - 分段：1 P22（13）· 2 镜像生命周期与禁用（21）· 3 配方先机型后镜像（21）· 4 去应用入口/旧链接/权限（21）· 5 无应用调用与用量 + fresh（23）· 6 旧本地 Mock 迁移（14）· 7 基础回归（10）· 8 全局 console/网络检查（2）

### 覆盖摘要
1. **P22**：`/models/images` 直达无登录/无白屏；默认 IV-01/IV-02；仓库与 tag 分项、镜像版本、厂商+卡型、推理框架名称+版本（vLLM 0.7.2 / MindIE 2.0.RC1，页面无“引擎”）、CUDA 12.4 / CANN 8.0、状态；NVIDIA/华为+卡型号筛选；按推理框架筛选；`?id=IV-01` 详情直达。
2. **生命周期与禁用**：登记缺推理框架名称/版本被拒并显示原因→补齐 draft→编辑草稿→校验 valid→启用 enabled；“基于此版本新建版本”改框架（新 draft 需重新校验启用，旧 R01/R03/R04 引用保持 IV-01）；停用 IV-01：关联配方仍在、L01/L02 运行、S01 产能 180,000/36,000 不变、P07 下拉不含 IV-01、提交评测/新建产线拒绝原因含“镜像版本已停用”、原供给不变；P22 详情展示停用态/关联配方/产线。**按底座契约已停用版本不可直接启用（需新建版本后重新校验）**，验证后在测试 profile 用 `resetScenario()` 恢复 IV-01 启用（不影响其他浏览器数据）。
3. **P07**：未选机型镜像下拉禁用→选 H800 出现 IV-01/IV-03（选项含框架+版本+运行环境）→选中只读带出→切换镜像刷新→切 910B 清空并变为 IV-02→选 IV-02 得 MindIE 2.0.RC1/CANN 8.0→清除镜像清空派生→A100 无匹配跳 P22 并返回→未选镜像提交评测/发布均被拒且原因可读→R01 锁定拒绝原地改镜像、改版生成新版本（draft/v2/无基线/保留 IV-01、旧 R01 不变）→R01/R02 详情显示 IV-01/IV-02 与框架/环境。
4. **去应用与权限**：导航 7 一级 / 20 二级，模型管理顺序 模型仓库→推理镜像→生产配方→QA 基线，服务管理仅模型服务/请求记录；搜索、P12 Tab、P09/P14/P16、演示引导无应用入口；`/services/apps`→`/services/bindings`（replace + 下线提示）；`/services/apps?app=A01`→`/services/bindings?service=S01`；部门负责人（客服部）默认落 `/services/bindings`、导航仅模型服务/请求记录/用量分析、`/analytics/cost` 无权限、仅见 S01 与客服部数据；旧 app 请求/审计深链展示部门且脱敏。
5. **无应用调用与用量**：P12 S01 在线体验仅输入提示词→1,000/700/200、1,200 Token、70%、实际产线、追踪号；同请求号重放去重不重复计量；策略演练无 appId 按产能 9=5:4；P14 按服务+部门可查、无应用列/筛选、详情隐藏凭据与原文、可复制追踪号；P16 今日新增 1,200/70%；P09 新建需求仅部门+模型服务、样例 办公室/S01 09:00–18:00 120,000/70/24,000 评估缺口 20,000/4,000；**fresh**：UI 复制模板 TPL-R01（自带 IV-01）→（actions 准备基建/基线/产线/服务）→ UI 在线体验直调 1,200 Token、用量可见，全程 `state.apps` 为空。
6. **旧 v1 本地 Mock 迁移**：新干净 profile 预置真实旧 v1 fixture（无 imageVersions、旧 engineVersion、无 recipe.imageVersionId/派生字段、grants/guarantees/requests/usageDays/borrows/demands 缺 dept、旧 appId、旧 app 审计/告警/请求/重复 ID、时钟 10:30、endpointFail、已有工厂/8 节点等）：不回 seed/强重置；时钟与既有对象/请求/需求/开关/审计/告警保留；补齐 IV-01/IV-02 并回填 R01/R03/R04→IV-01、R02/R05→IV-02 派生字段，R99 留空；旧数据补部门且保留 appId，P14 与旧 app 请求/审计深链显示部门不显示应用名；`state.version=2` 写回 localStorage；刷新幂等；迁移后可在线体验并计入用量；正常加载无强制 reset（6.13）。
7. **基础回归**：`/`→`/overview`（8 台/64 卡/3 线/2 服务/86.4 亿/¥12,480/99.98%）；ops 演示二主干（需求→评估缺口 20,000/4,000→扩产 L02 加 AS-03→重新评估→开通保障 09:00–18:00→09:00 台账 C=220,000/44,000、S=20,000/4,000→故障注入可用 100,000/20,000 恢复回 220,000/44,000→18:00 窗口外保障释放）；全局无 console/page error、无 `/api|/v1|/healthz` 请求。

### 截图
`01-p22-list` · `02-p22-detail` · `03-p22-register-error` · `04-p22-enabled` · `05-p07-env` · `06-p12-trial-result` · `07-p14-detail` · `08-p16-usage` · `09-p09-demand-gap` · `10-services-apps-redirect` · `11-fresh-trial` · `12-migration-requests`（均位于 `qa/v3/screenshots-revamp/`）

## 3. 预览更新（18290）

- 停原 PID 6142，以最新构建重启：`cd web && nohup ./node_modules/.bin/vite preview --config vite.v3.config.ts --port 18290 --strictPort > /tmp/tf-v3-preview.log 2>&1 < /dev/null &`
- 当前监听：**PID 90012**，`127.0.0.1:18290`（`lsof` 确认；可脱离 shell 常驻）
- 日志：`/tmp/tf-v3-preview.log`（`➜ Local: http://127.0.0.1:18290/`）
- `curl`：`/overview` 200 HTML、`/models/images` 200 HTML、`http://localhost:18290/models/images` 200 HTML
- 18290 CDP 直达复验：`/models/images` 无登录/无白屏、含 IV-01/IV-02 与 vLLM 0.7.2；`/services/apps`→`/services/bindings` 带下线提示；`/`→`/overview` 数值正确；`__v3SelfCheck()` 238/238。未清理/重置用户浏览器 localStorage。
- 临时 18498 预览已停止。未执行 `open`。

## 4. 未验 / 缺口（如实记录）
- 未跑旧 `demo1/demo2/extras/rules` 套件（其中大量旧应用断言已失效）；本轮以其精简主干替代（7.3–7.9）。
- fresh 主线：模板复制、在线体验、用量为真实 UI 点击；中心/工厂/节点/集群/资源组/基线发布/产线部署/服务绑定发布通过 actions 准备（未逐页 UI 点击这些耗时表单）。
- P07 改版走 action `reviseRecipe`（未点击详情内“改版”确认弹窗）；P11 新部署被拒走 action `createLine`（未在 P11 向导逐步点击）；P16 的“按部门/服务可见”通过查询参数 + 总量/命中率文本与 P14/P16 联动验证，未逐行断言表格行内部门名。
- “数据不变”类检查：`data/` 未触碰（mtime 仍为 12-27/12-28）；旧 18190 预览未触碰（检查时 18190 未见监听进程）。
- P12 未读取 P11 传入的 `lineId` 参数（`?service=` 已能定位服务详情），不阻断主线，未修改。