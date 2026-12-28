package commerce_test

import (
	"net/http"
	"testing"

	"token-factory/internal/commerce"
	"token-factory/internal/domain"
)

func readM2(h *harness) domain.M2State {
	h.t.Helper()
	var st domain.M2State
	h.st.ReadM2(func(s domain.M2State) { st = s })
	return st
}

// TestTerminateExpiresEntitlementsAndQuotas drives activate (with a project so
// entitlements/quota are granted active) then terminate, and asserts every
// derived object flips to its terminal state (D1: 撤销即时生效).
func TestTerminateExpiresEntitlementsAndQuotas(t *testing.T) {
	h := newHarness(t, 100000)
	cus := createCustomer(h, subjectCommerce, "终止客户", subjectSales)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
	var ct contractRes
	decode(t, rec, &ct)
	createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
	rev, _ := getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	rev, _ = getContractRevision(h, ct.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"projectId": "proj-x", "reason": "go"})
	if rec.Code != http.StatusOK {
		t.Fatalf("activate: %d %s", rec.Code, rec.Body.String())
	}

	// After activate: entitlements + quota are active and consumable.
	st := readM2(h)
	var ent domain.Entitlement
	var qta domain.Quota
	for _, e := range st.Entitlements {
		if e.ContractID == ct.ID {
			ent = e
			if !commerce.EntitlementEffective(e) {
				t.Fatalf("post-activate entitlement should be active, got %q", e.Status)
			}
		}
	}
	for _, q := range st.Quotas {
		if q.EntitlementID == ent.ID {
			qta = q
			if !commerce.QuotaEffective(q) {
				t.Fatalf("post-activate quota should be active, got %q", q.Status)
			}
		}
	}
	if ent.ID == "" || qta.ID == "" {
		t.Fatalf("missing entitlement/quota after activate (ent=%q qta=%q)", ent.ID, qta.ID)
	}

	// Terminate.
	rev, _ = getContractRevision(h, ct.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/terminate", subjectCommerce, itoa(rev), map[string]any{"reason": "end"})
	if rec.Code != http.StatusOK {
		t.Fatalf("terminate: %d %s", rec.Code, rec.Body.String())
	}

	// After terminate: contract/version/serviceItems/reservations/entitlements/
	// quotas all reach their terminal state (no lingering consumable rights).
	st = readM2(h)
	for _, c := range st.Contracts {
		if c.ID == ct.ID && c.Status != "terminated" {
			t.Fatalf("contract status = %q, want terminated", c.Status)
		}
	}
	for _, v := range st.ContractVersions {
		if v.ContractID == ct.ID && v.Status != "terminated" {
			t.Fatalf("contractVersion status = %q, want terminated", v.Status)
		}
	}
	for _, si := range st.ServiceItems {
		if si.ContractID == ct.ID && si.Status != "superseded" {
			t.Fatalf("serviceItem status = %q, want superseded", si.Status)
		}
	}
	for _, r := range st.Reservations {
		if r.ContractID == ct.ID && r.Status != "released" {
			t.Fatalf("reservation status = %q, want released", r.Status)
		}
	}
	for _, e := range st.Entitlements {
		if e.ContractID == ct.ID {
			if e.Status != "expired" {
				t.Fatalf("entitlement status = %q, want expired", e.Status)
			}
			if commerce.EntitlementEffective(e) {
				t.Fatalf("terminated entitlement still effective: %+v", e)
			}
		}
	}
	for _, q := range st.Quotas {
		if q.EntitlementID == ent.ID {
			if q.Status != "expired" {
				t.Fatalf("quota status = %q, want expired", q.Status)
			}
			if commerce.QuotaEffective(q) {
				t.Fatalf("terminated quota still effective: %+v", q)
			}
		}
	}
}

// TestChangeConflictPreservesEntitlements: a conflicted change must keep the old
// entitlement/quota (and their active status) untouched — no partial occupation.
func TestChangeConflictPreservesEntitlements(t *testing.T) {
	h := newHarness(t, 60000)
	cus := createCustomer(h, subjectCommerce, "变更客户C", subjectSales)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cus, "reason": "c"})
	var ct contractRes
	decode(t, rec, &ct)
	createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
	rev, _ := getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	rev, _ = getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"projectId": "proj-y", "reason": "go"})

	// conflicted change (70000 > 60000) over a new window → old rights preserved.
	rev, _ = getContractRevision(h, ct.ID)
	rec = h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/change", subjectCommerce, itoa(rev), map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-1", "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": 70000, "outputTps": 14000},
			"spec":   map[string]any{"sla": "99.9%"}, "validFrom": "2026-05-01T00:00:00Z", "validTo": "2026-06-01T00:00:00Z",
		}},
		"priceBaseIds": []string{priceID}, "changeReason": "chg", "floorGroup": map[string]any{"name": "保底", "period": "m", "floorAmount": "1"},
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("change conflict: %d %s", rec.Code, rec.Body.String())
	}
	st := readM2(h)
	activeEnt, activeQuota := 0, 0
	for _, e := range st.Entitlements {
		if e.ContractID == ct.ID && commerce.EntitlementEffective(e) {
			activeEnt++
		}
	}
	for _, q := range st.Quotas {
		if commerce.QuotaEffective(q) {
			activeQuota++
		}
	}
	if activeEnt == 0 || activeQuota == 0 {
		t.Fatalf("conflicted change dropped rights: activeEnt=%d activeQuota=%d", activeEnt, activeQuota)
	}
}