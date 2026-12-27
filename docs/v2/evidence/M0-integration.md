# M0 单机集成验收

2026-12-27 至 28 日，Token 工厂集成 worker，macOS 26.6.2、Apple Silicon、Go 1.24.3、Node v26.14.0、npm 11.21.3。全程使用合成数据及临时目录。没有读写仓库 data/、推送远端或移除工作树。

## 版本与顺序

冻结基线 4f96a5e。按顺序执行 `git merge --no-ff --no-edit <SHA>`。前三步都在下一次合并前通过了下列定向 race 命令。表中计数是 07f84ae 在 backend 加 `-count=1 -json` 复跑的结果，包含顶层测试和子测试，未把无测试文件的包计入跳过。

|合入|合并提交|验证|通过 / 失败 / 跳过|
|---|---|---|---|
|B dafcbd0|3c09830|`go test -race ./internal/store/...`|27 / 0 / 0|
|A d6bab14|a152028|`go test -race ./internal/identity/... ./internal/auth/... ./internal/api/... ./internal/sse/...`|26 / 0 / 0，auth 和 sse 无独立测试|
|C 311d29a|837c8f9|`go test -race ./internal/migration/...`|18 / 0 / 0|
|QA 6ef645c|60613b7|`go test -race -tags=m0 ./acceptance/m0/...`|首轮失败，见下|

初版 QA 含 19 个固定 pendingSkip。实跑另有三个失败，容量基准查找旧快照路径，旧样本恢复与快照往返未关闭第一写者。由 QA 独立调整，集成未修改验收代码。原版回归由 api 的 TestEndToEndClosedLoopAndUpstreamProxy 使用内存 Routes 执行，新目录使用真实 Open、Bootstrap、Wrap 和 RoutesWith。

## 接线与复核

- c344043 在 cmd/server/main.go、internal/api/server.go、worker/worker.go 接入新库、生产种子、身份、CORS 和信号停机。store/disk.go 提供生产专用种子入口，避免最早一条提交含演示凭据。身份事件补齐 traceId 和 payload。69bd920 将旧目录拒写前检查接至 migration.ModeCheck。错误退出提示 check、dry-run、禁止 apply。配置和运行方式见[契约](../contracts/M0-CONTRACTS.md#m0-集成裁定覆盖冻结阶段的交接说明)。
- 453578e 统一 platform、store、identity 的幂等冲突哨兵，修复引导成员和授权缺少首版事件，按当前字段投影回执。api/key_command.go 的停用、轮换和删除使用 CommitState。TestM0ReplayCurrentFields 验证 201、冲突 409、收窄到 id、撤权 403。TestM0KeyOnceAndRevocation 验证创建与轮换只显示一次、旧 Key 401、三个连续撤销事件、完整日志和两代快照均无生成的明文。TestM0KeyReplayAfterRevocation 验证撤权后重试拒绝。
- 453578e、2216c5d 处理 handlers_*、server.go、worker、gateway、metering。业务修改与同一 handler 的审计合并提交，推理计量和请求记录合并提交，提交后才广播。TestM0WriteFailureHTTP 覆盖登录审计、Key 创建、部门创建、非流式推理写失败 503。TestM0StreamingCommitFailure 覆盖已经发送部分流时发错误且无成功终帧。计算适配器独立操作与后续审计仍可能分两次提交，失败返回错误，不保证外部动作回滚。
- 69bd920 的 TestLocalDeliveryQueueRecovery 验证退避耗尽后异常项去重、跨重启保留、成功后清除。TestProductionGuard、TestProductionStartAndRecover、TestLegacyDirectoryReadOnly 分别检查不完整配置拒启、生产无演示种子和旧目录只读。TestIntegrationSecretArtifacts 检查 manifest、两种报告、候选状态与映射。旧 adapterConfig 的 secretKey/accessKey 在候选状态替换为 ***redacted***，V2 持久化副本清空，进程重启后需重新配置。原样备份仍可能含旧凭据，必须受限保存。外部凭据引用服务留后续接入。
- 7410a3d、7920047、07f84ae 处理 App.tsx、api.ts、EnterprisePages.tsx、旧接口演示开关。运行时读取 /healthz 的 demo 状态，Bearer 经请求头订阅 SSE，403 清空页面并重读成员与授权。临时目录真实二进制验证生产及显式开发各启动两次，登录、切换开关、CORS、重启后同键同结果、SIGTERM 正常退出及启动日志无凭据均通过。
- backend 下 `go build -o "$d/m" ./cmd/migrate`，`"$d/m" --mode apply --source "$d/src" --out "$d/out"` 在 mktemp 独立目录退出 1，保留输入 {}，未创建 out。

## 最终定稿（2026-12-28）

QA 追加任务交付 `2039039`（`feat(v2/qa): replace 19 pendingSkip with real M0 acceptance tests + capacity rerun`，基于 `d8b7f8c`，仅 QA 目录与证据文档，未改生产代码）。集成以 `4eae27c`（`Merge commit '2039039…'`）合入 main。最终 main HEAD `4eae27c39083264d2c27cb7b386a5f6d1b896755`，工作区干净，未推送远端、未删工作树、未读写仓库 data/。

### 合并提交清单（4f96a5e..HEAD，共 20 提交）

|合入|合并提交|
|---|---|
|B store `dafcbd0`|`3c09830`|
|A identity `d6bab14`|`a152028`|
|C migration `311d29a`|`837c8f9`|
|QA `6ef645c`|`60613b7`|
|A 补强 + 集成接线 `416618b`|`d8b7f8c`|
|QA 追加 `2039039`|`4eae27c`|

另含非合并接线/证据提交 `c344043`、`453578e`、`7410a3d`、`69bd920`、`2216c5d`、`7920047`、`07f84ae`、`88020be`。

### 最终验证数字（macOS 26.6.2 · Apple Silicon · Go 1.24.3 · Node v26.14.0）

|命令|结果|
|---|---|
|`cd backend && go test ./...`|PASS：5 个含测试包全部 ok；87 通过 / 0 失败 / 0 跳过（73 顶层 + 14 子测试），9 个包无测试文件|
|`go test -race ./...`|PASS：0 失败|
|`go vet ./...`|clean：0 报告|
|`go test -race -tags=m0 ./acceptance/m0/...`|PASS：ok 201.7s；56 叶子 / 0 失败 / 0 跳过 / 0 pending|
|`cd web && npm run build`|PASS：tsc + vite，38 模块，429KB JS / 118KB gzip|

m0 叶子分布：TestT17 17、TestT18 5、TestT20 15 结果、TestMigration 10、TestContract\* 8、TestCapacityBaseline 1 = 56。19 项固定 pendingSkip 全部替换为真实断言，`pending:` 标记 0。

### M0 验收结论（T17 / T18 / T20 / Migration）

- **T17**：跨工厂/租户/项目/字段隔离、deny 优先、多角色不拼范围、SSE 鉴权+逐帧过滤+撤销断开、角色撤销即时 403、幂等重放再鉴权（撤权 403 不建对象、字段收窄回执过滤）、生产 demo 关闭、审计 traceId 无密钥/正文、Key 一次展示不入回执/日志/快照/事件、跨租户批次下载 403。全部通过。
- **T18**：`price.publish` 授权+审计、越权 `discount.submit` 拒绝（422/403+审计 denied）、授权 200 `approvalTask=false`/`execution=deferred-m3`、不得自行越权转授。实际价格生效与折扣执行归 M3。全部通过。
- **T20**：`store.Open` 四注入点、落盘失败不报成功、AfterSync 不确定拒写+重启恢复、损坏双快照/截尾隔离、乱序/重复拒绝、重复 key 回执不回调、重启重放不重复入账、仅全新目录播种、旧目录只读不升级不播种、第二写者拒启。全部通过。
- **Migration**：dry-run 报告 schema、check 只读、候选脱敏、同批重跑逐字节一致、未知归属 pending 不提权、缺对象/外键/金额差异阻断、`sourceDigest=sha256(manifest)`、Run/CLI apply 拒绝且无写入、CLI exit 0/2、旧 state.json 启动只读预检。全部通过。

### 跨组安全收口结论

- 幂等重放：`identity.Service.FilterReplayResult` 按当前授权字段白名单过滤回执；撤权/字段收窄后重放不回吐越权数据（`TestM0ReplayCurrentFields`、`TestM0KeyReplayAfterRevocation`）。Key 明文仅首次响应，`usersWithHash`/`apiKeysWithHash` 隔离深拷贝，回执/事件/快照/审计/日志无明文（`TestM0KeyOnceAndRevocation`、`TestWiredIdentityNoPromptOrKeyInAuditLogs`）。
- 旧 `state.json` `adapterConfig.secretKey` 明文：候选状态替换为 `***redacted***`，V2 持久化副本清空、重启后需重配（`TestIntegrationSecretArtifacts`、`TestSecretRedaction`）。原样备份仍可能含旧凭据，必须受限保存；外部凭据引用服务留后续接入。
- 旧库拒写：`TestLegacyDirectoryReadOnly` 确认只读预检+明确拒写+指向 migrate；`cmd/migrate --mode apply` M0 拒绝（exit 1，无输出写入）。

### 契约修订最终语义（详见 M0-CONTRACTS.md「M0 集成裁定」）

- 空集合数组一律 `[]`（IdentityState 的 departments/members/grants/audits、MigrationReport 的 mappings/pending/checks）。
- `Commit`/`Snapshot` 的 `checksum` **不使用 omitempty**：签名前显式 `"checksum":""`，按 Go json.Marshal 无换行编码，SHA-256 小写 hex；QA 断言与实现一致。
- 字段白名单：字段类动作（request.read/usage.read/cost.read/profit.read/bill.read）空 `fields` 表示「无字段可见」（永不扩大为整动作）；非字段动作空 `fields` 为整动作。
- T18 仅验证授权/审计/拒绝与无审批任务；实际生效定时与折扣执行归 M3。

### 容量复测（引用 B 报告与 QA 独立复测，详情 docs/v2/acceptance/m0/M0-RESULTS.md §3）

- legacy Mutate（对齐 B，无回执）100/1000 提交：日志 5,588,927/55,394,031 B（55.34 KB/提交）、快照 55.3KB、恢复 60.8/462.3ms、heap 654/676KB；与 B 报告（5,589,735/55,402,039 B、79.02/449.6ms）差 <0.1%。
- keyed Commit（真实写路径，累计回执）100/1000：日志 6,144,815/111,263,018 B（60.9→111.2 KB/提交）、快照 66.3→167.1KB、恢复 92.2/891.8ms、heap 745KB→1.22MB——每条 Commit 内嵌全量 Receipts/Outbox/Inbox 索引，呈超线性（约 O(n²)）增长；外推 10k 次约 1.1GB 日志与秒级恢复。**建议 M1 引入日志压缩/检查点截断或索引外置/分段**；M0 演示/单机小规模可接受。

### 未完成项与风险

- 浏览器角色链路人工验收（`web/tests/m0`）待人工跑通，自动化 fixture 不替代真实浏览器。
- M1 容量压缩（见上）为后续里程碑必办。
- 旧备份原样文件明文凭据需受限保存；外部凭据引用服务未接入（后续）。
- 全部提交仅本地 main，未推送远端。
