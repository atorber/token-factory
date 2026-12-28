# V2.1 独立 QA 验收（第一批：验收体系与基线）

QA 分支 `atorber/tf-v2.1-qa` · 基线 `main` @ `108833a`。本批只改测试/夹具/脚本/证据目录，不改生产代码、不改 docs/v2.1 七册与 A-CONTRACTS、不碰 data/、不接真实机器/凭据。

| 文件 | 内容 |
|---|---|
| [`QA-PLAN.md`](QA-PLAN.md) | V21-01..V21-28 验收矩阵（阶段/夹具/测试类型/证据级别 D0–D4）+ T01–T20 回归 + 61 旧路由 + D/E 集成复验 + 缺陷/风险 |
| [`BASELINE.md`](BASELINE.md) | 本批实测基线：金标 7/7、build/vet OK、internal 260/0/2、V2.0 验收 131/0/0、已知缺口 |
| [`evidence-spec.md`](evidence-spec.md) | 证据八要素规范 + D/E 金标/浏览器/性能证据格式 |
| [`scripts/`](scripts/) | `run-golden.sh`（金标+夹具自检）、`run-regression.sh`（V2.0 回归）、`isolated-server.sh`（隔离服务器引导） |
| [`browser/`](browser/) | `manifest.mjs`（61 旧路由清单）、`run-v21-browser.mjs`（真实 Chrome D4 断言骨架） |
| `backend/acceptance/qa/fixtures/` | Go 夹具库（R24 48 卡/身份/租户/跨中心池/R26/故障注入）+ 10 条自检 |

**运行入口**

```sh
bash qa/v2.1/scripts/run-golden.sh                # A 金标 7/7 + 契约守卫 + 夹具自检
bash qa/v2.1/scripts/run-regression.sh            # internal + V2.0 验收 m0..m5（-race）
# 浏览器（需先 source qa/v2.1/scripts/isolated-server.sh && v21_server_start）
node qa/v2.1/browser/run-v21-browser.mjs
```

**后续**：B–F Track 交付并集成后，总控安排 QA 同步集成分支按 `QA-PLAN.md` §2 逐项验收、按 `evidence-spec.md` 定稿报告。