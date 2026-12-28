// Package fixtures is the V2.1 QA isolated fixture library. It builds the
// machine-checkable contract-shaped fixtures (R24 48-card factory, identity/
// tenant/cross-center-pool separations, R26 rental-cost, and adapter
// fault-injection configs) that the B–F acceptance tracks reuse to seed their
// isolated stores and drive D3/D4 assertions.
//
// Boundary rules (docs/v2.1/contracts/A-CONTRACTS.md §4 + QA task):
//   - imports ONLY stdlib + token-factory/internal/v21 (frozen pure contract
//     types). No store, no business packages, no platform. This package must
//     never touch data/, real machines, SSH or kubeconfig.
//   - all values are CONTRACT-SHAPED data, not an implementation of business
//     logic. Later tracks translate these structs into their own stores.
//   - every building block is deterministic (no clock, no rand, no I/O) so the
//     self-tests in fixtures_test.go repeatably verify the fixture arithmetic.

package fixtures