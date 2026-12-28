# M5 浏览器证据复核（引用 M4-M5-browser.md，不重复跑全量浏览器）

浏览器 QA 证据提交：`74b3bf6`（已合入 main `7b79713`），文档 [`docs/v2/acceptance/browser/M4-M5-browser.md`](../../../docs/v2/acceptance/browser/M4-M5-browser.md)，种子扩展 `backend/acceptance/browser/seed/main.go`。本目录只做覆盖复核与缺口清单，**不重复跑两套全量浏览器**；后端全链路断言见 `backend/acceptance/m5/**` 与 `docs/v2/acceptance/m5/M5-RESULTS.md`。

## 1. 浏览器证据已覆盖

| 项 | 证据 | 判定 |
|---|---|---|
| 角色菜单矩阵（finance / tenant_finance / ops / owner） | M4-M5-browser.md §3：4 角色菜单可见性 | ✅ 覆盖 |
| 企业月结关账（T14 金标） | §4：`POST /api/v2/bills/close {billPeriodId:bp-2026-01}` → 200，`netConsumption=65000 / floorTopUps=35000 / guaranteeFees=8000 / totalReceivable=108000` | ✅ 覆盖（后端 API 级，非纯 UI 点击） |
| 重关幂等 | §4：不同 Idempotency-Key 再关账 → totalReceivable 仍 108000，补差行不重复 | ✅ 覆盖 |
| 三渠道账户存在与独立 | §4：`GET /api/v2/accounts` 返回 open(可用1000)/internal(预算2000)/enterprise(信用10000) | ⚠️ 部分覆盖（仅列表只读） |
| 缺陷 D1（finance 缺 `bill.read`） | §5：finance `GET /api/v2/bills` → 403；源码 `backend/internal/identity/roles.go` finance 动作集缺 `bill.read`（已复核对源码确认） | ⚠️ 已定位；M5 集成正在补齐 `bill.read`，需在 checkpoint 后复核 |

## 2. 未覆盖 / 缺口清单（逐条）

| # | 未覆盖项 | 说明 | 建议归属 |
|---|---|---|---|
| B1 | 三渠道全链路（浏览器层） | 仅 `GET /api/v2/accounts` 列表；未在浏览器走「开放平台充值→`/v1` 调用扣费→余额/流水/用量/费用可追踪」「内部成本中心消费与预算扣减」「企业月结账单来自真实网关 Charge」；三渠道 ledger/usage/cost 页面未逐页点击 | 后端已由 `m5_channels_test.go` 覆盖；浏览器层补录或接受引用 |
| B2 | 合同终止后 `/v1` 拒绝（浏览器层） | M4-M5-browser.md §6 明示未录制；无浏览器发 `/v1` 调用并观察 403 `service_item_unavailable` 的轨迹 | 后端已由 `m5_termination_test.go` + M4 `TestV1RejectsAfterContractTermination` 覆盖；浏览器层可接受引用 |
| B3 | 并发变更失败保留旧保障（浏览器层） | §6 明示未录制；无并发 change 冲突后旧权益/额度/服务项保留的浏览器轨迹 | 后端已由 `m5_termination_test.go`（并发超容 change 冲突 + 旧权益保留）与 M2 回归覆盖 |
| B4 | 企业月结真实网关链路（浏览器层） | 月结夹具为预置 M4 消费行 40000/25000 + 保障费 8000，不是浏览器或真实 `/v1` Charge 喂线；真实 Charge→close 守恒由后端 `m5_channels_test.go` / M4 `TestV1ChargeFeedsM4CloseConservation` 覆盖 | 后端已覆盖；浏览器用例可补真实调用步骤 |
| B5 | 财务关账写链逐页点击 | 成本导入→分摊→成本期间关账→末期调整仅验证菜单可达 + read 端点，未逐页点击写链（§6 自述） | 浏览器 QA 后续补录 |
| B6 | 内部收入抵消在账单/利润页可见 | 三渠道内部抵消仅验证菜单与 read，未逐页核对 analytics 抵消数字 | 后端已由 `m5_channels_test.go`/`m4_tracks_test.go` 覆盖 |
| B7 | 截图/轨迹可持久复现 | 文档引用截图在 `/tmp/tf-v2-browser-shots/m4-*.png`（不入库），文档未记录 traceId/Idempotency-Key/决策版本/财务差异表；长期证据不可追溯 | 证据规范补齐（截图随证据归档或给出可复现命令+校验和） |
| B8 | M5 新代码的浏览器面 | 浏览器 QA 基于 `e0e972a`（M4 最终 main，不含 M5-A/P/D）；`/v1/embeddings` 统一链路、legacy `/v1/batches` 受理覆盖无 UI/浏览器轨迹 | 数据面契约，由 `backend/acceptance/m5/**` Go 验收覆盖；若需浏览器面另立 |

## 3. 结论

浏览器 QA 证据覆盖企业月结关账金标、重关幂等、角色菜单与三渠道账户只读；**未覆盖**三渠道全链路、终止拒绝、并发变更旧保障、真实 Charge 喂线月结、财务关账写链逐页点击与内部抵消页面，且截图仅存 `/tmp` 不可追溯。上述缺口已逐条由后端 M5 验收（`backend/acceptance/m5/**`）或 M0–M4 回归覆盖；是否要求浏览器层补录由协调人决定，本目录不虚报已覆盖。