# D 阶段垂直切片 · 接线清单与验收证据

分支 `atorber/tf-v2.1-d`，worktree `tf-v2.1-d`。本文件为 D 阶段补充切片的**接线清单**
（供集成/F 落地 store/server 集合与路由装配、以及前端导航接线）与验收证据，不改
docs/v2.1 七册与 A-CONTRACTS、不改 B/C/E 模块与禁改面（api/server.go、store.go、
seed.go、domain/、platform/、v21/、data/）。

## 1. 新增 API 路径（D 所有权，均已实现 handler + Register 装配入口）

| 方法 | 路径 | 动作 | 归属包 / 装配入口 |
|---|---|---|---|
| POST | `/api/v2/service-bindings` | 创建服务绑定（先探测后发布） | routing · `RegisterServiceBindings` |
| GET | `/api/v2/service-bindings` | 列表（serviceId/status 过滤、cursor/limit） | routing |
| GET | `/api/v2/service-bindings/{id}` | 详情 + 影响摘要（supplyId/已发布数/权重） | routing |
| POST | `/api/v2/service-bindings/{id}/probe` | 健康探测（healthy→available；unhealthy→draining 权重 0） | routing |
| POST | `/api/v2/service-bindings/{id}/publish` | 发布（pending→available，healthAt 落时） | routing |
| POST | `/api/v2/service-bindings/{id}/drain` | 摘流（draining、权重 0 不接新请求） | routing |
| POST | `/api/v2/service-bindings/{id}/rollback` | 回退到同服务上一可用端点 | routing |
| GET | `/api/v2/supply-eligibility` | 供给资格当前快照列表 | quality · `RegisterEligibility` |
| GET | `/api/v2/supply-eligibility/{supplyId}` | 供给资格详情（最新快照） | quality |
| POST | `/api/v2/supply-eligibility/{supplyId}/disable` | 资格禁用（伤害先原子禁用，SupplyChanged） | quality |
| POST | `/api/v2/supply-eligibility/{supplyId}/recheck` | 复检（healthy→恢复；否则保持禁用） | quality |
| POST | `/api/v2/supply-eligibility/{supplyId}/promote` | 供给版本提升（使旧预览失观） | quality |
| POST | `/api/v2/line-placements` | 产线版本选址（限单集群，D-14） | production · `RegisterPlacements` |
| GET | `/api/v2/line-placements` | 选址列表 | production |
| GET | `/api/v2/line-placements/{id}` | 选址详情 | production |
| POST | `/api/v2/line-placements/{id}/accept` | 联合验收（acceptanceRef + PlacementConfirmed） | production |
| POST | `/api/v2/line-placements/{id}/migrate-check` | 跨集群迁移分类（needNewRevision） | production |
| POST | `/api/v2/line-placements/preview` | V21-11 卡位/整机/专属隔离预览（只读） | production |
| GET | `/api/v2/line-endpoints` | 端点技术视图（读 M1 LineEndpoints） | production |
| POST | `/api/v2/line-endpoints/{id}/withdraw` | 端点摘流（EndpointWithdrawn） | production |

### 1.1 错误码映射（A-CONTRACTS §2.4）

- 401 `UNAUTHENTICATED`：未登录/无令牌校验。
- **403 `SCOPE_DENIED`**：无目标域/动作权限（D 新面统一用此码，区别于 V2.0 `FORBIDDEN`）；
  幂等重放重验当前权限失败也返回 403 `SCOPE_DENIED`。
- 404 `NOT_FOUND`：对象不存在。
- 409 `DUPLICATE`：同服务同端点重复绑定 / 同产线版本重复选址。
- 409 `REVISION_CONFLICT`：`If-Match: "rev"` 版本过期（返回最新 `details.revision`）。
- 409 `IDEMPOTENCY_CONFLICT`：同 `Idempotency-Key` 不同 digest。
- **409 `DEVICE_IN_USE`**：设备已被其它分配占用（`POST /api/v2/line-placements`）。
- 422 `INVALID_ARGUMENT`：请求体非法/未知字段/必填缺失/非法 If-Match。
- 429/503 `RATE_LIMITED`/`UNAVAILABLE`（仅 429/503 `retryable=true`）。

### 1.2 鉴权与幂等约定

- 写请求全部要求 `Idempotency-Key`；单对象变更要求 `If-Match: "<revision>"`；
  digest = SHA-256(方法+路径+If-Match+query+解码 body)，未知字段拒绝（`decodeStrict`）。
- 读列表先鉴权再计数/过滤（`requireScope` 先 auth 后 Read）。
- 写提交内不落部分预占；重放先重验当前权限。

## 2. Store / Server 接线清单（集成/F 落地，D 已提供内存适配层）

D 目前经 `backend/internal/routing/dstore`（单写内存集合 + 幂等 receipt + 事件 outbox，
语义对齐 `store.Store`）持久化，**未改 store.go/seed.go/server.go**。集成落地时追加：

### 2.1 store.State 需要新增的集合（字段见各 D 类型 JSON tag）

| 集合（`store.State` 字段名建议） | 元素类型 | 含义 |
|---|---|---|
| `serviceBindings` | `v21.ServiceBinding` | 服务绑定（含 Metadata.Revision 供 If-Match） |
| `supplyEligibilities` | `quality.SupplyEligibility`（挂 D 包 or 复制进 domain） | 供给版本/资格快照日志（append-only） |
| `linePlacements` | `production.StoredLinePlacement` | 产线选址 + 联合验收 + 分配/排除结果 |

> `lineEndpoints` 复用既有 `M1.LineEndpoints`（`domain.M1State`），不新增集合。

### 2.2 store.Store 需要新增的访问方法

沿用 M4 模式，把 `ReadD`/`CommitD`（或 `CommitDState`）接到 `store.State`：
- `ReadD(func(DState))` 分配提交中 D 集合的拷贝；
- `CommitD(ctx, platform.Operation, func(*DState, platform.Tx) (platform.Result, error))` ——
  内部转发 `CommitState`，保留幂等 receipt/事件/审计语义与「重放重验当前权限」。
- 其中 `DState{ServiceBindings, SupplyEligibilities, LinePlacements}`（或三份分集合）。

接入时把各 D 服务的 `dstore.Collection[T]` 替换为 `*store.Store`（handler 不变）：
`routing.WithBindingsStore` / `quality.WithEligibilityStore` / `production.WithPlacementsStore`
的注入点即切换点。

### 2.3 server.go 路由装配顺序（F 收口，D 不改 server.go）

`cmd/server/main.go` 中 `api.NewServer(...).RoutesWith(...)` 追加（顺序不影响空名空间，
但按 §3.5「具体路径优先」约定）：

```
Routes(
   ...已有 M0-M4 模块...
   prodSvc.Register(),               // M1-P /api/v2/lines（已存在）
   prodSvc.RegisterPlacements(),     // D 产线选址（本切片）
   qualSvc.Register(),               // M1-Q recipes/baselines（已存在）
   qualSvc.RegisterEligibility(),    // D 供给资格（本切片）
   routeSvc.Register(),              // M3-R policies/replay（已存在）
   routeSvc.RegisterServiceBindings(), // D 服务绑定（本切片）
)
```

回归证明（见 `acceptance/d/dhttp_test.go::TestDSurfaceHTTP`）：D 新路径与
`GET /api/v2/capacity/lines/{id}`、`GET /api/v2/capacity/ledgers/{ledgerId}/slices`
在同一 `http.ServeMux` 上同时注册不 panic、各自解析到各自 handler（§3.5 DIFF-7）。

## 3. 前端路由接线清单（集成/B 落地，D 不改 nav.ts/App.tsx）

D 页面组件已在 `web/src/m1/ServiceBindingPages.tsx` 实现（浅色风格、`can` 权限字段
裁剪、`M1Tag(mock)` 模拟标识、响应式沿用 styles.css）。集成/B 需：

1. `web/src/App.tsx` 顶部从 `./m1/ServiceBindingPages` 导入
   `ServiceBindingPage`、`LinePlacementPage`、`EndpointTechPage`；
2. `renderPage()` switch 增加三条 case（route id 建议）：
   - `'service-bindings'` → `<ServiceBindingPage {...commonProps} />`
   - `'line-placement'` → `<LinePlacementPage {...commonProps} />`
   - `'endpoint-tech'` → `<EndpointTechPage {...commonProps} />`
3. `web/src/nav.ts` 在「Token 服务」组新增「服务接入」tab（`service-bindings`，
   路径 `/services/bindings`）；「生产管理/产线管理」下新增「选址与联合验收」
   (`line-placement`, `/production-line/placement`) 与「端点技术视图」
   (`endpoint-tech`, `/production-line/endpoint-tech`)。
4. `App.tsx` 的动作映射增加 `'service-bindings': ['binding.manage']`、
   `'line-placement': ['placement.manage']`、`'endpoint-tech': ['placement.manage']`；
   后端 identity 需为相应角色/动作发放 grant（`binding.manage`、`binding.read`、
   `placement.manage`、`placement.read`、`eligibility.manage`、`eligibility.read`）。

## 4. 测试与验收证据

- `go build ./...`：绿（含 `-tags d`）。
- `go vet ./...` / `go vet -tags d ./...`：绿。
- `go test ./...`（默认全量套件）：绿，无回归。
- `go test -race -tags d ./acceptance/d/... ./internal/routing/... ./internal/gateway/...`：绿。
- D 包内新增定向测试 16 条（HTTP 级 + 纯数据面）：
  - routing 5（生命周期 / 幂等与冲突 / If-Match 与 SCOPE_DENIED / 回退 / 供给解析）
  - quality 2（disable→recheck→promote / If-Match 与 SCOPE_DENIED）
  - production 4（选址生命周期 / DEVICE_IN_USE / V21-11 预览 / SCOPE_DENIED）
  - gateway 5（发布门 / 稳定供给去重 / 权重灰度+追溯快照 / 跨集群 / 指定模型护栏）
- `acceptance/d`（`-tags d`）新增 2 条集成：`TestDSurfaceHTTP`（真实 store + identity
  bootstrap，全业务流 + 路由不遮挡证明）、`TestDirectedDispatchGuards`（V21-16/17 定向
  护栏）；连同既有 12 条共 14 条全绿。
- 事件证据：`SupplyChanged`（每次资格/版本变化）、`PlacementConfirmed`（联合验收）、
  `EndpointWithdrawn`（端点摘流）均按聚合保序提交（`dstore` 跨提交校验 revision 连续）。

## 5. 未覆盖项与边界（不宣称 G-1..G-6 真实写入口联合验收）

1. **G-1..G-6 真实写入口联合验收不单独宣称通过** —— C1/C2/C3 的 Reserve/activate/Move
   供给版本/资格重验由 E 在同一写提交落地，本切片只提供 D 侧纯逻辑 + 服务绑定/供给
   资格/选址，未改 planning/commerce 写路径；由 E+D 集成/F 执行。
2. **事件 inbox 消费排序**：`dstore` 的内存适配器不承载 inbox 消费顺序（无独立消费者），
   落地 `store.Store` 后由 F 接入真实 inbox。
3. **前端未联调浏览器**：页面组件已 `tsc` 通过、`npm run build` 通过，但导航接线/走查由
   B+集成执行（V21-25/26 为 F 阶段）。
4. **产线部署命令**（实际设备占用）沿用既有 M1-P 生命周期，D 只提供只读
   `/api/v2/line-placements/preview` 卡位预览，不改部署写路径。路由裁定：`/api/v2/placement-previews`
   归 C 物理分配（A-CONTRACTS §2.2），D 预览挂 `/line-placements/preview`。