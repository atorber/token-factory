# qa/v2.1/evidence — 证据索引（第二批：集成阶段验收）

- 验收对象：`main` @ `0961d83`，已合入 QA 分支（merge `68c3918`；报告落盘提交见 `git log -- qa/v2.1`）
- 环境：darwin/arm64 · go1.24.3 · Node v26.14.0 · Google Chrome 159.0.8154.113（headless，真实浏览器）
- 隔离：全部使用 `/tmp` 临时 `DATA_FILE`/`OBJECT_DIR` 与主仓 `web/node_modules` 软链；未读写仓库 `data/`、未接触真实机器/SSH/kubeconfig/凭据；浏览器测试为隔离演示种子（显式「模拟环境」标识）。
- 原则：下列数字均为本次命令实测，不伪造、不跳过、不虚报；模拟器断言 / HTTP 调用 / 页面点击分别标注，**不宣称实机验收**。

## acceptance/（D2/D3）

| 文件 | 对应命令 | 摘要 |
|---|---|---|
| `a-golden.txt` | `bash qa/v2.1/scripts/run-golden.sh`（证据重定向） | A 金标 7/7 PASS + 契约守卫 3/3 |
| `golden-fixtures.txt` | 同上（完整输出） | 金标 7/7 + 守卫 3/3 + QA 夹具 **11/11** PASS |
| `regression-summary.txt` | `bash qa/v2.1/scripts/run-regression-summary.sh` | internal 315 PASS / 0 FAIL / 2 SKIP；m0–m5 合计 131 PASS / 0 FAIL / 0 SKIP（`-race`） |
| `suites-summary.txt` | 独立复核（`go test -count=1 -v` / `-race -tags=b|d|e|integration`） | internal 315/0/2；m0..m5 131/0/0；b 6、d 14、e 22、integration 6 均 `-race` 全绿 |
| `integration-suite.txt` / `e-suite.txt` / `d-suite.txt` / `b-suite.txt` | `bash qa/v2.1/scripts/run-integration.sh` | D/E 真实写入口集成 6/0/0；e 22/0/0；d 14/0/0；b 6/0/0 |
| `b-http-acceptance.json` | `PORT=18773 bash qa/v2.1/scripts/run-b-acceptance.sh` | B 隔离 server HTTP 46 检查点：42 PASS / 4 FAIL（缺陷探针 D-B-01×3、D-B-01b） |
| `v21qa.txt` | `bash qa/v2.1/scripts/run-qa-acceptance.sh` | **真实 `cmd/server` 二进制** + `-tags=v21qa`：11 PASS / 0 FAIL / 0 SKIP（10 验收 + 1 缺口 tripwire 观测：GAP-1 supplyId 空 / GAP-2 共享瓶颈未扣减） |
| `baseline-smoke.txt` | `bash qa/v2.1/scripts/baseline-smoke.sh` | 修正版 V2.0 基线冒烟 8/8 OK（原 `qa/scripts/baseline-smoke.sh` 在现 main 启动失败，见 D-QA-01） |
| `browser-d4.txt` | `bash qa/v2.1/scripts/run-browser-d4.sh` | 独立 D4 浏览器完整输出：93/93 断言 PASS（61/61 深链、9/9 新入口等） |

## browser/（D4，页面点击 + HTTP 调用，真实 Chrome）

| 文件 | 说明 |
|---|---|
| `browser-pages.json` + `shots/`（19 张） | 现行页面走查：24 检查点 22 PASS / 2 FAIL（D-B-02 空库 `/overview` 崩溃、D-E-01 缺模拟标识）；含 B/D/E 页面、空态、权限、三档视口 |
| `v21-browser-results.json` + 16 张 `*.png` | 独立 D4（`run-v21-browser.mjs`）：**93/93 PASS** —— 61/61 旧深链重定向保留 `?q=v21&x=1#sec-a` 且按角色 oracle 可达、9/9 新入口、admin/planner/ops/finance/guosen 导航与 oracle 一致、1440/768/360 无溢出、360 抽屉可开并点击导航、guosen 仅企业控制台且无内部标识泄漏、planner 无权限直达被拒、产能台账 `line-ghost` 行显示不可售 |
| `nav-role-*.png` / `legacy-*.png` / `new-*.png` / `viewport-*.png` / `enterprise-guosen-market.png` / `capacity-fallback-planner.png` | 对应截图（隔离数据，脱敏；无真实凭据/机器信息） |

## 未执行/待集成（如实登记）

- C 合入：V21-05..10、19、24（及 V21-20 异步回执语义）。
- F：V21-23、25（空中心→首笔调用全链路）、26 剩余（企业控制台逐页交互、侧栏键盘/滚轮滚动复验）、27（性能，沿用 V2.0 p95 260.8/70.9ms 缺口）、28（V2.1 三渠道/月结页面点击）。
- 实机验证：本阶段全部为隔离模拟/HTTP/真实 Chrome，不属实机验收。