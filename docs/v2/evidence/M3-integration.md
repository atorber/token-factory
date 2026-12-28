# M3 集成验收（交付批次）

2026-12-28，Token 工厂 M3（交付批次）集成 worker。macOS Darwin 25.6.0 · Apple Silicon (arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3。全程合成数据与临时目录，未读写仓库 `data/`、未推送远端、未删除 worktree、未新增第三方 Go 依赖、未改 `docs/v2` 六册正文（01–06）。

## 版本与合并顺序

基线 `2cceaa4`（M3 共享契约冻结）+ `d821942`（`platform.Commit` `base`/`delta` 字段预留，main 最新 HEAD）。所有合并 `git merge --no-ff`，工作树始终干净。

**阶段 1（合并 + 接线，checkpoint 见本节末尾）**：八条 Track 均基于 `2cceaa4`（perf 基于 `d250ac3`），按契约 §7 **P → B → M3-R → M3-F → M3-UI → QA → perf** 合入，均无冲突：

| Track | SHA | 合并提交 | 内容 |
|---|---|---|---|
| P D1 收口 | `4944fb7`（`9da5363` 之后） | `72e1a1b` | planning 同台账窗口 Move 净额 + 按 (line, window) 聚合台账 delta（11 测试） |
| B D2 收口 | `c8c07d9` | `bf3a106` | commerce Release 后 CapacityLocked 事件在真实 ledger/reservation 流上 emit（revision 连续，20 测试） |
| M3-R | `c533496` | `c516ecc` | `internal/routing/**` + `internal/batch/**`（routing.New/batch.New/Register、Router/UpstreamAdapter/BatchExecutor、Mock 上游可注入中断/慢/错/用量缺失） |
| M3-F | `c9bbeee` | `40dfdd4` | `internal/pricing/**` + `internal/accounts/**` + `internal/metering/m3.go`（Pricer 纯函数、Accountant Hold/Debit/Release、metering RecordUsage/PostCharge/ReverseCharge/Settle） |
| M3-UI | `556a610` | `a3d6395` | `web/src/m3/**` 13 页 + nav/App/api 接管 |
| M3-QA | `859f6d1` | `62ae514` | `backend/acceptance/m3/**`（冻结面 37 叶 + 写路径基线 + `m3tracks` 门控业务用例）+ `docs/v2/acceptance/m3/M3-RESULTS.md` |
| M3-perf | `a323b9d` | `ab6c646` | `backend/cmd/perfprobe` + `docs/v2/evidence/M3-perf-precheck.md` |

**阶段 2（M3-W delta 合并 + QA 去 `m3tracks` 定稿）**：待协调人通知 M3-W 提交 SHA 与 QA 最终 commit SHA 后合入（本册定稿后补）。

## 接线与改动文件

- **`backend/internal/identity/roles.go`**：`roleActions` 按 M3-CONTRACTS §4.3 补 M3 新动作（非字段类整对象读/写，未进 `fieldBearingActions`/`legacyReadActions` 语义，M0 字段白名单不变）。`routing.policy`/`routing.replay`/`routing.trace` → dispatcher+ops（trace 另给 developer+tenant_admin）；`batch.write`/`batch.read` → developer+tenant_admin+ops；`account.manage` → finance+tenant_finance；`account.recharge` → finance+tenant_admin；`account.write`/`account.reverse` → finance；`account.read` → finance+tenant_finance；`usage.read` → finance+tenant_finance+ops；`billing.read` → finance+tenant_finance；`package.manage` → commerce+finance。admin 仍无任何业务/财务动作（无隐式财务权）；`export` 沿用既有。与 UI `m3Actions` 对齐，demo 种子 tenant_admin/developer/tenant_finance 自动领到对应 M3 动作（租户内分授）。
- **`backend/cmd/server/main.go`**：装配 `pricingSvc = pricing.New(st, svc, pricing.WithM2Store(st), pricing.WithAuthenticator(mgr))`、`accountsSvc = accounts.New(st, svc, accounts.WithAuthenticator(mgr))`、`m3meterSvc = metering.New(st, pricingSvc, accountsSvc)`（数据面 计量→计价→扣款 统一链路接缝）、`routingSvc = routing.New(st, svc, routing.NewMockUpstream(nil), routing.WithAuthenticator(mgr))`、`batchSvc = batch.New(st, svc, nil, batch.WithAuthenticator(mgr))`；`Register` 插入 `svc.Wrap(srv.RoutesWith(..., routingSvc.Register, batchSvc.Register, pricingSvc.Register, accountsSvc.Register, ...))`。CORS/错误传播/幂等/审计/重放由统一 HTTP 壳与 `CommitM3` 收口。
- **`backend/internal/accounts/handlers.go`**：补 `GET /api/v2/accounts`（列表，`account.read`，`?channel=`），对齐 UI `SettlementPages` 账户列表（§4.1 未显式列出、UI 依赖的最小只读 glue）。
- **`backend/internal/batch/handlers.go`** + **`service.go`**：补 `GET /api/v2/batches/{id}/rows`（`batch.read`，分页 `{items,nextCursor}`），对齐 UI `RoutingPages` 批量任务行列表。

## 统一链路与写路径边界（阶段 1 记录，阶段 2 收口）

- **M3 R/batch 写热路径已经 `platform.M3Commiter`**：`routing.Service`/`batch.Service` 各带 `commiter` 字段，缺省 `FullImageCommiter`（逐条转发 `CommitM3`），已满足「M3 热路径不得直接全量 `CommitM3`」的调用点要求；M3-W delta/组提交实现合入后可经 `WithCommiter` 无痛切换、不改业务 call site。
- **accounts/metering 当前仍直接调 `db.CommitM3`**：`accounts.Service.Hold/Debit/Release` 与 `metering.Service.RecordUsage/PostCharge/ReverseCharge/Settle` 直接 `CommitM3`，尚未经 M3Commiter。此为阶段 2 待收口项（M3-W 落地后提供 delta 适配层，业务 call site 不改）。
- **`/v1` 数据面 M3 统一链路（密钥鉴权→Accountant.Hold→限流→Router.Route→保障回收→UpstreamAdapter.Invoke→Usage/Charge→Debit/Release）在阶段 1 未拼入旧 gateway**：`metering.Service.Settle` 已实现并装配为统一链路接缝，但旧 `/v1` 网关（`gateway.ResolveRoute/proxyOpenAIChat/simulateChat`）保持 M0–M2 语义不变，避免破坏既有回归（含 `TestEndToEndClosedLoopAndUpstreamProxy`）。完整 `/v1` 链路拼接留到 M3-W delta 落地后与 M3Commiter 一并收口（§7.8 要求热路径必经 M3Commiter）；T09–T13/T18/T19/R4/R5 业务验收（`m3tracks` 门控）直接针对模块服务断言，不依赖 `/v1` 网关。
- **`GET /api/v2/quota-grants`**（§4.1，UI 用量抵扣查看）：当前无 `/api/v2` 注册（仅 `/api/v1` ops quota 视图），UI `PricingPages` 已 `.catch(() => setQuota(null))` 优雅降级，不 404 卡死。记录为阶段 2 回报协调人转 F/R 的已知缺口（非阻塞）。

## 最终验证数字（阶段 1，checkpoint 提交前复跑）

| 命令 | 结果 |
|---|---|
| `cd backend && go build ./...` | PASS（无输出；含 `cmd/perfprobe`，无路由冲突 panic/重复模式） |
| `go vet ./...` | clean：0 报告 |
| `go test -count=1 ./...` | PASS：全部 ok、0 失败（含 routing/batch/pricing/accounts/metering 新包） |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | PASS（冻结面 37 叶 + store 契约/守卫/域契约；`m3tracks` 业务用例未执行） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | ok（0 失败，203.8s） |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | ok（0 失败，359.5s） |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | ok（0 失败，15.4s，含 D1/D2 收口回归） |
| `go test -race -count=1 ./...` | PASS：全部 ok、0 失败（store 76.0s、commerce 18.7s、planning 11.5s、api 12.1s） |
| `cd web && npm install && npm run build` | PASS：tsc 0 error + vite，62 模块，619.07KB JS / 161.53KB gzip |

## 架构评审项边界（阶段 1 记录，阶段 2 复验）

- **D1 同台账窗口 Move 净额** + **D2 事件 revision 连续**：Track 修复已随 P/B 合并，由 m2 验收 D1/D2 收口回归复验（阶段 1 见 m2 结果；阶段 2 全量复跑）。
- **浏览器合同开通 E2E / 撤销即时生效 / 并发变更失败旧保障仍在**：M2 已合入 D2 读端点与 ROLE_ACTIONS；M3 页面对 demo 租户（tenant_admin/developer/tenant_finance）可见，但 dispatcher/ops/finance 专用页（策略发布/路由回放/价格发布/授权折扣/账户管理）在 demo 种子无对应主体。M3 专用演示种子不新增（生产绝不启用），记录为浏览器阻塞项，QA 用 API/Go 现成路径覆盖或后续补 demo 主体。

## 已知非阻塞缺陷裁定（Track 偏差 / 阶段 2 收口，不阻塞阶段 1）

| # | 项 | 归属 / 处置 |
|---|---|---|
| G1 | accounts/metering 写热路径未走 M3Commiter（直接 `CommitM3`） | 集成（M3-W 落地后提供 delta 适配层） |
| G2 | `/v1` 数据面 M3 统一链路未拼入旧 gateway | 集成（阶段 2，M3Commiter 一并收口） |
| G3 | `GET /api/v2/quota-grants` 无 /api/v2 注册（UI 已降级） | F/R（回报协调人） |
| G4 | `m3tracks` 门控测试存在构造漂移（`pricing.New(st)` 缺 authz、`batch.New(st, svc, routingSvc)` 将 `*routing.Service` 当 RowRunner，后者无 `RunRow`） | QA（QA 最终去 `m3tracks` commit 修正） |

`m3tracks` 业务用例（T09–T13/T18/T19/R4/R5）阶段 1 门控未执行；阶段 2 去掉门控后复跑 `go test -race -tags=m3 ./acceptance/m3/...`（目标 0 fail/0 skip）。

## 剩余人工项

- 阶段 2：协调人通知 M3-W commit SHA（delta/组提交）与 QA 去 `m3tracks` 最终 commit SHA 后，**最后**合入 M3-W，确认 M3 热路径经 M3Commiter/增量提交，复跑全量测试 + M3 验收 + 写路径复测（非 `-race` p50/p95/p99 对比 M2-E/QA 基线），定稿本册。