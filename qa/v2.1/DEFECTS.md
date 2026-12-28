# V2.1 集成阶段 QA 缺陷清单（独立 QA · 不改 Track 生产代码）

- 验收基线：`main` @ `0961d83` 已合入 `atorber/tf-v2.1-qa`（merge `68c3918`）；C 后台 `85af7c8` + 前端 `1eccab2` 尚在收尾未合入。
- 发现时间：2026-12-28；环境：darwin/arm64，go1.24.3，Node v26.14.0，真实 headless Chrome（`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`）。
- 所有复现均在隔离服务器（`DATA_FILE`/`OBJECT_DIR` 指向 `/tmp` 副本、`WEB_DIST_DIR` 指向仓库 `web/dist`）与真实 Chrome 下执行；未改生产代码、未写仓库 `data/`、未接真实机器/SSH/kubeconfig/凭据。
- 状态：全部为 **OPEN（QA 发现，待对应 Track/集成修复）**；QA 未自行修改生产代码。

## 缺陷汇总

| ID | 级别 | 标题 | 归属 | 证据 |
|---|---|---|---|---|
| D-B-01 | **High** | B 读接口/算力池页面无 `factoryId` 查询恒 403（页面恒空态） | B 集成 / 身份作用域 | [`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json) `B-FINDING.1..3`；[`browser-pages.json`](evidence/browser/browser-pages.json) `E2E.B.pool`；截图[`03-compute-pool.png`](evidence/browser/shots/03-compute-pool.png) |
| D-B-01b | **High** | 身份授权 API 仅允许默认工厂作用域，新建工厂无法被授权读/写 | B 集成 / identity | [`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json) `B-FINDING.4` |
| D-B-02 | **High** | 空库 `/overview` 运营总览页崩溃（`productsRanking`/`alerts` 为 `null` → `.map` TypeError，页面空白） | V2.0 API/Web（既有实现，V2.1 空库首装路径暴露） | [`browser-pages.json`](evidence/browser/browser-pages.json) `E2E.OVERVIEW`；截图[`00-overview-empty.png`](evidence/browser/shots/00-overview-empty.png) |
| D-DE-01 | **High** | 真实 server `main.go` 未接 `routing.WithSupplyResolver`：服务绑定创建成功但 `supplyId` 恒为空，binding→placement 稳定供给闭包在真实运行时缺失（DIFF-4/C3） | D/F 集成接线 | [`v21qa.txt`](evidence/acceptance/v21qa.txt) `GAP-1 observed: binding supplyId=""`；`backend/cmd/server/main.go:170-177`（仅 `WithBindingsStore`） |
| D-DE-02 | **High** | 真实 server 未声明共享瓶颈预算/成员来源：不同 supplyId 共享瓶颈未统一扣减，X 7 单元后 Y 4 单元仍 201；集成测试仅在显式 `WithBottleneckGroups` 时通过 | D/E/F 集成接线 | [`v21qa.txt`](evidence/acceptance/v21qa.txt) `GAP-2 observed: ... Y 4 units → HTTP 201`；`backend/cmd/server/main.go:149-158` 注释明示缺口 |
| D-B-03 | **Low** | 空库下存量 `factory-default` 不在 inventory 状态，`bind-factory` 返回 404 | B 集成 / 迁移夹具 | [`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json) `B-02.2b` |
| D-E-01 | **Low** | E 产能台账页缺少「模拟环境」标识（B/D 页均有） | E Web | [`browser-pages.json`](evidence/browser/browser-pages.json) `E2E.E.mockMark`；截图[`09-capacity-ledger.png`](evidence/browser/shots/09-capacity-ledger.png) |
| D-E-02 | **Low** | V21-04「认证后重算交期和成本」当前为调用方传值回显（`RecomputedDate/Cost` 原样写回），未与成本/交付模型联动重算 | B+E（待复核） | `backend/internal/inventory/inventory.go:290-294`；`acceptance/b/v21_b_test.go:326-334` |
| D-QA-01 | **Low** | 既有 `qa/scripts/baseline-smoke.sh` 在当前 main 无法启动（非演示配置校验 + 预建非空 `data/objects`）；V2.1 修正版 8/8 通过 | QA/F 脚本维护 | [`baseline-smoke.txt`](evidence/acceptance/baseline-smoke.txt)；`qa/scripts/baseline-smoke.sh:15,22-35` |

未发现 **Blocker** 级缺陷；D/E 集成真实写入口金标（G-1..G-6 覆盖项）、B 核心业务主链路（V21-01/02B/03/04B/20B）与既有 V2.0 回归（m0–m5 / internal）均通过（见 [QA-REPORT.md](QA-REPORT.md)）。但 **D-DE-01/D-DE-02 表明两项 C3/DIFF-4 能力在真实 server 接线中尚未生效**（仅在注入选项的集成测试中成立），对外宣称前须补齐并复验。

---

## D-B-01（High）B 读接口与算力池页面无 `factoryId` 查询恒 403

**现象**
- 真实隔离 server 下，对持有默认工厂作用域 `inventory.read`（`scope.factoryId=factory-default`）的主体：
  - `GET /api/v2/nodes`（无 `factoryId`）→ **403 FORBIDDEN**；
  - `GET /api/v2/node-leases`（无 `factoryId`）→ **403**；
  - `GET /api/v2/inventory`（无 `factoryId`）→ **403**；
  - 带 `?factoryId=factory-default` 时均 **200**。
- 浏览器实测 `/compute/pool`（算力池，ops 角色有 `capacity.read`）：页面真实请求 `/api/v2/nodes`、`/api/v2/node-leases`、`/api/v2/inventory` 均无 `factoryId`，全部 403 被 `safeGet(allowForbidden)` 吞掉 → 页面永远显示「暂无可检索节点」，已验收节点/租约/五类库存桶无法展示。

**根因（文件行号）**
- 页面调用形态：`web/src/v21/ComputePages.tsx:190-194`（`safeGet('/api/v2/nodes')` / `'/api/v2/node-leases'` / `'/api/v2/inventory'`，未传 `factoryId`）。
- 后端作用域校验按 `factoryID` 精确匹配（空串不等于默认工厂）：
  - `backend/internal/inventory/nodes.go:282`（`ListNodes`）、`:303`（`ListNodesUnjoined`）、`:361`（`ListLeases`）；
  - `backend/internal/inventory/inventory.go:32`（`Inventory`）。
  - `backend/internal/identity/authz.go:17-19`（`scopeMatches`: `if g.FactoryID != want.FactoryID { return false }`）。
  - 授权 API 把空 `scope.factoryId` 落为默认工厂：`backend/internal/identity/handlers_write.go:377`（`if req.Scope.FactoryID == "" { req.Scope.FactoryID = domain.DefaultFactoryID }`）。

**期望 vs 实际**
- 期望：列表接口在 `factoryId` 缺省时按调用者授权的默认工厂（或当前工厂）解析作用域；或页面显式传 `?factoryId=<当前工厂>`。
- 实际：缺省 `factoryId=""` 与任何 `factory-default` 授权不匹配 → 恒 403。

**复现命令**
```sh
PORT=18773 bash qa/v2.1/scripts/run-b-acceptance.sh     # 看 B-FINDING.1/2/3（403）与 B-02.6/7（带 factoryId 200）
PORT=18786 bash qa/v2.1/scripts/run-browser.sh           # 看 E2E.B.pool：emptyState=true + 截图 03-compute-pool.png
```

---

## D-B-01b（High）身份授权 API 仅允许默认工厂作用域，新建工厂无法授权

**现象**
- 通过真实身份 API 创建中心/工厂后（`POST /api/v2/compute-factories` 得到 `factory-xxxx`），管理员试图授予针对该新工厂的 `inventory.read`：
  `POST /api/v2/role-grants` `{scope:{factoryId:"<新工厂ID>"}}` → **422 INVALID_ARGUMENT** `scope.factoryId 必须为默认工厂`。
- 结果：B 新建工厂后，任何角色都无法通过公开身份 API 获得该工厂的读/写授权（而 `GetNode`/`Inventory` 等读取按实体所属 `FactoryID` 校验，必然 403），新建工厂的数据面无法被真实授权主体使用。

**根因（文件行号）**
- `backend/internal/identity/handlers_write.go:490-491`（`validateGrantRequest`: 非空且非 `factory-default` 的 `scope.factoryId` 一律拒绝）与 `:377`（空作用域默认落为 `factory-default`）。
- 实体作用域读取：`backend/internal/inventory/nodes.go:332`、`:343`、`backend/internal/inventory/centers.go:159` 等按实体 `FactoryID` 授权。
- 旁证：`web/src/v21/ComputePages.tsx:96`（B 工厂创建返回新工厂 ID）。

**复现命令**
```sh
PORT=18792 bash qa/v2.1/scripts/run-b-acceptance.sh   # B-FINDING.4：status=422 msg=scope.factoryId 必须为默认工厂
```

---

## D-B-02（High）空库 `/overview` 运营总览页崩溃（JSON null → `.map`）

**现象**
- 空库（隔离 server 空状态，无商品/告警）下：
  - `GET /api/v1/ops/overview` 返回 `productsRanking: null`、`alerts: null`（`auditLogs` 仅在登录后非空；无审计时同样为 `null`）。
  - 浏览器打开 `/overview`（`qa-full` 或 admin 已登录）→ 页面白屏，控制台 `Uncaught TypeError: Cannot read properties of null (reading 'map')`；`document.body.innerText.length=0`。
- 影响：空库/首次启用（无演示商品）时「经营总览」不可用，与 V21-25「空中心→首笔调用」及 V21-26 旧深链 `ops-overview` 直接相关；demo 种子有商品所以 V2.0 演示未暴露。

**根因（文件行号）**
- `backend/internal/api/handlers_ent_ops.go:812-814`：`productsRanking: productsSorted`、`alerts: st.Alerts[:min(5, len(st.Alerts))]`、`auditLogs: st.AuditLogs[:min(5, len(st.AuditLogs))]` —— 空切片/`nil` 序列化为 JSON `null`（`append([]domain.TokenProduct(nil), ...)` 在空时仍为 nil；`nil[:0]` 为 nil）。
- `web/src/pages/OpsPages.tsx:19`（`const { productsRanking = [], alerts = [], auditLogs = [], ... } = data` 默认值只覆盖 `undefined`，不覆盖 `null`）；崩溃点在 `:96` `productsRanking.map(...)`（以及 `:114` `alerts.map`、`:123` `auditLogs.map`）。

**期望 vs 实际**
- 期望：空库返回空数组 `[]`（或页面将 `null` 归一为 `[]`），运营总览可渲染空态。
- 实际：页面抛出 TypeError 并整页空白。

**复现命令**
```sh
# 空库隔离 server（非 preseed）
PORT=18791 bash -c 'source qa/v2.1/scripts/isolated-server.sh; v21_server_start; \
  curl -s -H "Authorization: Bearer $(curl -s -X POST $V21_BASE/api/v1/auth/login -H Content-Type:application/json -d "{\"username\":\"admin\",\"password\":\"$V21_ADMIN_PASS\"}" | node -pe "JSON.parse(require(\"fs\").readFileSync(0)).token")" $V21_BASE/api/v1/ops/overview; v21_server_stop'
# 期望 productsRanking [] / alerts []，实测 null / null；浏览器走查 E2E.OVERVIEW FAIL
```
```sh
PORT=18790 bash qa/v2.1/scripts/run-browser.sh   # E2E.OVERVIEW bodyLen=0；截图 00-overview-empty.png
```

---

## D-B-03（Low）空库下存量 `factory-default` 不在 inventory 状态，`bind-factory` 404

**现象**
- 空库隔离 server 上 `POST /api/v2/compute-centers/{c1}/bind-factory` `{factoryId:"factory-default"}` → **404 NOT_FOUND** `工厂不存在`。
- 原因：`factory-default` 只是 `inventory.Service.LegacyFactory()` 的投影（`backend/internal/inventory/centers.go:295-305`），未落 `st.Factories`；`findFactory` 只查 `st.Factories`（`backend/internal/inventory/service.go:170-177`）。Track 的 `SeedR24()` 夹具包含该工厂，故 b 套件通过，但真实空库 HTTP 无法完成「绑定存量默认厂」。
- 影响：仅在需要绑定历史默认工厂时受阻；新建工厂主链路不受影响（V21-01 主路径通过）。

**复现命令**
```sh
PORT=18792 bash qa/v2.1/scripts/run-b-acceptance.sh   # B-02.2b：status=404 code=NOT_FOUND
```

---

## D-E-01（Low）E 产能台账页缺少「模拟环境」标识

**现象**
- B 算力中心页展示「模式：模拟环境（内置模拟底座，未接触真实机器或凭据）」（`web/src/v21/ComputePages.tsx:161`）；D 服务接入/产线选址/端点技术视图均展示 `<M1Tag kind="mock" text="模拟环境" />`（`web/src/m1/ServiceBindingPages.tsx:106,203,267`）。
- E 产能台账页（`web/src/m2/CapacityPages.tsx`）未见「模拟环境/模拟数据」标识；真实 Chrome 走查 `E2E.E.mockMark` FAIL。
- 另注：顶栏 `sim-badge` 仅 demo 模式显示（`web/src/App.tsx:1005`），非 demo 隔离/生产部署无全局模拟标识。

**期望**：E 产能台账页与 B/D 一致展示「模拟环境/模拟数据」标识（避免把隔离模拟数据误读为实机权威数据，A-CONTRACTS §6 证据口径）。
**复现命令**
```sh
PORT=18790 bash qa/v2.1/scripts/run-browser.sh   # E2E.E.mockMark mockMarker=false；截图 09-capacity-ledger.png
```

---

## 非缺陷说明 / 待 C、F 的已登记项（不计入缺陷计数）

- **G-5 累计联合点、C3 同 `supplyId` 重叠时窗** 在 `acceptance/e`（`TestE_G5CumulativeJointFeasibleSet`、`TestE_SameSupplyOverlappingWindowsNotParallel`）通过；`acceptance/integration` 覆盖 R24 并行+故障迁移、共享瓶颈（D closure）、版本过期/资格失效+旧锁保留+显式释放、展示兜底不可售、路由共存（6/6 通过）。两套件互补充，均已在本次独立复跑。
- **G-6 金标 A/B 分配口径 8/2 vs R24 6/4**：首份 QA 已登记（[QA-PLAN.md](QA-PLAN.md) §7.1）；本阶段 R24 集成验收按 6/4 通过，口径差仍待契约复核。
- **V21-05..10、19、23、24、25、27、28(F)** 待 C 合入 / 待 F，见 [QA-PLAN.md](QA-PLAN.md) §2。
- **2 条 internal SKIP** 为显式门控性能 harness（`TF_M2E_CAP=1`、`TF_M3W_PERF=1`），非缺陷；V21-27 另行启用。
- **`GET /api/v2/operations/{id}` 恒 completed** 既有登记项（[QA-PLAN.md](QA-PLAN.md) §7.3），待 C/F。

---

## D-DE-01（High）真实 server 的 ServiceBinding 无法解析稳定 supplyId（DIFF-4/C3）

**现象**
- 真实隔离 server（`cmd/server` 二进制）上先 `POST /api/v2/line-placements`（`lineRevisionId=rev-1, clusterId=cluster-a` 201），再 `POST /api/v2/service-bindings`（`lineRevisionId=rev-1, endpointId=ep-gap` 201）→ 创建响应与 `GET /api/v2/service-bindings/{id}` 的 `supplyId` 均为空串（`omitempty` 缺省）。
- 集成套件 `acceptance/integration` 通过手工注入 `routing.WithSupplyResolver(...)`（`harness_test.go:172-176`）得到 `cluster-a:rev-1`，该注入**不存在于 `cmd/server/main.go`**。

**根因**
- `backend/cmd/server/main.go:170-177`：`m3integ.Deps.RoutingOptions` 仅传 `routing.WithBindingsStore(...)`，未传 `WithSupplyResolver`。
- `backend/internal/routing/service.go:154-156`：未注入时默认 `EndpointSupply{}`，`resolveSupplyID` 恒空（文件注释自述「identity not established; never counted sellable」）。
- 后果：C3「稳定供给标识去重」与 `SharedBottleneckGroups`（依赖 `EndpointSupply.BottleneckID`）在真实 server 运行时无输入，绑定影响摘要与供给去重退化为按产线/时窗；DIFF-4 不能被真实写路径验证。

**复现命令**
```sh
cd backend && go test -count=1 -tags=v21qa -v ./acceptance/qa/ -run TestQA_GapTripwires
# 观测：GAP-1 observed: binding supplyId="" (placement cluster-a:rev-1 exists)
```

**期望**：`main.go` 注入 binding→placement→EndpointSupply 解析（或由 D 提供持久化 placement 闭包），绑定返回稳定 `supplyId`/`bottleneckId`。

---

## D-DE-02（High）真实 server 共享瓶颈预算未接线，C3 联合扣减不生效

**现象**
- 真实隔离 server 上两条不同 supplyId 的产线（ln-x/ln-y，快照 `Bottleneck=kv-north`，各 10 单元）：ln-x 锁 7 单元 201，随后 ln-y 锁 4 单元仍 **201**（若共享 10 单元瓶颈预算应拒并报 `shortfall`）；供给读面 `bottleneckBudgetId` 均为空。
- 集成套件 `TestIntegrationSharedBottleneckFromDSupplyClosure` / `TestE_SharedBottleneckBudgetJointlyAccounted` 通过的唯一原因是测试 harness 显式传入 `planning.WithBottleneckGroups/WithBottleneckBudgets`（`acceptance/integration/harness_test.go:148-156`、`acceptance/e/e_write_path_test.go:440-443`）；真实 `main.go` 未声明任何预算来源。

**根因**
- `backend/cmd/server/main.go:149-158` 注释明示：缺少 persisted/configured 的 bottleneck CEILINGS 来源（DIFF-3 remaining gap），故未调用 `WithBottleneckGroups`，锁路径按 per-supply 独立核算。
- 后果：A-CONTRACTS §3.3 C3「共享同一瓶颈预算且未显式共同核算 → 时窗排他或统一扣减」在真实 server 无法保证，存在跨供给超卖风险。

**复现命令**
```sh
cd backend && go test -count=1 -tags=v21qa -v ./acceptance/qa/ -run TestQA_GapTripwires
# 观测：GAP-2 observed: after X 7 units on shared bottleneck kv-north, Y 4 units → HTTP 201
```

**期望**：D/E 集成提供瓶颈预算持久化/配置来源并接入 `planning.WithBottleneckGroups`（或将未显式共同核算的共享瓶颈时窗排他），补真实 server HTTP 验收。

---

## D-E-02（Low）V21-04 替代机型「认证后重算」为调用方传值回显

**现象**
- `POST /api/v2/substitutes` 认证通过后，`recomputedDate`/`recomputedCost` 直接取请求体字段并写回结果（`inventory.go:290-294`），未触发任何成本/交期重算模型；`acceptance/b` 的断言也只是校验回显值（`v21_b_test.go:326-334`）。
- 影响：V21-04 状态机（拒绝/试租/替换）已达标，但「认证后重算交期和成本」的数值来源不是系统推导；对外口径需注明由计划员/上游传入。

---

## D-QA-01（Low）既有 V2.0 baseline-smoke 在当前 main 无法启动

**现象**
- `bash qa/scripts/baseline-smoke.sh` 在当前 main 失败：`require JWT_SECRET (32+ bytes), BOOTSTRAP_ADMIN_PASSWORD (12+ bytes) and demo disabled`；即使补环境变量，脚本预建 `$TMP/data/objects` 会使 `store.Open` 报 `refusing seed in nonempty data directory`。
- `qa/v2.1/scripts/baseline-smoke.sh` 以隔离演示模式 + 独立 `OBJECT_DIR` 修正后 **8/8 OK**（见 `evidence/acceptance/baseline-smoke.txt`）。原脚本未改，供 F 收口时同步维护。

---

## 覆盖口径更正（QA 自查，不计入产品缺陷）

- `backend/acceptance/qa/fixtures` 自检为 **11/11**（非 10）。
- **V21-12**：仅 D2 纯函数（`SellableIncrements(6,4)`/资格版本门），缺 D3 预热失败增量释放/分离线扩容/事件断言。
- **V21-16 / V21-17**：D 套件为 D2 纯函数；`RetryAllowed`/`BatchRowReusable`/`DesignatedModelOK` 在 production 无调用点；真实数据面护栏由 V2.0 m3 回归覆盖，V2.1 级 HTTP 回放/流式/批量/跨集群幂等待补。
- **V21-21**：本阶段 e 套件未包含；仅 V2.0 M5-T16 归属快照回归通过。
- **V21-22**：整机 80 元拆分/去重/守恒 D3；零产量单位成本 D2（internal/costing）；跨期调整未验。
