# M5 验收结果（联验批次：T01–T20 全矩阵 + 三渠道 + 部署契约 + 延迟结论）

验收基线：**M5 集成 checkpoint main `ad42d3d`（`ad42d3da417fd02fc7e0ca778a1f7368bd6e1b9c`）**（合并 M5-D `cd1f83c` 部署契约、M5-A `d666c3d` `/v1/embeddings` 统一链路 + legacy `/v1/batches` 受理覆盖、M5-P `f6f2074` 延迟测量、浏览器 QA `74b3bf6`、`api/server.go` legacy `/v1/batches` 两行接线、`identity` finance `bill.read` 修复）。QA 分支 `atorber/tf-v2-m5-qa`。环境：macOS 26.6.2 · Apple Silicon (darwin/arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3。

本轮由 M5 QA/验收 worker 以独立黑盒方式完成：**不改生产代码、不推送远端、不删除 worktree、不读写仓库 `data/`**；新增/修改仅限 QA 独占目录（`backend/acceptance/m5/**`、`web/tests/m5/**`、`docs/v2/acceptance/m5/**`、`docs/v2/M5-ACCEPTANCE-REPORT.md`、`docs/v2/QA-PLAN.md`）与 QA 分支。M5 测试 **真实断言、0 永久 skip**。

## 1. 运行入口与结果

```bash
cd backend
go build ./... && go vet ./...                                   # clean
go vet -tags=m5 ./acceptance/m5/...                              # clean
go test -race -count=1 -tags=m5 ./acceptance/m5/...              # M5 全量
go test ./... && go test -race ./...                             # module-wide 回归
go test -race -count=1 -tags=m0 ./acceptance/m0/...              # M0 回归（T17/T20）
go test -race -count=1 -tags=m1 ./acceptance/m1/...              # M1 回归（T02–T05）
go test -race -count=1 -tags=m2 ./acceptance/m2/...              # M2 回归（T01/T06–T08）
go test -race -count=1 -tags=m3 ./acceptance/m3/...              # M3 回归（T09–T13/T18/T19）
go test -race -count=1 -tags=m4 ./acceptance/m4/...              # M4 回归（T14–T16/T19）
go test -count=1 -tags=m4 ./acceptance/m4/... -run TestM4WritePathBaseline -v   # 写路径 M4（非 race）
go test -count=1 -tags=m3 ./acceptance/m3/... -run TestM3WritePathBaseline -v   # 写路径 M3-W（非 race）
go test -tags=m3 -count=1 ./acceptance/perf/... -run TestM5Latency -v           # M5-P 延迟（非 race）
cd ../web && npm run build                                                       # 前端构建
```

| 套件 | 结果 |
|---|---|
| `go build ./...` + `go vet ./...` | **clean**（exit 0） |
| `go test -race -count=1 -tags=m5 ./acceptance/m5/...` | **PASS · 17 测试函数 / 23 叶 / 0 失败 / 0 跳过（19.6 s，gofmt 定稿后最终运行，含 `TestM5APIServerLegacyBatchWiring` 与 `TestM5FinanceRoleCanBeGrantedBillRead` 转绿）** |
| `go test -count=1 ./...` + `go test -race -count=1 ./...` | **PASS**（模块 20 个包 ok、0 失败；含 `m3integ`/`commerce` 端到端） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | **PASS（132.8 s，13 测试函数）** |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | **PASS（187.6 s，23 测试函数）** |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | **PASS（15.9 s，19 测试函数）** |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | **PASS（15.0 s，-race 下 23 测试函数）** |
| `go test -race -count=1 -tags=m4 ./acceptance/m4/...` | **PASS（17.5 s，-race 下 32 测试函数 / 0 fail / 0 skip；含非 race 写路径文件共 33）** |
| `TestM4WritePathBaseline`（非 `-race`，N=1000×2） | **PASS（52.5 s）**：bill-close p50 23.96 / p95 38.97 / p99 66.60ms，per-commit 1,116.0 B，冷恢复 49.0ms；cost-import p50 26.98 / p95 44.94 / p99 64.87ms，per-commit 1,330.7 B，冷恢复 55.5ms |
| `TestM3WritePathBaseline`（非 `-race`，N=1000×2） | **PASS（58.9 s）**：推理 p50 42.06 / p95 73.56 / p99 96.01ms，per-commit 2,065.1 B，冷恢复 85.6ms；批量行 p50 14.06 / p95 21.94 / p99 41.05ms，per-commit 668.0 B，冷恢复 33.6ms |
| `TestM5Latency` 选段复跑（非 `-race`，上游 0/50/200ms + 非流式单飞 + 流式 + 批量行；193.0 s） | **PASS**：上游注入 0ms p50 500ns / 50ms p50 51.05ms / 200ms p50 201.06ms；非流式单飞 0ms 端到端=附加 p50 209.7 / p95 440.2 / p99 636.9ms、吞吐 4.5 req/s；流式 0ms 附加 p50 103.0 / p95 169.9 / p99 239.6ms、9.5 req/s；批量行 p50 14.0 / p95 20.1 / p99 34.0ms、69.1 row/s。**附加延迟 p95 仍远超 50ms 预算（≈8.8×）；并发 8/32 未在本轮重复跑，引用 M5-P 报告 p95 4.8s/21.0s** |
| `cd ../web && npm run build` | **未执行成功**：本 QA worktree 无 `node_modules`，`tsc: command not found`（exit 127）；本批未改 `web/**` 运行时代码（仅新增 `web/tests/m5/README.md`）。M4 最终基线 `eeb2fc6` 已记 `npm run build` PASS；建议集成/CI 在装有依赖的环境补跑。 |

> 以上 M0–M4 与 module 测试均在 M5 集成 checkpoint `ad42d3d` 上并行复跑完成（0 失败/0 跳过、无回归）；并行负载使耗时略长，仅记录墙钟时间，非断言阈值。

## 2. T01–T20 逐条结论（一条一行）

| ID | 需求/验收点 | M5 验收方式 / 命令 | 证据路径 / 关键数字 | 结论 |
|---|---|---|---|---|
| T01 P01/P06 | 三规格同双维需求、报价模拟只读 | M2 回归 `go test -race -tags=m2 ./acceptance/m2/...` + M5 端到端抽验 `TestM5T01EndToEndSpotCheck` | `backend/acceptance/m2/m2_tracks_test.go`（`TestT01*`：三规格 → (50000,10000)，`/quotes/simulate` 三情景只读）；`backend/acceptance/m5/m5_t01_t20_mapping_test.go`（三规格 normalize 同双维 + simulate 前后 Quotes/CapacitySlices/Reservations 不变） | **通过** |
| T02 P02 | 首选部分交付、无基线替代、待测量/试租/认证后重算 | M1 回归 | `backend/acceptance/m1/t02_supply_test.go` `TestT02`（BatchPlan [4,4]；trial→rent 重算；替代不改需求） | **通过** |
| T03 P03 | 换精度/机型/引擎旧基线失效、新报告含 I/H/O | M1 回归 | `backend/acceptance/m1/t03_quality_test.go` `TestT03` / `TestT03BaselineUsable`（四维切换拒绝；1000/700/200） | **通过** |
| T04 P04 | 混合预热失败回收、分离线仅 D 扩容、联合验收更新供给 | M1 回归 | `backend/acceptance/m1/t04_production_test.go` `TestT04MixedPreheatRollback` / `TestT04SplitScaleAndCommission`（D 1→3 保留 P=1） | **通过** |
| T05 P04 | KV 饱和 / D 不健康联合瓶颈 | M1 回归 | `backend/acceptance/m1/t05_capacity_test.go` `TestT05`（kv=150 瓶颈；D 不健康可售 0/0） | **通过** |
| T06 P06 | 跨 SKU 并发争抢最后单元 | M2 回归（`-race`） | `backend/acceptance/m2/m2_tracks_test.go` `TestT06CrossSKUAtomicLockLastUnit`（8 并发仅 1 次 201/7 次 `CAPACITY_CONFLICT`；重放原结果） | **通过** |
| T07 P06 | 相邻窗口不冲突、跨维护窗口报具体时段 | M2 回归 | `backend/acceptance/m2/m2_tracks_test.go` `TestT07AdjacentWindowsAndMaintenance` | **通过** |
| T08 P02/P08 | 命中 70%→40% 未命中升至 30k、保供动作、无风险费/降保障 | M2 回归 | `backend/acceptance/m2/m2_tracks_test.go` `TestT08LowHitStress`（Miss 15000→30000；无 surcharge/riskFee） | **通过** |
| T09 P05/P08 | 指定模型失效不换模型、智能商品可切换记录依据 | M3 回归 | `backend/acceptance/m3/m3_tracks_test.go` `TestT09DesignatedNoFallbackAndSmartSwitch` | **通过** |
| T10 P08 | 借用时限内收回、无法及时收回禁止借用、专属禁借 | M3 回归 | `backend/acceptance/m3/m3_tracks_test.go` `TestT10BorrowReclaimAndDedicatedNoLend` | **通过** |
| T11 P07/P09 | 流式中断不重复输出/扣费、未知用量挂账、成本追到尝试 | M3 回归 | `backend/acceptance/m3/m3_tracks_test.go` `TestT11StreamingInterruptAndIdempotentReplay`（`source=pending`；Requests/Charges 恒 1） | **通过** |
| T12 P07 | 批量重启、重试失败行、取消余行、按权限下载 | M3 回归 + M5 `/api/v2/batches` 覆盖矩阵 | `backend/acceptance/m3/m3_tracks_test.go` `TestT12BatchRestartRetryCancelPermission`；`backend/acceptance/m5/m5_batches_test.go` `TestM5V2BatchSurfaceCoverageMatrix`（submit 202/幂等同 taskRows；rows/output 授权 200、stranger 拒绝；retry 200；cancel 路由存在；缺 Idem 422） | **通过** |
| T13 P05/P09 | 金标账单 0.062 / 谷时八折 0.0248 / 固定价不叠折 / 跨午夜 | M3 回归 | `backend/acceptance/m3/m3_tracks_test.go` `TestT13GoldenBillTimeBandDiscount`（0.0248）/ `TestT13CrossMidnightPureFunction`；集成复核（§10）：`pricing.Service.resolve` 已设 `EndAt` 与 `PackageCover`，`TestD2*` 通过 | **通过**（集成复核已接线） |
| T14 P09 | 100k 保底净消费 65k+保障费 8k → 补差 35k/应收 108k；重关幂等 | M4 回归 + M5 企业月结 | `backend/acceptance/m4/m4_tracks_test.go` `TestT14CloseAndRecloseIdempotent`（65000/35000/8000/108000；floorTopUp 恒 1）；浏览器 `M4-M5-browser.md` §4 同金标 | **通过** |
| T15 P10 | 300 元权重 2:1 分摊 200/100、重复导入无新增、守恒+底座一致 | M4 回归 | `backend/acceptance/m4/m4_tracks_test.go` `TestT15AllocationDedupConservationAndBaseMatch`（deduplicated；balanced/residual=0；baseCharges=300/matchesBase） | **通过** |
| T16 P10 | 零产量/闲置保留、失败损耗保留；P/D 跨机型分摊、销售调岗历史归属 | M4 回归 | `backend/acceptance/m4/m4_tracks_test.go` `TestT16ZeroVolumeUnitCostEmptyAndIdleRetention` / `TestT16FailureLossRetention`（零产量 unitCost 空、idle 500 保留、failureLoss 120 保留）；**P/D 分离线/混合线分摊（D1）与销售调岗/产线改名历史归属快照（D2）未实现** | **部分覆盖**（D1/D2 缺口） |
| T17 P11 | 跨工厂/租户/部门/导出/SSE/下载隔离、撤销即时生效、日志无密钥正文 | M0 回归 + M5 角色撤销抽验 + 浏览器 | `backend/acceptance/m0/m0_t17_identity_test.go` `TestT17`（17 子项）；`backend/acceptance/m5/m5_t01_t20_mapping_test.go` `TestM5T17RoleRevocationSpotCheck`（撤销 `account.read` 后 403；admin 无隐式财务权）；`docs/v2/acceptance/browser/M0-M1-browser.md`/`M2-browser.md`/`M3-browser.md` | **通过**（自动化；浏览器引用既有证据） |
| T18 P11 | 价格定时发布留痕、越权折扣拒绝无审批任务 | M0 回归 + M3 回归 | `backend/acceptance/m0/m0_t18_perm_test.go` `TestT18`（5）；`backend/acceptance/m3/m3_tracks_test.go` `TestT18ScheduledPublishAndDiscountAuthz` | **通过** |
| T19 P07/P09 | 开放充值调用、内部成本中心消费、企业月结；账户独立/内部抵消/可追踪 | M3/M4 回归 + M5 三渠道全链路 + 真实 Charge→月结 | `backend/acceptance/m5/m5_channels_test.go` `TestM5ThreeChannelsEndToEnd`：open 充值 500→余额 1500、`/v1` 扣费 10→1490，ledger recharge/hold/debit/release、usage/charges HTTP 可读；internal 预算 1000→990、`internalEliminated=-10` 进对账与利润；enterprise 真实 Charge 10→净消费 10/补差 99990/应收 100000、现金 90000+预付款核销 10000→未结 0、核销单落库、重关幂等；三账户互不影响；`TestM5InternalBudgetInsufficient`（预算 0.01 → 402 无扣费）；外部 M3 `TestT19ThreeChannelAccounts`、M4 `TestT19Full*` 同时复跑通过 | **通过**（后端自动化；浏览器仅账户列表只读，见 §6 B1） |
| T20 全域 | 损坏快照/写盘失败/重复乱序事件/旧库只读/apply 拒绝 | M0 回归 + M5 抽验 | `backend/acceptance/m0/m0_t20_transaction_test.go` `TestT20`（13 子项/15 结果）；`backend/acceptance/m5/m5_t01_t20_mapping_test.go` `TestM5T20CrashRecoveryAndLegacyReadOnlySpotCheck`（第二写者拒启；BeforeAppend 失败不报成功；AfterSync 不确定拒写+重开恢复+幂等重放+冲突；坏双快照+残尾隔离≥3 且恢复 committed、日志尾修复；重复事件拒绝；legacy `store.Open` → `ErrLegacy` 源树 sha256 不变；`migration.Run(apply)` 拒绝「禁止 apply」且不建输出） | **通过** |

**汇总：T01–T20 共 20 项 — 19 项通过、1 项部分覆盖（T16，因 D1/D2 缺口）；无自动化失败。**

## 3. M5 新代码独立验收（覆盖矩阵）

### 3.1 `/v1/embeddings` 统一链路全步骤（`m5_embeddings_test.go`）

| 步骤 | 断言（真实 HTTP + M3 状态） | 用例 |
|---|---|---|
| Key 鉴权 | 缺失/无效 Key → 401，0 Request/Usage/Charge/Ledger | `TestM5EmbeddingsRejectionGates/key_auth` |
| 准入（ServiceItem/合同终止） | 合同 terminated + ServiceItem superseded + Entitlement/Quota expired → 403 `service_item_unavailable`，无幽灵消费 | `TestM5EmbeddingsRejectionGates/terminated_service_item_403` |
| 账户预算 Hold | 余额 0 → 402，Request/Usage/Charge 均不落（事务回滚） | `TestM5EmbeddingsRejectionGates/budget_insufficient_402` |
| 路由/上游/Usage | 200；`X-Request-Id`/`X-Token-Factory-Upstream: m3`；OpenAI embeddings 形态（list/embedding 16 维/`prompt_tokens=total_tokens`）；RouteDecision + Attempt + Usage measured（`outputTokens=0/hitTokens=0/missTokens=input`） | `TestM5EmbeddingsFullChain` |
| Price/Charge/Debit/Release | Charge 金额精确 = 输入 tokens（费率 1e6/1e6=1，精度 2 位）；ledger 有 hold(金额=charge)/debit(金额=-charge、ChargeID=charge.BusinessKey)/release；余额 1000→994，hold 清零，available=balance | `TestM5EmbeddingsFullChain` |
| 请求级幂等 | 同 Idempotency-Key 重放 200 同 `X-Request-Id`；Request/Usage/Charge 恒 1、ledger 行数不变、余额不变 | `TestM5EmbeddingsFullChain` |
| 上游失败补偿 | 上游 FailureRate=1 → 502；无 Charge；ledger hold+release 等额；余额/可用/预占恢复原值 | `TestM5EmbeddingsUpstreamFailureReleasesHold` |

### 3.2 legacy `/v1/batches` 受理覆盖与边界（`m5_batches_test.go`）

- **覆盖**：Key 鉴权（401）；同 Idempotency-Key 稳定 ID 且单 job（重放不重复建单）；同租户 GET 200 且 `SamplePrompts` 置空/无正文泄漏；跨租户 GET → 404；模型映射 active M3 商品且服务项终止 → 403 `service_item_unavailable` 不落 job；无 active 账户 → 402；legacy 未映射模型保留旧行为（ModelName 保留入参）；响应形态 object/status/input_file_id/completion_window。
- **未覆盖边界（按设计，不虚报）**：legacy `/v1/batches` 只做受理（鉴权+准入+幂等），**不做**行级计量/扣款、取消、重试、结果下载（无行执行）。M5 断言 legacy `/v1/batches/{id}/cancel|retry|output|result` 返回 404/405，且创建批次后 M3 Usage/Charge/Ledger 均为 0。这些能力由 `/api/v2/batches` + M3 row runner 覆盖（§3.3）。

### 3.3 `/api/v2/batches` 覆盖矩阵（`TestM5V2BatchSurfaceCoverageMatrix` + M3 T12 回归）

| 能力 | 入口 | 覆盖 |
|---|---|---|
| 批量提交 / 幂等 | `POST /api/v2/batches` | ✅ 202 taskId；同 Idem 重提同 taskId；缺 Idem 422 |
| 行级状态 / 行级计量 | `GET /api/v2/batches/{id}/rows` + M3 ChainRowRunner | ✅ rows 非空；M3 T12 Submit→Run 完成 |
| 取消余行 | `POST /api/v2/batches/{id}/cancel` | ✅ M3 `TestT12` 取消 3 待执行行全 cancelled；M5 路由存在 |
| 重试失败行 | `POST /api/v2/batches/{id}/retry` | ✅ M3 `TestT12` RetryFailed no-op 不报错；M5 200 |
| 权限化下载 | `GET /api/v2/batches/{id}/output` | ✅ 授权 200；stranger 拒绝（M3 T12 + M5） |
| 越权拒绝 | 各写/读路由 | ✅ stranger submit 403；缺 Idem 422 |

### 3.4 `api/server.go` 接线

`TestM5APIServerLegacyBatchWiring` 通过真实 `api.NewServer(...).Routes()` 断言：`POST /v1/batches` 两次同 Idempotency-Key 返回同一 ID、库中仅 1 job 且 `ModelName=sku-m3`（旧 handler 为随机 ID 且写死 `Qwen3-14B`）；跨租户 GET 404；服务项终止后 POST 403。在未接线的 main 7b79713 上该用例失败（replay id 不稳定、ModelName 旧值），合并 M5 集成 checkpoint `ad42d3d`（`api/server.go` 接线 `HandleLegacyBatchCreateV1/GetV1`）后转绿。

## 4. 三渠道 / 终止 / 并发 / 恢复 证据

### 4.1 三渠道全链路（`TestM5ThreeChannelsEndToEnd`）

| 渠道 | 链路 | 关键数字 / 证据 |
|---|---|---|
| 开放平台（open） | 充值 → `/v1/chat/completions` 扣费 | 余额 1000 + 充值 500 = 1500 → 扣费 10 → 1490；ledger recharge 500 + hold/debit(-10)/release；`GET /api/v2/accounts/acct-open/ledger`、`/api/v2/usage`、`/api/v2/charges` 200；export 无密钥/Bearer/password |
| 内部成本中心（internal） | `/v1` 消费 → 预算扣减 → 内部收入抵消 | 预算 1000 → 990；ledger debit channel=internal -10；`POST /api/v2/cost-reconciliations {channel:internal}` → `internalEliminated=-10`；`GET /api/v2/profits` `internalEliminated=-10`；预算不足（0.01）→ 402 不扣费不改预算 |
| 企业月结（enterprise） | 真实 `/v1` Charge → 月结关账 → 核销/收款 → 对账 | 信用 1,000,000 → 999,990；真实 Charge 10 → close：`netConsumption=10 / floorTopUps=99990 / totalReceivable=100000`（净+补差+保障费=应收）；cash 60000 + prepayment 10000 + cash 30000 → `receivedApplied=90000 / prepaidApplied=10000 / outstanding=0`；预付款 consumed=10000/balance=0；`BalanceOffsets` 落库；重关 bill 恒 1、floorTopUp 恒 1、每请求 Charge 恒 1；enterprise 底座对账 `status=balanced`（M1 3000 vs 成本 3000）；关账不影响 open/internal 账户 |
| 账户独立 | 三账户按租户/渠道隔离 | 三账户 ledger 仅含本账户流水；跨账户无重复 businessKey；debit channel 与账户渠道一致 |

### 4.2 终止与并发变更旧保障（`TestM5TerminationAndConcurrentChangePreserveOldProtection`）

- **真实 commerce 流程**：`fillM5Contract` 经 `/api/v2` 创建客户/价格/需求/合同/版本/签署/开通；`POST /api/v2/projects` 生成 active 权益+额度。
- **并发变更失败保留旧保障**：2 并发超容 change（150000/30000）均失败（409）；`CurrentVersionID` 不变；ServiceItem 仍 active；Entitlement/Quota 仍 active；`/v1` 继续 200 受理。
- **真实终止**：`POST /api/v2/contracts/{id}/terminate` 200 → Contract terminated、ServiceItem superseded、Entitlement/Quota expired；随后 `/v1/chat/completions`、`/v1/embeddings`、legacy `/v1/batches` 全部 403 `service_item_unavailable`，M3 Requests/Charges/Usages 计数不增，无幽灵批次落库。
- **M2/M4 既有证据复跑**：`TestContractRenewChangeTerminate`、`TestContractActivateConflictNoPartial`、`TestV1RejectsAfterContractTermination`、`TestV1ChargeFeedsM4CloseConservation` 全绿。

### 4.3 恢复/崩溃/旧库只读（`TestM5T20...` + M0 回归）

见 §2 T20；M0 `TestT20` 13 子项与 `TestMigration` 10 子项在 M5 基线全量复跑通过；M5 抽验覆盖写失败/AfterSync 不确定/双坏快照+残尾隔离/重复事件/第二写者/legacy 只读/apply 拒绝。

## 5. 部署契约与测试适配器核对（`m5_deploy_contract_test.go`）

| 核对项 | 结果 |
|---|---|
| 8 个 env 与 `cmd/server/main.go` 实际读取一致 | ✅ 源码提取 env 集合精确等于 `{APP_ENV, BOOTSTRAP_ADMIN_PASSWORD, DATA_FILE, ENABLE_DEMO, JWT_SECRET, OBJECT_DIR, PORT, WEB_DIST_DIR}`；`DEPLOYMENT-CONTRACT.md` 表格全部列出且含「生产必填」说明 |
| 生产拒启（真实二进制） | ✅ `APP_ENV=production + ENABLE_DEMO=true` → 退出且提示 `demo disabled`；短 `JWT_SECRET` → 退出；短 `BOOTSTRAP_ADMIN_PASSWORD` → 退出 |
| 演示禁用 / 演示模式限定 | ✅ 生产模式 `/healthz` `demo:false`；`POST /api/v1/auth/switch-demo` 非 200（禁用）；生产 fresh 启动可用 `BOOTSTRAP_ADMIN_PASSWORD` 登录 admin；仅 `APP_ENV=development && ENABLE_DEMO=true` 启动才 `demo:true`（空 secret 回退 dev） |
| 旧库只读预检拒写 | ✅ 遗留单文件 `state.json` 启动 → 退出并提示 `cmd/migrate`；源目录 sha256 树不变；不创建 `m0/`；`migration.Run(apply)` 拒绝「禁止 apply」且不建输出；`store.Open` → `ErrLegacy` |
| 备份/恢复 | ✅ `migration.Backup` 生成 `manifest.json` + 文件；`migration.Restore` 还原 `state.json` 与源逐字节一致（契约 §4.3） |
| 缺口如实标注且代码中仍为缺口 | ✅ 文档含「缺口」「无独立 `/readyz`」「无独立进程入口」「密钥引用未实现」「无外部告警通道」；`cmd/gateway`、`cmd/worker`、`cmd/analytics` 目录不存在；`api/server.go` 无 `/readyz` |

**部署/适配器缺口清单（未实现，不得写成已支持）**：

1. 独立进程入口缺失：无 `cmd/gateway` / `cmd/worker` / `cmd/analytics`；控制面/网关/Worker 仍在单进程；单写者 store 目录锁 `Flock(LOCK_EX)` 禁止同数据目录多进程，独立部署前需替换 PostgreSQL/Redis/MQ（均未引入）。
2. 无独立 `/readyz`/存活探针；`/healthz` 不探测 store 可写/待核对数。
3. 无外部告警通道；仅进程内 `log.Printf`；无运行时指标端点（待核对/事件积压/写放大不可观测）。
4. 无密钥引用/外部凭据 broker：外部凭据仅进程内可读、落盘清空；旧版原样备份（`migrate backup`）按原文件复制，备份目录访问控制/加密/密钥托管未实现（「原样备份凭据受限保存」为缺口）。
5. Mock 适配器仅代码层/测试注入：Marketplace 目录/分批/替代/缺货/计费滞后（`main.go` 空目录）、Runtime 预热/KV/D 行为、Upstream 故障/延迟/用量缺失（`M3State.MockUpstreams` 未接线）、固定时钟、CORS 按域收紧均无环境变量/API 入口。
6. 控制面快照发布→网关原子切换、在途请求固定版本、跨进程撤销 Key 立即失效无独立实现（单进程内即时生效）。
7. 无费用导入 CLI/端点模板；浏览器种子 `backend/acceptance/browser/seed` 仅测试入口、不接生产启动路径。

## 6. 浏览器 QA 证据复核（引用 `docs/v2/acceptance/browser/M4-M5-browser.md`，提交 `74b3bf6`）

- **已覆盖**：finance/tenant_finance/ops/owner 角色菜单；企业月结关账 T14 金标（65000/35000/8000/108000）+ 重关幂等；三渠道账户只读列表；发现缺陷 **finance 角色缺 `bill.read`**（`GET /api/v2/bills` 403）。
- **未覆盖 / 缺口（详见 `web/tests/m5/README.md` B1–B8）**：
  1. 三渠道全链路浏览器层（仅账户列表；无充值→调用扣费→流水/用量/费用页面、无内部预算消费、无真实 Charge 喂线企业月结）。
  2. 合同终止后 `/v1` 拒绝的浏览器层复验未录制（后端已覆盖）。
  3. 并发变更失败保留旧保障的浏览器层复验未录制（后端已覆盖）。
  4. 财务关账写链（成本导入→分摊→期间关账→末期调整）仅菜单/读端点，未逐页点击写链。
  5. 内部收入抵消在账单/利润页可见未逐页核对。
  6. 截图仅保存 `/tmp/tf-v2-browser-shots/m4-*.png` 未入库；文档未记录 traceId/Idempotency-Key/决策版本/财务差异表，轨迹不可持久复现。
  7. 浏览器证据基于 M4 `e0e972a`，未覆盖 M5 新数据面（`/v1/embeddings` 统一链路、legacy `/v1/batches`），由 M5 Go 验收覆盖。
- **缺陷 `bill.read`**：已在 M5 `TestM5FinanceRoleCanBeGrantedBillRead` 复现（7b79713 上 `POST /api/v2/role-grants` finance+bill.read → 422「该角色不可授此动作」）；集成 checkpoint `ad42d3d` 修复 `identity/roles.go` finance 补 `bill.read` 后该用例转绿（`TestM5FinanceRoleCanBeGrantedBillRead` PASS）。

## 7. 延迟与写路径（50ms 结论单列）

### 7.1 50ms 附加延迟目标结论（单列）

**结论：网关附加延迟 P95 ≤ 50ms 目标未达标。** 主判定口径（非流式单飞、上游 0ms、N=500）：报告记录 **p50 217ms / p95 465ms / p99 607ms**，p95 约为 50ms 预算的 **9.3 倍**；根因：每请求两阶段合并提交（accept+settle，无法合并）每次仍 2×全量 State marshal + 1 次 journal fsync（macOS F_FULLFSYNC），且开销随累计状态线性增长、单写者串行。并发 8/32 附加 p95 恶化到 4.8s/21.0s；流式（N=200）附加 p50 115ms/p95 207ms；**批量行提交 p50 16ms/p95 32.1ms 达标**。达标项与未达标项分开陈述，不以批量行达标掩盖 `/v1` 统一链路未达标。

### 7.2 原 241.6ms 端到端口径保留

M3 集成证据 `docs/v2/evidence/M3-integration.md` 的 `TestM3GatewayLatency` 记录 **p50 138.6ms / p95 241.6ms / p99 305.0ms、7.1 req/s（N=300）** 原样保留、不重跑改写；M5-P 新口径（上游耗时 / 端到端 / 网关附加分离）与之分开呈现，`TestM5LatencyEvidenceConsistency` 校验两份证据均含 241.6ms 记录、50ms 结论单列、上游 0/50/200ms 注入、单飞/流式/并发/批量行测试源存在。M5-P 报告数字：上游 0ms p50 0.6µs、50ms p50 50.93ms、200ms p50 201.04ms（注入精确）；非流式 200ms 端到端 311.0/388.7/554.7ms，附加 110.0/187.6/353.2ms；并发 8 端到端 1777/4825/5400ms，并发 32 6976/20999/21309ms。

### 7.3 本轮复跑（非 `-race`，本机）

本轮在 checkpoint `ad42d3d`（非 `-race`，Apple Silicon 单机，`t.TempDir()`）复跑 `TestM5Latency` 选段（上游 0/50/200ms、非流式单飞 0ms N=500、流式 0ms N=200、批量行 N=1000）：

| 场景 | 本轮复跑 | M5-P 报告（`f6f2074`） | 判定 |
|---|---|---|---|
| 上游注入 0ms / 50ms / 200ms（p50） | 500ns / 51.05ms / 201.06ms | 0.6µs / 50.93ms / 201.04ms | 注入精确、上游与链路可分离 |
| 非流式单飞 0ms 端到端=附加（N=500） | p50 209.7 / p95 440.2 / p99 636.9ms；均值附加 223.2ms；4.5 req/s | p50 217.0 / p95 464.9 / p99 606.7ms；均值附加 231.1ms；4.3 req/s | **p95 ≈ 8.8× 50ms 预算，未达标**（两轮同向，差异来自机器负载/N/状态增长） |
| 流式 0ms 附加（N=200） | p50 103.0 / p95 169.9 / p99 239.6ms；9.5 req/s | p50 115.0 / p95 206.8 / p99 306.0ms；8.3 req/s | **p95 ≈ 3.4× 预算，未达标** |
| 批量行提交（N=1000） | p50 14.0 / p95 20.1 / p99 34.0ms；69.1 row/s | p50 16ms / p95 32.1ms；56.2 row/s | **达标** |
| 并发 8 / 32（N=800） | 未重复跑（重负载，时间盒内引用报告） | 附加 p95 4.8s / 21.0s；吞吐 3.8 / 3.6 req/s | 报告判定：**未达标**（尾部分布爆炸） |

结论不变：**50ms 附加延迟目标未达标**，根因为两阶段提交（2×全量 State marshal + F_FULLFSYNC）与 O(累计状态)、单写者串行；批量行达标不代表 `/v1` 链路达标。原 **241.6ms** 端到端口径保留未改写。

### 7.4 写路径 delta / 批量 p95 回归（M3-W / M4）

本轮在 checkpoint `ad42d3d`（非 `-race`，N=1000，`t.TempDir()`）复跑：

| 负载 | N | journal / 每提交 | p50 | p95 | p99 | 冷启动恢复 | 判定（对照 05 §5 P95 ≤500ms / M3-W 50ms 预算） |
|---|---|---|---|---|---|---|---|
| M4 bill-close | 1000 | 1,172,838 B / 1,116.0 B | 23.96 ms | **38.97 ms** | 66.60 ms | 49.0 ms | 控制面 **达标**（优于 M4-RESULTS 记录 45.05ms） |
| M4 cost-import | 1000 | 1,387,508 B / 1,330.7 B | 26.98 ms | **44.94 ms** | 64.87 ms | 55.5 ms | 控制面 **达标**（优于 72.89ms） |
| M3-W 推理（+Request/Usage/Charge/Ledger） | 1000 | 2,121,958 B / 2,065.1 B | 42.06 ms | **73.56 ms** | 96.01 ms | 85.6 ms | 低于 M3-W 记录 87ms（-15%），但仍高于 50ms 网关附加预算 |
| M3-W 批量行（+BatchRow） | 1000 | 724,844 B / 668.0 B | 14.06 ms | **21.94 ms** | 41.05 ms | 33.6 ms | **达标**（优于 M3-W 记录 27ms） |

delta/批量 p95 回归无退化（均较 M3-W/M4 记录进一步改善）；M4 月结/成本导入走 `CommitM4` 与 M3-W delta/组提交兼容，控制面 P95 达标。

对照 05 §5 控制面 P95 ≤ 500ms：M4 bill-close / cost-import 达标（数值见上），M3-W 批量行达标、持续推理 p95 仍高于 50ms 网关预算（与 M3-W 证据一致，未回退）。

## 8. 缺陷与剩余缺口清单（如实区分）

| # | 项 | 状态 / 归属 | 证据 |
|---|---|---|---|
| D1 | P/D 分离线 / 混合线分摊（仅 bucket 归集 + sourceId 去重 + 唯一桶保证不重复） | **缺口**（M4-C costing 未实现）→ T16 部分覆盖 | `M4-RESULTS.md` §4；M5 `TestT15*`/`TestT16*` |
| D2 | 销售调岗 / 产线改名历史归属快照未实现 | **缺口**（M4-C costing）→ T16 部分覆盖 | `M4-RESULTS.md` §4 |
| D3 | `ProfitView`/`ProfitLine` 不落库、`DemandSupply` 占位（analytics 只读计算） | **缺口/冻结面允许**（M4-C analytics） | `M4-RESULTS.md` §4；M4 `TestR6Cost*` 守恒/下钻已覆盖 |
| N1 | 浏览器财务关账证据 | **部分关闭**：M4-M5-browser `74b3bf6` 覆盖月结金标/重关/账户列表；写链/三渠道/终止/并发/截图持久化仍未覆盖（B1–B8） | §6；`web/tests/m5/README.md` |
| M5-D1 | 浏览器 QA 定位：`identity` finance 角色缺 `bill.read`（可关账不可读账） | **已修复**：M5 checkpoint `ad42d3d` 在 `identity/roles.go` finance 补 `bill.read`；7b79713 上 M5 断言复现 422，checkpoint 后 `TestM5FinanceRoleCanBeGrantedBillRead` 转绿 | `backend/internal/identity/roles.go`；`M4-M5-browser.md` §5 |
| M5-G1 | 网关附加延迟 P95 465ms（目标 ≤50ms，超标 9.3×）；并发 8/32 p95 4.8s/21s | **未达标**（需常量复杂度 delta/异步 outbox/分区等后续优化，本批仅测量不改实现） | `M5-latency.md`；§7.1 |
| M5-G2 | legacy `/v1/batches` 无行级计量/取消/重试/下载 | **设计边界**（仅受理侧；行级能力在 `/api/v2/batches`，已覆盖） | §3.2/§3.3 |
| M5-G3 | 部署缺口：无独立进程入口/`readyz`/告警/密钥引用/运行时 Mock 注入/跨进程快照发布；单写者目录锁限制多进程；原样备份凭据访问控制未实现 | **缺口**（文档已如实标注，未实现） | `DEPLOYMENT-CONTRACT.md` §3.8/§4/§5/§6；`m5_deploy_contract_test.go` |
| M5-G4 | `pricing.Price` `EndAt`/套餐字段接线 | **集成复核已关闭**：`pricing/service.go` `resolve()` 设 `cfg.EndAt = in.EndAt` 并调用 `PackageCover`；`gateway/{m3,m3_phase,m3_embed}.go` 传 `EndAt`/`AccountID`；`m3integ` `TestD2ResolveCrossMidnightAndPackage` / `TestD2EndToEndCrossMidnightAndPackageViaV1` 在 final main PASS。QA 继承的 `M3-RESULTS` D2 旧残余已被 M3 集成 2c 关闭 | §10；`backend/internal/pricing/service.go` |
| M5-G5 | 浏览器截图 `/tmp` 未入库、无 traceId/Idempotency-Key/决策版本记录 | **证据缺口** | `M4-M5-browser.md` §7 |
| M5-G6 | 本 QA worktree 缺 `node_modules`，`npm run build` 无法执行（`tsc: command not found`） | **集成已关闭**：final main 复跑 `npm install && npm run build` PASS（70 modules，JS 669.05KB / gzip 172.24KB） | §10；集成复跑 |
| M5-G7 | `/v1/embeddings` 未命中 M3 商品时回退 legacy 路径未在 M5 新增独立断言 | **残余覆盖缺口**（代码保留回退；既有 legacy 回归覆盖 M0–M2 行为） | `gateway/m3_embed.go`；M5 `m5_embeddings_test.go` |

> 说明：未发现导致 T01–T20 业务验收失败的新增实现缺陷；M5-D1 已在集成 checkpoint 修复并复验；M5-G1 为已知性能未达标，本批不将其写成已达标。

## 9. 证据索引

| 证据 | 路径 |
|---|---|
| M5 验收测试 | `backend/acceptance/m5/*.go`（`doc.go`、`helpers_test.go`、`m5_embeddings_test.go`、`m5_batches_test.go`、`m5_channels_test.go`、`m5_termination_test.go`、`m5_t01_t20_mapping_test.go`、`m5_identity_role_test.go`、`m5_deploy_contract_test.go`、`m5_latency_evidence_test.go`） |
| M5 结果 / 报告 | `docs/v2/acceptance/m5/M5-RESULTS.md`、`docs/v2/M5-ACCEPTANCE-REPORT.md`、`docs/v2/acceptance/m5/README.md` |
| 浏览器复核 | `web/tests/m5/README.md`、`docs/v2/acceptance/browser/M4-M5-browser.md`（`74b3bf6`） |
| 延迟 / 写路径 | `docs/v2/evidence/M5-latency.md`（`f6f2074`）、`backend/acceptance/perf/m5_latency_test.go`、`docs/v2/evidence/M3-W-write-path.md`、`M4-RESULTS.md` §3 |
| 部署契约 / 模板 | `docs/v2/DEPLOYMENT-CONTRACT.md`（`cd1f83c`）、`deploy/**` |
| 前序回归 | `docs/v2/acceptance/{m0,m1,m2,m3,m4}/M*-RESULTS.md`、`docs/v2/evidence/M3-integration.md`、`M4-integration.md` |
| 本轮日志（不入库） | `/tmp/m5qa/m0.log`、`m1.log`、`m2.log`、`m3.log`、`m4.log`、`m4-writepath.log`、`m3-writepath.log`、`m5-perf-selected.log`、`web-build.log` |

## 10. 集成终稿补记（final main）

- QA 最终 `dd21888a49fd975c24d8cfdba4440aaec787a4ea` 已并入 main（merge `5f67611`）；final main HEAD 为本节所在的本地提交（未推送）。QA 在基线 `ad42d3d` 的原始运行记录保留；以下为集成在 merge 后 final main 的独立复跑：
  - `go build ./... && go vet ./... && go vet -tags=m5 ./acceptance/m5/...`：clean；
  - `go test -count=1 ./...` 与 `go test -race -count=1 ./...`：全部包 ok，0 失败（-race 下 store 54.3s）；
  - `go test -race -count=1 -tags=m5 ./acceptance/m5/...`：**17 测试函数 / 23 叶 / 0 fail / 0 skip（20.0s）**；
  - `m0` PASS 123.7s、`m1` PASS 179.0s、`m2` PASS 11.7s、`m3` PASS 10.6s、`m4` PASS 12.5s（32 顶层函数 + 22 子测试，0 fail / 0 skip）；
  - `m3integ` 定向 `-race`：`TestD2ResolveCrossMidnightAndPackage`、`TestD2EndToEndCrossMidnightAndPackageViaV1`、`TestV1EmbeddingsUnifiedChain`、`TestV1EmbeddingsBudgetAndTermination`、`TestLegacyBatchUnifiedAdmissionAndIsolation` 全 PASS（3.3s）；
  - `cd web && npm install && npm run build`：**PASS（70 modules，JS 669.05KB / gzip 172.24KB）**，关闭 M5-G6。
- **pricing D2 事实更正**：final main 中 `pricing.Service.resolve` 已把 `EndAt` 写入 `Config` 并通过 `PackageCover` 填充 `PackageRemaining`；`gateway` 三处调用均传 `EndAt`/`AccountID`，`TestD2*` 通过；M5-G4 / T13 旧注记系继承 M3 QA `M3-RESULTS` 旧残余，M3 集成 2c 已关闭，**当前非缺口**。
- 50ms 附加延迟未达标与 241.6ms 原口径保留、T16 部分覆盖（D1/D2）、浏览器 B1–B8、部署缺口、legacy batches 行级边界等其余缺口不变，详见 `docs/v2/evidence/M5-integration.md`。