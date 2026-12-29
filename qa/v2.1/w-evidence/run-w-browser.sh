#!/usr/bin/env bash
# V21-25 / V21-26 W-track 真实浏览器逐步验收：
#   1) 空库隔离 server（临时 DATA_FILE/OBJECT_DIR，无业务预置；仅通过真实授权 API
#      创建角色成员与授权作为访问配置）；
#   2) 真实 headless Chrome 从 /compute/build 逐步点击/填写/提交走完 6 步到首笔调用，
#      跨角色待办链接移交、刷新恢复、撤权阻断，并保存截图/结果 JSON/traceId；
#   3) 复测 768 / 360 视口、360 抽屉导航、侧栏键盘/滚轮/焦点滚动边界。
# 用法: bash qa/v2.1/w-evidence/run-w-browser.sh
# 环境: PORT(默认 18320) / W_REBUILD=1(强制重建 web/dist)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"
PORT="${PORT:-18320}"
EV_DIR="$ROOT/qa/v2.1/w-evidence"
SHOTS="$EV_DIR/shots"
OUT="$EV_DIR/w-e2e-results.json"
REBUILD="${W_REBUILD:-0}"

# —— node_modules：复用主仓（不安装依赖），本 worktree 缺失时临时软链 ——
MAIN_WT="$(git -C "$ROOT" worktree list --porcelain | awk '/^worktree /{print $2; exit}')"
CREATED_LINK=0
if [[ ! -e "$ROOT/web/node_modules" ]]; then
  if [[ -d "$MAIN_WT/web/node_modules" ]]; then
    ln -s "$MAIN_WT/web/node_modules" "$ROOT/web/node_modules"
    CREATED_LINK=1
  else
    echo "缺少 web/node_modules（主仓 $MAIN_WT/web/node_modules 不存在）" >&2
    exit 2
  fi
fi

if [[ "$REBUILD" == "1" || ! -f "$ROOT/web/dist/index.html" ]]; then
  ( cd "$ROOT/web" && npm run build >/dev/null )
fi

TMP="$(mktemp -d /tmp/tf-w-browser.XXXXXX)"
SERVER_PID=""
cleanup() {
  if [[ -n "$SERVER_PID" ]]; then
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP" 2>/dev/null || true
  if [[ "$CREATED_LINK" == "1" ]]; then rm -f "$ROOT/web/node_modules"; fi
}
trap cleanup EXIT

(cd "$ROOT/backend" && go build -o "$TMP/server" ./cmd/server)
mkdir -p "$TMP/data" "$TMP/objects" "$SHOTS"
JWT_SECRET="qa-w-isolated-jwt-secret-0123456789abcdef"
ADMIN_PASS="bootstrap-pass-wizard-123456"
DATA_FILE="$TMP/data/state.json" OBJECT_DIR="$TMP/objects" WEB_DIST_DIR="$ROOT/web/dist" \
  PORT="$PORT" JWT_SECRET="$JWT_SECRET" BOOTSTRAP_ADMIN_PASSWORD="$ADMIN_PASS" \
  "$TMP/server" > "$TMP/server.log" 2>&1 &
SERVER_PID=$!
c=""
for _ in $(seq 1 80); do
  c="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/healthz" 2>/dev/null || true)"
  [[ "$c" == "200" ]] && break
  sleep 0.2
done
if [[ "$c" != "200" ]]; then echo "隔离服务器启动失败:" >&2; cat "$TMP/server.log" >&2; exit 1; fi
echo "[w-browser] 空库隔离服务已启动 http://127.0.0.1:$PORT (DATA_FILE=$TMP/data/state.json)"

TF_BASE="http://127.0.0.1:$PORT" W_JWT_SECRET="$JWT_SECRET" W_ADMIN_PASS="$ADMIN_PASS" \
  W_SHOTS="$SHOTS" W_EVIDENCE="$OUT" W_DATA_DIR="$TMP/data/state.json" \
  W_SERVER_LOG="$TMP/server.log" \
  node "$ROOT/qa/v2.1/w-evidence/run-w-browser.mjs"
