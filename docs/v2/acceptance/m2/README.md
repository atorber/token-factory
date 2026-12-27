# M2 验收（经营批次）

M2 基线冻结 main `9be7cb8`（含 §6 容量契约与 `CapacityLocker` 补充）。契约全文 [../contracts/M2-CONTRACTS.md](../contracts/M2-CONTRACTS.md)，QA 总计划 [../QA-PLAN.md](../QA-PLAN.md) §6.2。

本目录与 `backend/acceptance/m2/**` 一起构成 M2 独立黑盒验收：不改生产代码、不推远端、不碰仓库 `data/`，全部跑在 `t.TempDir()` 与脱敏夹具上。**全部真实断言，无永久 skip。**

## 交付阶段（与 M1 同款两阶段）

1. **冻结面（`9be7cb8` 即可跑，✅ 已绿）**：`CommitM2`/`ReadM2` 幂等重放与冲突、事件 + 审计 + 权益 + 跨 SKU 锁定同一次提交、敏感字段守卫（裸 `input`/`output`/`key`/`token` 等被拒、复合 `inputTps`/`outputTps`/`hitTps`/`ioRatio`/`missTps*` 通过）、`M2State` 19 集合空数组 `[]`、容量复测。已落在 `backend/acceptance/m2/`（`//go:build m2`，无附加标签），**真实断言 0 跳过**。
2. **业务用例（commerce/planning/M2-E 集成 checkpoint 就绪后）**：`TestT01/T06/T07/T08/TestR2/TestContract/TestCapacity*` 与横切，落在 `backend/acceptance/m2/m2_tracks_test.go`（`//go:build m2 && m2tracks`），集成 SHA 转来后免除 `m2tracks` 标签、对真实 handler 收口签名并复跑定稿。**不以 skip 占位**——未合入处登记在下方阻塞矩阵。

## 运行入口

```bash
cd backend
go test -race -tags=m2 ./acceptance/m2/...                                    # M2 全量（冻结面 + 业务 + 容量）
go test -race -tags=m2 ./acceptance/m2/... -run 'TestT01|TestT06|TestT07|TestT08|TestR2|TestContract|TestCapacity'
go test -race -tags=m2 ./acceptance/m2/... -run 'TestM2'                       # 仅冻结面
go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v            # 容量数值（非 -race；文件 //go:build m2 && !race，-race 下不编译）
M2_QA_HEAVY=1 go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v  # +5000（M2-E 落地后默认）
# 业务用例在集成 checkpoint 就绪后（去掉 m2tracks 标签之前可先单独编译自检）：
# go test -race -tags=m2,m2tracks ./acceptance/m2/... -run 'TestT01|TestT06|TestT07|TestT08|TestR2|TestContract|TestCapacity'
go test -race -tags=m0 ./acceptance/m0/...                                     # M0 回归（必跑）
go test -race -tags=m1 ./acceptance/m1/...                                     # M1 回归（必跑）
go test ./... && go test -race ./...                                          # 旧版基线（必跑）
```

## 冻结面覆盖矩阵（✅ 绿，随 `9be7cb8` 冻结即可跑）

| 用例 | 内容 |
|---|---|
| `TestM2CommitReplayAndConflict` | `CommitM2` 同键同摘要回放原结果不重跑；异摘要 `IDEMPOTENCY_CONFLICT`；均不改状态 |
| `TestM2CommitM2PersistsAcrossReopen` | `ReadM2`/`CommitM2` 经 checkpoint+reopen 完整往返（需求双维 50k/10k、`source.kind=independent`） |
| `TestM2EventAndAuditSameCommit` | **架构评审必验**：单次 `CommitM2` 内合同 `active` + 权益 + 两条跨 SKU `Reservation` + 两片 `CapacitySlice` + 4 事件(`ContractActivated`+`ReservationLocked`×2+`CapacityLocked`)+ 审计(`contract.activate`) 落**同一条日志** |
| `TestM2StateEmptyCollectionsMarshal` | 19 集合空数组 `[]`、无 `m2` 键解码为 nil 再编码为 `[]` |
| `TestM2SensitiveFieldGuardReceipts` | 裸 `input/output/key/token/prompt/content/messages/secret/credential/password` 与凭据模式被拒；复合名通过 |
| `TestM2SensitiveFieldGuardEvents` | 事件 payload 裸保留字被拒、`ReservationLocked` 复合 payload 通过 |
| `TestM2SensitiveFieldGuardOperation` | 凭据式 `PayloadDigest` 被拒、干净摘要通过 |
| `TestM2CapacityBaseline` | keyed/`CommitM1`/`CommitM2` 三负载 100/1000（5000 重载可选）容量 + 磁盘 + 提交 + 恢复（`//go:build m2 && !race`，数字非 `-race`） |

## 业务用例规格（`m2_tracks` 冻结后随集成实跑）

以下为每个业务用例的**判定规格**，`backend/acceptance/m2/m2_tracks_test.go` 按此落为真实断言。夹具统一：固定时钟 `2026-12-28T00:00:00Z`、工作日 09:00–18:00、已知 M1 报价（A100 `rate=1.25`、H100 `rate=2.40`）、已知 M1 产线/容量/基线/offer、客户 `cust-acme`。

### TestT01 需求标准化与报价模拟（P01/P06）

- **三规格同双维**：`/api/v2/requirements/normalize` 或 `Requirement` 写路径，对
  独立 `(50000,10000)`、比例 `ioRatio=5:1` 结合 `outputTps=10000`、10 单元 `units=10, unitInputTps=5000, unitOutputTps=1000` 分别标准化，三者 `spec.inputTps=50000`、`spec.outputTps=10000` 完全相同；`Requirement.source` 保留原始 `kind`/原始字段，`spec.derivation/ruleVersion` 填折算来源与规则版本。
- **报价三缓存情景**：`POST /api/v2/quotes/simulate`（含价格版本+时窗）返回 `scenarios` 三种 `kind`（economic/conservative/stress），各自 `hitRatio/leadTimeDays/cost/profit/assumptions/validUntil`，`stress` 以零命中计算缺口；模拟**不发事件、不新增 Quote 行、不写产能**（读回 `ReadM2` 断言 `Quotes`/`CapacitySlices` 不变）。
- **缺必填条款禁生效**：缺时窗/规格/价格版本/保底/SLA 任一 → `POST /api/v2/contracts/{id}/sign` 返回 422 或 `CAPACITY_CONFLICT`，`Contract.status` 不进入 signed。

### TestT06 跨 SKU 并发 + 原子锁定时窗（P06/R2）

- **并发争抢最后一个单元**：两条 SKU 指向同一物理线、同一窗口，可用产能只剩 `(≤1,≤1)` 可售单元；`N` 个并发 `POST /api/v2/reservations`（各带唯一 `Idempotency-Key`）。断言：**恰一个** 201、其余 `CAPACITY_CONFLICT`/409、`-race` 下无数据竞争；成功锁定的 `CapacitySlice` 占用与余量一致，失败请求无 `Reservation`/`CapacitySlice` 残留（无部分占用）。
- **同键幂等**：成功请求同键同摘要重放返回原 `{reservationIds}` 不新增锁定；异内容同键 409 `IDEMPOTENCY_CONFLICT`。
- **原子时窗**：同一 contract 多时窗，仅一个时窗不足 → 整份失败、无任何 `Reservation`/`CapacitySlice` 残留（全部时窗成功才生效）。
- **分片与混合约束**：相同负载按比例分片到多条合格线；禁止把两条互不连通混合线分别当 P/D 拼接；分离线同时校验 P/D/KV 传输限制（联合瓶颈 min(P,D,KV)）。

### TestT07 相邻窗口与维护（P06）

- **相邻不相交**：`[09:00,12:00)` 与 `[12:00,18:00)` 的锁定互不冲突（左闭右开）。
- **跨维护冲突**：`MaintenanceWindow` 覆盖 `[11:00,13:00)`，锁定 `[09:00,18:00)` → `CAPACITY_CONFLICT`，`details.start/end` 落在 `[11:00,13:00)`，`required/available/shortfall` 二元组齐全、`shortfall` 可推早时段+瓶颈+待补量；维护缺口不得被锁定覆盖（冲突时维护时窗分片仍 `maintenance`）。

### TestT08 低命中压力（P02/P08/R3）

- 输入 50000、命中 70%→40%：`MissTpsBaseline=15000`、`MissTpsActual=30000`（重算公式）。
- `LowHitStressRecorded` 记录：`threshold`、`sampleNote`、`costBaselinePoint`（指向 M1 实测基线/可行点）、`ensureAction` 非空；`extraCost` 由工厂承担。
- **无风险附加费 / 保障不下调 / 不追溯改价**：低命中前后该 contract 服务项保障量不变、无新增收费行、既有报价/合同价格版本不变（读回比对价格版本与保障容量）。
- 成本基于已知 M1 基线，禁止对已含命中影响的基线再放大（对同一基线点只应用一次命中影响）。

### TestR2 唯一产能写入口（R2）

- 唯一写入口 `Reserve`/`Move`/`Release`（`POST /api/v2/reservations`、`/move`、`/release`）；无其他路径可改 `CapacitySlice`/`Reservation`。
- `If-Match`/版本校验：过期 `expectedVersion` → 409 `REVISION_CONFLICT`；同版本幂等。
- `Move` 整套迁移：目标窗口不足 → 整套失败、旧分配完整保留、无 partial 迁移。
- `Release`：分片回 `idle`、`Reservation` 状态 `released`、余量回收。
- 智能保留：契约内稀缺候选（如指定模型需求）优先保留，可重排可迁移分片；求解失败返回冲突窗口+瓶颈组+待补量。

### TestContract 合同生命周期（合同/项目开通）

- 版本追加不可变：新增 `ContractVersion` 不改旧版本；`version` 单调递增。
- 签署 `sign`：`expectedVersion` 匹配 + 必填条款齐 → `signed`，写审计 + `ContractSigned` 事件（同提交）。
- 开通 `activate`：`serviceItems`+`expectedVersions` → 一次返回 `{entitlements[],reservationIds[],version}`；权益（entitlements）+ 锁定号（reservationIds）齐全；冲突返回 `CAPACITY_CONFLICT` 且无权益/锁定残留。
- 续约 `renew`：仅新增时段产生锁定，不动既有时段分配。
- 变更 `change`：先校验新方案再替换旧分配；新方案不合格 → 返回冲突、旧分配/旧版本保留。
- 终止 `terminate`：释放全部锁定（分片回 `idle`）+ `Contract` `terminated` + `ReservationReleased`/审计同提交。
- 项目开通 `POST /api/v2/projects` + `GET /api/v2/projects/{id}/entitlements`：权益/额度列表可见、额度双维正确。

### TestCapacity* / M2-E 语义（容量与恢复，§6.3）

- 同负载复测 keyed Commit 与追加 Offer（`CommitM1`）1000/5000（`M2_QA_HEAVY=1` 时 5000），对比 M0/M1 基线；`TestM2CapacityBaseline` 已测三负载 100/1000。
- 压缩/截断各崩溃窗口（`platform.FaultHook` 四注入点 + 断电点子进程）不丢已确认提交、幂等回执、待投递 outbox；旧检查点回退可恢复。
- 压缩/截断后 M0/M1 恢复/损坏/旧库只读语义一致。

### 横切

- 权限/隔离：`sales` 仅本人客户、`commerce`/`planner`/`ops`/`tenant_admin` 越界 403；成本/毛利字段对无分授角色隐藏；**admin 无隐式财务权**。
- 审计与事件同提交（如 `ContractActivated` 与审计同一条 `CommitM2`，冻结面已在 store 层验证）。
- 幂等重放按当前权限 + 字段过滤（撤权后同键重放 403/字段收窄）。
- 敏感字段守卫：HTTP 面裸 `input`/`output`/`key`/`token` 被拒（422/`store.ErrSensitive`），复合键通过。

## 阻塞矩阵（集成 checkpoint 前）

| 阻塞项 | 依赖 Track | 影响 | 处置 |
|---|---|---|---|
| `internal/commerce` 未合入 | M2-B | `TestT01`(报价/合同签署)、`TestContract`(sign/change/terminate/project) 无法对真实 handler 断言 | 规格已冻结在 `m2_tracks_test.go`（`//go:build m2 && m2tracks`），转 SHA 后收口 |
| `internal/planning` 未合入 | M2-P | `TestT06`(并发锁定)、`TestT07`(维护)、`TestT08`(低命中)、`TestR2`(Reserve/Move/Release)、`TestCapacity*`(压缩/截断) 无法实跑 | 同上 |
| M2-E 日志压缩/截断/索引外置未合入 | M2-E | `TestCapacityCompaction*`/`TestCapacityTruncation*` 与 5000 次对比无法实跑；当前 store 仍 O(n²) | 已测三负载 100/1000 基线，落地后同负载复测 |

这些不是 skip：测试以真实断言存在于 `m2_tracks` 文件，只在依赖未合入时不参与编译。

## 已知 Track 偏差（随集成复核，见 M2-RESULTS.md §4）