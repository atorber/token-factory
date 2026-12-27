# M0 基线回归证据 · 旧版（Legacy）

本册记录**旧版单机基线**的回归证据，与 V2 新目录证据分离（见 [M0-v2-contract.md](M0-v2-contract.md)）。全部在隔离副本上执行，未写仓库 `data/`。

## 1. 环境与版本

| 项 | 值 |
|---|---|
| commit | `4f96a5e0d87c08de5d80ca271ed2a663b19fa6c9`（M0 契约冻结 + 旧版基线） |
| Go | `go1.24.3 darwin/arm64` |
| 模块 | `token-factory`，零第三方依赖 |
| 数据副本 | `/tmp/tf-v2-qa-baseline/data/state.json`（由源复制，源未改动） |
| 源 data/state.json 校验和 | `f553855c733c378f064725dea12829ef0563d46ac89c600790d78aeb6ac28b59`（仓库原文件，只读，未触碰） |
| 副本初态校验和 | `28f7d4614b26a283dd0520d58df86ce7d98c0005de976c475056501fd3a39a44`（79,683 字节） |

> 说明：仓库 `data/` 在测试期间由开发机上的既有服务持续刷新，属移动目标；本证据以内联校验和钉住采样副本，不读取/不写入仓库原文件。

## 2. 命令与结果

### 2.1 单元/集成回归

```bash
cd backend
go test ./...           # 计数 10 包，1 个测试通过，0 失败
go test -race ./...     # 竞态干净
```

`go test -v ./...` 关键行：

```
=== RUN   TestEndToEndClosedLoopAndUpstreamProxy
--- PASS: TestEndToEndClosedLoopAndUpstreamProxy (0.84s)
PASS
ok token-factory/internal/api  ≈1.3s
# 其余 9 包 [no test files]
```

**结论**：旧版基线 1 个端到端集成测试通过，`-race` 通过。

### 2.2 隔离副本启动 + 推理/查询/账单冒烟

构建与启动（副本目录，覆盖等价隔离配置）：

```bash
cd backend && go build -o /tmp/tf-v2-qa-baseline/server ./cmd/server
DATA_FILE=$PWD/data/state.json OBJECT_DIR=$PWD/data/objects WEB_DIST_DIR="" \
  PORT=18080 JWT_SECRET=qa-baseline-secret ./server
```

验证结果（HTTP 200 全部通过）：

| 验证项 | 请求 | 结果 |
|---|---|---|
| 健康 | `GET /healthz` | `{"status":"ok",...}` |
| 旧版推理 `/v1` 模型清单 | `GET /v1/models`（Bearer `sk-tf-demo-guosen-...`） | 返回 5 个 `on` 商品模型（tf-flagship/general/perf/batch/exclusive-gx） |
| `/v1` 非流式 Mock | `POST /v1/chat/completions` stream=false | 200，`usage.prompt_tokens=22`，`X-Request-Id` 存在，命中 `ep-qw3-32-bj` |
| `/v1` 流式 Mock | 同上 stream=true | 200，SSE 分片 + `data: [DONE]` |
| 数据面用量回查 | `GET /v1/usage` | 200，`t-gx`，`request_count=5`、`billed_amount=0.01` |
| 旧客户查询（账单） | 登录 guosen → `GET /api/v1/enterprise/billing` | `BILL-202611-GX`(paid 186420)、`BILL-202612-GX`(unpaid 92180)，`reconciliation.consistent=true` |
| 历史账单 + 租户隔离 | 登录 cmb → 同接口 | 仅返回 `t-cmb` 账单/订单，`billTenantIds=["t-cmb"]`、`orderTenantIds=["t-cmb"]` |
| 旧客户查询（请求/租户/审计） | 登录 admin → `/api/v1/production/requests`、`/ops/tenants`、`/ops/audit` | `total=8`、6 租户、审计 11 条 |

冒烟后副本校验和 `45d5b4c1875edd7cce3b6df7c4d9d4882b77d28a10fa3804ad681209606d36c8`（副本被写入，源未动）。

### 2.3 数据库样本（副本结构摘要，脱敏）

`jq` 逐类计数（排序）：

```
tenants=6  orders=6  requests=6  usageEvents=6  products=6  models=7
deployments=6  nodes=6  endpoints=5  apiKeys=5  apiKeysWithHash=5  users=3  usersWithHash=3
bills=4  priceVersions=5  tierPrices=7  contracts=3  packages=5  batches=5  routes=5
capacity=5  reservations=2  quotaGrants=3  ledger=5  invoices=2  alerts=5  auditLogs=9
pools=3  clusters=4  syncTasks=4  tokenizers=5  evals=5
adapterConfig（标量）
```

未知归属扫描（request/usage/bill/key 的 tenantId 不在 tenants）：**全部为空**。

密钥/凭据落盘行为（脱敏证据）：

- 明文 demo Key `sk-tf-demo-guosen-8f3a9b2c1d4e5f6a91c`：**0 处**（仅存 masked `sk-tf-demo****a91c` 与 SHA-256 摘要）。
- `adapterConfig.secretKey` 存 `demo-secret-key` 明文：**1 处** → 记为脱敏缺口（V2 脱敏副本/`secretKey` 处理待收口）。

## 3. 结论与遗留

- 旧版推理、旧客户查询、历史账单、租户隔离、审计留痕均回归通过。
- 旧版已知缺口（对应 V2 目标，详见 [QA-PLAN §5.17](..%2FQA-PLAN.md) 与 [M0-v2-contract.md](M0-v2-contract.md)）：
  1. `store.New` 遇损坏快照回退播种并 `saveLocked` 覆盖（`_ = s.saveLocked()`），不满足「损坏隔离不覆盖」「仅全新目录播种」。
  2. `store.Mutate` 吞掉 `saveLocked` 错误并返回 nil，不满足「写盘失败不返回成功」。
  3. 无追加事件日志（commits.jsonl）/WAL，仅快照恢复；计量幂等仅到 `UsageEvent.IdempotencyKey==RequestID` 一层。
  4. SSE `/api/v1/stream` 未鉴权；`/production/batches/{id}/download` 仅 `requireAuth` 无归属过滤（导出越权）。
  5. 无工厂/部门实体、无角色管理 API、无折扣端点（T17/T18 相关项 pending）。