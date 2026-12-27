# M3 验收结果（冻结面 + 写路径基线）与缺陷/阻塞清单

验收基线：M3 契约冻结 main `2cceaa4`。集成 checkpoint：**待定**（协调人后续转 SHA）。QA 分支 `atorber/tf-v2-m3-qa`。

本批交付 M3 独立黑盒验收的**冻结面**（store/领域契约，随 `2cceaa4` 即可运行）与**写路径性能基线**（非 `-race`），并把业务用例（T09–T13/T18/T19/R4/R5 + M2 收口 D1/D2）落为 `m3tracks` 门控的真实断言规格，待集成 checkpoint 后去掉门控定稿。**全部真实断言，0 永久 skip**。

## 1. 运行入口与结果（冻结面，`2cceaa4`）

```bash
cd backend
go build ./... && go vet ./...
go vet -tags=m3 ./acceptance/m3/...
go test -race -tags=m3 ./acceptance/m3/...
go test -tags=m3 ./acceptance/m3/... -run TestM3WritePathBaseline -v
go test ./... && go test -race ./...                    # 旧版基线（必跑）
go test -race -tags=m0 ./acceptance/m0/...               # M0 回归（必跑）
go test -race -tags=m1 ./acceptance/m1/...               # M1 回归（必跑）
go test -race -tags=m2 ./acceptance/m2/...               # M2 回归（必跑）
```

| 套件 | 结果 |
|---|---|
| `go test ./...` + `go test -race ./...` | **PASS（旧版基线未回退）** |
| `go test -race -tags=m0 ./acceptance/m0/...` | **PASS**（201.3 s） |
| `go test -race -tags=m1 ./acceptance/m1/...` | **PASS**（348.1 s） |
| `go test -race -tags=m2 ./acceptance/m2/...` | **PASS**（15.7 s） |
| `go test -race -tags=m3 ./acceptance/m3/...` | **13 测试函数通过 / 0 失败 / 0 跳过（~3.0 s）** |
| `TestM3WritePathBaseline`（非 `-race`） | **PASS（1/1，120.7 s）** |

叶片分布（13 测试函数，含 24 回执守卫子用例 = 37 叶，`-race`）：`TestM3CommitReplayAndConflict`、`TestM3CommitM3PersistsAcrossReopen`、`TestM3EventAndAuditSameCommit`、`TestM3StateEmptyCollectionsMarshal`、`TestM3SensitiveFieldGuardReceipts`（24 回执子用例）、`TestM3SensitiveFieldGuardEvents`、`TestM3SensitiveFieldGuardOperation`、`TestM3RouteDecisionCarriesCandidatesAndExclusions`、`TestM3ChargeCarriesRoundingDebitAndReversedRef`、`TestM3AccountChannelAndLedgerTrace`、`TestM3UsageUniqueKeyAndSource`、`TestM3MockUpstreamFaultConfig`、`TestM3InterfacesRemainFrozen`。业务用例（T09–T13/T18/T19/R4/R5/D1/D2）以 `//go:build m3 && m3tracks` 门控于 `m3_tracks_test.go`，**非 skip、非 pending**——集成 checkpoint 后去掉 `m3tracks` 全量定稿。非 `-race` 另加 `TestM3WritePathBaseline`（38 叶）。

## 2. 冻结面逐项结论（M3-CONTRACTS §6.2 / §2.4 / §2.1）

| 用例 | 结论 |
|---|---|
| `TestM3CommitReplayAndConflict` | ✅ `CommitM3` 同 (scope,key)+同摘要回放原结果且回调不重跑；异摘要 `IDEMPOTENCY_CONFLICT`；回放/冲突均不改状态（`Usages` 恒 1）。 |
| `TestM3CommitM3PersistsAcrossReopen` | ✅ `ReadM3`/`CommitM3` 经 checkpoint+close+reopen 往返，Request/RouteDecision（含 candidates/exclusions）/Charge 完整保留。 |
| `TestM3EventAndAuditSameCommit` | ✅ 单次 `CommitM3` 内 Request+RouteDecision+Usage+Charge+Account+AccountLedger + `RequestRouted`/`RouteDecided`/`UsageRecorded`/`ChargePosted`/`AccountDebited` 五事件 + 审计 `request.accept` 落入同一条 `platform.Commit` 日志（`commits.jsonl` 末条含全部 marker）。 |
| `TestM3StateEmptyCollectionsMarshal` | ✅ 21 集合全部 `[]`、无 `null`；无 `m3` 键旧状态解码 nil 再编码 `[]`。 |
| `TestM3SensitiveFieldGuard*` | ✅ 裸 `input`/`output`/`key`/`token`/`prompt`/`content`/`messages`/`secret`/`credential`/`password`/`apikey`/`authorization`/`completion`/`responseBody` 在回执/事件/操作摘要三路均 `ErrSensitive`；复合 `inputTokens`/`outputTokens`/`hitTokens`/`cachedTokens`/`missTokens`/`businessKey`/`usageKey`/`idempotencyKey`/`apiKeyId`/`requestId` 通过。 |
| 领域 schema（T09/T11/T13/T19 依赖） | ✅ `RouteDecision.candidates/exclusions`、`Charge.roundingDebit/reversedRef/segments`、`Account.channel`、`AccountLedgerEntry.traceId/refEntryId`、`Usage.usageKey/source`、`MockUpstreamConfig` 故障旋钮字段 JSON 往返与字段名正确。 |
| `TestM3InterfacesRemainFrozen` | ✅ 冻结 `platform.M3Store/Authorizer/UpstreamAdapter` 可满足（编译期），`RouterInput/PricingInput/BatchSubmitInput/M3Command` 形状可用。 |

## 3. 写路径基线（`TestM3WritePathBaseline`，非 `-race`，Apple Silicon darwin/arm64）

「每提交均值」= (commits.jsonl 最终字节 − 种子字节)/N；「写放大」= 单次提交后镜像序列表字节增量（全量后像嵌入每次提交）。

| 负载 | N | commits.jsonl | snapshot | 每提交均值 | 提交总耗时 | p50 | p95 | p99 | 冷启恢复 |
|---|---|---|---|---|---|---|---|---|---|
| 持续推理（每提交 +Request/Usage/Charge/Ledger） | 1000 | 1,780,683 B | 1,780,672 B | 1,724 B | 1m30.9 s | 74.0 ms | 221.9 ms | 238.2 ms | 69.4 ms |
| 批量行（每提交 +BatchRow） | 1000 | 3,673,216 B | 460,561 B | 3,617 B | 29.6 s | 27.0 ms | 66.1 ms | 87.0 ms | 52.4 ms |

**结论与风险（对照 05 §5 / §6.3）**：

1. **写放大为全量后像**：持续推理每提交均值 1,724 B 且随 N 增长（N=1000 时末次镜像约 1.78 MB 全部重写），p95 221.9 ms 已超过「网关附加延迟 P95 ≤ 50ms」的预算；批量行较慢速但 snapshot 较小（460 KB）。这与 §6.3 预警一致——**M3 热路径若按请求逐条 `CommitM3` 全量后像，写路径延迟将由全量序列化 + 3 次 fsync 主导**。
2. **判定建议**：`/v1` 数据面接入 M3 统一链路后的「网关附加延迟」需复测；若仍超 50ms 预算，按 §7.8 由 M2-E/集成前置**增量日志/delta 提交/组提交**（`platform.M3Commiter` 已预留，M3 call site 不变）。本基线未断言墙钟阈值（避免共享开发机抖动造成的 flaky）。
3. **证据**：commit `2cceaa4`、Go 1.24.3、macOS darwin/arm64、负载 N=1000×2、`t.TempDir()` 隔离；写路径性能预检 worker 的独立结论另行合入 `docs/v2/evidence/M3-perf-precheck.md`。

## 4. 缺陷与阻塞清单（复现/期望/实际/归属）

未发现导致验收失败的实现缺陷；未改任何生产代码。

| # | 项 | 复现/期望 | 实际 | 归属 |
|---|---|---|---|---|
| B1 | M3 业务 Track 未合入 | `internal/routing`/`batch`/`pricing`/`accounts` 与 `/v1` 统一链路接线 | 冻结提交 `2cceaa4` 只含 `domain/m3.go`/`platform/m3.go`/store 访问器；业务用例以 `//go:build m3 && m3tracks` 门控待集成 | M3-R / M3-F / 集成 |
| D1 | 同台账窗口 Move 未净额结算 | Move 至同一台账/窗口时先释放旧占再按净额结算新占，Move 前后锁定量守恒 | M2 实现仅不相交窗口可断言（`docs/v2/acceptance/m2/M2-RESULTS.md §4`）；`TestM2ClosureD1MoveNetSettlement` 待 P 修复 | **P**（契约 §7.5 收口） |
| D2 | commerce Release 后事件 revision 连续性 | Release 后 `CapacityLocked` 与 `ReservationReleased`/`ContractActivated` 同一流 revision 连续、无 gap/重复 | 终止路径 bump ledger 版本但不 emit `CapacityLocked`（M2-RESULTS §4）；`TestM2ClosureD2ReleaseRevisionContinuity` 待 B/P 修复 | **B** / **P**（事件归属） |
| P1 | 写路径延迟预算 | 网关附加延迟 P95 ≤ 50ms | 逐条 `CommitM3` 全量后像 p95 221.9 ms（§3），需 `/v1` 接线后复测并按 §7.8 决定是否前置增量提交 | M2-E / 集成 |

## 5. 待人工项

- 浏览器/端到端（`web/tests/m3/`）：合同开通全链路、撤销即时生效、并发变更失败旧保障仍在——与浏览器 QA worker 协作，不重复两份全量报告。

## 6. 环境与证据

- commit：`2cceaa4` + 本批 QA commit（`atorber/tf-v2-m3-qa`）。
- 环境：macOS · Apple Silicon (darwin/arm64) · Go 1.24.3。
- 数据：全部 `t.TempDir()`；未读写仓库 `data/`，未推远端，未删 worktree，未引入外部数据库/中间件。
- 容量数值以非 `-race` 为准（`TestM3WritePathBaseline` 文件 `//go:build m3 && !race`）。
- 证据文件：`README.md`（覆盖矩阵）、`../../QA-PLAN.md` §6.3（验收清单）。