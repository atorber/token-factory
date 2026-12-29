//go:build v21qa

package qa

import (
	"encoding/json"
	"net/http"
	"testing"
)

// The QA gap tripwires (qa/v2.1/DEFECTS.md D-DE-01 / D-DE-02) observed that the
// real server binary did not wire routing.WithSupplyResolver nor declare a shared
// bottleneck budget. These are the FLIPPED acceptance assertions: with the wiring
// in place, a binding resolves a stable supplyId and two supplies that share a
// declared bottleneck budget are jointly accounted on the real write path.

// TestAcceptance_BindingResolvesStableSupplyID closes D-DE-01: after a line
// placement and a service binding on the real server, the create response and the
// detail view both carry the stable physical-allocation identity
// clusterID:lineRevisionID — and a binding with no placement stays empty.
func TestAcceptance_BindingResolvesStableSupplyID(t *testing.T) {
	e := newEnv(t, seedSharedBottleneck)

	e.must(http.MethodPost, "/api/v2/line-placements", qaOps, http.StatusCreated,
		map[string]any{"lineRevisionId": "rev-1", "clusterId": "cluster-a", "placementVersion": 1, "reason": "acceptance probe"})
	data := e.must(http.MethodPost, "/api/v2/service-bindings", qaOps, http.StatusCreated,
		map[string]any{"serviceId": "svc-accept", "lineRevisionId": "rev-1", "endpointId": "ep-accept",
			"policyVersion": "p1", "weight": 10, "reason": "acceptance probe"})

	var binding struct {
		ID       string `json:"id"`
		SupplyID string `json:"supplyId"`
		Revision uint64 `json:"revision"`
	}
	if err := json.Unmarshal(data, &binding); err != nil {
		t.Fatalf("decode binding: %v (%s)", err, data)
	}
	if binding.SupplyID != "cluster-a:rev-1" {
		t.Fatalf("binding supplyId = %q, want cluster-a:rev-1", binding.SupplyID)
	}

	detail := e.must(http.MethodGet, "/api/v2/service-bindings/"+binding.ID, qaOps, http.StatusOK, nil)
	var got struct {
		SupplyID string `json:"supplyId"`
	}
	if err := json.Unmarshal(detail, &got); err != nil {
		t.Fatalf("decode detail: %v (%s)", err, detail)
	}
	if got.SupplyID != "cluster-a:rev-1" {
		t.Fatalf("binding detail supplyId = %q, want cluster-a:rev-1", got.SupplyID)
	}

	// A binding whose line revision has NO placement keeps an empty supplyId:
	// identity not established, never counted sellable (C3).
	orphan := e.must(http.MethodPost, "/api/v2/service-bindings", qaOps, http.StatusCreated,
		map[string]any{"serviceId": "svc-orphan", "lineRevisionId": "rev-unplaced", "endpointId": "ep-orphan",
			"policyVersion": "p1", "weight": 10, "reason": "acceptance probe"})
	var orphanBinding struct {
		ID       string `json:"id"`
		SupplyID string `json:"supplyId"`
	}
	_ = json.Unmarshal(orphan, &orphanBinding)
	if orphanBinding.SupplyID != "" {
		t.Fatalf("unplaced binding supplyId = %q, want empty", orphanBinding.SupplyID)
	}

	// Two ENDPOINTS on the same line revision resolve to the SAME stable supplyId
	// (same physical allocation) — the C3/DIFF-4 dedup does not double it.
	second := e.must(http.MethodPost, "/api/v2/service-bindings", qaOps, http.StatusCreated,
		map[string]any{"serviceId": "svc-accept-2", "lineRevisionId": "rev-1", "endpointId": "ep-accept-2",
			"policyVersion": "p1", "weight": 10, "reason": "acceptance probe"})
	var secondBinding struct {
		SupplyID string `json:"supplyId"`
	}
	_ = json.Unmarshal(second, &secondBinding)
	if secondBinding.SupplyID != "cluster-a:rev-1" {
		t.Fatalf("second endpoint on same revision supplyId = %q, want cluster-a:rev-1", secondBinding.SupplyID)
	}
}

// TestAcceptance_SharedBottleneckJointlyAccounted closes D-DE-02: with the
// BOTTLENECK_BUDGETS declaration, two supplies (different supplyIds) sharing the
// kv-north bottleneck are deducted against one 10-unit budget — X 7 + Y 4 must
// refuse with CAPACITY_CONFLICT and report a shortfall, leaving exactly one
// reservation; Y then fills the remaining 3 units.
func TestAcceptance_SharedBottleneckJointlyAccounted(t *testing.T) {
	e := newEnv(t, seedSharedBottleneck,
		`BOTTLENECK_BUDGETS={"kv-north":{"inputTps":50000,"outputTps":10000}}`)

	// The supply read surface reports the budget membership per line.
	for _, p := range e.points("/api/v2/capacity/supply?windowStart=" + w0 + "&windowEnd=" + w1) {
		if (p.LineID == "ln-x" || p.LineID == "ln-y") && p.BottleneckID != "kv-north" {
			t.Fatalf("%s bottleneckBudgetId = %q, want kv-north", p.LineID, p.BottleneckID)
		}
	}

	e.mustReserve(t, "ln-x", "si-x1", 7)
	err := e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner,
		http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-y1", "lineId": "ln-y",
			"windowStart": w0, "windowEnd": w1, "inputTps": 4 * unitIn, "outputTps": 4 * unitOut, "reason": "QA 验收锁定"})
	if err.Details["shortfall"] == nil {
		t.Fatalf("budget conflict must report shortfall: %+v", err.Details)
	}

	// The refused lock must not occupy Y: only the X reservation exists.
	if n := e.reservationCount(); n != 1 {
		t.Fatalf("after refused Y lock, reservations = %d, want 1", n)
	}

	// Filling the remaining 3 units lands; the shared budget is now fully locked.
	e.mustReserve(t, "ln-y", "si-y2", 3)
	var in, out int64
	for _, p := range e.points("/api/v2/capacity/ledgers?windowStart=" + w0 + "&windowEnd=" + w1) {
		in += p.LockedIn
		out += p.LockedOut
	}
	if in != 50000 || out != 10000 {
		t.Fatalf("jointly locked = %d/%d, want the full 10-unit budget 50000/10000", in, out)
	}
}

// TestAcceptance_SharedBottleneckReleaseFreesBudget confirms that releasing a
// lock frees its share of the shared bottleneck budget: after X's 7 units are
// released, the previously-refused Y 4-unit lock lands.
func TestAcceptance_SharedBottleneckReleaseFreesBudget(t *testing.T) {
	e := newEnv(t, seedSharedBottleneck,
		`BOTTLENECK_BUDGETS={"kv-north":{"inputTps":50000,"outputTps":10000}}`)

	rX := e.mustReserve(t, "ln-x", "si-x1", 7)
	e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner,
		http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-y1", "lineId": "ln-y",
			"windowStart": w0, "windowEnd": w1, "inputTps": 4 * unitIn, "outputTps": 4 * unitOut, "reason": "QA 验收锁定"})

	if code, data := e.release(qaPlanner, rX); code != http.StatusOK {
		t.Fatalf("release X: %d %s", code, data)
	}
	e.mustReserve(t, "ln-y", "si-y1", 4)
}

// TestAcceptance_SharedBottleneckAbsentDeclarationFailsClosed confirms the
// anti-oversell default: a shared bottleneck (two supplies, same bottleneckId)
// with NO declared BOTTLENECK_BUDGETS ceiling is not sellable — the two supplies
// are reported unsellable and every new lock is refused with CAPACITY_CONFLICT
// (fail-closed, with the missing bottleneckId detail) instead of silently staying
// per-supply independent. A bottleneck with no shared membership stays per-supply
// independent (asserted by the integration suite).
func TestAcceptance_SharedBottleneckAbsentDeclarationFailsClosed(t *testing.T) {
	e := newEnv(t, seedSharedBottleneck)
	// Both supplies sharing kv-north are reported unsellable without a budget.
	for _, p := range e.points("/api/v2/capacity/supply?windowStart=" + w0 + "&windowEnd=" + w1) {
		if p.LineID != "ln-x" && p.LineID != "ln-y" {
			continue
		}
		if p.SellableIn != 0 || p.SellableOut != 0 {
			t.Fatalf("%s must be unsellable without a declared shared budget: %+v", p.LineID, p)
		}
	}
	// A new lock on either supply is refused fail-closed with the missing budget id.
	err := e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner,
		http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-x1", "lineId": "ln-x",
			"windowStart": w0, "windowEnd": w1, "inputTps": 7 * unitIn, "outputTps": 7 * unitOut, "reason": "QA 验收锁定"})
	if err.Details["bottleneckId"] != "kv-north" {
		t.Fatalf("missing-budget detail = %+v, want bottleneckId kv-north", err.Details)
	}
	e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner,
		http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-y1", "lineId": "ln-y",
			"windowStart": w0, "windowEnd": w1, "inputTps": 4 * unitIn, "outputTps": 4 * unitOut, "reason": "QA 验收锁定"})
	if n := e.reservationCount(); n != 0 {
		t.Fatalf("after refused shared-bottleneck locks, reservations = %d, want 0", n)
	}
}

// mustReserve locks n units on lineID and returns the reservation; the reason is
// a shared bottleneck acceptance lock.
func (e *qaEnv) mustReserve(t *testing.T, lineID, serviceItem string, n int64) qaReservation {
	t.Helper()
	code, data := e.reserve(qaPlanner, lineID, serviceItem, w0, w1, n*unitIn, n*unitOut, nil)
	if code != http.StatusCreated {
		t.Fatalf("reserve %s %d units: %d %s", lineID, n, code, data)
	}
	return e.parseReservation(data)
}

func (e *qaEnv) reservationCount() int {
	var page struct {
		Items []struct {
			ID string `json:"id"`
		} `json:"items"`
	}
	data := e.must(http.MethodGet, "/api/v2/reservations?limit=100", qaPlanner, http.StatusOK, nil)
	if err := json.Unmarshal(data, &page); err != nil {
		e.t.Fatalf("decode reservations: %v (%s)", err, data)
	}
	return len(page.Items)
}
