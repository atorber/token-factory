// Package fleet is the V2.1 phase-C 接管 vertical slice: it owns the node
// takeover generation, Agent bindings, operation tasks/steps and external
// receipts (05-architecture §1 write-scope table: "fleet | 接管代次、Agent 绑定、
// 任务、步骤与回执"). It is the only writer of AgentBinding and Operation state.
//
// Design boundaries (docs/v2.1/contracts/A-CONTRACTS.md §4):
//   - fleet does not touch store.State; it keeps its own single-writer in-memory
//     Store with an optional JSON snapshot for crash/restart simulation. It never
//     reads or writes the repository data/ directory.
//   - All external contact is virtual: BootstrapAdapter models SSH (connection
//     check / host identity / install / register bootstrap) with fault injection,
//     AgentTransport models the outbound agent channel (register / renew /
//     heartbeat / pull whitelist tasks / report results), OperationsAdapter models
//     an external ops platform and is OFF by default (unconfigured =>
//     ADAPTER_UNAVAILABLE). No real SSH machine, kubeconfig or credential is ever
//     touched; host fingerprints and cert refs are virtual identifiers.
//
// Sensitive-data rule (v21/doc.go): JSON event/receipt field names must be
// composite — never bare input/output/key/token/prompt/content/messages/secret/
// credential. fleet uses compound names (hostFingerprint, certRef, credentialRef).
package fleet
