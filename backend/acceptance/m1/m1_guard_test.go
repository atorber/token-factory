//go:build m1

package m1

// Sensitive-field guard contract (M1-CONTRACTS §2.4 / store.guard). Event
// payloads and keyed commit receipts must never carry a bare reserved field name
// (input/output/key/token/prompt/content/messages/secret/...) — the store
// rejects the whole commit with ErrSensitive. M1's compound names
// (inputTps/outputTps/hitTps/ioRatio/kvThroughputTps) are the sanctioned way to
// carry those figures, and they must pass.

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// TestM1SensitiveFieldGuardReceipts drives the receipt path: a keyed CommitM1
// whose Result body contains a bare reserved key is rejected; compound names pass.
func TestM1SensitiveFieldGuardReceipts(t *testing.T) {
	st, _ := newM1Store(t)
	cases := []struct {
		name   string
		body   string
		reject bool
	}{
		{"bare-input", `{"input":123}`, true},
		{"bare-output", `{"output":456}`, true},
		{"bare-key", `{"key":"abc"}`, true},
		{"bare-token", `{"token":"tok"}`, true},
		{"bare-prompt", `{"prompt":"hi"}`, true},
		{"bare-content", `{"content":"body"}`, true},
		{"bare-messages", `{"messages":[]}`, true},
		{"bare-secret", `{"secret":"s"}`, true},
		{"secret-pattern-value", `{"note":"sk-abcdefghijklmnop"}`, true},
		{"bearer-value", `{"note":"authorization: bearer xyz123"}`, true},
		{"compound-inputTps", `{"inputTps":100}`, false},
		{"compound-outputTps", `{"outputTps":20}`, false},
		{"compound-hitTps", `{"hitTps":60}`, false},
		{"compound-ioRatio", `{"ioRatio":"5:1"}`, false},
		{"compound-kvThroughputTps", `{"kvThroughputTps":300}`, false},
		{"compound-targetHitRatio", `{"targetHitRatio":"0.7"}`, false},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			op := platform.Operation{Scope: "qa/m1/guard/receipt", Key: keyFor(t, i), PayloadDigest: "d"}
			_, err := st.CommitM1(context.Background(), op, func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
				return platform.Result{Status: 201, Body: json.RawMessage(tc.body)}, nil
			})
			if tc.reject {
				if !errors.Is(err, store.ErrSensitive) {
					t.Fatalf("body %s: err=%v, want ErrSensitive", tc.body, err)
				}
			} else if err != nil {
				t.Fatalf("body %s: err=%v, want nil (compound names pass)", tc.body, err)
			}
		})
	}
}

// TestM1SensitiveFieldGuardEvents drives the event path via tx.Emit: a payload
// with a bare reserved key is rejected, compound names pass.
func TestM1SensitiveFieldGuardEvents(t *testing.T) {
	st, _ := newM1Store(t)

	// reject: bare "input"/"output"/"token"/"prompt" in event payload.
	rejects := []map[string]any{
		{"demandId": "d1", "input": 5},
		{"demandId": "d1", "output": 5},
		{"demandId": "d1", "token": "x"},
		{"demandId": "d1", "prompt": "p"},
		{"demandId": "d1", "content": "c"},
		{"demandId": "d1", "key": "k"},
	}
	for i, payload := range rejects {
		ev := m1Event("evt-rej", "M1Rejected", "agg-rej", payload)
		op := platform.Operation{Scope: "qa/m1/guard/event-rej", Key: keyFor(t, 100+i), PayloadDigest: "d"}
		_, err := st.CommitM1(context.Background(), op, func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
			tx.Emit(ev)
			return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
		})
		if !errors.Is(err, store.ErrSensitive) {
			t.Fatalf("payload %v: err=%v, want ErrSensitive", payload, err)
		}
	}

	// accept: compound names (this mirrors the contract's DeliveryAccepted payload).
	accept := map[string]any{"demandId": "d1", "acceptedCards": 4, "remainingCards": 0}
	ev := m1Event("evt-ok", "DeliveryAccepted", "agg-ok", accept)
	op := platform.Operation{Scope: "qa/m1/guard/event-ok", Key: "event-ok", PayloadDigest: "d"}
	if _, err := st.CommitM1(context.Background(), op, func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
		tx.Emit(ev)
		m.Deliveries = append(m.Deliveries, domain.Delivery{Metadata: m1Meta("d1", 1), DemandID: "d1", AcceptedCards: 4, Status: "partiallyAccepted"})
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); err != nil {
		t.Fatalf("compound event payload: err=%v, want nil", err)
	}
}

// TestM1SensitiveFieldGuardOperation verifies the operation metadata guard: a
// payload digest carrying a credential-like pattern is rejected up front.
func TestM1SensitiveFieldGuardOperation(t *testing.T) {
	st, _ := newM1Store(t)

	op := platform.Operation{Scope: "qa/m1/guard/op", Key: "op-1", PayloadDigest: "sk-abcdefghijklmnop"}
	if _, err := st.CommitM1(context.Background(), op, func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); !errors.Is(err, store.ErrSensitive) {
		t.Fatalf("credential-like payload digest: err=%v, want ErrSensitive", err)
	}

	// A clean digest is accepted.
	ok := platform.Operation{Scope: "qa/m1/guard/op", Key: "op-2", PayloadDigest: "sha256:deadbeef"}
	if _, err := st.CommitM1(context.Background(), ok, func(m *domain.M1State, tx platform.Tx) (platform.Result, error) {
		m.Offers = append(m.Offers, domain.Offer{Provider: "mock", ExternalID: "ext-op", Machine: "A100", Cards: 1})
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); err != nil {
		t.Fatalf("clean payload digest: err=%v, want nil", err)
	}
}
