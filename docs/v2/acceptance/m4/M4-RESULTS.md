# M4 验收结果（首批：冻结面已绿 + 业务用例就绪并验证）

验收基线：M4 契约冻结 main `123bd60`；QA 分支 `atorber/tf-v2-m4-qa`（基线 `b545dec`）。

本批交付：**冻结面 14 项真实断言已绿（0 失败 / 0 跳过 / 0 pending）**；业务用例（T14/T15/T16/T19Full/R5/R6/Conservation + 横切，16 项）按真实 `billing.New`/`costing.New`/`analytics.New` 接线编写，经 `//go:build m4 && m4tracks` 门控，并**已在含 tracks 的 main `1a65bd4` 上验证全绿（30/30，0 失败 / 0 跳过）**。待集成 checkpoint（`cmd/server/main.go` 挂载 + `identity/roles.go` 补 §4.2 动作）就绪后去 `m4tracks` 门控定稿。

## 1. 运行入口与结果

```bash
cd backend
go vet -tags=m4 ./acceptance/m4/...                         # 冻结面 vet：通过
go test -race -tags=m4 ./acceptance/m4/...                  # 冻结面：14 叶 / 0 失败 / 0 跳过 / 0 pending
go test -tags=m4 ./acceptance/m4/... -run TestM4WritePathBaseline -v   # 写路径（非 -race）
# 去 m4tracks 门控后在含 tracks 的 main 上验证（见 §2）
```

| 套件 | 结果 |
|---|---|
| `go test -race -tags=m4 ./acceptance/m4/...`（冻结面，本分支 `b545dec`） | **PASS · 14 测试函数 / 0 失败 / 0 跳过 / 0 pending（~9 s）** |
| `TestM4WritePathBaseline`（非 `-race`，N=1000×2） | **PASS（~52 s）** |
| `go test -race -tags=m4 ./acceptance/m4/...`（去 `m4tracks` 后，含 tracks 的 main `1a65bd4` 临时验证） | **PASS · 30 测试函数 / 0 失败 / 0 跳过 / 0 pending（~11 s）** |

## 2. 逐用例结论

### 2.1 冻结面（本分支 `b545dec` 已绿，14/14）

| 用例 | 结论 |
|---|---|
| `TestM4CommitReplayAndConflict` | ✅ 同键同摘要回放原结果不重跑；异摘要 `IDEMPOTENCY_CONFLICT`；均不改状态 |
| `TestM4CommitM4PersistsAcrossReopen` | ✅ `ReadM4`/`CommitM4` 经 checkpoint+reopen 往返（成本期间/条目/分摊保留） |
| `TestM4EventAndAuditSameCommit` | ✅ 单次 `CommitM4` 内账单+账单行+底座费用+导入批次+成本条目+分摊 + `BillClosed`/`CostImported`/`CostAllocated` + 审计同一条日志 |
| `TestM4StateEmptyCollectionsMarshal` | ✅ 24 集合 `[]`、无 `m4` 键解码 nil 再编码 `[]` |
| `TestM4SensitiveFieldGuardReceipts/Events/Operation` | ✅ 裸 `input`/`output`/`key`/`token`/`prompt`/`content`/`messages`/`secret`/`credential`/`password`/`apikey`/`authorization`/`completion`/`responseBody` 被拒；复合 `inputTokens`/`outputTokens`/`hitTokens`/`missTokens`/`businessKey`/`itemKey`/`sourceId`/`requestId` 通过（回执/事件/操作摘要三路） |
| `TestM4SettlementBillCarriesFloorTopUpAndRoundingDebit` | ✅ T14/R5 schema：netConsumption/floorTopUps/guaranteeFees/roundingDebit/totalReceivable/outstanding/refLineId 往返 |
| `TestM4CostEntryBucketAndDedupKey` | ✅ T15/T16 schema：stage/bucket/sourceId/resourceBatch/overlap 往返 |
| `TestM4AllocationWeightAndConservationShape` | ✅ T15 schema：weight/shareAmount/bucket/stage + w=U·a+H·b+O·c 复合字段往返 |
| `TestM4CostPeriodZeroVolumeAndLayerCumulative` | ✅ T16/T19 schema：零产量 unitCost 空、DimensionDrill unallocated、CacheDeviation analysis-only |
| `TestM4CostReconciliationInternalEliminated` | ✅ T19 schema：internalEliminated/items diff unknown/provisional 往返 |
| `TestM4LateAdjustmentReferencesOriginal` | ✅ T16/T19 schema：FinalPeriodAdjustment refLineId 引用原行 |
| `TestM4InterfacesRemainFrozen` | ✅ `platform.M4Store`/`M4Commiter` 接口可满足性（编译期断言） |

### 2.2 业务用例（在含 tracks 的 main 上验证全绿，16/16；`m4tracks` 门控至 checkpoint）

| 用例 | 结论 |
|---|---|
| `T14` 补差 35,000 / 应收 108,000 / 重关幂等 | ✅ 两商品共用 100,000 保底、净消费 65,000、保障费 8,000 → `floorTopUps=35000`/`totalReceivable=108000`/`outstanding=108000`；重关无新增 top-up 行（`floorTopUp` 行恒 1） |
| `T15` 分摊 200/100 / 去重 / 守恒 / 底座一致 | ✅ 300 元、权重 2:1 → 200/100、`sigmaW=3`；重复导入 `deduplicated`、`CostSource/CostEntry` 恒 1；守恒 `balanced/residual=0`；`baseCharges=300/matchesBase=true`；零权重挂起 |
| `T16` 零产量闲置保留 / 失败损耗保留 | ✅ 零产量 `unitCost` 空、`idle` 整笔 500 保留；`failureLoss` 120 关账后保留不灭失 |
| `T19Full` 三渠道月结 / 内部抵消 | ✅ open/internal/enterprise 三账单独立（1000/2000/3000）；底座对账 `unbalanced`、缺成本 `diff=unknown`（不填零）、缺费用 `provisional`、`internalEliminated=-9000` 进 analytics |
| `R5` 核销 / 重复扣款 / 支付开票分离 / 冲正 / 末期调整 / 季度保底 / 尾差 | ✅ 收款+预付款核销（`ReceivedApplied=20000`/`PrepaidApplied=8000`/`Outstanding=22000`）；重复 `businessKey` 409；预付款超余额 402；开票 6% 税额 6000 与收款状态分离；credit 改应收 99000、末期调整 `refLineId` 引用原行不改历史、Outstanding 98500；季度保底首月补差 0/季末 35000；尾差单列 `totalReceivable=100.01`/`roundingDebit=0.005` |
| `R6` 成本层累计 / 下钻回总额 / 缓存偏差 / 零收入 | ✅ L1=340/L2=540/L3=640 累计不跨层相加；下钻 Σ row L3=640 回工厂总额、`abnormal` 明示 `unallocated`；缓存偏差 20 仅分析不入账（L3 仍 640）；零收入利润率空、毛利/full −300 |
| `Conservation` 收支/分摊守恒 + 差额入调整期 | ✅ 未分摊生产费用 100 关账 → 残差 100 写 `FinalPeriodAdjustment`（`refLineId=cp1` 引用原期间）；零产量 `unitCost` 空；重关不新增调整单 |
| 横切 admin 无隐式财务权 / 动作分授 / 幂等重放 / 敏感守卫 | ✅ admin 关账/成本导入 403；finance 授权 200；tenant_finance 有 `bill.read` 无 `bill.close`；ops 有 `cost.import`；幂等重放同 Idempotency-Key 不新增账单；缺 Idempotency-Key 422；账单响应无裸 `key`/`token`/`input`/`output` 字段 |

## 3. 写路径基线（非 `-race`，Apple Silicon darwin/arm64，`t.TempDir()`）

「每提交均值」= (commits.jsonl 字节 − 种子字节)/N。

| 负载 | N | journal | 每提交均值 | snapshot | 提交总耗时 | p50 | p95 | p99 | 冷启恢复 |
|---|---|---|---|---|---|---|---|---|---|
| bill-close（每提交 +SettlementBill+BillLine） | 1000 | 1,172,838 B | 1,116.0 B | 887,038 B | 23.9 s | 23.96 ms | 38.02 ms | 40.76 ms | 50.3 ms |
| cost-import（每提交 +CostSource+CostImportBatch+CostEntry） | 1000 | 1,387,508 B | 1,330.7 B | 1,059,707 B | 27.6 s | 27.00 ms | 45.00 ms | 60.96 ms | 60.4 ms |

**判定（对照 05 §5 控制面 P95 ≤ 500ms）**：M4 月结/成本导入写路径 p95 38–45 ms、p99 41–61 ms，**达标**（低于 500ms 控制面预算），且每提交写放大（~1.1–1.3 KB）明显优于 M3 持续推理（~2.1 KB）。与 M3-W delta/组提交路径兼容（`platform.M4Commiter` 已预留，M4 call site 走 `CommitM4`，接入 delta/组提交不改业务 call site）。非 `-race` 数值、非墙钟阈值断言，最终对照组提交/网关附加延迟在集成接线后复测定稿（`cmd/server/main.go` 尚未挂载月结 worker）。

## 4. 缺陷与阻塞清单（复现/期望/实际/归属）

| # | 项 | 复现/期望 | 实际 | 归属 |
|---|---|---|---|---|
| B1 | `cmd/server/main.go` 未挂载 billing/costing/analytics | 集成后 `/api/v2/bills/**`、`/api/v2/costs/**`、`/api/v2/profits/**` 可经真实服务路由 | 三个 `*Service.Register` 已实现且验收直接构造通过，但 main.go 未插入 `RoutesWith`/挂载列表 | 集成 |
| B2 | `identity/roles.go` 缺 §4.2 新增动作 | `bill.adjust`/`bill.pay`/`bill.invoice`/`reconciliation.read/write`/`cost.import`/`cost.allocate`/`period.close`/`analytics.read`/`profit.export` 入 `roleActions` | 当前 `roleActions` 仅含冻结前的 `bill.close`/`bill.reverse`/`bill.read`/`invoice.manage`/`profit.read`/`cost.read`；QA 以 `st.Mutate` 直接播种授权夹具绕过 grant 端点校验，验收通过，但生产 grant 端点无法授权这些动作 | 集成（§7.5） |
| D1 | P/D 分离线/混合线分摊无独立业务实现 | R6 §3.2.4 分离线按 P/D/传输阶段独立归集、混合线优先引擎实际消耗 | 当前仅 `bucket` 归集 + `sourceId` 去重 + 每资源时间份额唯一桶（不重复）；无 P/D 阶段/混合线遥测权重实现 | M4-C costing |
| D2 | 销售调岗/产线改名历史归属快照无独立业务实现 | R6 §3.2.6 请求固定 `salesId`/资源快照、历史归属不变 | 领域侧依赖请求固定 `salesId`/资源快照（schema 已冻结），costing 未实现归属快照重建 | M4-C costing |
| D3 | `ProfitView`/`ProfitLine` 落库与 `DemandSupply` 未实现 | §2.1 利润视图/供需分析维度 | analytics 只读计算视图（不落 `ProfitView`/`ProfitLine`）；`DemandSupply` 冻结占位 | M4-C analytics（冻结面允许） |
| N1 | 浏览器企业月结/财务关账证据 | 浏览器按 finance/tenant_finance 角色可走通月结/关账 | 依赖 M4-UI + 集成接线 + M4 专用 demo 种子；当前未接线、种子未补，故浏览器证据记阻塞，API/Go 夹具已覆盖，不虚报 | 集成/UI |

未发现导致验收失败的实现缺陷；未改任何生产代码。所有改码限于 `backend/acceptance/m4/**`、`docs/v2/acceptance/m4/**` 与 `docs/v2/QA-PLAN.md`。

## 5. 证据与待办

- 冻结面证据：本文件 §2.1 + 提交 `atorber/tf-v2-m4-qa`；复跑命令见 §1。
- 去门控定稿（待集成 checkpoint SHA）：把 `backend/acceptance/m4/m4_tracks_test.go` 的 `//go:build m4 && m4tracks` 改为 `//go:build m4`，同步后在含 tracks 分支上复跑 §1 全量并复测写路径 + M0–M3 回归；已预先在 main `1a65bd4` 上验证全绿（30/30）。
- 旧版基线/回归：M0–M3 + module-wide 为必跑（§6.4.4），本批冻结面未回退任何既有测试（未改生产代码/未改 store/identity/domain/platform），集成后随定稿一并复跑。