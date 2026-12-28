package store

import (
	"context"
	"encoding/json"

	"token-factory/internal/platform"
)

// CState is the V2.1 phase-C aggregate image (舰队接管 / 集群与资源组与物理分配).
// Each field is the raw JSON of one C collection image; the owning module
// (fleet / clusters) is solely responsible for encode/decode via its persist
// adapter. ReadC hands a copy for reads; CommitC hands a copy whose fields may
// be reassigned and writes them back into the transaction-local State before
// publish.
type CState struct {
	Fleet        json.RawMessage
	ClusterState json.RawMessage
}

// ReadC hands a copy of the two C collection images to fn under the store read
// lock. The raw messages are cloned so the caller can decode them without racing
// a subsequent commit.
func (s *Store) ReadC(fn func(CState)) {
	s.Read(func(st *State) {
		fn(CState{
			Fleet:        append(json.RawMessage(nil), st.Fleet...),
			ClusterState: append(json.RawMessage(nil), st.ClusterState...),
		})
	})
}

// CommitC runs a C business command against the two C collection images under
// the single writer, sharing the idempotency/receipt/event/audit semantics of
// CommitState. The callback receives a CState view; reassigning a field
// (e.g. cs.Fleet = raw) writes it back into the transaction-local copy that
// CommitState publishes, so a failed callback or an invalid event leaves no
// partial occupation. A zero Operation is un-keyed (no idempotency receipt).
func (s *Store) CommitC(ctx context.Context, op platform.Operation, fn func(*CState, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return s.CommitState(ctx, op, func(st *State, tx platform.Tx) (platform.Result, error) {
		cs := &CState{
			Fleet:        st.Fleet,
			ClusterState: st.ClusterState,
		}
		result, err := fn(cs, tx)
		if err != nil {
			return result, err
		}
		st.Fleet = cs.Fleet
		st.ClusterState = cs.ClusterState
		return result, nil
	})
}