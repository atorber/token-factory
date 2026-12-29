package metering

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// This file is the M3-F extension of the metering package. It leaves the legacy
// Engine (RecordUsage/AdjustUsage/Reconcile over the S03 UsageEvent/Ledger
// model) untouched and adds the M3 usage/charge pipeline on platform.M3Store:
// raw-usage uniqueness (usageKey), unknown-usage 挂账 (source=pending), charge
// businessKey idempotency, reversal-by-reference, cost-to-attempt, and the
// unified gateway chain (计量 → 计价 → 扣款).

// Source values (R5 计量来源 / T11 未知用量挂账).
const (
	SourceMeasured  = "measured"
	SourceEstimated = "estimated"
	SourcePending   = "pending"
)

// Service is the M3 metering/settlement vertical slice.
type Service struct {
	db         platform.M3Store
	pricer     platform.Pricer
	accountant platform.Accountant
	clock      func() time.Time
}

// Option customizes a Service.
type Option func(*Service)

// WithClock fixes the service clock.
func WithClock(fn func() time.Time) Option { return func(s *Service) { s.clock = fn } }

// New constructs the M3 metering service. pricer and accountant may be nil for
// record-only usage/charge pipelines (unknown-usage 挂账, batch row cost).
func New(db platform.M3Store, pricer platform.Pricer, accountant platform.Accountant, opts ...Option) *Service {
	s := &Service{db: db, pricer: pricer, accountant: accountant}
	for _, o := range opts {
		o(s)
	}
	return s
}

func (s *Service) now() string {
	if s.clock == nil {
		return nowUTC()
	}
	return s.clock().UTC().Format("2006-01-02T15:04:05Z")
}

// RecordUsage persists one attempt's raw usage idempotently by usageKey. A
// replayed/deduped usage returns the original and never double-bills.
func (s *Service) RecordUsage(ctx context.Context, in UsageInput) (domain.Usage, error) {
	key := in.UsageKey
	if key == "" {
		key = deriveUsageKey(in)
	}
	if key == "" {
		return domain.Usage{}, errors.New("usageKey required")
	}
	var out domain.Usage
	_, err := s.db.CommitM3(ctx, platform.Operation{}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		for i := range st.Usages {
			if st.Usages[i].UsageKey == key {
				out = st.Usages[i]
				return platform.Result{}, nil
			}
		}
		u := domain.Usage{
			Metadata:     domain.Metadata{ID: auth.RandomID("usage"), FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: s.now(), UpdatedAt: s.now()},
			UsageKey:     key,
			RequestID:    in.RequestID,
			AttemptNo:    in.AttemptNo,
			InputTokens:  in.InputTokens,
			CachedTokens: in.CachedTokens,
			HitTokens:    in.HitTokens,
			MissTokens:   in.MissTokens,
			OutputTokens: in.OutputTokens,
			Source:       in.Source,
			RecordedAt:   s.now(),
		}
		if u.MissTokens == 0 && u.HitTokens > 0 {
			u.MissTokens = u.InputTokens - u.HitTokens
		}
		st.Usages = append(st.Usages, u)
		tx.Emit(event(map[string]any{"requestId": u.RequestID, "inputTokens": u.InputTokens, "hitTokens": u.HitTokens, "outputTokens": u.OutputTokens, "source": u.Source},
			"UsageRecorded", u.ID, 1, s.now(), newTrace()))
		out = u
		return platform.Result{}, nil
	})
	return out, err
}

// UsageInput is the raw usage record for one attempt.
type UsageInput struct {
	UsageKey     string
	RequestID    string
	AttemptNo    int
	InputTokens  int64
	CachedTokens int64
	HitTokens    int64
	MissTokens   int64
	OutputTokens int64
	Source       string
}

// deriveUsageKey builds a stable key from the raw usage fields when the caller
// does not supply the upstream's own key.
func deriveUsageKey(in UsageInput) string {
	if in.Source == "" {
		in.Source = SourceEstimated
	}
	raw := fmt.Sprintf("%s|%d|%d|%d|%d|%d|%s", in.RequestID, in.AttemptNo, in.InputTokens, in.HitTokens, in.OutputTokens, in.CachedTokens, in.Source)
	sum := sha256.Sum256([]byte(raw))
	return "usage-" + hex.EncodeToString(sum[:])[:16]
}

// RecordAttemptCost persists (or updates) an attempt's cost, preserving failed
// attempts' cost and previously recorded attribution (T11 / V21-21). Cost is a
// decimal string, decimal-exact.
func (s *Service) RecordAttemptCost(ctx context.Context, in AttemptInput) error {
	_, err := s.db.CommitM3(ctx, platform.Operation{}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		for i := range st.Attempts {
			a := &st.Attempts[i]
			if a.RequestID == in.RequestID && a.AttemptNo == in.AttemptNo {
				if in.Outcome != "" {
					a.Outcome = in.Outcome
				}
				if in.Cost != "" {
					a.Cost = in.Cost
				}
				if in.PartialDelivered {
					a.PartialDelivered = true
				}
				if in.FailureReason != "" {
					a.FailureReason = in.FailureReason
				}
				if in.LineID != "" && a.LineID == "" {
					a.LineID = in.LineID
				}
				if in.GroupID != "" && a.GroupID == "" {
					a.GroupID = in.GroupID
				}
				if in.InstanceID != "" && a.InstanceID == "" {
					a.InstanceID = in.InstanceID
				}
				if in.TTFT != "" && a.TTFT == "" {
					a.TTFT = in.TTFT
				}
				if in.TPOT != "" && a.TPOT == "" {
					a.TPOT = in.TPOT
				}
				if in.DurationMs > 0 && a.DurationMs == 0 {
					a.DurationMs = in.DurationMs
				}
				a.Usage = domain.Usage{InputTokens: in.InputTokens, HitTokens: in.HitTokens, OutputTokens: in.OutputTokens, Source: in.Source}
				a.UpdatedAt = s.now()
				return platform.Result{}, nil
			}
		}
		a := domain.Attempt{
			Metadata:         domain.Metadata{ID: auth.RandomID("att"), FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: s.now(), UpdatedAt: s.now()},
			RequestID:        in.RequestID,
			AttemptNo:        in.AttemptNo,
			LineID:           in.LineID,
			GroupID:          in.GroupID,
			InstanceID:       in.InstanceID,
			Outcome:          in.Outcome,
			PartialDelivered: in.PartialDelivered,
			TTFT:             in.TTFT,
			TPOT:             in.TPOT,
			Cost:             in.Cost,
			DurationMs:       in.DurationMs,
			FailureReason:    in.FailureReason,
			Usage:            domain.Usage{InputTokens: in.InputTokens, HitTokens: in.HitTokens, OutputTokens: in.OutputTokens, Source: in.Source},
		}
		st.Attempts = append(st.Attempts, a)
		return platform.Result{}, nil
	})
	return err
}

// AttemptInput is the cost/outcome projection of one attempt.
type AttemptInput struct {
	RequestID        string
	AttemptNo        int
	LineID           string
	GroupID          string
	InstanceID       string
	Outcome          string
	PartialDelivered bool
	TTFT             string
	TPOT             string
	Cost             string
	DurationMs       int64
	FailureReason    string
	InputTokens      int64
	HitTokens        int64
	OutputTokens     int64
	Source           string
}

// PostCharge prices a snapshot into a billable charge line, idempotent by
// businessKey, rounding each line to the snapshot precision and carrying the
// remainder in roundingDebit (尾差单列).
func (s *Service) PostCharge(ctx context.Context, in ChargeInput) (domain.Charge, error) {
	var out domain.Charge
	_, err := s.db.CommitM3(ctx, platform.Operation{}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		var r platform.Result
		out, r = s.ApplyCharge(st, tx, in)
		return r, nil
	})
	return out, err
}

// ApplyCharge applies one charge line (businessKey-idempotent) into st within
// an existing commit transaction, emitting ChargePosted. Integration folds it
// into a combined settlement commit (D1 fewer fsyncs).
func (s *Service) ApplyCharge(st *domain.M3State, tx platform.Tx, in ChargeInput) (charge domain.Charge, res platform.Result) {
	key := in.BusinessKey
	if key == "" {
		key = ChargeKey(in.RequestID, in.AttemptNo)
	}
	for i := range st.Charges {
		if st.Charges[i].BusinessKey == key {
			return st.Charges[i], platform.Result{}
		}
	}
	now := s.now()
	amount, rounding := sumSnapshot(in.Snapshot)
	c := domain.Charge{
		Metadata:      domain.Metadata{ID: auth.RandomID("chg"), FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: now, UpdatedAt: now},
		BusinessKey:   key,
		RequestID:     in.RequestID,
		AttemptNo:     in.AttemptNo,
		PriceSnapshot: in.Snapshot,
		Amount:        amount,
		RoundingDebit: rounding,
		Currency:      in.Snapshot.Currency,
		Status:        "posted",
	}
	if c.Currency == "" {
		c.Currency = "CNY"
	}
	st.Charges = append(st.Charges, c)
	tx.Emit(event(map[string]any{"businessKey": c.BusinessKey, "requestId": c.RequestID, "amount": c.Amount},
		"ChargePosted", c.ID, 1, now, newTrace()))
	return c, platform.Result{}
}

// ChargeInput is the pricing input for one charge line.
type ChargeInput struct {
	BusinessKey string
	RequestID   string
	AttemptNo   int
	Snapshot    domain.PriceSnapshot
}

// ChargeKey derives a stable businessKey for a request attempt.
func ChargeKey(requestID string, attemptNo int) string {
	return fmt.Sprintf("charge:%s:%d", requestID, attemptNo)
}

// ReverseCharge posts a negative 冲正 referencing the original line and NOT
// changing the original price (R5 §3.2.5 负向冲正引用原行、不改原价).
func (s *Service) ReverseCharge(ctx context.Context, businessKey, reason string) (domain.Charge, error) {
	var out domain.Charge
	_, err := s.db.CommitM3(ctx, platform.Operation{}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		idx := -1
		for i := range st.Charges {
			if st.Charges[i].BusinessKey == businessKey {
				idx = i
				break
			}
		}
		if idx < 0 {
			return platform.Result{}, errors.New("charge not found")
		}
		orig := st.Charges[idx]
		revBusinessKey := businessKey + ":reverse:" + fmt.Sprint(len(st.Charges))
		reversed := orig
		reversed.ID = auth.RandomID("chg")
		reversed.Metadata.Revision = 1
		reversed.BusinessKey = revBusinessKey
		reversed.Amount = negDec(orig.Amount)
		reversed.RoundingDebit = negDec(orig.RoundingDebit)
		reversed.ReversedRef = orig.BusinessKey
		reversed.Status = "reversed"
		reversed.CreatedAt = s.now()
		reversed.UpdatedAt = s.now()
		reversed.Metadata.ActorID = reason
		st.Charges = append(st.Charges, reversed)
		out = reversed
		return platform.Result{}, nil
	})
	return out, err
}

// Settle is the unified gateway chain: meter usage → price → post charge →
// debit the account. Usage with source=pending is 挂账 (recorded, not charged,
// not debited) and returns Pending=true so the gateway can reconcile later.
// A replay of an already-settled request returns its charge without re-debiting.
type SettleInput struct {
	RequestID string
	AttemptNo int
	AccountID string
	UsageKey  string
	Usage     domain.Usage
	Pricing   platform.PricingInput
}

type SettleResult struct {
	Charge  domain.Charge
	Pending bool // unknown usage 挂账 (source=pending)
}

func (s *Service) Settle(ctx context.Context, in SettleInput) (SettleResult, error) {
	var res SettleResult
	src := in.Usage.Source
	if src == "" {
		src = SourceEstimated
	}
	usage, err := s.RecordUsage(ctx, UsageInput{
		UsageKey: in.UsageKey, RequestID: in.RequestID, AttemptNo: in.AttemptNo,
		InputTokens: in.Usage.InputTokens, CachedTokens: in.Usage.CachedTokens,
		HitTokens: in.Usage.HitTokens, MissTokens: in.Usage.MissTokens,
		OutputTokens: in.Usage.OutputTokens, Source: src,
	})
	if err != nil {
		return res, err
	}
	if src == SourcePending {
		res.Pending = true
		return res, nil
	}
	if s.pricer == nil {
		return res, errors.New("pricer not wired")
	}
	snap, err := s.pricer.Price(ctx, in.Pricing)
	if err != nil {
		return res, err
	}
	charge, err := s.PostCharge(ctx, ChargeInput{RequestID: in.RequestID, AttemptNo: in.AttemptNo, Snapshot: snap})
	if err != nil {
		return res, err
	}
	res.Charge = charge
	_ = usage
	if s.accountant != nil && in.AccountID != "" {
		if err := s.accountant.Debit(ctx, platform.DebitInput{AccountID: in.AccountID, ChargeID: charge.BusinessKey, Amount: charge.Amount, RequestID: in.RequestID}); err != nil {
			return res, err
		}
	}
	return res, nil
}

// sumSnapshot sums the segment amounts exactly and rounds each line to the
// snapshot precision, returning (rounded amount, rounding debit 尾差).
func sumSnapshot(snap domain.PriceSnapshot) (amount, rounding string) {
	prec := snap.Precision
	if prec <= 0 {
		prec = 2
	}
	total := new(big.Rat)
	for _, seg := range snap.Segments {
		r, ok := new(big.Rat).SetString(seg.Amount)
		if !ok {
			r = new(big.Rat)
		}
		total.Add(total, r)
	}
	rounded := roundHalfUp(total, prec)
	// rounding debit = rounded − exact (signed tail difference)
	fmtRounded, _ := new(big.Rat).SetString(rounded)
	debit := new(big.Rat).Sub(fmtRounded, total)
	return rounded, ratDec(debit)
}

func roundHalfUp(r *big.Rat, prec int) string {
	ten := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(prec)), nil)
	num := new(big.Int).Set(r.Num())
	den := new(big.Int).Set(r.Denom())
	neg := num.Sign() < 0
	num.Abs(num)
	q, rem := new(big.Int).QuoRem(new(big.Int).Mul(num, ten), den, new(big.Int))
	if new(big.Int).Mul(rem, big.NewInt(2)).Cmp(den) >= 0 {
		q.Add(q, big.NewInt(1))
	}
	s := q.String()
	if prec > 0 {
		for len(s) <= prec {
			s = "0" + s
		}
		s = s[:len(s)-prec] + "." + s[len(s)-prec:]
	}
	if neg && q.Sign() != 0 {
		s = "-" + s
	}
	return s
}

func negDec(s string) string {
	if s == "" || s == "0" {
		return "0"
	}
	if strings.HasPrefix(s, "-") {
		return strings.TrimPrefix(s, "-")
	}
	return "-" + s
}

func ratDec(r *big.Rat) string {
	s := r.FloatString(40)
	s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	if s == "" || s == "-" {
		return "0"
	}
	return s
}

func event(payload any, typ, aggregateID string, rev uint64, now, traceID string) platform.Event {
	raw := jsonMarshal(payload)
	return platform.Event{
		EventID: newTrace() + "-evt", Type: typ, SchemaVersion: platform.SchemaVersion,
		FactoryID: domain.DefaultFactoryID, AggregateID: aggregateID, Revision: rev,
		OccurredAt: now, TraceID: traceID, Payload: raw,
	}
}

func nowUTC() string { return timeNow().Format("2006-01-02T15:04:05Z") }

func timeNow() time.Time { return time.Now().UTC() }

func newTrace() string { return auth.RandomID("trace") }

func jsonMarshal(v any) []byte {
	b, _ := json.Marshal(v)
	if b == nil {
		return []byte("{}")
	}
	return b
}
