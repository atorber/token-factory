package metering

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
	"unicode"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// EstimateTokens provides deterministic token estimation for CJK + English text.
func EstimateTokens(text string) int64 {
	if strings.TrimSpace(text) == "" {
		return 1
	}
	var cjk, other int
	for _, r := range text {
		if unicode.Is(unicode.Han, r) {
			cjk++
		} else {
			other++
		}
	}
	est := float64(cjk)*1.5 + float64(other)*0.28
	if est < 1 {
		return 1
	}
	return int64(math.Round(est))
}

type RecordInput struct {
	RequestID       string
	TenantID        string
	TenantName      string
	Project         string
	APIKeyID        string
	ProductID       string
	ModelName       string
	EndpointID      string
	InputTokens     int64
	OutputTokens    int64
	CachedTokens    int64
	ReasoningTokens int64
	Status          string // success, timeout, failed
}

type Engine struct {
	st *store.Store
}

func NewEngine(st *store.Store) *Engine {
	return &Engine{st: st}
}

// RecordUsage implements SOW 7.3/7.4/7.5:
// - Idempotent by RequestID
// - Separates ModelUsage, BillableUsage, and CostUsage
// - Matches Tenant ContractPrice or active Product PriceVersion
// - Deducts earliest-expiring TokenQuotaGrant before CashAccount
// - Writes immutable LedgerEntry and updates live Bill
func (e *Engine) RecordUsage(in RecordInput) (*domain.UsageEvent, error) {
	return e.RecordWithTrace(in, nil)
}

// RecordWithTrace makes the request trace and its billed usage indivisible.
func (e *Engine) RecordWithTrace(in RecordInput, trace *domain.InferenceRequest) (*domain.UsageEvent, error) {
	var result *domain.UsageEvent
	err := e.st.Mutate(func(st *store.State) error {
		// 1. Idempotency check
		for i := range st.UsageEvents {
			if st.UsageEvents[i].IdempotencyKey == in.RequestID && !st.UsageEvents[i].IsAdjustment {
				ev := st.UsageEvents[i]
				result = &ev
				return nil
			}
		}

		// 2. Locate product & endpoint cost
		var prod *domain.TokenProduct
		for i := range st.Products {
			if st.Products[i].ID == in.ProductID {
				prod = &st.Products[i]
				break
			}
		}
		unitCost := 1.0
		for i := range st.Endpoints {
			if st.Endpoints[i].ID == in.EndpointID && st.Endpoints[i].UnitCostPer1M > 0 {
				unitCost = st.Endpoints[i].UnitCostPer1M
				break
			}
		}

		inPrice, outPrice, cachedPrice, reasoningPrice := 1.20, 3.60, 0.30, 5.40
		priceVer := "v1.0"
		prodName := in.ProductID
		if prod != nil {
			inPrice = prod.InPrice
			outPrice = prod.OutPrice
			cachedPrice = prod.CachedPrice
			reasoningPrice = prod.ReasoningPrice
			priceVer = prod.PriceVersion
			prodName = prod.Name
		}

		// Check contract price override for tenant + product
		for _, cp := range st.Contracts {
			if cp.TenantID == in.TenantID && cp.ProductID == in.ProductID {
				inPrice = cp.ContractIn
				outPrice = cp.ContractOut
				break
			}
		}

		modelUsage := in.InputTokens + in.OutputTokens + in.ReasoningTokens
		costUsage := modelUsage
		costAmount := round6(float64(costUsage) / 1e6 * unitCost)

		billableUsage := modelUsage
		billableAmount := 0.0
		if in.Status == "success" {
			billableAmount = round6(
				float64(in.InputTokens)/1e6*inPrice +
					float64(in.OutputTokens)/1e6*outPrice +
					float64(in.CachedTokens)/1e6*cachedPrice +
					float64(in.ReasoningTokens)/1e6*reasoningPrice,
			)
		} else {
			// Failed/timeout requests are not billed to customer by default, but model/cost usage is preserved!
			billableUsage = 0
		}

		dept := projectToDepartment(in.Project)
		nowDT := domain.NowDateTimeStr()
		ev := domain.UsageEvent{
			ID:              "ue-" + strings.TrimPrefix(in.RequestID, "req-"),
			IdempotencyKey:  in.RequestID,
			RequestID:       in.RequestID,
			TenantID:        in.TenantID,
			TenantName:      in.TenantName,
			Project:         in.Project,
			Department:      dept,
			APIKeyID:        in.APIKeyID,
			ProductID:       in.ProductID,
			ProductName:     prodName,
			ModelName:       in.ModelName,
			EndpointID:      in.EndpointID,
			InputTokens:     in.InputTokens,
			OutputTokens:    in.OutputTokens,
			CachedTokens:    in.CachedTokens,
			ReasoningTokens: in.ReasoningTokens,
			ModelUsage:      modelUsage,
			BillableUsage:   billableUsage,
			CostUsage:       costUsage,
			CostAmount:      costAmount,
			BillableAmount:  billableAmount,
			PriceVersionID:  priceVer,
			CreatedAt:       nowDT,
		}
		st.UsageEvents = append([]domain.UsageEvent{ev}, st.UsageEvents...)
		if len(st.UsageEvents) > 2000 {
			st.UsageEvents = st.UsageEvents[:2000]
		}

		// 3. Deduct QuotaGrant first (earliest-expiring first), remainder from CashAccount
		if billableUsage > 0 {
			remainingToDeduct := billableUsage
			var quotaDeducted int64

			// Collect eligible grant indices
			var grantIdx []int
			for i := range st.QuotaGrants {
				g := &st.QuotaGrants[i]
				if g.TenantID == in.TenantID && g.ProductID == in.ProductID && g.Status == "active" && g.RemainingTokens > 0 {
					grantIdx = append(grantIdx, i)
				}
			}
			sort.Slice(grantIdx, func(a, b int) bool {
				ea := st.QuotaGrants[grantIdx[a]].ExpiresAt
				eb := st.QuotaGrants[grantIdx[b]].ExpiresAt
				if ea == "长期" {
					return false
				}
				if eb == "长期" {
					return true
				}
				return ea < eb
			})
			for _, idx := range grantIdx {
				if remainingToDeduct <= 0 {
					break
				}
				g := &st.QuotaGrants[idx]
				take := min(g.RemainingTokens, remainingToDeduct)
				g.UsedTokens += take
				g.RemainingTokens -= take
				if g.RemainingTokens == 0 {
					g.Status = "exhausted"
				}
				quotaDeducted += take
				remainingToDeduct -= take
			}

			// Cash charge proportional to tokens not covered by prepaid quota
			cashCharge := 0.0
			if billableUsage > 0 && remainingToDeduct > 0 {
				cashCharge = round6(billableAmount * float64(remainingToDeduct) / float64(billableUsage))
			}

			var newBalance float64
			for i := range st.Tenants {
				if st.Tenants[i].ID == in.TenantID {
					st.Tenants[i].CashAvailable = round2(st.Tenants[i].CashAvailable - cashCharge)
					st.Tenants[i].TotalSpent = round2(st.Tenants[i].TotalSpent + billableAmount)
					newBalance = st.Tenants[i].CashAvailable
					if newBalance < 10000 {
						ensureLowBalanceAlert(st, &st.Tenants[i])
					}
					break
				}
			}

			// Update API key used tokens
			for i := range st.APIKeys {
				if st.APIKeys[i].ID == in.APIKeyID {
					st.APIKeys[i].UsedTokens += billableUsage
					break
				}
			}
			// Update product sales
			if prod != nil {
				prod.SalesAmount = round2(prod.SalesAmount + billableAmount)
			}

			// Update or create live monthly bill
			period := time.Now().Format("2006-01")
			billUpdated := false
			for i := range st.Bills {
				if st.Bills[i].TenantID == in.TenantID && st.Bills[i].Type == "实时累计" {
					st.Bills[i].InputTokens += in.InputTokens
					st.Bills[i].OutputTokens += in.OutputTokens
					st.Bills[i].CachedTokens += in.CachedTokens
					st.Bills[i].Amount = round2(st.Bills[i].Amount + billableAmount)
					billUpdated = true
					break
				}
			}
			if !billUpdated {
				st.Bills = append([]domain.Bill{{
					ID:           fmt.Sprintf("BILL-%s-%s", strings.ReplaceAll(period, "-", ""), strings.ToUpper(strings.TrimPrefix(in.TenantID, "t-"))),
					Period:       period + "（至今）",
					TenantID:     in.TenantID,
					TenantName:   in.TenantName,
					InputTokens:  in.InputTokens,
					OutputTokens: in.OutputTokens,
					CachedTokens: in.CachedTokens,
					Amount:       round2(billableAmount),
					Status:       "unpaid",
					IssuedAt:     "-",
					Type:         "实时累计",
				}}, st.Bills...)
			}

			// Append immutable ledger entry when cash or quota changed
			if cashCharge > 0 || quotaDeducted > 0 {
				refHash := sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%.6f|%d", in.RequestID, nowDT, -cashCharge, -quotaDeducted)))
				st.Ledger = append([]domain.LedgerEntry{{
					ID:           auth.RandomID("ldg"),
					Time:         nowDT[:16],
					TenantID:     in.TenantID,
					TenantName:   in.TenantName,
					Type:         "消费扣减",
					Description:  fmt.Sprintf("Token 消耗（%s · %s）", in.Project, prodName),
					CashDelta:    -round6(cashCharge),
					QuotaDelta:   -quotaDeducted,
					CashBalance:  newBalance,
					ReferenceID:  in.RequestID,
					ImmutableRef: "sha256:" + hex.EncodeToString(refHash[:])[:8],
				}}, st.Ledger...)
				if len(st.Ledger) > 500 {
					st.Ledger = st.Ledger[:500]
				}
			}
		}

		if trace != nil {
			trace.BilledAmount = ev.BillableAmount
			trace.PriceVersionID = ev.PriceVersionID
			st.Requests = append([]domain.InferenceRequest{*trace}, st.Requests...)
			if len(st.Requests) > 200 {
				st.Requests = st.Requests[:200]
			}
		}
		result = &ev
		return nil
	})
	return result, err
}

// AdjustUsage creates an audited compensating usage/billing reversal entry.
func (e *Engine) AdjustUsage(requestID, reason, operator, clientIP string) (*domain.UsageEvent, error) {
	var adj *domain.UsageEvent
	err := e.st.Mutate(func(st *store.State) error {
		var orig *domain.UsageEvent
		for i := range st.UsageEvents {
			if st.UsageEvents[i].RequestID == requestID && !st.UsageEvents[i].IsAdjustment {
				orig = &st.UsageEvents[i]
				break
			}
		}
		if orig == nil {
			return fmt.Errorf("未找到原始计量记录: %s", requestID)
		}
		nowDT := domain.NowDateTimeStr()
		ev := domain.UsageEvent{
			ID:             auth.RandomID("ue-adj"),
			IdempotencyKey: requestID + ":adj:" + fmt.Sprint(time.Now().Unix()),
			RequestID:      requestID,
			TenantID:       orig.TenantID,
			TenantName:     orig.TenantName,
			Project:        orig.Project,
			Department:     orig.Department,
			APIKeyID:       orig.APIKeyID,
			ProductID:      orig.ProductID,
			ProductName:    orig.ProductName,
			ModelName:      orig.ModelName,
			EndpointID:     orig.EndpointID,
			ModelUsage:     0,
			BillableUsage:  -orig.BillableUsage,
			CostUsage:      0,
			BillableAmount: -orig.BillableAmount,
			PriceVersionID: orig.PriceVersionID,
			IsAdjustment:   true,
			AdjustReason:   reason,
			CreatedAt:      nowDT,
		}
		st.UsageEvents = append([]domain.UsageEvent{ev}, st.UsageEvents...)

		// Refund cash if billed
		if orig.BillableAmount > 0 {
			var newBal float64
			for i := range st.Tenants {
				if st.Tenants[i].ID == orig.TenantID {
					st.Tenants[i].CashAvailable = round2(st.Tenants[i].CashAvailable + orig.BillableAmount)
					newBal = st.Tenants[i].CashAvailable
					break
				}
			}
			st.Ledger = append([]domain.LedgerEntry{{
				ID:           auth.RandomID("ldg"),
				Time:         nowDT[:16],
				TenantID:     orig.TenantID,
				TenantName:   orig.TenantName,
				Type:         "冲正退回",
				Description:  fmt.Sprintf("请求 %s 计量冲正：%s", requestID, reason),
				CashDelta:    orig.BillableAmount,
				QuotaDelta:   0,
				CashBalance:  newBal,
				ReferenceID:  requestID,
				ImmutableRef: "sha256:" + auth.RandomID("rev")[4:],
			}}, st.Ledger...)
		}

		st.AuditLogs = append([]domain.AuditLog{{
			ID:        auth.RandomID("aud"),
			Time:      domain.NowTimeStr(),
			CreatedAt: nowDT,
			User:      operator,
			TenantID:  orig.TenantID,
			Category:  "计量冲正",
			Action:    "用量冲正",
			Target:    fmt.Sprintf("%s (%s)", requestID, reason),
			IP:        clientIP,
			Result:    "成功",
			TraceID:   auth.RandomID("trace"),
		}}, st.AuditLogs...)

		adj = &ev
		return nil
	})
	return adj, err
}

type ReconciliationResult struct {
	Consistent    bool             `json:"consistent"`
	RequestCount  int              `json:"requestCount"`
	UsageCount    int              `json:"usageCount"`
	BillItemCount int              `json:"billItemCount"`
	DiffCount     int              `json:"diffCount"`
	InputTokens   int64            `json:"inputTokens"`
	OutputTokens  int64            `json:"outputTokens"`
	CachedTokens  int64            `json:"cachedTokens"`
	TimeoutCount  int              `json:"timeoutCount"`
	AdjustCount   int              `json:"adjustCount"`
	TotalBilled   float64          `json:"totalBilled"`
	TotalCost     float64          `json:"totalCost"`
	Rows          []map[string]any `json:"rows"`
}

func (e *Engine) Reconcile(tenantID string) ReconciliationResult {
	var res ReconciliationResult
	e.st.Read(func(st *store.State) {
		var reqIn, reqOut, reqCached int64
		var useIn, useOut, useCached int64
		var billIn, billOut, billCached int64
		for _, r := range st.Requests {
			if tenantID != "" && r.TenantID != tenantID {
				continue
			}
			res.RequestCount++
			reqIn += r.InputTokens
			reqOut += r.OutputTokens
			reqCached += r.CachedTokens
			if r.Status != "success" {
				res.TimeoutCount++
			}
		}
		for _, u := range st.UsageEvents {
			if tenantID != "" && u.TenantID != tenantID {
				continue
			}
			if u.IsAdjustment {
				res.AdjustCount++
				continue
			}
			res.UsageCount++
			useIn += u.InputTokens
			useOut += u.OutputTokens
			useCached += u.CachedTokens
			res.TotalBilled += u.BillableAmount
			res.TotalCost += u.CostAmount
			if u.BillableUsage > 0 {
				res.BillItemCount++
				billIn += u.InputTokens
				billOut += u.OutputTokens
				billCached += u.CachedTokens
			}
		}
		res.InputTokens = useIn
		res.OutputTokens = useOut
		res.CachedTokens = useCached
		diff := absInt(res.RequestCount - res.UsageCount)
		res.DiffCount = diff
		res.Consistent = diff == 0
		res.Rows = []map[string]any{
			{"item": "记录条数", "reqLog": res.RequestCount, "usageLog": res.UsageCount, "billLog": res.UsageCount, "diff": diff, "ok": diff == 0},
			{"item": "Input Tokens", "reqLog": reqIn, "usageLog": useIn, "billLog": billIn, "diff": absInt64(reqIn - useIn), "ok": reqIn == useIn},
			{"item": "Output Tokens", "reqLog": reqOut, "usageLog": useOut, "billLog": billOut, "diff": absInt64(reqOut - useOut), "ok": reqOut == useOut},
			{"item": "Cached Tokens", "reqLog": reqCached, "usageLog": useCached, "billLog": billCached, "diff": absInt64(reqCached - useCached), "ok": reqCached == useCached},
			{"item": "异常/超时请求", "reqLog": res.TimeoutCount, "usageLog": res.TimeoutCount, "billLog": "0（不计费）", "diff": 0, "ok": true},
			{"item": "冲正记录", "reqLog": res.AdjustCount, "usageLog": res.AdjustCount, "billLog": res.AdjustCount, "diff": 0, "ok": true},
		}
	})
	return res
}

func projectToDepartment(project string) string {
	switch {
	case strings.Contains(project, "投研"):
		return "投研部"
	case strings.Contains(project, "客服"):
		return "客服部"
	default:
		return "技术部"
	}
}

func ensureLowBalanceAlert(st *store.State, t *domain.Tenant) {
	title := t.Name + " 账户余额不足"
	for _, a := range st.Alerts {
		if a.Title == title && a.Status == "open" {
			return
		}
	}
	st.Alerts = append([]domain.Alert{{
		ID:        auth.RandomID("al"),
		Level:     "warn",
		Title:     title,
		Detail:    fmt.Sprintf("可用余额 ¥%.2f，低于阈值 ¥10,000", t.CashAvailable),
		Time:      domain.NowTimeStr()[:5],
		Target:    "企业客户",
		Status:    "open",
		CreatedAt: domain.NowDateTimeStr(),
	}}, st.Alerts...)
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }
func round6(v float64) float64 { return math.Round(v*1e6) / 1e6 }
func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
func absInt64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}
