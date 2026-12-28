# M4 验收结果（最终定稿：去 `m4tracks` 门控 + 全量真实断言 + 架构评审补强）

验收基线：M4 契约冻结 main `123bd60`；**集成 checkpoint main `1d55a53`**（M4-C costing/analytics `895f164`、M4-B billing 含喂线 `c6cd6b0`、M4-UI、browser-qa、identity §4.2 动作、main.go 装配、`GET /api/v2/operations/{id}`、`/api/v2/cost-reconciliations` 收口、commerce 终止权益/额度失效 `0884951`）。QA 分支 `atorber/tf-v2-m4-qa`（由 `e78026f` 合并 main 后去 `m4tracks` 门控）。

本批由 M4 最终验收 QA worker 把 `m4_tracks_test.go` 的 `//go:build m4 && m4tracks` 改为 `//go:build m4`，适配真实接线（对账改道 `/api/v2/cost-reconciliations`），并把 T14/T15/T16/T19Full/R5/R6/Conservation/横切 + 架构评审补项全部落为**真实黑盒断言（0 永久 skip / 0 pending）**。

## 1. 运行入口与结果

```bash
cd backend
go vet -tags=m4 ./acceptance/m4/...                                   # clean
go test -race -tags=m4 ./acceptance/m4/...                            # 全量：32 测试函数 / 0 失败 / 0 跳过 / 0 pending
go test -race -tags=m4 ./acceptance/m4/... -run 'TestT14|TestT15|TestT16|TestT19Full|TestR5Floor|TestR6Cost|TestConservation'
go test -tags=m4 ./acceptance/m4/... -run TestM4WritePathBaseline -v  # 写路径数值（非 -race，~61s）
```

| 套件 | 结果 |
|---|---|
| `go test -race -tags=m4 ./acceptance/m4/...` | **PASS · 32 测试函数 / 0 失败 / 0 跳过 / 0 pending（~13 s）** |
| `TestM4WritePathBaseline`（非 `-race`，N=1000×2） | **PASS（61 s）** |
| `go test ./...`（module-wide，含 `m3integ`/`commerce` 端到端 -race） | **PASS** |
| `go test -race -tags=m0 ./acceptance/m0/...` | **PASS（131.5 s）** |
| `go test -race -tags=m1 ./acceptance/m1/...` | **PASS（190.4 s）** |
| `go test -race -tags=m2 ./acceptance/m2/...` | **PASS（14.2 s，含合同生命周期/并发变更失败旧权益保留）** |
| `go test -race -tags=m3 ./acceptance/m3/...` | **PASS（11.0 s）** |
| `cd ../web && npm run build` | 未重跑（本批未改 `web/**`；checkpoint 集成清单已记通过） |

## 2. 逐用例结论（均真实 HTTP/Go 断言）

### 2.1 冻结面（14 项）

`TestM4CommitReplayAndConflict`、`TestM4CommitM4PersistsAcrossReopen`、`TestM4EventAndAuditSameCommit`、`TestM4StateEmptyCollectionsMarshal`、`TestM4SensitiveFieldGuardReceipts/Events/Operation`、`TestM4SettlementBillCarriesFloorTopUpAndRoundingDebit`、`TestM4CostEntryBucketAndDedupKey`、`TestM4AllocationWeightAndConservationShape`、`TestM4CostPeriodZeroVolumeAndLayerCumulative`、`TestM4CostReconciliationInternalEliminated`、`TestM4LateAdjustmentReferencesOriginal`、`TestM4InterfacesRemainFrozen` —— 全部 ✅（幂等重放/冲突、事件+审计同提交、敏感字段守卫三路、24 集合空数组、T14/T15/T16/T19 领域 schema、M4Store/M4Commiter 编译期断言）。

### 2.2 业务用例（16 项）

| 用例 | 结论 |
|---|---|
| `T14` 补差 35,000 / 应收 108,000 / 重关幂等 | ✅ 两商品共用 100,000 保底、净消费 65,000、保障费 8,000 → `floorTopUps=35000`/`totalReceivable=108000`/`outstanding=108000`；重关无新增 top-up 行（`floorTopUp` 行恒 1） |
| `T15` 分摊 200/100 / 去重 / 守恒 / 底座一致 | ✅ 300 元、权重 2:1 → 200/100、`sigmaW=3`；重复导入 `deduplicated`、`CostSource/CostEntry` 恒 1；守恒 `balanced/residual=0`；`baseCharges=300/matchesBase=true`；零权重挂起无分摊 |
| `T16` 零产量闲置保留 / 失败损耗保留 | ✅ 零产量 `unitCost` 空、`idle` 整笔 500 保留；`failureLoss` 120 关账后保留不灭失 |
| `T19Full` 三渠道月结 / 内部抵消 | ✅ open/internal/enterprise 三账单独立（1000/2000/3000）；底座对账 `unbalanced`、缺成本 `diff=unknown`（不填零）、缺费用 `provisional`、`internalEliminated=-9000` 进 analytics |
| `R5` 核销 / 重复扣款 / 支付开票分离 / 冲正 / 末期调整 / 季度保底 / 尾差 | ✅ 收款+预付款核销（`ReceivedApplied=20000`/`PrepaidApplied=8000`/`Outstanding=22000`）；重复 `businessKey` 409；预付款超余额 402；开票 6% 税额 6000 与收款状态分离；credit 改应收 99000、末期调整 `refLineId` 引用原行不改历史、Outstanding 98500；季度保底首月补差 0/季末 35000；尾差单列 `totalReceivable=100.01`/`roundingDebit=0.005` |
| `R6` 成本层累计 / 下钻回总额 / 缓存偏差 / 零收入 | ✅ L1=340/L2=540/L3=640 累计不跨层相加；下钻 Σ row L3=640 回工厂总额、`abnormal` 明示 `unallocated`；缓存偏差 20 仅分析不入账（L3 仍 640）；零收入利润率空、毛利/full −300 |
| `Conservation` 分摊守恒 + 差额入调整期 | ✅ 未分摊生产费用 100 关账 → 残差 100 写 `FinalPeriodAdjustment`（`refLineId=cp1` 引用原期间）；零产量 `unitCost` 空；重关不新增调整单 |
| 横切 admin 无隐式财务权 / 动作分授 / 幂等重放 / 敏感守卫 | ✅ admin 关账/成本导入 403；finance 授权 200；tenant_finance 有 `bill.read` 无 `bill.close`；幂等重放同 Idempotency-Key 不新增账单；缺 Idempotency-Key 422；账单响应无裸 `key`/`token`/`input`/`output` 字段 |

### 2.3 架构评审补强（2 项，扩展集成 `m3integ` 冒烟到黑盒验收面）

| 用例 | 结论 |
|---|---|
| `TestV1ChargeFeedsM4CloseConservation` | ✅ 真实 `/v1` 网关（admission→route→invoke→usage→price→charge→debit）产生 posted Charge → `bills/close` 从真实 Charge 派生 consumption（`net>0`），保底组仅补差且 **`net + floorTopUps == totalReceivable == 保底额`**（收支守恒）；单次 `/v1` 恰 1 Charge、重关无新 consumption/top-up 行（无重复扣费） |
| `TestV1RejectsAfterContractTermination` | ✅ 合同终止（Contract→terminated、ServiceItem→superseded、Entitlement/Quota→expired）后 `/v1` 被拒 **403 `service_item_unavailable`**，且不新增 Request/Charge/Usage（无幽灵消费） |

### 2.4 架构评审补项结论（复用/扩展集成断言）

- **真实 /v1 → M4 关账（非预置 BillLines）**：`TestV1ChargeFeedsM4CloseConservation`（见 §2.3）+ 集成 `m3integ.TestV1ChargeFeedsM4Close`；喂线幂等防双计 + 冲正引用原行由 billing track 单测覆盖（`TestReversalReferencesOriginalNoDoubleCount`）。
- **合同终止 /v1 拒绝 + 旧 Key/项目/权益/额度即时失效**：`TestV1RejectsAfterContractTermination`（§2.3）+ `m3integ.TestQuotaGrantsHidesExpiredQuota`（`/api/v2/quota-grants` 只返回 active）。
- **并发变更失败旧保障/旧权益保留**：由 M2 回归覆盖（`TestContractActivateConflictNoPartial`、`TestContractRenewChangeTerminate`）与 `commerce.TestChangeConflictPreservesEntitlements`（module `go test ./...` 全绿），不在 m4 套件重复断言。
- **D1/D2/D3**：见 §4（已用真实实现验证，仍为 M4-C 缺口，逐条归属）。
- **N1 浏览器企业月结/财务关账证据**：见 §4（seed 不足，记录阻塞，M5 承接，不虚报）。

## 3. 写路径基线（非 `-race`，Apple Silicon darwin/arm64，`t.TempDir()`）

「每提交均值」= (commits.jsonl 字节 − 种子字节)/N。

| 负载 | N | journal | 每提交均值 | snapshot | p50 | p95 | p99 | 冷启恢复 |
|---|---|---|---|---|---|---|---|---|
| bill-close（+SettlementBill+BillLine） | 1000 | 1,172,838 B | 1,116.0 B | 887,038 B | 28.10 ms | 45.05 ms | 87.89 ms | 53.1 ms |
| cost-import（+CostSource+CostImportBatch+CostEntry） | 1000 | 1,387,508 B | 1,330.7 B | 1,059,707 B | 29.91 ms | 72.89 ms | 115.88 ms | 57.0 ms |

**判定（对照 05 §5 控制面 P95 ≤ 500ms）**：M4 月结/成本导入写路径 p95 45–73 ms、p99 88–116 ms，**达标**；每提交写放大 ~1.1–1.3 KB 显著优于 M3 持续推理 ~2.1 KB，与 M3-W delta/组提交路径兼容（`platform.M4Commiter` 预留，call site 走 `CommitM4` 不变）。网关附加延迟保持 M3 口径 **241.6ms** 端到端观察不变（M5 单独测量，本批不改写）。

## 4. 缺陷与阻塞清单（复现/期望/实际/归属）

| # | 项 | 复现/期望 | 实际（真实实现验证） | 归属 |
|---|---|---|---|---|
| D1 | P/D 分离线 / 混合线分摊 | R6 §3.2.4 分离线按 P/D/传输阶段独立归集、混合线优先引擎实际消耗/QA 校准权重 | costing 无 P/D 阶段/混合线遥测；仅 `bucket` 归集 + `sourceId` 去重 + 每资源时间份额唯一桶（「分摊不重复」由去重+唯一桶保证，`TestT15*` 已覆盖） | M4-C costing |
| D2 | 销售调岗/产线改名历史归属快照 | R6 §3.2.6 请求固定 `salesId`/资源快照、历史归属不变 | domain 侧有 `PriceSnapshot` 等快照字段，但 costing 未实现销售/产线归属快照重建（无 `salesId` 键入成本时） | M4-C costing |
| D3 | `ProfitView`/`ProfitLine` 落库 + `DemandSupply` | §2.1 利润视图/供需分析维度落态 | analytics 只读计算视图（`/profits`/`/profits/drill` 不落 `ProfitView`/`ProfitLine`）；`DemandSupply` 冻结占位。守恒/下钻断言已由 `TestR6Cost*`/`TestConservation` 覆盖（计算口径正确） | M4-C analytics（冻结面允许） |
| N1 | 浏览器企业月结/财务关账证据 | 浏览器按 finance/tenant_finance 走通月结/关账 | 未跑浏览器：`backend/acceptance/browser/seed/main.go` 的 `usr-finance`/`usr-tenant-finance` 种子仍是旧动作集（缺 `bill.adjust/pay/invoice`、`reconciliation.*`、`cost.*`、`period.close`），无法驱动完整 M4 月结/关账 UI；隔离环境 + 种子扩展留后续 | 集成/UI，M5 承接 |

未发现导致验收失败的实现缺陷；未改任何生产代码。所有改码限于 `backend/acceptance/m4/**` 与 `docs/v2/acceptance/m4/**`（QA 独占目录）。

## 5. 残留风险与 M5 边界

- 多维维度（bucket/stage/resourceBatch/resourceGroup 之外）需更宽 M3 request 元数据；`CostEntry` 无 `period` 字段，守恒/分层暂按全集求和（单期正确，集成已记）。
- 首尾月折算、结转、税率留 M4-C/集成细化；余额类核销不改 M3（保持 M3 账户/流水口径）。
- 网关附加延迟 241.6ms 保持 M3 原口径，M5 单独测量。
- M5 不新增功能、不引外部数据库/中间件/第三方 Go 依赖、不改 M0–M3 旧协议与 M3-W delta 写路径。