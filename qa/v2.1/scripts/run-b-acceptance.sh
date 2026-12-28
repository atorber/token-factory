#!/usr/bin/env bash
# V2.1 B-track 集成验收（隔离 server 真实 HTTP）。
# 引导 /tmp 隔离服务器（绝不写仓库 data/、不接真实机器/凭据），以真实 admin 登录 +
# 身份 API 建测试主体，调用 B 路由并产出证据 JSON。
# 用法: bash qa/v2.1/scripts/run-b-acceptance.sh
# 环境: PORT(默认 18080；若被占用可覆盖，如 PORT=18777)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"

# 载入隔离服务器函数库（bash source 使用 BASH_SOURCE）
source "$ROOT/qa/v2.1/scripts/isolated-server.sh"

cleanup() { v21_server_stop || true; }
trap cleanup EXIT

v21_server_start

TF_BASE="$V21_BASE" V21_JWT_SECRET="$V21_JWT_SECRET" V21_ADMIN_PASS="$V21_ADMIN_PASS" \
  V21_EVIDENCE="$ROOT/qa/v2.1/evidence/acceptance/b-http-acceptance.json" \
  node "$ROOT/qa/v2.1/scripts/b-http-acceptance.mjs"