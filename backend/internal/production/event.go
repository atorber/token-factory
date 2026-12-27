package production

import (
	"encoding/json"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// emitEvent builds and records an M1 line event against the transaction. The
// aggregate is the line; revision must be the line's monotonic revision.
// Payloads only use §2.4-safe field names (revisionId, topology, groups, reason…).
func emitEvent(tx platform.Tx, typ, aggregateID string, revision uint64, occurredAt, traceID string, payload any) {
	tx.Emit(platform.Event{
		EventID:       auth.RandomID("evt"),
		Type:          typ,
		SchemaVersion: platform.SchemaVersion,
		FactoryID:     domain.DefaultFactoryID,
		TenantID:      "",
		AggregateID:   aggregateID,
		Revision:      revision,
		OccurredAt:    occurredAt,
		TraceID:       traceID,
		Payload:       marshalBody(payload),
	})
}

// appendAudit records an M1 write audit entry into the identity state carried
// by the same transaction (write audit is committed with the business change).
// before/after must only contain §2.4-safe field names; callers pass small
// redacted diffs, never raw requests with prompt/output/customer price data.
func appendAudit(st *domain.IdentityState, action, targetID, actorID, reason, traceID, occurredAt string, before, after any) {
	b, _ := json.Marshal(before)
	a, _ := json.Marshal(after)
	st.Audits = append([]domain.AuditEntry{{
		Metadata: domain.Metadata{
			ID:        auth.RandomID("aud"),
			FactoryID: domain.DefaultFactoryID,
			Revision:  1,
			CreatedAt: occurredAt,
			UpdatedAt: occurredAt,
			ActorID:   actorID,
		},
		Action:   action,
		TargetID: targetID,
		Before:   b,
		After:    a,
		Reason:   reason,
		TraceID:  traceID,
	}}, st.Audits...)
	if len(st.Audits) > 1000 {
		st.Audits = st.Audits[:1000]
	}
}