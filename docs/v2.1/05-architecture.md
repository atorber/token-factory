# 05 架构、接口与安全

[总览](README.md) · 以下为建议契约，路径相对现有 /api/v2。接口冻结前须与[现有契约](../v2/contracts/)逐项核对。

## 1. 单机模块与写入权

保持 Go 模块化单体、React 控制台和现有单写存储。模块只通过应用接口或同事务端口协作，不自行改其他模块集合。首期不引入外部数据库、消息队列或真实远程操作。

| 模块 | 唯一写入范围 | 对外能力 |
|---|---|---|
| identity / centers | identity 持有工厂及角色，centers 持有中心、归属与中心授权 | 创建工厂时协调池与授权，按当前主体裁剪可见范围 |
| supply / inventory | supply 持有需求、交付与租赁费用，inventory 持有池、节点、租用关系与设备 | 批次验收同提交登记节点，提供按窗可用性 |
| fleet | 接管代次、Agent 绑定、任务、步骤与回执 | 模板校验、任务执行、核对与补偿 |
| clusters | 集群、成员、物理组、卡成员与 Placement | 唯一物理分配入口，预占、确认、排空、释放 |
| production / QA | 配方、基线、产线版本、角色组、副本与端点 | 引用分配版本，认证产能，协调部署 |
| planning / commerce | planning 独占产能锁定及分片，commerce 管合同权益 | 复用 CapacityLocker，按供给版本原子激活或迁移 |
| routing / gateway | 服务绑定、路由策略、请求与尝试轨迹 | 多集群服务发现、限流、回放与计量衔接 |
| metering / billing / costing | 用量、费用、账本、账单、成本事实分别沿用原写入权 | 按不可变执行快照归属和对账 |

模块名表示职责，允许复用已有包。旧 Allocation 是 Placement 按交付批次和角色组的兼容汇总，已切换范围不得再独立扣卡。物理分配和 Token 预留分开记账，产线转为可售前必须确认物理分配、验收与服务准入。

## 2. 适配器与节点接管

保留 ComputeMarketplace 的报价、申请、交付、释放及费用能力，扩展节点清单查询与验收回执。保留 RuntimeAdapter 的部署、扩缩、排空、检查与回滚，用部署上下文传入 clusterId、placementVersion、目标角色与幂等操作号。

| 新端口 | 职责 | 首期模拟场景 |
|---|---|---|
| BootstrapAdapter | 连接检查、主机身份核对、安装及注册引导 | 主机不符、凭据过期、安装中断 |
| AgentTransport | 注册、续证、心跳、拉取受控任务、回传结果 | 重复注册、失联、乱序、重连、过时代次 |
| ClusterAdapter | 建群、加入、封锁、排空、退出、升级、检查实际成员与设备 | 部分入群、网络冲突、GPU 不可见、退出超时 |
| OperationsAdapter | 预留外部运维平台执行同一模板和回执查询 | 首期关闭，未配置返回能力不可用 |

**首次初始化**。验收后使用节点范围的临时凭据引用与可信主机指纹。校验目标、交付身份、OS 和网络条件，安装经过版本及完整性校验的 Agent，签发限时、一次性、绑定节点与代次的注册凭证。完成注册后撤销临时授权。不能核实主机身份时停止并要求核对，禁止自动信任新指纹。

**持续管理**。Agent 主动出站建立双向认证连接，按节点领取签名、带版本和有效期的白名单任务。仅执行模板声明的参数与权限，禁止任意脚本文本。依次发现硬件、核对租赁清单、准备驱动与容器运行时、验证网络与存储、接入监控并自检。需要重启时持久化检查点，重连复核实际版本。驱动升级先封锁与排空。

**身份与失联**。证书绑定节点和代次，到期前轮换，撤销即时拒绝。建议心跳 15 秒、连续 3 次缺失标记失联，阈值可按环境配置。心跳记录 generation、seq、观测时间、组件版本、设备摘要。过期报告只留审计。失联先停止新增调度、触发端点独立探测，无法证明健康或超出宽限即摘流并重算供给。恢复需重新核对租约、身份、设备和工作负载。重新接管须撤销旧身份并提升代次。

**退出**。停止领取新任务，核实无实例、卷和设备占用，完成退群、受控清理和注销，取回底座回执。失联或无法确认清理时转人工核对并隔离，禁止直接分配下一租户。真实接管前必须提供外部凭据托管、制品信任、证书签发撤销和网络隔离能力。模拟器仅用虚拟引用，不接触用户机器、真实 SSH 或 kubeconfig。

## 3. 集群建设与运维编排

1. 规划控制面与工作节点，验证租期、版本兼容、系统资源、节点网络、Pod 与 Service 地址段、DNS、镜像、时间同步和存储。地址冲突阻断。控制面数量与故障域来自环境模板，模拟单控制面不宣称高可用。
2. 同事务占用成员，初始化控制面并记录真实或模拟 UID，分批加入工作节点。安装集群网络、存储、设备插件与监控，核对设备 UUID、可分配量及调度约束。
3. 用探测负载验证网络、卷、加速卡、跨节点通信和目标机型互联。对 P/D 增测 KV 传输。资源组映射到隔离域、配额与可强制执行的设备选择策略。仅有标签或卡数配额无法保证指定卡时，阻断精确选卡部署。
4. 扩容走相同检查。缩容与升级先做影响预览，按故障域滚动封锁、迁移、排空、执行、复检。每批恢复达标后再继续。控制面健康或剩余容量不足则暂停，保留旧版本与恢复点。不可逆步骤需明确人工恢复指引。
5. 定期对比期望状态与实际成员、设备和实例。发现手工漂移冻结冲突对象，保存差异。不能用整份外部状态覆盖业务锁定或合同。

## 4. 管理 API 草案

列表支持 scope、游标、分页、状态与时间过滤，先鉴权再计数。单项 GET 返回 revision。下表中冒号表示路径参数。既有 V2.0 端点沿用原契约，新动作采用 POST。

| GET 资源 | 新建或动作 | 关键输入及结果 |
|---|---|---|
| /compute-centers、/compute-centers/:id | POST /compute-centers，详情下 validate、factories、bind-factory、archive | 中心资料、连接引用或存量厂 ID，返回归属和池 |
| /compute-pools/:id、/nodes、/nodes/:id/devices | POST /deliveries/:id/accept-nodes | inventoryVersion、nodeRefs、验收差异，返回租用关系和差额 |
| /nodes/:id、/node-leases | POST /node-operations | nodeIds、kind、profileVersion、credentialRef、expectedRevisions，返回父任务 |
| /compute-clusters、/compute-clusters/:id/members | POST /compute-clusters，详情下 join、drain、leave、upgrade、retire | 节点角色、模板、目标版本，返回任务与成员占用 |
| /cluster-groups、/cluster-groups/:id/devices | POST /cluster-groups，详情下 assign、unassign、freeze、archive | clusterId、deviceIds、isolation、from/to |
| /placements、/placements/:id | POST /placement-previews，实际占用走产线部署命令 | 预览只读，输出分配建议、冲突、来源版本与有效期 |
| /service-bindings、/service-bindings/:id | POST /service-bindings，详情下 probe、publish、drain、rollback | serviceId、endpointId、weight、policyVersion、影响摘要 |
| /operations、/operations/:id | 复用详情，新增 retry、cancel、reconcile | operationId、步骤、回执、失败原因和下一动作 |
| /build-drafts/:id | POST /build-drafts，PATCH /build-drafts/:id | 引用已创建对象和当前步骤，禁止存凭据 |

写请求携带 Idempotency-Key、原因和目标版本，修改单对象用 If-Match，多对象带版本集合。幂等域含工厂、主体、动作和业务键。同键异参冲突，同键重放重验当前权限和字段。未知对象或不可见对象按现有隐藏策略处理。异步受理返回 202 和可查询任务号，受理成功不等于执行完成。

示例为资源组加卡命令，字段值仅供契约评审。

```http
POST /api/v2/cluster-groups/cg-a/assign
If-Match: "7"
Idempotency-Key: demo-group-42
Content-Type: application/json

{"deviceIds":["gpu-17"],"from":"2027-01-01T00:00:00Z","to":"2027-02-01T00:00:00Z","expectedRevisions":{"gpu-17":3},"reason":"扩充分离线解码组"}
```

| 响应 | 业务含义 | 客户端处理 |
|---|---|---|
| 403 SCOPE_DENIED | 无目标域或动作权限 | 清除受限信息，不暴露其他厂标识 |
| 409 DEVICE_IN_USE / NODE_ALREADY_JOINED | 排他占用冲突 | 返回可见的冲突时窗与最新版本 |
| 409 REVISION_CONFLICT / CAPACITY_CONFLICT | 预览过期或影响已售保障 | 重新预览，列出短缺与替代方案 |
| 422 INVENTORY_MISMATCH / PROFILE_INCOMPATIBLE | 清单、环境或资格不符 | 定位字段及修复入口 |
| 503 STORE_UNAVAILABLE / ADAPTER_UNAVAILABLE | 无法可靠受理 | 先按原键查结果，禁止换键重复执行 |

## 5. 一致性、任务与恢复

```mermaid
sequenceDiagram
  participant U as 运维
  participant S as 单写事务
  participant T as 任务执行器
  participant A as 模拟适配器
  U->>S: 提交目标与预览版本
  S->>S: 重验权限和占用，持久化意图、任务、事件和回执
  S-->>U: 202 任务号
  T->>A: 使用稳定步骤键执行
  A-->>T: 回执或超时
  T->>A: 查询实际状态
  T->>S: 按代次和版本确认、补偿或转待核对
  S-->>U: 可查询的最终状态
```

复用 WAL、快照、检查点与 outbox/inbox。外部调用不持有写锁。事件含 eventId、factoryId、aggregateId、revision、occurredAt、traceId、schemaVersion。NodeAccepted、AgentRegistered、ClusterReady、GroupDeviceAssigned、PlacementConfirmed、EndpointWithdrawn、SupplyChanged 等事件按聚合有序，消费者按事件 ID 去重，缺版本时暂停并补齐。物理故障先原子禁用相关资格或提升供给版本，使旧台账无法再签约，异步刷新汇总。请求路径必须校验端点资格及权益有效性。

外部步骤键由任务号、目标、步骤与期望代次构成，重试沿用原键。进程崩溃后先查外部回执，确认已执行则补记，确认未执行才能重发。无证据不释放。恢复重放日志时不直接触发远程副作用。排队任务执行前复核发起权限，撤权暂停新增动作，已发生的安全清理走受限系统身份并审计。

## 6. 权限与可观测性

| 角色 | 建议动作 | 字段限制 |
|---|---|---|
| 中心管理员 | center.manage、factory.bind | 仅授权中心及归属摘要，无隐式工厂财务权 |
| 计划员 | inventory.read、demand.write、impact.preview | 租价需独立授权，管理地址不可见 |
| 节点运维 | node.accept、node.bootstrap、node.isolate、agent.revoke | 管理地址需额外动作，凭据只见引用别名 |
| 集群运维 | cluster.manage、clusterGroup.manage、operation.retry | 不授予商品定价或账户权限 |
| 工程师、QA、调度员 | 分别授权部署、基线签发、binding.publish 与策略发布 | 客户标识和成本按字段裁剪 |
| 财务、审计、企业 | 分别查成本与利润、脱敏审计、本租户服务 | 无物理操作权，企业不见内部标识 |

默认拒绝，显式禁用优先。所有列表、详情、任务、导出、订阅、搜索和幂等重放遵循同一授权。控制台、事件、日志、快照和错误不得携带原始凭据、令牌、私钥或请求正文。任务签名和证书由成熟库与托管服务处理。

监测 Agent 失联、设备漂移、租约到期、集群不可调度、任务积压、供给过期、保障缺口、端点错误和结算差异。按工厂、对象、告警类型去重，记录首次、最近、处置人和恢复证据。高频心跳只更新独立观测缓存，持久化关键状态转换及周期摘要。重启后无新鲜证据先标未知。网关读取版本化候选快照，不同步遍历节点或访问集群。维持已确认写入的持久性，性能目标与验收见[第六册](06-delivery.md)。
