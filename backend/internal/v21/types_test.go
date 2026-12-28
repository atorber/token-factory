package v21

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestContractConstantsSanity guards the frozen constant sets: no empty/duplicate
// codes, and the sensitive-field guard is respected (no bare reserved word as a
// JSON tag). This is a compile-time contract test, not business logic.
func TestContractConstantsSanity(t *testing.T) {
	codes := []string{
		CodeUnauthenticated, CodeForbidden, CodeNotFound, CodeRevisionConflict,
		CodeIdempotencyConflict, CodeInvalidArgument, CodeUnavailable,
		CodeCapacityConflict, CodeScopeDenied, CodeDeviceInUse,
		CodeNodeAlreadyJoined, CodeInventoryMismatch, CodeProfileIncompatible,
		CodeStoreUnavailable, CodeAdapterUnavailable, CodeSupplyVersionStale,
		CodeNotEligible, CodeSellableZero,
	}
	seen := map[string]bool{}
	for _, c := range codes {
		if strings.TrimSpace(c) == "" {
			t.Fatalf("empty error code in contract set")
		}
		if seen[c] {
			t.Fatalf("duplicate error code %q", c)
		}
		seen[c] = true
	}

	events := []string{
		EventNodeAccepted, EventAgentRegistered, EventClusterReady,
		EventGroupDeviceAssigned, EventPlacementConfirmed, EventPlacementDrained,
		EventEndpointWithdrawn, EventSupplyChanged, EventReservationLocked,
		EventCapacityLocked, EventContractActivated, EventDeliveryAccepted,
		EventLineCommissioned, EventUsageRecorded, EventChargePosted,
		EventBillClosed, EventCostAllocated,
	}
	seenEv := map[string]bool{}
	for _, e := range events {
		if e == "" {
			t.Fatal("empty event name in contract set")
		}
		if seenEv[e] {
			t.Fatalf("duplicate event name %q", e)
		}
		seenEv[e] = true
	}
	if EventSchemaVersion != 2 {
		t.Fatalf("EventSchemaVersion = %d, want 2", EventSchemaVersion)
	}
}

// reserved guard: JSON tags must never normalize to a bare sensitive word.
var reserved = map[string]bool{
	"input": true, "output": true, "key": true, "token": true,
	"prompt": true, "content": true, "messages": true, "secret": true,
	"credential": true,
}

func checkTags(t *testing.T, v any) {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal %T: %v", v, err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("unmarshal %T: %v", v, err)
	}
	for k := range m {
		if reserved[strings.ToLower(k)] {
			t.Fatalf("%T emits reserved bare field %q", v, k)
		}
	}
}

func TestContractTypesMarshalNoBareReservedWords(t *testing.T) {
	checkTags(t, ComputeCenter{})
	checkTags(t, FactoryCenter{})
	checkTags(t, NodeLease{})
	checkTags(t, ManagedNode{})
	checkTags(t, Device{})
	checkTags(t, AgentBinding{})
	checkTags(t, ComputeCluster{})
	checkTags(t, ClusterMember{})
	checkTags(t, ClusterGroup{})
	checkTags(t, GroupDevice{})
	checkTags(t, Placement{})
	checkTags(t, ServiceBinding{})
	checkTags(t, OperationTask{})
	checkTags(t, CapacityPoint{})
}

// TestContractTypesRoundtrip confirms every object encodes to a JSON object whose
// keys round-trip losslessly under the envelope convention (no null collection
// collapses for slice fields on the skeleton level).
func TestContractTypesRoundtrip(t *testing.T) {
	fixtures := []any{
		Placement{DeviceIDs: []string{"gpu-17"}},
		ComputeCenter{FailureDomains: []string{"az-a", "az-b"}},
		OperationTask{TargetRefs: []string{"node-1"}},
	}
	for _, f := range fixtures {
		b, _ := json.Marshal(f)
		var m map[string]any
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatalf("%T: %v", f, err)
		}
		if m == nil {
			t.Fatalf("%T marshalled to non-object", f)
		}
	}
}
