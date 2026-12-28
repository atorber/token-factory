//go:build m5

// Package m5 is the independent black-box M5 (联验批次) acceptance suite.
//
// It is wired the same way cmd/server/main.go assembles the real application
// (identity + m3integ commiter/chain + gateway + billing/costing/analytics +
// commerce/planning) over a real store in t.TempDir(). It never reads or
// writes the repository data/ directory and never ships permanent skips.
//
// Run: cd backend && go test -race -tags=m5 ./acceptance/m5/...
package m5
