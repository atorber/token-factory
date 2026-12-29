# V3 模型类别集成 · 快速冒烟与预览更新报告（tf-v3c-modelcat）

> 本轮为 **V3 模型类别小改（8 类 / 必填 / 迁移 v3 / MODEL_SCOPE 范围准入 / 仅文本生成可进配方）** 的集成收口。
> 只做本地提交，不 push；未触碰 `data/`、旧 18190 预览；未新增依赖；未执行 `open`。

## 1. 合入与构建

- 基线：`main @ ba65f61`（干净）
- 最终 `main HEAD`：合入两分支至 `68ee4ca`，其上追加本地提交 `qa(v3): add model category smoke, evidence and report`（本报告与冒烟/截图；未 push）
- `--no-ff` 合入（均无冲突）：
  1. `9bf7082` Merge branch 'atorber/tf-v3c-modelcat'（`9fe4c1e`：mock 模型类别 8 类/必填/迁移 v3/范围准入/selectors helpers；P06 统一“新增模型”、类别下拉/筛选/列/详情范围提示、上下文仅文本生成显示校验、清理可见 P06/P07 编号；P07 仅文本生成可选/深链范围提示；API.md/selfcheck 262）
  2. `68ee4ca` Merge branch 'atorber/tf-v3c-docs'（`881ab55`：docs/v3.0 七册同步）
- `git diff ba65f61..HEAD -- data backend` 为空（0 行）。
- 构建（在 main 合并后源码上）：
  - `cd web && npm run build:v3` ✅（`tsc -b` + vite，产物 `web/dist-v3/assets/v3-Ds0VoYoX.js` / `v3-CqshoBcD.css`）
  - `cd web && npm run build`（旧版）✅（产物 `web/dist/assets/index-CBumJvsy.js` / `index-Ce2ktcrd.css`）
- `window.__v3SelfCheck()`：**262/262 PASS**（`pass: true, total: 262, failed: 0`，临时 18291 与最终 18290 均验证）
- 跨代码/文档/旧数据兼容检查：**未发现需修复的 bug，无修复 commit**。

## 2. 快速冒烟脚本与结果

- 脚本：`qa/v3/modelcat-smoke.mjs`（真实 headless Chrome/CDP + 每次全新临时 profile；`TF_BASE` 可配，默认 `http://127.0.0.1:18290`；`TF_SECTIONS` 可分段；复用 `web/tests/browser/cdp.mjs`，零新增依赖）
- 机读结果：`qa/v3/modelcat-smoke-results.json`
- 截图：`qa/v3/screenshots-modelcat/`（8 张）
- 结果：
  - 临时预览 18291（调试）：**52/52 PASS**
  - 最终预览 18290（最终构建）：**52/52 PASS**

### 分段与覆盖摘要（52 项）
0. **自检 + a P06 文案/直达（6）**：`/models/repository` 直达无登录/无白屏；主按钮与弹窗标题均为「新增模型」、无「新增文本模型」；页面文本无“文本模型/登记文本”等文本限定（保留“文本生成类模型”）；无可见 `P06`/`P07` 内部编号；selfcheck 262/262。
1. **b 类别下拉 8 项 + 必填（2）**：选项首项“请选择模型类别”，其后严格为 文本生成、图像生成、视频生成、语音合成、语音识别、向量嵌入、重排序、其他（value 顺序 text_generation→other）；只填名称不选类别提交被拒并提示「请选择模型类别」，无新增对象。
2. **c 新增文本生成模型（8）**：选文本生成后最大上下文字段可见；空/0/-1 均被拒并报「最大上下文须为正整数」；填 8192 保存成功（M04，`category=text_generation, maxContext=8192`）；列表显示类别=文本生成/8,192；详情显示类别与 8,192 Token；录入并校验版本 V1（可用）；类别筛选「文本生成」包含 M04，「图像生成」不含。
3. **c 新增视频生成模型（8）**：选视频生成后最大上下文字段隐藏；不填上下文保存成功（M05，`video_generation, maxContext=0`）；详情显示视频生成/不适用/「仅支持登记与权重版本管理；生产配方、QA 与在线推理投产仅支持文本生成类模型」；录入并校验版本后「创建配方」按钮禁用且显示「仅文本生成类模型支持…仅支持登记与权重版本管理」范围提示；列表行显示「仅登记与权重版本管理」；筛选「视频生成」仅显示 M05，筛选「文本生成」不含 M05。
4. **d P07 范围准入（13）**：`/models/recipes` 无可见 P06/P07 编号；新建配方模型下拉仅列 M01/M02/M03/M04（不含视频 M05），说明“仅列出文本生成类模型”；尝试把下拉切到视频模型无效；复制模板(Tpl-R01)模型下拉同样不含 M05；深链 `?action=new&modelId=M05` 打开表单但显示范围提示且「保存草稿」禁用；action `createRecipe({modelId:M05,…})`、`createRecipeFromTemplate`、`copyRecipe` 均被拒且 error 含「仅文本生成类模型支持…当前类别『视频生成』仅支持登记与权重版本管理」（createRecipe code=`MODEL_SCOPE`）；既有 R01/R02 正常打开；文本模型 M04 正常 `createRecipe` 成功（R06 草稿）且详情展示。
5. **e 旧数据兼容（8）**：干净 profile 正常加载保留 ops（模型 3/配方 5/请求 4/产线 3）；构造真实 v2 形状（`version=2`、全部 models 删除 `category` 并追加无 category 的旧自定义模型 M99、追加自定义配方 R99/请求 V2-REQ/审计 AUD-V2-1、时钟推进 10:30、`faults.endpointFail=true`、保留 IV-01/IV-02）写入 `tf.v3.mock.v1.scenario.ops` + active=ops 后刷新：不回 seed/不重置，时钟/开关/配方/请求/审计/镜像/产线/工厂/节点全部保留；models 自动补 `category=text_generation`（含 M99，保留 maxContext 4096）、`version=3`；写回 localStorage（v3 + category）；P06 正常展示旧自定义模型且类别=文本生成、共 4 个模型；再次刷新 localStorage 字符串完全一致（幂等）。
6. **f 基础回归（5）**：`/`→`/overview` 数值不变（8 台/64 卡/3 条/2 个/86.4 亿/¥12,480/99.98%）；P22 `/models/images` IV-01/IV-02/vLLM 0.7.2 正常；旧 `/services/apps`→`/services/bindings` 带下线提示；回归后 selfcheck 仍 262/262。
7. **全局检查（2）**：全程无 `/api|/v1|/healthz` 请求；无 console/page error（排除 favicon/ResizeObserver 噪声）。

### 截图（`qa/v3/screenshots-modelcat/`）
`01-repo-page` · `02-category-required` · `03-text-model-detail` · `04-category-filter-text` · `05-video-model-detail` · `06-p07-deeplink-scope` · `07-p07-copy-models` · `08-migration-ops`

## 3. 预览更新（18290）

- 停原 PID `90012`，用最终构建重启：`cd web && nohup ./node_modules/.bin/vite preview --config vite.v3.config.ts --port 18290 --strictPort > /tmp/tf-v3-preview.log 2>&1 < /dev/null &`
- 当前监听：**PID 38487**，`127.0.0.1:18290`（`lsof` 确认；脱离 shell 常驻）
- 日志：`/tmp/tf-v3-preview.log`（`➜ Local: http://127.0.0.1:18290/`）
- 服务产物：`assets/v3-Ds0VoYoX.js` / `assets/v3-CqshoBcD.css`（与 `npm run build:v3` 一致）
- `curl`：`/models/repository`、`/overview` 在 `127.0.0.1:18290` 与 `localhost:18290` 均 200
- 18290 CDP 复验：由 `qa/v3/modelcat-smoke.mjs` 在 18290 最终构建 + 全新临时 profile 上执行 **52/52 PASS**，覆盖新增文本/视频模型、类别筛选、P07 范围准入/入口、旧 v2 数据兼容与配方入口；未触碰用户浏览器数据。
- 临时 18291 预览已停止。旧 18190 预览未触碰。未执行 `open`。
- 直达链接（确认可用）：`http://127.0.0.1:18290/models/repository`

## 4. 未验 / 缺口（如实记录）
- 旧 v1 快照（无 imageVersions）叠加缺 category 的迁移由 `selfcheck` 覆盖（262 项含 v1/v2 迁移），冒烟脚本 e 段构造的是真实 v2 形状；未另做 v1 fixture 的浏览器级脚本。
- P07 新建/复制/深链/既有配方详情走真实 UI；`createRecipe` 成功与三类拒绝（createRecipe/createRecipeFromTemplate/copyRecipe）走 action（未在 UI 内逐步填完整表单点击保存）。
- 非文本模型只验了「视频生成」代表类别，其余 6 类由 selfcheck 白名单/顺序与同一 `isRecipeEligibleModel` 路径覆盖。
- 未跑旧 `demo1/demo2/extras/rules` 套件（旧应用断言已被改版取代）；沿用前序精简主干。
- 最终提交（QA 脚本/报告/截图）为本地提交，未 push。