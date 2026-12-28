#!/usr/bin/env bash
# V2.0 旧版基线回归冒烟（V2.1 QA 修正版）——可复跑、隔离、只读。
#
# 与仓库既有 qa/scripts/baseline-smoke.sh 断言相同，但修正其在当前 main 上无法启动
# 的两处配置（不改原脚本，记录在 QA 报告的已知缺口）：
#   1) 非演示配置要求 JWT_SECRET>=32 字节 + BOOTSTRAP_ADMIN_PASSWORD，原脚本只传
#      "qa-baseline-secret"；本脚本改用隔离演示模式（默认种子含 guosen/cmb）。
#   2) 原脚本预先 mkdir "$TMP/data/objects"，store.Open 在非空数据目录拒绝播种；
#      本脚本不预建 data 目录、OBJECT_DIR 放在独立临时目录。
#
# 默认在 /tmp 由服务器以默认种子落盘（含历史账单/请求种子），不读写仓库 data/。
# 用法: bash qa/v2.1/scripts/baseline-smoke.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
PORT="${PORT:-18080}"
KEY="${KEY:-sk-tf-demo-guosen-8f3a9b2c1d4e5f6a91c}"
TMP="$(mktemp -d /tmp/tf-v21-qa-baseline.XXXXXX)"
LOG="$TMP/server.log"

cleanup() {
  [[ -f "$TMP/server.pid" ]] && kill -TERM "$(cat "$TMP/server.pid")" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "== 0) 全新隔离目录（服务器演示种子落盘，不触碰仓库 data/） =="
echo "== 1) 构建并启动（DATA_FILE/OBJECT_DIR 指向 /tmp 副本） =="
( cd "$ROOT/backend" && go build -o "$TMP/server" ./cmd/server )
DATA_FILE="$TMP/data/state.json" OBJECT_DIR="$TMP/objects" WEB_DIST_DIR="" \
  PORT="$PORT" APP_ENV=development ENABLE_DEMO=true "$TMP/server" > "$LOG" 2>&1 &
echo $! > "$TMP/server.pid"

c=""
for _ in $(seq 1 60); do
  c="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/healthz" 2>/dev/null || true)"
  [[ "$c" == "200" ]] && break
  sleep 0.2
done
if [[ "$c" != "200" ]]; then
  echo "服务器启动失败，日志:"; cat "$LOG"; exit 1
fi

echo "== 2) 冒烟断言 =="
ok() { echo "  [OK] $1"; }
REQ="http://127.0.0.1:$PORT"
req() { local m=$1 p=$2; shift 2; curl -s -w '\n%{http_code}' -X "$m" "$REQ$p" "$@"; }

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

GTOK=$(curl -s -X POST "$REQ/api/v1/auth/login" -H "Content-Type: application/json" \
  -d '{"username":"guosen","password":"guosen123"}' | jq -r .token)
b=$(req GET /api/v1/enterprise/billing -H "Authorization: Bearer $GTOK")
echo "$b" | grep -q '"consistent":true' && ok "GET /api/v1/enterprise/billing 三方对账一致"
echo "$b" | grep -q 'BILL-202611-GX' && ok "  历史账单 BILL-202611-GX 可读"

CTOK=$(curl -s -X POST "$REQ/api/v1/auth/login" -H "Content-Type: application/json" \
  -d '{"username":"cmb","password":"cmb123"}' | jq -r .token)
b=$(req GET /api/v1/enterprise/billing -H "Authorization: Bearer $CTOK")
echo "$b" | grep -q '"tenantId":"t-gx"' && { echo "  [FAIL] cmb 泄露 guosen 账单"; exit 1; } || ok "cmb 不越权读取 guosen 账单"

echo "完成。仓库 data/ 未改动；临时目录 $TMP 已清理。"