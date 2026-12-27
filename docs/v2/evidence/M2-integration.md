# M2 单机集成验收（经营批次）

2026-12-28，Token 工厂 M2 集成 worker。macOS Darwin 25.6.0 · Apple Silicon (arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3。全程合成数据与临时目录，未读写仓库 `data/`、未推送远端、未删除 worktree、未新增第三方 Go 依赖、未改 `docs/v2` 六册正文（01–06）。

## 版本与顺序

冻结基线 `9be7cb8`（M2 契约 + `CapacityLocker` 补充）。所有合并 `git merge --no-ff --no-edit`，工作树始终干净。

**阶段 1（合并+接线，checkpoint `0b9cbbf`）**：五条 Track 均基于 `9be7cb8`，按契约 §7.8 **B → P → UI → QA → E capacity（E 最后）** 合入，无冲突；接线 `identity/roles.go`（§4.4 动作）+ `cmd/server/main.go`（planning+commerce 挂载）+ `commerce/handlers.go`（sales/commerce 识别）。

**阶段 2（QA/D2/UI/browser 收口定稿）**：

| 合入 | Track SHA / 提交 | 合并提交 | 内容 |
|---|---|---|---|
| QA 最终验收 | `1f53a9e` | `64caf2f` | 去掉 `m2tracks` 构建约束（保留 `m2`），真实断言 T01/T06/T07/T08/TestR2/TestContract/TestCapacity + 架构评审补项 + 容量/M2-E 复测证据 |
| B D2 读端点 | `4df6d45` | `dd395ba` | `internal/commerce/read.go` 补 requirements/opportunities/quotes/prices/contracts/projects 列表与详情读端点（18 测试） |
| P D2 读端点 | `8b14626` | `f7f9ceb` | `internal/planning` 补 plans 列表/详情、capacity/maintenance、reservations/{id}/slices；capacity/supply-demand 改分页 `{items,nextCursor}`（9 测试） |
| UI 对齐 | `2a288b6` | `dd6bfe7` | `ROLE_ACTIONS` 补 `opportunity.write/requirement.write/quote.write`，对齐 D2 GET 路径与响应形状，移除未注册 `/capacity/{ledgerId}/slices` 调用 |
| browser 证据 | `1416700` | `e77d6dc` | `docs/v2/acceptance/browser/M2-browser.md` + `web/tests/browser/*` 脚本与三缺陷复验证据（与 main 无冲突，纯增文件） |

最终集成代码合并 HEAD = `e77d6dc`（阶段 2 最后一条合并，browser 证据）；本册 `docs/v2/evidence/M2-integration.md` 定稿提交在其上（main 最新 HEAD，见 `git rev-parse HEAD`），工作树干净。E（store 压缩/截断）**已在阶段 1 的 `0b9cbbf` 合入，阶段 2 不再改 `store/**`**。

## 接线与改动文件

- **`backend/internal/identity/roles.go`**（阶段 1）：`roleActions` 按 M2-CONTRACTS §4.4 补齐 M2 读/写动作（非字段类整对象读；未进 `legacyReadActions`/`fieldBearingActions`，M0 字段白名单不变）。sales+commerce 领客户/商机/需求/报价/合同读写与签署；commerce+ops 领 `contract.activate`；ops+planner 领 `reservation.write`；planner 领 `plan.write`；`price.read`/`contract.read` → finance（及 tenant_finance 对齐 UI）；`entitlement.read` → tenant_admin/developer；`reservation.read` → ops/planner/sales；admin 仍无任何业务/财务动作。
  - **契约裁定**：`opportunity.write`/`requirement.write` §4.4 表无角色映射（仅 §4.1 权限列），按 §4.1 + Track/QA 夹具判给 sales+commerce（属「等」内收口）；UI 阶段 2 已同步 `ROLE_ACTIONS`。
- **`backend/cmd/server/main.go`**（阶段 1）：`planningSvc = planning.New(st, svc, planning.WithM1Store(st), planning.WithSubjectResolver(svc.SubjectFromRequest))`、`commerceSvc = commerce.New(st, svc, commerce.WithCapacityLocker(planningSvc), commerce.WithM1Store(st), commerce.WithAuthenticator(mgr))`；`Register` 插入 `svc.Wrap(srv.RoutesWith(svc.Register, supplySvc.Register, qualitySvc.Register, prodSvc.Register, capSvc.Register, commerceSvc.Register, planningSvc.Register, srv.RegisterDiscountSubmit(svc)))`（§7.3）。CORS/错误传播/幂等/审计/重放由统一 HTTP 壳与 `CommitM2` 收口。
- **`backend/internal/commerce/handlers.go`**（阶段 1）：`ownCustomersOnly` 改为 `product.write` 与 `price.publish` 双 commerce 专属写动作判定 sales（本人客户过滤）vs commerce（跨客户可见），不以 `price.publish` 作唯一标记。
- **阶段 2 Track 改动由 B/P/UI 提供并经合并**（非集成改动）：commerce `read.go`、planning `http.go/planning.go/service.go`、web `IdentityPages.tsx/CapacityPages.tsx`。

## 跨模块原子性与架构评审补项（已验）

1. **合同、权益与跨 SKU 产能锁定同一次提交**：store 层 `TestM2EventAndAuditSameCommit` 断言单条 `platform.Commit` 含 contract+entitlement+2 跨 SKU `Reservation`+2 `CapacitySlice`+4 事件+审计 `contract.activate`；HTTP 层 `TestContractLifecycle` 断言 activate 后 contract `active`、entitlement、reservation、slice 与 `ContractActivated`+`ReservationLocked`+`CapacityLocked`+审计同 outbox。
2. **任一时窗冲突无部分开通**：`TestContractActivateConflictNoPartial` 断言冲突后 reservations/slices/active-services/active-contracts 四维计数与冲突前完全一致（`Reserve` 失败 → 409 `CAPACITY_CONFLICT`，副本丢弃无部分占用）。
3. **低缓存命中不降保障/不加风险费/不追溯改价**：`TestT08LowHitStress` 断言 miss 重算 15000→30000、`ExtraCost=150.0000`（工厂承担）、`EnsureAction` 保供动作、无 `surcharge`/`riskFee` 字段。

## 最终验证数字（阶段 2，集成合并 HEAD `e77d6dc`）

| 命令 | 结果 |
|---|---|
| `cd backend && go build ./...` | PASS（无输出，**无路由冲突 panic / 重复模式**） |
| `go vet ./...` | clean：0 报告 |
| `go test -count=1 ./...` | PASS：全部 ok、0 失败（14 含测试包） |
| `go test -race -count=1 ./...` | PASS：0 失败（store 65.6s、commerce 14.8s、planning 9.0s） |
| `internal/commerce`（race） | **18 测试过 / 0 失败**（含 D2 读端点 200 与 404/403 断言） |
| `internal/planning`（race） | **9 测试过 / 0 失败**（含 D2 读端点与分页形状断言） |
| `go test -race -tags=m0 -count=1 ./acceptance/m0/...` | ok（0 失败，189.4s） |
| `go test -race -tags=m1 -count=1 ./acceptance/m1/...` | ok（0 失败，334.2s） |
| `go test -race -tags=m2 -count=1 ./acceptance/m2/...` | **40 通过 / 0 失败 / 0 跳过 / 0 pending（14.5s）**（冻结面 29 + 业务 11，见 QA `M2-RESULTS.md` §1） |
| `cd web && npm run build` | PASS：tsc 0 error + vite，54 模块，557.41KB JS / 147.20KB gzip（三浏览器缺陷修复 + D2 对齐入产物） |

T01/T06/T07/T08/TestR2/TestContract/TestCapacity 全部真实断言通过（QA §2 表）。D2 读端点修复后验证：`GET /requirements[|/{id}]`、`/opportunities/{id}`、`/quotes`、`/prices/{id}`、`/contracts[|/{id}]`+`/service-items`+`/versions`、`/projects[|/{id}]`+`/quotas`、`/plans[|/{id}]`、`/capacity/maintenance`、`/reservations/{id}/slices` 均已注册并 200（不再 404），由 commerce 18 / planning 9 测试与 QA 业务用例双重断言。

## 容量与恢复复测（M2-E，非 `-race`，压缩默认 4 MiB；QA 复测，与 E 报告一致）

| 负载 | N | 目录总字节 | 每提交均值 | 提交耗时 | 冷启恢复 |
|---|---|---|---|---|---|
| keyed Commit（累计回执） | 1000 | 3,194,656 B | 3,194 B | 22.39 s | 44 ms |
| keyed Commit | 5000 | 2,186,197 B | 437 B | 2m50.1 s | 33 ms |
| CommitM1 每次追加 1 Offer | 1000 | 4,116,458 B | 4,116 B | 30.06 s | 60 ms |
| CommitM1 | 5000 | 4,648,858 B | 929 B | 4m17.9 s | 63 ms |

日志较基线收缩 **42×（keyed）/ 57×（offer）**，冷启恢复缩短 **22–27×**（快照锚点不再重放整段日志）。压缩/截断崩溃窗口 + 旧检查点回退 **6/6 通过**（`TestCompactionCrashSafe` 三窗口、`CollapsesJournalAndRecovers`、`AutoThresholdKeepsSemantics`、`PreservesOutboxAndInbox`、`LegacyLayoutImport`、`M2ECompactionSubQuadratic`）。

## 已知非阻塞缺陷裁定（Track 偏差，不阻塞验收）

| # | 项 | 复现/期望 | 实际 | 归属 / 处置 |
|---|---|---|---|---|
| D1 | 同台账窗口 Move 未净额结算 | Move 到与源分配同一台账/窗口时应先释放旧占再净额结算新占 | 按「先规划（旧占仍在）→ 释放旧 → 施加新」处理，共享台账本批未净额结算；QA 仅对不相交窗口断言 | **P**（契约 §7.5 收口）；风险：同窗 Move 的台账净额需 Track 收口 |
| D2 | commerce `Release` 不 emit `CapacityLocked` | 终止释放产能后应 emit `CapacityLocked`（aggregate=ledger），保证后续 `Reserve` 事件 revision 连续 | 终止路径 bump ledger 版本但不发 `CapacityLocked`，后续同 aggregate revision 连续性受影响 | **B**（commerce）/ **P**（事件归属）裁定；风险：事件 revision 连续性 |

两缺陷已在阶段 1「跨模块原子性复核」列为已知 Track 风险，与 QA `M2-RESULTS.md` §4 一致，**留 Track 收口，不阻塞 M2 验收**；换届处理留 M3。

## 容量风险与演进建议（见 E 证据 §7）

- **写放大仍是 O(n²) CPU/fsync**：压缩把磁盘占用降到 O(n)，但单次提交仍序列化全量后像 + 3 次 fsync，提交耗时随 N 线性上升（keyed 22.39s→2m50s、offer 30.06s→4m18s）。长期应在「检查点截断」上叠加**增量日志 + 外置索引**（`platform.Commit` 增 `delta`/`indexRef`，提交只写增量事件/业务后像 + 外置分段 receipts/outbox/inbox），把写放大也降到 O(n) 并压低单次 fsync 次数。
- **阈值单点**：默认 4 MiB 对单机合适；高吞吐应支持按基数（回执/outbox 条数）与字节双重触发并暴露压缩次数/延迟。
- **内存堆**：回执/outbox 常驻内存随 N 增长（幂等回放必需），外置索引可改按需加载。

## 剩余人工项

- **M2 浏览器完整链路复跑**：阶段 2 的 B/P/UI D2 提交已补齐 browser 轮发现的读端点与 `ROLE_ACTIONS` 缺口（`M2-browser.md` §5 D1/D2/D3 的前端 `ROLE_ACTIONS` + 后端读端点 + 演示种子/空态），但完整浏览器生命周期（合同签署/开通/续约/变更/终止、项目权益、产能锁定冲突展示）需在 demo 预置 M1 产能/offer 后重跑，保存操作轨迹/请求号/决策版本。当前证据 `docs/v2/acceptance/browser/M2-browser.md` 基于 `4db8cee` 记录，D2 修复后的复跑待人工。