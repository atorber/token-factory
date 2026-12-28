# Token 工厂 V2.1 · 最终集成说明（F + QA 合入 main 定稿）

- 日期：2026-12-29 · 环境：darwin/arm64 · go1.24.3 · Node v26.14.0（npm 11.21.3 / vite 6.4.6）
- 起点 main：`d32c7f4`（A/B/C/D/E + QA 缺陷修复 D-B-01/01b/02/03、D-E-01、D-DE-01/02 真实运行时接线已含）。
- 合入范围：`atorber/tf-v2.1-f` @ `7efb760`（F 阶段）+ `atorber/tf-v2.1-qa` @ `192b182`（QA 独立终验）。
- 原则：只做整合、不改生产业务语义；不推送远端、不触碰 `data/`、不改 `docs/v2.1` 七册与 `docs/v2.1/contracts/A-CONTRACTS.md`、不接真实机器/SSH/kubeconfig/凭据。

## 1. 最终 main HEAD 与合并提交

| 项 | 值 |
|---|---|
| F 合入 | **fast-forward** `d32c7f4` → `7efb760d6662c45ac3e0bbc411f79c18a383bc67`（F 为 d32c7f4 直系后代，保留历史） |
| QA 合入 | **merge commit** `dfde876c7a7f272278245405822ef4ed3b20e8f5`（parent1=`7efb760`，parent2=`192b182cd94dc83ccf4f4dbcc7bb44c85e3ae603`） |
| 集成结果 main HEAD（合并后） | `dfde876` |
| 本说明文件提交 | 追加于 `dfde876` 之上（最终 HEAD 以 `git rev-parse HEAD` 为准） |

F 分支仅新增/修改 `backend/acceptance/f/**`、`backend/internal/migration/*`、`backend/acceptance/m5/m5_deploy_contract_test.go`、`docs/v2/DEPLOYMENT-CONTRACT.md`、`qa/v2.1/F-REPORT.md`、`qa/v2.1/f-evidence/**`、`qa/v2.1/browser/**`、`qa/v2.1/scripts/*` 与 `backend/acceptance/qa/{seed,browserseed}/main.go`；**未改 `docs/v2.1` 七册、`A-CONTRACTS.md`、`data/`**（已核对 diff 为空）。

## 2. 冲突解决摘要

F 与 QA 在 9 个文件上重叠（相对共同基线 d32c7f4），其中 7 个内容完全一致、由 git 自动合并：

- 一致（无冲突）：`backend/acceptance/qa/browserseed/main.go`、`backend/acceptance/qa/seed/main.go`、`qa/v2.1/browser/manifest.mjs`、`qa/v2.1/scripts/{baseline-smoke.sh,isolated-server.sh,run-browser-d4.sh,run-browser.sh}`。

2 个文件差异且产生 add/add 冲突，按「保留 QA 192b182 更新版本」解决：

| 文件 | 解决 |
|---|---|
| `qa/v2.1/browser/run-v21-browser.mjs` | 取 QA 版（`.side-nav` 选择器扩展为 `.side-nav, aside nav, aside` + 增加 `if (!side) return []` 空保护，为 F 版本的健壮化改进） |
| `qa/v2.1/browser/run-v21-pages.mjs` | 取 QA 版（仅注释/断言文案更新：D-B-01/02、D-E-01 由「缺陷候选/缺陷」改为「已修复」口径，无逻辑差异） |

两文件 QA 版均为 F 版的严格后行更新，F 无独立逻辑改进需手工回并；冲突整合未触碰任何生产业务代码。合并后 `git diff --cached --check` 无冲突标记残留。

## 3. D-DOC-01 关闭情况

- **已关闭**：F 分支在 `docs/v2/DEPLOYMENT-CONTRACT.md` 增补 `BOTTLENECK_BUDGETS` 环境变量行（§2 环境变量表 + §6 运行清单），并在 `backend/acceptance/m5/m5_deploy_contract_test.go` 的 `wantEnvs` 同步增加该变量。
- 复验：`go test -count=1 -tags=m5 ./acceptance/m5/...` → **`TestDeploymentContractMatchesCode` PASS**；m5 整体由基线 `21 PASS / 1 FAIL` 恢复为 **22 PASS / 0 FAIL**。

## 4. 最终验证数字（all gates once）

| 门 | 命令 | 结果 |
|---|---|---|
| 构建 | `cd backend && go build ./...` | **通过**（exit 0） |
| 静态检查 | `cd backend && go vet ./...` | **通过**（exit 0） |
| 默认/内部测试 | `cd backend && go test -count=1 ./...` | **通过**（exit 0；internal + fixtures + cmd/server 等） |
| internal 计数 | `go test -count=1 -v ./internal/...` | **350 PASS / 0 FAIL / 2 SKIP**（2 SKIP=门控性能 harness `TestM2ECapacityGovernance`/`TestM3WritePathPerf`） |
| integration | `-tags=integration ./acceptance/integration/...` | **6/6 PASS** |
| v21qa（真实 server） | `-tags=v21qa ./acceptance/qa/...` | **14 PASS / 0 FAIL / 0 SKIP**（4 条 D-DE-01/02 翻转断言 + 10 条独立 QA） |
| QA 夹具 | `go test ./acceptance/qa/fixtures/...` | **11/11 PASS** |
| b / c / d / e | `-tags=b/c/d/e` | b **6**、c **8**、d **14**、e **22** 全绿 |
| f（F 新增） | `-tags=f ./acceptance/f/...` | **11/11 PASS**（V21-23 迁移 5 + V21-24 崩溃恢复 5 + V21-27 负载 1） |
| V2.0 回归 m0..m5 | `-tags=m0..m5` | m0 **13**、m1 **23**、m2 **19**、m3 **25**、m4 **33**、m5 **22**（合计 **135/0/0**） |
| Web 构建 | `cd web && npm run build` | **通过**（81 modules / 513ms；仅 chunk-size 告警） |

Web 产物：`dist/index.html 0.39 kB`、`dist/assets/index-*.css 51.83 kB（gzip 10.30 kB）`、`dist/assets/index-*.js 813.54 kB（gzip 208.86 kB）`。

关键断言复核：
- **D-DOC-01 已关闭**：m5 `TestDeploymentContractMatchesCode` 绿、m5 **22/22**。
- integration **6/6**、v21qa 翻转断言 **4/4**（`BindingResolvesStableSupplyID` + `SharedBottleneckJointlyAccounted/ReleaseFreesBudget/AbsentDeclarationStaysIndependent`）、独立 QA **10/10** 全绿。
- F acceptance/f **11/11** 全绿。
- B 47 检查点、C 8、D 14、E 22 与浏览器 D4 证据以 `qa/v2.1/evidence/**`（QA）与 `qa/v2.1/f-evidence/**`（F）为准，本轮未复跑真实 Chrome/HTTP 浏览器脚本（见 §6 已知缺口）。

## 5. 边界与只读确认

- `docs/v2.1` 七册（`01-product`…`06-delivery` + `README.md`）与 `docs/v2.1/contracts/A-CONTRACTS.md`：`git diff d32c7f4..HEAD` 为空，**未改动**。
- `data/`：全程未读写，diff 为空。
- `web/dist` 为 gitignore；`npm run build` 后工作树保持干净。
- V2.0 回归（internal 350/0/2 + m0–m5 135/0/0）与权限/作用域（v21qa 鉴权/越权、B 显式未授权 403）未破坏。

## 6. 已知缺口清单（如实披露，沿用 F-REPORT/QA-REPORT）

| 项 | 描述 | 状态 |
|---|---|---|
| 网关 50ms 缺口 | 网关附加延迟 P95 ≤ 50ms 未达成（非流式单飞 p95≈259ms、流式 p95≈74ms，V2.0 M5 报告同量级） | 未闭合 |
| 并发在线调用排队 | 单写者串行，conc=8/32 端到端排队达 ~3s/~12s（控制面纯写路径自身达标） | 未闭合 |
| `GET /api/v2/operations/{id}` 恒 completed | 无独立异步任务服务；V21-05/06/08/19/20 异步语义为模拟/同步 | 未闭合 |
| D-E-02 | V21-04「认证后重算交期/成本」为调用方传值回显，未联动成本/交期模型 | OPEN（Low） |
| 旧 baseline-smoke（D-QA-01） | 既有 `qa/scripts/baseline-smoke.sh` 无法启动；修正版已落 `qa/v2.1/scripts/baseline-smoke.sh`（8/8），原 V2.0 脚本未改 | 结论已登记 |
| 旧池跨中心拆候选 | 迁移对旧池跨中心保留历史原样，按物理证据拆候选归负责人为**人工步骤**（未自动化），仅报告标注 | 未自动化 |
| V21-25 向导连点 | 空库页面走查 D4 达成（24/24）；「空中心→首笔调用」整条向导逐屏点击提交 E2E 未自动化 | 部分 |
| V21-26 2 项视口交互 | 768 宽 `/compute/centers` `main.content` innerText=0；360 抽屉展开后点击「算力中心」未跳转（侧栏键盘/滚轮滚动因一屏无需滚动未触发） | 未闭合（Low） |
| BOTTLENECK_BUDGETS 运行时声明 | 共享瓶颈联合扣减需运维显式声明预算上限；缺省/空=按 supply 独立核算（安全默认，已文档化） | 说明 |

**本轮已解决/更新项**：
- **D-DOC-01**（`BOTTLENECK_BUDGETS` 未入部署契约与 m5 `wantEnvs`）→ **由 F 分支关闭**（§3），m5 回归由 21/1 恢复 22/0。
- D-B-01/01b/02/03、D-E-01、D-DE-01/02 于 `45b83ba`/`d32c7f4` 已 CLOSED（本合入前即已收敛，非本轮新改）。

## 7. 可交付结论

- F 与 QA 已本地合入 main（F ff → `7efb760`，QA merge → `dfde876`），冲突仅 2 处浏览器脚本、按 QA 更新版本解决，生产业务语义未改。
- 全量门一次通过：build/vet/default-test/internal/integration/v21qa/b/c/d/e/f/m0–m5/web-build 全绿；D-DOC-01 关闭、m5 **22/22**、f acceptance **11/11**。
- 剩余缺口（网关 50ms、并发排队、operations 恒 completed、D-E-02、旧 baseline-smoke、旧池跨中心拆候选、V21-25 向导连点、V21-26 2 项视口交互）如实保留，均不属本合入阻塞项；未推送远端。

*本说明由最终集成合并步骤生成；冲突/验证原始输出见本轮运行日志（internal/tagged 套件 `-v` 计数）与 `qa/v2.1/{QA-REPORT.md,F-REPORT.md,DEFECTS.md}`、`qa/v2.1/{evidence,f-evidence}/**`。*