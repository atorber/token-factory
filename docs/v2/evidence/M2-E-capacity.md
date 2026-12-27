# M2-E 平台容量治理证据（store 日志压缩 / 检查点截断）

2026-12-28，Token 工厂 M2-E 集成 worker。macOS 26.6.2 · Apple Silicon (arm64) · Go 1.24.3。全程合成数据 + `t.TempDir()`，未读写仓库 `data/`、未推送远端、未删除 worktree。

## 1. 方案与文件布局

M0/M1 单写者日志（`m0/commits.jsonl`）把**全量 State 后像 + 完整 Receipts/Outbox/Inbox 索引**内嵌进每一条 `platform.Commit` 记录。随着累积的回执与 M1 集合增长，每条记录的字节数随 N 增大，日志总量呈 **O(n²)**（M1 实测见 `docs/v2/acceptance/m1/M1-RESULTS.md` §3）。

**折中方案（冻结合同 §6.3 允许的「达阈值 compaction + 检查点截断」）**：不改变 `platform.Commit`/`Snapshot` 交换格式（因此 M0/M1/M2 访问器、JSON 标签、T20 四注入点、旧库只读边界全部不动），只做一件事——**到达阈值时把整段日志折叠成一条基线记录并原子换入**：

1. `publish()` 追加成功后累积 `pending`（本段自上次压缩已追加的字节数）；当 `pending >= compactThreshold`（默认 4 MiB，包级 `compactThreshold` 可调）则触发 `maybeCompact()`。
2. `compact()` 在写者锁内依次执行：`checkpoint()` 先落一份与当前后像一致的持久快照 → 以当前后像构造**一条**基线 `platform.Commit`（`Events` 为空增量，恢复只用 State/Receipts/Outbox/Inbox）→ 写 `commits.jsonl.compact` 临时文件并 fsync → `os.Rename` 原子换入 `commits.jsonl` → fsync 目录 → 重开追加 fd → `mark()` 重申 `head` 下界 → 清零 `pending`。
3. 每一步都是「临时写 + fsync + 原子 rename + 目录 fsync」，任何窗口崩溃只会留下**旧完整日志**或**新基线 + 快照**，二者恢复器都可证明完整。压缩失败只记日志不使已提交事务失败（提交已落盘，压缩是优化，下次发布重试）。

**保存/加载格式零改动**：`commits.jsonl`、`snapshot.json`、`snapshot.prev.json`、`head` 的编码与既有实现完全一致。新增的唯一文件是压缩期临时文件 `commits.jsonl.compact`（崩溃残留由 `recover()` 隔离进 `quarantine/`）。`State`/`IdentityState`/`M1State`/`M2State` 字段名与 JSON 标签、`Read*`/`Commit*`/`CommitState`/`CommitM1`/`CommitM2`/`Open`/`Close` 公开签名与语义均未改动。

## 2. 恢复语义（快照锚点）

`recover()` 原有逻辑要求日志从 sequence 1 连续。为支持截断后「基线 + 后续增量」的日志，新增一条分支：当首条记录 `sequence > 1` 时，仅在该序号存在**逐字节摘要一致**的有效快照时才以其为基恢复，否则拒启（`journal starts beyond a verifiable snapshot checkpoint`）。sequence 1 起的普通日志重放路径逐字未动，既有 T20 损坏/截尾/乱序/重复/未知版本断言全部保留。

## 3. 兼容与迁移注意

- **旧 `m0` 目录**：任意旧版（M0/M1 基线）`commits.jsonl`/`snapshot*.json` 均可直接 `Open` 读取；重新打开后第一次越过阈值的提交即触发压缩。旧库只读边界、`head` 下界、双快照回退语义不放松。
- **旧 `state.json`**：不升级、不播种、不改写；`ReadLegacy`/`ErrLegacy` 不变。
- **不放松的恢复保证**：只有可证明完整已提交前缀且无已提交缺失才恢复；压缩不丢任何已提交 receipts/outbox/inbox/inbox 状态。
- **集成接线**：`Compact()`（需时显式压缩，可选）与自动阈值压缩共用同一路径；本提交不新增对平台接口的依赖，M2-E 属 M2 批**最后合入**（见 M2-CONTRACTS §7.8）。

## 4. 测试与故障注入

- `TestCompactionCollapsesJournalAndRecovers`：显式 `Compact()` 后日志显著收缩、20 条回执全量保留、按 scope+key 回放原状态码/响应、异内容 409、跨重启回放无损。
- `TestCompactionAutoThresholdKeepsSemantics`：低阈值触发多次自动压缩，100 条回执跨重启无丢。
- `TestCompactionPreservesOutboxAndInbox`：压缩后 outbox offset 递增完整、inbox 去重语义保留。
- `TestCompactionLegacyLayoutImport`：写入期不压缩（默认高阈值）的旧布局被无丢导入并可压缩。
- `TestCompactionCrashSafe`（子进程）：在压缩三个 `BeforeRename` 窗口——快照 rename 前、日志换入前、日志换入后 head 重申前——`os.Exit(17)` 后重启，已提交回执 + outbox 不丢、回放无误。
- `TestM2ECompactionSubQuadratic`（默认套件）：100 vs 400 次 keyed Commit 下目录与日志均不随 N 二次增长，证明截断生效。
- `TestM2ECapacityGovernance`（`TF_M2E_CAP=1` + `TF_M2E_N`）：复现 M0/M1 双负载测量（见 §6）。

## 5. 运行入口与结果

```bash
cd backend
go test ./internal/store/...                                # 含 T20 全部 + 压缩/崩溃/截断
go test -race ./internal/store/...                          # 竞态
go test ./... && go vet ./...
TF_M2E_CAP=1 TF_M2E_N=1000 go test ./internal/store -run TestM2ECapacityGovernance -v   # 容量（非 -race）
TF_M2E_CAP=1 TF_M2E_N=5000 go test ./internal/store -run TestM2ECapacityGovernance -v
```

| 套件 | 结果 |
|---|---|
| `go build ./...` / `go vet ./...` | clean（0 报告） |
| `go test ./internal/store/...` | PASS（含 T20 全部 + 压缩/崩溃/截断/旧布局导入） |
| `go test -race ./internal/store/...` | PASS |
| `go test ./...` | PASS：14 个含测试包全部 ok，0 失败 |

## 6. 容量数字（非 -race，压缩开启，默认阈值 4 MiB）

基线（M1 `58fb793`，store 未改，仅 `commits.jsonl` 口径）：keyed Commit 1000 = 117,536,283 B / 每提交 117,480.7 B / 快照 179,400 B / 17.80 s / 964.6 ms；CommitM1 每提交追加 1 Offer 1000 = 207,506,495 B / 每提交 207,450.9 B / 快照 359,274 B / 22.51 s / 1.61 s。

本表「目录总字节」含 **m0 数据目录全部持久化文件**（commits.jsonl、snapshot.json、snapshot.prev.json、head）而不仅是 commits.jsonl；「每提交均值」= 目录总字节 ÷ N。

| 负载 | N | 目录总字节 | commits.jsonl | snapshot | 每提交均值 | 提交耗时 | 冷启恢复 |
|---|---|---|---|---|---|---|---|
| keyed Commit（累计回执） | 1000 | 3,194,656 B | 2,818,929 B | 188,727 B | 3,194 B | 21.87 s | 39 ms |
| keyed Commit | 5000 | 2,186,197 B | 728,738 B | 728,727 B | 437 B | 2m53.7 s | 31 ms |
| CommitM1 每次追加 1 Offer | 1000 | 4,116,458 B | 3,659,223 B | 229,834 B | 4,116 B | 22.71 s | 41 ms |
| CommitM1 | 5000 | 4,648,858 B | 2,789,360 B | 929,834 B | 929 B | 4m32.5 s | 61 ms |

**结论**：压缩开启后日志总量从 O(n²) 降为 O(n)——1000 keyed 的 commits.jsonl 由 117,536,283 B 降到 2,818,929 B（**约 42×**，每提交均值 117,480.7→3,194 B）；CommitM1 由 207,506,495 B 降到 3,659,223 B（**约 57×**，每提交 207,450.9→4,116 B）。5000 规模下每提交均值进一步摊薄到 **437 B（keyed）/ 929 B（offer）**，证明均值不再随 N 线性膨胀，日志总字节趋近分段定长。冷启恢复 keyed 由 964.6 ms 降到 39/31 ms、CommitM1 由 1.61 s 降到 41/61 ms（快照锚点恢复不再重放整段日志）。提交耗时随 N 线性上升（keyed 21.87→173.7 s、offer 22.71→272.5 s）——单次提交仍是全量后像序列化 + 3 次 fsync（fsync 主导），压缩摊薄而不缩短单次提交，该点见 §7 演进建议。

## 7. 风险与后续演进建议

- **写放大仍是 O(n²) CPU/fsync**：压缩只把「磁盘占用」降到 O(n)，每次提交仍序列化全量后像并做 3 次 fsync（提交耗时仍随 N 线性上升）。长期应在「检查点截断」之上叠加**增量日志 + 外置索引**：`platform.Commit` 增可选 `delta`/`indexRef` 字段（旧 DAO 忽略），提交记录只写增量事件/业务后像 + 外置分段 receipts/outbox/inbox（append-only 分段 + 定期 compaction），把写入放大也降到 O(n) 并压低单次提交 fsync 次数（批量 `head` 同步）。
- **阈值单点**：默认 4 MiB 对演示/单机合适；高吞吐应允许按基数（回执/outbox 条数）与字节双重触发，并暴露可观测性（压缩次数/延迟）。
- **内存堆**：回执/outbox 常驻内存仍随 N 增长（幂等回放必需），外置索引方案可改为按需加载。
- 本批不实现业务功能、不改其他 Track 包、不接审批/语义路由；M2-E 属 M2 最后合入并做最终验证（M2-CONTRACTS §7.8）。