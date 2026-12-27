package commerce_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"token-factory/internal/domain"
)

// ------ helpers ------

type listResp[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"nextCursor"`
}

func decodeListJSON[T any](t *testing.T, rec *httptest.ResponseRecorder, dst *listResp[T]) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), dst); err != nil {
		t.Fatalf("decode list %q: %v", rec.Body.String(), err)
	}
}

// setupActiveContract drives customer→price→contract→version→sign→activate and
// returns the ids (contract left in "active" state with one reserved window).
func setupActiveContract(h *harness) (cusID, priceID, contractID string) {
	h.t.Helper()
	cusID = createCustomer(h, subjectCommerce, "客户", subjectSales)
	priceID = createPriceBase(h, subjectCommerce, "sku-1", "p1")
	rec := h.do(http.MethodPost, "/api/v2/contracts", subjectCommerce, map[string]any{"customerId": cusID, "reason": "c"})
	var ct contractRes
	decode(h.t, rec, &ct)
	createContractVersion(h, subjectCommerce, ct.ID, priceID, winFrom, winTo)
	rev, _ := getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/sign", subjectCommerce, itoa(rev), map[string]any{"reason": "ok"})
	rev, _ = getContractRevision(h, ct.ID)
	h.doIfMatch(http.MethodPost, "/api/v2/contracts/"+ct.ID+"/activate", subjectCommerce, itoa(rev), map[string]any{"reason": "go"})
	return cusID, priceID, ct.ID
}

// ------ requirements list/get + sales own-customer scoping ------

func TestRequirementsListGetAndScoping(t *testing.T) {
	h := newHarness(t, 100000)
	cusA := createCustomer(h, subjectCommerce, "甲", subjectSales)
	cusB := createCustomer(h, subjectCommerce, "乙", "other-sales")
	reqA, _ := createRequirement(h, subjectCommerce, cusA)
	reqB, _ := createRequirement(h, subjectCommerce, cusB)

	// sales sees only its own customer's requirement.
	rec := h.do(http.MethodGet, "/api/v2/requirements", subjectSales, nil)
	var sales listResp[domain.Requirement]
	decodeListJSON(t, rec, &sales)
	if rec.Code != http.StatusOK || len(sales.Items) != 1 || sales.Items[0].ID != reqA {
		t.Fatalf("sales list: code=%d len=%d, want own-only reqA", rec.Code, len(sales.Items))
	}

	// commerce sees all; filter by customerId.
	rec = h.do(http.MethodGet, "/api/v2/requirements", subjectCommerce, nil)
	var com listResp[domain.Requirement]
	decodeListJSON(t, rec, &com)
	if len(com.Items) != 2 {
		t.Fatalf("commerce list len=%d, want 2", len(com.Items))
	}
	rec = h.do(http.MethodGet, "/api/v2/requirements?customerId="+cusB, subjectCommerce, nil)
	var filtered listResp[domain.Requirement]
	decodeListJSON(t, rec, &filtered)
	if len(filtered.Items) != 1 || filtered.Items[0].ID != reqB {
		t.Fatalf("filtered list len=%d, want 1 (reqB)", len(filtered.Items))
	}

	// detail: sales gets 404 on a non-owned requirement, 200 on owned.
	rec = h.do(http.MethodGet, "/api/v2/requirements/"+reqB, subjectSales, nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("sales get non-owned requirement: %d, want 404", rec.Code)
	}
	rec = h.do(http.MethodGet, "/api/v2/requirements/"+reqA, subjectSales, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("sales get owned requirement: %d, want 200", rec.Code)
	}
	rec = h.do(http.MethodGet, "/api/v2/requirements/"+reqB, subjectCommerce, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("commerce get requirement: %d, want 200", rec.Code)
	}
}

// ------ contracts list/detail/service-items/versions ------

func TestContractsReadEndpoints(t *testing.T) {
	h := newHarness(t, 100000)
	_, _, contractID := setupActiveContract(h)

	rec := h.do(http.MethodGet, "/api/v2/contracts", subjectCommerce, nil)
	var list listResp[domain.Contract]
	decodeListJSON(t, rec, &list)
	if rec.Code != http.StatusOK || len(list.Items) != 1 || list.Items[0].ID != contractID {
		t.Fatalf("contract list: code=%d len=%d", rec.Code, len(list.Items))
	}

	rec = h.do(http.MethodGet, "/api/v2/contracts/"+contractID, subjectCommerce, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("contract detail: %d", rec.Code)
	}
	var c domain.Contract
	if err := json.Unmarshal(rec.Body.Bytes(), &c); err != nil {
		t.Fatalf("decode contract: %v", err)
	}
	if c.ID != contractID || c.Status != "active" {
		t.Fatalf("contract detail mismatch: %+v", c)
	}

	rec = h.do(http.MethodGet, "/api/v2/contracts/"+contractID+"/versions", subjectCommerce, nil)
	var vers listResp[domain.ContractVersion]
	decodeListJSON(t, rec, &vers)
	if rec.Code != http.StatusOK || len(vers.Items) != 1 {
		t.Fatalf("versions: code=%d len=%d, want 1", rec.Code, len(vers.Items))
	}

	rec = h.do(http.MethodGet, "/api/v2/contracts/"+contractID+"/service-items", subjectCommerce, nil)
	var items listResp[domain.ServiceItem]
	decodeListJSON(t, rec, &items)
	if rec.Code != http.StatusOK || len(items.Items) != 1 || items.Items[0].Status != "active" {
		t.Fatalf("service-items: code=%d len=%d", rec.Code, len(items.Items))
	}
}

// ------ projects list/detail/entitlements/quotas ------

func TestProjectsReadEndpoints(t *testing.T) {
	h := newHarness(t, 100000)
	cusID, _, contractID := setupActiveContract(h)

	rec := h.do(http.MethodPost, "/api/v2/projects", subjectCommerce, map[string]any{
		"tenantId": "t-proj", "customerId": cusID, "name": "P1", "contractId": contractID, "reason": "open",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", rec.Code, rec.Body.String())
	}
	var pr struct {
		Project domain.Project `json:"project"`
	}
	decode(t, rec, &pr)

	rec = h.do(http.MethodGet, "/api/v2/projects", subjectCommerce, nil)
	var list listResp[domain.Project]
	decodeListJSON(t, rec, &list)
	if rec.Code != http.StatusOK || len(list.Items) != 1 {
		t.Fatalf("projects list: code=%d len=%d", rec.Code, len(list.Items))
	}

	rec = h.do(http.MethodGet, "/api/v2/projects/"+pr.Project.ID, subjectCommerce, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("project detail: %d", rec.Code)
	}

	rec = h.do(http.MethodGet, "/api/v2/projects/"+pr.Project.ID+"/quotas", subjectCommerce, nil)
	var quotas listResp[domain.Quota]
	decodeListJSON(t, rec, &quotas)
	if rec.Code != http.StatusOK || len(quotas.Items) != 1 {
		t.Fatalf("project quotas: code=%d len=%d, want 1", rec.Code, len(quotas.Items))
	}
}

// ------ quotes list finance-field hiding ------

func TestQuotesListFinanceHidden(t *testing.T) {
	h := newHarness(t, 100000)
	cus := createCustomer(h, subjectCommerce, "报价客户", subjectCommerce)
	priceID := createPriceBase(h, subjectCommerce, "sku-1", "p1")
	reqID, _ := createRequirement(h, subjectCommerce, cus)
	h.do(http.MethodPost, "/api/v2/quotes", subjectCommerce, map[string]any{
		"requirementId": reqID, "priceBaseId": priceID, "version": "q1", "reason": "quote",
	})

	rec := h.do(http.MethodGet, "/api/v2/quotes", subjectCommerce, nil)
	var list listResp[domain.Quote]
	decodeListJSON(t, rec, &list)
	if rec.Code != http.StatusOK || len(list.Items) != 1 {
		t.Fatalf("quotes list: code=%d len=%d", rec.Code, len(list.Items))
	}
	if list.Items[0].Scenarios[0].Cost != "" || list.Items[0].Scenarios[0].Profit != "" {
		t.Fatalf("quotes list must hide finance fields without grant: %+v", list.Items[0].Scenarios[0])
	}
}

// ------ 403 / 404 read-path guards ------

func TestReadEndpointsNotFoundAnd403(t *testing.T) {
	h := newHarness(t, 100000)

	// 404 for missing ids (commerce subject has all read actions).
	for _, p := range []string{
		"/api/v2/requirements/nope",
		"/api/v2/opportunities/nope",
		"/api/v2/contracts/nope",
		"/api/v2/contracts/nope/service-items",
		"/api/v2/contracts/nope/versions",
		"/api/v2/projects/nope",
		"/api/v2/projects/nope/quotas",
		"/api/v2/prices/nope",
		"/api/v2/quotes/nope",
	} {
		rec := h.do(http.MethodGet, p, subjectCommerce, nil)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("GET %s: code=%d, want 404", p, rec.Code)
		}
	}

	// sales lacks price.read → 403 on price detail (require runs before 404).
	rec := h.do(http.MethodGet, "/api/v2/prices/nope", subjectSales, nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("sales price.read: code=%d, want 403", rec.Code)
	}
	// sales lacks entitlement.read → 403 on projects list.
	rec = h.do(http.MethodGet, "/api/v2/projects", subjectSales, nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("sales projects list: code=%d, want 403", rec.Code)
	}
}