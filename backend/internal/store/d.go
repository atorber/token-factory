package store

import (
	"context"
	"encoding/json"

	"token-factory/internal/platform"
)

// DState is the V2.1 phase-D aggregate image (服务绑定 / 供给资格 / 产线选址 /
// 尝试归属). Each field is the raw JSON of one D collection; the owning module
// (routing / quality / production) is solely responsible for encode/decode via
// the dstore adapter. ReadD hands a copy for reads; CommitD hands a copy whose
// fields may be reassigned and writes them back into the transaction-local State
// before publish.
type DState struct {
	ServiceBindings     json.RawMessage
	SupplyEligibilities json.RawMessage
	LinePlacements      json.RawMessage
	AttemptAttributions json.RawMessage
}

// ReadD hands a copy of the D collections to fn under the store read lock.
// The raw messages are cloned so the caller can decode them without racing a
// subsequent commit.
func (s *Store) ReadD(fn func(DState)) {
	s.Read(func(st *State) {
		fn(DState{
			ServiceBindings:     append(json.RawMessage(nil), st.ServiceBindings...),
			SupplyEligibilities: append(json.RawMessage(nil), st.SupplyEligibilities...),
			LinePlacements:      append(json.RawMessage(nil), st.LinePlacements...),
			AttemptAttributions: append(json.RawMessage(nil), st.AttemptAttributions...),
		})
	})
}

// CommitD runs a D business command against the D collections under the
// single writer, sharing the idempotency/receipt/event/audit semantics of
// CommitState. The callback receives a DState view; reassigning a field
// (e.g. ds.ServiceBindings = raw) writes it back into the transaction-local copy
// that CommitState publishes, so a failed callback or an invalid event leaves no
// partial occupation.
func (s *Store) CommitD(ctx context.Context, op platform.Operation, fn func(*DState, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return s.CommitState(ctx, op, func(st *State, tx platform.Tx) (platform.Result, error) {
		ds := &DState{
			ServiceBindings:     st.ServiceBindings,
			SupplyEligibilities: st.SupplyEligibilities,
			LinePlacements:      st.LinePlacements,
			AttemptAttributions: st.AttemptAttributions,
		}
		result, err := fn(ds, tx)
		if err != nil {
			return result, err
		}
		st.ServiceBindings = ds.ServiceBindings
		st.SupplyEligibilities = ds.SupplyEligibilities
		st.LinePlacements = ds.LinePlacements
		st.AttemptAttributions = ds.AttemptAttributions
		return result, nil
	})
}