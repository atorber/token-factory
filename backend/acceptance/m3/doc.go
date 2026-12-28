//go:build m3

// Package m3 hosts black-box M3 (交付批次) acceptance tests. It is compiled only
// under -tags=m3, never affecting the default `go test ./...` baseline (M0/M1/M2
// use the same per-batch tag convention).
//
// Entry points follow docs/v2/contracts/M3-CONTRACTS.md "QA 入口与验收":
//
//	go test -race -tags=m3 ./acceptance/m3/...                                   # M3 全量（冻结面 + 写路径）
//	go test -race -tags=m3 ./acceptance/m3/... -run 'TestT09|TestT10|TestT11|TestT12|TestT13|TestT18|TestT19|TestR4|TestR5|TestWritePath'
//	go test -race -tags=m3 ./acceptance/m3/... -run 'TestM3'                     # 仅冻结面（CommitM3/守卫/空集合/事件审计同提交）
//	go test -tags=m3 ./acceptance/m3/... -run TestM3WritePathBaseline -v         # 写路径性能数值（非 -race）
//
// Two delivery stages, asserted for real (never permanent t.Skip):
//
//   - Frozen surface (green on the M3 freeze baseline 2cceaa4, before any
//     routing/batch/pricing/accounts track lands): store CommitM3/ReadM3
//     idempotency + single-writer event/audit same-commit, the sensitive-field
//     guard (bare input/output/key/token/... rejected, compound
//     inputTokens/outputTokens/hitTokens/cachedTokens/missTokens/businessKey/
//     usageKey/idempotencyKey/apiKeyId accepted), M3State 21-collection []
//     marshaling, domain-type schema contracts for T09/T11/T13/T19, and the
//     non-race write-path baseline (TestM3WritePathBaseline).
//   - Business rules (TestT09/T10/T11/T12/T13/T18/T19/TestR4/TestR5 + M2 跨阶段
//     收口 D1/D2): black-box HTTP tests against /api/v2 + /v1, wired against the
//     merged M3-R (routing/batch) + M3-F (pricing/accounts) tracks. These live in
//     m3_tracks_test.go gated by the additional `m3tracks` tag until the
//     integration checkpoint lands, then the tag is dropped (matching the M2
//     `m2tracks` lifecycle) and all assertions run for real — no permanent skip.
//
// All tests use t.TempDir()/t.TempDir-derived dirs and synthetic/de-identified
// fixtures; the repository data/ directory is never read or written, no external
// database/middleware is introduced, and no production code is modified.
package m3
