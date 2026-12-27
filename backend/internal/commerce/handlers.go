package commerce

import (
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ---- finders over a committed M2State copy ----

func findCustomer(st domain.M2State, id string) (domain.Customer, bool) {
	for _, c := range st.Customers {
		if c.ID == id {
			return c, true
		}
	}
	return domain.Customer{}, false
}

func findRequirement(st domain.M2State, id string) (domain.Requirement, bool) {
	for _, r := range st.Requirements {
		if r.ID == id {
			return r, true
		}
	}
	return domain.Requirement{}, false
}

func findPriceBase(st domain.M2State, id string) (domain.PriceBase, bool) {
	for _, p := range st.PriceBases {
		if p.ID == id {
			return p, true
		}
	}
	return domain.PriceBase{}, false
}

func findPriceBaseBySKUVersion(st domain.M2State, sku, version string) (domain.PriceBase, bool) {
	for _, p := range st.PriceBases {
		if p.SKUCode == sku && p.Version == version {
			return p, true
		}
	}
	return domain.PriceBase{}, false
}

// ---- POST /api/v2/customers ----

func (s *Service) handleCreateCustomer(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "customer.write", factoryScope())
	if !ok {
		return
	}
	var req struct {
		Name       string `json:"name"`
		Channel    string `json:"channel"`
		Department string `json:"department"`
		TenantID   string `json:"tenantId"`
		SalesID    string `json:"salesId"`
		Reason     string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Name) == "" || strings.TrimSpace(req.Channel) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "name、channel 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	scope := "commerce:customer:" + subject + ":" + r.Method

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "customer.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := s.nowStr()
		// tenantId is unique among customers.
		if req.TenantID != "" {
			for _, c := range st.Customers {
				if c.TenantID == req.TenantID {
					return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeDuplicate, "tenantId 已存在", traceID, false, nil))}, nil
				}
			}
		}
		c := domain.Customer{
			Metadata:   metadataOf(auth.RandomID("cus"), 1, subject, now),
			TenantID:   strings.TrimSpace(req.TenantID),
			Name:       strings.TrimSpace(req.Name),
			Channel:    strings.TrimSpace(req.Channel),
			Department: strings.TrimSpace(req.Department),
			SalesID:    strings.TrimSpace(req.SalesID),
			Status:     statusActive,
		}
		if c.SalesID == "" {
			c.SalesID = subject
		}
		st.Customers = append(st.Customers, c)
		appendAudit(ident, now, subject, "customer.write", c.ID, req.Reason, traceID, nil, c)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(c)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/customers ----

func (s *Service) handleListCustomers(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "customer.read", factoryScope())
	if !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	ownOnly := s.ownCustomersOnly(subject)
	channel := r.URL.Query().Get("channel")
	salesID := r.URL.Query().Get("salesId")
	var all []domain.Customer
	s.db.ReadM2(func(st domain.M2State) {
		all = make([]domain.Customer, 0, len(st.Customers))
		for _, c := range st.Customers {
			if ownOnly && c.SalesID != subject {
				continue
			}
			if channel != "" && c.Channel != channel {
				continue
			}
			if salesID != "" && c.SalesID != salesID {
				continue
			}
			all = append(all, c)
		}
	})
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(c domain.Customer) string { return c.CreatedAt },
		func(c domain.Customer) string { return c.ID })
	writeList(w, page, next)
}

// ---- GET /api/v2/customers/{id} ----

func (s *Service) handleGetCustomer(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "customer.read", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var c domain.Customer
	var found bool
	s.db.ReadM2(func(st domain.M2State) { c, found = findCustomer(st, id) })
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "客户不存在", newTrace(), false, nil)
		return
	}
	// sales 本人客户过滤：非本人客户 404（不泄露存在性）。
	if s.ownCustomersOnly(subject) && c.SalesID != subject {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "客户不存在", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

// ownCustomersOnly reports whether the subject is sales-scoped (sees own
// customers only) rather than commerce (cross-customer). Commerce is identified
// by holding a commerce-exclusive write action (product.write or price.publish);
// sales holds neither. No single indirect marker is used alone: both are checked
// so a subject granted one without the other still resolves against the
// authorized action semantics rather than a hardcoded word.
func (s *Service) ownCustomersOnly(subject string) bool {
	for _, action := range []string{"product.write", "price.publish"} {
		if s.authz.Authorize(backgroundContext(), subject, action, factoryScope(), nil) == nil {
			return false // commerce: cross-customer visibility
		}
	}
	return true // sales: own customers only
}

// ---- POST /api/v2/opportunities ----

func (s *Service) handleCreateOpportunity(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "opportunity.write", factoryScope())
	if !ok {
		return
	}
	var req struct {
		CustomerID         string `json:"customerId"`
		SalesID            string `json:"salesId"`
		ModelID            string `json:"modelId"`
		Concurrency        int64  `json:"concurrency"`
		InputPeakTps       int64  `json:"inputPeakTps"`
		OutputPeakTps      int64  `json:"outputPeakTps"`
		ServiceWindowStart string `json:"serviceWindowStart"`
		ServiceWindowEnd   string `json:"serviceWindowEnd"`
		GrowthHint         string `json:"growthHint"`
		Isolation          string `json:"isolation"`
		TTFT               string `json:"ttft"`
		OutputSpeed        string `json:"outputSpeed"`
		Probability        string `json:"probability"`
		Reason             string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.CustomerID) == "" || req.InputPeakTps <= 0 || req.OutputPeakTps <= 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "customerId、inputPeakTps、outputPeakTps 必填且为正", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	scope := "commerce:opportunity:" + subject + ":" + r.Method

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "opportunity.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		if _, ok := findCustomer(*st, req.CustomerID); !ok {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "客户不存在", traceID, false, nil))}, nil
		}
		now := s.nowStr()
		o := domain.Opportunity{
			Metadata:           metadataOf(auth.RandomID("opp"), 1, subject, now),
			CustomerID:         strings.TrimSpace(req.CustomerID),
			SalesID:            req.SalesID,
			ModelID:            req.ModelID,
			Concurrency:        req.Concurrency,
			InputPeakTps:       req.InputPeakTps,
			OutputPeakTps:      req.OutputPeakTps,
			ServiceWindowStart: req.ServiceWindowStart,
			ServiceWindowEnd:   req.ServiceWindowEnd,
			GrowthHint:         req.GrowthHint,
			Isolation:          req.Isolation,
			TTFT:               req.TTFT,
			OutputSpeed:        req.OutputSpeed,
			Probability:        req.Probability,
			Status:             statusDraft,
		}
		if o.SalesID == "" {
			o.SalesID = subject
		}
		st.Opportunities = append(st.Opportunities, o)
		appendAudit(ident, now, subject, "opportunity.write", o.ID, req.Reason, traceID, nil, o)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(o)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/opportunities ----

func (s *Service) handleListOpportunities(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "opportunity.read", factoryScope()); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	status := r.URL.Query().Get("status")
	customerID := r.URL.Query().Get("customerId")
	var all []domain.Opportunity
	s.db.ReadM2(func(st domain.M2State) {
		all = make([]domain.Opportunity, 0, len(st.Opportunities))
		for _, o := range st.Opportunities {
			if status != "" && o.Status != status {
				continue
			}
			if customerID != "" && o.CustomerID != customerID {
				continue
			}
			all = append(all, o)
		}
	})
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(o domain.Opportunity) string { return o.CreatedAt },
		func(o domain.Opportunity) string { return o.ID })
	writeList(w, page, next)
}

// ---- POST /api/v2/requirements ----

func (s *Service) handleCreateRequirement(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "requirement.write", factoryScope())
	if !ok {
		return
	}
	var req struct {
		CustomerID    string                 `json:"customerId"`
		OpportunityID string                 `json:"opportunityId"`
		Source        domain.RequirementInput `json:"source"`
		Constraints   domain.ServiceSpec      `json:"constraints"`
		Reason        string                 `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.CustomerID) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "customerId 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	spec, err := NormalizeSpec(req.Source)
	if err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "规格无法标准化："+err.Error(), newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	scope := "commerce:requirement:" + subject + ":" + r.Method

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "requirement.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := s.nowStr()
		merged := spec
		overlay(&merged, req.Constraints)
		rl := domain.Requirement{
			Metadata:      metadataOf(auth.RandomID("req"), 1, subject, now),
			CustomerID:    strings.TrimSpace(req.CustomerID),
			OpportunityID: strings.TrimSpace(req.OpportunityID),
			Source:        req.Source,
			Spec:          merged,
			Status:        statusNormalized,
		}
		st.Requirements = append(st.Requirements, rl)
		appendAudit(ident, now, subject, "requirement.write", rl.ID, req.Reason, traceID, nil, rl)
		tx.Emit(event(map[string]any{
			"customerId":  rl.CustomerID,
			"inputTps":    rl.Spec.InputTps,
			"outputTps":   rl.Spec.OutputTps,
			"ruleVersion": rl.Spec.RuleVersion,
		}, "RequirementNormalized", rl.ID, 1, now, traceID))
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(rl)}, nil
	})
	s.writeResult(w, res, err)
}

// overlay merges the non-zero business constraints onto the normalized spec
// (timezone/calendar/window/burst/concurrency/sla), leaving throughput folds.
func overlay(dst *domain.ServiceSpec, c domain.ServiceSpec) {
	if c.Timezone != "" {
		dst.Timezone = c.Timezone
	}
	if c.CalendarRef != "" {
		dst.CalendarRef = c.CalendarRef
	}
	if c.WindowStart != "" {
		dst.WindowStart = c.WindowStart
	}
	if c.WindowEnd != "" {
		dst.WindowEnd = c.WindowEnd
	}
	if c.BurstRatio != "" {
		dst.BurstRatio = c.BurstRatio
	}
	if c.Concurrency != 0 {
		dst.Concurrency = c.Concurrency
	}
	if c.ContextLen != "" {
		dst.ContextLen = c.ContextLen
	}
	if c.Isolation != "" {
		dst.Isolation = c.Isolation
	}
	if c.SLA != "" {
		dst.SLA = c.SLA
	}
}

// ---- POST /api/v2/requirements/normalize (read-only simulate) ----

func (s *Service) handleNormalize(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "requirement.read", factoryScope()); !ok {
		return
	}
	var req struct {
		Source      domain.RequirementInput `json:"source"`
		Constraints domain.ServiceSpec      `json:"constraints"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	spec, err := NormalizeSpec(req.Source)
	if err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "规格无法标准化："+err.Error(), newTrace(), false, nil)
		return
	}
	overlay(&spec, req.Constraints)
	writeJSON(w, http.StatusOK, spec)
}

// ---- POST /api/v2/quotes/simulate (read-only, no state, no capacity) ----

func (s *Service) handleSimulateQuote(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "quote.read", factoryScope()); !ok {
		return
	}
	var req struct {
		RequirementID string `json:"requirementId"`
		PriceBaseID   string `json:"priceBaseId"`
		From          string `json:"from"`
		To            string `json:"to"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	var (
		rl    domain.Requirement
		pb    domain.PriceBase
		found bool
	)
	s.db.ReadM2(func(st domain.M2State) {
		rl, found = findRequirement(st, req.RequirementID)
		if !found {
			return
		}
		pb, found = findPriceBase(st, req.PriceBaseID)
	})
	if !found {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "需求或价格版本不存在", newTrace(), false, nil)
		return
	}
	scenarios := computeScenarios(rl.Spec, pb, req.From, req.To, s.nowStr())
	writeJSON(w, http.StatusOK, map[string]any{
		"requirementId": rl.ID,
		"priceBaseId":   pb.ID,
		"inputTps":      rl.Spec.InputTps,
		"outputTps":     rl.Spec.OutputTps,
		"scenarios":     scenarios,
	})
}

// ---- POST /api/v2/quotes (save draft) ----

func (s *Service) handleSaveQuote(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "quote.write", factoryScope())
	if !ok {
		return
	}
	var req struct {
		RequirementID string `json:"requirementId"`
		PriceBaseID   string `json:"priceBaseId"`
		Version       string `json:"version"`
		Reason        string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.RequirementID) == "" || strings.TrimSpace(req.PriceBaseID) == "" || strings.TrimSpace(req.Version) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "requirementId、priceBaseId、version 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	scope := "commerce:quote:" + subject + ":" + r.Method

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "quote.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		rl, ok := findRequirement(*st, req.RequirementID)
		if !ok {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "需求不存在", traceID, false, nil))}, nil
		}
		pb, ok := findPriceBase(*st, req.PriceBaseID)
		if !ok {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "价格版本不存在", traceID, false, nil))}, nil
		}
		now := s.nowStr()
		scenarios := computeScenarios(rl.Spec, pb, rl.Spec.WindowStart, rl.Spec.WindowEnd, now)
		q := domain.Quote{
			Metadata:      metadataOf(auth.RandomID("quo"), 1, subject, now),
			RequirementID: rl.ID,
			OpportunityID: rl.OpportunityID,
			Version:       strings.TrimSpace(req.Version),
			PriceBaseID:   pb.ID,
			Scenarios:     scenarios,
			Status:        statusDraft,
		}
		st.Quotes = append(st.Quotes, q)
		// Mark the requirement as quoted.
		for i := range st.Requirements {
			if st.Requirements[i].ID == rl.ID {
				st.Requirements[i].Status = statusQuoted
				st.Requirements[i].Revision++
				st.Requirements[i].UpdatedAt = now
				st.Requirements[i].ActorID = subject
			}
		}
		appendAudit(ident, now, subject, "quote.write", q.ID, req.Reason, traceID, nil, q)
		tx.Emit(event(map[string]any{
			"requirementId": q.RequirementID,
			"version":       q.Version,
			"priceBaseId":   q.PriceBaseID,
		}, "QuoteSaved", q.ID, 1, now, traceID))
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(q)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/quotes/{id} ----

func (s *Service) handleGetQuote(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "quote.read", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var q domain.Quote
	var found bool
	s.db.ReadM2(func(st domain.M2State) {
		for _, it := range st.Quotes {
			if it.ID == id {
				q = it
				found = true
				break
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "报价不存在", newTrace(), false, nil)
		return
	}
	// Financial dims (cost/profit) are finance-scoped: hide unless granted.
	if !s.financeVisible(subject, "cost") {
		for i := range q.Scenarios {
			q.Scenarios[i].Cost = ""
		}
	}
	if !s.financeVisible(subject, "profit") {
		for i := range q.Scenarios {
			q.Scenarios[i].Profit = ""
		}
	}
	writeJSON(w, http.StatusOK, q)
}

// financeVisible reports whether the subject holds a field-scoped grant for the
// requested financial field (cost.read→cost / profit.read→profit). admin has no
// implicit finance right: with no grant the field is hidden (never serialized).
func (s *Service) financeVisible(subject, field string) bool {
	action := "cost.read"
	if field == "profit" {
		action = "profit.read"
	}
	return s.authz.Authorize(backgroundContext(), subject, action, factoryScope(), []string{field}) == nil
}

// ---- POST /api/v2/prices ----

func (s *Service) handleCreatePriceBase(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "price.publish", factoryScope())
	if !ok {
		return
	}
	var req struct {
		SKUCode     string             `json:"skuCode"`
		Version     string             `json:"version"`
		Scope       domain.Scope       `json:"scope"`
		EffectiveAt string             `json:"effectiveAt"`
		ExpiresAt   string             `json:"expiresAt"`
		Rules       []domain.PriceRule `json:"rules"`
		Status      string             `json:"status"`
		Reason      string             `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.SKUCode) == "" || strings.TrimSpace(req.Version) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "skuCode、version 必填", newTrace(), false, nil)
		return
	}
	if len(req.Rules) == 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "rules 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	scope := "commerce:price:" + subject + ":" + r.Method

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "price.publish", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := s.nowStr()
		if _, dup := findPriceBaseBySKUVersion(*st, req.SKUCode, req.Version); dup {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeDuplicate, "价格基础版本已存在", traceID, false, nil))}, nil
		}
		status := strings.TrimSpace(req.Status)
		if status == "" {
			status = statusActive
		}
		pb := domain.PriceBase{
			Metadata:    metadataOf(auth.RandomID("prc"), 1, subject, now),
			SKUCode:     strings.TrimSpace(req.SKUCode),
			Version:     strings.TrimSpace(req.Version),
			Scope:       req.Scope,
			EffectiveAt: req.EffectiveAt,
			ExpiresAt:   req.ExpiresAt,
			Rules:       req.Rules,
			Status:      status,
		}
		if pb.Rules == nil {
			pb.Rules = []domain.PriceRule{}
		}
		st.PriceBases = append(st.PriceBases, pb)
		appendAudit(ident, now, subject, "price.publish", pb.ID, req.Reason, traceID, nil, pb)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(pb)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/prices ----

func (s *Service) handleListPriceBases(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "price.read", factoryScope()); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	sku := r.URL.Query().Get("skuCode")
	version := r.URL.Query().Get("version")
	var all []domain.PriceBase
	s.db.ReadM2(func(st domain.M2State) {
		all = make([]domain.PriceBase, 0, len(st.PriceBases))
		for _, p := range st.PriceBases {
			if sku != "" && p.SKUCode != sku {
				continue
			}
			if version != "" && p.Version != version {
				continue
			}
			all = append(all, p)
		}
	})
	page, next := paginate(all, r.URL.Query().Get("cursor"), limit,
		func(p domain.PriceBase) string { return p.CreatedAt },
		func(p domain.PriceBase) string { return p.ID })
	writeList(w, page, next)
}