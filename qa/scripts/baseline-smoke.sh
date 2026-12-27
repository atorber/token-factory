#!/usr/bin/env bash
# M0 旧版基线回归冒烟（可复跑、隔离）。
# 默认在 /tmp 由服务器播种全新的隔离数据（含历史账单/请求种子），不读写仓库 data/。
# 可选 --source <旧 state.json>：对一份旧格式样本做冒烟（只读复制到临时目录）。
# 用法: bash qa/scripts/baseline-smoke.sh [--source /path/to/state.json]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --source) SRC="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

TMP="$(mktemp -d /tmp/tf-v2-qa-baseline.XXXXXX)"
PORT="${PORT:-18080}"
KEY="${KEY:-sk-tf-demo-guosen-8f3a9b2c1d4e5f6a91c}"
LOG="$TMP/server.log"

cleanup() {
  [[ -f "$TMP/server.pid" ]] && kill -TERM "$(cat "$TMP/server.pid")" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

mkdir -p "$TMP/data/objects"
if [[ -n "$SRC" ]]; then
  echo "== 0) 复制旧样本到临时目录（只读，不回写源） =="
  cp "$SRC" "$TMP/data/state.json"
  echo "源: $SRC"
  echo "副本 sha256: $(shasum -a 256 "$TMP/data/state.json" | awk '{print $1}')"
else
  echo "== 0) 全新隔离目录（服务器播种，不触碰仓库 data/） =="
fi

echo "== 1) 构建并启动（DATA_FILE 指向 /tmp 副本） =="
( cd "$ROOT/backend" && go build -o "$TMP/server" ./cmd/server )
DATA_FILE="$TMP/data/state.json" OBJECT_DIR="$TMP/data/objects" WEB_DIST_DIR="" \
  PORT="$PORT" JWT_SECRET="qa-baseline-secret" "$TMP/server" > "$LOG" 2>&1 &
echo $! > "$TMP/server.pid"
sleep 1.5

echo "== 2) 冒烟断言 =="
ok() { echo "  [OK] $1"; }
# 返回 body 后跟一行 HTTP 状态码；tail -1 取码，grep 作用于整段（码行不干扰）。
req() { local m=$1 p=$2; shift 2; curl -s -w '\n%{http_code}' -X "$m" "http://localhost:$PORT$p" "$@"; }

c=$(req GET /healthz | tail -1); [[ "$c" == "200" ]] && ok "GET /healthz -> 200" || { echo "healthz=$c"; exit 1; }

b=$(req GET /v1/models -H "Authorization: Bearer $KEY")
echo "$b" | grep -q '"object":"list"' && ok "GET /v1/models 返回模型列表"
echo "$b" | grep -q '"tf-general"' && ok "  /v1/models 含 tf-general"

b=$(req POST /v1/chat/completions -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"tf-general","messages":[{"role":"user","content":"基线回归非流式"}],"stream":false}')
echo "$b" | grep -q '"chat.completion"' && ok "POST /v1/chat/completions 非流式 -> chat.completion"

b=$(req POST /v1/chat/completions -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"tf-general","messages":[{"role":"user","content":"基线回归流式"}],"stream":true}')
echo "$b" | grep -q '\[DONE\]' && ok "POST /v1/chat/completions 流式 -> [DONE]"

GTOK=$(curl -s -X POST "http://localhost:$PORT/api/v1/auth/login" -H "Content-Type: application/json" \
  -d '{"username":"guosen","password":"guosen123"}' | jq -r .token)
b=$(req GET /api/v1/enterprise/billing -H "Authorization: Bearer $GTOK")
echo "$b" | grep -q '"consistent":true' && ok "GET /api/v1/enterprise/billing 三方对账一致"
echo "$b" | grep -q 'BILL-202611-GX' && ok "  历史账单 BILL-202611-GX 可读"

CTOK=$(curl -s -X POST "http://localhost:$PORT/api/v1/auth/login" -H "Content-Type: application/json" \
  -d '{"username":"cmb","password":"cmb123"}' | jq -r .token)
b=$(req GET /api/v1/enterprise/billing -H "Authorization: Bearer $CTOK")
echo "$b" | grep -q '"tenantId":"t-gx"' && { echo "  [FAIL] cmb 泄露 guosen 账单"; exit 1; } || ok "cmb 不越权读取 guosen 账单"

echo "完成。仓库 data/ 未改动；临时目录 $TMP 已清理。"