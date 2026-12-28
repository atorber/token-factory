# M4 集成证据（核算批次 · 最终定稿）

## 基线

- **最终 main**：集成定稿见下方「最终 main SHA」（本证据与 M4 最终验收同一提交链）；集成 1.5 checkpoint `1d55a53`。
- **QA 最终验收 commit**：`atorber/tf-v2-m4-qa` @ `e0e972a`（去 `m4tracks` 门控；对账改道 `/api/v2/cost-reconciliations`；含架构评审两条真实断言）。
- **合并列表**：M4-C costing/analytics `895f164`（`97f498b`）、M4-B billing 含喂线 `c6cd6b0`、M4-UI `1a65bd4`（`5fee7f8`）、browser-qa `b8da9cf`（`4e422a6`）、M2-B 终止失效修复 `0884951`、QA 最终验收 `e0e972a`。
- **接线文件**：`cmd/server/main.go`（billing/costing/analytics 组装 + Register + `GET /api/v2/operations/{id}`）、`identity/roles.go`（§4.2 动作）、`api/server.go`、`m3integ/m3integ.go`（QuotaEffective 过滤）、`gateway/m3.go`/`gateway/m3_phase.go`（/v1 准入收口）、`billing/service.go`（cost-reconciliations 改道）、`web/src/m4/ReconciliationPages.tsx` + `web/src/identity/IdentityPages.tsx`。

## 集成裁定

1. **对账路由收口**：M3 冻结 `GET /api/v2/reconciliations`（三渠道 usage/charge/ledger 对账，`billing.read`）。M4-B 底座对账（`CostReconciliation`）改道 `/api/v2/cost-reconciliations`（GET 列表 + POST 发起，动作 `reconciliation.read/write`），保留双方接口且不回退 M3 协议（M4-CONTRACTS §4.1 已记）。
2. **/v1 准入收口（M2-B D1 撤销即时生效）**：合同终止 → ServiceItem `superseded`、Contract `terminated`、Entitlement/Quota `expired`；gateway `/v1` 的 `m3ServiceItem` 按 ServiceItem `active` 解析，解析为空即 403 `service_item_unavailable` 拒绝，不落 Request/Charge/Usage。`m3integ.RegisterQuotaGrants` 只返回 `commerce.QuotaEffective`（status==active）。
3. **M3→M4 喂线**：billing `applyClose` 在 scope 无预置 consumption 行时，从 M3 posted Charge/Request → M2 Contract/ServiceItem/FloorGroup 派生 consumption BillLines（`itemKey=cons:charge:<businessKey>`，幂等防双计，冲正引用原行；预置 BillLines 优先）。

## 验证命令与数字（全绿）

```
cd backend
go build ./... && go vet ./...                        # clean
go test ./...                                          # PASS（含 m3integ/commerce 端到端）
go test -race ./...                                    # PASS
go test -race -tags=m0 ./acceptance/m0/...             # PASS
go test -race -tags=m1 ./acceptance/m1/...             # PASS
go test -race -tags=m2 ./acceptance/m2/...             # PASS（合同生命周期/并发变更旧权益保留）
go test -race -tags=m3 ./acceptance/m3/...             # PASS
go test -race -tags=m4 ./acceptance/m4/...             # PASS · 32 / 0 fail / 0 skip / 0 pending（~12.6 s）
cd ../web && npm run build                             # PASS（70 modules）
```

写路径基线（QA 非 `-race`，Apple Silicon darwin/arm64，`t.TempDir()`）：bill-close 每提交 1,116.0 B / p95 45.05 ms / p99 87.89 ms；cost-import 每提交 1,330.7 B / p95 72.89 ms / p99 115.88 ms —— 对照 05 §5 P95 ≤ 500ms **达标**；写放大 ~1.1–1.3 KB 优于 M3 ~2.1 KB，与 M3-W delta/组提交路径兼容（`CommitM4` call site 不变）。

## 用例结论

- **T14** ✅ 补差 35,000 / 应收 108,000 / 重关幂等（floorTopUp 行恒 1）。
- **T15** ✅ 300 元权重 2:1 → 200/100、sigmaW=3；重复导入 deduplicated、CostSource/CostEntry 恒 1；守恒 balanced/residual=0、matchesBase=true；零权重挂起。
- **T16** ✅ 零产量 unitCost 空、idle 整笔保留；failureLoss 120 关账后保留不灭失。
- **T19Full** ✅ open/internal/enterprise 三账单独立；底座对账 unbalanced、缺成本 diff=unknown（不填零）、缺费用 provisional、internalEliminated=-9000 进 analytics。
- **R5Floor / R6Cost / Conservation / 横切** ✅ 见 QA `M4-RESULTS.md` §2.2/§2.3。
- **架构评审两条** ✅ `TestV1ChargeFeedsM4CloseConservation`（真实 /v1 Charge→close：net+floorTopUps==totalReceivable==保底额、单次 /v1 恰 1 Charge、重关无新行）+ `TestV1RejectsAfterContractTermination`（终止后 /v1 403 `service_item_unavailable` 且无幽灵消费）；集成层另有 `m3integ.TestV1ChargeFeedsM4Close`/`TestQuotaGrantsHidesExpiredQuota`；并发变更失败旧保障/旧权益保留由 `commerce.TestChangeConflictPreservesEntitlements`（module `go test ./...` 全绿）承接。

## 缺陷与归属（D1/D2/D3/N1，均 M4-C/M5 承接，不阻塞本批验收）

| # | 项 | 归属 |
|---|---|---|
| D1 | P/D 分离线/混合线分摊（仅 bucket 归集 + sourceId 去重 + 唯一桶保证「不重复」） | M4-C costing |
| D2 | 销售调岗/产线改名历史归属快照未实现 | M4-C costing |
| D3 | `ProfitView`/`ProfitLine` 不落库、`DemandSupply` 占位（analytics 只读计算，守恒/下钻断言已覆盖） | M4-C analytics（冻结面允许） |
| N1 | 浏览器企业月结/财务关账证据：seed 缺 `bill.adjust/pay/invoice`、`reconciliation.*`、`cost.*`、`period.close` | 集成/UI，M5 承接 |

残留风险：多维维度需更宽 M3 request 元数据；`CostEntry` 无 `period` 字段（单期正确）；首尾月折算/结转/税率留 M4-C/集成；余额类核销不改 M3。

## 写路径 / 网关延迟口径

M3/M4 网关附加延迟保持 M3 原口径 **241.6ms** 端到端观察不改写（M5 单独测量附加延迟 vs 上游耗时）；M3-W delta 写路径 / 旧库只读 / 幂等 / Key 明文规则不回退。

## M5 边界

不新增功能；不引外部数据库/中间件/第三方 Go 依赖；不接审批/语义路由；不改 M0–M3 旧协议回归与 M3-W delta 写路径。