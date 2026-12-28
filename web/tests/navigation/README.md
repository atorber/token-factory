# 导航整改 QA（导航/文案/路由/权限/角色可达性）

本目录是导航与文案产品化整改的独立 QA 驱动，不改生产代码、不读写仓库 `data/`；全部运行在隔离临时 `DATA_FILE`/`OBJECT_DIR` 与显式开发/演示模式的本地服务上，使用系统 headless Chrome + CDP（零外部依赖，复用 `web/tests/browser/cdp.mjs`）。

## 文件

| 文件 | 用途 |
|---|---|
| `roles.mjs` | 15 个 QA 角色主体/claims（与 `backend/acceptance/browser/seed` 授权一致）+ 开发 JWT 签发 |
| `lib.mjs` | CDP 封装：登录、导航快照、折叠/标签页点击、页面信息、诊断、截图、文案规则扫描 |
| `manifest.mjs` | 用本地 esbuild 转译 `web/src/nav.ts` 生成权威路由/分组/旧路由映射；解析 `App.tsx` 动作映射作为权限 oracle |
| `run-nav-qa.mjs` | 主验收：分组顺序/折叠/自动展开/角色首页/入口与标签页遍历/关键按钮/深链刷新/旧路由/无权限直达/帮助流程/字段/API 边界/文案审计/截图 |
| `run-baseline.mjs` | 整改前基线盘点（main cfaf720）：角色可见菜单、首页拒绝、逐页错误与文案命中 |
| `run-field-boundary.mjs` | 字段白名单 + 租户隔离 API 复验（经真实 `/api/v2` 授权创建受限 grant） |
| `run-non-demo.mjs` | 非演示（生产配置）环境：登录落地、无演示/流程入口、`/ops-flow` 拒绝、深链刷新 |
| `probe-enterprise.mjs` | 企业控制台补充探测（首轮线索保留）：guosen 入口卡片跳转 + 无 tid 企业角色逐页可达性 |
| `run-final-ui.mjs` | 最终版 UI 专项：侧栏深蓝/浅灰表面、图标/行样式一致性、滚动条隐藏且不占宽 + 滚轮/触控/键盘/焦点滚动、搜索/通知/个人中心真实交互、产能台账真实数据、窄屏 360/768、企业控制台回归 |
| `run-tenant-isolation.mjs` | 后端租户域账单/账户隔离回归（close bp-2026-01 → guosen/cmb 隔离、跨租户 403） |
| `run-fix-verify.mjs` | f42c315 D1–D4 定向复验（容量快照/选中色/产能台账清洁文案/M3 金额开关+owner 403）+ 7 组/单项/旧路由/演示直达关键回归 |
| `run-nav-supplement.mjs` | 帮助/流程入口、字段默认隐藏、保留业务词、文案白名单与产能台账清洁文案补充审计 |
| `run-extra-shots.mjs` | 代表页 + 统一弹窗/表单样式补充截图与断言 |
| `build-report-tables.mjs` | 由结果 JSON 生成 QA-report 的角色/路由/旧路由/文案/截图表格 |
| `probe-enterprise.mjs` | 首轮企业控制台补充探测（归档线索） |

## 标准运行方式

```bash
# 1) 隔离种子与构建
# 最终验收使用 QA 扩展种子 backend/acceptance/browser/seed（不进入生产路径）：
#  - 为 field-bearing 读动作补齐 field whitelist（与 identity.fieldsFor 一致）
#  - 追加真实 M2 CapacityLedger / CapacitySlice / Reservation / MaintenanceWindow 与 M1 产线容量快照（12 条产线，供产能台账真实数据/分页/筛选）
#  - 企业角色合成令牌带 tid=t-gx（企业/租户角色需租户绑定，legacy VerifyTenant 才可通过）
cd backend && go build -o /tmp/tf-v2-navqa-bin-seed ./acceptance/navigation/seed
go build -o /tmp/tf-v2-navqa-bin-server ./cmd/server
rm -rf /tmp/tf-v2-navqa-seed && mkdir -p /tmp/tf-v2-navqa-seed
/tmp/tf-v2-navqa-bin-seed -data /tmp/tf-v2-navqa-seed/state.json
cd ../web && npm run build

# 2) 启动 demo 隔离服务（端口 18082）
DATA_FILE=/tmp/tf-v2-navqa-seed/state.json OBJECT_DIR=/tmp/tf-v2-navqa-seed/objects \
  WEB_DIST_DIR=$PWD/../web/dist PORT=18082 APP_ENV=development ENABLE_DEMO=true \
  /tmp/tf-v2-navqa-bin-server &

# 3) 主验收（截图默认写 docs/v2/acceptance/navigation/screenshots）
TF_BASE=http://localhost:18082 TF_OUT=/tmp/tf-v2-navqa-results.json \
  node web/tests/navigation/run-nav-qa.mjs
TF_BASE=http://localhost:18082 TF_OUT=/tmp/tf-v2-navqa-field-results.json \
  node web/tests/navigation/run-field-boundary.mjs
TF_BASE=http://localhost:18082 TF_OUT=/tmp/tf-v2-navqa-tenant-isolation.json \
  node web/tests/navigation/run-tenant-isolation.mjs
TF_BASE=http://localhost:18082 TF_OUT=/tmp/tf-v2-navqa-ui-results.json \
  node web/tests/navigation/run-final-ui.mjs

# 4) 非演示环境（fresh 目录、生产自检参数）
rm -rf /tmp/tf-v2-navqa-nondemo && mkdir -p /tmp/tf-v2-navqa-nondemo
DATA_FILE=/tmp/tf-v2-navqa-nondemo/state.json OBJECT_DIR=/tmp/tf-v2-navqa-nondemo/objects \
  WEB_DIST_DIR=$PWD/web/dist PORT=18083 \
  JWT_SECRET='navqa-prod-secret-0123456789abcdef0123456789' BOOTSTRAP_ADMIN_PASSWORD='qa-admin-pass-2026' \
  /tmp/tf-v2-navqa-bin-server &
TF_BASE=http://localhost:18083 TF_ADMIN_PASSWORD='qa-admin-pass-2026' \
  node web/tests/navigation/run-non-demo.mjs
```

## 说明

- 所有脚本只读点击与截图；`run-field-boundary.mjs` 仅向隔离临时库写入一个 QA 验证主体/受限 grant（不触碰仓库 `data/`）。
- 旧路由校验以整改前基线 60 个路由 ID（`/ops-overview` … `/m4-ent-bill`，含 `/ops-flow` → `/help/flow`）为全集。
- 既有 `web/tests/browser/run-m5.mjs` 作为 M0–M5 业务回归单独在 fresh 种子上运行；其按旧菜单文案查找的页面步骤与本次菜单合并/改名差异在 QA 报告中逐项说明。