//go:build m2

// Package m2 hosts black-box M2 (经营批次) acceptance tests. It is compiled only
// under -tags=m2, never affecting the default `go test ./...` baseline.
//
// Entry points follow docs/v2/contracts/M2-CONTRACTS.md "QA 入口与验收":
//
//	go test -race -tags=m2 ./acceptance/m2/...
//	go test -race -tags=m2 ./acceptance/m2/... -run 'TestT01|TestT06|TestT07|TestT08|TestR2|TestContract|TestCapacity'
//	go test -race -tags=m2 ./acceptance/m2/... -run 'TestM2'   # frozen-surface contract tests
//
// Two delivery stages, asserted for real (never permanent t.Skip):
//
//   - Frozen surface (green on the M2 freeze baseline 9be7cb8): store
//     CommitM2/ReadM2 idempotency + single-writer event/audit/entitlement/lock
//     same-commit, the sensitive-field guard (bare input/output/key/token/...
//     rejected, compound inputTps/outputTps/hitTps/ioRatio/missTps* accepted),
//     M2State [] marshaling, and the capacity rerun.
//   - Business rules (TestT01/T06/T07/T08/TestR2/TestContract + cross-cutting):
//     black-box HTTP tests against /api/v2, wired against the merged M2-B
//     (commerce) + M2-P (planning) tracks on integration checkpoint 0b9cbbf,
//     with real M1 lines/capacity/baselines/offers fixtures.
//
// The capacity baseline (TestM2CapacityBaseline) is compiled only via
// `-tags=m2` WITHOUT `-race` (its file carries `//go:build m2 && !race`): the
// contract fixes its numbers as non-`-race`, and the O(n²) store makes the
// measurement dominate the race gate for no extra signal. Run it with
// `go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v`. The
// authoritative M2-E dual-load numbers (keyed + CommitM1 at 1000/5000) are
// re-measured via internal/store TestM2ECapacityGovernance (TF_M2E_CAP=1).
//
// All tests use t.TempDir()/t.TempDir-derived dirs and synthetic fixtures; the
// repository data/ directory is never read or written.
package m2
