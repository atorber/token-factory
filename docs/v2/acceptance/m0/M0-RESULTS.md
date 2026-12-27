# M0 验收结果、容量复测与缺陷清单

验收基线：集成 main `d8b7f8c`（含 `453578e` 存储/回执/Key/503 修复与 `416618b` A 补强：旧接口逐行归属/字段过滤、批次下载归属、T18 `price.publish`/`discount.submit` 入口、`FilterReplayResult`）。**19 项固定 pendingSkip 已全部替换为真实断言，`skip=0`**；原缺陷 #1 已在 `416618b` 修复并复验通过。

## 1. 运行入口与结果

```bash
cd backend
go test -race -tags=m0 ./acceptance/m0/...            # 全量（竞态）
go test -race -tags=m0 ./acceptance/m0/... -run 'TestT17|TestT18|TestT20|TestMigration'
go test ./... && go test -race ./...                  # 默认基线回归
```

| 套件 | 结果 |
|---|---|
| `go test ./...`（默认） | PASS：`internal/api` / `internal/identity` / `internal/migration` / `internal/store` 全部 ok |
| `go test -race ./...`（默认） | PASS |
| `go test -race -tags=m0 ./acceptance/m0/...` | 叶子用例 **56 通过 / 0 失败 / 0 跳过**（全部通过） |

叶子用例分布：TestT17 17、TestT18 5、TestT20 13（含 2 个嵌套故障阶段子项，计 15 条结果）、TestMigration 10、TestContract* 8、TestCapacityBaseline 1。`-race` 结果行：见下文 §6 日志摘要。

## 2. 覆盖点（原 19 项 pending + 架构评审补项，全部真实断言）

- **TestT17**（17 子项）：跨工厂/租户/项目 scope、部门成员启停即时生效、deny 优先/整动作 deny、多角色不拼范围、字段白名单、legacy 请求读取行级过滤与越权边界、SSE 鉴权（401/403）+ 逐帧租户过滤 + 撤销断开既有订阅、角色撤销后 legacy 路由即时 403、幂等重放重新鉴权（撤权后 403 且不建对象）、**字段收窄后重放过滤回执**、生产 demo 关闭（switch-demo/reset 403、/me 不回显 demoApiKeys、演示 Key `/v1` 403、系统管理员无隐式财务权）、审计 traceId 且无密钥/提示词正文、Key 明文仅首次响应且不入 audit/journal/snapshot、**跨租户批次下载 403 + 同租户 200 + 无 export 403**。
- **TestT18**（5 子项）：真实价格写路由 `/api/v1/catalog/pricing/adjust` 授权 `price.publish` 通过并写 identity 审计（actor/reason/before/after/traceId）、未授权 403；真实折扣入口 `/api/v1/pricing/discounts`：未授权 403 + 审计 `decision=denied`/`approvalTask=false`、角色越权授予 `discount.submit` 422、授权销售 200 `approvalTask=false`/`execution=deferred-m3` + 审计 authorized、跨租户 403；无审批任务（事件/接口/审计）；不得自行越权转授。
- **TestT20**（13 子项 / 15 结果）：`store.Open` 四注入点（BeforeAppend/BeforeSync/AfterSync/BeforeRename）、写失败不报成功且不发布不回滚、AfterSync 不确定拒写+重启恢复、BeforeRename 保留旧检查点、损坏双快照+残尾隔离（quarantine+修复尾）、截断已提交日志拒启且不改原文件、事件乱序/重复/重复 ID 拒绝、Inbox 乱序 ErrRevisionGap 与重复去重（重启后仍不重复入账）、重复 key 回执不回调且防别名、重启重放、回调失败回滚、无种子覆盖（仅全新目录播种）、敏感数据 guard/落盘无凭据、legacy 目录只读不升级不播种、第二写者拒启。
- **TestMigration**（10 子项）：dry-run 报告 schema（required/无未知字段/数组非 null/9 必需 check）、check 只读不建输出、候选脱敏、双跑/同批重跑逐字节一致、未知归属 pending 不提权（候选无 grants/memberships）、缺对象/foreignKeys/manifest 金额差异阻断、sourceDigest=sha256(manifest) & batchId=`m0-<digest>`、源摘要不变、Backup manifest+篡改恢复拒绝+干净恢复一致、`Run(apply)` 与 CLI `--mode apply` 拒绝且无写入、CLI exit 0/2、旧 state.json 启动只读预检（server 二进制退出并提示 migrate、不建 m0/、不改源）。

## 3. 独立容量复测（架构评审补项 3）

独立测试 `TestCapacityBaseline`（非 `-race` 数值；临时目录；store 代码在 `7410a3d`→`d8b7f8c` 未变）。固定 100/1000 次更新提交：

| 负载 | N | commits.jsonl 总字节 | 每提交均值 | snapshot 字节 | 提交耗时 | 冷启动恢复 | heapAlloc |
|---|---|---|---|---|---|---|---|
| legacy Mutate（无回执，对齐 B） | 100 | 5,588,927 | 55,335.8 | 55,326 | 1.55s | 60.8 ms | 653,608 |
| legacy Mutate（对齐 B） | 1000 | 55,394,031 | 55,338.7 | 55,329 | 19.57s | 462.3 ms | 676,344 |
| keyed Commit（真实写路径，累计回执） | 100 | 6,144,815 | 60,894.7 | 66,328 | 1.82s | 92.2 ms | 745,224 |
| keyed Commit（累计回执） | 1000 | 111,263,018 | 111,207.7 | 167,131 | 20.35s | 891.8 ms | 1,216,264 |

> 种子基线提交 55,349 B。`-race` 下恢复耗时约为上述 4–10 倍；容量评估以非 `-race` 数值为准。

**与 B 报告交叉核对**：B（100/1000 提交日志 5,589,735/55,402,039 B、快照 ≈55KB、恢复 79.02/449.6 ms）与本次 legacy Mutate 负载一致（总字节差 < 0.1%，快照 55.3KB，恢复 60.8/462.3 ms，同机波动内）；差异口径为 B 使用固定单字段 `Mutate`、无回执/事件索引。

**容量风险评估**：
- legacy/无回执写入：日志线性（≈55.34 KB/提交）、快照稳定 ≈55 KB、冷启恢复 61ms→462ms，可接受。
- **keyed Commit（真实身份写路径）超线性**：每条 Commit 记录内嵌全量 `Receipts`（及 `Outbox`/`Inbox`）索引，随累计回执增长；每提交 60.9KB(100)→111.2KB(1000)，总日志 100→1000 增长 ~18×，快照 66KB→167KB，恢复 92ms→892ms，heap ~2×。按当前实现外推 10k 次 keyed 提交约 1.1GB 日志与秒级恢复。建议 M1 引入日志压缩/检查点截断或将 receipts/outbox 索引外置/分段，达到阈值触发 compaction；M0 演示/单机小规模可接受，建议列入 M1 容量项。

## 4. 生产缺陷

- **当前未发现未修复生产缺陷**（在 `d8b7f8c` 基线上）。
- **已修复并复验（记录）**：
  - 缺陷 #1（曾在 `7410a3d` 阻断 T17）：跨租户批次下载返回 200 → `416618b` 增加 `AttachIdentity`/ownership resolver 与 legacy 策略后，同租户 200、跨租户 403、无 export 403（`TestT17/batch_download_ownership` 通过）。
  - `453578e`：种子授权撤销 503（事件 revision gap）→ 修复，`TestT17/role_revocation_and_replay_reauthorization` 通过。
  - `453578e`/`416618b`：回执重放重新鉴权+字段收窄过滤 → 通过（`FilterReplayResult`）。
  - Key 明文不入回执/日志/快照/事件、Key 撤销原子提交与落盘失败 503 → 通过。

## 5. 修订/语义备注（供集成收口）

1. `fieldBearingActions`（`request.read/usage.read/cost.read/profit.read/bill.read`）空 `fields` 表示「无字段可见」，本轮验收的授权夹具已显式授予字段白名单（`requestReadFields`/`billReadFields`）；非字段动作（`export/stream/department.manage` 等）空 `fields` 仍为整动作。
2. 写动作回执按当前字段白名单过滤（`writeResult`/`FilterReplayResult`），响应字段未授权时被剔除，符合契约「隐藏字段不序列化」。
3. 容量：keyed Commit 的 receipts/outbox 全量内嵌导致 O(n²) 日志（见 §3），非契约冲突，建议 M1 压缩/截断。
4. 旧版/V2 证据分册：旧版基线 `docs/v2/evidence/M0-baseline-regression.md`；V2 契约 `docs/v2/evidence/M0-v2-contract.md`；集成方证据 `docs/v2/evidence/M0-integration.md`。

## 6. `-race` 日志摘要

`/tmp/m0-race2.log`（不入库）。运行命令：`cd backend && go test -race -tags=m0 -count=1 -v ./acceptance/m0/...`。最终计数以本文件 §1 为准（由该日志汇总）。