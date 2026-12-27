# M1 验收结果、容量复测与风险证据（阶段性 · 冻结面）

验收基线：M1 契约冻结 main `4fc95cb`。M1-S（供应试租）/ M1-Q（配方 QA）/ M1-P（产线容量）三条 Track 与 M1-UI（`fc8fbc7`）尚在并行进行，集成 worker 尚未启动——故本轮交付**冻结面验收 + 容量复测**（全部真实断言，0 跳过），业务用例（`TestT02–T05`/`TestR1`/`TestRelease`）按契约写好断言规格并列为**集成阻塞**，集成 checkpoint SHA 就绪后同步复跑定稿。

## 1. 运行入口与结果

```bash
cd backend
go test ./...                                                       # 旧版基线（默认）
go test -race ./...                                                 # 旧版并发回归
go test -race -tags=m0 ./acceptance/m0/...                          # M0 验收 56 项
go test -race -tags=m1 ./acceptance/m1/...                          # M1 冻结面（竞态）
go test -tags=m1 ./acceptance/m1/... -run TestM1CapacityBaseline -v # M1 容量复测（非 -race 数值）
```

| 套件 | 结果 |
|---|---|
| `go test ./...`（默认） | PASS（api/identity/migration/store/cmd-server 全 ok） |
| `go test -race ./...`（默认） | PASS（0 失败） |
| `go vet ./...` | clean（0 报告） |
| `go test -race -tags=m0 ./acceptance/m0/...` | PASS（ok 207.1s；**56 通过 / 0 失败 / 0 跳过**，与 M0 定稿一致，复跑确认） |
| `go test -race -tags=m1 ./acceptance/m1/...` | **23 叶子通过 / 0 失败 / 0 跳过**（冻结面全部真实断言） |

叶子分布：`TestM1CommitReplayAndConflict` 1、`TestM1CommitM1PersistsAcrossReopen` 1、`TestM1EventAndAuditSameCommit` 1、`TestM1StateEmptyCollectionsMarshal` 1、`TestM1SensitiveFieldGuardReceipts` 16、`TestM1SensitiveFieldGuardEvents` 1、`TestM1SensitiveFieldGuardOperation` 1、`TestM1CapacityBaseline` 1。

## 2. 覆盖点（冻结面，全部真实断言）

- **`TestM1CommitReplayAndConflict`**：`CommitM1` 同键同摘要回放原状态码与响应、回调不重跑、不重入状态；异摘要返回 `ErrIdempotencyConflict`（409/`IDEMPOTENCY_CONFLICT` 语义）且不跑回调、不改状态。
- **`TestM1CommitM1PersistsAcrossReopen`**：`CommitM1` 写入的 M1 集合经 `Checkpoint` + 冷启 `ReadM1` 完整恢复（持久化边界）。
- **`TestM1EventAndAuditSameCommit`**：单次 `CommitM1` 同提交写入业务变更（`Deliveries`）+ 事件（`DeliveryAccepted` 入 outbox）+ identity 审计（`Audits`），并逐行解析 `commits.jsonl` 验证三者落在**同一条 Commit 记录**。
- **`TestM1SensitiveFieldGuardReceipts`（16 子项）**：回执体裸键 `input`/`output`/`key`/`token`/`prompt`/`content`/`messages`/`secret` 全部被 `store.guard` 拒绝（`ErrSensitive`）；值含 `sk-…`/`bearer …` 凭据模式同样拒绝；复合名 `inputTps`/`outputTps`/`hitTps`/`ioRatio`/`kvThroughputTps`/`targetHitRatio` 全部通过。
- **`TestM1SensitiveFieldGuardEvents`**：事件 payload 裸 `input`/`output`/`token`/`prompt`/`content`/`key` 被拒；契约 `DeliveryAccepted` 复合 payload 通过。
- **`TestM1SensitiveFieldGuardOperation`**：`Operation.PayloadDigest` 承载凭据模式（`sk-…`）在上游即拒；干净摘要通过。
- **`TestM1StateEmptyCollectionsMarshal`**：`M1State` 16 个集合均编码为 `[]`（绝无 `null`）；旧 State 无 `m1` 键解码得 nil 集合、重新编码全部 `[]`（契约 §2.2 只读边界）。

## 3. 容量复测（对比 M0-RESULTS §3）

M1 未改 store 序列化（`store.go`/`transaction.go`/`disk.go` 与 M0 相同）；唯一变化是 `State` 增加 `m1 := domain.M1State`。复测固定 100/1000 提交：

| 负载 | N | commits.jsonl | 每提交均值 | snapshot | 提交耗时 | 冷启恢复 |
|---|---|---|---|---|---|---|
| keyed Commit（真实写路径，对标 M0 累计回执） | 100 | 6,232,380 B | 61,767.7 B | 67,797 B | 1.66 s | 60.8 ms |
| keyed Commit | 1000 | 117,536,283 B | 117,480.7 B | 179,400 B | 17.69 s | 985 ms |
| **CommitM1 每提交追加 1 Offer** | 100 | 7,134,093 B | 70,784.8 B | 85,673 B | 1.57 s | 68.7 ms |
| **CommitM1 每提交追加 1 Offer** | 1000 | 207,506,495 B | 207,450.9 B | 359,274 B | 23.05 s | 1.67 s |

空 `m1` 信封编码 267 B，随种子提交与每条后像恒量内嵌（M0 种子 55,349 B → M1 55,614 B，+265 B）。

**结论与风险**：
- **keyed Commit 超线性依旧**：M0 100/1000 每提交 60.9/111.2 KB → M1 61.8/117.5 KB，O(n²) 回执全量内嵌未变，仅因空 `m1` 信封与快照基数略有抬升。外推 10k 次 keyed 提交约 1.2 GB 日志、秒级恢复。
- **M1 领域集合参与同一后像机制**：`CommitM1` 每提交追加一个 `Offer`，每提交 70.8 KB(100)→207.5 KB(1000)、快照 85.7 KB→359.3 KB、恢复 68.7 ms→1.67 s——M1 自有聚合越多，后像越大，日志总字节呈二次增长（与回执同因）。外推 M1 在产数千聚合时日志/恢复将显著劣化。
- **建议**（沿用 M0，M1 加重）：引入日志压缩/检查点截断或将 `receipts`/`outbox`/`inbox` 与 M1 大集合索引外置/分段，达到阈值触发 compaction；在 M1 冻结面不阻塞业务演示，但应列为 M1 交付前的容灾必办项。

## 4. 生产缺陷

- 冻结面（main `4fc95cb`）**未发现未修复生产缺陷**。
- 未做任何生产代码改动。

## 5. M0 回归复跑（M1 契约冻结后）

`cd backend && go test -race -tags=m0 ./acceptance/m0/...` → **ok 207.1s**（0 失败；56 通过 / 0 跳过，与 M0 定稿 `2039039` 一致——M1 契约冻结仅新增共享类型与 store `m1` 字段，M0 验收未回退）。默认基线 `go test ./...` / `go test -race ./...` / `go vet ./...` 亦全部通过。

## 6. 集成阻塞项（非 skip，待集成 checkpoint SHA）

| 项 | 依赖 | 状态 |
|---|---|---|
| `TestT02` 部分交付 / 替代机型 / 试租 / 交期重算 | M1-S `supply` 包 + Mock `ComputeMarketplace` | 阻塞 |
| `TestT03` 换精度/机型/引擎基线失效 + 新报告 | M1-Q `quality` 包 | 阻塞 |
| `TestT04` 混合预热失败回收 / 分离 D 扩容 / 联合验收 | M1-P `production`+`capacity` 包 + Mock `RuntimeAdapter` | 阻塞 |
| `TestT05` KV 饱和 / D 不健康联合瓶颈 | M1-P `capacity` 包 | 阻塞 |
| `TestR1` R1 计算/可行点/规模外推/去重 | M1-Q 业务层 | 阻塞 |
| `TestRelease` 释放回执 / 卡数回收 / 独立扩缩容 | M1-S/M1-P | 阻塞 |
| M1 写路径鉴权 / 跨边界隔离 / 幂等重放权限与字段过滤 | identity §4.4 新读动作接线（集成） | 阻塞（上游接线） |

## 7. 人工项

- 浏览器角色链路（`web/tests/m1/`）：M1-UI 合并后按角色跑完整链路，保存操作轨迹/请求号/决策版本。

## 8. 环境与证据

- commit：`4fc95cb`（M1 契约冻结），QA 分支 `atorber/tf-v2-m1-qa`。
- 环境：macOS 26.6.2 · Apple Silicon · Go 1.24.3。
- 数据：全部 `t.TempDir()`；未读写仓库 `data/`，未推远端，未删 worktree。
- 容量数值以非 `-race` 为准（`-race` 下恢复耗时约为 4–10 倍）。