//go:build v21qa

// Package qa hosts the real-server regression tests for the two V2.1 wiring
// defects D-DE-01 (binding → stable supplyId closure) and D-DE-02 (shared
// bottleneck budget). These are the flipped acceptance assertions of the QA gap
// tripwires: unlike the per-track acceptance suites (acceptance/b|d|e|integration,
// which assemble services in-process), these tests boot the REAL server binary
// (backend/cmd/server) against an isolated temporary DATA_FILE/OBJECT_DIR and
// drive the real HTTP write entrypoints through a real JWT login.
//
// Build tag: v21qa (excluded from the default go test ./...).
//
// Run:
//
//	cd backend && go test -count=1 -tags=v21qa -v ./acceptance/qa/
package qa
