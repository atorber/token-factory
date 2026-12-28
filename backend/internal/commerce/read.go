package commerce

import (
	"net/http"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
)

// Read endpoints for the M2-B commerce surface. These are read-only: no audit,
// no events, no business-state mutation. They reuse the frozen authorization,
// data-scoping, field-whitelist, error-body, pagination and empty-array `[]`
// conventions (docs/v2/contracts/M2-CONTRACTS.md §4; M2 browser defect D2).

// customerSalesMap maps customerID → owning sales subject for own-customer
// scoping (sales sees only its own customers' aggregates).
func customerSalesMap(st domain.M2State) map[string]string {
	m := make(map[string]string, len(st.Customers))
	for _, c := range st.Customers {
		m[c.ID] = c.SalesID
	}
	return m
}

// ownedBy reports whether a subject owns a row through either the row's own
// salesId or the linked customer's salesId (empty rowSalesID falls back to the
// customer map). Used to scope sales-grade rows to their own customers.
func ownedBy(subject, rowSalesID, customerID string, owner map[string]string) bool {
	if rowSalesID != "" {
		return rowSalesID == subject
	}
	return owner[customerID] == subject
}

// ---- GET /api/v2/requirements ----

func (s *Service) handleListRequirements(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "requirement.read", factoryScope())
	if !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	ownOnly := s.ownCustomersOnly(subject)
	customerID := r.URL.Query().Get("customerId")
	status := r.URL.Query().Get("status")
	var all []domain.Requirement
	s.db.ReadM2(func(st domain.M2State) {
		owner := customerSalesMap(st)
		all = make([]domain.Requirement, 0, len(st.Requirements))
		for _, req := range st.Requirements {
			if ownOnly && !ownedBy(subject, "", req.CustomerID, owner) {
				continue
			}
			if customerID != "" && req.CustomerID != customerID {
				continue
			}
			if status != "" && req.Status != status {
				continue
			}
			all = append(all, req)
		}
	})
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(x domain.Requirement) string { return x.CreatedAt },
		func(x domain.Requirement) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/requirements/{id} ----

func (s *Service) handleGetRequirement(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "requirement.read", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req domain.Requirement
	var found bool
	s.db.ReadM2(func(st domain.M2State) {
		req, found = findRequirement(st, id)
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "需求不存在", newTrace(), false, nil)
		return
	}
	if s.ownCustomersOnly(subject) {
		owner := customerSalesMap(s.readM2())
		if !ownedBy(subject, "", req.CustomerID, owner) {
			writeAPIError(w, http.StatusNotFound, CodeNotFound, "需求不存在", newTrace(), false, nil)
			return
		}
	}
	writeJSON(w, http.StatusOK, req)
}

// ---- GET /api/v2/opportunities/{id} ----

func (s *Service) handleGetOpportunity(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "opportunity.read", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var opp domain.Opportunity
	var found bool
	var cusID string
	s.db.ReadM2(func(st domain.M2State) {
		for _, o := range st.Opportunities {
			if o.ID == id {
				opp = o
				cusID = o.CustomerID
				found = true
				break
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "商机不存在", newTrace(), false, nil)
		return
	}
	if s.ownCustomersOnly(subject) {
		owner := customerSalesMap(s.readM2())
		if !ownedBy(subject, opp.SalesID, cusID, owner) {
			writeAPIError(w, http.StatusNotFound, CodeNotFound, "商机不存在", newTrace(), false, nil)
			return
		}
	}
	writeJSON(w, http.StatusOK, opp)
}

// ---- GET /api/v2/quotes ----

func (s *Service) handleListQuotes(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "quote.read", factoryScope())
	if !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	requirementID := r.URL.Query().Get("requirementId")
	var all []domain.Quote
	s.db.ReadM2(func(st domain.M2State) {
		all = make([]domain.Quote, 0, len(st.Quotes))
		for _, q := range st.Quotes {
			if requirementID != "" && q.RequirementID != requirementID {
				continue
			}
			all = append(all, q)
		}
	})
	// Finance fields are hidden unless the subject holds the field grant.
	hideCost := !s.financeVisible(subject, "cost")
	hideProfit := !s.financeVisible(subject, "profit")
	if hideCost || hideProfit {
		for i := range all {
			for j := range all[i].Scenarios {
				if hideCost {
					all[i].Scenarios[j].Cost = ""
				}
				if hideProfit {
					all[i].Scenarios[j].Profit = ""
				}
			}
		}
	}
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(x domain.Quote) string { return x.CreatedAt },
		func(x domain.Quote) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/prices/{id} ----

func (s *Service) handleGetPriceBase(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "price.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	var pb domain.PriceBase
	var found bool
	s.db.ReadM2(func(st domain.M2State) { pb, found = findPriceBase(st, id) })
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "价格基础不存在", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, pb)
}

// ---- GET /api/v2/contracts ----

func (s *Service) handleListContracts(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "contract.read", factoryScope())
	if !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	ownOnly := s.ownCustomersOnly(subject)
	customerID := r.URL.Query().Get("customerId")
	status := r.URL.Query().Get("status")
	var all []domain.Contract
	s.db.ReadM2(func(st domain.M2State) {
		owner := customerSalesMap(st)
		all = make([]domain.Contract, 0, len(st.Contracts))
		for _, c := range st.Contracts {
			if ownOnly && !ownedBy(subject, c.SalesID, c.CustomerID, owner) {
				continue
			}
			if customerID != "" && c.CustomerID != customerID {
				continue
			}
			if status != "" && c.Status != status {
				continue
			}
			all = append(all, c)
		}
	})
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(x domain.Contract) string { return x.CreatedAt },
		func(x domain.Contract) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/contracts/{id} ----

func (s *Service) handleGetContract(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "contract.read", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var c domain.Contract
	var found bool
	s.db.ReadM2(func(st domain.M2State) {
		if i, ok := findContract(st, id); ok {
			c = st.Contracts[i]
			found = true
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "合同不存在", newTrace(), false, nil)
		return
	}
	if s.ownCustomersOnly(subject) {
		owner := customerSalesMap(s.readM2())
		if !ownedBy(subject, c.SalesID, c.CustomerID, owner) {
			writeAPIError(w, http.StatusNotFound, CodeNotFound, "合同不存在", newTrace(), false, nil)
			return
		}
	}
	writeJSON(w, http.StatusOK, c)
}

// ---- GET /api/v2/contracts/{id}/service-items ----

func (s *Service) handleListContractServiceItems(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "contract.read", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var (
		c     domain.Contract
		found bool
		items []domain.ServiceItem
	)
	s.db.ReadM2(func(st domain.M2State) {
		if i, ok := findContract(st, id); ok {
			c = st.Contracts[i]
			found = true
		}
		if !found {
			return
		}
		items = make([]domain.ServiceItem, 0)
		for _, it := range st.ServiceItems {
			if it.ContractID == id {
				items = append(items, it)
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "合同不存在", newTrace(), false, nil)
		return
	}
	if s.ownCustomersOnly(subject) {
		owner := customerSalesMap(s.readM2())
		if !ownedBy(subject, c.SalesID, c.CustomerID, owner) {
			writeAPIError(w, http.StatusNotFound, CodeNotFound, "合同不存在", newTrace(), false, nil)
			return
		}
	}
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(x domain.ServiceItem) string { return x.CreatedAt },
		func(x domain.ServiceItem) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/contracts/{id}/versions ----

func (s *Service) handleListContractVersions(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "contract.read", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var (
		c     domain.Contract
		found bool
		vers  []domain.ContractVersion
	)
	s.db.ReadM2(func(st domain.M2State) {
		if i, ok := findContract(st, id); ok {
			c = st.Contracts[i]
			found = true
		}
		if !found {
			return
		}
		vers = make([]domain.ContractVersion, 0)
		for _, v := range st.ContractVersions {
			if v.ContractID == id {
				vers = append(vers, v)
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "合同不存在", newTrace(), false, nil)
		return
	}
	if s.ownCustomersOnly(subject) {
		owner := customerSalesMap(s.readM2())
		if !ownedBy(subject, c.SalesID, c.CustomerID, owner) {
			writeAPIError(w, http.StatusNotFound, CodeNotFound, "合同不存在", newTrace(), false, nil)
			return
		}
	}
	page, next := paginate(vers, r.URL.Query().Get("cursor"), limit,
		func(x domain.ContractVersion) string { return x.CreatedAt },
		func(x domain.ContractVersion) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/projects ----

func (s *Service) handleListProjects(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "entitlement.read", factoryScope()); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	tenant := auth.TenantScope(r.Context())
	queryTenantID := r.URL.Query().Get("tenantId")
	if tenant != "" {
		if queryTenantID != "" && queryTenantID != tenant {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
			return
		}
		queryTenantID = tenant
	}
	customerID := r.URL.Query().Get("customerId")
	var all []domain.Project
	s.db.ReadM2(func(st domain.M2State) {
		all = make([]domain.Project, 0, len(st.Projects))
		for _, p := range st.Projects {
			if queryTenantID != "" && p.TenantID != queryTenantID {
				continue
			}
			if customerID != "" && p.CustomerID != customerID {
				continue
			}
			all = append(all, p)
		}
	})
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(x domain.Project) string { return x.CreatedAt },
		func(x domain.Project) string { return x.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/projects/{id} ----

func (s *Service) handleGetProject(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "entitlement.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	var p domain.Project
	var found bool
	s.db.ReadM2(func(st domain.M2State) {
		for _, it := range st.Projects {
			if it.ID == id {
				p = it
				found = true
				break
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "项目不存在", newTrace(), false, nil)
		return
	}
	if tenant := auth.TenantScope(r.Context()); tenant != "" && p.TenantID != tenant {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// ---- GET /api/v2/projects/{id}/quotas ----

func (s *Service) handleListProjectQuotas(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "entitlement.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var (
		found          bool
		tenantMismatch bool
		all            []domain.Quota
	)
	tenant := auth.TenantScope(r.Context())
	s.db.ReadM2(func(st domain.M2State) {
		for _, p := range st.Projects {
			if p.ID == id {
				found = true
				tenantMismatch = tenant != "" && p.TenantID != tenant
				break
			}
		}
		if !found || tenantMismatch {
			return
		}
		all = make([]domain.Quota, 0)
		for _, q := range st.Quotas {
			if q.ProjectID == id {
				all = append(all, q)
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "项目不存在", newTrace(), false, nil)
		return
	}
	if tenantMismatch {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return
	}
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(x domain.Quota) string { return x.CreatedAt },
		func(x domain.Quota) string { return x.ID })
	writeList(w, page, next)
}

// readM2 is a small helper returning a committed M2 snapshot for scoping checks
// that run outside the primary ReadM2 closure.
func (s *Service) readM2() domain.M2State {
	var out domain.M2State
	s.db.ReadM2(func(st domain.M2State) { out = st })
	return out
}
