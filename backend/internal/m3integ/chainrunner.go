package m3integ

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"token-factory/internal/batch"
	"token-factory/internal/domain"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

// ChainRowRunner executes batch rows through the real M3 chain instead of the
// mock: Router.Route → UpstreamAdapter.Invoke → pricing.Price → metering
// PostCharge → routing.RecordAttempt → accounts Debit. Models that do not
// resolve to an active M3 RoutingProduct fall back to batch.MockRowRunner so
// batch remains usable on deployments without an M3 catalog.
type ChainRowRunner struct {
	W *Wiring
}

var _ batch.RowRunner = (*ChainRowRunner)(nil)

func (r *ChainRowRunner) RunRow(ctx context.Context, in batch.RowInput) (batch.RowOutput, error) {
	if r == nil || r.W == nil || r.W.Routing == nil {
		return batch.MockRowRunner{}.RunRow(ctx, in)
	}
	st := snapshot(r.W)
	model := modelFromPayload(in.Payload)
	if model == "" {
		model = firstActiveSKU(st)
	}
	if model == "" || !hasActiveProduct(st, model) {
		return batch.MockRowRunner{}.RunRow(ctx, in)
	}

	reqID := "req-batch-" + in.Row.IdempotencyKey
	dec, err := r.W.Routing.Route(ctx, platform.RouterInput{
		RequestID:      reqID,
		TenantID:       in.TenantID,
		ProjectID:      in.ProjectID,
		ProductOrModel: model,
		Stream:         false,
		IsRetry:        in.Row.RetryCount > 0,
	})
	if err != nil {
		return batch.RowOutput{RequestID: reqID, Error: err.Error()}, nil
	}

	res, err := r.W.Upstream.Invoke(ctx, platform.UpstreamInput{
		EndpointID:  dec.ChosenGroup,
		RequestBody: in.Payload,
		Stream:      false,
	})
	if err != nil {
		return batch.RowOutput{RequestID: reqID, Error: err.Error()}, nil
	}
	if res.Failed {
		// Record the failed attempt (cost retained) but do not bill an
		// undelivered row.
		_, _ = r.W.Routing.RecordAttempt(ctx, routing.AttemptRecord{
			RequestID: reqID, AttemptNo: 1, LineID: dec.ChosenGroup, GroupID: dec.ChosenGroup,
			Cost: "0", Result: res,
		})
		reason := res.FailureReason
		if reason == "" {
			reason = "upstream failed"
		}
		return batch.RowOutput{RequestID: reqID, Error: reason}, nil
	}

	usage := res.Usage
	if usage.Source == "" {
		usage.Source = metering.SourceMeasured
	}
	siID, contractID, customerID := resolveServiceItem(r.W.RawStore, model)
	pin := platform.PricingInput{
		RequestID:     reqID,
		ServiceItemID: siID,
		ContractID:    contractID,
		CustomerID:    customerID,
		AcceptedAt:    time.Now().UTC().Format(time.RFC3339),
		AccountID:     findActiveAccount(st, in.TenantID),
		InputTokens:   usage.InputTokens,
		HitTokens:     usage.HitTokens,
		OutputTokens:  usage.OutputTokens,
		Streaming:     false,
	}

	cost := "0"
	if usage.Source != metering.SourcePending && r.W.Pricing != nil {
		if snap, perr := r.W.Pricing.Price(ctx, pin); perr == nil {
			if ch, cerr := r.W.Metering.PostCharge(ctx, metering.ChargeInput{RequestID: reqID, AttemptNo: 1, Snapshot: snap}); cerr == nil {
				cost = ch.Amount
				if ch.Amount != "" && ch.Amount != "0" {
					if acct := findActiveAccount(st, in.TenantID); acct != "" && r.W.Accounts != nil {
						_ = r.W.Accounts.Debit(ctx, platform.DebitInput{
							AccountID: acct, ChargeID: ch.BusinessKey, Amount: ch.Amount, RequestID: reqID,
						})
					}
				}
			}
		}
	}
	// RecordAttempt persists the Attempt + derived Usage (source=pending 挂账
	// for unknown usage) and advances the Request to delivered.
	if _, aerr := r.W.Routing.RecordAttempt(ctx, routing.AttemptRecord{
		RequestID: reqID, AttemptNo: 1, LineID: dec.ChosenGroup, GroupID: dec.ChosenGroup,
		Cost: cost, Result: res,
	}); aerr != nil {
		return batch.RowOutput{RequestID: reqID, Error: aerr.Error()}, nil
	}

	out, _ := json.Marshal(map[string]any{
		"requestId": reqID,
		"sku":       model,
		"product":   dec.ChosenGroup,
		"status":    "succeeded",
	})
	// Usage/Charge are already persisted in M3State by the chain (RecordAttempt
	// / PostCharge); returning nil avoids a duplicate append in batch.finishRow.
	return batch.RowOutput{RequestID: reqID, Output: out}, nil
}

func snapshot(w *Wiring) domain.M3State {
	var st domain.M3State
	w.Store.ReadM3(func(s domain.M3State) { st = s })
	return st
}

func modelFromPayload(payload []byte) string {
	if len(payload) == 0 {
		return ""
	}
	var obj struct {
		Model   string `json:"model"`
		SKUCode string `json:"skuCode"`
		Product string `json:"product"`
	}
	if json.Unmarshal(payload, &obj) != nil {
		return ""
	}
	for _, v := range []string{obj.Model, obj.SKUCode, obj.Product} {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func hasActiveProduct(st domain.M3State, skuOrModel string) bool {
	for _, p := range st.RoutingProducts {
		if p.Status != "active" {
			continue
		}
		if p.SKUCode == skuOrModel || (p.ModelID != "" && p.ModelID == skuOrModel) {
			return true
		}
	}
	return false
}

func firstActiveSKU(st domain.M3State) string {
	for _, p := range st.RoutingProducts {
		if p.Status == "active" && p.SKUCode != "" {
			return p.SKUCode
		}
	}
	return ""
}

func findActiveAccount(st domain.M3State, tenantID string) string {
	if tenantID == "" {
		return ""
	}
	// Prefer open platform recharge account, then enterprise monthly
	// settlement, then internal cost center.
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

// resolveServiceItem maps an M3 product SKU to its active M2 ServiceItem (and
// its contract/customer) so pricing can resolve the winning base rate.
func resolveServiceItem(raw *store.Store, sku string) (serviceItemID, contractID, customerID string) {
	if raw == nil || sku == "" {
		return "", "", ""
	}
	raw.ReadM2(func(m2 domain.M2State) {
		contractByID := map[string]domain.Contract{}
		for _, c := range m2.Contracts {
			contractByID[c.ID] = c
		}
		for _, si := range m2.ServiceItems {
			if si.SKUCode == sku && si.Status == "active" {
				serviceItemID = si.ID
				contractID = si.ContractID
				if c, ok := contractByID[si.ContractID]; ok {
					customerID = c.CustomerID
				}
				return
			}
		}
	})
	return serviceItemID, contractID, customerID
}
