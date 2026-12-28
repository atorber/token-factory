# Token 工厂 V2.0 · M5 最终验收报告（联验批次）

版本 2.0 · 2026-12-28 · M5 QA / 验收负责人独立黑盒出具。详细数字与逐项断言见 [`docs/v2/acceptance/m5/M5-RESULTS.md`](acceptance/m5/M5-RESULTS.md)；本报告为最终验收结论、T01–T20 一行结论、证据索引与遗留缺口清单（沿用 QA 首批最终验收 `dd21888` 基线 `ad42d3d` 的历史记录，并按最终 main 复验更新）。

- **验收基线**：**M5 收口集成 checkpoint main `10918b7`**（`10918b75a46a99e8b019e6bdd7a0040a33fb715b`），在 QA 首批最终验收 `dd21888`（基线 `ad42d3d`，含 M4 最终 `eeb2fc6`、M5-D/A/P、浏览器 `74b3bf6`、api 接线、finance `bill.read` 修复）之上无冲突合入：**M5-T16 收口 `2eb6719`（`e72b9ea`）**、**延迟优化 `2dc5784`（`87501a4`）**、**M4-UI 修复 `ff0701f`（`bf0a2a3`）**、**浏览器 M5 证据 `19cc6a3`（`281e9e7`）**、**部署/legacy 边界 `5f622f5`（`c25bccc`）**。
- **QA 分支 / 产物**：`atorber/tf-v2-m5-qa`；本轮新增/修改仅 QA 独占目录 `backend/acceptance/m5/**`（新增 `m5_t16_closure_test.go`、扩展 `m5_latency_evidence_test.go`）、`web/tests/m5/**`、`docs/v2/acceptance/m5/**`、`docs/v2/M5-ACCEPTANCE-REPORT.md`、`docs/v2/QA-PLAN.md`。
- **约束遵守**：不改生产代码、不推送远端、不删除 worktree、不读写仓库 `data/`（全部 `t.TempDir()` / 临时副本）；未引入外部数据库/中间件。M5 验收测试**真实断言、0 永久 skip**。
- **环境**：macOS 26.6.2 · Apple Silicon (darwin/arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3。

## 1. 总判定

**自动化验收通过（PASS）：M0–M5 全量回归 0 失败/0 跳过；T01–T20 20 项全部通过（T16 D1/D2 收口关闭并新增独立黑盒断言）。仍存在已如实登记的剩余缺口与未达标项（50ms 附加延迟未达标、D3 不落库、部署首期外项、后端独立列表端点、M5-G7、B5/B8 浏览器剩余），不得据此宣称完全生产就绪。**

- M5 验收套件 `go test -race -count=1 -tags=m5 ./acceptance/m5/...`：**PASS · 22 测试函数 / 30 叶 / 0 失败 / 0 跳过 / 0 pending（25.6 s）**；新增 T16 收口 5 函数（`m5_t16_closure_test.go`）。
- M0–M4 验收在 `10918b7` 全量复跑全部 PASS，无回归（m0 62.7s / m1 73.8s / m2 9.8s / m3 13.7s / m4 18.6s）。
- **T01–T20：20 项通过、0 项部分、0 项业务缺口失败**。
- 关键结论（单列、不混写）：
  - **T16 D1/D2 已关闭**：P/D/传输独立分池 + 混合线 QA factorA/B/C 与引擎 `actualConsumed` 优先 + 跨池守恒 + failureLoss 保留；Request 受理快照（sales/线/资源/机型/拓扑/批次）冻结、调岗改名历史归属不变、旧数据缺快照归 `unallocated` 不回填、零产量 `unitCost` 空但费用归属保留。**D3（`ProfitView`/`ProfitLine` 不落库、`DemandSupply` 占位）仍为明确登记的剩余缺口**。
  - **50ms 网关附加延迟目标仍未达标**：延迟优化后 main `10918b7` 复测非流式单飞 0ms 附加 p50 88.0 / p95 260.8 / p99 324.7ms（9.9 req/s，p95 ≈5.2×预算）、流式 p50 45.0 / p95 70.9ms（21.0 req/s）、并发 8/32 p95 3.0s/11.1s；批量行 p95 9.16ms 达标。**M5-P 原数据（217/465/607ms 等）与 M3 原端到端 241.6ms（N=300）口径保留不改写**。
  - **三渠道/终止/并发**：Go E2E 与浏览器 M5 证据（`M5-browser.md`，`run-m5.mjs` 55/55 PASS，12 张截图入库）覆盖开放充值+调用扣费/流水/用量/费用、内部成本中心消费/预算/内部收入抵消、企业月结/保底补差/核销/发票/调整/对账；真实 commerce 终止后 `/v1/chat|embeddings|batches` 403 `service_item_unavailable` 无幽灵消费；并发超容变更失败保留旧版本/服务项/权益/额度。
  - **M5-A / legacy 边界**：`/v1/embeddings` 统一链路全步骤覆盖；legacy `/v1/batches` 仅受理侧（L1）闭环（无行级计量/取消/重试/下载），行级由 `/api/v2/batches` 承担（L2，已覆盖）；`api/server.go` 接线经真实 `api.NewServer` 路由断言通过。
  - **M5-D 单机首期边界**：8 env、生产拒启/演示禁用、旧库只读预检、备份恢复已覆盖；独立进程入口/`readyz`/告警/密钥引用/运行时 Mock 注入等 B1–B9 为单机首期范围外/后续演进，代码未实现，不宣称支持。

## 2. 全量回归数字（最终基线 `10918b7`，本轮 QA 复跑）

| 套件 / 命令 | 结果 |
|---|---|
| `cd backend && go build ./... && go vet ./... && go vet -tags=m5 ./acceptance/m5/...` | **clean（exit 0）** |
| `go test -race -count=1 -tags=m5 ./acceptance/m5/...` | **PASS · 22 测试函数 / 30 叶 / 0 fail / 0 skip / 0 pending（25.6 s）** |
| `go test -count=1 ./...` + `go test -race -count=1 ./...` | **PASS**（模块 20 个包 ok、0 失败；-race store 35.4s） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | **PASS（62.7 s，13 测试函数）** |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | **PASS（73.8 s，23 测试函数）** |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | **PASS（9.8 s，19 测试函数）** |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | **PASS（13.7 s，23 测试函数）** |
| `go test -race -count=1 -tags=m4 ./acceptance/m4/...` | **PASS（18.6 s，-race 下 32 测试函数 / 0 fail / 0 skip）** |
| `go test -race -count=1 -tags=m5 ./acceptance/m5/... -run TestM5T16 -v` | **PASS（5 函数 / 7 叶含 3 子测试，6.1 s）**：分池/混合权重/历史归属/旧数据/零产量/失败尝试成本 |
| `cd web && npm run build` | QA worktree 缺 `node_modules` 无法本地执行（`tsc: command not found`，exit 127）；**集成在 `10918b7` 复跑 `npm install && npm run build` PASS（70 modules，JS 666.81KB / gzip 171.88KB）**；`node run-m5.mjs` **55/55 PASS** |
| 写路径（QA `ad42d3d` 非 `-race` 记录；本轮未重跑） | M4 bill-close p95 **38.97ms**（1,116 B/提交）/ cost-import p95 **44.94ms**（1,331 B/提交）；M3-W 推理 p95 **73.56ms** / 批量 p95 **21.94ms**；控制面 P95 ≤500ms 达标，无退化 |
| 延迟（main `10918b7` 集成非 `-race` 复测；优化证据 `M5-latency-opt.md`） | 非流式单飞 0ms 附加 p50 **88.0** / p95 **260.8** / p99 **324.7ms**（9.9 req/s）；200ms 附加 76.6/106.7/192.9ms；流式 p50 45.0 / p95 70.9ms（21.0 req/s）；并发 8/32 p95 **3.0s / 11.1s**；批量行 p95 **9.16ms** 达标；**50ms 未达标** |

## 3. T01–T20 逐条结论（一条一行）

| ID | 需求 | 验收方式 / 命令 | 证据路径 / 关键数字 | 结论 |
|---|---|---|---|---|
| T01 P01/P06 | 三规格同双维需求、报价模拟只读 | M2 回归 + M5 `TestM5T01EndToEndSpotCheck` | `backend/acceptance/m2/m2_tracks_test.go`；`backend/acceptance/m5/m5_t01_t20_mapping_test.go`：三规格 → (50000,10000)，simulate 三情景且 Quotes/Slices/Reservations 不变 | **通过** |
| T02 P02 | 部分交付/无基线替代/待测量试租/认证重算 | M1 回归 `TestT02` | `backend/acceptance/m1/t02_supply_test.go`：BatchPlan [4,4]、trial→rent、替代不改需求 | **通过** |
| T03 P03 | 精度/机型/引擎切换旧基线失效、新报告 I/H/O | M1 回归 `TestT03`/`TestT03BaselineUsable` | `backend/acceptance/m1/t03_quality_test.go`：四维切换拒绝，1000/700/200 | **通过** |
| T04 P04 | 混合预热失败回收、分离线 D 扩容、联合验收更新供给 | M1 回归 `TestT04*` | `backend/acceptance/m1/t04_production_test.go`：D 1→3 保留 P=1；供给更新 | **通过** |
| T05 P04 | KV 饱和 / D 不健康联合瓶颈 | M1 回归 `TestT05` | `backend/acceptance/m1/t05_capacity_test.go`：kv=150 瓶颈；D 不健康可售 0/0 | **通过** |
| T06 P06 | 跨 SKU 并发争抢最后单元 | M2 回归（`-race`）`TestT06` | `backend/acceptance/m2/m2_tracks_test.go`：8 并发仅 1 成功/7 `CAPACITY_CONFLICT`；重放原结果；无部分占用 | **通过** |
| T07 P06 | 相邻窗口不冲突、维护缺口具体时段 | M2 回归 `TestT07` | `backend/acceptance/m2/m2_tracks_test.go`：相邻成功；维护窗 409 带 start/end/shortfall | **通过** |
| T08 P02/P08 | 命中 70%→40%、未命中升至 30k、保供动作、无风险费/降保障 | M2 回归 `TestT08` | `backend/acceptance/m2/m2_tracks_test.go`：Miss 15000→30000；无 surcharge/riskFee | **通过** |
| T09 P05/P08 | 指定不换模型、智能可切换记录依据 | M3 回归 `TestT09` | `backend/acceptance/m3/m3_tracks_test.go`：Candidates/Exclusions 依据 | **通过** |
| T10 P08 | 借用时限内收回、不可及时收回禁止借用、专属禁借 | M3 回归 `TestT10` | `backend/acceptance/m3/m3_tracks_test.go`：ReclaimableBy 校验；专属排除 | **通过** |
| T11 P07/P09 | 流式中断不重复输出/扣费、未知用量挂账、成本追尝试 | M3 回归 `TestT11` | `backend/acceptance/m3/m3_tracks_test.go`：PartialDelivered+Failed；`source=pending`；Requests/Charges 恒 1 | **通过** |
| T12 P07 | 批量重启/重试失败行/取消余行/按权限下载 | M3 回归 `TestT12` + M5 `/api/v2/batches` 矩阵 | `backend/acceptance/m3/m3_tracks_test.go`；`backend/acceptance/m5/m5_batches_test.go` `TestM5V2BatchSurfaceCoverageMatrix`：submit 202/幂等、rows、output 授权 200/stranger 拒、retry 200、cancel 路由、缺 Idem 422 | **通过** |
| T13 P05/P09 | 金标 0.062 / 谷时八折 0.0248 / 固定价不叠折 / 跨午夜 | M3 回归 `TestT13*` | `backend/acceptance/m3/m3_tracks_test.go`：0.0248 精确；跨午夜纯函数拆两段；`pricing.Service.resolve` 已设 `EndAt`+`PackageCover`，`m3integ TestD2*` 通过 | **通过** |
| T14 P09 | 100k 保底净 65k+保障费 8k → 补差 35k/应收 108k；重关幂等 | M4 回归 `TestT14` + M5 企业月结 + 浏览器 M5 B4 | `backend/acceptance/m4/m4_tracks_test.go`：65000/35000/8000/108000；`m5_channels_test.go` 真实 Charge→close 守恒；`M5-browser.md` B4 同金标（截图入库） | **通过** |
| T15 P10 | 300 元权重 2:1 分摊 200/100、重复导入无新增、守恒+底座一致 | M4 回归 `TestT15*` + 浏览器 M5 B5 | `backend/acceptance/m4/m4_tracks_test.go`：200/100、deduplicated、balanced/residual=0、baseCharges=300/matchesBase；`M5-browser.md` B5 3000→2000/1000 同口径 | **通过** |
| T16 P10 | 零产量/闲置/失败损耗；P/D/传输分池与混合线权重；受理快照与调岗/改名历史归属 | M4 回归 + **M5 `TestM5T16*` 新断言（5 函数/6.1s）** + 内部定向 | `backend/acceptance/m5/m5_t16_closure_test.go`：P/D/transport 3 池 300/150/60=510、守恒 residual=0 otherBuckets=120、failureLoss 120 保留、unitCost=170；混合 QA 权重 6/4→180/120、actualConsumed 3/1→225/75；受理快照 sales-old/old-line/rg-p/m-p/split/DEL-1 冻结，调岗改名新请求sales-new/new-line/m-p-new 且旧请求/分摊/drill 不变（sales 200/100，各维度合计 300）；旧数据 unallocated 300 不回填；导入快照捕获冻结；零产量 unitCost 空且费用归属保留（idle 40+legacy 300=340）；失败尝试 Cost 保留、无 Charge | **通过**（D1/D2 关闭；D3 另列剩余缺口） |
| T17 P11 | 跨厂/租户/部门/导出/SSE/下载隔离、撤销即时、日志无密钥正文 | M0 回归 `TestT17` + M5 `TestM5T17RoleRevocationSpotCheck` + 浏览器 | `backend/acceptance/m0/m0_t17_identity_test.go`（17 子项）；`m5_t01_t20_mapping_test.go`：撤销 `account.read` → 403；admin 无隐式财务权 | **通过** |
| T18 P11 | 价格定时发布留痕、越权折扣拒绝无审批任务 | M0 回归 `TestT18` + M3 回归 `TestT18` | `backend/acceptance/m0/m0_t18_perm_test.go`（5）；`backend/acceptance/m3/m3_tracks_test.go` | **通过** |
| T19 P07/P09 | 开放充值调用、内部成本中心消费、企业月结；账户独立/内部抵消/可追踪 | M3/M4 回归 + M5 三渠道 E2E + 浏览器 M5 B1/B4/B6 | `backend/acceptance/m5/m5_channels_test.go`：open 1500→1490 + recharge/hold/debit/release + usage/charges；internal 1000→990 + `internalEliminated=-10`；enterprise 真实 Charge 10→补差 99990/应收 100000、核销+收款→未结 0、重关幂等、账户独立；`M5-browser.md` B1/B4/B6（截图入库） | **通过** |
| T20 全域 | 损坏快照/写盘失败/重复乱序事件/旧库只读/apply 拒绝 | M0 回归 `TestT20` + M5 `TestM5T20...` | `backend/acceptance/m0/m0_t20_transaction_test.go`（13 子项）；`m5_t01_t20_mapping_test.go`：第二写者拒启、BeforeAppend 失败不报成功、AfterSync 恢复+幂等+冲突、坏快照+残尾隔离≥3、重复事件拒绝、legacy `ErrLegacy` 源 sha256 不变、apply 拒绝「禁止 apply」无输出 | **通过** |

**统计：通过 20（T01–T20），部分 0，缺口 0（T01–T20 验收维度）。** 剩余缺口（D3、50ms 延迟、部署首期外项、后端列表端点、UI 下钻下拉、M5-G7、B5/B8 浏览器剩余等）列于 §7/§8，不写成已支持。

## 4. T16 收口验收摘要（D1/D2 关闭；D3 登记）

- **分池/守恒/失败损耗**：`TestM5T16SplitLinePoolsConservationAndFailureRetention` —— P 300 / D 150 / transport 60 三个独立池（3 个 poolId，6 条分摊），权重 5:1 → r1 425 / r2 85、合计 510；`conservation.balanced=true, residual=0, allocated=510, otherBuckets=120, total=630`；`failureLoss` 120 不进入生产池、关账后保留；`close` `unitCost=170`、无末期调整；失败尝试（502）`Attempt.Cost` 保留 10.00、无 Charge（`TestM5T16FailedAttemptCostRetained`）。
- **混合线权重**：`TestM5T16MixedLineWeightsAndEngineActual` —— QA factorA/B/C=2/4/8 → w 6/4 → 180/120（`weightSource=qaCalibrated`）；引擎 `actualConsumed`=3/1 优先 → 225/75（`weightSource=engineActual`）；负值 422。
- **历史归属**：`TestM5T16SnapshotFrozenAndHistoricalAttribution` —— 真实 `/v1/embeddings` 受理快照字段（salesId/customerId/contractId/channel/lineId/lineName/resourceGroupId/role/resourceBatchId/machineModel/topology/policyVersion）与 Attempt `InstanceID=inst-1` 固化；调岗/改名/改机型后旧请求与分摊不变、新请求取新值；`/api/v2/profits/drill` sales/line/machine/topology/stageRole 各维度历史行正确（old 200/new 100，topology split 300、stageRole mixed 300）且合计=工厂总额 300、revenue 900（按 200:100 分摊 600:300）。
- **旧数据/零产量/导入快照**：`TestM5T16OldDataUnknownAndZeroVolumeUnitCost` —— 旧 Request/CostEntry 缺快照 → 分摊字段全空、drill 落 `unallocated`（l3=300, `unallocated=true`），当前配置（sales-current/current-line/m-p-current）不回填也不出现；新导入捕获 M1 快照并冻结；零产量 `close` `unitCost=""`，关账后 idle 40 仍归属 `current-line`、旧生产 300 仍 `unallocated`（合计 340）。
- **D3（剩余缺口）**：`ProfitView`/`ProfitLine` 不写入 `M4State`（`/api/v2/profits` 查询时计算），`DemandSupply` 保持冻结占位；保守口径/下钻已由 T16 断言覆盖，不宣称视图落库。

## 5. M5-A 覆盖矩阵 / 部署边界 / legacy 行级

- **`/v1/embeddings` 全步骤**：Key 401 → 准入（终止 403 / 预算 402）→ Route+Hold → 限流 → 上游 → input-only Usage → Price → Charge → Debit/Release → 余额/可用；Idempotency-Key 重放不重复扣费；上游失败 502 无 Charge 且 Hold 全额释放（`m5_embeddings_test.go`）。
- **legacy `/v1/batches` L1**：仅受理侧闭环（Key 401、幂等稳定 ID 单 job、同租户 200 + `SamplePrompts` 置空、跨租户 404、终止 403、无账户 402、legacy 模型保留旧行为、不落 Usage/Charge/Ledger、`cancel|retry|output|result` 404/405）。
- **行级能力 L2（`/api/v2/batches`）**：submit 202/幂等/缺 Idem 422；rows；cancel（取消 3 行）；retry（no-op 200）；output 权限下载（授权 200 / stranger 拒）；stranger submit 403（`m5_batches_test.go` + M3 T12）。
- **`api/server.go` 接线**：真实 `api.NewServer.Routes()` 断言幂等稳定 ID、`ModelName=sku-m3`（非旧写死）、跨租户 404、终止 403。
- **部署/适配器（`M5-deploy-gap-closure.md` + `DEPLOYMENT-CONTRACT.md` §7–§8）**：8 env 精确匹配；生产拒启/演示禁用/生产仅 admin；旧库只读预检（源 sha256 不变、不建 `m0/`）；apply 拒绝；备份恢复逐字节还原；B1–B9（独立 `cmd/gateway|worker|analytics`、`/readyz`、告警/指标、密钥引用、运行时 Mock 注入、固定时钟/CORS、跨进程快照、多进程单写 store）为单机首期范围外/后续演进，**未实现不宣称支持**；B10–B16 已覆盖。原样备份凭据受限保存/加密/访问控制仍为缺口。

## 6. 浏览器 / UI 更新

- **M5 浏览器证据 `M5-browser.md`（`19cc6a3`/`281e9e7`）+ M4-UI 修复（`9923448`/`ff0701f`）**：B1–B7 已覆盖（三渠道全链路/终止拒绝/并发旧保障/真实 Charge 月结金标 65000/35000/8000/108000 + 重关/核销/发票/调整/成本导入分摊 2000:1000/期间关账/利润/内部抵消对账页）；利润/下钻页解析修复后无报错；`npm install && npm run build` PASS（70 modules，666.81KB/gzip 171.88KB）；`run-m5.mjs` **55/55 PASS（0 FAIL）**；**12 张截图入库** `docs/v2/acceptance/browser/screenshots/M5-*.jpg`（约 860KB，`M5-finance-profit.jpg`/`M5-owner-profit.jpg` 为修复后画面）；文档记录 Idempotency-Key/请求号/traceId 轨迹。
- **仍缺（如实）**：(1) **B8 部分**：终止拒绝路径已验，正向 `/v1/embeddings`、legacy `/v1/batches` 无浏览器 UI（数据面 Go 验收覆盖）；(2) **B5 写链**：以真实 `/api/v2` 请求驱动 + 页面渲染验证，未逐按钮点击页面表单；(3) **后端独立列表端点缺失**：`/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations` 无独立 GET，`GET /api/v2/bills` 不支持 `enterpriseId` 过滤（前端已移除不存在端点调用）；(4) **T16 下钻维度 UI 下拉未暴露**（后端已支持 sales/customer/channel/line/machine/topology/stageRole/contract/policy/time，UI 仅 bucket/resourceBatch/resourceGroup，归 UI 后续小改）；(5) 12 张截图未逐张重拍全部渠道/月结/成本/对账页面（55/55 已复验页面渲染）。

## 7. 延迟与写路径（50ms 单列，保留 241.6ms 与 M5-P 原数据）

- **50ms 附加延迟目标：仍未达标**（最终口径为 main `10918b7` 集成复测；`M5-latency-opt.md` §7）：
  - 上游注入 0/50/200ms p50 = 542ns / 51.05ms / 201.06ms（精确）。
  - 非流式单飞 0ms 附加（N=500）：**p50 88.0 / p95 260.8 / p99 324.7ms**（mean-added 101.3ms），吞吐 **9.9 req/s**；200ms 附加 p50 76.6 / p95 106.7 / p99 192.9ms。
  - 流式单飞 0ms 附加（N=200）：**p50 45.0 / p95 70.9 / p99 135.0ms**，吞吐 **21.0 req/s**（p50 <50ms，p95 略超）。
  - 并发 8/32（N=800）：**p50 775.3ms / p95 3.006s / p99 3.093s（7.5 req/s）** 与 **p50 2.433s / p95 11.138s / p99 11.810s（8.1 req/s）**。
  - 批量行提交（N=1000）：**p50 8.03 / p95 9.16 / p99 10.87ms，125.1 row/s 达标**。
- **优化前后对比**：非流式单飞 p50 217→88.0ms（-59%）、p95 465→260.8ms（-44%）、p99 607→324.7ms（-47%）、吞吐 4.3→9.9 req/s；流式 p95 207→70.9ms；并发 8/32 p95 4.8s/21.0s→3.0s/11.1s；批量 p95 32.1→9.16ms。仍不达标（非流式 p95 ≈5.2× 预算；p50 88.0ms >50ms；流式 p95 70.9ms 略超；并发尾部仍高）。
- **残余根因**：每请求 2 次 durable fsync（本机下界 ≈8–10ms/请求）；剩余 O(state) 操作（`store.current()` 全量 State 解码 ≈8 次/请求、`publish` 2×全量 encode（含凭据 live+clean）、raw-delta span 扫描与 GC）；4MiB compaction 同步停顿 + 单写者串行 + 累计状态增长。
- **建议（后续）**：凭据字段外置使 `publish` 仅一次 encode；`ReadM3/ReadM2`/计价按状态版本缓存或按集合解码；受理/结算两段异步 outbox（改变同步语义需决策）；自适应组提交窗口；Linux/容器复跑复核 fsync/调度差异。
- **241.6ms 原端到端口径保留不改写**：`M3-integration.md` 原记录 p50 138.6ms / p95 241.6ms / p99 305.0ms、7.1 req/s（N=300）；**M5-P 原数据（`M5-latency.md`，f6f2074：217/465/607ms、流式 115/207/306ms、并发 4.8s/21.0s、批量 32.1ms）保留不改写**；优化证据独立单列；`TestM5LatencyEvidenceConsistency` 校验一致。
- **写路径**：QA `ad42d3d` 复跑 M4 bill-close p95 38.97ms / cost-import p95 44.94ms（控制面 P95 ≤500ms 达标）、M3-W 推理 p95 73.56ms / 批量 p95 21.94ms（批量达标、推理仍高于 50ms）；main `10918b7` 未单独重跑写路径数值（优化证据显示 store -race 54.3→33.0s、全量测试提速，无退化方向），建议后续补测终稿写路径数字。

## 8. 缺陷与剩余缺口清单（最终，逐项归属与影响）

| # | 项 | 状态 / 归属 | 影响 / 证据 |
|---|---|---|---|
| D1 | P/D 分离线 / 混合线分摊 | **已关闭**（T16 `2eb6719`） | M5 `TestM5T16SplitLinePoolsConservationAndFailureRetention` / `TestM5T16MixedLineWeightsAndEngineActual` 通过；`M5-T16-closure.md` |
| D2 | 销售调岗 / 产线改名历史归属快照 | **已关闭**（T16 `2eb6719`） | M5 `TestM5T16SnapshotFrozenAndHistoricalAttribution` / `TestM5T16OldDataUnknownAndZeroVolumeUnitCost` 通过 |
| D3 | `ProfitView`/`ProfitLine` 不落库、`DemandSupply` 占位 | **剩余缺口** · M4-C analytics | `/profits` 查询时计算，经营视图非持久化、历史查询依赖当期状态重算；守恒/下钻/抵消口径已验证；后续需经 `CommitM4` upsert 并确认只读查询不发业务事件 |
| N1/浏览器 | 浏览器财务关账/三渠道/终止/并发证据 | **大部分关闭**：B1–B7 覆盖（`281e9e7`，55/55 PASS，12 图入库）；B8 部分、B5 写链经 API 非按钮表单、下钻 UI 未暴露 T16 维度 | `M5-browser.md` §3–§6 |
| M5-D1 | identity finance 缺 `bill.read` | **已修复**（`ad42d3d`） | M5 `TestM5FinanceRoleCanBeGrantedBillRead` 通过；浏览器 finance `GET /bills` 200 |
| M5-G1 | 50ms 网关附加延迟未达标 | **未达标** · 延迟优化 `2dc5784` 后仍 p95 260.8ms（≈5.2×）、流式 p95 70.9ms、并发 8/32 p95 3.0s/11.1s | 残余根因与后续建议见 §7；不写成达标 |
| M5-G2 | legacy `/v1/batches` 无行级计量/取消/重试/下载 | **设计边界**（L1 受理侧）；行级由 `/api/v2/batches` 负责（L2） | `M5-deploy-gap-closure.md` §2；M5 覆盖矩阵 §5 |
| M5-G3 | 部署/适配器缺口（独立 cmd 入口、`/readyz`、告警/指标、密钥引用、运行时 Mock 注入、固定时钟/CORS、跨进程快照、多进程单写 store、原样备份凭据受限） | **单机首期范围外/后续演进**（B1–B9，契约一致，不宣称支持）；B10–B16 已覆盖 | `M5-deploy-gap-closure.md` §1；`DEPLOYMENT-CONTRACT.md` §7–§8 |
| M5-G4 | `pricing.Price` `EndAt`/套餐接线 | **已关闭**（M3 集成 2c） | `m3integ TestD2*` 通过 |
| M5-G5 | 浏览器截图/轨迹持久化 | **已关闭/大部分**（B7：12 张截图入库 + `run-m5.mjs` + Idempotency-Key/traceId 文档） | 未逐张重拍全部页面；长期证据规范可继续完善 |
| M5-G6 | QA worktree 缺 `node_modules` | **已关闭（集成复跑）** | main `10918b7`：`npm install && npm run build` PASS 70 modules（666.81KB/gzip 171.88KB）；QA 环境 exit 127 未能本地执行 |
| M5-G7 | `/v1/embeddings` legacy 回退未在 M5 新增独立断言 | **残余覆盖缺口** | 代码保留回退；M0–M2 legacy 回归覆盖 |
| M5-G8 | 后端独立列表端点 + `bills enterpriseId` 过滤缺失 | **剩余缺口** · M4-B/UI | 无 `GET /api/v2/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations`；`GET /bills` 不支持 `enterpriseId`；前端已移除不存在端点调用，不影响当前页面但独立查询/过滤能力未满足 |
| M5-G9 | T16 下钻维度 UI 下拉未暴露 | **剩余缺口** · M4-UI 小改 | 后端已支持 sales/customer/channel/line/machine/topology/stageRole/contract/policy/time；UI 下拉仅 bucket/resourceBatch/resourceGroup |
| M5-G10 | T16 残余口径限制 | **登记风险**（不阻塞 T16） | 引擎实际消耗由 `actualConsumed` 入参提供（无遥测采集接口）；Request 主资源组单值（阶段归集由 CostEntry/Allocation 承担）；`resourceBatchId` 取 `Allocation.DeliveryID`；单期间分摊/关账；`/profits/drill` 成本未按 period 严格切分（沿用既有口径） |

## 9. 证据索引

| 证据 | 路径 / 标识 |
|---|---|
| M5 验收测试（含 T16 收口） | `backend/acceptance/m5/*.go`（22 测试函数 / 30 叶；新增 `m5_t16_closure_test.go`） |
| M5 详细结果 / 本报告 | `docs/v2/acceptance/m5/M5-RESULTS.md`、`docs/v2/M5-ACCEPTANCE-REPORT.md`、`docs/v2/acceptance/m5/README.md` |
| T16 收口 | `docs/v2/evidence/M5-T16-closure.md`、`docs/v2/contracts/M5-T16-AMENDMENTS.md`（`2eb6719`/`e72b9ea`） |
| 延迟优化 / 原证据 | `docs/v2/evidence/M5-latency-opt.md`（`2dc5784`/`87501a4`）、`docs/v2/evidence/M5-latency.md`（`f6f2074` 保留）、`backend/acceptance/perf/m5_latency_test.go` |
| 浏览器 / UI | `docs/v2/acceptance/browser/M5-browser.md`、`screenshots/M5-*.jpg`（12 张）、`web/tests/browser/run-m5.mjs`、`web/tests/m5/README.md` |
| 部署 / legacy 边界 | `docs/v2/evidence/M5-deploy-gap-closure.md`（`5f622f5`/`c25bccc`）、`docs/v2/DEPLOYMENT-CONTRACT.md`、`deploy/**` |
| 集成记录 | `docs/v2/evidence/M5-integration.md`（含 §9 收口 checkpoint 复测数字） |
| 前序结果/回归 | `docs/v2/acceptance/{m0,m1,m2,m3,m4}/M*-RESULTS.md`、`docs/v2/evidence/M3-integration.md`、`M4-integration.md`、`M3-W-write-path.md` |
| QA 总计划 | `docs/v2/QA-PLAN.md` §6.5 |
| 本轮日志（不入库） | `/tmp/m5qa2/*.log`（module、module-race、m0–m5、web-build） |

## 10. 集成终稿补记（QA 最终复验 `75b98c1` 合并后）

- **合并与最终 main**：QA 最终复验 `atorber/tf-v2-m5-qa @ 75b98c1b8679da389322117f02dae1a1c6cf7a9e`（基于 main `10918b7`，仅 QA 测试/文档）已无冲突并入 main（merge `c293dce`）；**最终 main HEAD 为本补记所在本地提交（`git log -1` / 协调人回报）**，工作树干净、未推送远端。QA 报告原始运行基线 `10918b7` 保留；合并仅新增 QA 文档/测试，生产与前端代码与 `10918b7` 一致。
- **final main 全量复跑（集成独立执行，全部 PASS / 0 fail / 0 skip）**：
  - `cd backend && go build ./... && go vet ./... && go vet -tags=m5 ./acceptance/m5/...`：clean（exit 0）。
  - `go test -count=1 ./...` 与 `go test -race -count=1 ./...`：exit 0，全部包 ok，0 失败（-race store 33.5s）。
  - `go test -race -count=1 -tags=m5 ./acceptance/m5/...`：**22 测试函数 / 30 叶 / 0 失败 / 0 跳过 / 0 pending（18.5s）**（顶层 PASS 22 + 子测试 PASS 11，含 T16 收口 5 函数）。
  - `m0` PASS 44.1s；`m1` PASS 87.3s（并行负载；QA 单跑 73.8s）；`m2` PASS 10.8s；`m3` PASS 7.9s；`m4` PASS 7.6s（32 顶层 + 22 子测试，0 fail/0 skip）。
  - `cd web && npm install && npm run build`：**PASS（70 modules，JS 666.81KB / gzip 171.88KB）**——补齐 QA worktree 缺 `node_modules` 项（M5-G6 关闭）。
  - `node web/tests/browser/run-m5.mjs`（final main，临时种子 + 18080 + `web/dist`）：**SUMMARY passed=55/55，0 FAIL**（B1–B7 接口与 11 页面 + admin 越权断言全 PASS，利润/下钻页无报错）。
- **结论一致性**：T01–T20 20 通过 / 0 部分 / 0 业务缺口失败；T16 D1/D2 关闭（M5 `m5_t16_closure_test.go` 5 函数独立断言），D3 `ProfitView/ProfitLine` 不落库与 `DemandSupply` 占位保留为剩余缺口；50ms 附加延迟仍未达标（main `10918b7` 集成复测非流式单飞附加 p50 88.0/p95 260.8/p99 324.7ms、流式 p95 70.9ms、并发 8/32 p95 3.0s/11.1s、批量 p95 9.16ms 达标；M5-P 原数据与 241.6ms 原端到端口径保留不改写）；其余缺口（部署首期外项、后端独立列表端点/`bills enterpriseId`、UI 下钻下拉、B5 表单/B8 正向无 UI、M5-G7、T16 残余口径）均按 §8 如实登记，不宣称已支持。详见 `docs/v2/evidence/M5-integration.md` §10。

---

**签收说明**：M5 最终复验（基线 `10918b7`，已合入 final main）自动化验收全绿；T01–T20 20 项全部通过（T16 D1/D2 关闭并有 M5 独立断言）；剩余缺口（D3 不落库、50ms 附加延迟未达标、部署单机首期外项、后端列表端点/bills enterpriseId 过滤、UI 下钻下拉未暴露 T16 维度、B5 表单未逐按钮/B8 部分、M5-G7、T16 残余口径限制）均如实登记，不作为「已支持」宣称；QA 环境的 web build 缺项已由集成在 final main 复跑补齐（PASS 70 modules），浏览器矩阵 55/55 PASS。