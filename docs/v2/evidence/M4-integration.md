# M4 集成证据（核算批次）

## 基线

- 最终 main SHA：见各阶段 checkpoint（阶段一 `e79dd6e`，阶段 1.5 见下）。
- 合并列表：M4-C `97f498b`、M4-B billing（喂线 `c6cd6b0`）、M4-UI `5fee7f8`、browser-qa `4e422a6`、M2-B 终止失效修复 `0884951`。
- 接线文件：`cmd/server/main.go`、`identity/roles.go`、`api/server.go`、`m3integ/m3integ.go`、`gateway/m3.go`、`gateway/m3_phase.go`、`billing/service.go`、`web/src/m4/ReconciliationPages.tsx`、`web/src/identity/IdentityPages.tsx`。

## 集成裁定

1. **对账路由收口**：M3 冻结 `GET /api/v2/reconciliations`（三渠道 usage/charge/ledger 对账，`billing.read`）。M4-B 底座对账（`CostReconciliation`）改道 `/api/v2/cost-reconciliations`（GET 列表 + POST 发起，动作 `reconciliation.read/write`），保留双方接口且不回退 M3 协议（M4-CONTRACTS §4.1 已记）。
2. **/v1 准入收口（M2-B D1 撤销即时生效）**：合同终止 → ServiceItem 置 `superseded`、Contract 置 `terminated`、Entitlement/Quota 置 `expired`。gateway `/v1` 的 `m3ServiceItem` 按 ServiceItem `active` 解析，解析为空即拒绝新增调用（403 `service_item_unavailable`），不落入路由/计量/扣款、不产生 Request/Charge/Usage。`m3integ.RegisterQuotaGrants` 只返回 `commerce.QuotaEffective`（status==active）的额度。
3. **M3→M4 喂线**：billing `applyClose` 在 scope 无预置 consumption 行时，从 M3 posted Charge/Request → M2 Contract/ServiceItem/FloorGroup 派生 consumption BillLines（`itemKey=cons:charge:<businessKey>`，幂等防双计，冲正引用原行；预置 BillLines 优先）。

## 验证命令与结果

```
cd backend
go build ./... && go vet ./...                 # clean
go test ./...                                   # 全绿
go test -race ./...                             # 全绿
go test -race -tags=m0 ./acceptance/m0/...      # 全绿
go test -race -tags=m1 ./acceptance/m1/...      # 全绿
go test -race -tags=m2 ./acceptance/m2/...      # 全绿
go test -race -tags=m3 ./acceptance/m3/...      # 全绿
cd ../web && npm install && npm run build      # 通过（70 modules）
```

`-tags=m4 ./acceptance/m4/...` 暂不存在（QA 最终 commit 待协调人转入，阶段 2 复跑）。

## 端到端证据（可复现，-race）

- `m3integ/TestV1ChargeFeedsM4Close`：真实 `/v1` 网关产生 posted Charge → `POST /api/v2/bills/close` 派生净消费、保底组仅补差（净消费 + 补差 = 应收 = 保底额），重复关账无新 consumption/top-up 行（幂等）。
- `m3integ/TestV1RejectsAfterContractTermination`：终止（ServiceItem 失效）后 `/v1` 被拒绝（非 200）且不新增 Request/Charge/Usage。
- `m3integ/TestQuotaGrantsHidesExpiredQuota`：`/api/v2/quota-grants` 只返回有效额度（expired 被过滤）。
- `commerce/TestChangeConflictPreservesEntitlements`：并发变更失败旧权益/旧锁定保留（无部分占用）。
- billing track 派生/守恒：`TestT14E2ECloseDerivesConsumptionFromM3`、`TestReversalReferencesOriginalNoDoubleCount`（冲正引用原行不双重）、`TestT19FullThreeChannelsDerivedAndElimination`（三渠道 + 内部收入抵消）、`TestFeedConsumptionEndpointIdempotent`。
- `commerce/TestTerminateExpiresEntitlementsAndQuotas`：terminate 后 contract/version/serviceItem/reservation/entitlement/quota 全部终态，`EntitlementEffective`/`QuotaEffective` 均失效。

## 已知偏差 / 残留风险

- 多维维度：M4-C 成本分摊的多维维度（bucket/stage/resourceBatch/resourceGroup 之外的维度）需更宽 M3 request 元数据；CostEntry 无 `period` 字段，守恒/分层暂按全集求和（单期正确）。
- 首尾月折算、结转、税率留 M4-C/集成细化；余额类核销不改 M3。
- 生产成本/利润汇总守恒（L1–L3 累计、下钻回总）与末期调整的完整断言交由 QA 最终套件（阶段 2）覆盖；本 checkpoint 已提供网关→关账→保底→幂等的冒烟证据。
- 网关附加延迟：M5 单独测量；M3/M4 的 241.6ms 端到端观察保留原口径、不在本批次改写。

## M5 边界

不新增 M5 功能；不引入外部数据库/中间件/第三方 Go 依赖；不接审批/语义路由；不改 M0–M3 旧协议回归与 M3-W delta 写路径。