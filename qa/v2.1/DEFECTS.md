# V2.1 QA 缺陷清单（独立 QA · 不改 Track 生产代码）

- 验收基线：`main` @ `d32c7f4` 已合入 `atorber/tf-v2.1-qa`（merge `76ba2db`，含 B/E/C/D/F 集成、D-B-01/01b/02/03、D-E-01、D-DE-01/02 修复）。
- 发现/复验时间：2026-12-28～29；环境：darwin/arm64，go1.24.3，Node v26.14.0，真实 headless Chrome（`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`）。
- 所有复现/复验均在隔离服务器（`DATA_FILE`/`OBJECT_DIR` 指向 `/tmp` 副本、`WEB_DIST_DIR` 指向重建后的 `web/dist`）与真实 Chrome 下执行；未改生产代码、未写仓库 `data/`、未接真实机器/SSH/kubeconfig/凭据。
- 状态：本批 7 项 High-Low 缺陷已 **CLOSED（修复并复验）**；D-E-02、D-QA-01 保留跟踪/结论；新增 D-DOC-01（V2.0 部署契约与 `BOTTLENECK_BUDGETS` 环境变量未同步）。

## 缺陷汇总

| ID | 级别 | 标题 | 归属 | 状态 / 证据 |
|---|---|---|---|---|
| D-B-01 | High | B 读接口/算力池无 `factoryId` 查询恒 403 | B 集成 / 身份作用域 | **已修复并复验**（`45b83ba`）；[`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json) `B-FINDING.1..3` 现 200；[`browser-pages.json`](evidence/browser/browser-pages.json) `E2E.B.pool` |
| D-B-01b | High | 身份授权 API 仅允许默认工厂作用域 | B 集成 / identity | **已修复并复验**；[`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json) `B-FINDING.4` 现 201 |
| D-B-02 | High | 空库 `/overview` 崩溃（JSON null → `.map`） | V2.0 API/Web | **已修复并复验**；[`browser-pages.json`](evidence/browser/browser-pages.json) `E2E.OVERVIEW` 现 bodyLen>0 |
| D-DE-01 | High | 真实 server 未接 `WithSupplyResolver`，binding `supplyId` 恒空 | D/F 集成接线 | **已修复并复验**（`d32c7f4`）；[`v21qa.txt`](evidence/acceptance/v21qa.txt) `TestAcceptance_BindingResolvesStableSupplyID` |
| D-DE-02 | High | 真实 server 无共享瓶颈预算来源，未统一扣减 | D/E/F 集成接线 | **已修复并复验**（`d32c7f4`）；[`v21qa.txt`](evidence/acceptance/v21qa.txt) 3 条 `TestAcceptance_SharedBottleneck*` |
| D-B-03 | Low | 空库 `factory-default` 不在 inventory 状态，`bind-factory` 404 | B 集成 / 迁移夹具 | **已修复并复验**；[`b-http-acceptance.json`](evidence/acceptance/b-http-acceptance.json) `B-02.2b` 现 200、`B-02.2c` 404 |
| D-E-01 | Low | E 产能台账页缺「模拟环境」标识 | E Web | **已修复并复验**；[`browser-pages.json`](evidence/browser/browser-pages.json) `E2E.E.mockMark` |
| D-E-02 | Low | V21-04「认证后重算交期和成本」为调用方传值回显 | B+E | **OPEN（跟踪）**，见下 |
| D-QA-01 | Low | 既有 `qa/scripts/baseline-smoke.sh` 在当前 main 无法启动 | QA/F 脚本维护 | **OPEN（结论已登记）**；修正版 [8/8 OK](evidence/acceptance/baseline-smoke.txt) |
| D-DOC-01 | **Low** | `BOTTLENECK_BUDGETS` 环境变量未写入 V2.0 部署契约与 m5 契约测试 | D/E/F 集成 | **OPEN**（新发现）；复现 [`regression-summary.txt`](evidence/acceptance/regression-summary.txt) m5 21/1/0 |

无 **Blocker**。B/D/E/C 核心业务链与 D/E 写路径金标、v21qa 真实 server 二进制、真实 Chrome D4 均通过（见 [QA-REPORT.md](QA-REPORT.md)）。**剩余风险聚焦两点**：(1) D-DOC-01 使 V2.0 m5 回归 21/22 非全绿（部署契约缺一行 + 契约测试 `wantEnvs` 需增补）；(2) D-E-02 重算值仍为调用方回显（未联动成本/交期模型）。

---

## D-B-01（High）B 读接口与算力池页面无 `factoryId` 查询恒 403 — ✅ 已修复并复验

**修复（`45b83ba`）**：`inventory` 列表/读取端点对空 `factoryId` 解析为 `factory-default`（与身份授权 API 的默认作用域一致）；前端算力池显式传 `factoryId`。显式未授权工厂仍 403。

**复验（2026-12-29，隔离 server 真实 HTTP + 真实 Chrome）**
- `B-FINDING.1/2/3`：`GET /api/v2/nodes|node-leases|inventory` 无 `factoryId`（页面实际调用形态）→ 均 **200**（原 403）。
- 显式未授权工厂查询仍 403（`B-02.3/02.4/02.5`）。
- 浏览器 `E2E.B.pool` 算力池页可渲染（空态为夹具未预置节点，非鉴权拒绝）。

---

## D-B-01b（High）身份授权 API 仅允许默认工厂作用域 — ✅ 已修复并复验

**修复（`45b83ba`）**：移除「非默认工厂一律 422」门禁；改为校验目标工厂存在（未知 → 422）+ 非默认工厂作用域要求中心管理员（越权 → 403 且审计）；经 `SetFactoryResolver` 注入 inventory 工厂注册表。

**复验**：`B-FINDING.4` 新建工厂可经真实身份 API 授予工厂作用域读权限 → **201**（原 422 `scope.factoryId 必须为默认工厂`）。

---

## D-B-02（High）空库 `/overview` 崩溃 — ✅ 已修复并复验

**修复（`45b83ba`）**：`/api/v1/ops/overview` 空库下 `productsRanking/alerts/auditLogs` 序列化为 `[]`（不再 `null`）；`OpsPages.tsx` 对存量 `null` 归一为 `[]` 双重保险。新增 `internal/api/overview_empty_test.go`。

**复验**：浏览器 `E2E.OVERVIEW` 空库 `/overview` 可渲染（`bodyLen=708`、`hasTitle=true`，原白屏 bodyLen=0）。

---

## D-B-03（Low）空库 `factory-default` 不在 inventory 状态，`bind-factory` 404 — ✅ 已修复并复验

**修复（`45b83ba`）**：`bind-factory` 在空库将历史默认工厂投影物化为库存实体（唯一池 + 归属，不自动播种其它数据）。

**复验**：`B-02.2b` `bind-factory factory-default` → **200**（原 404）；`B-02.2c` 绑定真正不存在的工厂 → 仍 **404**（无臆造实体保持）。

---

## D-E-01（Low）E 产能台账页缺「模拟环境」标识 — ✅ 已修复并复验

**修复（`45b83ba`）**：`web/src/m2/CapacityPages.tsx` 产能台账页与 B/D 页一致展示「模拟环境」标识。

**复验**：浏览器 `E2E.E.mockMark` → `mockMarker=true`（原 false）。

---

## D-DE-01（High）真实 server 未接 `WithSupplyResolver` — ✅ 已修复并复验

**修复（`d32c7f4`）**：`cmd/server/main.go` 注入 `routing.WithSupplyResolver`（`buildSupplyResolver`），服务绑定从持久化 line placement 解析稳定 `SupplyID=cluster:lineRevision`，经 `lineRevision→line` 从 M1 容量快照解析共享瓶颈归属；无 placement 的绑定保持空 `supplyId`（身份未建立→不可售）。

**复验（真实 server 二进制，`-tags=v21qa`）**：`TestAcceptance_BindingResolvesStableSupplyID` —— 创建响应与详情 `supplyId=cluster-a:rev-1`；无 placement 绑定空；同 revision 两端点解析同一 `supplyId`（C3/DIFF-4 去重不翻倍）。原 tripwire `TestQA_GapTripwires_...` 已移除。

---

## D-DE-02（High）真实 server 共享瓶颈预算未接线 — ✅ 已修复并复验

**修复（`d32c7f4`）**：`cmd/server/main.go` 由显式可审计的 `BOTTLENECK_BUDGETS` 运行时声明（JSON 上限，无自动播种，缺省=不联合核算）驱动 `planning.WithBottleneckGroups`；成员关系由 M1 快照 `Bottleneck` 归属推导并受声明上限门控。

**复验（真实 server 二进制，`-tags=v21qa`）**
- `TestAcceptance_SharedBottleneckJointlyAccounted`：`BOTTLENECK_BUDGETS={"kv-north":...}` 下 X 7 单元后 Y 4 单元 → 422 `CAPACITY_CONFLICT` 且报 `shortfall`、仅 1 预留；Y 再锁 3 单元占满 10 单元预算（联合扣减统一）。
- `TestAcceptance_SharedBottleneckReleaseFreesBudget`：释放 X 7 单元后原先被拒的 Y 4 单元可落单。
- `TestAcceptance_SharedBottleneckAbsentDeclarationStaysIndependent`：无声明时共享瓶颈不认领，两供给按 per-supply 独立（安全默认）。

---

## D-DOC-01（Low）`BOTTLENECK_BUDGETS` 环境变量未写入 V2.0 部署契约与 m5 契约测试（新发现）

**现象**
- D-DE-02 修复给 `cmd/server/main.go` 新增 `BOTTLENECK_BUDGETS` 环境变量读取，但 `docs/v2/DEPLOYMENT-CONTRACT.md` 未新增该行，`acceptance/m5/m5_deploy_contract_test.go` 的 `wantEnvs` 仍为 8 项。
- 结果：`TestDeploymentContractMatchesCode` FAIL —— `main.go env reads = [APP_ENV BOOTSTRAP_ADMIN_PASSWORD BOTTLENECK_BUDGETS DATA_FILE ENABLE_DEMO JWT_SECRET OBJECT_DIR PORT WEB_DIST_DIR]`，契约记录 8 项（无 `BOTTLENECK_BUDGETS`）。
- V2.0 m5 回归由 22/22 变为 **21 PASS / 1 FAIL**（V21-28 T01–T20 前奏回归非全绿）。

**根因**：D-DE-02 接线引入新运行时输入，但未同步部署契约文档与对应契约自检测试。

**归属**：D/E/F 集成（契约同步）；QA 不擅自改 `docs/v2` 与 `acceptance/m5`。

**复现命令**
```sh
cd backend && go test -race -count=1 -tags=m5 ./acceptance/m5/... -run TestDeploymentContractMatchesCode -v
```

**建议**：在 `docs/v2/DEPLOYMENT-CONTRACT.md` 增加 `BOTTLENECK_BUDGETS` 行（审计化共享瓶颈上限声明，缺省=不联合核算），并同步 `wantEnvs`。

---

## D-E-02（Low）V21-04「认证后重算交期和成本」为调用方传值回显（保留跟踪）

**现象/根因（沿用首份登记）**：`POST /api/v2/substitutes` 认证通过后，`recomputedDate`/`recomputedCost` 直接取请求体字段写回（`inventory.go:290-294`），未触发成本/交期重算模型；`acceptance/b` 断言仅校验回显值。未在 `45b83ba`/`d32c7f4` 中变更。

**结论**：V21-04 状态机（拒绝/试租/替换）已达标；「认证后重算」数值来源仍是计划员/上游传入，对外口径需注明非系统推导。→ 归 B+E 后续复核。

---

## D-QA-01（Low）既有 V2.0 baseline-smoke 脚本在当前 main 无法启动（结论已登记）

**现象/结论（沿用）**：仓库既有 `qa/scripts/baseline-smoke.sh` 在非演示配置校验 + 预建非空 `data/objects` 下无法启动；QA 修正版 `qa/v2.1/scripts/baseline-smoke.sh`（隔离演示 + 独立 OBJECT_DIR）**8/8 OK**（healthz / /v1/models / 非流式 / 流式 / guosen 三方对账一致 / 历史账单 / cmb 不越权），证据 [`baseline-smoke.txt`](evidence/acceptance/baseline-smoke.txt)。原 V2.0 脚本供 F 收口同步维护。

---

## 非缺陷说明 / 待 C、F 的已登记项（不计入缺陷计数）

- **G-5 累计联合点、C3 同 `supplyId` 重叠时窗** 在 `acceptance/e`；`acceptance/integration` 覆盖 R24 并行+故障迁移、共享瓶颈（D closure）、版本过期/资格失效+旧锁保留+显式释放、展示兜底不可售、路由共存（6/6）。两套件互补充，本批已独立复跑。
- **G-6 金标 8/2 vs R24 6/4 口径差**：本批仍按 R24 6/4 通过，口径差待契约复核。
- **V21-12/16/17/21/22(跨期)/23/25/27/28(F)** 待 D/F 或保留部分状态，见 [QA-PLAN.md](QA-PLAN.md) §2 矩阵。
- **2 条 internal SKIP** 为门控性能 harness（`TF_M2E_CAP=1`、`TF_M3W_PERF=1`），非缺陷；V21-27 另行启用。
- **`GET /api/v2/operations/{id}` 恒 completed** 既有登记项，待 C/F 异步语义。