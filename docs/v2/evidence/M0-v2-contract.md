# M0 验收证据 · V2 契约分册

本册记录 V2 新目录 / 契约层面的验收证据，与旧版基线分册隔离。契约冻结提交只交付签名/格式/挂载点，A（身份）/B（事务）/C（迁移）实现尚未合并；下表现状以测试输出为准。

- 契约：[contracts/M0-CONTRACTS.md](../contracts/M0-CONTRACTS.md)、[migration-report.schema.json](../contracts/migration-report.schema.json)
- 验收入口与运行：[acceptance/m0/README.md](../acceptance/m0/README.md)

## 1. 运行命令

```bash
cd backend
go test -tags=m0 ./acceptance/m0/...            # 编译 + 运行（现在可测项）
go test -race -tags=m0 ./acceptance/m0/...      # 竞态入口（合并后全量）
go test -race -tags=m0 ./acceptance/m0/... -run 'TestT17|TestT18|TestT20|TestMigration'
```

### 当前运行结果（commit `4f96a5e` + QA 测试提交）

```
go test -race -tags=m0 ./acceptance/m0/... → PASS
顶层用例：PASS=27  SKIP=19(pending)  FAIL=0
```

19 个 pending 均以 `t.Skipf("pending: …")` 明确标记，映射到 A（身份）/B（事务）/C（迁移）未合并实现。运行全量回归、旧版 `go test ./...` 与 `-race` 均不受影响（`//go:build m0` 隔离）。

## 2. 现状矩阵（自动化 / pending / 待人工）

| 入口 | 子项 | 现状 |
|---|---|---|
| TestT17 | 契约类型 JSON（F/D/U/G/A 元数据、Scope、空数组非 null） | 自动化，通过（断言冻结类型序列化） |
| TestT17 | 租户级越权查询拒绝（企业接口、运营路由 403） | 自动化，通过（复测旧版接口） |
| TestT17 | Key 撤销/关闭 → `/v1/*` 立即 401 | 自动化，通过 |
| TestT17 | 审计 traceId + 日志无正文/Key | 自动化，通过（旧版审计/日志脱敏） |
| TestT17 | 工厂/部门/字段级隔离、deny 优先、多角色不拼范围、SSE 复核、批次下载归属 | 自动化，pending（A 未落地） |
| TestT17 | 浏览器角色链路 | 待人工，`web/tests/m0/` |
| TestT18 | `price.publish` 授权+审计、越权 `discount.submit` 拒绝、无审批任务 | 自动化，pending（无折扣端点/价格发布授权） |
| TestT20 | 计量幂等（同 RequestID 不重复入账）、快照回读、全新建目录播种 | 自动化，通过（旧版 store/metering 子集） |
| TestT20 | `store.Open` + 四注入点、损坏双快照、截尾、乱序、重复事件/重复 key、重启重试、失败不报成功 | 自动化，pending（B 未落地） |
| TestMigration | `MigrationReport` 报告 schema + BatchID/精度字符串 + 空数组非 null | 自动化，通过（冻结类型校验） |
| TestMigration | 旧样本恢复、未知归属扫描为空、幂等重跑一致 | 自动化，通过（旧版 store 子集） |
| TestMigration | `migration.Run` check/dry-run、`cmd/migrate --mode apply` 拒绝、缺对象金额差异阻断、源摘要不变 | 自动化，pending（C 未落地） |

## 3. 容量与恢复观测（架构评审补项 3）

旧版现在可量（独立基准脚本 `qa/scripts/capacity-baseline.sh` + `TestCapacityBaseline`）：

- state.json 快照大小（字节）、快照落盘耗时、冷启动载入耗时与内存占用（固定提交量）。
- commits.jsonl 增长（每提交字节、总大小）与冷启重放耗时 pending B；B 落地后用同一脚本扩展记录。

记录与缺陷：见本册末尾与 `qa/logs/`（不入 git）。

## 4. 幂等重放安全 / 隔离升级边界（架构评审补项 1、2）

- 旧 `state.json` 只读预检 + 拒写、`cmd/migrate --mode apply` M0 拒绝、重放再鉴权与 fields 过滤、撤权后重放不回吐越权数据、一次性 Key 明文仅首次出现：均 pending A/B/C。
- 契约已可静态断言的部分（Key 仅存摘要、审计 `before/after` 脱敏、Event/Commit/Snapshot checksum 置空后编码）见 `backend/acceptance/m0/contract_json_test.go`。

## 5. 修订点（交付给集成统一收口）

1. 契约 `TestT18` 表述为「M0 仅验 price.publish 授权与审计、越权 discount.submit 拒绝、无审批任务」，与 QA-PLAN §5.18 一致；实际定时生效与折扣执行移 M3（无冲突）。
2. `domain.IdentityState.Grants`/`Members`/`Audits` 与 `MigrationReport` 的空数组不允许 `null`：由 `contract_json_test.go` 固化。
3. 旧版 `data/state.json` 中 `adapterConfig.secretKey` 明文落盘（demo 值），V2 脱敏与 `secretKey` 引用存储需集成确认是否纳入 B/C 收口。
4. `platform.Commit`/`Snapshot` 的 `checksum` 为「置空后按 Go json.Marshal 编码」：`contract_json_test.go` 以 `omitempty` 行为为准做校验，若集成期望「显式空串 key」请在此回填差异。