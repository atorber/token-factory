//go:build m4

// Package m4 hosts black-box M4 (核算批次) acceptance tests. It is compiled only
// under -tags=m4, never affecting the default `go test ./...` baseline (M0/M1/M2/
// M3 use the same per-batch tag convention).
//
// Entry points follow docs/v2/contracts/M4-CONTRACTS.md "QA 入口与验收":
//
//	go test -race -tags=m4 ./acceptance/m4/...                                    # M4 全量（冻结面）
//	go test -race -tags=m4 ./acceptance/m4/... -run 'TestT14|TestT15|TestT16|TestT19Full|TestR5Floor|TestR6Cost|TestConservation'
//	go test -race -tags=m4 ./acceptance/m4/... -run 'TestM4'                      # 仅冻结面
//	go test -tags=m4 ./acceptance/m4/... -run TestM4WritePathBaseline -v          # 写路径数值（非 -race）
//
// Two delivery stages, asserted for real (never a permanent t.Skip):
//
//   - Frozen surface (green on the M4 freeze baseline main 123bd60, before any
//     billing/costing/analytics track lands): store CommitM4/ReadM4 idempotency +
//     single-writer event/audit same-commit, the sensitive-field guard (bare
//     input/output/key/token/prompt/... rejected, compound
//     inputTokens/outputTokens/hitTokens/missTokens/businessKey/itemKey/
//     sourceId/... accepted), M4State 24-collection [] marshaling, domain-type
//     schema contracts for T14/T15/T16/T19, and the non-race write-path baseline.
//   - Business rules (TestT14/T15/T16/T19Full/TestR5Floor/TestR6Cost/
//     TestConservation + 横切): black-box HTTP tests against /api/v2, wired
//     against the merged M4-B (billing) + M4-C (costing/analytics) tracks. These
//     live in m4_tracks_test.go gated by the additional `m4tracks` tag until the
//     integration checkpoint lands, then the tag is dropped (matching the M2
//     `m2tracks` / M3 `m3tracks` lifecycle) and all assertions run for real — no
//     permanent skip.
//
// All tests use t.TempDir()/t.TempDir-derived dirs and synthetic/de-identified
// fixtures; the repository data/ directory is never read or written, no external
// database/middleware is introduced, and no production code is modified.
package m4
