package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/pricing"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

// serveM3Embeddings handles one /v1/embeddings request through the M3 unified
// chain when the requested model resolves to an active M3 RoutingProduct (§4.2):
// 准入（有效 ServiceItem/账户）→ Accountant.Hold → 限流 → Router.Route → Mock 上游
// → Usage（embeddings 口径：输入 tokens 计费、输出 0 / hit 0）→ Price → Charge →
// Accountant.Debit/Release。两段组合提交（acceptance=Route+Hold，settlement=
// Attempt+Usage+Charge+Debit+Release），请求级幂等（Idempotency-Key 重放不重复扣费）。
// 未命中 M3 商品或 M3 链未接线时返回 false，由 HandleEmbeddings 走 legacy M0–M2
// 兼容路径（不破坏旧协议回归）。
func (g *Gateway) serveM3Embeddings(w http.ResponseWriter, r *http.Request, key *domain.APIKey, tenant *domain.Tenant, req EmbeddingRequest, estIn int64) bool {
	var product domain.RoutingProduct
	found := false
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
	})
	if !found {
		return false // legacy path
	}
	// Default wiring (m3integ) exposes the combined-phase helpers; without them we
	// cannot fold commits, so let the legacy handler serve the request (regression.
	rp, ok := g.m3.Router.(m3RoutePhase)
	if !ok || rp.Commiter() == nil {
		return false
	}
	ap, ok2 := g.m3.Accountant.(m3AccountPhase)
	if !ok2 {
		return false
	}
	ctx := r.Context()
	commiter := rp.Commiter()
	tenantID := "t-unknown"
	if tenant != nil {
		tenantID = tenant.ID
	}
	project := ""
	if key != nil {
		project = key.Project
	}
	reqID := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if reqID == "" {
		reqID = auth.RandomID("req")
	}
	acceptedAt := g.m3Now().Format(time.RFC3339)

	var accountID string
	g.st.Read(func(st *store.State) { accountID = m3FindAccount(st.M3, tenantID) })
	var siID, contractID, customerID string
	sku := product.SKUCode
	g.st.Read(func(st *store.State) {
		siID, contractID, customerID = m3ServiceItem(st, sku)
	})
	// 准入收口（M2-B D1 撤销即时生效）：路由商品仍 active，但其 M2 服务项已终止/
	// 失效时拒绝新增调用（403），不落入路由/计量/扣款，不产生 Request/Charge/Usage。
	if siID == "" {
		w.Header().Set("X-Request-Id", reqID)
		writeOpenAIError(w, http.StatusForbidden, "service item is not active (contract terminated or superseded)", "service_item_unavailable")
		return true
	}

	// 限流（无状态变更，被拒请求不提交）。
	if key != nil {
		if ok, msg := g.limiter.Allow(key.ID, key.RPM, key.TPM, estIn); !ok {
			writeOpenAIError(w, http.StatusTooManyRequests, msg, "rate_limit_error")
			return true
		}
	}

	// 预算预占估算（embeddings：仅输入计费，输出 0）。
	holdAmount := "0"
	var holdIn *platform.HoldInput
	if accountID != "" && g.m3.Pricer != nil {
		if snap, err := g.m3.Pricer.Price(ctx, platform.PricingInput{
			RequestID: reqID, ServiceItemID: siID, ContractID: contractID, CustomerID: customerID,
			AcceptedAt: acceptedAt, EndAt: acceptedAt, AccountID: accountID,
			InputTokens: estIn, OutputTokens: 0, Streaming: false,
		}); err == nil {
			if amt := m3SnapshotAmount(snap); amt != "" && amt != "0" {
				holdAmount = amt
				holdIn = &platform.HoldInput{AccountID: accountID, Amount: holdAmount, RequestID: reqID}
			}
		}
	}

	// ---- 受理提交：Route + Hold ----
	routerIn := platform.RouterInput{
		RequestID: reqID, TenantID: tenantID, ProjectID: project, ProductOrModel: req.Model,
		ServiceItemID: siID, EstimatedInputTokens: estIn, Stream: false,
	}
	dec, rerr := rp.PlanRoute(ctx, routerIn)
	acceptOp := platform.Operation{Scope: "gateway:accept", Key: reqID, PayloadDigest: digestJSON(routerIn)}
	acceptRes, err := commiter.Commit(ctx, []platform.M3Command{{
		Operation: acceptOp,
		Apply: func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
			out := rp.ApplyRoute(st, tx, routerIn, dec)
			if holdIn != nil && rerr == nil {
				if herr := ap.ApplyHold(st, *holdIn); herr != nil {
					return platform.Result{}, herr
				}
			}
			return out, nil
		},
	}})
	if err != nil {
		status := http.StatusServiceUnavailable
		if m3AccountErr(err) {
			status = m3HoldStatus(err)
		}
		w.Header().Set("X-Request-Id", reqID)
		writeOpenAIError(w, status, err.Error(), m3HoldErrorType(status))
		return true
	}
	if len(acceptRes) > 0 && len(acceptRes[0].Body) > 0 {
		var cached domain.RouteDecision
		if json.Unmarshal(acceptRes[0].Body, &cached) == nil && cached.RequestID != "" {
			dec = cached
		}
	}
	held := holdIn != nil && rerr == nil
	if rerr != nil || dec.ChosenGroup == "" {
		w.Header().Set("X-Request-Id", reqID)
		msg := "routing failed"
		if rerr != nil {
			msg = "routing failed: " + rerr.Error()
		} else {
			msg = "routing failed: " + routing.ErrNoRoute.Error()
		}
		writeOpenAIError(w, http.StatusServiceUnavailable, msg, "routing_error")
		return true
	}

	// ---- 上游执行（Mock/兼容 embeddings 上游，单次尝试，不依赖真实外部） ----
	upstream := g.m3.Upstream
	if up, ok := g.m3.Router.(platform.UpstreamAdapter); ok {
		upstream = up
	}
	if upstream == nil {
		if held && holdIn != nil {
			g.releaseM3EmbedHold(ctx, commiter, ap, accountID, holdAmount, reqID)
		}
		w.Header().Set("X-Request-Id", reqID)
		writeOpenAIError(w, http.StatusBadGateway, "upstream adapter not configured", "upstream_error")
		return true
	}
	inv, ierr := upstream.Invoke(ctx, platform.UpstreamInput{EndpointID: dec.ChosenGroup, RequestBody: mustEmbedBody(req), Stream: false})
	if ierr != nil {
		if held && holdIn != nil {
			g.releaseM3EmbedHold(ctx, commiter, ap, accountID, holdAmount, reqID)
		}
		w.Header().Set("X-Request-Id", reqID)
		writeOpenAIError(w, http.StatusBadGateway, ierr.Error(), "upstream_error")
		return true
	}
	// embeddings 计量口径：输入 tokens 计费、输出 0、命中 0（未命中 U = input − hit）。
	usage := domain.Usage{
		Source:       metering.SourceMeasured,
		InputTokens:  estIn,
		HitTokens:    0,
		MissTokens:   estIn,
		OutputTokens: 0,
		CachedTokens: 0,
	}
	terminalFailure := inv.Failed && !inv.PartialDelivered
	endAt := g.m3Now().Format(time.RFC3339)

	// ---- 结算提交：Charge + Attempt/Usage + Debit + Release ----
	var snap domain.PriceSnapshot
	priced := false
	if usage.Source != metering.SourcePending && g.m3.Pricer != nil {
		if s, perr := g.m3.Pricer.Price(ctx, platform.PricingInput{
			RequestID: reqID, ServiceItemID: siID, ContractID: contractID, CustomerID: customerID,
			AcceptedAt: acceptedAt, EndAt: endAt, AccountID: accountID,
			InputTokens: usage.InputTokens, HitTokens: usage.HitTokens, OutputTokens: usage.OutputTokens, Streaming: false,
		}); perr == nil {
			snap, priced = s, true
		}
	}
	estCost := "0"
	if priced {
		estCost = m3SnapshotAmount(snap)
	}
	billable := !terminalFailure && priced && usage.Source != metering.SourcePending && g.m3.Meter != nil
	rec := routing.AttemptRecord{
		RequestID: reqID, AttemptNo: 1, LineID: dec.ChosenGroup, GroupID: dec.ChosenGroup, Cost: estCost,
		Result: platform.UpstreamResult{Usage: usage, Failed: inv.Failed, PartialDelivered: inv.PartialDelivered, FailureReason: inv.FailureReason},
	}
	settleOp := platform.Operation{Scope: "gateway:settle", Key: reqID, PayloadDigest: digestString("settle:" + reqID)}
	_, serr := commiter.Commit(ctx, []platform.M3Command{{
		Operation: settleOp,
		Apply: func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
			cost := estCost
			if billable {
				ch, _ := g.m3.Meter.ApplyCharge(st, tx, metering.ChargeInput{RequestID: reqID, AttemptNo: 1, Snapshot: snap})
				cost = ch.Amount
				if accountID != "" && ch.Amount != "" && ch.Amount != "0" {
					_ = ap.ApplyDebit(st, platform.DebitInput{AccountID: accountID, ChargeID: ch.BusinessKey, Amount: ch.Amount, RequestID: reqID})
				}
				if idx, rem := pricing.PackageCover(*st, sku, accountID, acceptedAt); idx >= 0 && rem > 0 {
					pricing.ConsumePackage(st, idx, minInt64(rem, usage.InputTokens), endAt)
				}
			}
			arec := rec
			arec.Cost = cost
			_, _ = rp.ApplyAttempt(st, tx, arec)
			if held {
				_ = ap.ApplyRelease(st, platform.ReleaseInput{AccountID: accountID, Amount: holdAmount, RequestID: reqID})
			}
			return platform.Result{Status: http.StatusOK}, nil
		},
	}})
	if serr != nil {
		w.Header().Set("X-Request-Id", reqID)
		writeOpenAIError(w, http.StatusServiceUnavailable, "settlement failed: "+serr.Error(), "unavailable")
		return true
	}

	if key != nil && usage.InputTokens > estIn {
		g.limiter.AddActualTokens(key.ID, usage.InputTokens-estIn)
	}
	w.Header().Set("X-Request-Id", reqID)
	w.Header().Set("X-Token-Factory-Endpoint", dec.ChosenGroup)
	w.Header().Set("X-Token-Factory-Model", req.Model)
	w.Header().Set("X-Token-Factory-Upstream", "m3")

	if terminalFailure {
		status := http.StatusBadGateway
		if errors.Is(ierr, context.DeadlineExceeded) {
			status = http.StatusGatewayTimeout
		}
		reason := inv.FailureReason
		if reason == "" {
			reason = "upstream failed"
		}
		writeOpenAIError(w, status, reason, "upstream_error")
		return true
	}

	// 确定性的 16 维预览向量（与 legacy 相同，保持 OpenAI embeddings 兼容形态）。
	vec := make([]float64, 16)
	for i := range vec {
		vec[i] = math.Round(math.Sin(float64(estIn+int64(i)*7))*10000) / 10000
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"object": "list",
		"model":  req.Model,
		"data": []map[string]any{{
			"object":    "embedding",
			"index":     0,
			"embedding": vec,
		}},
		"usage": map[string]any{"prompt_tokens": estIn, "total_tokens": estIn},
	})
	return true
}

// releaseM3EmbedHold releases a held budget after a pre-delivery failure (冲正).
func (g *Gateway) releaseM3EmbedHold(ctx context.Context, commiter platform.M3Commiter, ap m3AccountPhase, accountID, holdAmount, reqID string) {
	if holdAmount == "" || holdAmount == "0" || accountID == "" {
		return
	}
	_, _ = commiter.Commit(ctx, []platform.M3Command{{
		Operation: platform.Operation{Scope: "gateway:release", Key: reqID, PayloadDigest: digestString("release:" + reqID)},
		Apply: func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
			_ = ap.ApplyRelease(st, platform.ReleaseInput{AccountID: accountID, Amount: holdAmount, RequestID: reqID})
			return platform.Result{Status: http.StatusOK}, nil
		},
	}})
}

// mustEmbedBody re-marshals the embeddings request body for the mock upstream.
func mustEmbedBody(req EmbeddingRequest) []byte {
	b, _ := json.Marshal(req)
	return b
}