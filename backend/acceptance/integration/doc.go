//go:build integration

// Package integration hosts the V2.1 D+E real-write-entry acceptance suite.
//
// It assembles the D-track services (production placements / quality supply
// eligibility / routing service bindings) over a REAL single-writer *store.Store
// (isolated temp DATA_FILE, never the repository data/ directory) exactly the way
// cmd/server/main.go wires them, together with the E-track capacity/planning/
// commerce write path, and drives them over a real HTTP server (httptest.Server).
//
// Coverage (task D Track integration, step 3):
//
//	a) shared bottleneck budget (D routing.EndpointSupply / SharedBottleneckGroups
//	   → planning.WithBottleneckGroups): different supplyIds share one budget,
//	   joint accounting / unified deduction, over-quota refused;
//	b) D fault (eligibility disable / supply-version promote) makes an old
//	   preview fail Reserve / Move / contract activation (SUPPLY_VERSION_STALE /
//	   NOT_ELIGIBLE) while the old lock is kept; an explicit authorised release of
//	   the old lock succeeds with correct event/audit/version;
//	c) display fallbacks (zero sellable / separate dimension maxima / no snapshot)
//	   are never marked authoritative sellable;
//	d) R24 6/4 fixture: same-window parallel A(6)/B(4) lock 5/2 → C=50k/10k,
//	   L=35k/7k, S=15k/3k, gap=0; A·D failure + migrate 2 units → C=20k/4k,
//	   L=35k/7k, S=0/0, gap=15k/3k.
//
// Run:
//
//	go test -tags=integration ./acceptance/integration/...
package integration
