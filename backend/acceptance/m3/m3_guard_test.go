//go:build m3

package m3

// Sensitive-field guard contract (M3-CONTRACTS §2.4 / store.guard). Event
// payloads and keyed commit receipts must never carry a bare reserved field name
// (input/output/key/token/prompt/content/messages/secret/credential/password/...)
// — the store rejects the whole commit with ErrSensitive. M3's sanctioned compound
// names (inputTokens/outputTokens/hitTokens/cachedTokens/missTokens/businessKey/
// usageKey/idempotencyKey/apiKeyId/requestId/...) are the only way to carry those
// figures, and they must pass. This is the backbone of T11 不重复扣费 (usageKey/
// businessKey 幂等键) and the cross-cutting 敏感字段守卫.

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// TestM3SensitiveFieldGuardReceipts drives the receipt path: a keyed CommitM3
// whose Result body contains a bare reserved key is rejected; compound names pass.
func TestM3SensitiveFieldGuardReceipts(t *testing.T) {
	st, _ := newM3Store(t)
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
		{"bare-credential", `{"credential":"c"}`, true},
		{"bare-password", `{"password":"p"}`, true},
		{"bare-apikey", `{"apikey":"ak"}`, true},
		{"bare-authorization", `{"authorization":"Bearer x"}`, true},
		{"bare-completion", `{"completion":"c"}`, true},
		{"bare-responsebody", `{"responseBody":"rb"}`, true},
		{"compound-inputTokens", `{"inputTokens":20000}`, false},
		{"compound-outputTokens", `{"outputTokens":5000}`, false},
		{"compound-hitTokens", `{"hitTokens":12000}`, false},
		{"compound-cachedTokens", `{"cachedTokens":12000}`, false},
		{"compound-missTokens", `{"missTokens":8000}`, false},
		{"compound-businessKey", `{"businessKey":"charge-1"}`, false},
		{"compound-usageKey", `{"usageKey":"usage-1"}`, false},
		{"compound-idempotencyKey", `{"idempotencyKey":"row-1"}`, false},
		{"compound-apiKeyId", `{"apiKeyId":"kid-1"}`, false},
		{"compound-requestId", `{"requestId":"req-1"}`, false},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			op := platform.Operation{Scope: "qa/m3/guard/receipt", Key: m3KeyFor(t, i), PayloadDigest: "d"}
			_, err := st.CommitM3(context.Background(), op, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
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

// TestM3SensitiveFieldGuardEvents drives the event path via tx.Emit: a payload
// with a bare reserved key is rejected, compound names pass.
func TestM3SensitiveFieldGuardEvents(t *testing.T) {
	st, _ := newM3Store(t)

	rejects := []map[string]any{
		{"requestId": "r1", "input": 5},
		{"requestId": "r1", "output": 5},
		{"requestId": "r1", "token": "x"},
		{"requestId": "r1", "prompt": "p"},
		{"requestId": "r1", "content": "c"},
		{"requestId": "r1", "key": "k"},
		{"requestId": "r1", "messages": []any{}},
		{"requestId": "r1", "secret": "s"},
	}
	for i, payload := range rejects {
		ev := m3Event("evt-rej", "M3Rejected", "agg-rej", payload)
		op := platform.Operation{Scope: "qa/m3/guard/event-rej", Key: m3KeyFor(t, 100+i), PayloadDigest: "d"}
		_, err := st.CommitM3(context.Background(), op, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			tx.Emit(ev)
			return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
		})
		if !errors.Is(err, store.ErrSensitive) {
			t.Fatalf("payload %v: err=%v, want ErrSensitive", payload, err)
		}
	}

	// accept: compound names (mirrors the frozen M3 event payloads in §5).
	accept := map[string]any{
		"requestId": "r1", "inputTokens": 20000, "hitTokens": 12000, "outputTokens": 5000,
		"source": "measured", "businessKey": "charge-1", "amount": "0.062",
	}
	ev := m3Event("evt-ok", "UsageRecorded", "agg-ok", accept)
	op := platform.Operation{Scope: "qa/m3/guard/event-ok", Key: "event-ok", PayloadDigest: "d"}
	if _, err := st.CommitM3(context.Background(), op, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
		tx.Emit(ev)
		m.Usages = append(m.Usages, domain.Usage{
			Metadata: m3Meta("u-ok", 1), UsageKey: "u-ok", RequestID: "r1", AttemptNo: 1,
			InputTokens: 20000, CachedTokens: 12000, HitTokens: 12000, OutputTokens: 5000,
			Source: "measured", RecordedAt: m3FixedNow,
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); err != nil {
		t.Fatalf("compound event payload: err=%v, want nil", err)
	}
}

// TestM3SensitiveFieldGuardOperation verifies the operation metadata guard: a
// payload digest carrying a credential-like pattern is rejected up front, and a
// clean digest passes.
func TestM3SensitiveFieldGuardOperation(t *testing.T) {
	st, _ := newM3Store(t)

	op := platform.Operation{Scope: "qa/m3/guard/op", Key: "op-1", PayloadDigest: "sk-abcdefghijklmnop"}
	if _, err := st.CommitM3(context.Background(), op, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); !errors.Is(err, store.ErrSensitive) {
		t.Fatalf("credential-like payload digest: err=%v, want ErrSensitive", err)
	}

	ok := platform.Operation{Scope: "qa/m3/guard/op", Key: "op-2", PayloadDigest: "sha256:deadbeef"}
	if _, err := st.CommitM3(context.Background(), ok, func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
		m.Requests = append(m.Requests, domain.Request{
			Metadata: m3Meta("req-op", 1), RequestID: "req-op", TenantID: "t", ServiceItemID: "si", ProductID: "p", AcceptedAt: m3FixedNow, Status: "accepted",
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); err != nil {
		t.Fatalf("clean payload digest: err=%v, want nil", err)
	}
}
