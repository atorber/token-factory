package store

import (
	"errors"
	"testing"

	"token-factory/internal/platform"
)

func TestLocalDeliveryQueueRecovery(t *testing.T) {
	path := dataPath(t)
	st := openTest(t, path, nil)
	_, err := st.Commit(t.Context(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
		tx.Emit(event(1))
		return platform.Result{}, nil
	})
	must(t, err)
	key := platform.Inbox{Consumer: "test", EventID: "1"}
	for range 2 {
		if err := st.Deliver(t.Context(), key, func(platform.Tx, platform.Event) error { return errors.New("consumer failed") }, nil); err == nil {
			t.Fatal("failure not propagated")
		}
	}
	must(t, st.Close())
	st = openTest(t, path, nil)
	failures := st.current().DeliveryFailures
	if len(failures) != 1 || failures[0] != key {
		t.Fatal("exception queue lost or duplicated")
	}
	must(t, st.Deliver(t.Context(), key, func(platform.Tx, platform.Event) error { return nil }, nil))
	pending, err := st.Pending(1)
	must(t, err)
	if len(st.current().DeliveryFailures) != 0 || len(pending) != 0 {
		t.Fatal("retry did not clear pending items")
	}
}
