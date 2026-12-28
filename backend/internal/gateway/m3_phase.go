package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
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

// m3RoutePhase is the routing.Service capability used to fold Request+Route +
// Attempt settlement into combined commits (D1: fewer fsyncs per request).
type m3RoutePhase interface {
	PlanRoute(ctx context.Context, in platform.RouterInput) (domain.RouteDecision, error)
	ApplyRoute(st *domain.M3State, tx platform.Tx, in platform.RouterInput, decision domain.RouteDecision) platform.Result
	ApplyAttempt(st *domain.M3State, tx platform.Tx, in routing.AttemptRecord) (domain.Attempt, platform.Result)
	Commiter() platform.M3Commiter
}

// m3AccountPhase is the accounts.Service capability used to fold budget Hold /
// Debit / Release into the combined acceptance/settlement commits.
type m3AccountPhase interface {
	ApplyHold(st *domain.M3State, in platform.HoldInput) error
	ApplyDebit(st *domain.M3State, in platform.DebitInput) error
	ApplyRelease(st *domain.M3State, in platform.ReleaseInput) error
}

type m3SettleAttempt struct {
	rec      routing.AttemptRecord
	billable bool
	snapshot domain.PriceSnapshot
	estCost  string
}

// serveM3ChatPhased executes one /v1 request through the M3 unified chain in
// TWO combined M3Commiter commits instead of 5–6 sequential ones:
//
//	acceptance commit : Request + RouteDecision (+ Accountant.Hold)
//	settlement commit : Attempt + Usage + Charge + Debit + Release (+ package)
//
// Idempotency is preserved at the request level (each commit is keyed by the
// requestId/Idempotency-Key and payload digest, so a replay returns the cached
// receipt without re-applying or double charging).
func (g *Gateway) serveM3ChatPhased(w http.ResponseWriter, r *http.Request, key *domain.APIKey, tenant *domain.Tenant, bodyBytes []byte, req ChatCompletionRequest, estIn int64, product domain.RoutingProduct, rp m3RoutePhase, ap m3AccountPhase) bool {
	ctx := r.Context()
	commiter := rp.Commiter()
	if commiter == nil {
		return g.serveM3ChatStepwise(w, r, key, tenant, bodyBytes, req, estIn, product)
	}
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
	// 准入收口（M2-B D1 撤销即时生效）：路由商品仍 active，但其 M2 服务项已
	// 终止/失效（terminate→superseded、替换→superseded）时拒绝新增调用，不落入
	// 路由/计量/扣款，也不产生 Request/Charge/Usage。
	if siID == "" {
		w.Header().Set("X-Request-Id", reqID)
		writeOpenAIError(w, http.StatusForbidden, "service item is not active (contract terminated or superseded)", "service_item_unavailable")
		return true
	}

	// Rate limiting first (no state change; rejected requests never commit).
	if key != nil {
		if ok, msg := g.limiter.Allow(key.ID, key.RPM, key.TPM, estIn); !ok {
			writeOpenAIError(w, http.StatusTooManyRequests, msg, "rate_limit_error")
			return true
		}
	}

	// Best-effort pre-hold estimate from the pure pricer on estimated tokens.
	holdAmount := "0"
	var holdIn *platform.HoldInput
	if accountID != "" && g.m3.Pricer != nil {
		if snap, err := g.m3.Pricer.Price(ctx, platform.PricingInput{
			RequestID: reqID, ServiceItemID: siID, ContractID: contractID, CustomerID: customerID,
			AcceptedAt: acceptedAt, EndAt: acceptedAt, AccountID: accountID,
			InputTokens: estIn, OutputTokens: estIn / 2, Streaming: req.Stream,
		}); err == nil {
			if amt := m3SnapshotAmount(snap); amt != "" && amt != "0" {
				holdAmount = amt
				holdIn = &platform.HoldInput{AccountID: accountID, Amount: holdAmount, RequestID: reqID}
			}
		}
	}

	// ---- Acceptance commit: Route + Hold ----
	routerIn := platform.RouterInput{
		RequestID: reqID, TenantID: tenantID, ProjectID: project, ProductOrModel: req.Model,
		ServiceItemID: siID, EstimatedInputTokens: estIn, Stream: req.Stream,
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
		// Route recorded the exclusions/failed Request; no hold was taken.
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

	// ---- Upstream invoke + constrained retry (identical semantics to stepwise) ----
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
		res, ierr := upstream.Invoke(ctx, platform.UpstreamInput{EndpointID: endpoint, RequestBody: bodyBytes, Stream: req.Stream})
		if ierr != nil {
			lastErr = ierr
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
		if held && holdIn != nil {
			_, _ = commiter.Commit(ctx, []platform.M3Command{{
				Operation: platform.Operation{Scope: "gateway:release", Key: reqID, PayloadDigest: digestString("release:" + reqID)},
				Apply: func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
					_ = ap.ApplyRelease(st, platform.ReleaseInput{AccountID: accountID, Amount: holdAmount, RequestID: reqID})
					return platform.Result{Status: http.StatusOK}, nil
				},
			}})
		}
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
	endAt := g.m3Now().Format(time.RFC3339)

	// ---- Settlement commit: Charge + Attempt/Usage + Debit + Release (+ package) ----
	attempts := make([]m3SettleAttempt, 0, len(results))
	for i, res := range results {
		usage := res.Usage
		src := usage.Source
		if src == "" {
			src = metering.SourceMeasured
		}
		isFinal := i == finalIdx
		var snap domain.PriceSnapshot
		priced := false
		if src != metering.SourcePending && g.m3.Pricer != nil {
			if s, perr := g.m3.Pricer.Price(ctx, platform.PricingInput{
				RequestID: reqID, ServiceItemID: siID, ContractID: contractID, CustomerID: customerID,
				AcceptedAt: acceptedAt, EndAt: endAt, AccountID: accountID,
				InputTokens: usage.InputTokens, HitTokens: usage.HitTokens,
				OutputTokens: usage.OutputTokens, Streaming: req.Stream,
			}); perr == nil {
				snap, priced = s, true
			}
		}
		estCost := "0"
		if priced {
			estCost = m3SnapshotAmount(snap)
		}
		attempts = append(attempts, m3SettleAttempt{
			rec: routing.AttemptRecord{
				RequestID: reqID, AttemptNo: i + 1, LineID: endpoints[i], GroupID: dec.ChosenGroup,
				Result: res,
			},
			billable: isFinal && !terminalFailure && priced && src != metering.SourcePending && g.m3.Meter != nil,
			snapshot: snap,
			estCost:  estCost,
		})
	}
	settleOp := platform.Operation{Scope: "gateway:settle", Key: reqID, PayloadDigest: digestString("settle:" + reqID)}
	_, serr := commiter.Commit(ctx, []platform.M3Command{{
		Operation: settleOp,
		Apply: func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
			for _, a := range attempts {
				cost := a.estCost
				if a.billable {
					ch, _ := g.m3.Meter.ApplyCharge(st, tx, metering.ChargeInput{
						RequestID: reqID, AttemptNo: a.rec.AttemptNo, Snapshot: a.snapshot,
					})
					cost = ch.Amount
					if accountID != "" && ch.Amount != "" && ch.Amount != "0" {
						// Best-effort debit (matches the stepwise path's tolerance).
						_ = ap.ApplyDebit(st, platform.DebitInput{
							AccountID: accountID, ChargeID: ch.BusinessKey, Amount: ch.Amount, RequestID: reqID,
						})
					}
					// 套餐先抵扣: consume input tokens from the covering package once
					// the charge is posted (package was already applied in pricing).
					if idx, rem := pricing.PackageCover(*st, sku, accountID, acceptedAt); idx >= 0 && rem > 0 {
						pricing.ConsumePackage(st, idx, minInt64(rem, a.rec.Result.Usage.InputTokens), endAt)
					}
				}
				rec := a.rec
				rec.Cost = cost
				_, _ = rp.ApplyAttempt(st, tx, rec)
			}
			if held {
				// Release any remaining hold (capped at outstanding hold by the account service).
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

	respUsage := m3ResponseUsage(last.Usage)
	if key != nil && respUsage.TotalTokens > estIn {
		g.limiter.AddActualTokens(key.ID, respUsage.TotalTokens-estIn)
	}
	w.Header().Set("X-Request-Id", reqID)
	w.Header().Set("X-Token-Factory-Endpoint", chosen)
	w.Header().Set("X-Token-Factory-Model", req.Model)
	w.Header().Set("X-Token-Factory-Upstream", "m3")
	g.writeM3ChatResponse(w, reqID, req, product, respUsage, last, terminalFailure, lastErr)
	return true
}

func (g *Gateway) writeM3ChatResponse(w http.ResponseWriter, reqID string, req ChatCompletionRequest, product domain.RoutingProduct, respUsage Usage, last platform.UpstreamResult, terminalFailure bool, lastErr error) {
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
		return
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
		return
	}
	if last.Failed && last.PartialDelivered {
		writeOpenAIError(w, http.StatusBadGateway, "upstream partial failure", "upstream_error")
		return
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
}

func authRandomID() string {
	return auth.RandomID("req")
}

func digestJSON(v any) string {
	b, _ := json.Marshal(v)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func digestString(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func minInt64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

func m3AccountErr(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "INSUFFICIENT_") || strings.Contains(msg, "SUSPENDED") || strings.Contains(msg, "ACCOUNT_NOT_FOUND")
}

func m3HoldErrorType(status int) string {
	if status == http.StatusPaymentRequired || status == http.StatusConflict {
		return "insufficient_quota"
	}
	return "unavailable"
}
