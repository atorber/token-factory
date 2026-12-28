# M5 验收结果（联验批次：T01–T20 全矩阵 + 三渠道 + T16 收口 + 部署契约 + 延迟结论）

验收基线：**M5 收口集成 checkpoint main `10918b7`（`10918b75a46a99e8b019e6bdd7a0040a33fb715b`）**。该基线在 QA 首批最终验收 `dd21888`（基线 `ad42d3d`）之上无冲突合入：M5-T16 收口 `2eb6719`（merge `e72b9ea`）、延迟优化 `2dc5784`（merge `87501a4`）、M4-UI 解析修复 `ff0701f`（merge `bf0a2a3`）、浏览器 M5 证据 `19cc6a3`（merge `281e9e7`）、部署/legacy 边界 `5f622f5`（merge `c25bccc`）。QA 分支 `atorber/tf-v2-m5-qa`。环境：macOS 26.6.2 · Apple Silicon (darwin/arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3。

本轮 QA 最终复验仅修改 QA 独占目录（`backend/acceptance/m5/**`、`web/tests/m5/**`、`docs/v2/acceptance/m5/**`、`docs/v2/M5-ACCEPTANCE-REPORT.md`、`docs/v2/QA-PLAN.md`）与 QA 分支：**不改生产代码、不推送远端、不删除 worktree、不读写仓库 `data/`**（全部 `t.TempDir()` / 临时副本）；M5 测试**真实断言、0 永久 skip**。

## 1. 运行入口与结果（最终基线 `10918b7`）

```bash
cd backend
go build ./... && go vet ./...                                        # clean
go vet -tags=m5 ./acceptance/m5/...                                   # clean
go test -race -count=1 -tags=m5 ./acceptance/m5/...                   # M5 全量（含 T16 收口）
go test -count=1 ./... && go test -race -count=1 ./...                # module-wide
go test -race -count=1 -tags=m0 ./acceptance/m0/...                   # M0 回归（T17/T20）
go test -race -count=1 -tags=m1 ./acceptance/m1/...                   # M1 回归（T02–T05）
go test -race -count=1 -tags=m2 ./acceptance/m2/...                   # M2 回归（T01/T06–T08）
go test -race -count=1 -tags=m3 ./acceptance/m3/...                   # M3 回归（T09–T13/T18/T19）
go test -race -count=1 -tags=m4 ./acceptance/m4/...                   # M4 回归（T14–T16/T19）
go test -race -count=1 -tags=m5 ./acceptance/m5/... -run TestM5T16 -v # T16 收口定向
cd ../web && npm run build                                            # 前端构建（见下）
cd tests/browser && node run-m5.mjs                                   # M5 浏览器矩阵（55/55，集成复核）
```

| 套件 | 结果（基线 `10918b7`，本轮 QA 复验） |
|---|---|
| `go build ./...` + `go vet ./...` + `go vet -tags=m5 ./acceptance/m5/...` | **clean（exit 0）** |
| `go test -race -count=1 -tags=m5 ./acceptance/m5/...` | **PASS · 22 测试函数 / 30 叶 / 0 失败 / 0 跳过 / 0 pending（25.6 s）**；含 T16 收口 5 函数 |
| `go test -count=1 ./...` + `go test -race -count=1 ./...` | **PASS**（模块 20 个包 ok、0 失败；-race store 35.4s） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | **PASS（62.7 s，13 测试函数）** |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | **PASS（73.8 s，23 测试函数）** |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | **PASS（9.8 s，19 测试函数）** |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | **PASS（13.7 s，23 测试函数）** |
| `go test -race -count=1 -tags=m4 ./acceptance/m4/...` | **PASS（18.6 s，-race 下 32 测试函数 / 0 fail / 0 skip）** |
| `TestM5T16*`（routing/costing/analytics 定向 + M5 黑盒） | **PASS**（M5 5 函数 6.1s；集成 `routing`/`costing` 5 函数/`analytics`/`m3integ` 定向均 PASS，见 `M5-T16-closure.md` §4/§7） |
| `cd web && npm run build` | **QA worktree 缺 `node_modules` 未执行**（`tsc: command not found`，exit 127）；**集成在 main `10918b7` 复跑 `npm install && npm run build` PASS（70 modules，JS 666.81KB / gzip 171.88KB）**，浏览器 `run-m5.mjs` **55/55 PASS** |
| 写路径（沿用 QA `ad42d3d` 非 `-race` 复跑；本轮未重跑） | M4 bill-close p95 **38.97ms** / cost-import p95 **44.94ms**；M3-W 推理 p95 **73.56ms** / 批量 p95 **21.94ms**；控制面 P95 ≤500ms 达标，delta/批量无退化 |
| 延迟（集成 main `10918b7` 非 `-race` 复测，详见 §7） | 非流式单飞 0ms 附加 p50 **88.0** / p95 **260.8** / p99 **324.7ms**（9.9 req/s）；流式 p50 45.0 / p95 70.9ms（21.0 req/s）；并发 8/32 p95 **3.0s / 11.1s**；批量行 p95 **9.16ms** 达标；**50ms 仍未达标** |

> M0–M5 全部在 `10918b7` 上复跑通过（0 失败/0 跳过、无回归）；加速来自延迟优化的 store 写路径/读取改进（m0/m1 由 ~130/188s 降至 63/74s）。

## 2. T01–T20 逐条结论（一条一行）

| ID | 需求/验收点 | M5 验收方式 / 命令 | 证据路径 / 关键数字 | 结论 |
|---|---|---|---|---|
| T01 P01/P06 | 三规格同双维需求、报价模拟只读 | M2 回归 + M5 `TestM5T01EndToEndSpotCheck` | `backend/acceptance/m2/m2_tracks_test.go`（三规格 → (50000,10000)、三情景只读）；`backend/acceptance/m5/m5_t01_t20_mapping_test.go`（simulate 前后 Quotes/Slices/Reservations 不变） | **通过** |
| T02 P02 | 部分交付/无基线替代/待测量试租/认证重算 | M1 回归 `TestT02` | `backend/acceptance/m1/t02_supply_test.go`（BatchPlan [4,4]；trial→rent；替代不改需求） | **通过** |
| T03 P03 | 精度/机型/引擎切换旧基线失效、新报告 I/H/O | M1 回归 `TestT03`/`TestT03BaselineUsable` | `backend/acceptance/m1/t03_quality_test.go`（四维切换拒绝；1000/700/200） | **通过** |
| T04 P04 | 混合预热失败回收、分离线 D 扩容、联合验收更新供给 | M1 回归 `TestT04*` | `backend/acceptance/m1/t04_production_test.go`（D 1→3 保留 P=1；供给更新） | **通过** |
| T05 P04 | KV 饱和 / D 不健康联合瓶颈 | M1 回归 `TestT05` | `backend/acceptance/m1/t05_capacity_test.go`（kv=150 瓶颈；D 不健康可售 0/0） | **通过** |
| T06 P06 | 跨 SKU 并发争抢最后单元 | M2 回归（`-race`）`TestT06` | `backend/acceptance/m2/m2_tracks_test.go`（8 并发仅 1 成功/7 `CAPACITY_CONFLICT`；重放原结果；无部分占用） | **通过** |
| T07 P06 | 相邻窗口不冲突、维护缺口具体时段 | M2 回归 `TestT07` | `backend/acceptance/m2/m2_tracks_test.go`（相邻成功；维护窗 409 带 start/end/shortfall） | **通过** |
| T08 P02/P08 | 命中 70%→40%、未命中升至 30k、保供动作、无风险费/降保障 | M2 回归 `TestT08` | `backend/acceptance/m2/m2_tracks_test.go`（Miss 15000→30000；无 surcharge/riskFee） | **通过** |
| T09 P05/P08 | 指定不换模型、智能可切换记录依据 | M3 回归 `TestT09` | `backend/acceptance/m3/m3_tracks_test.go`（Candidates/Exclusions 依据） | **通过** |
| T10 P08 | 借用时限内收回、不可及时收回禁止借用、专属禁借 | M3 回归 `TestT10` | `backend/acceptance/m3/m3_tracks_test.go`（ReclaimableBy 校验；专属排除） | **通过** |
| T11 P07/P09 | 流式中断不重复输出/扣费、未知用量挂账、成本追尝试 | M3 回归 `TestT11` | `backend/acceptance/m3/m3_tracks_test.go`（PartialDelivered+Failed；`source=pending`；Requests/Charges 恒 1） | **通过** |
| T12 P07 | 批量重启/重试失败行/取消余行/按权限下载 | M3 回归 `TestT12` + M5 `/api/v2/batches` 矩阵 | `backend/acceptance/m3/m3_tracks_test.go`；`backend/acceptance/m5/m5_batches_test.go` `TestM5V2BatchSurfaceCoverageMatrix`（submit 202/幂等、rows、output 授权 200/stranger 拒、retry 200、cancel 路由、缺 Idem 422） | **通过** |
| T13 P05/P09 | 金标 0.062 / 谷时八折 0.0248 / 固定价不叠折 / 跨午夜 | M3 回归 `TestT13*` | `backend/acceptance/m3/m3_tracks_test.go`（0.0248 精确；跨午夜纯函数拆两段）；集成复核 `pricing.Service.resolve` 已设 `EndAt` 与 `PackageCover`，`m3integ` `TestD2*` 通过 | **通过** |
| T14 P09 | 100k 保底净 65k+保障费 8k → 补差 35k/应收 108k；重关幂等 | M4 回归 `TestT14` + M5 企业月结 + 浏览器 M5 | `backend/acceptance/m4/m4_tracks_test.go`（65000/35000/8000/108000）；`m5_channels_test.go` 真实 Charge→close 守恒；`M5-browser.md` B4 同金标（截图 `M5-finance-bill-amounts.jpg`/`M5-tf-ent-bill-amounts.jpg`） | **通过** |
| T15 P10 | 300 元权重 2:1 分摊 200/100、重复导入无新增、守恒+底座一致 | M4 回归 `TestT15*` + M5 浏览器 B5 | `backend/acceptance/m4/m4_tracks_test.go`（200/100、deduplicated、balanced/residual=0、baseCharges=300/matchesBase）；`M5-browser.md` B5 3000→2000/1000 同口径 | **通过** |
| T16 P10 | 零产量/闲置、失败重试成本保留；P/D/传输分池与混合线权重；受理快照与调岗/改名历史归属 | M4 回归 + **M5 `TestM5T16*` 收口新断言（5 函数/6.1s）** + 内部定向（routing/costing/analytics/m3integ） | `backend/acceptance/m5/m5_t16_closure_test.go`（见 §2.1 数字）；`backend/acceptance/m4/m4_tracks_test.go`（零产量/失败损耗）；`M5-T16-closure.md` | **通过**（D1/D2 关闭；D3 落库仍列为剩余缺口，不属 T16 守恒/归属验收项） |
| T17 P11 | 跨厂/租户/部门/导出/SSE/下载隔离、撤销即时、日志无密钥正文 | M0 回归 `TestT17` + M5 `TestM5T17RoleRevocationSpotCheck` + 浏览器 | `backend/acceptance/m0/m0_t17_identity_test.go`（17 子项）；`m5_t01_t20_mapping_test.go`（撤销 `account.read` → 403；admin 无隐式财务权）；`browser/M0-M1/M2/M3-browser.md` | **通过** |
| T18 P11 | 价格定时发布留痕、越权折扣拒绝无审批任务 | M0 回归 `TestT18` + M3 回归 `TestT18` | `backend/acceptance/m0/m0_t18_perm_test.go`（5）；`backend/acceptance/m3/m3_tracks_test.go` | **通过** |
| T19 P07/P09 | 开放充值调用、内部成本中心消费、企业月结；账户独立/内部抵消/可追踪 | M3/M4 回归 + M5 三渠道 E2E + M5 浏览器 B1/B4/B6 | `backend/acceptance/m5/m5_channels_test.go`（open 1500→1490、ledger/usage/charges；internal 1000→990、`internalEliminated=-10`；enterprise 真实 Charge 10→补差 99990/应收 100000、核销+收款→未结 0、账户独立；`TestM5InternalBudgetInsufficient` 402）；`M5-browser.md` B1/B4/B6（截图入库） | **通过** |
| T20 全域 | 损坏快照/写盘失败/重复乱序事件/旧库只读/apply 拒绝 | M0 回归 `TestT20` + M5 `TestM5T20...` | `backend/acceptance/m0/m0_t20_transaction_test.go`（13 子项）；`m5_t01_t20_mapping_test.go`（第二写者拒启、失败不报成功、AfterSync 恢复+幂等+冲突、坏双快照+残尾隔离≥3、重复事件拒绝、legacy `ErrLegacy` 源 sha256 不变、apply 拒绝「禁止 apply」无输出） | **通过** |

**最终统计：T01–T20 共 20 项 — 20 项通过、0 项部分、0 项业务缺口失败。** D3（ProfitView/ProfitLine 不落库）、50ms 延迟未达标、部署首期外项、后端独立列表端点缺失、浏览器 B8 无 UI/B5 表单未逐按钮、M5-G7 等为矩阵外剩余缺口，逐项列于 §8，不写成已支持。

### 2.1 T16 收口新断言与数字（`m5_t16_closure_test.go`，真实 main 实现 + 真实 HTTP）

| 验收点 | 断言 / 数字 | 用例 |
|---|---|---|
| 分离线 P/D/传输独立归集 + 守恒 | 导入 P 300 / D 150 / transport 60 / failureLoss 120 → 分配 3 个池（`stageRole` p/d/transport，金额 300/150/60），6 条分摊（3 池 × 2 请求），权重 r1=5 / r2=1（Σ6）→ r1 425 / r2 85、合计 510；`conservation` `balanced=true, residual=0, allocated=510, otherBuckets=120, total=630`；每条费用仅入一池；3 个不同 poolId | `TestM5T16SplitLinePoolsConservationAndFailureRetention` |
| 失败损耗与失败尝试成本保留 | `failureLoss` 120 状态保持 imported 不进入生产池；关账后仍在；费用期间 `unitCost = 510/3 = 170`；无末期调整；上游失败（502）时 `Attempt.Outcome=failed`、`Attempt.Cost` 保留非 0（10.00）、无 Charge、实例/线/组归属保留 | 同上 + `TestM5T16FailedAttemptCostRetained` |
| 混合线 QA 权重 factorA/B/C | 规则 factorA/B/C=2/4/8，r1 (miss1,hit1) w=1×2+1×4=6、r2(hit1) w=4 → 分摊 180/120；`RequestCostWeights.weightSource=qaCalibrated` | `TestM5T16MixedLineWeightsAndEngineActual/qa_calibrated_factors` |
| 混合线引擎实际消耗优先 | 提供 `actualConsumed` 3/1 时覆盖公式（factor 100/100/100）→ 225/75；`weightSource=engineActual`、`ActualConsumed=3/1`；负值 `actualConsumed=-1` → 422 | `TestM5T16MixedLineWeightsAndEngineActual/engine_actual_precedence` + `/negative_actual_consumed_rejected` |
| 受理快照固化（sales/线/资源/机型/拓扑） | 真实 `/v1/embeddings` 受理：`salesId=sales-old`、`customerId=cust-1`、`contractId=c-1`、`channel=open`、`lineId=line-a`、`lineName=old-line`、`resourceGroupId=rg-p`、`resourceGroupRole=p`、`resourceBatchId=DEL-1`、`machineModel=m-p`、`topology=split`、`policyVersion≠空`；Attempt `InstanceID=inst-1`、Line/Group 齐备 | `TestM5T16SnapshotFrozenAndHistoricalAttribution` |
| 调岗/改名/改机型历史归属不变 | 改名调岗（`SalesID=sales-new`、Line `new-line`、rg-p `m-p-new`）后旧 Request 保持原值、新 Request 取新值；后续二次变更为 `sales-final/final-line/m-p-final`，已固化 CostPoolAllocation（old 200 / new 100，snapshot 仍 old/new）与 Request 均不变；`/api/v2/profits/drill`：sales old 200/new 100（无 sales-final）、line old-line 200/new-line 100、machine m-p 200/m-p-new 100、topology split 300、stageRole mixed 300，各维度行合计=工厂总额 300、totals revenue 900；收入按 L3 比例 600/300 | 同上 |
| 旧数据缺快照归 unallocated/unknown 不回填 | 当前配置为 `sales-current/current-line/m-p-current`，旧 Request 无快照 → 分摊快照全部空串（非当前配置）；旧 CostEntry 无快照保持空；`drill` sales/line/machine/topology/stageRole 均落 `unallocated` 行（`unallocated=true`，l3=300），无当前配置行出现在旧数据 | `TestM5T16OldDataUnknownAndZeroVolumeUnitCost` |
| 新导入快照捕获与冻结 | 新导入给 `resourceGroupId=rg-p` 无显式快照字段 → 捕获 `stageRole=p, lineId=line-a, lineName=current-line, machineModel=m-p-current, topology=split, resourceBatchId=DEL-1`；随后改名/改机型后持久化条目不变 | 同上 |
| 零产量单位成本空但费用归属 | 权重输出 tokens=0 → `close` `unitCost=""`；关账后旧生产 300 仍在 `unallocated`、idle 40 仍归属 `current-line`（`drill` line 行：`current-line` 40 + `unallocated` 300，totals l3=340）；条目金额/桶不变 | 同上 |
| D3（不计入 T16 通过、列剩余缺口） | `ProfitView`/`ProfitLine` 仍不写入 `M4State`（`/api/v2/profits` 查询时计算），`DemandSupply` 保持冻结占位；`M5-T16-closure.md` §3/§6 明确登记 | 文档/代码核对 |

## 3. M5 新代码独立验收（覆盖矩阵）

### 3.1 `/v1/embeddings` 统一链路全步骤（`m5_embeddings_test.go`）

| 步骤 | 断言 | 用例 |
|---|---|---|
| Key 鉴权 | 缺失/无效 Key → 401，0 Request/Usage/Charge/Ledger | `TestM5EmbeddingsRejectionGates/key_auth` |
| 准入/合同终止 | 合同 terminated + ServiceItem superseded + Entitlement/Quota expired → 403 `service_item_unavailable`，无幽灵消费 | `.../terminated_service_item_403` |
| 账户预算 Hold | 余额 0 → 402，Request/Usage/Charge 不落 | `.../budget_insufficient_402` |
| 路由/上游/Usage | 200；`X-Token-Factory-Upstream: m3`；OpenAI embeddings 形态；RouteDecision/Attempt/Usage measured（input-only，output=0/hit=0） | `TestM5EmbeddingsFullChain` |
| Price/Charge/Debit/Release | Charge 金额=输入 tokens（费率 1）；ledger hold/debit(-charge, ChargeID=BusinessKey)/release；余额 1000→994、hold 清零、available=balance | 同上 |
| 幂等重放 | 同 Idempotency-Key 200 同 X-Request-Id；Request/Usage/Charge 恒 1、ledger 行数不变、余额不变 | 同上 |
| 上游失败补偿 | FailureRate=1 → 502、无 Charge、hold/release 等额、余额/可用/预占恢复 | `TestM5EmbeddingsUpstreamFailureReleasesHold` |

### 3.2 legacy `/v1/batches` 受理侧边界与 `/api/v2/batches` 行级覆盖（`m5_batches_test.go`）

- **受理侧（L1）**：Key 401；Idempotency-Key 稳定 ID 单 job；同租户 GET 200 且 `SamplePrompts` 置空/无正文；跨租户 404；终止 403 `service_item_unavailable`；无账户 402；未映射 M3 模型保留 legacy 行为；**不落 Usage/Charge/Ledger**，`/v1/batches/{id}/cancel|retry|output|result` 404/405。
- **行级能力（L2，`/api/v2/batches` 归属）**：`TestM5V2BatchSurfaceCoverageMatrix` + M3 `TestT12BatchRestartRetryCancelPermission`：POST 202/幂等/缺 Idem 422；rows；cancel（取消 3 待执行行）；retry（no-op 200）；output 权限下载（授权 200 / stranger 拒）；stranger submit 403。
- **`api/server.go` 接线**：`TestM5APIServerLegacyBatchWiring`（真实 `api.NewServer.Routes()`）：幂等稳定 ID、`ModelName=sku-m3`（非旧 `Qwen3-14B`）、跨租户 404、终止 403。

### 3.3 T16 收口

见 §2.1（`m5_t16_closure_test.go` 5 函数覆盖 D1/D2/守恒/旧数据/零产量/失败尝试成本）。

## 4. 三渠道 / 终止 / 并发 / 恢复 证据

| 项 | 证据 | 结论 |
|---|---|---|
| 开放平台（open） | `m5_channels_test.go`：充值 500 → 余额 1500，`/v1` 扣费 10 → 1490；ledger recharge/hold/debit(-10)/release；`/accounts/{id}/ledger`、`/usage`、`/charges` 200；export 无密钥 | ✅ 通过 |
| 内部成本中心（internal） | 预算 1000→990；ledger debit channel=internal -10；`cost-reconciliations {channel:internal}` `internalEliminated=-10`；`/profits` 同；预算 0.01 调用 → 402 无扣费不改预算 | ✅ 通过 |
| 企业月结（enterprise） | 真实 Charge 10 → close：`net=10 / floorTopUps=99990 / total=100000`；现金 60000+预付款 10000+现金 30000 → `received=90000 / prepaid=10000 / outstanding=0`；`BalanceOffsets` 落库；重关幂等（bill 1、floorTopUp 1、Charge 恒 1）；enterprise 对账 balanced；三账户互不影响 | ✅ 通过 |
| 浏览器三渠道（B1/B4/B6） | `M5-browser.md`（`19cc6a3`/`281e9e7`）：open/internal/enterprise 真实 `/v1` 调用 + 账户/用量/费用/账单页渲染、真实 Charge 喂线月结 + 核销/发票/调整、内部抵消对账页可见；`run-m5.mjs` 55/55 PASS；12 张截图入库 | ✅ 通过（B5 写链经 API 非按钮表单、见 §6） |
| 终止后 `/v1` 拒绝 + 并发变更旧保障 | `m5_termination_test.go`：真实 commerce 终止后 chat/embeddings/batches 403 `service_item_unavailable` 无新 Request/Charge/Usage/批次；并发超容 change 均失败、旧版本/服务项/权益/额度保留、`/v1` 仍 200；M2 `TestContract*`/M4 `TestV1RejectsAfterContractTermination` 复跑 PASS；浏览器 B2/B3 已录制 | ✅ 通过 |
| 恢复/崩溃/旧库只读 | M0 `TestT20`/`TestMigration` 复跑 + M5 `TestM5T20...` 抽验（第二写者、写失败不成功、AfterSync 恢复+幂等、坏快照隔离、源码 sha256 不变、apply 拒绝） | ✅ 通过 |

## 5. 部署契约 / 测试适配器 / legacy 行级收口

引用 `docs/v2/DEPLOYMENT-CONTRACT.md` §7–§8 与 `docs/v2/evidence/M5-deploy-gap-closure.md`（`5f622f5`/`c25bccc`）。核对一致（`m5_deploy_contract_test.go`）：8 env 精确匹配 `cmd/server/main.go`；生产拒启（demo 非 development/短 JWT/短密码）真实二进制验证；生产 `demo:false`、`switch-demo` 非 200、仅 admin 登录；旧库只读预检（`ErrLegacy`+`cmd/migrate` 提示、源 sha256 不变、不建 `m0/`）；`apply` 拒绝且无输出；`Backup/Restore` 逐字节还原。

- **单机首期边界（`M5-deploy-gap-closure.md` §1）**：B1–B9（独立 `cmd/gateway|worker|analytics` 入口、`/readyz`、外部告警/指标、密钥引用 broker、运行时 Mock 注入、固定时钟、CORS 收紧、跨进程快照发布/撤销 Key、多进程共享单写 store）为**单机首期范围外/后续演进**，代码未实现，不宣称支持；B10–B16（备份恢复、旧库只读禁 apply、生产自检/拒启、demo 种子、性能/浏览器夹具、数据隔离）**已覆盖**。无「当阻塞」项。
- **legacy 行级映射（§2）**：L1 legacy `/v1/batches` 仅受理侧闭环（不落 Usage/Charge/Ledger）；L2 行级计量/取消/重试/权限化下载由 `/api/v2/batches` 负责（`m5_batches_test.go` 矩阵 + M3 T12）；L3 `/v1/embeddings` 统一链路全步骤覆盖。legacy `/v1/batches` 与 `/api/v2/batches` 职责不重叠。

## 6. 浏览器 / UI 证据更新（`M5-browser.md` `19cc6a3`、`281e9e7` + M4-UI `ff0701f`/`9923448`）

- **已覆盖（B1–B7）**：B1 三渠道全链路（API 写链 + 账户/用量/费用页面）；B2 终止后 `/v1/chat|embeddings|batches` 403（API + 权益页）；B3 并发变更失败旧保障（API + 旧权益 active）；B4 真实 Charge→月结/关账/核销/发票/调整 + T14 金标浏览器渲染；B5 成本导入/分摊 2000:1000/期间关账/利润接口（页面渲染；利润页 D1 已修复并重跑无报错）；B6 内部抵消对账页可见；B7 工具轨迹 `web/tests/browser/run-m5.mjs` + 12 张截图入库 `docs/v2/acceptance/browser/screenshots/M5-*.jpg`（约 860KB）+ 文档记录 Idempotency-Key/请求号/traceId（`trace-7a465b0b` 等）。
- **M4-UI 修复（`9923448`+`ff0701f`）**：`/profits`、`/profits/drill` 按单对象解析并移除不存在的 `/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations` GET；`bills/{id}` 按 `{bill,lines,offsets,payments,invoices,adjustments}` 解析、移除不存在的 `/bills/{id}/lines|payments|invoices` 与 `/bill-periods`；关账按同步 200 `{status:"completed",bill}` 处理。
- **复核结论（main `10918b7`）**：`npm install && npm run build` PASS（70 modules，666.81KB / gzip 171.88KB）；`run-m5.mjs` **55/55 PASS（0 FAIL）**；`M5-finance-profit.jpg`/`M5-owner-profit.jpg` 已替换为修复后画面；其余截图沿用分支录制。
- **仍缺 / 剩余（如实）**：
  1. **B8 部分**：终止拒绝路径已录；正向 `/v1/embeddings`、legacy `/v1/batches` 无浏览器 UI 面（数据面契约，由 Go 验收覆盖）。
  2. **B5 写链**：以真实 `/api/v2` 请求驱动 + 页面渲染验证，未逐按钮点击页面写表单。
  3. **后端独立列表端点缺失**：无 `GET /api/v2/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations` 列表端点；`GET /api/v2/bills` 仅 `period/contractId/status`，不支持 `enterpriseId` 过滤（前端已移除不存在端点的调用）。
  4. **T16 下钻维度 UI 未暴露**：后端 `/api/v2/profits/drill` 已支持 `sales/customer/channel/line/machine/topology/stageRole/contract/policy/time`，M4-UI 下钻下拉仍仅 `bucket/resourceBatch/resourceGroup`（归 UI 后续小改）。
  5. **截图/轨迹**：12 张已入库；未逐张重拍全部渠道/月结/成本/对账截图（API 断言与页面渲染在 55/55 中复验）；traceId/Idempotency-Key 已写入文档与脚本，长期证据规范可继续完善。

## 7. 延迟与写路径（50ms 结论单列；241.6ms 原口径保留）

### 7.1 50ms 附加延迟结论（单列，最终）

**结论：网关附加延迟 P95 ≤ 50ms 目标仍未达标。** 延迟优化已显著降低延迟/提升吞吐，但非流式单飞 p95 260.8ms（≈5.2× 预算）、p50 88.0ms 仍 >50ms；流式 p95 70.9ms 略高于 50ms（p50 45.0ms 已达）；并发 8/32 尾部仍高（p95 3.0s/11.1s）；**仅批量行 p95 9.16ms 达标**。不得写成已达标。

| 场景（非 `-race`，真实 store + `t.TempDir()`） | M5-P 原报告（`f6f2074`） | QA `ad42d3d` 复跑 | 优化分支 `2dc5784` | **main `10918b7` 集成复测（终稿口径）** |
|---|---|---|---|---|
| 上游注入 0 / 50 / 200ms（p50） | 0.6µs / 50.93 / 201.04ms | 500ns / 51.05 / 201.06ms | 注入精确 | **542ns / 51.05 / 201.06ms** |
| 非流式单飞 0ms 附加（N=500） | p50 217 / p95 465 / p99 607ms，4.3 req/s | 209.7 / 440.2 / 636.9ms，4.5 req/s | 70.9 / 213.4 / 274.5ms，12.3 req/s | **p50 88.0 / p95 260.8 / p99 324.7ms（mean-added 101.3ms），9.9 req/s** |
| 非流式单飞 200ms 附加（N=150） | p50 110 / p95 187.6 / p99 353.2ms | — | 68.0 / 93.9 / 160.4ms | **76.6 / 106.7 / 192.9ms** |
| 流式单飞 0ms 附加（N=200） | p50 115 / p95 207 / p99 306ms，8.3 req/s | 103.0 / 169.9 / 239.6ms，9.5 req/s | 36.9 / 57.0 / 113.1ms，25.6 req/s | **p50 45.0 / p95 70.9 / p99 135.0ms，21.0 req/s** |
| 并发 8（N=800） | p50 1777 / p95 4.8s / p99 5.4s，3.8 req/s | 未重复跑 | p50 565 / p95 2585ms，9.5 req/s | **p50 775.3ms / p95 3.006s / p99 3.093s，7.5 req/s** |
| 并发 32（N=800） | p50 6976 / p95 21.0s / p99 21.3s，3.6 req/s | 未重复跑 | p50 1986 / p95 10.125s，10.2 req/s | **p50 2.433s / p95 11.138s / p99 11.810s，8.1 req/s** |
| 批量行提交（N=1000） | p50 16 / **p95 32.1ms**，56.2 row/s | 14.0 / 20.1ms，69.1 row/s | 8.0 / **9.9ms**，125.7 row/s | **p50 8.03 / p95 9.16 / p99 10.87ms，125.1 row/s 达标** |

- 相对 M5-P 基线：非流式单飞 p50 217→88.0ms（-59%）、p95 465→260.8ms（-44%）、p99 607→324.7ms（-47%），吞吐 4.3→9.9 req/s（2.3×）；流式 p95 207→70.9ms（-66%），吞吐 8.3→21.0；并发 8 p95 4.8s→3.0s、并发 32 21.0s→11.1s；批量 p95 32.1→9.16ms。
- **残余根因**：① 每请求 2 次 durable `Sync`（fsync，本机下界 ≈8–10ms/请求）；② 剩余 O(state) 操作：`store.current()` 全量 State 解码仍 ≈8 次/请求（Read×1、PlanRoute×1、Price 复用 1×M3+1×M2、2 次提交 current）、`publish` 2×全量 encode（含凭据 live + clean）、raw-delta span 扫描与 GC；③ 4MiB 阈值 compaction 同步停顿与单写者串行、累计状态增长。
- **建议（后续，不在本批）**：(a) 凭据字段外置使 `publish` 只 encode 一次；(b) `ReadM3/ReadM2` 快照缓存/按集合解码 + 计价结果按状态版本缓存；(c) 受理/结算两段异步 outbox 解耦（会改变同步语义，需产品/架构决策）；(d) 自适应组提交窗口；(e) Linux/容器复跑（fsync/调度差异）作为验收复核环境。

### 7.2 原 241.6ms 端到端口径与 M5-P 原数据保留

- M3 集成证据 `docs/v2/evidence/M3-integration.md`：`TestM3GatewayLatency` **p50 138.6ms / p95 241.6ms / p99 305.0ms、7.1 req/s（N=300）** 原样保留不改写。
- M5-P 原证据 `docs/v2/evidence/M5-latency.md`（`f6f2074`）：非流式附加 217/465/607ms、流式 115/207/306ms、并发 4.8s/21.0s、批量 32.1ms 原数据保留不改写。
- 优化证据 `docs/v2/evidence/M5-latency-opt.md` 单列优化前后对比；`TestM5LatencyEvidenceConsistency` 校验三份证据均保留 241.6ms、50ms 结论单列、优化后数字一致。

### 7.3 写路径 delta / 批量 p95 回归

QA 在 `ad42d3d`（非 `-race`，N=1000，`t.TempDir()`）复跑：M4 bill-close p50 23.96 / **p95 38.97ms**（1,116 B/提交、冷恢复 49.0ms）、cost-import p50 26.98 / **p95 44.94ms**（1,331 B/提交、恢复 55.5ms）——控制面 P95 ≤500ms 达标；M3-W 推理 p50 42.06 / **p95 73.56ms**、批量行 p50 14.06 / **p95 21.94ms**（批量达标、推理仍高于 50ms，既有结论未回退）。main `10918b7` 集成未单独重跑写路径数值（延迟优化证据显示 store -race 54.3→33.0s、全量测试提速，无退化方向）；如需终稿写路径数字建议后续补跑留存。

## 8. 缺陷与剩余缺口清单（最终）

| # | 项 | 状态 / 归属 | 影响 / 证据 |
|---|---|---|---|
| D1 | P/D 分离线 / 混合线分摊 | **已关闭**（T16 `2eb6719`） | M5 `TestM5T16SplitLinePoolsConservationAndFailureRetention` / `TestM5T16MixedLineWeightsAndEngineActual`：分池/守恒/QA 权重/actualConsumed 优先；`M5-T16-closure.md` |
| D2 | 销售调岗 / 产线改名历史归属快照 | **已关闭**（T16 `2eb6719`） | M5 `TestM5T16SnapshotFrozenAndHistoricalAttribution` / `TestM5T16OldDataUnknownAndZeroVolumeUnitCost`：受理快照冻结、历史下钻不漂移、旧数据 unallocated 不回填 |
| D3 | `ProfitView`/`ProfitLine` 不落库、`DemandSupply` 占位 | **剩余缺口** · M4-C analytics（冻结面允许） | `/api/v2/profits` 查询时计算；守恒/下钻/抵消口径已验证；影响：经营视图非持久化、历史查询依赖当期 M4 状态重算；后续落库需经 `CommitM4` 按契约状态 upsert 并确认只读查询不发业务事件 |
| N1 | 浏览器财务关账/三渠道/终止/并发证据 | **大部分关闭**：B1–B7 覆盖（`M5-browser.md` `281e9e7`，`run-m5.mjs` 55/55 PASS，12 张截图入库）；B8 部分、B5 写链经 API 非按钮表单、下钻 UI 未暴露 T16 维度 | `M5-browser.md` §3–§6；§6 |
| M5-D1 | 浏览器定位：identity finance 缺 `bill.read` | **已修复**（`ad42d3d`） | M5 `TestM5FinanceRoleCanBeGrantedBillRead` 通过；浏览器 B5 finance `GET /bills` 200 |
| M5-G1 | 网关附加延迟 50ms 目标未达标 | **未达标**（优化后仍 p95 260.8ms ≈5.2×、流式 p95 70.9ms；并发 8/32 p95 3.0s/11.1s） | §7.1；`M5-latency-opt.md` §7；残余 fsync 下界 + O(state) 解码/encode + 单写者串行，后续建议见 §7.1 |
| M5-G2 | legacy `/v1/batches` 无行级计量/取消/重试/下载 | **设计边界**（仅受理侧 L1）；行级由 `/api/v2/batches` 承担（L2） | `M5-deploy-gap-closure.md` §2；M5 覆盖矩阵 §3.2 |
| M5-G3 | 部署/适配器缺口：独立 `cmd/gateway|worker|analytics` 入口、`/readyz`、告警/指标、密钥引用 broker、运行时 Mock 注入（`state.MockUpstreams` 未接线）、固定时钟/CORS、跨进程快照发布、多进程单写 store、原样备份凭据受限 | **单机首期范围外/后续演进**（B1–B9，契约一致，不宣称支持）；B10–B16 已覆盖 | `M5-deploy-gap-closure.md` §1；`DEPLOYMENT-CONTRACT.md` §7–§8；`m5_deploy_contract_test.go` |
| M5-G4 | `pricing.Price` `EndAt`/套餐接线 | **已关闭**（M3 集成 2c） | `pricing.Service.resolve` 设 `EndAt` + `PackageCover`；`m3integ TestD2*` 通过 |
| M5-G5 | 浏览器截图/轨迹持久化 | **已关闭/大部分完成**（B7：12 张截图入库 + `run-m5.mjs` 轨迹 + Idempotency-Key/traceId 文档记录） | 未逐张重拍全部渠道/月结/成本/对账截图；长期证据规范可继续完善 |
| M5-G6 | QA worktree 缺 `node_modules` 致 `npm run build` 未执行 | **已关闭（集成复跑）** | main `10918b7`：`npm install && npm run build` PASS 70 modules（666.81KB/gzip 171.88KB）；QA 环境未能本地复跑（exit 127） |
| M5-G7 | `/v1/embeddings` 未命中 M3 商品回退 legacy 路径未在 M5 新增独立断言 | **残余覆盖缺口**（代码保留回退；M0–M2 legacy 回归覆盖） | `gateway/m3_embed.go` |
| M5-G8 | 后端独立列表端点缺失 + `bills` `enterpriseId` 过滤 | **剩余缺口** · M4-B/UI | 无 `GET /api/v2/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations`；`GET /bills` 仅 period/contractId/status；前端已移除不存在端点调用，不影响当前页面但独立查询/过滤需求未满足 |
| M5-G9 | T16 下钻维度 UI 下拉未暴露 | **剩余缺口** · M4-UI 小改 | 后端 `/profits/drill` 已支持 sales/customer/channel/line/machine/topology/stageRole/contract/policy/time；UI 下拉仅 bucket/resourceBatch/resourceGroup |
| M5-G10 | T16 残余口径限制 | **登记风险**（不阻塞 T16 验收） | 引擎实际消耗由分摊请求 `actualConsumed` 提供（无遥测采集接口）；Request 主资源组单值（阶段归集由 CostEntry/CostPoolAllocation 承担）；`resourceBatchId` 取 M1 `Allocation.DeliveryID`；单期间分摊/关账；`/profits/drill` 成本未按 period 严格切分（沿用既有口径） |

> 未发现导致 T01–T20 业务验收失败的新增实现缺陷；D1/D2 已通过 T16 收口关闭并复验；D3、50ms 延迟未达标、部署首期外项、后端列表端点、UI 下拉、M5-G7、B5/B8 浏览器剩余项均如实登记，不写成已支持。

## 9. 证据索引

| 证据 | 路径 |
|---|---|
| M5 验收测试（含 T16 收口） | `backend/acceptance/m5/*.go`（`m5_t16_closure_test.go` 及既有 10 文件；22 测试函数 / 30 叶） |
| M5 结果 / 报告 | `docs/v2/acceptance/m5/M5-RESULTS.md`、`docs/v2/M5-ACCEPTANCE-REPORT.md`、`docs/v2/acceptance/m5/README.md` |
| T16 收口 | `docs/v2/evidence/M5-T16-closure.md`、`docs/v2/contracts/M5-T16-AMENDMENTS.md`（`2eb6719`/`e72b9ea`） |
| 延迟优化 | `docs/v2/evidence/M5-latency-opt.md`（`2dc5784`/`87501a4`）、`docs/v2/evidence/M5-latency.md`（`f6f2074`，原数据保留） |
| 浏览器 / UI | `docs/v2/acceptance/browser/M5-browser.md`（`19cc6a3`/`281e9e7`）、`screenshots/M5-*.jpg`（12 张）、`web/tests/browser/run-m5.mjs`、`web/tests/m5/README.md` |
| 部署 / legacy 边界 | `docs/v2/evidence/M5-deploy-gap-closure.md`（`5f622f5`/`c25bccc`）、`docs/v2/DEPLOYMENT-CONTRACT.md`、`deploy/**` |
| 集成记录 | `docs/v2/evidence/M5-integration.md`（含 §9 收口 checkpoint 复测数字） |
| 前序回归 | `docs/v2/acceptance/{m0,m1,m2,m3,m4}/M*-RESULTS.md`、`docs/v2/evidence/M3-integration.md`、`M4-integration.md`、`M3-W-write-path.md` |
| QA 总计划 | `docs/v2/QA-PLAN.md` §6.5 |
| 本轮日志（不入库） | `/tmp/m5qa2/*.log`（module、m0–m5、web-build） |