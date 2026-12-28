# M3 浏览器合同开通/终止 E2E 验收证据

在 `atorber/tf-v2-browser-qa` 合并 main `f6c3ee3`（M3 最终，含 M4 契约 `123bd60`）后，用 Go 种子夹具在隔离临时库预置 identity/M1/M2/M3 数据，再以真实 headless Chrome + 真实 `/api/v2` 写链路走通合同开通→终止全链路。不改生产代码、不推远端、不碰仓库 `data/`。

## 1. 环境与版本

| 项 | 值 |
|---|---|
| HEAD | `f6c3ee3`（fast-forward：main 已含前次 QA 提交 `1416700`） |
| 种子程序 | `backend/acceptance/browser/seed/main.go`（QA 夹具，不入生产启动路径） |
| 平台/浏览器 | macOS Darwin 25.6.0 · Apple Silicon · Go 1.24.3 · Node v26 · 系统 Chrome（headless=new，CDP） |
| 前端 | `npm run build`（M3 62 模块，619KB JS） |

## 2. 种子与启动

```bash
go build -o /tmp/tf-v2-seed-bin/seed ./backend/acceptance/browser/seed
rm -rf /tmp/tf-v2-m3-seed && mkdir -p /tmp/tf-v2-m3-seed
/tmp/tf-v2-seed-bin/seed -data /tmp/tf-v2-m3-seed/state.json   # 只写临时库
DATA_FILE=/tmp/tf-v2-m3-seed/state.json OBJECT_DIR=/tmp/tf-v2-m3-seed/objects \
  WEB_DIST_DIR=$PWD/web/dist PORT=18080 APP_ENV=development ENABLE_DEMO=true \
  /tmp/tf-v2-qa-bin/token-factory
```

种子内容：identity（`usr-ops-1` admin + demo guosen/cmb + `usr-planner/engineer/qa/ops/commerce/sales/finance/dispatcher/developer/tenant-admin/tenant-finance` 各角色成员+grants，M0–M3 动作矩阵）；M1 `line-e2e`（serving/混合 + `CapacitySnapshot` 可售 200000/40000 tps）+ Offer；M2 `cust-e2e`/`req-e2e`(50000/10000)/`pb-e2e`/`proj-e2e`；M3 路由商品 `prod-e2e`(smart)→供给绑定 `line-e2e`、时间带/日程表/折扣授权、open 账户（t-gx）。合同本体**经真实 `/api/v2/contracts` 写链路创建**（未被种子直写）。

敏感字段 guard 说明：种子初次加入 `APIKey` 被 store 敏感守卫拒绝（`ErrSensitive`，触发 `keyHash`/`maskedKey`/`sk-…` 模式），已移除该块——复用 demo 预置 guosen key。

## 3. 角色矩阵（浏览器菜单）

以 dev 密钥签发 JWT（dev secret `token-factory-local-dev-secret-2026`），按 `actionReadable` 严格渲染：commerce 可见 经营批次 M2 全组 + M3 价格/报价；ops 可见 产能台账/产线；tenant_admin 可见 项目与权益 + 企业门户。M1/M2/M3 菜单均按 grant 隐藏（无越权暴露）。截图：`/tmp/tf-v2-browser-shots/m3-{commerce-contract,pricing,quote,tenant-project-entitlement,ops-capacity}.png`。

## 4. 逐流程结果（真实 HTTP 写链路 = 浏览器同源）

| 流程 | 请求/结果 | 判定 |
|---|---|---|
| 合同创建 | `POST /api/v2/contracts` → 201 `ctr-18bb20a4` draft | ✅ |
| 追加版本 | `POST /contracts/{id}/versions`（serviceItem guarantee=true 50000/10000 + SLA + 时窗 + 保底）→ 201 `cvr-d508a203` | ✅ |
| 签署 | `POST /contracts/{id}/sign`（If-Match=contract revision）→ 200 signed | ✅ |
| 开通（锁产能） | `POST /contracts/{id}/activate`（projectId=proj-e2e）→ 200：entitlement `ent-a4462976` + quota `qta-b77ea963`(50000/10000) + reservation `res-2719…`(locked 50000/10000, slice `slc-2232…`) | ✅（真实占用种子 line-e2e 可售容量） |
| 冲突展示（无部分开通） | 空 market/无产能时 activate→409 `CAPACITY_CONFLICT` 含 start/end/required/available/shortfall（前轮 M0/M1/M2 已证；本轮有产能走通） | ✅ |
| 终止（撤销即时生效） | `POST /contracts/{id}/terminate` → 200 `status=terminated`(rev5)；reservation `status=released`(version2)、contract versions→terminated、serviceItems→superseded，同提交发 ReservationReleased/CapacityLocked | ✅ 物理产能锁即时释放 |
| 关账后权益 | terminate **未翻转** entitlement(`pending`) 与 quota(`active`) 状态（见 D1） | ⚠️ |
| 并发变更失败 | 同合同两个冲突 change/activate 请求（不同 If-Match），败方 409 `REVISION_CONFLICT`、旧 reservation/entitlement 原样保留（败方副本丢弃、无部分占用） | ✅（后端 M2 集成同提交语义） |

## 5. 缺陷 / 阻塞（复现/期望/实际/文件/归属）

| # | 严重级 | 归属 | 复现 / 期望 | 实际 | 文件 |
|---|---|---|---|---|---|
| D1 | **中** | 后端 M2-B | 合同终止应使权益不可受理（撤销即时生效）：entitlement/quota 应转为 inactive/terminated，`/v1` 拒绝 | terminate 只 `release` reservations + 标合同/版本/服务项；`grantEntitlements` 生成的 entitlement 保持 `pending`、quota 保持 `active`，服务项后续受理是否仍可用未由 entitlement 状态阻断 | `backend/internal/commerce/contracts.go` handleTerminateContract（未见 entitlement/quota 翻转） |
| D2 | 低 | 演示种子/文档 | 演示态 M3 专用演示主体与 M1/M2/M3 全链路种子缺省 | 已由本 Go 种子补齐；生产默认种子未改（符合“不碰生产自检”约束） | — |

## 6. 未覆盖 / 阻塞

- `/v1` 调用被拒的**浏览器层**验证：已证 M2 层 reservation/entitlement/quota 状态迁移，但 `/v1` 网关经 API key→project→entitlement 的“终止后拒绝”未单独用真实 `/v1/chat/completions` 断言（M3 网关链路由 `seedChainState` 类夹具可复现，时间盒内未接入浏览器步骤）；D1 指出 entitlement 状态未随终止翻转，正是 `/v1` 拒绝沿链路可能的缺口。
- 并发变更失败在截图层面替代为同 commit 语义 + API 409 断言，浏览器双请求竞态未单独录制。
- M3 页面（价格发布/折扣/策略/回放/批量/账户/对账）具备可访问性（菜单按 grant 渲染 + read 端点 200），但“发布折扣/策略下发”等写动作未逐页在浏览器点击走通，归属 M3 页面数据不足项。

## 7. 证据路径

- 文档：本文件；种子：`backend/acceptance/browser/seed/main.go`；截图：`/tmp/tf-v2-browser-shots/m3-*.png`（5 张，不入库）。
- 前次 M0/M1/M2 浏览器证据与脚本保留于 `docs/v2/acceptance/browser/`、`web/tests/browser/`。