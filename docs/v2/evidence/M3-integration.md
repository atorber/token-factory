# M3 集成验收（交付批次）· 最终定稿

2026-12-28，Token 工厂 M3（交付批次）集成 worker。macOS Darwin 25.6.0 · Apple Silicon (arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3。全程合成数据与临时目录，未读写仓库 `data/`、未推送远端、未删除 worktree、未新增第三方 Go 依赖、未改 `docs/v2` 六册正文（01–06）。

## 版本与合并顺序

基线 `2cceaa4`（M3 共享契约冻结）+ `d821942`（`platform.Commit` `base`/`delta` 字段）。所有合并 `git merge --no-ff`，无冲突，工作树始终干净。

| 阶段 | 内容 | 提交 |
|---|---|---|
| 阶段 1 | P `4944fb7`(D1) → B `c8c07d9`(D2) → M3-R `c533496` → M3-F `c9bbeee` → M3-UI `556a610` → QA `859f6d1` → perf `a323b9d` 顺序合并 + 接线 | checkpoint `d9084ed` |
| 阶段 1.5 | `/v1` M3 统一链路 + `m3integ` M3Commiter/Store 适配 + `GET /api/v2/quota-grants` + 批量 submit→Run / 真实 RowRunner | `b4ccad5` |
| 阶段 2a（M3-W 最后） | `atorber/tf-v2-m3-write @ bea1311`（delta journal + deferred head + 回执哈希索引）最后合入 | 合并 `b49dc53` |
| 阶段 1.5 证据 | `M3-integration.md` 初稿（delta 数字） | `0adabe2` |
| M4 契约 | `123bd60`（`M4State`/`M4Store`/`M4Commiter`/`M4-CONTRACTS` 冻结骨架，保留未回退） | `123bd60` |
| 阶段 2b（QA 最终） | `atorber/tf-v2-m3-qa @ 2502646`（去 `m3tracks`、真实 T09–T19/R4/R5 断言、`TestM3GatewayLatency`、`M3-RESULTS.md` 定稿） | 合并 `b545dec` |
| 阶段 2c（集成收口） | D1（两段合并提交 + store 组提交 + Commiter 合并窗口）、D2（pricing resolve 接线跨午夜/套餐）、集成测试与契约裁定 | 本册定稿提交（最终 main HEAD 见 `git rev-parse HEAD`） |

## 接线与改动文件

阶段 1/1.5（`d9084ed` / `b4ccad5`）：
- `backend/internal/identity/roles.go`：`roleActions` 按 §4.3 补 M3 动作；admin 无隐式财务权；与 UI `m3Actions` 对齐。
- `backend/internal/m3integ/{m3integ.go,chainrunner.go,m3integ_test.go}`：`Commiter`/`Store`（所有 M3 写统一经 `M3Commiter`，含 accounts/pricing/metering 的直接 `CommitM3`）、`Wiring`/`Register`、`RegisterBatchWithRun`、`RegisterQuotaGrants`、`ChainRowRunner`。
- `backend/internal/gateway/{m3.go,gateway.go}`：`M3Chain` 与 `/v1` 接入（`serveM3Chat`）；未命中 M3 商品保持 legacy。
- `backend/cmd/server/main.go`：`m3integ.New` + `gw.SetM3Chain` + `m3w.Register`。
- `backend/internal/accounts/handlers.go`（`GET /api/v2/accounts`）、`backend/internal/batch/{handlers.go,service.go}`（`GET /api/v2/batches/{id}/rows`）。

阶段 2c（D1/D2 收口）：
- `backend/internal/platform/m3.go`：`PricingInput` 追加可选 `endAt`/`accountId`（增量，零值兼容）。
- `backend/internal/pricing/service.go`：`resolve()` 接入 `EndAt`（跨午夜拆段）、`PackageCover`/`PackageRemaining`（套餐先抵扣，按 SKU+账户+受理时间选择有效 `UsagePackage`）、固定价关折扣不变；新增导出 `PackageCover`/`ConsumePackage`。
- `backend/internal/pricing/pure.go`：`buildSegments` 先用套餐剩余 Token 抵扣输入 Token（先 miss 后 hit）再计费与套阶梯；无套餐路径输出不变（R5 金标保持）。
- `backend/internal/store/transaction.go`：新增 `CommitM3Group(ctx, cmds)`（单写者一次 journal append 应用多条 `M3Command`，逐条 keyed 回执/幂等/guard，事件与 outbox 同提交；delta 提交自动复用）。
- `backend/internal/m3integ/m3integ.go`：`Commiter` 实现并发合并窗口组提交（调用方等待 durable 后才返回，组内失败不报成功）。
- `backend/internal/routing/{route.go,upstream.go}`：新增 `PlanRoute`/`ApplyRoute`/`ApplyAttempt`/`Commiter` 事务内 apply 导出（原 `Route`/`RecordAttempt` 行为不变）。
- `backend/internal/metering/m3.go`：新增 `ApplyCharge` 事务内 apply（原 `PostCharge` 行为不变）。
- `backend/internal/accounts/service.go`：新增 `ApplyHold`/`ApplyDebit`/`ApplyRelease` 导出。
- `backend/internal/gateway/m3_phase.go`：`serveM3ChatPhased` 两段合并提交（受理段 `gateway:accept` = Route+Hold；结算段 `gateway:settle` = Charge+Attempt/Usage+Debit+Release+套餐扣减），幂等按 requestId/受理输入摘要；`M3Chain.Now` 可注入时钟。
- `backend/internal/m3integ/{chainrunner.go,m3integ_test.go}`：RowRunner 传 `AccountID`；新增 D2 单测/端到端测试、`/v1` 每请求提交数断言（=2）。
- `backend/acceptance/m3/**` + `docs/v2/acceptance/m3/M3-RESULTS.md`：由 QA `2502646` 合入（未改 QA 断言）。
- `docs/v2/contracts/M3-CONTRACTS.md` §8：集成裁定（`PricingInput` 增量字段、套餐先抵扣、阶段合并提交、组提交）。

## D1 处理结果（/v1 网关附加延迟）

QA 基线（`0adabe2`，每次请求 ~5–6 次顺序 delta 提交）：p50 231.0 ms / p95 415.7 ms / p99 505.4 ms，吞吐 4.2 req/s。
处理：
1. 业务 call site 合并为两段提交（受理 = Request+RouteDecision+Hold；结算 = Attempt+Usage+Charge+Debit+Release），`/v1` 每请求提交数 **5–6 → 2**（`TestV1ChainCommitCount` 断言）。
2. `store.CommitM3Group` 实现组提交（一次 journal append/1 次 fsync/多条命令/逐条回执），`m3integ.Commiter` 在合并窗口内合并并发调用，调用方均等待 durable 后才返回，失败不报成功。
3. 复用 `m3integ` 既有幂等/事件/审计语义；复测结果见下表。

## D2 处理结果（pricing resolve 接线）

- `resolve()` 此前未填充 `EndAt`/`PackageRemaining`，跨午夜与套餐仅纯函数 `Evaluate` 支持。现接入真实 `Pricing.Price`（`/v1` 网关、批量 RowRunner 与直接 Pricer 调用均生效）：
  - 跨午夜：`[AcceptedAt, EndAt)` 跨零点由 `splitMidnight` 拆两段、按时间比例分配 token/金额，两段沿用受理时价（`TimeBandFactor`/`Discount` 以受理时间锁价）。
  - 套餐先抵扣：`resolve` 取有效 `UsagePackage` 剩余额度 → `Evaluate` 先抵扣输入 token（miss 优先）再套阶梯与计费；`/v1` 结算提交中扣减 `UsagePackage.UsedTokens`（耗尽置 `exhausted`）。
  - 固定价不叠折：`contractFixed` 继续抑制分时/折扣/阶梯。
  - 十进制舍入/尾差：`metering.ApplyCharge` 仍按最小单位舍入并单列 `roundingDebit`；负向冲正引用原行不变。
- 复测断言：`TestD2ResolveCrossMidnightAndPackage`（纯 Pricer：跨午夜 2 段、套餐降低账单）、`TestD2EndToEndCrossMidnightAndPackageViaV1`（注入步进时钟经 `/v1` 实跑：Charge 快照含 2 段且套餐已扣减）、QA `TestT13`（金标 0.062 / 谷时八折 0.0248 / 固定价 / 纯函数跨午夜）通过。

## 最终验证数字（阶段 2 收口后）

| 命令 | 结果 |
|---|---|
| `cd backend && go build ./...` | PASS（无输出） |
| `go vet ./...` | clean：0 报告 |
| `go test -count=1 ./...` | PASS：全部 ok、0 失败（store 18.5s） |
| `go test -race -count=1 ./...` | PASS：全部 ok、0 失败（store 57.5s） |
| `go test -race -count=1 ./internal/store/...` | PASS（含 M3-W delta 往返/兼容与 M2-E/T20 回归） |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | PASS：23 测试函数 / 47 叶 / 0 失败 / 0 跳过 / 0 pending（~10.4s） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | PASS（0 失败，124.9s） |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | PASS（0 失败，175.8s） |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | PASS（0 失败，11.1s，含 D1/D2 收口回归） |
| `go test -tags=m3 -count=1 ./acceptance/m3/... -run TestM3GatewayLatency -v` | PASS：p50 138.6ms / p95 241.6ms / p99 305.0ms，吞吐 7.1 req/s（N=300，非 `-race`） |
| `go test -tags=m3 -count=1 ./acceptance/m3/... -run TestM3WritePathBaseline -v` | PASS：推理 p50 41.95 / p95 71.93 / p99 76.25ms；批量 p50 14.94 / p95 21.07 / p99 22.07ms（N=1000×2，非 `-race`） |
| `cd web && npm install && npm run build` | PASS：tsc 0 error + vite，62 模块，619.07KB JS / 161.53KB gzip |

## 写路径与网关延迟前后对比（非 `-race`）

| 负载 | 版本 | p50 | p95 | p99 | 备注 |
|---|---|---|---|---|---|
| 持续推理写路径（N=1000） | QA 基线（全量后像 3 fsync） | 74.0 ms | 221.9 ms | 238.2 ms | 写放大 ~1.78MB/提交 |
| 持续推理写路径 | M3-W delta + 1 fsync | 41.95 ms | 71.93 ms | 76.25 ms | delta ~2KB/提交；仍高于 50ms（marshal + F_FULLFSYNC） |
| 批量行写路径（N=1000） | QA 基线 | 27.0 ms | 66.1 ms | 87.0 ms | |
| 批量行写路径 | M3-W delta | 14.94 ms | 21.07 ms | 22.07 ms | 达标 |
| `/v1` M3 网关（N=300，固定上游） | QA 基线（5–6 提交/请求） | 231.0 ms | 415.7 ms | 505.4 ms | 吞吐 4.2 req/s |
| `/v1` M3 网关 | 阶段 2c（2 提交/请求 + 组提交） | 138.6 ms | 241.6 ms | 305.0 ms | 吞吐 7.1 req/s（p50 −40%、p95 −42%、吞吐 +69%） |

**判定（如实记录，不宣称达标）**：批量写路径 p95 达标（<50ms）；持续推理写路径 p95 ~72ms 仍高于 05 §5 50ms 预算；`/v1` 网关 2 次合并提交后较基线显著下降，但单飞请求每提交仍为 O(state) 全量 marshal + macOS `F_FULLFSYNC` 物理下界，**仍高于 50ms**。后续：增量化 marshal（仅序列化变更集合/凭据外置）、业务回调上报增量、跨请求组提交实测、或真实底座异步 flusher；组提交实现已具备（`CommitM3Group` + `Commiter` 合并窗口），并发负载可摊薄 fsync。

## 架构评审项边界

- **D1 同台账 Move 净额 / D2 Release revision 连续**（M2 收口）：随 P `4944fb7` / B `c8c07d9` 合入，m2 验收回归通过。
- **浏览器合同开通 E2E（状态/阻塞）**：M2 读端点与 ROLE_ACTIONS 已合入；M3 页面可由 demo 租户角色（tenant_admin/developer/tenant_finance）访问，但 **dispatcher/ops/finance 等 M3 专用演示主体与 M1/M2/M3 全链路演示夹具（报价/认证基线/在产线容量/商品/策略/价格/账户）未新增**——新增需改动生产默认种子或新增多模块夹具，15 分钟内无法安全完成且验证，**记录为明确阻塞项**（见下）。
- **撤销即时生效 / 并发变更失败旧保障仍在**：由 M2 验收与 identity 回归覆盖；浏览器层复跑待浏览器 QA 用 Go 种子。
- **M4 边界**：`123bd60` M4 契约冻结保留未回退；`M4State`/`M4Store`/`M4Commiter` 未接入业务逻辑（月结/保底/分摊/利润/语义分类模型均未实现）。

## 浏览器演示种子阻塞项（复现路径与处置）

- **现状**：demo 模式（`APP_ENV=development` + `ENABLE_DEMO=true`）仅 `identity.SeedDemoIdentities` 为 `usr-ops-1`(admin) / `usr-ent-gx` / `usr-ent-cmb` 授予 admin/tenant_admin/developer/tenant_finance 与 legacy 读动作；**没有** dispatcher/ops/finance 登录主体，M1（Offer/Recipe/Baseline/Line/Capacity）、M2（客户/商机/需求/报价/合同/服务项/项目/权益/额度）、M3（商品/策略/价格/账户/套餐）的演示数据为空。
- **复现**：全新库 demo 启动 → 浏览器按 dispatcher/ops/finance 登录缺账号 → M1/M2 经营→报价→签约→开通页面空态，无法完成合同开通 E2E；M3 专用页无对应授权主体。
- **处置建议**：由浏览器 QA 用 Go 夹具种子（复用 `acceptance/m2`/`acceptance/m3` 的夹具构造，仅在 `ENABLE_DEMO=true && fresh` 显式调用）补齐，或协调人派浏览器 QA 按此复现；集成未添加未经充分验证的生产默认种子（避免触碰生产自检/默认凭据约束）。

## 残余风险与后续

| # | 项 | 处置 |
|---|---|---|
| R1 | `/v1` 网关附加 p95 仍 >50ms（单飞全量 marshal + F_FULLFSYNC 下界） | 后续增量化 marshal/业务回调增量/并发组提交实测/异步 flusher；组提交已实现 |
| R2 | 桌面/批量 RowRunner 仍逐条提交（未合并为 2 段提交） | 后续可复用排队阶段方法；不影响 T12 正确性 |
| R3 | `/v1/embeddings`、OpenAI 兼容 `/v1/batches` 仍为 legacy | 非 T09–T19 必要路径，后续按需演进 |
| R4 | 浏览器专用角色演示种子缺失 | 见上节阻塞项，交协调人决定派浏览器 QA 用 Go 种子 |
| R5 | 跨午夜/套餐仅在带 `EndAt`/`AccountID` 时生效；批量默认按行受理时间锁价未传 EndAt | 如需流式跨零点默认自动传结束时间，网关已传完成时间；批量可按需补 EndAt |
| R6 | 全量后像 marshal O(state) 仍是写路径主因（M3-W 残余） | 后续 M4-W 或独立优化 |

## 证据与环境

- QA commit：`atorber/tf-v2-m3-qa @ 2502646`；M3-W：`atorber/tf-v2-m3-write @ bea1311`；M4 契约：`123bd60`；最终集成 HEAD 见 `git rev-parse HEAD`。
- 环境：macOS Darwin 25.6.0 · Apple Silicon (arm64) · Go 1.24.3。
- 数据：全部 `t.TempDir()`；未读写仓库 `data/`，未推远端，未删 worktree，未引入外部依赖/中间件。
- 性能/延迟以非 `-race` 为准；证据文件：`docs/v2/acceptance/m3/M3-RESULTS.md`（QA）、`docs/v2/evidence/M3-W-write-path.md`（M3-W）、本文件（集成）。