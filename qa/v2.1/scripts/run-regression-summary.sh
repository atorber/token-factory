#!/usr/bin/env bash
# V2.0 回归证据采集（-race；隔离只读）：internal + acceptance/m0..m5 计数落盘。
# 用法: bash qa/v2.1/scripts/run-regression-summary.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT/backend"
EV="$ROOT/qa/v2.1/evidence/acceptance"
mkdir -p "$EV"
OUT="$EV/regression-summary.txt"
: > "$OUT"

echo "== internal unit tests ==" | tee -a "$OUT"
go test -count=1 -v ./internal/... > /tmp/tf-v21-internal-v.log 2>&1 || true
echo "internal: PASS=$(grep -cE '^--- PASS' /tmp/tf-v21-internal-v.log || true) FAIL=$(grep -cE '^--- FAIL' /tmp/tf-v21-internal-v.log || true) SKIP=$(grep -cE '^--- SKIP' /tmp/tf-v21-internal-v.log || true)" | tee -a "$OUT"
grep -E '^--- SKIP' /tmp/tf-v21-internal-v.log | tee -a "$OUT" || true
echo "" | tee -a "$OUT"

echo "== V2.0 acceptance m0..m5 (-race) ==" | tee -a "$OUT"
total_pass=0; total_fail=0; total_skip=0
for tag in m0 m1 m2 m3 m4 m5; do
  tmp="/tmp/tf-v21-${tag}-v.log"
  go test -race -count=1 -tags="$tag" ./acceptance/"$tag"/... -v > "$tmp" 2>&1 || true
  p=$(grep -cE '^--- PASS' "$tmp" || true)
  f=$(grep -cE '^--- FAIL' "$tmp" || true)
  s=$(grep -cE '^--- SKIP' "$tmp" || true)
  echo "$tag: PASS=$p FAIL=$f SKIP=$s" | tee -a "$OUT"
  total_pass=$((total_pass + p)); total_fail=$((total_fail + f)); total_skip=$((total_skip + s))
done
echo "TOTAL: PASS=$total_pass FAIL=$total_fail SKIP=$total_skip" | tee -a "$OUT"