# deploy/ — M5-D 部署配置模板与运行脚本

本目录为 M5-D 交付物：无密钥的配置模板（占位符）、开发/生产/测试示例配置、单机启动与验证脚本说明。所有模板只含占位符，**不含真实密钥/数据**；脚本一律把 `DATA_FILE` 指向 `/tmp` 或独立目录，**不写仓库 `data/`**。

详细契约与缺口清单见 [`docs/v2/DEPLOYMENT-CONTRACT.md`](../docs/v2/DEPLOYMENT-CONTRACT.md)；单机首期边界的逐项裁定（首期外/已覆盖/阻塞）与 legacy `/v1/batches`、`/v1/embeddings` 边界收口见 [`docs/v2/evidence/M5-deploy-gap-closure.md`](../docs/v2/evidence/M5-deploy-gap-closure.md)。

> M5-A 边界（不新增重复实现）：legacy `POST/GET /v1/batches` 仅受理侧（Key 鉴权/有效 ServiceItem/账户准入/幂等/同租户隔离/敏感守卫/终止 403），**不落行级 Usage/Charge/Ledger**；行级计量/取消/重试/权限化下载由 `/api/v2/batches`（M3 批量任务检查点/权限）覆盖。`/v1/embeddings` 走 M3 统一链路（准入→Hold→限流→Route→Mock 上游→Usage→Price→Charge→Debit/Release + 幂等）。

## 文件

- `.env.example` — 全量环境变量占位符（含每个变量用途/约束注释）。
- `env.development.example` — demo/开发模式示例（允许默认 JWT secret、演示账号）。
- `env.production.example` — 生产模式示例（强制强 JWT secret、强密码、关闭 demo）。
- `env.test.example` — 测试环境示例；**注意**：Mock 市场目录 / 运行时故障 / 上游故障注入等 knobs 当前仅代码层可注入，环境变量写在这里也不生效（已逐项标注「不生效/缺口」）。
- `scripts/run-single.sh` — 单机启动脚本（校验生产 env 后从 `backend/` `go run ./cmd/server` 启动）。
- `scripts/verify.sh` — 启动后冒烟验证（`/healthz` 与 `/v1/models` 探测）。

## 单机启动（推荐复用 Makefile / 构建产物）

```bash
# 方式一：Makefile 一键构建并运行（体验/开发）
make run                       # 等价 backend + web 构建后运行 bin/token-factory

# 方式二：前后端开发热更新
make dev-api & make dev-web    # 后端 :8080，前端 :5173 代理 /api /v1 /healthz

# 方式三：仅后端（生产/纯 API），显式指向 /tmp 数据目录
DATA_FILE=/tmp/tf-v2/state.json OBJECT_DIR=/tmp/tf-v2/objects \
APP_ENV=production ENABLE_DEMO=false JWT_SECRET=<32+字节> BOOTSTRAP_ADMIN_PASSWORD=<12+字节> \
bash deploy/scripts/run-single.sh
```

> 说明：`backend/cmd/server` 的默认 `DATA_FILE` 是 `../data/state.json`（相对 `backend/`）。开发/冒烟请显式指到 `/tmp` 或独立目录，避免污染仓库 `data/`（`.gitignore` 已忽略 `data/`，但脚本仍以 /tmp 为缺省）。

## 验证 / 冒烟

```bash
bash deploy/scripts/verify.sh http://localhost:8080
```

## 迁移预检 / 备份 / 恢复（只读，M0 禁 apply）

```bash
cd backend
go run ./cmd/migrate --mode check   --source <旧快照目录> --out /tmp/tf-mig-check
go run ./cmd/migrate backup         --source <源目录>     --out /tmp/tf-backup
go run ./cmd/migrate rollback       --backup /tmp/tf-backup --target /tmp/tf-restored
# --mode apply 被 M0 严格拒绝，会直接报错退出。
```