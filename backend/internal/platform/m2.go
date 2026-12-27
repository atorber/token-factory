package platform

import (
	"context"

	"token-factory/internal/domain"
)

// ============ M2 persistence surface ============
//
// M2 tracks (commerce / planning) depend on this interface instead of importing
// store directly, so the modules stay decoupled from the single-writer
// persistence layer (05 §1: 按模块定义仓储与事务接口). Integration supplies
// *store.Store, which satisfies M2Store once the M2 collection accessors are
// wired (ReadM2/CommitM2).
//
// M2 introduces no new external adapter: quote/price use pure functions, the
// capacity ledger is internal to planning, and low-hit stress reads M1
// baselines/offers through platform.M1Store (see M2-CONTRACTS.md §7 for the
// cross-module wiring).

// M2Store is the persistence capability M2 modules wire against. ReadM2 hands
// out a committed copy of the M2 collections; CommitM2 runs a business command
// against the M2 slice of the next state under the single writer, with the same
// idempotency, event and receipt semantics as platform.Transactions.Commit.
type M2Store interface {
	ReadM2(func(domain.M2State))
	CommitM2(context.Context, Operation, func(*domain.M2State, Tx) (Result, error)) (Result, error)
}
