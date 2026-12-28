// Package costing implements the M4-C cost track (R6 成本与利润, T15/T16):
// cost import with sourceId dedup, cost split into exactly one bucket per
// resource/time share, allocation rule versions with request-weight
// w = U*a + H*b + O*c, L1/L2/L3 cost layers, cost periods with close and
// period-end adjustment, and the conservation (守恒) checks. Everything commits
// through platform.M4Store.CommitM4; M1/M3 data is read-only input.
package costing

import (
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/platform"
)

// Buckets: each resource/time share belongs to exactly one bucket. Unattributed
// residual lands in "abnormal" (异常池).
const (
	BucketProduction  = "production"  // 有效生产
	BucketReserve     = "reserve"     // 保障预留（未实际使用）
	BucketIdle        = "idle"        // 闲置
	BucketFault       = "fault"       // 故障
	BucketFailureLoss = "failureLoss" // 失败损耗（失败重试保留）
	BucketTest        = "test"        // 测试
	BucketBuild       = "build"       // 建设
	BucketAbnormal    = "abnormal"    // 异常池（未归属）
)

// Cost stages (层次累计：L2 已含 L1，L3 已含 L2，禁止跨层相加).
const (
	StageL1 = "L1" // GPU 租金
	StageL2 = "L2" // CPU/网络/存储/推理基础设施
	StageL3 = "L3" // 授权/研发/运维/销售/管理分摊
)

// CostSource.Status
const (
	sourcePending  = "pending"
	sourceImported = "imported"
	sourceVerified = "verified"
)

// CostImportBatch.Status
const (
	importBatchImported     = "imported"
	importBatchDeduplicated = "deduplicated"
)

// CostEntry.Status
const (
	entryProvisional = "provisional" // 缺费用/缺成本，未知不填零
	entryImported    = "imported"
	entryAllocated   = "allocated"
	entryVerified    = "verified"
	entryClosed      = "closed"
)

// AllocationRuleVersion.Status
const (
	ruleDraft      = "draft"
	ruleActive     = "active"
	ruleSuperseded = "superseded"
)

// CostPeriod.Status: estimated → imported → allocated → verified → closed.
const (
	periodEstimated = "estimated"
	periodImported  = "imported"
	periodAllocated = "allocated"
	periodVerified  = "verified"
	periodClosed    = "closed"
)

// Stage roles (M5-T16 D1): split lines book P / D / transport phases independently;
// mixed (full) lines book into the mixed pool. Each cost entry belongs to exactly one pool.
const (
	StageRoleP         = "p"
	StageRoleD         = "d"
	StageRoleTransport = "transport"
	StageRoleMixed     = "mixed"
	StageRoleFull      = "full" // alias of mixed (M1 ResourceGroup.Role=full)
)

// CostBasis: standard | marginal | actual.
const (
	BasisStandard = "standard"
	BasisMarginal = "marginal"
	BasisActual   = "actual"
)

// Unique kinds
const (
	kindLateUsage      = "lateUsage"
	kindRefund         = "refund"
	kindCostCorrection = "costCorrection"
)

// Service is the M4-C costing vertical slice.
type Service struct {
	db      platform.M4Store
	authz   platform.Authorizer
	m1      platform.M1Store
	m3      platform.M3Store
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

// New constructs the costing service. db satisfies platform.M4Store, auth
// platform.Authorizer; m1/m3 are read-only inputs (M1 TrialRentCost/Delivery/
// Allocation/Offer, M3 Usage/Charge/AccountLedger/Account).
func New(db platform.M4Store, authz platform.Authorizer, m1 platform.M1Store, m3 platform.M3Store, opts ...Option) *Service {
	s := &Service{db: db, authz: authz, m1: m1, m3: m3, clock: time.Now}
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

func extractBearerToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return r.URL.Query().Get("token")
}

// ---- pure rule functions (unit-testable) ----

// requestWeight is the frozen input for w = U*a + H*b + O*c.
type requestWeight struct {
	RequestID    string `json:"requestId"`
	MissTokens   int64  `json:"missTokens"`   // U
	HitTokens    int64  `json:"hitTokens"`    // H
	OutputTokens int64  `json:"outputTokens"` // O
	Weight       string `json:"weight"`       // computed
}

// computeWeight returns the decimal weight w, or ok=false when any factor is
// not a valid decimal (invalid configuration suspends the pool).
func computeWeight(missTokens, hitTokens, outputTokens int64, a, b, c string) (string, bool) {
	fa, okA := ratFromDecimal(a)
	if !okA {
		return "", false
	}
	fb, okB := ratFromDecimal(b)
	if !okB {
		return "", false
	}
	fc, okC := ratFromDecimal(c)
	if !okC {
		return "", false
	}
	u := ratMul(ratFromInt(missTokens), fa)
	h := ratMul(ratFromInt(hitTokens), fb)
	o := ratMul(ratFromInt(outputTokens), fc)
	w := ratAdd(ratAdd(u, h), o)
	if w.Sign() < 0 {
		return "", false // 负权重视为配置错误 → 挂起
	}
	return ratDec(w), true
}

// allocShare returns share = allocatable × w / Σw. A zero Σw suspends the pool
// (no share emitted). Shares use exact rational arithmetic so the sum of shares
// reconstitutes the pool exactly (守恒).
func allocShare(allocatable, w, sigmaW string) (string, bool) {
	al, okA := ratFromDecimal(allocatable)
	if !okA {
		return "", false
	}
	ww, okW := ratFromDecimal(w)
	if !okW {
		return "", false
	}
	sw, okS := ratFromDecimal(sigmaW)
	if !okS || ratIsZero(sw) {
		return "", false // Σw==0 → 挂起
	}
	share := ratMul(al, ratDiv(ww, sw))
	return ratDec(share), true
}
