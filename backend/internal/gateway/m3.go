package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

// M3Chain carries the M3 data-plane pipeline wired into the /v1 gateway
// (M3-CONTRACTS §4.2/§7.3): 密钥鉴权(外层) → Accountant.Hold → 限流 →
// Router.Route → 上游 Invoke → Usage/Charge → Accountant.Debit/Release.
// Integration assembles it from the M3 services (gateway.SetM3Chain).
type M3Chain struct {
	Router     platform.Router
	Pricer     platform.Pricer
	Accountant platform.Accountant
	Meter      *metering.Service
	Upstream   platform.UpstreamAdapter
	// Now is an optional injectable clock (UTC) for deterministic acceptedAt /
	// endAt (cross-midnight window) in tests. Nil => time.Now.
	Now func() time.Time
}

// SetM3Chain enables the M3 unified data-plane chain for /v1 requests whose
// model resolves to an active M3 RoutingProduct. Requests for models without an
// M3 product keep the legacy M0–M2 behaviour.
func (g *Gateway) SetM3Chain(c *M3Chain) { g.m3 = c }

func (g *Gateway) m3Now() time.Time {
	if g.m3 != nil && g.m3.Now != nil {
		return g.m3.Now().UTC()
	}
	return time.Now().UTC()
}

// serveM3Chat handles one chat/completion request through the M3 chain. It
// returns false when the requested model is not an active M3 RoutingProduct so
// the caller falls back to the legacy gateway path.
func (g *Gateway) serveM3Chat(w http.ResponseWriter, r *http.Request, key *domain.APIKey, tenant *domain.Tenant, bodyBytes []byte, req ChatCompletionRequest, estIn int64) bool {
	var product domain.RoutingProduct
	var accountID, siID, contractID, customerID string
	found := false
	tenantID := "t-unknown"
	if tenant != nil {
		tenantID = tenant.ID
	}
	// One committed-state snapshot resolves the product plus the account and
	// active M2 service item for the phased path (avoids repeated full decodes).
	g.st.Read(func(st *store.State) {
		for _, p := range st.M3.RoutingProducts {
			if p.Status != "active" {
				continue
			}
			if p.SKUCode == req.Model || (p.ModelID != "" && p.ModelID == req.Model) {
				product = p
				found = true
				break
			}
		}
		if found {
			accountID = m3FindAccount(st.M3, tenantID)
			siID, contractID, customerID = m3ServiceItem(st, product.SKUCode)
		}
	})
	if !found {
		return false // legacy path
	}
	ctx := m3Context{product: product, accountID: accountID, siID: siID, contractID: contractID, customerID: customerID}
	// Prefer the combined two-commit phased path (D1: acceptance = Route+Hold,
	// settlement = Attempt+Usage+Charge+Debit+Release) when the wired services
	// expose the phase helpers; otherwise fall back to the stepwise path.
	if rp, ok := g.m3.Router.(m3RoutePhase); ok {
		if ap, ok2 := g.m3.Accountant.(m3AccountPhase); ok2 {
			return g.serveM3ChatPhased(w, r, key, tenant, bodyBytes, req, estIn, ctx, rp, ap)
		}
	}
	return g.serveM3ChatStepwise(w, r, key, tenant, bodyBytes, req, estIn, product)
}

// m3Context holds the committed-state lookups resolved once per request.
type m3Context struct {
	product                      domain.RoutingProduct
	accountID                    string
	siID, contractID, customerID string
}

// serveM3ChatStepwise handles one chat/completion request through the M3 chain
// one commit per phase step (Route / Hold / PostCharge / RecordAttempt / Debit /
// Release). Used when the wired services do not expose the combined-phase
// helpers; the default m3integ wiring uses serveM3ChatPhased instead.
func (g *Gateway) serveM3ChatStepwise(w http.ResponseWriter, r *http.Request, key *domain.APIKey, tenant *domain.Tenant, bodyBytes []byte, req ChatCompletionRequest, estIn int64, product domain.RoutingProduct) bool {
	ctx := r.Context()
	tenantID := "t-unknown"
	if tenant != nil {
		tenantID = tenant.ID
	}
	project := ""
	if key != nil {
		project = key.Project
	}

	// requestId is the replay-safe business key; honor Idempotency-Key so a
	// retried request replays without double charging (T11).
	reqID := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if reqID == "" {
		reqID = auth.RandomID("req")
	}
	acceptedAt := g.m3Now().Format(time.RFC3339)

	// Resolve the M3 account for the tenant (open → enterprise → internal).
	var accountID string
	g.st.Read(func(st *store.State) { accountID = m3FindAccount(st.M3, tenantID) })

	// Resolve the M2 service item/contract/customer anchored to the SKU so the
	// pure pricer can find the winning base rate.
	var siID, contractID, customerID string
	sku := product.SKUCode
	g.st.Read(func(st *store.State) {
		siID, contractID, customerID = m3ServiceItem(st, sku)
	})
	// 准入收口（M2-B D1 撤销即时生效）：M2 服务项已终止/失效时拒绝新增调用。
	if siID == "" {
		w.Header().Set("X-Request-Id", reqID)
		writeOpenAIError(w, http.StatusForbidden, "service item is not active (contract terminated or superseded)", "service_item_unavailable")
		return true
	}

	// 1. Budget pre-hold (Accountant.Hold) — best-effort estimate from the pure
	// pricer on the estimated input tokens; 0/no account skips the hold.
	holdAmount := "0"
	held := false
	if accountID != "" && g.m3.Accountant != nil && g.m3.Pricer != nil {
		if snap, err := g.m3.Pricer.Price(ctx, platform.PricingInput{
			RequestID: reqID, ServiceItemID: siID, ContractID: contractID, CustomerID: customerID,
			AcceptedAt: acceptedAt, EndAt: acceptedAt, AccountID: accountID,
			InputTokens: estIn, OutputTokens: estIn / 2, Streaming: req.Stream,
		}); err == nil {
			if amt := m3SnapshotAmount(snap); amt != "" && amt != "0" {
				holdAmount = amt
				if err := g.m3.Accountant.Hold(ctx, platform.HoldInput{AccountID: accountID, Amount: holdAmount, RequestID: reqID}); err != nil {
					writeOpenAIError(w, m3HoldStatus(err), err.Error(), "insufficient_quota")
					return true
				}
				held = true
			}
		}
	}
	releaseHold := func() {
		if held && g.m3.Accountant != nil {
			_ = g.m3.Accountant.Release(ctx, platform.ReleaseInput{AccountID: accountID, Amount: holdAmount, RequestID: reqID})
			held = false
		}
	}

	// 2. Rate limiting (after hold; a rejected rate releases the hold).
	if key != nil {
		if ok, msg := g.limiter.Allow(key.ID, key.RPM, key.TPM, estIn); !ok {
			releaseHold()
			writeOpenAIError(w, http.StatusTooManyRequests, msg, "rate_limit_error")
			return true
		}
	}

	// 3. Route (T09 designated no-fallback / smart switch; T10 borrow/reclaim).
	dec, rerr := g.m3.Router.Route(ctx, platform.RouterInput{
		RequestID: reqID, TenantID: tenantID, ProjectID: project, ProductOrModel: req.Model,
		ServiceItemID: siID, EstimatedInputTokens: estIn, Stream: req.Stream,
	})
	if rerr != nil {
		releaseHold()
		w.Header().Set("X-Request-Id", reqID)
		writeOpenAIError(w, http.StatusServiceUnavailable, "routing failed: "+rerr.Error(), "routing_error")
		return true
	}

	// 4. Upstream invoke + constrained retry. Retrying is only allowed when no
	// content was delivered (PartialDelivered=false); a partial streamed reply
	// is never stitched to another model's answer (T11). On retry prefer an
	// alternate candidate group when available.
	upstream := g.m3.Upstream
	if up, ok := g.m3.Router.(platform.UpstreamAdapter); ok {
		upstream = up
	}
	var results []platform.UpstreamResult
	var endpoints []string
	chosen := dec.ChosenGroup
	var lastErr error
	for attempt := 1; attempt <= 2; attempt++ {
		if upstream == nil {
			lastErr = errors.New("upstream adapter not configured")
			break
		}
		endpoint := chosen
		if attempt > 1 && len(dec.AlternateGroups) > 0 {
			endpoint = dec.AlternateGroups[0]
		}
		res, err := upstream.Invoke(ctx, platform.UpstreamInput{EndpointID: endpoint, RequestBody: bodyBytes, Stream: req.Stream})
		if err != nil {
			lastErr = err
			break
		}
		results = append(results, res)
		endpoints = append(endpoints, endpoint)
		if res.Failed && !res.PartialDelivered && attempt == 1 {
			continue // safe retry: nothing delivered
		}
		break
	}
	if len(results) == 0 {
		releaseHold()
		w.Header().Set("X-Request-Id", reqID)
		msg := "upstream failed"
		if lastErr != nil {
			msg = lastErr.Error()
		}
		writeOpenAIError(w, http.StatusBadGateway, msg, "upstream_error")
		return true
	}

	finalIdx := len(results) - 1
	last := results[finalIdx]
	terminalFailure := last.Failed && !last.PartialDelivered

	// 5. Settle each attempt: price the usage, post the charge for billable
	// delivery, debit the account, and record the attempt + derived usage.
	// Failed attempts retain their cost on the Attempt (T11 成本追到尝试);
	// unknown usage (source=pending) is 挂账 (recorded, not charged).
	var finalCharge *domain.Charge
	var finalUsage domain.Usage
	for i, res := range results {
		attemptNo := i + 1
		usage := res.Usage
		finalUsage = usage
		src := usage.Source
		if src == "" {
			src = metering.SourceMeasured
		}
		isFinal := i == finalIdx

		var snap domain.PriceSnapshot
		priced := false
		if src != metering.SourcePending && g.m3.Pricer != nil {
			if s, err := g.m3.Pricer.Price(ctx, platform.PricingInput{
				RequestID: reqID, ServiceItemID: siID, ContractID: contractID, CustomerID: customerID,
				AcceptedAt: acceptedAt, EndAt: g.m3Now().Format(time.RFC3339), AccountID: accountID,
				InputTokens: usage.InputTokens, HitTokens: usage.HitTokens,
				OutputTokens: usage.OutputTokens, Streaming: req.Stream,
			}); err == nil {
				snap = s
				priced = true
			}
		}
		cost := "0"
		if priced {
			cost = m3SnapshotAmount(snap)
		}
		if isFinal && !terminalFailure && priced && src != metering.SourcePending && g.m3.Meter != nil {
			if ch, cerr := g.m3.Meter.PostCharge(ctx, metering.ChargeInput{RequestID: reqID, AttemptNo: attemptNo, Snapshot: snap}); cerr == nil {
				c := ch
				finalCharge = &c
				cost = ch.Amount
				if accountID != "" && ch.Amount != "" && ch.Amount != "0" && g.m3.Accountant != nil {
					_ = g.m3.Accountant.Debit(ctx, platform.DebitInput{AccountID: accountID, ChargeID: ch.BusinessKey, Amount: ch.Amount, RequestID: reqID})
				}
			}
		}
		if rec, ok := g.m3.Router.(interface {
			RecordAttempt(context.Context, routing.AttemptRecord) (domain.Attempt, error)
		}); ok {
			_, _ = rec.RecordAttempt(ctx, routing.AttemptRecord{
				RequestID: reqID, AttemptNo: attemptNo, LineID: endpoints[i], GroupID: dec.ChosenGroup,
				Cost: cost, Result: res,
			})
		}
	}
	// Release any remaining held budget (Release caps at the outstanding hold;
	// idempotent by requestId).
	releaseHold()

	respUsage := m3ResponseUsage(finalUsage)
	if key != nil && respUsage.TotalTokens > estIn {
		g.limiter.AddActualTokens(key.ID, respUsage.TotalTokens-estIn)
	}

	w.Header().Set("X-Request-Id", reqID)
	w.Header().Set("X-Token-Factory-Endpoint", chosen)
	w.Header().Set("X-Token-Factory-Model", req.Model)
	w.Header().Set("X-Token-Factory-Upstream", "m3")
	_ = finalCharge

	if terminalFailure {
		status := http.StatusBadGateway
		if errors.Is(lastErr, context.DeadlineExceeded) {
			status = http.StatusGatewayTimeout
		}
		reason := last.FailureReason
		if reason == "" {
			reason = "upstream failed"
		}
		writeOpenAIError(w, status, reason, "upstream_error")
		return true
	}

	lastUser := ""
	for i := len(req.Messages) - 1; i >= 0; i-- {
		if req.Messages[i].Role == "user" {
			lastUser = fmt.Sprint(req.Messages[i].Content)
			break
		}
	}
	reply := fmt.Sprintf("【%s · %s 实时响应】\n针对您的问题「%s」：\nM3 统一链路已完成受理、路由、上游执行与计量结算（Request ID: `%s`）。",
		m3ProductName(product), req.Model, truncateStr(lastUser, 40), reqID)

	if req.Stream {
		g.writeM3Stream(w, reqID, req.Model, reply, respUsage, last.Failed && last.PartialDelivered, last.FailureReason)
		return true
	}
	if last.Failed && last.PartialDelivered {
		// Non-stream partial failure is treated as an upstream failure body.
		writeOpenAIError(w, http.StatusBadGateway, "upstream partial failure", "upstream_error")
		return true
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id":      "chatcmpl-" + reqID,
		"object":  "chat.completion",
		"created": time.Now().Unix(),
		"model":   req.Model,
		"choices": []map[string]any{{
			"index": 0,
			"message": map[string]any{
				"role":    "assistant",
				"content": reply,
			},
			"finish_reason": "stop",
		}},
		"usage": respUsage,
	})
	return true
}

// writeM3Stream emits an OpenAI-compatible SSE stream. A partial upstream
// failure emits the delivered chunks then an `error` frame and closes, without
// closing with [DONE] or stitching another model's answer (T11).
func (g *Gateway) writeM3Stream(w http.ResponseWriter, reqID, model, reply string, usage Usage, partialFailed bool, failureReason string) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, _ := w.(http.Flusher)

	runes := []rune(reply)
	chunkSize := 8
	if partialFailed {
		// Deliver only a partial prefix before the interruption.
		limit := len(runes) / 2
		if limit < chunkSize {
			limit = chunkSize
		}
		if limit > len(runes) {
			limit = len(runes)
		}
		for i := 0; i < limit; i += chunkSize {
			end := min(limit, i+chunkSize)
			writeSSEChunk(w, flusher, reqID, model, string(runes[i:end]), nil, nil)
		}
		msg := failureReason
		if msg == "" {
			msg = "upstream stream aborted"
		}
		_, _ = fmt.Fprintf(w, "data: {\"error\":{\"message\":%q,\"type\":\"upstream_error\"}}\n\n", msg)
		if flusher != nil {
			flusher.Flush()
		}
		return
	}
	for i := 0; i < len(runes); i += chunkSize {
		end := min(len(runes), i+chunkSize)
		writeSSEChunk(w, flusher, reqID, model, string(runes[i:end]), nil, nil)
	}
	finalChunk := map[string]any{
		"id":      "chatcmpl-" + reqID,
		"object":  "chat.completion.chunk",
		"created": time.Now().Unix(),
		"model":   model,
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
}

func writeSSEChunk(w http.ResponseWriter, flusher http.Flusher, reqID, model, part string, finish any, usage *Usage) {
	chunk := map[string]any{
		"id":      "chatcmpl-" + reqID,
		"object":  "chat.completion.chunk",
		"created": time.Now().Unix(),
		"model":   model,
		"choices": []map[string]any{{
			"index":         0,
			"delta":         map[string]any{"content": part},
			"finish_reason": finish,
		}},
	}
	if usage != nil {
		chunk["usage"] = usage
	}
	b, _ := json.Marshal(chunk)
	_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
	if flusher != nil {
		flusher.Flush()
	}
}

// ---- M3 chain helpers ----

func m3ResponseUsage(u domain.Usage) Usage {
	out := Usage{
		PromptTokens:     u.InputTokens,
		CompletionTokens: u.OutputTokens,
		CachedTokens:     u.CachedTokens,
	}
	out.TotalTokens = out.PromptTokens + out.CompletionTokens
	return out
}

func m3ProductName(p domain.RoutingProduct) string {
	if p.Name != "" {
		return p.Name
	}
	return p.SKUCode
}

// m3SnapshotAmount sums the exact segment amounts of a price snapshot as a
// decimal string (used for Attempt cost / pre-hold estimate).
func m3SnapshotAmount(snap domain.PriceSnapshot) string {
	total := new(big.Rat)
	for _, seg := range snap.Segments {
		if r, ok := new(big.Rat).SetString(seg.Amount); ok {
			total.Add(total, r)
		}
	}
	prec := snap.Precision
	if prec <= 0 {
		prec = 2
	}
	s := total.FloatString(prec + 2)
	s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	if s == "" || s == "-" {
		return "0"
	}
	return s
}

// m3FindAccount picks the active M3 account for a tenant, preferring the open
// recharge channel, then enterprise monthly settlement, then internal.
func m3FindAccount(st domain.M3State, tenantID string) string {
	if tenantID == "" {
		return ""
	}
	for _, ch := range []string{"open", "enterprise", "internal"} {
		for _, a := range st.Accounts {
			if a.TenantID == tenantID && a.Status == "active" && a.Channel == ch {
				return a.ID
			}
		}
	}
	for _, a := range st.Accounts {
		if a.TenantID == tenantID && a.Status == "active" {
			return a.ID
		}
	}
	return ""
}

// m3ServiceItem resolves the active M2 ServiceItem (and its contract/customer)
// anchored to a SKU so the pure pricer resolves the winning base rate.
func m3ServiceItem(st *store.State, sku string) (serviceItemID, contractID, customerID string) {
	if sku == "" {
		return "", "", ""
	}
	contracts := map[string]domain.Contract{}
	for _, c := range st.M2.Contracts {
		contracts[c.ID] = c
	}
	for _, si := range st.M2.ServiceItems {
		if si.SKUCode == sku && si.Status == "active" {
			serviceItemID = si.ID
			contractID = si.ContractID
			if c, ok := contracts[si.ContractID]; ok {
				customerID = c.CustomerID
			}
			return
		}
	}
	return "", "", ""
}

func m3HoldStatus(err error) int {
	msg := err.Error()
	if strings.Contains(msg, "INSUFFICIENT_") {
		return http.StatusPaymentRequired
	}
	if strings.Contains(msg, "SUSPENDED") {
		return http.StatusConflict
	}
	return http.StatusUnprocessableEntity
}

// keep math import used (legacy parity with simulateChat latency rounding).
