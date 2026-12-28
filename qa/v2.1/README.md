# V2.1 独立 QA 验收

QA 分支 `atorber/tf-v2.1-qa`。只改测试/夹具/脚本/证据目录，不改生产代码、不改 docs/v2.1 七册与 A-CONTRACTS、不碰 data/、不接真实机器/SSH/kubeconfig/凭据。

- **第一批（验收体系与基线）**：基线 `main` @ `108833a` — 见 [`BASELINE.md`](BASELINE.md)。
- **第二批（集成阶段验收）**：`main` @ `0961d83` 已合入本分支（merge `68c3918`）；A 契约 + B/E/D 集成已验收。
- **第三批（终验）**：`main` @ `d32c7f4` 已合入本分支（merge `76ba2db`）；A 契约 + B/E/C/D 集成 + F 前置接线 + 缺陷修复复验全部完成 — 见 [`QA-REPORT.md`](QA-REPORT.md) 与 [`DEFECTS.md`](DEFECTS.md)。v21qa 真实 server 二进制 **14/14**（含 D-DE-01/02 翻转断言）、C 集成 8/8、独立 D4 浏览器 **93/93**、B HTTP **47/47**、现行页 **24/24**。

## 阶段产物

| 文件 | 内容 |
|---|---|
| [`QA-PLAN.md`](QA-PLAN.md) | V21-01..V21-28 验收矩阵（现有集成阶段实测状态）+ T01–T20 回归 + 61 旧路由 + D/E 集成复验 + 缺陷/风险 |
| [`QA-REPORT.md`](QA-REPORT.md) | 集成阶段 QA 报告：套件计数、B HTTP / D-E 集成 / 真实 Chrome 走查结论、真实 server 二进制/D4 独立补充复验（§10）、待 C/F 项、边界 |
| [`DEFECTS.md`](DEFECTS.md) | 缺陷清单：D-B-01 / D-B-01b / D-B-02 / D-DE-01 / D-DE-02（High）、D-B-03 / D-E-01 / D-E-02 / D-QA-01（Low），含文件行号/证据/复现命令 |
| [`BASELINE.md`](BASELINE.md) | 第一批实测基线：金标 7/7、build/vet OK、internal 260/0/2、V2.0 验收 131/0/0 |
| [`evidence-spec.md`](evidence-spec.md) | 证据八要素规范 + D/E 金标/浏览器/性能证据格式 |
| [`evidence/`](evidence/) | 本阶段原始证据：`acceptance/`（金标/回归/集成套件/B HTTP JSON/`v21qa.txt`/`baseline-smoke.txt`/`browser-d4.txt`）与 `browser/`（页面走查 JSON + 19 张截图 + 独立 D4 结果 JSON/16 张截图） |
| [`scripts/`](scripts/) | 隔离服务器、金标/回归、`run-integration.sh`、`run-b-acceptance.sh`（+ `b-http-acceptance.mjs`）、`run-browser.sh`、`run-qa-acceptance.sh`、`run-browser-d4.sh`、`baseline-smoke.sh` |
| [`browser/`](browser/) | `manifest.mjs`（61 旧路由清单）、`run-v21-pages.mjs`（真实 Chrome 现行页面走查）、`run-v21-browser.mjs`（独立 D4 深链/角色/企业/兜底 93 断言） |
| `backend/acceptance/qa/{fixtures,seed,browserseed,v21_integrated_test.go}` | Go 夹具库（R24 48 卡/身份/租户/跨中心池/R26/故障注入 + 11 自检）；V2.0/V2.1 隔离种子工具；真实 server 二进制独立验收套件（`-tags=v21qa`） |

## 运行入口

```sh
bash qa/v2.1/scripts/run-golden.sh                  # A 金标 7/7 + 契约守卫 + 夹具自检
bash qa/v2.1/scripts/run-regression-summary.sh      # internal + m0..m5 计数 → evidence/acceptance/regression-summary.txt
bash qa/v2.1/scripts/run-integration.sh             # D/E 集成（-tags=integration）+ e/d/b 套件
PORT=18773 bash qa/v2.1/scripts/run-b-acceptance.sh # 隔离 server B 集成 HTTP → evidence/acceptance/b-http-acceptance.json
PORT=18786 bash qa/v2.1/scripts/run-browser.sh      # 真实 Chrome 路径/页面/权限/空态走查 → evidence/browser/
bash qa/v2.1/scripts/run-qa-acceptance.sh           # 真实 server 二进制（-tags=v21qa）独立复验
bash qa/v2.1/scripts/run-browser-d4.sh              # 独立 D4：61 深链/角色 oracle/新入口/视口/企业/兜底
bash qa/v2.1/scripts/baseline-smoke.sh              # 修正版 V2.0 基线冒烟（隔离演示，8/8 OK）
# （PORT 可按需覆盖，避免与本机其他进程冲突；脚本自行构建/启动/清理隔离 /tmp 服务器）
```

**后续**：C 合入后按 `QA-PLAN.md` §2 复跑 V21-05..10/19/24 等，F 集成后补齐 V21-23/25/27/28 与 61 深链/企业账号/性能验收，并按 `evidence-spec.md` 定稿证据。
