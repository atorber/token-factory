package commerce_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// collectEvents returns the undelivered outbox events in commit order.
func collectEvents(h *harness) []platform.Event {
	h.t.Helper()
	outbox, err := h.st.Pending(1000)
	if err != nil {
		h.t.Fatalf("Pending: %v", err)
	}
	evts := make([]platform.Event, 0, len(outbox))
	for _, o := range outbox {
		evts = append(evts, o.Event)
	}
	return evts
}

// assertEventStreamContinuity verifies eventId uniqueness and that every
// aggregate's revision forms a contiguous 1..N sequence (no gap, no duplicate),
// which is the M3 联验 invariant for sameStream monotonic +1.
func assertEventStreamContinuity(t *testing.T, evts []platform.Event) {
	t.Helper()
	seenID := map[string]bool{}
	byAgg := map[string][]uint64{}
	for _, e := range evts {
		if seenID[e.EventID] {
			t.Fatalf("duplicate eventId %q", e.EventID)
		}
		seenID[e.EventID] = true
		byAgg[e.AggregateID] = append(byAgg[e.AggregateID], e.Revision)
	}
	for agg, revs := range byAgg {
		for i, rev := range revs {
			if rev != uint64(i+1) {
				t.Fatalf("aggregate %q has non-contiguous revision %d at position %d: %v", agg, rev, i, revs)
			}
		}
	}
}

// activateFlowContract creates a customer-less contract flow target: create
// contract, add version over from/to, sign, activate. Returns the contract id.
func (h *harness) activateRaw(cusID, priceID, from, to string) string {
	h.t.Helper()
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cusID, "reason": "c"})
	var ct contractRes
	decode(h.t, rec, &ct)
	createContractVersion(h, subjectCommerce, ct.ID, priceID, from, to)
	rev, _ := getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	rev, _ = getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"reason": "go"})
	return ct.ID
}

// TestCapacityEventStreamContinuity drives activate → terminate → re-activate
// over the SAME window so the shared capacity ledger is reserved, released and
// reserved again. The ledger's CapacityLocked stream must stay 1..3 contiguous.
func TestCapacityEventStreamContinuity(t *testing.T) {
	h := newHarness(t, 100000)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	cusA := createCustomer(h, subjectCommerce, "甲", subjectSales)
	cusB := createCustomer(h, subjectCommerce, "乙", subjectSales)

	ctA := h.activateRaw(cusA, priceID, winFrom, winTo)
	// terminate A → release bumps the ledger version; must emit CapacityLocked.
	rev, _ := getContractRevision(h, ctA)
	if rec := h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ctA+"/terminate", subjectCommerce, itoa(rev), map[string]any{"reason": "end"}); rec.Code != http.StatusOK {
		t.Fatalf("terminate: %d %s", rec.Code, rec.Body.String())
	}
	// re-activate over the same window (B) → reserve the same ledger again.
	h.activateRaw(cusB, priceID, winFrom, winTo)

	evts := collectEvents(h)
	assertEventStreamContinuity(t, evts)

	// The capacity streams must be present and contiguous (ReservationLocked →
	// ReservationReleased for A, CapacityLocked 1..3 on the shared ledger).
	types := map[string]int{}
	for _, e := range evts {
		types[e.Type]++
	}
	for _, want := range []string{"ContractActivated", "ContractSigned", "ReservationLocked", "ReservationReleased", "CapacityLocked"} {
		if types[want] == 0 {
			t.Fatalf("missing event %q (have %v)", want, types)
		}
	}
	if types["CapacityLocked"] != 3 {
		t.Fatalf("CapacityLocked count = %d, want 3 (reserve/release/reserve)", types["CapacityLocked"])
	}
}

// TestActivateIdempotentReplayNoDuplicateEvents re-issues the same activate
// command under the same Idempotency-Key; the replayed receipt must not emit any
// additional event (no duplicate eventId / no growth of the outbox).
func TestActivateIdempotentReplayNoDuplicateEvents(t *testing.T) {
	h := newHarness(t, 100000)
	cus := createCustomer(h, subjectCommerce, "幂等客户", subjectSales)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
	var ct contractRes
	decode(t, rec, &ct)
	createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
	rev, _ := getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	rev, _ = getContractRevision(h, ct.ID)

	body := map[string]any{"reason": "go"}
	doRaw := func() *httptest.ResponseRecorder {
		req := httptestRequest(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, body, "ik-activate-1", itoa(rev))
		rr := httptestRecorder()
		h.mux.ServeHTTP(rr, req)
		return rr
	}
	first := doRaw()
	if first.Code != http.StatusOK {
		t.Fatalf("first activate: %d %s", first.Code, first.Body.String())
	}
	n1 := len(collectEvents(h))

	second := doRaw()
	if second.Code != http.StatusOK {
		t.Fatalf("replayed activate: %d %s", second.Code, second.Body.String())
	}
	n2 := len(collectEvents(h))
	if n1 != n2 {
		t.Fatalf("idempotent replay emitted new events: before=%d after=%d", n1, n2)
	}
	if first.Body.String() != second.Body.String() {
		t.Fatalf("replayed body differs:\n%s\nvs\n%s", first.Body.String(), second.Body.String())
	}
	// Same-commit audit: exactly one contract.activate audit (replay adds none).
	var audits int
	h.st.ReadIdentity(func(st domain.IdentityState) {
		for _, a := range st.Audits {
			if a.Action == "contract.activate" {
				audits++
			}
		}
	})
	if audits != 1 {
		t.Fatalf("contract.activate audit count = %d, want 1", audits)
	}
}