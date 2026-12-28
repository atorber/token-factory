package platform

import (
	"context"

	"token-factory/internal/domain"
)

// ============ M4 persistence surface ============
//
// M4 tracks (billing / costing / analytics) depend on this interface instead of
// importing store directly, so the modules stay decoupled from the single-writer
// persistence layer (05 §1: 按模块定义仓储与事务接口). Integration supplies
// *store.Store, which satisfies M4Store once the M4 accessors are wired
// (ReadM4/CommitM4).

// M4Store is the persistence capability M4 modules wire against. ReadM4 hands
// out a committed copy of the M4 collections; CommitM4 runs a business command
// against the M4 slice of the next state under the single writer, with the same
// idempotency, event and receipt semantics as platform.Transactions.Commit.
//
// M4 modules read M3 usage/charge/account/ledger, M2 contract/serviceItem/floorGroup
// and M1 supply charges/delivery/allocation/offer as *inputs* through the existing
// platform.M1Store / M2Store / M3Store seams — M4 owns no cross-module write.
type M4Store interface {
	ReadM4(func(domain.M4State))
	CommitM4(context.Context, Operation, func(*domain.M4State, Tx) (Result, error)) (Result, error)
}

// ============ M4 write-path seam ============
//
// Bill close, cost import/allocate and profit posting are write-heavy but
// period-bound jobs. They still commit through M4Commiter rather than store
// directly so integration can reuse the M3-W delta/group-commit path (增量日志/
// delta 提交/组提交) and keep the M3-W delta/compaction baseline intact
// (M4-CONTRACTS.md §7). Both the reference full-image implementation and any
// delta/group implementation MUST preserve idempotent receipt, event and audit
// semantics and never reorder a committed prefix.

// M4Command is one pending M4 business command to be applied under the writer.
type M4Command struct {
	Operation Operation
	Apply     func(*domain.M4State, Tx) (Result, error)
}

// M4Commiter groups/streams M4 commits. The reference implementation forwards
// each command to M4Store.CommitM4 (full-image); a delta/group implementation
// may batch many commands into one journal append.
type M4Commiter interface {
	Commit(ctx context.Context, cmds []M4Command) ([]Result, error)
}

// ============ M4 module mount points ============
//
// Constructor signatures (frozen by M4-CONTRACTS.md §7, implemented by the
// tracks; integration assembles them in cmd/server/main.go):
//
//   billing.New(db platform.M4Store, auth platform.Authorizer, m1 platform.M1Store,
//     m2 platform.M2Store, m3 platform.M3Store, ...) *billing.Service
//   costing.New(db platform.M4Store, auth platform.Authorizer, m1 platform.M1Store,
//     m3 platform.M3Store, ...) *costing.Service
//   analytics.New(db platform.M4Store, auth platform.Authorizer, ...) *analytics.Service
//
// Each *Service implements Register(*http.ServeMux) (i.e. platform.RegisterRoutes)
// and mounts its frozen /api/v2 routes. The M4 write path MUST funnel through
// platform.M4Commiter.Commit (or the equivalent store.CommitM4) — never a direct
// bulk mutation — so M3-W delta/compaction and the idempotency hash index stay
// the single-writer baseline.
