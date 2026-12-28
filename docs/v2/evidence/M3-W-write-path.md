# M3-W 写路径性能治理证据（store 幂等哈希索引 + 性能复测）

2026-12-28，Token 工厂 M3-W 集成 worker。macOS 26.6.2 · Apple Silicon (arm64) · Go 1.24.3。真实 `store.Open` + `t.TempDir()`，未读写仓库 `data/`、未推远端、未删除 worktree。

## 0. 结论摘要

预检（`M3-perf-precheck.md`）已实证：MB 级全量后像下，单次 `CommitM3` 的 p50/p95 由**全量后像序列化（每提交 2×marshal + 2×unmarshal + 信封 digest/marshal）+ 3 次 fsync（macOS F_FULLFSYNC）**主导，QA 基线 N=1000 持续推理 p95≈222ms、批量 p95≈66ms，均超「网关附加 P95 ≤ 50ms」预算。

本批落地**能安全落地的部分**（不改平台接口、不放松 M0–M2 语义）：

- **幂等回执哈希索引**：`CommitState` 的 (scope,key) 回执线性扫描改为 `receiptIndex`（map，键 `scope+"\0"+key`），提交期增量维护、`Open`/`recover` 全量重建；slice 仍是持久化事实源。消除 O(n) 回执扫描（N=10k+ 时收益显著，N=1000 时非主导瓶颈）。
- **性能复测夹具**（`TestM3WritePathPerf`，`TF_M3W_PERF=1`）：逐字复刻 QA `measureM3Inference`/`measureM3Batch`，固定 N 复测 p50/p95/p99/写放大/冷恢复，供 delta 落地前后对比。

**未在本批完成、且判定为结构性阻塞（需平台接口改动 + 协调人收口）**：

1. **delta 提交**：无法落地——现有 `CommitState/CommitM1/CommitM2/CommitM3` 回调签名 `func(*State, Tx)(Result,error)` 不报告「本提交变更了哪些集合/记录」，store 只能全量序列化；对 1.78MB M3 集合做逐字段 diff 仍是 O(state)，无收益。要真正增量，必须给 `platform.Commit`/`Snapshot` 增可选 delta 字段、或给 `platform.Tx` 增加增量记录接口——两者都在 `platform/`（本 Track 禁改）。
2. **组提交 / 减少 fsync**：每提交 3 次 fsync 中，journal.Sync 是「落盘后才发布」的必需项；`head` 的 file-sync + dir-sync 是 M0「已发布日志截断」下界保证。defer head 会放松截断检测（`head` 落后则尾部截断漏检），违反「恢复语义不放松」。真正减少 fsync 需组提交（异步 flusher + 批量 journal/head fsync + 条件变量），改变 ack/durability 模型，需集成收口。

## 1. 改动文件

- `backend/internal/store/store.go`：`Store.receiptIndex` + `receiptKey` + `rebuildReceiptIndex`。
- `backend/internal/store/transaction.go`：回执查重/重放改哈希索引；keyed 提交成功后增量写索引。
- `backend/internal/store/recovery.go` / `disk.go`：恢复/新开时重建索引。
- `backend/internal/store/write_path_test.go`（新）：复测夹具 + 索引一致性测试。
- `docs/v2/evidence/M3-W-write-path.md`：本文件。

未改 `domain/**`、`platform/**`、`api/server.go`、`cmd/server/main.go`、`identity/**`、其他 Track 文件与契约正文。

## 2. 性能数字（非 -race，`TF_M3W_PERF=1`，N=1000）

| 负载 | N | journal | snapshot | 每提交均值 | p50 | p95 | p99 | 冷启恢复 |
|---|---|---|---|---|---|---|---|---|
| 持续推理（QA 基线，store 未改） | 1000 | 1,780,683 B | 1,780,672 B | 1,724 B | 74.0 ms | 221.9 ms | 238.2 ms | 69.4 ms |
| 持续推理（M3-W，哈希索引） | 1000 | 1,780,683 B | 1,780,672 B | 1,724 B | 74 ms | 220 ms | 237 ms | 79 ms |
| 批量行（QA 基线） | 1000 | 3,673,216 B | 460,561 B | 3,617 B | 27.0 ms | 66.1 ms | 87.0 ms | 52.4 ms |
| 批量行（M3-W，哈希索引） | 1000 | 3,673,216 B | 460,561 B | 3,617 B | 26 ms | 63 ms | 86 ms | 53 ms |

**判定（诚实结论）**：哈希索引与 QA 基线 p95（222/66ms）同量级——power 级差异，与索引无关，N=1000 下回执扫描非瓶颈；**未达到 p95 ≤ 50ms 目标**。根因是单次提交仍需全量后像序列化（每提交 2×marshal + 2×unmarshal + 信封 digest/marshal）+ 3 次 fsync，只有「delta 提交 + 外置分段索引 + 组提交」能达标，二者均受 §0 所列平台接口/组提交模型阻塞。

## 3. 测试

- `TestReceiptIndexConsistency`：200 keyed 提交后索引/切片一致、跨重启重建、按 (scope,key) 重放正确。
- 既有 `go test ./internal/store/...`（T20 四注入点/损坏双快照/截尾/乱序/重复/幂等/outbox/inbox/旧库只读/无种子覆盖/敏感守卫/M2-E 压缩截断/崩溃窗口/5000 容量）全部通过且未弱化。
- `go test -race ./internal/store/...`、`go test ./...`、`go vet ./...`。

| 套件 | 结果 |
|---|---|
| `go build ./...` / `go vet ./...` | clean |
| `go test ./internal/store/...` | PASS |
| `go test -race ./internal/store/...` | PASS |
| `go test ./...` | PASS（14 包） |

## 4. 兼容与合并注意

- 幂等/回放/守卫/事件/敏感字段/恢复语义不变；`State`/`M1State`/`M2State`/`M3State` JSON 标签不变；旧 `state.json` 只读、旧日志/快照可恢复不变（`receiptIndex` 是纯内存加速器，落盘格式零改动）。
- M2-E 压缩/截断、T20 四注入点、旧库只读边界均未触碰。
- **M3-W 最后合入**（M3-CONTRACTS §7.8）；delta/组提交落地需集成先在 `platform` 增可选 delta/Tx 接口，再由本 Track 叠加实现。

## 5. 给集成/协调人的接口提案（待收口后回补实现）

- `platform.Commit`/`Snapshot` 增可选字段 `Delta json.RawMessage \`json:"delta,omitempty"\`` + `Base uint64 \`json:"base,omitempty"\``（旧 DAO 忽略；零值即现有全量后像路径）。
- 或 `platform.Tx` 增 `Append(collection string, record any)` 增量记录接口，`CommitState` 系列在回调内登记增量，`publish` 只序列化 delta + 新增事件/回执/outbox/inbox 增量；`recover` 用 `Base` 指向的上一检查点 + delta 重放，校验链逐字节校验。
- 组提交：store 内置单 flusher goroutine + 条件变量，批量 journal.Sync + head，将 3 fsync/提交摊到 ~1/批；`AfterSync` 不确定语义需重定义（组内成功即 durable）。

## 6. 残余风险

- 单次提交 FS 下界仍是 macOS F_FULLFSYNC（组提交前 ~20ms seed 尺度）；即便 delta 落地，组提交下的 p95 仍需集成/QA 复测网关附加延迟。
- 本批未改变 M3 业务 call site；真实 M3 record 字段与本复测的差异只影响字节、不影响结构结论。