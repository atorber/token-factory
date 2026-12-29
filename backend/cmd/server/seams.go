package main

// V21-19/20 C-side cross-module seam adapters (WIRING.md §7.1). The clusters
// service accepts real B/C/D/E adapters via clusters.With* options; where a real
// adapter exists (fleet operations/revoker, inventory leases) we wire it, and
// where the owning module exposes no Go-level seam yet (D routing endpoints, E
// planning locks, B/E billing hook) we keep a clearly-marked stub.

import (
	"token-factory/internal/clusters"
	"token-factory/internal/fleet"
	"token-factory/internal/inventory"
)

// fleetOperationProbe adapts fleet.Service.ActiveOperationsForNodes (fleet's
// OperationSummary) to clusters.OperationRef for the V21-19 impact preview.
type fleetOperationProbe struct{ svc *fleet.Service }

func (a fleetOperationProbe) ActiveOperationsForNodes(nodeIDs []string) []clusters.OperationRef {
	items := a.svc.ActiveOperationsForNodes(nodeIDs)
	out := make([]clusters.OperationRef, 0, len(items))
	for _, it := range items {
		out = append(out, clusters.OperationRef{
			ID:         it.ID,
			Kind:       it.Kind,
			Status:     it.Status,
			Targets:    it.Targets,
			Step:       it.Step,
			NextAction: it.NextAction,
			ErrorCode:  it.ErrorCode,
		})
	}
	return out
}

// inventoryLeaseProbe adapts the B inventory lease ledger to clusters.LeaseProbe
// (V21-20 node leases for handover / return). Only non-returned leases of the
// requested nodes are reported.
type inventoryLeaseProbe struct{ svc *inventory.Service }

func (a inventoryLeaseProbe) NodeLeases(nodeIDs []string) []clusters.LeaseRef {
	set := map[string]bool{}
	for _, id := range nodeIDs {
		set[id] = true
	}
	var out []clusters.LeaseRef
	a.svc.Store().Read(func(st *inventory.State) {
		for _, l := range st.Leases {
			if !set[l.NodeID] || l.Status == inventory.LeaseReturned {
				continue
			}
			out = append(out, clusters.LeaseRef{
				LeaseID:        l.ID,
				NodeID:         l.NodeID,
				DeliveryID:     l.DeliveryID,
				FactoryID:      l.FactoryID,
				Start:          l.Start,
				End:            l.End,
				Status:         l.Status,
				RateRef:        l.RateRef,
				ReleaseReceipt: l.ReleaseReceipt,
			})
		}
	})
	if out == nil {
		out = []clusters.LeaseRef{}
	}
	return out
}

// inventoryLeaseFeeder adapts the B inventory lease ledger to clusters.LeaseFeeder
// (WIRING.md §7a): resolves the effective lease ids occupying the given device
// cards via device -> node -> non-returned lease.
type inventoryLeaseFeeder struct{ svc *inventory.Service }

func (a inventoryLeaseFeeder) NodeLeaseRefs(deviceIDs []string) ([]string, error) {
	devSet := map[string]bool{}
	for _, id := range deviceIDs {
		devSet[id] = true
	}
	nodeOf := map[string]string{}
	var leaseIDs []string
	a.svc.Store().Read(func(st *inventory.State) {
		for _, d := range st.Devices {
			if devSet[d.ID] {
				nodeOf[d.ID] = d.NodeID
			}
		}
		seen := map[string]bool{}
		for _, l := range st.Leases {
			if l.Status == inventory.LeaseReturned {
				continue
			}
			for _, nodeID := range nodeOf {
				if l.NodeID == nodeID && !seen[l.ID] {
					seen[l.ID] = true
					leaseIDs = append(leaseIDs, l.ID)
				}
			}
		}
	})
	return leaseIDs, nil
}

// ---- placeholder seams (no real B/D/E Go-level adapter yet) ----

// endpointProbeStub is the D-track service-binding endpoint seam placeholder. A
// real adapter would resolve clusterID -> published service bindings and call
// routing drain; D exposes no Go-level affected-endpoints/withdraw method yet
// (WIRING.md §7.1 "D routing 未接线").
type endpointProbeStub struct{}

func (endpointProbeStub) AffectedEndpoints(string, []string) []clusters.EndpointImpact { return nil }
func (endpointProbeStub) WithdrawTraffic(string, string, string) error                { return nil }

// lockProbeStub is the E-track active-locks seam placeholder. Planning locks are
// line/window-keyed rather than cluster/node-keyed, so no real adapter exists yet
// (WIRING.md §7.1 "E planning 未接线").
type lockProbeStub struct{}

func (lockProbeStub) ActiveLocks(string, []string, []string) []clusters.LockImpact { return nil }

// billingHookStub is the C->B/E billing/cost handoff placeholder (V21-20 回执只
// 生效一次 -> 账期/费用联动). B/E billing close / costing period linkage is not
// wired yet (WIRING.md §7.1); the handoff is still appended to
// clusters.BillingEvents for later consumers.
type billingHookStub struct{}

func (billingHookStub) OnLeaseReturned(clusters.BillingHandoff) error { return nil }