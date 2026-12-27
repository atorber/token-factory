package sse

import (
	"encoding/json"
	"sync"
	"time"

	"token-factory/internal/domain"
)

type Event struct {
	Type      string       `json:"type"`
	Timestamp string       `json:"timestamp"`
	Payload   any          `json:"payload"`
	Scope     *ScopeRef    `json:"scope,omitempty"`
}

// ScopeRef carries the tenant/owner boundary of an event so an authorized SSE
// subscriber's per-event filter can drop cross-tenant frames. It is optional;
// existing Publish callers leave it nil.
type ScopeRef struct {
	FactoryID string `json:"factoryId,omitempty"`
	TenantID  string `json:"tenantId,omitempty"`
	ProjectID string `json:"projectId,omitempty"`
}

func ScopeFor(tenantID string) *ScopeRef {
	return &ScopeRef{FactoryID: domain.DefaultFactoryID, TenantID: tenantID}
}

// Broker is an in-process pub/sub hub for SSE real-time updates.
// Later replaceable by Redis Pub/Sub or Kafka without changing callers.
type Broker struct {
	mu          sync.RWMutex
	subscribers map[chan []byte]struct{}
}

func NewBroker() *Broker {
	return &Broker{
		subscribers: make(map[chan []byte]struct{}),
	}
}

func (b *Broker) Subscribe() (<-chan []byte, func()) {
	ch := make(chan []byte, 64)
	b.mu.Lock()
	b.subscribers[ch] = struct{}{}
	b.mu.Unlock()
	unsub := func() {
		b.mu.Lock()
		if _, ok := b.subscribers[ch]; ok {
			delete(b.subscribers, ch)
			close(ch)
		}
		b.mu.Unlock()
	}
	return ch, unsub
}

func (b *Broker) Publish(eventType string, payload any) {
	b.PublishScoped(nil, eventType, payload)
}

// PublishScoped publishes an event carrying its owner scope so authorized
// subscribers can filter by tenant boundary.
func (b *Broker) PublishScoped(scope *ScopeRef, eventType string, payload any) {
	ev := Event{
		Type:      eventType,
		Timestamp: time.Now().Format(time.RFC3339),
		Payload:   payload,
		Scope:     scope,
	}
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	b.mu.RLock()
	for ch := range b.subscribers {
		select {
		case ch <- data:
		default:
			// Drop oldest/slow consumer event rather than blocking producer
		}
	}
	b.mu.RUnlock()
}
