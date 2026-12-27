# 迁移预检/演练（Track C，M0）

本包实现 `platform.Migrator`：旧版 `state.json` 的只读预检（check）与演练（dry-run），
以及一致性备份/回滚（backup / rollback）。遵循 `docs/v2/contracts/M0-CONTRACTS.md` 的
「迁移与回退」与所有权约定：仅独占 `internal/migration/**`、`cmd/migrate/**`，不修改
`store`/`identity`/`api`/`platform`/`domain` 等共享文件，不依赖 B 新增字段，不触碰仓库
`data/`，不含第三方 Go 依赖（仅标准库 + `internal/domain`、`internal/platform` 的冻结类型）。

## CLI

```sh
# 从 backend 目录执行
go run ./cmd/migrate --mode check   --source <旧快照目录> --out <输出目录>
go run ./cmd/migrate --mode dry-run --source <旧快照目录> --out <输出目录>
go run ./cmd/migrate backup            --source <旧快照目录> --out <备份目录>
go run ./cmd/migrate rollback          --backup <备份目录> --target <目标目录>
```

- 退出码：`0`=ready，`2`=有差异/未 ready，`1`=执行错误。
- `--mode apply` 在 M0 被**严格拒绝**（非零退出、无任何目标写入）；生产切换留待后续阶段。
- 源目录严格只读；源与输出必须隔离且不重叠；拒绝把默认 `data/` 用作输出/恢复目标。
- `ready` 仅表示预检/演练通过，可安全进入后续切换阶段；**不表示已切换或已 apply**。

## 输入与输出

输入：旧版 `state.json`（persistedEnvelope 扁平格式，可选 `schemaVersion`，缺省视为 v1）、
`objects/` 输出对象文件、可选部署配置；可选 `manifest.json`（由 `backup` 生成）。

dry-run 输出目录：

| 文件 | 内容 |
|---|---|
| `report.json` | 迁移报告（符合 `migration-report.schema.json`，schemaVersion=2） |
| `state.json` | 候选迁移后状态（演练产物，非切换结果） |
| `mapping.json` | 旧新 ID 映射 + pending（供集成 worker 接线核对） |

## 旧新 ID 映射（确定性，按 kind、oldId 稳定排序）

- `factory` / `department`：旧版无显式标识，`"" -> factory-default`、`"" -> dep-default`。
- `tenant`/`user`/`key`/`order`/`bill`/`priceVersion`/`usage`：**保留可用旧 ID**（newId == oldId）。
  冲突（同 kind 重号）由 `primaryKeys` 检查阻断。
- `project`：旧版以**名称字符串**引用项目，无稳定 ID；按去重后字典序派生
  `prj-0001…` 稳定 ID，并尽力归因到唯一已知租户。
- `key`：仅保 `keyHash`（SHA-256 摘要）与已脱敏的 `key` 展示位，不落明文。
- `line`：旧 Deployment → 兼容产线 ID（`line-<deploymentId>`），Endpoint 归并其 Deployment。

## 归属与清单语义

- 所有业务对象补 `factoryId=factory-default`；候选状态不生成任何 role grant/membership
  （迁移不授予额外访问权，授权由 Track A 身份服务 Bootstrap 完成）。
- 未知归属（悬空租户引用、无法归因租户的项目）进入 `pending` 待补全清单 + 审计
  `migration.ownership_unknown`，且不授予额外访问权；`pending` 非空即 `ready=false`。

## 旧 Deployment/Endpoint → 历史兼容产线

仅**历史兼容映射**，一律 `sellable=false`（禁止自动生成新可售保障）：
- 有明确证据（已发布健康 Endpoint、或模型存在上架准入 eval pass）→ 标记 `mixed`；
- 显式 P/D 角色配对（`envVars.tf_topology_role=prefill|decode` 按 `tf_topology_id` 成对）→ `separate`；
- 无证据/配对不完整 → `topology=""`，仅保留历史调用映射。

## 待审批转草稿

`products`/`priceVersions`/`invoices` 中 `status=review`（待审批）记录迁为未发布草稿
`status=draft`，原状态入审计 `migration.pending_to_draft`（oldStatus/reason 保留）。

## 核对报告（checks）

`manifest`、`primaryKeys`、`foreignKeys`、`counts`、`bills`、`orders`、`balances`、
`usedQuota`、`objects`、`unknownFields`。金额以精确十进制字符串比较（`decimalSum`，
无 float64 累加）；dry-run 回读候选后按逐账单/逐订单/逐余额/逐额度比对，差异清零且
`pending` 为空才 `ready`。

## 幂等与原子写

同一源重跑产出逐字节一致（映射/清单/候选均稳定排序）；同批重跑覆盖不追加，输出目录
已有**异批**结果则拒绝写入。候选写入先落 `.tmp` 再 `Sync`/`rename`，任一失败清理临时
文件、不覆盖既有目标。

## 备份与回滚

`backup` 把源快照文件复制到备份目录并写入 `manifest.json`（schemaVersion=1，逐文件
sha256/大小、数量、金额、已用额度、批次对象引用，不含明文凭据，拒绝符号链接/越界）。
`rollback` 先逐项校验备份清单与文件摘要一致，再复制恢复；清单缺失或不一致拒绝恢复，
避免覆盖新流水。旧服务恢复由 Track B 的启动只读预检 + 本清单支撑。

## 注意事项

- 批次 `inputFile` 为客户端上传文件，不在 `objects/` 快照范围，`objects` 检查仅核对
  `outputFile`；`-` 视为“无引用”。
- 适配器凭据（`adapterConfig.secretKey/accessKey`）在候选产物中脱敏为 `***redacted***`。
- 旧版 `users`/`apiKeys` 以其带摘要的 `usersWithHash`/`apiKeysWithHash` 为准。

## 测试

`go test ./internal/migration/...` 用**合成脱敏夹具**（Go 代码内生成，不提交任何真实
数据/密钥）覆盖：全流程预检、幂等双跑、未知归属、Deployment/Endpoint 两种拓扑分支、
待审批转草稿、金额保留、损坏输入/缺失对象检出、备份清单校验、失败不覆盖目标等。