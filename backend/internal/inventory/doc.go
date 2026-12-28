// Package inventory implements the V2.1 phase-B vertical slice (06-delivery
// stage B: 中心与节点). It owns the physical supply domain that the frozen
// v21 shared contract (docs/v2.1/contracts/A-CONTRACTS.md) describes:
//
//   - ComputeCenter / Factory(+center attribution) / ComputePool
//   - NodeDelivery (交付批次, providerId/centerId + 清单尾部) / ManagedNode /
//     Device / NodeLease
//   - R21 物理库存五类核算 + 异常清单
//   - 计划外替代机型 (未确认/未认证/认证后重算)
//   - 首次投建向导前两步草稿 (factoryId+draftId, 不存凭据)
//
// It is deliberately self-contained and depends only on the read-only v21
// contract package (for the frozen status/value/error vocabulary) plus the
// shared auth identity bookkeeping. The single-writer persistence contract is
// honoured through a copy-on-write in-memory Store with the same idempotency
// (scope+key+payload-digest), replay and fault-hook semantics as the platform
// store, so an integration layer can later lift this state into the production
// single-writer without changing the business logic.
//
// Ownership note: this package is new (backend/internal/inventory/**) and is one
// of the locations the A-CONTRACTS §4 ownership table grants to the B track. It
// changes no V2.0 surface and touches no frozen package.
package inventory
