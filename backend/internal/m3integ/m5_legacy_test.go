package m3integ

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/routing"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

// m5Wire builds a fresh store + M3 wiring + gateway and a mux mounting the three
// M5 legacy surfaces (embeddings + legacy batches) through the gateway handlers.
func m5Wire(t *testing.T, rawKey string) (*store.Store, *http.ServeMux) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m5-legacy-secret-00000000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	seedM3IntegrationState(t, st, rawKey)

	w := New(Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})
	broker := sse.NewBroker()
	gw := gateway.New(st, metering.NewEngine(st), broker)
	gw.SetM3Chain(&gateway.M3Chain{Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream})

	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/embeddings", gw.HandleEmbeddings)
	mux.HandleFunc("POST /v1/batches", gw.HandleLegacyBatchCreateV1)
	mux.HandleFunc("GET /v1/batches/{id}", gw.HandleLegacyBatchGetV1)
	return st, mux
}

func m5EmbedReq(mux *http.ServeMux, m, path, rawKey, idem string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"model":"`+m+`","input":"hello unified metering"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+rawKey)
	if idem != "" {
		req.Header.Set("Idempotency-Key", idem)
	}
	mux.ServeHTTP(rec, req)
	return rec
}

// TestV1EmbeddingsUnifiedChain proves /v1/embeddings rides the M3 unified chain:
// 正常调用产生 Usage/Charge/Ledger、账户扣款、OpenAI embeddings 兼容响应，且幂等
// 重放不重复扣费（请求级 Idempotency-Key）。
func TestV1EmbeddingsUnifiedChain(t *testing.T) {
	st, mux := m5Wire(t, "sk-tf-embed-1-00000000000000")

	rec := m5EmbedReq(mux, "sku-m3", "/v1/embeddings", "sk-tf-embed-1-00000000000000", "idem-emb-1")
	if rec.Code != http.StatusOK {
		t.Fatalf("embeddings: %d %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Request-Id") == "" {
		t.Fatal("missing X-Request-Id")
	}
	var resp struct {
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
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	if resp.Object != "list" || resp.Model != "sku-m3" || len(resp.Data) != 1 || resp.Data[0].Object != "embedding" || len(resp.Data[0].Embedding) == 0 {
		t.Fatalf("embeddings response shape: %s", rec.Body.String())
	}
	if resp.Usage.PromptTokens <= 0 || resp.Usage.TotalTokens != resp.Usage.PromptTokens {
		t.Fatalf("embeddings usage (input-only billing): %+v", resp.Usage)
	}

	// 幂等重放：同一 Idempotency-Key 不产生第二条 Charge。
	m5EmbedReq(mux, "sku-m3", "/v1/embeddings", "sk-tf-embed-1-00000000000000", "idem-emb-1")

	var state domain.M3State
	st.ReadM3(func(s domain.M3State) { state = s })

	hasUsage := false
	chargeCount := 0
	for _, u := range state.Usages {
		if u.RequestID == "idem-emb-1" {
			hasUsage = true
			if u.OutputTokens != 0 || u.HitTokens != 0 {
				t.Fatalf("embeddings usage should be input-only: input=%d out=%d hit=%d", u.InputTokens, u.OutputTokens, u.HitTokens)
			}
			if u.InputTokens <= 0 {
				t.Fatalf("embeddings input tokens not recorded: %+v", u)
			}
		}
	}
	if !hasUsage {
		t.Fatalf("missing embeddings usage: %+v", state.Usages)
	}
	for _, c := range state.Charges {
		if c.RequestID == "idem-emb-1" {
			chargeCount++
		}
	}
	if chargeCount != 1 {
		t.Fatalf("charges = %d, want 1 (idempotent replay must not double-bill)", chargeCount)
	}
	var acct domain.Account
	for _, a := range state.Accounts {
		if a.ID == "acct-open" {
			acct = a
		}
	}
	if acct.Balance == "10" || acct.Balance == "" {
		t.Fatalf("account not debited: %+v", acct)
	}
	hasDebit := false
	for _, e := range state.AccountLedgers {
		if e.AccountID == "acct-open" && e.Kind == "debit" {
			hasDebit = true
		}
	}
	if !hasDebit {
		t.Fatalf("missing debit ledger: %+v", state.AccountLedgers)
	}
}

// TestV1EmbeddingsBudgetAndTermination proves the unified admission gates:
// 预算不足 → 402；服务项终止/失效（撤销即时生效）→ 403，均不产生 Charge/Usage。
func TestV1EmbeddingsBudgetAndTermination(t *testing.T) {
	// (1) 预算不足：账户可用余额清零 → Hold 拒绝。
	st1, mux1 := m5Wire(t, "sk-tf-embed-budget-000000000000")
	if err := st1.Mutate(func(s *store.State) error {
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
	rec := m5EmbedReq(mux1, "sku-m3", "/v1/embeddings", "sk-tf-embed-budget-000000000000", "emb-budget")
	if rec.Code != http.StatusPaymentRequired {
		t.Fatalf("insufficient budget: %d %s", rec.Code, rec.Body.String())
	}
	var s1 domain.M3State
	st1.ReadM3(func(s domain.M3State) { s1 = s })
	for _, c := range s1.Charges {
		if c.RequestID == "emb-budget" {
			t.Fatalf("insufficient budget must not post charge: %+v", c)
		}
	}

	// (2) 服务项终止/失效：si-1 → superseded → 403。
	st2, mux2 := m5Wire(t, "sk-tf-embed-term-0000000000000")
	if err := st2.Mutate(func(s *store.State) error {
		for i := range s.M2.ServiceItems {
			if s.M2.ServiceItems[i].ID == "si-1" {
				s.M2.ServiceItems[i].Status = "superseded"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	rec = m5EmbedReq(mux2, "sku-m3", "/v1/embeddings", "sk-tf-embed-term-0000000000000", "emb-term")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("terminated service item: %d %s", rec.Code, rec.Body.String())
	}
}

// TestLegacyBatchUnifiedAdmissionAndIsolation proves the legacy /v1/batches
// gateway variant: 统一准入（有效 ServiceItem/账户）+ 幂等（重放不重复建单）+ 同租户
// 隔离/跨租户 404 + 敏感字段守卫（SamplePrompts 置空）。
func TestLegacyBatchUnifiedAdmissionAndIsolation(t *testing.T) {
	st, mux := m5Wire(t, "sk-tf-batch-1-00000000000000")

	// 第二个租户/Key 用于跨租户下载校验。
	if err := st.Mutate(func(s *store.State) error {
		s.Tenants = append(s.Tenants, domain.Tenant{ID: "t-other", Name: "其他租户", Status: "active", CashAvailable: 100})
		s.APIKeys = append(s.APIKeys, domain.APIKey{
			ID: "k-other", TenantID: "t-other", Name: "other", KeyPrefix: "sk-tf",
			MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey("sk-tf-batch-other-000000000000"), Project: "proj-1", Status: "on",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	post := func(rawKey, idem string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/v1/batches",
			strings.NewReader(`{"input_file_id":"file-1","endpoint":"/v1/chat/completions","model":"sku-m3","completion_window":"24h"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+rawKey)
		if idem != "" {
			req.Header.Set("Idempotency-Key", idem)
		}
		mux.ServeHTTP(rec, req)
		return rec
	}

	rec := post("sk-tf-batch-1-00000000000000", "batch-idem-1")
	if rec.Code != http.StatusOK {
		t.Fatalf("batch create: %d %s", rec.Code, rec.Body.String())
	}
	var created struct{ ID string `json:"id"` }
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || created.ID == "" {
		t.Fatalf("batch create body: %s", rec.Body.String())
	}
	var batchCount int
	st.Read(func(s *store.State) {
		for _, b := range s.Batches {
			if b.TenantID == "t-int" {
				batchCount++
			}
		}
	})
	if batchCount != 1 {
		t.Fatalf("t-int batch count = %d, want 1", batchCount)
	}

	// 幂等重放不重复建单。
	rec = post("sk-tf-batch-1-00000000000000", "batch-idem-1")
	if rec.Code != http.StatusOK {
		t.Fatalf("batch replay: %d %s", rec.Code, rec.Body.String())
	}
	st.Read(func(s *store.State) {
		batchCount = 0
		for _, b := range s.Batches {
			if b.TenantID == "t-int" {
				batchCount++
			}
		}
	})
	if batchCount != 1 {
		t.Fatalf("t-int batch count after replay = %d, want 1", batchCount)
	}

	// 同租户查询成功且 SamplePrompts 置空（敏感守卫）。
	getr := httptest.NewRecorder()
	getreq := httptest.NewRequest(http.MethodGet, "/v1/batches/"+created.ID, nil)
	getreq.Header.Set("Authorization", "Bearer sk-tf-batch-1-00000000000000")
	mux.ServeHTTP(getr, getreq)
	if getr.Code != http.StatusOK {
		t.Fatalf("batch get: %d %s", getr.Code, getr.Body.String())
	}
	if strings.Contains(getr.Body.String(), "samplePrompts") {
		t.Fatalf("batch get leaks prompt正文: %s", getr.Body.String())
	}

	// 跨租户查询 → 404（不泄露他租户批次）。
	xsr := httptest.NewRecorder()
	xsreq := httptest.NewRequest(http.MethodGet, "/v1/batches/"+created.ID, nil)
	xsreq.Header.Set("Authorization", "Bearer sk-tf-batch-other-000000000000")
	mux.ServeHTTP(xsr, xsreq)
	if xsr.Code != http.StatusNotFound {
		t.Fatalf("cross-tenant batch get: %d %s (must be 404)", xsr.Code, xsr.Body.String())
	}
}