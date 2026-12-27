# M2 验收（经营批次）

集成 checkpoint main `0b9cbbf`（B commerce `e96999e` → P planning `990e4e8` → UI `db03825` → QA `c61dfab` → E capacity `d429fba`，E 最后）。契约全文 [../contracts/M2-CONTRACTS.md](../contracts/M2-CONTRACTS.md)，QA 总计划 [../QA-PLAN.md](../QA-PLAN.md) §6.2。

本目录与 `backend/acceptance/m2/**` 一起构成 M2 独立黑盒验收：不改生产代码、不推远端、不碰仓库 `data/`，全部跑在 `t.TempDir()` 与脱敏夹具上。**全部真实断言，无永久 skip，0 pending**。

## 运行入口

```bash
cd backend
go test -race -tags=m2 ./acceptance/m2/...                                    # M2 全量（冻结面 + 业务）
go test -race -tags=m2 ./acceptance/m2/... -run 'TestT01|TestT06|TestT07|TestT08|TestR2|TestContract|TestCross'
go test -race -tags=m2 ./acceptance/m2/... -run 'TestM2'                       # 仅冻结面
go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v            # QA 容量（非 -race；文件 //go:build m2 && !race）
TF_M2E_CAP=1 TF_M2E_N=5000 go test ./internal/store -run TestM2ECapacityGovernance -v  # M2-E 双负载容量（E 复测口）
go test ./internal/store/... -run 'TestCompaction|TestM2ECompaction' -v        # 压缩/截断崩溃窗口与恢复语义
go test -race -tags=m0 ./acceptance/m0/...                                     # M0 回归（必跑）
go test -race -tags=m1 ./acceptance/m1/...                                     # M1 回归（必跑）
go test ./... && go test -race ./...                                          # 旧版基线（必跑）
```

## 覆盖矩阵（全部 ✅ 绿，0 跳过 0 失败）

### 冻结面（`TestM2*`，store 契约）

| 用例 | 内容 |
|---|---|
| `TestM2CommitReplayAndConflict` | `CommitM2` 同键同摘要回放原结果不重跑；异摘要 `IDEMPOTENCY_CONFLICT`；均不改状态 |
| `TestM2CommitM2PersistsAcrossReopen` | `ReadM2`/`CommitM2` 经 checkpoint+reopen 往返 |
| `TestM2EventAndAuditSameCommit` | 单次 `CommitM2` 内合同 + 权益 + 跨 SKU 锁定 + 事件 + 审计同一条日志 |
| `TestM2StateEmptyCollectionsMarshal` | 19 集合 `[]`、无 `m2` 键解码 nil 再编码 `[]` |
| `TestM2SensitiveFieldGuard*` | 裸输入/输出/密钥/token 等被拒、复合键通过（回执/事件/操作摘要三路） |

### 业务用例（`TestT01/T06/T07/T08/TestR2/TestContract/TestCross*`）

| 用例 | 内容 |
|---|---|
| `TestT01RequirementNormalization` | 三规格（独立 50k/10k、比例 5:1、10×(5k,1k)）标准化同双维，`derivation/ruleVersion` 保留 |
| `TestT01QuoteSimulationNoStateChange` | 报价三缓存情景只读不落态不占产能 |
| `TestT01MandatoryTermsBlockSign` | 缺必填条款（priceBase/floor/SLA）签署 422 + `missing` 明细 |
| `TestT06CrossSKUAtomicLockLastUnit` | 8 个跨 SKU 并发争抢最后一个可售单元仅一次成功（`-race`）；同键幂等；异内容 409；无部分占用 |
| `TestT07AdjacentWindowsAndMaintenance` | 相邻 `[a,b)`+`[b,c)` 不冲突；跨维护返回具体 `start/end/required/available/shortfall` 且不覆盖维护 |
| `TestT08LowHitStress` | 50k 命中 70%→40%：miss 15k→30k、extraCost `150.0000`（工厂承担）、`ensureAction` 含不降保障、无风险附加费字段 |
| `TestR2CapacityWritePath` | 唯一写入口 Reserve/Move/Release；Move 整套失败保留旧分配；If-Match 版本校验；Release 分片回 `idle`、台账归零 |
| `TestContractLifecycle` | 客户→价格→需求→报价→合同版本→签署→开通（权益+锁定号一次返回）→事件/审计同提交→项目开通与权益额度 |
| `TestContractActivateConflictNoPartial` | 第二份合同同窗争抢失败，无合同生效/权益/锁定/分片残留 |
| `TestContractRenewChangeTerminate` | 续约仅新增时段；变更先验后换失败保旧；终止释放全部锁定（reservation released/slice idle/台账归零） |
| `TestCrossCuttingAuthzIsolation` | 401/403、sales 无 price.publish、admin 无隐式业务/财务权 |

## 架构评审补项（已验）

1. **合同、权益与跨 SKU 产能锁定同一次提交**：`TestM2EventAndAuditSameCommit`（store 层单条日志）+ `TestContractLifecycle`（HTTP 层 activate 后 contract active/entitlement/reservation/slice 同现、`ContractActivated`+`ReservationLocked`+`CapacityLocked`+审计同 outbox）。
2. **任一时窗冲突无部分开通**：`TestContractActivateConflictNoPartial`（第二合同冲突后 reservations/slices/serviceItems/contracts 四维计数不变）。
3. **低缓存命中不降保障/不加风险费/不追溯改价**：`TestT08LowHitStress`（miss 重算 + `ensureAction` 不降保障 + 无 `surcharge`/`riskFee` 字段）。

## 容量与恢复（M2-E，非 `-race`）

双负载（keyed Commit / CommitM1 每次追加 1 Offer）1000/5000 的数字、对比 M0/M1 基线与 E 报告，见 [M2-RESULTS.md](M2-RESULTS.md) §3。压缩/截断崩溃窗口、旧检查点回退不丢已确认提交/幂等回执/待投递 outbox 由 `internal/store` 的 `TestCompactionCrashSafe`（子进程，三处 `BeforeRename` 窗口 `exit(17)`）+ `TestCompaction*` + `TestM2ECompactionSubQuadratic` 覆盖（QA 已复跑 6/6 通过）。

## 已知 Track 偏差（不阻塞，见 M2-RESULTS.md §4）

1. 同台账窗口 Move 未做净额结算（仅不相交窗口用例可断言）。
2. commerce `Release` bump ledger 版本但不 emit `CapacityLocked`（后续 `Reserve` 事件 revision 连续性待收口）。
3. 维护窗口无创建端点（契约未定义，QA 以 `CommitM2`/`st.Mutate` 预置 `MaintenanceWindow`/M1 lines/capacity）。
4. T18 定时生效/折扣执行留 M3。

## 待人工项

- 浏览器角色链路（`web/tests/m2/`）：M2-UI 合并后可跑，按 sales/commerce/ops/planner/tenant_admin 角色跑商机→报价→签约→锁定→项目开通链路。