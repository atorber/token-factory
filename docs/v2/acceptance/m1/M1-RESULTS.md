# M1 验收结果、容量复测与风险证据

验收基线：M1 契约冻结 main `4fc95cb`，M1-S/Q/P/UI/QA 五条 Track **集成 checkpoint main `58fb793`**（identity 七个 M1 读动作接线、SubjectFromRequest、main.go 四模块 Mock 装配）。QA 分支 `atorber/tf-v2-m1-qa`（在 `4fc95cb` 冻结面基础上 merge `58fb793`）。

M1 验收由两阶段构成，均为真实断言、**0 跳过 0 pending**：
1. 冻结面（`4fc95cb` 即可跑，commit `cdfb8c0`）：`CommitM1`/`ReadM1` 幂等、事件+审计同提交、敏感字段守卫、`M1State` 空集合 `[]`、容量复测。
2. 业务用例（`58fb793` 集成后）：`TestT02/T03/T04/T05/TestR1/TestRelease` 与 M1 写路径横切。

## 1. 运行入口与结果

```bash
cd backend
go test ./...                                    # 旧版基线（默认）
go test -race ./...                              # 旧版并发回归
go vet ./...
go test -race -tags=m0 ./acceptance/m0/...       # M0 回归 56 项
go test -race -tags=m1 ./acceptance/m1/...       # M1 全量（竞态）
go test -tags=m1 ./acceptance/m1/... -run TestM1CapacityBaseline -v   # 容量数值（非 -race）
```

| 套件 | 结果 |
|---|---|
| `go build ./...` / `go vet ./...` | clean |
| `go test ./...` + `go test -race ./...` | PASS（0 失败） |
| `go test -race -tags=m0 ./acceptance/m0/...` | PASS（56 通过 / 0 失败 / 0 跳过，M0 未回退） |
| `go test -race -tags=m1 ./acceptance/m1/...` | **49 叶子通过 / 0 失败 / 0 跳过** |

叶子分布：冻结面 23（`TestM1CommitReplayAndConflict` 1、`TestM1CommitM1PersistsAcrossReopen` 1、`TestM1EventAndAuditSameCommit` 1、`TestM1StateEmptyCollectionsMarshal` 1、`TestM1SensitiveFieldGuardReceipts` 16、`TestM1SensitiveFieldGuardEvents` 1、`TestM1SensitiveFieldGuardOperation` 1、`TestM1CapacityBaseline` 1）；业务 26（`TestT02` 1、`TestT03` 1、`TestT03BaselineUsable` 5、`TestT04MixedPreheatRollback` 1、`TestT04SplitScaleAndCommission` 1、`TestT05` 4、`TestR1` 5、`TestR1BaselineDedup` 1、`TestReleaseDelivery` 1、`TestReleaseLine` 1、`TestWritePath*` 5）。

## 2. 业务用例覆盖（全部真实断言）

- **TestT02**（供应/试租）：首选 A100 部分交付（`BatchPlan [4,4]`，quantity 12 → 两批各 4 卡）；底座报无基线替代 B200 且 `offerId` 不自动改；逐批 `acceptedCards`/`billFrom`（+1h 滞后）正确；待测量机接受后 `TrialRentCost.kind=trial` 可查（金额 `rate×cards` 十进制精确）；`SetCertified(A100)` 后第二批 `billTo` 从 trial(+24h) 重算为 rent(+720h)、charge kind → `rent`；需求单 8/12 → `partiallyDelivered`。
- **TestT03**（配方/QA）：同模型换精度 fp16→int8 后，新基线认证触发旧基线自动 `retired`（`retireReason` 含 `precision`）→ 不可直接投产；新 `BaselineRun` 报告含 `inputTps/hitTps/outputTps`（1000/700/200）与 `targetHitRatio`/`measuredHitRatio`。`TestT03BaselineUsable` 另钉死 `checkBaselineUsable` 对 precision/machine/engine/topology 四维切换均拒绝。
- **TestT04**（产线）：混合线预热失败 → 本次修订 `retired`、增量 groups/instances/allocations 回收、线回 `planned`、`LinePreheatFailed` 事件；分离线 D-only 扩容 1→3 保留 P=1；`commission` 后 `CapacitySnapshot` 供给更新（`sellableOutputTps=200`）。
- **TestT05**（容量）：`capacity.ComputeSnapshot` 联合瓶颈——KV 饱和(`kv=150`)→`bottleneck=kv`、可售 min=150（非 P 峰值 1000）；D 不健康→`bottleneck=d`、可售 0/0；健康分离→`bottleneck=d`；混合→整组联合点不重复扣减。
- **TestR1**（计量规则）：`0≤H≤I`（`MissTps`/`ValidateFeasiblePoint` 拒绝 H>I、负 I）；零输入无样本（`AggHitRatio`）；同一压测窗口可行点/不可跨场拼接（`ValidateFeasibleSet`）；保守同点覆盖（`WithinPoint`）；规模外推整组不重复乘副本（`ScaleEstimate(coversWholeGroup)`）；基线组去重（同配方同 scenario 两次压测仅一条 testing 基线）。
- **TestRelease**：交付释放回执 + `ResourceReleased`（payload 含 `releaseReceipt`）+ release 费用行 + 需求单 released；产线释放回执 + 卡数回收（`reclaimedCards=8`，`Allocation` 移除）+ 状态 offline。D 扩容不动 P 见 TestT04。
- **TestWritePath\***：无授权 403 / 未登录 401；跨边界隔离（`limited` 仅 `demand.submit` 可写不可读 → 403，`planner` 可读）；`Idempotency-Key` 同键回放原结果 / 异内容 409 `IDEMPOTENCY_CONFLICT` / `If-Match` 过期 409 `REVISION_CONFLICT`；审计与 `DeliveryAccepted` 事件同提交；敏感字段守卫在 HTTP 面（`thresholds` 裸键 `input` → 422，复合键 `inputTps` → 通过）；幂等重放按当前权限（撤销 `demand.submit` 后同键重放 → 403）。

## 3. 容量复测（58fb793，store 未改，M1 `m1` 字段已含）

| 负载 | N | commits.jsonl | 每提交均值 | snapshot | 提交耗时 | 冷启恢复 |
|---|---|---|---|---|---|---|
| keyed Commit（真实写路径，累计回执） | 100 | 6,232,380 B | 61,767.7 B | 67,797 B | 1.60 s | 57.8 ms |
| keyed Commit | 1000 | 117,536,283 B | 117,480.7 B | 179,400 B | 17.80 s | 964.6 ms |
| CommitM1 每提交追加 1 Offer | 100 | 7,134,093 B | 70,784.8 B | 85,673 B | 1.66 s | 64.7 ms |
| CommitM1 每提交追加 1 Offer | 1000 | 207,506,495 B | 207,450.9 B | 359,274 B | 22.51 s | 1.61 s |

空 `m1` 信封 267 B。**结论**：keyed Commit 超线性（O(n²) 回执全量内嵌）仍在，M0 §3 外推 10k 次约 1.2 GB；M1 领域集合按需追加时参与同一后像机制（`CommitM1` 每提交随 N 增长），聚合越多日志/快照/恢复越重。**建议**（沿用 M0，M1 加重）：日志压缩/检查点截断或 receipts/outbox/inbox 与 M1 大集合索引外置/分段，达阈值 compaction，应列为 M1 交付前容灾必办项。

## 4. 生产缺陷与 Track 偏差裁定

- **冻结面 + 业务面均未发现会导致验收失败的实现缺陷**；未改任何生产代码。
- **契约偏差（判定并记录，未改生产代码，由协调人决定是否退回 Track）**：
  1. **S：`TrialCostRecorded` 事件未单独 emit**（契约 §5 事件表列有该事件）。实际：S 在验收/释放时写 `TrialRentCost` 行 + identity 审计，聚合事件仅 `DeliveryAccepted`/`ResourceReleased`。**判定**：属契约事件缺口。建议归属 **S** 补发 `TrialCostRecorded`（或协调人裁定该事件是否从契约删除）。
  2. **S：替代机型确认无写端点**（契约 §4.1 本身未定义确认路径）。S 按契约仅在需求单上报告 `alternatives`、`offerId` 不自动改。**判定**：契约语义如此，非缺陷，记录为偏差。
  3. **P：`rollback` 无专用事件类型、`/operations/{id}` 未实现**（任务状态经 `MockRuntime.Tasks`/产线状态观察）。契约 §5 事件表无 rollback 事件、§4.3/§7.7 明确 M1 采用同步写命令 + worker 推进 task。**判定**：符合契约「同步写命令」裁定，非缺陷，记录为偏差。
  4. 完整预留/抢占/分片锁定（R2 全量）契约留 M2——非 M1 缺陷。

## 5. 待人工项

- 浏览器角色链路（`web/tests/m1/`）：M1-UI 合并后按角色跑完整链路，保存操作轨迹/请求号/决策版本。

## 6. 环境与证据

- commit：`4fc95cb`（冻结）→ merge `58fb793`（集成）；QA 分支 `atorber/tf-v2-m1-qa`。
- 环境：macOS 26.6.2 · Apple Silicon · Go 1.24.3。
- 数据：全部 `t.TempDir()`；未读写仓库 `data/`，未推远端，未删 worktree。
- 容量数值以非 `-race` 为准（`-race` 下恢复耗时约为 4–10 倍）。