# M1 验收（生产批次）

M1 基线冻结 main `4fc95cb`；集成 checkpoint main `58fb793`（identity 七个 M1 读动作接线、SubjectFromRequest、main.go 四模块 Mock 装配）。契约全文 [../contracts/M1-CONTRACTS.md](../contracts/M1-CONTRACTS.md)，QA 总计划 [../QA-PLAN.md](../QA-PLAN.md) §6.1。

本目录与 `backend/acceptance/m1/**` 一起构成 M1 独立黑盒验收：不改生产代码、不推远端、不碰仓库 `data/`，全部跑在 `t.TempDir()` 与脱敏夹具上。**全部真实断言，无永久 skip。**

## 运行入口

```bash
cd backend
go test -race -tags=m1 ./acceptance/m1/...                                    # M1 全量（冻结面 + 业务 + 容量）
go test -race -tags=m1 ./acceptance/m1/... -run 'TestT02|TestT03|TestT04|TestT05|TestR1|TestRelease|TestWritePath'
go test -race -tags=m1 ./acceptance/m1/... -run 'TestM1'                       # 仅冻结面
go test -tags=m1 ./acceptance/m1/... -run TestM1CapacityBaseline -v            # 容量数值（非 -race）
go test -race -tags=m0 ./acceptance/m0/...                                     # M0 回归（必跑）
```

## 覆盖矩阵

| 用例 | 内容 | 状态 |
|---|---|---|
| 冻结面 `TestM1*` | `CommitM1`/`ReadM1` 幂等重放与冲突、事件+审计同提交、敏感字段守卫、`M1State` 空集合 `[]`、容量 | ✅ 绿 |
| `TestT02` | 部分交付 + 无基线替代 + 试租成本 + 认证后重算交期 | ✅ 绿 |
| `TestT03` / `TestT03BaselineUsable` | 换精度/机型/引擎旧基线退役 + 新报告 input/hit/output | ✅ 绿 |
| `TestT04MixedPreheatRollback` / `TestT04SplitScaleAndCommission` | 预热失败回收、D-only 扩容、联合验收供给 | ✅ 绿 |
| `TestT05` | KV 饱和 / D 不健康联合瓶颈 | ✅ 绿 |
| `TestR1` / `TestR1BaselineDedup` | 计量规则 + 基线组去重 | ✅ 绿 |
| `TestReleaseDelivery` / `TestReleaseLine` | 释放回执 / 卡数回收 | ✅ 绿 |
| `TestWritePath*` | 403/隔离/幂等/If-Match/审计事件/敏感字段/重放再鉴权 | ✅ 绿 |

## 已知 Track 偏差（不阻塞，见 M1-RESULTS.md §4）

1. S 未单独 emit `TrialCostRecorded` 事件（契约 §5 列有该类型）→ 建议 S 补发或协调人裁定删除。
2. S 替代机型确认无写端点（契约 §4.1 无路径）→ 契约语义如此。
3. P `rollback` 无专用事件、`/operations/{id}` 未实现（同步写命令 + MockRuntime.Tasks）→ 契约 §4.3/§7.7 已裁定。
4. 完整预留/抢占/分片锁定 → M2。