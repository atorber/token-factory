# M4/M5 浏览器企业月结/财务关账与三渠道证据

在 `atorber/tf-v2-browser-qa` 合并 main `e0e972a`（M4 最终验收定稿，含 M4-B/C/UI、接线、`0884951` 合同终止即时失效修复）后，扩展 Go 种子夹具在隔离临时库预置 M4 角色与月结数据，以真实 `/api/v2` 走通企业月结/财务关账。不改生产代码、不推远端、不碰仓库 `data/`。

## 1. 环境与版本

| 项 | 值 |
|---|---|
| HEAD | `e0e972a`（fast-forward，前次 `4e422a6` 已入 main） |
| 种子 | `backend/acceptance/browser/seed/main.go`（扩展 M4 角色动作 + 月结夹具，QA 目录） |
| 平台/浏览器 | macOS Darwin 25.6.0 · Apple Silicon · Go 1.24.3 · Node v26 · 系统 Chrome（headless=new，CDP） |
| 前端 | `npm run build`（M4 页面并入产物） |

## 2. 种子与启动

```bash
go build -o /tmp/tf-v2-seed-bin/seed ./backend/acceptance/browser/seed
rm -rf /tmp/tf-v2-m4-seed && mkdir -p /tmp/tf-v2-m4-seed
/tmp/tf-v2-seed-bin/seed -data /tmp/tf-v2-m4-seed/state.json
DATA_FILE=/tmp/tf-v2-m4-seed/state.json OBJECT_DIR=/tmp/tf-v2-m4-seed/objects \
  WEB_DIST_DIR=$PWD/web/dist PORT=18080 APP_ENV=development ENABLE_DEMO=true \
  /tmp/tf-v2-qa-bin/token-factory
```

本次扩展（对照 M4-CONTRACTS §4.2）：finance 补齐 `bill.adjust/pay/invoice`、`reconciliation.read/write`、`cost.import/allocate/read`、`profit.export`、`analytics.read`、`period.close`；tenant_finance 补齐 `bill.invoice/reconciliation.*/profit.*/analytics.read`；ops 补 `cost.*/profit.read/analytics.read`；新增 owner（`profit.read/export/analytics.read`）。月结夹具：M2 保底合同 `c-bill` + `FloorGroup fg-bill`(100000) + 服务项 si-bill-1/2（经真实 `st.Mutate` 提交/恢复）；M4 `BillPeriod bp-2026-01` + 消费行 40000/25000 + 独立保障费 8000；M3 三渠道账户 open/internal/enterprise + 充值/扣费流水 + 已入账 Charge。

## 3. 角色矩阵（浏览器菜单）

| 角色 | M4 菜单可见 | 结果 |
|---|---|---|
| finance | 账单与保底月结 / 底座对账 / 成本分摊 / 利润下钻 全部可见 | ✅ |
| tenant_finance | 企业月结账单视图可见 | ✅ |
| ops | 成本分摊/利润（cost./analytics 授权） | ✅ |
| owner | 利润与多维下钻（analytics.read） | ✅ |

## 4. 逐流程结果（真实 `/api/v2`）

| 流程 | 请求/结果 | 判定 |
|---|---|---|
| 月结关账 | `POST /api/v2/bills/close {billPeriodId:bp-2026-01}` → 200：`netConsumption=65000, floorTopUps=35000, guaranteeFees=8000, totalReceivable=108000`（T14 金标） | ✅ |
| 重复关账幂等 | 再 `bills/close`（不同 Idempotency-Key）→ 200，`totalReceivable` 仍 108000，floor top-up 不重复 | ✅ |
| 三渠道账户 | `GET /api/v2/accounts` → open(可用 1000)/internal(预算 2000)/enterprise(信用 10000) 独立可追踪 | ✅ |
| 账单读取 | finance `GET /api/v2/bills` → **403**（见 D1） | ⚠️ |

## 5. 缺陷（复现/期望/实际/文件/归属）

| # | 严重级 | 归属 | 复现/期望 | 实际 | 文件 |
|---|---|---|---|---|---|
| D1 | **中** | 后端 identity | finance 应可读 M4 账单（M4-CONTRACTS §4.2 列 `bill.read`） | `roleActions["finance"]` 含 `bill.close/adjust/pay/invoice/reverse` 但**缺 `bill.read`**；`GET /api/v2/bills`（require `bill.read`）→ 403。finance「可关账不可读账」；tenant_finance 有 `bill.read` | `backend/internal/identity/roles.go:25` |
| (D2) | 低 | 种子 | 演示态 M4 角色/月结夹具缺省 | 已由本 Go 种子补齐；生产默认种子未改 | — |

> 3 项 M3/M4 前端缺陷（M1/M2 菜单、ROLE_ACTIONS、审计 before/after 与 M2 读端点）均已在上游修复；合同终止即时失效在上游 `0884951`（`terminate expires entitlements/quota immediately`，专为本条 M3 browser D1 出）修复，`backend/internal/m3integ/m3termination_test.go` 覆盖。

## 6. 未覆盖 / 阻塞

- 合同终止 `/v1` 调用拒绝（403 service_item_unavailable）与并发变更失败的**浏览器层**复验未在本时间盒内独立录制（上游已修复 + Go 测试覆盖，见 D2 注）；三渠道「内部收入抵消在账单可见」与成本导入/分摊/成本期间关账/利润下钻仅验证了菜单可达与 read 端点，未逐页点击走全写链（成本/利润页写动作在时间盒外）。

## 7. 证据路径

- 文档：本文件；种子：`backend/acceptance/browser/seed/main.go`；截图：`/tmp/tf-v2-browser-shots/m4-*.png`（4 张：finance-bill / finance-reconcile / owner-profit / tf-ent-bill，不入库）。
- 前次 M0/M1/M2/M3 证据与脚本保留于 `docs/v2/acceptance/browser/`、`web/tests/browser/`。

## 8. M5 集成后记（D1 修复复验）

M5 checkpoint 已修复 D1：`backend/internal/identity/roles.go` 的 `roleActions["finance"]` 与 `backend/acceptance/browser/seed/main.go` 的 `usr-finance` 夹具均补 `bill.read`；以同一浏览器 seed 启动真实 `cmd/server` 后，finance `GET /api/v2/bills` 返回 **200**（`{"items":[],"nextCursor":""}`），月结关账/重关幂等/三渠道账户与角色菜单结论不变。`tenant_finance` 维持 `bill.read` 且不授予 `bill.close`（M4 验收断言），`admin` 无隐式财务权。§6 所列未覆盖项（`/v1` 终止拒绝、并发变更的浏览器复验；成本导入/分摊/期间关账/利润下钻逐页写链）仍作为 M5 剩余缺口如实保留。