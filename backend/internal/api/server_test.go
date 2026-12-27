package api_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/gateway"
	"token-factory/internal/metering"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/worker"
)

func newTestServer(t *testing.T) http.Handler {
	t.Helper()
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	authMgr := auth.NewManager("test-secret")
	broker := sse.NewBroker()
	comp := compute.NewMockProvider(st)
	meter := metering.NewEngine(st)
	gw := gateway.New(st, meter, broker)
	wk := worker.New(st, comp, broker, t.TempDir())
	srv := api.NewServer(st, authMgr, comp, meter, gw, wk, broker, "")
	return srv.Routes()
}

func doJSON(t *testing.T, h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, r)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func login(t *testing.T, h http.Handler, user, pass string) string {
	t.Helper()
	rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", "", map[string]string{
		"username": user, "password": pass,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login %s failed: %d %s", user, rec.Code, rec.Body.String())
	}
	var out struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Token
}

func TestEndToEndClosedLoopAndUpstreamProxy(t *testing.T) {
	h := newTestServer(t)

	// 1. Auth & RBAC isolation
	opsToken := login(t, h, "admin", "admin123")
	entToken := login(t, h, "guosen", "guosen123")

	if rec := doJSON(t, h, http.MethodGet, "/api/v1/compute/overview", entToken, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for enterprise accessing ops compute route, got %d", rec.Code)
	}
	if rec := doJSON(t, h, http.MethodGet, "/api/v1/compute/overview", opsToken, nil); rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for ops compute overview, got %d", rec.Code)
	}

	// 2. Create API Key as enterprise tenant (returns plaintext once)
	keyRec := doJSON(t, h, http.MethodPost, "/api/v1/enterprise/keys", entToken, map[string]any{
		"name":              "CI Test Key",
		"project":           "智能投研",
		"allowedProductIds": []string{"sku-general", "sku-excl"},
		"rpm":               100,
		"tpm":               500000,
	})
	if keyRec.Code != http.StatusCreated {
		t.Fatalf("create key failed: %d %s", keyRec.Code, keyRec.Body.String())
	}
	var keyOut struct {
		PlainText string `json:"plainText"`
	}
	_ = json.Unmarshal(keyRec.Body.Bytes(), &keyOut)
	if !strings.HasPrefix(keyOut.PlainText, "sk-tf-") {
		t.Fatalf("unexpected api key format: %s", keyOut.PlainText)
	}

	// 3. Call /v1/models and /v1/chat/completions in mock mode (non-stream & stream)
	mRec := doJSON(t, h, http.MethodGet, "/v1/models", keyOut.PlainText, nil)
	if mRec.Code != http.StatusOK {
		t.Fatalf("/v1/models failed: %d %s", mRec.Code, mRec.Body.String())
	}

	chatRec := doJSON(t, h, http.MethodPost, "/v1/chat/completions", keyOut.PlainText, map[string]any{
		"model":    "tf-general",
		"messages": []map[string]string{{"role": "user", "content": "测试单机 Token 工厂非流式推理"}},
		"stream":   false,
	})
	if chatRec.Code != http.StatusOK {
		t.Fatalf("chat completion failed: %d %s", chatRec.Code, chatRec.Body.String())
	}
	if chatRec.Header().Get("X-Request-Id") == "" {
		t.Fatal("missing X-Request-Id header")
	}

	streamRec := doJSON(t, h, http.MethodPost, "/v1/chat/completions", keyOut.PlainText, map[string]any{
		"model":    "tf-general",
		"messages": []map[string]string{{"role": "user", "content": "测试流式 SSE 输出"}},
		"stream":   true,
	})
	if streamRec.Code != http.StatusOK || !strings.Contains(streamRec.Body.String(), "[DONE]") {
		t.Fatalf("streaming chat failed: %d %s", streamRec.Code, streamRec.Body.String())
	}

	// 4. Configure real OpenAI-compatible upstream on ep-ds-v3-hz and verify real HTTP proxy!
	fakeUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			if r.Header.Get("Authorization") != "Bearer upstream-secret-999" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "chatcmpl-upstream-1",
				"object": "chat.completion",
				"model":  "deepseek-chat",
				"choices": []map[string]any{{
					"index":         0,
					"message":       map[string]string{"role": "assistant", "content": "来自真实上游 OpenAI-compatible 端点的回复"},
					"finish_reason": "stop",
				}},
				"usage": map[string]int{"prompt_tokens": 33, "completion_tokens": 21, "total_tokens": 54},
			})
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer fakeUpstream.Close()

	upRec := doJSON(t, h, http.MethodPut, "/api/v1/endpoints/ep-ds-v3-hz/upstream", opsToken, map[string]any{
		"mode":          "openai_compat",
		"baseUrl":       fakeUpstream.URL + "/v1",
		"apiKey":        "upstream-secret-999",
		"upstreamModel": "deepseek-chat",
		"timeoutSec":    15,
	})
	if upRec.Code != http.StatusOK {
		t.Fatalf("configure upstream failed: %d %s", upRec.Code, upRec.Body.String())
	}

	proxyRec := doJSON(t, h, http.MethodPost, "/v1/chat/completions", keyOut.PlainText, map[string]any{
		"model":    "tf-exclusive-gx",
		"messages": []map[string]string{{"role": "user", "content": "代理到上游测试"}},
		"stream":   false,
	})
	if proxyRec.Code != http.StatusOK || !strings.Contains(proxyRec.Body.String(), "来自真实上游") {
		t.Fatalf("upstream proxy failed: %d %s", proxyRec.Code, proxyRec.Body.String())
	}

	// 5. Verify three-way reconciliation & billing consistency
	billRec := doJSON(t, h, http.MethodGet, "/api/v1/enterprise/billing", entToken, nil)
	if billRec.Code != http.StatusOK {
		t.Fatalf("billing failed: %d %s", billRec.Code, billRec.Body.String())
	}
	var billOut struct {
		Reconciliation struct {
			Consistent bool `json:"consistent"`
		} `json:"reconciliation"`
	}
	_ = json.Unmarshal(billRec.Body.Bytes(), &billOut)
	if !billOut.Reconciliation.Consistent {
		t.Fatalf("expected consistent three-way reconciliation, got %s", billRec.Body.String())
	}

	// 6. Order creation & payment -> quota grant
	ordRec := doJSON(t, h, http.MethodPost, "/api/v1/enterprise/orders", entToken, map[string]any{
		"productId": "sku-general",
		"packageId": "pkg-1",
		"project":   "智能投研",
	})
	if ordRec.Code != http.StatusCreated {
		t.Fatalf("create order failed: %d %s", ordRec.Code, ordRec.Body.String())
	}
	var ord struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(ordRec.Body.Bytes(), &ord)
	payRec := doJSON(t, h, http.MethodPost, "/api/v1/enterprise/orders/"+ord.ID+"/pay", entToken, nil)
	if payRec.Code != http.StatusOK {
		t.Fatalf("pay order failed: %d %s", payRec.Code, payRec.Body.String())
	}
}
