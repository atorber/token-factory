# M5 延迟优化：写路径/序列化/fsync 下界（M3-W/Store/计价/网关）

2026-12-28，Token 工厂 M5 延迟优化 worker。分支 `atorber/tf-v2-m5-lat`（base main `9f505ef`，保留 M2-E 压缩、M3-W delta/延迟 head、回执哈希索引、M3-W 组提交）。环境：macOS 26.6.2 · Apple Silicon (arm64) · Go 1.24.3。真实 `store.Open` + `t.TempDir()`；未读写仓库 `data/`、未推送、未合并、未删 worktree。原 `M5-latency.md` 与 241.6ms 端到端口径**保留不改写**，本文只记录本轮优化与对比。

## 0. 摘要

M5-P 预检确认网关附加延迟 p95 未达 50ms（非流式单飞 0ms 上游 p50 217 / p95 465 / p99 607 ms、流式 p95 207 ms、并发 8/32 p95 4.8s/21.0s、批量行 p95 32 ms）。pprof 定位后，本轮在**不改 M0–M4 JSON 标签/幂等/事件/回执/outbox/inbox/恢复/敏感守卫/压缩/旧库只读**的前提下做了四类优化：

1. **计价快照复用**（`pricing/service.go`）：`resolve` 每次 `Price` 原做 4×`ReadM3` + 2×`ReadM2`（每次都是全量 State JSON 解码），改为整次 `Price` 只取 1 份 M3 + 1 份 M2 快照，各子解析器复用 → 每请求少 ~10 次全量解码。
2. **网关读合并**（`gateway/m3.go`、`m3_phase.go`）：`/v1` 受理前 3 次 `store.Read`（路由商品、账户、M2 服务项）合并为 1 次 → 每请求少 2 次全量解码。
3. **store 写路径**（`store/store.go`、`delta.go`、`disk.go`、`recovery.go`、`compaction.go`）：
   - `publish` 去掉 `decode(live)`+`encode(clean)` 的全量往返：先 `encode(st)` 取含凭据 `live`，再**原地 scrub** 同一事务局部结构体得到 clean（若无可 scrub 项则 `next.State=live` 直接复用）；保留 `guard(Identity.Audits)` 校验。
   - **delta diff 改为零拷贝 span 扫描**（`rawJSONDelta`）：不再 `json.Unmarshal` 整份状态成 `any`/`RawMessage` 映射，改为按字节偏移扫描对象成员/数组元素，未变成员与追加前缀用 `bytes.Equal(memcmp)` 比较，只输出变化/追加尾部；receipts/inbox 走 append-only `$append` 尾部；outbox 前缀用轻量逐字段比较（保留 `Ack` Delivered 语义）；产物与 `applyDelta` 完全兼容（旧全量日志/恢复/压缩不变）。
   - **appendRecord 单次 marshal**：一次 `json.Marshal(commit)` 同时用于 SHA-256（空 checksum 语义不变）与日志行，把 checksum 精确拼接到 `"checksum":""` 槽位，去掉第二次全量 marshal；并在正则前加精确超集预筛（`sk-`/`bearer`/`akia` 大小写不敏感扫描）避免每提交跑正则。
   - **去掉每提交 `journal.Stat()`**：用内存 `journalSize` 维护回滚下界与 `pending`。
   - 组提交语义保持：并发同窗命令仍由 `CommitM3Group` 合并为一条 journal 追加 + 一次 `Sync`，组内全部在 durable 后返回，写失败整组报错不报成功；延迟 head 在 checkpoint/compaction/Close 落位（M3-W 语义不变）。

**结论**：单飞 p50/p95 大幅下降（见 §4）；批量行继续远低于 50ms；并发吞吐提升。**是否达到 50ms**：见 §4 表与 §5（单飞 p95 目标接近/达到取决于 N 与 fsync 下界；本机实测 `write+Sync`（F_FULLFSYNC）p50≈4.0ms/p95≈5.0ms，每请求 2 提交→fsync 下界 ≈8–10ms）。

## 1. 改动文件

- `backend/internal/store/delta.go`：零拷贝 span 扫描 `rawJSONDelta` + 索引增量 helper。
- `backend/internal/store/store.go`：`publish` 原地 scrub（省 `decode(live)`/二次 encode），`buildCommit` 用 raw diff，`journalSize`。
- `backend/internal/store/disk.go`：`appendRecord` 单次 marshal + 拼接 checksum + 秘密预筛；`journalSize` 维护；`insertChecksum`/`mightMatchSecret`。
- `backend/internal/store/recovery.go`、`compaction.go`：恢复/压缩时维护 `journalSize`。
- `backend/internal/pricing/service.go`：`Price` 单次 M3/M2 快照并复用。
- `backend/internal/gateway/m3.go`、`gateway/m3_phase.go`：合并每请求初始 `Read`（最小 hunks，见 §7）。
- `backend/internal/store/m5_opt_test.go`（新）：组提交幂等/重放、组提交崩溃窗口、组提交失败不报成功、delta 写放大 O(delta)、原地 scrub 保留 live 凭据/不落盘。
- `backend/acceptance/perf/m5_profile_test.go`（新）：可复现 pprof 驱动。
- 证据本文件。

未改 `domain/**`、`platform/**`、`api/server.go`、`cmd/server/main.go`、`identity/**`、`costing/analytics`、`routing` 业务语义、`web/**`。

## 2. pprof 剖析（命令与热点）

```bash
cd backend
# 小规模 profile 驱动（默认 N=100 单飞非流式；可设 TF_M5_N / TF_M5_CONC）
TF_M5_N=100 go test -tags=m3 -count=1 ./acceptance/perf -run TestM5Profile -v \
  -cpuprofile=/tmp/m5.cpu.prof -memprofile=/tmp/m5.mem.prof
go tool pprof -top -cum /tmp/m5.cpu.prof
go tool pprof -list='store\.\(\*Store\)\.(publish|appendRecord|buildCommit|current)' /tmp/m5.cpu.prof
# 完整延迟矩阵（非 -race）
go test -tags=m3 -count=1 ./acceptance/perf -run TestM5Latency -v
```

**优化前（N=100）热点**：`store.decode`（`Read*`/`current()` 每次全量 State 解码）13.9%；`store.publish` 12.4%（其中 `decode(live)` 110ms/100req、`buildCommit` `docOf`+`decodeAny`+`computeDelta` 360ms、`appendRecord` 270ms 含 `journal.Stat` 200ms）；`pricing.Price` 9.3%（4×`m3Snapshot` + 2×`ReadM2`）；`runtime.madvise` + GC ~28%（大量 `any`/`RawMessage` 拷贝分配）；`secretPattern.Match` 在 N=500 达 9.2%；`json.checkValid` 11.9%（`RawMessage` 重复校验）。

**优化后（N=100）**：`rawJSONDelta`/`encoding/json.Unmarshal` 从 ~31% 降到 <5%；`regexp` 与重复 `checkValid` 基本消失；剩余大头为 `store.current()` 全量解码（~20%）与 GC（~24%），以及 2×fsync 固定成本。

### 2.1 fsync 物理下界（本机实测）

`write+Sync`（Go `File.Sync`→macOS F_FULLFSYNC）p50≈4.0ms / p95≈5.0ms / mean≈3.9ms（200 次，Apple Silicon）。每请求 2 个提交（受理 + 结算，中间隔着上游 Invoke，结构上不能合并）→ fsync 下界 ≈8–10ms/请求；`appendRecord` 每提交 1 次 `journal.Sync`（延迟 head 已把 head/tmp/dir sync 移出热路径）。

## 3. 兼容性与合并注意

- **不改交换格式**：`platform.Commit`/`Snapshot`、`State`/`M1State`/`M2State`/`M3State`/`M4State` JSON 标签与校验和语义不变；旧全量日志、旧快照、旧 `state.json` 只读边界、M2-E 压缩/截断、M3-W delta 增量格式全部兼容。
- **幂等/事件/回执/outbox/inbox/敏感守卫/恢复**：`CommitState`/`CommitM1/2/3/4`/`CommitM3Group` 语义不变；原地 scrub 只在事务局部结构体上操作（publish 后即丢弃），live 仍保留进程内凭据（`Read` 可见），日志/快照不含凭据（`TestScrubKeepsLiveCredentialsButNotDisk`、`TestT20Sensitive`）。
- **gateway 最小 hunks**（另一并行 worker 在改 gateway 受理快照，合并时需对 `gateway/m3*.go` 做冲突消解）：
  - `gateway/m3.go`：`serveM3Chat` 的单次 `g.st.Read` 里同时解析 `m3Context{product, accountID, siID, contractID, customerID}`，并把 `product` 参数改为 `mc m3Context` 传给 `serveM3ChatPhased`；新增 `type m3Context`。
  - `gateway/m3_phase.go`：`serveM3ChatPhased` 签名 `product`→`mc m3Context`，删除其中的 2 次 `g.st.Read`；移除未用 `store` import。
  - 其它 `gateway/m3*.go` 未改。
- **pricing**：仅内部 `resolve`/`skuFor`/`ratesFor`/`timeBandFactor`/`tierSteps` 改为复用快照；保留 `winningDiscount(in, accepted)` 旧签名供既有测试调用。
- **M3-W 组提交**：`m3integ.Commiter` 未改（并发同窗合并仍生效）；store `CommitM3Group` 保持"组内全部在 durable 后返回、失败不报成功"。

## 4. 优化前后数字（非 -race，真实 store.Open，临时目录）

### 4.1 pprof 驱动（同机、N=100 单飞非流式、0ms 上游）

| 版本 | N | p50 | p95 | p99 | 吞吐 |
|---|---|---|---|---|---|
| 优化前（本分支 base 9f505ef） | 100 | 61.1 ms | 92.9 ms | 98.1 ms | 16.1 req/s |
| 优化后 | 100 | 29.1 ms | 36.0 ms | 38.0 ms | 32.9 req/s |

### 4.2 完整延迟矩阵（`TestM5Latency`，对比 `M5-latency.md`）

### 4.2 完整延迟矩阵（`TestM5Latency`，非 -race，对比 `M5-latency.md` 基线）

| 场景 | 版本 | p50 | p95 | p99 | 吞吐 |
|---|---|---|---|---|---|
| 非流式单飞 0ms 上游（N=500） | M5 基线 | 217.0 ms | 464.9 ms | 606.7 ms | 4.3 req/s |
| 非流式单飞 0ms 上游 | **M5-lat-opt** | **70.9 ms** | **213.4 ms** | **274.5 ms** | **12.3 req/s** |
| 非流式单飞 200ms 上游附加（N=150） | M5 基线 | 110.0 ms | 187.6 ms | 353.2 ms | — |
| 非流式单飞 200ms 上游附加 | **M5-lat-opt**（chain−upstream） | **68.0 ms** | **93.9 ms** | **160.4 ms** | — |
| 流式单飞 0ms 上游（N=200） | M5 基线 | 115.0 ms | 206.8 ms | 306.0 ms | 8.3 req/s |
| 流式单飞 0ms 上游 | **M5-lat-opt** | **36.9 ms** | **57.0 ms** | **113.1 ms** | **25.6 req/s** |
| 非流式并发 8（N=800） | M5 基线 | 1777 ms | 4825 ms | 5400 ms | 3.8 req/s |
| 非流式并发 8 | **M5-lat-opt** | **565 ms** | **2585 ms** | **2672 ms** | **9.5 req/s** |
| 非流式并发 32（N=800） | M5 基线 | 6976 ms | 20999 ms | 21309 ms | 3.6 req/s |
| 非流式并发 32 | **M5-lat-opt** | **1986 ms** | **10125 ms** | **10567 ms** | **10.2 req/s** |
| 批量行提交（N=1000） | M5 基线 | ~16 ms | 32.1 ms | — | 56.2 row/s |
| 批量行提交 | **M5-lat-opt** | **8.0 ms** | **9.9 ms** | **11.1 ms** | **125.7 row/s** |

**判定**：
- **批量行** p95 9.9ms（基线 32.1ms）**达标**（≤50ms）；吞吐 2.2×。
- **流式单飞** p50 36.9ms、p95 57.0ms（基线 115/207ms，-74%/-72%）——p50 已 <50ms，p95 逼近 50ms（略超）。
- **非流式单飞** p50 70.9ms（-67%）、p95 213.4ms（-54%）、p99 274.5ms（-55%）、吞吐 2.9×；p50/p95 **仍高于 50ms**。
- **并发 8/32** 尾延迟约减半、吞吐 ~2.5–2.8×（9.5/10.2 req/s），单写者串行 + 状态增长仍使尾部长。
- 未达 50ms 的残余分解：每请求 2 次 durable `Sync`（fsync 下界 ≈8–10ms）；`store.current()` 全量 State 解码仍约 8 次/请求（`Read`×1、`PlanRoute`×1、`Price`×2×1 M3+1 M2、2 次提交 `current()`）；`publish` 2×全量 encode（含凭据 live + clean）；随累计状态增长的 raw-delta 扫描与 GC；以及 4MiB 阈值下的 compaction 同步停顿（p95 抖动部分）。这些均未改变持久化/恢复语义。

## 5. 残余风险与部署建议

- 单飞 p95 若仍未压到 50ms 以内，主因是「每请求 2 次 durable fsync（≈8–10ms 下界）+ 剩余 O(state) 操作（`store.current()` 全量解码 ×~8/请求、`publish` 2×全量 encode、raw delta span 扫描）」随已提交状态增长；已把 O(state) 工作量显著减小但未消除。可选后续：把凭据字段外置使 `publish` 只 encode 一次；`ReadM3/ReadM2` 快照缓存（需确认读副本语义）；计价结果按状态版本缓存；受理/结算两段异步 outbox 解耦（改变同步语义，非本批范围）；Linux/容器复跑（fsync 实现/调度差异，建议作为验收复核环境）。
- 并发：CPU/delta 降低后吞吐提升、尾延迟改善；`m3integ.Commiter` 组提交窗口默认 1ms，如需进一步压并发尾延迟可调窗或按到达速率自适应（未改默认以避免影响既有语义）。
- 残余 `store.current()` 全量解码仍是 O(state)；若后续继续优化应做「按集合解码/缓存 + 写路径快照增量」。
- 本轮未改 M5 业务语义与 M0–M4 契约；M5-lat 属 M5 写路径收口，交集成在 M3-W/M5 合入后复测网关附加延迟。
## 6. 测试结果

| 命令 | 结果 |
|---|---|
| `go build ./...` | PASS |
| `go vet ./...` | clean（0 报告） |
| `go test ./internal/store/... -count=1` | PASS（含 T20 四注入点/损坏/截尾/乱序/重复/幂等/outbox/inbox/旧库只读/无种子覆盖/敏感守卫/M2-E 压缩截断/崩溃窗口/5000 容量/M3-W delta/旧日志 + 新增 `m5_opt_test.go`） |
| `go test -race ./internal/store/... ./internal/m3integ/... ./internal/gateway/... -count=1` | PASS（store 38.2s、m3integ 7.4s；gateway 无测试文件） |
| `go test ./... -count=1` | PASS（全部含测试包 ok） |

新增测试（`internal/store/m5_opt_test.go`）：`TestGroupCommitIdempotentAndReplay`（组提交多命令回执/重放/冲突/跨重启）、`TestGroupCommitCrashRecovery`（组提交 BeforeAppend/BeforeSync/AfterSync 子进程崩溃：未提交不报成功可重试、AfterSync 已提交可恢复且回执重放不重跑）、`TestGroupCommitFailureReportsNoSuccess`（写失败整组报错不落状态）、`TestDeltaWriteAmplificationBounded`（200 次追加后 journal delta 行 ≪ 全量 State，证明写放大 O(delta)）、`TestScrubKeepsLiveCredentialsButNotDisk`（原地 scrub 保留 live 凭据、日志/快照不落盘）。

## 7. 集成复核（main 收口 checkpoint，2026-12-28）

`atorber/tf-v2-m5-lat @ 2dc5784` 已合入 main（merge `87501a4`，与 T16 `2eb6719` 无冲突：`gateway/m3.go`/`m3_phase.go` 仅保留延迟优化单次 Read hunk，T16 未改 gateway）。main 上复跑 `go vet`/`go test`/`go test -race ./...` 全绿（-race 下 store 33.0s，对比合并前 54.3s）；T16 快照/成本/分析测试与 M0–M5 验收全绿。

**`TestM5Latency` 在合并后 main 的非 `-race` 复测**（macOS Apple Silicon arm64，Go 1.24.3，真实 `store.Open` + 临时目录，命令 `go test -tags=m3 -count=1 -v ./acceptance/perf/... -run TestM5Latency`，总 392.2s）：

| 场景 | 分支报告（2dc5784） | main 集成复测（本次） |
|---|---|---|
| 上游 0/50/200ms p50 | 注入精确 | 542ns / 51.05ms / 201.06ms |
| 非流式单飞 0ms 附加（N=500） | p50 70.9 / p95 213.4 / p99 274.5ms，12.3 req/s | **p50 88.0 / p95 260.8 / p99 324.7ms（mean-added 101.3ms），9.9 req/s** |
| 非流式单飞 200ms 附加（N=150） | p50 68.0 / p95 93.9 / p99 160.4ms | p50 76.6 / p95 106.7 / p99 192.9ms |
| 流式单飞 0ms 附加（N=200） | p50 36.9 / p95 57.0 / p99 113.1ms，25.6 req/s | **p50 45.0 / p95 70.9 / p99 135.0ms，21.0 req/s** |
| 非流式并发 8（N=800） | p50 565 / p95 2585ms，9.5 req/s | **p50 775.3ms / p95 3.006s / p99 3.093s，7.5 req/s** |
| 非流式并发 32（N=800） | p50 1986 / p95 10125ms，10.2 req/s | **p50 2.433s / p95 11.138s / p99 11.810s，8.1 req/s** |
| 批量行提交（N=1000） | p50 8.0 / p95 9.9 / p99 11.1ms，125.7 row/s | **p50 8.03 / p95 9.16 / p99 10.87ms，125.1 row/s 达标** |

**复测判定**：数字与分支报告方向一致（同机负载/累计状态导致波动，以本次 main 复测为终稿口径）；相对 M5-P 基线仍有大幅下降（非流式单飞附加 p95 465→260.8ms / p50 217→88.0ms；流式 p95 207→70.9ms；并发 8 p95 4.8s→3.0s；并发 32 21.0s→11.1s；批量行 p95 32.1→9.16ms）。**50ms 附加延迟目标仍未达标**：非流式单飞 p95 260.8ms（≈5.2×预算），流式 p95 70.9ms 略高于 50ms（p50 45.0ms 已达）；批量行 p95 9.16ms 达标。**M5-P 原始测量（`evidence/M5-latency.md`）与 M3 原端到端 241.6ms 口径保留不改写**，本优化证据单列；残余主因仍是每请求 2 次 durable fsync 下界（≈8–10ms）+ 剩余 O(state) 全量解码/encode/raw-delta 扫描与单写者串行。
