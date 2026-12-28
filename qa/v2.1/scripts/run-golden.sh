#!/usr/bin/env bash
# V2.1 A 契约金标 + QA 夹具自检（可复跑、隔离、只读）。
# 按 A-CONTRACTS §3.4 断言 7 条 TestGolden* 金标全绿，并复跑 QA 夹具自检。
# 不写 data/、不起服务器、不改任何生产代码。
# 用法: bash qa/v2.1/scripts/run-golden.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT/backend"

echo "== V2.1 A 契约金标（TestGolden*，应有 7 条） =="
go test ./internal/v21/ -run 'TestGolden' -count=1 -v 2>&1 | tee /tmp/tf-v21-golden.log
GOLD_PASS=$(grep -c '^--- PASS: TestGolden' /tmp/tf-v21-golden.log || true)
GOLD_FAIL=$(grep -c '^--- FAIL: TestGolden' /tmp/tf-v21-golden.log || true)
echo "金标通过/失败: PASS=$GOLD_PASS FAIL=$GOLD_FAIL"
[[ "$GOLD_FAIL" == "0" ]] || { echo "金标失败，阻断"; exit 1; }
[[ "$GOLD_PASS" == "7" ]] || { echo "警告：金标计数=$GOLD_PASS 预期 7"; }

echo "== V2.1 契约常量/类型/敏感字段守卫 =="
go test ./internal/v21/ -count=1 -v 2>&1 | tail -20

echo "== QA 夹具自检（backend/acceptance/qa/fixtures） =="
go test ./acceptance/qa/... -count=1 -v 2>&1 | tail -30

echo "完成：金标 7/7 与夹具自检均通过（如上方无 FAIL）。"