// Package pricing implements the M3-F pricing track (R5/T13/T18): fixed-point,
// acceptance-time-locked pricing with calendar/time-band factors, tier ladders,
// authorized discounts, package deduction and the /api/v2 price publish surface.
// Price is a pure function with no persistent business side effect; the control
// plane (publish/discounts/packages) commits through platform.M3Store.
package pricing

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

var _ platform.Pricer = (*Service)(nil)

// Service is the M3-F pricing vertical slice.
type Service struct {
	db      platform.M3Store
	m2      platform.M2Store // read-only M2 price bases/service items
	authz   platform.Authorizer
	subject func(*http.Request) (string, bool)
	clock   func() time.Time
}

// Option customizes a Service.
type Option func(*Service)

// WithM2Store wires the read-only M2 snapshot used to resolve the winning base
// rate (standard / contract-fixed / agreement) and SKU from a service item.
func WithM2Store(m2 platform.M2Store) Option { return func(s *Service) { s.m2 = m2 } }

// WithSubjectResolver injects the caller principal resolver (tests/integration).
func WithSubjectResolver(fn func(*http.Request) (string, bool)) Option {
	return func(s *Service) { s.subject = fn }
}

// WithAuthenticator wires bearer-token verification via the shared JWT manager.
func WithAuthenticator(mgr *auth.Manager) Option {
	return WithSubjectResolver(func(r *http.Request) (string, bool) {
		token := extractBearerToken(r)
		if token == "" {
			return "", false
		}
		claims, err := mgr.Verify(token)
		if err != nil || claims.UserID == "" {
			return "", false
		}
		return claims.UserID, true
	})
}

// WithClock fixes the service clock (UTC) for deterministic publish/discount
// effective-time resolution (T18 定时发布按生效时间生效).
func WithClock(fn func() time.Time) Option { return func(s *Service) { s.clock = fn } }

// New constructs the pricing service. db must satisfy platform.M3Store
// (*store.Store). auth must satisfy platform.Authorizer (identity.Service).
func New(db platform.M3Store, authz platform.Authorizer, opts ...Option) *Service {
	s := &Service{db: db, authz: authz, clock: time.Now}
	for _, o := range opts {
		o(s)
	}
	return s
}

func (s *Service) now() time.Time {
	if s.clock == nil {
		return time.Now().UTC()
	}
	return s.clock().UTC()
}

// Price implements platform.Pricer: it resolves the winning rates/factors from
// committed M2/M3 state at the exact AcceptedAt and evaluates the pure
// function. It never writes business state.
func (s *Service) Price(ctx context.Context, in platform.PricingInput) (domain.PriceSnapshot, error) {
	_ = ctx
	cfg, err := s.resolve(in)
	if err != nil {
		return domain.PriceSnapshot{}, err
	}
	return Evaluate(in, cfg)
}

// m3Snapshot returns a committed copy of the M3 collections.
func (s *Service) m3Snapshot() domain.M3State {
	var out domain.M3State
	s.db.ReadM3(func(st domain.M3State) { out = st })
	return out
}

// resolve builds the pure-function Config from committed state. The winning
// base is picked from the M2 price base (priority 合同固定成交价 > 协议基价 >
// 标准价); time-band/discount/tier come from M3. A future-published calendar or
// price base is not effective yet (T18 定时发布按生效时间生效).
func (s *Service) resolve(in platform.PricingInput) (Config, error) {
	accepted := in.AcceptedAt
	var cfg Config
	cfg.Currency = DefaultCurrency
	cfg.Precision = DefaultPrecision

	// M5 hot path: take one committed M2 and one M3 snapshot for the whole
	// price resolution instead of re-reading full state in each sub-resolver.
	m2 := s.m2Snapshot()

	// 1. Resolve SKU from the M2 service item, then pick the winning base rate
	// (priority 合同固定成交价 > 协议基价 > 标准价).
	sku := s.skuFor(m2, in)
	s.ratesFor(m2, sku, accepted, &cfg)

	m3 := s.m3Snapshot()

	// 2. Time band factor from the active M3 calendar at acceptance time
	// (跨段保持受理价: the accepted-time factor governs all split segments).
	cfg.TimeBandFactor = s.timeBandFactor(m3, accepted)

	// 3. Winning authorized discount (服务项→合同→客户).
	cfg.Discount = s.winningDiscountFrom(m3, in, accepted, s.now().UTC().Format(time.RFC3339))

	// 4. Tier ladder for the resolved price base.
	cfg.TierSteps = s.tierSteps(m3)

	// 5. Cross-midnight window ([AcceptedAt, EndAt)) and 套餐先抵扣 (the active
	// UsagePackage's remaining input tokens are consumed before the ladder).
	cfg.EndAt = in.EndAt
	if idx, rem := PackageCover(m3, sku, in.AccountID, accepted); idx >= 0 && rem > 0 {
		cfg.PackageRemaining = rem
	}
	return cfg, nil
}

// m2Snapshot returns a committed copy of the M2 collections.
func (s *Service) m2Snapshot() domain.M2State {
	var out domain.M2State
	if s.m2 != nil {
		s.m2.ReadM2(func(st domain.M2State) { out = st })
	}
	return out
}

// skuFor resolves the SKU anchored to the pricing input's service item.
func (s *Service) skuFor(m2 domain.M2State, in platform.PricingInput) string {
	if in.ServiceItemID == "" {
		return ""
	}
	for _, si := range m2.ServiceItems {
		if si.ID == in.ServiceItemID {
			return si.SKUCode
		}
	}
	return ""
}

// ratesFor resolves the unit rates (元/百万) from the active M2 price base for
// the SKU at acceptedAt.
func (s *Service) ratesFor(m2 domain.M2State, sku, accepted string, cfg *Config) {
	if sku == "" {
		return
	}
	var best *domain.PriceBase
	for i := range m2.PriceBases {
		pb := &m2.PriceBases[i]
		if pb.SKUCode != sku || pb.Status != "active" {
			continue
		}
		if pb.EffectiveAt != "" && pb.EffectiveAt > accepted {
			continue // not yet effective
		}
		if pb.ExpiresAt != "" && pb.ExpiresAt <= accepted {
			continue
		}
		if best == nil || pb.EffectiveAt > best.EffectiveAt {
			best = pb
		}
	}
	if best == nil {
		return
	}
	// priority ladder: contractFixed > agreement > standard
	var rules ByKind = best.Rules
	rule := rules.winning()
	if rule == nil {
		return
	}
	cfg.Rates.InputRate = rule.InputRate
	cfg.Rates.HitRate = rule.HitRate
	cfg.Rates.OutputRate = rule.OutputRate
	cfg.Rates.Fixed = rule.Kind == "contractFixed"
}

// PackageCover selects the winning active UsagePackage for sku (optionally
// scoped to accountID) effective at acceptedAt, returning its index in
// st.UsagePackages and its remaining (unconsumed) token balance. idx=-1 when
// none applies. 套餐抵扣默认先套餐后阶梯: remaining input tokens are deducted
// before the tier ladder in pricing.Evaluate.
func PackageCover(st domain.M3State, sku, accountID, acceptedAt string) (idx int, remaining int64) {
	idx = -1
	if sku == "" {
		return idx, 0
	}
	for i := range st.UsagePackages {
		p := &st.UsagePackages[i]
		if p.Status != "active" || p.SKUCode != sku {
			continue
		}
		// Account-scoped packages require the matching account; a package with
		// an empty accountId is global to the SKU.
		if p.AccountID != "" && p.AccountID != accountID {
			continue
		}
		if p.ValidFrom != "" && p.ValidFrom > acceptedAt {
			continue
		}
		if p.ValidTo != "" && p.ValidTo <= acceptedAt {
			continue
		}
		rem := p.TotalTokens - p.UsedTokens
		if rem <= 0 {
			continue
		}
		if idx < 0 || rem > remaining {
			idx, remaining = i, rem
		}
	}
	return idx, remaining
}

// ConsumePackage deducts up to tokens from the package at idx inside a write
// transaction, marking it exhausted when its balance reaches zero. It returns
// the number of tokens consumed.
func ConsumePackage(st *domain.M3State, idx int, tokens int64, now string) int64 {
	if st == nil || idx < 0 || idx >= len(st.UsagePackages) || tokens <= 0 {
		return 0
	}
	p := &st.UsagePackages[idx]
	rem := p.TotalTokens - p.UsedTokens
	if rem <= 0 {
		p.Status = "exhausted"
		return 0
	}
	if tokens > rem {
		tokens = rem
	}
	p.UsedTokens += tokens
	p.UpdatedAt = now
	if p.UsedTokens >= p.TotalTokens {
		p.Status = "exhausted"
	}
	return tokens
}

// timeBandFactor returns the calendar factor at acceptedAt (special date >
// holiday > weekly template).
func (s *Service) timeBandFactor(st domain.M3State, accepted string) string {
	if t, ok := parseRFC3339(accepted); ok {
		cal := activeCalendar(st, t)
		if cal != nil {
			code := bandCodeFor(cal, t)
			for _, tb := range st.TimeBands {
				if tb.CalendarID == cal.ID && tb.Code == code {
					return factorOrOne(tb.Factor)
				}
			}
		}
	}
	return "1"
}

// winningDiscount applies the 服务项→合同→客户 priority, taking the first valid
// active authorization. Each priority level requires an exact specificity match
// (the discount must scope to exactly that service item + contract + customer).
func (s *Service) winningDiscount(in platform.PricingInput, accepted string) string {
	return s.winningDiscountFrom(s.m3Snapshot(), in, accepted, s.now().UTC().Format(time.RFC3339))
}

func (s *Service) winningDiscountFrom(st domain.M3State, in platform.PricingInput, accepted, now string) string {
	match := func(d domain.DiscountAuthorization) bool {
		if d.Status != "active" {
			return false
		}
		if d.EffectiveAt != "" && d.EffectiveAt > accepted {
			return false
		}
		if d.ExpiresAt != "" && d.ExpiresAt <= now {
			return false
		}
		return true
	}
	exact := func(d domain.DiscountAuthorization, contract, customer string) bool {
		return d.ServiceItemID == in.ServiceItemID && d.ContractID == contract && d.CustomerID == customer
	}
	for _, want := range []struct{ contract, customer string }{
		{in.ContractID, in.CustomerID},
		{in.ContractID, ""},
		{"", ""},
	} {
		for _, d := range st.DiscountAuths {
			if match(d) && exact(d, want.contract, want.customer) {
				return d.Discount
			}
		}
	}
	return "1"
}

func (s *Service) tierSteps(st domain.M3State) []domain.TierStep {
	for _, t := range st.PriceTiers {
		if t.Status == "active" {
			return t.Steps
		}
	}
	return nil
}

func contractEq(a, b string) bool { return b == "" || a == b }
func customerEq(a, b string) bool { return b == "" || a == b }

func parseRFC3339(s string) (time.Time, bool) {
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04:05Z07:00"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// activeCalendar returns the active calendar whose effective window covers t.
func activeCalendar(st domain.M3State, t time.Time) *domain.PriceCalendar {
	var best *domain.PriceCalendar
	for i := range st.PriceCalendars {
		c := &st.PriceCalendars[i]
		if c.Status != "active" {
			continue
		}
		if c.EffectiveAt != "" && c.EffectiveAt > t.Format(time.RFC3339) {
			continue
		}
		if c.ExpiresAt != "" && c.ExpiresAt <= t.Format(time.RFC3339) {
			continue
		}
		if best == nil || c.EffectiveAt > best.EffectiveAt {
			best = c
		}
	}
	return best
}

// bandCodeFor resolves date → time band code (special > holiday > weekly).
func bandCodeFor(cal *domain.PriceCalendar, t time.Time) string {
	day := t.Format("2006-01-02")
	for _, d := range cal.SpecialDates {
		if d.Date == day {
			return d.TimeBandID
		}
	}
	for _, d := range cal.Holidays {
		if d.Date == day {
			return d.TimeBandID
		}
	}
	wd := fmt.Sprintf("%d", int(t.Weekday()))
	if code, ok := cal.WeeklyTemplate[wd]; ok {
		return code
	}
	return ""
}

// Register mounts the /api/v2 pricing surface.
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/prices/publish", s.handlePublishPrices)
	mux.HandleFunc("GET /api/v2/prices/versions", s.handleListPriceVersions)
	mux.HandleFunc("POST /api/v2/discounts", s.handleCreateDiscount)
	mux.HandleFunc("POST /api/v2/packages", s.handleCreatePackage)
	mux.HandleFunc("GET /api/v2/packages", s.handleListPackages)
}

func (s *Service) nowStr() string { return s.now().Format(time.RFC3339) }

func extractBearerToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return r.URL.Query().Get("token")
}
