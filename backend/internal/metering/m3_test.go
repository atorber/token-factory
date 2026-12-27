package metering

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type fakePricer struct{ snap domain.PriceSnapshot }

func (f *fakePricer) Price(_ context.Context, _ platform.PricingInput) (domain.PriceSnapshot, error) {
	return f.snap, nil
}

type fakeAccountant struct{ debits []platform.DebitInput }

func (f *fakeAccountant) Hold(_ context.Context, _ platform.HoldInput) error { return nil }
func (f *fakeAccountant) Release(_ context.Context, _ platform.ReleaseInput) error {
	return nil
}
func (f *fakeAccountant) Debit(_ context.Context, in platform.DebitInput) error {
	f.debits = append(f.debits, in)
	return nil
}

func m3Store(t *testing.T) (*store.Store, *Service) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := New(st, nil, nil, WithClock(func() time.Time {
		return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC)
	}))
	return st, svc
}

func TestRecordUsageIdempotent(t *testing.T) {
	st, svc := m3Store(t)
	in := UsageInput{UsageKey: "uk-1", RequestID: "req-1", AttemptNo: 1, InputTokens: 100, HitTokens: 20, OutputTokens: 30, Source: "measured"}
	u1, err := svc.RecordUsage(context.Background(), in)
	if err != nil {
		t.Fatalf("RecordUsage: %v", err)
	}
	// replay same usageKey → no duplicate.
	u2, err := svc.RecordUsage(context.Background(), in)
	if err != nil {
		t.Fatalf("RecordUsage replay: %v", err)
	}
	if u1.ID != u2.ID {
		t.Fatalf("replay returned different usage")
	}
	var n int
	st.Read(func(s *store.State) { n = len(s.M3.Usages) })
	if n != 1 {
		t.Fatalf("usages = %d, want 1 (no replay duplicate)", n)
	}
}

func TestSettlePendingUsage(t *testing.T) {
	_, svc := m3Store(t)
	svc.pricer = &fakePricer{}
	acct := &fakeAccountant{}
	svc.accountant = acct
	res, err := svc.Settle(context.Background(), SettleInput{
		RequestID: "req-1", AttemptNo: 1, AccountID: "a1", UsageKey: "uk-p",
		Usage: domain.Usage{InputTokens: 100, OutputTokens: 10, Source: "pending"},
	})
	if err != nil {
		t.Fatalf("Settle: %v", err)
	}
	if !res.Pending {
		t.Fatalf("pending usage should 挂账")
	}
	if len(acct.debits) != 0 {
		t.Fatalf("pending usage must not debit")
	}
}

func TestPostChargeRoundingTail(t *testing.T) {
	st, svc := m3Store(t)
	snap := domain.PriceSnapshot{
		Precision: 2, Currency: "CNY",
		Segments: []domain.ChargeSegment{{Amount: "0.0248"}},
	}
	c, err := svc.PostCharge(context.Background(), ChargeInput{RequestID: "req-1", AttemptNo: 1, Snapshot: snap})
	if err != nil {
		t.Fatalf("PostCharge: %v", err)
	}
	// 0.0248 → 0.02 (half-up 2 decimals); tail debit = 0.02 − 0.0248 = −0.0048.
	if c.Amount != "0.02" || c.RoundingDebit != "-0.0048" {
		t.Fatalf("rounding: amount=%s debit=%s", c.Amount, c.RoundingDebit)
	}
	var posted int
	st.Read(func(s *store.State) { posted = len(s.M3.Charges) })
	if posted != 1 {
		t.Fatalf("charges = %d", posted)
	}
}

func TestReverseChargeKeepsOriginal(t *testing.T) {
	st, svc := m3Store(t)
	snap := domain.PriceSnapshot{Precision: 2, Segments: []domain.ChargeSegment{{Amount: "0.02"}}}
	_, _ = svc.PostCharge(context.Background(), ChargeInput{BusinessKey: "charge:req-1:1", RequestID: "req-1", AttemptNo: 1, Snapshot: snap})
	rev, err := svc.ReverseCharge(context.Background(), "charge:req-1:1", "operator")
	if err != nil {
		t.Fatalf("ReverseCharge: %v", err)
	}
	if rev.Amount != "-0.02" || rev.ReversedRef != "charge:req-1:1" || rev.Status != "reversed" {
		t.Fatalf("reverse = %+v", rev)
	}
	var orig domain.Charge
	st.Read(func(s *store.State) {
		for _, c := range s.M3.Charges {
			if c.BusinessKey == "charge:req-1:1" {
				orig = c
			}
		}
	})
	if orig.Amount != "0.02" || orig.Status == "reversed" {
		t.Fatalf("original charge modified: %+v", orig)
	}
}

func TestFailedAttemptCostPreserved(t *testing.T) {
	st, svc := m3Store(t)
	if err := svc.RecordAttemptCost(context.Background(), AttemptInput{RequestID: "req-1", AttemptNo: 1, Outcome: "failed", Cost: "0.007", FailureReason: "timeout"}); err != nil {
		t.Fatalf("RecordAttemptCost: %v", err)
	}
	var cost string
	st.Read(func(s *store.State) {
		for _, a := range s.M3.Attempts {
			if a.RequestID == "req-1" {
				cost = a.Cost
			}
		}
	})
	if cost != "0.007" {
		t.Fatalf("failed attempt cost = %s, want 0.007", cost)
	}
}

func TestSettleChainDebits(t *testing.T) {
	st, svc := m3Store(t)
	svc.pricer = &fakePricer{snap: domain.PriceSnapshot{Precision: 2, Segments: []domain.ChargeSegment{{Amount: "0.06"}}}}
	acct := &fakeAccountant{}
	svc.accountant = acct
	res, err := svc.Settle(context.Background(), SettleInput{
		RequestID: "req-1", AttemptNo: 1, AccountID: "a1", UsageKey: "uk-1",
		Usage:   domain.Usage{InputTokens: 100, HitTokens: 20, OutputTokens: 30, Source: "measured"},
		Pricing: platform.PricingInput{},
	})
	if err != nil {
		t.Fatalf("Settle: %v", err)
	}
	if res.Pending || res.Charge.Amount != "0.06" {
		t.Fatalf("settle = %+v", res)
	}
	if len(acct.debits) != 1 || acct.debits[0].ChargeID != "charge:req-1:1" || acct.debits[0].Amount != "0.06" {
		t.Fatalf("debits = %+v", acct.debits)
	}
	_ = st
}
