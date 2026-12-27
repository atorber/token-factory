package planning

import (
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// D1 follow-up (commerce coordination): multiple service items that shard to the
// same (line, window) must coalesce into ONE CapacityLedger with a single Version
// bump — no duplicate ledger ids, no split occupancy — and release nets them out
// with a single bump so downstream CapacityLocked event revisions align.

const (
	aw0 = "2026-01-01T00:00:00Z"
	aw1 = "2026-01-01T01:00:00Z"
	aw2 = "2026-01-01T02:00:00Z"
)

func amd(id string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z", ActorID: "system"}
}

func aggregateM1() domain.M1State {
	return domain.M1State{
		Lines: []domain.Line{{
			Metadata: amd("ln-1"), Name: "ln-1", ModelID: "m", RecipeVersionID: "rv",
			Topology: "mixed", BaselineID: "bl-1", Status: "serving",
		}},
		CapacitySnapshots: []domain.CapacitySnapshot{{
			Metadata: amd("cs-1"), LineID: "ln-1", Scenario: "t", Start: aw0, End: aw2,
			Topology: "mixed", InputTps: 1000, OutputTps: 200,
			SellableInputTps: 1000, SellableOutputTps: 200, Bottleneck: "mixed",
		}},
	}
}

func TestAggregatedReserveSameWindowSameLine(t *testing.T) {
	m1 := aggregateM1()
	svc := &Service{}
	now := "2026-01-01T00:00:00Z"
	reqs := []platform.CapacityRequest{
		{ContractID: "c-1", ServiceItemID: "s-1", WindowStart: aw0, WindowEnd: aw1, InputTps: 400, OutputTps: 80},
		{ContractID: "c-1", ServiceItemID: "s-2", WindowStart: aw0, WindowEnd: aw1, InputTps: 200, OutputTps: 40},
	}
	var st domain.M2State
	reservations, touched, conflict, err := svc.reserveCore(&st, m1, "usr-p", now, reqs)
	if err != nil || conflict != nil {
		t.Fatalf("reserveCore err=%v conflict=%v", err, conflict)
	}
	if len(reservations) != 2 {
		t.Fatalf("want 2 reservations, got %d", len(reservations))
	}
	if len(st.Reservations) != 2 || len(st.CapacitySlices) != 2 {
		t.Fatalf("want 2 reservations + 2 slices, got %d/%d", len(st.Reservations), len(st.CapacitySlices))
	}

	// Exactly one ledger: unique id, reserved = aggregated 600/120, single bump.
	if len(st.CapacityLedgers) != 1 {
		t.Fatalf("want exactly 1 ledger, got %d (ids): %v", len(st.CapacityLedgers), ledgerIDs(st))
	}
	l := st.CapacityLedgers[0]
	if l.ReservedInputTps != 600 || l.ReservedOutputTps != 120 {
		t.Fatalf("aggregated reserved want 600/120 got %d/%d", l.ReservedInputTps, l.ReservedOutputTps)
	}
	if l.Version != 1 {
		t.Fatalf("single-bump ledger version want 1, got %d", l.Version)
	}
	if len(touched) != 1 {
		t.Fatalf("touched (event-basis) want 1 ledger, got %d", len(touched))
	}
	// Both slices trace to the same ledger id.
	ledgerID := st.CapacityLedgers[0].ID
	for _, sl := range st.CapacitySlices {
		if sl.LedgerID != ledgerID {
			t.Fatalf("slice %s references ledger %q, want %q", sl.ID, sl.LedgerID, ledgerID)
		}
	}

	// Release nets the aggregate out with a single version bump (1 -> 2).
	released, touched2, err := svc.releaseCore(&st, "c-1", "usr-p", now)
	if err != nil || len(released) != 2 {
		t.Fatalf("releaseCore err=%v released=%d", err, len(released))
	}
	if len(st.CapacityLedgers) != 1 {
		t.Fatalf("release must keep exactly 1 ledger, got %d", len(st.CapacityLedgers))
	}
	l2 := st.CapacityLedgers[0]
	if l2.ReservedInputTps != 0 || l2.ReservedOutputTps != 0 {
		t.Fatalf("released reserved want 0/0 got %d/%d", l2.ReservedInputTps, l2.ReservedOutputTps)
	}
	if l2.Version != 2 {
		t.Fatalf("release single-bump version want 2, got %d", l2.Version)
	}
	if len(touched2) != 1 {
		t.Fatalf("release touched want 1 ledger, got %d", len(touched2))
	}
	for _, sl := range st.CapacitySlices {
		if sl.State != sliceIdle {
			t.Fatalf("slice %s want idle after release, got %q", sl.ID, sl.State)
		}
	}
}

func ledgerIDs(st domain.M2State) []string {
	ids := make([]string, 0, len(st.CapacityLedgers))
	for _, l := range st.CapacityLedgers {
		ids = append(ids, l.ID)
	}
	return ids
}
