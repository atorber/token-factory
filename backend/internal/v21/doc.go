// Package v21 is the frozen V2.1 shared-contract baseline (06-delivery phase A:
// 评审与契约). It carries ONLY contract artifacts — type/value constants, error
// codes, event names and JSON-tagged domain-object skeletons — that the B–F
// parallel tracks (中心与节点 / 接管与集群 / 产线与服务 / 经营与核算 / 联验) must
// all build against. It contains no business logic and changes no V2.0 behavior.
//
// Ownership and boundary rules are defined in
// docs/v2.1/contracts/A-CONTRACTS.md §4 (A4 共享文件所有权清单). Any track that
// needs to change what is frozen here must first report back to the integrator
// (总控) instead of editing files in this package.
//
// Field-name constraint (inherited from docs/v2/contracts): the store's
// sensitive-field guard rejects event payloads and commit receipts whose JSON
// field name normalizes to a reserved word (input/output/key/token/prompt/
// content/messages/secret/credential/…). Every JSON tag in this package uses
// composite names (e.g. "inputTps", "deviceUuid"); B–F tracks MUST NOT introduce
// a bare "input"/"output"/"key"/"token"/"prompt"/"content"/"messages" key into an
// event payload or commit receipt.
package v21
