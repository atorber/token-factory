//go:build m1

// Package m1 hosts black-box M1 (生产批次) acceptance tests. It is compiled only
// under -tags=m1, never affecting the default `go test ./...` baseline.
//
// Entry points follow docs/v2/contracts/M1-CONTRACTS.md "QA 入口与验收":
//
//	go test -race -tags=m1 ./acceptance/m1/...
//	go test -race -tags=m1 ./acceptance/m1/... -run 'TestT02|TestT03|TestT04|TestT05|TestR1|TestRelease'
//	go test -race -tags=m1 ./acceptance/m1/... -run 'TestM1'   # frozen-surface contract tests
//
// Two delivery stages, asserted for real (never permanent t.Skip):
//   - Frozen surface (this round, green on the M1 freeze baseline): store
//     CommitM1/ReadM1 idempotency + single-writer event/audit commit, the
//     sensitive-field guard (bare input/output/key/token/... rejected, compound
//     inputTps/outputTps/hitTps/... accepted), M1State [] marshaling, and the
//     capacity rerun.
//   - Business rules (TestT02/T03/T04/T05/TestR1/TestRelease): black-box HTTP
//     tests against /api/v2 that need the M1-S (supply), M1-Q (quality) and
//     M1-P (production/capacity) tracks to be integrated. Their exact handler
//     signatures and response shapes are not frozen until the integration
//     checkpoint, so they are specified (assertion + fixture level) in
//     docs/v2/acceptance/m1/README.md and landed here as compiling tests when the
//     integration SHA arrives — they are NOT shipped as non-compiling skips.
//
// All tests use t.TempDir()/t.TempDir-derived dirs and synthetic fixtures; the
// repository data/ directory is never read or written.
package m1
