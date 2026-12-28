# M5 部署契约缺口核对与逐项收口（M5-D）

版本 1.0 · 2026-12-28 · 基线 main `9f505ef`（分支 `5f622f5` 已合入 M5 收口 checkpoint `c25bccc`）。本文档为产品/架构评审“单机首期边界核对部署与 legacy batch 行级计量缺口”的逐项收口结论，供 M5 最终验收矩阵引用；与 [`DEPLOYMENT-CONTRACT.md`](../DEPLOYMENT-CONTRACT.md) §7/§8 一一对应。**不新增生产实现、不虚报已支持、不把首期外项一律当阻塞。**

## 1. 单机首期交付边界——逐项结论

| # | 项 | 裁定 | 证据或阻塞 | 遗留阻塞 |
|---|---|---|---|---|
| B1 | 独立 `cmd/gateway\|worker\|analytics` 进程入口 | **首期外**（单进程为交付边界） | `acceptance/m5/m5_deploy_contract_test.go` 断言目录不存在即契约一致；`main.go` 单进程装配全部模块 | 多进程前必先替换本地单写 store |
| B2 | `/healthz` 仅 liveness、无 `/readyz` | **首期外**（`/healthz` 够单机冒烟） | `api/server.go` 无 `/readyz`；`healthz` 不回 store 可写 | 就绪需探 store 可写 |
| B3 | 外部告警通道 / 运行时指标端点 | **首期外** | 仅 `store/recovery.go` `log.Printf`（隔离/中止）；无指标端点 | — |
| B4 | 外部凭据引用服务（密钥引用/broker） | **首期外**（单机「进程内可读、落盘清空」已覆盖交付） | `store/store.go` `publish()` 清空 AccessKey/SecretKey/Upstream.APIKey/HasAPIKey/ExtraHeaders | 生产接密钥引用 |
| B5 | 运行时 Mock 注入（故障/延迟/缺用量） | **首期外**（测试覆盖已闭环） | `main.go` `NewMarketplace(空)`/`NewMockRuntime`/`NewMockUpstream(nil)`；`state.MockUpstreams` 未接线 | 无法运行时注入故障 |
| B6 | 固定时钟 | **首期外**（测试层已注入） | 生产 `time.Now`；测试 `WithClock/Now/SetBehavior` | — |
| B7 | CORS 按域收紧 | **首期外** | `withCORS` 全源 `*` 硬编码，无 env | — |
| B8 | 跨进程控制面快照发布 / 在途固定版本 / 撤销 Key 即时失效 | **首期外**（单机内存态即生效） | 无跨进程通道；`gateway` 进程内决策 | 独立部署前提 |
| B9 | 多进程共享单写 store | **首期约束（非缺陷）** | `store/disk.go` `Flock LOCK_EX|LOCK_NB` 目录独占锁，第二写者拒启；`TestM5T20` 断言 | 多进程前替换存储 |
| B10 | 备份/恢复 | **已覆盖** | `migration.Backup/Restore` + `manifest.json`；`m5_deploy_contract_test.go` 逐字节还原 | — |
| B11 | 旧库只读预检 / 禁 apply | **已覆盖** | `cmd/migrate` check/dry-run；`--mode apply` 拒绝、无输出；源 sha256 不变、不建 `m0/` | — |
| B12 | 生产自检 / 拒启 | **已覆盖** | `TestServerProductionSelfCheckAndDemoDisabled` 真实二进制三拒启 + switch-demo 禁用 + admin 登录 | — |
| B13 | `ENABLE_DEMO=true` dev 种子 | **已覆盖** | `main.go` demo 分支 `store.Open` + `SeedDemoIdentities`；生产 fresh 仅 admin | 继承数据需旋转演示主体/Key |
| B14 | Go 性能 / 写路径 / 延迟夹具 | **已覆盖** | `perfprobe`、`acceptance/perf/m5_latency_test.go`、`TestM3/M4WritePathBaseline`（均临时目录）；`evidence/M5-latency.md` | 50ms 附加延迟未达标（单列） |
| B15 | 浏览器种子夹具 | **已覆盖** | `acceptance/browser/seed` 只写指定空目录，合同经真实 `/api/v2` | — |
| B16 | 测试数据隔离 | **已覆盖** | 全 M0–M5 acceptance + `perfprobe` 用 `t.TempDir()`；`migrate.guardDataDir` 拒写默认 `data/` | — |

**结论**：B1–B9 为单机首期范围外/后续演进；B10–B16 影响实际交付且已由现有机制覆盖。无「当阻塞」项——单机首期可用现有机制完成最小验收闭环。

## 2. legacy `/v1/batches` 与 `/v1/embeddings` 边界收口

| # | 项 | 裁定 | 证据路径 | 结论 |
|---|---|---|---|---|
| L1 | legacy `/v1/batches` 受理侧（Key/有效 ServiceItem/账户准入/幂等/同租户隔离/敏感守卫/终止 403） | **已覆盖** | `gateway/m3_batch_legacy.go`；`acceptance/m5/m5_batches_test.go` `TestM5LegacyBatchesAdmissionIdempotencyIsolation`、`TestM5APIServerLegacyBatchWiring`；`m3integ/m5_legacy_test.go` `TestLegacyBatchUnifiedAdmissionAndIsolation` | 受理侧闭环，不落 Usage/Charge/Ledger |
| L2 | 行级计量 / 取消 / 重试 / 权限化下载 | **`/api/v2/batches` 覆盖（不新增实现）** | `acceptance/m5/m5_batches_test.go` `TestM5V2BatchSurfaceCoverageMatrix`；`acceptance/m3/m3_tracks_test.go` `TestT12BatchRestartRetryCancelPermission`；`m3integ/chainrunner.go` | legacy `/v1/batches` 与 `/api/v2/batches` 职责不重叠 |
| L3 | `/v1/embeddings` 统一链路全步骤 | **已覆盖** | `gateway/m3_embed.go` `serveM3Embeddings`；`acceptance/m5/m5_embeddings_test.go` `TestM5EmbeddingsFullChain`/`RejectionGates`/`UpstreamFailureReleasesHold`；`m3integ/m5_legacy_test.go` `TestV1EmbeddingsUnifiedChain`/`BudgetAndTermination` | 全步骤（Key/准入/Hold/Usage/Charge/Debit/Release/幂等/失败释放）覆盖；legacy 回退未加独立断言 = M5-G7 残余覆盖项 |

## 3. 与 M5 验收矩阵的映射

- B1–B9 → `M5-ACCEPTANCE-REPORT.md` §8/§9 **M5-G3 部署缺口**（契约一致，不写成支持）。
- L1/L2/L3 → 同上 §5 M5-A 覆盖矩阵、§9 **M5-G2**（legacy batch 行级边界，设计边界非缺陷）与 **M5-G7**（embeddings legacy 回退残余覆盖）。
- B10–B16 → 同上 §8 M5-D 核对结论（8 env 精确匹配、生产拒启/演示禁用、旧库只读、备份恢复可用）。

## 4. 遗留阻塞（供下阶段决策）

1. 多进程独立部署的前提是替换本地单写 store（B1/B8/B9）；在此之前独立 `cmd/gateway|worker|analytics` 无落地意义。
2. 运行时 Mock 注入无 env/API 入口（B5），使「部署即注入故障」的压测只能走 Go/acceptance 夹具，无法在已部署实例上注入。
3. 50ms 网关附加延迟未达标（B14，`evidence/M5-latency.md`），属性能缺口而非部署契约缺口，单列。
4. T16 D1（P/D 跨机型分摊）/D2（销售调岗历史归属）与 D3、浏览器 B1–B8、M5-G5（截图/轨迹持久化）、M5-G7（embeddings legacy 回退断言）为 M4-C/浏览器侧缺口，不在本 M5-D 收口范围，逐项见 `M5-ACCEPTANCE-REPORT.md` §9。