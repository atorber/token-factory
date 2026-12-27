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
