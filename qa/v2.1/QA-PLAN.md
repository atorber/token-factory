# Token 工厂 V2.1 · QA 计划与验收矩阵（第二批：集成阶段验收）

- 基线：`main` @ `0961d83` 已合入 `atorber/tf-v2.1-qa`（merge `68c3918`，仅 QA/夹具/证据文件）；首份基线 `main` @ `108833a`（见 [BASELINE.md](BASELINE.md)）
- 状态：**集成阶段验收完成（A 契约 + B/E/D 集成；C 未合入、F 未开始）**。本阶段报告：[QA-REPORT.md](QA-REPORT.md)；缺陷清单：[DEFECTS.md](DEFECTS.md)；原始证据：`evidence/{acceptance,browser}/`
- 依据：`docs/v2.1/` 七册、`docs/v2.1/contracts/A-CONTRACTS.md`（§3 C1/C2/C3、G-1..G-6、§3.5 DIFF-7、§6 证据口径、§1 默认值/八项导航/61 旧路由）、`docs/v2/QA-PLAN.md` 与 `M5-ACCEPTANCE-REPORT.md`、`qa/` 脚本、`backend/acceptance/{m0..m5,perf}/` V2.0 套件
- 边界：只改测试/夹具/脚本/证据目录（`qa/v2.1/**`、`backend/acceptance/qa/**`）；不改 `docs/v2.1` 七册与 A-CONTRACTS、不改生产代码、不碰 `data/`、不接真实机器/SSH/kubeconfig/凭据

## 0. 总览

独立 QA（不改生产代码）交付产物：

| 产物 | 位置 | 内容 |
|---|---|---|
| QA 计划与验收矩阵 | 本文件 | V21-01..V21-28 × 阶段/夹具/测试类型/证据级别(D0–D4) + T01–T20 回归 + 61 旧路由 + D/E 集成复验 |
| 本阶段 QA 报告 | [`QA-REPORT.md`](QA-REPORT.md) | 集成阶段验收摘要、套件计数、D/E 集成独立复跑结论、浏览器走查、待 C/F 项、边界 |
| 本阶段缺陷清单 | [`DEFECTS.md`](DEFECTS.md) | D-B-01/D-B-01b/D-B-02（High）、D-B-03/D-E-01（Low）：文件行号、证据路径、复现命令 |
| 隔离夹具与脚手架 | [`backend/acceptance/qa/fixtures/`](../../../backend/acceptance/qa/fixtures/) · [`seed/`](../../../backend/acceptance/qa/seed/main.go) · [`browserseed/`](../../../backend/acceptance/qa/browserseed/main.go) · [`v21_integrated_test.go`](../../../backend/acceptance/qa/v21_integrated_test.go) · [`scripts/`](scripts/) · [`browser/`](browser/) | R24 48 卡、无权限工厂/专属租户/待验收机型/跨中心池、R26 成本、适配器故障注入；隔离服务器/回归/金标/B HTTP/真实 server 二进制验收/浏览器脚本；M1 隔离夹具种子与 V2.1 浏览器种子；61 路由清单 + 真实 Chrome 走查 |
| 基线验证记录 | [`BASELINE.md`](BASELINE.md) | 首份基线：A 金标 7/7、build/vet、internal 260/0/2、V2.0 验收 131/0/0 |
| 证据规范 | [`evidence-spec.md`](evidence-spec.md) | 同一提交证据口径、环境/夹具/断言/观测/失败/跳过、D/E 金标与浏览器/性能证据 |
| 原始证据 | [`evidence/acceptance/`](evidence/acceptance/) · [`evidence/browser/`](evidence/browser/) | a-golden.txt、golden-fixtures.txt、regression-summary.txt、integration/e/d/b-suite.txt、b-http-acceptance.json、browser-pages.json、browser-d4.txt、v21qa.txt、baseline-smoke.txt、suites-summary.txt、shots/（19 张）与独立 D4 16 张截图 + v21-browser-results.json |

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

阶段 B 中心与节点 / C 接管与集群 / D 产线与服务 / E 经营与核算 / F 联验。夹具：R24 48 卡 + 无权限工厂 + 专属租户 + 待验收替代机型 + 跨中心历史池。现状列为**集成阶段（main@0961d83 合入 QA 分支）实测结果**；C 未合入、F 未开始，相关项保持「待 C 合入/待 F」，不标通过。证据见 [QA-REPORT.md](QA-REPORT.md) 与 `evidence/`。

| 编号 | 操作或故障 | 归属 | 所需夹具 | 测试类型 | 目标级别 | 现状（集成阶段实测） |
|---|---|---|---|---|---|---|
| V21-01 | 新建中心/工厂、幂等、中途落盘失败 | B | 空库 + 落盘失败钩子 | HTTP + 模拟器断言 | D3 | **通过（B HTTP 隔离 + b 套件故障注入）**：中心草稿/重复 409/校验/工厂+唯一池原子/幂等重放/同键异体 409/归档阻断/无孤儿；落盘故障注入由 `acceptance/b` 通过 |
| V21-02 | 跨中心绑定/跨厂查询/撤权重放 | B+E | 双中心 + 无权限工厂 | HTTP + 模拟器断言 | D3 | **部分通过**：B 跨中心 409/同中心幂等/跨厂 403/撤销即失效/字段裁剪通过；**缺陷 D-B-01、D-B-01b**；E 读面访问规则 `acceptance/e` 通过；独立真实 server 鉴权（匿名 401/跨厂 403/本厂 200/无权限 Reserve 403）通过 |
| V21-03 | 分批交付、重复序列号/重复卡/差异机 | B | 交付批次夹具 + 领域事件 | HTTP + 领域事件断言 | D3 | **通过（B HTTP 隔离）**：pending/重复 409/2 台 16 卡/三类异常/无重复 UUID/数量不符阻断/跨批重复隔离 |
| V21-04 | 计划外替代机型到货/试租/认证后重算 | B+E | 待验收替代机型 offer | HTTP + 模拟器断言 | D3 | **B 部分通过（HTTP）**：未确认不替换/未认证仅试租/认证后重算交期成本并替换；**D-E-02**：重算值为调用方传值回显，未与成本/交期模型联动；E 侧核算口径待后续复核 |
| V21-05 | SSH 身份不符/安装中断/重复注册 | C | BootstrapAdapter 故障注入 | 模拟器断言 + 领域事件 | D3 | **待 C 合入**（C `85af7c8`+`1eccab2` 未合入） |
| V21-06 | Agent 失联/证书轮换/旧代次乱序 | C | AgentTransport 故障注入 | 模拟器断言 + 领域事件 | D3 | **待 C 合入** |
| V21-07 | 两集群抢同一节点 | C | 双集群并发 | HTTP 并发 + 模拟器断言 | D3 | **待 C 合入** |
| V21-08 | 控制面已建成员部分失败/重启 | C | ClusterAdapter 部分入群 + WAL 恢复 | 模拟器断言 | D3 | **待 C 合入** |
| V21-09 | 地址冲突/设备插件缺卡/探测失败 | C | 地址/插件故障注入 | 模拟器断言 | D3 | **待 C 合入** |
| V21-10 | 双组分同卡/相邻时段再分配 | C | 组并发 + 领域事件 | HTTP 并发 + 领域事件断言 | D3 | **待 C 合入** |
| V21-11 | 两机凑八卡/跨租户借专属卡 | D | R24 卡位 + 专属租户 | 模拟器断言 | D2/D3 | **通过（D2 纯函数 + QA 真实 HTTP D3）**：`TestV211WholeMachineAndExclusive`；独立 server `POST /api/v2/placement-previews` 验证 4+4 凑 8 卡 → `fragment`、跨租户借专属卡 → `isolation`，均无分配 |
| V21-12 | 混合线扩容预热失败/分离线 D 扩容 | D | 预热失败注入 | 模拟器断言 + 领域事件 | D3 | **部分（D2）**：`TestV2112UnprovenScaleNotSellable`/`TestV2112SupplyVersionGateOnFault` 为纯函数/资格门；**未验**预热失败增量释放、P 保持、分离线 D 扩容与事件 → 待 D/E/F 补 D3 |
| V21-13 | R24 正常 + 重复挂商品端点 | D+E | R24 + 多商品端点 | HTTP + 领域事件 + CapacityPoint | D3 | **通过（D/E 套件 + 集成 R24 6/4 + QA 真实 server）**：`TestV2113SupplyDedup`、`TestE_R24NormalParallelAndDedup`、`TestIntegrationR24NormalParallelAndFaultMigration`、`TestQA_V21_13_*`；注意真实 server 绑定 `supplyId` 空（D-DE-01） |
| V21-14 | A·D 故障后迁移两单元 | D+E | R24 失效 | HTTP + 模拟器断言 + G-4/G-6 | D3 | **通过（集成 + D/E 套件 + QA 真实 server 故障重启）**：迁移 2 单元 A→B，C/L/S/gap 正确，合计不变 |
| V21-15 | 命中率 70→40 | E | LowHitStress 夹具 | HTTP + 领域事件 | D3 | **通过（D/E 套件）**：`TestV2115HitRateDrop`、`TestE_V21_15_LowHitStressBorneByFactory`（miss 15k→30k、不加价、锁定不变、状态 recorded）；独立「保供动作」对象断言待补证 |
| V21-16 | 指定模型失效/智能候选切换 | D | 路由回放夹具 | HTTP 回放 + 领域事件 | D2/D3 | **部分（D2 + V2.0 m3 回归）**：`TestV2116DesignatedNoSwitch`、`TestDirectedDispatchGuards` 为纯函数；`DesignatedModelOK/ModelSwitchAllowed` 非 production 调用点，真实数据面护栏由 V2.0 m3 回归覆盖；V2.1 HTTP 回放/尝试审计待 D/F 补 D3 |
| V21-17 | 流式中断/批量行重试/跨集群重复 | D | 流式/批量/重放故障注入 | HTTP + 领域事件 | D3 | **部分（D2 + V2.0 m3 回归）**：`TestV2117StreamBatchRetryCrossCluster` 为纯函数；`RetryAllowed/BatchRowReusable` 在 production 无调用点；V2.0 m3 回归覆盖流式中断不拼接/批量成功行复用不重复扣费；V2.1 级跨集群幂等 HTTP 验收待 D/F |
| V21-18 | 合同终止后发起请求 | E+D | 活跃+终止合同 | HTTP + 权益断言 | D3 | **通过（E 套件）**：`TestE_V21_18_ContractTerminationStopsRightsOnlyForThatContract` |
| V21-19 | 集群升级/退群/退租影响锁定 | C+D+E | 影响预览夹具 | HTTP 预览 + 模拟器断言 | D3 | **待 C 合入**（D/E 写路径就绪，联动语义待 C 落地） |
| V21-20 | 退租回执超时/重复 | B/E | 回执超时/重放故障注入 | 模拟器断言 | D3 | **B 部分通过（HTTP 隔离）**：超时待核对 disputed/回执生效一次/重复拒绝/租约保留可查；E 账期联动待后续 |
| V21-21 | 换卡/改名/转岗/跨集群重试后查询 | E | 追溯夹具 | HTTP 追溯查询 | D3 | **待 E/F**（本阶段 e 套件未含该用例，未验收） |
| V21-22 | 80 元整机/重复导入/零产量/跨期调整 | E | R26 金标夹具 | HTTP + 金标算例 | D3 | **主路径通过（E 套件 + QA 真实 server）**：`TestE_V21_22_*`、`TestQA_V21_22_*` 拆分 40/20/20、去重、守恒、缺证据、舍入；零产量单位成本空由 `internal/costing` D2 覆盖；**跨期调整未验** → 待 E/F 补 |
| V21-23 | 旧池跨中心/缺清单/重复演练 | F | 旧 state.json + 映射清单 | HTTP 只读 + 模拟器断言 | D3 | **待 F** |
| V21-24 | 崩溃/回执丢失/检查点损坏 | C+E+F | WAL 故障钩子 | 模拟器断言 | D3 | **待 C/F**（C 合入后联动复验） |
| V21-25 | 浏览器空中心→首笔调用+换角色撤权 | F | 隔离数据 + Chrome | **页面点击** + HTTP（真实 Chrome） | **D4** | **待 F**（本阶段空库浏览器局部核对发现 D-B-02 /overview 崩溃） |
| V21-26 | 桌面/360/768/旧深链/单项角色/企业账号 | F+A | 61 旧路由 + 多角色 | **页面点击** + HTTP（真实 Chrome） | **D4** | **部分通过（真实 Chrome 隔离数据）**：独立 D4 93/93 断言 —— 61/61 旧深链重定向保留 query/hash 与期望面包屑、9/9 新入口、5 角色期望导航 oracle（无空组）、1440/768/360 无横向溢出、360 抽屉可开并点击导航、guosen 仅企业控制台且无内部标识泄漏、planner 无权限直达被拒、产能台账兜底显示「不可售」；**剩余**：8 组导航在 1440/360 无需滚动→键盘/滚轮滚动未触发（V2.0 run-final-ui 既有回归未复跑）、企业控制台逐页交互走查待 F |
| V21-27 | 心跳高峰/任务积压/在线调用叠加 | F | 负载夹具 | HTTP 负载 + 性能观测 | D3 | **待 F**（沿用 V2.0 性能缺口登记，见 §7.5） |
| V21-28 | 重放 V2.0 T01–T20、三渠道/调用/月结 | F | M5 套件 | HTTP + 页面点击 | D3/D4 | **待 F**（V2.0 回归基线已复跑：m0–m5 131/0/0、internal 315/0/2；V2.1 三渠道/月结页面点击待 F） |

**已达标项（本批实测，见 [BASELINE.md](BASELINE.md) 与 [QA-REPORT.md](QA-REPORT.md) §10）**：A 契约骨架 `backend/internal/v21/` 编译/静态检查通过（D1）；7 条 `TestGolden*` 金标与契约常量/类型/敏感字段守卫通过（D2）；`backend/acceptance/qa/fixtures` 夹具自检 **11/11** 通过（D2，R24/R21/R26/C3 算术可复算；首份“10”为误计已更正）。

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
- 执行载体：`bash qa/v2.1/scripts/run-browser-d4.sh`（种子 `backend/acceptance/qa/browserseed` + 隔离演示服务 + 真实 Chrome；`qa/v2.1/browser/run-v21-browser.mjs`，复用 `web/tests/navigation/lib.mjs` & `cdp.mjs`，零新依赖）与 `PORT=18786 bash qa/v2.1/scripts/run-browser.sh`（`run-v21-pages.mjs` 现行页面走查）。**本阶段已真实执行 93/93 断言（61/61 深链 + query/hash + 角色 oracle + 企业账号 + 兜底）**；企业控制台逐页交互与侧栏键盘/滚轮滚动复验留 F。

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

## 7. 已识别缺陷 / 风险（反馈总控与对应 Track，QA 不擅自改 Track 代码）

**本阶段（集成验收）新发现（完整条目见 [DEFECTS.md](DEFECTS.md)，含文件行号与复现命令）：**

- **D-B-01（High）**：B 读接口与 `/compute/pool` 页面无 `factoryId` 查询恒 403（身份作用域精确匹配空串不等默认工厂），页面恒空态。证据：`b-http-acceptance.json` B-FINDING.1..3、`browser-pages.json` E2E.B.pool、截图 `03-compute-pool.png`。
- **D-B-01b（High）**：身份授权 API 仅允许默认工厂 `scope.factoryId`（`validateGrantRequest`），新建工厂无法经真实 API 授权读写。证据：B-FINDING.4（422 `scope.factoryId 必须为默认工厂`）。
- **D-B-02（High）**：空库 `/overview` 运营总览页崩溃（`/api/v1/ops/overview` 空切片序列化为 JSON `null`，页面 `.map` 抛 TypeError 白屏）。证据：`browser-pages.json` E2E.OVERVIEW、截图 `00-overview-empty.png`。
- **D-DE-01（High）**：真实 server `main.go` 只接 `WithBindingsStore` 未接 `WithSupplyResolver` → 服务绑定 `supplyId` 恒空，DIFF-4/C3 稳定供给在真实运行时未建立（集成测试手工注入）。证据：`v21qa.txt` `GAP-1`、`main.go:170-177`、`routing/service.go:154-156`。
- **D-DE-02（High）**：真实 server 无共享瓶颈预算/成员来源（`main.go:149-158` 注释明示）→ 共享瓶颈未统一扣减，真实路径 X 7 单元后 Y 4 单元仍 201；集成测试经显式 `WithBottleneckGroups` 才通过。证据：`v21qa.txt` `GAP-2`。
- **D-B-03（Low）**：空库下 `factory-default` 仅 `LegacyFactory` 投影未入 `st.Factories`，`bind-factory` 404。证据：B-02.2b。
- **D-E-01（Low）**：E 产能台账页缺「模拟环境」标识（B/D 页均有）。证据：`browser-pages.json` E2E.E.mockMark、截图 `09-capacity-ledger.png`。
- **D-E-02（Low）**：V21-04「认证后重算交期和成本」为调用方传值回显，未与成本/交期模型联动重算。证据：`inventory.go:290-294`、`v21_b_test.go:326-334`。
- **D-QA-01（Low）**：既有 `qa/scripts/baseline-smoke.sh` 在当前 main 无法启动（非演示配置校验 + 预建非空 data/objects）；`qa/v2.1/scripts/baseline-smoke.sh` 修正版 8/8 通过。证据：`baseline-smoke.txt`。
- **Blocker：0**。

**首份 QA 已登记（沿用，部分状态更新）：**

1. **G-6 金标 A/B 分配口径与 R24 不一致**（观察项，非阻塞）：`TestGoldenC3IndependentParallelSameWindowAndOverlap` 用 8/2 单元，而 R24（`docs/v2.1/04-rules.md` §R24 / A-CONTRACTS §3.4 V21-13）为 6/4。本阶段集成验收按 R24 **6/4** 通过；口径差仍待契约复核。→ 归 E Track + 契约复核。
2. **DIFF-2/3/4 状态更新**：维护扣减（`TestE_MaintenanceDeductsCommitted`）、D 供给资格/版本接线（`backend/cmd/server/main.go:141-147` `planning.WithSupplyQualifier` → `qualitySvc.CurrentEligibility`）已在集成中落地并复跑通过；**但真实 server 仍缺两项接线**：① `WithSupplyResolver`（绑定 `supplyId` 恒空，D-DE-01）；② 共享瓶颈预算/成员来源（`main.go:149-158`，D-DE-02）。集成测试因显式注入 resolver/budget 而通过，不得据此宣称真实运行时 C3/DIFF-4 达标；须补齐后按 `qa/v2.1/scripts/run-qa-acceptance.sh` 复验 tripwire。→ 归 D/E/F 集成 + 契约复核。
3. **`GET /api/v2/operations/{id}` 恒 completed**：无独立任务服务，V21-05/06/08/19/20 的异步语义当前为模拟/同步写路径。→ 归 C/F Track（§未覆盖项 2）。
4. **DIFF-7 路由通配**：`/api/v2/capacity/{id}/slices` 与 M1 `GET /api/v2/capacity/lines/{id}` 通配重叠，§3.5 已冻结台账读面 `/api/v2/capacity/ledgers/...`；集成套件 `TestIntegrationRouteCoexistence` 与 `TestE_LedgerRoutesCoexistWithLineRoute` 已复跑通过（共存不遮挡）。F 集成收口仍须做冲突回归（`qa/scripts/baseline-smoke.sh` 沿用）。→ 归 B/F Track。
5. **V2.0 已知性能缺口转入 V21-27**：非流式单飞 p95 260.8ms、流式 70.9ms 未达 50ms 网关附加延迟目标；V21-27 须按同设备/同状态规模/相同持久性策略、注入 0/50/200ms 上游、并发 1/8/32 实测，分列受理与完成时长，不得以减少持久性或批量行达标替代。
6. **2 条 SKIP 为性能门槛**：`TestM2ECapacityGovernance`（`TF_M2E_CAP=1`）与 `TestM3WritePathPerf`（`TF_M3W_PERF=1`）是显式 gated 的性能 harness，默认回归不跑（本阶段仍 2 SKIP），V21-27 需按需单独执行并记录。

## 8. 目录与运行入口

| 入口 | 命令 | 说明 |
|---|---|---|
| 金标 + 夹具自检 | `bash qa/v2.1/scripts/run-golden.sh` | 7 金标 + 契约守卫 + 夹具 **11** 自检 |
| V2.0 回归基线 | `bash qa/v2.1/scripts/run-regression.sh` | internal + acceptance/m0..m5（`-race`） |
| 回归证据汇总 | `bash qa/v2.1/scripts/run-regression-summary.sh` | internal/m0..m5 计数 → `evidence/acceptance/regression-summary.txt` |
| D/E 集成验收 | `bash qa/v2.1/scripts/run-integration.sh` | `-tags=integration` 6 用例 + e/d/b 套件 → `evidence/acceptance/*-suite.txt` |
| B 集成验收（隔离 HTTP） | `PORT=18773 bash qa/v2.1/scripts/run-b-acceptance.sh` | 隔离 server 真实 HTTP + admin 身份 API 建主体 → `evidence/acceptance/b-http-acceptance.json` |
| 隔离服务器 | `source qa/v2.1/scripts/isolated-server.sh && v21_server_start` | 供 HTTP/浏览器断言，自清理（支持 `V21_WEB_DIST_DIR`、`V21_PRESEED=1`） |
| 浏览器现行页面（D4） | `PORT=18786 bash qa/v2.1/scripts/run-browser.sh` | 真实 headless Chrome：8 导航/61 深链/三档视口/B/D/E 页面/权限/空态 → `evidence/browser/` |
| 独立 QA 真实 server 验收 | `bash qa/v2.1/scripts/run-qa-acceptance.sh` | 真实 `cmd/server` 二进制 + `-tags=v21qa`：G-1..G-6/R24 故障迁移/V21-01/11/22/兜底/路由/鉴权 + 缺口 tripwire → `evidence/acceptance/v21qa.txt` |
| 独立 QA 浏览器 D4 | `bash qa/v2.1/scripts/run-browser-d4.sh` | 种子 `browserseed` + 真实 Chrome：61 深链 query/hash + 5 角色 oracle + 9 新入口 + 三档视口/抽屉 + 企业账号 + 兜底 → 93 断言 + 结果 JSON/截图 |
| V2.0 基线冒烟（修正版） | `bash qa/v2.1/scripts/baseline-smoke.sh` | 隔离演示模式修复原脚本启动问题 → 8/8 OK → `evidence/acceptance/baseline-smoke.txt` |
| 真实 server 缺口 tripwire | `cd backend && go test -count=1 -tags=v21qa -v ./acceptance/qa/ -run TestQA_GapTripwires` | 观测 D-DE-01（binding supplyId 空）与 D-DE-02（共享瓶颈未扣减）；修复后应翻转为验收断言 |
