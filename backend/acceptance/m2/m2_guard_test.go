//go:build m2

package m2

// Sensitive-field guard contract (M2-CONTRACTS §2.4 / store.guard). Event
// payloads and keyed commit receipts must never carry a bare reserved field name
// (input/output/key/token/prompt/content/messages/secret/credential/password/...)
// — the store rejects the whole commit with ErrSensitive. M2's compound names
// (inputTps/outputTps/hitTps/ioRatio/missTpsBaseline/missTpsActual/
// lockedInputTps/lockedOutputTps/reservedInputTps/...) are the sanctioned way to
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

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

// TestM2SensitiveFieldGuardReceipts drives the receipt path: a keyed CommitM2
// whose Result body contains a bare reserved key is rejected; compound names pass.
func TestM2SensitiveFieldGuardReceipts(t *testing.T) {
	st, _ := newM2Store(t)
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
		{"secret-pattern-value", `{"note":"sk-abcdefghijklmnop"}`, true},
		{"bearer-value", `{"note":"authorization: bearer xyz123"}`, true},
		{"compound-inputTps", `{"inputTps":50000}`, false},
		{"compound-outputTps", `{"outputTps":10000}`, false},
		{"compound-hitTps", `{"hitTps":35000}`, false},
		{"compound-ioRatio", `{"ioRatio":"5:1"}`, false},
		{"compound-missTpsBaseline", `{"missTpsBaseline":15000}`, false},
		{"compound-missTpsActual", `{"missTpsActual":30000}`, false},
		{"compound-lockedInputTps", `{"lockedInputTps":25000}`, false},
		{"compound-reservedOutputTps", `{"reservedOutputTps":5000}`, false},
		{"compound-targetHitRatio", `{"targetHitRatio":"0.7"}`, false},
		{"compound-derivation", `{"derivation":"independent"}`, false},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			op := platform.Operation{Scope: "qa/m2/guard/receipt", Key: m2KeyFor(t, i), PayloadDigest: "d"}
			_, err := st.CommitM2(context.Background(), op, func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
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

// TestM2SensitiveFieldGuardEvents drives the event path via tx.Emit: a payload
// with a bare reserved key is rejected, compound names pass.
func TestM2SensitiveFieldGuardEvents(t *testing.T) {
	st, _ := newM2Store(t)

	rejects := []map[string]any{
		{"contractId": "c1", "input": 5},
		{"contractId": "c1", "output": 5},
		{"contractId": "c1", "token": "x"},
		{"contractId": "c1", "prompt": "p"},
		{"contractId": "c1", "content": "c"},
		{"contractId": "c1", "key": "k"},
		{"contractId": "c1", "secret": "s"},
	}
	for i, payload := range rejects {
		ev := m2Event("evt-rej", "M2Rejected", "agg-rej", payload)
		op := platform.Operation{Scope: "qa/m2/guard/event-rej", Key: m2KeyFor(t, 100+i), PayloadDigest: "d"}
		_, err := st.CommitM2(context.Background(), op, func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
			tx.Emit(ev)
			return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
		})
		if !errors.Is(err, store.ErrSensitive) {
			t.Fatalf("payload %v: err=%v, want ErrSensitive", payload, err)
		}
	}

	// accept: compound names (mirrors ReservationLocked / LowHitStressRecorded).
	accept := map[string]any{"contractId": "c1", "serviceItemId": "si-1", "windowStart": "2026-12-28T09:00:00Z", "windowEnd": "2026-12-28T18:00:00Z", "lockedInputTps": 25000, "lockedOutputTps": 5000}
	ev := m2Event("evt-ok", "ReservationLocked", "agg-ok", accept)
	op := platform.Operation{Scope: "qa/m2/guard/event-ok", Key: "event-ok", PayloadDigest: "d"}
	if _, err := st.CommitM2(context.Background(), op, func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
		tx.Emit(ev)
		m.Reservations = append(m.Reservations, domain.Reservation{Metadata: m2Meta("r1", 1), ContractID: "c1", ServiceItemID: "si-1", WindowStart: "2026-12-28T09:00:00Z", WindowEnd: "2026-12-28T18:00:00Z", LockedInputTps: 25000, LockedOutputTps: 5000, Status: "locked"})
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); err != nil {
		t.Fatalf("compound event payload: err=%v, want nil", err)
	}
}

// TestM2SensitiveFieldGuardOperation verifies the operation metadata guard: a
// payload digest carrying a credential-like pattern is rejected up front.
func TestM2SensitiveFieldGuardOperation(t *testing.T) {
	st, _ := newM2Store(t)

	op := platform.Operation{Scope: "qa/m2/guard/op", Key: "op-1", PayloadDigest: "sk-abcdefghijklmnop"}
	if _, err := st.CommitM2(context.Background(), op, func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); !errors.Is(err, store.ErrSensitive) {
		t.Fatalf("credential-like payload digest: err=%v, want ErrSensitive", err)
	}

	ok := platform.Operation{Scope: "qa/m2/guard/op", Key: "op-2", PayloadDigest: "sha256:deadbeef"}
	if _, err := st.CommitM2(context.Background(), ok, func(m *domain.M2State, tx platform.Tx) (platform.Result, error) {
		m.Requirements = append(m.Requirements, domain.Requirement{Metadata: m2Meta("req-op", 1), CustomerID: "cust-op", Status: "draft", Source: domain.RequirementInput{Kind: "independent", InputTps: 1, OutputTps: 1}, Spec: domain.ServiceSpec{InputTps: 1, OutputTps: 1}})
		return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
	}); err != nil {
		t.Fatalf("clean payload digest: err=%v, want nil", err)
	}
}
