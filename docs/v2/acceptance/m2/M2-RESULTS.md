# M2 验收结果、容量复测与阻塞证据

验收基线：M2 契约冻结 main `9be7cb8`（含 §6 容量契约与 `CapacityLocker` 补充）。**commerce（M2-B）/ planning（M2-P）/ M2-E 三条 Track 未合入**，集成 checkpoint 未就绪——本结果覆盖 M2 **冻结面**（`CommitM2`/`ReadM2` 幂等、事件+审计+权益+跨 SKU 锁定同提交、敏感字段守卫、`M2State` 空集合、容量复测），业务用例已落为真实规格与 `//go:build m2 && m2tracks` 测试待集成实跑。

QA 分支 `atorber/tf-v2-m2-qa`（在 `9be7cb8` 冻结面上新增，未 merge 任何 track SHA）。

## 1. 运行入口与结果（冻结面）

```bash
cd backend
go test ./...                                    # 旧版基线（默认）
go test -race ./...                              # 旧版并发回归
go vet -tags=m2 ./acceptance/m2/...
go test -race -tags=m2 ./acceptance/m2/... -v    # M2 全量（冻结面；容量文件 //go:build m2 && !race，-race 下不编译）
go test -race -tags=m0 ./acceptance/m0/...       # M0 回归
go test -race -tags=m1 ./acceptance/m1/...       # M1 回归
go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v   # 容量数值（非 -race）
```

| 套件 | 结果 |
|---|---|
| `go test ./...` + `go test -race ./...` | PASS（旧版基线未回退） |
| `go test -race -tags=m0 ./acceptance/m0/...` | PASS（M0 56 叶子，213.7 s） |
| `go test -race -tags=m1 ./acceptance/m1/...` | PASS（M1 49 叶子，352.7 s） |
| `go vet -tags=m2 ./acceptance/m2/...` | clean |
| 冻结面 `go test -race -tags=m2 ./acceptance/m2/...` | **28 叶子通过 / 0 失败 / 0 跳过（3.1 s）** |
| `TestM2CapacityBaseline`（非 `-race`） | **PASS（1/1，80.4 s）**，三负载 100/1000 数字见 §3 |

说明：`TestM2CapacityBaseline` 文件以 `//go:build m2 && !race` 标注——契约 §6.3 规定容量数字**非 `-race`**，且预-M2-E 的 O(n²) store 在 `-race` 下会令 100/1000 测量超出 10 分钟且产出无意义数字；故 `-race` 门只跑冻结面（并发敏感用例仍受竞态检测），容量走独立非 `-race` 入口。这是对 M1 同款容量测试的改进（M1 在 `-race` 全量里跑容量，白白慢且数字无效）。

冻结面叶子分布：`TestM2CommitReplayAndConflict` 1、`TestM2CommitM2PersistsAcrossReopen` 1、`TestM2EventAndAuditSameCommit` 1、`TestM2StateEmptyCollectionsMarshal` 1、`TestM2SensitiveFieldGuardReceipts` 22（子用例）、`TestM2SensitiveFieldGuardEvents` 1、`TestM2SensitiveFieldGuardOperation` 1。连同容量共 **29 叶子**。

## 2. 冻结面覆盖（全部真实断言）

- **TestM2CommitReplayAndConflict**：`CommitM2` 同键同摘要回放原结果且不重跑 callback；异摘要 `IDEMPOTENCY_CONFLICT` 且不改状态。
- **TestM2CommitM2PersistsAcrossReopen**：`CommitM2`/`ReadM2` 经 checkpoint+reopen 完整往返（Requirement 双维 50k/10k、`source.kind=independent`）。
- **TestM2EventAndAuditSameCommit**：**架构评审必验**——单次 `CommitM2` 内 contract `active` + entitlement + 两条跨 SKU `Reservation` + 两片 `CapacitySlice` + 4 事件（`ContractActivated`+`ReservationLocked`×2+`CapacityLocked`）+ 审计 `contract.activate` 落**同一份 journal commit**（`assertSameCommitJournal` 断言单条 `platform.Commit` 含全部标记），验证「合同、权益与跨 SKU 产能锁定同一次提交」的 store 层不变量。
- **TestM2StateEmptyCollectionsMarshal**：19 集合编码为 `[]` 无 `null`；`{}`（无 `m2` 键）解码为 nil 再编码为 `[]`。
- **TestM2SensitiveFieldGuardReceipts/Events/Operation**：裸 `input/output/key/token/prompt/content/messages/secret/credential/password` 与凭据模式（`sk-…`、`bearer …`）在回执/事件/操作摘要三路均被 `store.ErrSensitive` 拒绝；复合键 `inputTps/outputTps/hitTps/ioRatio/missTpsBaseline/missTpsActual/lockedInputTps/reservedOutputTps/targetHitRatio/derivation` 全通过。

## 3. 容量复测（9be7cb8，store 未改，`m2` 字段已含）

| 负载 | N | commits.jsonl | 每提交均值 | snapshot | store 目录全量 | 提交耗时 | 冷启恢复 |
|---|---|---|---|---|---|---|---|
| keyed Commit | 100 | 6,266,316 B | 62,103.7 B | 68,133 B | 6,390,392 B | 1.81 s | 62.5 ms |
| keyed Commit | 1000 | 117,872,619 B | 117,816.7 B | 179,736 B | 118,108,299 B | 20.68 s | 992.7 ms |
| CommitM1 追加 Offer | 100 | 7,168,029 B | 71,120.8 B | 86,009 B | 7,309,981 B | 1.91 s | 71.6 ms |
| CommitM1 追加 Offer | 1000 | 207,842,831 B | 207,786.9 B | 359,610 B | 208,258,385 B | 28.09 s | 1.64 s |
| CommitM2 追加 Requirement | 100 | 8,056,829 B | 80,008.8 B | 103,609 B | 8,216,381 B | 1.97 s | 73.8 ms |
| CommitM2 追加 Requirement | 1000 | 295,930,831 B | 295,874.9 B | 535,610 B | 296,522,385 B | 32.81 s | 2.32 s |

空 `m2` 信封 330 B。store 目录文件只有 `commits.jsonl` / `snapshot.json` / `snapshot.prev.json` / `head`（**无外置索引/分段/备份文件**——M2-E 未落地）。

**对比 M0/M1 基线（M1-RESULTS §3）**：keyed 1000 日志 117,536,283 B → 117,872,619 B（`m2` 字段使每次提交后像多 ~330 B，1000 次累计 +336 KB，+0.29%）；`CommitM1` 1000 日志 207,506,495 → 207,842,831 B。**结论**：keyed Commit 超线性（O(n²) 回执全量内嵌）仍在，`CommitM2` 集合按需追加时参与同一后像机制（每提交 295,874.9 B 随 N 增长），聚合越多日志/快照/恢复越重。**与 M0/M1 建议一致：日志压缩/检查点截断/receipts-outbox-inbox 与大集合索引外置/分段、达阈值 compaction 是 M2-E 待办项**（当前 store 未改）。

5000 次复测入口已备好（`M2_QA_HEAVY=1 go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v`），预-M2-E 的 O(n²) 会到 GB 级、耗时数分钟，故列为重载 opt-in；M2-E 压缩/截断落地后应改为默认并同负载复测 1000/5000 对比。

## 4. 阻塞与缺陷清单（复现/期望/实际/归属）

未发现冻结面验收失败。**未改任何生产代码。**

| # | 项 | 复现/期望 | 实际 | 归属 | 处置 |
|---|---|---|---|---|---|
| B1 | `internal/commerce` 未合入 | `TestT01`（报价模拟/签署）、`TestContract`（sign/change/terminate/project）对 `/api/v2` 真实 handler 断言 | 包不存在，测试以 `//go:build m2 && m2tracks` 规格落盘 | **M2-B** | 集成 checkpoint SHA 转来后收口签名、去掉 `m2tracks` 标签复跑 |
| B2 | `internal/planning` 未合入 | `TestT06`（跨 SKU 并发锁定）、`TestT07`（维护）、`TestT08`（低命中）、`TestR2`（Reserve/Move/Release） | 同上 | **M2-P** | 同上 |
| B3 | M2-E 压缩/截断/索引外置未合入 | `TestCapacityCompaction*`/`TestCapacityTruncation*`、5000 次对比、崩溃窗口不丢已确认提交/回执/outbox | store 仍 O(n²)，已测 100/1000 基线 | **M2-E** | 落地后同负载复测 + 崩溃窗口断言 |
| B4 | `identity/roles.go` 未按 §4.4 补 M2 动作 | 授权端点对 `customer.write/contract.activate/reservation.write/...` | `roleActions` 无 M2 动作（集成接线项 §7.6）；QA 测试以直写 grant 绕过授权端点，不受影响 | 集成 | 收口 §4.4 |

## 5. 待人工项

- 浏览器角色链路（`web/tests/m2/`）：M2-UI 合并后按 sales/commerce/ops/planner/tenant_admin 角色跑商机→报价→签约→产能锁定→项目开通完整链路，保存操作轨迹/请求号/决策版本。

## 6. 环境与证据

- commit：`9be7cb8`（M2 契约冻结，含 CapacityLocker 补充）。
- 环境：macOS 26.6.2 · Apple Silicon · Go 1.24.3。
- 数据：全部 `t.TempDir()`；未读写仓库 `data/`，未推远端，未删 worktree。
- 容量数值以非 `-race` 为准（`-race` 下恢复耗时约为 4–10 倍）。
- 证据文件：`docs/v2/acceptance/m2/README.md`（覆盖矩阵 + 业务规格 + 阻塞矩阵）、`docs/v2/QA-PLAN.md` §6.2（M2 验收清单）、`backend/acceptance/m2/**`（`//go:build m2` 冻结面 + `//go:build m2 && m2tracks` 业务面）。