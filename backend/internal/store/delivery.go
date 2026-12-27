package store

import (
	"bytes"
	"context"
	"errors"
	"slices"
	"time"

	"token-factory/internal/platform"
)

// Deliver handles one local subscription. Fetch missing aggregate revisions
// from the full outbox (including acknowledged events), oldest first.
// apply runs in the consumer transaction. On exhaustion, enqueue runs outside
// the writer and must deduplicate by consumer/event ID. Failed items stay
// pending until a successful retry. Without an external queue, keep just
// the consumer/event key in State and clear it on successful application.
func (s *Store) Deliver(ctx context.Context, in platform.Inbox,
	apply func(platform.Tx, platform.Event) error,
	enqueue func(platform.Inbox, error) error) error {
	s.mu.RLock()
	history := s.image.Outbox
	seen := s.image.Inbox
	s.mu.RUnlock()
	var target platform.Event
	for _, item := range history {
		if item.Event.EventID == in.EventID {
			target = item.Event
			break
		}
	}
	if target.EventID == "" {
		return ErrRevisionGap
	}
	accepted := make(map[string]bool)
	for _, item := range seen {
		if item.Consumer == in.Consumer {
			accepted[item.EventID] = true
		}
	}
	for _, item := range history {
		e := item.Event
		if !sameStream(e, target) || e.Revision > target.Revision || accepted[e.EventID] {
			continue
		}
		key := platform.Inbox{Consumer: in.Consumer, EventID: e.EventID}
		var err error
		for attempt := 0; attempt < 3; attempt++ {
			if attempt > 0 {
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(time.Duration(1<<attempt) * 10 * time.Millisecond):
				}
			}
			_, err = s.CommitState(ctx, platform.Operation{}, func(st *State, tx platform.Tx) (platform.Result, error) {
				if !tx.Accept(key) {
					return platform.Result{}, nil
				}
				copyEvent := e
				copyEvent.Payload = bytes.Clone(e.Payload)
				if err := apply(tx, copyEvent); err != nil {
					return platform.Result{}, err
				}
				st.DeliveryFailures = slices.DeleteFunc(st.DeliveryFailures, func(v platform.Inbox) bool { return v == key })
				return platform.Result{}, nil
			})
			if err == nil {
				break
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
		}
		if err != nil {
			if enqueue == nil {
				// Serialize against a concurrent successful redelivery. Never store
				// application error text or payloads in the exception queue.
				_, queueErr := s.CommitState(ctx, platform.Operation{}, func(st *State, tx platform.Tx) (platform.Result, error) {
					if !slices.Contains(s.image.Inbox, key) && !slices.Contains(st.DeliveryFailures, key) {
						st.DeliveryFailures = append(st.DeliveryFailures, key)
					}
					return platform.Result{}, nil
				})
				return errors.Join(err, queueErr)
			}
			return errors.Join(err, enqueue(key, err))
		}
	}
	_, err := s.Commit(ctx, platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
		tx.Ack(in.EventID)
		return platform.Result{}, nil
	})
	return err
}
