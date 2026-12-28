#!/usr/bin/env bash
# V2.1 隔离服务器引导（D3 HTTP / 领域事件断言、D4 浏览器测试共用）。
# 在 /tmp 全新隔离目录由服务器播种，自行清理，绝不写仓库 data/、不接触真实
# 机器/SSH/kubeconfig。兼容 bash `source` 与 zsh `source`（BASH_SOURCE → $0 回退）。
#
# 用法:
#   source qa/v2.1/scripts/isolated-server.sh   # 载入函数库（bash 或 zsh 均可）
#   v21_server_start; echo $V21_BASE; v21_server_stop
#
# 环境覆盖: PORT(默认 18080) / JWT_SECRET(默认 qa-baseline-secret)

# —— 自己路径解析（bash: BASH_SOURCE；zsh source: $0）——
if [[ -n "${BASH_SOURCE:-}" ]]; then
  V21_SCRIPT="${BASH_SOURCE[0]}"
else
  V21_SCRIPT="$0"
fi
V21_ROOT="$(cd "$(dirname "$V21_SCRIPT")/../../.." && pwd)"
V21_PORT="${PORT:-18080}"
# 非 demo 隔离启动所需（cmd/server/main.go:62）：JWT_SECRET >=32 字节且非 devSecret、
# BOOTSTRAP_ADMIN_PASSWORD >=12 字节、ENABLE_DEMO != true。默认值仅供隔离 QA。
V21_JWT_SECRET="${JWT_SECRET:-qa-v21-isolated-jwt-secret-0123456789abcdef}"
V21_ADMIN_PASS="${BOOTSTRAP_ADMIN_PASSWORD:-bootstrap-pass-123456}"
V21_TMP=""
V21_LOG=""
V21_PID=""
V21_BASE="http://localhost:$V21_PORT"

# v21_server_start — 构建并后台启动隔离服务器，成功后 $V21_BASE 可用。
v21_server_start() {
  V21_TMP="$(mktemp -d /tmp/tf-v21-isolated.XXXXXX)"
  V21_LOG="$V21_TMP/server.log"
  V21_PID="$V21_TMP/server.pid"
  # 不预建 data/objects：服务器在空目录播种（store 拒绝非空 data 目录，main.go 自建 OBJECT_DIR）。
  ( cd "$V21_ROOT/backend" && go build -o "$V21_TMP/server" ./cmd/server )
  DATA_FILE="$V21_TMP/data/state.json" OBJECT_DIR="$V21_TMP/data/objects" WEB_DIST_DIR="" \
    PORT="$V21_PORT" JWT_SECRET="$V21_JWT_SECRET" BOOTSTRAP_ADMIN_PASSWORD="$V21_ADMIN_PASS" \
    "$V21_TMP/server" > "$V21_LOG" 2>&1 &
  echo $! > "$V21_PID"
  local c=""
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40; do
    c="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$V21_PORT/healthz" 2>/dev/null || true)"
    [[ "$c" == "200" ]] && break
    sleep 0.25
  done
  [[ "$c" == "200" ]] || { echo "隔离服务器启动失败，日志:"; cat "$V21_LOG"; return 1; }
  V21_BASE="http://localhost:$V21_PORT"
  export V21_BASE V21_TMP
  echo "[isolated-server] 已启动 $V21_BASE (DATA_FILE=$V21_TMP/data/state.json)"
}

# v21_server_log — 打印服务器日志（脱敏取证用）。
v21_server_log() { cat "$V21_LOG"; }

# v21_server_stop — 停止并清理临时目录。
v21_server_stop() {
  [[ -f "$V21_PID" ]] && kill -TERM "$(cat "$V21_PID")" 2>/dev/null || true
  [[ -n "$V21_TMP" ]] && rm -rf "$V21_TMP"
  echo "[isolated-server] 已停止并清理 ${V21_TMP:-<none>}"
  V21_TMP=""
}