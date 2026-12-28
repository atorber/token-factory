# M5 浏览器证据补齐（B1–B8）

基线 main `9f505ef`（M5 最终验收；M4 最终 `e0e972a` 已含）。在 `atorber/tf-v2-browser-qa` 上扩展 Go 种子夹具并在隔离临时库 + 显式开发/演示模式 + 真实 headless Chrome 中补齐 `web/tests/m5/README.md` 列出的 B1–B8 缺口；关键截图已持久化入 `docs/v2/acceptance/browser/screenshots/M5-*.jpg`。不改生产代码、不推远端、不碰仓库 `data/`。

## 1. 环境、种子与启动

| 项 | 值 |
|---|---|
| 基线/HEAD | main `9f505ef`（本分支证据提交紧随其后，`git log -1`） |
| 平台/浏览器 | macOS Darwin 25.6.0 · Apple Silicon · Go 1.24.3 · Node v26 · 系统 Chrome（headless=new，CDP） |
| 种子 | `backend/acceptance/browser/seed/main.go`（QA 夹具，扩展三渠道/终止/成本夹具；一次性用例 `web/tests/browser/run-m5.mjs`） |
| 前端 | `web/ npm run build`（M4/M5 页面入产物） |

种子扩展内容（均经真实 `st.Mutate` 提交/恢复，不直接改文件）：
- 角色动作核对：`finance` 已含 `bill.read`（上游 `ad42d3d` 已补，本轮复验 `GET /api/v2/bills` 200）及 `bill.adjust/pay/invoice`、`reconciliation.read/write`、`cost.import/allocate/read`、`profit.export`、`analytics.read`、`period.close`；`tenant_finance/ops/owner/commerce` 补齐 M4/M5 动作（commerce 加 `project.manage/entitlement.read`）。
- 三渠道：tenants `t-open/t-internal/t-enterprise`、API keys（`sk-tf-m5-open-channel-…`/`…internal…`/`…enterprise…`）、合同/服务项/价格基础（`InputRate=1000000` 使 10 输入 token 取整 10 元）、路由商品+供给绑定、账户 `acct-open-ch`(1000)/`acct-internal-ch`(预算 1000)/`acct-ent-ch`(信用 1000000)；企业月结 `FloorGroup fg-ent` + `BillPeriod bp-ent`(2026-12，覆盖真实时钟) + 预付款 `pre-ent` 10000。
- 底座对账：`M1.TrialRentCost trc-1`=3000 + `M4.CostSource cs-1`=3000（doc-1，delivery d1，2026-01）。
- 合同终止/并发：独立 SKU `sku-m5term`（路由商品/绑定/价格/租户 `t-term`/API key `sk-tf-m5-term-browser-key-000000000000`/账户 `acct-term`）；M1 `line-e2e` 可售 200000/40000 供合同 activate 真实锁容；并发超容请求 250000/50000 触发 `CAPACITY_CONFLICT`。
- 成本/期间：`CostPeriod cp1`(2026-01, estimated)、`AllocationRuleVersion v1`(factors=1)、`CacheDeviation cd1`(analysis)。

启动（隔离临时目录，demo 开发模式，端口 18080）：

```bash
go build -o /tmp/tf-v2-seed-bin/seed ./backend/acceptance/browser/seed
go build -o /tmp/tf-v2-qa-bin/token-factory ./backend/cmd/server
rm -rf /tmp/tf-v2-m5-seed && mkdir -p /tmp/tf-v2-m5-seed
/tmp/tf-v2-seed-bin/seed -data /tmp/tf-v2-m5-seed/state.json
DATA_FILE=/tmp/tf-v2-m5-seed/state.json OBJECT_DIR=/tmp/tf-v2-m5-seed/objects \
  WEB_DIST_DIR=$PWD/web/dist PORT=18080 APP_ENV=development ENABLE_DEMO=true \
  /tmp/tf-v2-qa-bin/token-factory &
cd web/tests/browser && node run-m5.mjs   # 55/55 PASS，结果落 /tmp/tf-v2-m5-results.json
```

## 2. 角色矩阵（浏览器菜单，按 grants 严格渲染）

| 角色 | 可见页面（本轮实测） | 判定 |
|---|---|---|
| finance | 账单与保底月结 / 底座·渠道对账 / 成本导入与分摊 / 利润与多维下钻 / 账户 / 用量查询 / 费用行 / 价格发布 | ✅ 菜单可见、页面取数 200 |
| tenant_finance | 企业月结账单视图（企业财务角色视图，金额需勾选“显示金额”） | ✅ |
| owner | 利润与多维下钻 | ✅ 页面可达，利润接口 200 |
| commerce | 项目与权益 | ✅ |
| admin(usr-ops-1) | demo 种子 `legacyReadActions` 授予 `cost.read/profit.read/bill.read`，只读 M4 菜单可见；**无任何 M4 写动作**（`bill.close` 等 → 403 traceId `trace-b47529be`） | ✅ 无隐式财务权 |
| sales（无 analytics/cost 写读） | `GET /api/v2/profits` → 403 `FORBIDDEN` traceId `trace-4499d6c5` | ✅ grants 裁剪 |

## 3. B1–B8 逐项结论

### B1 三渠道全链路（开放/内部/企业） — ✅ 通过（API 写链 + 浏览器页面）
- 开放平台：`POST /api/v2/accounts/acct-open-ch/recharge`（idem `m5-recharge-open-1`）→ 200，余额/可用 1000→1500；`/v1/chat/completions` model=`sku-open`（requestId `m5-open-call-1`）→ 200；余额 1490；流水含 `recharge:500 / hold:10 / debit:-10 / release:0`（`GET /api/v2/accounts/acct-open-ch/ledger` 200）。
- 内部成本中心：`/v1` model=`sku-internal`（requestId `m5-internal-call-1`）→ 200；预算 1000→990、余额空、流水 hold/debit/release 完整。
- 企业月结：`/v1` model=`sku-enterprise`（requestId `m5-enterprise-call-1`）→ 200；信用 1000000→999990；三请求在 `GET /api/v2/usage`、`/api/v2/charges` 均可追踪（各 1 Usage + 1 Charge，金额 10）。
- 浏览器：账户/用量查询/费用行页均渲染数据（截图 `M5-finance-account.jpg`、`M5-finance-usage.jpg`、`M5-finance-charge.jpg`）。

### B2 合同终止后 `/v1` 拒绝（撤销即时生效） — ✅ 通过
- 合同 `ctr-8ddf0d04`（commerce 经真实 `/api/v2/contracts` 建→版本→签→开通 active），`POST /api/v2/projects` 开通项目 `prj-77f4d637` → 权益/额度 active。
- 终止前基线与并发失败后 `/v1` 均 200；终止（`terminate` idem `m5-term-end-1`，status=terminated）后：权益 `expired`、额度 `expired`；`/v1/chat/completions`（requestId `m5-term-reject-chat-1`）、`/v1/embeddings`（`m5-term-reject-emb-1`）、`/v1/batches` 均 **403 `service_item_unavailable`**。
- 浏览器：项目与权益页（截图 `M5-commerce-project.jpg`）可打开；终止后权益不再 active 由 API 断言。

### B3 并发变更失败保留旧保障 — ✅ 通过
- 两个超容 `POST /contracts/{id}/change`（不同 Idempotency-Key `m5-chg-conc-1/2`、同 If-Match、inputTps 250000 > 可售 200000）并行 → 均 **409 `CAPACITY_CONFLICT`**（traceId `trace-7a465b0b` / `trace-d823ed52`），无部分占用。
- 失败后 `currentVersionId` 不变、旧权益仍 active=1、`/v1` 仍 200。

### B4 企业月结真实网关链路 + 关账/核销/发票/调整 — ✅ 通过
- 真实 `/v1` Charge 喂线：`POST /api/v2/bills/close {billPeriodId: bp-ent}`（idem `m5-close-ent-1`）→ 200：`bill-47b7e46c`，`netConsumption=10 / floorTopUps=99990 / guaranteeFees=0 / totalReceivable=100000`；重关（`m5-close-ent-2`）total 仍 100000、补差行唯一。
- 支付/核销：cash 60000 + prepayment 10000 + cash 30000 → `receivedApplied=90000 / prepaidApplied=10000 / outstanding=0`；重复 businessKey 支付 → 409 `DUPLICATE_PAYMENT`。
- 发票：`INV-2026-12-001` → `issued`（`GET /api/v2/invoices` 1 条，与支付状态分离）。
- 调整：`POST /bills/{id}/adjustments`（`finalPeriod`，refLineId 指向消费行）→ 200 `adj-cbc0b8cd`；`/late-adjustments` → 200 `fpa-cc53587a`（引用原行，不改历史关账）。
- T14 金标：`POST /bills/close {billPeriodId: bp-2026-01}`（idem `m5-close-t14-1`）→ 200：`bill-824cb2f6`，`65000 / 35000 / 8000 / 108000`；重关 total 108000、floorTopUp 行=1。
- 浏览器：finance 账单页勾选“显示金额”后展示 `bp-2026-01` 净消费 ¥65,000 / 补差 ¥35,000 / 应收 ¥108,000（截图 `M5-finance-bill-amounts.jpg`）；tenant_finance 企业月结账单视图展示同数据（`M5-tf-ent-bill-amounts.jpg`）。

### B5 财务关账写链逐页/接口 — ✅ 通过（写链经真实 `/api/v2`，页面渲染验证）
- 成本导入（ops）：`POST /api/v2/costs/import` sourceId `DOC-T15` 3000 → `imported`；重复导入 → `deduplicated`（`added=false`，无新增）。
- 分摊：`POST /api/v2/costs/allocate {costPeriodId: cp1, weights: r1=2, r2=1}` → `poolAmount=3000, sigmaW=3, shares=2000/1000, baseCharges=3000, matchesBase=true, conservation.balanced=true`（等价 300→200/100）。
- 成本期间关账：`POST /api/v2/cost-periods/cp1/close` → `closed`，`unitCost=""`（零产量单位成本为空）；关账后详情 200。
- 利润：`GET /api/v2/profits?period=2026-01` → 200（`revenue=108000, l1/l2/l3=3000, grossProfit=105000, fullCostProfit=105000`）；`GET /api/v2/profits/drill?dimension=bucket&period=2026-01` → 200；owner 读利润 200；无权限角色 403。
- 浏览器：成本页展示导入批次/费用桶/期间状态机（`M5-finance-cost.jpg`）；**利润页前端报错（见 §4 D1）**（`M5-finance-profit.jpg`）。
- `finance GET /api/v2/bills` → 200（`bill.read` 修复复验通过）。

### B6 内部收入抵消在账单/利润/对账可见 — ✅ 通过（对账接口 + 页面可见）
- `POST /api/v2/cost-reconciliations {channel: internal}`（idem `m5-rec-internal-1`）→ `internalEliminated=-10`；企业底座对账 `status=balanced`（expected 3000 = actual 3000, diff 0）；对账列表 2 条可读。
- 浏览器对账页勾选显示金额后展示“内部收入抵消 ¥-10”与 balanced 差异项（`M5-finance-reconcile-amounts.jpg`）；利润接口 `internalEliminated` 字段可读（`/api/v2/profits` 返回；页面因 D1 未渲染）。

### B7 截图/轨迹持久化与可复现 — ✅ 通过
- 截图入库（12 张，压缩 JPEG，约 860KB）：`docs/v2/acceptance/browser/screenshots/M5-*.jpg`：
  `M5-finance-bill-amounts.jpg`、`M5-tf-ent-bill-amounts.jpg`、`M5-finance-reconcile-amounts.jpg`、`M5-finance-cost.jpg`、`M5-finance-profit.jpg`、`M5-finance-account.jpg`、`M5-finance-usage.jpg`、`M5-finance-charge.jpg`、`M5-owner-profit.jpg`、`M5-commerce-project.jpg`、`M5-finance-price-publish.jpg`、`M5-admin-menu.jpg`。
- 轨迹：脚本 `web/tests/browser/run-m5.mjs` 可复现，全部 Idempotency-Key/请求号（`m5-recharge-open-1`、`m5-open-call-1`、`m5-internal-call-1`、`m5-enterprise-call-1`、`m5-close-ent-1/2`、`m5-pay-1..3`、`m5-inv-1`、`m5-adj-1`、`m5-late-1`、`m5-close-t14-1/2`、`m5-rec-internal-1`、`m5-rec-ent-1`、`m5-imp-1/2`、`m5-alloc-1`、`m5-cp-close-1`、`m5-term-end-1`、`m5-chg-conc-1/2`、`m5-term-reject-*`）与错误 traceId（`trace-7a465b0b`、`trace-d823ed52`、`trace-4499d6c5`、`trace-b47529be`）写入本文档。

### B8 M5 新代码浏览器面 — ⚠️ 部分（数据面路由已验证拒绝路径）
- 终止后 `/v1/embeddings` 与 legacy `/v1/batches` 均返回 403 `service_item_unavailable`（证明 M5 路由接线生效）；正向 `/v1/embeddings`、`/v1/batches` 受理由 `backend/acceptance/m5/**` Go 验收覆盖，无浏览 UI 面（数据面契约）。

## 4. 缺陷清单

| # | 严重级 | 归属 | 复现 / 期望 | 实际 | 文件 |
|---|---|---|---|---|---|
| D1 | **中**（**main 已修复**） | 前端 M4-UI | 打开「利润与多维下钻」页应展示经营视图（收入/L1/L2/L3/毛利/下钻/缓存偏差/末期调整） | 本轮录制时页面报 `⚠️ Cannot read properties of undefined (reading '0')`（`m4List` 期望 `{items:[]}` 而后端 `/profits`、`/profits/drill` 为单对象；`/cache-deviations`、`/final-adjustments` 后端 404）。**修复**：`9923448` 改为单对象解析并移除 404 调用；`ff0701f` 同步修正 `bills/{id}` 包装对象/内嵌子资源/关账同步 200 与移除不存在的子资源调用（见 §6 集成复核） | `web/src/m4/CostProfitPages.tsx`、`web/src/m4/SettlementBillPages.tsx`、`web/src/m4/EnterpriseConsolePages.tsx` |

未发现后端 M3/M4/M5 验收阻断缺陷；M3 D1（终止未失效权益）与 M4 D1（finance 缺 bill.read）均已在 main 修复，本轮复验通过。

## 5. 未覆盖 / 说明

- B5 写链（导入/分摊/期间关账/支付/发票/调整）以真实 `/api/v2` 请求驱动并逐项断言，页面仅验证数据渲染与“显示金额”开关（未逐按钮点击页面写表单）；页面写动作的后端入口与权限已由上述请求覆盖。
- 利润页本轮录制时因 D1 未渲染数据（API 层已断言）；D1 已由 main `9923448` 修复，并在 M5 收口 checkpoint 重新跑通浏览器脚本（55/55 PASS，利润页正常渲染，见 §6）；`M5-finance-profit.jpg`、`M5-owner-profit.jpg` 已替换为修复后截图。
- B8 正向 embeddings/batches 无浏览器面（数据面契约，Go 验收覆盖）。
- 演示模式下 admin 因 `legacyReadActions` 只读可见部分 M4 菜单（属 M0 演示种子设计，无写动作；写操作 403 已验）。

## 6. 集成复核补记（M5 收口 checkpoint）

- **D1 修复并入 main**：`9923448`（`web/src/m4/CostProfitPages.tsx`）将 `/api/v2/profits` 与 `/api/v2/profits/drill` 改为 `m4Get` 单对象解析（`ProfitPayload`/`DrillPayload`，缓存偏差取 `drill.cacheDeviations`），移除不存在的 `/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations` GET 调用；`ff0701f` 修正 `BillingPage`/`EntConsolePage` 对 `GET /api/v2/bills/{id}` 包装对象 `{bill,lines,offsets,payments,invoices,adjustments}` 的解析、移除 `/bills/{id}/lines|payments|invoices` 与 `/bill-periods` 的 404 调用，并将关账按同步 200 `{status:"completed",bill}` 处理（仅非 completed 才轮询 `/operations/{id}`）。
- **构建与浏览器复核**：main 合并后复跑 `cd web && npm install && npm run build` **PASS**（tsc + vite，70 modules，JS 666.81KB / gzip 171.88KB）；并以同一 Go 种子（临时库，端口 18080，`WEB_DIST_DIR=web/dist`）在合并后的 main 上重跑 `cd web/tests/browser && node run-m5.mjs` → **SUMMARY passed=55/55（0 FAIL）**，B1–B7 接口与 11 个角色页面 + admin 越权断言全部 PASS；`m5-finance-profit` / `m5-owner-profit` 页面文本无 `Cannot read properties` 报错，利润视图/下钻正常渲染；两张截图已用本次结果替换为修复后画面（其余截图保留原分支录制）。
- **未重新录制/剩余缺口（如实记录）**：三渠道/月结/成本/对账截图未逐张重拍（API 断言与页面渲染在本次 55/55 中复验）；B5 写链仍以真实 `/api/v2` 请求驱动（未逐按钮点击页面写表单）；后端无独立 `GET /api/v2/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations` 列表端点；`GET /api/v2/bills` 仅支持 `period/contractId/status`，不支持 `enterpriseId` 过滤（前端已不再调用不存在的端点）；T16 已让 `/api/v2/profits/drill` 后端支持 `sales/customer/channel/line/machine/topology/stageRole/contract/policy/time` 等维度，但当前 M4-UI 下钻下拉仍只列出 `bucket/resourceBatch/resourceGroup`（UI 尚未暴露 T16 新维度，归 UI 后续小改）；B8 正向 embeddings/batches 无浏览器 UI 面（数据面 Go 验收覆盖）。