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
//   - Business rules (TestT01/T06/T07/T08/TestR2/TestContract/TestCapacity*,
//     cross-cutting): black-box HTTP tests against /api/v2 that need the M2-B
//     (commerce), M2-P (planning) and M2-E (store compaction) tracks to be
//     integrated. Their exact handler wiring is not frozen until the integration
//     checkpoint, so they are specified (assertion + fixture level) in
//     docs/v2/acceptance/m2/README.md and landed here behind the additional
//     `m2tracks` build tag as compiling, real tests — NOT as non-compiling skips.
//     When the integration SHA arrives, the `m2tracks` constraint is dropped and
//     they run for real under plain -tags=m2.
//
// The capacity baseline (TestM2CapacityBaseline) is compiled only via
// `-tags=m2` WITHOUT `-race` (its file carries `//go:build m2 && !race`): the
// contract fixes its numbers as non-`-race`, and the pre-M2-E O(n²) store makes
// the 100/1000 measurement dominate the race gate for no extra signal. Run it
// with `go test -tags=m2 ./acceptance/m2/... -run TestM2CapacityBaseline -v`.
//
// All tests use t.TempDir()/t.TempDir-derived dirs and synthetic fixtures; the
// repository data/ directory is never read or written.
package m2
