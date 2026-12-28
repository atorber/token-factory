#!/usr/bin/env bash
# 单机启动脚本（无密钥；默认把 DATA_FILE 指向 /tmp，不写仓库 data/）。
# 可配合 deploy/ 下 env 示例：`source deploy/env.production.example` 覆盖默认后运行本脚本。
# 等价于在 backend/ 下 `go run ./cmd/server`，亦可 ls bin/token-factory 后直接运行二进制。
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND_DIR="${REPO_ROOT}/backend"

# 生产自检（与 main.go 一致的规则，便于提前给出可读报错；程序自身仍会二次校验/拒启）。
: "${APP_ENV:=development}"
: "${ENABLE_DEMO:=false}"
: "${PORT:=8080}"
: "${DATA_FILE:=/tmp/token-factory/state.json}"
: "${OBJECT_DIR:=/tmp/token-factory/objects}"
: "${WEB_DIST_DIR:=../web/dist}"

if [[ "${APP_ENV}" != "development" || "${ENABLE_DEMO}" != "true" ]]; then
  : "${JWT_SECRET:?生产模式必须设置 JWT_SECRET（32+ 字节，非 dev secret）}"
  : "${BOOTSTRAP_ADMIN_PASSWORD:?生产模式必须设置 BOOTSTRAP_ADMIN_PASSWORD（12+ 字节）}"
  if [[ "${#JWT_SECRET}" -lt 32 || "${JWT_SECRET}" == "token-factory-local-dev-secret-2026" ]]; then
    echo "错误：JWT_SECRET 必须 >= 32 字节且不得为 dev secret" >&2; exit 1
  fi
  if [[ "$(printf '%s' "${BOOTSTRAP_ADMIN_PASSWORD}" | tr -d '[:space:]' | wc -c | tr -d ' ')" -lt 12 ]]; then
    echo "错误：BOOTSTRAP_ADMIN_PASSWORD 必须 >= 12 字节" >&2; exit 1
  fi
fi

echo "启动 Token 工厂（DATA_FILE=${DATA_FILE} OBJECT_DIR=${OBJECT_DIR} PORT=${PORT} demo=${ENABLE_DEMO}）"
cd "${BACKEND_DIR}"
# 构建产物存在则优先运行；否则 go run。
if [[ -f "${REPO_ROOT}/bin/token-factory" ]]; then
  exec "${REPO_ROOT}/bin/token-factory"
else
  exec go run ./cmd/server
fi