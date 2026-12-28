# Token 工厂 V2.0 · M5 最终验收报告（联验批次）

版本 1.0 · 2026-12-28 · M5 QA / 验收负责人独立黑盒出具。详细数字与逐项断言见 [`docs/v2/acceptance/m5/M5-RESULTS.md`](acceptance/m5/M5-RESULTS.md)；本报告为最终验收结论、T01–T20 一行结论、证据索引与遗留缺口清单。

- **验收基线**：M5 集成 checkpoint **main `ad42d3d`**（`ad42d3da417fd02fc7e0ca778a1f7368bd6e1b9c`），含 M4 最终 main `eeb2fc6`、M5-D `cd1f83c`（部署契约）、M5-A `d666c3d`（`/v1/embeddings` 统一链路 + legacy `/v1/batches` 受理覆盖）、M5-P `f6f2074`（延迟测量）、浏览器 QA `74b3bf6`（M4/M5 浏览器证据）、`api/server.go` legacy `/v1/batches` 接线、`identity` finance `bill.read` 修复。
- **QA 分支 / 产物**：`atorber/tf-v2-m5-qa`；新增/修改仅 QA 独占目录 `backend/acceptance/m5/**`、`web/tests/m5/**`、`docs/v2/acceptance/m5/**`、`docs/v2/M5-ACCEPTANCE-REPORT.md`。
- **约束遵守**：不改生产代码、不推送远端、不删除 worktree、不读写仓库 `data/`（全部 `t.TempDir()` / 临时副本）；未引入外部数据库/中间件。M5 验收测试**真实断言、0 永久 skip**。
- **环境**：macOS 26.6.2 · Apple Silicon (darwin/arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3。

## 1. 总判定

**自动化验收通过（PASS）；存在已如实登记的缺口/未达标项，不得据此宣称完全生产就绪。**

- M5 验收套件 `go test -race -count=1 -tags=m5 ./acceptance/m5/...`：**PASS · 17 测试函数 / 23 叶 / 0 失败 / 0 跳过 / 0 pending（19.6 s，gofmt 定稿后最终运行）**。
- M0–M4 验收在 M5 基线全量复跑全部 PASS，无回归（数字见 §2）。
- T01–T20：**19 项通过、1 项部分覆盖（T16，因 D1/D2 缺口）、0 项业务失败**。
- 关键结论（单列、不混写）：
  - **50ms 网关附加延迟目标未达标**：非流式单飞 0ms 上游附加 p50 217ms / p95 465ms / p99 607ms（≈9.3×预算）；流式 p95 207ms；并发 8/32 p95 4.8s/21s；批量行 p95 32.1ms 达标。**M3 原端到端 241.6ms（N=300）口径保留不改写**。
  - **三渠道全链路（Go E2E）通过**：开放充值+调用扣费/流水/用量/费用；内部成本中心消费/预算/内部收入抵消；企业月结/保底补差/核销/对账；三账户独立；真实 Charge→bill close 守恒与重关幂等。
  - **终止拒绝与并发变更旧保障通过**（Go E2E）：真实 commerce 终止后 `/v1/chat|embeddings|batches` 403 `service_item_unavailable` 无幽灵消费；并发超容变更失败保留旧版本/服务项/权益/额度。
  - **M5-A 覆盖矩阵**：`/v1/embeddings` 走统一链路全步骤（Key/准入/Hold/Usage/Charge/Debit/Release/幂等/失败释放 Hold）；legacy `/v1/batches` 仅受理侧（鉴权+准入+幂等+租户隔离+敏感守卫），无行级计量/取消/重试/下载（由 `/api/v2/batches` 负责并已覆盖）；`api/server.go` 接线经真实 `api.NewServer` 路由断言通过。
  - **M5-D 部署契约核对一致**：8 env 精确匹配、生产拒启/演示禁用、旧库只读预检拒写、备份/恢复可用；独立进程入口/`readyz`/告警/密钥引用/Mock 运行时注入等缺口文档如实标注且代码仍为缺口。

## 2. 全量回归数字（M5 基线 `ad42d3d`）

| 套件 / 命令 | 结果 |
|---|---|
| `go build ./...` + `go vet ./...` | **clean（exit 0）** |
| `go vet -tags=m5 ./acceptance/m5/...` | **clean** |
| `go test -race -count=1 -tags=m5 ./acceptance/m5/...` | **PASS · 17 函数 / 23 叶 / 0 fail / 0 skip / 0 pending（22.9 s）** |
| `go test -count=1 ./...` + `go test -race -count=1 ./...` | **PASS**（模块 20 个包 ok、0 失败） |
| `go test -race -count=1 -tags=m0 ./acceptance/m0/...` | **PASS（132.8 s，13 测试函数）** |
| `go test -race -count=1 -tags=m1 ./acceptance/m1/...` | **PASS（187.6 s，23 测试函数）** |
| `go test -race -count=1 -tags=m2 ./acceptance/m2/...` | **PASS（15.9 s，19 测试函数）** |
| `go test -race -count=1 -tags=m3 ./acceptance/m3/...` | **PASS（15.0 s，23 测试函数）** |
| `go test -race -count=1 -tags=m4 ./acceptance/m4/...` | **PASS（17.5 s，32 测试函数 / 0 fail / 0 skip）** |
| `cd web && npm run build` | **QA worktree 未执行成功**（缺 `node_modules`，`tsc: command not found`，exit 127）；本批未改 `web/**` 运行时代码。集成 checkpoint `ad42d3d` 记录 `npm run build` PASS（70 modules）；M4 最终 `eeb2fc6` 亦 PASS。建议 CI/集成最终收口补跑留存 |
| 写路径 `TestM4WritePathBaseline` | **PASS（52.5 s）**：bill-close p50 23.96 / p95 38.97 / p99 66.60ms（1,116 B/提交）；cost-import p50 26.98 / p95 44.94 / p99 64.87ms（1,331 B/提交）；控制面 P95 ≤500ms 达标 |
| 写路径 `TestM3WritePathBaseline` | **PASS（58.9 s）**：推理 p50 42.06 / p95 73.56 / p99 96.01ms；批量行 p50 14.06 / p95 21.94 / p99 41.05ms；批量达标、推理仍高于 50ms（既有结论未回退） |
| 延迟 `TestM5Latency` 选段复跑 + 报告核对 | **PASS（193.0 s）**：上游 0/50/200ms p50 500ns/51.05ms/201.06ms；非流式单飞 0ms 附加 p50 209.7/p95 440.2/p99 636.9ms；流式附加 p95 169.9ms；批量行 p95 20.1ms 达标；**附加 P95 仍远未达 50ms**；并发 8/32 引用 M5-P 报告（p95 4.8s/21.0s） |

## 3. T01–T20 逐条结论（一条一行）

| ID | 需求 | 验收方式 / 命令 | 证据路径 / 关键数字 | 结论 |
|---|---|---|---|---|
| T01 P01/P06 | 三规格同双维需求、报价模拟只读 | M2 回归 + M5 抽验 `TestM5T01EndToEndSpotCheck` | `backend/acceptance/m2/m2_tracks_test.go`；`backend/acceptance/m5/m5_t01_t20_mapping_test.go`：三规格 → (50000,10000)，simulate 三情景且 Quotes/Slices/Reservations 不变 | **通过** |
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
| T13 P05/P09 | 金标 0.062 / 谷时八折 0.0248 / 固定价不叠折 / 跨午夜 | M3 回归 `TestT13*` | `backend/acceptance/m3/m3_tracks_test.go`：0.0248 精确；跨午夜纯函数拆两段。集成复核（§11）：`pricing.Service.resolve` 已设 `cfg.EndAt` 与 `PackageCover/PackageRemaining`，网关注入 `EndAt`，`TestD2*` 通过 | **通过**（集成复核已接线） |
| T14 P09 | 100k 保底净 65k+保障费 8k → 补差 35k/应收 108k；重关幂等 | M4 回归 `TestT14` + M5 企业月结 + 浏览器 | `backend/acceptance/m4/m4_tracks_test.go`：65000/35000/8000/108000；floorTopUp 恒 1；`m5_channels_test.go` 真实 Charge→close 守恒；`M4-M5-browser.md` 同金标 | **通过** |
| T15 P10 | 300 元权重 2:1 分摊 200/100、重复导入无新增、守恒+底座一致 | M4 回归 `TestT15*` | `backend/acceptance/m4/m4_tracks_test.go`：200/100、deduplicated、balanced/residual=0、baseCharges=300/matchesBase | **通过** |
| T16 P10 | 零产量/闲置保留、失败损耗保留；P/D 跨机型分摊、销售调岗历史归属 | M4 回归 `TestT16*` | `backend/acceptance/m4/m4_tracks_test.go`：unitCost 空、idle 500 保留、failureLoss 120 保留；**D1 P/D 分摊与 D2 销售调岗快照未实现** | **部分覆盖**（D1/D2 缺口） |
| T17 P11 | 跨厂/租户/部门/导出/SSE/下载隔离、撤销即时、日志无密钥正文 | M0 回归 `TestT17` + M5 `TestM5T17RoleRevocationSpotCheck` + 浏览器引用 | `backend/acceptance/m0/m0_t17_identity_test.go`（17 子项）；`m5_t01_t20_mapping_test.go`：撤销 account.read → 403；admin 无隐式财务权；`browser/M0-M1/M2/M3-browser.md` | **通过**（自动化） |
| T18 P11 | 价格定时发布留痕、越权折扣拒绝无审批任务 | M0 回归 `TestT18` + M3 回归 `TestT18` | `backend/acceptance/m0/m0_t18_perm_test.go`（5）；`backend/acceptance/m3/m3_tracks_test.go` | **通过** |
| T19 P07/P09 | 开放充值调用、内部成本中心消费、企业月结；账户独立/内部抵消/可追踪 | M3/M4 回归 + M5 三渠道 E2E + 浏览器引用 | `backend/acceptance/m5/m5_channels_test.go` `TestM5ThreeChannelsEndToEnd`：open 1500→1490 + recharge/hold/debit/release + usage/charges；internal 1000→990 + `internalEliminated=-10`；enterprise 真实 Charge 10→补差 99990/应收 100000、核销+收款→未结 0、重关幂等、账户独立；`TestM5InternalBudgetInsufficient` 402；浏览器仅账户列表只读（B1） | **通过**（后端自动化；浏览器部分覆盖列出） |
| T20 全域 | 损坏快照/写盘失败/重复乱序事件/旧库只读/apply 拒绝 | M0 回归 `TestT20` + M5 抽验 | `backend/acceptance/m0/m0_t20_transaction_test.go`（13 子项）；`m5_t01_t20_mapping_test.go` `TestM5T20...`：第二写者拒启、BeforeAppend 失败不报成功、AfterSync 恢复+幂等+冲突、坏快照+残尾隔离≥3 且恢复 committed、重复事件拒绝、legacy `ErrLegacy` 源 sha256 不变、apply 拒绝「禁止 apply」无输出 | **通过** |

**统计：通过 19（T01–T15、T17–T20），部分覆盖 1（T16），缺口 0（T01–T20 维度内的功能项按现状计入 T16 部分）。**

## 4. 三渠道全链路 / 终止 / 并发证据索引

| 项 | 证据 | 结论 |
|---|---|---|
| 开放平台充值+调用扣费/余额/流水/用量/费用 | `backend/acceptance/m5/m5_channels_test.go` `TestM5ThreeChannelsEndToEnd`：充值 500、调用 Charge 10、余额 1490、ledger recharge/hold/debit(-10)/release、`/api/v2/accounts/{id}/ledger`、`/api/v2/usage`、`/api/v2/charges` 200、export 无密钥 | ✅ 通过 |
| 内部成本中心消费/预算/内部收入抵消 | 同上：预算 1000→990；`cost-reconciliations {channel:internal}` `internalEliminated=-10`；`/profits` `internalEliminated=-10`；预算 0.01→402 无扣费（`TestM5InternalBudgetInsufficient`） | ✅ 通过 |
| 企业月结/保底补差/核销/对账 | 同上：真实 Charge→`bills/close` net=10/topUp=99990/total=100000；现金 90000+预付款核销 10000→未结 0；`BalanceOffsets` 落库；重关幂等；enterprise 对账 balanced；M4 `TestT14`/`TestT19Full*`/`TestR5Floor*` 复跑通过 | ✅ 通过 |
| 三渠道账户独立 | 同上：三账户账本/扣减互不影响；渠道字段一致；无跨账户重复 businessKey | ✅ 通过 |
| M4 真实网关 Charge/Usage/流水→账单 close 守恒 | `m5_channels_test.go` + M4 `TestV1ChargeFeedsM4CloseConservation`（净+补差+保障费=应收、单次 /v1 恰 1 Charge、重关无新行） | ✅ 通过 |
| 终止后 `/v1` 拒绝 + 并发变更旧保障 | `m5_termination_test.go` `TestM5TerminationAndConcurrentChangePreserveOldProtection`：并发超容 change 均失败、版本/服务项/权益/额度保留、`/v1` 仍 200；真实 terminate 后 chat/embeddings/batches 全 403 `service_item_unavailable` 且无新 Request/Charge/Usage/批次；M2 `TestContract*`、M4 `TestV1RejectsAfterContractTermination` 复跑通过 | ✅ 通过（Go E2E） |
| 浏览器 M4/M5 证据 | `docs/v2/acceptance/browser/M4-M5-browser.md`（`74b3bf6`）：角色菜单、月结关账金标 65000/35000/8000/108000、重关幂等、三渠道账户列表、定位 finance 缺 `bill.read`（checkpoint `ad42d3d` 已修）；未覆盖项见 §6 | ⚠️ 部分覆盖 |

## 5. M5-A 覆盖矩阵摘要

- **`/v1/embeddings` 统一链路（全步骤）**：Key 401 → 准入（终止 403 / 预算 402）→ Route+Hold → 限流 → Mock 上游 → input-only Usage → Price → Charge → Debit/Release → 余额/可用；Idempotency-Key 重放不重复扣费；上游失败 502 无 Charge 且 Hold 全额释放。测试：`m5_embeddings_test.go`（5 函数/7 叶）。
- **legacy `/v1/batches`（仅受理侧）**：Key 401、幂等创建（同 Idem 同 ID 单 job）、同租户 GET 200 + `SamplePrompts` 置空、跨租户 GET 404、终止 403、无账户 402、legacy 未映射模型保留旧行为、响应形态保持；**不做行级计量/取消/重试/下载**，断言 `cancel|retry|output|result` 404/405 且创建不落 Usage/Charge/Ledger。
- **`/api/v2/batches`（行级能力归属）**：submit 202/幂等/缺 Idem 422；rows；cancel（M3 T12 取消 3 待执行行）；retry（M3 T12 no-op 200 / M5 200）；output 权限下载（授权 200 / stranger 拒绝）；stranger submit 403。
- **`api/server.go` 接线**：`TestM5APIServerLegacyBatchWiring` 经真实 `api.NewServer.Routes()` 验证幂等稳定 ID、`ModelName=sku-m3`（非旧 `Qwen3-14B`）、跨租户 404、终止 403；checkpoint `ad42d3d` 转绿。

## 6. 浏览器 QA 证据引用与未覆盖项

引用 `docs/v2/acceptance/browser/M4-M5-browser.md`（`74b3bf6`）及 `web/tests/m5/README.md`（B1–B8），不重复跑两套全量浏览器：

- **已覆盖**：finance/tenant_finance/ops/owner 角色菜单；企业月结关账 T14 金标 + 重关幂等；三渠道账户只读列表；角色缺陷 finance 缺 `bill.read`（已修）。
- **未覆盖（逐条保留为缺口，协调人决定是否补录）**：
  1. 三渠道全链路浏览器层（仅账户列表；无充值→调用扣费→流水/用量/费用、无内部预算消费、无真实 Charge 喂线月结）；
  2. `/v1` 终止拒绝浏览器层复验未录制（Go E2E 已覆盖）；
  3. 并发变更失败旧保障浏览器层复验未录制（Go E2E 已覆盖）；
  4. 成本导入→分摊→期间关账→末期调整/利润下钻仅菜单+读端点，未逐页点击写链；
  5. 内部收入抵消在账单/利润页可见未逐页核对；
  6. 截图仅存 `/tmp/tf-v2-browser-shots/m4-*.png` 未入库，文档无 traceId/Idempotency-Key/决策版本/财务差异表，轨迹不可持久复现；
  7. 浏览器证据基于 M4 `e0e972a`，未覆盖 M5 新数据面（`/v1/embeddings` 统一链路、legacy `/v1/batches`），由 M5 Go 验收覆盖。

## 7. 延迟与写路径结论（50ms 单列，保留 241.6ms）

- **50ms 附加延迟目标：未达标**（`docs/v2/evidence/M5-latency.md`，`f6f2074`）。非流式单飞、上游 0ms、N=500：附加 **p50 217ms / p95 465ms / p99 607ms（p95 ≈ 9.3× 50ms）**，吞吐 4.3 req/s；流式（N=200）附加 p50 115ms / p95 207ms / p99 306ms；并发 8/32 附加 p95 **4.8s / 21.0s**；批量行提交 p50 16ms / **p95 32.1ms 达标**。根因：`/v1` 每请求两阶段提交（accept+settle）各 2×全量 State marshal + 1 次 F_FULLFSYNC，且随累计状态增长与单写者串行。
- **241.6ms 原端到端口径保留不改写**：`docs/v2/evidence/M3-integration.md` 原记录 p50 138.6ms / p95 241.6ms / p99 305.0ms、7.1 req/s（N=300）；M5 新口径分列，`TestM5LatencyEvidenceConsistency` 校验一致。
- **本轮复跑**（checkpoint `ad42d3d`，非 `-race`）：上游 0/50/200ms 注入精确（p50 500ns/51.05ms/201.06ms）；非流式单飞 0ms 附加 **p50 209.7 / p95 440.2 / p99 636.9ms（4.5 req/s）**；流式 0ms 附加 **p50 103.0 / p95 169.9 / p99 239.6ms（9.5 req/s）**；批量行 **p95 20.1ms（69.1 row/s）达标**——与 M5-P 报告同向，**50ms 附加目标仍未达标**；并发 8/32 引用 M5-P 报告（p95 4.8s/21.0s，未重复跑避免负载混叠）。
- **写路径回归**（本轮同机复跑）：M4 bill-close p50 23.96 / **p95 38.97ms**（1,116 B/提交）、cost-import p50 26.98 / **p95 44.94ms**（1,331 B/提交），控制面 P95 ≤500ms 达标且优于既有记录；M3-W 推理 p50 42.06 / **p95 73.56ms**、批量行 p50 14.06 / **p95 21.94ms**，delta/批量无退化（批量达标、推理仍高于 50ms，既有结论未回退）。

## 8. M5-D 部署契约与测试适配器缺口（核对结论）

核对一致：8 env（`APP_ENV/ENABLE_DEMO/JWT_SECRET/BOOTSTRAP_ADMIN_PASSWORD/PORT/DATA_FILE/OBJECT_DIR/WEB_DIST_DIR`）与 `cmd/server/main.go` 实际读取精确匹配；生产拒启（demo 非 development 启用 / 短 JWT_SECRET / 短密码）经真实二进制验证；演示模式仅 `APP_ENV=development && ENABLE_DEMO=true` 可启且生产 `switch-demo` 禁用、生产仅 admin 登录；旧库只读预检（`ErrLegacy` + `cmd/migrate` 提示）不改源、不建 `m0/`；`migrate --mode apply` 拒绝且无输出；`Backup/Restore` 可用并逐字节还原。

**未实现的缺口（不得写成已支持）**：无独立 `cmd/gateway|worker|analytics` 进程入口；单写者 store 目录独占锁限制多进程；无 `/readyz`/存活探针（`/healthz` 仅 HTTP ok）；无外部告警通道/运行时指标端点；无密钥引用/外部凭据 broker；`migrate backup` 原样复制快照，备份凭据受限保存/加密/访问控制未实现；Mock Marketplace/Runtime/Upstream 故障注入仅代码/测试层（`state.MockUpstreams` 未接线）、无固定时钟/CORS 收紧环境变量；无跨进程控制面快照发布/在途固定版本/撤销 Key 即时失效实现；无费用导入 CLI/端点模板。

## 9. 缺陷与剩余缺口清单

| # | 项 | 现状 / 归属 | 验收结论 |
|---|---|---|---|
| D1 | P/D 分离线/混合线分摊（仅 bucket 归集+sourceId 去重+唯一桶） | 缺口 · M4-C costing | T16 部分覆盖 |
| D2 | 销售调岗/产线改名历史归属快照 | 缺口 · M4-C costing | T16 部分覆盖 |
| D3 | `ProfitView`/`ProfitLine` 不落库、`DemandSupply` 占位 | 缺口/冻结面允许 · M4-C analytics | 守恒/下钻断言通过，视图不落库 |
| N1 | 浏览器财务关账/三渠道/终止/并发证据 | 部分关闭 · 浏览器 QA `74b3bf6` 覆盖月结金标/重关/账户/菜单；写链逐页、三渠道全链路、终止/并发浏览器复验、截图入库仍缺口（§6 B1–B8） | 部分覆盖，不虚报 |
| M5-D1 | 浏览器定位：identity finance 缺 `bill.read` | **已修复**：checkpoint `ad42d3d` 补 `bill.read`；M5 `TestM5FinanceRoleCanBeGrantedBillRead` 复验通过（7b79713 复现 422） | 关闭 |
| M5-G1 | 网关附加延迟 P95 未达 50ms（465ms，≈9.3×）；并发 8/32 p95 4.8s/21s | 未达标 · 需后续常量复杂度 delta/异步 outbox/分区优化（本批仅测量） | 延迟结论单列，不写成达标 |
| M5-G2 | legacy `/v1/batches` 无行级计量/取消/重试/下载 | 设计边界（仅受理侧）；`/api/v2/batches` 覆盖 | 已列入覆盖矩阵，非缺陷 |
| M5-G3 | 部署缺口（独立入口/readyz/告警/密钥引用/运行时 Mock 注入/单写者多进程/原样备份凭据受限） | 缺口 · M5-D 文档如实标注，代码未实现 | 契约一致，不写成支持 |
| M5-G4 | `pricing.Price` 未接线 `EndAt`/套餐字段（仅纯函数 `Evaluate`） | **集成复核已关闭**：`backend/internal/pricing/service.go` `resolve()` 设 `cfg.EndAt = in.EndAt` 并调用 `PackageCover` 填 `PackageRemaining`；`gateway/m3_phase.go`、`m3_embed.go`、`m3.go` 传 `EndAt`/`AccountID`；`m3integ` `TestD2ResolveCrossMidnightAndPackage` / `TestD2EndToEndCrossMidnightAndPackageViaV1` 通过。QA 引用的 `M3-RESULTS` D2 残余已被 M3 集成 2c 关闭（旧证据未同步） | 非当前缺口（见 §11） |
| M5-G5 | 浏览器截图 `/tmp` 未入库、无 traceId/Idempotency-Key/决策版本记录 | 证据缺口 · 浏览器 QA | 保留缺口 |
| M5-G6 | QA worktree 缺 `node_modules`，`npm run build` 无法在 QA 环境执行 | **已由集成关闭**：main 复跑 `npm install && npm run build` PASS（70 modules，JS 669.05KB / gzip 172.24KB，见 §11） | 关闭（集成复跑） |
| M5-G7 | `/v1/embeddings` 未命中 M3 商品回退 legacy 路径未在 M5 新增独立断言 | 残余覆盖缺口（代码保留回退，M0–M2 legacy 回归覆盖） | 保留缺口 |

## 10. 证据索引

| 证据 | 路径 / 标识 |
|---|---|
| M5 验收测试 | `backend/acceptance/m5/*.go`（17 测试函数 / 23 叶） |
| M5 详细结果 | `docs/v2/acceptance/m5/M5-RESULTS.md`、`docs/v2/acceptance/m5/README.md` |
| M5 浏览器复核 | `web/tests/m5/README.md`、`docs/v2/acceptance/browser/M4-M5-browser.md`（`74b3bf6`） |
| M5 延迟证据 | `docs/v2/evidence/M5-latency.md`（`f6f2074`）、`backend/acceptance/perf/m5_latency_test.go` |
| M5 集成记录 | `docs/v2/evidence/M5-integration.md`（`ad42d3d` 阶段 1 + 最终定稿） |
| M5 部署契约 | `docs/v2/DEPLOYMENT-CONTRACT.md`（`cd1f83c`）、`deploy/**` |
| 前序结果/回归 | `docs/v2/acceptance/{m0,m1,m2,m3,m4}/M*-RESULTS.md`、`docs/v2/evidence/M3-integration.md`、`M4-integration.md`、`M3-W-write-path.md` |
| QA 总计划 | `docs/v2/QA-PLAN.md` |
| 本轮日志（不入库） | `/tmp/m5qa/*.log`（m0–m5、writepath、perf、web-build） |

## 11. 集成终稿补记（M5 最终 main）

- **合并与版本**：QA 最终 `dd21888a49fd975c24d8cfdba4440aaec787a4ea` 已并入 main（merge `5f67611`）；最终 main HEAD 为本报告定稿所在的本地提交（`git log -1` / 见 `docs/v2/evidence/M5-integration.md`），未推送远端、工作树干净。QA 报告原始运行基线 `ad42d3d` 保留不改写；以下为集成在本 final main 上的独立复跑数字。
- **最终复跑（main，全部 PASS / 0 fail / 0 skip）**：
  - `cd backend && go build ./... && go vet ./... && go vet -tags=m5 ./acceptance/m5/...`：clean。
  - `go test -count=1 ./...` 与 `go test -race -count=1 ./...`：全部包 ok，0 失败（-race 下 store 54.3s）。
  - `go test -race -count=1 -tags=m5 ./acceptance/m5/...`：**17 测试函数 / 23 叶 / 0 fail / 0 skip（20.0s）**（`17` 顶层 PASS + `8` 子测试 PASS）。
  - `m0` PASS（123.7s）；`m1` PASS（179.0s）；`m2` PASS（11.7s）；`m3` PASS（10.6s）；`m4` PASS（12.5s，32 顶层函数 + 22 子测试，0 fail / 0 skip）。
  - `go test -race ./internal/m3integ/... -run 'TestD2|TestV1Embeddings|TestLegacyBatch'`：5 函数全 PASS（3.3s）。
  - `cd web && npm install && npm run build`：**PASS（70 modules，JS 669.05KB / gzip 172.24KB）**——补齐 QA worktree 未执行项（M5-G6 关闭）。
  - 写路径/延迟数字沿用 QA 在 `ad42d3d` 的复跑记录（本集成未重复重负载测量）：M4 bill-close p95 38.97ms / cost-import p95 44.94ms；M3-W 推理 p95 73.56ms / 批量 p95 21.94ms；`TestM5Latency` 附加 p50 209.7 / p95 440.2 / p99 636.9ms、流式 p95 169.9ms、批量 p95 20.1ms 达标，并发 8/32 引用 M5-P 报告 p95 4.8s / 21.0s；**50ms 附加延迟目标未达标**，**241.6ms 原端到端口径保留不改写**。
- **集成事实核对（pricing D2）**：QA 列为残余的「`pricing.Price` 未接线 `EndAt`/套餐」在 final main **已接线**：`backend/internal/pricing/service.go` `resolve()` 设置 `cfg.EndAt = in.EndAt` 并按 SKU/账户/受理时间调用 `PackageCover` 填 `cfg.PackageRemaining`；`backend/internal/gateway/{m3.go,m3_phase.go,m3_embed.go}` 均传 `EndAt`、`AccountID`；`backend/internal/m3integ` 的 `TestD2ResolveCrossMidnightAndPackage` 与 `TestD2EndToEndCrossMidnightAndPackageViaV1` 在 final main 复跑 PASS。该条来源是 M3 QA 旧残余（`M3-RESULTS` R2/D2），已由 M3 集成 2c（`docs/v2/evidence/M3-integration.md`）关闭，本报告 §3 T13 与 §9 M5-G4 已按事实更正；**不构成当前缺口**。
- **其余缺口保持原样**：D1/D2（T16 部分覆盖）、D3、N1 浏览器未覆盖 B1–B8、M5-G1 延迟未达标、M5-G2 legacy batches 行级边界（`/api/v2/batches` 覆盖）、M5-G3 部署缺口、M5-G5 截图/轨迹持久化、M5-G7 embeddings legacy 回退未新增独立断言——均未宣称已支持。

---

**签收说明**：M5 联验自动化验收通过；T01–T20 19 通过 / 1 部分（T16）；遗留缺口（性能 50ms 未达标、部署独立形态/Mock 运行时注入/可观测/密钥引用、T16 D1/D2、D3、浏览器未覆盖项、证据持久化）均已如实登记，不作为「已支持」宣称；QA 环境的 web build 缺项已由集成在 main 复跑补齐（PASS 70 modules）。后续是否补录浏览器层复验或推进性能/部署优化由协调人/产品决策。