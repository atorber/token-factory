# M3 验收（交付批次）

集成 checkpoint：**待定**（协调人后续转 SHA）。契约冻结 main `2cceaa4`（[../contracts/M3-CONTRACTS.md](../contracts/M3-CONTRACTS.md)），QA 总计划 [../QA-PLAN.md](../QA-PLAN.md) §6.3。

本目录与 `backend/acceptance/m3/**` 一起构成 M3 独立黑盒验收：不改生产代码、不推远端、不碰仓库 `data/`，全部跑在 `t.TempDir()` 与脱敏夹具上。**全部真实断言，无永久 skip，0 pending**（业务用例以 `m3tracks` 附加标签门控至集成 checkpoint，非 skip）。

## 运行入口

```bash
cd backend
go test -race -tags=m3 ./acceptance/m3/...                                    # M3 全量（冻结面 + 写路径）
go test -race -tags=m3 ./acceptance/m3/... -run 'TestT09|TestT10|TestT11|TestT12|TestT13|TestT18|TestT19|TestR4|TestR5|TestWritePath'
go test -race -tags=m3 ./acceptance/m3/... -run 'TestM3'                      # 仅冻结面
go test -tags=m3 ./acceptance/m3/... -run TestM3WritePathBaseline -v          # 写路径数值（非 -race；文件 //go:build m3 && !race）
go test -race -tags=m0 ./acceptance/m0/...                                    # M0 回归（必跑）
go test -race -tags=m1 ./acceptance/m1/...                                    # M1 回归（必跑）
go test -race -tags=m2 ./acceptance/m2/...                                    # M2 回归（必跑，含 D1/D2 前置收口）
go test ./... && go test -race ./...                                          # 旧版基线（必跑）
```

业务用例（T09–T13/T18/T19/R4/R5 + D1/D2）在 `backend/acceptance/m3/m3_tracks_test.go`，构建约束 `//go:build m3 && m3tracks`：集成 checkpoint 就绪后把 `m3tracks` 去掉（→ `//go:build m3`），随 `-tags=m3` 全量运行定稿（同 M2 `m2tracks` 生命周期）。

## 覆盖矩阵

### 冻结面（`TestM3*`，store/领域契约，`2cceaa4` 已绿）

| 用例 | 内容 |
|---|---|
| `TestM3CommitReplayAndConflict` | `CommitM3` 同键同摘要回放原结果不重跑；异摘要 `IDEMPOTENCY_CONFLICT`；均不改状态（T11/T12 重放不重复扣费的地基） |
| `TestM3CommitM3PersistsAcrossReopen` | `ReadM3`/`CommitM3` 经 checkpoint+reopen 往返（批量重启恢复地基） |
| `TestM3EventAndAuditSameCommit` | 单次 `CommitM3` 内请求+路由决策+用量+费用+账本 + 5 事件 + 审计同一条日志 |
| `TestM3StateEmptyCollectionsMarshal` | 21 集合 `[]`、无 `m3` 键解码 nil 再编码 `[]` |
| `TestM3SensitiveFieldGuard*` | 裸输入/输出/密钥/token/prompt/content/messages 等被拒、复合键（inputTokens/outputTokens/hitTokens/cachedTokens/missTokens/businessKey/usageKey/idempotencyKey/apiKeyId）通过（回执/事件/操作摘要三路） |
| `TestM3RouteDecisionCarriesCandidatesAndExclusions` | T09 依赖：candidates/exclusions/normalizedScore/stage/reason 字段 schema 往返 |
| `TestM3ChargeCarriesRoundingDebitAndReversedRef` | T13/R5 依赖：roundingDebit/reversedRef/segments 字段 schema 往返 |
| `TestM3AccountChannelAndLedgerTrace` | T19 依赖：channel/traceId/businessKey/refEntryId 字段 schema 往返 |
| `TestM3UsageUniqueKeyAndSource` | T11 依赖：usageKey/source（measured|estimated|pending）字段 schema 往返 |
| `TestM3MockUpstreamFaultConfig` | T09/T11 注入：streamAbortAfter/delayMs/slowMs/failureRate/omitUsage 字段 schema 往返 |
| `TestM3InterfacesRemainFrozen` | 冻结 `platform.Router/Pricer/Accountant/BatchExecutor/UpstreamAdapter/M3Store/M3Commiter` 接口可满足性（编译期断言） |

### 业务用例（`TestT09–T13/T18/T19/TestR4/TestR5` + D1/D2，`m3tracks` 门控至集成）

| 用例 | 断言要点（M3-CONTRACTS §6.2） |
|---|---|
| `TestT09DesignatedNoFallbackAndSmartSwitch` | 指定模型失效不换模型（即使智能商品有候选）；智能请求切换并记录 candidates/exclusions（筛选依据+排除原因） |
| `TestT10BorrowReclaimBeforeCommitment` | 借用任务验证时限内收回；无法及时回收事前禁止借用；专属资源禁借出；保障请求先回收借用再切换 |
| `TestT11StreamingIdempotentReplayNoDoubleCharge` | 流式部分输出后中断重放不重复输出/扣费；未知用量 `source=pending` 挂账；成本追到每次尝试；失败尝试成本保留；流式已交付后失败禁拼另一模型 |
| `TestT12BatchRestartRetryCancel` | 批量执行中重启恢复；重试失败行成功行复用不重复生产；取消余行仅停未执行；已完成行费用保留；结果按权限下载（跨租户/未授权拒绝） |
| `TestT13GoldenBillTimeBandDiscount` | 20k/12k/5k 基价 2/0.5/8 → 基准 0.062；谷时 0.5、销售八折 → **0.0248**；跨午夜拆两段；跨段保持受理价；固定价不叠折 |
| `TestT18ScheduledPriceAndDiscountAuthz` | 定时价格按生效时间执行且留痕；越权 `discount.submit` 403 且无审批任务；冲突/空档阻止发布 |
| `TestT19ThreeChannelAccounts` | 三渠道账户独立可追踪（open/internal/enterprise）；充值/预占/扣款/冲正/流水；内部收入合并抵消可核对；导出无密钥/正文；admin 无隐式财务权；企业月结账单/保底留 M4 |
| `TestR4ScoringCircuitIdempotentRetry` | 受理校验/预占、评分归一 0–1、缺测剔除、静态回退、稳定分流、最短驻留/熔断/半开/恢复、重试幂等与安全切换（未交付才切） |
| `TestR5PricingPriorityDiscountTierPackage` | 价格优先级、折扣顺序（服务项→合同→客户首个有效）、阶梯累进/跨档拆行/结算序号、套餐先抵扣、定点十进制舍入/尾差、负向冲正不改原价、计量来源三种口径 |
| `TestM2ClosureD1MoveNetSettlement` | 同台账窗口 Move 净额结算（Move 前后锁定量守恒、无残留） |
| `TestM2ClosureD2ReleaseRevisionContinuity` | commerce Release 后事件 revision 连续无 gap/重复事件 ID |

### 写路径性能（`TestM3WritePathBaseline`，非 `-race`）

固定负载（持续推理 N=1000 + 批量行 1000）与固定状态规模下测每次 `CommitM3` 吞吐、写放大（日志字节/提交增量）、p50/p95/p99、恢复时长，对照 05 §5（网关附加 P95 ≤ 50ms、控制面 P95 ≤ 500ms）。结论与风险见 [M3-RESULTS.md](M3-RESULTS.md) §3。

## 待人工项（浏览器/端到端，与浏览器 QA worker 协作）

- **合同开通全链路**：经营→报价→签约→开通→权益可见（隔离环境，依赖 D2 读端点与 ROLE_ACTIONS 修复）。
- **撤销即时生效**：合同终止后权益不可受理、调用拒绝（406/403）。
- **并发变更失败旧保障仍在**：并发变更冲突后旧 Reservation/Entitlement 原样保留（失败无部分占用）。
- 脚本复用 `web/tests/browser/`，证据留档 `web/tests/m3/`

## 已知 Track 偏差 / 未合入（不以 skip 占位）

1. `internal/routing`、`internal/batch`、`internal/pricing`、`internal/accounts` 未合入（冻结提交只含 `domain/m3.go`/`platform/m3.go`/store 访问器），业务用例经 `m3tracks` 门控待集成。
2. M2 D1（同台账 Move 净额结算）、D2（commerce Release 后事件 revision 连续性）待 B/P 修复收口。
3. `/v1` 数据面 M3 统一链路（鉴权→Hold→限流→Route→保障回收→Invoke→Usage→Price→Debit）待集成接线，写路径网关附加延迟结论待接线后复测。