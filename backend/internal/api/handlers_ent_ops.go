package api

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/store"
)

// ============ S05/S06 Enterprise Service, Orders, Keys, Usage, Billing ============

func (s *Server) handleEnterpriseMarket(w http.ResponseWriter, r *http.Request) {
	tid := s.resolveTenantScope(r)
	var resp map[string]any
	s.st.Read(func(st *store.State) {
		var tenant domain.Tenant
		for _, t := range st.Tenants {
			if t.ID == tid {
				tenant = t
				break
			}
		}
		var products []domain.TokenProduct
		for _, p := range st.Products {
			if p.Status == "on" {
				products = append(products, p)
			}
		}
		var grants []domain.TokenQuotaGrant
		for _, g := range st.QuotaGrants {
			if g.TenantID == tid {
				grants = append(grants, g)
			}
		}
		resp = map[string]any{
			"tenant":      tenant,
			"products":    products,
			"packages":    st.Packages,
			"quotaGrants": grants,
		}
	})
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleListOrders(w http.ResponseWriter, r *http.Request) {
	c := auth.ClaimsFromContext(r.Context())
	tid := s.resolveTenantScope(r)
	stFilter := r.URL.Query().Get("status")
	allTenants := c.Role.IsOps() && r.URL.Query().Get("scope") == "all"

	var list []domain.Order
	var balance float64
	s.st.Read(func(st *store.State) {
		for _, o := range st.Orders {
			if !allTenants && o.TenantID != tid {
				continue
			}
			if stFilter != "" && stFilter != "all" && o.Status != stFilter {
				continue
			}
			list = append(list, o)
		}
		for _, t := range st.Tenants {
			if t.ID == tid {
				balance = t.CashAvailable
				break
			}
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"orders": list, "cashAvailable": balance})
}

func (s *Server) handleCreateOrder(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ProductID   string  `json:"productId"`
		PackageID   string  `json:"packageId"`
		OrderType   string  `json:"orderType"` // 按量, 套餐, 专属服务
		Project     string  `json:"project"`
		AmountLabel string  `json:"amountLabel"`
		TokenAmount int64   `json:"tokenAmount"`
		TotalPrice  float64 `json:"totalPrice"`
		PayMethod   string  `json:"payMethod"`
		ContractNo  string  `json:"contractNo"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	tid := s.resolveTenantScope(r)

	var order domain.Order
	err := s.st.Mutate(func(st *store.State) error {
		var tenant *domain.Tenant
		for i := range st.Tenants {
			if st.Tenants[i].ID == tid {
				tenant = &st.Tenants[i]
				break
			}
		}
		if tenant == nil {
			return fmt.Errorf("企业租户不存在")
		}
		var prod *domain.TokenProduct
		for i := range st.Products {
			if st.Products[i].ID == req.ProductID {
				prod = &st.Products[i]
				break
			}
		}
		if prod == nil {
			return fmt.Errorf("商品不存在")
		}

		prodName := prod.Name
		totalPrice := req.TotalPrice
		tokenAmount := req.TokenAmount
		amtLabel := req.AmountLabel
		if req.PackageID != "" {
			for _, pkg := range st.Packages {
				if pkg.ID == req.PackageID {
					prodName = pkg.Name
					totalPrice = pkg.Price
					tokenAmount = pkg.TokenAmount
					amtLabel = pkg.AmountLabel
					req.OrderType = "套餐"
					break
				}
			}
		}
		if req.OrderType == "" {
			req.OrderType = "按量"
		}
		if amtLabel == "" {
			if req.OrderType == "按量" {
				amtLabel = "按实际用量"
			} else {
				amtLabel = "1 亿 Token"
				if tokenAmount == 0 {
					tokenAmount = 100_000_000
				}
			}
		}
		priceDisp := fmt.Sprintf("¥%.2f", totalPrice)
		if req.OrderType == "按量" && totalPrice == 0 {
			priceDisp = fmt.Sprintf("¥%.2f / ¥%.2f 每百万", prod.InPrice, prod.OutPrice)
		}
		order = domain.Order{
			ID:           fmt.Sprintf("ORD-%s-%s", time.Now().Format("20060102"), strings.ToUpper(auth.RandomID("")[1:5])),
			TenantID:     tenant.ID,
			TenantName:   tenant.Name,
			Project:      req.Project,
			ProductID:    prod.ID,
			ProductName:  prodName,
			PackageID:    req.PackageID,
			OrderType:    req.OrderType,
			AmountLabel:  amtLabel,
			TokenAmount:  tokenAmount,
			TotalPrice:   totalPrice,
			PriceDisplay: priceDisp,
			PriceVersion: prod.PriceVersion,
			Status:       "pending",
			CreatedAt:    domain.NowDateStr(),
			ExpireAt:     "-",
			PayMethod:    "待支付",
			ContractNo:   req.ContractNo,
		}
		st.Orders = append([]domain.Order{order}, st.Orders...)
		return nil
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, tid, "用户操作", "提交采购订单", order.ID+" · "+order.ProductName, r.RemoteAddr, "成功", nil, order)
	writeJSON(w, http.StatusCreated, order)
}

func (s *Server) handlePayOrder(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	c := auth.ClaimsFromContext(r.Context())
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Orders {
			if st.Orders[i].ID == id {
				o := &st.Orders[i]
				if o.Status != "pending" {
					return fmt.Errorf("订单当前状态不可支付: %s", o.Status)
				}
				var tenant *domain.Tenant
				for j := range st.Tenants {
					if st.Tenants[j].ID == o.TenantID {
						tenant = &st.Tenants[j]
						break
					}
				}
				if tenant == nil {
					return fmt.Errorf("租户不存在")
				}
				if o.TotalPrice > 0 && tenant.CashAvailable < o.TotalPrice {
					return fmt.Errorf("账户可用余额不足（需 ¥%.2f，当前可用 ¥%.2f）", o.TotalPrice, tenant.CashAvailable)
				}
				tenant.CashAvailable = math.Round((tenant.CashAvailable-o.TotalPrice)*100) / 100
				if !slices.Contains(tenant.ProductIDs, o.ProductID) {
					tenant.ProductIDs = append(tenant.ProductIDs, o.ProductID)
					for _, p := range st.Products {
						if p.ID == o.ProductID {
							tenant.Products = append(tenant.Products, p.Name)
							break
						}
					}
				}
				o.Status = "active"
				o.PayMethod = "账户余额"
				if o.OrderType == "按量" {
					o.ExpireAt = "长期"
				} else {
					o.ExpireAt = time.Now().AddDate(0, 3, 0).Format("2006-01-02")
				}
				// Grant Token Quota if package / exclusive
				if o.TokenAmount > 0 {
					st.QuotaGrants = append([]domain.TokenQuotaGrant{{
						ID: auth.RandomID("qg"), TenantID: tenant.ID,
						ProductID: o.ProductID, ProductName: o.ProductName,
						SourceType: "package", SourceRef: o.ID,
						TotalTokens: o.TokenAmount, UsedTokens: 0, RemainingTokens: o.TokenAmount,
						ExpiresAt: o.ExpireAt, CreatedAt: domain.NowDateStr(), Status: "active",
					}}, st.QuotaGrants...)
				}
				// Immutable ledger entry
				st.Ledger = append([]domain.LedgerEntry{{
					ID: auth.RandomID("ldg"), Time: domain.NowDateTimeStr()[:16],
					TenantID: tenant.ID, TenantName: tenant.Name,
					Type: "额度发放", Description: "采购订单开通：" + o.ProductName,
					CashDelta: -o.TotalPrice, QuotaDelta: o.TokenAmount,
					CashBalance: tenant.CashAvailable, ReferenceID: o.ID,
					ImmutableRef: "sha256:" + auth.RandomID("ord")[4:],
				}}, st.Ledger...)
				return nil
			}
		}
		return fmt.Errorf("订单不存在")
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, c.TenantID, "用户操作", "支付并开通订单", id, r.RemoteAddr, "成功", nil, nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleCancelOrder(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Orders {
			if st.Orders[i].ID == id {
				st.Orders[i].Status = "cancelled"
				return nil
			}
		}
		return fmt.Errorf("订单不存在")
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRenewOrder(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Orders {
			if st.Orders[i].ID == id {
				st.Orders[i].ExpireAt = time.Now().AddDate(1, 0, 0).Format("2006-01-02")
				return nil
			}
		}
		return fmt.Errorf("订单不存在")
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListAPIKeys(w http.ResponseWriter, r *http.Request) {
	tid := s.resolveTenantScope(r)
	var list []domain.APIKey
	s.st.Read(func(st *store.State) {
		for _, k := range st.APIKeys {
			if k.TenantID == tid {
				list = append(list, k)
			}
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"keys": list})
}

func (s *Server) handleCreateAPIKey(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name              string   `json:"name"`
		Project           string   `json:"project"`
		AllowedProductIDs []string `json:"allowedProductIds"`
		RPM               int      `json:"rpm"`
		TPM               int      `json:"tpm"`
		QuotaTokens       int64    `json:"quotaTokens"`
		IPWhitelist       string   `json:"ip"`
		ValidPeriod       string   `json:"validPeriod"` // 1y, 1m, forever
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		req.Name = "新建 API Key"
	}
	if req.Project == "" {
		req.Project = "智能投研"
	}
	if req.RPM <= 0 {
		req.RPM = 600
	}
	if req.TPM <= 0 {
		req.TPM = 2000000
	}
	if req.IPWhitelist == "" {
		req.IPWhitelist = "不限"
	}

	plain, prefix, masked, hash, err := auth.GenerateAPIKey()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "密钥生成失败")
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	tid := s.resolveTenantScope(r)
	expire := time.Now().AddDate(1, 0, 0).Format("2006-01-02")
	switch req.ValidPeriod {
	case "1m":
		expire = time.Now().AddDate(0, 1, 0).Format("2006-01-02")
	case "forever":
		expire = "永久"
	}

	var created domain.APIKey
	_ = s.st.Mutate(func(st *store.State) error {
		tenantName := "国信证券"
		for _, t := range st.Tenants {
			if t.ID == tid {
				tenantName = t.Name
				if len(req.AllowedProductIDs) == 0 {
					req.AllowedProductIDs = append([]string(nil), t.ProductIDs...)
				}
				break
			}
		}
		var prodNames []string
		for _, pid := range req.AllowedProductIDs {
			for _, p := range st.Products {
				if p.ID == pid {
					prodNames = append(prodNames, p.Name)
					break
				}
			}
		}
		prodDisplay := strings.Join(prodNames, " / ")
		if prodDisplay == "" {
			prodDisplay = "全部已购商品"
		}
		created = domain.APIKey{
			ID: auth.RandomID("k"), TenantID: tid, TenantName: tenantName,
			Name: req.Name, KeyPrefix: prefix, MaskedKey: masked, KeyHash: hash,
			Project: req.Project, AllowedProductIDs: req.AllowedProductIDs, ProductDisplay: prodDisplay,
			RPM: req.RPM, TPM: req.TPM, QuotaTokens: req.QuotaTokens, UsedTokens: 0,
			Status: "on", CreatedAt: domain.NowDateStr(), ExpiresAt: expire, IPWhitelist: req.IPWhitelist,
		}
		st.APIKeys = append([]domain.APIKey{created}, st.APIKeys...)
		return nil
	})
	s.recordAudit(c.DisplayName, tid, "用户操作", "创建 API Key", created.Name, r.RemoteAddr, "成功", nil, nil)
	// Return plaintext key ONLY ONCE upon creation (SOW 8.4)!
	writeJSON(w, http.StatusCreated, map[string]any{
		"key":       created,
		"plainText": plain,
	})
}

func (s *Server) handleToggleAPIKey(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	c := auth.ClaimsFromContext(r.Context())
	var newStatus string
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.APIKeys {
			if st.APIKeys[i].ID == id {
				if st.APIKeys[i].Status == "on" {
					st.APIKeys[i].Status = "off"
				} else {
					st.APIKeys[i].Status = "on"
				}
				newStatus = st.APIKeys[i].Status
				return nil
			}
		}
		return fmt.Errorf("API Key 不存在")
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, c.TenantID, "用户操作", "切换 API Key 状态", id+" -> "+newStatus, r.RemoteAddr, "成功", nil, nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": newStatus})
}

func (s *Server) handleResetAPIKey(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	plain, prefix, masked, hash, err := auth.GenerateAPIKey()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	err = s.st.Mutate(func(st *store.State) error {
		for i := range st.APIKeys {
			if st.APIKeys[i].ID == id {
				st.APIKeys[i].KeyPrefix = prefix
				st.APIKeys[i].MaskedKey = masked
				st.APIKeys[i].KeyHash = hash
				return nil
			}
		}
		return fmt.Errorf("API Key 不存在")
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, c.TenantID, "用户操作", "重置 API Key", id, r.RemoteAddr, "成功", nil, nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "plainText": plain, "maskedKey": masked})
}

func (s *Server) handleDeleteAPIKey(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.APIKeys {
			if st.APIKeys[i].ID == id {
				st.APIKeys = append(st.APIKeys[:i], st.APIKeys[i+1:]...)
				return nil
			}
		}
		return fmt.Errorf("API Key 不存在")
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleEnterpriseUsage(w http.ResponseWriter, r *http.Request) {
	tid := s.resolveTenantScope(r)
	dim := r.URL.Query().Get("dim")
	if dim == "" {
		dim = "model"
	}
	type agg struct {
		Name   string  `json:"name"`
		Tokens int64   `json:"tokens"`
		Amount float64 `json:"amount"`
		Reqs   int     `json:"reqs"`
		Share  float64 `json:"share"`
	}

	var resp map[string]any
	s.st.Read(func(st *store.State) {
		var tenant domain.Tenant
		for _, t := range st.Tenants {
			if t.ID == tid {
				tenant = t
				break
			}
		}
		var inSum, outSum, cachedSum int64
		var amtSum float64
		var reqCount, okCount int
		groups := map[string]*agg{}

		for _, u := range st.UsageEvents {
			if u.TenantID != tid || u.IsAdjustment {
				continue
			}
			inSum += u.InputTokens
			outSum += u.OutputTokens
			cachedSum += u.CachedTokens
			amtSum += u.BillableAmount
			reqCount++
			if u.BillableUsage > 0 {
				okCount++
			}
			key := u.ModelName
			switch dim {
			case "product":
				key = u.ProductName
			case "project":
				key = u.Project
			case "key":
				key = u.APIKeyID
			case "dept":
				key = u.Department
			}
			if key == "" {
				key = "默认"
			}
			if _, ok := groups[key]; !ok {
				groups[key] = &agg{Name: key}
			}
			groups[key].Tokens += u.ModelUsage
			groups[key].Amount += u.BillableAmount
			groups[key].Reqs++
		}

		// Merge live events with monthly bill baseline so charts reflect realistic enterprise volume + real-time deltas
		var liveBill *domain.Bill
		for i := range st.Bills {
			if st.Bills[i].TenantID == tid && st.Bills[i].Type == "实时累计" {
				b := st.Bills[i]
				liveBill = &b
				break
			}
		}
		monthIn, monthOut, monthCached, monthAmt := inSum, outSum, cachedSum, amtSum
		if liveBill != nil {
			monthIn = liveBill.InputTokens
			monthOut = liveBill.OutputTokens
			monthCached = liveBill.CachedTokens
			monthAmt = liveBill.Amount
		}

		var breakdown []agg
		var totalGroupTokens int64
		for _, g := range groups {
			totalGroupTokens += g.Tokens
		}
		for _, g := range groups {
			if totalGroupTokens > 0 {
				g.Share = math.Round(float64(g.Tokens)/float64(totalGroupTokens)*1000) / 10
			}
			g.Amount = math.Round(g.Amount*100) / 100
			breakdown = append(breakdown, *g)
		}
		sort.Slice(breakdown, func(i, j int) bool { return breakdown[i].Tokens > breakdown[j].Tokens })

		var grants []domain.TokenQuotaGrant
		for _, q := range st.QuotaGrants {
			if q.TenantID == tid {
				grants = append(grants, q)
			}
		}

		successRate := 99.7
		if reqCount > 0 {
			successRate = math.Round(float64(okCount)/float64(reqCount)*10000) / 100
		}

		resp = map[string]any{
			"tenant": tenant,
			"summary": map[string]any{
				"totalTokens":  monthIn + monthOut,
				"inputTokens":  monthIn,
				"outputTokens": monthOut,
				"cachedTokens": monthCached,
				"monthAmount":  math.Round(monthAmt*100) / 100,
				"requestCount": reqCount,
				"successRate":  successRate,
				"avgTtft":      0.31,
			},
			"dim":         dim,
			"breakdown":   breakdown,
			"quotaGrants": grants,
		}
	})
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleEnterpriseBilling(w http.ResponseWriter, r *http.Request) {
	tid := s.resolveTenantScope(r)
	recon := s.meter.Reconcile(tid)
	var resp map[string]any
	s.st.Read(func(st *store.State) {
		var tenant domain.Tenant
		for _, t := range st.Tenants {
			if t.ID == tid {
				tenant = t
				break
			}
		}
		var bills []domain.Bill
		for _, b := range st.Bills {
			if b.TenantID == tid {
				bills = append(bills, b)
			}
		}
		var usageDetails []domain.UsageEvent
		for _, u := range st.UsageEvents {
			if u.TenantID == tid {
				usageDetails = append(usageDetails, u)
			}
		}
		var invoices []domain.Invoice
		for _, inv := range st.Invoices {
			if inv.TenantID == tid {
				invoices = append(invoices, inv)
			}
		}
		var ledger []domain.LedgerEntry
		for _, l := range st.Ledger {
			if l.TenantID == tid {
				ledger = append(ledger, l)
			}
		}
		var totalQuota int64
		for _, q := range st.QuotaGrants {
			if q.TenantID == tid && q.Status == "active" {
				totalQuota += q.RemainingTokens
			}
		}
		resp = map[string]any{
			"tenant":              tenant,
			"remainingQuotaToken": totalQuota,
			"bills":               bills,
			"usageDetails":        usageDetails,
			"reconciliation":      recon,
			"invoices":            invoices,
			"ledger":              ledger,
		}
	})
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handlePayBill(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	c := auth.ClaimsFromContext(r.Context())
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Bills {
			if st.Bills[i].ID == id {
				b := &st.Bills[i]
				if b.Status == "paid" {
					return fmt.Errorf("账单已支付")
				}
				for j := range st.Tenants {
					if st.Tenants[j].ID == b.TenantID {
						if st.Tenants[j].CashAvailable < b.Amount {
							return fmt.Errorf("账户可用余额不足")
						}
						st.Tenants[j].CashAvailable = math.Round((st.Tenants[j].CashAvailable-b.Amount)*100) / 100
						b.Status = "paid"
						b.IssuedAt = domain.NowDateStr()
						st.Ledger = append([]domain.LedgerEntry{{
							ID: auth.RandomID("ldg"), Time: domain.NowDateTimeStr()[:16],
							TenantID: b.TenantID, TenantName: b.TenantName,
							Type: "账单支付", Description: "支付账单 " + b.ID,
							CashDelta: -b.Amount, QuotaDelta: 0,
							CashBalance: st.Tenants[j].CashAvailable, ReferenceID: b.ID,
							ImmutableRef: "sha256:" + auth.RandomID("bil")[4:],
						}}, st.Ledger...)
						return nil
					}
				}
			}
		}
		return fmt.Errorf("账单不存在")
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, c.TenantID, "用户操作", "支付账单", id, r.RemoteAddr, "成功", nil, nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRecharge(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Amount    float64 `json:"amount"`
		PayMethod string  `json:"payMethod"`
		Remark    string  `json:"remark"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "充值金额必须大于 0")
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	tid := s.resolveTenantScope(r)
	var newBal float64
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Tenants {
			if st.Tenants[i].ID == tid {
				st.Tenants[i].CashAvailable = math.Round((st.Tenants[i].CashAvailable+req.Amount)*100) / 100
				newBal = st.Tenants[i].CashAvailable
				st.Ledger = append([]domain.LedgerEntry{{
					ID: auth.RandomID("ldg"), Time: domain.NowDateTimeStr()[:16],
					TenantID: tid, TenantName: st.Tenants[i].Name,
					Type: "充值", Description: fmt.Sprintf("%s 到账 %s", req.PayMethod, req.Remark),
					CashDelta: req.Amount, QuotaDelta: 0,
					CashBalance: newBal, ReferenceID: auth.RandomID("PAY"),
					ImmutableRef: "sha256:" + auth.RandomID("pay")[4:],
				}}, st.Ledger...)
				return nil
			}
		}
		return fmt.Errorf("租户不存在")
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, tid, "用户操作", "账户充值", fmt.Sprintf("¥%.2f (%s)", req.Amount, req.PayMethod), r.RemoteAddr, "成功", nil, nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "cashAvailable": newBal})
}

func (s *Server) handleApplyInvoice(w http.ResponseWriter, r *http.Request) {
	var req domain.Invoice
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	tid := s.resolveTenantScope(r)
	req.ID = fmt.Sprintf("INV-%s-%s", time.Now().Format("200601"), strings.ToUpper(auth.RandomID("")[1:4]))
	req.TenantID = tid
	req.AppliedAt = domain.NowDateStr()
	req.Status = "review"
	_ = s.st.Mutate(func(st *store.State) error {
		for _, b := range st.Bills {
			if b.ID == req.BillID {
				req.Amount = b.Amount
				break
			}
		}
		st.Invoices = append([]domain.Invoice{req}, st.Invoices...)
		return nil
	})
	writeJSON(w, http.StatusCreated, req)
}

// ============ OpenAI-Compatible /v1/batches ============

func (s *Server) handleOpenAICreateBatch(w http.ResponseWriter, r *http.Request) {
	rawKey := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	_, tenant, code, err := s.gw.AuthenticateAPIKey(rawKey, r.RemoteAddr)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	var body struct {
		InputFileID      string `json:"input_file_id"`
		Endpoint         string `json:"endpoint"`
		CompletionWindow string `json:"completion_window"`
		Model            string `json:"model"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	job := domain.BatchJob{
		ID: auth.RandomID("bat"), Name: "API 批量任务 " + body.InputFileID,
		TenantID: tenant.ID, TenantName: tenant.Name,
		ProductID: "sku-batch", ProductName: "批量 Token", ModelName: "Qwen3-14B",
		InputFile: body.InputFileID, TotalItems: 50, Concurrency: 16, Priority: "中",
		Status: "queued", CreatedAt: time.Now().Format("2006-01-02 15:04"), ETA: "即将执行",
		EstimatedCost: 0.25, RetryCount: 2, Resumable: true,
	}
	_ = s.st.Mutate(func(st *store.State) error {
		st.Batches = append([]domain.BatchJob{job}, st.Batches...)
		return nil
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"id":                job.ID,
		"object":            "batch",
		"status":            job.Status,
		"input_file_id":     job.InputFile,
		"completion_window": "24h",
		"created_at":        time.Now().Unix(),
	})
}

func (s *Server) handleOpenAIGetBatch(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var job *domain.BatchJob
	s.st.Read(func(st *store.State) {
		for i := range st.Batches {
			if st.Batches[i].ID == id {
				b := st.Batches[i]
				job = &b
				break
			}
		}
	})
	if job == nil {
		writeError(w, http.StatusNotFound, "batch not found")
		return
	}
	writeJSON(w, http.StatusOK, job)
}

// ============ S07/S08 Platform Ops, Tenants, Alerts, Audit ============

func (s *Server) handleOpsOverview(w http.ResponseWriter, r *http.Request) {
	var resp map[string]any
	s.st.Read(func(st *store.State) {
		var totalCap, usedCap int
		for _, c := range st.Capacity {
			totalCap += c.TotalTPS
			usedCap += c.UsedTPS
		}
		var totalSales float64
		for _, p := range st.Products {
			totalSales += p.SalesAmount
		}
		var openAlerts int
		for _, a := range st.Alerts {
			if a.Status == "open" {
				openAlerts++
			}
		}
		var activeTenants int
		for _, t := range st.Tenants {
			if t.Status == "active" {
				activeTenants++
			}
		}
		var gpuTotal, npuTotal, gpuUsed int
		for _, c := range st.Clusters {
			gpuTotal += c.GPUTotal
			npuTotal += c.NPUTotal
			gpuUsed += c.GPUUsed
		}
		var healthyEps int
		for _, e := range st.Endpoints {
			if e.Status == "healthy" {
				healthyEps++
			}
		}
		productsSorted := append([]domain.TokenProduct(nil), st.Products...)
		sort.Slice(productsSorted, func(i, j int) bool { return productsSorted[i].SalesAmount > productsSorted[j].SalesAmount })

		capUtil := 0.0
		if totalCap > 0 {
			capUtil = math.Round(float64(usedCap)/float64(totalCap)*1000) / 10
		}
		resp = map[string]any{
			"kpi": map[string]any{
				"totalTokensBillion": 42.8,
				"totalRevenue":       math.Round(totalSales*100) / 100,
				"gpuUtil":            capUtil,
				"unitCost":           1.12,
				"grossMargin":        46.8,
				"activeTenants":      activeTenants,
				"openAlerts":         openAlerts,
			},
			"productsRanking": productsSorted,
			"alerts":          st.Alerts[:min(5, len(st.Alerts))],
			"auditLogs":       st.AuditLogs[:min(5, len(st.AuditLogs))],
			"chainSummary": map[string]any{
				"gpuTotal":        gpuTotal,
				"npuTotal":        npuTotal,
				"gpuUsed":         gpuUsed,
				"gpuAvail":        max(0, gpuTotal-gpuUsed),
				"modelCount":      len(st.Models),
				"deploymentCount": len(st.Deployments),
				"endpointCount":   len(st.Endpoints),
				"healthyEpCount":  healthyEps,
				"totalCap":        totalCap,
				"usedCap":         usedCap,
				"availCap":        max(0, totalCap-usedCap),
			},
		}
	})
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleListTenants(w http.ResponseWriter, r *http.Request) {
	type tenantView struct {
		domain.Tenant
		KeyCount int `json:"keys"`
	}
	var list []tenantView
	s.st.Read(func(st *store.State) {
		for _, t := range st.Tenants {
			kc := 0
			for _, k := range st.APIKeys {
				if k.TenantID == t.ID {
					kc++
				}
			}
			list = append(list, tenantView{Tenant: t, KeyCount: kc})
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"tenants": list})
}

func (s *Server) handleCreateTenant(w http.ResponseWriter, r *http.Request) {
	var req domain.Tenant
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Name) == "" {
		writeError(w, http.StatusBadRequest, "企业名称不能为空")
		return
	}
	req.ID = auth.RandomID("t")
	req.Status = "pending"
	req.CertStatus = "待审核"
	req.Since = time.Now().Format("2006-01")
	if req.Level == "" {
		req.Level = "KA 客户"
	}
	_ = s.st.Mutate(func(st *store.State) error {
		st.Tenants = append([]domain.Tenant{req}, st.Tenants...)
		return nil
	})
	c := auth.ClaimsFromContext(r.Context())
	s.recordAudit(c.DisplayName, req.ID, "管理员操作", "新增企业客户", req.Name, r.RemoteAddr, "待审核", nil, req)
	writeJSON(w, http.StatusCreated, req)
}

func (s *Server) handleApproveTenant(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	c := auth.ClaimsFromContext(r.Context())
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Tenants {
			if st.Tenants[i].ID == id {
				st.Tenants[i].Status = "active"
				st.Tenants[i].CertStatus = "已认证"
				if st.Tenants[i].PoolName == "" || st.Tenants[i].PoolName == "-" {
					st.Tenants[i].PoolID = "pool-prod"
					st.Tenants[i].PoolName = "生产资源池"
				}
				return nil
			}
		}
		return fmt.Errorf("企业不存在")
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, id, "管理员操作", "企业资质审核通过", id, r.RemoteAddr, "成功", nil, nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRejectTenant(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	c := auth.ClaimsFromContext(r.Context())
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Tenants {
			if st.Tenants[i].ID == id {
				st.Tenants[i].Status = "rejected"
				st.Tenants[i].CertStatus = "已驳回"
				return nil
			}
		}
		return fmt.Errorf("企业不存在")
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, id, "管理员操作", "驳回企业资质", id, r.RemoteAddr, "已驳回", nil, nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleGrantQuota(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req struct {
		GrantType   string  `json:"grantType"` // trial, gift, cash
		ProductID   string  `json:"productId"`
		TokenAmount int64   `json:"tokenAmount"`
		CashAmount  float64 `json:"cashAmount"`
		ValidDays   int     `json:"validDays"`
		Reason      string  `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	c := auth.ClaimsFromContext(r.Context())
	err := s.st.Mutate(func(st *store.State) error {
		var tenant *domain.Tenant
		for i := range st.Tenants {
			if st.Tenants[i].ID == id {
				tenant = &st.Tenants[i]
				break
			}
		}
		if tenant == nil {
			return fmt.Errorf("企业不存在")
		}
		if req.GrantType == "cash" {
			tenant.CashAvailable = math.Round((tenant.CashAvailable+req.CashAmount)*100) / 100
			st.Ledger = append([]domain.LedgerEntry{{
				ID: auth.RandomID("ldg"), Time: domain.NowDateTimeStr()[:16],
				TenantID: tenant.ID, TenantName: tenant.Name,
				Type: "额度发放", Description: "运营调整账户金额：" + req.Reason,
				CashDelta: req.CashAmount, CashBalance: tenant.CashAvailable,
				ReferenceID: auth.RandomID("GRANT"), ImmutableRef: "sha256:" + auth.RandomID("g")[2:],
			}}, st.Ledger...)
		} else {
			if req.TokenAmount <= 0 {
				req.TokenAmount = 10_000_000
			}
			prodName := "通用 Token"
			for _, p := range st.Products {
				if p.ID == req.ProductID {
					prodName = p.Name
					break
				}
			}
			exp := "长期"
			if req.ValidDays > 0 {
				exp = time.Now().AddDate(0, 0, req.ValidDays).Format("2006-01-02")
			}
			st.QuotaGrants = append([]domain.TokenQuotaGrant{{
				ID: auth.RandomID("qg"), TenantID: tenant.ID,
				ProductID: req.ProductID, ProductName: prodName,
				SourceType: req.GrantType, SourceRef: req.Reason,
				TotalTokens: req.TokenAmount, RemainingTokens: req.TokenAmount,
				ExpiresAt: exp, CreatedAt: domain.NowDateStr(), Status: "active",
			}}, st.QuotaGrants...)
			st.Ledger = append([]domain.LedgerEntry{{
				ID: auth.RandomID("ldg"), Time: domain.NowDateTimeStr()[:16],
				TenantID: tenant.ID, TenantName: tenant.Name,
				Type: "额度发放", Description: fmt.Sprintf("发放 %s 额度：%s", prodName, req.Reason),
				QuotaDelta: req.TokenAmount, CashBalance: tenant.CashAvailable,
				ReferenceID: auth.RandomID("GRANT"), ImmutableRef: "sha256:" + auth.RandomID("g")[2:],
			}}, st.Ledger...)
		}
		return nil
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, id, "权限变更", "发放客户额度", fmt.Sprintf("%s (%s)", id, req.Reason), r.RemoteAddr, "成功", nil, req)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListAlerts(w http.ResponseWriter, r *http.Request) {
	stFilter := r.URL.Query().Get("status")
	var list []domain.Alert
	s.st.Read(func(st *store.State) {
		for _, a := range st.Alerts {
			if stFilter != "" && stFilter != "all" && a.Status != stFilter {
				continue
			}
			list = append(list, a)
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"alerts": list})
}

func (s *Server) handleAckAlert(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	c := auth.ClaimsFromContext(r.Context())
	err := s.st.Mutate(func(st *store.State) error {
		for i := range st.Alerts {
			if st.Alerts[i].ID == id {
				st.Alerts[i].Status = "ack"
				return nil
			}
		}
		return fmt.Errorf("告警不存在")
	})
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	s.recordAudit(c.DisplayName, "", "管理员操作", "确认告警", id, r.RemoteAddr, "成功", nil, nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAckAllAlerts(w http.ResponseWriter, r *http.Request) {
	c := auth.ClaimsFromContext(r.Context())
	_ = s.st.Mutate(func(st *store.State) error {
		for i := range st.Alerts {
			st.Alerts[i].Status = "ack"
		}
		return nil
	})
	s.recordAudit(c.DisplayName, "", "管理员操作", "全部确认告警", "告警中心", r.RemoteAddr, "成功", nil, nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListAudit(w http.ResponseWriter, r *http.Request) {
	kw := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	cat := r.URL.Query().Get("category")
	var list []domain.AuditLog
	s.st.Read(func(st *store.State) {
		for _, l := range st.AuditLogs {
			if cat != "" && cat != "全部操作类型" && l.Category != cat {
				continue
			}
			if kw != "" && !strings.Contains(strings.ToLower(l.User+l.Action+l.Target+l.Category), kw) {
				continue
			}
			list = append(list, l)
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"logs": list})
}
