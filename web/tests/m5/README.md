# M5 浏览器证据复核（引用 `M5-browser.md`，不重复跑全量浏览器）

最终浏览器证据：`docs/v2/acceptance/browser/M5-browser.md`（`19cc6a3` 合入 `281e9e7`，main 收口复核见 `10918b7`），工具脚本 `web/tests/browser/run-m5.mjs`，截图入库 `docs/v2/acceptance/browser/screenshots/M5-*.jpg`（12 张，约 860KB），种子扩展 `backend/acceptance/browser/seed/main.go`。前序 `74b3bf6`/`M4-M5-browser.md` 保留作历史记录。本目录只做覆盖复核与缺口清单，**不重复跑第二套全量浏览器**；后端全链路断言见 `backend/acceptance/m5/**` 与 `docs/v2/acceptance/m5/M5-RESULTS.md`。

## 1. B1–B8 最终覆盖状态（`M5-browser.md` §3–§6）

| # | 原缺口 | 最终状态 | 证据 |
|---|---|---|---|
| B1 | 三渠道全链路（浏览器层） | ✅ 已覆盖 | 真实 `/v1` open/internal/enterprise 调用 + 账户/用量/费用/账单页渲染（`M5-finance-account/usage/charge`） |
| B2 | 合同终止后 `/v1` 拒绝 | ✅ 已覆盖（API + 权益页） | 终止后 `/v1/chat|embeddings|batches` 403 `service_item_unavailable`；旧权益 expired |
| B3 | 并发变更失败保留旧保障 | ✅ 已覆盖（API + 旧权益 active） | 并发超容 `change` 失败、`currentVersionId` 不变、`/v1` 仍 200 |
| B4 | 企业月结真实网关链路 | ✅ 已覆盖 | 真实 Charge→`bills/close` T14 金标 65000/35000/8000/108000 + 重关/核销/发票/调整；截图 `M5-finance-bill-amounts`/`M5-tf-ent-bill-amounts` |
| B5 | 财务关账写链逐页 | ✅ 页面渲染 + 真实 `/api/v2` 写链（**非逐按钮点击表单**） | 成本导入/分摊 2000:1000/期间关账 `unitCost=""`/利润接口；利润页 D1 已由 `9923448`+`ff0701f` 修复并重跑无报错 |
| B6 | 内部收入抵消可见 | ✅ 已覆盖（对账页 + 利润接口） | `internalEliminated=-10`、enterprise 对账 balanced；截图 `M5-finance-reconcile-amounts` |
| B7 | 截图/轨迹持久化 | ✅ 已覆盖 | 12 张截图入库 `screenshots/M5-*.jpg`；`run-m5.mjs` 可复现；文档记录 Idempotency-Key/请求号/traceId |
| B8 | M5 新代码浏览器面 | ⚠️ 部分 | 终止后 embeddings/batches 拒绝路径已验证；正向 embeddings/batches 无浏览器 UI 面（数据面契约，由 Go 验收覆盖） |

## 2. 复核结果与仍缺项（如实）

- **构建 / 复跑（main `10918b7`）**：`npm install && npm run build` PASS（70 modules，JS 666.81KB / gzip 171.88KB）；`node run-m5.mjs` **55/55 PASS（0 FAIL）**；`M5-finance-profit.jpg` / `M5-owner-profit.jpg` 已替换为修复后画面。
- **仍缺**：
  1. **B8 正向数据面无 UI**：`/v1/embeddings` 统一链路、legacy `/v1/batches` 正向往返由 `backend/acceptance/m5/**` Go 验收覆盖，无浏览器轨迹。
  2. **B5 写链未逐按钮点击**：以真实 `/api/v2` 请求驱动 + 页面渲染验证，未逐页点击表单按钮。
  3. **后端独立列表端点缺失**：`GET /api/v2/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations` 未提供；`GET /api/v2/bills` 仅 `period/contractId/status`，不支持 `enterpriseId` 过滤（前端已移除不存在端点调用）。
  4. **T16 下钻维度 UI 下拉未暴露**：后端 `/api/v2/profits/drill` 已支持 `sales/customer/channel/line/machine/topology/stageRole/contract/policy/time`，当前 UI 下拉仅 `bucket/resourceBatch/resourceGroup`（归 M4-UI 后续小改）。
  5. **截图复录**：12 张已入库；三渠道/月结/成本/对账截图未逐张重拍（API 断言与页面渲染在 55/55 中复验）。

## 3. 结论

B1–B7 已由 `M5-browser.md` + `run-m5.mjs` 55/55 + 12 张入库截图覆盖；**B8 正向无浏览器 UI**、**B5 未逐按钮点击表单**、**后端独立列表端点/`enterpriseId` 过滤缺失**、**下钻 UI 未暴露 T16 维度** 仍为缺口，逐条登记于 `docs/v2/M5-ACCEPTANCE-REPORT.md` §6/§8，不虚报已覆盖。数据面与行级能力由 `backend/acceptance/m5/**` Go 验收覆盖。