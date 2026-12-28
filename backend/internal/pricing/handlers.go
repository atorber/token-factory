package pricing

import (
	"encoding/json"
	"math/big"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ---- POST /api/v2/prices/publish (T18) ----

type publishPricesReq struct {
	PriceCalendarID string `json:"priceCalendarId"`
	Reason          string `json:"reason"`
}

// handlePublishPrices publishes an M3 price calendar into "active" atomically:
// append an immutable *new* version (版本不可变 / 回滚产生新版本), reject a
// conflicting or empty-band calendar (冲突/空档阻止发布), and leave audit +
// PriceCalendarPublished under price.publish (授权发布留痕).
func (s *Service) handlePublishPrices(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "price.publish", domain.Scope{FactoryID: factoryID})
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req publishPricesReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.PriceCalendarID == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "priceCalendarId 与 reason 必填", newTrace(), false, nil)
		return
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM3(r.Context(), platform.Operation{Scope: "price", Key: idem, PayloadDigest: digest}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		idx := -1
		for i := range st.PriceCalendars {
			if st.PriceCalendars[i].ID == req.PriceCalendarID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": "NOT_FOUND", "message": "价格日历不存在"})}, nil
		}
		cal := st.PriceCalendars[idx]
		if cal.Status == statusActive {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "日历已发布"})}, nil
		}
		// empty-band / conflict validation blocks publish.
		if errMsg := validateCalendar(st, cal); errMsg != "" {
			writeResultBody := marshalBody(map[string]any{"code": CodeConflict, "message": errMsg})
			return platform.Result{Status: http.StatusConflict, Body: writeResultBody}, nil
		}
		// conflict: another active calendar for the same timezone overlapping validity.
		for _, other := range st.PriceCalendars {
			if other.ID == cal.ID || other.Status != statusActive {
				continue
			}
			if other.Timezone == cal.Timezone && windowsOverlap(other, cal) {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(map[string]any{"code": CodeConflict, "message": "同区生效日历冲突"})}, nil
			}
		}
		// Immutable version: publish by superseding the draft with a new active
		// copy carrying a new ID (回滚新版本 keeps the old row untouched).
		published := cal
		published.ID = auth.RandomID("cal-v")
		published.Metadata.Revision = 1
		published.Status = statusActive
		if published.EffectiveAt == "" {
			published.EffectiveAt = s.effectiveNow()
		}
		published.CreatedAt = now
		published.UpdatedAt = now
		published.ActorID = actor
		st.PriceCalendars = append(st.PriceCalendars, published)

		tx.Emit(event(map[string]any{"version": published.Version, "timezone": published.Timezone},
			"PriceCalendarPublished", published.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "price.publish", published.ID, req.Reason, traceID, nil, published)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(published)}, nil
	})
	s.writeResult(w, res, err)
}

func (s *Service) effectiveNow() string { return s.now().UTC().Format(time.RFC3339) }

// validateCalendar returns a non-empty message if the calendar has an empty or
// conflicting band (空档/冲突阻止发布).
func validateCalendar(st *domain.M3State, cal domain.PriceCalendar) string {
	if len(cal.WeeklyTemplate) == 0 {
		return "日历无周模板"
	}
	seen := map[string]bool{}
	for _, d := range append(append([]domain.CalendarDate{}, cal.SpecialDates...), cal.Holidays...) {
		if seen[d.Date] {
			return "同日冲突"
		}
		seen[d.Date] = true
	}
	// every referenced band must exist with a non-empty code.
	bandExists := map[string]bool{}
	for _, tb := range st.TimeBands {
		bandExists[tb.Code] = true
	}
	for _, code := range cal.WeeklyTemplate {
		if code == "" || !bandExists[code] {
			return "空档时段"
		}
	}
	for _, d := range append(append([]domain.CalendarDate{}, cal.SpecialDates...), cal.Holidays...) {
		if d.TimeBandID != "" && !bandExists[d.TimeBandID] {
			return "空档时段"
		}
	}
	return ""
}

func windowsOverlap(a, b domain.PriceCalendar) bool {
	if a.ExpiresAt == "" || b.EffectiveAt == "" {
		return true // unbounded overlap
	}
	return a.ExpiresAt > b.EffectiveAt
}

// ---- GET /api/v2/prices/versions ----

func (s *Service) handleListPriceVersions(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "price.read", domain.Scope{FactoryID: factoryID}); !ok {
		return
	}
	sku := r.URL.Query().Get("skuCode")
	items := []domain.PriceCalendar{}
	s.db.ReadM3(func(st domain.M3State) {
		for _, c := range st.PriceCalendars {
			if sku == "" || strings.Contains(c.Version, sku) {
				items = append(items, c)
			}
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

// ---- POST /api/v2/discounts (discount.submit) ----

type createDiscountReq struct {
	ServiceItemID string `json:"serviceItemId"`
	ContractID    string `json:"contractId"`
	CustomerID    string `json:"customerId"`
	Discount      string `json:"discount"`
	EffectiveAt   string `json:"effectiveAt"`
	ExpiresAt     string `json:"expiresAt"`
	Reason        string `json:"reason"`
}

// handleCreateDiscount authorizes discount.submit and stores an active
// DiscountAuthorization with the authorizer recorded (授权发布留痕). An
// unauthorized caller gets 403 with NO audit entry, NO event and NO approval
// task (越权拒绝且无审批任务).
func (s *Service) handleCreateDiscount(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "discount.submit", domain.Scope{FactoryID: factoryID})
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req createDiscountReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.ServiceItemID == "" || req.Discount == "" || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "serviceItemId、discount 与 reason 必填", newTrace(), false, nil)
		return
	}
	if !isDiscountRange(req.Discount) {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "discount 须为 0..1 十进制", newTrace(), false, nil)
		return
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM3(r.Context(), platform.Operation{Scope: "discount", Key: idem, PayloadDigest: digest}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		d := domain.DiscountAuthorization{
			Metadata:      metadataOf(auth.RandomID("disc"), 1, actor, now),
			ServiceItemID: req.ServiceItemID,
			ContractID:    req.ContractID,
			CustomerID:    req.CustomerID,
			Discount:      req.Discount,
			EffectiveAt:   req.EffectiveAt,
			ExpiresAt:     req.ExpiresAt,
			Status:        statusActive,
		}
		st.DiscountAuths = append(st.DiscountAuths, d)
		tx.Emit(event(map[string]any{"serviceItemId": d.ServiceItemID, "contractId": d.ContractID, "discount": d.Discount},
			"DiscountAuthorized", d.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "discount.submit", d.ID, req.Reason, traceID, nil, d)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(d)}, nil
	})
	s.writeResult(w, res, err)
}

func isDiscountRange(s string) bool {
	r, ok := ratFromDecimal(s)
	if !ok {
		return false
	}
	return r.Sign() >= 0 && r.Cmp(big.NewRat(1, 1)) <= 0
}

// ---- POST /api/v2/packages ---- (package.manage)

type createPackageReq struct {
	SKUCode     string `json:"skuCode"`
	AccountID   string `json:"accountId"`
	TotalTokens int64  `json:"totalTokens"`
	ValidFrom   string `json:"validFrom"`
	ValidTo     string `json:"validTo"`
	Reason      string `json:"reason"`
}

func (s *Service) handleCreatePackage(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "package.manage", domain.Scope{FactoryID: factoryID})
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req createPackageReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.SKUCode == "" || req.AccountID == "" || req.TotalTokens <= 0 || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "skuCode/accountId/totalTokens/reason 必填", newTrace(), false, nil)
		return
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM3(r.Context(), platform.Operation{Scope: "package", Key: idem, PayloadDigest: digest}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		pkg := domain.UsagePackage{
			Metadata:    metadataOf(auth.RandomID("pkg"), 1, actor, now),
			SKUCode:     req.SKUCode,
			AccountID:   req.AccountID,
			TotalTokens: req.TotalTokens,
			UsedTokens:  0,
			Currency:    DefaultCurrency,
			ValidFrom:   req.ValidFrom,
			ValidTo:     req.ValidTo,
			Status:      statusActive,
		}
		st.UsagePackages = append(st.UsagePackages, pkg)
		appendAudit(tx.Identity(), now, actor, "package.manage", pkg.ID, req.Reason, traceID, nil, pkg)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(pkg)}, nil
	})
	s.writeResult(w, res, err)
}

func (s *Service) handleListPackages(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "package.manage", domain.Scope{FactoryID: factoryID}); !ok {
		return
	}
	items := []domain.UsagePackage{}
	s.db.ReadM3(func(st domain.M3State) { items = st.UsagePackages })
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

func marshalBody(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
