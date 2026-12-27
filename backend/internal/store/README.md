# M0 单机存储交接

## 接线

- 在创建 objects、HTTP 服务和 worker 之前调用 `store.Open(DATA_FILE, nil)`。目录独占依赖本地 Unix flock、rename 和文件及目录 Sync。空路径只用于内存测试。只有 `Fresh()` 且明确授权初始化时才调用身份 Bootstrap。种子沿用开发演示数据，生产需在启动层禁用演示凭据、重置接口和默认配置。
- 仅有旧库会返回 `ErrLegacy`。使用 cmd/migrate 的 check 或 dry-run，M0 禁止 apply。`ReadLegacy` 只解码，不能代替预检。没有日志的非空目录一律拒启。
- API 在调用 Commit 前用当前权限检查重放资格，在回调内复核新写的授权和版本。调用方生成完整 scope、key、payloadDigest。内部无幂等命令可传零值 Operation。`errors.Is(err, store.ErrIdempotencyConflict)` 映射 409。检查旧 handlers、server.recordAudit、gateway、metering、worker 的 Mutate/Flush 错误，持久化失败映射 503，禁止继续发成功响应或广播事件。结果不确定时停写，重启后沿用原键重试。
- 身份服务负责调用 Tx.Emit。旧 Key 停用、删除、轮换用 `CommitState(ctx, op, func(*State, platform.Tx) (platform.Result, error))` 同提交修改状态、审计并发 KeyRevoked。聚合事件从 1 连续递增。不得在事务中做 HTTP 或重入存储。仅易失遥测可走 MutateNoFlush。关停先停写，再检查 Flush 与 Close 两个错误。
- 通过 Pending 拉取。单个本地订阅可用 Deliver，传入 consumer、事件 ID、事务内处理函数和外部异常队列回调。它按保留的 outbox 补拉，失败退避后交回调用方入队，未成功项维持待投递。多订阅由集成方分别 Accept，全部成功后另事务 Ack。外部事件仅凭 Inbox 无法判断版本，接入层须先按信封补齐缺口。M0 不启动外部投递服务。
- 回执、事件、审计只能传最小脱敏数据。存储对常见敏感字段与明文 Key 模式设拒绝检查，无法识别任意自由文本中的凭据。调用方须按白名单构造，勿把明文 Key 放入幂等结果。旧适配器凭据、上游 API Key 和附加头、批量样例提示词仅留内存，重启需由集成方重新提供；旧审计内含敏感字段的前后值不落盘。

## 恢复与容量

备份整个 m0 目录。除契约的日志和两代快照，head 记录已同步序号下界，head.tmp 用于原子替换。它可识别两次检查点之间已发布日志被截断的情况。校验完整日志前缀后从匹配的快照及后续后像恢复。无法证明完整时保留原件、隔离证据并拒启，禁止移除数据后自动播种。

在 backend 下运行 `go test ./internal/store -run '^$' -bench BenchmarkJournal -benchtime=1x -count=1`。Apple M4 Pro、Go 1.24.3，初始种子加单字段更新，无新增回执及事件。重开新 Store 时保留系统页缓存，仅有种子快照，恢复后再生成最新快照。堆为 GC 后进程总存活堆，非峰值。

|更新次数|日志字节|平均追加字节|最终快照字节|重开毫秒|堆字节|
|---:|---:|---:|---:|---:|---:|
|100|5,589,735|55,344|55,334|79.02|636,736|
|1000|55,402,039|55,347|55,337|449.6|651,816|

M0 保留全日志。数据和索引随请求增长时，每次重写的后像也增大，累计容量可能呈二次增长。监控可用空间和恢复耗时。后续可评估增量日志、分段归档、压缩和双检查点验证后的保留策略。
