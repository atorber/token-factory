# M1 验收（生产批次）

M1 基线冻结在 main `4fc95cb`（`chore(v2): freeze M1 shared contracts`）。契约全文 [../contracts/M1-CONTRACTS.md](../contracts/M1-CONTRACTS.md)，QA 总计划 [../QA-PLAN.md](../QA-PLAN.md) §6.1。

本目录与 `backend/acceptance/m1/**` 一起构成 M1 独立黑盒验收：不改生产代码、不推远端、不碰仓库 `data/`，全部跑在 `t.TempDir()` 与脱敏夹具上。

## 运行入口

```bash
cd backend
go test -race -tags=m1 ./acceptance/m1/...                                 # 冻结面 + 容量（当前绿）
go test -race -tags=m1 ./acceptance/m1/... -run 'TestM1'                    # 仅冻结面（幂等/守卫/事件审计/空集合）
go test -tags=m1 ./acceptance/m1/... -run TestM1CapacityBaseline -v         # 容量数字（非 -race 数值）
go test -race -tags=m1 ./acceptance/m1/... -run 'TestT02|TestT03|TestT04|TestT05|TestR1|TestRelease'   # 业务用例（集成后）
```

## 两层构建标签（均为真实断言，无永久 skip）

| 标签 | 内容 | 状态 |
|---|---|---|
| `m1` | 冻结面黑盒：`CommitM1`/`ReadM1` 幂等重放与冲突、事件+审计同提交、敏感字段守卫（裸 `input/output/key/token/...` 拒 / 复合名 `inputTps/outputTps/hitTps` 过）、`M1State` 空集合 `[]`、容量复测 | **绿（当前可跑）** |
| `m1int` | 业务用例 `TestT02/T03/T04/T05/TestR1/TestRelease`（HTTP `/api/v2` 黑盒，依赖 M1-S/Q/P 合并） | **集成阻塞（依赖集成 checkpoint SHA），不以 skip 占位** |

## 业务用例 → 集成后断言规格（测试草稿口径）

M1-S/Q/P 合并后，把 `//go:build m1int` 业务用例落到 `//go:build m1` 并按下表复跑。夹具与隔离沿用 M0（`m0Stack` 同构：真实 `store.Open` → `identity.New` → `svc.Wrap(RoutesWith(..., supply.Register, quality.Register, production.Register, capacity.Register))`）。

| 用例 | HTTP 触发 | 关键断言（状态/State/事件） |
|---|---|---|
| TestT02 | `POST /api/v2/compute-demands`（首选 `A100`，Mock 报无基线替代 `H200`）→ `POST /api/v2/deliveries/{id}/accept` 分两批（`acceptedCards` 4/4）→ `GET /api/v2/deliveries/{id}/charges` | 首选 `Delivery.status` 先 `partiallyAccepted` 后 `accepted`；替代机型仅进试租不自动改 `ComputeDemand.offerId`；`TrialRentCost.kind=trial` 可查；待测量（无基线）不入 `CapacitySnapshot.sellable*`；认证后 `billFrom`/交期重算；逐批 `acceptedCards`/`billFrom` 正确 |
| TestT03 | `POST /api/v2/recipes`（换 `precision`/`machine`/`engineDigest`）→ `POST /api/v2/recipes/{id}/baseline-runs` → `GET /api/v2/baseline-runs/{id}` | 旧 `Baseline` 不可直接投产（`retireReason` 写理由）；新 `BaselineRun.feasiblePoints` 含 `inputTps`/`hitTps`/`outputTps`，`targetHitRatio`/`measuredHitRatio` 记录 |
| TestT04 | `POST /api/v2/lines`（混合线）→ `POST .../preheat`（注入失败）；分离线 `POST .../scale`（仅 `d` 组）→ `POST .../commission` | 混合预热失败回收本次增量（`LineRevision`/`ResourceGroup` 回退）；分离线 D 扩容保留 P 组；联合验收后 `getCapacity` 更新供给 |
| TestT05 | `POST /api/v2/lines`（分离线）→ Mock `Inspect` 返回 KV 饱和 / D `unhealthy` → `GET /api/v2/capacity/lines/{id}` | `CapacitySnapshot.bottleneck` ∈ `p|d|kv`，`sellableInputTps/sellableOutputTps` 按联合瓶颈 `min(P,D,KV)` 折算，不得仅凭 P 峰值新增 |
| TestR1 | 纯规则层（R1）断言 | `0≤H≤I`；零输入记「无样本」（`measuredHitRatio=""`/unknown）；同一压测窗口可行点；不可跨场拼接；保守同点覆盖；规模外推整组基线不重复乘副本；基线组去重 |
| TestRelease | `POST /api/v2/lines/{id}/release` / `POST /api/v2/deliveries/{id}/release` | 资源释放回执（`releaseReceipt`）；卡数回收；独立扩缩容（D 扩容不动 P） |

另需验证（M1-CONTRACTS §4 横切）：M1 写路径鉴权/跨边界隔离、`Idempotency-Key`/`If-Match`、审计事件同提交、payload 敏感字段守卫、幂等重放按当前权限与字段过滤。其中幂等/守卫/事件审计同提交已在冻结面 `TestM1*` 覆盖；鉴权/跨边界隔离依赖 identity §4.4 新读动作接线，随集成收口。