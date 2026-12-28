# M5 联验批次验收（T01–T20 全矩阵 + 三渠道 + T16 收口 + 部署契约 + 延迟结论）

M5 是最终联验批次，不新增功能。本目录与 `backend/acceptance/m5/**`（`//go:build m5`）、`web/tests/m5/**` 一起构成 M5 独立黑盒验收资产：

- **不改生产代码**、不推送远端、不删除 worktree、不读写仓库 `data/`（全部 `t.TempDir()` / 临时副本）。
- **真实断言、0 永久 skip**；缺口与未实现如实标注，不写成已支持。
- 最终验收基线：**M5 收口集成 checkpoint main `10918b7`**（`ad42d3d` 首批验收 + T16 `e72b9ea` / 延迟优化 `87501a4` / M4-UI `bf0a2a3` / 浏览器 `281e9e7` / 部署边界 `c25bccc`），详见 [M5-RESULTS.md](M5-RESULTS.md) §1。
- 最终验收报告：[`docs/v2/M5-ACCEPTANCE-REPORT.md`](../../M5-ACCEPTANCE-REPORT.md)。

## 运行入口

```bash
cd backend
go vet -tags=m5 ./acceptance/m5/...                              # clean
go test -race -tags=m5 ./acceptance/m5/...                       # M5 全量（22 函数/30 叶，真实断言，0 skip）
go test -race -tags=m5 ./acceptance/m5/... -run TestM5T16 -v     # T16 收口定向
go test -race -tags=m0 ./acceptance/m0/...                       # T17/T20 回归
go test -race -tags=m1 ./acceptance/m1/...                       # T02–T05 回归
go test -race -tags=m2 ./acceptance/m2/...                       # T01/T06–T08 回归
go test -race -tags=m3 ./acceptance/m3/...                       # T09–T13/T18 回归
go test -race -tags=m4 ./acceptance/m4/...                       # T14–T16/T19 回归
go test -count=1 ./... && go test -race -count=1 ./...           # module-wide
go test -tags=m4 ./acceptance/m4/... -run TestM4WritePathBaseline -v    # M4 写路径（非 race）
go test -tags=m3 ./acceptance/m3/... -run TestM3WritePathBaseline -v    # M3-W 写路径回归（非 race）
go test -tags=m3 -count=1 ./acceptance/perf/... -run TestM5Latency -v       # M5 延迟（非 race，重负载）
cd ../web && npm run build                                       # 前端构建（集成 10918b7 已复跑 PASS 70 modules；QA worktree 缺 node_modules）
cd ../web/tests/browser && node run-m5.mjs                       # M5 浏览器矩阵（55/55 PASS，集成复核）
```

## 测试文件

| 文件 | 覆盖 |
|---|---|
| `m5_embeddings_test.go` | `/v1/embeddings` 统一链路全步骤（Key/准入/终止拒绝/Hold/Usage/Charge/Debit/Release/幂等/上游失败释放 Hold） |
| `m5_batches_test.go` | legacy `/v1/batches` 受理/幂等/租户隔离/终止拒绝/无账户 402/敏感守卫/无行级计量边界；`api/server.go` 真实路由接线；`/api/v2/batches` 覆盖矩阵 |
| `m5_channels_test.go` | 三渠道全链路（开放充值+调用扣费/流水/用量/费用；内部成本中心消费/预算/内部收入抵消；企业月结/保底补差/核销/对账；账户独立）；真实 Charge→bill close 守恒与重关幂等 |
| `m5_termination_test.go` | 合同终止（真实 commerce API）后 `/v1` 三端点 403 且无幽灵消费；并发变更失败保留旧版本/服务项/权益/额度 |
| `m5_t16_closure_test.go` | **T16 收口**：P/D/传输独立分池与守恒、混合线 QA factorA/B/C 与 `actualConsumed` 优先、失败损耗/失败尝试成本保留、受理快照（sales/线/资源/机型/拓扑/批次）冻结与调岗改名历史归属、旧数据 unallocated 不回填、导入快照捕获冻结、零产量 unitCost 空且费用归属保留 |
| `m5_t01_t20_mapping_test.go` | T01 端到端抽验（三规格同双维 + 报价模拟只读）；T17 角色撤销即时生效；T20 恢复/崩溃/并发事件/旧库只读/apply 拒绝 |
| `m5_deploy_contract_test.go` | DEPLOYMENT-CONTRACT 与实际代码/进程核对（8 env、生产拒启/演示禁用、旧库只读预检、备份恢复、无独立进程入口/ready 等缺口） |
| `m5_identity_role_test.go` | `identity` finance 角色可授 `bill.read`（浏览器 D1 复验） |
| `m5_latency_evidence_test.go` | M5-latency / M5-latency-opt / M5-integration 证据一致性（241.6ms 原口径与 M5-P 原数据保留、50ms 未达标单列、优化后数字一致） |

## 证据与缺口

- 逐项结果与数字：[M5-RESULTS.md](M5-RESULTS.md)
- 最终验收报告：[`docs/v2/M5-ACCEPTANCE-REPORT.md`](../../M5-ACCEPTANCE-REPORT.md)
- 浏览器证据复核：[`web/tests/m5/README.md`](../../../../web/tests/m5/README.md)、`docs/v2/acceptance/browser/M5-browser.md`
- 延迟证据：[`docs/v2/evidence/M5-latency.md`](../../evidence/M5-latency.md)（原数据保留）、[`M5-latency-opt.md`](../../evidence/M5-latency-opt.md)（优化后）
- T16 收口：[`M5-T16-closure.md`](../../evidence/M5-T16-closure.md)、[`M5-T16-AMENDMENTS.md`](../../contracts/M5-T16-AMENDMENTS.md)
- 部署边界：[`M5-deploy-gap-closure.md`](../../evidence/M5-deploy-gap-closure.md)、[`DEPLOYMENT-CONTRACT.md`](../../DEPLOYMENT-CONTRACT.md)