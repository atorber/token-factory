package routing

import (
	"context"
	"path/filepath"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

func seedT16World(t *testing.T, st *store.Store) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		// M2: contract sales owner + customer + active service item for sku-t16.
		s.M2.Contracts = append(s.M2.Contracts, domain.Contract{
			Metadata:   domain.Metadata{ID: "c-1", CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z"},
			CustomerID: "cust-1", TenantID: "t-1", SalesID: "sales-old", Status: "active",
		})
		s.M2.ServiceItems = append(s.M2.ServiceItems, domain.ServiceItem{
			Metadata: domain.Metadata{ID: "si-1"}, ContractID: "c-1", SKUCode: "sku-t16", Status: "active",
		})
		// M3: product + binding + open account.
		s.M3.RoutingProducts = append(s.M3.RoutingProducts, activeP("sku-t16", "designated", "model-t16"))
		s.M3.SupplyBindings = append(s.M3.SupplyBindings, bindingOf("b-1", "p-sku-t16", []string{"line-1"}))
		s.M3.Accounts = append(s.M3.Accounts, domain.Account{
			Metadata: domain.Metadata{ID: "acct-1"}, Channel: "open", TenantID: "t-1", Status: "active",
		})
		// M1: split line with P/D/transport groups, delivery allocation and instance.
		s.M1.Lines = append(s.M1.Lines, domain.Line{
			Metadata: domain.Metadata{ID: "line-1"}, Name: "line-old-name", ModelID: "model-t16",
			RecipeVersionID: "rv-1", Topology: "split", Status: "active",
		})
		s.M1.RecipeVersions = append(s.M1.RecipeVersions, domain.RecipeVersion{
			Metadata: domain.Metadata{ID: "rv-1"}, Topology: "split", Status: "certified",
			GroupSpecs: []domain.GroupSpec{{Role: "p", Machine: "m-p"}, {Role: "d", Machine: "m-d"}},
		})
		s.M1.ResourceGroups = append(s.M1.ResourceGroups,
			domain.ResourceGroup{Metadata: domain.Metadata{ID: "rg-d"}, LineID: "line-1", LineRevisionID: "rev-1", Role: "d", Machine: "m-d"},
			domain.ResourceGroup{Metadata: domain.Metadata{ID: "rg-p"}, LineID: "line-1", LineRevisionID: "rev-1", Role: "p", Machine: "m-p"},
		)
		s.M1.Deliveries = append(s.M1.Deliveries, domain.Delivery{Metadata: domain.Metadata{ID: "DEL-1"}, Machine: "m-p", Status: "active"})
		s.M1.Allocations = append(s.M1.Allocations, domain.Allocation{
			Metadata: domain.Metadata{ID: "al-1"}, DeliveryID: "DEL-1", ResourceGroupID: "rg-p", Machine: "m-p",
		})
		s.M1.Allocations = append(s.M1.Allocations, domain.Allocation{
			Metadata: domain.Metadata{ID: "al-2"}, DeliveryID: "DEL-1", ResourceGroupID: "rg-d", Machine: "m-d",
		})
		s.M1.Instances = append(s.M1.Instances, domain.Instance{
			Metadata: domain.Metadata{ID: "inst-1"}, ResourceGroupID: "rg-p", LineID: "line-1",
			ExternalID: "ext-1", Status: "running", Health: "healthy",
		})
		return nil
	}); err != nil {
		t.Fatalf("seed: %v", err)
	}
}

func findRequestByID(st *store.Store, id string) domain.Request {
	var out domain.Request
	st.ReadM3(func(m domain.M3State) {
		for _, r := range m.Requests {
			if r.RequestID == id {
				out = r
			}
		}
	})
	return out
}

// TestT16AcceptanceSnapshotFrozenAcrossSalesReassignAndLineRename verifies the
// onboarding snapshot is captured at acceptance and does not drift later (D2).
func TestT16AcceptanceSnapshotFrozenAcrossSalesReassignAndLineRename(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	seedT16World(t, st)
	svc := New(st, fakeAuthz{}, NewMockUpstream(nil))

	in := platform.RouterInput{RequestID: "req-old", TenantID: "t-1", ProductOrModel: "sku-t16", ServiceItemID: "si-1"}
	if _, err := svc.Route(context.Background(), in); err != nil {
		t.Fatalf("route: %v", err)
	}
	r1 := findRequestByID(st, "req-old")
	if r1.SalesID != "sales-old" || r1.CustomerID != "cust-1" || r1.ContractID != "c-1" {
		t.Fatalf("acceptance sales snapshot: %+v", r1)
	}
	if r1.Channel != "open" || r1.PolicyVersion == "" {
		t.Fatalf("channel/policy snapshot: %+v", r1)
	}
	if r1.LineID != "line-1" || r1.LineName != "line-old-name" || r1.GroupID != "line-1" {
		t.Fatalf("line snapshot: %+v", r1)
	}
	if r1.ResourceGroupID != "rg-p" || r1.ResourceGroupRole != "p" || r1.MachineModel != "m-p" {
		t.Fatalf("resource group snapshot: %+v", r1)
	}
	if r1.ResourceBatchID != "DEL-1" || r1.Topology != "split" {
		t.Fatalf("batch/topology snapshot: %+v", r1)
	}

	// Sales reassignment + line rename + machine change must not alter historical request.
	if err := st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			if s.M2.Contracts[i].ID == "c-1" {
				s.M2.Contracts[i].SalesID = "sales-new"
			}
		}
		for i := range s.M1.Lines {
			if s.M1.Lines[i].ID == "line-1" {
				s.M1.Lines[i].Name = "line-new-name"
			}
		}
		for i := range s.M1.ResourceGroups {
			if s.M1.ResourceGroups[i].ID == "rg-p" {
				s.M1.ResourceGroups[i].Machine = "m-p-new"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	in2 := in
	in2.RequestID = "req-new"
	if _, err := svc.Route(context.Background(), in2); err != nil {
		t.Fatalf("route2: %v", err)
	}
	// Historical request frozen at old snapshot.
	r1After := findRequestByID(st, "req-old")
	if r1After.SalesID != "sales-old" || r1After.LineName != "line-old-name" || r1After.MachineModel != "m-p" {
		t.Fatalf("historical request drifted: %+v", r1After)
	}
	// New request captures the new values.
	r2 := findRequestByID(st, "req-new")
	if r2.SalesID != "sales-new" || r2.LineName != "line-new-name" || r2.MachineModel != "m-p-new" {
		t.Fatalf("new request snapshot: %+v", r2)
	}

	// Failed/retried attempts record line/group/instance.
	res := platform.UpstreamResult{Failed: true, FailureReason: "boom"}
	att, err := svc.RecordAttempt(context.Background(), AttemptRecord{
		RequestID: "req-old", AttemptNo: 1, LineID: "line-1", GroupID: "line-1", Cost: "0.5", Result: res,
	})
	if err != nil {
		t.Fatalf("record attempt: %v", err)
	}
	if att.LineID != "line-1" || att.GroupID != "line-1" || att.InstanceID != "inst-1" {
		t.Fatalf("attempt attribution: %+v", att)
	}
	if att.Cost != "0.5" {
		t.Fatalf("failed attempt cost must be retained: %+v", att)
	}
}
