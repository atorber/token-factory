# Token 工厂 V2.1 · QA 计划与验收矩阵（第一批：验收体系与基线）

- 基线：`main` @ `108833a`（A 阶段共享契约已合入）；QA 分支 `atorber/tf-v2.1-qa`
- 状态：**验收体系 + 隔离夹具/脚手架 + 基线验证**；V21-01..V21-28 业务验收待 B–F 集成后由总控同步执行
- 依据：`docs/v2.1/` 七册、`docs/v2.1/contracts/A-CONTRACTS.md`（§3 C1/C2/C3、G-1..G-6、§3.5 DIFF-7、§6 证据口径、§1 默认值/八项导航/61 旧路由）、`docs/v2/QA-PLAN.md` 与 `M5-ACCEPTANCE-REPORT.md`、`qa/` 脚本、`backend/acceptance/{m0..m5,perf}/` V2.0 套件
- 边界：只改测试/夹具/脚本/证据目录（`qa/v2.1/**`、`backend/acceptance/qa/**`）；不改 `docs/v2.1` 七册与 A-CONTRACTS、不改生产代码、不碰 `data/`、不接真实机器/SSH/kubeconfig/凭据

## 0. 总览

本批独立 QA（不改生产代码）交付四产物：

| 产物 | 位置 | 内容 |
|---|---|---|
| QA 计划与验收矩阵 | 本文件 | V21-01..V21-28 × 阶段/夹具/测试类型/证据级别(D0–D4) + T01–T20 回归 + 61 旧路由 + D/E 集成复验 |
| 隔离夹具与脚手架 | [`backend/acceptance/qa/fixtures/`](../../../backend/acceptance/qa/fixtures/) · [`scripts/`](scripts/) · [`browser/`](browser/) | R24 48 卡、无权限工厂/专属租户/待验收机型/跨中心池、R26 成本、适配器故障注入、隔离服务器/回归/金标脚本、61 路由清单 + 真实 Chrome 断言骨架 |
| 基线验证记录 | [`BASELINE.md`](BASELINE.md) | A 金标 7/7、build/vet、internal 260/0/2、V2.0 验收 131/0/0，附命令与已知缺口 |
| 证据规范 | [`evidence-spec.md`](evidence-spec.md) | 同一提交证据口径、环境/夹具/断言/观测/失败/跳过、D/E 金标与浏览器/性能证据 |

## 1. 证据级别与测试类型标注（冻结口径）

证据级别沿用 A-CONTRACTS §6，每项验收**必须**同时标注测试类型，且不得把模拟结果写成实机验收：

| 级别 | 定义 | 允许的测试类型 |
|---|---|---|
| **D0** | 契约/设计文字存在 | —（仅文档） |
| **D1** | 代码骨架落地且编译通过 | — |
| **D2** | 单元/定向包测试断言（纯函数/领域类型） | 模拟器断言 |
| **D3** | 验收套件自动化（隔离数据：go test / HTTP / 领域事件断言） | 模拟器断言、HTTP 调用 |
| **D4** | 浏览器/端到端/联验（隔离数据 + 真实 Chrome） | 页面点击、HTTP 调用 |
| **实机** | 真实机器/真实 SSH/真实 kubeconfig/真实模型（另行立项，不属本阶段） | 实机验证（另标「实机」） |

**硬规则**：模拟器断言 ≠ 实机；`V21-25/26` 必须真实 Chrome 截图/操作轨迹；`V21-27` 性能观测与 V2.0 回归必须列环境/夹具/断言/观测值/失败/跳过。D/E 集成验收必须用**真实写入口**复跑 G-1..G-6，不得用 `v21` 包纯函数结果冒充写路径结果。

## 2. 验收矩阵 V21-01..V21-28

阶段 B 中心与节点 / C 接管与集群 / D 产线与服务 / E 经营与核算 / F 联验。夹具：R24 48 卡 + 无权限工厂 + 专属租户 + 待验收替代机型 + 跨中心历史池。当前全部标记 **待 Track 集成**（仅 A 阶段契约已合入，B–F 未实现）；证据级别为**目标**级别。

| 编号 | 操作或故障 | 归属 | 所需夹具 | 测试类型 | 目标级别 | 现状 |
|---|---|---|---|---|---|---|
| V21-01 | 新建中心/工厂、幂等、中途落盘失败 | B | 空库 + 落盘失败钩子 | HTTP + 模拟器断言 | D3 | 待集成 |
| V21-02 | 跨中心绑定/跨厂查询/撤权重放 | B+E | 双中心 + 无权限工厂 | HTTP + 模拟器断言 | D3 | 待集成 |
| V21-03 | 分批交付、重复序列号/重复卡/差异机 | B | 交付批次夹具 + 领域事件 | HTTP + 领域事件断言 | D3 | 待集成 |
| V21-04 | 计划外替代机型到货/试租/认证后重算 | B+E | 待验收替代机型 offer | HTTP + 模拟器断言 | D3 | 待集成 |
| V21-05 | SSH 身份不符/安装中断/重复注册 | C | BootstrapAdapter 故障注入 | 模拟器断言 + 领域事件 | D3 | 待集成 |
| V21-06 | Agent 失联/证书轮换/旧代次乱序 | C | AgentTransport 故障注入 | 模拟器断言 + 领域事件 | D3 | 待集成 |
| V21-07 | 两集群抢同一节点 | C | 双集群并发 | HTTP 并发 + 模拟器断言 | D3 | 待集成 |
| V21-08 | 控制面已建成员部分失败/重启 | C | ClusterAdapter 部分入群 + WAL 恢复 | 模拟器断言 | D3 | 待集成 |
| V21-09 | 地址冲突/设备插件缺卡/探测失败 | C | 地址/插件故障注入 | 模拟器断言 | D3 | 待集成 |
| V21-10 | 双组分同卡/相邻时段再分配 | C | 组并发 + 领域事件 | HTTP 并发 + 领域事件断言 | D3 | 待集成 |
| V21-11 | 两机凑八卡/跨租户借专属卡 | D | R24 卡位 + 专属租户 | 模拟器断言 | D2/D3 | 待集成 |
| V21-12 | 混合线扩容预热失败/分离线 D 扩容 | D | 预热失败注入 | 模拟器断言 + 领域事件 | D3 | 待集成 |
| V21-13 | R24 正常 + 重复挂商品端点 | D+E | R24 + 多商品端点 | HTTP + 领域事件 + CapacityPoint | D3 | 待集成 |
| V21-14 | A·D 故障后迁移两单元 | D+E | R24 失效 | HTTP + 模拟器断言 + G-4/G-6 | D3 | 待集成 |
| V21-15 | 命中率 70→40 | E | LowHitStress 夹具 | HTTP + 领域事件 | D3 | 待集成 |
| V21-16 | 指定模型失效/智能候选切换 | D | 路由回放夹具 | HTTP 回放 + 领域事件 | D2/D3 | 待集成 |
| V21-17 | 流式中断/批量行重试/跨集群重复 | D | 流式/批量/重放故障注入 | HTTP + 领域事件 | D3 | 待集成 |
| V21-18 | 合同终止后发起请求 | E+D | 活跃+终止合同 | HTTP + 权益断言 | D3 | 待集成 |
| V21-19 | 集群升级/退群/退租影响锁定 | C+D+E | 影响预览夹具 | HTTP 预览 + 模拟器断言 | D3 | 待集成 |
| V21-20 | 退租回执超时/重复 | B/E | 回执超时/重放故障注入 | 模拟器断言 | D3 | 待集成 |
| V21-21 | 换卡/改名/转岗/跨集群重试后查询 | E | 追溯夹具 | HTTP 追溯查询 | D3 | 待集成 |
| V21-22 | 80 元整机/重复导入/零产量/跨期调整 | E | R26 金标夹具 | HTTP + 金标算例 | D3 | 待集成 |
| V21-23 | 旧池跨中心/缺清单/重复演练 | F | 旧 state.json + 映射清单 | HTTP 只读 + 模拟器断言 | D3 | 待集成 |
| V21-24 | 崩溃/回执丢失/检查点损坏 | C+E+F | WAL 故障钩子 | 模拟器断言 | D3 | 待集成 |
| V21-25 | 浏览器空中心→首笔调用+换角色撤权 | F | 隔离数据 + Chrome | **页面点击** + HTTP（真实 Chrome） | **D4** | 待集成 |
| V21-26 | 桌面/360/768/旧深链/单项角色/企业账号 | F+A | 61 旧路由 + 多角色 | **页面点击** + HTTP（真实 Chrome） | **D4** | 待集成 |
| V21-27 | 心跳高峰/任务积压/在线调用叠加 | F | 负载夹具 | HTTP 负载 + 性能观测 | D3 | 待集成 |
| V21-28 | 重放 V2.0 T01–T20、三渠道/调用/月结 | F | M5 套件 | HTTP + 页面点击 | D3/D4 | 待集成 |

**已达标项（本批实测，见 [BASELINE.md](BASELINE.md)）**：A 契约骨架 `backend/internal/v21/` 编译/静态检查通过（D1）；7 条 `TestGolden*` 金标与契约常量/类型/敏感字段守卫通过（D2）；`backend/acceptance/qa/fixtures` 夹具自检通过（D2，R24/R21/R26/C3 算术可复算）。

## 3. V2.0 T01–T20 回归覆盖（V21-28 前置）

V21-28 = 重放 V2.0 T01–T20。下表为 T 编号 → M 批次 → 套件位置 → 与本批基线的关系。本批已实测 V2.0 验收套件全绿（131 叶/0 失败/0 跳过），作为 V21-28 的回归基线。

| T 项 | M 批次 | 套件 | 本批基线状态 |
|---|---|---|---|
| T01/T06/T07/T08 | M2 | `acceptance/m2` | 复跑通过（18 函数） |
| T02/T03/T04/T05 | M1 | `acceptance/m1` | 复跑通过（23 函数） |
| T09/T10/T11/T12/T13/T18/T19 | M3 | `acceptance/m3` | 复跑通过（23 函数） |
| T14/T15/T16/T19Full | M4 | `acceptance/m4` | 复跑通过（32 函数） |
| T17/T20 + T01–T20 映射 | M0 + M5 | `acceptance/m0` `acceptance/m5` | 复跑通过（13 + 22 函数） |

回归命令（与 docs/v2/QA-PLAN.md §6 一致，`-race`）：`go test -race -count=1 -tags=mX ./acceptance/mX/...`（X∈0..5）。沿用保管既有 V2.0 已知边界：**网关附加延迟 p95 仍未达 50ms**（详见 M5-ACCEPTANCE-REPORT）；此边界转移到 V21-27 性能口径（下节）。

## 4. 61 条旧路由 / 深链 / 查询参数 / 锚点 / 单项角色 / 企业账号（V21-26 + D-01..D-06）

- 清单唯一真源：[`browser/manifest.mjs`](browser/manifest.mjs) 的 `ROUTES61`（61 条）与 `NEW_ENTRIES_V21`（5 个新增入口）；计数断言 `count61 === 61`。
- 断言口径（A-CONTRACTS §1.1 D-02/D-06）：
  1. 每条 `/{旧路由ID}` 在启动/刷新/popstate 时 `replaceState` 重定向到规范路径并**保留 `?query` 与 `#hash`**；
  2. 旧节点监控 → 算力池「节点标签」；旧集群详情有验证映射才跳新详情，否则历史只读页；旧资源池 → 历史池详情，**禁止**按名跳全厂池；
  3. 权限重检沿用 V2.0 判定（不新增 action、不放宽），空组隐藏、单项直达，无权限返回无权限页/隐藏受限字段，财务金额默认隐藏；
  4. 企业控制台独立，企业可见本租户服务/权益/用量/账单，**不显示物理拓扑与内部标识**；
  5. 360px 筛选收抽屉、表格局部横滚、保留对象名与操作入口；768px 可收起侧栏；侧栏隐藏滚动条但保留触控/滚轮/键盘/焦点滚动。
- 执行载体：`node qa/v2.1/browser/run-v21-browser.mjs`（复用 `web/tests/browser/cdp.mjs`，零新依赖；三档视口 `VIEWPORTS`）。**完整 61 深链 + 角色/企业走查待 F 集成后执行**，本批先交付清单 + 视口冒烟 + 断言骨架，结果标注 pending。

## 5. 隔离模拟底座 / SSH / Agent / Kubernetes / 推理 → 真实业务事务 + 计量

首期（D-23/D-24/D-25）：模拟底座/SSH/Agent/Kubernetes/推理，走**真实业务事务与计量链路**（非同态演示）。QA 侧隔离底座满足：

| 底座孤岛 | 隔离手段 | 取证 |
|---|---|---|
| 单机模拟（SSH/Agent/K8s/推理） | `qa/v2.1/scripts/isolated-server.sh`：`DATA_FILE`/`OBJECT_DIR` 指向 `/tmp` 副本，`WEB_DIST_DIR=""` | 服务器日志、脱敏 traceId/requestId、domain 事件断言 |
| 适配器故障注入 | `backend/acceptance/qa/fixtures/faults.go`（Bootstrap/Agent/Cluster/Receipt 四类矩阵） | 注入点开关 + 断言状态轴流转 |
| 计量/账本 | 沿用 V2.0 metering/billing 真实写链（成功业务量唯一计费、失败尝试保留成本） | `acceptance/m3/m4` 回归 + Trace 下钻 |
| 专属租户/隔离 | `fixtures.DedicatedTenant`（isolation=exclusive），空闲不借他租户 | V21-11 借卡拒绝断言 |

**硬边界**：模拟器仅虚拟引用，不接触用户机器/真实 SSH/kubeconfig；进入实机阶段前需另验底座协议/OS 责任/主机身份/凭据轮换/硬件互联/集群恢复/隔离强度/真实模型性能/退租清理——未通过前只可标「模拟投建」。

## 6. D/E 集成验收（真实写入口复跑 G-1..G-6）

E Track 落地时，QA 用**真实写路径**（planning/capacity 的 Reserve/activate/Move + commerce 合同激活同一 `CommitM2`）复跑以下金标，**不得**以 `v21` 包纯函数结果或读侧兜底冒充：

| 金标 | 真实写入口断言 |
|---|---|
| G-1 禁跨快照拼峰 | 同窗两可行点 (50k,6k)/(30k,10k)，请求/累计 (50k,10k) → `CAPACITY_CONFLICT`；单点各自可行 |
| G-2 显式零售 0 不回退 | eligible+可行集非空+committed=0/0 → `SELLABLE_ZERO`，历史基线不回退 |
| G-3a 版本过期 | 预览 v0、提交 v1 → `SUPPLY_VERSION_STALE`，旧锁定 35k/7k 不变 |
| G-3b 资格失效 | 提交 eligible=false → `NOT_ELIGIBLE`，旧锁定不变 |
| G-4 S/gap 钳制 | C=20k/4k、L=35k/7k → S=0、gap=15k/3k（不再负 Surplus） |
| G-5 累计联合点 | 已锁 30k/6k + 新增 20k/4k → 累计 50k/10k 拒绝；累计落单点放行 |
| G-6 C3 同窗并行+overlap | 不同 supplyId A/B 同窗各锁成功、去重不翻倍；同一 supplyId 重叠时窗 → `CAPACITY_CONFLICT` |

同时覆盖（§3.3 冻结约束的写路径面）：
- **不同 supplyId 共享瓶颈预算**：A/B 独立物理分配同窗并行；若复用同一物理分配或共享同一瓶颈预算且未显式共同核算 → 时窗排他或统一扣减；
- **故障后释放旧锁**：C2 规定版本过期/资格失效必须「不落部分预占、不释放/改写既已确认旧锁定」，仅释放**本次增量**；
- **展示兜底 ≠ 权威可售**：`buildLineCaps` 零值回退 `baselineCapacity`/`Input*` 与「分别取最大值」只允许读侧展示兜底，**写路径禁沿用**；读面若展示兜底数，必须标注「不可计算/不可售」而非权威可售（06-delivery §6）。

## 7. 已识别缺陷 / 风险（反馈总控与对应 Track，本批不擅自改 Track 代码）

1. **G-6 金标 A/B 分配口径与 R24 不一致**（观察项，非阻塞）：`backend/internal/v21/capacity_contract_test.go` 的 `TestGoldenC3IndependentParallelSameWindowAndOverlap` 用 A=8 单元/B=2 单元（"A mixed, B mixed"）演示 C3 并行，而 R24（`docs/v2.1/04-rules.md` §R24 / A-CONTRACTS §3.4 V21-13）规定 A 分离线联测 6 单元、B 混合线 4 单元。两者总和一致（10 单元 50k/10k，L 35k/7k，S 15k/3k），但**分线 committed 不同（8/2 vs 6/4）**。E 落地 R24 48 卡夹具 V21-13 时必须按 R24 的 6/4 口径复跑，不得沿用 G-6 的 8/2。→ 归 E Track + 契约复核。
2. **DIFF-2/3/4 阻塞对外口径**：维护扣减、供给版本/资格禁用、多商品去重未实现，物理故障不能使旧台账失售。落地前不得宣称台账口径对外达标。→ 归 D/E Track（A-CONTRACTS §未覆盖项 1）。
3. **`GET /api/v2/operations/{id}` 恒 completed**：无独立任务服务，V21-05/06/08/19/20 的异步语义当前为模拟/同步写路径。→ 归 C/F Track（§未覆盖项 2）。
4. **DIFF-7 路由通配**：`/api/v2/capacity/{id}/slices` 与 M1 `GET /api/v2/capacity/lines/{id}` 通配重叠，§3.5 已冻结台账读面 `/api/v2/capacity/ledgers/...`，F 集成收口须做冲突回归（`qa/scripts/baseline-smoke.sh` 沿用）。→ 归 B/F Track。
5. **V2.0 已知性能缺口转入 V21-27**：非流式单飞 p95 260.8ms、流式 70.9ms 未达 50ms 网关附加延迟目标；V21-27 须按同设备/同状态规模/相同持久性策略、注入 0/50/200ms 上游、并发 1/8/32 实测，分列受理与完成时长，不得以减少持久性或批量行达标替代。
6. **基线 2 条 SKIP 为性能门槛**：`TestM2ECapacityGovernance`（`TF_M2E_CAP=1`）与 `TestM3WritePathPerf`（`TF_M3W_PERF=1`）是显式 gated 的性能 harness，默认回归不跑（见 [BASELINE.md](BASELINE.md)），V21-27 需按需单独执行并记录。

## 8. 目录与运行入口

| 入口 | 命令 | 说明 |
|---|---|---|
| 金标 + 夹具自检 | `bash qa/v2.1/scripts/run-golden.sh` | 7 金标 + 契约守卫 + 夹具 10 自检 |
| V2.0 回归基线 | `bash qa/v2.1/scripts/run-regression.sh` | internal + acceptance/m0..m5（`-race`） |
| 隔离服务器 | `source qa/v2.1/scripts/isolated-server.sh && v21_server_start` | 供 HTTP/浏览器断言，自清理 |
| 浏览器（D4 骨架） | `node qa/v2.1/browser/run-v21-browser.mjs` | 视口冒烟 + 61 深链断言占位 |