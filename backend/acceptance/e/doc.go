//go:build e

// Package e is the V2.1 phase-E acceptance suite (经营与核算): the frozen capacity
// write-path constraints (A-CONTRACTS §3.3 C1/C2/C3, golden G-1..G-6) re-run on
// the REAL write entrypoints over HTTP — POST /api/v2/reservations (Reserve),
// POST /api/v2/contracts/{id}/activate (contract activation), and
// POST /api/v2/reservations/{id}/move — plus the R24 supply accounting and the
// commerce rules E owns.
//
// Every test boots an isolated store under t.TempDir(), wires the services exactly
// as backend/cmd/server/main.go does, and asserts through HTTP responses and the
// committed state. Nothing touches the repository data/ directory.
//
//	go test -tags=e ./acceptance/e/...
package e
