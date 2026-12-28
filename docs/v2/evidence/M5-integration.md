# M5 集成验收（联验批次）· 最终定稿

> 状态：**最终定稿**（QA 最终复验 `75b98c1` 已合入 main；T01–T20 20 通过 / 0 部分 / 0 业务缺口失败，T16 D1/D2 关闭且有 M5 独立断言；§1–§8 为 QA `dd21888` 基线定稿，§9 为收口 checkpoint，§10 为最终验收定稿）。
> 基线：M4 最终 main `eeb2fc6` → M5 阶段 1 checkpoint `ad42d3d` → QA 首批 `dd21888`（merge `5f67611`）→ M5 定稿 `9f505ef` → 收口 checkpoint `10918b7` → QA 最终复验 `75b98c1`（merge `c293dce`）→ 本证据定稿提交（最终 main HEAD 见 `git log -1` / 协调人回报）。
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

## 9. M5 收口 checkpoint（产品/架构评审缺口分支合并与验证）

均以 `9f505ef` 为基、逐一 `git merge --no-ff` 合入 main，**无冲突**（T16 与 LAT 对 `gateway/m3*.go` 语义兼容：LAT 保留单次 Read hunk，T16 未改 gateway；`domain` 新增 omitempty 字段与 store scrub/delta 兼容；全量回归验证）。

### 9.1 本次合并列表

| 来源分支 / commit | 内容 | 合并提交 |
|---|---|---|
| `atorber/tf-v2-m5-t16` @ `2eb6719` | T16 收口：domain 受理快照字段、routing/m3integ 快照固化、costing P/D/transport/混合分池守恒、analytics 历史归属/unallocated、`M5-T16-AMENDMENTS.md`、`M5-T16-closure.md` | `e72b9ea` |
| `atorber/tf-v2-m5-lat` @ `2dc5784` | 延迟优化：store 零拷贝 delta/原地 scrub/单次 marshal/去 Stat/组提交、pricing 单次快照复用、gateway 单次 Read；`M5-latency-opt.md` | `87501a4` |
| `atorber/tf-v2-m4-ui` @ `ff0701f`（含 `9923448`） | M4-UI：利润/下钻单对象解析与移除 404 端点调用；Billing/EntConsole `bills/{id}` 包装对象/内嵌子资源/关账同步 200 | `bf0a2a3` |
| `atorber/tf-v2-browser-qa` @ `19cc6a3` | M5 浏览器证据 B1–B8、12 张截图入库 `docs/v2/acceptance/browser/screenshots/M5-*.jpg`、种子扩展、`run-m5.mjs`、`M5-browser.md` | `281e9e7` |
| `atorber/tf-v2-m5-deploy` @ `5f622f5` | 单机首期边界 §7/§8、`M5-deploy-gap-closure.md`、deploy/README、README | `c25bccc` |
| 本次收口证据 | 复核日志/截图更新（2 张 profit 截图）、文档补记 | 本 checkpoint 提交（最终 main HEAD 见 `git log -1`） |

### 9.2 main 复跑验证数字（全部 PASS / 0 fail / 0 skip）

环境同上（macOS Apple Silicon arm64 · Go 1.24.3 · Node v26）。全部测试 `t.TempDir()`/临时库，未碰 `data/`。

| 命令 | 结果 |
|---|---|
| `cd backend && go build ./... && go vet ./...` | PASS（clean，exit 0） |
| `go test -count=1 ./...` | PASS（exit 0，全部包 ok，0 失败） |
| `go test -race -count=1 ./...` | PASS（exit 0，全部包 ok，0 失败；store 33.0s，较合并前 54.3s 下降） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | PASS（44.4s，0 失败） |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | PASS（54.5s，0 失败） |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | PASS（6.4s，0 失败） |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | PASS（5.8s，0 失败） |
| `go test -race -count=1 -tags=m4 ./acceptance/m4/...` | PASS（7.1s，32 顶层函数 + 22 子测试，0 失败 / 0 跳过） |
| `go test -race -count=1 -tags=m5 ./acceptance/m5/...` | PASS（10.7s，17 函数 / 23 叶 / 0 失败 / 0 跳过） |
| 定向 `-race` T16/LAT/M5-A 单测 | PASS：routing `TestT16AcceptanceSnapshotFrozenAcrossSalesReassignAndLineRename`（1.5s）；costing 5 个 T16 测试（2.6s）；analytics `TestT16HistoricalSalesLineMachineTopologyAndUnallocated`（1.6s）；m3integ 7 函数含 T16/D2/V1Embeddings/LegacyBatch（3.6s）；store `TestGroupCommitIdempotentAndReplay` / `CrashRecovery`(3 子) / `FailureReportsNoSuccess` / `DeltaWriteAmplificationBounded` / `TestScrubKeepsLiveCredentialsButNotDisk`（6.2s） |
| `cd web && npm install && npm run build` | PASS：tsc + vite，70 modules，JS 666.81KB（gzip 171.88KB） |
| 浏览器复跑（合并后 main，临时种子 + 18080 + `web/dist`） | `node web/tests/browser/run-m5.mjs` → **55/55 PASS，0 FAIL**；B1–B7 接口与 11 页面 + admin 越权断言通过；利润/下钻页面无 `Cannot read properties` 报错，正常渲染 |
| `TestM5Latency`（合并后 main，非 `-race`，392.2s） | PASS：详见 §9.4 与 `M5-latency-opt.md` §7 |

### 9.3 T16 收口状态

- **D1（P/D/transport 分池 + 混合线 QA/actualConsumed 权重 + 守恒/failureLoss）已完成**：`costing` 按阶段/角色/资源快照分池，P300+D150+T60=510 守恒、failureLoss 120 保留；QA factorA/B/C 180/120 与 engineActual 225/75 通过；跨机型不重复。
- **D2（销售调岗/产线改名历史归属快照）已完成**：Request 受理快照固化（`salesId/customerId/channel/lineId/lineName/machineModel/topology/resourceGroupId/resourceBatchId/policyVersion` 等，`M5-T16-AMENDMENTS.md`）；调岗/改名后历史 Request/分摊/下钻不变；旧数据缺快照归 `unallocated` 不回填；analytics `/profits/drill` 支持 sales/customer/channel/line/machine/topology/stageRole/contract/policy/time 等维度。
- **D3 `ProfitView/ProfitLine` 落库 + `DemandSupply` 仍未实现**（`/api/v2/profits` 查询时计算，`DemandSupply` 冻结占位），明确登记、不宣称已支持；不阻塞 T16 守恒/历史归属断言。
- **T16 矩阵更新待后续 QA 最终验收**：当前收口预期 T16 的 D1/D2 缺口关闭（D3 作为登记残余）；`M5-ACCEPTANCE-REPORT.md` 仍为 QA `dd21888` 基线（T16 部分覆盖），由后续 QA commit 更新后合并定稿。
- 风险/限制：混合线 `actualConsumed` 由分摊请求可选字段提供，尚无引擎遥测采集；`resourceBatchId` 取 M1 `Allocation.DeliveryID`；单期间分摊/关账口径不变；下钻 period 过滤沿用既有语义。

### 9.4 延迟优化复核与 50ms 结论（原口径保留）

- **原 M5-P 数据（`docs/v2/evidence/M5-latency.md`）与 M3 241.6ms 端到端口径保留不改写**；M5-lat 作为独立优化证据（`M5-latency-opt.md`）。
- **合并后 main 复测 `TestM5Latency`**（非 `-race`，`t.TempDir()`；本次实测，分支报告数字保留在 `M5-latency-opt.md` §4/§7）：
  - 上游延迟注入：0/50/200ms p50 = 542ns / 51.05ms / 201.06ms。
  - 非流式单飞 0ms 附加（N=500）：**p50 88.0 / p95 260.8 / p99 324.7ms**，mean-added 101.3ms，吞吐 9.9 req/s（M5-P 基线 217 / 465 / 607ms，4.3 req/s；改善约 -59% p50 / -44% p95 / -47% p99，吞吐 2.3×）。
  - 非流式单飞 200ms 附加（N=150）：p50 76.6 / p95 106.7 / p99 192.9ms（基线 110 / 187.6 / 353.2ms）。
  - 流式单飞 0ms 附加（N=200）：**p50 45.0 / p95 70.9 / p99 135.0ms**，吞吐 21.0 req/s（基线 115 / 207 / 306ms，8.3 req/s）。
  - 并发 8（N=800）：p50 775.3ms / **p95 3.006s** / p99 3.093s，7.5 req/s（基线 p95 4.8s，3.8 req/s）。
  - 并发 32（N=800）：p50 2.433s / **p95 11.138s** / p99 11.810s，8.1 req/s（基线 p95 21.0s，3.6 req/s）。
  - 批量行提交（N=1000）：p50 8.03 / **p95 9.16** / p99 10.87ms，125.1 row/s（基线 p95 32.1ms，56.2 row/s）**达标**。
- **50ms 附加延迟结论（单列）**：**仍未达标**——非流式单飞 p95 260.8ms（≈5.2×预算；p50 88.0ms 仍 >50ms），流式 p95 70.9ms 略高于 50ms（p50 45.0ms 达标），批量行 p95 9.16ms 达标；并发尾部已减半但单写者串行 + 状态增长仍高（3.0s/11.1s）。根因残余：每请求 2 次 durable fsync（本机下界 ≈8–10ms）+ 剩余 O(state) 全量解码/encode（`store.current()` 约 8 次/请求、`publish` 2× encode、raw-delta 扫描）+ 累计状态增长。不得写成已达标。
- 写路径基线：上一轮 QA（`dd21888`）记录 M4 bill-close p95 38.97ms / cost-import p95 44.94ms、M3-W 推理 p95 73.56ms / 批量 p95 21.94ms；本次收口复测（store race 54.3→33.0s、全量测试大幅提速）显示无退化方向，但本轮未单独重跑 `TestM3/M4WritePathBaseline`（如需终稿数值由 QA 或后续补跑；既有结论保留）。

### 9.5 浏览器 / M4-UI / 部署边界复核

- **浏览器（`M5-browser.md` + `run-m5.mjs`）**：B1–B7 已覆盖（三渠道写链/流水/用量/费用、终止后 `/v1` 三端点 403、并发变更旧保障、真实 Charge 喂线月结 T14 金标 65000/35000/8000/108000 + 重关/核销/发票/调整、成本导入/分摊 2000:1000/期间关账/利润接口、内部抵消对账页、12 张截图入库约 860KB + traceId/Idempotency-Key 轨迹）；**B8 部分**（终止拒绝路径已验，正向 embeddings/batches 无浏览器 UI，由 Go 验收覆盖）。合并后 main 重跑 `run-m5.mjs` 55/55 PASS；`M5-finance-profit.jpg`/`M5-owner-profit.jpg` 已替换为修复后截图。
- **M4-UI 修复（`9923448`+`ff0701f`）**：`/profits`、`/profits/drill` 按单对象解析并移除 `/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations` GET 调用；`bills/{id}` 按 `{bill,lines,offsets,payments,invoices,adjustments}` 解析，移除不存在的 `/bills/{id}/lines|payments|invoices` 与 `/bill-periods` 调用，关账按同步 200 `{status:"completed",bill}` 处理；`npm run build` PASS，浏览器 55/55 PASS。
- **仍缺（后端，如实记录）**：无独立 `GET /api/v2/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations` 列表端点；`GET /api/v2/bills` 不支持 `enterpriseId` 过滤（仅 period/contractId/status）；M4-UI 下钻下拉仅列 `bucket/resourceBatch/resourceGroup`，未暴露 T16 新增维度（后端已支持，归 UI 后续小改）；B5 写链经真实 `/api/v2` 请求而非逐按钮点击页面表单。
- **M5-D 单机首期边界（`M5-deploy-gap-closure.md`/`DEPLOYMENT-CONTRACT.md` §7–§8）**：B1–B9（独立 cmd 入口/`/readyz`/告警/密钥引用/运行时 Mock/固定时钟/CORS/跨进程快照/多进程单写 store）为单机首期外或后续演进，代码未实现（不宣称支持）；B10–B16（备份恢复/旧库只读禁 apply/生产拒启/demo 种子/性能夹具/浏览器种子/数据隔离）已覆盖；L1 legacy `/v1/batches` 仅受理侧闭环（不落 Usage/Charge/Ledger），L2 行级计量/取消/重试/权限下载由 `/api/v2/batches` 覆盖，L3 `/v1/embeddings` 统一链路全步骤覆盖；M5-G7 embeddings legacy 回退仍为残余覆盖项。
- **既有其它缺口不变**：D3 不落库；N1 浏览器 B8 部分/B5 表单点击；M5-G1 延迟未达标；M5-G3 部署缺口；M5-G5 轨迹持久化（B7 已入库截图与轨迹，长期证据规范仍可继续完善）；M5-G7。

### 9.6 下一步（已完成，见 §10）

- 协调人转 QA M5 更新验收矩阵/报告（T16 通过/残余 D3、延迟新数字与 50ms 仍不达标结论、浏览器/UI 复验、部署/legacy 边界），合并 QA 最终 commit 后定稿 `docs/v2/M5-ACCEPTANCE-REPORT.md`、本证据与 `docs/v2/README.md`。

## 10. 最终验收定稿（QA 最终复验 `75b98c1` 合并后）

### 10.1 合并与基线

- **QA 最终复验**：`atorber/tf-v2-m5-qa @ 75b98c1b8679da389322117f02dae1a1c6cf7a9e`（基于 main `10918b7`；仅 QA 目录：新增 `backend/acceptance/m5/m5_t16_closure_test.go`、扩展 `m5_latency_evidence_test.go`、定稿 `M5-ACCEPTANCE-REPORT.md`/`M5-RESULTS.md`/`README.md`/`web/tests/m5/README.md`/`QA-PLAN.md`；未改生产代码/未推送）→ 合入 main merge `c293dce`，无冲突。
- **最终 main HEAD**：本证据定稿所在本地提交（`git log -1` / 协调人回报），工作树干净，未推送远端、未删 worktree、未碰仓库 `data/`。QA 报告基线 `10918b7` 保留；QA 合并仅新增文档/测试，生产/前端代码与 `10918b7` 一致。

### 10.2 final main 全量复跑数字（全部 PASS / 0 fail / 0 skip）

| 命令 | 结果 |
|---|---|
| `cd backend && go build ./... && go vet ./... && go vet -tags=m5 ./acceptance/m5/...` | PASS（clean，exit 0） |
| `go test -count=1 ./...` | PASS（exit 0，全部包 ok，0 失败） |
| `go test -race -count=1 ./...` | PASS（exit 0，全部包 ok，0 失败；store 33.5s） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | PASS（44.1s，0 失败；并行负载，QA 单跑 62.7s） |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | PASS（87.3s，0 失败；并行负载，QA 单跑 73.8s） |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | PASS（10.8s，0 失败） |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | PASS（7.9s，0 失败） |
| `go test -race -count=1 -tags=m4 ./acceptance/m4/...` | PASS（7.6s，32 顶层函数 + 22 子测试，0 失败 / 0 跳过） |
| `go test -race -count=1 -tags=m5 ./acceptance/m5/...` | PASS（18.5s）：**22 测试函数 / 30 叶 / 0 失败 / 0 跳过 / 0 pending**（`--- PASS` 顶层 22 + 子测试 PASS 11，0 FAIL/0 SKIP）；含 T16 收口 5 函数 |
| `cd web && npm install && npm run build` | PASS：tsc + vite，70 modules，JS 666.81KB（gzip 171.88KB）——QA worktree 缺 `node_modules` 项已由集成补齐 |
| 浏览器矩阵（final main，临时种子 + 18080 + `web/dist`） | `node web/tests/browser/run-m5.mjs` → **SUMMARY passed=55/55，0 FAIL**；B1–B7 接口与 11 页面 + admin 越权断言全 PASS，利润/下钻页无报错 |

### 10.3 验收结论与缺口（与 QA 报告 `M5-ACCEPTANCE-REPORT.md` 一致）

- **T01–T20：20 通过 / 0 部分 / 0 业务缺口失败**。T16 D1（P/D/transport 分池守恒、混合线 QA/actualConsumed 权重、failureLoss 保留）与 D2（受理快照冻结、调岗/改名历史归属不变、旧数据 `unallocated` 不回填）已由 T16 收口 + M5 独立黑盒断言（`m5_t16_closure_test.go` 5 函数）关闭；**D3 `ProfitView`/`ProfitLine` 不落库、`DemandSupply` 占位仍为明确登记的剩余缺口**。
- **50ms 网关附加延迟仍未达标（单列）**：main `10918b7` 集成复测（非 `-race`）非流式单飞 0ms 附加 p50 88.0 / p95 260.8 / p99 324.7ms（9.9 req/s，p95 ≈5.2×预算）；200ms 附加 76.6/106.7/192.9ms；流式 p50 45.0 / p95 70.9ms（21.0 req/s）；并发 8/32 p95 3.006s / 11.138s；批量行 p50 8.03 / p95 9.16 / p99 10.87ms（125.1 row/s）**达标**。相对 M5-P 基线：非流式 p50 217→88.0（-59%）/ p95 465→260.8（-44%）/ p99 607→324.7（-47%），流式 p95 207→70.9，并发 p95 4.8s/21.0s→3.0s/11.1s，批量 p95 32.1→9.16ms。**M5-P 原数据（`M5-latency.md`）与 M3 241.6ms 端到端口径（p50 138.6/p95 241.6/p99 305.0ms、7.1 req/s，N=300）保留不改写**，由 `TestM5LatencyEvidenceConsistency` 校验。残余根因：每请求 2 次 durable fsync（本机下界 ≈8–10ms）+ 剩余 O(state) 解码/encode/raw-delta 扫描 + 单写者串行与状态增长（后续建议见 `M5-latency-opt.md` §7）。
- **浏览器/UI**：B1–B7 覆盖（三渠道写链、终止 403、并发旧保障、真实 Charge 月结金标、成本/分摊/期间关账、内部抵消对账页），12 张截图入库约 860KB（profit 两张为修复后画面），`run-m5.mjs` 55/55 PASS；**B8 部分**（正向 embeddings/batches 无浏览器 UI，Go 验收覆盖）；B5 写链经真实 `/api/v2` 请求非逐按钮点击表单。
- **部署 / legacy 边界**：B1–B9（独立 cmd 入口、`/readyz`、告警/指标、密钥引用、运行时 Mock、固定时钟/CORS、跨进程快照、多进程单写 store、原样备份凭据受限）为单机首期外/后续演进，代码未实现、不宣称支持；B10–B16 已覆盖；legacy `/v1/batches` 仅受理侧闭环（L1），行级计量/取消/重试/权限下载由 `/api/v2/batches` 覆盖（L2），`/v1/embeddings` 统一链路全步骤覆盖（L3）；M5-G7 legacy 回退未新增独立断言仍为残余覆盖项。
- **剩余缺口清单（不写成已支持）**：D3 不落库；M5-G1 50ms 未达标；M5-G3 部署首期外项；M5-G7；M5-G8 后端独立列表端点缺失（`/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations`）与 `GET /api/v2/bills` 不支持 `enterpriseId` 过滤；M5-G9 T16 下钻维度 UI 下拉未暴露（后端已支持）；M5-G10 T16 残余口径限制（`actualConsumed` 入参无遥测、主资源组单值、`resourceBatchId` 取 `DeliveryID`、单期间、drill 成本未按 period 严格切分）；B5 表单点击/B8 正向无浏览器 UI；写路径终稿数值未在 final main 单独重跑（沿用 QA `ad42d3d` 记录：M4 bill-close p95 38.97ms / cost-import 44.94ms；M3-W 推理 73.56ms / 批量 21.94ms，建议后续补测）。
- **QA 报告一致性**：`docs/v2/M5-ACCEPTANCE-REPORT.md` §1–§9 与 `M5-RESULTS.md` 为 QA 在 `10918b7` 的最终复验结论，与 final main 复跑一致；`M5-ACCEPTANCE-REPORT.md` §10 为集成终稿补记（记录 QA `75b98c1` 合并、final main 复跑数字与 web build 补齐）。