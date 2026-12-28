# 02 领域模型与生命周期

[总览](README.md) · 英文名为建议契约名。已有 ID 原样保留，名称只供展示。

## 1. 数据字典

中心属于平台管理域，中心到工厂的关系单独授权。工厂内对象复用 Metadata 的 id、factoryId、revision、创建人及时间信息，变更记录操作人、原因、请求号、前后版本和生效区间。时间以 UTC 保存，展示带时区，区间左闭右开。

| 对象 | 核心字段 | 归属与约束 |
|---|---|---|
| ComputeCenter 算力中心 | code、region、zone、timezone、failureDomains、providerRef、networkProfileRef、status | 中心编码唯一，1:N 工厂。中心可管理多厂，不能据此读取各厂客户明细 |
| Factory 工厂 | 复用 Factory，扩展 centerId、ownerId、status、timezone | 一个有效归属。存量未绑定可查历史，禁止新投建。默认 factory-default 保留 |
| ComputePool 算力池 | factoryId、poolId、snapshotAt | 每厂自动生成一个，成员从已生效节点归属派生，不手工维护汇总数 |
| Delivery 交付批次 | 复用 demandId、externalId、machine、acceptedCards、billFrom/To，补充 providerId、centerId | 一次需求可分批交付。数量先到、清单后到时只记待核对 |
| NodeLease 节点租用关系 | nodeId、deliveryId、factoryId、start/end、acceptanceRef、releaseReceipt、rateRef | 同一物理节点有效归属不得重叠，续租保留旧段 |
| ManagedNode 算力节点 | providerId、externalNodeId、serialRef、centerId、rack、cpu、memory、os、network、inventoryVersion | 底座与外部稳定标识联合唯一，IP 和主机名可变。重装递增接管代次 |
| Device 加速设备 | nodeId、deviceUuid、type、model、memory、fabric、health、inventoryVersion | 每卡一个稳定 ID。换卡新建记录，旧卡留历史。无 UUID 时待核实 |
| AgentBinding 接管关系 | nodeId、generation、agentId、certRef、version、lastSeen、lastSeq、state | 单节点最多一个有效身份，旧代次报告不得改变现状 |
| ComputeCluster 计算集群 | factoryId、centerId、clusterUid、name、k8sVersion、profileVersion、networkRef、observedGeneration | 对应实际 Kubernetes 边界，外部 UID 唯一，不能通过改名重绑定 |
| ClusterMember 成员 | clusterId、nodeId、role、state、from/to、observedUid | 一个节点同时最多属于一个集群，加入中与退出中仍排他。控制面默认不承载推理 |
| ClusterGroup 集群资源组 | clusterId、name、purpose、isolation、tenantRef、selector、quota、policyVersion | 集群 1:N 资源组，组不可跨集群。选择器只产生候选卡，实际成员另存 |
| GroupDevice 资源组成员 | clusterGroupId、deviceId、from/to、state | 同卡同窗只归一个物理组，支持整机全选，按卡核算 |
| ResourceGroup 产线角色组 | 沿用 lineRevisionId、role、machine、cardsPerReplica、replicas | full 或 p/d/kv，表示部署需求，保留原 resourceGroupId 语义 |
| Placement 部署分配 | resourceGroupId、clusterGroupId、instanceId、deviceIds、leaseIds、allocationId、generation、state | 一个副本对应一组明确设备。多个副本可用多个同集群兼容组，逐卡排他 |
| LineRevision 与 LineEndpoint | 沿用配方、基线、产线版本与端点，补 clusterId、placementVersion、acceptanceRef | 版本固定一个集群。迁往新集群创建新版本，切流后再排空旧版 |
| ServiceBinding 服务绑定 | serviceId、lineRevisionId、endpointId、policyVersion、weight、status、healthAt | 同一服务可绑定多个集群端点，同一端点可被多商品引用，产能只算一次 |
| Operation 运维任务 | kind、targetRefs、desiredVersion、step、attempt、deadline、externalRef、status、errorCode | 父任务按节点记录子任务，外部执行与本地意图分别留痕 |

物理资产全局身份索引仅供平台去重，工厂查询通过租用关系裁剪。归属变化后新厂不继承旧厂任务、客户、成本或凭据。监控采样另存时间、来源与有效期，禁止用最新状态覆盖历史事实。

## 2. 一个节点要同时回答的五个问题

| 状态轴 | 典型流转 | 关键限制 |
|---|---|---|
| 租约 | 待验收 → 已接收 → 生效 → 退租中 → 已交还，另有到期、争议 | 计费起止按合同与底座回执。到期即停新增，不能自动视为已退 |
| 接管 | 未接管 → 初始化中 → 待注册 → 已纳管 → 已注销 | 初始化失败可重试，身份不明转隔离 |
| 健康 | 未知 → 正常 ↔ 降级 → 故障 → 复检 | 复检通过才恢复。失联标未知，禁将失联设备计算为空闲 |
| 成员 | 未入群 → 加入中 → 已入群 → 排空中 → 退出中 → 未入群 | 加退群结果不明时先核对，禁止另一个集群抢占 |
| 调度 | 禁用 ↔ 可调度 → 封锁 → 隔离 | 有效可调度取全部约束交集，人工启用不能绕过租约与健康 |

示例：节点仍在租期、Agent 失联、属于集群 A、卡已部署。界面显示“在租 / 失联 / A / 已占用 / 禁止新增”，费用继续归集。恢复后先核对身份、设备清单和运行实例，再决定能否恢复调度。

## 3. 生命周期与删除条件

| 对象 | 生命周期 | 禁止跳过的检查 |
|---|---|---|
| 中心、工厂 | 草稿 → 启用 → 停用中 → 归档 | 中心下有活跃工厂不可归档。工厂转中心需清空在役资源并形成变更记录 |
| 集群 | 规划 → 建设中 → 就绪 ↔ 降级 → 排空 → 已注销 | 集群 UID、控制面、成员、网络、设备、存储和试调度通过才就绪。失败保留部分执行结果 |
| 集群资源组 | 草稿 → 可用 ↔ 冻结 → 排空 → 归档 | 有活跃分配或预留时不得移卡、改变隔离归属或删除 |
| 分配 | 待占用 → 已占用 → 部署中 → 运行 → 释放中 → 已释放 | 失败须有未执行或已清理证据才能释放。无证据转待核对 |
| 端点绑定 | 待验证 → 可用 → 摘流 → 离线 | 健康异常可立即摘流，恢复要复检。权重为零不接新请求 |
| 任务 | 排队 → 执行中 → 成功、失败、部分完成、待核对或已取消 | 只有未开始步骤可直接取消。已执行步骤须补偿或人工接管 |

## 4. 追溯关系

请求受理保存合同、销售、渠道、策略和首次选址快照。每次实际尝试追加 endpointId、lineRevisionId、clusterId、clusterGroupIds、placementVersion、角色组、实例、机型、租约和执行时间。设备列表由不可变分配版本引用，禁止按今天的成员关系反查历史。批量按行记录，失败尝试保留实际成本。若上游只能确认到端点，则记录已知层级和证据来源，更细层级标未知。迁移、转岗、改名、换卡均不改写原记录。
