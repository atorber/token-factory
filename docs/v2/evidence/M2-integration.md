# M2 单机集成验收（经营批次）

2026-12-28，Token 工厂 M2 集成 worker。macOS 26.6.2 · Apple Silicon (arm64) · Go 1.24.3 · Node v26.14.0 / npm 11.21.3。全程合成数据与临时目录，未读写仓库 `data/`、未推送远端、未删除 worktree、未新增第三方 Go 依赖。

> 状态：阶段 1（合并+接线）完成，checkpoint main = **`da64629`**。阶段 2（QA 去 `m2tracks` 定稿后的复跑与收口）待 QA 追加 commit 后执行，届时本册以最终 main SHA 与 QA commit 更新「版本与顺序」与「最终验证数字」。

## 版本与顺序（阶段 1）

冻结基线 `9be7cb8`（M2 契约 + `CapacityLocker` 补充）。五条 Track 均基于 `9be7cb8`，`git merge --no-ff --no-edit` 按契约 §7.8 顺序 **B commerce → P planning → UI → QA → E capacity（E 最后）** 合入，全部无冲突。

| 合入 | Track SHA | 合并提交 |
|---|---|---|
| B commerce | `e96999e` | `831a880` |
| P planning | `990e4e8` | `0202b7f` |
| UI | `db03825` | `d9e695e` |
| QA | `c61dfab` | `c7dda28` |
| E capacity（最后） | `d429fba` | `6c98344` |
| 集成接线 | — | `da64629` |

每合一条跑该包定向 race 测试（`./internal/commerce/...`、`./internal/planning/...`）；E 合入后跑 `go test -race ./internal/store/...`（60.9s，含 T20 全量 + 压缩/崩溃/截断）。阶段 1 checkpoint main HEAD `da64629`，工作树干净（仅 `data/`、`node_modules/`、`web/dist/` 被 `.gitignore` 排除）。

## 接线与改动文件（阶段 1）

- **`backend/internal/identity/roles.go`**：`roleActions` 按 M2-CONTRACTS §4.4 补齐 M2 读/写动作（非字段类整对象读语义，`fields` 空即整动作；**未**加入 `legacyReadActions` 与 `fieldBearingActions`，M0 字段白名单语义不变）：
  - 读动作：`customer.read`/`opportunity.read`/`requirement.read`/`quote.read`/`price.read`/`contract.read`/`reservation.read`/`plan.read`/`capacity.read`/`entitlement.read`；
  - 写动作：`quote.write`/`contract.write`/`reservation.write`/`contract.sign`/`contract.activate`/`plan.write`/`project.manage`；复用已有 `customer.write`/`price.publish`/`product.write`。
  - 角色分授：sales/commerce 各领客户/商机/需求/报价/合同读写与签署；commerce+ops 领 `contract.activate`；ops+planner 领 `reservation.write`；planner 领 `plan.write`；`price.read`/`contract.read` 分授 finance（及 tenant_finance 与 UI 对齐）；`entitlement.read` → tenant_admin/developer；`reservation.read` → ops/planner/sales。admin 仍无任何财务/业务动作（无隐式财务权）。
  - **契约裁定**：§4.4 表未列 `opportunity.write`/`requirement.write` 的角色映射（仅 §4.1 权限列出现），但两 Track 的 handler 经 `s.require` 必须持有且 QA/commerce 夹具均授给 sales+commerce——集成按 §4.1 + Track 夹具裁定分配给 sales+commerce，属 §4.4「等」内收口项。
- **`backend/cmd/server/main.go`**：构造 `planningSvc = planning.New(st, svc, planning.WithM1Store(st), planning.WithSubjectResolver(svc.SubjectFromRequest))` 与 `commerceSvc = commerce.New(st, svc, commerce.WithCapacityLocker(planningSvc), commerce.WithM1Store(st), commerce.WithAuthenticator(mgr))`；`Register` 插入 `svc.Wrap(srv.RoutesWith(svc.Register, supplySvc.Register, qualitySvc.Register, prodSvc.Register, capSvc.Register, commerceSvc.Register, planningSvc.Register, srv.RegisterDiscountSubmit(svc)))`（§7.3），CORS/错误传播/幂等/审计/重放由统一 HTTP 壳与 `CommitM2` 收口。
- **`backend/internal/commerce/handlers.go`**：`ownCustomersOnly` 由「唯一 `price.publish` 标记」改为「`product.write` 与 `price.publish` 任一 commerce 专属写动作」判定 sales（本人客户过滤）vs commerce（跨客户可见性），落实「销售/商务角色识别不以 price.publish 作唯一标记、按授权动作语义判定」。

## 跨模块原子性复核（阶段 1）

- `commerce.activate`（`contracts.go:465–495`）在 `m1Snapshot()` 于 `CommitM2` 回调**外**获取 M1 快照后，于**同一回调内**调用 `s.reserve → planningSvc.Reserve(st, m1, ...)`；冲突返回 `CAPACITY_CONFLICT`（409）且回调副本被丢弃、无部分占用；成功后同提交写合同/版本/服务项 active + 权益/额度 + `ContractActivated`/每锁定项 `ReservationLocked`+`CapacityLocked` 事件 + 审计 `contract.activate`。与 §7.5/§7.10 一致，无需改 Track 代码。
- 已知 Track 风险（回报协调人，阶段 2 复跑确认，集成不动 Track 语义）：
  - **同台账窗口 Move 未做净额结算**（§7.5 唯一写入口语义下按版本校验切换整套分配，窗口内净额差异留待 Track 裁定）。
  - **commerce `Release` bump ledger 版本但不 emit `CapacityLocked`**，致后续 `Reserve` 事件 `revision` 连续性与 §5 事件表需收口裁定。
  - **维护窗口无创建端点**（契约未定义），G2/QA 用 `CommitM2` 预置 `MaintenanceWindow`/M1 lines/capacity，无需新增业务端点。
  - T18 定时生效/折扣留 M3（§3.5）；审批/语义路由/真实底座不在 M2。

## 最终验证数字（阶段 1，checkpoint `da64629`）

| 命令 | 结果 |
|---|---|
| `cd backend && go build ./...` | PASS（无输出） |
| `go vet ./...` | clean：0 报告 |
| `go test -count=1 ./...` | PASS：14 个含测试包全部 ok、0 失败 |
| `go test -race -count=1 ./...` | PASS：0 失败（store 64.6s） |
| `go test -race -tags=m0 -count=1 ./acceptance/m0/...` | ok（0 失败，187.7s） |
| `go test -race -tags=m1 -count=1 ./acceptance/m1/...` | ok（0 失败，327.0s） |
| 冻结面 `go test -race -tags=m2 -count=1 ./acceptance/m2/...` | **28 叶子 / 0 失败 / 0 跳过（3.0s）**（不含 `m2tracks` 业务用例；`TestM2CapacityBaseline` 于 `m2 && !race` 按非-race 走） |
| `cd web && npm install && npm run build` | PASS：tsc + vite，54 模块，557.7KB JS / 147.3KB gzip（3 个浏览器缺陷修复已入产物） |

## 待办（阶段 2）

- 协调人转 QA 去掉 `m2tracks` 的最终 commit SHA 后：合并、复跑 `go test -race -tags=m2 ./acceptance/m2/...`（目标 0 fail/0 skip/pending，含 T01/T06/T07/T08/TestR2/TestContract/TestCapacity/M2-E 崩溃窗口与旧检查点回退、同提交/无部分开通/低命中保障不降等架构评审项）、M0/M1 回归与 web build；集成自身/接线缺陷直接修，Track 缺陷退原 Track；最终以最终 main SHA + QA commit 更新本册并定稿。