# M5 集成验收（联验批次）· 集成记录

> 状态：**阶段 1 checkpoint**（M5-D / M5-A / M5-P / 浏览器 QA 已合并 + 接线/D1 修复已验证；QA 最终 `atorber/tf-v2-m5-qa` 与 T01–T20 全矩阵待阶段 2 定稿）。
> 基线：M4 最终 main `eeb2fc6`。本阶段不新增 M6 功能、不引外部数据库/中间件/第三方 Go 依赖、不接审批/语义路由、不改 M0–M4 旧协议回归与 delta/压缩、不推送远端、不删 worktree、不碰仓库 `data/`。

## 1. 合并列表（均 `git merge --no-ff`，无冲突）

| 来源分支 / commit | 内容 | 合并提交 |
|---|---|---|
| `atorber/tf-v2-m5-deploy` @ `cd1f83c` | M5-D：`docs/v2/DEPLOYMENT-CONTRACT.md`、`deploy/` 模板与脚本、`docs/v2/README.md` 索引 | `06489e1` |
| `atorber/tf-v2-m5-legacy` @ `d666c3d` | M5-A：`gateway.go`、`m3_embed.go`、`m3_batch_legacy.go`、`m3integ/m5_legacy_test.go` | `337e65a` |
| `atorber/tf-v2-m5-perf` @ `f6f2074` | M5-P：`acceptance/perf/m5_latency_test.go`、`docs/v2/evidence/M5-latency.md` | `3d38499` |
| `atorber/tf-v2-browser-qa` @ `74b3bf6` | M4/M5 浏览器企业月结/关账与三渠道证据 + 种子扩展（`docs/v2/acceptance/browser/M4-M5-browser.md`、`backend/acceptance/browser/seed/main.go`） | `7b79713` |

阶段 1 接线/D1 修复提交见本证据提交；checkpoint main HEAD 以协调人回报的 `git rev-parse HEAD` 为准。

## 2. 接线与集成修复

1. **legacy `/v1/batches` 接线**（`backend/internal/api/server.go`）：
   - `POST /v1/batches` → `s.gw.HandleLegacyBatchCreateV1`
   - `GET /v1/batches/{id}` → `s.gw.HandleLegacyBatchGetV1`
   - 保留旧 `/v1/batches` 响应形态、`domain.BatchJob` 持久化与 M0–M4 路由；M5-A 的嵌入接入（`HandleEmbeddings` → `serveM3Embeddings`）随 `gateway.go` 合入，无需额外接线。
2. **D1（中危，identity）修复**：`backend/internal/identity/roles.go` 的 `roleActions["finance"]` 补 `bill.read`（M4-CONTRACTS §4.2 列 `bill.read`；此前 finance 可 `bill.close` 但 `GET /api/v2/bills` 403）。`tenant_finance` 维持有 `bill.read`、无 `bill.close` 的既有分授（M4 验收 `TestM4CrossCuttingAuthzIsolationAndReplay` 断言，`admin` 无隐式财务权不变）。`backend/acceptance/browser/seed/main.go` 的 `usr-finance` 夹具同步补 `bill.read`。
3. **M5-D 配置契约核对**：`backend/cmd/server/main.go` 生产代码实际读取 8 个 env（`APP_ENV/ENABLE_DEMO/JWT_SECRET/BOOTSTRAP_ADMIN_PASSWORD/PORT/DATA_FILE/OBJECT_DIR/WEB_DIST_DIR`），与 `DEPLOYMENT-CONTRACT.md` §2 一致；文档标注的独立入口/Mock 运行时注入/固定时钟/CORS/外部凭据/`/readyz`/告警通道等缺口保持如实记录，未虚构实现。

## 3. 验证命令与数字（checkpoint）

环境：macOS Darwin 25.6.0 · Apple Silicon (arm64) · Go 1.24.3 · Node v26 / npm 11.21.3；全部测试走 `t.TempDir()`，未触碰仓库 `data/`。

| 命令 | 结果 |
|---|---|
| `cd backend && go build ./... && go vet ./...` | PASS（clean，0 报告） |
| `go test -count=1 ./...` | PASS（全部包 ok，0 失败） |
| `go test -race -count=1 ./...` | PASS（全部包 ok，0 失败；store 57.4s） |
| `go test -race -tags=m0 ./acceptance/m0/...` | PASS（126.8s，0 失败） |
| `go test -race -tags=m1 ./acceptance/m1/...` | PASS（178.4s，0 失败） |
| `go test -race -tags=m2 ./acceptance/m2/...` | PASS（11.3s，0 失败） |
| `go test -race -tags=m3 ./acceptance/m3/...` | PASS（10.5s，0 失败） |
| `go test -race -tags=m4 ./acceptance/m4/...` | PASS（12.4s）：32 测试函数 0 失败 0 跳过（含子测试 54 leaf，`-- PASS` 32 / `--- FAIL` 0 / `--- SKIP` 0） |
| `go test -race ./internal/m3integ/... -run 'TestV1Embeddings\|TestLegacyBatch' -v` | PASS：`TestV1EmbeddingsUnifiedChain`、`TestV1EmbeddingsBudgetAndTermination`、`TestLegacyBatchUnifiedAdmissionAndIsolation`（2.9s） |
| `cd web && npm run build` | PASS：tsc + vite，70 modules，JS 669.05KB（gzip 172.24KB） |
| 真实进程冒烟（浏览器 seed + `cmd/server`，端口 18085，临时库） | `/healthz` 200；finance `GET /api/v2/bills` **200**（`{"items":[],"nextCursor":""}`）；`/v1/embeddings` model=`tf-general` **200** 且 `X-Token-Factory-Upstream: m3` / `X-Token-Factory-Endpoint: line-e2e`（统一链路）；`POST /v1/batches` **200** `bat-8dc4a6fb053d0549`、`GET /v1/batches/{id}` **200**（同租户查询） |

说明：M4 验收在 D1 改动前后均复跑通过；M0–M3 验收在 D1 改动后复跑通过；`go test ./...` 与 `-race ./...` 在 D1 改动后复跑通过。

## 4. 既有缺陷 / 缺口 / 风险（如实记录）

- **D1/D2/D3/N1（M4 归属）**：D1 P/D 分离线/混合线分摊仅 bucket/sourceId；D2 销售调岗/产线改名历史归属快照未实现；D3 `ProfitView/ProfitLine` 不落库、`DemandSupply` 占位；N1 浏览器企业月结/关账证据已由 `74b3bf6` 补齐月结关账/重关幂等/三渠道账户/角色菜单，但**浏览器未逐页走通**成本导入/分摊/期间关账/利润下钻全写链，`/v1` 终止拒绝与并发变更仅 Go/HTTP 证据（`TestV1RejectsAfterContractTermination`、`TestChangeConflictPreservesEntitlements`、`TestV1ChargeFeedsM4Close` 等）——浏览器层复验缺口在 M5 缺口清单保留。
- **M5-P 延迟结论（单列，未达标）**：网关附加延迟 P95 ≤50ms 目标未达标。非流式单飞、上游 0ms、N=500：附加 p50 217ms / p95 465ms / p99 607ms（p95 ≈ 9.3×50ms），吞吐 4.3 req/s；流式 p95 207ms；并发 8/32 p95 4.8s/21.0s；批量行提交 p95 32.1ms 达标。**M3 旧端到端 241.6ms（N=300，p50 138.6/p95 241.6/p99 305.0ms）口径保留未改写**，与新口径分列。
- **legacy /v1/batches 覆盖边界**：仅受理侧 Key/ServiceItem/账户准入/幂等/同租户隔离/敏感字段守卫；行级 Usage/Charge/取消/重试/下载不覆盖（由 M3 `/api/v2/batches` 负责）。
- **部署缺口（M5-D 如实）**：无独立 `cmd/gateway|worker|analytics` 入口；单宿主数据目录独占锁，多进程需替换存储；Mock 适配器故障注入仅代码/测试层，`state.MockUpstreams` 未接线；固定时钟/CORS 收紧/外部凭据引用/`/readyz`/告警通道未实现；真实上游经 `PUT /api/v1/endpoints/{id}/upstream`；`/healthz` 仅 ok；`/v1` 与 SSE 同进程。
- **M5-A 嵌入准入/预算/终止**由 `TestV1Embeddings*` 覆盖；真实路径冒烟见 §3。

## 5. 阶段 2 待办

- 合并 QA 最终 `atorber/tf-v2-m5-qa`（待协调人转 SHA），复跑全套（含 M5 验收/T01–T20 全矩阵），核对三渠道/浏览器证据、单列 50ms 延迟结论与 241.6ms 旧口径，定稿本证据与验收报告、更新 README 状态/链接。浏览器 QA 分支已提前合并（`74b3bf6`）。