# M3 集成验收（交付批次）

2026-12-28，Token 工厂 M3（交付批次）集成 worker。macOS Darwin 25.6.0 · Apple Silicon (arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3。全程合成数据与临时目录，未读写仓库 `data/`、未推送远端、未删除 worktree、未新增第三方 Go 依赖、未改 `docs/v2` 六册正文（01–06）。

## 版本与合并顺序

基线 `2cceaa4`（M3 共享契约冻结）+ `d821942`（`platform.Commit` `base`/`delta` 字段预留）。所有合并 `git merge --no-ff`，无冲突，工作树始终干净。

**阶段 1（合并 + 接线，checkpoint `d9084ed`）**：七条 Track 均基于 `2cceaa4`（perf 基于 `d250ac3`），按契约 §7 **P → B → M3-R → M3-F → M3-UI → QA → perf** 合入：

| Track | SHA | 合并提交 | 内容 |
|---|---|---|---|
| P D1 收口 | `4944fb7`（`9da5363` 之后） | `72e1a1b` | planning 同台账窗口 Move 净额 + 按 (line, window) 聚合台账 delta（11 测试） |
| B D2 收口 | `c8c07d9` | `bf3a106` | commerce Release 后 CapacityLocked 事件在真实 ledger/reservation 流上 emit（revision 连续，20 测试） |
| M3-R | `c533496` | `c516ecc` | `internal/routing/**` + `internal/batch/**`（Router/UpstreamAdapter/BatchExecutor/Register、Mock 上游可注入中断/慢/错/用量缺失） |
| M3-F | `c9bbeee` | `40dfdd4` | `internal/pricing/**` + `internal/accounts/**` + `internal/metering/m3.go`（Pricer 纯函数、Accountant Hold/Debit/Release、metering RecordUsage/PostCharge/ReverseCharge/Settle） |
| M3-UI | `556a610` | `a3d6395` | `web/src/m3/**` 13 页 + nav/App/api 接管 |
| M3-QA | `859f6d1` | `62ae514` | `backend/acceptance/m3/**`（冻结面 37 叶 + 写路径基线 + `m3tracks` 门控业务用例）+ `docs/v2/acceptance/m3/M3-RESULTS.md` |
| M3-perf | `a323b9d` | `ab6c646` | `backend/cmd/perfprobe` + `docs/v2/evidence/M3-perf-precheck.md` |

**阶段 1.5（补齐缺口，checkpoint `b4ccad5`）**：`/v1` M3 统一链路 + M3Commiter 适配层 + `GET /api/v2/quota-grants` + 批量 RowRunner 真实链路（见下节）。

**阶段 2（M3-W 最后合入，合并提交 `b49dc53`）**：`atorber/tf-v2-m3-write @ bea1311`（基于 `d821942`，含 `dc6e03c` 回执哈希索引 + `bea1311` delta journal/deferred head）**最后**合入，无冲突；保留 M2-E 压缩/截断与旧库只读边界。QA 去 `m3tracks` 最终 commit 待合入（见剩余项）。

## 接线与改动文件

- **`backend/internal/identity/roles.go`**（阶段 1）：`roleActions` 按 M3-CONTRACTS §4.3 补 M3 新动作（非字段类整对象读/写，未进 `fieldBearingActions`/`legacyReadActions`，M0 字段白名单不变）。`routing.policy`/`routing.replay`/`routing.trace` → dispatcher+ops（trace 另给 developer+tenant_admin）；`batch.write`/`batch.read` → developer+tenant_admin+ops；`account.manage` → finance+tenant_finance；`account.recharge` → finance+tenant_admin；`account.write`/`account.reverse` → finance；`account.read` → finance+tenant_finance；`usage.read` → finance+tenant_finance+ops；`billing.read` → finance+tenant_finance；`package.manage` → commerce+finance。admin 无隐式财务权；`export` 沿用既有；与 UI `m3Actions` 对齐，demo 种子 tenant_admin/developer/tenant_finance 自动领到对应 M3 动作。
- **`backend/internal/m3integ/m3integ.go`**（阶段 1.5，集成自有）：
  - `Commiter`：`platform.M3Commiter` 适配层，逐条 `M3Command` 转发 `M3Store.CommitM3`；M3-W delta 落地后 store.CommitM3 本身即 delta 路径，后续可仅替换本适配层实现（组提交）而不改业务 call site。
  - `Store`：`platform.M3Store` 包装，`ReadM3` 直通，`CommitM3` 走 `Commiter` —— 使 accounts/pricing/metering 等直接调 `db.CommitM3` 的写也统一经 `M3Commiter`（不再绕过）。
  - `Wiring`/`New`/`Register`：以 wrapper+commiter 装配 routing/batch/pricing/accounts/metering，注入 `SubjectFromRequest` 鉴权主体；注册 routing/batch(带 submit→Run 驱动)/pricing/accounts 与 quota-grants。
  - `RegisterBatchWithRun`：`POST /api/v2/batches` 返回 202 后驱动 `batch.Service.Run`（同步执行器，行检查点/重试/取消/结果按权限下载由 batch 包实现）。
  - `RegisterQuotaGrants`：`GET /api/v2/quota-grants?tenantId=`，`entitlement.read` 鉴权，复用 M2 `Quota`（经项目关联租户过滤），`{items,nextCursor}`。
- **`backend/internal/m3integ/chainrunner.go`**（阶段 1.5）：`ChainRowRunner` 批量行真实链路（Router.Route → UpstreamAdapter.Invoke → pricing.Price → metering.PostCharge → routing.RecordAttempt → accounts.Debit）；无 M3 商品时回退 `batch.MockRowRunner`。
- **`backend/internal/gateway/m3.go`**（阶段 1.5）：`M3Chain` 与 `serveM3Chat`：模型命中 active M3 `RoutingProduct` 时走 M3 统一链路（密钥鉴权→Accountant.Hold→限流→Router.Route→上游 Invoke→Usage/Attempt→计价/PostCharge→Debit→Release）；未命中则保持 legacy 路径。支持 Mock 上游故障（流式中断/延迟/失败/用量缺失）；流式部分交付后中断发 `error` 帧并关闭、禁拼另一模型；Idempotency-Key 重放经 requestId/usageKey/businessKey 幂等不重复扣费；失败尝试保留 Attempt 成本、source=pending 挂账不扣费；`/v1/models` 追加 active M3 SKU。
- **`backend/internal/gateway/gateway.go`**：`Gateway.m3` 字段 + `ServeChatCompletion` 入口接入 `serveM3Chat` 并回退 legacy；`HandleModels` 列 M3 SKU。
- **`backend/cmd/server/main.go`**（阶段 1.5）：以 `m3integ.New(Deps{Store, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})` 装配 M3，`gw.SetM3Chain(...)` 接入 `/v1`，`m3w.Register` 挂载全部 M3 `/api/v2` 路由。
- **`backend/internal/accounts/handlers.go`**（阶段 1）：补 `GET /api/v2/accounts`（列表，`account.read`）。
- **`backend/internal/batch/handlers.go`** + `service.go`（阶段 1）：补 `GET /api/v2/batches/{id}/rows`（`batch.read`）。

## 统一链路与写路径收口（G1–G4 已解决）

- **G1 accounts/metering 绕过 M3Commiter** → 已由 `m3integ.Store` + `Commiter` 收口：所有 M3 写（routing/batch `WithCommiter`，accounts/pricing/metering 经 wrapper）统一经 `platform.M3Commiter.Commit`；双测（`TestStoreWrapperRoutesDirectCommitM3ThroughCommiter` + e2e）验证。
- **G2 `/v1` M3 统一链路未拼旧 gateway** → 已由 `gateway.M3Chain` + `serveM3Chat` 接入，模型命中 M3 商品走新链路，否则 legacy（M0–M2 回归保持）。
- **G3 `GET /api/v2/quota-grants` 缺失** → 已补最小只读 glue（M2 Quota + `entitlement.read`）。
- **G4 `m3tracks` 构造漂移** → 待 QA 最终去 `m3tracks` commit 修正（`pricing.New(st, svc, …)`、`batch.New(st, svc, runner)`；集成已提供 `m3integ.Wiring`/`ChainRowRunner` 供其接线）。
- **写路径（§7.8）**：M3-W `bea1311` 将 store 提交改为 delta journal（`buildCommit` 输出 base+delta、`state=null`，恢复锚点+delta 重放）并把每次提交 fsync 从 3 降为 1（journal Sync 为提交点，head 延迟到 checkpoint/compact/Close）；`M3Commiter` 链经 `store.CommitM3` 自动走 delta。`backend/internal/m3integ` 为唯一适配层，业务 call site 不变。

## 最终验证数字（含 M3-W 合入后）

| 命令 | 结果 |
|---|---|
| `cd backend && go build ./...` | PASS（无输出；含 `cmd/perfprobe`，无路由冲突 panic/重复模式） |
| `go vet ./...` | clean：0 报告 |
| `go test -count=1 ./...` | PASS：全部 ok、0 失败（含 routing/batch/pricing/accounts/metering/m3integ；store 18.9s） |
| `go test -race -count=1 ./...` | PASS：全部 ok、0 失败（store 56.1s、commerce 13.9s、api 12.2s、planning 10.0s、m3integ 7.1s） |
| `go test -race -count=1 ./internal/store/...` | ok（53.2s；含 `TestDeltaCommitRoundTrip`/`TestDeltaLegacyFullLogCompat`/T20/M2-E/容量） |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | ok（2.7s，冻结面 37 叶；`m3tracks` 业务用例待 QA 去门控后运行） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | ok（0 失败，121.8s） |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | ok（0 失败，173.9s） |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | ok（0 失败，11.5s，含 D1/D2 收口回归） |
| `cd web && npm install && npm run build` | PASS：tsc 0 error + vite，62 模块，619.07KB JS / 161.53KB gzip |

## 写路径前后对比（非 `-race`，N=1000，取自 M3-W `bea1311` 证据；集成未改 store）

| 负载 | 版本 | p50 | p95 | p99 | 写放大 | 冷启恢复 |
|---|---|---|---|---|---|---|
| 持续推理（+Request/Usage/Charge/Ledger） | QA 基线（全量后像 3 fsync） | 74.0 ms | 221.9 ms | 238.2 ms | ~1.78 MB/提交 | 69.4 ms |
| 持续推理 | **M3-W（delta + 1 fsync）** | 47 ms | **87 ms** | 93 ms | ~2 KB/提交 | 103 ms |
| 批量行（+BatchRow） | QA 基线 | 27.0 ms | 66.1 ms | 87.0 ms | ~460 KB 终态/重复写 | 52.4 ms |
| 批量行 | **M3-W** | 18 ms | **27 ms** | 29 ms | ~668 B/提交均值 | 38 ms |

**判定**：批量行 p95 27ms 达标（<50ms）；持续推理 p95 87ms 较基线 221.9ms 降 61%，但仍高于 05 §5 的 50ms 预算——残差为内存全量后像 2×marshal + macOS F_FULLFSYNC（约 15–20ms）物理下界；组提交/增量化 marshal 为后续优化项。详见 `docs/v2/evidence/M3-W-write-path.md`。

**集成复测**（M3-W + Phase1.5 合入后，`go test -tags=m3 -count=1 ./acceptance/m3/... -run TestM3WritePathBaseline -v`，非 `-race`，57.6s PASS）：持续推理 journal 2,121,474 B（delta=2,065,139，per-commit 2,065.1 B，snapshot 1,780,672 B），commit 41.79s，p50 **41.08ms / p95 71.62ms / p99 74.98ms**，冷启 93.6ms；批量行 journal 724,360 B（per-commit 668.0 B），commit 14.61s，p50 **14.09ms / p95 21.06ms / p99 22.92ms**，冷启 34.7ms。批量达标；推理 p95 仍高于 50ms 预算（与 M3-W 结论一致，残差为全量 marshal + F_FULLFSYNC 物理下界）。

## 架构评审项边界（阶段 1.5/2）

- **D1 同台账窗口 Move 净额** + **D2 事件 revision 连续**：Track 修复已随 P/B 合并，m2 验收回归通过（见上表）。
- **浏览器合同开通 E2E / 撤销即时生效 / 并发变更失败旧保障仍在**：M2 已合并 D2 读端点与 ROLE_ACTIONS；M3 页面按 demo 租户角色（tenant_admin/developer/tenant_finance）可见并可用，但 dispatcher/ops/finance 的专用页面（策略发布/路由回放/价格发布/折扣授权/账户管理）在 demo 种子中无专属主体；未新增 M3 专用 demo 种子（生产模式绝不启用），记为浏览器阻塞项，QA 可用 API/Go 夹具覆盖。
- **语义路由**：仅预留 `Router` 接口，未调用分类模型；**M4 边界**（月结/保底/分摊/利润）未实现。

## 已知缺口与后续（供 QA 去 `m3tracks` 定稿与后续迭代）

| # | 项 | 归属 / 处置 |
|---|---|---|
| R1 | `m3tracks` 门控测试构造漂移（`pricing.New(st)` 缺 authz、`batch.New(st, svc, routingSvc)` 非 RowRunner）；`TestT12` 直接 `Submit` 未驱动 `Run` | QA 最终 commit 修正；集成提供 `m3integ.New` + `ChainRowRunner` + `RegisterBatchWithRun` |
| R2 | 浏览器 M3 专用角色（dispatcher/ops/finance）demo 种子缺失 | 记录为浏览器阻塞项；QA 用 API/Go 夹具覆盖 |
| R3 | 持续推理写路径 p95 87ms 仍高于 50ms 预算 | 后续：全量后像 marshal 优化 / 组提交（M3-W 残余风险） |
| R4 | `/v1/embeddings` 未接入 M3 链（仍走 legacy）；批次 `/v1/batches` 仍为 legacy OpenAI 兼容 job | 后续按需演进，非 T09–T19 必要路径 |

`m3tracks` 业务用例（T09–T13/T18/T19/R4/R5 + D1/D2）待 QA 去门控后随 `-tags=m3` 全量真实断言运行定稿。