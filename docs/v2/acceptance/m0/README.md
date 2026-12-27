# M0 验收入口与结果

本目录是 QA 的 M0 验收文档目录（对应 `backend/acceptance/m0/` 的 Go 黑盒用例与 `web/tests/m0/` 的浏览器角色链路）。完整结果、容量与缺陷见 [M0-RESULTS.md](M0-RESULTS.md)。

## 运行入口

```bash
cd backend
go test -race -tags=m0 ./acceptance/m0/...                          # 全量（竞态）
go test -race -tags=m0 ./acceptance/m0/... -run 'TestT17'           # 单入口
go test -race -tags=m0 ./acceptance/m0/... -run 'TestT20|TestMigration'
```

回归必跑（默认基线，不受 m0 标签影响）：

```bash
cd backend && go test ./... && go test -race ./...
```

## 状态（基线 main `d8b7f8c`）

- **pending 剩余：0**（原 19 项固定 pendingSkip 已全部替换为真实断言）。
- `go test -race -tags=m0 ./acceptance/m0/...`：**全部通过（56 叶子用例通过 / 0 失败 / 0 跳过）**。
- 原缺陷 #1（跨租户批次下载 200）已在 `416618b` 修复并复验：同租户 200、跨租户 403、无 export 403。
- 默认基线 `go test ./...` 与 `go test -race ./...` 全通过。
- 容量复测与风险评估见 [M0-RESULTS.md §3](M0-RESULTS.md#3-独立容量复测架构评审补项-3)。

## 覆盖矩阵

| 入口 | 子项 | 状态 |
|---|---|---|
| TestT17 | 跨厂/部门/租户/项目/字段、deny 优先、不拼范围、SSE 鉴权/过滤/撤销、生产 demo 关闭、审计无正文/Key、Key 一次性、重放重鉴权+字段收窄、批次下载 | 17/17 通过 |
| TestT18 | price.publish 授权+审计（真实价格写路由）、折扣入口越权拒绝/授权审计/无审批任务、防自授 | 5/5 通过 |
| TestT20 | store.Open + 四注入点、损坏双快照、截尾、乱序/重复事件、重复 key、重启恢复、无种子覆盖、失败不报成功、legacy 边界 | 13/13 通过 |
| TestMigration | check/dry-run、报告 schema、双跑一致、未知归属不提权、缺对象/金额差异阻断、源摘要不变、apply 拒绝、旧样本只读恢复 | 10/10 通过 |
| Contract + Capacity | 类型 JSON 契约、双负载容量基准 | 9/9 通过 |

## 交互约定

- 不解冻契约面；发现生产缺陷只登记不改生产代码，由协调人转集成修复。
- 新增用例一律 `//go:build m0`，路径限 `backend/acceptance/m0/` 与 `web/tests/m0/`。
- 数据一律 `t.TempDir()` / 空路径内存，禁止读写仓库 `data/`。