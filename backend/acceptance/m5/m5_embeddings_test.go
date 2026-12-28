//go:build m5

package m5

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

func m5EmbedCall(t *testing.T, h http.Handler, rawKey, idem, input string) *httptest.ResponseRecorder {
	t.Helper()
	return doRaw(t, h, http.MethodPost, "/v1/embeddings", rawKey, idem,
		map[string]any{"model": "sku-m3", "input": input})
}

// TestM5EmbeddingsFullChain drives /v1/embeddings through the M3 unified chain
// and asserts every step: Key auth → ServiceItem admission → Hold → rate limit
// → Route → mock upstream → input-only Usage → Price → Charge → Debit/Release
// ledger → account balance + idempotent replay (no double bill).
func TestM5EmbeddingsFullChain(t *testing.T) {
	e := newM5Env(t)
	seedM5Fixtures(t, e.st, m5RawKey)

	// 1. First call through the unified chain.
	resp := m5EmbedCall(t, e.h, m5RawKey, "emb-full-1", "hello unified metering")
	if resp.Code != http.StatusOK {
		t.Fatalf("embeddings: %d %s", resp.Code, resp.Body.String())
	}
	if got := resp.Header().Get("X-Request-Id"); got != "emb-full-1" {
		t.Fatalf("X-Request-Id = %q, want emb-full-1", got)
	}
	if resp.Header().Get("X-Token-Factory-Upstream") != "m3" {
		t.Fatalf("did not ride M3 chain: upstream=%q", resp.Header().Get("X-Token-Factory-Upstream"))
	}
	var body struct {
		Object string `json:"object"`
		Model  string `json:"model"`
		Data   []struct {
			Object    string    `json:"object"`
			Index     int       `json:"index"`
			Embedding []float64 `json:"embedding"`
		} `json:"data"`
		Usage struct {
			PromptTokens int64 `json:"prompt_tokens"`
			TotalTokens  int64 `json:"total_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Object != "list" || body.Model != "sku-m3" || len(body.Data) != 1 ||
		body.Data[0].Object != "embedding" || len(body.Data[0].Embedding) != 16 {
		t.Fatalf("OpenAI embeddings shape wrong: %s", resp.Body.String())
	}
	if body.Usage.PromptTokens <= 0 || body.Usage.TotalTokens != body.Usage.PromptTokens {
		t.Fatalf("input-only usage wrong: %+v", body.Usage)
	}
	wantAmount := strconv.FormatInt(body.Usage.PromptTokens, 10) // rate 1 CNY / input token

	// 2. Inspect the committed M3 state: route, attempt, usage, charge, ledger.
	st := readM3(t, e.st)
	if countRequests(st, "emb-full-1") != 1 {
		t.Fatalf("requests = %d, want 1", countRequests(st, "emb-full-1"))
	}
	routed := false
	for _, d := range st.RouteDecisions {
		if d.RequestID == "emb-full-1" && d.ChosenGroup != "" {
			routed = true
		}
	}
	if !routed {
		t.Fatalf("missing RouteDecision for embedding request: %+v", st.RouteDecisions)
	}
	attempted := false
	for _, a := range st.Attempts {
		if a.RequestID == "emb-full-1" && a.AttemptNo == 1 {
			attempted = true
		}
	}
	if !attempted {
		t.Fatalf("missing Attempt for embedding request: %+v", st.Attempts)
	}
	usages := 0
	for _, u := range st.Usages {
		if u.RequestID != "emb-full-1" {
			continue
		}
		usages++
		if u.Source != "measured" || u.OutputTokens != 0 || u.HitTokens != 0 {
			t.Fatalf("embeddings usage must be input-only measured: %+v", u)
		}
		if u.InputTokens != body.Usage.PromptTokens || u.MissTokens != body.Usage.PromptTokens {
			t.Fatalf("usage tokens mismatch: %+v vs prompt=%d", u, body.Usage.PromptTokens)
		}
	}
	if usages != 1 {
		t.Fatalf("usages = %d, want 1", usages)
	}
	charges := 0
	var charge domain.Charge
	for _, c := range st.Charges {
		if c.RequestID == "emb-full-1" {
			charges++
			charge = c
		}
	}
	if charges != 1 {
		t.Fatalf("charges = %d, want 1", charges)
	}
	if !decEq(charge.Amount, wantAmount) || charge.BusinessKey == "" {
		t.Fatalf("charge amount = %q want %q (businessKey=%q)", charge.Amount, wantAmount, charge.BusinessKey)
	}

	// Ledger: hold → debit → release; account debited and hold fully cleared.
	kinds := ledgerKinds(st, "acct-open")
	if len(kinds["hold"]) != 1 || len(kinds["debit"]) != 1 || len(kinds["release"]) != 1 {
		t.Fatalf("ledger kinds want hold/debit/release each 1, got hold=%d debit=%d release=%d",
			len(kinds["hold"]), len(kinds["debit"]), len(kinds["release"]))
	}
	assertDec(t, "hold amount", kinds["hold"][0].Amount, wantAmount)
	if !decEq(kinds["debit"][0].Amount, "-"+wantAmount) || kinds["debit"][0].ChargeID != charge.BusinessKey {
		t.Fatalf("debit ledger wrong: %+v (charge %s)", kinds["debit"][0], charge.BusinessKey)
	}
	acct := accountByID(st, "acct-open")
	wantBal := strconv.FormatInt(1000-body.Usage.PromptTokens, 10)
	if !decEq(acct.Balance, wantBal) || (acct.Hold != "" && !decEq(acct.Hold, "0")) || !decEq(acct.Available, wantBal) {
		t.Fatalf("account after settle: balance=%q hold=%q available=%q, want balance/available=%s", acct.Balance, acct.Hold, acct.Available, wantBal)
	}

	// 3. Idempotent replay with the same Idempotency-Key: same request id, no
	// second charge/usage/ledger, balance unchanged.
	before := readM3(t, e.st)
	replay := m5EmbedCall(t, e.h, m5RawKey, "emb-full-1", "hello unified metering")
	if replay.Code != http.StatusOK {
		t.Fatalf("replay: %d %s", replay.Code, replay.Body.String())
	}
	if replay.Header().Get("X-Request-Id") != "emb-full-1" {
		t.Fatalf("replay X-Request-Id = %q", replay.Header().Get("X-Request-Id"))
	}
	after := readM3(t, e.st)
	if countCharges(after, "emb-full-1") != 1 || countUsages(after, "emb-full-1") != 1 || countRequests(after, "emb-full-1") != 1 {
		t.Fatalf("replay created duplicate records: req=%d usage=%d charge=%d",
			countRequests(after, "emb-full-1"), countUsages(after, "emb-full-1"), countCharges(after, "emb-full-1"))
	}
	if len(after.AccountLedgers) != len(before.AccountLedgers) {
		t.Fatalf("replay wrote ledger rows: before=%d after=%d", len(before.AccountLedgers), len(after.AccountLedgers))
	}
	if a := accountByID(after, "acct-open"); !decEq(a.Balance, wantBal) {
		t.Fatalf("replay changed balance: %q want %q", a.Balance, wantBal)
	}
}

// TestM5EmbeddingsRejectionGates asserts Key auth (401), budget Hold failure
// (402) and terminated service item (403) are rejected at admission without
// creating Request/Usage/Charge/Ledger records.
func TestM5EmbeddingsRejectionGates(t *testing.T) {
	t.Run("key_auth", func(t *testing.T) {
		e := newM5Env(t)
		seedM5Fixtures(t, e.st, m5RawKey)
		for _, tc := range []struct{ name, key string }{{"missing", ""}, {"invalid", "sk-tf-not-a-real-key"}} {
			resp := m5EmbedCall(t, e.h, tc.key, "emb-auth-"+tc.name, "x")
			if resp.Code != http.StatusUnauthorized {
				t.Fatalf("%s key: status=%d body=%s, want 401", tc.name, resp.Code, resp.Body.String())
			}
		}
		st := readM3(t, e.st)
		if len(st.Requests) != 0 || len(st.Usages) != 0 || len(st.Charges) != 0 || len(st.AccountLedgers) != 0 {
			t.Fatalf("unauthenticated calls must not create records: req=%d usage=%d charge=%d ledger=%d",
				len(st.Requests), len(st.Usages), len(st.Charges), len(st.AccountLedgers))
		}
	})

	t.Run("budget_insufficient_402", func(t *testing.T) {
		e := newM5Env(t)
		seedM5Fixtures(t, e.st, m5RawKey)
		if err := e.st.Mutate(func(s *store.State) error {
			for i := range s.M3.Accounts {
				if s.M3.Accounts[i].ID == "acct-open" {
					s.M3.Accounts[i].Balance = "0"
					s.M3.Accounts[i].Available = "0"
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		resp := m5EmbedCall(t, e.h, m5RawKey, "emb-budget", "hello")
		if resp.Code != http.StatusPaymentRequired {
			t.Fatalf("budget insufficient: %d %s, want 402", resp.Code, resp.Body.String())
		}
		st := readM3(t, e.st)
		if len(st.Requests) != 0 || len(st.Charges) != 0 || len(st.Usages) != 0 {
			t.Fatalf("rejected hold must not leave partial records: req=%d charge=%d usage=%d",
				len(st.Requests), len(st.Charges), len(st.Usages))
		}
	})

	t.Run("terminated_service_item_403", func(t *testing.T) {
		e := newM5Env(t)
		seedM5Fixtures(t, e.st, m5RawKey)
		// Terminate like commerce does: contract terminated, service item
		// superseded, entitlements/quotas expired (撤销即时生效).
		if err := e.st.Mutate(func(s *store.State) error {
			for i := range s.M2.Contracts {
				if s.M2.Contracts[i].ID == "c-1" {
					s.M2.Contracts[i].Status = "terminated"
				}
			}
			for i := range s.M2.ServiceItems {
				if s.M2.ServiceItems[i].ID == "si-1" {
					s.M2.ServiceItems[i].Status = "superseded"
				}
			}
			s.M2.Entitlements = append(s.M2.Entitlements, domain.Entitlement{Metadata: m5Meta("ent-1"), ProjectID: "proj-1", ServiceItemID: "si-1", Status: "expired"})
			s.M2.Quotas = append(s.M2.Quotas, domain.Quota{Metadata: m5Meta("q-1"), ProjectID: "proj-1", SKUCode: "sku-m3", Status: "expired"})
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		resp := m5EmbedCall(t, e.h, m5RawKey, "emb-term", "hello")
		if resp.Code != http.StatusForbidden {
			t.Fatalf("terminated service item: %d %s, want 403", resp.Code, resp.Body.String())
		}
		if !hasErrCode(resp, "service_item_unavailable") {
			t.Fatalf("expected service_item_unavailable error code: %s", resp.Body.String())
		}
		st := readM3(t, e.st)
		if len(st.Requests) != 0 || len(st.Charges) != 0 || len(st.Usages) != 0 || len(st.AccountLedgers) != 0 {
			t.Fatalf("terminated call must not create phantom consumption: req=%d charge=%d usage=%d ledger=%d",
				len(st.Requests), len(st.Charges), len(st.Usages), len(st.AccountLedgers))
		}
	})
}

// TestM5EmbeddingsUpstreamFailureReleasesHold asserts a pre-delivery upstream
// failure returns 502, posts no Charge, and releases the budget Hold via a
// committed release ledger so Available returns to the pre-call balance.
func TestM5EmbeddingsUpstreamFailureReleasesHold(t *testing.T) {
	up := routing.NewMockUpstream([]domain.MockUpstreamConfig{{EndpointID: "line-a", FailureRate: "1"}})
	e := newM5EnvWithUpstream(t, up)
	seedM5Fixtures(t, e.st, m5RawKey)

	resp := m5EmbedCall(t, e.h, m5RawKey, "emb-fail", "hello")
	if resp.Code != http.StatusBadGateway {
		t.Fatalf("upstream failure: %d %s, want 502", resp.Code, resp.Body.String())
	}
	st := readM3(t, e.st)
	if countCharges(st, "emb-fail") != 0 {
		t.Fatalf("terminal upstream failure must not post a Charge: %+v", st.Charges)
	}
	kinds := ledgerKinds(st, "acct-open")
	if len(kinds["hold"]) != 1 || len(kinds["release"]) != 1 {
		t.Fatalf("hold must be released on upstream failure: hold=%d release=%d", len(kinds["hold"]), len(kinds["release"]))
	}
	if !decEq(kinds["release"][0].Amount, kinds["hold"][0].Amount) {
		t.Fatalf("release amount %q != hold amount %q", kinds["release"][0].Amount, kinds["hold"][0].Amount)
	}
	acct := accountByID(st, "acct-open")
	if !decEq(acct.Balance, "1000") || !decEq(acct.Available, "1000") || (acct.Hold != "" && !decEq(acct.Hold, "0")) {
		t.Fatalf("account must be fully restored after release: %+v", acct)
	}
}
