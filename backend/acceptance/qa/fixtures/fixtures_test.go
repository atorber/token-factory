package fixtures

import (
	"strings"
	"testing"
)

// These are the machine-checkable self-tests for the fixture library. They do
// NOT touch the store, data/, or any business package — they only verify that
// the contract-shaped fixture data satisfies R21/R24/R26 and the C3 dedup rule.

func TestR24InventorySumMatchesR21(t *testing.T) {
	r := BuildR24()
	inv := r.Inventory()
	if inv.Total() != 48 {
		t.Fatalf("inventory total = %d, want 48", inv.Total())
	}
	if inv != (InventorySummary{Occupied: 24, UnavailableIdle: 0, AvailableUnJoined: 8, JoinedUnassigned: 8, GroupIdle: 8}) {
		t.Fatalf("inventory buckets mismatch: %+v", inv)
	}
}

func TestR24DeviceAndLeaseCounts(t *testing.T) {
	r := BuildR24()
	if len(r.Nodes) != 6 {
		t.Fatalf("nodes = %d, want 6", len(r.Nodes))
	}
	if len(r.Devices) != 48 {
		t.Fatalf("devices = %d, want 48", len(r.Devices))
	}
	if len(r.Leases) != 6 {
		t.Fatalf("leases = %d, want 6", len(r.Leases))
	}
	seenUUID := map[string]bool{}
	seenID := map[string]bool{}
	for _, d := range r.Devices {
		if seenUUID[d.DeviceUUID] {
			t.Fatalf("duplicate device UUID %q", d.DeviceUUID)
		}
		if seenID[d.ID] {
			t.Fatalf("duplicate device ID %q", d.ID)
		}
		seenUUID[d.DeviceUUID] = true
		seenID[d.ID] = true
		if !strings.HasPrefix(d.ID, "gpu-node-") {
			t.Fatalf("unexpected device ID %q", d.ID)
		}
	}
	// Leases: same physical node must not have overlapping effective leases.
	byNode := map[string]int{}
	for _, l := range r.Leases {
		byNode[l.NodeID]++
	}
	for n, c := range byNode {
		if c != 1 {
			t.Fatalf("node %s has %d leases, want 1 (no overlap)", n, c)
		}
	}
}

func TestR24ClusterMembership(t *testing.T) {
	r := BuildR24()
	var a, b int
	for _, m := range r.Members {
		switch m.ClusterID {
		case "cluster-a":
			a++
		case "cluster-b":
			b++
		default:
			t.Fatalf("unexpected cluster %q", m.ClusterID)
		}
	}
	if a != 3 || b != 2 {
		t.Fatalf("members A=%d B=%d, want 3/2", a, b)
	}
}

func TestR24OccupiedCardsMatchPlacements(t *testing.T) {
	r := BuildR24()
	occupied := map[string]bool{}
	for _, p := range r.Placements {
		for _, d := range p.DeviceIDs {
			if occupied[d] {
				t.Fatalf("card %q placed twice", d)
			}
			occupied[d] = true
		}
	}
	if len(occupied) != BucketOccupied {
		t.Fatalf("occupied cards = %d, want %d", len(occupied), BucketOccupied)
	}
}

func TestR24SupplyWindowsMatchLineCertification(t *testing.T) {
	r := BuildR24()
	ws := r.SupplyWindows()
	if len(ws) != 2 {
		t.Fatalf("supply windows = %d, want 2 (A split + B mixed)", len(ws))
	}
	var sumCIn, sumCOut, sumLIn, sumLOut int64
	for _, w := range ws {
		sumCIn += w.CommittedInputTps
		sumCOut += w.CommittedOutputTps
		sumLIn += w.LockedInputTps
		sumLOut += w.LockedOutputTps
		if w.Version != R24SupplyVer || !w.Eligible {
			t.Fatalf("window %q not eligible/v1", w.SupplyID)
		}
	}
	if sumCIn != TotalCommittedInputTps || sumCOut != TotalCommittedOutputTps {
		t.Fatalf("committed = %d/%d, want 50000/10000", sumCIn, sumCOut)
	}
	if sumLIn != TotalLockedInputTps || sumLOut != TotalLockedOutputTps {
		t.Fatalf("locked = %d/%d, want 35000/7000", sumLIn, sumLOut)
	}
	// A is the split line (6 units); B is the mixed line (4 units).
	if ws[0].SupplyID != "supply-A-split" || ws[0].CommittedInputTps != 30000 || ws[0].CommittedOutputTps != 6000 {
		t.Fatalf("A committed = %d/%d, want 30000/6000 (6 units split)", ws[0].CommittedInputTps, ws[0].CommittedOutputTps)
	}
	if ws[1].SupplyID != "supply-B-mixed" || ws[1].CommittedInputTps != 20000 || ws[1].CommittedOutputTps != 4000 {
		t.Fatalf("B committed = %d/%d, want 20000/4000 (4 units mixed)", ws[1].CommittedInputTps, ws[1].CommittedOutputTps)
	}
}

func TestR24CapacityPointNormal(t *testing.T) {
	p := BuildR24().CapacityPointNormal()
	if p.CommittedInputTps != 50000 || p.CommittedOutputTps != 10000 {
		t.Fatalf("C = %d/%d, want 50000/10000", p.CommittedInputTps, p.CommittedOutputTps)
	}
	if p.LockedInputTps != 35000 || p.LockedOutputTps != 7000 {
		t.Fatalf("L = %d/%d, want 35000/7000", p.LockedInputTps, p.LockedOutputTps)
	}
	if p.SellableInputTps != 15000 || p.SellableOutputTps != 3000 {
		t.Fatalf("S = %d/%d, want 15000/3000", p.SellableInputTps, p.SellableOutputTps)
	}
	if p.GapInputTps != 0 || p.GapOutputTps != 0 {
		t.Fatalf("gap = %d/%d, want 0/0", p.GapInputTps, p.GapOutputTps)
	}
}

func TestR24CapacityPointFault(t *testing.T) {
	p := BuildR24().CapacityPointFault()
	if p.CommittedInputTps != 20000 || p.CommittedOutputTps != 4000 {
		t.Fatalf("fault C = %d/%d, want 20000/4000", p.CommittedInputTps, p.CommittedOutputTps)
	}
	if p.LockedInputTps != 35000 || p.LockedOutputTps != 7000 {
		t.Fatalf("fault L = %d/%d, want 35000/7000", p.LockedInputTps, p.LockedOutputTps)
	}
	if p.SellableInputTps != 0 || p.SellableOutputTps != 0 {
		t.Fatalf("fault S = %d/%d, want 0/0", p.SellableInputTps, p.SellableOutputTps)
	}
	if p.GapInputTps != 15000 || p.GapOutputTps != 3000 {
		t.Fatalf("fault gap = %d/%d, want 15000/3000", p.GapInputTps, p.GapOutputTps)
	}
}

// TestR24C3DedupRule asserts the fixture's stable supply identities obey C3:
// independent supplies (A split vs B mixed) may lock in the same window; the
// SAME supplyId over overlapping time is a duplicate sale.
func TestR24C3DedupRule(t *testing.T) {
	ws := BuildR24().SupplyWindows()
	a, b := ws[0], ws[1]
	if a.SamePhysicalAllocation(b) {
		t.Fatalf("A and B must be distinct physical allocations")
	}
	if d := a.ParallelDecision(b); !d.OK {
		t.Fatalf("A/B independent supplies must run parallel, got %s", d.Code)
	}
	// Same supplyId, overlapping sub-window → conflict.
	dup := a
	dup.Start = "2027-01-15T00:00:00Z"
	if d := a.ParallelDecision(dup); d.OK {
		t.Fatalf("same supplyId overlapping window must conflict")
	}
}

func TestRentalCostSharesSumToTotal(t *testing.T) {
	c := BuildRentalCost()
	if c.ProductionCards+c.TrialRentCards+c.IdleCards != c.Cards {
		t.Fatalf("cards %d+%d+%d != %d", c.ProductionCards, c.TrialRentCards, c.IdleCards, c.Cards)
	}
	// 40+20+20=80 via fixed-point decimal arithmetic on strings is the store's
	// concern; here we only guard the fixture carries the expected literals.
	if c.ProductionShare != "40" || c.TrialRentShare != "20" || c.IdleShare != "20" || c.TotalPerHour != "80" {
		t.Fatalf("rental shares = %s/%s/%s total %s, want 40/20/20 of 80", c.ProductionShare, c.TrialRentShare, c.IdleShare, c.TotalPerHour)
	}
}

func TestIdentityFixturesPresent(t *testing.T) {
	noop, dedicated, machine, pool := Identity()
	if noop.SubjectID == "" || len(noop.GuardedActions) == 0 {
		t.Fatal("no-permission factory missing subject/actions")
	}
	if dedicated.TenantID == "" || dedicated.Group.Isolation != "exclusive" {
		t.Fatalf("dedicated tenant not exclusive: %+v", dedicated)
	}
	if machine.Certified || !machine.TrialOnly {
		t.Fatalf("unverified machine must be trial-only and uncertified: %+v", machine)
	}
	if pool.LegacyPoolID == "" || len(pool.Clusters) != 2 {
		t.Fatalf("cross-center pool malformed: %+v", pool)
	}
	var beijingNoProof bool
	for _, c := range pool.Clusters {
		if c.CenterCode == "beijing" && !c.HasDeviceProof {
			beijingNoProof = true
		}
	}
	if !beijingNoProof {
		t.Fatal("cross-center pool must include a no-proof cluster (缺清单)")
	}
}

func TestFaultModesFullyEnumerated(t *testing.T) {
	b, a, c, r := AllFaultModes()
	if !b.HostMismatch || !b.CredentialExpired || !b.InstallInterrupt {
		t.Fatal("bootstrap fault modes incomplete")
	}
	if !a.DuplicateRegister || !a.Disconnect || !a.OutOfOrder || !a.Reconnect || a.StaleGeneration < 1 || !a.CertRotation {
		t.Fatal("agent fault modes incomplete")
	}
	if !c.PartialJoin || !c.NetworkConflict || !c.GPUInvisible || !c.JoinTimeout || !c.ProbeFailure {
		t.Fatal("cluster fault modes incomplete")
	}
	if !r.Timeout || !r.Duplicate || !r.LostResponse {
		t.Fatal("receipt fault modes incomplete")
	}
}