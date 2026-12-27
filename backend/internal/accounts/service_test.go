package accounts

import (
	"context"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

func acctStore(t *testing.T) (*store.Store, *Service) {
	t.Helper()
	st, err := store.Open(joinTemp(t), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := New(st, &fakeAuthz{}, WithClock(func() time.Time { return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC) }))
	return st, svc
}

func seedAcct(t *testing.T, st *store.Store, a domain.Account) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.M3.Accounts = append(s.M3.Accounts, a)
		return nil
	}); err != nil {
		t.Fatalf("seed: %v", err)
	}
}

func acctOf(t *testing.T, st *store.Store, id string) domain.Account {
	t.Helper()
	var out domain.Account
	st.Read(func(s *store.State) { out = *findAccount(s.M3.Accounts, id) })
	return out
}

func TestHoldDebitReleaseOpen(t *testing.T) {
	st, svc := acctStore(t)
	seedAcct(t, st, domain.Account{Metadata: domain.Metadata{ID: "a1", Revision: 1}, Channel: "open", Balance: "100", Hold: "0", Available: "100", Status: "active"})

	if err := svc.Hold(context.Background(), platform.HoldInput{AccountID: "a1", Amount: "30", RequestID: "req-1"}); err != nil {
		t.Fatalf("Hold: %v", err)
	}
	a := acctOf(t, st, "a1")
	if a.Hold != "30" || a.Available != "70" {
		t.Fatalf("after hold: hold=%s avail=%s", a.Hold, a.Available)
	}

	if err := svc.Debit(context.Background(), platform.DebitInput{AccountID: "a1", ChargeID: "chg-1", Amount: "30", RequestID: "req-1"}); err != nil {
		t.Fatalf("Debit: %v", err)
	}
	a = acctOf(t, st, "a1")
	if a.Balance != "70" || a.Hold != "0" || a.Available != "70" {
		t.Fatalf("after debit: bal=%s hold=%s avail=%s", a.Balance, a.Hold, a.Available)
	}

	if err := svc.Hold(context.Background(), platform.HoldInput{AccountID: "a1", Amount: "20", RequestID: "req-2"}); err != nil {
		t.Fatalf("Hold2: %v", err)
	}
	if err := svc.Release(context.Background(), platform.ReleaseInput{AccountID: "a1", Amount: "20", RequestID: "req-2"}); err != nil {
		t.Fatalf("Release: %v", err)
	}
	a = acctOf(t, st, "a1")
	if a.Hold != "0" || a.Available != "70" {
		t.Fatalf("after release: hold=%s avail=%s", a.Hold, a.Available)
	}
}

func TestHoldInsufficientAndSuspended(t *testing.T) {
	st, svc := acctStore(t)
	seedAcct(t, st, domain.Account{Metadata: domain.Metadata{ID: "a1"}, Channel: "open", Balance: "10", Hold: "0", Available: "10", Status: "active"})
	if err := svc.Hold(context.Background(), platform.HoldInput{AccountID: "a1", Amount: "11", RequestID: "r1"}); err != ErrInsufficientFunds {
		t.Fatalf("want ErrInsufficientFunds, got %v", err)
	}
	st.Mutate(func(s *store.State) error { s.M3.Accounts[0].Status = "suspended"; return nil })
	if err := svc.Hold(context.Background(), platform.HoldInput{AccountID: "a1", Amount: "1", RequestID: "r2"}); err != ErrAccountSuspended {
		t.Fatalf("want ErrAccountSuspended, got %v", err)
	}
}

func TestBudgetInsufficientInternal(t *testing.T) {
	st, svc := acctStore(t)
	seedAcct(t, st, domain.Account{Metadata: domain.Metadata{ID: "c1"}, Channel: "internal", Budget: "50", Hold: "0", Available: "50", Status: "active"})
	if err := svc.Hold(context.Background(), platform.HoldInput{AccountID: "c1", Amount: "51", RequestID: "r1"}); err != ErrInsufficientBudget {
		t.Fatalf("want ErrInsufficientBudget, got %v", err)
	}
}

func TestHoldIdempotent(t *testing.T) {
	st, svc := acctStore(t)
	seedAcct(t, st, domain.Account{Metadata: domain.Metadata{ID: "a1"}, Channel: "open", Balance: "100", Hold: "0", Available: "100", Status: "active"})
	_ = svc.Hold(context.Background(), platform.HoldInput{AccountID: "a1", Amount: "30", RequestID: "req-1"})
	_ = svc.Hold(context.Background(), platform.HoldInput{AccountID: "a1", Amount: "30", RequestID: "req-1"})
	a := acctOf(t, st, "a1")
	if a.Hold != "30" {
		t.Fatalf("double hold not idempotent: hold=%s", a.Hold)
	}
	var entries int
	st.Read(func(s *store.State) {
		for _, e := range s.M3.AccountLedgers {
			if e.AccountID == "a1" {
				entries++
			}
		}
	})
	if entries != 1 {
		t.Fatalf("ledger entries = %d, want 1", entries)
	}
}
