//go:build m5

package m5

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/store"
)

const m5TermKey = "sk-tf-m5-termination-key-000000000000000000"

// seedM3ForContract adds the M3 routing product/binding/account for SKU sku-m3
// owned by tenant t-term-co, so the real commerce contract's service item is
// the admission gate for the gateway chain.
func seedM3ForContract(t *testing.T, st *store.Store) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.Tenants = append(s.Tenants, domain.Tenant{ID: "t-term-co", Name: "联验终止租户", Status: "active", CashAvailable: 100})
		s.APIKeys = append(s.APIKeys, domain.APIKey{
			ID: "k-term", TenantID: "t-term-co", Name: "term", KeyPrefix: "sk-tf",
			MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey(m5TermKey), Project: "proj-term", Status: "on",
		})
		s.M3.RoutingProducts = append(s.M3.RoutingProducts, domain.RoutingProduct{
			Metadata: m5Meta("prod-term"), SKUCode: "sku-m3", Name: "term sku", Kind: "smart", Status: "active",
		})
		s.M3.SupplyBindings = append(s.M3.SupplyBindings, domain.SupplyBinding{
			Metadata: m5Meta("bind-term"), ProductID: "prod-term", LineIDs: []string{"line-a"}, BindingKind: "line", Status: "active",
		})
		s.M3.Accounts = append(s.M3.Accounts, domain.Account{
			Metadata: m5Meta("acct-term"), Channel: "open", TenantID: "t-term-co",
			Balance: "100000", Available: "100000", Currency: "CNY", Status: "active",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func m5ChangeBody(priceID, ws, we string, in, out int64) map[string]any {
	return map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-m3", "guarantee": true,
			"source":    map[string]any{"kind": "independent", "inputTps": in, "outputTps": out},
			"spec":      map[string]any{"sla": "99.9%"},
			"validFrom": ws, "validTo": we,
		}},
		"priceBaseIds": []string{priceID}, "changeReason": "chg",
		"floorGroup": map[string]any{"name": "保底", "period": "m", "floorAmount": "1"},
	}
}

func m5CurrentVersion(st *store.Store, contractID string) string {
	var v string
	st.ReadM2(func(m domain.M2State) {
		for _, c := range m.Contracts {
			if c.ID == contractID {
				v = c.CurrentVersionID
			}
		}
	})
	return v
}

// TestM5TerminationAndConcurrentChangePreserveOldProtection re-verifies on
// the M5 baseline that:
//   - a concurrent/failed contract change leaves the old version, active
//     service item, entitlements and quota intact (old protection retained) and
//     the /v1 chain keeps admitting calls;
//   - real contract termination through the M2 commerce API (Contract →
//     terminated, ServiceItem → superseded, Entitlement/Quota → expired)
//     immediately makes /v1/chat/completions, /v1/embeddings and legacy
//     /v1/batches reject with 403 service_item_unavailable and records no
//     phantom Request/Usage/Charge.
func TestM5TerminationAndConcurrentChangePreserveOldProtection(t *testing.T) {
	e := newM5Env(t)
	seedM5Capacity(t, e.st)
	seedM3ForContract(t, e.st)

	ctID := fillM5Contract(t, e, "term-co")

	// Open a project under the contract → active entitlements + quotas.
	rec := doAPI(t, e, http.MethodPost, "/api/v2/projects", m5CommerceSubj, "proj-term-1", map[string]any{
		"tenantId": "t-term-co", "name": "联验项目", "contractId": ctID, "reason": "open",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", rec.Code, rec.Body.String())
	}
	var prj struct {
		Project domain.Project `json:"project"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &prj); err != nil || prj.Project.ID == "" {
		t.Fatalf("project body: %s", rec.Body.String())
	}
	entRec := doAPI(t, e, http.MethodGet, "/api/v2/projects/"+prj.Project.ID+"/entitlements", m5CommerceSubj, "", nil)
	if entRec.Code != http.StatusOK {
		t.Fatalf("entitlements: %d %s", entRec.Code, entRec.Body.String())
	}
	var ents struct {
		Items  []domain.Entitlement `json:"items"`
		Quotas []domain.Quota       `json:"quotas"`
	}
	if err := json.Unmarshal(entRec.Body.Bytes(), &ents); err != nil || len(ents.Items) == 0 || len(ents.Quotas) == 0 {
		t.Fatalf("expected active entitlement+quota after open: %s", entRec.Body.String())
	}

	// Baseline: real commerce service item admits /v1 chat.
	chat := func(idem string) *httptest.ResponseRecorder {
		return doRaw(t, e.h, http.MethodPost, "/v1/chat/completions", m5TermKey, idem, map[string]any{
			"model": "sku-m3", "messages": []map[string]any{{"role": "user", "content": "protected"}}, "stream": false,
		})
	}
	if r := chat("term-baseline"); r.Code != http.StatusOK {
		t.Fatalf("baseline chat via contract service item: %d %s", r.Code, r.Body.String())
	}

	priceID := ""
	e.st.ReadM2(func(st domain.M2State) {
		for _, p := range st.PriceBases {
			if p.SKUCode == "sku-m3" && p.Status == "active" {
				priceID = p.ID
			}
		}
	})
	if priceID == "" {
		t.Fatalf("price base not created by commerce flow")
	}
	beforeVer := m5CurrentVersion(e.st, ctID)
	rev := contractRev(e, ctID)

	// Concurrent changes exceeding capacity: all fail (capacity/version
	// conflict); the old version, service item, entitlement and quota survive.
	var wg sync.WaitGroup
	results := make([]*httptest.ResponseRecorder, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			body := m5ChangeBody(priceID, "2026-01-01T04:00:00Z", "2026-01-01T05:00:00Z", 150000, 30000)
			b, _ := json.Marshal(body)
			r := httptest.NewRequest(http.MethodPost, "/api/v2/contracts/"+ctID+"/change", bytes.NewReader(b))
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Authorization", "Bearer "+e.token(t, m5CommerceSubj))
			r.Header.Set("Idempotency-Key", []string{"chg-conc-1", "chg-conc-2"}[i])
			r.Header.Set("If-Match", `"`+itoaU64(rev)+`"`)
			rec := httptest.NewRecorder()
			e.h.ServeHTTP(rec, r)
			results[i] = rec
		}(i)
	}
	wg.Wait()
	for i, r := range results {
		if r.Code == http.StatusOK {
			t.Fatalf("concurrent over-capacity change %d succeeded: %s", i, r.Body.String())
		}
	}
	if afterVer := m5CurrentVersion(e.st, ctID); afterVer != beforeVer {
		t.Fatalf("failed concurrent change replaced current version: %q → %q", beforeVer, afterVer)
	}
	// Re-read entitlements/quotas: still active; service item still active.
	entRec = doAPI(t, e, http.MethodGet, "/api/v2/projects/"+prj.Project.ID+"/entitlements", m5CommerceSubj, "", nil)
	var entsAfter struct {
		Items  []domain.Entitlement `json:"items"`
		Quotas []domain.Quota       `json:"quotas"`
	}
	_ = json.Unmarshal(entRec.Body.Bytes(), &entsAfter)
	activeEnt, activeQuota := 0, 0
	for _, x := range entsAfter.Items {
		if x.Status == "active" {
			activeEnt++
		}
	}
	for _, x := range entsAfter.Quotas {
		if x.Status == "active" {
			activeQuota++
		}
	}
	if activeEnt == 0 || activeQuota == 0 {
		t.Fatalf("failed change dropped old protection: activeEnt=%d activeQuota=%d", activeEnt, activeQuota)
	}
	siActive := false
	e.st.ReadM2(func(st domain.M2State) {
		for _, si := range st.ServiceItems {
			if si.ContractID == ctID && si.Status == "active" {
				siActive = true
			}
		}
	})
	if !siActive {
		t.Fatalf("failed change deactivated old service item")
	}
	// Old protection retained: /v1 still admits calls.
	if r := chat("term-after-failed-change"); r.Code != http.StatusOK {
		t.Fatalf("chat after failed concurrent change: %d %s (old protection lost)", r.Code, r.Body.String())
	}

	// Real termination through the commerce API.
	term := postWithIfMatch(t, e, "/api/v2/contracts/"+ctID+"/terminate", m5CommerceSubj, "term-end-1", contractRev(e, ctID), map[string]any{"reason": "合同终止"})
	if term.Code != http.StatusOK {
		t.Fatalf("terminate: %d %s", term.Code, term.Body.String())
	}
	// Assert derived states: contract terminated, service item superseded,
	// entitlements + quotas expired.
	e.st.ReadM2(func(st domain.M2State) {
		for _, c := range st.Contracts {
			if c.ID == ctID && c.Status != "terminated" {
				t.Fatalf("contract status=%q want terminated", c.Status)
			}
		}
		for _, si := range st.ServiceItems {
			if si.ContractID == ctID && si.Status != "superseded" {
				t.Fatalf("service item status=%q want superseded", si.Status)
			}
		}
		for _, x := range st.Entitlements {
			if x.ProjectID == prj.Project.ID && x.Status == "active" {
				t.Fatalf("entitlement still active after termination: %+v", x)
			}
		}
		for _, q := range st.Quotas {
			if q.ProjectID == prj.Project.ID && q.Status == "active" {
				t.Fatalf("quota still active after termination: %+v", q)
			}
		}
	})
	// /v1 endpoints all reject 403 service_item_unavailable with zero new records.
	before := readM3(t, e.st)
	for _, call := range []struct {
		name, path string
		body       map[string]any
	}{
		{"chat", "/v1/chat/completions", map[string]any{"model": "sku-m3", "messages": []map[string]any{{"role": "user", "content": "x"}}, "stream": false}},
		{"embeddings", "/v1/embeddings", map[string]any{"model": "sku-m3", "input": "x"}},
		{"batches", "/v1/batches", map[string]any{"input_file_id": "file-x", "model": "sku-m3"}},
	} {
		r := doRaw(t, e.h, http.MethodPost, call.path, m5TermKey, "term-reject-"+call.name, call.body)
		if r.Code != http.StatusForbidden {
			t.Fatalf("%s after termination: %d %s, want 403", call.name, r.Code, r.Body.String())
		}
		if !hasErrCode(r, "service_item_unavailable") {
			t.Fatalf("%s after termination missing service_item_unavailable: %s", call.name, r.Body.String())
		}
	}
	after := readM3(t, e.st)
	if len(after.Requests) != len(before.Requests) || len(after.Charges) != len(before.Charges) || len(after.Usages) != len(before.Usages) {
		t.Fatalf("terminated calls created phantom consumption: req %d→%d charge %d→%d usage %d→%d",
			len(before.Requests), len(after.Requests), len(before.Charges), len(after.Charges), len(before.Usages), len(after.Usages))
	}
	e.st.Read(func(s *store.State) {
		for _, b := range s.Batches {
			if b.ID == "term-reject-batches" || b.InputFile == "file-x" {
				t.Fatalf("terminated legacy batch request persisted a job: %+v", b)
			}
		}
	})
}

func itoaU64(n uint64) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
