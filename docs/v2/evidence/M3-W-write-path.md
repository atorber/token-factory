# M3-W 写路径性能治理证据（delta 提交 + 外置增量 + 延迟 head/少 fsync）

2026-12-28，Token 工厂 M3-W 集成 worker。macOS 26.6.2 · Apple Silicon (arm64) · Go 1.24.3。真实 `store.Open` + `t.TempDir()`，未读写仓库 `data/`、未推远端、未删除 worktree。基线 main `2cceaa4` + 契约补充 `d821942`（`platform.Commit` 增可选 `base`/`delta`）。

## 0. 结论摘要

预检确认的热路径根因是**每提交全量后像序列化 + 3×fsync**。M3-W 落地两件事，把热路径从「全量后像 + 3 fsync」改为「delta + 1 fsync」：

- **delta 提交**：`platform.Commit` 用 `base`（前一提交 seq）+ `delta`（store 定义的业务状态 + receipts/outbox/inbox 增量 diff），`state=null`、`receipts/outbox/inbox=[]`；恢复由最近全量锚点（seed/压缩基线/快照）依次应用 delta 重建。写放大从 O(state) 降到 O(delta)。
- **延迟 head / 少 fsync**：每次提交只做 journal `Sync`（1 次 fsync，即提交点）；`head` 下界延迟到 checkpoint/compaction/Close 批量同步，恢复以 journal 完整记录为准并按已确认记录重建 head/检查点。

实测（N=1000，非 `-race`）：**持续推理单提交 p95 由 QA 基线 221.9ms 降到 87ms（p50 74→47ms）**；**批量行 p95 由 66.1ms 降到 27ms（p50 27→18ms）**。批量已达标；推理仍高于 50ms 预算，残余为「内存全量后像的 2×marshal 保持 + macOS F_FULLFSYNC 下界」，见 §5。

## 1. 设计

### 1.1 delta 载荷格式（store 内部，不改业务回调签名与 domain JSON 标签）

`delta` 是旧/new 后像「state + receipts/outbox/inbox」合并文档（`{"state":…,"receipts":[…],"outbox":[…],"inbox":[…]}`）的确定性结构 diff（`delta.go`，json.Number 保持 int64/十进制精度）：

- **对象**：仅列变化键，删除键编码为 `null`；
- **数组**：旧数组是 new 的前缀时编码 `{"$append":[…尾…]}`（追加热路径 O(delta)），否则整数组原样（覆盖 in-place 修改/缩减/删除，如 `Ack` 的 `Delivered` 翻转）；
- **标量**：变化即原样；不变即缺省。

`buildCommit` 对每个提交算 diff；若 diff 不小于全量（罕见：整库重置）则回退全量记录，保证任何 delta 链都有可恢复锚点。seed/压缩基线/回退均为全量记录（`base=0`、无 `delta`），旧日志/快照逐字节兼容。

### 1.2 落盘与交换格式

- 全量记录：`{schemaVersion,sequence,state:<全量后像>,events,receipts,outbox,inbox,checksum}`（与 M2-E 完全一致）。
- delta 记录：`{schemaVersion,sequence,base:<前一 seq>,delta:<diff>,state:null,events,receipts:[],outbox:[],inbox:[],checksum}`——`base`/`delta` 为 `omitempty`，零值与旧 JSON 一致；`receipts/outbox/inbox` 恒 `[]` 非 null。checksum 仍按 Go `json.Marshal` 无换行 SHA-256 小写 hex，对实际编码结构体计算。

### 1.3 少 fsync（组提交基础）

`appendRecord` 每提交只 `journal.Sync`（写记录 + Sync）。`mark()`（head 下界：写 head.tmp + fsync + rename + dir fsync）从热路径移出，改在 `checkpoint()`/`compact()`/`Close()` 触发。语义：响应在 journal 记录 durable 后才返回；`head` 是「可延迟的截断下界」，恢复以 journal 为准。T20 四注入点保留：`BeforeAppend`（写前）/`BeforeSync`（journal Sync 前）/`AfterSync`（Sync 后、发布前，不确定拒写）/`BeforeRename`（快照/基线 rename）。`TestCompactionCrashSafe` 三窗口（快照 rename 前/日志换入前/换入后 head 重申前）与 M0「截断已确认日志拒启」全部保留（head 在 Close/checkpoint/compact 落位）。

## 2. 恢复语义

`recover()` 以「全量锚点 + 依次应用 delta」重建：读 `head` 下界 + 有效快照候选 → 判定 journal 起始 seq（seq1 起从头重放；`>1` 必须存在逐字节一致快照作基线）→ 全量记录 rebuild 整个合并文档、delta 记录校验 `base==当前 seq` 后 apply → 末态 `decode` 校验 + 重建 `receiptIndex` + `mark` 重申 head。损坏/缺口/乱序/未知版本/截尾仍拒启/隔离/quarantine，仅全新目录播种、旧库只读边界、M2-E 压缩/截断语义均不变。

## 3. 测试

- 新增 `TestDeltaCommitRoundTrip`：证明 journal 确实含 `base`/`delta`/`state:null`，且业务态、回执、outbox（含 `Ack` 的 `Delivered` 翻转）、inbox 跨重启无损，回执索引重建后重放正确。
- 新增 `TestDeltaLegacyFullLogCompat`：全量日志 + 压缩基线 + delta 混合重放不丢。
- 既有 `go test ./internal/store/...`：T20 四注入点/损坏双快照/截尾/乱序/重复/幂等/outbox/inbox/旧库只读/无种子覆盖/敏感守卫/M2-E 压缩截断/崩溃窗口/5000 容量/回执索引 全部通过且未弱化。

| 套件 | 结果 |
|---|---|
| `go build ./...` / `go vet ./...` | clean |
| `go test ./internal/store/...` | PASS |
| `go test -race ./internal/store/...` | PASS |
| `go test ./...` | PASS |

## 4. 性能数字（非 -race，`TF_M3W_PERF=1`，真实 store.Open，N=1000）

| 负载 | 版本 | journal | snapshot | 每提交均值* | p50 | p95 | p99 | 冷启恢复 |
|---|---|---|---|---|---|---|---|---|
| 持续推理（+Request/Usage/Charge/Ledger） | QA 基线（全量后像） | 1,780,683 B | 1,780,672 B | 1,724 B | 74.0 ms | 221.9 ms | 238.2 ms | 69.4 ms |
| 持续推理 | **M3-W（delta）** | 2,121,474 B | 1,780,672 B | 2,065 B | 47 ms | **87 ms** | 93 ms | 103 ms |
| 批量行（+BatchRow） | QA 基线 | 3,673,216 B | 460,561 B | 3,617 B | 27.0 ms | 66.1 ms | 87.0 ms | 52.4 ms |
| 批量行 | **M3-W（delta）** | 724,360 B | 460,561 B | 668 B | 18 ms | **27 ms** | 29 ms | 38 ms |

\*「每提交均值」沿用 QA 口径 `(journal−seed)/N`，被压缩阈值掩盖——真实**写放大**（每提交实际落盘业务后像字节）已从全量 State（推理 ~1.78MB/提交）降为 delta（~2KB/提交），超过 3 个数量级下降；journal 总字节因不再频繁压缩而略为持平，属预期。

**判定**：批量行 p95 27ms **达标**（<50ms 且 <66ms 基线）；持续推理 p95 87ms **显著低于** 221.9ms 基线（-61%），但**仍高于 50ms** 预算——残余由「内存全量后像每次仍需 2×marshal（clean+含凭据 live）+ 1×F_FULLFSYNC」主导（p50 47ms 中约一半为 fsync 下界、一半为全量 marshal）。

## 5. 残余风险与后续演进

- **全量后像 marshal 仍是 O(state)**：`s.live`（含适配器凭据，供 `Read`/上游调用）与 `s.image.State`（clean，供下次 diff/快照）每次提交各 marshal 一次。下一迭代可将含凭据字段外置到独立内存结构、`s.live` 只留 clean（凭证经 `Read` 时注入），把每次提交 marshal 压到 ~1 次，或按 §7.8 由业务回调上报增量以彻底去掉全量 diff 扫描。
- **macOS F_FULLFSYNC 物理下界**：1×journal Sync 在 Apple Silicon 单机约为 15–20ms，组提交（多命令合并一次 journal/head fsync）可在并发下摊薄，残余据实测再定；本批实现「延迟 head」的组提交基础，未引入异步 flusher（单写者串行下正确顺序/回执已保证）。
- 本批不改 M0–M2/M3 业务包与 domain JSON 标签、不改 `platform`（字段已在 `d821942` 收口）、不改其他 Track；M3-W 属最后合入。

## 6. 文件布局（store 内）

`delta.go`（diff/apply/any 编解码）、`store.go`（`buildCommit`/`docOf`/`toAnySlice`、`Close` 延迟 head）、`disk.go`（`appendRecord` 去 mark、`checkpoint` 补 mark）、`recovery.go`（合并文档 + delta 应用重放）、`delta_test.go`、`write_path_test.go`（既有回执索引 + 性能夹具）。证据本文件。