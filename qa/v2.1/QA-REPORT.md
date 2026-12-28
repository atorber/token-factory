# V2.1 终验独立 QA 报告（final main d32c7f4）

- QA 分支：`atorber/tf-v2.1-qa` · 阶段提交：merge `main@d32c7f4` → `76ba2db`（本地，未推送、未合 main）
- 验收日期：2026-12-29 · 环境：darwin/arm64 · go1.24.3 · Node v26.14.0 · 真实 headless Chrome（159.0.8154.113）
- 范围：已合入 main 的 A（契约）、B（中心与节点）、C（接管与集群）、D（产线与服务）、E（经营与核算）、F 前置接线（D/E 写入口适配、真实 server supply resolver + 共享瓶颈预算）；F 阶段完整联验仍在 `atorber/tf-v2.1-f` 分支进行中。
- 原则：仅修改 `qa/v2.1/**`、`backend/acceptance/qa/**` 测试/夹具/证据；未改生产代码、`docs/v2.1` 七册、`A-CONTRACTS`、`docs/v2`、`acceptance/m5`、`data/`；未推送/未合 main；浏览器仅用隔离数据 + headless；不接真实机器/SSH/kubeconfig/凭据。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| 缺陷 | **Blocker 0 / High 0 / Medium 0 / Low 3（OPEN）**；本批 **7 项已修复并复验 CLOSED**（D-B-01/01b/02/03、D-E-01、D-DE-01/02）；新增 1 项 D-DOC-01（见 [DEFECTS.md](DEFECTS.md)） |
| A 契约金标 + 守卫 | 金标 **7/7 PASS**；契约守卫 3/3；QA 夹具自检 **11/11** |
| 既有 V2.0 回归 | internal **350 PASS / 0 FAIL / 2 SKIP**（门控性能 harness）；m0–m4 **109/0/0**；**m5 21/1/0**（1 FAIL = D-DOC-01 契约同步） |
| C 集成验收（`-tags=c`） | **8/8 PASS**（V21-05/06/07/08/09/10/19(C)/24(C) + 接管读面） |
| D/E 集成验收（真实写入口） | `-tags=integration` **6/6**；`-tags=e` **22/22**；`-tags=d` **14/14**；`-tags=b` **6/6** |
| B 集成验收（真实隔离 HTTP） | **47/47 检查点**（D-B-01/01b/03 修复后全绿） |
| 独立 QA 真实 server 二进制（v21qa） | **14 PASS / 0 FAIL / 0 SKIP**（4 条 D-DE-01/02 翻转断言 + 10 条独立 QA）+ 夹具 11/11 |
| 浏览器现行页面（真实 Chrome） | **24/24 PASS**（D-B-02 空库总览、D-E-01 模拟标识修复后全绿） |
| 独立 QA 浏览器 D4（V21-26 深链/角色/兜底） | **93/93 PASS**：61/61 旧深链、9/9 新入口、5 角色导航 oracle、三档视口/抽屉、企业账号无泄漏、兜底不可售、无权限直达被拒 |
| V2.0 baseline-smoke（修正版） | **8/8 OK**（D-QA-01 结论登记） |
| 切换建议 | **可切**（详见 §9）——不得以任何模拟/HTTP 结果冒充实机；m5 契约同步（D-DOC-01）与 V21-12/16/17/21/22(跨期)/23/25/27/28(F) 单列待办 |

## 2. 环境与隔离

- 隔离服务器：`qa/v2.1/scripts/isolated-server.sh`（`DATA_FILE`/`OBJECT_DIR` 指向 `/tmp/tf-v21-isolated.*`；浏览器走查 `WEB_DIST_DIR` 指向重建后的 `web/dist`；自清理）。
- 浏览器：`qa/v2.1/browser/run-v21-pages.mjs` + `run-v21-browser.mjs`（复用 `web/tests/browser/cdp.mjs` + `web/tests/navigation/lib.mjs`，真实 headless Chrome，零新依赖）。
- 证据目录：`qa/v2.1/evidence/{acceptance,browser}/`（原始 JSON/日志 + 19 张现行页走查截图 + 16 张独立 D4 截图 + `v21-browser-results.json`）。
- 仓库 `data/` 全程未读写；未使用真实机器、SSH、kubeconfig 或任何凭据；测试主体均为隔离库内经真实 admin 身份 API 创建/授权的临时主体。

## 3. 套件与命令（本阶段实测，可复跑）

| 套件 / 脚本 | 命令 | 实测结果 | 证据 |
|---|---|---|---|
| A 金标 + 守卫 + 夹具 | `bash qa/v2.1/scripts/run-golden.sh` | 金标 7/7；守卫 3/3；夹具 11/11；0 FAIL | [`a-golden.txt`](evidence/acceptance/a-golden.txt)、[`golden-fixtures.txt`](evidence/acceptance/golden-fixtures.txt) |
| V2.0 回归汇总 | `bash qa/v2.1/scripts/run-regression-summary.sh` | internal 350/0/2；m0 13、m1 23、m2 18、m3 23、m4 32、m5 21/1/0 | [`regression-summary.txt`](evidence/acceptance/regression-summary.txt) |
| C 集成 | `go test -count=1 -tags=c ./acceptance/c/...` | 8/0/0 | [`c-suite.txt`](evidence/acceptance/c-suite.txt) |
| D/E 集成 | `bash qa/v2.1/scripts/run-integration.sh` | integration 6/0/0；e 22/0/0；d 14/0/0；b 6/0/0 | [`integration-suite.txt`](evidence/acceptance/integration-suite.txt)、[`e-suite.txt`](evidence/acceptance/e-suite.txt)、[`d-suite.txt`](evidence/acceptance/d-suite.txt)、[`b-suite.txt`](evidence/acceptance/b-suite.txt) |
| B 集成（隔离 HTTP） | `PORT=18773 bash qa/v2.1/scripts/run-b-acceptance.sh` | 47 检查点：47 PASS / 0 FAIL | [`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json) |
| 浏览器现行页面 | `PORT=18786 bash qa/v2.1/scripts/run-browser.sh` | 24 检查点：24 PASS / 0 FAIL | [`browser-pages.json`](evidence/browser/browser-pages.json)、[`shots/`](evidence/browser/shots/) |
| 独立 QA 真实 server（v21qa） | `bash qa/v2.1/scripts/run-qa-acceptance.sh` | 14 PASS / 0 FAIL / 0 SKIP | [`v21qa.txt`](evidence/acceptance/v21qa.txt) |
| 独立 QA 浏览器 D4 | `bash qa/v2.1/scripts/run-browser-d4.sh` | 93/93 | [`v21-browser-results.json`](evidence/browser/v21-browser-results.json)、[`browser-d4.txt`](evidence/acceptance/browser-d4.txt) |
| V2.0 基线冒烟 | `bash qa/v2.1/scripts/baseline-smoke.sh` | 8/8 OK | [`baseline-smoke.txt`](evidence/acceptance/baseline-smoke.txt) |
| 构建/静态检查 | `cd backend && go build ./... && go vet ./...` | OK（含 `acceptance/qa`、`fleet`、`clusters` 等新增） | 本报告记录 |
| Web 构建 | `cd web && npm run build` | OK | 本报告记录 |

## 4. B/C/D/E 集成验收明细

### 4.1 B 集成（真实隔离 HTTP，47/47）

证据：[`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json)（47 检查点，D-B-01/01b/03 修复后全绿）。

- **V21-01**：中心草稿/重复 409/校验/工厂+唯一池原子/幂等重放/同键异体 409/归档阻断/无孤儿；落盘故障注入由 `acceptance/b` 6/6。
- **V21-02**：跨中心 409/同中心幂等/跨厂 403/撤销即失效/字段裁剪；**D-B-01 修复**（`B-FINDING.1..3` 缺省 factoryId 现 200）、**D-B-01b 修复**（`B-FINDING.4` 新工厂作用域现 201）。
- **V21-03**：分批交付/重复序列号/重复卡/差异机/数量不符阻断/跨批重复隔离。
- **V21-04(B)**：未确认不替换/未认证仅试租/认证后重算并替换（D-E-02 口径见缺陷）。
- **V21-20(B)**：退租回执超时 disputed/生效一次/重复拒绝/租约保留可查。
- **D-B-03 修复**：`B-02.2b` 绑定 `factory-default` 现 200；`B-02.2c` 绑定不存在工厂仍 404。

### 4.2 C 集成（`-tags=c`，8/8）

证据：[`c-suite.txt`](evidence/acceptance/c-suite.txt)。映射：

| 用例 | 覆盖 |
|---|---|
| `TestV2105Bootstrap_D3` | V21-05 主机身份不符/人工核对后接管 |
| `TestV2106Agent_D3` | V21-06 失联/证书轮换/旧代次乱序 |
| `TestClusterLifecycle_D3` | V21-07 两集群抢节点、V21-08 部分入群+重启 reconcile |
| `TestV2109DevicePluginAndV2119C_D3` | V21-09 地址冲突/设备插件缺卡/探测失败、V21-19(C) drain/升级/退租阻断 |
| `TestGroupAndPlacement_D3` | V21-10 双组同卡/相邻时窗、V21-11 整机副本不跨机拼凑 + 跨租户专属隔离 |
| `TestV2124OperationsCrash_D3` | V21-24(C) 回执存在→崩溃补记成功；回执丢失→待核对不误释放 |
| `TestHTTPSurface_D3` + `TestTakeoverReadSurface_D3` | C HTTP 管理面 + 节点接管/代理绑定读面 |

### 4.3 D/E 集成（真实写入口，integration/e/d/b）

- integration 6/6：R24 6/4 并行+故障迁移、共享瓶颈联合扣减、未指定产线跨预算、故障旧锁保留+显式释放、展示兜底不可售、路由共存。
- e 22/22：G-1..G-6、V21-02 读面、V21-15、V21-18、V21-22、维护扣减、并发锁、C3 重叠时窗等。
- d 14/14：V21-11/12/13/15/16/17、R24 故障迁移、D 路由共存等。

### 4.4 独立 QA 真实 server 二进制（v21qa，14/14）

证据：[`v21qa.txt`](evidence/acceptance/v21qa.txt)。真实 `backend/cmd/server` 二进制 + 隔离 `/tmp` 数据 + 真实 `/api/v1/auth/login` + JWT，驱动真实 HTTP 写入口。

- **D-DE-01 翻转断言（1 条）**：`TestAcceptance_BindingResolvesStableSupplyID` —— 绑定 `supplyId=cluster-a:rev-1`（创建+详情）、无 placement 空、同 revision 两端点同 supplyId。
- **D-DE-02 翻转断言（3 条）**：`TestAcceptance_SharedBottleneckJointlyAccounted`（X 7 + Y 4 → 422 报 shortfall 且仅 1 预留，Y 再 3 占满）、`TestAcceptance_SharedBottleneckReleaseFreesBudget`（释放后预算释放）、`TestAcceptance_SharedBottleneckAbsentDeclarationStaysIndependent`（无声明 per-supply 独立）。
- **独立 QA 10 条**：`TestQA_V21_13/14/G1_G5/G2/G3/G6/DisplayFallback/V21_11/V21_01/V21_22`（R24 6/4、A·D 故障迁移+WAL 重启、G-1 拼峰拒、G-5 累计、G-2 显式零、G-3a/3b 版本/资格门+旧锁保留+显式释放、G-6 重叠、展示兜底+路由共存+鉴权、V21-11 C 预览物理分配、V21-01 重启持久化、V21-22 80 元拆分守恒）。
- 原 tripwire `TestQA_GapTripwires_ServiceBindingSupplyAndBottleneck` 已移除（被翻转断言取代）。

## 5. 浏览器验收（真实 Chrome，D4）

- 现行页走查 24/24（[`browser-pages.json`](evidence/browser/browser-pages.json)）：8 导航、61 深链、5 新入口稳定、三档视口、B/C/D/E 页面、权限过滤、**空库 `/overview` 可渲染（D-B-02 修复）**、**E 台账模拟标识（D-E-01 修复）**。
- 独立 D4 93/93（[`v21-browser-results.json`](evidence/browser/v21-browser-results.json) + [`browser-d4.txt`](evidence/acceptance/browser-d4.txt) + 16 截图[`evidence/browser/`](evidence/browser/)）：61/61 旧深链（path+query+hash+按角色 oracle）、**9/9 V2.1 新入口**（含 C 资源组/运维任务）、5 角色导航 oracle（含 guosen 仅企业控制台无内部标识泄漏）、1440/768/360 无横向溢出、360 抽屉打开+点击导航、planner 无权限直达被拒、产能台账 `line-ghost` 兜底「不可售」。
- **如实说明（未触发/待 F）**：侧栏键盘/滚轮滚动回归（V2.0 `run-final-ui` 既有回归）未在本阶段复跑；企业控制台逐页交互走查、V21-25「空中心→首笔调用」全链路待 F。

## 6. 缺陷与待办（完整清单见 [DEFECTS.md](DEFECTS.md)）

**本批已修复并复验（CLOSED）**：D-B-01、D-B-01b、D-B-02、D-B-03、D-E-01（`45b83ba`）；D-DE-01、D-DE-02（`d32c7f4`）。

**OPEN（3 项 Low）**：

| ID | 级别 | 摘要 |
|---|---|---|
| D-DOC-01 | Low | `BOTTLENECK_BUDGETS` 环境变量未入 `docs/v2/DEPLOYMENT-CONTRACT.md` + `acceptance/m5` 契约测试 `wantEnvs` → m5 `TestDeploymentContractMatchesCode` FAIL（V2.0 回归非全绿） |
| D-E-02 | Low | V21-04「认证后重算交期/成本」为调用方传值回显，未联动成本/交期模型 |
| D-QA-01 | Low | 既有 `qa/scripts/baseline-smoke.sh` 无法启动；修正版 8/8，原脚本待 F 收口 |

**已明确待 F**：V21-12（D3 未验）、V21-16/17（V2.1 D3）、V21-21、V21-22（跨期调整）、V21-23、V21-25（空中心全链路）、V21-26（企业逐页交互 + 键盘/滚轮）、V21-27（性能）、V21-28（三渠道/月结页面点击 + m5 契约同步）。

## 7. V21-01..28 终验矩阵（逐项）

| 编号 | 结果 | 说明 |
|---|---|---|
| V21-01 | ✅ 通过 | B HTTP + b 6/6 + v21qa 重启持久化 |
| V21-02 | ✅ 通过 | D-B-01/01b 已修复复验 |
| V21-03 | ✅ 通过 | B HTTP |
| V21-04 | 🟡 部分 | 状态机通过；D-E-02 重算回显 |
| V21-05 | ✅ 通过 | C `TestV2105Bootstrap_D3` |
| V21-06 | ✅ 通过 | C `TestV2106Agent_D3` |
| V21-07 | ✅ 通过 | C `TestClusterLifecycle_D3` |
| V21-08 | ✅ 通过 | C `TestClusterLifecycle_D3` |
| V21-09 | ✅ 通过 | C `TestV2109DevicePluginAndV2119C_D3` |
| V21-10 | ✅ 通过 | C `TestGroupAndPlacement_D3` |
| V21-11 | ✅ 通过 | D2 + C D3 + v21qa 真实 HTTP（C 预览 API） |
| V21-12 | 🟡 部分 | D2；D3 待 D/E/F |
| V21-13 | ✅ 通过 | D/E + integration + v21qa（D-DE-01 已修） |
| V21-14 | ✅ 通过 | integration + D/E + v21qa 故障重启 |
| V21-15 | ✅ 通过 | D/E |
| V21-16 | 🟡 部分 | D2 + V2.0 m3；V2.1 D3 待补 |
| V21-17 | 🟡 部分 | D2 + V2.0 m3；V2.1 D3 待补 |
| V21-18 | ✅ 通过 | E |
| V21-19 | 🟡 部分 | C 部分通过；D/E 联动待 F |
| V21-20 | 🟡 部分 | B 通过；E 账期联动待后续 |
| V21-21 | ⏳ 待 E/F | 未验收 |
| V21-22 | 🟡 部分 | 主路径通过；跨期调整待 E/F |
| V21-23 | ⏳ 待 F | 迁移演练未建 |
| V21-24 | 🟡 部分 | C 部分通过；E/F 联动待 F |
| V21-25 | 🟡 部分 | D-B-02 修复已验 + 换角色撤权已覆盖；空中心全链路待 F |
| V21-26 | ✅ 通过 | 真实 Chrome 93/93；企业逐页/键盘滚轮待 F |
| V21-27 | ⏳ 待 F | 性能未独立执行（V2.0 缺口转入） |
| V21-28 | 🟡 部分 | T01–T20 复跑 m5 1 FAIL（D-DOC-01）；三渠道/月结待 F |

## 8. V2.0 T01–T20 回归结果（V21-28 前置）

internal **350/0/2**；m0 13、m1 23、m2 18、m3 23、m4 32 **全绿**；m5 **21/1/0**（唯一失败 `TestDeploymentContractMatchesCode` 即 D-DOC-01：`BOTTLENECK_BUDGETS` 未入 V2.0 部署契约与 m5 `wantEnvs`）。2 条 internal SKIP 为门控性能 harness（`TF_M2E_CAP=1`、`TF_M3W_PERF=1`）。证据 [`regression-summary.txt`](evidence/acceptance/regression-summary.txt)、[`suites-summary.txt`](evidence/acceptance/suites-summary.txt)。

## 9. 切换建议与剩余风险

- **可切（有前提）**：B/C/D/E 业务链、D/E 写路径金标、v21qa 真实 server、真实 Chrome D4 全绿，且 7 项 High/Low 缺陷已修复复验；**切断前提**是补齐 D-DOC-01（部署契约/测试同步）以免 V2.0 m5 回归非全绿。
- **硬边界**：本报告全部为隔离模拟/HTTP/真实 Chrome，**不得以模拟结果冒充实机验收**；真实机器/SSH/kubeconfig/真实模型未覆盖，单列待另行立项。
- **待 F 单列**：V21-12/16/17/21/22(跨期)/23/25/27/28 完成 F 交付后另排合并复验（总控另行安排）。

## 10. 复跑入口

```sh
bash qa/v2.1/scripts/run-golden.sh                 # A 金标 7/7 + 守卫 + 夹具 11/11
bash qa/v2.1/scripts/run-regression-summary.sh     # internal + m0..m5 计数
(cd backend && go test -count=1 -tags=c ./acceptance/c/...)   # C 集成 8/8
bash qa/v2.1/scripts/run-integration.sh            # integration/e/d/b 套件
PORT=18773 bash qa/v2.1/scripts/run-b-acceptance.sh  # 隔离 server B HTTP 47/47
PORT=18786 bash qa/v2.1/scripts/run-browser.sh     # 真实 Chrome 现行页 24/24
bash qa/v2.1/scripts/run-qa-acceptance.sh          # v21qa 真实 server 14/14
bash qa/v2.1/scripts/run-browser-d4.sh             # 独立 D4 93/93
bash qa/v2.1/scripts/baseline-smoke.sh             # 修正版基线冒烟 8/8
```
（`PORT` 可按需覆盖；脚本自行构建/启动/清理隔离 `/tmp` 服务器。）