package platform

import (
	"context"
	"time"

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

// ============ M2 cross-module capacity contract (commerce → planning) ============
//
// Frozen so commerce and planning can be developed in parallel: commerce
// activates a contract by atomically locking physical capacity through this
// interface, while planning is the sole owner of the capacity write path
// (CapacitySlice/Reservation). The implementor is planning.Service
// (var _ CapacityLocker = (*planning.Service)(nil)); the consumer is
// commerce.Service via WithCapacityLocker.

// CapacityRequest is one windowed capacity-lock request for a contract service
// item (T06/R2: dual-dimension, left-closed right-open window).
type CapacityRequest struct {
	ContractID    string `json:"contractId"`
	ServiceItemID string `json:"serviceItemId"`
	WindowStart   string `json:"windowStart"`
	WindowEnd     string `json:"windowEnd"`
	InputTps      int64  `json:"inputTps"`
	OutputTps     int64  `json:"outputTps"`
}

// CapacityVector is a dual-dimension throughput vector (input/output t/s).
type CapacityVector struct {
	InputTps  int64 `json:"inputTps"`
	OutputTps int64 `json:"outputTps"`
}

// CapacityConflict describes the earliest insufficient window (05 §3
// CAPACITY_CONFLICT example): the required vector, the available vector and the
// shortfall over a half-open [start,end) window. Only the earliest failing
// window is required, with bottleneck/待补量 derivable from shortfall.
type CapacityConflict struct {
	Start     string         `json:"start"`
	End       string         `json:"end"`
	Required  CapacityVector `json:"required"`
	Available CapacityVector `json:"available"`
	Shortfall CapacityVector `json:"shortfall"`
}

// CapacityLocker atomically reserves/releases contract capacity. It is the
// single capacity write entrypoint shared across modules.
//
// Semantics:
//   - Reserve atomically locks ALL requested windows against the passed-in
//     M2 state copy (st); on any conflict or error it returns that conflict/error
//     WITHOUT partial occupation (the caller's Commit callback discards the copy).
//   - The M1 state copy (m1) is read-only input for baselines/offers/capacity
//     snapshots. Reserve/Release do not mutate m1.
//   - Reserve/Release do NOT emit events or write audit; the caller emits
//     ContractActivated/ReservationLocked/CapacityLocked and the audit inside the
//     same Commit callback, using the returned reservations/slice ids.
//   - Release frees every lock under the contract and returns the deleted
//     reservations (slices flipped back to idle).
type CapacityLocker interface {
	Reserve(ctx context.Context, st *domain.M2State, m1 domain.M1State, actorID, reason, traceID string, now time.Time, reqs []CapacityRequest) ([]domain.Reservation, *CapacityConflict, error)
	Release(ctx context.Context, st *domain.M2State, contractID, actorID, reason, traceID string, now time.Time) ([]domain.Reservation, error)
}
