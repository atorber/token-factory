#!/usr/bin/env bash
# F 联验综合复核：integration / v21qa / m0..m5 / internal 计数 → f-evidence/acceptance/
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)"
EV="$HERE/qa/v2.1/f-evidence/acceptance"
mkdir -p "$EV"
cd "$HERE/backend" || exit 1
echo "== integration =="
go test -count=1 -tags=integration ./acceptance/integration/... 2>&1 | tee "$EV/integration-suite.txt"
echo "== v21qa =="
go test -count=1 -tags=v21qa ./acceptance/qa/... 2>&1 | tee "$EV/v21qa-suite.txt"
echo "== internal =="
go test -count=1 ./internal/... 2>&1 | tee "$EV/internal-suite.txt"
echo "== m0..m5 =="
for t in m0 m1 m2 m3 m4 m5; do
  go test -count=1 -tags="$t" ./acceptance/"$t"/... 2>&1 | tee "$EV/${t}-suite.txt"
done
echo "== f (new) =="
go test -count=1 -tags=f ./acceptance/f/... 2>&1 | tee "$EV/f-suite.txt"
echo "DONE"
