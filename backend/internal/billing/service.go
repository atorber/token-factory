// Package billing implements the M4-B track: 保底月结账单 / 补差 / 保障费 / 调整 /
// 抵扣核销 / 账单关账 / 末期调整 / 底座对账 / 支付与开票状态分离 / 内部收入抵消
// (T14/T19 全域 + R5 保底/结算). It reads M1/M2/M3 state as inputs and owns the
// M4 write path via platform.M4Store.CommitM4.
package billing

import (
	"net/http"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Channel constants (T19 三渠道).
const (
	ChannelOpen       = "open"
	ChannelInternal   = "internal"
	ChannelEnterprise = "enterprise"
)

// CostingReader is the seam billing uses to read cost sources/entries during
// reconciliation. It is optional (WithCostingReader); the default reads from the
// M4 state via db.ReadM4. Integration may wire costing.Service when it lands.
type CostingReader interface {
	ListCostSources(fn func(string /*sourceKind*/, string /*deliveryId*/) bool) []domain.CostSource
}

// Service is the M4-B billing vertical slice.
type Service struct {
	db      platform.M4Store
	authz   platform.Authorizer
	m1      platform.M1Store
	m2      platform.M2Store
	m3      platform.M3Store
	costing CostingReader
	subject func(*http.Request) (string, bool)
	clock   func() time.Time
}

// Option customizes a Service.
type Option func(*Service)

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
		*r = *r.WithContext(auth.WithClaims(r.Context(), claims))
		return claims.UserID, true
	})
}

// WithClock fixes the service clock (UTC) for deterministic timestamps.
func WithClock(fn func() time.Time) Option { return func(s *Service) { s.clock = fn } }

// WithCostingReader injects an alternate cost-source reader for reconciliation
// (defaults to db.ReadM4-backed CostSources).
func WithCostingReader(r CostingReader) Option { return func(s *Service) { s.costing = r } }

// New constructs the billing service per M4-CONTRACTS.md §7:
//
//	billing.New(db platform.M4Store, auth platform.Authorizer, m1 platform.M1Store,
//	  m2 platform.M2Store, m3 platform.M3Store, opts ...Option) *billing.Service
func New(db platform.M4Store, authz platform.Authorizer, m1 platform.M1Store, m2 platform.M2Store, m3 platform.M3Store, opts ...Option) *Service {
	s := &Service{db: db, authz: authz, m1: m1, m2: m2, m3: m3, clock: time.Now}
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
func (s *Service) nowStr() string { return s.now().Format(time.RFC3339) }

// Register mounts the frozen /api/v2 billing surface (§4.1).
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/bills/close", s.handleBillsClose)
	mux.HandleFunc("POST /api/v2/bills/feed-consumption", s.handleFeedConsumption)
	mux.HandleFunc("GET /api/v2/bills", s.handleListBills)
	mux.HandleFunc("GET /api/v2/bills/{id}", s.handleGetBill)
	mux.HandleFunc("POST /api/v2/bills/{id}/adjustments", s.handleAdjustment)
	mux.HandleFunc("POST /api/v2/bills/{id}/payments", s.handlePayment)
	mux.HandleFunc("POST /api/v2/bills/{id}/invoices", s.handleInvoice)
	mux.HandleFunc("POST /api/v2/bills/{id}/late-adjustments", s.handleLateAdjustment)
	mux.HandleFunc("GET /api/v2/payments", s.handleListPayments)
	mux.HandleFunc("GET /api/v2/invoices", s.handleListInvoices)
	// 底座/渠道对账 (M4 CostReconciliation) mounts under its own namespace to
	// avoid colliding with M3's three-channel /api/v2/reconciliations (三渠道
	// usage/charge/ledger 对账, frozen in M3-CONTRACTS §4). Integration ruling:
	// M3 owns GET /api/v2/reconciliations (billing.read); M4-B cost/base
	// reconciliation lives at /api/v2/cost-reconciliations (reconciliation.*).
	mux.HandleFunc("GET /api/v2/cost-reconciliations", s.handleListReconciliations)
	mux.HandleFunc("POST /api/v2/cost-reconciliations", s.handlePostReconciliation)
}

// readM2 loads a committed copy of the M2 state (read-only input).
func (s *Service) readM2() domain.M2State {
	var out domain.M2State
	if s.m2 != nil {
		s.m2.ReadM2(func(st domain.M2State) { out = st })
	}
	return out
}

// readM1 loads a committed copy of the M1 state (read-only input).
func (s *Service) readM1() domain.M1State {
	var out domain.M1State
	if s.m1 != nil {
		s.m1.ReadM1(func(st domain.M1State) { out = st })
	}
	return out
}

// readM3 loads a committed copy of the M3 state (read-only input).
func (s *Service) readM3() domain.M3State {
	var out domain.M3State
	if s.m3 != nil {
		s.m3.ReadM3(func(st domain.M3State) { out = st })
	}
	return out
}
