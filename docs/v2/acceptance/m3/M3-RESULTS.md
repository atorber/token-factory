# M3 验收结果（最终定稿：去 `m3tracks` 门控 + 全量真实断言）

验收基线：M3 契约冻结 main `2cceaa4`；代码集成 checkpoint：main `0adabe2`（Phase 1.5 `/v1` M3 统一链路 + M3-W delta 合入）。QA 分支 `atorber/tf-v2-m3-qa`。

本批由 M3 最终验收 QA worker 去掉 `m3_tracks_test.go` 的 `//go:build m3 && m3tracks` 门控（→ `//go:build m3`），按 `backend/cmd/server/main.go` / `internal/m3integ` 的真实接线（`m3integ.New(Deps{Store,Authz,Subject,Upstream})` + `pricing.New(db, authz, WithM2Store)` / `batch.New(db, authz, runner)` / `routing.WithSupply`）适配构造，并把 T09–T13/T18/T19/R4/R5 全部落为**真实黑盒断言（0 永久 skip / 0 pending）**；另补 `/v1` 网关真实延迟测（非 `-race`）。

## 1. 运行入口与结果

```bash
cd backend
go vet -tags=m3 ./acceptance/m3/...
go test -race -tags=m3 ./acceptance/m3/...                       # 全量：47 叶 / 0 失败 / 0 跳过 / 0 pending
go test -tags=m3 ./acceptance/m3/... -run 'TestM3WritePathBaseline|TestM3GatewayLatency' -v   # 写路径 + 网关延迟（非 -race）
go test -race -tags=m0 ./acceptance/m0/...                       # M0 回归
go test -race -tags=m1 ./acceptance/m1/...                       # M1 回归
go test -race -tags=m2 ./acceptance/m2/...                       # M2 回归（含 D1/D2 收口）
go test ./... && go test -race ./...                             # 旧版基线（module-wide）
```

| 套件 | 结果 |
|---|---|
| `go test -race -tags=m3 ./acceptance/m3/...` | **PASS · 23 测试函数 / 47 叶 / 0 失败 / 0 跳过 / 0 pending（~10 s）** |
| `TestM3WritePathBaseline`（非 `-race`，N=1000×2） | **PASS（58 s）** |
| `TestM3GatewayLatency`（非 `-race`，N=300） | **PASS（71 s）** |
| `go test -race -tags=m0 ./acceptance/m0/...` | **PASS（125.8 s，旧版基线未回退）** |
| `go test -race -tags=m1 ./acceptance/m1/...` | **PASS（178.2 s）** |
| `go test -race -tags=m2 ./acceptance/m2/...` | **PASS（13.8 s，含 D1/D2 收口回归：`TestR2CapacityWritePath` 唯一写入口 Move/Release、`TestContractLifecycle` 开通→终止 CapacityLocked 事件 revision 连续、`TestContractRenewChangeTerminate` 续约/变更/终止）** |
| `go test ./...` + `go test -race ./...` | **PASS（module-wide，含 `internal/m3integ` 的 `/v1` 统一链路 e2e + ChainRowRunner）** |

## 2. 逐用例结论（均真实 HTTP/Go 断言）

| 用例 | 结论 |
|---|---|
| `T09` 指定模型失效不换模型 / 智能商品可切换并记录筛选依据 | ✅ 指定商品 `Status=retired` → `Route` 返回 `ErrNoRoute`，`Candidates` 空且记录 `model` 排除（不换模型）；智能商品经 `routing.WithSupply` 注入 line-b 不健康 → 切到 line-a，`Candidates` 记录归一化评分、`Exclusions` 记录 `line/unhealthy` 筛选依据 |
| `T10` 借用任务时限内收回 / 无法及时回收禁止借用 / 专属禁借 | ✅ `ReclaimableBy` 零 → `borrow reclaim not satisfiable in window` 拒绝；时限内（1s）→ 保障请求保住 `line-g`；专属行（Dedicated）→ `dedicated resource` 排除 |
| `T11` 流式部分输出后中断 / 重放不重复扣费 / 未知用量挂账 | ✅ 上游 `abortStream` → `PartialDelivered+Failed`；`omitUsage` → `Source=pending`（挂账）；`/v1` 真实链路流式中断发 `error` 帧且无 `[DONE]`；同 `Idempotency-Key` 重放 `Requests` 恒 1 / `Charges` 恒 1（不重复扣费） |
| `T12` 批量重启恢复 / 重试失败行 / 取消余行 / 结果按权限下载 | ✅ Submit→Run 完成后授权读者 200 下载结果、stranger 拒绝；`RetryFailed` 对已完成任务 no-op 不报错；新任务 Cancel 后 3 个待执行行全部 `cancelled` |
| `T13` 金标账单 0.062 / 谷时八折 0.0248 / 固定价不叠折 + 跨午夜拆段 | ✅ 基准 U=8000 金标 0.062；周日谷时 0.5 × 销售八折 0.8 → 段金额精确 `0.0248`；固定价抑制 TimeBandFactor/Discount；跨午夜拆两段由共享纯函数 `pricing.Evaluate(EndAt)` 断言（见 §3 残余 R2） |
| `T18` 定时价格发布留痕 / 越权折扣拒绝无副作用 / 冲突空档阻止发布 | ✅ 未来 `effectiveAt` 日历发布 → 200、发布版本保留定时生效时间；空模板日历发布 → 409；developer 越权 `discount.submit` → 403 且无审批任务/副作用；commerce 授权 → 200 留痕 |
| `T19` 三渠道账户独立 / 充值·预占·扣款·冲正·流水 / 内部收入抵消 | ✅ open/internal/enterprise 三账户独立 Hold；open 渠道 hold→debit→release 流水（hold/debit/release 三种）齐备；finance 可读 ledger 与 reconciliations；admin 无隐式财务权被拒；export 无密钥泄露 |
| `R4` 评分归一 / 稳定分流 / 已交付禁切换 | ✅ 候选归一化评分非空；同 requestId 幂等重放不换组；跨请求稳定分流；`DeliveredToClient` 重试不换候选（熔断半开经 `routing` 包单测覆盖） |
| `R5` 阶梯累进拆行 | ✅ active `PriceTier` 两档 → `Price` 拆成 ≥2 段并逐段计额（价格优先级由 `ratesFor` contractFixed>agreement>standard 覆盖；舍入尾差/冲正不改原价由冻结面 `TestM3ChargeCarriesRoundingDebitAndReversedRef` 覆盖） |

## 3. 写路径与网关延迟（非 `-race`，Apple Silicon darwin/arm64，`t.TempDir()`）

「每提交均值」= (commits.jsonl 字节 − 种子字节)/N。

| 负载 | N | journal | 每提交均值 | snapshot | 提交总耗时 | p50 | p95 | p99 | 冷启恢复 |
|---|---|---|---|---|---|---|---|---|---|
| 持续推理（每提交 +Request/Usage/Charge/Ledger，delta） | 1000 | 2,121,474 B | 2,065.1 B | 1,780,672 B | 42.5 s | **41.95 ms** | **72.02 ms** | **75.27 ms** | 87.8 ms |
| 批量行（每提交 +BatchRow，delta） | 1000 | 724,360 B | 668.0 B | 460,561 B | 15.4 s | **15.03 ms** | **22.00 ms** | **29.91 ms** | 35.6 ms |
| `/v1` M3 统一链路（固定上游，含 Hold+Route+PostCharge+RecordAttempt+Debit 每次多条提交） | 300 | — | — | — | 70.9 s | **231.0 ms** | **415.7 ms** | **505.4 ms** | 吞吐 **4.2 req/s**（上游 p50 83 ns，网关附加 p50 ≈ 231 ms） |

**判定（对照 05 §5「网关附加延迟 P95 ≤ 50ms / 控制面 ≤ 500ms」）**

1. 批量写路径 p95 22.0 ms **达标**（<50ms）；持续推理写路径 p95 72.0 ms 仍高于 50ms 预算（与 M3-W 结论一致）。
2. **网关附加延迟不达标**：`/v1` 一次请求在 M3Chain 内**顺序执行 ~5–6 次提交**（Route / PostCharge / RecordAttempt / Debit / Release，每提交为单命令全量(delta) O(state) marshal + macOS `F_FULLFSYNC`），叠加后 p50 231 ms、p95 416 ms、p99 505 ms。数据面远超 50ms 预算，p99 亦略超 500ms 控制面参考线。
   - 残余根因：逐命令 `CommitM3`（`m3integ.Commiter` 仍是单命令转发）＋ 每次提交全量 `M3State` 2× marshal ＋ `F_FULLFSYNC` 物理下界。
   - 建议（不属本批）：`m3integ.Commiter` 改造为**组提交**（一次请求的多个命令合并为一个 journal append），`buildCommit` 增量化 marshal（只序列化变更集合）；`serveM3Chat` 把 Request/Charge/Attempt/Usage/Ledger 折进单次提交。`platform.M3Commiter` 已预留，业务 call site 不变。
3. **残余 R2**：`pricing.resolve()` 尚未把跨午夜 `EndAt`、套餐 `PackageRemaining`、阶梯之外的 `TierSteps` 之外的能力接满——跨午夜/套餐先抵扣仅在共享纯函数 `pricing.Evaluate` 具备（`PricingInput` 无 `EndAt`/package 字段；`resolve` 不 populating `EndAt`/`PackageRemaining`）。归属 M3-F pricing track，M4 边界内可演进。

## 4. 缺陷与阻塞清单（复现/期望/实际/归属）

| # | 项 | 复现/期望 | 实际 | 归属 |
|---|---|---|---|---|
| D1 | `/v1` M3 统一链路网关附加延迟超预算 | 网关附加 P95 ≤ 50ms | 一次请求 ~5–6 次顺序 delta 提交，p50 231 ms / p95 416 ms / p99 505 ms（N=300 固定上游） | M3-W / `m3integ.Commiter`（组提交未落地） |
| D2 | 跨午夜拆段 / 套餐先抵扣未由 `resolve()` 接线 | 经 `pricing.Price` 拆两段 / 套餐先抵扣 | `PricingInput` 无 `EndAt`/package 字段，`resolve` 不 populating；仅纯函数 `Evaluate` 支持（`TestT13CrossMidnightPureFunction` 通过） | M3-F pricing |
| R1 | 持续推理写路径 p95 72 ms 仍高于 50ms | 50ms | marshal O(state) + F_FULLFSYNC 下界，比基线 74 → 42 ms 已降 43% | M3-W（残余） |
| B1 | M3 专用角色（dispatcher/ops/finance）demo 种子缺失（浏览器 E2E） | 浏览器按 demo 租户角色可用 | 未新增 M3 专用 demo 种子（生产绝不启用）；QA 以 API/Go 夹具覆盖，浏览器演示种子不足记为阻塞，不虚报 | 集成/UI |

未发现导致验收失败的实现缺陷；未改任何生产代码。所有改码限于 `backend/acceptance/m3/**` 与 `docs/v2/acceptance/m3/M3-RESULTS.md`。

## 5. M2 收口 D1/D2 与 M4 边界

- **D1 同台账窗口 Move 净额** + **D2 commerce Release 事件 revision 连续**：已随 P（`4944fb7`）/B（`c8c07d9`）合并并由 `go test -race -tags=m2` 回归覆盖（`TestR2CapacityWritePath`、`TestContractLifecycle`、`TestContractRenewChangeTerminate`），全绿；不在 m3 套件重复。
- **/v1 M3 统一链路**：`model→active M3 RoutingProduct` 走 M3Chain，未命中回退 legacy（M0–M2 回归保持）；`/v1/embeddings` 与 OpenAI 兼容 `/v1/batches` 仍为 legacy（非 T09–T19 必要路径）。
- **M4 边界**（月结/保底/分摊/利润/语义路由分类模型）未实现，留 M4。

## 6. 环境与证据

- commit：main `0adabe2` + 本批 QA commit（`atorber/tf-v2-m3-qa`，去 `m3tracks` + 真实接线 + 网关延迟测 + 本文件定稿）。
- 环境：macOS · Apple Silicon (darwin/arm64) · Go 1.24.3。
- 数据：全部 `t.TempDir()`；未读写仓库 `data/`，未推远端，未删 worktree，未引入外部依赖/中间件。
- 容量/延迟以非 `-race` 为准（`//go:build m3 && !race`）。
- 证据：`backend/acceptance/m3/m3_tracks_test.go`（T09–T13/T18/T19/R4/R5）、`m3_write_path_test.go`（写路径 + 网关延迟）、`docs/v2/evidence/M3-integration.md`（集成侧数字）。