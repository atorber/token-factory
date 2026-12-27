package platform

import (
	"context"

	"token-factory/internal/domain"
)

// ============ M1 persistence surface ============
//
// M1 tracks depend on these interfaces instead of importing store directly, so
// the modules stay decoupled from the single-writer persistence layer (05 §1:
// 按模块定义仓储与事务接口). Integration supplies *store.Store, which satisfies
// M1Store once the M1 collection accessors are wired (ReadM1/CommitM1).

// M1Store is the persistence capability M1 modules wire against. ReadM1 hands
// out a committed copy of the M1 collections; CommitM1 runs a business command
// against the M1 slice of the next state under the single writer, with the same
// idempotency, event and receipt semantics as platform.Transactions.Commit.
type M1Store interface {
	ReadM1(func(domain.M1State))
	CommitM1(context.Context, Operation, func(*domain.M1State, Tx) (Result, error)) (Result, error)
}

// ============ Base Compute marketplace (M1-S) ============
//
// Deliberately separate from the legacy compute.Provider so the supply track
// does not depend on legacy allocation methods. The M1-S track extends the
// mock adapter (compute.NewMockProvider or a new marketplace mock) to satisfy
// this interface; a Kubernetes / Resource-Hub adapter may replace it later.
//
// Configurable mock knobs (implemented by M1-S, documented in the contract):
//   - alternative machine offers returned when the primary is unavailable
//   - partial delivery: an offer/demand may be fulfilled in several batches
//   - billing start (billFrom) may lag delivery acceptance

type ComputeMarketplace interface {
	QueryOffers(ctx context.Context, region, machine, from, to string) ([]domain.Offer, error)
	SubmitDemand(ctx context.Context, d *domain.ComputeDemand) (externalDemandID string, err error)
	GetDelivery(ctx context.Context, deliveryID string) (domain.Delivery, error)
	Release(ctx context.Context, deliveryID, reason string) (domain.Delivery, error)
	ListCharges(ctx context.Context, deliveryID string) ([]domain.TrialRentCost, error)
}

// ============ Runtime adapter (M1-P) ============
//
// Abstracts the line lifecycle against the GPU runtime (05 §1 RuntimeAdapter:
// Deploy、Scale、Drain、Inspect、Rollback). The M1-P track supplies a mock
// implementation; a real engine adapter replaces it in later phases.
//
// Configurable mock knobs (implemented by M1-P, documented in the contract):
//   - preheat failure: Deploy may succeed but a later preheat stage reports failing
//   - KV saturation: split-line KV transfer throughput is capped by the mock
//   - D unhealthy: a d-group may report degraded/unhealthy independent of p-groups
//
// Async methods return a task id; task tracking and the 202 query convention are
// defined in docs/v2/contracts/M1-CONTRACTS.md §4.

type RuntimeAdapter interface {
	Deploy(ctx context.Context, spec domain.LineDeploySpec) (taskID string, err error)
	Scale(ctx context.Context, groupID string, targetReplicas int) (taskID string, err error)
	Drain(ctx context.Context, lineID, groupID string) (taskID string, err error)
	Inspect(ctx context.Context, lineID string) (domain.LineRuntimeState, error)
	Rollback(ctx context.Context, lineID, revisionID string) (taskID string, err error)
}
