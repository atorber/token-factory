# M5 集成验收（联验批次）· 最终定稿

> 状态：**最终定稿**（QA 最终 `dd21888` 已合入 main；M5-D / M5-A / M5-P / 浏览器 QA / QA 验收矩阵全部就位，final main 全量复跑 PASS，T01–T20 19 通过 / 1 部分，缺口如实登记）。
> 基线：M4 最终 main `eeb2fc6` → M5 阶段 1 checkpoint `ad42d3d` → QA 最终 `dd21888`（merge `5f67611`）→ 本证据定稿提交（最终 main HEAD 见 `git log -1` / 协调人回报）。
> 约束：不新增 M6 功能、不引外部数据库/中间件/第三方 Go 依赖、不接审批/语义路由、不改 M0–M4 旧协议回归与 delta/压缩、不推送远端、不删 worktree、不碰仓库 `data/`。

## 1. 合并列表（均 `git merge --no-ff`，无冲突）

| 来源分支 / commit | 内容 | 合并提交 |
|---|---|---|
| `atorber/tf-v2-m5-deploy` @ `cd1f83c` | M5-D：`docs/v2/DEPLOYMENT-CONTRACT.md`、`deploy/` 模板与脚本、`docs/v2/README.md` 索引 | `06489e1` |
| `atorber/tf-v2-m5-legacy` @ `d666c3d` | M5-A：`gateway.go`、`m3_embed.go`、`m3_batch_legacy.go`、`m3integ/m5_legacy_test.go` | `337e65a` |
| `atorber/tf-v2-m5-perf` @ `f6f2074` | M5-P：`acceptance/perf/m5_latency_test.go`、`docs/v2/evidence/M5-latency.md` | `3d38499` |
| `atorber/tf-v2-browser-qa` @ `74b3bf6` | M4/M5 浏览器企业月结/关账与三渠道证据 + 种子扩展（`docs/v2/acceptance/browser/M4-M5-browser.md`、`backend/acceptance/browser/seed/main.go`） | `7b79713` |
| 阶段 1 收口 | 接线 `api/server.go` legacy batches + D1 finance `bill.read` + checkpoint 证据 | `ad42d3d` |
| `atorber/tf-v2-m5-qa` @ `dd21888a49fd975c24d8cfdba4440aaec787a4ea` | QA 最终验收：`backend/acceptance/m5/**`（`//go:build m5`，17 函数/23 叶）、`web/tests/m5/README.md`、`docs/v2/acceptance/m5/**`、`docs/v2/M5-ACCEPTANCE-REPORT.md`、`docs/v2/QA-PLAN.md` | `5f67611` |
| 阶段 2 收口 | final main 全量复跑、证据/README/报告集成补记（pricing D2 事实更正、web build 补齐） | 本证据定稿提交 |

## 2. 接线与集成修复

1. **legacy `/v1/batches` 接线**（`backend/internal/api/server.go`）：
   - `POST /v1/batches` → `s.gw.HandleLegacyBatchCreateV1`
   - `GET /v1/batches/{id}` → `s.gw.HandleLegacyBatchGetV1`
   - 保留旧 `/v1/batches` 响应形态、`domain.BatchJob` 持久化与 M0–M4 路由；M5-A 的嵌入接入（`HandleEmbeddings` → `serveM3Embeddings`）随 `gateway.go` 合入，无需额外接线。
2. **D1（中危，identity）修复**：`backend/internal/identity/roles.go` `roleActions["finance"]` 补 `bill.read`（M4-CONTRACTS §4.2 列 `bill.read`）；browser seed `usr-finance` 同步补 `bill.read`；真实进程冒烟 finance `GET /api/v2/bills` = 200。`tenant_finance` 维持有 `bill.read`、无 `bill.close` 的既有分授，`admin` 无隐式财务权（M4 验收断言保持）。
3. **M5-D 配置契约核对**：`backend/cmd/server/main.go` 实际读取 8 个 env（`APP_ENV/ENABLE_DEMO/JWT_SECRET/BOOTSTRAP_ADMIN_PASSWORD/PORT/DATA_FILE/OBJECT_DIR/WEB_DIST_DIR`），与 `DEPLOYMENT-CONTRACT.md` §2 一致；缺口保持如实记录，未虚构实现。
4. **QA 报告事实更正（pricing D2）**：QA 报告/结果曾列「`pricing.Price` 未接线 `EndAt`/套餐」（继承 `M3-RESULTS` 旧残余）。final main 核对：`backend/internal/pricing/service.go` `resolve()` 已设 `cfg.EndAt = in.EndAt` 并按 SKU/账户/受理时间调用 `PackageCover` 填 `cfg.PackageRemaining`；`backend/internal/gateway/{m3.go,m3_phase.go,m3_embed.go}` 均传 `EndAt`/`AccountID`；`backend/internal/m3integ` `TestD2ResolveCrossMidnightAndPackage`、`TestD2EndToEndCrossMidnightAndPackageViaV1` 复跑 PASS。该残余已由 M3 集成 2c 关闭，**当前非缺口**；已更正 `M5-ACCEPTANCE-REPORT.md` / `M5-RESULTS.md` 对应行并加集成补记。
5. **QA 环境 web build 缺项补齐**：QA worktree 缺 `node_modules` 未执行 `npm run build`；集成在 final main 复跑 `npm install && npm run build` **PASS（70 modules）**，关闭 M5-G6。

## 3. 最终验证命令与数字（final main）

环境：macOS Darwin 25.6.0 · Apple Silicon (arm64) · Go 1.24.3 · Node v26 / npm 11.21.3；全部测试走 `t.TempDir()`/临时副本，未触碰仓库 `data/`。

| 命令 | 结果 |
|---|---|
| `cd backend && go build ./... && go vet ./...` | PASS（clean，exit 0） |
| `go vet -tags=m5 ./acceptance/m5/...` | clean（exit 0） |
| `go test -count=1 ./...` | PASS（全部包 ok，0 失败，exit 0） |
| `go test -race -count=1 ./...` | PASS（全部包 ok，0 失败，exit 0；store 54.3s） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | PASS（123.7s，0 失败） |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | PASS（179.0s，0 失败） |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | PASS（11.7s，0 失败） |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | PASS（10.6s，0 失败） |
| `go test -race -count=1 -tags=m4 ./acceptance/m4/...` | PASS（12.5s）：32 顶层测试函数 + 22 子测试，0 失败 / 0 跳过 |
| `go test -race -count=1 -tags=m5 ./acceptance/m5/...` | PASS（20.0s）：**17 测试函数 / 23 叶 / 0 失败 / 0 跳过 / 0 pending**（17 顶层 PASS + 8 子测试 PASS；RUN=25） |
| `go test -race ./internal/m3integ/... -run 'TestD2\|TestV1Embeddings\|TestLegacyBatch' -v` | PASS（3.3s）：`TestD2ResolveCrossMidnightAndPackage`、`TestD2EndToEndCrossMidnightAndPackageViaV1`、`TestV1EmbeddingsUnifiedChain`、`TestV1EmbeddingsBudgetAndTermination`、`TestLegacyBatchUnifiedAdmissionAndIsolation` |
| `cd web && npm install && npm run build` | PASS：tsc + vite，70 modules，JS 669.05KB（gzip 172.24KB） |
| 真实进程冒烟（阶段 1，browser seed + `cmd/server` 临时库） | `/healthz` 200；finance `GET /api/v2/bills` **200**；`/v1/embeddings` model=`tf-general` **200** 且 `X-Token-Factory-Upstream: m3` / `X-Token-Factory-Endpoint: line-e2e`；`/v1/batches` create/get **200**（`bat-8dc4a6fb053d0549`） |

QA 在基线 `ad42d3d` 的复跑记录（保留不改写）：

| 套件 | 结果 |
|---|---|
| `go test -race -tags=m5 ./acceptance/m5/...` | PASS · 17 函数 / 23 叶 / 0 fail / 0 skip（19.6s 定稿运行） |
| `m0/m1/m2/m3/m4` 全量复跑 | PASS（循环时间见 QA `M5-RESULTS.md` §1） |
| 写路径 `TestM4WritePathBaseline`（非 race） | PASS：bill-close p50 23.96 / **p95 38.97** / p99 66.60ms（1,116 B/提交）；cost-import p50 26.98 / **p95 44.94** / p99 64.87ms（1,331 B/提交）；控制面 P95 ≤500ms 达标 |
| 写路径 `TestM3WritePathBaseline`（非 race） | PASS：推理 p50 42.06 / **p95 73.56** / p99 96.01ms；批量行 p50 14.06 / **p95 21.94** / p99 41.05ms；批量达标、推理仍高于 50ms（既有结论未回退） |
| `TestM5Latency` 选段复跑（非 race） | PASS：上游 0/50/200ms p50 500ns/51.05ms/201.06ms；非流式单飞 0ms 附加 p50 209.7 / p95 440.2 / p99 636.9ms；流式附加 p95 169.9ms；批量行 p95 20.1ms 达标；并发 8/32 引用 M5-P 报告 p95 4.8s/21.0s |

## 4. T01–T20 覆盖结论（QA 全矩阵，final main 复跑全绿）

**结论：19 项通过（T01–T15、T17–T20），1 项部分覆盖（T16，因 D1 P/D 分摊与 D2 销售调岗历史归属快照缺口），0 项业务失败。**

- T01 ✅（M2 回归 + M5 抽验）；T02–T05 ✅（M1）；T06–T08 ✅（M2）；T09–T12 ✅（M3 + M5 `/api/v2/batches` 矩阵）；T13 ✅（M3 金标 0.0248 / 跨午夜；pricing EndAt/套餐已接线经集成复核）；T14 ✅（M4 + M5 月结守恒 + 浏览器金标）；T15 ✅（M4 分摊 200/100/去重/守恒）；**T16 部分覆盖**（零产量/闲置/失败损耗通过；P/D 跨机型分摊 D1 与销售调岗历史归属 D2 未实现）；T17 ✅（M0 + M5 撤权抽验）；T18 ✅（M0 + M3）；T19 ✅（M3/M4 + M5 三渠道全链路 E2E；浏览器仅账户列表只读）；T20 ✅（M0 + M5 恢复/崩溃/旧库只读/apply 拒绝）。
- 逐条证据与断言详见 `docs/v2/M5-ACCEPTANCE-REPORT.md` §3、`docs/v2/acceptance/m5/M5-RESULTS.md`、`backend/acceptance/m5/*.go`（17 函数 / 23 叶，真实断言 0 skip）。

## 5. 延迟结论（50ms 目标单列）与 241.6ms 旧口径保留

- **50ms 网关附加延迟目标：未达标**。M5-P 报告（`docs/v2/evidence/M5-latency.md`，`f6f2074`）：非流式单飞、上游 0ms、N=500 附加 **p50 217ms / p95 465ms / p99 607ms（p95 ≈ 9.3× 50ms）**，吞吐 4.3 req/s；流式（N=200）附加 p50 115ms / p95 207ms / p99 306ms；并发 8/32 附加 p95 **4.8s / 21.0s**；批量行提交 p50 16ms / **p95 32.1ms 达标**。QA 在 `ad42d3d` 复跑同向：非流式单飞附加 p50 209.7 / p95 440.2 / p99 636.9ms（4.5 req/s）、流式 p95 169.9ms、批量行 p95 20.1ms（69.1 row/s）。根因：`/v1` 每请求两阶段提交（accept+settle）各 2×全量 State marshal + 1 次 F_FULLFSYNC，O(累计状态) 增长 + 单写者串行。
- **241.6ms 原端到端口径保留不改写**：`docs/v2/evidence/M3-integration.md` 原记录 p50 138.6ms / p95 241.6ms / p99 305.0ms、7.1 req/s（N=300）；M5 新口径与之分列呈现，不混写。

## 6. 三渠道 / 终止 / 并发 / 浏览器证据

- **三渠道全链路（Go E2E，通过）**：`backend/acceptance/m5/m5_channels_test.go` `TestM5ThreeChannelsEndToEnd`：open 充值+扣费/余额/流水/用量/费用；internal 成本中心预算消费/`internalEliminated=-10` 抵消/预算不足 402；enterprise 真实 Charge→月结净消费/保底补差/核销/对账/重关幂等；三账户独立。真实 Charge→close 守恒与重关幂等由 M5 + M4 `TestV1ChargeFeedsM4CloseConservation` 覆盖。
- **终止拒绝与并发变更（Go E2E，通过）**：`m5_termination_test.go` 真实 commerce 终止后 `/v1/chat|embeddings|batches` 403 `service_item_unavailable` 无幽灵消费；并发超容变更失败保留旧版本/服务项/权益/额度；另有 `TestV1RejectsAfterContractTermination`、`TestChangeConflictPreservesEntitlements`、`TestV1ChargeFeedsM4Close` 等回归。
- **浏览器证据（部分覆盖）**：`docs/v2/acceptance/browser/M4-M5-browser.md`（`74b3bf6`）、`web/tests/m5/README.md`（B1–B8）、种子 `backend/acceptance/browser/seed/main.go`。已覆盖：角色菜单（finance/tenant_finance/ops/owner）、企业月结 T14 金标 65000/35000/8000/108000、重关幂等、三渠道账户只读列表、finance `bill.read` 缺陷定位（`ad42d3d` 修复，M5 后已复验 200）。**未覆盖 B1–B8**：三渠道全链路浏览器层、`/v1` 终止拒绝与并发变更浏览器复验、成本导入/分摊/期间关账/利润下钻逐页写链、内部抵消页面可见、真实 Charge 喂线月结浏览器步骤、截图/traceId/Idempotency-Key/决策版本/财务差异表未持久入库（截图仅 `/tmp/tf-v2-browser-shots/m4-*.png`）、M5 新数据面无浏览器轨迹（由 Go 验收覆盖）。这些后端均有 Go/HTTP 证据，但浏览器层不宣称已覆盖。

## 7. 剩余缺口与归属（如实记录，不宣称已支持）

| # | 项 | 现状 / 归属 | 结论 |
|---|---|---|---|
| D1 | P/D 分离线 / 混合线分摊（仅 bucket 归集 + sourceId 去重 + 唯一桶） | 缺口 · M4-C costing | T16 部分覆盖 |
| D2 | 销售调岗 / 产线改名历史归属快照未实现 | 缺口 · M4-C costing | T16 部分覆盖 |
| D3 | `ProfitView`/`ProfitLine` 不落库、`DemandSupply` 占位（analytics 只读计算） | 缺口/冻结面允许 · M4-C analytics | 守恒/下钻通过，视图不落库 |
| N1 | 浏览器财务关账/三渠道/终止/并发/写链证据 | 部分关闭 · 浏览器 QA `74b3bf6` 覆盖月结金标/重关/账户/菜单；其余 B1–B8 仍缺口 | 部分覆盖，不虚报 |
| M5-G1 | 网关附加延迟 P95 未达 50ms（465ms ≈9.3×），并发 8/32 p95 4.8s/21s | 未达标 · 需常量复杂度 delta / 异步 outbox / 分区等后续优化 | 单列，未达标 |
| M5-G2 | legacy `/v1/batches` 无行级计量/取消/重试/下载 | 设计边界（仅受理侧）；`/api/v2/batches` 覆盖行级 | 覆盖矩阵已列 |
| M5-G3 | 部署缺口：无独立 `cmd/gateway\|worker\|analytics`；单写者目录锁限制多进程；无 `/readyz`/存活探针（`/healthz` 仅 ok）；无告警通道/指标端点；无密钥引用/外部凭据 broker；`migrate backup` 原样复制且凭据受限保护未实现；Mock Marketplace/Runtime/Upstream 故障注入仅代码测试层（`state.MockUpstreams` 未接线）；无固定时钟/CORS 收紧 env；跨进程快照发布/在途固定版本/撤销 Key 即时失效未实现；无费用导入 CLI/端点模板 | 缺口 · M5-D 文档如实标注，代码未实现 | 契约一致，不写成支持 |
| M5-G4 | pricing `EndAt`/套餐接线 | **已在 final main 接线并复核通过**（service.go resolve + gateway 传参 + TestD2* PASS） | 关闭（非缺口） |
| M5-G5 | 浏览器截图仅 `/tmp` 未入库、缺 traceId/Idempotency-Key/决策版本记录 | 证据缺口 · 浏览器 QA | 保留缺口 |
| M5-G6 | QA worktree 缺 `node_modules` 未跑 web build | 集成在 final main 复跑 `npm install && npm run build` PASS（70 modules） | 关闭 |
| M5-G7 | `/v1/embeddings` 未命中 M3 商品回退 legacy 路径未新增独立 M5 断言 | 残余覆盖缺口（代码保留回退，M0–M2 legacy 回归覆盖） | 保留缺口 |

## 8. 文件与证据索引

- 接线/修复：`backend/internal/api/server.go`、`backend/internal/identity/roles.go`、`backend/acceptance/browser/seed/main.go`、`docs/v2/acceptance/browser/M4-M5-browser.md`（D1 修复后记）。
- QA 验收资产：`backend/acceptance/m5/**`、`docs/v2/acceptance/m5/{README.md,M5-RESULTS.md}`、`web/tests/m5/README.md`、`docs/v2/M5-ACCEPTANCE-REPORT.md`（§11 集成终稿补记）、`docs/v2/QA-PLAN.md` §6.5。
- M5 文档/测量：`docs/v2/DEPLOYMENT-CONTRACT.md`、`deploy/**`、`docs/v2/evidence/M5-latency.md`、`backend/acceptance/perf/m5_latency_test.go`。
- 浏览器证据：`docs/v2/acceptance/browser/M4-M5-browser.md`、`web/tests/m5/README.md`。
- 前序回归/口径：`docs/v2/acceptance/{m0,m1,m2,m3,m4}/M*-RESULTS.md`、`docs/v2/evidence/{M3-integration.md,M4-integration.md,M3-W-write-path.md}`。
- README 链接：`docs/v2/README.md` 已更新 V2 当前状态与 M5 验收/证据链接。