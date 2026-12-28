// Command seed presets an isolated demo store for browser E2E of the M2/M3
// contract activation / termination chain (architecture-review supplement).
//
// QA fixture only — NOT wired into the production startup path. It writes an
// empty temporary directory (never the repo data/ dir) and seeds, via the real
// store/identity packages, the identity subjects + M1 supply/line capacity +
// M2 customer/requirement/price/project + M3 routing chain state that the
// full browser flow needs. The contract itself is created through the real
// /api/v2 HTTP endpoints during the E2E so it exercises the actual write path.
package main

import (
	"context"
	"flag"
	"log"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/store"
)

func meta(id string, rev uint64, actor string) domain.Metadata {
	now := "2026-12-28T00:00:00Z"
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: rev, CreatedAt: now, UpdatedAt: now, ActorID: actor}
}

func main() {
	path := flag.String("data", "", "state.json path (must be in an empty dir)")
	flag.Parse()
	if *path == "" {
		log.Fatal("usage: seed -data /tmp/.../state.json")
	}

	st, err := store.Open(*path, nil) // seeds demo users + legacy S01–S08 baseline
	if err != nil {
		log.Fatalf("store open: %v", err)
	}
	defer func() {
		if err := st.Close(); err != nil {
			log.Printf("close: %v", err)
		}
	}()

	mgr := auth.NewManager("token-factory-local-dev-secret-2026") // demo dev secret (browser mints matching JWTs)
	svc := identity.New(st, mgr, true,
		identity.WithBootstrapAdmin("usr-ops-1", "管理员"),
		identity.WithDemoKeys(store.DemoGuosenAPIKey, store.DemoCMBAPIKey, store.DemoEmbedAPIKey))
	if err := svc.Bootstrap(context.Background()); err != nil {
		log.Fatalf("bootstrap: %v", err)
	}
	if err := svc.SeedDemoIdentities(context.Background()); err != nil {
		log.Fatalf("seed demo identities: %v", err)
	}

	// M0/M1/M2/M3 role subjects → memberships + grants (M0–M3 action matrix).
	for _, s := range subjects {
		seedSubject(st, s.subject, s.role, s.actions)
	}

	if err := seedState(st); err != nil {
		log.Fatalf("seed fixtures: %v", err)
	}
	log.Printf("seeded %s (identity + M1 line/capacity + M2 + M3 chain)", *path)
}

type subj struct {
	subject string
	role    string
	actions []string
}

var subjects = []subj{
	// M1 producer roles
	{"usr-planner", "planner", []string{"demand.submit", "offer.read", "demand.read", "charge.read", "capacity.read", "requirement.read", "plan.read", "plan.write", "reservation.read", "reservation.write"}},
	{"usr-engineer", "engineer", []string{"recipe.write", "recipe.read", "baseline.read"}},
	{"usr-qa", "qa", []string{"baseline.publish", "recipe.read", "baseline.read"}},
	{"usr-ops", "ops", []string{"line.deploy", "line.isolate", "line.switch", "alert.manage", "request.read", "line.read", "capacity.read", "stream", "plan.read", "reservation.read", "reservation.write", "contract.activate", "routing.policy", "routing.replay", "routing.trace", "batch.write", "batch.read", "usage.read", "cost.import", "cost.allocate", "cost.read", "profit.read", "profit.export", "analytics.read"}},
	// M2 commerce roles
	{"usr-commerce", "commerce", []string{"product.write", "price.publish", "cost.read", "customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "price.read", "contract.read", "contract.write", "contract.sign", "contract.activate", "package.manage", "project.manage", "entitlement.read"}},
	{"usr-sales", "sales", []string{"customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "price.read", "contract.read", "reservation.read", "contract.write", "contract.sign", "discount.submit", "cost.read", "request.read", "export", "stream"}},
	// M0 finance / owner / M3 roles. M4 actions per M4-CONTRACTS §4.2.
	{"usr-finance", "finance", []string{"allocation.write", "bill.close", "bill.read", "bill.reverse", "profit.read", "charge.read", "export", "price.read", "contract.read", "account.manage", "account.recharge", "account.write", "account.reverse", "account.read", "usage.read", "billing.read", "package.manage", "bill.adjust", "bill.pay", "bill.invoice", "reconciliation.read", "reconciliation.write", "cost.import", "cost.allocate", "cost.read", "profit.export", "analytics.read", "period.close"}},
	{"usr-tenant-finance", "tenant_finance", []string{"account.manage", "account.read", "usage.read", "billing.read", "bill.read", "invoice.manage", "export", "price.read", "contract.read", "bill.invoice", "reconciliation.read", "reconciliation.write", "profit.read", "profit.export", "analytics.read"}},
	{"usr-owner", "owner", []string{"goal.write", "budget.write", "profit.read", "profit.export", "analytics.read", "export"}},
	{"usr-dispatcher", "dispatcher", []string{"routing.policy", "routing.replay", "routing.trace", "policy.publish", "price.read", "price.publish"}},
	{"usr-developer", "developer", []string{"routing.trace", "batch.write", "batch.read", "invoke", "request.read", "export", "stream", "entitlement.read"}},
	{"usr-tenant-admin", "tenant_admin", []string{"routing.trace", "batch.write", "batch.read", "account.recharge", "project.manage", "key.manage", "entitlement.read"}},
}

func fieldsForSeed(action string) []string {
	switch action {
	case "department.manage", "member.manage", "grant.manage":
		return []string{"id", "factoryId", "revision", "createdAt", "updatedAt", "actorId", "name", "subject", "department", "enabled", "role", "action", "scope", "fields", "effect", "revoked"}
	case "request.read", "usage.read":
		return []string{
			// InferenceRequest
			"id", "createdAt", "time", "tenantId", "tenant", "project", "apiKeyId", "key",
			"productId", "product", "productCode", "model", "ep", "routeStrategy", "routeReason",
			"in", "out", "cached", "reasoning", "latency", "ttft", "stream", "upstreamMode",
			"status", "errorMessage", "clientIp", "billedAmount", "priceVersionId",
			// usage breakdown aggregates
			"tokens", "reqs", "share",
			// UsageEvent
			"idempotencyKey", "requestId", "tenantName", "department", "productName", "modelName",
			"endpointId", "inputTokens", "outputTokens", "cachedTokens", "reasoningTokens",
			"modelUsage", "billableUsage", "costUsage", "costAmount", "billableAmount",
			"isAdjustment", "adjustReason",
			// TokenQuotaGrant
			"sourceType", "sourceRef", "totalTokens", "usedTokens", "remainingTokens", "expiresAt",
			// BatchJob
			"name", "endpointId", "inputFile", "outputFile", "total", "done", "failed", "running",
			"concurrency", "priority", "created", "eta", "estimatedCost", "actualCost", "retryCount", "resumable",
			// Order
			"packageId", "type", "amount", "tokenAmount", "totalPrice", "price", "priceVersion",
			"expire", "pay", "contract",
			// APIKey (masked key + prefix only; never plaintext)
			"keyPrefix", "allowedProductIds", "rpm", "tpm", "quotaTokens",
		}
	case "cost.read", "profit.read":
		return []string{
			"id", "createdAt", "time", "tenantId", "tenant", "tenantName", "project", "projectId",
			"department", "model", "modelName", "productName", "status", "amount",
			"costUsage", "costAmount", "billableUsage", "billableAmount", "modelUsage", "priceVersionId",
		}
	case "bill.read":
		return []string{
			// Bill
			"id", "period", "tenantId", "tenant", "tenantName", "inputTokens", "outputTokens",
			"cachedTokens", "amount", "status", "date", "type",
			// UsageEvent (usageDetails)
			"idempotencyKey", "requestId", "project", "department", "apiKeyId", "productId",
			"productName", "modelName", "endpointId", "reasoningTokens", "modelUsage",
			"billableUsage", "costUsage", "costAmount", "billableAmount", "priceVersionId",
			"isAdjustment", "adjustReason", "createdAt",
			// Invoice
			"billId", "invoiceType", "title", "taxNo", "email", "appliedAt",
			// LedgerEntry
			"time", "description", "cashDelta", "quotaDelta", "cashBalance", "referenceId", "immutableRef",
		}
	default:
		return []string{}
	}
}

func seedSubject(st *store.Store, subject, role string, actions []string) {
	if err := st.Mutate(func(s *store.State) error {
		id := &s.Identity
		has := false
		for _, m := range id.Members {
			if m.Subject == subject && m.Department == "dept-default" {
				has = true
				break
			}
		}
		if !has {
			id.Members = append(id.Members, domain.Membership{Metadata: meta("mem-"+subject, 1, "system"), Subject: subject, Department: "dept-default", Enabled: true})
		}
		for _, a := range actions {
			id.Grants = append(id.Grants, domain.RoleGrant{
				Metadata: meta("g-"+subject+"-"+a, 1, "system"), Subject: subject, Department: "dept-default",
				Role: role, Action: a, Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
				Fields: fieldsForSeed(a), Effect: "allow",
			})
		}
		return nil
	}); err != nil {
		log.Fatalf("seed subject %s: %v", subject, err)
	}
}

func seedState(st *store.Store) error {
	return st.Mutate(func(s *store.State) error {
		m1 := &s.M1
		// M1 supply + certified line capacity (serving mixed line with large sellable capacity).
		m1.Offers = append(m1.Offers, domain.Offer{
			Provider: "mock-provider", ExternalID: "offer-a100", Machine: "A100", Cards: 8,
			Region: "华东-杭州", Rate: "42.8", BillFrom: "2026-01-01T00:00:00Z", BillTo: "2027-01-01T00:00:00Z",
		})
		m1.Lines = append(m1.Lines, domain.Line{
			Metadata: meta("line-e2e", 1, "system"), Name: "E2E 混合产线", ModelID: "tf-general",
			RecipeVersionID: "rcp-e2e", Topology: "mixed", Status: "serving",
		})
		m1.CapacitySnapshots = append(m1.CapacitySnapshots, domain.CapacitySnapshot{
			Metadata: meta("cap-e2e", 1, "system"), LineID: "line-e2e", Scenario: "commission",
			Start: "2026-01-01T00:00:00Z", End: "2027-01-01T00:00:00Z", Topology: "mixed",
			InputTps: 200000, OutputTps: 40000, Bottleneck: "mixed",
			SellableInputTps: 200000, SellableOutputTps: 40000,
		})

		m2 := &s.M2
		m2.Customers = append(m2.Customers, domain.Customer{
			Metadata: meta("cust-e2e", 1, "system"), TenantID: "t-gx", Name: "国信证券 E2E 客户",
			Channel: "direct", Department: "dept-default", SalesID: "usr-sales", Status: "active",
		})
		m2.Requirements = append(m2.Requirements, domain.Requirement{
			Metadata: meta("req-e2e", 1, "system"), CustomerID: "cust-e2e",
			Source: domain.RequirementInput{Kind: "independent", InputTps: 50000, OutputTps: 10000},
			Spec:   domain.ServiceSpec{InputTps: 50000, OutputTps: 10000, SLA: "99.9%", Timezone: "Asia/Shanghai"}, Status: "normalized",
		})
		m2.PriceBases = append(m2.PriceBases, domain.PriceBase{
			Metadata: meta("pb-e2e", 1, "system"), SKUCode: "tf-general", Version: "v1",
			Scope: domain.Scope{FactoryID: domain.DefaultFactoryID}, Status: "active",
			Rules: []domain.PriceRule{{Kind: "standard", InputRate: "2", HitRate: "0.5", OutputRate: "8"}},
		})
		m2.Projects = append(m2.Projects, domain.Project{
			Metadata: meta("proj-e2e", 1, "system"), TenantID: "t-gx", CustomerID: "cust-e2e", Name: "国信 E2E 项目", Status: "active",
		})

		// M3 routing chain: routing product bound to the serving line, time bands,
		// calendar, authorized discount and an open account for the tenant.
		m3 := &s.M3
		m3.RoutingProducts = append(m3.RoutingProducts, domain.RoutingProduct{
			Metadata: meta("prod-e2e", 1, "system"), SKUCode: "tf-general", Name: "E2E 智能商品", Kind: "smart", Status: "active",
		})
		m3.SupplyBindings = append(m3.SupplyBindings, domain.SupplyBinding{
			Metadata: meta("bind-e2e", 1, "system"), ProductID: "prod-e2e", LineIDs: []string{"line-e2e"}, BindingKind: "line", Status: "active",
		})
		m3.TimeBands = append(m3.TimeBands,
			domain.TimeBand{Metadata: meta("tb-peak", 1, "system"), CalendarID: "cal-e2e", Code: "peak", StartHHMM: "0800", EndHHMM: "2200", Factor: "1"},
			domain.TimeBand{Metadata: meta("tb-valley", 1, "system"), CalendarID: "cal-e2e", Code: "valley", StartHHMM: "2200", EndHHMM: "0800", Factor: "0.5"},
		)
		m3.PriceCalendars = append(m3.PriceCalendars, domain.PriceCalendar{
			Metadata: meta("cal-e2e", 1, "system"), Version: "c1", Timezone: "Asia/Shanghai",
			WeeklyTemplate: map[string]string{"0": "valley", "1": "peak", "2": "peak", "3": "peak", "4": "peak", "5": "peak", "6": "peak"},
			EffectiveAt:    "2026-01-01T00:00:00Z", Status: "active",
		})
		m3.Accounts = append(m3.Accounts, domain.Account{
			Metadata: meta("acct-open", 1, "system"), Channel: "open", TenantID: "t-gx",
			Balance: "1000", Available: "1000", Currency: "CNY", Status: "active",
		})
		// Three-channel accounts (T19): open recharge / internal cost-center / enterprise monthly.
		m3.Accounts = append(m3.Accounts,
			domain.Account{Metadata: meta("acct-internal", 1, "system"), Channel: "internal", CostCenterID: "cc-rd", Budget: "2000", Balance: "2000", Available: "2000", Currency: "CNY", Status: "active"},
			domain.Account{Metadata: meta("acct-ent", 1, "system"), Channel: "enterprise", EnterpriseID: "t-gx", Credit: "10000", Currency: "CNY", Status: "active"},
		)
		m3.AccountLedgers = append(m3.AccountLedgers,
			domain.AccountLedgerEntry{Metadata: meta("lgr-1", 1, "system"), BusinessKey: "bk-recharge-1", AccountID: "acct-open", Channel: "open", Kind: "recharge", Amount: "1000", RequestID: "req-recharge", TraceID: "trace-recharge-1", Status: "posted"},
			domain.AccountLedgerEntry{Metadata: meta("lgr-2", 1, "system"), BusinessKey: "bk-debit-1", AccountID: "acct-open", Channel: "open", Kind: "debit", Amount: "-120", RequestID: "req-recharge", TraceID: "trace-debit-1", Status: "posted"},
		)

		// M4 monthly-close fixtures (T14 shape): billing contract + floor group +
		// service items + open bill period + consumption lines + independent fee.
		m2.Contracts = append(m2.Contracts, domain.Contract{
			Metadata: meta("c-bill", 1, "system"), CustomerID: "cust-e2e", TenantID: "t-gx",
			SalesID: "usr-sales", Status: "active",
		})
		m2.FloorGroups = append(m2.FloorGroups, domain.FloorGroup{
			Metadata: meta("fg-bill", 1, "system"), ContractID: "c-bill", Name: "国信保底组",
			Period: "2026-01", FloorAmount: "100000", ServiceItemIDs: []string{"si-bill-1", "si-bill-2"},
		})
		m2.ServiceItems = append(m2.ServiceItems,
			domain.ServiceItem{Metadata: meta("si-bill-1", 1, "system"), ContractID: "c-bill", SKUCode: "tf-general", FloorGroupID: "fg-bill", Guarantee: true, Source: domain.RequirementInput{Kind: "independent", InputTps: 50000, OutputTps: 10000}, Spec: domain.ServiceSpec{InputTps: 50000, OutputTps: 10000, SLA: "99.9%"}, ValidFrom: "2026-01-01T00:00:00Z", ValidTo: "2026-12-31T00:00:00Z", Status: "active"},
			domain.ServiceItem{Metadata: meta("si-bill-2", 1, "system"), ContractID: "c-bill", SKUCode: "tf-general", FloorGroupID: "fg-bill", Guarantee: false, Source: domain.RequirementInput{Kind: "independent", InputTps: 20000, OutputTps: 4000}, Spec: domain.ServiceSpec{InputTps: 20000, OutputTps: 4000, SLA: "99.5%"}, ValidFrom: "2026-01-01T00:00:00Z", ValidTo: "2026-12-31T00:00:00Z", Status: "active"},
		)

		m4 := &s.M4
		m4.BillPeriods = append(m4.BillPeriods, domain.BillPeriod{
			Metadata: meta("bp-2026-01", 1, "system"), Period: "2026-01", Channel: "enterprise",
			ContractID: "c-bill", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "open",
		})
		m4.BillLines = append(m4.BillLines,
			domain.BillLine{Metadata: meta("bl-1", 1, "system"), BillID: "", LineKind: "consumption", ItemKey: "cons:si-bill-1", ContractID: "c-bill", ServiceItemID: "si-bill-1", FloorGroupID: "fg-bill", Amount: "40000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"},
			domain.BillLine{Metadata: meta("bl-2", 1, "system"), BillID: "", LineKind: "consumption", ItemKey: "cons:si-bill-2", ContractID: "c-bill", ServiceItemID: "si-bill-2", FloorGroupID: "fg-bill", Amount: "25000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "posted"},
		)
		m4.GuaranteeFees = append(m4.GuaranteeFees, domain.GuaranteeFee{
			Metadata: meta("gf-bill", 1, "system"), ContractID: "c-bill", ServiceItemID: "si-bill-1",
			Amount: "8000", CountsTowardFloor: false, PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "active",
		})

		// ---- M5 三渠道全链路夹具（open / internal / enterprise）----
		type chSpec struct{ tenant, key, sku, contract, si, priceBase, product, binding, accountID string }
		chSpecs := []chSpec{
			{"t-open", "sk-tf-m5-open-channel-000000000000000000", "sku-open", "c-open", "si-open", "pb-open", "prod-open", "bind-open", "acct-open-ch"},
			{"t-internal", "sk-tf-m5-internal-channel-00000000000000", "sku-internal", "c-internal", "si-internal", "pb-internal", "prod-internal", "bind-internal", "acct-internal-ch"},
			{"t-enterprise", "sk-tf-m5-enterprise-monthly-000000000000", "sku-enterprise", "c-enterprise", "si-enterprise", "pb-enterprise", "prod-enterprise", "bind-enterprise", "acct-ent-ch"},
		}
		for i, c := range chSpecs {
			s.Tenants = append(s.Tenants, domain.Tenant{ID: c.tenant, Name: c.tenant, Status: "active", CashAvailable: 100})
			s.APIKeys = append(s.APIKeys, domain.APIKey{
				ID: "k-" + c.tenant, TenantID: c.tenant, Name: "m5-" + c.tenant, KeyPrefix: "sk-tf",
				MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey(c.key), Project: "proj-" + c.tenant, Status: "on",
			})
			m2.Contracts = append(m2.Contracts, domain.Contract{Metadata: meta(c.contract, 1, "system"), CustomerID: "cust-" + c.tenant, TenantID: c.tenant, Status: "active"})
			m2.ServiceItems = append(m2.ServiceItems, domain.ServiceItem{Metadata: meta(c.si, 1, "system"), ContractID: c.contract, SKUCode: c.sku, Status: "active"})
			m2.PriceBases = append(m2.PriceBases, domain.PriceBase{
				Metadata: meta(c.priceBase, 1, "system"), SKUCode: c.sku, Version: "v1", Status: "active",
				Rules: []domain.PriceRule{{Kind: "standard", InputRate: "1000000", HitRate: "0", OutputRate: "0"}},
			})
			m3.RoutingProducts = append(m3.RoutingProducts, domain.RoutingProduct{
				Metadata: meta(c.product, 1, "system"), SKUCode: c.sku, Name: c.sku, Kind: "smart", Status: "active",
			})
			m3.SupplyBindings = append(m3.SupplyBindings, domain.SupplyBinding{
				Metadata: meta(c.binding, 1, "system"), ProductID: c.product, LineIDs: []string{"line-e2e"}, BindingKind: "line", Status: "active",
			})
			switch i {
			case 0:
				m3.Accounts = append(m3.Accounts, domain.Account{Metadata: meta(c.accountID, 1, "system"), Channel: "open", TenantID: c.tenant, Balance: "1000", Available: "1000", Currency: "CNY", Status: "active"})
			case 1:
				m3.Accounts = append(m3.Accounts, domain.Account{Metadata: meta(c.accountID, 1, "system"), Channel: "internal", TenantID: c.tenant, CostCenterID: "cc-1", Budget: "1000", Available: "1000", Currency: "CNY", Status: "active"})
			case 2:
				m3.Accounts = append(m3.Accounts, domain.Account{Metadata: meta(c.accountID, 1, "system"), Channel: "enterprise", TenantID: c.tenant, EnterpriseID: "ent-1", Credit: "1000000", Available: "1000000", Currency: "CNY", Status: "active"})
			}
		}
		// 企业月结周期覆盖真实时钟 2026-12（/v1 Charge 的 acceptedAt 在当期窗口内）。
		m2.FloorGroups = append(m2.FloorGroups, domain.FloorGroup{
			Metadata: meta("fg-ent", 1, "system"), ContractID: "c-enterprise", Name: "企业保底", Period: "2026-12",
			FloorAmount: "100000", ServiceItemIDs: []string{"si-enterprise"},
		})
		m4.BillPeriods = append(m4.BillPeriods, domain.BillPeriod{
			Metadata: meta("bp-ent", 1, "system"), Period: "2026-12", Channel: "enterprise", ContractID: "c-enterprise",
			StartAt: "2026-12-01", EndAt: "2027-01-01", Status: "open",
		})
		m4.Prepayments = append(m4.Prepayments, domain.Prepayment{
			Metadata: meta("pre-ent", 1, "system"), ContractID: "c-enterprise", EnterpriseID: "t-enterprise",
			Amount: "10000", Consumed: "0", Balance: "10000", Currency: "CNY", Status: "active",
		})
		// 底座对账夹具：交付底座费用 3000 = 导入成本 3000 → balanced。
		m1.TrialRentCosts = append(m1.TrialRentCosts, domain.TrialRentCost{
			Metadata: meta("trc-1", 1, "system"), DeliveryID: "d1", Kind: "rent", Amount: "3000", Currency: "CNY",
			From: "2026-01-01", To: "2026-02-01",
		})
		m4.CostSources = append(m4.CostSources, domain.CostSource{
			Metadata: meta("cs-1", 1, "system"), SourceKind: "lease", SourceID: "doc-1", DeliveryID: "d1",
			Amount: "3000", Currency: "CNY", PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01", Status: "imported",
		})

		// ---- M5 合同终止与并发变更场景：独立 SKU + 路由 + API key ----
		m3.RoutingProducts = append(m3.RoutingProducts, domain.RoutingProduct{
			Metadata: meta("prod-m5term", 1, "system"), SKUCode: "sku-m5term", Name: "联验终止 SKU", Kind: "smart", Status: "active",
		})
		m3.SupplyBindings = append(m3.SupplyBindings, domain.SupplyBinding{
			Metadata: meta("bind-m5term", 1, "system"), ProductID: "prod-m5term", LineIDs: []string{"line-e2e"}, BindingKind: "line", Status: "active",
		})
		m2.PriceBases = append(m2.PriceBases, domain.PriceBase{
			Metadata: meta("pb-m5term", 1, "system"), SKUCode: "sku-m5term", Version: "v1", Status: "active",
			Rules: []domain.PriceRule{{Kind: "standard", InputRate: "2", HitRate: "0.5", OutputRate: "8"}},
		})
		s.Tenants = append(s.Tenants, domain.Tenant{ID: "t-term", Name: "联验终止租户", Status: "active", CashAvailable: 100})
		s.APIKeys = append(s.APIKeys, domain.APIKey{
			ID: "k-term", TenantID: "t-term", Name: "term-browser", KeyPrefix: "sk-tf",
			MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey("sk-tf-m5-term-browser-key-000000000000"), Project: "proj-e2e", Status: "on",
		})
		m3.Accounts = append(m3.Accounts, domain.Account{
			Metadata: meta("acct-term", 1, "system"), Channel: "open", TenantID: "t-term",
			Balance: "1000", Available: "1000", Currency: "CNY", Status: "active",
		})

		// ---- M4 成本分摊/期间夹具（T15/T16）----
		m4.CostPeriods = append(m4.CostPeriods, domain.CostPeriod{
			Metadata: meta("cp1", 1, "system"), Period: "2026-01", StartAt: "2026-01-01", EndAt: "2026-02-01", Status: "estimated",
		})
		m4.AllocationRules = append(m4.AllocationRules, domain.AllocationRuleVersion{
			Metadata: meta("ar1", 1, "system"), Version: "v1", CostBasis: "actual",
			FactorA: "1", FactorB: "1", FactorC: "1", Status: "active",
		})
		m4.CacheDeviations = append(m4.CacheDeviations, domain.CacheDeviation{
			Metadata: meta("cd1", 1, "system"), Period: "2026-01", MachineModel: "A100",
			TrafficVolume: "1000", PlannedCost: "100", ActualCost: "120", Deviation: "0.2", Status: "analysis",
		})

		// ---- QA 扩充：真实产能台账 / 锁定 / 维护夹具（仅隔离临时库；不进入生产种子）----
		lineSpecs := []struct {
			id, name, model, topology string
			certIn, certOut           int64
		}{
			{"line-qa-01", "QA 产线 01", "model-qa-a", "mixed", 120000, 24000},
			{"line-qa-02", "QA 产线 02", "model-qa-a", "split", 96000, 19200},
			{"line-qa-03", "QA 产线 03", "model-qa-b", "mixed", 88000, 17600},
			{"line-qa-04", "QA 产线 04", "model-qa-b", "split", 64000, 12800},
			{"line-qa-05", "QA 产线 05", "model-qa-c", "mixed", 72000, 14400},
			{"line-qa-06", "QA 产线 06", "model-qa-c", "split", 81000, 16200},
			{"line-qa-07", "QA 产线 07", "model-qa-a", "mixed", 53000, 10600},
			{"line-qa-08", "QA 产线 08", "model-qa-b", "split", 47000, 9400},
			{"line-qa-09", "QA 产线 09", "model-qa-c", "mixed", 95000, 19000},
			{"line-qa-10", "QA 产线 10", "model-qa-a", "split", 61000, 12200},
			{"line-qa-11", "QA 产线 11", "model-qa-b", "mixed", 76000, 15200},
			{"line-qa-12", "QA 产线 12", "model-qa-c", "split", 50000, 10000},
		}
		machineByModel := map[string]string{"model-qa-a": "A100", "model-qa-b": "L40S", "model-qa-c": "A800"}
		for i, ls := range lineSpecs {
			ws, we := "2026-01-01T00:00:00Z", "2026-07-01T00:00:00Z"
			if i >= len(lineSpecs)/2 {
				ws, we = "2026-07-01T00:00:00Z", "2027-01-01T00:00:00Z"
			}
			revID := "rev-" + ls.id
			m1.Lines = append(m1.Lines, domain.Line{
				Metadata: meta(ls.id, 1, "system"), Name: ls.name, ModelID: ls.model,
				RecipeVersionID: "rcp-" + ls.id, Topology: ls.topology, Status: "serving",
			})
			m1.LineRevisions = append(m1.LineRevisions, domain.LineRevision{
				Metadata: meta(revID, 1, "system"), LineID: ls.id, Topology: ls.topology,
				RecipeVersionID: "rcp-" + ls.id, Status: "active",
			})
			m1.ResourceGroups = append(m1.ResourceGroups, domain.ResourceGroup{
				Metadata: meta("rg-"+ls.id, 1, "system"), LineID: ls.id, LineRevisionID: revID,
				Role: "full", Machine: machineByModel[ls.model], CardsPerReplica: 8, Replicas: 1,
			})
			m1.CapacitySnapshots = append(m1.CapacitySnapshots, domain.CapacitySnapshot{
				Metadata: meta("cap-"+ls.id, 1, "system"), LineID: ls.id, Scenario: "commission",
				Start: ws, End: we, Topology: ls.topology,
				InputTps: ls.certIn, OutputTps: ls.certOut, Bottleneck: "mixed", JointPoints: []domain.JointPoint{},
				SellableInputTps: ls.certIn, SellableOutputTps: ls.certOut,
			})
			committedIn := ls.certIn * 55 / 100
			reservedIn := ls.certIn * 20 / 100
			surplusIn := ls.certIn - committedIn - reservedIn
			committedOut := ls.certOut * 55 / 100
			reservedOut := ls.certOut * 20 / 100
			surplusOut := ls.certOut - committedOut - reservedOut
			redundantIn := ls.certIn * 15 / 100
			m2.CapacityLedgers = append(m2.CapacityLedgers, domain.CapacityLedger{
				Metadata: meta("ledger-"+ls.id, 1, "system"), LineID: ls.id,
				WindowStart: ws, WindowEnd: we,
				CertifiedInputTps: ls.certIn, RedundantInputTps: redundantIn,
				CommittedInputTps: committedIn, ReservedInputTps: reservedIn,
				CertifiedOutputTps: ls.certOut, CommittedOutputTps: committedOut, ReservedOutputTps: reservedOut,
				SurplusInputTps: surplusIn, SurplusOutputTps: surplusOut, Version: 1,
			})
			sliceID := "slice-" + ls.id
			m2.CapacitySlices = append(m2.CapacitySlices, domain.CapacitySlice{
				Metadata: meta(sliceID, 1, "system"), LedgerID: "ledger-" + ls.id, LineID: ls.id,
				WindowStart: ws, WindowEnd: we,
				InputTps: committedIn, OutputTps: committedOut, State: "locked", Version: 1,
			})
			if i < 2 {
				m2.Reservations = append(m2.Reservations, domain.Reservation{
					Metadata: meta("res-"+ls.id, 1, "system"), ContractID: "c-bill", ServiceItemID: "si-bill-1",
					WindowStart: "2026-01-01T00:00:00Z", WindowEnd: "2027-01-01T00:00:00Z",
					LockedInputTps: committedIn, LockedOutputTps: committedOut, SliceIDs: []string{sliceID}, Version: 1, Status: "active",
				})
			}
		}
		m2.MaintenanceWindows = append(m2.MaintenanceWindows, domain.MaintenanceWindow{
			Metadata: meta("mw-qa-1", 1, "system"), LineID: "line-qa-05",
			WindowStart: "2026-06-01T00:00:00Z", WindowEnd: "2026-06-02T00:00:00Z", Reason: "计划巡检", Status: "planned",
		})
		return nil
	})
}
