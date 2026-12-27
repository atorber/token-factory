# M0 验收证据 · V2 契约分册

本册记录 V2 契约层面的验收证据，与旧版基线分册（`M0-baseline-regression.md`）隔离。验收基线为集成 main `d8b7f8c`（含 `453578e` 修复与 `416618b` A 补强）；完整结果与容量/缺陷清单见 [acceptance/m0/M0-RESULTS.md](../acceptance/m0/M0-RESULTS.md)。

- 契约：[contracts/M0-CONTRACTS.md](../contracts/M0-CONTRACTS.md)、[migration-report.schema.json](../contracts/migration-report.schema.json)
- 验收入口与运行：[acceptance/m0/README.md](../acceptance/m0/README.md)

## 1. 运行命令与结果

```bash
cd backend
go test -race -tags=m0 ./acceptance/m0/...            # 全量（竞态）
go test -race -tags=m0 ./acceptance/m0/... -run 'TestT17|TestT18|TestT20|TestMigration'
go test ./... && go test -race ./...                  # 默认基线回归
```

- `go test -race -tags=m0 ./acceptance/m0/...`：叶子用例 **56 通过 / 0 失败 / 0 跳过**（19 项固定 pendingSkip 已全部替换为真实断言，`skip=0`）。
- 默认 `go test ./...`、`go test -race ./...` 全部通过（api/identity/migration/store）。
- 缺陷 #1（跨租户批次下载 200）已在 `416618b` 修复并复验通过。

## 2. 覆盖矩阵（全部真实断言）

| 入口 | 子项 | 结果 |
|---|---|---|
| TestT17 | 跨工厂/租户/项目 scope、部门成员启停、deny 优先、不拼范围、字段白名单、legacy 请求行级过滤、SSE 鉴权/过滤/撤销、生产 demo 关闭、审计无正文/Key、Key 一次性、角色撤销即时、重放重鉴权与字段收窄、批次下载归属 | 17/17 通过 |
| TestT18 | 真实价格写路由 `price.publish` 授权+审计、折扣入口 `discount.submit` 拒绝/授权/审计、无审批任务、防自授 | 5/5 通过 |
| TestT20 | `store.Open` 四注入点、损坏双快照隔离、截尾拒启、乱序/重复事件、重复 key、重启恢复、无种子覆盖、失败不报成功、legacy 只读边界 | 13/13 通过 |
| TestMigration | check/dry-run、报告 schema、双跑一致、未知归属不提权、缺对象/金额差异阻断、源摘要不变、apply 拒绝、备份恢复 | 10/10 通过 |
| TestContract* + TestCapacityBaseline | 类型 JSON 契约 + 双负载容量基准 | 9/9 通过 |
| 浏览器角色链路 | `web/tests/m0/` 计划（重构建按需） | 待人工 |

## 3. 容量与恢复观测（架构评审补项 3）

独立测试 `TestCapacityBaseline`（临时目录，不改生产代码）：

| 负载 | N | commits.jsonl 总字节 | 每提交均值 | snapshot | 冷启恢复 | heapAlloc |
|---|---|---|---|---|---|---|
| legacy Mutate | 100 | 5,588,927 | 55,335.8 B | 55,326 B | 60.8 ms | 653,608 B |
| legacy Mutate | 1000 | 55,394,031 | 55,338.7 B | 55,329 B | 462.3 ms | 676,344 B |
| keyed Commit | 100 | 6,144,815 | 60,894.7 B | 66,328 B | 92.2 ms | 745,224 B |
| keyed Commit | 1000 | 111,263,018 | 111,207.7 B | 167,131 B | 891.8 ms | 1,216,264 B |

与 B 报告（5,589,735/55,402,039 B、快照 ≈55KB、恢复 79.02/449.6 ms）在 legacy 口径下一致（差 <0.1%）。**风险**：keyed Commit 记录内嵌全量 receipts/outbox 索引，日志随累计回执超线性增长（每提交 60.9→111.2KB、总日志 ~18×、恢复 92→892ms）；M0 小规模可接受，建议 M1 做日志压缩/检查点截断或索引外置。

## 4. 幂等重放安全 / 隔离升级边界（架构评审补项 1、2）

- 旧 `state.json` 启动只读预检：`store.Open` 返回 `ErrLegacy` 不改源/不建 m0/；`cmd/server` 生产配置下以旧目录启动即退出并提示 migrate（`TestMigration/legacy_state_startup_readonly_refuses_write`、`TestT20/legacy_state_boundary_readonly_no_upgrade`）。
- `cmd/migrate --mode apply` M0 拒绝：`Run` 与 CLI 均报错且无写入（`TestMigration/apply_rejected_in_m0`）。
- 幂等重放按当前权限重新鉴权：撤权后同 Idempotency-Key 重放 → 403 且不建对象（`TestT17/role_revocation_and_replay_reauthorization`）。
- 字段收窄后重放按当前 fields 过滤回执（`TestT17/replay_field_narrowing_filters_receipt`）。
- Key 明文仅首次响应；journal/snapshot/audit/日志无 Key 明文与提示词正文（`TestT17/no_prompt_or_key_in_logs_and_store`、`key_plaintext_only_once_and_absent_from_store`、`TestT20/sensitive_data_guard_and_store_files_clean`）。

## 5. 生产缺陷与修订点（交集成统一收口）

1. **当前未发现未修复生产缺陷**（`d8b7f8c`）。曾阻断 T17 的跨租户批次下载缺陷已由 `416618b` 修复并复验通过（同租户 200 / 跨租户 403 / 无 export 403，见 `TestT17/batch_download_ownership`）。
2. 语义备注：`fieldBearingActions`（request/usage/cost/profit/bill.read）空 `fields` = 无字段可见，需显式授予字段白名单；非字段动作（export/stream/department.manage 等）空 `fields` = 整动作。写动作 `writeResult`/`FilterReplayResult` 按当前字段白名单过滤响应字段（符合契约「隐藏字段不序列化」）。
3. 容量：keyed Commit receipts/outbox 全量内嵌导致 O(n²) 日志，建议 M1 纳入压缩/截断或索引外置（见 `M0-RESULTS.md §3`）。
4. `domain.IdentityState` / `MigrationReport` 零值切片序列化为 `null`：非 null 由实现侧初始化 `[]T{}` 保证，`contract_json_test.go` 固化初始化后形状。