// Package clusters is the V2.1 phase-C 集群 vertical slice: it owns compute
// clusters, cluster members, cluster resource groups, group device membership and
// Placement (the unique physical allocation entrypoint), per 05-architecture §1
// write-scope table. It is the only writer of ComputeCluster/ClusterMember/
// ClusterGroup/GroupDevice/Placement.
//
// Design boundaries (A-CONTRACTS §4):
//   - clusters does not touch store.State; it keeps a single-writer in-memory
//     Store with optional JSON snapshot for crash/restart simulation (V21-08).
//     It never reads or writes data/.
//   - The ClusterAdapter models Kubernetes (create/join/cordon/drain/leave/
//     upgrade/inspect) with fault injection; every fabric/topology identifier is
//     virtual. The node/device inventory is a minimal registry that the B track
//     (inventory) will supply in integration; the C slice seeds it directly.
//   - The legacy compute.Provider.AllocateDeployment write path is rejected (see
//     package compute): switched scope must not independently deduct cards.
package clusters
