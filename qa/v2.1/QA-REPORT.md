# V2.1 集成阶段独立 QA 报告

- QA 分支：`atorber/tf-v2.1-qa` · 阶段提交：merge `main@0961d83` → `68c3918`（未推送、未合 main）
- 验收日期：2026-12-28 · 环境：darwin/arm64 · go1.24.3 · Node v26.14.0 · 真实 headless Chrome
- 范围：已合入 main 的 A（契约）、B（中心与节点 + 接线 `d572fc7`）、E（经营与核算 + 接线 `5080ee9`）、D（产线与服务 + 接线 `5f6c538`、D/E 真实写入口适配 `0961d83`）；**C（`85af7c8`+`1eccab2`）未合入，F 未开始**。
- 原则：仅修改 `qa/v2.1/**`、`backend/acceptance/qa/**` 测试/夹具/证据；未改生产代码、`docs/v2.1` 七册、`A-CONTRACTS`、`data/`；未推送/未合 main；浏览器仅用隔离数据 + headless；不接真实机器/SSH/kubeconfig/凭据。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| 缺陷 | **Blocker 0 / High 5 / Medium 0 / Low 4**（详见 [DEFECTS.md](DEFECTS.md)）；新增 D-DE-01/D-DE-02（真实 server 接线缺口）、D-E-02、D-QA-01 |
| A 契约金标 + 守卫 | 金标 **7/7 PASS**；契约守卫 3/3；QA 夹具自检 **11/11**（更正首份“10”的计数） |
| 既有 V2.0 回归 | internal **315 PASS / 0 FAIL / 2 SKIP**（2 条为门控性能 harness）；m0–m5 **131 PASS / 0 FAIL / 0 SKIP** |
| B 集成验收（真实隔离 HTTP） | 46 检查点：**42 PASS / 4 FAIL**（4 项失败均为缺陷探针 D-B-01 ×3 + D-B-01b ×1）；b 套件 6/6 |
| D/E 集成验收（真实写入口） | `-tags=integration` **6/6 PASS**；`-tags=e` **22/22**；`-tags=d` **14/14** |
| 浏览器现行页面（真实 Chrome） | 24 检查点：**22 PASS / 2 FAIL**（D-B-02 `/overview` 空库崩溃、D-E-01 E 页缺模拟标识）；61/61 旧深链重定向、5/5 新入口、8/8 导航组、1440/768/360 视口通过 |
| 独立 QA 真实 server 二进制验收（v21qa） | **11 PASS / 0 FAIL / 0 SKIP**（10 项验收 + 1 项缺口 tripwire 观测）：G-1..G-6 真实写入口、R24 6/4 故障迁移 + WAL 重启、V21-01/11/22、展示兜底、路由共存、鉴权 |
| 独立 QA 浏览器 D4（V21-26 深链/角色/兜底） | **93/93 断言 PASS**：61/61 旧深链（path+query+hash+按角色 oracle）、9/9 新入口、5 角色导航 oracle、三档视口/360 抽屉点击、企业账号隔离、产能台账兜底不可售 |
| V2.0 baseline-smoke 脚本 | 原 `qa/scripts/baseline-smoke.sh` 在现 main 启动失败（D-QA-01）；修正版 `qa/v2.1/scripts/baseline-smoke.sh` **8/8 OK** |
| 总体判断 | B 核心业务链路与 D/E 写路径金标在集成后通过；**D-B-01/D-B-01b 阻断 B 新增工厂的数据面授权与算力池页面展示、D-B-02 阻断空库经营总览页**；**D-DE-01/D-DE-02 说明真实 server 接线尚缺 binding→placement 供给解析与共享瓶颈预算来源**（集成测试为显式注入），需修复/补齐后复验；C/F 项未验收 |

## 2. 环境与隔离

- 隔离服务器：`qa/v2.1/scripts/isolated-server.sh`（`DATA_FILE`/`OBJECT_DIR` 指向 `/tmp/tf-v21-isolated.*`；`WEB_DIST_DIR` 默认空=API-only，浏览器走查指向 `web/dist`；自清理）。
- 浏览器：`qa/v2.1/browser/run-v21-pages.mjs`（复用 `web/tests/browser/cdp.mjs`，真实 headless Chrome，零新依赖）。
- 证据目录：`qa/v2.1/evidence/{acceptance,browser}/`（原始 JSON/日志 + 19 张页面走查截图 + 16 张独立 D4 截图 + `v21-browser-results.json`）。
- 仓库 `data/` 全程未读写；未使用真实机器、SSH、kubeconfig 或任何凭据；测试主体均为隔离库内经真实 admin 身份 API 创建/授权的临时主体（`qa-full`/`qa-ops`/`qa-planner`/`qa-viewer`/`qa-stranger`）。

## 3. 套件与命令（本阶段实测，可复跑）

| 套件 / 脚本 | 命令 | 实测结果 | 证据 |
|---|---|---|---|
| A 金标 + 守卫 + 夹具 | `bash qa/v2.1/scripts/run-golden.sh` | 金标 7/7；守卫 3/3；夹具 **11/11**（更正首份误计 10）；0 FAIL / 0 SKIP | [`evidence/acceptance/a-golden.txt`](evidence/acceptance/a-golden.txt)、[`golden-fixtures.txt`](evidence/acceptance/golden-fixtures.txt) |
| V2.0 回归汇总 | `bash qa/v2.1/scripts/run-regression-summary.sh` | internal 315/0/2；m0 13、m1 23、m2 18、m3 23、m4 32、m5 22 → 合计 131/0/0 | [`evidence/acceptance/regression-summary.txt`](evidence/acceptance/regression-summary.txt) |
| D/E 集成 | `bash qa/v2.1/scripts/run-integration.sh`（内部：`go test -v -tags=integration ./acceptance/integration/...` 等） | integration 6/0/0；e 22/0/0；d 14/0/0；b 6/0/0 | [`integration-suite.txt`](evidence/acceptance/integration-suite.txt)、[`e-suite.txt`](evidence/acceptance/e-suite.txt)、[`d-suite.txt`](evidence/acceptance/d-suite.txt)、[`b-suite.txt`](evidence/acceptance/b-suite.txt) |
| B 集成（隔离 HTTP） | `PORT=18773 bash qa/v2.1/scripts/run-b-acceptance.sh` | 46 检查点：42 PASS / 4 FAIL（缺陷探针） | [`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json) |
| 浏览器现行页面 | `PORT=18786 bash qa/v2.1/scripts/run-browser.sh` | 24 检查点：22 PASS / 2 FAIL（缺陷探针）；19 截图 | [`browser-pages.json`](evidence/browser/browser-pages.json)、[`shots/`](evidence/browser/shots/) |
| 构建/静态检查 | `cd backend && go build ./... && go vet ./...` | OK（含新增 `acceptance/qa/seed` 夹具） | 本报告记录 |
| Web 构建 | `cd web && npm run build` | OK（753.76 kB JS，既有 >500kB chunk 警告） | 本报告记录 |

## 4. B 集成验收明细（真实隔离 server HTTP，D3）

证据：[`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json)（46 检查点）。

- **V21-01 新建中心/工厂/幂等/无孤儿（PASS）**：admin 真实登录；中心 201 draft/unverified；重复 code 409；validate active；工厂与唯一池（`pool-factory-*`）同事务 201；同幂等键同体重放同 ID 且不新增；同键异体 409 `IDEMPOTENCY_CONFLICT`；有活跃工厂归档中心 409；冲突/重放后工厂列表无孤儿（B-01.1..B-01.9）；中断落盘故障注入由 `acceptance/b` 的 `SetFaultHook` 覆盖通过（b 套件 6/6）。
- **V21-02(B) 跨中心/跨厂/权限/字段裁剪**：跨中心绑定已归属工厂 409（不复制）；同中心重复绑定幂等 200 不复制；跨厂节点/库存/租约查询无授权 403；授权默认工厂查询 200；无授权主体 403 / 匿名 401；撤销授权后重放立即 403；字段裁剪（仅 `rack` 字段授权）`rack=A-01` 可见、`managementAddr` 隐藏（B-02.1..B-02.11）。**缺陷**：D-B-01（无 `factoryId` 查询恒 403，B-FINDING.1..3）、D-B-01b（新工厂无法授予作用域，B-FINDING.4）。
- **V21-03 分批交付/重复/差异机（PASS）**：数量先到 201 pending；重复外部批次号 409；整机部分验收接受 2 台/16 卡；异常清单含 `duplicate_serial`/`duplicate_device`/`divergent_machine`；入库设备 UUID 16 个无重复；清单/批次数量不符 → `countMismatch=true, blocked=true` 且单列 `count_mismatch`；跨批次重复序列号再次隔离（B-03.1..B-03.7）。
- **V21-04(B) 计划外替代机型（PASS）**：未确认 → `not_confirmed`/不替换；已确认未认证 → `trial_only`/仅试租；认证后 → `certified_recomputed` 且交期/成本重算 `2027-02-01`/`1200.00` 并替换（B-04.1..B-04.3）。
- **V21-20(B) 退租回执（PASS）**：回执超时（空回执）→ `reconcile=1`、节点 `disputed` 不复用；回执到达 → `effective=1` 只生效一次；重复回执 → `duplicates=1`/`effective=0`；已退租租约保留 `releaseReceipt=RCPT-QA-1` 可查询（B-20.1..B-20.5）。
- **build-drafts 投建向导（PASS）**：创建步骤 1 201；恢复 `permissionOk=true`、无过期引用；推进步骤 2 `node_delivery` revision=2；含凭据字段（`kubeconfig`）422 拒绝；无 `build.read` 主体读取 403（B-01.10..B-01.14）。

## 5. D/E 集成验收明细（真实写入口，独立复跑，D3）

证据：[`integration-suite.txt`](evidence/acceptance/integration-suite.txt)（6/6 PASS）、[`e-suite.txt`](evidence/acceptance/e-suite.txt)（22/22）、[`d-suite.txt`](evidence/acceptance/d-suite.txt)（14/14）。以下均为独立执行结果，不采信 Track 自述。

集成套件（真实 store + 真实 HTTP `httptest`，与 `cmd/server/main.go` 同构装配：D 的 production/quality/routing + E 的 planning/commerce + D supply qualifier）：

| 集成用例 | 断言要点 | 结果 |
|---|---|---|
| `TestIntegrationR24NormalParallelAndFaultMigration` | R24 **6/4** 夹具：A/B 同窗并行锁 5/2 → C=50,000/10,000、L=35,000/7,000、S=15,000/3,000、gap=0；A·D 失效 → C=20,000/4,000、S=0、gap=15,000/3,000；迁移 2 单元 A→B 且合计不变（G-4 钳制 + G-6 并行） | PASS |
| `TestIntegrationSharedBottleneckFromDSupplyClosure` | D `ServiceBinding→EndpointSupply→SharedBottleneckGroups` 将不同 supplyId 归并到同一瓶颈（kv-north）；7+4 超 10 单元共享预算被拒并报 `shortfall`；再锁 3 单元占满预算（共享瓶颈联合扣减） | PASS |
| `TestIntegrationSharedBottleneckUntargeted` | 未指定产线的 11 单元请求超共享预算被拒；10 单元落单成功 | PASS |
| `TestIntegrationDFaultStaleNotEligibleAndRelease` | D 资格禁用 → `SupplyChanged` 事件、版本 bump；旧预览 Reserve/Move/activate → `SUPPLY_VERSION_STALE`/`NOT_ELIGIBLE` 且旧锁（25,000/5,000）保留；显式释放成功（审计 `reservation.release` + `ReservationReleased` 事件，二次释放不重复扣减）；recheck→promote 后旧预览过期、旧锁保留、新版本可锁（G-3a/G-3b） | PASS |
| `TestIntegrationDisplayFallbackNotAuthoritative` | 显式零可售 + 非零原始/基线 → `SELLABLE_ZERO` 且读面 C/S=0 无部分占用；两联合点拼接向量（50,000/10,000）→ `CAPACITY_CONFLICT`（G-1）；无快照覆盖的台账 `authoritative=false`、`S=0`（展示兜底不可售，G-2） | PASS |
| `TestIntegrationRouteCoexistence` | M1 `GET /api/v2/capacity/lines/{id}` 与 ledger detail/slices 共存不遮挡；D 读面 200；无授权 403 `SCOPE_DENIED`、匿名 401 | PASS |

补充口径（独立复跑 `acceptance/e` 22/22）：
- **G-3a/G-3b**（版本过期/资格失效旧锁保留）、**G-5 累计联合点**（`TestE_G5CumulativeJointFeasibleSet`）、**C3 同 supplyId 重叠时窗 conflict**（`TestE_SameSupplyOverlappingWindowsNotParallel`）、**合同激活同提交供给溯源**、**V21-02 读面访问规则**、**V21-15 命中率 70→40**、**V21-18 合同终止**、**V21-22 整机 80 元拆分/去重/守恒**、**维护窗口扣减**、**并发锁仅可行组合**均通过。
- `acceptance/d` 14/14 通过（含 V21-11/12/13/15/16/17、R24 故障迁移、D 路由共存等）。
- **覆盖说明**：G-5 与同 supplyId 重叠时窗用例位于 `acceptance/e`，不在 `acceptance/integration`；两套件合看覆盖 G-1..G-6 + 共享瓶颈/故障旧锁/展示兜底/路由共存。

## 6. 浏览器现行页面（真实 Chrome，D4）

证据：[`browser-pages.json`](evidence/browser/browser-pages.json)（24 检查点，22 PASS / 2 FAIL）与 19 张截图 [`shots/`](evidence/browser/shots/)。

- **八项导航**：`经营总览 / 商务管理 / 算力管理 / 模型管理 / 生产管理 / Token 服务 / 财务管理 / 系统管理` 8 组全部渲染（`E2E.NAV` PASS）。
- **61 旧深链**：61/61 重定向到规范路径并保留 `?qa=<id>&v=2` 与 `#sec-<id>`（`E2E.DEEP61` PASS）；5 个 V2.1 新入口路径稳定可达（`E2E.NEW5` PASS）。
- **三档视口**：1440/768/360 页面可渲染且无页面级横向溢出（`scrollWidth==innerWidth`）；768 侧栏可收起（`side collapsed`）；360 移动导航抽屉可打开（`mobile-open`）（PASS）。
- **B 页面**：算力中心（标题+中心行 `hz-01`+「模拟环境」）、算力申请（需求/交付/试租三 Tab）、投建向导（第 1 步 center_factory / 第 2 步 node_delivery）PASS；算力池页可渲染但记录 D-B-01 空态表现；ops 访问算力中心 → 无权限页（权限过滤 PASS）。
- **D 页面**：服务接入（标题+「模拟环境」+ 绑定行 `svc-qa`/`ep-e-a`）、产线选址与联合验收（标题+「模拟环境」+ 行 `rev-e-a`/`cluster-qa`）、端点技术视图（标题+「模拟环境」+ 行 `ep-e-a`/`mock.qa`）均 PASS。
- **E 产能台账**：C/L/S/gap 四组 KPI 输入/输出双维渲染（`E2E.E.ledgerKpi` PASS）；逐窗双维表格 3 行 / 2 时窗（A 线两窗 + B 线一窗），A-w1 C=30,000/6,000、L=25,000/5,000、S=5,000/1,000、gap=0/0，A-w2 与 B-w1 数值正确（`E2E.E.windowDualDim` PASS）；搜索无结果空态降级（`暂无产能台账`）PASS；只读角色（仅 `capacity.read`）无「锁定产能」按钮 PASS；无授权角色访问 → 无权限页 PASS；**模拟标识缺失 → D-E-01**。
- **既有页面空库**：`/overview` 运营总览在空库下空白崩溃 → **D-B-02**（截图 `00-overview-empty.png`）。

## 7. 缺陷与待办

完整缺陷清单（含文件行号、复现命令、期望/实际）：[`DEFECTS.md`](DEFECTS.md)。

| ID | 级别 | 摘要 | 归属 |
|---|---|---|---|
| D-B-01 | High | B 读接口/算力池页面无 `factoryId` 查询恒 403（页面恒空态） | B 集成/身份作用域 |
| D-B-01b | High | 身份授权 API 仅允许默认工厂作用域，新建工厂无法授权 | B 集成/identity |
| D-B-02 | High | 空库 `/overview` 崩溃（JSON `null` → `.map`，页面空白） | V2.0 API/Web（空库首装暴露） |
| D-DE-01 | High | 真实 server `main.go` 只接 `WithBindingsStore`，未接 `WithSupplyResolver` → 服务绑定 `supplyId` 为空（DIFF-4/C3 稳定供给在真实运行时未建立） | D/F 集成接线 |
| D-DE-02 | High | 真实 server 无共享瓶颈预算/成员来源（`main.go:149-158` 明示），不同 supplyId 共享瓶颈未统一扣减（X 7 + Y 4 双双 201） | D/E/F 集成接线 |
| D-B-03 | Low | 空库下 `factory-default` 不在 inventory 状态，`bind-factory` 404 | B 夹具/迁移 |
| D-E-01 | Low | E 产能台账页缺「模拟环境」标识 | E Web |
| D-E-02 | Low | V21-04「认证后重算交期和成本」当前为调用方传值回显，未与成本/交付模型联动 | B+E（待复核） |
| D-QA-01 | Low | 既有 `qa/scripts/baseline-smoke.sh` 在当前 main 无法启动（非演示配置校验 + 预建非空 data 目录）；V2.1 包装脚本已通过 8/8 | QA/F 脚本维护 |

**已明确待 C / 待 F（矩阵标「待 C 合入/待 F」，不标通过）**
- 待 C 合入：V21-05、V21-06、V21-07、V21-08、V21-09、V21-10、V21-19、V21-24（C+E+F 部分）。
- 待 F：V21-23、V21-25（完整空中心→首笔调用+换角色撤权）、V21-26 剩余项（企业控制台逐页走查；本阶段已完成 61 深链/8 导航/三档视口/权限过滤）、V21-27（性能，沿用 V2.0 p95 缺口）、V21-28（V2.1 三渠道/月结页面点击，V2.0 T01–T20 回归基线本批已复跑 131/0/0）。
- 既有登记：`GET /api/v2/operations/{id}` 恒 completed（V21-05/06/08/19/20 异步语义待 C/F）；G-6 金标 8/2 与 R24 6/4 口径差待契约复核。

## 8. 边界与限制（如实登记）

1. 本阶段未执行实机验证（真实机器/SSH/kubeconfig/真实模型），全部为隔离模拟/HTTP/真实 Chrome；不得将本报告表述为实机验收。
2. B 落盘故障注入（V21-01 中途落盘失败）在 `acceptance/b` 内存夹具（`SetFaultHook`）验证，隔离 server HTTP 未暴露故障注入入口；已单列口径。
3. 2 条 internal SKIP 为显式门控性能 harness（`TestM2ECapacityGovernance` `TF_M2E_CAP=1`、`TestM3WritePathPerf` `TF_M3W_PERF=1`），默认回归不跑，V21-27 另行启用。
4. 浏览器 E 页数据行由 QA 夹具工具 `backend/acceptance/qa/seed` 在隔离 `/tmp` 库预置 M1 两产线/两时窗快照 + 两端点，并经真实 HTTP 锁定生成台账；未写仓库 `data/`。
5. `/overview` 崩溃与 `GET /api/v2/nodes` 作用域问题属既有 V2.0/B 集成接线缺陷，QA 未改生产代码，交由对应 Track/集成处理。

## 9. 复跑入口

```sh
bash qa/v2.1/scripts/run-golden.sh                 # A 金标 7/7 + 契约守卫 + 夹具自检（证据需重定向）
bash qa/v2.1/scripts/run-regression-summary.sh     # internal + m0..m5 计数 → evidence/acceptance/regression-summary.txt
bash qa/v2.1/scripts/run-integration.sh            # integration/e/d/b 套件 → evidence/acceptance/*-suite.txt
PORT=18773 bash qa/v2.1/scripts/run-b-acceptance.sh  # 隔离 server B 集成 HTTP → b-http-acceptance.json
PORT=18786 bash qa/v2.1/scripts/run-browser.sh     # 真实 Chrome 页面走查 → browser-pages.json + shots/
bash qa/v2.1/scripts/run-qa-acceptance.sh          # 独立 QA 真实 server 二进制验收（-tags=v21qa）→ /tmp/tf-v21-qa-acceptance.log
bash qa/v2.1/scripts/run-browser-d4.sh             # 独立 QA 浏览器 D4（61 深链/角色/兜底）→ /tmp/tf-v21-browser-shots
bash qa/v2.1/scripts/baseline-smoke.sh             # 修正版 V2.0 旧版基线冒烟（隔离演示）→ 8/8 OK
```
（`PORT` 可按需覆盖以免与本机其他进程冲突；脚本自行构建/启动/清理隔离 `/tmp` 服务器。）

---

## 10. 独立 QA 补充复验（真实 server 二进制 + 真实 Chrome 深链/角色/兜底）

本节为同一验收提交上的追加独立证据，方法比 Track 套件更黑盒：**启动真实 `backend/cmd/server` 二进制**（非 in-process 装配）+ 独立 `/tmp` 数据目录 + 真实 `/api/v1/auth/login` 与 JWT 主体，驱动真实 HTTP 写入口；浏览器用独立种子（`backend/acceptance/qa/browserseed`）走真实登录/点击/导航。所有命令退出码 0，证据已随本提交落盘。

### 10.1 真实 server 二进制验收（`backend/acceptance/qa/v21_integrated_test.go`，`-tags=v21qa`）

- 命令：`bash qa/v2.1/scripts/run-qa-acceptance.sh` → **11 PASS / 0 FAIL / 0 SKIP**（环境 darwin/arm64、go1.24.3、隔离 `/tmp` DATA_FILE + OBJECT_DIR、真实 server 二进制；日志 [`evidence/acceptance/v21qa.txt`](evidence/acceptance/v21qa.txt)）。
- 逐项：
  - **V21-13 / G-6 同窗并行 + 多商品去重**：R24 **6/4**（A=30,000/6,000、B=20,000/4,000）；A 5 单元 + B 2 单元同窗锁定 → C=50,000/10,000、L=35,000/7,000、S=15,000/3,000、gap=0；同 supply 另商品/服务项共享同一台账（2 行），超额 `CAPACITY_CONFLICT` 无部分预占。
  - **V21-14 / G-4 故障迁移 + gap 钳制 + WAL 重启**：隔离库中令 A 认证可售塌缩为 0 后重启同一服务（恢复路径）；summary C=20,000/4,000、L=35,000/7,000、S=0/0、gap=15,000/3,000；Move 2 单元 A→B 净额成功，合计不变，A/B 分线 locked 15,000/20,000、gap 正确。
  - **G-1 禁跨快照拼峰**：两联合点 (50k,6k)/(30k,10k)；请求 (50k,10k) → 422 `CAPACITY_CONFLICT` 且无 partial ledger；单点各自 201。
  - **G-5 累计联合点**：已锁 (30k,6k) + 新增 (20k,4k) → 422 `CAPACITY_CONFLICT`（details.required 存在、旧锁不变）；增量 (0,4k) → 累计 (30k,10k) 201。
  - **G-2 显式零可售不回退**：快照 sellable=0 而 raw/joints/baseline 非零 → 409 `SELLABLE_ZERO`（绑定/未绑定产线均拒），读面 C/S=0，无 ledger/预占残留。
  - **G-3a / G-3b（C2）**：真实 D 资格端点 `disable ln-a` → `SupplyChanged` 版本 bump、eligible=false；旧预览 Reserve → 409 `SUPPLY_VERSION_STALE`，无版本 Reserve → 422 `NOT_ELIGIBLE`；Move 旧锁冲突、旧锁 25,000/5,000 保留；显式释放 200 清零、二次释放不重复扣减；ln-b disable→recheck→promote 后旧预览过期、旧锁保留、新版本可锁。
  - **G-6 同 supplyId 重叠窗**：同物理供给 [w0,w1) 4 单元 + [w0b,w2) 2 单元 → 422 `CAPACITY_CONFLICT`；1 单元成功；相邻窗按重叠占用扣减（[w1,w2) 5 拒/4 成）。
  - **展示兜底 + DIFF-7 路由共存 + 鉴权**：无快照历史台账（ln-ghost）`authoritative=false`、S=0、不列入可售 supply；M1 `capacity/lines/{id}` 与 `capacity/ledgers/{id}(/slices)` 同时 200、未知 ledger 404；D 读面 200；匿名 401、无权限/跨厂作用域 403、本厂 200、无权限 Reserve 403。
  - **V21-11 卡位预览（HTTP）**：`POST /api/v2/placement-previews` 两机 4+4 卡凑 8 卡副本 → `fragment` 排除无分配；跨租户借专属卡 → `isolation` 排除无分配。
  - **V21-01 中心/工厂（真实二进制 + 重启持久化）**：中心 draft/重复 code 409/validate active；工厂+唯一池同事务 201；同键重放同 ID 且中心工厂列表仅 1；同键异体 409 `IDEMPOTENCY_CONFLICT`；重启后中心与工厂仍在。
  - **V21-22 整机 80 元（真实二进制）**：导入 80 元 4/2/2 → production 40/test 20/idle 20；重复导入不增行；分摊守恒 `balanced=true residual=0`；无权限 403。
  - **缺口 tripwire（观测，非验收通过）**：`TestQA_GapTripwires_ServiceBindingSupplyAndBottleneck` 记录 **D-DE-01**（placement `cluster-a:rev-1` 已建，但 binding `supplyId=""`）与 **D-DE-02**（共享瓶颈 kv-north 下 X 7 单元后 Y 4 单元仍 201）；当接线修复后该 tripwire 会失败并须翻转为验收断言。

### 10.2 独立浏览器 D4（`qa/v2.1/browser/run-v21-browser.mjs`）

- 命令：`bash qa/v2.1/scripts/run-browser-d4.sh` → **93/93 断言 PASS**（真实 Chrome 159.0.8154.113，隔离演示服务 + 种子，`/tmp` 清理）；结果 [`evidence/browser/v21-browser-results.json`](evidence/browser/v21-browser-results.json)，16 张截图 [`evidence/browser/`](evidence/browser/)（`nav-role-*.png`、`legacy-*.png`、`new-*.png`、`viewport-*.png`、`enterprise-guosen-market.png`、`capacity-fallback-planner.png`），完整输出 [`evidence/acceptance/browser-d4.txt`](evidence/acceptance/browser-d4.txt)。
- 覆盖：61/61 旧深链 `/{id}?q=v21&x=1#sec-a` 由对应单项角色访问 → 规范路径 + `?q=v21&x=1` + `#sec-a` 全保留、面包屑与期望一致、无报错/白屏/越权；9/9 V2.1 新入口可达（算力中心/投建向导/算力池/资源组/算力申请/运维任务/服务接入/选址与联合验收/端点技术视图）；admin/planner/ops/finance/guosen 5 角色期望导航（含展开子项）与 oracle 一致、无空组；1440/768/360 无横向溢出、360 抽屉打开+点击导航到 `/compute/centers`；guosen 仅企业控制台导航、无内部标识泄漏（`cls-*`/`pool-*`/`kubeconfig`/`管理地址` 等）；planner 无权限直达 `/system/members` 被拒；产能台账 `line-ghost` 行显示「不可售」。
- **如实说明（未触发/待 F）**：当前 8 组导航在 1440 与 360 抽屉内正好一屏（scrollH==clientH），本脚本未触发侧栏键盘滚动断言；V2.0 `run-final-ui` 既有键盘/滚轮滚动回归未在本阶段复跑 → 仍列为 V21-26 剩余项待 F 复验。企业控制台 7 条深链的重定向与市场页泄漏检查通过，但企业各页逐个交互走查待 F。V21-25 空中心→首笔调用全链路待 F。

### 10.3 既有 V2.0 基线冒烟（D-QA-01）与计数更正

- 原 `qa/scripts/baseline-smoke.sh` 在当前 main 无法启动：非演示模式要求 `JWT_SECRET>=32` + `BOOTSTRAP_ADMIN_PASSWORD`（脚本只传 `qa-baseline-secret`），且预建 `data/objects` 使 `store.Open` 报 `refusing seed in nonempty data directory`。
- QA 新增 `qa/v2.1/scripts/baseline-smoke.sh`（隔离演示模式 + 独立 `OBJECT_DIR` + 不预建 data）→ **8/8 OK**（healthz、/v1/models、非流式/流式 chat、guosen 账单三方对账/历史账单、cmb 不越权），日志 [`evidence/acceptance/baseline-smoke.txt`](evidence/acceptance/baseline-smoke.txt)。原 V2.0 脚本未改。
- QA 夹具自检实测 **11/11**（`TestR24InventorySumMatchesR21`、设备/租约、集群成员、占用=Placement、供给窗、正常/故障 CapacityPoint、C3 去重、R26 分摊、身份夹具、故障矩阵枚举），首份报告的 10 为误计，已更正。[`evidence/acceptance/golden-fixtures.txt`](evidence/acceptance/golden-fixtures.txt)

### 10.4 覆盖口径更正（相对上表）

- **V21-11**：D 套件为纯逻辑 D2；本阶段已补真实 HTTP 预览 D3（见 10.1）。
- **V21-12**：现仅纯函数 `SellableIncrements(6,4)` 与资格版本门 D2；**未验**「混合线扩容预热失败只释放增量、P 保持、联测前不增可售」的写路径/故障注入/事件 → 标**部分（D2）**，不得记 D3 通过。
- **V21-15**：已验 miss 15k→30k、价格不变、锁定不变、压力记录 `recorded`；未发现独立的「保供动作」对象/事件断言 → 主口径通过、保供动作细化待 E/F 补证。
- **V21-16 / V21-17**：D 套件均为纯函数；`routing.RetryAllowed`/`BatchRowReusable`、`gateway.DesignatedModelOK` 在 production 代码无调用点（仅测试/注释镜像）；真实数据面护栏由 V2.0 `acceptance/m3` 回归覆盖（23/23 通过）；V2.1 级 HTTP 回放/流式/批量/跨集群幂等验收未建 → 标**部分（D2 + V2.0 回归）**，待 D/F 补 V2.1 D3。
- **V21-21**：本阶段 e 套件无该用例，V2.0 M5-T16 归属快照回归通过（m5 22/22），但「换卡/改名/转岗/跨集群重试后查询」未做 V2.1 独立验收 → 待 E/F。
- **V21-22**：整机 80 元拆分/去重/守恒/缺证据/舍入（E + QA 二进制）通过；零产量单位成本空由 `internal/costing` 单测（D2）覆盖，跨期调整未在验收套件找到 → 标**主路径 D3 + 零产量 D2 + 跨期调整待验**。
