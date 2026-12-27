# M2 浏览器角色链路验收 + 3 前端缺陷复查

在 `atorber/tf-v2-browser-qa` 合并 main `0b9cbbf`（M2 集成 checkpoint，含 M2-UI 三缺陷修复与 M2 四类页面、identity M2 动作接线）后，于隔离临时库 + 显式开发/演示模式 + 真实 headless Chrome 中复验缺陷并走查 M2 角色链路。不改生产代码、不推远端、不碰仓库 `data/`。

## 1. 环境与启动

| 项 | 值 |
|---|---|
| HEAD | `4db8cee`（`git merge main`：base `fd9144b` + main `0b9cbbf`，无冲突，保留前次脚本/证据） |
| 平台 | macOS Darwin 25.6.0 · Apple Silicon · Go 1.24.3 · Node v26.14.0 · 系统 Chrome（headless=new，CDP） |
| 前端 | `npm run build` → `web/dist`（tsc 0 error，vite 557.7KB JS） |
| 后端 | `go build -o /tmp/tf-v2-qa-bin/token-factory ./cmd/server` |

启动参数同 M0/M1（隔离空目录、显式 demo）：

```bash
DATA_FILE=/tmp/tf-v2-qa-data/state.json OBJECT_DIR=/tmp/tf-v2-qa-data/objects \
WEB_DIST_DIR=$PWD/web/dist PORT=18080 APP_ENV=development ENABLE_DEMO=true \
/tmp/tf-v2-qa-bin/token-factory
```

生产拒启 spot check 已在 M0/M1 轮复验（`require JWT_SECRET…demo disabled`）。

## 2. 三缺陷复验（docs/v2/acceptance/browser/M0-M1-browser.md §3）

| # | 原缺陷 | 复验结果 | 证据 |
|---|---|---|---|
| 1 | M1 菜单对管理员可见但后端 403 | **已修复**：`visible()` 由 `isOps \|\| m1Readable` 改为 `actionReadable()`（严格按 grants，无 isOps 兜底），管理员（无 customer.read/offer.read 等）侧边栏不再出现「经营批次 M2」与「供应与试租」等 M1/M2 菜单 | `m2-defect1-admin-no-m2-menu.png` |
| 2 | 角色授权页 ROLE_ACTIONS 缺 M1/M2 动作 | **基本修复（残留 3 个写动作）**：前端 `ROLE_ACTIONS` 已补齐 M1/M2 读动作与 `contract.write/sign/activate`、`reservation.*`、`plan.*`、`entitlement.read` 等；浏览器下拉确认 `sales` 角色含 `customer.read/opportunity.read/requirement.read/quote.read/price.read/contract.read/reservation.read` 等读动作。**残留**：`opportunity.write`/`requirement.write`/`quote.write` 三写动作仍在后端 `roles.go` 却未进前端 `ROLE_ACTIONS`（见 §5 缺陷 D1） | `m2-defect2-roles-m2-actions.png` |
| 3 | 审计页未渲染 before/after | **已修复**：审计日志页（系统管理 → 审计日志）新增「变更前 before」「变更后 after」两列，敏感键脱敏为 `[已脱敏]`，实测含 `grant.create` 记录 + traceId + 前后值 | `m2-defect3-audit-before-after.png` |

> 复验技巧：导航菜单存在两个「审计日志」（平台运营=旧审计页、系统管理=identity 审计页），复验需点击「系统管理」分组下的 identity 审计页——旧审计页本无 before/after 列。

## 3. M2 角色矩阵

预置方式：以 admin 通过 `/api/v2/members` + `/api/v2/role-grants`（Idempotency-Key）授 `sales/commerce/planner/ops/finance` 全量后端 `roleActions`，再以 dev 密钥签发各角色 JWT 注入浏览器（与后端 `signToken` 夹具同法，非生产登录路径）。**企业角色（tenant_admin/developer）授权被后端正确拒绝**：`validateGrantRequest` 要求 `scope.tenantId`（企业角色必填），422 属正确校验（未伪造绕过）。

菜单/动作按 grants 严格渲染（`actionReadable`），逐角色实测：

| 角色 | 主体 | 可见 M2 菜单 | 结果 |
|---|---|---|---|
| sales | usr-m2-sales | 客户/商机/需求/报价/价格基础/合同与开通/产能锁定 7/7 | ✅ |
| commerce | usr-m2-commerce | 客户/商机/需求/报价/价格基础/合同与开通 6/6 | ✅ |
| planner | usr-m2-planner | 需求/生产计划/产能台账/产能锁定 4/4 | ✅ |
| ops | usr-m2-ops | 生产计划/产能台账/产能锁定 3（合同与开通正确隐藏：ops 有 `contract.activate` 无 `contract.read`） | ✅ |
| finance | usr-m2-finance | 价格基础/合同与开通 2/2 | ✅ |
| developer | usr-m2-dev | 无 M2 菜单（授权因企业角色 tenantId 校验未授成，非产品缺陷） | ✅（按 grant 隐藏） |

## 4. M2 逐流程结果

| 流程 | 角色/入口 | 结果 | 证据 |
|---|---|---|---|
| 需求标准化预览（三规格→同双维 T01） | commerce `POST /requirements/normalize` | **✅**：independent 50k/10k、ratio 5:1（outputTps=10000 基准）、units 10×5k/1k 三者归一为 **50000/10000**，derivation 各记来源，ruleVersion=`t01-normalize-v1` | API |
| 报价模拟三情景（只读/不占产能） | commerce `POST /quotes/simulate` | **✅**：返回 `economic/conservative/stress` 三情景；`m2Simulate` 不带 Idempotency-Key、不落业务态，页面标注「只读模拟 / 不占产能」 | API + `m2-sales-quote.png` |
| 客户创建 + sales 本人客户过滤 | commerce `POST /customers` / sales `GET /customers` | **✅**：创建 `cus-…` 201；sales 列表 200（`ownCustomersOnly`：非 commerce 专属写动作按本人 salesId 过滤）；ops 无 `price.read` 读价格 403、finance `price.read` 200（财务字段单独授权） | API |
| 价格基础 | commerce `POST /prices`（`price.publish`） | **✅**：201 `prc-…`（rules 必填） | API |
| 合同创建/版本 | commerce `POST /contracts` + `POST /contracts/{id}/versions` | **✅**：201（`serviceItems` 必填，含时窗/规格/SLA/保底校验） | API |
| 合同签署/开通（冲突展示 start/end/required/available/shortfall） | commerce `POST /contracts/{id}/sign` / `/activate` | **⚠️ BLOCKED（浏览器）**：`GET /api/v2/contracts/{id}`（详情/版本）后端未实现→404，无法经 UI 取得当前 revision；sign 需 If-Match 当前 revision 故浏览器链路走不通。**开通冲突展示与无部分开通**（`contract.activate` 同提交锁定、409 `CAPACITY_CONFLICT` 含 details）由后端 M2 集成证据 `M2-integration.md` §跨模块原子性复核 覆盖，本验收因缺产能/缺读路由未在浏览器独立复现 | 见 §5 D2 |
| 合同列表/需求列表/项目列表/生产计划列表 | 各角色 `GET /contracts|/requirements|/projects|/plans` | **❌ 404**：这些读取端点后端未实现（合同页实测「⚠️ not found」+ 空态） | `m2-commerce-contract.png` |
| 产能台账/产能锁定（`GET /capacity`、`GET /reservations`） | planner/ops | **✅**：`GET /api/v2/reservations` 200（空 `[]`），`GET /api/v2/capacity` 已注册（planning）；空态渲染 | `m2-planner-capacity.png` |

## 5. 缺陷清单（复现/期望/实际/文件/严重级）

| # | 严重级 | 归属 | 复现 / 期望 | 实际 | 文件 |
|---|---|---|---|---|---|
| D1 | 低 | 前端 | 角色授权页 `ROLE_ACTIONS` 应含全部后端 `roleActions`（含 `opportunity.write`/`requirement.write`/`quote.write`） | 读动作与多数写动作已补齐，但 `sales` 缺 `opportunity.write`/`requirement.write`、`commerce` 缺 `opportunity.write`/`requirement.write`/`quote.write`，管理员无法经 UI 授这三个写动作 | `web/src/identity/IdentityPages.tsx`（`ROLE_ACTIONS`）vs `backend/internal/identity/roles.go` |
| D2 | **高** | 后端 | M2 合同/需求/项目/生产计划的列表与详情读端点应可读 | 以下 GET 端点未实现→404，导致「合同与开通」「项目与权益」「需求」「生产计划」页面列表/详情渲染「not found」，合同签署/开通浏览器链路（需详情拿 revision）走不通：`GET /api/v2/contracts`、`/contracts/{id}`、`/contracts/{id}/service-items`、`/contracts/{id}/versions`、`/projects`、`/requirements`、`/plans` | `backend/internal/commerce/commerce.go`（Register 缺合同读路由）、`backend/internal/planning/*.go`（缺 plans 列表） |
| D3 | 低 | 演示种子 | 演示态应含 M2 可走通前排数据（或无数据时页面给出「未实现」而非 404 裸错误） | 演示 marketplace/M1 产能为空，合同开通无法锁定产能；前端对 404 仅展示原始 `not found` 字符串（未区分未实现/无数据） | demo 种子 + M2 页面空态 |

未发现会导致 M0/M1 回退的实现缺陷；契约冻结面/业务规格仍由 `go test -tags=m2 ./acceptance/m2/...`（`m2tracks`）承载。

## 6. 覆盖与阻塞

- **已覆盖**：三缺陷复验（1/2/3 → 修复/基本修复/修复）；M2 六角色菜单按 grant 渲染；T01 三规格同双维；报价三情景只读模拟；客户/价格/合同/版本写链路 201；sales 本人客户过滤、跨角色 403 与财务字段独立授权。
- **阻塞**：① `D2`——M2 合同/需求/项目/计划列表与详情读端点未实现（404），致合同签署/开通、续约/变更/终止、项目权益等生命周期在浏览器无法走通；② 演示态无 M1 产能/无 offer 目录，合同开通（锁产能）无法真通，冲突展示仅能由后端集成证据佐证；③ 企业角色（tenant_admin/developer）授权需 `scope.tenantId`，浏览器矩阵以 demo 的 guosen(t-gx) 即可，本验收未另造租户。

## 7. 证据与脚本

- 复验/角色矩阵脚本：`web/tests/browser/run-phase3.mjs`（+ 复用 `cdp.mjs`）；追加的 M2 相关脚本路径同目录。
- 截图：`/tmp/tf-v2-browser-shots/m2-*.png`（9 张，不入库）。
- 前次 M0/M1 脚本与证据保留：`docs/v2/acceptance/browser/M0-M1-browser.md`。