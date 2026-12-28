# V2.1 阶段 A：共享契约冻结（评审与契约）

- 基线：`main` @ `7b817fd`（docs/v2.1 七册冻结，标签 `v2.1-baseline-2026-12-28`）；本分支 `atorber/tf-v2.1-contract`
- 状态：**A 阶段契约冻结稿（评审后修订 rev3）**，供 B–F 并行 Track 作为共同契约基线；任何 Track 需改契约先回报总控
- 修订：评审意见 1–5 已并入——§3.3 冻结约束 C1（累计联合点/可行集合校验）、C2（提交内重验）、C3（独立分配同窗并行），§3.4 金标 G-1..G-6（落 `v21/capacity_contract_test.go`），§2.3/2.4/2.5 供给版本与资格入事件+错误码+同提交重验，§3.5 冻结 DIFF-7 路由与兼容规则；rev3 依据复审阻塞 1/2 修正 C1 累计联合点验证与 C3 同窗并行口径
- 范围：仅契约产物 + 最小可编译共享骨架，不改 docs/v2.1 七册原文、不改 V2.0 行为、不触碰 `data/`、不开始 B–F 业务实现
- 依据：docs/v2.1 七册（01–06 + README）、docs/v2/（Navigation-Mapping、contracts/M0–M5、05-architecture、DEPLOYMENT-CONTRACT）、V2.0 实现（domain/capacity/planning/commerce/compute/store/api）

本文六个部分对应该任务六项产出：

| 部分 | 内容 | 对应产出 |
|---|---|---|
| §1 | 建议默认值决策清单（含导航八项→61 条旧路由逐项映射） | 1 |
| §2 | 领域对象/类型、动作、事件、错误码、幂等与版本契约 + fixtures | 2 |
| §3 | 产能台账预览差异专项（C/L/S/gap 逐项核对 + 统一口径 + 双维验收） | 3 |
| §4 | 共享文件所有权清单与边界目录 | 4 |
| §5 | 最小可编译共享骨架（`backend/internal/v21/`） | 5 |
| §6 | V21-01..V21-28 → 06-delivery 阶段 B–F 映射表 | 6 |

---

## §1 建议默认值决策清单

每条标注「采纳为 V2.1 契约默认」，逐条编号，B–F 直接按此实现；需评审项在「评审点」注明。

### 1.1 导航八项 → 61 条旧路由逐项映射

八项方案（docs/v2.1/03-pages.md §1）相对现有七项（docs/v2/Navigation-Mapping.md §2.1）的变化：把旧「算力与模型」拆为「算力管理」+「模型管理」，旧「生产调度」并入并新增「Token 服务·服务接入」，其余组保留。**D-01 采纳八项为 V2.1 契约默认**；浅色七项在实施八项前继续可用，不删除。

| # | D 编号 | 默认值 |
|---|---|---|
| D-01 | 一级导航八项 | 经营总览(直达)、商务管理、算力管理、模型管理、生产管理、Token 服务、财务管理、系统管理；企业控制台独立 |
| D-02 | 61 条旧路由保留 | 全部 61 条 `/{旧路由ID}` 启动/刷新/popstate 时 `replaceState` 重定向到规范路径并保留 `?query`/`#hash`（Navigation-Mapping §6.1） |
| D-03 | 旧节点监控 | 进「算力管理/算力池」的节点标签（不新开节点监控页） |
| D-04 | 旧集群详情 | 有验证映射才跳新集群详情，否则进历史只读页 |
| D-05 | 旧资源池 | 进历史池详情，禁止按名字跳全厂池（pool-prod 含杭州+北京两集群，不得整体映射成同中心工厂池） |
| D-06 | 权限重检 | 八项下所有入口/Tab 沿用 V2.0 权限判定（无新增 action、无放宽；合并入口只显示可达 Tab），财务金额默认隐藏 |

八项与 61 条旧路由的逐项映射（旧路由 ID → 新入口/标签，规范路径沿用 Navigation-Mapping §3）：

| 一级(八项) | 二级入口 | 承接旧路由（旧路由ID → 标签页/规范路径） |
|---|---|---|
| 经营总览 | 直达 | ops-overview → `/overview`；(ops-flow → 演示帮助 `/help/flow`) |
| 商务管理 | 客户与商机 | m2-customer `/customers/clients`、m2-opportunity `/customers/opportunities`、m2-requirement `/customers/requirements`、ops-tenant `/customers/enterprises` |
| 商务管理 | 报价与合同 | m2-quote `/sales/quotes`、m2-contract `/sales/contracts`、m2-project `/sales/projects` |
| 商务管理 | 商品管理 | goods-list `/catalog/products`、m3-package `/catalog/packages`、goods-package `/catalog/product-packages` |
| 商务管理 | 价格与折扣 | m2-price `/pricing/bases`、goods-price `/pricing/management`、m3-price-publish `/pricing/publish`、m3-discount `/pricing/discounts` |
| 算力管理 | 算力中心 | **新增**（无旧路由；`/compute/centers`） |
| 算力管理 | 算力池 | res-node → 节点标签（`/compute/nodes` 保留重定向，落地为算力池节点标签）；算力池 `/compute/pool` |
| 算力管理 | 集群管理 | res-cluster → 集群（`/compute/cluster` 保留重定向；旧集群详情按 D-04 兼容） |
| 算力管理 | 资源组管理 | **新增**（无旧路由；`/compute/groups`） |
| 算力管理 | 算力申请 | m1-supply `/supply/supply`（供应与试租并入算力申请） |
| 算力管理 | 运维任务 | **新增**（无旧路由；`/compute/operations`；旧 res-node/res-cluster 无操作页对接） |
| 模型管理 | 模型仓库 | model-list `/models/repository`、model-eval `/models/evaluation` |
| 模型管理 | 配方与评测 | m1-quality `/quality/quality`（新增机型兼容与校准证据） |
| 生产管理 | 产线管理 | m1-line `/production-line/lines`、model-deploy `/production-line/deploy`、model-endpoint `/production-line/endpoints`（新增集群选址及角色组分配） |
| 生产管理 | 生产计划 | m2-plan `/planning/plans`、m2-lowhit `/planning/cache-stress`（改名「缓存压力测试」） |
| 生产管理 | 产能台账 | m2-capacity `/capacity/ledger`、m2-reservation `/capacity/locks`、m1-capacity `/capacity/snapshot`、prod-capacity `/capacity/overview`（台账保留双维口诀） |
| Token 服务 | 服务接入 | **新增**（`/services/bindings`；原端点页保留产线技术视图） |
| Token 服务 | 在线生产 | prod-realtime `/dispatch/realtime`、m3-trace `/dispatch/trace` |
| Token 服务 | 批量任务 | m3-batch `/dispatch/batch-tasks`、prod-batch `/dispatch/batch-legacy` |
| Token 服务 | 智能调度 | prod-route `/dispatch/routing`、m3-policy `/dispatch/policies`、m3-replay `/dispatch/replay` |
| 财务管理 | 用量与费用 | m3-usage `/settlement/usage`、m3-charge `/settlement/fees`（改名「费用明细」）、m3-export `/settlement/export` |
| 财务管理 | 账户管理 | m3-account `/settlement/accounts` |
| 财务管理 | 账单结算 | m4-bill `/settlement/bills`、m3-reconcile `/settlement/reconciliation`、m4-reconcile `/settlement/cost-reconciliation` |
| 财务管理 | 成本核算 | m4-cost `/cost/cost`（成本下钻增加中心/集群/组/节点/租约） |
| 财务管理 | 利润分析 | m4-profit `/profit/profit` |
| 系统管理 | 组织与权限 | identity-factory `/system/factory`、identity-departments `/system/departments`、identity-members `/system/members`、identity-roles `/system/roles` |
| 系统管理 | 告警中心 | ops-alert `/system/alerts` |
| 系统管理 | 审计日志 | identity-audit `/system/audit`、ops-audit `/system/audit/ops` |
| 企业控制台（独立） | （7 条） | ent-market `/console/market`、ent-order `/console/orders`、ent-key `/console/keys`、ent-usage `/console/usage`、m3-ent-account `/console/account-usage`、ent-bill `/console/bills`、m4-ent-bill `/console/monthly-bills` |

合计 61 条：直达 2、商务 14、算力/模型 6、生产 9、调度 7、财务 9、系统 7、企业 7（数字吻合，含 ops-flow 迁演示帮助）。

### 1.2 基础 OS 边界

| D 编号 | 默认值 |
|---|---|
| D-07 | 底座交付**可启动、可管理的基础 OS**为界；其上运行环境（驱动/容器运行时/集群网络/监控）归工厂 |
| D-08 | 内核变更、重装、物理网络变更，按交付协议明确**执行方**；不在协议内不得擅动 |
| D-09 | 交付资料缺失只登记待补、不允许接管；不阻塞登记但阻断接管 |
| D-10 | 底座无权改工厂配方/合同；工厂无权自行确认底座停止计费（待底座回执） |

### 1.3 资源模型默认

| D 编号 | 默认值 |
|---|---|
| D-11 | 一厂一中心（中心 1:N 工厂）；工厂归属唯一，存量未绑定可查历史、禁止新投建 |
| D-12 | 每厂唯一总池；成员自已生效节点派生，不手工维护汇总数 |
| D-13 | 整机入集群、整卡分组 |
| D-14 | 一条产线版本限定单集群；跨集群迁移 = 新版本 + 切流 + 排空旧版 |
| D-15 | 控制面默认不承载推理（控制面节点保留隔离） |
| D-16 | 整机八卡副本不可跨机拼凑；跨机并行须明确配方+已验证互联 |
| D-17 | KV 传输单列核带宽；纯网络组件不虚构 GPU 占用 |

### 1.4 机型、隔离、网络、故障域、单机模拟、播种

| D 编号 | 默认值 |
|---|---|
| D-18 | 机型以 `Machine`（按卡）为资格指纹维度之一；未认证机型仅进试租组 |
| D-19 | 隔离粒度默认四值：`tenant`(租户)/`exclusive`(专属)/`shared`(共享)/`purpose`(用途)；专属资源空闲不借他租户 |
| D-20 | 网络/故障域随中心环境模板给出；模拟**单控制面不宣称高可用**；地址冲突阻断建群 |
| D-21 | 单机模拟用隔离数据目录 + 常驻「模拟环境」标识；生产隐藏演示入口、不自动播种 |
| D-22 | 开发演示用隔离数据目录与明确模拟标识；生产不自动播种（NO auto-seed），旧 state.json 只读 dry-run，禁止启动时升级/原地 apply |

### 1.5 首批模拟范围与边界

| D 编号 | 默认值 |
|---|---|
| D-23 | 首期模拟底座/SSH/Agent/Kubernetes/推理；走真实业务事务与计量链路 |
| D-24 | 不接管真实机器、不使用真实凭据/SSH/kubeconfig、不触碰原运行数据、不迁移生产 |
| D-25 | 模拟器仅用虚拟引用；进入实机阶段前另验底座协议/OS 责任/机房网络/主机身份/凭据轮换/硬件互联/集群恢复/隔离强度/真实模型性能/退租清理 |

---

## §2 领域对象/类型、动作、事件、错误码、幂等与版本契约

### 2.1 领域对象与状态轴

数据字典（docs/v2.1/02-domain.md §1）与建议契约名。英文名为建议契约名，已有 ID 原样保留、名称只供展示。**已在本骨架落为 Go 类型**的标注 `[skeleton]`，其余沿用 V2.0 `domain.*`。

| 对象 | 契约名 | 核心字段 | 归属/约束 | 落地 |
|---|---|---|---|---|
| 算力中心 | ComputeCenter | code、region、zone、timezone、failureDomains、providerRef、networkProfileRef、status | 编码唯一；1:N 工厂 | [skeleton] |
| 工厂 | Factory(+ext) | 复用 domain.Factory，扩展 centerId、ownerId、status、timezone | 一个有效归属 | 扩展字段见 v21.FactoryCenter |
| 算力池 | ComputePool | factoryId、poolId、snapshotAt | 每厂一个，成员派生 | [skeleton] |
| 交付批次 | Delivery(+ext) | 复用 demandId/externalId/machine/acceptedCards/billFrom/To，补 providerId、centerId | 一次需求可分批；数量先到只记待核对 | domain.Delivery + v21.DeliveryExt |
| 节点租用 | NodeLease | nodeId、deliveryId、factoryId、start/end、acceptanceRef、releaseReceipt、rateRef | 同节点有效归属不重叠，续租保留旧段 | [skeleton] |
| 算力节点 | ManagedNode | providerId、externalNodeId、serialRef、centerId、rack、cpu、memory、os、network、inventoryVersion | providerId+externalNodeId 联合唯一；重装递增代次 | [skeleton] |
| 加速设备 | Device | nodeId、deviceUuid、type、model、memory、fabric、health、inventoryVersion | 每卡稳定 ID；换卡新建、无 UUID 待核实 | [skeleton] |
| 接管关系 | AgentBinding | nodeId、generation、agentId、certRef、version、lastSeen、lastSeq、state | 单节点最多一个有效身份 | [skeleton] |
| 计算集群 | ComputeCluster | factoryId、centerId、clusterUid、name、k8sVersion、profileVersion、networkRef、observedGeneration | 外 UID 唯一，改名不重绑定 | [skeleton] |
| 成员 | ClusterMember | clusterId、nodeId、role、state、from/to、observedUid | 一节点同时最多一个集群 | [skeleton] |
| 集群资源组 | ClusterGroup | clusterId、name、purpose、isolation、tenantRef、selector、quota、policyVersion | 组不可跨集群；选择器只产候选 | [skeleton] |
| 资源组成员 | GroupDevice | clusterGroupId、deviceId、from/to、state | 同卡同窗一个物理组 | [skeleton] |
| 产线角色组 | ResourceGroup | 沿用 lineRevisionId、role、machine、cardsPerReplica、replicas | full/p/d/kv，保留原 resourceGroupId 语义 | domain.ResourceGroup |
| 部署分配 | Placement | resourceGroupId、clusterGroupId、instanceId、deviceIds、leaseIds、allocationId、generation、state | 一副本一组设备，逐卡排他 | [skeleton] |
| 产线版本/端点 | LineRevision/LineEndpoint | 沿用，补 clusterId、placementVersion、acceptanceRef | 版本定一个集群 | domain.* + v21.LinePlacementExt |
| 服务绑定 | ServiceBinding | serviceId、lineRevisionId、endpointId、policyVersion、weight、status、healthAt | 同端点可多商品，产能只算一次 | [skeleton] |
| 运维任务 | Operation(Task) | kind、targetRefs、desiredVersion、step、attempt、deadline、externalRef、status、errorCode | 父任务按节点记子任务 | [skeleton] v21.OperationTask |

**五个状态轴**（02-domain §2，一个节点同时回答五个问题）：租约`pending_accept→received→active→returning→returned(另有 expiring/disputed)`；接管`unmanaged→initializing→pending_reg→managed→revoked`；健康`unknown→healthy↔degraded→faulty→recheck`；成员`not_joined→joining→joined→draining→leaving(结果不明先 verify)`；调度`disabled↔schedulable→cordoned→isolated`。全部落在 `v21/status.go`。

**兼容与追溯**：旧 `domain.Allocation` 是 Placement 按交付批次×角色组的兼容汇总（05-architecture §1「已切换范围不得再独立扣卡」）；Request 受理保存合同/销售/渠道/策略/首次选址快照，每次尝试追加 endpointId/lineRevisionId/clusterId/clusterGroupIds/placementVersion/角色组/实例/机型/租约/执行时间；设备列表由不可变分配版本引用，禁止按今天成员关系反查历史；迁移/转岗/改名/换卡不改写原记录（02-domain §4）。

### 2.2 动作（管理 API 草案）

05-architecture §4。列表支持 scope/游标/分页/状态与时间过滤，先鉴权再计数；单项 GET 返回 revision；既有 V2.0 端点沿用原契约，新动作采用 POST；写请求携带 `Idempotency-Key`+原因+目标版本，单对象用 `If-Match`、多对象带版本集合。

| GET | 新建/动作 | 关键输入及结果 |
|---|---|---|
| /compute-centers、(/:id) | POST /compute-centers；详情下 validate、factories、bind-factory、archive | 中心资料、连接引用或存量厂 ID，返回归属和池 |
| /compute-pools/:id、/nodes、/nodes/:id/devices | POST /deliveries/:id/accept-nodes | inventoryVersion、nodeRefs、验收差异，返回租用关系和差额 |
| /nodes/:id、/node-leases | POST /node-operations | nodeIds、kind、profileVersion、credentialRef、expectedRevisions，返回父任务 |
| /compute-clusters、(/:id/members) | POST /compute-clusters；详情下 join、drain、leave、upgrade、retire | 节点角色、模板、目标版本，返回任务与成员占用 |
| /cluster-groups、(/:id/devices) | POST /cluster-groups；详情下 assign、unassign、freeze、archive | clusterId、deviceIds、isolation、from/to |
| /placements、(/:id) | POST /placement-previews；实际占用走产线部署命令 | 预览只读，输出分配建议、冲突、来源版本与有效期 |
| /service-bindings、(/:id) | POST /service-bindings；详情下 probe、publish、drain、rollback | serviceId、endpointId、weight、policyVersion、影响摘要 |
| /operations、(/:id) | 复用详情，新增 retry、cancel、reconcile | operationId、步骤、回执、失败原因和下一动作 |
| /build-drafts/:id | POST /build-drafts，PATCH /build-drafts/:id | 引用已创建对象和当前步骤，禁止存凭据 |

### 2.3 事件名与载荷

事件信封（沿用 platform.Event / M0 契约）：`eventId、type、schemaVersion=2、factoryId、tenantId、aggregateId、revision、occurredAt、traceId、payload`。**新增 V2.1 事件**（05-architecture §5，已在 `v21/events.go` 冻结）：

| 事件 | 聚合 | 最小载荷（复合字段名，无裸“input/output/key/token”） |
|---|---|---|
| NodeAccepted | ManagedNode | `{nodeId, deliveryId, inventoryVersion, acceptedCards}` |
| NodeIsolated | ManagedNode | `{nodeId, reason, generation}` |
| AgentRegistered | AgentBinding | `{nodeId, generation, agentId, certRef}` |
| AgentRevoked | AgentBinding | `{nodeId, generation, reason}` |
| ClusterReady | ComputeCluster | `{clusterId, clusterUid, observedGeneration}` |
| GroupDeviceAssigned | ClusterGroup | `{clusterGroupId, deviceIds, from, to}` |
| PlacementConfirmed | Placement | `{placementId, instanceId, deviceIds, allocationId}` |
| PlacementDrained | Placement | `{placementId, releaseReceipt}` |
| EndpointWithdrawn | LineEndpoint | `{endpointId, reason}` |
| SupplyChanged | CapacityLedger(供给版本) | `{lineId, windowStart, windowEnd, supplyVersion, committedInputTps, committedOutputTps, eligible, disabled}` |

**沿用 V2.0 事件**（M0–M4，全部保留，见 `v21/events.go` 常量表）：M1 DeliveryAccepted/TrialCostRecorded/RecipeCreated/BaselinePublished/BaselineRetired/LineDeployed/LineScaled/LineCommissioned/LinePreheatFailed/LineDrained/ResourceReleased；M2 RequirementNormalized/QuoteSaved/ContractSigned/ContractActivated/ContractChanged/ReservationLocked/ReservationMoved/ReservationReleased/ProjectActivated/CapacityLocked/LowHitStressRecorded；M3 PolicyPublished/…/BatchCancelled；M4 BillClosed/…/InternalRevenueEliminated；M0 DepartmentCreated/…/MigrationApplied。

**契约裁定**：V2.0 架构文书 05-architecture.md:103 写 `CapacityReserved`，M2 契约(M2-CONTRACTS.md:231)冻结 `CapacityLocked`——**本阶段裁定 `CapacityLocked` 为准**，不在任何代码/事件表引入 `CapacityReserved`。`DiscountRejected` 不是事件（403 body，M3-CONTRACTS.md:214）。`GET /api/v2/operations/{id}` 当前「恒返回 completed」（DEPLOYMENT-CONTRACT.md:184，无独立任务服务），V2.1 需 Task 落地后如实汇报（见 §6 V21 相关项）。

**供给版本与资格快照入事件**（评审约束 2）：`ReservationLocked`、`CapacityLocked`、`ContractActivated`、`ContractChanged`、`SupplyChanged` 的载荷必须携带 `supplyVersion` 与 `eligible`（资格/维护/故障快照）；等价地，写提交内的 `{供给版本, 资格}` 需落事件或回执，供追踪「预览后故障」竞态与幂等重放复核。

### 2.4 错误码与冲突语义

沿用 M0 错误码规则（`{code,message,traceId,retryable,details}`，仅 429/503 retryable=true），并新增 V2.1 码（已在 `v21/errors.go` 冻结）：

| HTTP | code | 语义 |
|---|---|---|
| 401 | UNAUTHENTICATED / FORBIDDEN(403) | 鉴权/越权 |
| 403 | **SCOPE_DENIED** | 无目标域或动作权限，清除受限信息不暴露他厂 |
| 404 | NOT_FOUND | 未找到 |
| 409 | REVISION_CONFLICT / IDEMPOTENCY_CONFLICT / DUPLICATE / **DEVICE_IN_USE** / **NODE_ALREADY_JOINED** | 排他占用/版本/幂等冲突，返回可见冲突时窗与最新版本 |
| 409 | CAPACITY_CONFLICT | 预览过期或影响已售保障，`details.{start,end,required,available,shortfall}` |
| 409 | **SUPPLY_VERSION_STALE** | 预览后供给版本/资格已变（评审约束 2），禁止加锁/激活/Move，返回最新供给版本 |
| 409 | **SELLABLE_ZERO** | 显式零售量为 0（评审约束 1），禁止回退历史基线 |
| 422 | INVALID_ARGUMENT / **INVENTORY_MISMATCH** / **PROFILE_INCOMPATIBLE** / **NOT_ELIGIBLE** | 清单/环境/资格/维护/故障不符，定位字段及修复入口 |
| 429 / 406 / 402 | RATE_LIMITED / (entitlement expired) / (quota) | 限流/权益/额度 |
| 503 | UNAVAILABLE / **STORE_UNAVAILABLE** / **ADAPTER_UNAVAILABLE** | 无法可靠受理；先按原键查结果，禁止换键重复执行 |

### 2.5 幂等与版本契约

- `Idempotency-Key` 所有写必须；digest = SHA-256(结构化请求，含 If-Match/query/解码 body)，未知字段拒绝；键隔离域 = 工厂/租户/主体/方法/实际路径（M0-CONTRACTS.md:70）。
- 同键同 digest → 重放原 status+body；同键异参 → 409 IDEMPOTENCY_CONFLICT；重放重验**当前**权限与字段（M0:137）。
- `If-Match: "rev"`（引号包裹 revision）改单对象；多对象带 expectedRevisions；旧版本/异文 → 409 REVISION_CONFLICT。
- 异步 = `202 {taskId,status:"queued"}` + `GET /api/v2/operations/{id}`；受理成功 ≠ 执行完成。M1/M2 已裁决同步写命令为当前路径、异步 202 为演进路径（M1-CONTRACTS.md:120,246）。
- 外部步骤键 = 任务号+目标+步骤+期望代次，重试沿用原键；崩溃后先查外部回执，确认已执行补记、未执行才重发，无证据不释放。
- **供给版本/资格同提交重验**（评审约束 2）：Reserve、合同激活、Move 必须在**同一写提交内**重新核对当前供给版本与资格（覆盖「预览后故障」竞态）；版本过期/资格失效按 `SUPPLY_VERSION_STALE`/`NOT_ELIGIBLE` 失败，不得落部分预占、不得释放或改写既有已确认旧锁定，只释放本次增量；幂等重放重验**当前**权限与供给版本。

### 2.6 聚合有序与去重

事件按聚合有序（revision 每聚合单调）；消费者按 eventId 去重；缺版本暂停并补齐。物理故障先原子禁用相关资格或提升供给版本使旧台账无法再签约，再异步刷新汇总。恢复重放不直接触发远程副作用；排队任务执行前复核发起权限。

### 2.7 Simulation fixtures 与故障注入场景

| 适配器 | 职责 | 首期模拟场景 |
|---|---|---|
| BootstrapAdapter | 连接检查、主机身份核对、安装及注册引导 | 主机不符、凭据过期、安装中断 |
| AgentTransport | 注册、续证、心跳、拉取受控任务、回传结果 | 重复注册、失联、乱序、重连、过时代次 |
| ClusterAdapter | 建群、加入、封锁、排空、退出、升级、检查实际成员与设备 | 部分入群、网络冲突、GPU 不可见、退出超时 |
| OperationsAdapter | 预留外部运维平台执行同一模板和回执查询 | 首期关闭，未配置返回能力不可用 |

模拟器仅虚拟引用，不接触用户机器/真实 SSH/kubeconfig。

---

## §3 产能台账预览差异专项

### 3.1 现状实现逐项证据

| 主题 | 文件:行 | 现状 |
|---|---|---|
| 核定快照 C 的初值 | `capacity/snapshot.go:57-146` | M1 纯函数 ComputeSnapshot：mixed 用联合峰、split 用 min(P,D,KV)，`SellableInputTps/OutputTps` 为无锁基量 |
| 台账字段 | `domain/m2.go:373-391` | CapacityLedger：certified/redundant/committed/reserved/surplus × 输入/输出 + version；注释「Surplus = committed − reserved, kept as a shortfall when negative」 |
| 每线 C 派生 | `planning/capacity.go:77-120` | buildLineCaps：取重叠快照 `Sellable*` 最大（回退 `Input*`），零则回退 baselineCapacity(126-148) |
| 锁定可视为维护阻断 | `planning/capacity.go:191-205,354-383` | maintenanceBlock 只**阻断锁定**，不从 committed 扣减 |
| 剩余可售/缺口 | `planning/capacity.go:270-273,280-283`(Reserve)、`581-584`(Release)、`707-710,718-721`(Move)、`761-764`(releaseReservation) | `Surplus = Committed − Reserved`，**无 max(0)**，S 与负 gap 共用一字段 |
| 跨行求和 | `planning/capacity.go:385-389`(avail 汇总)、`planning/planning.go:45-53`(simulate 汇总)、`150-199`(supply-demand) | 直接 `totalIn += availIn` 跨产线相加，不去重 |
| 幂等与原子 | `planning/capacity.go:226-296`、`:325-332` | reserveCore 两阶段、findReservation 幂等返回原样 |
| 移动净额 | `planning/capacity.go:593-741` | moveCore 用负 delta 抵消源占用，冲突保留旧分配 |
| 合同激活同提交 | `commerce/contracts.go:494-509,511-570` | activate 在同一 CommitM2 内先 reserve 再改合同态并同提交事件 |
| 供给版本/资格禁用 | 全仓无 | 无 SupplyVersion/资格禁用；仅 lead 版本 = CapacityLedger.Version（写计数） |
| 去重键 | `planning/capacity.go:454-455` | ledgerID=stableID("led", lineID, ws, we)，仅 (line, window)，无 product/service/policy/endpoint 维 |
| 旧 /v1 产能摘要 | `domain/models.go:350-374,401`、`compute/adapter.go:184-189` | 旧 CapacityRecord.AvailTPS=Total−Used−Reserved 由 Util 驱动；TokenProduct.SellableCap 静态；与台账口径无关 |
| 路由冲突 | `capacity/service.go:48-50` 与 `planning/http.go:255-260` | `GET /api/v2/capacity/lines/{id}`(M1) 与拟议 `GET /api/v2/capacity/{id}/slices`(M2) 通配重叠，后者未注册 |

### 3.2 差异清单（逐项：差异 / 口径结论 / 是否阻塞 / 归属 Track）

| 编号 | 差异 | 证据 | 统一口径要求（R23/R24） | 阻塞切换? | 归属 Track |
|---|---|---|---|---|---|
| DIFF-1 | S 与 gap 未分离、未钳制：Surplus 可负，无独立 gap 字段 | `capacity.go:270-283`、`domain/m2.go:373-391` | S=max(C−L,0)、gap=max(L−C,0) 逐维分行 | **否**（可由 max(0,±Surplus) 派生，需台账读面加派生列） | E + planning 读面 |
| DIFF-2 | C 未扣维护/不可用/安全余量：committed=核定，维护只阻断锁定 | `capacity.go:191-205,354-383`、`buildLineCaps` | C 扣除维护、不可用与安全余量后再切窗 | **是**（真实维护/故障会高估可售；R24 样例 margins=0 侥幸通过） | E（经营与核算）+ planning |
| DIFF-3 | 无供给版本/资格禁用；物理故障不能使旧台账失售 | 全仓无；`05-architecture.md §5` | 故障先原子禁用资格或提升供给版本 | **是**（故障隔离后才能保证旧台账不可签约） | D（产线与服务）+ E |
| DIFF-4 | 跨产线/多商品/多端点去重缺失：ledger 仅 (line,window)，摘要跨行相加 | `capacity.go:385-389,454-455`、`planning.go:45-53` | 同一供给挂多商品/策略/域名/端点只计一份台账 | **是**（同供给多商品会重复计可售） | D（服务绑定）+ E |
| DIFF-5 | 异构口径未分行：mixed/split 行直接相加 | `planning.go:45-53`、`capacity.go:118` | 异构口径分行，同负载同口径才可汇总 | **否**（验收种子同质可过；报表须分行） | E + planning 读面 |
| DIFF-6 | 移动净额 / 合同激活同提交 | `capacity.go:593-741`、`commerce/contracts.go:494-570` | 已满足 R23「移动先净额验证」「合同激活与锁定同提交」 | 否（已落地，保留验收用例） | —（已满足） |
| DIFF-7 | `/api/v2/capacity/*` 路由通配冲突 | `capacity/service.go:48-50`、`planning/http.go:255-260` | B/C 新注册 `/compute/*`、台账读面前须消歧（改 `{id}/slices`→`/ledgers/{id}/slices` 或收口唯一路由表） | **否**（当前可编译可运行，但 B/C 扩路由前必须裁定） | B/F（集成收口） |

**结论**：差异 7 项；阻塞切换 3 项（DIFF-2/3/4，须 D/E Track 落地后台账口径才能对外切换）；DIFF-1/5/7 不阻塞（派生/分行/路由收口即可）。§3.3 新增三条**冻结约束 C1/C2/C3** 收口写路径口径，§3.4 新增金标用例（已落为 `backend/internal/v21/capacity_contract_test.go` 金标测试并跑通），§3.5 提前冻结 DIFF-7 路由与兼容规则。

### 3.3 统一口径与唯一真源

- **唯一真源**：产能台账预览以 `CapacityPoint`（`v21/types.go`，四元组 C/L/S/gap × 输入/输出）为唯一输出形状，由 planning 读面从 CapacityLedger **派生**（不新增存储，避免双写）：`C=committed`（未来由 E 在切窗时扣维护/不可用/安全余量）、`L=reserved`、`S=max(C−L,0)`、`gap=max(L−C,0)`。
- **切窗**：按租约/维护/合同/策略边界切窗（左闭右开）；输入 Token/s 与输出 Token/s 逐维分列。
- **异构分行**：mixed（联合点）与 split（min(P,D,KV)）不跨口径求和；同负载同口径才汇总（摘要注明口径）。
- **去重**：同一供给挂多商品/策略/域名/端点只计一次台账（由 D Track 的 ServiceBinding→endpoint→placement 传递闭包保证，ledger 仍按 (line,window) 记账但预览按去重后的供给范围汇总）。
- **合同激活与锁定同提交**：保持 commerce.activate 单提交内 reserve + 改合同态 + 同提交事件（DIFF-6 已满足）。
- **旧 /v1 产能摘要不并入台账**：`/v1/production/capacity` 的 Util 驱动 AvailTPS 与台账 C/L/S 口径不同，禁止混用；页面明示「不可计算」或切换为台账读面（06-delivery §6）。

以下三条为**冻结约束**（评审意见 1/2/3），写路径必须遵守，B–F 不得偏离；已落为可复用金标测试（`backend/internal/v21/capacity_contract_test.go`）。

**C1 · 累计联合点/可行集合校验，禁止写路径沿用 buildLineCaps。**
- 写路径按**提交后累计锁定**做双维联合校验：Reserve/合同激活 = 当前已确认 `Locked` + 本次增量；Move = 移动净额后的新占用；取消/释放 = 递减后的占用。必须合成**累计向量** `(Locked + req)`（Move 为净额后累计），再校验该累计向量 `<=` **同一联合可行点**或属于**同一可行集合**（feasible set，绑定 supply version），并 `<=` 同一窗口的权威可承诺 `C`。
- **禁止按维度独立余额放行**：`req.Input <= C_in − Locked_in`、`req.Output <= C_out − Locked_out` 逐维通过并不成立——它可把输入取 A 点、输出取 B 点，合成一个任何单一联合可行点都覆盖不了的累计向量；必须整体校验累计向量同源，禁止按维度拆分校验拼峰。
- 每个切窗严禁「输入取最大、输出取最大」跨快照拼峰；`buildLineCaps` 的零值回退 `baselineCapacity`/`Input*` 与「分别取最大值」**只允许读侧展示兜底**，**写路径**（locking/activation/move）禁止沿用。
- **显式零售量 0 或资格失效**，即使历史基线非零，也必须拒绝，不得回退。
- 统一输出 C/L/S/gap 必须由**同一 feasible set** 产生，输入/输出逐维同源。

**C2 · 提交内重新核对供给版本与资格。**
- Reserve、合同激活、Move 在同一写提交内重新核对当前供给版本与资格（含维护/故障/资格禁用），覆盖「预览后故障」竞态。
- 版本过期 → `SUPPLY_VERSION_STALE`；资格失效 → `NOT_ELIGIBLE`；均必须失败且**不落部分预占、不释放或改写既有已确认旧锁定**，仅释放本次增量。
- 事件/回执携带供给版本与资格快照；幂等重放重验当前权限/版本。

**C3 · 稳定供给标识去重与独立分配并行条件。**
- 同一物理分配在旧版摘流、新版灰度、多端点/多商品/多策略/多域名场景，必须以**稳定供给标识**（`supplyId` / physical allocation identity）防重复售卖，不能因端点/商品/版本不同重复计入可售。
- **独立分配同窗并行**：物理设备/资源组相互独立**且**共享瓶颈预算独立（或已显式共同核算共享瓶颈）时，允许**同窗并行锁定**（如 R24：A 混合线与 B 混合线同窗并行，A 锁 5 单元、B 锁 2 单元），无需时窗排他。
- **排他或统一扣减**：仅当复用**同一物理分配/资源组**，或共享**同一瓶颈预算且未显式共同核算**时，才要求时窗排他，或按共同瓶颈预算统一扣减。
- **同物理分配不可并行售卖**：任何重叠时窗 + 同一 supplyId 不得同时计入两份可售（防跨版本/多端点多商品重复售卖）。

### 3.4 逐窗双维验收用例（QA 验收标准）

| 用例 | 输入（R24 夹具：A 混合 P8/D8+8 空、B 混合 16 部署 8、1 台未入群、48 在租工作卡） | 期望（C/L/S/gap，Token/s 输入/输出） | 覆盖 |
|---|---|---|---|
| V21-13 正常 | 全部健康、无维护/余量；A 锁 5 单元、B 锁 2 单元；重复挂商品/端点 | C=50,000/10,000；L=35,000/7,000；S=15,000/3,000；gap=0/0；供给 10 单元且不重复 | R24 正常 + 去重 |
| V21-14 A·D 失效迁移 | A 的 D 组失效，允许 2 单元保障移入 B 且迁移完成 | C=20,000/4,000；L=35,000/7,000；S=0/0；gap=15,000/3,000；不可迁移合同另列 | R24 失效 + DIFF-6 净额 |
| 移动净额 | 同一 (line,window) 内 Move 2 单元 | Move 前锁定合计 = Move 后锁定合计；不重复加回源/目标占用；冲突保留旧分配 | QA-PLAN §6.3.6 D1 |
| 重复挂商品端点 | 同一 supply 挂 2 商品 + 2 端点 | 台账只计一份；可售量不翻倍 | R23 去重 + DIFF-4 |
| 维护扣减 | 某 line 进入维护窗口 | C 扣维护（或该窗 blocked），S 不虚高 | DIFF-2 |
| 供给版本/资格禁用 | 物理故障禁资格/升供给版本 | 旧台账不可再签约；SupplyChanged 事件；摘要刷新 | DIFF-3 |

**金标用例（评审意见 4 与复审阻塞 1/2，已落为 `backend/internal/v21/capacity_contract_test.go` 并跑通）**：

| 金标 | 输入 | 期望（错误码/结果） |
|---|---|---|
| G-1 禁跨快照拼峰 | 同窗两可行点 (50,000, 6,000) 与 (30,000, 10,000)，请求/累计 (50,000, 10,000)（无既有锁定） | 拒绝，`CAPACITY_CONFLICT`（无单一联合可行点）；单点 (50,000,6,000) 或 (30,000,10,000) 各自可行 |
| G-2 显式零售卖 0 不回退 | eligible=true、feasible 非空、committed=0/0（历史 baseline 非零不参与） | 拒绝锁定/新增合同，`SELLABLE_ZERO`；S=0/0 |
| G-3a 预览后版本过期 | 预览绑定 v0，提交时供给版本已 v1 | 拒绝，`SUPPLY_VERSION_STALE`；故障前旧锁定 35,000/7,000 保留不变 |
| G-3b 预览后资格失效 | 提交时 eligible=false（维护/故障/禁用） | 拒绝，`NOT_ELIGIBLE`；旧锁定保留不变 |
| G-4 S/gap 钳制 | committed=20,000/4,000、locked=35,000/7,000 | S=0/0、gap=15,000/3,000（不再用负 Surplus 承载缺口） |
| G-5 累计联合点反例 | C=50,000/10,000、可行点 (50,000,6,000)/(30,000,10,000)、已锁定 (30,000,6,000)、新增 (20,000,4,000) → 累计 (50,000,10,000) | 拒绝，`CAPACITY_CONFLICT`（累计非任何单一联合可行点，禁逐维余额 50k/10k 足够即拼峰放行）；累计 (30,000,10,000) 落在单点放行 |
| G-6 同窗 A/B 并行 + 同物理分配 overlap | R24：A 锁 5 单元(25,000/5,000)、B 锁 2 单元(10,000/2,000)，同窗、supplyId 不同 | A/B 各自 `CanLock` 成功；累计锁定 35,000/7,000、可售 15,000/3,000、供给总单元(10)不重复；同一 supplyId 重叠时窗 → `CAPACITY_CONFLICT` |

上述金标由 v21 包 `TestGolden*` 函数固化（7 条：G-1..G-6，含累计联合点反例与 C3 同窗并行/同物理分配 overlap），作为 B–F/E 写路径的机器可复验基线；E Track 落地时须在真实写路径（Reserve/activate/Move）复跑同等断言。

### 3.5 路由与兼容冻结（DIFF-7）

**冻结路径方案**：台账读面不再沿用含 `{id}` 通配的 `/api/v2/capacity/{id}/slices`（与 M1 `GET /api/v2/capacity/lines/{id}` 冲突）。台账读面统一为：

| 用途 | 冻结路径 |
|---|---|
| 台账列表 | `GET /api/v2/capacity/ledgers`（filter: lineId/windowStart/windowEnd） |
| 台账详情 | `GET /api/v2/capacity/ledgers/{ledgerId}` |
| 台账分片 | `GET /api/v2/capacity/ledgers/{ledgerId}/slices` |
| 维护窗口 | `GET /api/v2/capacity/maintenance`（原样） |
| M1 线快照 | `GET /api/v2/capacity/lines/{id}`（M1 capacity 包保留，不改） |

**规则**：禁止注册与旧 `/api/v2/capacity/lines/{id}` 重叠的未注册通配；新 `/compute/*`、`/cluster-groups/*`、`/placements/*`、`/service-bindings/*`、`/node-operations/*`、`/build-drafts/*` 与 `/capacity/*` 分属不同命名空间，不得互相抢占。

**V2.0 兼容保留表**：`/api/v2`（M0 身份、M1 供给/质量/产线、M2 商务/计划/台账、M3 路由/计量/定价/账户、M4 账单/成本）与 `/api/v1`、`/v1`（含 `/v1/batches` 受理侧）、`/api/v1/stream` SSE 全部保留原契约；前端 61 条 `/{旧路由ID}` 深链重定向保留 `?query`/`#hash`（§1.1）；旧 `/v1/production/capacity`、旧 `/api/v1/compute/*` 拒绝绕行的旧写请求（06-delivery §1），但读面兼容保留。

**注册优先级**：具体路径 > `{id}` 段通配；`RoutesWith(register)` 注入顺序由 server.go 统一，具体方法模式优先于宽泛模式；F 集成收口时复核装配顺序不改 V2.0 行为。

**冲突回归测试（F 验收项）**：断言 `GET /api/v2/capacity/lines/{id}` 仍解析到 M1 capacity 服务、`GET /api/v2/capacity/ledgers/{id}/slices` 解析到台账读面、两者无 404/通配歧义；新增 `/compute/*` 不遮挡 `/capacity/*`；`/v1`、`/api/v1` 兼容冒烟沿用 `qa/scripts/baseline-smoke.sh`。

---

## §4 共享文件所有权清单与边界目录

原则：单写存储、模块只经应用接口/同事务端口协作；B–F 并行不冲突。**任何 Track 需改契约/共享面先回报总控。**

| 文件/目录 | B 中心与节点 | C 接管与集群 | D 产线与服务 | E 经营与核算 | F 联验/集成 | 说明 |
|---|---|---|---|---|---|---|
| `backend/internal/v21/*.go` | 读 | 读 | 读 | 读 | 可改 | 契约骨架（本阶段产出），B–F 只读；改动回报总控 |
| `backend/internal/domain/*.go` | 禁改 | 禁改 | 禁改 | 禁改 | 禁改 | V2.0 冻结面；V2.1 新类型放 v21，不动现有 MarshalJSON |
| `backend/internal/platform/m*.go` | 读 | 读 | 读 | 读 | 禁改 | 仓储/事务/事件接口冻结面 |
| `backend/internal/api/server.go` | 禁改 | 禁改 | 禁改 | 禁改 | 可改 | 路由装配与 /v1 兼容；B–F 通过 `RoutesWith(register)` 注入 |
| `backend/internal/store/*.go`、`seed.go` | 禁改 | 禁改 | 禁改 | 禁改 | 可改(集成) | 单写存储核心与种子；不自动播种原则 |
| `backend/internal/identity/**` | **可改(centers/归属)** | 禁改 | 禁改 | 禁改 | 可改 | B 扩展 factory center 归属 |
| `backend/internal/supply/**`、`inventory`(若新) | **可改** | 读 | 读 | 读 | 可改 | B 拥有需求/交付/清单 |
| `backend/internal/compute/**`(旧 adapter) | 读 | **可改(不复用旧 AllocateDeployment)** | 读 | 读 | 禁改 | 旧写入口；切换后拒绝绕行 |
| `backend/internal/fleet/**`(若新) | 禁改 | **可改** | 读 | 读 | 可改 | C 拥有接管/任务/回执 |
| `backend/internal/clusters/**`(若新) | 读 | **可改** | 读(Placement 依赖) | 读 | 可改 | C 拥有集群/组/卡成员 |
| `backend/internal/production/**`、`quality/**` | 读 | 读 | **可改** | 读 | 可改 | D 拥有配方/基线/产线/验收 |
| `backend/internal/routing/**`、`gateway/**` | 禁改 | 禁改 | **可改** | 读 | 可改 | D 拥有服务绑定/路由 |
| `backend/internal/planning/**`、`capacity/**` | 读 | 读 | 读 | **可改** | 可改 | E 拥有产能锁定/台账读面(§3 修正) |
| `backend/internal/commerce/**` | 禁改 | 禁改 | 禁改 | **可改** | 可改 | E 拥有合同权益 |
| `backend/internal/metering/**`、`billing/**`、`costing/**`、`accounts/**`、`pricing/**`、`analytics/**` | 禁改 | 禁改 | 禁改 | **可改** | 可改 | E 沿用原写入权 |
| `backend/internal/migration/**` | 禁改 | 禁改 | 禁改 | 禁改 | **可改** | F 迁移演练/映射清单 |
| `backend/acceptance/{b,c,d,e,f}/**` | **可改** | **可改** | **可改** | **可改** | **可改** | 各 Track 契约测试与夹具（隔离数据、不碰 data/） |
| `web/src/nav.ts`、`App.tsx` | 可改(八项接入) | 读 | 读 | 读 | **可改** | 共享导航/权限；八项接入由 B+集成统一 |
| `web/src/{m1,m2,m3,m4}/**`、`pages/**` | 按归属页可改 | 读 | 读 | 读 | 可改 | 前端页面，与本 Track 对应模块同属 |
| `docs/v2.1/**`(七册) | **禁改** | 禁改 | 禁改 | 禁改 | 禁改 | 原文冻结 |
| `data/` | **禁碰** | 禁碰 | 禁碰 | 禁碰 | 禁碰 | 运行数据；演练用隔离目录 |

**路由注册边界**：新增 `/compute-centers`、`/compute-pools`、`/compute-clusters`、`/cluster-groups`、`/placements`、`/service-bindings`、`/node-operations`、`/build-drafts`（§2.2）由对应 Track 提供 `RegisterRoutes`；台账读面按 §3.5 冻结路径（`/api/v2/capacity/ledgers/...`）；装配顺序与 `/v1`、`/api/v1` 兼容由 F 收口（§3.5 回归测试）。

---

## §5 最小可编译共享骨架

已新增 `backend/internal/v21/`（不实现 B–F 业务逻辑、不改 V2.0 行为）：

| 文件 | 内容 |
|---|---|
| `doc.go` | 包说明：契约基线、敏感字段守卫、所有权 |
| `errors.go` | 18 个错误码（8 沿用 + 10 个 V2.1 新码，含 SUPPLY_VERSION_STALE/NOT_ELIGIBLE/SELLABLE_ZERO） |
| `events.go` | 事件名注册表（10 个 V2.1 新事件 + M0–M4 全部沿用事件）+ EventSchemaVersion=2 |
| `status.go` | 五状态轴、R21 物理库存五类、隔离/用途/拓扑/角色、集群/组/分配/绑定/任务状态、适配器与环境标识、心跳默认(15s/3 次) |
| `types.go` | 领域对象骨架（ComputeCenter…OperationTask，JSON tag 仅复合字段名）+ CapacityPoint（R23 四元组）、Metadata/ChangeInfo、FactoryCenter/DeliveryExt/LinePlacementExt |
| `capacity_contract.go` | 供给窗口冻结语义（纯函数、无状态）：FeasiblePoint/SupplyWindow(含 SupplyID)/LockRequest/LockDecision + `FeasibleFor`/`CanLock`(累计联合点校验)/`Point`/`SamePhysicalAllocation`/`Overlaps`/`ParallelDecision`（评审约束 C1/C2/C3 与 DIFF-1 钳制） |
| `types_test.go` | 契约测试：常量无空/无重复、JSON tag 无裸敏感词、类型可往返 |
| `capacity_contract_test.go` | 金标测试（§3.4 G-1..G-6）：禁跨快照拼峰、显式零售卖 0 不回退、预览后版本过期/资格失效、S/gap 钳制、累计联合点反例、C3 同窗 A/B 并行与同物理分配 overlap |

**验证**（本 worktree 已跑）：`go build ./...`、`go vet ./...`、`go test ./internal/...` 全绿（含 7 条 `TestGolden*` 金标），不影响既有包。

---

## §6 V21-01..V21-28 → 06-delivery 阶段 B–F 映射表

证据级别口径（本阶段定义，供 QA 复用）：**D0**=契约/设计文字存在；**D1**=代码骨架落地且编译通过；**D2**=单元/定向包测试断言；**D3**=验收套件自动化（隔离数据，go test / HTTP / 领域事件断言）；**D4**=浏览器/端到端/联验（隔离数据 + 真实 Chrome；实机验证另标「实机」）。夹具统一按 R24 的 48 张工作卡 + 无权限工厂 + 专属租户 + 待验收替代机型 + 跨中心历史池。

| 编号 | 操作或故障 | 归属 Track/阶段 | 所需夹具 | 证据级别 |
|---|---|---|---|---|
| V21-01 | 新建中心/工厂、幂等、中途落盘失败 | B | 空库 + 落盘失败钩子 | D3 |
| V21-02 | 跨中心绑定/跨厂查询/撤权重放 | B+E | 双中心+权限 | D3 |
| V21-03 | 分批交付、重复序列号/重复卡/差异机 | B | 交付批次夹具 | D3 |
| V21-04 | 计划外替代机型到货/试租/认证后重算 | B+E | 替代机型 offer | D3 |
| V21-05 | SSH 身份不符/安装中断/重复注册 | C | BootstrapAdapter 故障注入 | D3 |
| V21-06 | Agent 失联/证书轮换/旧代次乱序 | C | AgentTransport 故障注入 | D3 |
| V21-07 | 两集群抢同一节点 | C | 双集群并发 | D3 |
| V21-08 | 控制面已建成员部分失败/重启 | C | ClusterAdapter 部分入群 | D3 |
| V21-09 | 地址冲突/设备插件缺卡/探测失败 | C | 地址/插件故障 | D3 |
| V21-10 | 双组分同卡/相邻时段再分配 | C | 组并发 | D3 |
| V21-11 | 两机凑八卡/跨租户借专属卡 | D | R24 卡位 | D2/D3 |
| V21-12 | 混合线扩容预热失败/分离线 D 扩容 | D | 预热失败注入 | D3 |
| V21-13 | R24 正常 + 重复挂商品端点 | D+E | R24 + 多商品端点 | D3 |
| V21-14 | A·D 故障后迁移两单元 | D+E | R24 失效 | D3 |
| V21-15 | 命中率 70→40 | E | LowHitStress 夹具 | D3 |
| V21-16 | 指定模型失效/智能候选切换 | D | 路由夹具 | D2/D3 |
| V21-17 | 流式中断/批量行重试/跨集群重复 | D | 流式/批量/重放 | D3 |
| V21-18 | 合同终止后发起请求 | E+D | 活跃+终止合同 | D3 |
| V21-19 | 集群升级/退群/退租影响锁定 | C+D+E | 影响预览夹具 | D3 |
| V21-20 | 退租回执超时/重复 | B/E | 回执超时/重放 | D3 |
| V21-21 | 换卡/改名/转岗/跨集群重试后查询 | E | 追溯夹具 | D3 |
| V21-22 | 80 元整机/重复导入/零产量/跨期调整 | E | R26 夹具 | D3 |
| V21-23 | 旧池跨中心/缺清单/重复演练 | F | 旧 state.json + 映射清单 | D3 |
| V21-24 | 崩溃/回执丢失/检查点损坏 | C+E+F | WAL 故障钩子 | D3 |
| V21-25 | 浏览器空中心→首笔调用+换角色撤权 | F | 隔离数据 + Chrome | D4 |
| V21-26 | 桌面/360/768/旧深链/单项角色/企业账号 | F+A | 61 旧路由 + 多角色 | D4 |
| V21-27 | 心跳高峰/任务积压/在线调用叠加 | F | 负载夹具 | D3 |
| V21-28 | 重放 V2.0 T01–T20、三渠道/调用/月结 | F | M5 套件 | D3/D4 |

---

## 未覆盖项与风险

1. **DIFF-2/3/4 阻塞口径切换**（维护扣减、供给版本/资格禁用、多商品去重）须 D/E Track 落地后方可对外宣称台账口径达标；本阶段冻结统一口径、C1/C2/C3 约束与金标，不实现写路径。
2. `GET /api/v2/operations/{id}` 当前恒 completed（无独立任务服务），V2.1 Task 落地前 V21-05/06/08/19/20 的异步语义为模拟/同步写路径。
3. 导航八项中「算力中心/算力池/资源组管理/算力申请/运维任务/服务接入」六视图为新增（无旧路由），页面走查与 61 条旧路由兼容回归由 F 执行；`/api/v2/capacity/ledgers/...` 台账读面路由为契约冻结、待 E/F 落地。
4. simulation fixtures（§2.7）只定义故障注入点，具体 mock 由 C/D Track 实现；实机验收另立证据级别「实机」，不在本阶段。
5. **C1/C2/C3 为契约冻结、非实现**：`v21/capacity_contract.go` 仅提供纯校验语义与金标（rev3 已按复审阻塞 1/2 修正 C1 累计联合点验证与 C3 同窗并行口径），真实 Reserve/activate/Move 供给版本/资格重验由 E Track 在同一写提交落地；B–F 保持暂停等待复审。

（正文完）