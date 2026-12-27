# M0 验收入口与 pending 矩阵

本目录是 QA 的 M0 验收文档目录（对应 `backend/acceptance/m0/` 的 Go 黑盒用例与 `web/tests/m0/` 的浏览器角色链路）。

## 运行入口

```bash
cd backend
go test -race -tags=m0 ./acceptance/m0/...                          # 全量（竞态）
go test -race -tags=m0 ./acceptance/m0/... -run 'TestT17'           # 单入口
go test -race -tags=m0 ./acceptance/m0/... -run 'TestT20|TestMigration'
```

回归必跑（旧版基线，不受 m0 标签影响）：

```bash
cd backend && go test ./... && go test -race ./...
```

## 状态与计数

commit `4f96a5e` + QA 测试提交：`go test -race -tags=m0 ./acceptance/m0/...` → **PASS；27 通过 / 19 pending(skip) / 0 失败**。

## pending 矩阵

| 入口 | pending 子项 | 依赖 track | 揭示后动作 |
|---|---|---|---|
| TestT17 | 工厂/部门/字段隔离、deny 优先、SSE 复核、批次下载归属、生产演示关闭、角色撤销 | A（身份）+ B/A 集成 | 去除 skip，断言 `/api/v2/*` + `Wrap` 全策略 |
| TestT18 | `price.publish` 授权+审计、越权 `discount.submit` 拒绝、无审批任务 | A + commerce | 接 `identity.New` + `/api/v2/prices/publish` |
| TestT20 | `store.Open` + 四注入点、损坏双快照、截尾、乱序/重复事件/重复 key、重启重试、失败不报成功 | B（事务/恢复） | 去除 skip，注入 `platform.FaultHook` 断言 |
| TestMigration | `migration.Run` check/dry-run、`cmd/migrate --mode apply` 拒绝、缺对象/金额差异阻断、源摘要不变 | C（迁移） | 去除 skip，跑 `cmd/migrate` + 报告 schema |

## 交互约定

- 解锁 pending 时**不要**改冻结面（`domain/m0.go`、`platform/m0.go`、`contracts/`），冲突交集成统一收口。
- 新增用例一律 `//go:build m0`，路径限 `backend/acceptance/m0/` 与 `web/tests/m0/`。
- 数据一律 `t.TempDir()` / 空路径内存，禁止读写仓库 `data/`。