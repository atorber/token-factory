# M1 单机集成验收（生产批次）

2026-12-28，Token 工厂 M1 集成 worker。macOS 26.6.2、Apple Silicon、Go 1.24.3、Node v26.14.0、npm 11.21.3。全程合成数据与临时目录，未读写仓库 `data/`、未推送远端、未删除 worktree。

## 版本与顺序

冻结基线 `4fc95cb`（`chore(v2): freeze M1 shared contracts`），M0 集成证据见 [M0-integration.md](M0-integration.md)。

**阶段 1（集成接线）**：按 S → Q → P → UI → QA 顺序 `git merge --no-ff --no-edit`，五条 Track 均无冲突；每合一条跑该包定向 race 测试。接线后提交 checkpoint main `58fb793`。

**阶段 2（QA/S 追加收口）**：

|合入|合并提交|内容|
|---|---|---|
|S 追加 `e23b0d9`（`fix(v2/m1-s): emit TrialCostRecorded events`，基于 `de09927`，仅改 `internal/supply/{handlers,helpers,supply_test}.go`）|`13b109b`|补发契约 §5 `TrialCostRecorded{kind,amount,from,to}`（aggregate=delivery，revision 连续；幂等重放不重复发事件），关闭 QA 发现的唯一契约缺口|
|QA 追加 `001e937`（`feat(v2/qa): M1 business-rule acceptance tests`，基于 `58fb793`，仅 QA 目录/证据）|`a9a3bc5`|真实黑盒 `TestT02/T03/T04/T05/TestR1/TestRelease` + M1 写路径横切，0 永久 skip|

合并列表（`4fc95cb..HEAD` 共 7 个合并提交 + 非合并接线/证据提交）：

|合入|合并提交|
|---|---|
|S `de09927`|`15f663d`|
|Q `bf072c0`|`5929fc2`|
|P `7b12cbe`|`df6f2c2`|
|UI `fc8fbc7`|`444db96`|
|QA `cdfb8c0`|`daeddfa`|
|集成接线|`58fb793`|
|S 追加 `e23b0d9`|`13b109b`|
|QA 追加 `001e937`|`a9a3bc5`|

最终 main HEAD `a9a3bc543b5a75c9dd9a6071e5649f9aa7f70018`，工作树干净。

## 接线与复核

- **`internal/identity/roles.go`**：在 `roleActions` 补齐 M1-CONTRACTS §4.4 七个新读动作映射——`planner +{offer.read,demand.read,charge.read,capacity.read}`、`finance +{charge.read}`、`engineer +{recipe.read,baseline.read}`、`qa +{recipe.read,baseline.read}`、`ops +{line.read,capacity.read}`、`dispatcher +{line.read}`。均为非字段类整对象读动作（`fields` 空即整动作），**未**加入 `legacyReadActions`（M1 属 /api/v2 面）与 `fieldBearingActions`（M0 字段白名单语义不变）。T17/T18 权限回归未受影响。
- **`internal/identity/service.go`**：导出只读 `SubjectFromRequest(*http.Request)(string,bool)`，复用共享 JWT manager，供 P/capacity 的 `WithSubjectResolver` 绑定；未接线时各模块默认 fail-closed（401）。
- **`cmd/server/main.go`**：装配 `compute.NewMarketplace(compute.Config{})`（空报价目录、真实时钟，默认不依赖任何外部服务）与 `production.NewMockRuntime(UTC 时钟)`；构造 `supply.New(st, svc, mkt, WithAuthenticator(mgr))`、`quality.New(st, svc, WithAuthManager(mgr))`、`production.New(st, svc, rt, WithSubjectResolver(svc.SubjectFromRequest))`、`capacity.New(st, svc, WithSubjectResolver(svc.SubjectFromRequest))`，全部 `Register` 插入 `svc.Wrap(srv.RoutesWith(...))` 之内，CORS 头、错误传播、`Idempotency-Key`/`If-Match` 与写路径审计/幂等/重放由统一 HTTP 壳与 `CommitM1` 收口。

## 最终验证数字

|命令|结果|
|---|---|
|`cd backend && go build ./...`|PASS（无输出）|
|`go vet ./...`|clean：0 报告|
|`go test -count=1 ./...`|PASS：12 个含测试包全部 ok、0 失败|
|`go test -race -count=1 ./...`|PASS：0 失败|
|`go test -race -tags=m0 ./acceptance/m0/...`|ok（0 失败/0 跳过；本轮缓存，与阶段 1 新鲜 `201.5s` 一致——阶段 2 仅改 supply/acceptance/m1/docs，均不被 m0 引用）|
|`go test -race -tags=m1 -count=1 ./acceptance/m1/...`|ok `339.0s`；**49 叶子 / 0 失败 / 0 跳过 / 0 pending**|
|`cd web && npm run build`|PASS：tsc + vite，46 模块，486.8KB JS / 132.2KB gzip|

M1 叶子分布（与 QA 报告一致）：冻结面 23（`TestM1CommitReplayAndConflict` 1、`TestM1CommitM1PersistsAcrossReopen` 1、`TestM1EventAndAuditSameCommit` 1、`TestM1StateEmptyCollectionsMarshal` 1、`TestM1SensitiveFieldGuardReceipts` 16、`TestM1SensitiveFieldGuardEvents` 1、`TestM1SensitiveFieldGuardOperation` 1、`TestM1CapacityBaseline` 1）+ 业务 26（`TestT02` 1、`TestT03` 1、`TestT03BaselineUsable` 5、`TestT04MixedPreheatRollback` 1、`TestT04SplitScaleAndCommission` 1、`TestT05` 4、`TestR1` 5、`TestR1BaselineDedup` 1、`TestReleaseDelivery` 1、`TestReleaseLine` 1、`TestWritePath*` 5）。

M0 回归叶子口径说明：M0 证据记录 56（用「结果」口径，含 `TestT20` 一个中间层子测试）；本轮独立 `test2json` 真叶子为 55（9 顶层 + 46 子测试叶子，`TestT20` 一项子测试被其子测试取代）。两口径均 **0 失败 / 0 跳过**。

## M1 验收结论（T02–T05 / R1 / Release / 写路径横切，全部真实断言）

- **TestT02**（供应/试租）：首选 A100 部分交付两批各 4 卡；替代机型 B200 仅报 `alternatives`、`offerId` 不自动改；逐批 `acceptedCards`/`billFrom`（+1h 滞后）正确；待测量机 `TrialRentCost.kind=trial` 可查（`rate×cards` 十进制精确）；`SetCertified` 后 `billTo` 从 +24h 重算为 +720h、charge kind → `rent`；8/12 → `partiallyDelivered`。
- **TestT03**（配方/QA）：换精度 fp16→int8 后旧基线自动 `retired`（`retireReason` 含 precision）→ 不可直接投产；新 `BaselineRun` 含 `inputTps/hitTps/outputTps` 与目标/实测命中率；`TestT03BaselineUsable` 钉死 precision/machine/engine/topology 四维切换均拒绝。
- **TestT04**（产线）：混合线预热失败回收本次增量（修订 retired、groups/instances/allocations 回退、线回 planned、`LinePreheatFailed` 事件）；分离线 D 扩容 1→3 保留 P；`commission` 后容量供给更新。
- **TestT05**（容量联合瓶颈）：KV 饱和→`bottleneck=kv`、可售 min=150；D 不健康→`bottleneck=d`、可售 0/0；健康分离→`bottleneck=d`；混合整组联合点不重复扣减。
- **TestR1**（计量规则）：`0≤H≤I`、零输入无样本、同一窗口可行点/不可跨场拼接、保守同点覆盖、规模外推整组不重复乘副本、基线组去重。
- **TestRelease**：交付释放回执 + `ResourceReleased`（payload 含 `releaseReceipt`）+ release 费用行 + 需求单 released；产线释放回执 + 卡数回收 + 状态 offline。
- **TestWritePath\***：401/403、跨边界隔离（limited 仅 demand.submit 可写不可读）、`Idempotency-Key` 回放/409、`If-Match` 409、审计事件同提交、HTTP 面敏感字段守卫、幂等重放按当前权限（撤权后同键重放 403）。

## Track 契约偏差裁定

- **S：`TrialCostRecorded` 事件**——QA 首轮判定为契约缺口，S 以 `e23b0d9` 补发 `TrialCostRecorded{kind,amount,from,to}`（aggregate=delivery，revision 连续，幂等重放不重复 emit）。缺口已关闭，`supply_test.go` 断言通过，m1 验收 0 失败。
- **S：替代机型「确认后变更需求单」无写端点**——契约 §4.1 未定义确认路径；S 按契约仅在需求单报告 `alternatives`、绝不自动改 `offerId`。**裁定：契约语义如此，属范围内，非缺陷。**
- **P：`rollback` 无专用事件类型、`/operations/{id}` 未实现**——契约 §5 事件表无 rollback 事件，§4.3 已注明 M1 采用同步写命令 + worker 推进 task 状态，任务状态经 `MockRuntime.Tasks`/产线状态观察。**裁定：符合契约「同步写命令」裁定，属范围内，非缺陷。**
- **P：完整预留/抢占/分片锁定（R2 全量）**——契约明确留 M2，非 M1 缺陷。
- **Q：新读动作**——已由集成在 `identity/roles.go` 补齐（见上）。

## 容量风险与 M2 建议

QA 复测（`58fb793`，store 未改，空 `m1` 信封 267 B）：keyed Commit 仍超线性（100/1000 提交日志 6.23MB/117.5MB，每提交 61.8KB→117.5KB，快照 67.8KB→179.4KB，冷启恢复 57.8/964.6ms）；`CommitM1` 每提交追加 1 Offer 亦随 N 增长（1000 提交日志 207.5MB、每提交 207.5KB、快照 359.3KB、恢复 1.61s）。外推 10k 次约 1.2GB 日志与秒级恢复。

**裁定**：M1 本批不做日志压缩/检查点截断/索引外置（工程量超范围，会破坏冻结的 store 序列化与 M0 回退边界）；明确记录该风险，M2 契约将新增 **M2-E 平台容量治理**项，涵盖 receipts/outbox/inbox 与大集合索引外置/分段、达阈值 compaction 与快照截断，作为 M2 交付前容灾必办。

## 剩余人工项

- `web/tests/m1` 浏览器角色链路：M1-UI 已接入 nav/App/api 并按 §4.4 读动作 grant 显隐页面；真实浏览器按 planner/engineer/qa/ops 角色跑通仍待人工（自动化夹具不替代真实浏览器），需保存操作轨迹/请求号/决策版本。
- 实机 P/D 性能、真实底座租赁、语义路由、审批流均不在 M1（契约已明确）。