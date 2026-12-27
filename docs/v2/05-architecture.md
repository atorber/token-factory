# 05 技术架构与数据契约

[设计总览](README.md) · 目标是同一套业务代码支持单机运行和控制面、网关、任务执行器分别部署。目录、字段与新端点均为设计规格。

## 1. 模块与运行边界

```mermaid
flowchart LR
  UI[React 工作台] --> API[管理 API]
  API --> CP[组织 销售 供应 计划 质量]
  CP --> PUB[版本化策略与权益]
  PUB --> GW[网关与调度]
  SDK[客户 SDK] --> GW
  GW --> INF[推理引擎适配器]
  GW --> EVT[持久化调用与用量事件]
  EVT --> FIN[计价 账务 成本]
  FIN --> VIEW[经营读模型]
  VIEW --> API
  CP --> WORK[部署与计划任务]
  WORK --> GPU[算力底座适配器]
  WORK --> INF
```

| 模块 | 数据所有权 | 对外接口与实现路径 |
|---|---|---|
| identity | 工厂、部门、租户、项目、角色绑定 | 从 internal/auth 演进，Authorize 校验资源和字段 |
| supply | 供应快照、需求单、交付、分配 | 扩展 internal/compute.Provider，QueryOffers、SubmitDemand、GetDelivery、Release、ListCharges |
| quality、production | 配方、测试、基线、产线和资源组 | 从 handlers_compute_model 提取，RuntimeAdapter 负责 Deploy、Scale、Drain、Inspect、Rollback |
| planning | 预测、实测供给、锁定分片 | Simulate、Reserve、Move、Release，唯一产能写入口 |
| commerce | 客户、SKU、合同、价格与权益 | Quote、Activate、PublishSnapshot，报价与成交使用同一纯函数 |
| gateway、routing | 鉴权、限额预占、请求、决策、推理尝试 | 从 internal/gateway 提取候选过滤与评分，适配 Mock 和 OpenAI 兼容协议 |
| metering、billing | 用量事实、计费行、账单、账户、冲正 | 拆解 internal/metering.RecordUsage，分别支持重放和对账 |
| costing、analytics | 费用、分摊、利润视图 | Import、Allocate、Close、DrillDown，按业务事件更新读模型 |
| worker、events | 任务、检查点、事件投递、订阅游标 | 扩展 internal/worker；internal/sse 仅承担前端通知 |

首期由 backend/cmd/server 组装 Go 接口、Mock、Worker 和本地存储。领域逻辑不直接访问 HTTP、其他模块的内部集合或外部供应商 SDK。按模块定义仓储与事务接口。React 使用领域 API 客户端，价格与产能以服务端模拟结果为准。

## 2. 逻辑数据模型

公共字段包括 id、factory_id、revision、created_at、updated_at、actor_id。客户对象增加 tenant_id，项目资源增加 project_id。时间点持久化为 UTC，合同另存 IANA 时区和日历版本。Token 为非负整数，金额及系数以十进制字符串交换，核算使用精确十进制或整数比例。引用键与唯一约束都包含所属边界。

| 集合 | 核心字段 | 唯一约束或索引 |
|---|---|---|
| membership / role_grant | subject、department、role、action、scope、fields | 主体、工厂、资源范围 |
| offer / delivery | provider、external_id、machine、cards、region、rate、bill_from、bill_to | 底座外部批次号唯一 |
| recipe_version / baseline | model_digest、engine_digest、topology、group_specs、scenario、joint_points、evidence | 版本唯一，按配方摘要与场景查 |
| line_revision / resource_group / instance | line_id、revision、role、replicas、allocation、health、endpoint_ref | 线及修订号，实例外部 ID |
| capacity_snapshot / slice | line_id、scenario、start、end、input_tps、output_tps、reservation_id、version | 线和时间索引，锁定及分片号唯一 |
| contract_version / service_item | customer、sku、seller、timezone、terms、guarantee、floor_group | 合同与版本，服务项有效期 |
| price_version / policy_snapshot | scope、effective_at、expires_at、rules、digest、parent_version | 作用域和版本，生效窗口冲突校验 |
| request / attempt | request_id、service_item、snapshot、accepted_at、attempt_no、line、groups、outcome | 租户及请求号，尝试序号 |
| usage / charge / ledger | input、cached、output、source、price_snapshot、amount、original_id | 请求原始用量唯一，费用行及入账业务键唯一 |
| bill / cost_entry | period、group、source_id、stage、bucket、allocation_version、amount | 保底组及期间、来源及分配版本和目标 |
| operation / outbox / inbox | key、payload_digest、state、aggregate_revision、event_id、offset | 命令作用域及幂等键、消费者及事件 ID |

## 3. API 契约

现有管理入口 /api/v1、SSE /api/v1/stream 和推理 /v1 保留。新增管理接口建议使用 /api/v2。管理端使用登录身份，推理端使用项目 Key。工厂和租户来自授权上下文，禁止依赖客户端自行声明的归属。

| 方法与相对路径 | 输入要点 | 成功结果 |
|---|---|---|
| GET /supply/offers | region、from、to、machine | 可租规格、价格、有效期、交期 |
| POST /compute-demands | planId、offerId、quantity、alternatives | 202 任务与需求号 |
| POST /deliveries/{id}/accept | acceptedCards、inspection | 已验收批次、剩余量 |
| POST /recipes、/baseline-runs | 版本化配方、负载情景 | 配方 ID 或测试任务 |
| POST /baselines/{id}/publish | evidence、thresholds | 认证版本 |
| POST /lines、/lines/{id}/scale | recipeVersion、groups、目标副本 | 202 部署或扩缩容任务 |
| POST /lines/{id}/commission | revision、acceptanceId | 生效供给版本 |
| POST /plans/simulate、/quotes/simulate | 服务项、负载、时窗、价格版本 | 候选方案、缺口、成本及毛利 |
| POST /contracts/{id}/activate | serviceItems、expectedVersions | 权益和锁定号，或冲突窗口 |
| POST /reservations/{id}/move、/reservations/{id}/release | 目标分片或截止时间 | 更新后余量和版本 |
| POST /prices/publish、/policies/publish | draftId、effectiveAt、simulationId | 不可变规则版本 |
| POST /routing/replay | 脱敏样本引用、候选版本 | 决策差异和覆盖率 |
| GET /requests/{id}/trace | 请求标识 | 按权限返回尝试、用量、价格、成本 |
| POST /bills/close、/costs/allocate | 期间、分组、规则版本 | 任务、核对摘要及差异 |
| GET /profits、/operations/{id} | 维度与期间、任务 ID | 分页明细或任务状态 |

写入使用 Idempotency-Key，修订使用 If-Match。同键同内容返回首次结果，同键异内容或版本过期返回 409。非法参数 422，未登录 401，无权 403，超限 429，临时不可交付 503。错误体含 code、message、traceId、retryable、details。列表使用 cursor、limit 与稳定排序。模拟操作不改变业务状态。

### 产能冲突示例

```json
{
  "code": "CAPACITY_CONFLICT",
  "message": "窗口内输出产能不足",
  "traceId": "tr-001",
  "retryable": false,
  "details": {
    "start": "2027-01-04T09:00:00+08:00",
    "end": "2027-01-04T18:00:00+08:00",
    "required": {"inputTps": 3000, "outputTps": 2000},
    "available": {"inputTps": 5000, "outputTps": 1000},
    "shortfall": {"inputTps": 0, "outputTps": 1000}
  }
}
```

## 4. 一致性、故障与恢复

- 单机使用内存读模型、本地 JSON 快照和追加事件记录。单写者在隔离副本校验变更，业务数据、幂等结果和待投递事件同一提交。写入带序号和校验的提交记录并同步落盘后发布内存版本。写失败不返回成功。外部 HTTP 调用放在事务之外。
- 快照暂存文件写完并同步后原子替换，保存检查点及上一份可读快照。启动从最近有效检查点重放后续已提交事件。仅全新目录初始化种子。损坏时隔离并告警，禁止默默覆盖。多进程独立部署前替换本地单写存储。
- 受理先写请求和预算预占。调用后按请求唯一键写 Usage、释放预占、生成结算任务。断线或进程退出时从上游查询执行结果；无法确认时入待核对，禁止盲目重推或扣费。批量按批次 ID 与行 ID 保存检查点。
- 事件信封含 eventId、type、schemaVersion、factoryId、tenantId、aggregateId、revision、occurredAt、traceId、payload。至少一次投递，消费者按事件去重，版本断档补拉，失败退避并进异常队列。关键事件含 DeliveryAccepted、LineCommissioned、CapacityReserved、UsageRecorded、ChargePosted、CostAllocated、BillClosed。
- 控制面发布包含商品、授权、路由、价格引用的完整快照。网关校验摘要后原子切换，保留最近有效版本。在途请求固定版本。撤销 Key 立即失效。快照过期或预算不可确认时拒绝新增受影响调用，记录原因。

## 5. 安全、观测与演进

生产配置关闭演示身份切换和默认密钥。Key 仅存摘要，外部凭据通过密钥引用获取。日志、追踪和导出默认无原始提示词、输出或凭据。缓存亲和键按租户与模型隔离。SSE 订阅、批次下载、管理查询执行同一授权策略。审计记录动作、操作者、时间、原因、差异摘要和追踪号。

沿用 SOW 建议目标，非推理接口 P95 ≤ 500 ms、网关附加延迟 P95 ≤ 50 ms、生产控制面可用性目标 99.9%。上线前记录硬件、并发、样本数、持续时间及错误率，分别压测开销与模型响应。监控事件积压、落盘耗时、用量待核对数、策略版本漂移、P/D 队列、缓存偏差和保障缺口。单机验收不据此宣称生产可用性。

拆分顺序为先固化接口及事件契约，再替换事务存储和共享配额服务，随后独立网关、Worker 和分析服务。按规模选用 PostgreSQL、Redis、消息队列、对象存储和列式分析库。切换前影子比对账单、产能与路由，保持单一计费写入口，异常切回上一个已核对检查点。
