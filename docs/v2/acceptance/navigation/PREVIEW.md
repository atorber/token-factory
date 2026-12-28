# 本地隔离预览启动说明（浅色高效版 / 演示直达；QA 最终分支 `3ac3d20` 已合入 main）

> 基线：QA 最终验收 `atorber/tf-v2-nav-qa @ 3ac3d20` 已无冲突合并入 main `f42c315`（final main HEAD 见 `git log -1`；行文中的 `f42c315` 为 QA 复验基线）。仅供预览 worker 在用户 Mac 本机启动隔离演示服务并用 `open` 打开浅色版产能台账；**不写仓库 `data/`**，使用独立 `/tmp` 数据目录与扩展 QA 种子。请保持服务运行。集成预览实跑记录见 Navigation-Mapping.md §13。

## 启动（复制执行）

```bash
cd /Users/luyuchao/orca/workspaces/token-factory/tf-v2-nav-qa
mkdir -p /tmp/tf-v2-preview-seed && rm -rf /tmp/tf-v2-preview-seed/* 2>/dev/null || true
# 1) 构建扩展 QA 种子与服务（如已构建可跳过）
(cd backend && go build -o /tmp/tf-v2-preview-seed-bin ./acceptance/browser/seed && go build -o /tmp/tf-v2-preview-server ./cmd/server)
(cd web && npm run build)
# 2) 生成隔离种子状态（12 条真实产能台账/产线/机型/时窗/锁定记录；仅写 /tmp）
rm -rf /tmp/tf-v2-preview-data && mkdir -p /tmp/tf-v2-preview-data
/tmp/tf-v2-preview-seed-bin -data /tmp/tf-v2-preview-data/state.json
# 3) 启动服务（演示开发模式；端口 18190；后台运行并保持）
DATA_FILE=/tmp/tf-v2-preview-data/state.json \
OBJECT_DIR=/tmp/tf-v2-preview-data/objects \
WEB_DIST_DIR="$PWD/web/dist" \
PORT=18190 APP_ENV=development ENABLE_DEMO=true \
/tmp/tf-v2-preview-server > /tmp/tf-v2-preview-server.log 2>&1 &
sleep 1
curl -s http://localhost:18190/healthz
# 4) 用默认浏览器一次性打开浅色版产能台账（演示直达：真实登录 + 演示产能授权引导，非登录页/非旧版）
open "http://localhost:18190/?demo=admin&next=/capacity/ledger"
```

企业月结直达预览（可选，同样真实数据、仅本租户）：

```bash
open "http://localhost:18190/?demo=guosen&next=/console/monthly-bills"
```

## 说明

- `/?demo=admin&next=<path>` 仅在 `/healthz` 返回 `demo:true` 时生效，走真实 `POST /api/v1/auth/login`（`admin/admin123`、`guosen/guosen123`、`cmb/cmb123`），随后清理为规范路径；非演示（生产配置）环境完全忽略且不渲染演示入口（已用非 demo 临时服务验证）。
- fresh 演示种子下若管理员缺少产能读取权限，仅对产能直达路由通过真实 `/api/v2/role-grants` 一次性演示引导授权（`capacity.read`/`reservation.read`/`reservation.write`/`line.read`，写审计留痕；生产不执行）。
- 如 18190 被占用可换端口，保持 `/?demo=admin&next=/capacity/ledger` 查询参数不变；所有数据落在 `/tmp/tf-v2-preview-data/`，停止后可直接删除临时目录。

## 集成预览实跑记录（final main，隔离 /tmp）

- 实际使用端口 **18190**（未被占用）；服务以 `nohup env DATA_FILE=/tmp/tf-v2-preview-data/state.json OBJECT_DIR=/tmp/tf-v2-preview-data/objects WEB_DIST_DIR=.../web/dist PORT=18190 APP_ENV=development ENABLE_DEMO=true /tmp/tf-v2-preview-server > /tmp/tf-v2-preview-server.log 2>&1 &` 启动（macOS 无 `setsid`，改用 `nohup` + `disown` 保持后台存活），PID 记录在 `/tmp/tf-v2-preview-server.pid`；种子日志 `/tmp/tf-v2-preview-seed.log`。
- 验证 `/healthz` 200（`demo:true`）、`POST /api/v1/auth/login` admin 200；真实 headless Chrome 验证 `http://localhost:18190/?demo=admin&next=/capacity/ledger` 自动登录（无登录页/0 密码输入）落 `/capacity/ledger`、浅灰侧栏、标题「产能台账」、三组真实指标 496,650/99,330、180,600/36,120、225,750/45,150、12 条产线（默认 10 行/分页）、产线明细/锁定记录/变化趋势可切换、搜索/机型筛选/分页/锁定产能弹窗可用、0 console error / 0 异常 / 0 HTTP 4xx。
- 已按要求执行一次 `open "http://localhost:18190/?demo=admin&next=/capacity/ledger"`（exit 0，stdout/stderr 空）；企业直达 `/?demo=guosen&next=/console/monthly-bills` 亦验证可达无 403（当前预览种子未关账月结，显示真实空态）。服务保持运行，`/tmp/tf-v2-preview-data` 可随时删除。
