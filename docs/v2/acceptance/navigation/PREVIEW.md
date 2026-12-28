# 本地隔离预览启动说明（浅色高效版 / 演示直达；当前基线 main f42c315）

> 当前基线 main `f42c315`（浅色高效版 + D1–D4 修复）。仅供预览 worker 在用户 Mac 本机启动隔离演示服务并用 `open` 打开浅色版产能台账；**不写仓库 `data/`**，使用独立 `/tmp` 数据目录与扩展 QA 种子。请保持服务运行。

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
