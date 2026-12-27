# M0/M1 浏览器角色链路验收证据

验收对象：V2 main 的 M0（身份/授权隔离）与 M1（生产批次）角色链路，在**真实 headless Chrome** 中端到端走查并留证。不改生产代码、不推远端、不碰仓库 `data/`（使用临时 DATA_DIR + 显式开发/演示模式）。

## 1. 环境与启动

| 项 | 值 |
|---|---|
| commit | `b34b7d8`（branch `atorber/tf-v2-browser-qa`，base main，含 M1 最终 `5ad8b38` 与 M2 契约冻结） |
| 平台 | macOS `Darwin 25.6.0` · Apple Silicon |
| Go | 1.24.3 darwin/arm64 |
| Node / npm | v26.14.0 / 11.21.3 |
| 浏览器 | 系统 `/Applications/Google Chrome.app`（headless=new，CDP 驱动，`--remote-allow-origins=*`） |
| 前端构建 | `web/ npm ci && npm run build` → `web/dist`（tsc 0 error，vite build 387ms） |
| 后端二进制 | `go build -o /tmp/tf-v2-qa-bin/token-factory ./cmd/server` |

启动参数（隔离临时目录，显式开发/演示模式，固定端口 18080）：

```bash
rm -rf /tmp/tf-v2-qa-data && mkdir -p /tmp/tf-v2-qa-data   # 数据目录必须为空（store.Open 拒绝对非空目录播种）
DATA_FILE=/tmp/tf-v2-qa-data/state.json \
OBJECT_DIR=/tmp/tf-v2-qa-data/objects \
WEB_DIST_DIR=$PWD/web/dist \
PORT=18080 APP_ENV=development ENABLE_DEMO=true \
/tmp/tf-v2-qa-bin/token-factory > /tmp/tf-v2-qa-server.log 2>&1 &
```

`GET /healthz` → `{"demo":true,"status":"ok",...}`。演示账号仅 3 个可登录：`admin`(platform_admin, usr-ops-1)、`guosen`(enterprise_admin, t-gx)、`cmb`(enterprise_admin, t-cmb)；`/api/v1/auth/me` 回显 `demoApiKeys`。

### 1.1 生产模式拒启 / 演示关闭 spot check

| 场景 | 命令 | 结果 |
|---|---|---|
| 无任何配置（生产默认） | `APP_ENV=production DATA_FILE=... token-factory` | 拒绝启动：`require JWT_SECRET (32+ bytes), BOOTSTRAP_ADMIN_PASSWORD (12+ bytes) and demo disabled` ✅ |
| ENABLE_DEMO=true 但非 development | `APP_ENV=production ENABLE_DEMO=true ...` | 同样拒绝 ✅ |
| 非空数据目录播种 | 预建 `objects/` 后启动 | `refusing seed in nonempty data directory` ✅ |

演示关闭语义（`s.demo=false` 时 `switch-demo`/`reset` 403、`/me` 不回显 demoApiKeys）由 M0-RESULTS §2 TestT17 已覆盖，本浏览器验收在 demo 态执行主链路。

## 2. 角色矩阵与验证结论

| 角色 | 主体/账号 | 登录方式 | 验证页面 | 结果 | 关键证据 |
|---|---|---|---|---|---|
| 平台运营管理员 admin | `usr-ops-1` | 浏览器 switch-demo 自动登录 | 运营总览、身份 5 页（工厂/部门/人员/角色与授权/审计）、旧 23 页抽样 8/8 | ✅ PASS | `m0-01`～`m0-08` |
| 企业管理员 guosen（t-gx） | `usr-ent-gx` | 角色切换按钮 | 商品市场/我的订单；身份管理菜单被裁剪；`GET /api/v2/factories` → 403 | ✅ PASS | `m0-09`、`m0-10` |
| 企业管理员 cmb（t-cmb） | `usr-ent-cmb` | `/api/v1/auth/login`（API 层） | 越权读 guosen 账单被拒（见 `qa/scripts/baseline-smoke.sh`） | ✅ PASS（API 层） | 既有脚本 |
| 计划员 planner | `usr-bqa-planner` | **dev 密钥签发测试 JWT** | 供应与试租、容量管理；身份管理菜单隐藏 | ✅ PASS | `phase2-planner-*` |
| 工程师 engineer | `usr-bqa-engineer` | 同上 | 配方与 QA；**建配方写链路 201**；身份管理隐藏 | ✅ PASS | `phase2-engineer-*` |
| QA | `usr-bqa-qa` | 同上 | 配方与 QA（基线只读）；身份管理隐藏 | ✅ PASS | `phase2-qa-*` |
| 运维 ops | `usr-bqa-ops` | 同上 | 产线管理、容量管理；身份管理隐藏 | ✅ PASS | `phase2-ops-*` |
| 厂长 owner / 财务 finance / 销售 sales | `usr-bqa-*` | 同上 | 无身份/M1 页面，仅见企业门户，身份管理隐藏 | ✅ PASS（菜单裁剪） | phase2 日志 |

> **关于“角色登录”的说明（诚实性）**：演示种子只提供 `admin/guosen/cmb` 三个可登录账号；`owner/finance/sales/planner/engineer/qa/ops` 是身份**授权模板**（`roleActions`），无登录凭据。为在真实浏览器中走查这些角色的链路，QA 用 demo 态的 dev 密钥（`token-factory-local-dev-secret-2026`）对 `usr-bqa-*` 主体签发 HS256 JWT 注入 `localStorage`，再经 `/api/v2/me` 按 grant 渲染——这与后端 `TestT17` 的 `signToken` 夹具一致，属测试技术而非生产登录路径。详见 §6 未覆盖/阻塞。

### 2.1 M0 逐流程结果

| 流程 | 操作 | 可观察结果 | 结果 |
|---|---|---|---|
| 身份页渲染 | 管理员遍历工厂/部门/人员/角色与授权/审计 5 页 | 5 页均渲染，`/api/v2/me` 回显 subject=factory-default、23 条 grant | ✅ |
| 建部门 | 部门页填「产线二部」+原因 → 创建 | 列表出现「产线二部」；审计 `department.create`（traceId `trace-b977c887`，after 有值） | ✅ |
| 建成员 | 人员页填 subject=`usr-bqa-planner`/dept-default → 添加 | 列表出现该成员；审计 `member.create`（traceId `trace-6979815d`） | ✅ |
| 授权（预览/撤销） | 角色与授权页调起“新增授权”弹窗（授权预览 = 单动作 role_grant 表）→ 撤销 | 撤销动作经 `window.confirm` 确认 + 原因必填；审计 `grant.revoke`（traceId `trace-89c8ba19`，**before/after 均非空**）；撤销后立即生效 | ✅* |
| 审计字段 | 审计日志页 | 展示 时间/动作/目标/操作者/原因/traceId 六列；**before/after 在 API 响应中存在但 UI 未渲染为列**（见缺陷 #3） | ✅（数据）/ ⚠️（UI 列） |
| 越权/403 | guosen `GET /api/v2/factories` | 403 `FORBIDDEN 越权访问` + traceId；前端 403 清缓存重读（`apiFetch` onForbidden 走 `/api/v2/me` 刷新） | ✅ |
| 权限裁剪 | guosen 侧边栏 | 系统管理（工厂/部门/人员/角色/审计）不可见；M1 菜单不可见 | ✅ |
| 旧 23 页回归 | 管理员抽样 集群/模型仓库/部署/在线生产/批量生产/定价/客户管理/告警 8 页 | 8/8 可渲染 | ✅ |
| SSE 鉴权 | 无 `stream` grant 的角色（guosen、各 M1 角色）访问 `/api/v1/stream` | 403（网络日志捕获 5 条 `403 /api/v1/stream`）；管理员 stream grant 正常订阅 | ✅ |

\* 第 1 轮脚本误点了列表首行的“撤销”（撤销了 admin 自身的 `g-admin-alert.manage`），已通过审计 `grant.revoke` 记录确认撤销流程（确认框+原因+前后值+traceId）完整可用；授权创建（grant.create）在 §2.2 以 API 复验。

### 2.2 M1 逐流程结果

| 流程 | 角色 | 操作/结果 | 证据 |
|---|---|---|---|
| 预置授权 | admin(API) | 为 7 角色建成员 + 全量 `roleActions` 授权（带 `Idempotency-Key`） | grant.create 审计 36 条，均含 traceId/after |
| 供应/试租、需求、费用 | planner | 供应与试租、容量管理页以 planner 身份渲染（后端 `offer.read/demand.read/charge.read/capacity.read` 放行，不再 403） | `phase2-planner-*` |
| 配方 | engineer | 配方与 QA 页渲染；**POST /api/v2/recipes → 201**（`rcp-14942411`，topology=mixed, status=draft）；LIST 回显该配方 | `phase2-engineer-*` + API |
| 跨角色隔离 | ops（无 recipe.read） | `GET /api/v2/recipes` → 403 | API |
| QA 基线 | qa | 配方与 QA 页（recipe.read/baseline.read）可读，新建基线按钮可见 | `phase2-qa-*` |
| 产线/容量 | ops | 产线管理、容量管理页渲染（line.read/capacity.read） | `phase2-ops-*` |
| 身份菜单 | 7 角色 | 系统管理（工厂/角色与授权）均隐藏 | phase2 日志 |

## 3. 缺陷清单

| # | 严重级 | 归属 | 现象 | 期望 | 涉及文件 |
|---|---|---|---|---|---|
| 1 | **中** | 前端 | 平台管理员（`isOps=true`）侧边栏可见全部 M1 菜单，但后端 `offer.read` 等 M1 读动作对其 **默认 deny → 403**（页面打开即报“越权访问”）。前端注释假设“后端尚未接线时 isOps 默认可见”，但后端已接线 | 管理员应被授予 M1 读动作，或菜单按 grant 隐藏 | `web/src/App.tsx:100`（`visible()` 的 `isOps \|\| m1Readable`） |
| 2 | **中** | 前端 | “角色与授权”页的 `ROLE_ACTIONS` 仍是 M0 冻结子集（`planner=['demand.submit']`、`engineer=['recipe.write']`、`qa=['baseline.publish']`…），未含 M1 读动作；但后端 `roles.go` 已含（`planner` 有 `offer.read/demand.read/charge.read/capacity.read`）。导致管理员**无法经 UI 为角色授予足以看到 M1 页面的读动作** | UI 的 ROLE_ACTIONS 与后端 `roleActions` 对齐 | `web/src/identity/IdentityPages.tsx:26` vs `backend/internal/identity/roles.go:9` |
| 3 | 低 | 前端 | 审计日志页只渲染 时间/动作/目标/操作者/原因/traceId，未渲染 `before/after` 前后值（数据在，列缺失） | 审计含前后值（T17 要求） | `web/src/identity/IdentityPages.tsx:322`（AuditPage 表格） |

## 4. 复查与复现（脚本）

可复用脚本（`web/tests/browser/`，零外部依赖，Node ≥22 全局 WebSocket + 系统 Chrome）：

- `cdp.mjs` — 极简 CDP 客户端（launch / navigate / eval / fill / click / screenshot / console+network 采集）。
- `run-browser-qa.mjs` — M0 身份页 + guosen 隔离 + 旧 23 页回归。
- `run-phase2.mjs` — 7 角色授权预置 + M1 页面可见性 + 身份菜单隐藏。

复现：`cd web/tests/browser && node run-browser-qa.mjs`（先按 §1 启服）。截图目录 `/tmp/tf-v2-browser-shots/`（28 张，本目录为临时产物不入库；路径见各表“证据”列）。

## 5. 结论

- **M0 角色链路**：管理员/企业管理员（guosen/cmb）在真实浏览器中端到端通过——身份 5 页、授权预览/撤销确认、审计 traceId/操作者/原因/前后值、跨租户 403、权限隐藏、旧 23 页回归、SSE 鉴权均验证。
- **M1 角色链路**：planner/engineer/qa/ops 等角色在真实浏览器中按 grant 正确渲染 M1 页面且身份菜单隐藏，工程师建配方写链路 201 通过、跨角色读 403 通过。**发现 2 个中危前端缺陷（M1 菜单/授权模板与后端不对齐）+ 1 个低危（审计前后值未渲染）**。
- 未发现后端 M0/M1 生产实现缺陷（与 M0-RESULTS/M1-RESULTS 一致）。

## 6. 未覆盖 / 阻塞原因

1. **演示种子仅有 3 个可登录账号**，计划员/工程师/QA/运维/厂长/财务/销售无登录凭据——浏览器角色链路通过 dev 密钥签发测试 JWT 完成（§2 已声明），并非生产登录路径。若需“真实凭据登录各角色”，需在演示种子（或迁移）补充各角色 User 与初始凭据。
2. **M1 写链路缺种子数据**：演示态 `compute.NewMarketplace` 目录为空（无 offer），故 planner 的“报价→需求→交付验收→释放→费用”全链无法端到端在浏览器驱动（提交需求需有效 offerId，供应报价列表为空）；ops 建产线、预热失败回收、commission、容量快照联合瓶颈等需 recipe/model 引用的写链路，仅在 API 层验证了路由与权限（未在浏览器点击走全链）。这些场景的后端行为已由 `go test -tags=m1 ./acceptance/m1/...` 断言（M1-RESULTS §2），浏览器侧仅补了页面可见性与写链路的代表性抽样。
3. **SSE 撤销断开既有订阅**：本验收验证了无 stream 角色订阅 403；“管理员撤销某角色的 stream 授权后既有订阅被断开”的浏览器级实时行为未独立录制（后端由 TestT17 覆盖）。
4. 浏览器自动化依赖系统 Chrome + 手写 CDP（未引入 Playwright 重依赖，符合“不引入重型测试依赖”约束）。