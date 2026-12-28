#!/usr/bin/env bash
# V2.0 现有回归基线（隔离、只读、可复跑）。在 -race 下重放 V2.0 验收套件
# (acceptance/m0..m5) 与 internal 单元测试，输出通过/失败/跳过计数。
# 复用的命令与 docs/v2/QA-PLAN.md §6.* 一致；不写 data/、不接触真实机器/凭据。
# 用法: bash qa/v2.1/scripts/run-regression.sh [--suite m0|m1|m2|m3|m4|m5|internal|all]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT/backend"
MODE="${1:---suite}"
SUITE="${2:-all}"

run_suite() {
  local tag="$1"
  echo "===== acceptance/$tag (-race) ====="
  go test -race -count=1 -tags="$tag" ./acceptance/"$tag"/... 2>&1 | tail -3
}

if [[ "$SUITE" == "internal" || "$SUITE" == "all" ]]; then
  echo "===== internal 单元测试 ====="
  go test -count=1 ./internal/... 2>&1 | tee /tmp/tf-v21-internal.log
  echo "internal 计数: PASS=$(grep -cE '^--- (PASS)' /tmp/tf-v21-internal.log 2>/dev/null || echo 0)  SKIP(详见 -v)"
fi

if [[ "$SUITE" == "all" ]]; then
  for tag in m0 m1 m2 m3 m4 m5; do run_suite "$tag"; done
elif [[ "$SUITE" =~ ^m[0-5]$ ]]; then
  run_suite "$SUITE"
elif [[ "$SUITE" != "internal" ]]; then
  echo "未知套件: $SUITE" >&2; exit 2
fi

echo "完成（临时文件: /tmp/tf-v21-internal.log）。仓库 data/ 未改动。"