#!/usr/bin/env bash
# V2.1 独立 QA 集成验收套件（真实 server 二进制 + 隔离数据 + 真实 HTTP 写入口）。
# 运行 backend/acceptance/qa/*.go（build tag v21qa）：G-1..G-6 真实写入口、
# R24 6/4 正常/故障迁移、共享瓶颈/绑定供给稳定 supplyId（D-DE-01/02 已修复的
# 翻转断言）、展示兜底、路由共存、V21-01/11/22 等；并打印通过/失败/跳过计数与
# 日志路径。
# 不写仓库 data/、不接触真实机器/SSH/kubeconfig/凭据。
# 用法: bash qa/v2.1/scripts/run-qa-acceptance.sh
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
LOG="${TF_QA_LOG:-/tmp/tf-v21-qa-acceptance.log}"
cd "$ROOT/backend"
mkdir -p /tmp/tf-v21-qa-runs

go test -count=1 -tags=v21qa -v ./acceptance/qa/ 2>&1 | tee "$LOG" >/dev/null
RC=${PIPESTATUS[0]}
PASS=$(grep -c '^--- PASS' "$LOG" || true)
FAIL=$(grep -c '^--- FAIL' "$LOG" || true)
SKIP=$(grep -c '^--- SKIP' "$LOG" || true)
echo "V2.1 QA 集成验收: rc=$RC PASS=$PASS FAIL=$FAIL SKIP=$SKIP (log: $LOG)"
if [[ "$FAIL" != "0" ]]; then
  grep '^--- FAIL' "$LOG" || true
fi
exit "$RC"