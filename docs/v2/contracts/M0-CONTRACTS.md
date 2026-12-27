# M0 共享契约 · schemaVersion 2

以 01 §5、03 系统管理、05 §3–5、06 §2–4 为准。本文规定并行实现的目标，冻结提交仅交付签名、格式和挂载点。单机 Go 单体、Mock 底座，无外部数据库或中间件，无审批任务、语义分类和多工厂切换。

## 所有权与合并

路径相对仓库，Go 包简写相对 backend/internal。白名单外默认冻结。A/B/C/QA 均不得修改 backend/cmd/server/main.go、api/server.go、domain/models.go、domain/m0.go、platform/、本目录、go.mod、已有公共测试、构建配置和其他组文件。禁止写仓库 data/。需要调整共享契约时交集成统一处理。

|责任人|独占写入|交接|
|---|---|---|
|A 身份和隔离|identity/、auth/、api/identity_*.go、api/handlers_*.go、sse/、gateway/；web/src/nav.ts、App.tsx、api.ts（均在 web/src）及新增 web/src/identity/|提供 identity.New(db platform.Transactions, authMgr *auth.Manager, production bool) *Service，实现 platform.Authorizer 和 Register(*http.ServeMux)，Wrap(http.Handler) http.Handler 保护旧接口。不得直接引用 B 新方法|
|B 事务和恢复|store/（含 store.go、种子及包内测试）|保留 New/Read/Mutate 等旧签名，*store.Store 实现 platform.Transactions；新增 store.Open(filePath string, hook platform.FaultHook) (*Store,error) 与 Close() error；独占给 State 增加 Identity domain.IdentityState，JSON 名 identity|
|C 迁移|migration/、backend/cmd/migrate/、migration/testdata/|migration.New() 实现 platform.Migrator，自有只读旧格式 DTO，独立 CLI，不依赖 B 新字段|
|QA|backend/acceptance/m0/、web/tests/m0/、docs/v2/acceptance/m0/|独立黑盒、临时目录与脱敏夹具；依赖尚未合并实现的 Go 用例加 m0 构建标签|
|集成|其余既有代码，包括 main、api/server.go、worker、metering、跨模块调用与公共配置|合并后接线、检查错误传播、回归，跨组修订先收口|

B/C 不动前端。A 在 /system/identity 展示当前工厂、部门、成员、授权预览与审计，沿用现有导航机制，api.ts 封装下述 JSON、Bearer、分页、幂等和版本头。按完整 grants 控制菜单、字段及动作，403 清理缓存重读上下文，409 刷新后人工重试，禁止前端自行扩大范围。

集成在启动 worker 前打开并恢复存储，校验生产配置，构造 svc := identity.New(st, authMgr, production)，以 svc.Wrap(srv.RoutesWith(svc.Register)) 作 Handler，补齐 CORS 的 Idempotency-Key、If-Match 和 DELETE。保留 Routes() 兼容。生产禁止默认 JWT secret、演示账号切换、默认演示 Key 及凭据启动日志，配置不完整拒启；仅开发显式开启 demo。B 提供空身份容器，A 提供 (*Service).Bootstrap(context.Context) error，由集成在新库显式初始化时调用，按配置绑定首位管理员，禁止旧库自动提权。集成检查旧写路径返回错误、停机先停写再检查 Flush/Close。C 不挂线上 HTTP。

## 身份与策略

唯一默认工厂 domain.DefaultFactoryID = factory-default。Factory、Department、Membership、RoleGrant、AuditEntry 及 IdentityState 的完整 JSON 标签见 [domain/m0.go](../../../backend/internal/domain/m0.go)。subject 是 User.ID，department 是部门 ID，成员关系按工厂、主体、部门唯一，可多部门。角色绑定是一组单动作 role_grant。角色只限定可授动作，不自动赋权。

|角色代码|可授动作|约束|
|---|---|---|
|工厂负责人 owner|goal.write budget.write profit.read export|本厂，利润、导出分授|
|财务 finance|allocation.write bill.close bill.reverse profit.read export|本厂，分别授权|
|销售 sales|customer.write quote.write discount.submit cost.read request.read export stream|本人客户，折扣限额另校验，成本单授|
|商务运营 commerce|product.write price.publish cost.read|指定商品，成本单授|
|计划员 planner|demand.submit|指定池和模型|
|模型工程师 engineer|recipe.write|指定池和模型|
|QA qa|baseline.publish|指定池和模型|
|运维 ops|line.deploy line.isolate line.switch alert.manage request.read stream|指定线，隐藏合同价格|
|调度 dispatcher|policy.publish line.switch request.read stream|指定线，隐藏合同价格|
|系统管理员 admin|factory.read department.manage member.manage grant.manage integration.manage alert.manage audit.read|无隐式财务权，不得自行越权转授|
|企业管理员 tenant_admin|project.manage key.manage|本租户授权项目|
|开发者 developer|invoke request.read export stream|本租户授权项目|
|企业财务 tenant_finance|bill.read invoice.manage export|本租户授权项目|

登录令牌只定位主体，每次从最新已提交版本读取成员与授权。scope 四键 factoryId、tenantId、projectId、resourceId 必填，工厂必须相等，其余空串表示该层不适用或在角色允许的上级内全选，企业必须指定租户，项目资源须验证项目绑定。资源归属从服务端解析，未知归属拒绝。有效成员在对应部门内按主体、角色、动作、完整范围匹配，fields 是可见或可写字段名白名单，[] 仅允许无字段动作。仅对同一对象同一动作合并字段，不跨授权拼接范围。effect=deny 优先于 allow，deny 的 [] 禁整个动作，停用成员关系使该关系失效，revoked=true 不再参与计算。默认拒绝。

管理 API、旧接口、下载、导出、SSE 共用策略。导出和订阅另需 export 或 stream，与源读取权限取交集。列表逐行过滤再分页，隐藏字段不序列化，显式索取越权字段拒绝。SSE 连接及逐事件复核，撤销即断开受影响订阅。写事务内复核权限与版本，同提交写审计及事件，记录 actorId、时间、action、targetId、脱敏 before/after、reason、traceId。Key 仅存摘要，一次展示，撤销立即拒绝。禁止在日志、追踪、审计、事件、导出中泄露凭据、提示词或输出正文。

## HTTP 冻结面

管理端 Authorization: Bearer 登录令牌，application/json。下表 GET 无 body，成功 200；POST 创建 201，PATCH/DELETE 200。单对象直接返回。M 表示以下公共字段平铺到对象，时间 UTC RFC3339，首次 revision=1，此后每次变更加一。

```json
{"id":"g1","factoryId":"factory-default","revision":1,"createdAt":"2026-12-27T00:00:00Z","updatedAt":"2026-12-27T00:00:00Z","actorId":"admin1"}
```

F = M 加 {"name":"默认工厂"}，id 等于 factoryId。D、U、G 分别为 M 加部门、成员、授权创建体去掉 reason，G 另加 {"revoked":false}。A 为 M 加 {"action":"grant.create","targetId":"g1","before":null,"after":{"role":"developer"},"reason":"入组","traceId":"tr1"}。L(X) 为 {"items":[],"nextCursor":""}，数组元素为 X。所有列表接受 ?cursor=不透明游标&limit=50，limit 1–100，按 createdAt、id 升序，空游标结束。空数组不可写 null。

|方法和完整路径|请求 JSON 或查询|响应与权限|
|---|---|---|
|GET /api/v2/me|无|{"subject":"u1","factoryId":"factory-default","members":[],"grants":[]}，数组为本人 U 和未撤销 G（含 deny），已登录|
|GET /api/v2/factories|分页|L(F)，factory.read|
|GET /api/v2/departments|分页|L(D)，department.manage|
|POST /api/v2/departments|{"name":"研发","reason":"成立"}|D，department.manage|
|GET /api/v2/members|分页，可选 subject、department|L(U)，member.manage|
|POST /api/v2/members|{"subject":"u1","department":"d1","enabled":true,"reason":"入组"}|U，member.manage|
|PATCH /api/v2/members/{id}|{"enabled":false,"reason":"离组"}|U，member.manage|
|GET /api/v2/role-grants|分页，可选 subject、department、role、revoked|L(G)，grant.manage|
|GET /api/v2/role-grants/{id}|无|G，grant.manage|
|POST /api/v2/role-grants|{"subject":"u1","department":"d1","role":"developer","action":"request.read","scope":{"factoryId":"factory-default","tenantId":"t1","projectId":"p1","resourceId":""},"fields":["id","status"],"effect":"allow","reason":"入组"}|G，grant.manage|
|DELETE /api/v2/role-grants/{id}|{"reason":"调岗"}|G，revoked=true，逻辑撤销保留历史，grant.manage|
|GET /api/v2/audits|分页，可选 actorId、targetId、traceId|L(A)，audit.read|

写请求必带非空 reason 和 Idempotency-Key。更新、撤销另带 If-Match: "1"（双引号内为当前 revision）。先鉴权，按工厂、租户、主体、方法和实际路径隔离 key，同键同摘要先回放原状态码和响应，再对新命令校验版本。摘要为 SHA-256 小写 hex，输入为 Go json.Marshal 的结构化请求（含 If-Match、查询和解码后的 body，拒绝未知字段）。异内容或版本过期返回 409。错误体固定如下。

```json
{"code":"REVISION_CONFLICT","message":"版本已变化","traceId":"tr1","retryable":false,"details":{"revision":2}}
```

401 UNAUTHENTICATED 未登录或过期，403 FORBIDDEN 越权，404 NOT_FOUND 范围内不存在，409 REVISION_CONFLICT / IDEMPOTENCY_CONFLICT / DUPLICATE，422 INVALID_ARGUMENT 参数或必填头缺失，429 RATE_LIMITED 限流，503 UNAVAILABLE 存储或依赖不可用。仅 429/503 retryable=true，写重试沿用原 key。details 缺省 {}。保留 /api/v1、/api/v1/stream 和 /v1 原协议。

## 单写者、事件与恢复

[platform/m0.go](../../../backend/internal/platform/m0.go) 是导出签名和 JSON 字段的唯一源码，platform 只依赖 domain 与标准库。主要入口如下。

```go
type Transactions interface {
    ReadIdentity(func(domain.IdentityState))
    Commit(context.Context, Operation, func(Tx) (Result, error)) (Result, error)
    Pending(limit int) ([]Outbox, error)
    Checkpoint() error
}
type Tx interface {
    Identity() *domain.IdentityState
    Emit(Event)
    Accept(Inbox) bool
    Ack(eventID string)
}
```

- 单机单进程独占目录，第二写者拒启，多进程前替换存储。空路径仅内存测试。读只给副本。旧 Mutate 与 Commit 共用串行写者，隔离深拷贝保留 usersWithHash 和 apiKeysWithHash，禁止用会丢摘要的公开 JSON 克隆。MutateNoFlush 仅易失遥测。回调内不做 HTTP、不重入存储，失败丢弃副本。
- Operation(scope,key,payloadDigest) 唯一键为前两项，Receipt 保存原 Result(status,body)。重复同摘要跳过回调，冲突返回错误。Emit 同时加入 events 与 outbox。Pending 按 offset 升序返回未确认项，offset 全局递增。投递至少一次，消费事务 Accept 按 consumer+eventId 去重，重复返回 false 不做业务写，成功后发送端另事务 Ack。版本断档暂停补拉，失败退避后入异常队列。
- Event 例见下。M0 类型 DepartmentCreated、MembershipChanged、RoleGranted、RoleRevoked、KeyRevoked，迁移实际切换才发 MigrationApplied。tenantId 不适用填空串。聚合 revision 单调递增，eventId 全局唯一，payload 仅含必要差异。
```json
{"eventId":"e1","type":"RoleRevoked","schemaVersion":2,"factoryId":"factory-default","tenantId":"t1","aggregateId":"g1","revision":2,"occurredAt":"2026-12-27T00:00:00Z","traceId":"tr1","payload":{"revoked":true}}
```
- DATA_FILE 所在目录保留 state.json 旧输入与 objects/，新文件在同级 m0/ 下。commits.jsonl 每行一个 platform.Commit，LF 结尾，sequence 从 1 连续递增。M0 用完整持久化 State 信封作 state 后像，receipts、outbox、inbox 为完整索引，events 为本次增量。提交和 Snapshot 均 schemaVersion=2，checksum 置空串后按 Go json.Marshal 对相应结构体编码（保留原始 RawMessage 字段顺序，无换行），SHA-256 小写 hex。一次追加包含业务、审计、事件和幂等结果，文件 Sync 成功后才发布内存和响应，首次创建同步父目录。写失败禁止成功响应，结果不确定则停止写入等待恢复，以原 key 查询或重试。
- snapshot.json 的 checkpoint 为最后已提交 sequence。写同目录 snapshot.tmp、Sync、关闭，已验证旧快照安全替换 snapshot.prev.json，原子 rename 新快照并同步目录。M0 保留全日志。启动取最新校验通过且与日志一致的快照，必要时退上一份或完整日志，从检查点后顺序恢复后像与索引，不重跑业务或外部调用。重复同序同摘要跳过，冲突、缺口、乱序、未知版本拒绝继续。残尾、损坏文件保留证据到 quarantine/ 并告警，只有可证明完整已提交前缀且无已提交数据缺失时才恢复，否则拒启。仅全新空数据目录允许初始化种子；旧 state.json 需验证后显式导入，禁止回退播种。
- store.Open 注入实例级 platform.FaultHook，nil 无故障。BeforeAppend、BeforeSync 返回错误模拟写失败，AfterSync 在发布前模拟进程退出（重启可见），BeforeRename 模拟快照替换失败（旧检查点或日志可用）。测试用独立临时目录，断电点用子进程。

## 迁移与回退

一致性冻结备份 state.json、objects/ 和部署配置 config/，原件只读受限保存；脱敏副本独立重算 manifest.json，禁止包含明文凭据。清单示例（摘要占位，每个普通文件一项，路径相对源根，按路径排序，拒绝越界或符号链接）：

```json
{"schemaVersion":1,"version":"v1","files":[{"path":"state.json","bytes":100,"sha256":"<hex>"}],"counts":{"orders":1},"amounts":{"bills":"1.20","orders":"1.20","balances":"2.00"},"usedQuota":10,"batchFiles":["objects/b1.json"]}
```

从 backend 执行 go run ./cmd/migrate --mode check --source /tmp/m0-copy --out /tmp/m0-result，或 --mode dry-run。对应 Run(ctx context.Context, mode, sourceDir, outputDir string) (domain.MigrationReport,error)。源和输出目录必须隔离且不重叠，源只读。check 校验清单并内存预检，dry-run 另写候选 state.json 和映射并回读核对，不启动服务、不发事件。M0 禁止 apply。stdout 与输出目录 report.json 同为 [报告 JSON Schema](migration-report.schema.json) 定义的对象，诊断走 stderr。退出 0 为 ready，2 为有差异，1 为执行错误（go run 会包装非零码，QA 用编译后 CLI）。

sourceDigest 为清单原始字节 SHA-256 小写 hex，batchId 为 m0- 加完整 sourceDigest。同源同版本按 kind、oldId 稳定排序和确定性映射，保留可用 ID，冲突阻断。重跑同批不追加，输出目录异批拒写。旧业务补默认工厂，保留用户、租户、项目、Key 摘要，未知归属列 pending 且隔离不授权。Deployment/Endpoint 仅建历史兼容产线引用，有证据才标混合或分离，缺 QA、输入输出维度或租期不得生成可售保障。保留 SKU、价格版本、已购量、有效价、计量来源、冲正和账单原口径，成本未知不填零，待审批转未发布草稿并审计旧状态。

checks 至少含 manifest、primaryKeys、foreignKeys、counts、bills、orders、balances、usedQuota、objects，分别验证摘要、唯一性、引用归属、逐类数量、逐账单及冲正、逐订单、逐账户余额、逐额度用量、批次引用及文件可读性。expected/actual 用字符串，金额精确十进制。仅全部通过且 pending 为空可 ready。切换前在隔离目录从备份恢复旧版样本，验证登录摘要、历史查询、批次文件和金标账单，再冻结写入补齐增量并复核。失败保留故障副本，恢复旧服务与检查点；已有新交易先导出逐笔核对补录，禁止覆盖新流水。

## QA 入口与验收

合并后从 backend 执行 go test -race -tags=m0 ./acceptance/m0/...，按下表 -run 选择。QA 自备固定时钟、跨厂夹具及 t.TempDir()，浏览器用角色账户，记录版本、环境、traceId、结果和缺陷。入口为约定，冻结提交不含实现。

|用例|验证点|
|---|---|
|TestT17|RoutesWith + Wrap，跨厂、部门、租户、项目、字段的请求详情、导出、SSE、批次下载同策略，多角色不拼范围、deny 优先，撤销后既有订阅失效，生产演示关闭，日志无正文和 Key|
|TestT18|M0 仅验证 price.publish 授权与审计、越权 discount.submit 拒绝、无审批任务；实际价格生效调度后续验收|
|TestT20|store.Open + 四注入点，损坏双快照、截尾、乱序、重复事件、重复 key、重启重试，已提交可恢复，无重复入账、无种子覆盖、失败不报成功|
|TestMigration|旧样本恢复、两模式、报告 schema、双跑一致、未知归属不提权、缺对象及金额差异阻断，源文件逐项摘要不变|

## M0 集成裁定（覆盖冻结阶段的交接说明）

- 生产为默认模式。新目录首次打开时以 `store.OpenWithSeed` 写入单个管理员的口令摘要，随后 Bootstrap。需显式提供 `JWT_SECRET`（至少 32 字节且非开发默认值）和 `BOOTSTRAP_ADMIN_PASSWORD`（至少 12 字节）。首位管理员用户名为 admin，后续重启不会覆盖已保存的口令。仅同时设置 `APP_ENV=development` 与 `ENABLE_DEMO=true` 时启用演示种子、切换与重置。使用独立 DATA_FILE 目录，跨模式拒启。
- 只有旧 state.json 时启动执行内存 check 后非零退出。M0 无 apply。check 不创建输出目录，CLI 从 stdout 输出报告，dry-run 同时写 report.json 和候选文件。已有 manifest.json 时取原始文件字节计算摘要，缺失时以确定性生成的清单编码计算，损坏清单拒绝。
- IdentityState 的 departments、members、grants、audits 及 MigrationReport 的 mappings、pending、checks 在空集合时均编码为 `[]`。Commit 和 Snapshot 的 checksum **不使用 omitempty**，签名前包含显式 `"checksum":""`，无换行。以 Go 类型与 QA 实际断言为准。
- 重放重新鉴权，成功对象只保留当前允许的字段。旧 Key 创建、重置支持可选 Idempotency-Key，回执只保存标识、项目和状态，重放不含明文。停用、轮换、删除同事务记录 KeyRevoked 和审计。失败投递在未提供外部队列时将 consumer/eventId 去重保存在 deliveryFailures，成功重试清除，保留 outbox 待投递项。M0 不启动外部消费服务。
- T18 仅验授权发布、审计、越权折扣拒绝和无审批任务。价格定时生效及折扣执行归 M3。旧推理协议保持流式增量，发送响应头后的落盘失败发 SSE 错误并抑制 [DONE]；未发送响应头时返回 503。
- 字段白名单的最终语义（QA 复测收口）：字段类动作（`request.read`/`usage.read`/`cost.read`/`profit.read`/`bill.read`）授予的 `fields` 为空时表示「无字段可见」，响应仅保留空字段集合并按行过滤，绝不扩大为整动作；其余非字段动作（`export`/`stream`/`department.manage` 等）空 `fields` 仍表示整动作。写动作回执按当前字段白名单过滤，未授权字段不序列化。
