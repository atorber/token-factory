# C 阶段垂直切片 · 接线清单与验收证据（集成/F 落地）

分支 `atorber/tf-v2.1-c`（3 提交：`85af7c8` fleet/clusters 后台、`1eccab2` 前端五页、
`7cb090d` 节点接管读面），集成合入 main 于 merge `(v2.1/c)`。本文件记录 C 的共享面接线
（store/server/identity/前端）与跨模块接缝，供 F/QA 终验；不改 docs/v2.1 七册与
A-CONTRACTS、不改 B/D/E 业务逻辑。

## 1. C 所有权与写范围

- `backend/internal/fleet`：节点接管代次、Agent 绑定、operation 任务/步骤/回执
  （唯一写入者），HTTP 管理面 + 节点接管/代理绑定读面。
- `backend/internal/clusters`：ComputeCluster/ClusterMember/ClusterGroup/GroupDevice/
  Placement（唯一物理分配入口），HTTP 管理面 + 预览/预占/确认/释放。
- `backend/internal/compute/adapter.go`（C 已改）：旧 `AllocateDeployment` 写路径改为
  返回 `ErrPlacementRequired`，唯一物理分配改经 `clusters.Placement`；读面
  （TestConnection/SyncResources/遥测）兼容保留。

## 2. Store 单写持久化（集成已落地）

`store.State` 新增两个 omitempty 不透明 blob（`fleet` / `clusterState`），外加
`store.CState` / `Store.ReadC` / `Store.CommitC`（`internal/store/c.go`），语义对齐
`ReadD`/`CommitD`：单写、幂等 receipt（keyed 时）、事件/审计（经 `CommitState`）、
旧 V2.0 `state.json` 只读兼容、开库不自动播种、不触碰 `data/`。

fleet/clusters 各自提供 `Persister`（`fleet/persist.go`、`clusters/persist.go`）：
`PlatformPersister` 把模块 state 编为对应 blob，经 `CommitC` 共享 M0–M4 的
WAL/journal/恢复路径；`Store.NewPersistentStore(p)` 开库时加载、每次成功 `Update` 后
持久化，nil Persister 路径为自包含内存 fixture（C 验收套件原样保留）。恢复证据：
`fleet/persist_test.go`、`clusters/persist_test.go`（临时目录 reopen 往返）。

## 3. server/main 路由装配（集成已落地）

`cmd/server/main.go` 组装 `fleet.Service`（`NewMockBootstrap`/`NewMockOperations`、
`WithAuthorizer(svc)`、`WithSubjectResolver(svc.SubjectFromRequest)`）与
`clusters.Service`（`NewMockCluster`、`WithManagedProbe(fleetSvc)` 加入群门禁），并经
`RoutesWith(...fleetSvc.Register, clusterSvc.Register)` 挂载。唯一写入口与 V2.0/V2.1
既有路由共存，具体路径不遮挡（见 §6 冲突裁定）。

## 4. identity 动作与角色 grant（集成已落地）

按 05-architecture §6 冻结角色表与 `internal/{fleet,clusters}/http.go` 的 `authorize`
动作，`internal/identity/roles.go` 追加（默认拒绝/显式禁用优先/不放宽 V2.0）：

- `ops`（集群/节点运维）：`cluster.manage`、`cluster.read`、`cluster.reconcile`、
  `clusterGroup.manage`、`clusterGroup.read`、`operation.create`、`operation.read`、
  `operation.retry`、`operation.cancel`、`operation.reconcile`、`takeover.read`、
  `placement.preview`、`placement.reserve`。
- `planner`（计划员只读）：`cluster.read`、`clusterGroup.read`、`takeover.read`、
  `placement.preview`。
- `admin`（中心管理员只读）：`cluster.read`、`clusterGroup.read`、`takeover.read`。
- 演示非生产 `physicalSupplyDemoActions` 追加全量 C 动作（demo ops admin 可端到端驱动
  C 页面）。

## 5. 前端接线（集成已落地）

- `web/src/v21`（C 新增）：`ClusterPages.tsx`（集群管理/详情）、`GroupPages.tsx`
  （资源组管理）、`OperationPages.tsx`（运维任务）、`NodeTakeover.tsx`（节点接管）、
  `client.ts` / `common.tsx` / `types.ts` / `index.ts`。
- `web/src/App.tsx`：`compute-groups`→C `ComputeGroupsPage`、`compute-operations`→C
  `ComputeOperationsPage`（替换 B 占位页，已从 `v21/ComputePages.tsx` 移除占位）；
  新增 `compute-clusters`→`ComputeClustersPage`、`node-takeover`→`NodeTakeoverView`
  （`?nodeId=` 传入）。`v21Actions` 对齐后端 action：`compute-groups`→`clusterGroup.read`、
  `compute-operations`→`operation.read`、`compute-clusters`→`cluster.read`、
  `node-takeover`→`takeover.read`。
- `web/src/nav.ts`：`compute-cluster` entry 主 Tab 改为 `compute-clusters`
  （`/compute/clusters`），保留 `res-cluster`（`/compute/cluster`，label「历史集群接入」）
  与 61 条旧路由/深链/查询参数；新增 `NODE_TAKEOVER_ROUTE/PATH` 详情路由。
- 保留 B 八项业务分组导航、模拟环境标识；E `CapacityPages` 表头文案未改动；
  `npm run build` 通过。

## 6. 路由冲突裁定（集成已落地）

在 `cmd/server.TestProductionStartAndRecover`（全路由装配）暴露并消解两处冲突：

1. `POST /api/v2/placement-previews`：C 物理分配预览（唯一物理分配入口，
   A-CONTRACTS §2.2「/placements → POST /placement-previews；输出分配建议/冲突/来源
   版本/有效期」）与 D 产线选址预览（V21-11 卡位/整机/专属隔离 guard）同名。**裁定：
   C 保留 `/api/v2/placement-previews`；D 预览改名 `/api/v2/line-placements/preview`**
   （`production/dlineplacement.go` + 其测试 + 前端 `m1/ServiceBindingPages.tsx` + D
   `WIRING.md` 同步更名）。
2. `GET /api/v2/operations/{id}`：M4「恒返回 completed」最小探针（`api/server.go`）与
   C 真实 operation 任务详情冲突。**裁定：移除 M4 探针路由与 handler，C 接管
   `/api/v2/operations/{id}`**（A-CONTRACTS §2.2「/operations、(/:id) 新增 retry/
   cancel/reconcile」；M4 关账同步返回 `{status:"completed"}`，前端仅异步分支轮询且
   永不触发）。

## 7. 跨模块接缝（登记后续，本轮最小集成/未闭环项）

1. **(a) Placement.leaseIds 从 B inventory 清单/租约喂入 — 未闭环**：`v21.Placement.
   LeaseIDs` 在 C `clusters/placement.go` `ReservePlacement` 中为空；`groupAvailable`
   只按 C 侧活跃 Placement 排重，不看 B inventory 租约。接口：注入
   `clusters.LeaseFeeder`（`NodeLeaseRefs(deviceIDs []string) ([]string, error)`，返回
   B 侧占用该卡的生效租约 ID，供 ReservePlacement 填 `LeaseIDs` 并做租约级排他），
   集成在 `clusters.New(...)` 的 `WithLeaseFeeder(...)`，由 B inventory
   `leases.go` 适配。
2. **(b) 旧 `/api/v1/deployments` 拒绝/重定向语义 — 已闭环**：`POST /api/v1/deployments`
   经 `compute.AllocateDeployment` 返回 `ErrPlacementRequired`（handler 映射 409），
   `GET /api/v1/deployments` 读 `st.Deployments` 只读兼容，与 D/E 拒绝绕行语义一致。
3. **(c) 失联后端点独立探测/摘流/重算与恢复重核租约 — 未闭环（接口已给）**：C fleet
   提供 `NodeManaged(nodeID)/NodeHealth(nodeID)`（`clusters.ManagedProbe`，已喂入集群
   join 门禁）；后续把失联心跳 → D `service-bindings/{id}/drain`（routing）与 E
   capacity 重算（planning `SupplyQualifier`）对接，恢复时经 B inventory 重核租约
   `NodeLeaseRefs`。对接点：`fleet.WithAuthorizer/WithSubjectResolver` 旁新增
   `fleet.WithHealthSink(func(nodeID string, lost bool, health string))`，由集成/F 消费
   后驱动 D/E 同一提交写路径。
4. **(d) 旧 `/api/v1/compute/*` 写入口拒绝绕行 — 已闭环**：`compute.Provider.
   AllocateDeployment`（`/api/v1/deployments` 与相关 compute 写路径）已切换拒绝；
   `TestConnection/SyncResources` 与 `/api/v1/compute/overview` 等读面经
   `internal/api` 测试回归，V2.0 读兼容不坏。

### 7.1 V21-19/20 C 侧跨模块接缝（T Track 新增，登记待集成/F 接线）

T Track 落地「真实任务状态 + 失败重试恢复 + V21-19/20 C 侧联动」。生产 `server.go/main.go`
**未改动**（受本轮约束），以下接缝在 `clusters/seams.go` 定义，C 侧 HTTP 验收通过
`With*` 注入断言闭环；集成/F 合并时按同一 `clusters.With*` 选项注入真实 B/D/E 适配器：

| 接缝 | 契约方法 | 用途 | 生产状态 |
|---|---|---|---|
| `OperationProbe` | `ActiveOperationsForNodes(nodeIDs) []OperationRef` | V21-19 预览接入真实 fleet 任务 | 测试由 `fleet.Service.ActiveOperationsForNodes` 适配；main 未注入 |
| `AgentRevoker` | `RevokeAgent(nodeID, reason) error` | V21-20 退租第 5 步注销 Agent | 由 `fleet.Service.RevokeAgent` 直接满足；main 已可注入 |
| `EndpointProbe` | `AffectedEndpoints(clusterID, nodeIDs) []EndpointImpact` / `WithdrawTraffic(...)` | V21-19 端点影响 + V21-20 摘流 | 测试 stub；D routing 未接线 |
| `LockProbe` | `ActiveLocks(clusterID, endpointIDs, nodeIDs) []LockImpact` | V21-19 有效锁定/保障缺口/不可迁移 | 测试 stub；E planning 未接线 |
| `LeaseProbe` | `NodeLeases(nodeIDs) []LeaseRef` | V21-20 交还/账期租约引用 | 测试 stub；B inventory 未接线 |
| `LeaseFeeder` | `NodeLeaseRefs(deviceIDs) ([]string, error)` | Reserve 填 `Placement.LeaseIDs` | 测试 stub；B inventory 未接线 |
| `HandoverAdapter` | `RequestHandover(stepKey, nodeID, leaseIDs)` / `QueryHandoverReceipt(...)` | V21-20 第 6 步底座交还回执（超时→待核对） | `MockHandover`；真实底座协议未接线 |
| `BillingHook` | `OnLeaseReturned(BillingHandoff) error` | V21-20 回执只生效一次 → B/E 账期/费用联动 | 测试 stub 计数；B/E 未接线 |

对应 `clusters.Option`：`WithOperationProbe / WithAgentRevoker / WithEndpointProbe /
WithLockProbe / WithLeaseProbe / WithLeaseFeeder / WithHandoverAdapter / WithBillingHook`。

## 8. 验证数字（本地 main HEAD + 接线提交）

- `go build ./...`：绿（含 `-tags c`）。
- `go vet ./...`：绿。
- `-tags=c ./acceptance/c/...`、`-tags=b`、`-tags=d`、`-tags=e`：全绿。
- `go test -tags=integration ./acceptance/integration/...`：6/6。
- `go test ./...`（一次，含 m0–m5 / fleet / clusters / cmd/server）：26 包全绿。
- `web npm run build`：绿（`dist/assets/index-*.js` 813.14 kB / gzip 208.72 kB，
  css 51.83 kB；chunk>500kB 为既有单包预警）。