#!/usr/bin/env bash
# V2.1 D/E 集成验收（真实写入口复跑 G-1..G-6 + 共享瓶颈/故障旧锁/展示兜底/路由共存）。
# 同时复核 D/E/B 各自验收套件（tags=d/e/b）以确认集成未回归。
# 只读隔离：go test 全部使用 t.TempDir()，不写仓库 data/，不接真实机器/凭据。
# 用法: bash qa/v2.1/scripts/run-integration.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT/backend"
EV="$ROOT/qa/v2.1/evidence/acceptance"
mkdir -p "$EV"

echo "== D/E 集成验收（-tags=integration） =="
go test -v -tags=integration -count=1 ./acceptance/integration/... 2>&1 | tee "$EV/integration-suite.txt"
echo "integration PASS=$(grep -cE '^--- PASS' "$EV/integration-suite.txt" || true) FAIL=$(grep -cE '^--- FAIL' "$EV/integration-suite.txt" || true)"

echo "== E 写路径金标/台账套件（-tags=e，-race） =="
go test -race -v -tags=e -count=1 ./acceptance/e/... 2>&1 | tee "$EV/e-suite.txt"
echo "e PASS=$(grep -cE '^--- PASS' "$EV/e-suite.txt" || true) FAIL=$(grep -cE '^--- FAIL' "$EV/e-suite.txt" || true)"

echo "== D 产线/服务套件（-tags=d，-race） =="
go test -race -v -tags=d -count=1 ./acceptance/d/... 2>&1 | tee "$EV/d-suite.txt"
echo "d PASS=$(grep -cE '^--- PASS' "$EV/d-suite.txt" || true) FAIL=$(grep -cE '^--- FAIL' "$EV/d-suite.txt" || true)"

echo "== B 中心/节点套件（-tags=b，-race） =="
go test -race -v -tags=b -count=1 ./acceptance/b/... 2>&1 | tee "$EV/b-suite.txt"
echo "b PASS=$(grep -cE '^--- PASS' "$EV/b-suite.txt" || true) FAIL=$(grep -cE '^--- FAIL' "$EV/b-suite.txt" || true)"

echo "完成：证据写入 $EV/{integration,e,d,b}-suite.txt"