package gateway

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/metering"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

// RateLimiter tracks sliding-window RPM and TPM per API key in memory.
// Later replaceable by Redis Lua sliding window.
type RateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*windowBucket
}

type windowBucket struct {
	windowMinute int64
	reqs         int
	tokens       int64
}

func NewRateLimiter() *RateLimiter {
	return &RateLimiter{buckets: make(map[string]*windowBucket)}
}

func (rl *RateLimiter) Allow(keyID string, rpm int, tpm int, estTokens int64) (bool, string) {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	minBucket := time.Now().Unix() / 60
	b, ok := rl.buckets[keyID]
	if !ok || b.windowMinute != minBucket {
		b = &windowBucket{windowMinute: minBucket}
		rl.buckets[keyID] = b
	}
	if rpm > 0 && b.reqs+1 > rpm {
		return false, fmt.Sprintf("触发 RPM 限流（上限 %d 次/分钟）", rpm)
	}
	if tpm > 0 && b.tokens+estTokens > int64(tpm) {
		return false, fmt.Sprintf("触发 TPM 限流（上限 %d Tokens/分钟）", tpm)
	}
	b.reqs++
	b.tokens += estTokens
	return true, ""
}

func (rl *RateLimiter) AddActualTokens(keyID string, delta int64) {
	if delta <= 0 {
		return
	}
	rl.mu.Lock()
	defer rl.mu.Unlock()
	if b, ok := rl.buckets[keyID]; ok {
		b.tokens += delta
	}
}

type Gateway struct {
	st      *store.Store
	meter   *metering.Engine
	broker  *sse.Broker
	limiter *RateLimiter
	client  *http.Client
	m3      *M3Chain // optional M3 unified data-plane chain (nil = legacy only)
}

func New(st *store.Store, meter *metering.Engine, broker *sse.Broker) *Gateway {
	return &Gateway{
		st:      st,
		meter:   meter,
		broker:  broker,
		limiter: NewRateLimiter(),
		client:  &http.Client{Timeout: 120 * time.Second},
	}
}

// OpenAI request / response DTOs
type ChatMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

type ChatCompletionRequest struct {
	Model       string         `json:"model"`
	Messages    []ChatMessage  `json:"messages"`
	Stream      bool           `json:"stream,omitempty"`
	Temperature *float64       `json:"temperature,omitempty"`
	MaxTokens   int            `json:"max_tokens,omitempty"`
	Extra       map[string]any `json:"-"`
}

type CompletionRequest struct {
	Model     string `json:"model"`
	Prompt    string `json:"prompt"`
	MaxTokens int    `json:"max_tokens,omitempty"`
	Stream    bool   `json:"stream,omitempty"`
}

type EmbeddingRequest struct {
	Model string `json:"model"`
	Input any    `json:"input"`
}

type Usage struct {
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
	TotalTokens      int64 `json:"total_tokens"`
	CachedTokens     int64 `json:"cached_tokens,omitempty"`
}

type RouteDecision struct {
	Product  domain.TokenProduct
	Endpoint domain.Endpoint
	Rule     *domain.RoutingRule
	Reason   string
}

// AuthenticateAPIKey validates Bearer sk-tf-... credentials against hashed store keys.
func (g *Gateway) AuthenticateAPIKey(rawKey, clientIP string) (*domain.APIKey, *domain.Tenant, int, error) {
	if rawKey == "" {
		return nil, nil, http.StatusUnauthorized, errors.New("missing Authorization Bearer API Key")
	}
	hash := auth.HashAPIKey(rawKey)
	var keyCopy domain.APIKey
	var tenantCopy domain.Tenant
	var foundKey, foundTenant bool
	g.st.Read(func(st *store.State) {
		for _, k := range st.APIKeys {
			if k.KeyHash == hash {
				keyCopy = k
				foundKey = true
				break
			}
		}
		if foundKey {
			for _, t := range st.Tenants {
				if t.ID == keyCopy.TenantID {
					tenantCopy = t
					foundTenant = true
					break
				}
			}
		}
	})
	if !foundKey || !foundTenant {
		return nil, nil, http.StatusUnauthorized, errors.New("invalid API Key")
	}
	if keyCopy.Status != "on" {
		return nil, nil, http.StatusUnauthorized, errors.New("API Key is disabled or revoked")
	}
	if keyCopy.ExpiresAt != "" && keyCopy.ExpiresAt != "永久" {
		if exp, err := time.Parse("2006-01-02", keyCopy.ExpiresAt); err == nil && time.Now().After(exp.Add(24*time.Hour)) {
			return nil, nil, http.StatusUnauthorized, errors.New("API Key expired")
		}
	}
	if !auth.CheckIPWhitelist(keyCopy.IPWhitelist, clientIP) {
		return nil, nil, http.StatusForbidden, errors.New("client IP not in API Key whitelist")
	}
	if keyCopy.QuotaTokens > 0 && keyCopy.UsedTokens >= keyCopy.QuotaTokens {
		return nil, nil, http.StatusPaymentRequired, errors.New("API Key Token quota exhausted")
	}
	if tenantCopy.Status != "active" {
		return nil, nil, http.StatusForbidden, errors.New("tenant account is not active")
	}
	return &keyCopy, &tenantCopy, http.StatusOK, nil
}

// ResolveRoute executes S03 three-tier routing strictly constrained by product authorization.
func (g *Gateway) ResolveRoute(key *domain.APIKey, modelOrProduct string, allowAnyProduct bool) (*RouteDecision, int, error) {
	var decision *RouteDecision
	var statusCode int
	var routeErr error

	g.st.Read(func(st *store.State) {
		// Step 1: Resolve TokenProduct (by code, id, or name)
		var prod *domain.TokenProduct
		for i := range st.Products {
			p := &st.Products[i]
			if p.Code == modelOrProduct || p.ID == modelOrProduct || p.Name == modelOrProduct {
				prod = p
				break
			}
		}
		// Fallback: allow targeting an endpoint directly during internal ops service testing
		if prod == nil && allowAnyProduct {
			for i := range st.Endpoints {
				ep := st.Endpoints[i]
				if ep.ID == modelOrProduct || ep.Name == modelOrProduct || ep.ModelName == modelOrProduct {
					for j := range st.Products {
						if slices.Contains(st.Products[j].EndpointIDs, ep.ID) {
							prod = &st.Products[j]
							break
						}
					}
					if prod == nil {
						decision = &RouteDecision{
							Product: domain.TokenProduct{
								ID: "internal-test", Name: "内部测试", Code: ep.Name,
								ModelDisplay: ep.ModelName, EndpointIDs: []string{ep.ID},
								InPrice: 1.2, OutPrice: 3.6, CachedPrice: 0.3, PriceVersion: "v1.0",
							},
							Endpoint: ep,
							Reason:   "内部 Endpoint 直连测试",
						}
						return
					}
					break
				}
			}
		}
		if prod == nil {
			statusCode = http.StatusNotFound
			routeErr = fmt.Errorf("未找到商品或模型标识: %s", modelOrProduct)
			return
		}
		if prod.Status != "on" && !allowAnyProduct {
			statusCode = http.StatusForbidden
			routeErr = fmt.Errorf("商品「%s」当前未上架", prod.Name)
			return
		}
		if !allowAnyProduct && key != nil && len(key.AllowedProductIDs) > 0 && !slices.Contains(key.AllowedProductIDs, prod.ID) {
			statusCode = http.StatusForbidden
			routeErr = fmt.Errorf("该 API Key 无权调用商品「%s」", prod.Name)
			return
		}

		// Step 2: Match highest-priority enabled RoutingRule for this product
		var matchedRule *domain.RoutingRule
		for i := range st.Routes {
			r := &st.Routes[i]
			if r.Enabled && (r.ProductID == prod.ID || r.Scope == prod.Name) {
				if matchedRule == nil || r.Priority > matchedRule.Priority {
					rc := *r
					matchedRule = &rc
				}
			}
		}

		// Step 3: Filter candidate Endpoints strictly within Product.EndpointIDs (never unauthorized models!)
		var candidates []domain.Endpoint
		for _, epID := range prod.EndpointIDs {
			for _, ep := range st.Endpoints {
				if ep.ID == epID && ep.Published && ep.Status != "offline" && !ep.CircuitOpen {
					candidates = append(candidates, ep)
				}
			}
		}
		if len(candidates) == 0 {
			statusCode = http.StatusServiceUnavailable
			routeErr = fmt.Errorf("商品「%s」暂无健康可用 Endpoint（可能已熔断或下线）", prod.Name)
			return
		}

		strategy := "延迟优先"
		if matchedRule != nil {
			strategy = matchedRule.Strategy
		}
		sort.Slice(candidates, func(i, j int) bool {
			// Healthy endpoints always precede degraded ones
			if candidates[i].Status != candidates[j].Status {
				return candidates[i].Status == "healthy"
			}
			switch strategy {
			case "成本优先", "闲时调度":
				return candidates[i].UnitCostPer1M < candidates[j].UnitCostPer1M
			case "吞吐优先":
				return candidates[i].TPS > candidates[j].TPS
			case "指定资源池":
				if matchedRule != nil && matchedRule.TargetPool != "" {
					if candidates[i].PoolName == matchedRule.TargetPool && candidates[j].PoolName != matchedRule.TargetPool {
						return true
					}
				}
				return candidates[i].TTFT < candidates[j].TTFT
			default: // 延迟优先
				return candidates[i].TTFT < candidates[j].TTFT
			}
		})

		chosen := candidates[0]
		loadPct := 0
		if chosen.MaxQPS > 0 {
			loadPct = chosen.QPS * 100 / chosen.MaxQPS
		}
		decision = &RouteDecision{
			Product:  *prod,
			Endpoint: chosen,
			Rule:     matchedRule,
			Reason:   fmt.Sprintf("%s · 负载 %d%% · %s", strategy, loadPct, chosen.Status),
		}
	})

	if routeErr != nil {
		return nil, statusCode, routeErr
	}
	return decision, http.StatusOK, nil
}

// HandleModels serves OpenAI-compatible GET /v1/models
func (g *Gateway) HandleModels(w http.ResponseWriter, r *http.Request) {
	rawKey := extractBearer(r)
	key, _, code, err := g.AuthenticateAPIKey(rawKey, r.RemoteAddr)
	if err != nil {
		writeOpenAIError(w, code, err.Error(), "authentication_error")
		return
	}
	type modelObj struct {
		ID      string `json:"id"`
		Object  string `json:"object"`
		Created int64  `json:"created"`
		OwnedBy string `json:"owned_by"`
	}
	var list []modelObj
	g.st.Read(func(st *store.State) {
		for _, p := range st.Products {
			if p.Status != "on" {
				continue
			}
			if len(key.AllowedProductIDs) > 0 && !slices.Contains(key.AllowedProductIDs, p.ID) {
				continue
			}
			list = append(list, modelObj{
				ID:      p.Code,
				Object:  "model",
				Created: 1764547200,
				OwnedBy: p.Supplier,
			})
		}
		// Expose active M3 RoutingProducts alongside legacy catalog models so
		// M3-only deployments list their SKU/model identifiers too.
		for _, p := range st.M3.RoutingProducts {
			if p.Status != "active" || p.SKUCode == "" {
				continue
			}
			id := p.SKUCode
			if p.ModelID != "" {
				id = p.ModelID
			}
			if len(key.AllowedProductIDs) > 0 && !slices.Contains(key.AllowedProductIDs, id) && !slices.Contains(key.AllowedProductIDs, p.SKUCode) && !slices.Contains(key.AllowedProductIDs, p.ID) {
				continue
			}
			list = append(list, modelObj{
				ID:      id,
				Object:  "model",
				Created: 1764547200,
				OwnedBy: "m3-" + p.Kind,
			})
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"object": "list", "data": list})
}

// HandleChatCompletions serves OpenAI-compatible POST /v1/chat/completions (both streaming SSE and non-streaming).
func (g *Gateway) HandleChatCompletions(w http.ResponseWriter, r *http.Request) {
	rawKey := extractBearer(r)
	key, tenant, code, err := g.AuthenticateAPIKey(rawKey, r.RemoteAddr)
	if err != nil {
		writeOpenAIError(w, code, err.Error(), "authentication_error")
		return
	}
	g.ServeChatCompletion(w, r, key, tenant, false)
}

// ServeChatCompletion executes a chat completion for either external API Key calls or internal portal playground calls.
func (g *Gateway) ServeChatCompletion(w http.ResponseWriter, r *http.Request, key *domain.APIKey, tenant *domain.Tenant, allowAnyProduct bool) {
	bodyBytes, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		writeOpenAIError(w, http.StatusBadRequest, "failed to read request body", "invalid_request_error")
		return
	}
	var req ChatCompletionRequest
	if err := json.Unmarshal(bodyBytes, &req); err != nil {
		writeOpenAIError(w, http.StatusBadRequest, "invalid JSON payload", "invalid_request_error")
		return
	}
	if req.Model == "" {
		writeOpenAIError(w, http.StatusBadRequest, "model is required", "invalid_request_error")
		return
	}

	// Estimate input tokens for rate limiting & fallback
	var promptBuilder strings.Builder
	for _, m := range req.Messages {
		promptBuilder.WriteString(fmt.Sprint(m.Content))
		promptBuilder.WriteByte('\n')
	}
	estIn := metering.EstimateTokens(promptBuilder.String())

	// M3 unified data-plane chain: when the requested model maps to an active
	// M3 RoutingProduct, serve through Router.Route → Hold → Invoke → Usage →
	// Price → Charge → Debit/Release (M3-CONTRACTS §4.2). Otherwise keep the
	// legacy M0–M2 path untouched for regression compatibility.
	if g.m3 != nil && g.serveM3Chat(w, r, key, tenant, bodyBytes, req, estIn) {
		return
	}

	// Rate limit check
	if key != nil {
		if ok, msg := g.limiter.Allow(key.ID, key.RPM, key.TPM, estIn); !ok {
			writeOpenAIError(w, http.StatusTooManyRequests, msg, "rate_limit_error")
			return
		}
	}

	// Check balance / quota availability before dispatch
	if tenant != nil && !allowAnyProduct && tenant.CashAvailable <= 0 {
		hasQuota := false
		g.st.Read(func(st *store.State) {
			for _, q := range st.QuotaGrants {
				if q.TenantID == tenant.ID && q.Status == "active" && q.RemainingTokens > 0 {
					hasQuota = true
					break
				}
			}
		})
		if !hasQuota {
			writeOpenAIError(w, http.StatusPaymentRequired, "企业账户余额与 Token 额度均不足，请充值或采购套餐", "insufficient_quota")
			return
		}
	}

	decision, code, err := g.ResolveRoute(key, req.Model, allowAnyProduct)
	if err != nil {
		writeOpenAIError(w, code, err.Error(), "routing_error")
		return
	}

	reqID := auth.RandomID("req")
	start := time.Now()
	w.Header().Set("X-Request-Id", reqID)
	w.Header().Set("X-Token-Factory-Endpoint", decision.Endpoint.ID)
	w.Header().Set("X-Token-Factory-Model", decision.Endpoint.ModelName)
	w.Header().Set("X-Token-Factory-Upstream", decision.Endpoint.Upstream.Mode)

	pending := &pendingResponse{ResponseWriter: w}
	w = pending
	var usage Usage
	var ttft float64
	var execErr error

	if decision.Endpoint.Upstream.Mode == "openai_compat" && strings.TrimSpace(decision.Endpoint.Upstream.BaseURL) != "" {
		usage, ttft, execErr = g.proxyOpenAIChat(w, r.Context(), bodyBytes, req.Stream, decision, estIn)
	} else {
		usage, ttft, execErr = g.simulateChat(w, r.Context(), reqID, req, decision, estIn)
	}

	latency := math.Round(time.Since(start).Seconds()*100) / 100
	if ttft == 0 && execErr == nil {
		ttft = math.Round(min(latency, 0.35)*100) / 100
	}

	status := "success"
	errMsg := ""
	if execErr != nil {
		status = "failed"
		if errors.Is(execErr, context.DeadlineExceeded) {
			status = "timeout"
		}
		errMsg = "upstream failed"
		if err := g.recordEndpointFailure(decision.Endpoint.ID); err != nil {
			pending.fail()
			return
		}
	} else {
		g.recordEndpointSuccess(decision.Endpoint.ID, decision.Rule)
	}

	if key != nil && usage.TotalTokens > estIn {
		g.limiter.AddActualTokens(key.ID, usage.TotalTokens-estIn)
	}

	// Record metering & request trace
	tenantID, tenantName, project, keyID, keyMasked := "t-gx", "平台测试", "在线调试", "internal", "internal-test"
	if tenant != nil {
		tenantID = tenant.ID
		tenantName = tenant.Name
	}
	if key != nil {
		project = key.Project
		keyID = key.ID
		keyMasked = key.MaskedKey
	}

	strategy := "延迟优先"
	if decision.Rule != nil {
		strategy = decision.Rule.Strategy
	}
	infReq := domain.InferenceRequest{
		ID:            reqID,
		CreatedAt:     domain.NowDateTimeStr(),
		TimeStr:       domain.NowTimeStr(),
		TenantID:      tenantID,
		TenantName:    tenantName,
		Project:       project,
		APIKeyID:      keyID,
		APIKeyMasked:  keyMasked,
		ProductID:     decision.Product.ID,
		ProductName:   decision.Product.Name,
		ProductCode:   decision.Product.Code,
		ModelName:     decision.Endpoint.ModelName,
		EndpointID:    decision.Endpoint.ID,
		RouteStrategy: strategy,
		RouteReason:   decision.Reason,
		InputTokens:   usage.PromptTokens,
		OutputTokens:  usage.CompletionTokens,
		CachedTokens:  usage.CachedTokens,
		LatencySec:    latency,
		TTFTSec:       ttft,
		Stream:        req.Stream,
		UpstreamMode:  decision.Endpoint.Upstream.Mode,
		Status:        status,
		ErrorMessage:  errMsg,
		ClientIP:      r.RemoteAddr,
	}

	_, err = g.meter.RecordWithTrace(metering.RecordInput{
		RequestID:    reqID,
		TenantID:     tenantID,
		TenantName:   tenantName,
		Project:      project,
		APIKeyID:     keyID,
		ProductID:    decision.Product.ID,
		ModelName:    decision.Endpoint.ModelName,
		EndpointID:   decision.Endpoint.ID,
		InputTokens:  usage.PromptTokens,
		OutputTokens: usage.CompletionTokens,
		CachedTokens: usage.CachedTokens,
		Status:       status}, &infReq)
	if err != nil {
		pending.fail()
		return
	}
	pending.finish()
	g.broker.PublishScoped(&sse.ScopeRef{FactoryID: domain.DefaultFactoryID, TenantID: infReq.TenantID, ProjectID: infReq.Project}, "request.created", infReq)
}

func (g *Gateway) proxyOpenAIChat(w http.ResponseWriter, ctx context.Context, rawBody []byte, stream bool, dec *RouteDecision, estIn int64) (Usage, float64, error) {
	up := dec.Endpoint.Upstream
	targetURL := strings.TrimRight(up.BaseURL, "/") + "/chat/completions"

	// Rewrite model to UpstreamModel if configured, and request usage in streaming mode
	var payload map[string]any
	if err := json.Unmarshal(rawBody, &payload); err == nil {
		if up.UpstreamModel != "" {
			payload["model"] = up.UpstreamModel
		}
		if stream {
			payload["stream_options"] = map[string]any{"include_usage": true}
		}
		if modified, err := json.Marshal(payload); err == nil {
			rawBody = modified
		}
	}

	timeout := time.Duration(up.TimeoutSec) * time.Second
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodPost, targetURL, bytes.NewReader(rawBody))
	if err != nil {
		writeOpenAIError(w, http.StatusBadGateway, "upstream request build error: "+err.Error(), "upstream_error")
		return Usage{PromptTokens: estIn}, 0, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	if up.APIKey != "" {
		httpReq.Header.Set("Authorization", "Bearer "+up.APIKey)
	}
	for k, v := range up.ExtraHeaders {
		httpReq.Header.Set(k, v)
	}

	start := time.Now()
	resp, err := g.client.Do(httpReq)
	if err != nil {
		writeOpenAIError(w, http.StatusBadGateway, "upstream connection failed: "+err.Error(), "upstream_error")
		return Usage{PromptTokens: estIn}, 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write(errBody)
		return Usage{PromptTokens: estIn}, 0, fmt.Errorf("upstream status %d: %s", resp.StatusCode, string(errBody))
	}

	if !stream {
		respBytes, err := io.ReadAll(resp.Body)
		if err != nil {
			return Usage{PromptTokens: estIn}, 0, err
		}
		ttft := math.Round(time.Since(start).Seconds()*100) / 100
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(respBytes)

		var parsed struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
			Usage *Usage `json:"usage"`
		}
		_ = json.Unmarshal(respBytes, &parsed)
		if parsed.Usage != nil && (parsed.Usage.PromptTokens > 0 || parsed.Usage.CompletionTokens > 0) {
			return *parsed.Usage, ttft, nil
		}
		outText := ""
		if len(parsed.Choices) > 0 {
			outText = parsed.Choices[0].Message.Content
		}
		estOut := metering.EstimateTokens(outText)
		return Usage{PromptTokens: estIn, CompletionTokens: estOut, TotalTokens: estIn + estOut}, ttft, nil
	}

	// Streaming SSE proxy
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, _ := w.(http.Flusher)

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	var ttft float64
	var accumulated strings.Builder
	var finalUsage *Usage

	for scanner.Scan() {
		line := scanner.Text()
		_, _ = io.WriteString(w, line+"\n")
		if flusher != nil {
			flusher.Flush()
		}
		if strings.HasPrefix(line, "data:") {
			dataStr := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if dataStr == "[DONE]" || dataStr == "" {
				continue
			}
			var chunk struct {
				Choices []struct {
					Delta struct {
						Content string `json:"content"`
					} `json:"delta"`
				} `json:"choices"`
				Usage *Usage `json:"usage"`
			}
			if json.Unmarshal([]byte(dataStr), &chunk) == nil {
				if len(chunk.Choices) > 0 && chunk.Choices[0].Delta.Content != "" {
					if ttft == 0 {
						ttft = math.Round(time.Since(start).Seconds()*100) / 100
					}
					accumulated.WriteString(chunk.Choices[0].Delta.Content)
				}
				if chunk.Usage != nil && chunk.Usage.TotalTokens > 0 {
					u := *chunk.Usage
					finalUsage = &u
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return Usage{PromptTokens: estIn}, ttft, err
	}
	if finalUsage != nil {
		return *finalUsage, ttft, nil
	}
	estOut := metering.EstimateTokens(accumulated.String())
	return Usage{PromptTokens: estIn, CompletionTokens: estOut, TotalTokens: estIn + estOut}, ttft, nil
}

func (g *Gateway) simulateChat(w http.ResponseWriter, ctx context.Context, reqID string, req ChatCompletionRequest, dec *RouteDecision, estIn int64) (Usage, float64, error) {
	lastUser := ""
	for i := len(req.Messages) - 1; i >= 0; i-- {
		if req.Messages[i].Role == "user" {
			lastUser = fmt.Sprint(req.Messages[i].Content)
			break
		}
	}
	reply := fmt.Sprintf("【%s · %s 实时响应】\n针对您的问题「%s」：\n1. Token 工厂将异构算力底座（GPU/NPU）转化为标准化、可计量、可调度的 Token 产能；\n2. 通过三级路由（商品级→实例级→算力级）自动命中 Endpoint `%s`（%s）；\n3. 本次调用已由 Go 网关完成真实鉴权、限流与幂等 Usage 计量入账（Request ID: `%s`）。",
		dec.Product.Name, dec.Endpoint.ModelName, truncateStr(lastUser, 40), dec.Endpoint.ID, dec.Reason, reqID)

	estOut := metering.EstimateTokens(reply)
	cached := int64(0)
	if estIn > 30 {
		cached = estIn / 5
	}
	usage := Usage{
		PromptTokens:     estIn,
		CompletionTokens: estOut,
		TotalTokens:      estIn + estOut,
		CachedTokens:     cached,
	}

	if !req.Stream {
		select {
		case <-time.After(120 * time.Millisecond):
		case <-ctx.Done():
			return usage, 0, ctx.Err()
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"id":      "chatcmpl-" + reqID,
			"object":  "chat.completion",
			"created": time.Now().Unix(),
			"model":   dec.Product.Code,
			"choices": []map[string]any{{
				"index": 0,
				"message": map[string]any{
					"role":    "assistant",
					"content": reply,
				},
				"finish_reason": "stop",
			}},
			"usage": usage,
		})
		return usage, 0.12, nil
	}

	// Streaming SSE simulation
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, _ := w.(http.Flusher)

	runes := []rune(reply)
	start := time.Now()
	var ttft float64
	chunkSize := 8
	for i := 0; i < len(runes); i += chunkSize {
		end := min(len(runes), i+chunkSize)
		part := string(runes[i:end])
		select {
		case <-time.After(22 * time.Millisecond):
		case <-ctx.Done():
			return usage, ttft, ctx.Err()
		}
		if ttft == 0 {
			ttft = math.Round(time.Since(start).Seconds()*100) / 100
		}
		chunk := map[string]any{
			"id":      "chatcmpl-" + reqID,
			"object":  "chat.completion.chunk",
			"created": time.Now().Unix(),
			"model":   dec.Product.Code,
			"choices": []map[string]any{{
				"index":         0,
				"delta":         map[string]any{"content": part},
				"finish_reason": nil,
			}},
		}
		b, _ := json.Marshal(chunk)
		_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
		if flusher != nil {
			flusher.Flush()
		}
	}
	finalChunk := map[string]any{
		"id":      "chatcmpl-" + reqID,
		"object":  "chat.completion.chunk",
		"created": time.Now().Unix(),
		"model":   dec.Product.Code,
		"choices": []map[string]any{{
			"index":         0,
			"delta":         map[string]any{},
			"finish_reason": "stop",
		}},
		"usage": usage,
	}
	fb, _ := json.Marshal(finalChunk)
	_, _ = fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", fb)
	if flusher != nil {
		flusher.Flush()
	}
	return usage, ttft, nil
}

// HandleCompletions serves POST /v1/completions by delegating to chat completions semantics.
func (g *Gateway) HandleCompletions(w http.ResponseWriter, r *http.Request) {
	rawKey := extractBearer(r)
	key, tenant, code, err := g.AuthenticateAPIKey(rawKey, r.RemoteAddr)
	if err != nil {
		writeOpenAIError(w, code, err.Error(), "authentication_error")
		return
	}
	var creq CompletionRequest
	if err := json.NewDecoder(r.Body).Decode(&creq); err != nil {
		writeOpenAIError(w, http.StatusBadRequest, "invalid JSON", "invalid_request_error")
		return
	}
	chatReq := ChatCompletionRequest{
		Model:     creq.Model,
		Messages:  []ChatMessage{{Role: "user", Content: creq.Prompt}},
		Stream:    creq.Stream,
		MaxTokens: creq.MaxTokens,
	}
	b, _ := json.Marshal(chatReq)
	r.Body = io.NopCloser(bytes.NewReader(b))
	g.ServeChatCompletion(w, r, key, tenant, false)
}

// HandleEmbeddings serves POST /v1/embeddings (real upstream proxy or deterministic mock vector).
func (g *Gateway) HandleEmbeddings(w http.ResponseWriter, r *http.Request) {
	rawKey := extractBearer(r)
	key, tenant, code, err := g.AuthenticateAPIKey(rawKey, r.RemoteAddr)
	if err != nil {
		writeOpenAIError(w, code, err.Error(), "authentication_error")
		return
	}
	bodyBytes, _ := io.ReadAll(io.LimitReader(r.Body, 2<<20))
	var req EmbeddingRequest
	if err := json.Unmarshal(bodyBytes, &req); err != nil {
		writeOpenAIError(w, http.StatusBadRequest, "invalid JSON", "invalid_request_error")
		return
	}
	if req.Model == "" {
		req.Model = "tf-embed"
	}
	reqID := auth.RandomID("req")
	inTokens := metering.EstimateTokens(fmt.Sprint(req.Input))

	// M3 unified data-plane chain: /v1/embeddings 与 chat/completions 同一条
	// 统一链路（M3-CONTRACTS §4.2）。模型映射到 active M3 RoutingProduct 时走
	// Router→Hold→Usage→Price→Charge→Debit/Release（输入 tokens 计费、输出 0）；
	// 否则保留 legacy M0–M2 兼容路径。
	if g.m3 != nil && g.serveM3Embeddings(w, r, key, tenant, req, inTokens) {
		return
	}

	dec, rcode, err := g.ResolveRoute(key, req.Model, false)
	if err != nil {
		writeOpenAIError(w, rcode, err.Error(), "routing_error")
		return
	}

	if ok, msg := g.limiter.Allow(key.ID, key.RPM, key.TPM, inTokens); !ok {
		writeOpenAIError(w, http.StatusTooManyRequests, msg, "rate_limit_error")
		return
	}

	start := time.Now()
	pending := &pendingResponse{ResponseWriter: w}
	if dec.Endpoint.Upstream.Mode == "openai_compat" && dec.Endpoint.Upstream.BaseURL != "" {
		target := strings.TrimRight(dec.Endpoint.Upstream.BaseURL, "/") + "/embeddings"
		var payload map[string]any
		if json.Unmarshal(bodyBytes, &payload) == nil && dec.Endpoint.Upstream.UpstreamModel != "" {
			payload["model"] = dec.Endpoint.Upstream.UpstreamModel
			bodyBytes, _ = json.Marshal(payload)
		}
		httpReq, err := http.NewRequestWithContext(r.Context(), http.MethodPost, target, bytes.NewReader(bodyBytes))
		if err != nil {
			writeOpenAIError(w, 502, "invalid upstream", "upstream_error")
			return
		}
		httpReq.Header.Set("Content-Type", "application/json")
		if dec.Endpoint.Upstream.APIKey != "" {
			httpReq.Header.Set("Authorization", "Bearer "+dec.Endpoint.Upstream.APIKey)
		}
		resp, err := g.client.Do(httpReq)
		if err != nil {
			writeOpenAIError(w, http.StatusBadGateway, err.Error(), "upstream_error")
			return
		}
		defer resp.Body.Close()
		rb, err := io.ReadAll(resp.Body)
		if err != nil {
			writeOpenAIError(w, 502, "upstream failed", "upstream_error")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		pending.WriteHeader(resp.StatusCode)
		_, _ = pending.Write(rb)
		if resp.StatusCode >= 400 {
			pending.finish()
			return
		}
	} else {
		// Deterministic 16-dim preview vector (keeps payload light for single-machine demo)
		vec := make([]float64, 16)
		for i := range vec {
			vec[i] = math.Round(math.Sin(float64(inTokens+int64(i)*7))*10000) / 10000
		}
		writeJSON(pending, http.StatusOK, map[string]any{
			"object": "list",
			"model":  dec.Product.Code,
			"data": []map[string]any{{
				"object":    "embedding",
				"index":     0,
				"embedding": vec,
			}},
			"usage": map[string]any{"prompt_tokens": inTokens, "total_tokens": inTokens},
		})
	}

	infReq := domain.InferenceRequest{
		ID: reqID, CreatedAt: domain.NowDateTimeStr(), TimeStr: domain.NowTimeStr(),
		TenantID: tenant.ID, TenantName: tenant.Name, Project: key.Project,
		APIKeyID: key.ID, APIKeyMasked: key.MaskedKey, ProductID: dec.Product.ID, ProductName: dec.Product.Name,
		ProductCode: dec.Product.Code, ModelName: dec.Endpoint.ModelName, EndpointID: dec.Endpoint.ID,
		RouteStrategy: "吞吐优先", RouteReason: dec.Reason, InputTokens: inTokens,
		LatencySec: math.Round(time.Since(start).Seconds()*100) / 100, TTFTSec: 0.03,
		UpstreamMode: dec.Endpoint.Upstream.Mode, Status: "success", ClientIP: r.RemoteAddr,
	}
	_, err = g.meter.RecordWithTrace(metering.RecordInput{
		RequestID:   reqID,
		TenantID:    tenant.ID,
		TenantName:  tenant.Name,
		Project:     key.Project,
		APIKeyID:    key.ID,
		ProductID:   dec.Product.ID,
		ModelName:   dec.Endpoint.ModelName,
		EndpointID:  dec.Endpoint.ID,
		InputTokens: inTokens,
		Status:      "success"}, &infReq)
	if err != nil {
		pending.fail()
		return
	}
	pending.finish()
	g.broker.PublishScoped(&sse.ScopeRef{FactoryID: domain.DefaultFactoryID, TenantID: infReq.TenantID, ProjectID: infReq.Project}, "request.created", infReq)
}

// HandleUsage serves OpenAI-style GET /v1/usage for the API Key's tenant.
func (g *Gateway) HandleUsage(w http.ResponseWriter, r *http.Request) {
	rawKey := extractBearer(r)
	key, tenant, code, err := g.AuthenticateAPIKey(rawKey, r.RemoteAddr)
	if err != nil {
		writeOpenAIError(w, code, err.Error(), "authentication_error")
		return
	}
	var totalIn, totalOut, totalCached int64
	var totalAmt float64
	var count int
	g.st.Read(func(st *store.State) {
		for _, u := range st.UsageEvents {
			if u.TenantID == tenant.ID && !u.IsAdjustment {
				count++
				totalIn += u.InputTokens
				totalOut += u.OutputTokens
				totalCached += u.CachedTokens
				totalAmt += u.BillableAmount
			}
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"tenant_id":     tenant.ID,
		"tenant_name":   tenant.Name,
		"api_key_id":    key.ID,
		"request_count": count,
		"input_tokens":  totalIn,
		"output_tokens": totalOut,
		"cached_tokens": totalCached,
		"total_tokens":  totalIn + totalOut,
		"billed_amount": math.Round(totalAmt*100) / 100,
	})
}

func (g *Gateway) recordEndpointFailure(epID string) error {
	return g.st.Mutate(func(st *store.State) error {
		for i := range st.Endpoints {
			if st.Endpoints[i].ID == epID {
				st.Endpoints[i].HealthFailCount++
				st.Endpoints[i].ErrRate = math.Round((st.Endpoints[i].ErrRate+0.5)*100) / 100
				if st.Endpoints[i].HealthFailCount >= 3 {
					st.Endpoints[i].CircuitOpen = true
					st.Endpoints[i].Status = "degraded"
					st.Endpoints[i].CircuitOpenedAt = domain.NowTimeStr()
					st.Endpoints[i].CircuitTrips24h++
				}
				break
			}
		}
		return nil
	})
}

func (g *Gateway) recordEndpointSuccess(epID string, rule *domain.RoutingRule) {
	g.st.MutateNoFlush(func(st *store.State) {
		for i := range st.Endpoints {
			if st.Endpoints[i].ID == epID {
				st.Endpoints[i].HealthFailCount = 0
				st.Endpoints[i].QPS++
				break
			}
		}
		if rule != nil {
			var totalHits int64
			for i := range st.Routes {
				if st.Routes[i].ID == rule.ID {
					st.Routes[i].HitCount++
				}
				totalHits += st.Routes[i].HitCount
			}
			if totalHits > 0 {
				for i := range st.Routes {
					st.Routes[i].HitRatio = fmt.Sprintf("%.1f%%", float64(st.Routes[i].HitCount)*100/float64(totalHits))
				}
			}
		}
	})
}

func extractBearer(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(h), "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return strings.TrimSpace(r.Header.Get("X-API-Key"))
}

func writeOpenAIError(w http.ResponseWriter, code int, msg, errType string) {
	writeJSON(w, code, map[string]any{
		"error": map[string]any{
			"message": msg,
			"type":    errType,
			"code":    code,
		},
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func truncateStr(s string, maxRunes int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= maxRunes {
		return string(r)
	}
	return string(r[:maxRunes]) + "…"
}
