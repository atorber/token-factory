#!/usr/bin/env bash
# 冒烟验证：探测 /healthz 与 /v1/models（OPENAI 兼容网关）。
# 用法：bash deploy/scripts/verify.sh [base_url]
set -euo pipefail
BASE="${1:-http://localhost:8080}"

echo "== /healthz =="
curl -fsS "${BASE}/healthz" && echo

echo "== /v1/models =="
# 无鉴权也会返回 OpenAI 兼容模型列表；探测网关是否挂载。
curl -fsS "${BASE}/v1/models" && echo

echo "OK: ${BASE} 可达（healthz + /v1/models）"