package v21

// API error codes (docs/v2.1/05-architecture.md §4). The first eight are shared
// with the existing M0–M4 frozen surface (planning/helpers.go); the remaining
// seven are the new V2.1 conflict/validation codes. New V2.1 actions adopt POST;
// existing V2.0 endpoints keep their original contract.
const (
	// Shared with the existing surface.
	CodeUnauthenticated     = "UNAUTHENTICATED"
	CodeForbidden           = "FORBIDDEN"
	CodeNotFound            = "NOT_FOUND"
	CodeRevisionConflict    = "REVISION_CONFLICT"
	CodeIdempotencyConflict = "IDEMPOTENCY_CONFLICT"
	CodeInvalidArgument     = "INVALID_ARGUMENT"
	CodeUnavailable         = "UNAVAILABLE"
	CodeCapacityConflict    = "CAPACITY_CONFLICT"

	// V2.1-specific (05-architecture §4 conflict semantics).
	CodeScopeDenied         = "SCOPE_DENIED"         // 403: no target-domain/action permission
	CodeDeviceInUse         = "DEVICE_IN_USE"        // 409: exclusive device/group occupation
	CodeNodeAlreadyJoined   = "NODE_ALREADY_JOINED"  // 409: node already in (another) cluster
	CodeInventoryMismatch   = "INVENTORY_MISMATCH"   // 422: device list / environment mismatch
	CodeProfileIncompatible = "PROFILE_INCOMPATIBLE" // 422: machine/profile/quality not compatible
	CodeStoreUnavailable    = "STORE_UNAVAILABLE"    // 503: cannot reliably accept
	CodeAdapterUnavailable  = "ADAPTER_UNAVAILABLE"  // 503: external adapter unavailable

	// V2.1 supply-version / eligibility (A-stage revision: 评审约束 1/2).
	CodeSupplyVersionStale = "SUPPLY_VERSION_STALE" // 409: previewed supply version expired after a fault/up-version
	CodeNotEligible        = "NOT_ELIGIBLE"         // 422: qualification/maintenance/fault/disabled — not lendable
	CodeSellableZero       = "SELLABLE_ZERO"        // 409: explicit zero sellable, no fallback to historical baseline
)

// HTTP status is intentionally NOT part of the code constant: mapping is the
// caller's concern (403/409/422/503 as in 05-architecture §4). This keeps the
// code string a stable, cross-track contract value.
