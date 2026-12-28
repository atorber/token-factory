#!/usr/bin/env bash
# V2.1 D4 浏览器验收引导（V21-26）：构建 SPA → 隔离种子 → 隔离演示服务 → 真实 Chrome。
# 全程只用 /tmp 临时目录与主仓软链 node_modules（不安装新依赖、不碰仓库 data/），
# 结束后停止服务并清理临时目录。
#
# 用法: bash qa/v2.1/scripts/run-browser-d4.sh
# 环境: PORT(默认 18081) / TF_SHOTS(截图目录) / TF_OUT(结果 JSON) / TF_REBUILD=1(强制重建 dist)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
PORT="${PORT:-18081}"
SHOTS="${TF_SHOTS:-/tmp/tf-v21-browser-shots}"
OUT="${TF_OUT:-$SHOTS/v21-browser-results.json}"
REBUILD="${TF_REBUILD:-0}"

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

TMP="$(mktemp -d /tmp/tf-v21-browser-d4.XXXXXX)"
SERVER_PID=""
cleanup() {
  if [[ -n "$SERVER_PID" ]]; then
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP"
  if [[ "$CREATED_LINK" == "1" ]]; then
    rm -f "$ROOT/web/node_modules"
  fi
}
trap cleanup EXIT

# 1) 构建 SPA（web/dist 被 .gitignore 忽略；按需构建）
if [[ "$REBUILD" == "1" || ! -f "$ROOT/web/dist/index.html" ]]; then
  echo "[browser-d4] 构建 web/dist"
  ( cd "$ROOT/web" && npm run build >/dev/null )
fi

# 2) 构建种子与服务二进制（隔离临时目录）
( cd "$ROOT/backend" && go build -o "$TMP/seed" ./acceptance/qa/browserseed && go build -o "$TMP/server" ./cmd/server )
mkdir -p "$TMP/data"
"$TMP/seed" -data "$TMP/data/state.json"

# 3) 隔离演示服务（真实登录/演示账号；模拟环境标识由 SPA 展示）
DATA_FILE="$TMP/data/state.json" OBJECT_DIR="$TMP/objects" WEB_DIST_DIR="$ROOT/web/dist" \
  PORT="$PORT" APP_ENV=development ENABLE_DEMO=true \
  "$TMP/server" > "$TMP/server.log" 2>&1 &
SERVER_PID=$!
c=""
for _ in $(seq 1 60); do
  c="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/healthz" 2>/dev/null || true)"
  [[ "$c" == "200" ]] && break
  sleep 0.2
done
if [[ "$c" != "200" ]]; then
  echo "隔离演示服务启动失败，日志:" >&2
  cat "$TMP/server.log" >&2
  exit 1
fi
echo "[browser-d4] 隔离演示服务已启动 http://127.0.0.1:$PORT (DATA_FILE=$TMP/data/state.json)"

# 4) 真实 Chrome 执行 61 旧深链/角色/视口/企业账号/兜底断言
mkdir -p "$SHOTS"
TF_BASE="http://127.0.0.1:$PORT" TF_SHOTS="$SHOTS" TF_OUT="$OUT" \
  node "$ROOT/qa/v2.1/browser/run-v21-browser.mjs"
echo "[browser-d4] 完成；临时目录已清理（结果 JSON: ${OUT}；截图: ${SHOTS}）"
