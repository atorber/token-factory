# M2 验收结果、容量复测与缺陷清单

验收基线：M2 契约冻结 main `9be7cb8`；集成 checkpoint main `0b9cbbf`（B commerce `e96999e` → P planning `990e4e8` → UI `db03825` → QA `c61dfab` → E capacity `d429fba`，E 最后）。QA 分支 `atorber/tf-v2-m2-qa`，在 `0b9cbbf` 上追加本批最终验收 commit。

本批去掉业务用例的 `m2tracks` 构建约束（保留 `m2` 标签），对真实 commerce/planning 收口签名与请求形状，全部真实断言运行并定稿。

## 1. 运行入口与结果

```bash
cd backend
go build ./... && go vet ./...
go test ./... && go test -race ./...                    # 旧版基线
go test -race -tags=m0 ./acceptance/m0/...               # M0 回归
go test -race -tags=m1 ./acceptance/m1/...               # M1 回归
go test -race -tags=m2 ./acceptance/m2/...               # M2 全量（冻结面 + 业务）
go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v   # QA 容量（非 -race）
TF_M2E_CAP=1 TF_M2E_N=5000 go test ./internal/store -run TestM2ECapacityGovernance -v
go test ./internal/store/... -run 'TestCompaction|TestM2ECompaction' -v
```

| 套件 | 结果 |
|---|---|
| `go test ./...` + `go test -race ./...` | PASS（旧版基线未回退） |
| `go test -race -tags=m0 ./acceptance/m0/...` | **PASS（M0 56 叶子，205.6 s）** |
| `go test -race -tags=m1 ./acceptance/m1/...` | **PASS（M1 49 叶子，341.9 s）** |
| `go test -race -tags=m2 ./acceptance/m2/...` | **40 叶子通过 / 0 失败 / 0 跳过 / 0 pending（14.5 s）** |
| `TestM2CapacityBaseline`（非 `-race`） | PASS（1/1，87.9 s） |
| `TestM2ECapacityGovernance`（1000/5000，非 `-race`） | PASS（§3） |
| store 压缩/截断/崩溃窗口 | **6/6 PASS（22.2 s）** |

叶子分布：冻结面 29（`TestM2CommitReplayAndConflict` 1、`TestM2CommitM2PersistsAcrossReopen` 1、`TestM2EventAndAuditSameCommit` 1、`TestM2StateEmptyCollectionsMarshal` 1、`TestM2SensitiveFieldGuardReceipts` 23、`TestM2SensitiveFieldGuardEvents` 1、`TestM2SensitiveFieldGuardOperation` 1）；业务 11（`TestT01*` 3、`TestT06` 1、`TestT07` 1、`TestT08` 1、`TestR2` 1、`TestContract*` 3、`TestCrossCuttingAuthzIsolation` 1）。

## 2. 逐用例验收结论（M2-CONTRACTS §6.2 全覆盖）

| 用例 | 结论 |
|---|---|
| **TestT01** | ✅ 三规格（独立 50k/10k、比例 5:1、10×(5k,1k)）经 `POST /api/v2/requirements/normalize` 生成同一双维 (50000,10000)，`spec.derivation=kind`/`ruleVersion` 保留；报价模拟（`/quotes/simulate`）返回三缓存情景 economic/conservative/stress 且只读（Quotes/Reservations/CapacitySlices 不变）；缺必填条款（无 priceBaseIds/floorGroup/SLA）签署 → 422 + `details.missing`。 |
| **TestT06** | ✅ 8 个跨 SKU 并发（各唯一 Idempotency-Key）争抢最后一个 50000/10000 可售单元，**仅 1 次 201**、7 次 `CAPACITY_CONFLICT`（`-race` 无数据竞争）；同键重放原结果、异内容同键 409；无部分占用（Reservations/Slices 恰 1/1）。 |
| **TestT07** | ✅ 相邻 `[tw0,tw1)`+`[tw1,tw2)` 均成功；跨维护 `[tw2,tw3)` 锁定 → `CAPACITY_CONFLICT`，`details.start/end/required/available/shortfall` 齐全且落在维护时窗，维护缺口不被覆盖。 |
| **TestT08** | ✅ 输入 50k 命中 70%→40%：`MissTpsBaseline=15000`→`MissTpsActual=30000`、`TargetHitTps=35000`/`MeasuredHitTps=20000`；`ExtraCost=150.0000`（工厂承担）；`EnsureAction` 含「不降低保障量」；`CostBaselinePoint/Threshold/SampleNote` 齐全；无 `surcharge`/`riskFee` 字段。 |
| **TestR2** | ✅ 唯一写入口 Reserve/Move/Release；Move 至无产能窗口整套失败**保留旧分配**；If-Match 过期 409 / 正确释放后分片 `idle`、台账 `Reserved=0`；`planning.Service` 满足 `platform.CapacityLocker`。 |
| **TestContract** | ✅ 版本追加不可变；签署；开通一次返回 `{entitlements(1),reservationIds(1),version}`；续约同窗 0 新增/新窗 +1；变更超额（150k/30k > 100k/20k）冲突**保留旧版本**；终止后全部 reservation `released`、slice `idle`、台账归零；项目开通 + 权益/额度 1/1。 |
| **TestCapacity / M2-E** | ✅ 双负载 1000/5000 复测（§3）；压缩/截断崩溃窗口 + 旧检查点回退不丢已确认提交/幂等回执/待投递 outbox（§3.2）。 |
| **横切** | ✅ 401 未登录 / 403 越权；sales 无 `price.publish`；admin 无隐式业务/财务权（对 `/api/v2/*` 403）；敏感字段守卫由冻结面 `TestM2SensitiveFieldGuard*` 覆盖。 |

### 架构评审补项（已验）

1. **合同、权益与跨 SKU 产能锁定同一次提交**：store 层 `TestM2EventAndAuditSameCommit` 断言单条 `platform.Commit` 含 contract+entitlement+2 跨 SKU 锁定+事件+审计；HTTP 层 `TestContractLifecycle` 断言 activate 后 contract `active`、entitlement、reservation、slice 同现且 `ContractActivated`+`ReservationLocked`+`CapacityLocked`+审计 `contract.activate` 同 outbox。
2. **任一时窗冲突无部分开通**：`TestContractActivateConflictNoPartial` 断言第二份合同激活冲突后 reservations/slices/active services/active contracts 四维计数与冲突前完全一致。
3. **低缓存命中不降保障/不加风险费/不追溯改价**：`TestT08LowHitStress` 断言 miss 重算、`EnsureAction` 保供动作、无风险附加费字段。

## 3. 容量与恢复复测（M2-E，非 `-race`，压缩开启默认 4 MiB）

「目录总字节」= m0 数据目录全部持久化文件（commits.jsonl + snapshot.json + snapshot.prev.json + head）。

| 负载 | N | 目录总字节 | commits.jsonl | snapshot | 每提交均值 | 提交耗时 | 冷启恢复 |
|---|---|---|---|---|---|---|---|
| keyed Commit（累计回执） | 1000 | 3,194,656 B | 2,818,929 B | 188,727 B | 3,194 B | 22.39 s | 44 ms |
| keyed Commit | 5000 | 2,186,197 B | 728,738 B | 728,727 B | 437 B | 2m50.1 s | 33 ms |
| CommitM1 每次追加 1 Offer | 1000 | 4,116,458 B | 3,659,223 B | 229,834 B | 4,116 B | 30.06 s | 60 ms |
| CommitM1 | 5000 | 4,648,858 B | 2,789,360 B | 929,834 B | 929 B | 4m17.9 s | 63 ms |

**对比 M0/M1 基线（M1-RESULTS §3，store 未改）**：keyed 1000 日志 117,536,283 B → 2,818,929 B（**约 42×**）、恢复 964.6 ms → 44 ms；CommitM1 1000 日志 207,506,495 B → 3,659,223 B（**约 57×**）、恢复 1.61 s → 60 ms。**对比 E 报告**：keyed 1000/5000 = 3,194,656/2,186,197 B、恢复 39/31 ms；offer 1000/5000 = 4,116,458/4,648,858 B、恢复 41/61 ms——**复测与 E 报告一致（差异在计时噪声内）**。

**结论**：日志总量 O(n²)→O(n)，每提交均值随 N 摊薄至 437/929 B，冷启恢复由快照锚点缩短 22–27×；**压缩/截断目标达成**。残留风险：单次提交仍是全量后像序列化 + 3 次 fsync，提交耗时随 N 线性上升（keyed 22.39s→2m50s、offer 30.06s→4m18s），写放大未降到 O(n)——留待后续「增量日志 + 外置索引」（见 E 证据 §7）。

### 3.1 压缩/截断崩溃窗口与旧检查点回退

QA 复跑 `internal/store` 崩溃/回退套件，**6/6 通过**：

- `TestCompactionCrashSafe`：子进程在压缩三个 `BeforeRename` 窗口（快照 rename 前、日志换入前、日志换入后 head 重申前）`os.Exit(17)` 后重启，已提交回执 + outbox 不丢、回放无误。
- `TestCompactionCollapsesJournalAndRecovers`：显式 `Compact()` 后日志收缩、回执全量保留、区分 scope+key 回放、异内容 409、跨重启无损。
- `TestCompactionAutoThresholdKeepsSemantics`：低阈值多次自动压缩，100 回执跨重启无丢。
- `TestCompactionPreservesOutboxAndInbox`：压缩后 outbox 完整、inbox 去重语义保留。
- `TestCompactionLegacyLayoutImport`：旧布局无丢导入并可压缩（旧库只读边界不变）。
- `TestM2ECompactionSubQuadratic`：100 vs 400 keyed Commit 目录与日志不二次增长（截断生效）。

## 4. 缺陷与 Track 偏差清单（复现/期望/实际/归属）

未发现导致验收失败的实现缺陷；未改任何生产代码。

| # | 项 | 复现/期望 | 实际 | 归属 |
|---|---|---|---|---|
| D1 | 同台账窗口 Move 未净额结算 | Move 到与源分配**同一台账/窗口**（而非不相交窗口）时，应先释放旧占再按净额结算新占 | 实现按「先规划（旧占仍在）→ 释放旧 → 施加新」处理，共享台账时本批未做净额结算；本 QA 仅能对**不相交窗口**用例断言（窗口不同则无共享台账） | **P**（契约 §7.5 收口） |
| D2 | commerce `Release` 不 emit `CapacityLocked` | 合同终止释放产能后应 emit `CapacityLocked`（aggregate=ledger，revision 连续），后续 `Reserve` 事件 revision 连续 | 终止路径 bump ledger 版本但不发 `CapacityLocked`，后续同 aggregate `Reserve` 的 `CapacityLocked` revision 连续性受影响 | **B**（commerce）/ **P**（事件归属）裁定 |

两者均与集成证据 `docs/v2/evidence/M2-integration.md` §跨模块原子性复核的「已知 Track 风险」一致，不阻塞验收，留 Track 收口。

## 5. 待人工项

- 浏览器角色链路（`web/tests/m2/`）：M2-UI 已合并（web build 54 模块绿），按 sales/commerce/ops/planner/tenant_admin 角色跑商机→报价→签约→锁定→项目开通完整链路，保存操作轨迹/请求号/决策版本。

## 6. 环境与证据

- commit：集成 checkpoint `0b9cbbf` + 本批 QA commit（`atorber/tf-v2-m2-qa`）。
- 环境：macOS · Apple Silicon (darwin/arm64) · Go 1.24.3。
- 数据：全部 `t.TempDir()`；未读写仓库 `data/`，未推远端，未删 worktree。
- 容量数值以非 `-race` 为准（`TestM2CapacityBaseline` 文件 `//go:build m2 && !race`；双负载 1000/5000 经 `TF_M2E_CAP=1` 复测）。
- 证据文件：`README.md`（覆盖矩阵）、`../../QA-PLAN.md` §6.2（验收清单）、`../../evidence/M2-integration.md` / `M2-E-capacity.md`（集成/E 侧证据）。