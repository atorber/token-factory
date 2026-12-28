// Package accounts implements the M3-F account track (T19): three-channel
// accounts (open recharge balance / internal cost-center / enterprise monthly
// settlement), immutable ledger, holds/debits/releases, accounting-currency
// reconciliation and the /api/v2 account surface. Hold/Debit/Release are the
// only account write entrypoints on the data-plane hot path (platform.Accountant).
package accounts

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

var _ platform.Accountant = (*Service)(nil)

// Sentinels for the data-plane write entrypoints (mapped to 402/409/403 in HTTP).
var (
	ErrAccountNotFound    = errors.New("ACCOUNT_NOT_FOUND")
	ErrAccountSuspended   = errors.New("ACCOUNT_SUSPENDED")
	ErrInsufficientFunds  = errors.New("INSUFFICIENT_FUNDS") // 余额/信用不足
	ErrInsufficientBudget = errors.New("INSUFFICIENT_BUDGET")
)

// Channel constants (T19 三渠道).
const (
	ChannelOpen       = "open"
	ChannelInternal   = "internal"
	ChannelEnterprise = "enterprise"
)

// Ledger kinds (T19 账本).
const (
	kindRecharge = "recharge"
	kindHold     = "hold"
	kindDebit    = "debit"
	kindRelease  = "release"
	kindReverse  = "reverse"
	kindRefund   = "refund"
)

// Service is the M3-F accounts vertical slice.
type Service struct {
	db      platform.M3Store
	authz   platform.Authorizer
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
		return claims.UserID, true
	})
}

// WithClock fixes the service clock (UTC) for deterministic timestamps.
func WithClock(fn func() time.Time) Option { return func(s *Service) { s.clock = fn } }

// New constructs the accounts service. db must satisfy platform.M3Store
// (*store.Store), auth platform.Authorizer (identity.Service).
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
func (s *Service) nowStr() string { return s.now().Format(time.RFC3339) }

func extractBearerToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return r.URL.Query().Get("token")
}

// ---- platform.Accountant (data-plane hot path) ----

// Hold pre-holds an amount against the account available funds (预算/余额/信用).
// Replay-safe: a second Hold with the same RequestID is a no-op.
func (s *Service) Hold(ctx context.Context, in platform.HoldInput) error {
	_, err := s.db.CommitM3(ctx, operation("account-hold", in.RequestID, in), func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		return platform.Result{}, s.applyHold(st, in)
	})
	return err
}

// Debit settles a held amount into a final debit (扣款) idempotently by ChargeID.
func (s *Service) Debit(ctx context.Context, in platform.DebitInput) error {
	_, err := s.db.CommitM3(ctx, operation("account-debit", in.ChargeID, in), func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		return platform.Result{}, s.applyDebit(st, in)
	})
	return err
}

// Release releases a hold / reverses a pre-hold (冲正) idempotently by RequestID.
func (s *Service) Release(ctx context.Context, in platform.ReleaseInput) error {
	_, err := s.db.CommitM3(ctx, operation("account-release", in.RequestID, in), func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		return platform.Result{}, s.applyRelease(st, in)
	})
	return err
}

// ApplyHold / ApplyDebit / ApplyRelease expose the same state mutations inside
// an existing commit transaction so integration can fold a gateway request's
// Hold/Debit/Release into a combined commit (D1 fewer fsyncs). Idempotency is
// preserved by the underlying ledger businessKey checks.
func (s *Service) ApplyHold(st *domain.M3State, in platform.HoldInput) error {
	return s.applyHold(st, in)
}

func (s *Service) ApplyDebit(st *domain.M3State, in platform.DebitInput) error {
	return s.applyDebit(st, in)
}

func (s *Service) ApplyRelease(st *domain.M3State, in platform.ReleaseInput) error {
	return s.applyRelease(st, in)
}

// applyHold increments hold and decrements available; rejects suspended/insufficient.
func (s *Service) applyHold(st *domain.M3State, in platform.HoldInput) error {
	amt, ok := ratFromDecimal(in.Amount)
	if !ok {
		return fmt.Errorf("invalid amount")
	}
	acc := findAccount(st.Accounts, in.AccountID)
	if acc == nil {
		return ErrAccountNotFound
	}
	if acc.Status != "active" {
		return ErrAccountSuspended
	}
	// idempotency: same request already held.
	for _, e := range st.AccountLedgers {
		if e.BusinessKey == bkey(kindHold, in.RequestID) {
			return nil
		}
	}
	if err := s.checkFunds(*acc, amt); err != nil {
		return err
	}
	now := s.nowStr()
	hold := ratAdd(ratOrZero(acc.Hold), amt)
	acc.Hold = ratDec(hold)
	s.recomputeAvailable(acc)

	entry := domain.AccountLedgerEntry{
		Metadata:    metadataOf(auth.RandomID("lgr"), 1, s.subjectID(), now),
		BusinessKey: bkey(kindHold, in.RequestID),
		AccountID:   acc.ID,
		Channel:     acc.Channel,
		Kind:        kindHold,
		Amount:      ratDec(amt),
		RequestID:   in.RequestID,
		TraceID:     newTrace(),
		Status:      "posted",
	}
	s.prependLedger(st, entry)
	return nil
}

// applyDebit settles the held amount into a final debit; Balance/Budget/Credit
// is consumed and the hold released. Idempotent by ChargeID.
func (s *Service) applyDebit(st *domain.M3State, in platform.DebitInput) error {
	amt, ok := ratFromDecimal(in.Amount)
	if !ok {
		return fmt.Errorf("invalid amount")
	}
	acc := findAccount(st.Accounts, in.AccountID)
	if acc == nil {
		return ErrAccountNotFound
	}
	if acc.Status != "active" {
		return ErrAccountSuspended
	}
	for _, e := range st.AccountLedgers {
		if e.BusinessKey == bkey(kindDebit, in.ChargeID) {
			return nil
		}
	}
	now := s.nowStr()
	hold := ratOrZero(acc.Hold)
	// amount cannot exceed the outstanding hold (or available funds) — guarded by funds check.
	if ratCmp(amt, ratAdd(hold, ratOrZero(acc.Available))) > 0 {
		return ErrInsufficientFunds
	}
	acc.Hold = ratDec(ratMaxZero(ratSub(hold, amt)))
	switch acc.Channel {
	case ChannelOpen:
		if err := requireFunds(acc.Balance, amt); err != nil {
			return err
		}
		acc.Balance = ratDec(ratSub(ratOrZero(acc.Balance), amt))
	case ChannelInternal:
		acc.Budget = ratDec(ratSub(ratOrZero(acc.Budget), amt))
	case ChannelEnterprise:
		if err := requireFunds(acc.Credit, amt); err != nil {
			return err
		}
		acc.Credit = ratDec(ratSub(ratOrZero(acc.Credit), amt))
	}
	s.recomputeAvailable(acc)

	entry := domain.AccountLedgerEntry{
		Metadata:    metadataOf(auth.RandomID("lgr"), 1, s.subjectID(), now),
		BusinessKey: bkey(kindDebit, in.ChargeID),
		AccountID:   acc.ID,
		Channel:     acc.Channel,
		Kind:        kindDebit,
		Amount:      ratDec(ratNeg(amt)),
		RequestID:   in.RequestID,
		ChargeID:    in.ChargeID,
		TraceID:     newTrace(),
		Status:      "posted",
	}
	s.prependLedger(st, entry)
	s.debitEvent(st, entry)
	return nil
}

// applyRelease releases a hold (冲正/释放) back to available. Idempotent by RequestID.
func (s *Service) applyRelease(st *domain.M3State, in platform.ReleaseInput) error {
	amt, ok := ratFromDecimal(in.Amount)
	if !ok {
		return fmt.Errorf("invalid amount")
	}
	acc := findAccount(st.Accounts, in.AccountID)
	if acc == nil {
		return ErrAccountNotFound
	}
	for _, e := range st.AccountLedgers {
		if e.BusinessKey == bkey(kindRelease, in.RequestID) {
			return nil
		}
	}
	now := s.nowStr()
	hold := ratOrZero(acc.Hold)
	if ratCmp(amt, hold) > 0 {
		amt = new(big.Rat).Set(hold) // release at most the outstanding hold
	}
	acc.Hold = ratDec(ratSub(hold, amt))
	s.recomputeAvailable(acc)

	entry := domain.AccountLedgerEntry{
		Metadata:    metadataOf(auth.RandomID("lgr"), 1, s.subjectID(), now),
		BusinessKey: bkey(kindRelease, in.RequestID),
		AccountID:   acc.ID,
		Channel:     acc.Channel,
		Kind:        kindRelease,
		Amount:      ratDec(amt),
		RequestID:   in.RequestID,
		TraceID:     newTrace(),
		Status:      "posted",
	}
	s.prependLedger(st, entry)
	return nil
}

// checkFunds enforces balance/budget/credit availability by channel.
func (s *Service) checkFunds(acc domain.Account, amt *big.Rat) error {
	switch acc.Channel {
	case ChannelOpen:
		return requireFunds(acc.Balance, amt)
	case ChannelInternal:
		budget := ratOrZero(acc.Budget)
		if ratCmp(budget, amt) < 0 {
			return ErrInsufficientBudget
		}
		return nil
	case ChannelEnterprise:
		return requireFunds(acc.Credit, amt)
	}
	return nil
}

func requireFunds(balance string, amt *big.Rat) error {
	bal := ratOrZero(balance)
	if ratCmp(bal, amt) < 0 {
		return ErrInsufficientFunds
	}
	return nil
}

// recomputeAvailable = balanceOrBudgetOrCredit − hold.
func (s *Service) recomputeAvailable(acc *domain.Account) {
	base := acc.Balance
	switch acc.Channel {
	case ChannelInternal:
		base = acc.Budget
	case ChannelEnterprise:
		base = acc.Credit
	}
	avail := ratSub(ratOrZero(base), ratOrZero(acc.Hold))
	if ratIsNeg(avail) {
		avail = ratZero()
	}
	acc.Available = ratDec(avail)
}

func (s *Service) prependLedger(st *domain.M3State, e domain.AccountLedgerEntry) {
	st.AccountLedgers = append([]domain.AccountLedgerEntry{e}, st.AccountLedgers...)
}

func (s *Service) debitEvent(st *domain.M3State, e domain.AccountLedgerEntry) {
	// event emission handled by the HTTP debit path via tx; data-plane keeps it
	// minimal. AccountDebited is emitted on the /debit management endpoint.
	_ = st
}

func (s *Service) subjectID() string { return "" }

func findAccount(accounts []domain.Account, id string) *domain.Account {
	for i := range accounts {
		if accounts[i].ID == id {
			return &accounts[i]
		}
	}
	return nil
}

func bkey(kind, key string) string { return kind + ":" + key }

func ratOrZero(s string) *big.Rat {
	r, _ := ratFromDecimal(s)
	return r
}

func ratMaxZero(r *big.Rat) *big.Rat {
	if ratIsNeg(r) {
		return ratZero()
	}
	return r
}
