# M4 验收（核算批次）

集成 checkpoint：main `1d55a53`（M4-B/C/UI/browser-qa + identity §4.2 动作 + main.go 装配 + `GET /api/v2/operations/{id}` + `/api/v2/cost-reconciliations` 收口 + M3→M4 喂线 + commerce 终止权益/额度失效）。契约冻结 main `123bd60`（[../contracts/M4-CONTRACTS.md](../contracts/M4-CONTRACTS.md)），QA 总计划 [../QA-PLAN.md](../QA-PLAN.md) §6.4。

本目录与 `backend/acceptance/m4/**` 一起构成 M4 独立黑盒验收：不改生产代码、不推远端、不碰仓库 `data/`，全部跑在 `t.TempDir()` 与脱敏夹具上。**已去 `m4tracks` 门控，全量真实断言，0 永久 skip / 0 pending**（32 测试函数 / 0 失败 / 0 跳过）。

## 运行入口

```bash
cd backend
go test -race -tags=m4 ./acceptance/m4/...                                   # M4 全量（冻结面）
go test -race -tags=m4 ./acceptance/m4/... -run 'TestT14|TestT15|TestT16|TestT19Full|TestR5Floor|TestR6Cost|TestConservation'
go test -race -tags=m4 ./acceptance/m4/... -run 'TestM4'                     # 仅冻结面
go test -tags=m4 ./acceptance/m4/... -run TestM4WritePathBaseline -v         # 写路径数值（非 -race；文件 //go:build m4 && !race）
go test -race -tags=m0 ./acceptance/m0/...                                   # M0 回归（必跑）
go test -race -tags=m1 ./acceptance/m1/...                                   # M1 回归（必跑）
go test -race -tags=m2 ./acceptance/m2/...                                   # M2 回归（必跑）
go test -race -tags=m3 ./acceptance/m3/...                                   # M3 回归（必跑）
go test ./... && go test -race ./...                                         # 旧版基线（必跑）
```

业务用例（T14/T15/T16/T19Full/R5/R6/Conservation + 横切）在 `backend/acceptance/m4/m4_tracks_test.go`，架构评审补强（真实 /v1 关账 + 合同终止 403）在 `m4_v1_conservation_test.go`，均已去门控随 `-tags=m4` 全量运行定稿。

## 覆盖矩阵

### 冻结面（`TestM4*`，store/领域契约，`123bd60` 已绿）

| 用例 | 内容 |
|---|---|
| `TestM4CommitReplayAndConflict` | `CommitM4` 同键同摘要回放原结果不重跑；异摘要 `IDEMPOTENCY_CONFLICT`；均不改状态（T14 重关幂等/T15 去重的地基） |
| `TestM4CommitM4PersistsAcrossReopen` | `ReadM4`/`CommitM4` 经 checkpoint+reopen 往返（月结/成本期间跨重启保留地基） |
| `TestM4EventAndAuditSameCommit` | 单次 `CommitM4` 内账单+账单行+底座费用+导入批次+成本条目+分摊 + `BillClosed`/`CostImported`/`CostAllocated` 三事件 + 审计同一条日志 |
| `TestM4StateEmptyCollectionsMarshal` | 24 集合 `[]`、无 `m4` 键解码 nil 再编码 `[]` |
| `TestM4SensitiveFieldGuard*` | 裸 `input`/`output`/`key`/`token`/`prompt`/`content`/`messages` 等被拒、复合键（inputTokens/outputTokens/hitTokens/missTokens/businessKey/itemKey/sourceId）通过（回执/事件/操作摘要三路） |
| `TestM4SettlementBillCarriesFloorTopUpAndRoundingDebit` | T14/R5 依赖：netConsumption/floorTopUps/guaranteeFees/roundingDebit/totalReceivable/outstanding/refLineId 字段 schema 往返 |
| `TestM4CostEntryBucketAndDedupKey` | T15/T16 依赖：stage/bucket/sourceId/resourceBatch/overlap 字段 schema 往返 |
| `TestM4AllocationWeightAndConservationShape` | T15 依赖：weight/shareAmount/bucket/stage + w=U·a+H·b+O·c（missTokens/hitTokens/outputTokens）schema 往返 |
| `TestM4CostPeriodZeroVolumeAndLayerCumulative` | T16/T19 依赖：unitCost 零产量空、DimensionDrill unallocated/L1-L3、CacheDeviation analysis-only |
| `TestM4CostReconciliationInternalEliminated` | T19 依赖：internalEliminated/items diff unknown/provisional（区别于 M3 Reconciliation）schema 往返 |
| `TestM4LateAdjustmentReferencesOriginal` | T16/T19 依赖：FinalPeriodAdjustment refLineId 引用原行 |
| `TestM4InterfacesRemainFrozen` | 冻结 `platform.M4Store/M4Commiter` 接口可满足性（编译期断言） |

### 业务用例（`TestT14/T15/T16/T19Full/TestR5Floor/TestR6Cost/TestConservation` + 横切，`m4tracks` 门控至集成）

| 用例 | 断言要点（M4-CONTRACTS §6.2/§3） |
|---|---|
| `TestT14CloseAndRecloseIdempotent` | 100,000 保底两组共用、净消费 65,000、保障费 8,000 → 补差 35,000、应收 108,000；重关无新增补差行 |
| `TestT15AllocationDedupConservationAndBaseMatch` | 300 元可分摊、权重 2:1 → 200/100；重复导入同单据 deplicated 无新增；守恒 balanced；汇总与底座一致（baseCharges=300/matchesBase） |
| `TestT15ZeroWeightSuspends` | Σw=0 → 挂起、无分摊发射 |
| `TestT16ZeroVolumeUnitCostEmptyAndIdleRetention` | 零产量 unitCost 空、整笔费用归 idle 保留 |
| `TestT16FailureLossRetention` | 失败重试损耗（failureLoss）关账后保留、不被清零改属 |
| `TestT19FullThreeChannelBillsIndependent` | open/internal/enterprise 三渠道月结账单独立可追踪 |
| `TestT19FullReconciliationInternalElimination` | 底座对账 unbalanced、缺成本 unknown/缺费用 provisional、internalEliminated=-9000 进 analytics 利润视图 |
| `TestR5FloorPaymentNettingDuplicateAndInsufficient` | 收款/预付款核销应收；重复 businessKey 409；预付款超余额 402；核销后余额/未结正确 |
| `TestR5FloorInvoicePaymentSeparation` | 开票与收款状态分离；税额 6,000（6% × 100,000） |
| `TestR5FloorAdjustmentAndLateAdjustmentDoNotRewriteHistory` | 合同调整改应收；末期调整引用原行、不改历史关账总额、差额入未结 |
| `TestR5FloorQuarterlyIndependentOfBillingPeriod` | 保底周期独立于出账周期（Q1 保底首月补差 0、季末补差 35,000） |
| `TestR5FloorRoundingDebitSingleLine` | 尾差单列（totalReceivable 100.01、roundingDebit 0.005） |
| `TestR6CostLayersDrillAndCacheDeviation` | L1/L2/L3 累计不跨层相加（340/540/640）；下钻 Σ row L3 回总额、未归属明示；缓存偏差仅分析不入账 |
| `TestR6CostZeroRevenueEmptyMargin` | 零收入利润率空、毛利/full 成本 −300 |
| `TestConservationCloseResidualToAdjustmentPeriod` | 关账后差额入调整期（残差写 FinalPeriodAdjustment 引用原期间）；零产量 unitCost 空；重关不新增调整单 |
| `TestM4CrossCuttingAuthzIsolationAndReplay` | admin 无隐式财务权（关账/成本导入 403）；动作分授（tenant_finance 有 bill.read 无 bill.close）；幂等重放同键不新增账单；缺 Idempotency-Key 422；账单响应无裸 key/token/input/output 字段 |

### 写路径性能（`TestM4WritePathBaseline`，非 `-race`）

固定负载（bill-close N=1000 + cost-import N=1000）与固定状态规模下测每次 `CommitM4` 吞吐、写放大（日志字节/提交增量）、p50/p95/p99、恢复时长，对照 05 §5（控制面 P95 ≤ 500ms）。结论与风险见 [M4-RESULTS.md](M4-RESULTS.md) §3。

## 待人工项（浏览器/端到端，与浏览器 QA worker 协作）

- **企业月结账单视图**：finance 登录后月结/保底进度/补差/核销/开票状态可见（依赖 M4-UI + 集成接线 + demo 种子）。
- **财务关账链路**：成本导入→分摊→成本期间关账→末期调整在 UI 上可走通并留痕。
- 脚本复用 `web/tests/browser/`，证据留档 `web/tests/m4/`；演示种子（M4 专用 finance/tenant_finance 角色与契约/服务/保底样本）不足则记录明确阻塞与已覆盖证据，不虚报。

## 已知缺陷 / 未实现（不以 skip 占位，逐条归属）

1. **D1 P/D 分离线/混合线分摊**：`internal/costing` 无 P/D 阶段/混合线遥测，仅 `bucket` 归集 + `sourceId` 去重 + 每资源时间份额唯一桶（「分摊不重复」已由 `TestT15*` 覆盖）。归属 M4-C costing。
2. **D2 销售调岗/产线改名历史归属快照**：costing 未实现 `salesId`/资源快照重建。归属 M4-C costing。
3. **D3 `ProfitView`/`ProfitLine` 落库 + `DemandSupply`**：analytics 只读计算（不落利润视图）；`DemandSupply` 冻结占位。归属 M4-C analytics（冻结面允许）。
4. **N1 浏览器企业月结/财务关账证据**：`backend/acceptance/browser/seed/main.go` 的 finance/tenant_finance 种子仍是旧动作集，未跑浏览器月结/关账，记录阻塞、M5 承接、不虚报。

配置基线：M4-C 多维维度（bucket/stage/resourceBatch/resourceGroup 之外）需更宽 M3 request 元数据；`CostEntry` 无 `period` 字段，守恒/分层暂按全集求和（单期正确）。