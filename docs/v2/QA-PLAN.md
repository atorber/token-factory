# Token 工厂 V2.0 · QA 总计划与验收体系

版本 1.0 · 2026-12-27 · QA / 验收测试负责人维护。本文定义独立、可重复、隔离数据的验收与回归体系，先交付 M0 计划与基线证据，后续随 M0–M5 各批补充。基线冻结提交 `4f96a5e`（含 M0 共享契约），契约全文见 [contracts/M0-CONTRACTS.md](contracts/M0-CONTRACTS.md)。

> 阅读顺序：本计划 → [evidence/M0-baseline-regression.md](evidence/M0-baseline-regression.md)（旧版基线回归）→ [evidence/M0-v2-contract.md](evidence/M0-v2-contract.md)（V2 契约验收证据）→ [acceptance/m0/README.md](acceptance/m0/README.md)（M0 验收入口与 pending 矩阵）。

## 1. 目的与范围

- 建立与生产实现解耦的验收层：黑盒优先，只读写临时目录 / 内存 / 脱敏夹具，**绝不触碰仓库 `data/`**。
- 对每个验收条目 T01–T20 给出可执行的触发输入、预期证据、自动化/手动方式与夹具依赖，并映射到交付批次 M0–M5。
- 定义回归范围与证据规范，保证「每阶段可复跑、可追溯、可区分自动化证据与待人工验收项」。

验收结论分为三类：**通过**（自动化断言通过）、**待人工验收**（浏览器/压测/真实上游需人工记录）、**pending**（实现未合并，测试以 skip 明确标记）。

## 2. 验收体系与原则

1. **独立**：验收代码只放 `backend/acceptance/m0/`、`web/tests/m0/`、`docs/v2/acceptance/m0/`、`qa/`，不修改生产实现代码。
2. **可重复**：固定时钟、已知供应报价、可重复 QA 样本、金标账单；所有断言确定性，禁止依赖随机数/墙钟若不下沉注入。
3. **隔离数据**：所有测试跑在 `t.TempDir()` 或内存；服务器测试覆盖 `DATA_FILE` / `OBJECT_DIR` 等价隔离配置；源 `data/` 只读备份或复制到临时目录，不隐式升级、不播种、不改写。
4. **可追溯**：每条证据附带 commit、环境、traceId、通过/失败计数与日志路径。

## 3. 测试隔离策略

| 项 | 约定 |
|---|---|
| 固定时钟 | 引用合同的跨午夜/时窗规则（T07/T13）需注入 clock；M0 无时钟依赖，后续规则体现在 QA 夹具 `qa/fixtures/clock` |
| 已知供应报价 | 沿用 seed 的 AdapterConfig + `compute.MockProvider`，报价以文档固定值断言（M1 起） |
| 可重复 QA 样本 | 确定性 input/output 比样本（M1 基线矩阵），预置在 `qa/fixtures/samples` |
| 金标账单 | T13 金额 `0.0248`、T14 应收 `108,000` 等以第四册算例为金标（M3/M4 起） |
| 数据目录 | 一律 `t.TempDir()` / `/tmp` 独立副本；跑服务用 `DATA_FILE`/`OBJECT_DIR` 指向副本 |
| 并发 | 统一 `go test -race -tags=m0 ./acceptance/m0/...`；旧版基线 `go test -race ./...` |
| 源 data/ | 只读副本或复制临时目录，禁止改动；证据记录源与副本校验和（sha256） |

## 4. 目录与运行入口

```
backend/acceptance/m0/    Go 黑盒验收（//go:build m0）
backend/acceptance/m1/    Go 黑盒验收（//go:build m1；业务用例依赖集成，随 checkpoint 落盘定稿）
web/tests/m0/             浏览器角色链路 E2E 计划与脚本（重构建，按需跑）
web/tests/m1/             浏览器角色链路 E2E（M1-UI，待人工）
docs/v2/acceptance/m0/    验收范围、证据索引、pending 矩阵
docs/v2/acceptance/m1/    验收范围、证据索引、集成阻塞矩阵
docs/v2/evidence/         基线回归与 V2 契约证据（旧版/V2 分册）
qa/scripts/               可复跑脚本（基线冒烟、容量基准）
```

- 合并后入口：`cd backend && go test -race -tags=m0 ./acceptance/m0/...`
- 选择用例：`-run 'TestT17|TestT18|TestT20|TestMigration'`
- 旧版基线（每次回归必跑）：`cd backend && go test ./... && go test -race ./...`

## 5. T01–T20 → M0–M5 逐条映射

批次取 [06 交付分册](06-delivery.md)「实施批次」，夹具见第 3 节。T18 范围按架构评审调整（见 5.18）。

| ID / 需求 | 批次 | 验收输入 | 预期证据 | 自动化/手动 | 测试夹具 |
|---|---|---|---|---|---|
| T01 P01/P06 | M2 | 独立 `(50k,10k)`、比例 `5:1`、`10×(5k,1k)` 三种商务规格 | 三份生成相同双维需求，保留原规格 | 自动化 | 已知供应报价、固定时钟 |
| T02 P02 | M1 | 首选机型部分交付；底座报无基线替代机型 | 待测量不入可售，试租成本可查，认证后重算交期 | 自动化 | compute.MockProvider、可重复样本 |
| T03 P03 | M1 | 同模型换精度/机型/引擎 | 旧基线不可投产，新报告含输入/命中/输出 | 自动化 | 配方与基线夹具 |
| T04 P04 | M1 | 混合线预热失败；分离线仅 D 扩容 | 前者回收增量，后者保留 P，联合验收后更新供给 | 自动化 | runtime 适配器 Mock |
| T05 P04 | M1 | KV 传输饱和 / D 不健康 | 产能以联合瓶颈为准，无法仅凭 P 峰值新增保障 | 自动化 | 联测样本 |
| T06 P06 | M2 | 两个 SKU 并发争抢最后一个可售单元 | 只成功一次；同键重放返回原结果，失败无部分占用 | 自动化（`-race`） | 幂等键夹具 |
| T07 P06 | M2 | 相邻窗口 + 跨维护窗口锁定 | 首尾相接不冲突，维护缺口返回具体时段 | 自动化 | 固定时钟、日历 |
| T08 P02/P08 | M2 | 输入 50k，命中率 70%→40% | 未命中升至 30k，记录偏差与保供动作，无风险附加费/保障下调 | 自动化 | 金标情景、可重复样本 |
| T09 P05/P08 | M3 | 指定模型失效，智能商品仍有候选 | 指定请求不换模型；智能请求可切换并记录依据 | 自动化 | 路由回放夹具 |
| T10 P08 | M3 | 保障客户回流，借用任务在途 | 时限内收回；无法及时收回禁止借用 | 自动化 | 调度决策版本 |
| T11 P07/P09 | M3 | 流式输出部分后中断，重放事件 | 不重复输出/扣费，未知用量挂账，成本追至尝试 | 自动化 | 流式故障注入 |
| T12 P07 | M3 | 批量重启、重试失败行、取消余行 | 成功行不重复生产，已完成费用保留，按权限下载 | 自动化 | 批量检查点夹具 |
| T13 P05/P09 | M3 | 20k/12k/5k 跨午夜调用 | 谷时八折金额 `0.0248`，跨段保持受理价，固定价不叠折 | 自动化 | 固定时钟、金标账单 |
| T14 P09 | M4 | 两商品共用 100k 保底，净消费 65k + 保障费 8k | 补差 35k、应收 108k；再关账无新增补差 | 自动化 | 金标账单 |
| T15 P10 | M4 | 导入 300 元可分费用，权重 2:1，重复导入同单据 | 分摊 200/100，重复导入无新增，汇总与底座一致 | 自动化 | 金标费用 |
| T16 P10 | M4 | 零产量、P/D 跨机型、失败重试、销售调岗 | 闲置保留、机型分摊不重复、历史销售归属可查 | 自动化 | 多维损益夹具 |
| T17 P11 | **M0** | 跨工厂/部门/租户/项目/字段请求详情、导出、SSE、批次下载同策略 | 越权均拒绝；多角色不拼范围、deny 优先；撤销后既有订阅失效；生产演示关闭；日志无正文与 Key | 自动化 + 待人工（浏览器角色链路） | 身份/部门夹具、`identity.New` |
| T18 P11 | **M0**（仅权限底座） | 授权人 `price.publish`；越权人 `discount.submit` | 前者鉴权通过+审计留痕；后者拒绝且无审批任务。**实际定时生效与折扣执行 → M3** | 自动化 | 角色 grant 夹具 |
| T19 P07/P09 | M5 | 开放用户充值调用、内部成本中心消费、企业月结 | 账户独立，内部收入合并抵消，三渠道可追踪 | 自动化 + 待人工 | 三类客户夹具 |
| T20 全域 | **M0** | `store.Open` + 四注入点；损坏双快照、截尾、乱序、重复事件、重复 key、重启重试 | 已提交可恢复、无重复入账、无种子覆盖、失败不报成功 | 自动化 | `platform.FaultHook`、断电点子进程 |

### 5.17 T17 的 M0 可测拆分

- **旧版基线可测（见 M0 基线证据）**：租户级越权查询拒绝；运营路由对企业角色 403；Key 关闭/撤销后 `/v1/*` 立即 401；审计含 traceId；日志/审计无明文 Key 与提示词正文。
- **M0 落地后已实现并验证（`d8b7f8c`，见 M0-RESULTS）**：工厂/部门/字段级隔离、deny 优先、多角色不拼范围、legacy 行级归属/字段过滤、SSE 逐事件复核与撤销断开、批次下载归属校验（同租户 200/跨租户 403/无 export 403）、角色撤销即时生效、生产模式关闭演示身份、重放重新鉴权+字段收窄过滤。**pending 剩余：0**。
- **T17 证据**：Go 断言（自动化，17/17 通过）+ 浏览器按角色跑链路截图/操作轨迹（待人工，`web/tests/m0/`）。

### 5.18 T18 范围调整（架构评审）

M0 只记**权限子项**：授权人员经真实价格写路由 `price.publish` 鉴权通过并写入 identity 审计（actor/reason/before/after/traceId）；折扣入口 `POST /api/v1/pricing/discounts` 对越权 `discount.submit` 返回 403 + 审计 `decision=denied/approvalTask=false`，授权销售返回 200 `approvalTask=false/execution=deferred-m3`；不产生审批任务。**实际价格定时生效与折扣执行 → M3 验收**。已落地并验证（TestT18 5/5 通过）。

## 6. M0 验收清单（TestT17 / TestT18 / TestT20 / TestMigration）

| 入口 | M0 验证点 | 现状（基线 main `d8b7f8c`） |
|---|---|---|
| `TestT17` | `RoutesWith` + `Wrap`；跨厂/部门/租户/项目/字段的请求详情、导出、SSE、批次下载同策略；多角色不拼范围、deny 优先；撤销后既有订阅失效；生产演示关闭；日志无正文与 Key | **17/17 通过**（全部真实断言） |
| `TestT18` | `price.publish` 授权与审计；越权 `discount.submit` 拒绝；无审批任务；定时生效/折扣执行留 M3 | **5/5 通过** |
| `TestT20` | `store.Open` + 四注入点（beforeAppend/beforeSync/afterSync/beforeRename）；损坏双快照、截尾、乱序、重复事件、重复 key、重启重试、已提交可恢复、无重复入账、无种子覆盖、失败不报成功 | **13/13 通过** |
| `TestMigration` | 旧样本恢复、check/dry-run 两模式、报告 schema、双跑一致、未知归属不提权、缺对象及金额差异阻断、源摘要不变 | **10/10 通过** |

**pending 剩余：0**（原 19 项固定 pendingSkip 已全部替换为真实断言，`skip=0`；`go test -race -tags=m0 ./acceptance/m0/...` 叶子用例 56 通过 / 0 失败 / 0 跳过）。完整证据见 [acceptance/m0/M0-RESULTS.md](acceptance/m0/M0-RESULTS.md)。

## 6.1 M1 验收清单（T02–T05 · TestR1 · TestRelease）

M1（生产批次）基线冻结在 main `4fc95cb`，契约全文见 [contracts/M1-CONTRACTS.md](contracts/M1-CONTRACTS.md)。M1 验收沿用 M0 体系：独立黑盒、`t.TempDir()` 隔离数据、脱敏夹具、`//go:build m1` 构建标签、写路径鉴权/幂等/事件审计同提交/敏感字段守卫与 M0 同口径。**M0 回归为必跑**（本节 6.1.4）。

### 6.1.1 用例 → 验收映射与所需夹具

| 用例（M1-CONTRACTS §6） | 需求 | 验收输入（夹具） | 预期证据 | 自动化/手动 |
|---|---|---|---|---|
| **TestT02** | P02 首选机型部分交付 + 底座报无基线替代机型 | Mock `ComputeMarketplace.QueryOffers` 返回首选 `A100` 与无基线替代（`H200`）；`SubmitDemand` 分两批交付（`acceptedCards` 逐批 4/4，`billFrom` 滞后于验收） | 待测量不入可售、试租成本（`TrialRentCost.kind=trial`）可查、底座未认证替代机型只进试租不自动改需求单、认证后重算交期；逐批 `acceptedCards`/`billFrom` 正确 | 自动化 |
| **TestT03** | P03 同模型切换精度/机型/引擎 | 配方 `RecipeVersion` 换 `precision`/`machine`/`engineDigest` 后新建 `BaselineRun`（固定 inputTps/hitTps/outputTps 样本） | 旧基线不可直接投产（`retireReason` 判定），新报告含 `inputTps`/`hitTps`/`outputTps` 与 `targetHitRatio`/`measuredHitRatio` | 自动化 |
| **TestT04** | P04 混合线预热失败、分离线仅 D 扩容 | Mock `RuntimeAdapter` 注入 `preheat` 失败；分离线 `lines/{id}/scale` 仅 `d` 组 | 混合预热失败回收本次增量分配；分离线 D 扩容保留 P；联合验收（`commission`）后更新供给（`CapacitySnapshot`） | 自动化 |
| **TestT05** | P04 KV 传输饱和 / D 不健康 | Mock `RuntimeAdapter.Inspect` 返回 `kv` 饱和/D `unhealthy` | 产能以联合瓶颈 `bottleneck=p|d|kv` 为准（`min(P,D,KV)`），不能仅凭 P 峰值新增保障/可售 | 自动化 |
| **TestR1** | R1 计量与 QA 基线 | 确定性 input/hit/output 样本（含零输入、跨窗口、整组基线） | `0≤H≤I`、零输入「无样本」、同一压测窗口可行点、不可跨场拼接、保守同点覆盖、规模外推（整组基线不重复乘副本）、基线组去重 | 自动化 |
| **TestRelease** | 资源释放与独立扩缩容 | Mock `RuntimeAdapter` 释放回执 + 卡数台账 | 资源释放回执（`releaseReceipt`）、卡数回收、独立扩缩容（D 扩容不动 P） | 自动化 |
| **TestM1\*** | M1 写路径横切（冻结面） | `store.CommitM1`/`ReadM1` + `store.guard` | Idempotency-Key/If-Match 幂等重放与重放冲突；审计与事件同提交；payload 敏感字段守卫（裸 `input`/`output`/`key`/`token`/`prompt` 等被拒、复合名 `inputTps`/`outputTps`/`hitTps` 通过）；`M1State` 空集合 `[]`；容量复测 | 自动化 |

### 6.1.2 夹具与隔离（沿用 M0，叠加 M1 注入点）

| 夹具 | 实现（M1-S/Q/P 提供，QA 引用） |
|---|---|
| 固定时钟 | 契约跨窗口/交期规则需注入 clock；M1 交期/计费起点（`billFrom`）以固定 UTC 时间断言 |
| 已知供应报价 | Mock `ComputeMarketplace.QueryOffers` 返回文档固定报价（`rate`/`billFrom`/`billTo`/`region`/`machine`） |
| 可重复 QA 样本 | 确定性 `FeasiblePoint`/`JointPoint` 样本（`inputTps`/`hitTps`/`outputTps`/`kvThroughputTps`），金标命中率 |
| 部分交付 / 替代机型 | Mock `ComputeMarketplace` 配一需求多批次（逐批 `acceptedCards`）、首选不可用报替代 `offerId`、`billFrom` 滞后 |
| 预热失败 / KV 饱和 / D 不健康 | Mock `RuntimeAdapter` 配 `preheat` 失败、`Inspect` 返回 KV 饱和与 D `unhealthy` |
| 数据目录 | 一律 `t.TempDir()`；跑服务用 `DATA_FILE`/`OBJECT_DIR` 指向副本；源 `data/` 只读不写 |
| 并发 | `go test -race -tags=m1 ./acceptance/m1/...`；冻结面回归另跑 `go test -race ./...` |

### 6.1.3 运行入口

```
cd backend
go test -race -tags=m1 ./acceptance/m1/...                                 # M1 全量（含冻结面 + 容量）
go test -race -tags=m1 ./acceptance/m1/... -run 'TestT02|TestT03|TestT04|TestT05|TestR1|TestRelease'
go test -tags=m1 ./acceptance/m1/... -run TestM1CapacityBaseline -v         # 容量数字（非 -race 数值）
```

冻结面测试（`TestM1*`：幂等/事件审计同提交/敏感字段守卫/`M1State` 空集合/容量）随 M1 契约冻结即可运行；业务用例（`TestT02–T05`/`TestR1`/`TestRelease`）依赖 M1-S/Q/P 合并，集成 checkpoint 就绪后同步复跑定稿（`docs/v2/acceptance/m1/` 记录阻塞项，不以 skip 占位）。

### 6.1.4 M1 及 M0 回归（必跑，任何一批失败即阻断）

```
cd backend
go test ./... && go test -race ./...          # 旧版基线（默认，含 accept m0/m1 排除）
go test -race -tags=m0 ./acceptance/m0/...    # M0 验收 56 项
go test -race -tags=m1 ./acceptance/m1/...    # M1 验收
```

---

## 6.2 M2 验收清单（T01/T06/T07/T08 · TestR2 · TestContract · TestCapacity(M2-E)）

M2（经营批次）契约冻结在 main `9be7cb8`（含 §6 容量契约与 `CapacityLocker` 补充），契约全文见 [contracts/M2-CONTRACTS.md](contracts/M2-CONTRACTS.md)。M2 验收沿用 M0/M1 体系：独立黑盒、`t.TempDir()` 隔离数据、脱敏夹具、`//go:build m2` 构建标签、写路径鉴权/幂等/事件审计同提交/敏感字段守卫与 M0/M1 同口径。**M0/M1 回归为必跑**（§6.2.4）。

与 M1 相同，M2 也分两阶段，均真实断言、**0 永久 skip**：

1. **冻结面（`9be7cb8` 即可跑）**：`CommitM2`/`ReadM2` 幂等重放与冲突、事件+审计+权益+跨 SKU 锁定同一次提交、敏感字段守卫（裸 `input`/`output`/`key`/`token` 等被拒，复合 `inputTps`/`outputTps`/`hitTps`/`ioRatio`/`missTps*` 通过）、`M2State` 19 集合空数组 `[]`、容量复测。
2. **业务用例（commerce/planning/M2-E 集成 checkpoint 就绪后）**：`TestT01/T06/T07/T08/TestR2/TestContract/TestCapacity` 与横切，随集成 SHA 同步复跑定稿；未合入处报告阻塞，不以 skip 占位。

### 6.2.1 用例 → 验收映射与所需夹具

| 用例（M2-CONTRACTS §6） | 需求 | 验收输入（夹具） | 预期证据 | 自动化/手动 |
|---|---|---|---|---|
| **TestT01** | P01/P06 需求标准化与报价模拟 | 三规格：独立 `(50k,10k)`、比例 `5:1`、`10×(5k,1k)`；工作日 09:00–18:00、`burstRatio=0.20` | 三者标准化生成相同双维 `(50,000,10,000)`，保留 `source` 原始规格与 `spec.derivation/ruleVersion`；报价三缓存情景（经济/保守/压力）交期/成本/毛利/缺口，模拟只读不落态不占产能；缺必填条款（时窗/规格/价格版本/保底/SLA）禁止正式生效（422/`CAPACITY_CONFLICT`） | 自动化 | 已知供应报价、固定时钟 |
| **TestT06** | P06 跨 SKU 并发争抢 + 原子锁定时窗 | 两个 SKU 并发争同一物理线最后一个可售单元；同键重放；单一窗口缺口 | 只成功一次（`-race` 下成立）；同键幂等返回原结果；失败无部分占用；全部时窗成功才整体生效；相同负载按比例分片、混合线不可拼 P/D、分离线 P/D/KV 联合约束 | 自动化（`-race`） | 幂等键夹具、跨 SKU 并发栅 |
| **TestT07** | P06 相邻窗口与维护 | 相邻 `[a,b)`+`[b,c)`；跨维护窗口锁定 | 首尾相接不冲突；跨维护返回具体 `start/end/required/available/shortfall` 与瓶颈/待补量；维护缺口不被锁定覆盖 | 自动化 | 固定时钟、日历、维护窗口夹具 |
| **TestT08** | P02/P08/R3 低命中压力 | 输入 50k，命中率 70%→40% | 未命中 15k→30k t/s；额外成本工厂承担、无风险附加费/保障不下调/不追溯改价；偏差（`LowHitStress`/`ensureAction`/阈值/样本口径）可查；成本基于 M1 实测基线/可行点不重复放大 | 自动化 | 金标情景、M1 基线/offer 已知报价、可重复样本 |
| **TestR2** | R2 唯一产能写入口 | `Reserve`/`Move`/`Release` + 版本/幂等 | 唯一写入口；`If-Match` 校验；`Move` 整套迁移失败保留旧分配；`Release` 释放回 `idle`；智能保留稀缺候选；合同激活/续约/变更/终止释放 | 自动化 | 分片/迁移夹具、版本号 |
| **TestContract** | 合同版本/签署/开通/续约/变更/终止/项目开通 | 合同样本 + 服务项 + 权益 | 版本追加不可变；签署；开通（权益+锁定号）一次返回 `{entitlements,reservationIds,version}`；续约仅新增时段；变更先验后换失败保旧；终止释放；项目开通与权益额度 | 自动化 | 合同/服务项/保底组样本 |
| **TestCapacity / M2-E** | 容量目标与恢复（§6.3） | keyed Commit 与追加 Offer（`CommitM1`）、`CommitM2` 追加 M2 集合 | 1000/5000 日志/索引/快照/备份全量磁盘 + 提交耗时 + 恢复耗时对比 M0/M1 基线；截断/压缩各崩溃窗口与旧检查点回退不丢已确认提交、幂等回执、待投递 outbox；压缩后 M0/M1 恢复/损坏/旧库只读语义一致 | 自动化（非 `-race` 数字） | `platform.FaultHook` 四注入点、断电点子进程 |
| **横切** | 权限/隔离/审计/事件/幂等重放/敏感字段守卫 | 角色矩阵（sales/commerce/ops/planner/tenant_admin/admin） | 越权 403、跨边界隔离、成本/毛利字段隐藏、admin 无隐式财务权；审计与事件同提交；幂等重放按当前权限+字段过滤；敏感字段守卫（裸 `input`/`output`/`key`/`token` 被拒） | 自动化 | 身份/角色 grant 夹具 |

架构评审补项（必验，映射到冻结面与业务面）：**合同、权益与跨 SKU 产能锁定同一次 `CommitM2`**（单条日志/回执与状态一致，冻结面 `TestM2EventAndAuditSameCommit` 先验证 store 层，业务面 `TestT06`/`TestContract` 验证 HTTP 层）；**任一时窗冲突无部分开通**（无合同生效/权益/锁定/分片残留）；**低缓存命中不降低已承诺保障、不增加风险附加费、不追溯改价**（`TestT08`）。

### 6.2.2 夹具与隔离（沿用 M0/M1，叠加 M2 注入点）

| 夹具 | 实现（M2-B/P/E 提供或 QA 自建，QA 引用） |
|---|---|
| 固定时钟 | 注入 clock；合同/维护/低命中时窗与交期起点以固定 UTC 断言（`2026-01-01T00:00:00Z` 起，工作日 09:00–18:00） |
| 已知供应报价 | 复用 M1 `compute.Marketplace`/offer 报价夹具；M1 lines/capacity/baselines/offers 作为 `planning.WithM1Store` 读侧输入 |
| M2 商务样本 | 客户/商机/需求（三规格）/价格基础/合同版本/服务项/保底组/项目样本，金额十进制字符串 |
| 跨 SKU 并发 | 两条 SKU 同物理线、同窗口；`sync.WaitGroup`+`-race` 栅 |
| 维护窗口 | `MaintenanceWindow` 夹具跨锁定窗口 |
| 低命中 70%→40% | 金标 `LowHitStress` 样本 + M1 实测基线/可行点 `costBaselinePoint` |
| 崩溃窗口 / 截断 / 压缩 | `platform.FaultHook`（beforeAppend/beforeSync/afterSync/beforeRename）+ 断电点子进程（M2-E 合入后） |
| 数据目录 | 一律 `t.TempDir()`；源 `data/` 只读不写；`DATA_FILE`/`OBJECT_DIR` 指向副本 |
| 并发 | `go test -race -tags=m2 ./acceptance/m2/...`；冻结面回归另跑 `go test -race ./...` |

### 6.2.3 运行入口

```
cd backend
go test -race -tags=m2 ./acceptance/m2/...                                    # M2 全量（冻结面 + 业务 + 容量）
go test -race -tags=m2 ./acceptance/m2/... -run 'TestT01|TestT06|TestT07|TestT08|TestR2|TestContract|TestCapacity'
go test -race -tags=m2 ./acceptance/m2/... -run 'TestM2'                       # 仅冻结面（CommitM2/守卫/空集合/事件审计同提交）
go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v            # 容量数值（非 -race）
M2_QA_HEAVY=1 go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v  # 5000 次（M2-E 落地后默认）
```

容量入口函数名与 §6 契约 `TestM2CapacityBaseline` 一致（M1 同款命名）；截断/压缩崩溃窗口用例由 `internal/store` 的 `TestCompactionCrashSafe`/`TestCompaction*`/`TestM2ECompactionSubQuadratic` 覆盖（E 提供，QA 复跑），`-run TestCapacity` 可筛 M2-E 语义用例、`-run TestM2Capacity` 筛容量数字。业务用例（`TestT01/T06/T07/T08/TestR2/TestContract/TestCross*`）随集成 checkpoint `0b9cbbf` 合并后已免除 `m2tracks` 附加标签、默认随 `-tags=m2` 编译，全部真实断言 0 跳过。

### 6.2.4 M2 及 M0/M1 回归（必跑，任何一批失败即阻断）

```
cd backend
go test ./... && go test -race ./...          # 旧版基线（默认）
go test -race -tags=m0 ./acceptance/m0/...    # M0 验收 56 项
go test -race -tags=m1 ./acceptance/m1/...    # M1 验收 49 项（冻结面 + 业务）
go test -race -tags=m2 ./acceptance/m2/...    # M2 验收
```

---

## 6.3 M3 验收清单（T09–T13/T18/T19 · TestR4/TestR5 · 写路径 · M2 跨阶段收口 D1/D2）

M3（交付批次）契约冻结在 main `2cceaa4`，契约全文见 [contracts/M3-CONTRACTS.md](contracts/M3-CONTRACTS.md)。M3 验收沿用 M0/M1/M2 体系：独立黑盒、`t.TempDir()` 隔离数据、脱敏夹具、`//go:build m3` 构建标签、写路径鉴权/幂等/事件审计同提交/敏感字段守卫与 M0/M1/M2 同口径。**M0/M1/M2 回归为必跑**（§6.3.4）。

与 M2 相同，M3 分两阶段，均**真实断言、0 永久 skip**：

1. **冻结面（`2cceaa4` 即可跑，已绿）**：`CommitM3`/`ReadM3` 幂等重放与冲突、事件+审计+请求/路由决策/用量/费用/账本同一次提交、敏感字段守卫（裸 `input`/`output`/`key`/`token` 等被拒，复合 `inputTokens`/`outputTokens`/`hitTokens`/`cachedTokens`/`missTokens`/`businessKey`/`usageKey`/`idempotencyKey`/`apiKeyId` 通过）、`M3State` 21 集合空数组 `[]`、T09/T11/T13/T19 依赖的领域类型 schema 契约，以及非 `-race` 写路径基线（`TestM3WritePathBaseline`）。
2. **业务用例（routing/batch/pricing/accounts 集成 checkpoint 就绪后）**：`TestT09/T10/T11/T12/T13/T18/T19/TestR4/TestR5` 与横切，经 `m3tracks` 附加标签门控（同 M2 `m2tracks` 生命周期），集成 SHA 到位后去掉 `m3tracks` 标签全部真实断言运行定稿；未合入处报告阻塞，不以 skip 占位。

### 6.3.1 用例 → 验收映射与所需夹具

| 用例（M3-CONTRACTS §6） | 需求 | 验收输入（夹具） | 预期证据 | 自动化/手动 |
|---|---|---|---|---|
| **TestT09** | 指定模型失效不换模型；智能商品切换并记录筛选依据 | 指定商品绑定已失效模型 + 智能商品绑定供应池（`seedM3Fixtures`） | 指定请求要么成功要么原错误返回、绝不跨模型；智能请求 `RouteDecision.candidates/exclusions` 含 `normalizedScore`/`stage`/`reason` | 自动化（路由回放夹具） |
| **TestT10** | 保障客户回流、借用任务在途 | 保障请求 + 共享/专属产线（`RouterInput`/`PolicyVersion`） | 借用任务验证时限内收回；无法及时回收事前禁止借用；专属资源禁借出；未收回履约告警 | 自动化（调度决策版本） |
| **TestT11** | 流式部分输出后中断、重放事件 | Mock 上游 `streamAbortAfter`/`omitUsage`（`MockUpstreamConfig`） | 重放/重试不重复输出、不重复扣费（`usageKey`/`businessKey`/`requestId` 幂等）；未知用量 `source=pending` 挂账；成本追到各次尝试；失败尝试成本保留；流式已交付后失败禁拼另一模型 | 自动化（流式故障注入） |
| **TestT12** | 批量重启、重试失败行、取消余行 | 批量任务+行检查点（`BatchTask`/`BatchRow`） | 执行中重启恢复；重试失败行成功行复用不重复生产；取消余行仅停未执行；已完成行费用保留；结果按权限下载（跨租户/未授权拒绝） | 自动化（批量检查点夹具） |
| **TestT13** | 20,000 输入/12,000 命中/5,000 输出金标账单 | 基价 `2/0.5/8`、谷时 `0.5`、销售八折 `0.8`、跨午夜（`PricingInput`+`PriceSnapshot`） | U=8000 基准 `0.062`；谷时八折 `0.0248`；跨午夜拆两段且跨段保持受理价；固定价不叠折；舍入尾差单列（`roundingDebit`） | 自动化（固定时钟、金标账单） |
| **TestT18** | 定时价格发布+折扣授权 | `/api/v2/prices/publish` 生效时间 + `/api/v2/discounts` 授权 | 定时生效执行且留痕（审计）；越权 `discount.submit` 403 且**无审批任务**；冲突/空档阻止发布；版本不可变/回滚新版本 | 自动化 + 待人工（浏览器价格链路） |
| **TestT19** | 三渠道账户独立可追踪 | 开放平台/内部成本中心/企业月结账户（`Account.channel`） | 充值/预占/扣款/释放/冲正/流水全链路；余额/预算不足拒绝；内部收入合并抵消数据可核对（`Reconciliation`）；导出无密钥/正文；**月结账单/保底留 M4**（`Account.credit` 已预留不伪造） | 自动化 + 待人工（浏览器账户链路） |
| **TestR4** | 规则与动态路由 | 受理+预占+评分策略版本（`PolicyVersion`） | 受理校验/预占、评分归一 0–1、成本/延迟/队列反向、缺测剔除、静态回退、稳定分流、最短驻留/熔断/半开/恢复、重试幂等与安全切换（未交付才切） | 自动化 |
| **TestR5** | 计价与折扣 | 合同/服务项/客户/阶梯/套餐（`PriceTier`/`UsagePackage`/`DiscountAuthorization`） | 价格优先级（固定成交价>协议基价>标准价）、折扣顺序（服务项→合同→客户首个有效）、阶梯累进/跨档拆行/结算序号推进、套餐先抵扣、定点十进制舍入/尾差、负向冲正不改原价（`reversedRef`）、计量来源三种口径 | 自动化 |
| **横切** | 幂等/race/权限/隔离/财务分授/审计事件同提交/敏感守卫/流式错误帧与非流式 5xx | 角色矩阵（dispatcher/ops/developer/tenant_admin/finance/tenant_finance/commerce/sales/admin） | 越权 403、跨边界隔离、admin 无隐式财务权、`discount.submit` 越权无审批任务；审计与事件同提交；幂等重放当前权限+字段过滤；敏感守卫（裸 `input`/`output`/`key`/`token` 被拒）；流式 `error` 帧/非流式 502/503/504 | 自动化 |
| **TestM3WritePathBaseline** | 写路径性能（§6.3.5） | 固定负载 N=1000 持续推理 + N=1000 批量行、固定初始状态 | 每次 CommitM3 吞吐、写放大、p50/p95/p99、恢复时长，对照 05 §5；证据附 commit/环境/负载 | 自动化（非 `-race`） |

### 6.3.2 夹具与隔离（沿用 M0/M1/M2，叠加 M3 注入点）

| 夹具 | 实现（M3-R/F 提供或 QA 自建，QA 引用） |
|---|---|
| 固定时钟 | 契约跨时段（T13 跨午夜）、定时发布（T18 生效时间）需注入 clock；以固定 UTC 断言（`2026-12-28T00:00:00Z` 起） |
| Mock 上游 | `platform.UpstreamAdapter` 可注入流式中断（`streamAbortAfter`）/慢/错（`failureRate`）/用量缺失（`omitUsage`）/延迟（`delayMs`/`slowMs`），供 T09/T11 |
| 金标账单 | T13 金额 `0.062`→`0.0248` 以第四册/§3.2 算例为金标，十进制字符串（`2/0.5/8`、`0.5`、`0.8`） |
| 脱敏样本 | `routing/replay` 回放样本（匿名化/隔离数据，不扣费/不占产能），无明文 Key/提示词正文 |
| 路由回放/决策 | `PolicyVersion` + `SupplyBinding` + `MockUpstreamConfig` 夹具 |
| 跨时段/日历 | `PriceCalendar`/`TimeBand`（`[start,end)` 左闭右开、可跨午夜）/`PriceTier`/`DiscountAuthorization` 夹具 |
| 批量检查点 | `BatchTask`/`BatchRow`（`idempotencyKey` 行键）/`BatchOutput`（`allowedSubjectIds`）夹具 |
| 数据目录 | 一律 `t.TempDir()`；源 `data/` 只读不写；`DATA_FILE`/`OBJECT_DIR` 指向副本 |
| 并发 | `go test -race -tags=m3 ./acceptance/m3/...`；写路径数值 `go test -tags=m3`（非 `-race`） |

### 6.3.3 运行入口

```
cd backend
go test -race -tags=m3 ./acceptance/m3/...                                    # M3 全量（冻结面 + 写路径）
go test -race -tags=m3 ./acceptance/m3/... -run 'TestT09|TestT10|TestT11|TestT12|TestT13|TestT18|TestT19|TestR4|TestR5|TestWritePath'
go test -race -tags=m3 ./acceptance/m3/... -run 'TestM3'                      # 仅冻结面（CommitM3/守卫/空集合/事件审计同提交/领域 schema）
go test -tags=m3 ./acceptance/m3/... -run TestM3WritePathBaseline -v          # 写路径性能数值（非 -race）
```

业务用例（`TestT09–T13/T18/T19/TestR4/TestR5` + M2 收口 D1/D2）当前经 `m3tracks` 附加标签门控于 `acceptance/m3/m3_tracks_test.go`，集成 checkpoint 就绪后去掉 `m3tracks`（→ `//go:build m3`）随 `-tags=m3` 全量编译运行；未合入处报告阻塞，不以 skip 占位。

### 6.3.4 M3 及 M0/M1/M2 回归（必跑，任何一批失败即阻断）

```
cd backend
go test ./... && go test -race ./...          # 旧版基线（默认）
go test -race -tags=m0 ./acceptance/m0/...    # M0 验收 56 项
go test -race -tags=m1 ./acceptance/m1/...    # M1 验收 49 项
go test -race -tags=m2 ./acceptance/m2/...    # M2 验收（冻结面 + 业务）
go test -race -tags=m3 ./acceptance/m3/...    # M3 冻结面 + 写路径
cd ../web && npm run build                     # 前端构建（M3-UI 合并后）
```

### 6.3.5 写路径性能口径（05 §5 / M3-CONTRACTS §6.3）

固定负载（持续推理 N=1000 + 批量行数固定 1000）与固定初始状态规模下，`TestM3WritePathBaseline` 测量每次 `CommitM3` 的吞吐、写放大（日志字节/提交增量）与 p50/p95/p99 尾延迟，对照 05 §5（网关附加延迟 P95 ≤ 50ms、非推理控制面 P95 ≤ 500ms）；证据含 commit/环境/负载规模/日志总量/恢复时长。**判定不达标即由 M2-E/集成前置增量日志/delta 提交/组提交**（`platform.M3Commiter` 已预留，M3 call site 不变）。当前冻结面初测（`2cceaa4`，非 `-race`，Apple Silicon）见 [acceptance/m3/M3-RESULTS.md](acceptance/m3/M3-RESULTS.md) §3；网关附加延迟最终结论待 `/v1` 接入 M3 链路后复测定稿。

### 6.3.6 M2 跨阶段收口 D1/D2 与浏览器/端到端（评审补充，纳入 M3 联验）

- **D1 同台账窗口 Move 净额结算**（planning 归属，M3-P/M3-R 修复或集成收口）：同一 `CapacityLedger` 窗口内 Move 只做净额结算，不重复加回源/目标余量、不留历史占用残留；断言 Move 前锁定量与 Move 后合计守恒（`TestM2ClosureD1MoveNetSettlement`，`m3tracks` 门控）。
- **D2 commerce Release 后事件 revision 连续性**（B/P 事件归属收口）：`ReservationReleased`/`ContractActivated` 与后续 `CapacityLocked` 同一流内 revision 连续、无 gap、无重复事件 ID（`TestM2ClosureD2ReleaseRevisionContinuity`，`m3tracks` 门控）。
- **浏览器/端到端证据**：隔离环境浏览器合同开通全链路（经营→报价→签约→开通→权益可见）、合同终止后权益不可受理/调用拒绝（撤销即时生效）、并发变更失败旧 Reservation/Entitlement 原样保留。QA 复用 `web/tests/browser/` 脚本并按角色留证据（`web/tests/m3/`）；与浏览器 QA worker 协作、不重复两份全量报告。

---

## 6.4 M4 验收清单（T14/T15/T16/T19Full · TestR5Floor/TestR6Cost/TestConservation · 横切）

M4（核算批次）契约冻结在 main `123bd60`（含 `domain/m4.go`/`platform/m4.go`/store 的 `M4` 字段与 `ReadM4`/`CommitM4` 访问器），契约全文见 [contracts/M4-CONTRACTS.md](contracts/M4-CONTRACTS.md)。M4 验收沿用 M0–M3 体系：独立黑盒、`t.TempDir()` 隔离数据、脱敏夹具、`//go:build m4` 构建标签、写路径鉴权/幂等/事件审计同提交/敏感字段守卫与 M0–M3 同口径。**M0/M1/M2/M3 回归为必跑**（§6.4.4）。

与 M2/M3 相同，M4 分两阶段，均**真实断言、0 永久 skip**：

1. **冻结面（`123bd60` 即可跑，已绿）**：`CommitM4`/`ReadM4` 幂等重放与冲突、事件+审计+账单/成本同一次提交、敏感字段守卫（裸 `input`/`output`/`key`/`token` 等被拒，复合 `inputTokens`/`outputTokens`/`hitTokens`/`missTokens`/`businessKey`/`itemKey`/`sourceId` 通过）、`M4State` 24 集合空数组 `[]`，以及 T14/T15/T16/T19 依赖的领域类型 schema 契约与非 `-race` 写路径基线（`TestM4WritePathBaseline`）。
2. **业务用例（billing/costing/analytics 集成 checkpoint 就绪后）**：`TestT14/T15/T16/T19Full/TestR5Floor/TestR6Cost/TestConservation` 与横切，经 `m4tracks` 附加标签门控（同 M2 `m2tracks`/M3 `m3tracks` 生命周期），集成 SHA 到位后去掉 `m4tracks` 标签全部真实断言运行定稿；未合入处报告阻塞，不以 skip 占位。

### 6.4.1 用例 → 验收映射与所需夹具

| 用例（M4-CONTRACTS §6） | 需求 | 验收输入（夹具） | 预期证据 | 自动化/手动 |
|---|---|---|---|---|
| **TestT14** | 补差/应收/重关幂等 | 两商品共用 100,000 保底（M2 `FloorGroup`）、净消费 40,000+25,000、额外保障费 8,000（`CountsTowardFloor=false`） | 补差 **35,000**、应收 **108,000**、Outstanding 108,000；再次关账无新增补差行（幂等） | 自动化 |
| **TestT15** | 权重分摊/去重/守恒/底座一致 | 导入 300 元可分费用（`sourceId=DOC-1`）、两请求权重 2:1（missTokens 2/1）；M1 底座 180+120 | 分摊 **200/100**、`sigmaW=3`、重复导入 `deduplicated` 无新增、守恒 `balanced/residual=0`、`baseCharges=300/matchesBase=true`；零权重（Σw=0）挂起无分摊 | 自动化 |
| **TestT16** | 零产量闲置保留/失败损耗保留/P-D 跨机型分摊不重复/销售调岗历史归属 | 整笔费用归 `idle`、归 `failureLoss`；`CostEntry` 桶唯一 + `sourceId` 去重；请求固定 `salesId`/资源快照（领域 schema） | 零产量 `unitCost` 空但整笔费用仍归属（`idle` 保留）；失败损耗保留；分摊不重复（去重）；历史归属可查（`salesId`/资源快照 schema） | 自动化 |
| **TestT19Full** | 三渠道月结/内部收入抵消/全链路追踪 | 三渠道 `open/internal/enterprise` 账单周期；M1 底座（d1 充 3000/d2 充 2000）+ M4 底座费用（d1=3000 平、d3=500 暂估）+ M3 内部流水 −9000 | 三渠道账单独立可追踪；底座对账 `unbalanced`、缺成本 `diff=unknown` 不填零、缺费用 `provisional`、`internalEliminated=-9000` 进 analytics；导出/账单无密钥正文 | 自动化 + 待人工（浏览器企业月结） |
| **TestR5Floor** | 保底/结算全规则 | 每行一保底组、周期应收、季度保底独立于出账（`2026-Q1` 仅季度末补差）、预付款/余额/收款核销、尾差、负向冲正引用原行、末期调整不改历史、重关幂等 | 季度首月补差 0/季末补差 35,000；核销后 `ReceivedApplied/PrepaidApplied/Outstanding` 正确；重复 `businessKey` 409、预付款超余额 402；尾差单列 `roundingDebit=0.005`；末期调整 `refLineId` 引用原行、`TotalReceivable` 不改；支付与开票状态分离（税额 6,000） | 自动化 |
| **TestR6Cost** | 成本/利润全规则 | L1/L2/L3 成本条目（300/200/100+异常 40）、ProfitView 下钻、缓存偏差 20、零收入 | L1=340/L2=540/L3=640 累计不跨层相加；下钻 Σ row L3=640 回到工厂总额、未归属 `abnormal` 明示；缓存偏差仅分析不入账（L3 仍 640）；零收入利润率空、毛利 −300 | 自动化 |
| **TestConservation** | 收支/收入/成本/分摊守恒 + 末期调整 | 未分摊生产费用 100 直接关账 | 关账后残差 100 写入 `FinalPeriodAdjustment`（`refLineId=cp1` 引用原期间）；零产量 `unitCost` 空；重关不新增调整单；利润下钻合计含非请求项回总额 | 自动化 |
| **横切** | 权限/隔离/审计事件同提交/幂等重放/敏感守卫 | 角色矩阵（finance/tenant_finance/ops/owner/admin/stranger），admin 无隐式财务权 | admin 关账 403、无 `cost.import` 403；finance 授权 200；tenant_finance 有 `bill.read` 无 `bill.close`；幂等重放同键不新增账单；缺 `Idempotency-Key` 422；账单响应无裸 `key/token/input/output` 字段 | 自动化 |

### 6.4.2 夹具与隔离（沿用 M0–M3）

固定时钟（`2026-01-15T10:00:00Z`）、`t.TempDir()`/`/tmp` 副本、金标账单（T14 应收 108,000 / T15 分摊 200/100）、Mock 底座与模拟费用导入（M1 `TrialRentCost`/M2 `FloorGroup`/Contract/M3 `AccountLedger` 只读输入，经 `st.Mutate` 播种夹具）、脱敏样本（无明文 Key/提示词正文）。源 `data/` 只读不写，`DATA_FILE`/`OBJECT_DIR` 指向副本；并发统一 `go test -race -tags=m4 ./acceptance/m4/...`。

### 6.4.3 运行入口

```bash
cd backend
go test -race -tags=m4 ./acceptance/m4/...                                    # M4 全量（冻结面）
go test -race -tags=m4 ./acceptance/m4/... -run 'TestT14|TestT15|TestT16|TestT19Full|TestR5Floor|TestR6Cost|TestConservation'
go test -race -tags=m4 ./acceptance/m4/... -run 'TestM4'                      # 仅冻结面（CommitM4/守卫/空集合/事件审计同提交/领域 schema）
go test -tags=m4 ./acceptance/m4/... -run TestM4WritePathBaseline -v          # 写路径数值（非 -race；文件 //go:build m4 && !race）
```

业务用例（`TestT14/T15/T16/T19Full/TestR5Floor/TestR6Cost/TestConservation` + 横切）在 `backend/acceptance/m4/m4_tracks_test.go`；架构评审补强（真实 /v1 网关 → M4 关账守恒、合同终止 /v1 拒绝 403）在 `m4_v1_conservation_test.go`。均已随集成 checkpoint（main `1d55a53`）去 `m4tracks` 门控、全量 `-tags=m4` 真实断言定稿（32 叶 / 0 失败 / 0 跳过）。

### 6.4.4 M4 及 M0–M3 回归（必跑，任何一批失败即阻断）

```bash
cd backend
go test ./... && go test -race ./...          # 旧版基线（默认）
go test -race -tags=m0 ./acceptance/m0/...    # M0 验收 56 项
go test -race -tags=m1 ./acceptance/m1/...    # M1 验收 49 项
go test -race -tags=m2 ./acceptance/m2/...    # M2 验收（含 D1/D2 收口）
go test -race -tags=m3 ./acceptance/m3/...    # M3 验收（冻结面 + 写路径 + 网关延迟）
go test -race -tags=m4 ./acceptance/m4/...    # M4 验收（冻结面 + 去 m4tracks 后业务）
cd ../web && npm run build                     # 前端构建（M4-UI 合并后）
```

写路径性能口径沿用 M3-W：M4 月结/分摊/关账走 `M4Commiter.Commit`（`store.CommitM4`），纳入 M3-W delta/组提交路径，写放大与尾延迟不得劣于全量后像基线；`TestM4WritePathBaseline` 测固定负载（bill-close N=1000 + cost-import N=1000）的吞吐/写放大/p50/p95/p99/恢复，对照 05 §5（控制面 P95 ≤ 500ms），判定与风险见 [acceptance/m4/M4-RESULTS.md](acceptance/m4/M4-RESULTS.md) §3。


### 6.5 M5 联验批次验收（T01–T20 全矩阵 + 三渠道 + 部署契约 + 延迟结论）

最终验收基线 **M5 收口集成 checkpoint main `10918b7`**（在 QA 首批 `dd21888`/`ad42d3d` 之上合并 T16 收口 `e72b9ea`、延迟优化 `87501a4`、M4-UI 修复 `bf0a2a3`、浏览器 M5 证据 `281e9e7`、部署/legacy 边界 `c25bccc`）。M5 不新增功能；验收资产位于 `backend/acceptance/m5/**`（`//go:build m5`，真实断言、0 永久 skip）、`web/tests/m5/**`、`docs/v2/acceptance/m5/**`，最终报告 [`M5-ACCEPTANCE-REPORT.md`](M5-ACCEPTANCE-REPORT.md)。

- **T01–T20 映射**：T01 M2 回归 + M5 `TestM5T01EndToEndSpotCheck`；T02–T05 M1 回归；T06–T08 M2 回归；T09–T13/T18 M3 回归；T14/T15/T19 M4 回归 + M5 三渠道 E2E + 浏览器 M5 证据；**T16 M4 回归 + M5 `m5_t16_closure_test.go`（分池/混合权重/受理快照/历史归属/旧数据/零产量/失败尝试成本）**；T17/T20 M0 回归 + M5 抽验。M0–M4 全部在 `10918b7` 复跑（0 失败/0 回归）。
- **M5 新代码**：`m5_embeddings_test.go`（`/v1/embeddings` 统一链路全步骤：Key/准入/终止 403/预算 402/Hold/Usage/Charge/Debit/Release/幂等/上游失败释放 Hold）；`m5_batches_test.go`（legacy `/v1/batches` 仅受理侧：鉴权/幂等/租户隔离/终止拒绝/402/敏感守卫，无行级计量/取消/重试/下载边界断言 + `/api/v2/batches` 覆盖矩阵 + `api.NewServer` 路由接线）；`m5_channels_test.go`（三渠道全链路 + 真实 Charge→月结守恒/重关幂等 + 账户独立）；`m5_termination_test.go`（真实 commerce 终止后三 `/v1` 端点 403 无幽灵消费；并发超容变更失败保留旧版本/服务项/权益/额度）；`m5_deploy_contract_test.go`（8 env、生产拒启/演示禁用、旧库只读/apply 拒绝、备份恢复、缺口核对）；`m5_identity_role_test.go`（finance `bill.read` 可授）；`m5_latency_evidence_test.go`（241.6ms 保留/50ms 结论单列一致性）。
- **运行入口**：

```bash
cd backend
go vet -tags=m5 ./acceptance/m5/...
go test -race -count=1 -tags=m5 ./acceptance/m5/...
go test -race -count=1 -tags=m0 ./acceptance/m0/...
go test -race -count=1 -tags=m1 ./acceptance/m1/...
go test -race -count=1 -tags=m2 ./acceptance/m2/...
go test -race -count=1 -tags=m3 ./acceptance/m3/...
go test -race -count=1 -tags=m4 ./acceptance/m4/...
go test -race -count=1 -tags=m5 ./acceptance/m5/... -run TestM5T16 -v
go test -count=1 -tags=m4 ./acceptance/m4/... -run TestM4WritePathBaseline -v
go test -count=1 -tags=m3 ./acceptance/m3/... -run TestM3WritePathBaseline -v
go test -tags=m3 -count=1 ./acceptance/perf/... -run TestM5Latency -v
```

- **结论（`10918b7` 最终）**：M5 套件 **22 函数 / 30 叶全绿**（新增 T16 收口 5 函数）；**T01–T20 20 项全部通过**（T16 D1/D2 关闭，D3 落库另列为剩余缺口）；**50ms 网关附加延迟目标仍未达标**（优化后非流式单飞 0ms 附加 p50 88.0 / p95 260.8 / p99 324.7ms、9.9 req/s；流式 p50 45.0 / p95 70.9ms；并发 8/32 p95 3.0s/11.1s；批量行 p95 9.16ms 达标），**M5-P 原数据与 M3 原端到端 241.6ms 口径保留不改写**；部署单机首期边界（B1–B9 首期外/B10–B16 已覆盖）与 legacy L1–L3 映射按 `M5-deploy-gap-closure.md` 如实登记；浏览器 B1–B7 覆盖（`run-m5.mjs` 55/55、12 图入库），仍缺 B8 正向无 UI、B5 表单未逐按钮、后端独立列表端点/`bills enterpriseId` 过滤、下钻 UI 未暴露 T16 维度；D3、M5-G7 等剩余缺口列入报告。


---

## 7. 回归范围

每批合入必须复跑，任何一批失败即阻断：

1. **原推理 API `/v1`**：`GET /v1/models`、`POST /v1/chat/completions`（流式 SSE + 非流式）、`POST /v1/completions`、`POST /v1/embeddings`、`POST/GET /v1/batches`、`GET /v1/usage`——Mock 与真实上游代理均回归。
2. **旧客户查询**：`/api/v1/enterprise/*`（市场/订单/密钥/用量/账单/充值/发票）按租户隔离；企业角色访问运营接口 403。
3. **历史账单回归**：`/api/v1/enterprise/billing` 三方对账 `consistent`、历史 Bill 字段与账本流水守恒。
4. **并发**：`go test -race ./...`（旧版）、`go test -race -tags=m0 ./acceptance/m0/...`（M0）与 `go test -race -tags=m1 ./acceptance/m1/...`（M1）。
5. **前端/API 角色链路**：管理员/企业管理员/开发者按角色跑完整链路，保存操作轨迹、请求号、决策版本（浏览器，`web/tests/m0/`，重构建按需）。

## 8. 架构评审补项（纳入 M0 验收/证据）

1. **隔离与升级边界**：旧版回归证据与 V2 新目录证据分册记录（`evidence/M0-baseline-regression.md` vs `evidence/M0-v2-contract.md`）。已验证旧 `state.json` 启动只读预检 + 拒写提示（不隐式升级、不播种、不改写旧文件；server 二进制退出并提示 migrate）；`cmd/migrate --mode apply` 在 M0 被明确拒绝且无写入。→ **已完成（TestMigration / TestT20）**。
2. **幂等重放安全**：同 key 重放按最新权限重新鉴权、按当前 fields 过滤；撤权/角色撤销后重放不返回原越权数据；commits.jsonl、snapshot、receipts、outbox/events、审计、日志无 Key 明文与提示词/正文；一次性 Key 明文仅首次响应。→ **已完成并通过（TestT17 / TestT20）**。
3. **容量与恢复观测**：固定 100/1000 提交独立测量 commits.jsonl 增长、snapshot 大小、冷启动恢复耗时与内存。→ **已完成（TestCapacityBaseline，双负载；结果与风险评估见 `acceptance/m0/M0-RESULTS.md §3`）**；发现 keyed Commit 回执全量内嵌导致 O(n²) 日志增长，建议 M1 压缩/截断。
4. **T18 范围**：见 5.18，已按权限子项收窄，定时生效/折扣执行移 M3。→ **已完成（TestT18）**。

## 9. 证据规范

每阶段提交「证据包」，必须包含：

| 字段 | 要求 |
|---|---|
| 环境 | commit、Go 版本、平台、DATA 目录（临时）及源/副本 sha256 |
| 命令 | 精确可复跑命令（`go test ...`、`go run .`、`curl ...`） |
| 版本 | `git rev-parse HEAD`、涉及契约/实现文件的变更集 |
| 结果 | 通过/失败/跳过计数、失败用例清单、traceId、缺陷/阻塞链接 |
| 日志 | 每阶段日志路径（`/tmp/tf-v2-qa-*/*.log` 或 `qa/logs/`，不入库不入 git） |
| 分类 | 明确标注「自动化证据」与「待人工验收」；待人工项给出手动步骤与预期 |

默认不提交任何含明文凭据/密码摘要/提示词的样本到 git；样本以脱敏夹具 + 校验和记录。

## 10. 执行顺序

1. M0 QA-PLAN + 旧版基线回归（已完成）。
2. `backend/acceptance/m0/` 契约测试骨架（已完成，19 项 pending 已全部替换为真实断言）。
3. A（身份）/B（事务）/C（迁移）合并接线后，QA 完成全量 `go test -race -tags=m0 ./acceptance/m0/...`（56 通过 / 0 失败 / 0 跳过）与容量基准（已完成）；浏览器角色链路待人工（`web/tests/m0/`）。
4. M1–M5 按 5 节逐条补测试与证据，每阶段复跑第 7 节回归。
5. M1 生产批次：冻结面验收（`TestM1*` 幂等/守卫/事件审计同提交/空集合/容量）随 `4fc95cb` 契约冻结即可运行；业务用例（`TestT02–T05`/`TestR1`/`TestRelease`）在 M1-S/Q/P 集成 checkpoint 就绪后同步复跑定稿。
6. M2 经营批次：冻结面验收（`TestM2*` 幂等/守卫/事件+审计+权益+跨 SKU 锁定同提交/空集合/容量）随 `9be7cb8` 契约冻结已绿；业务用例（`TestT01/T06/T07/T08/TestR2/TestContract/TestCapacity*` + 横切）在 M2-B/P/E 集成 checkpoint 就绪后去掉 `m2tracks` 标签复跑定稿，并复测 M2-E 容量 1000/5000 对比。
7. M3 交付批次：冻结面验收（`TestM3*` 幂等/守卫/事件+审计同提交/21 集合空数组/领域 schema/写路径基线）随 `2cceaa4` 契约冻结已绿；业务用例（`TestT09–T13/T18/T19/TestR4/TestR5` + M2 收口 D1/D2）在 M3-R/F/UI 集成 checkpoint 就绪后去掉 `m3tracks` 标签复跑定稿，并同步定稿写路径性能结论与浏览器/端到端证据。
8. M4 核算批次：`eeb2fc6` 最终 main，M4 32 函数/0 fail/0 skip；M5 联验最终 checkpoint `10918b7`（含 T16 `e72b9ea`、延迟优化 `87501a4`、M4-UI `bf0a2a3`、浏览器 `281e9e7`、部署边界 `c25bccc`）：M5 验收套件 22 函数/30 叶全绿（含 T16 收口 5 函数）+ M0–M4 全量复跑通过（0 fail/0 skip），T01–T20 20 通过（T16 D1/D2 关闭；D3 落库另列缺口），50ms 附加延迟仍未达标单列（优化后 p95 260.8ms；241.6ms 与 M5-P 原数据保留），部署首期边界/legacy L1–L3/浏览器 B1–B7 与剩余缺口如实登记。详见 `M5-ACCEPTANCE-REPORT.md` 与 `evidence/M5-integration.md`。