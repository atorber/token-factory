//go:build v21qa

// Package qa hosts the independent V2.1 real-server acceptance suite. Unlike the
// per-track acceptance suites (acceptance/b|d|e|integration|c, which assemble
// services in-process), these tests boot the REAL server binary
// (backend/cmd/server) against an isolated temporary DATA_FILE/OBJECT_DIR and
// drive the real HTTP write entrypoints through a real JWT login.
//
// The package contains:
//   - gap_acceptance_test.go — the flipped acceptance assertions closing D-DE-01
//     (binding → stable supplyId closure) and D-DE-02 (shared bottleneck budget).
//   - v21_integrated_test.go — the independent QA real-write-entry tests:
//     G-1..G-6, R24 normal/fault migration, D eligibility/version gates,
//     V21-01/11/22, and display-fallback + DIFF-7 route coexistence + auth.
//   - harness_test.go — the shared real-server harness (TestMain/qaEnv/helpers).
//
// Build tag: v21qa (excluded from the default go test ./...).
//
// Run:
//
//	cd backend && go test -count=1 -tags=v21qa -v ./acceptance/qa/
package qa
