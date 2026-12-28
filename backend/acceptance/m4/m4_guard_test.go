//go:build m4

package m4

// Sensitive-field guard contract (M4-CONTRACTS §2.4 / store.guard). Event
// payloads and keyed commit receipts must never carry a bare reserved field name
// (input/output/key/token/prompt/content/messages/secret/credential/password/...)
// — the store rejects the whole commit with ErrSensitive. M4's sanctioned compound
// names (inputTokens/outputTokens/hitTokens/missTokens/businessKey/itemKey/
// sourceId/requestId/...) are the only way to carry those figures, and they must
// pass. This is the backbone of the cross-cutting 敏感字段守卫 across the billing/
// costing/analytics write paths.

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// TestM4SensitiveFieldGuardReceipts drives the receipt path: a keyed CommitM4
// whose Result body contains a bare reserved key is rejected; compound names pass.
func TestM4SensitiveFieldGuardReceipts(t *testing.T) {
	st, _ := newM4Store(t)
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
		{"compound-missTokens", `{"missTokens":8000}`, false},
		{"compound-businessKey", `{"businessKey":"pay-1"}`, false},
		{"compound-itemKey", `{"itemKey":"floorTopUp:fg1"}`, false},
		{"compound-sourceId", `{"sourceId":"doc-1"}`, false},
		{"compound-requestId", `{"requestId":"req-1"}`, false},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			op := platform.Operation{Scope: "qa/m4/guard/receipt", Key: m4KeyFor(t, i), PayloadDigest: "d"}
			_, err := st.CommitM4(context.Background(), op, func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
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

// TestM4SensitiveFieldGuardEvents drives the event path via tx.Emit: a payload
// with a bare reserved key is rejected, compound names pass.
func TestM4SensitiveFieldGuardEvents(t *testing.T) {
	st, _ := newM4Store(t)

	rejects := []map[string]any{
		{"billId": "b1", "input": 5},
		{"billId": "b1", "output": 5},
		{"billId": "b1", "token": "x"},
		{"billId": "b1", "prompt": "p"},
		{"billId": "b1", "content": "c"},
		{"billId": "b1", "key": "k"},
		{"billId": "b1", "messages": []any{}},
		{"billId": "b1", "secret": "s"},
	}
	for i, payload := range rejects {
		ev := m4Event("evt-rej", "M4Rejected", "agg-rej", payload)
		op := platform.Operation{Scope: "qa/m4/guard/event-rej", Key: m4KeyFor(t, 100+i), PayloadDigest: "d"}
		_, err := st.CommitM4(context.Background(), op, func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
			tx.Emit(ev)
			return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
		})
		if !errors.Is(err, store.ErrSensitive) {
			t.Fatalf("payload %v: err=%v, want ErrSensitive", payload, err)
		}
	}

	// accept: compound names (mirrors the frozen M4 event payloads in §5).
	accept := map[string]any{
		"billId": "b1", "billPeriodId": "bp1", "totalReceivable": "108000",
		"businessKey": "pay-1", "amount": "20000", "sourceId": "doc-1",
	}
	ev := m4Event("evt-ok", "BillClosed", "agg-ok", accept)
	op := platform.Operation{Scope: "qa/m4/guard/event-ok", Key: "event-ok", PayloadDigest: "d"}
	if _, err := st.CommitM4(context.Background(), op, func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
		tx.Emit(ev)
		m.Bills = append(m.Bills, domain.SettlementBill{
			Metadata: m4Meta("b-ok", 1), BillPeriodID: "bp1", ContractID: "c1",
			Channel: "enterprise", TotalReceivable: "108000", Currency: "CNY", Status: "closed",
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); err != nil {
		t.Fatalf("compound event payload: err=%v, want nil", err)
	}
}

// TestM4SensitiveFieldGuardOperation verifies the operation metadata guard: a
// payload digest carrying a credential-like pattern is rejected up front, and a
// clean digest passes.
func TestM4SensitiveFieldGuardOperation(t *testing.T) {
	st, _ := newM4Store(t)

	op := platform.Operation{Scope: "qa/m4/guard/op", Key: "op-1", PayloadDigest: "sk-abcdefghijklmnop"}
	if _, err := st.CommitM4(context.Background(), op, func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); !errors.Is(err, store.ErrSensitive) {
		t.Fatalf("credential-like payload digest: err=%v, want ErrSensitive", err)
	}

	ok := platform.Operation{Scope: "qa/m4/guard/op", Key: "op-2", PayloadDigest: "sha256:deadbeef"}
	if _, err := st.CommitM4(context.Background(), ok, func(m *domain.M4State, tx platform.Tx) (platform.Result, error) {
		m.CostPeriods = append(m.CostPeriods, domain.CostPeriod{
			Metadata: m4Meta("cp-op", 1), Period: "2026-01", Status: "estimated",
		})
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); err != nil {
		t.Fatalf("clean payload digest: err=%v, want nil", err)
	}
}
