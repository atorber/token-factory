#!/usr/bin/env bash
# V2.1 浏览器页面走查（D4：真实 headless Chrome + 隔离数据）。
# 1) 如有需要重建 web/dist；
# 2) 引导 /tmp 隔离服务器（数据目录 /tmp 副本，预置 QA M1 夹具：两产线/两时窗快照/两端点）；
# 3) 运行 run-v21-pages.mjs（八项导航/61 深链/三档视口/B/D/E 页面/权限过滤/空态），
#    证据与截图写入 qa/v2.1/evidence/browser/。不接真实机器/SSH/kubeconfig/凭据。
# 用法: bash qa/v2.1/scripts/run-browser.sh
# 环境: PORT(默认 18080；被占用可覆盖，如 PORT=18788) / CHROME_BIN
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"

if [[ -d "$ROOT/web/node_modules" ]]; then
  ( cd "$ROOT/web" && npm run build >/dev/null )
elif [[ ! -f "$ROOT/web/dist/index.html" ]]; then
  echo "缺少 web/node_modules 与 web/dist，无法进行浏览器走查" >&2
  exit 2
fi

export V21_WEB_DIST_DIR="$ROOT/web/dist"
export V21_PRESEED=1
source "$ROOT/qa/v2.1/scripts/isolated-server.sh"

cleanup() { v21_server_stop || true; }
trap cleanup EXIT

v21_server_start

TF_BASE="$V21_BASE" V21_JWT_SECRET="$V21_JWT_SECRET" V21_ADMIN_PASS="$V21_ADMIN_PASS" \
  TF_SHOTS="$ROOT/qa/v2.1/evidence/browser/shots" \
  V21_EVIDENCE="$ROOT/qa/v2.1/evidence/browser/browser-pages.json" \
  node "$ROOT/qa/v2.1/browser/run-v21-pages.mjs"