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
	{"usr-ops", "ops", []string{"line.deploy", "line.isolate", "line.switch", "alert.manage", "request.read", "line.read", "capacity.read", "stream", "plan.read", "reservation.read", "reservation.write", "contract.activate", "cost.import", "cost.allocate", "cost.read", "profit.read", "analytics.read"}},
	// M2 commerce roles
	{"usr-commerce", "commerce", []string{"product.write", "price.publish", "cost.read", "customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "price.read", "contract.read", "contract.write", "contract.sign", "contract.activate"}},
	{"usr-sales", "sales", []string{"customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "price.read", "contract.read", "reservation.read", "contract.write", "contract.sign", "discount.submit", "cost.read", "request.read", "export", "stream"}},
	// M0 finance / owner / M3 roles. M4 actions per M4-CONTRACTS §4.2.
	{"usr-finance", "finance", []string{"allocation.write", "bill.close", "bill.read", "bill.reverse", "profit.read", "charge.read", "export", "price.read", "contract.read", "account.manage", "account.recharge", "account.write", "account.reverse", "account.read", "usage.read", "billing.read", "package.manage", "bill.adjust", "bill.pay", "bill.invoice", "reconciliation.read", "reconciliation.write", "cost.import", "cost.allocate", "cost.read", "profit.export", "analytics.read", "period.close"}},
	{"usr-tenant-finance", "tenant_finance", []string{"account.manage", "account.read", "usage.read", "billing.read", "bill.read", "invoice.manage", "export", "price.read", "contract.read", "bill.invoice", "reconciliation.read", "reconciliation.write", "profit.read", "profit.export", "analytics.read"}},
	{"usr-owner", "owner", []string{"goal.write", "budget.write", "profit.read", "profit.export", "analytics.read", "export"}},
	{"usr-dispatcher", "dispatcher", []string{"routing.policy", "routing.replay", "routing.trace", "policy.publish", "price.read", "price.publish"}},
	{"usr-developer", "developer", []string{"routing.trace", "batch.write", "batch.read", "invoke", "request.read", "export", "stream", "entitlement.read"}},
	{"usr-tenant-admin", "tenant_admin", []string{"routing.trace", "batch.write", "batch.read", "account.recharge", "project.manage", "key.manage", "entitlement.read"}},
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
				Fields: []string{}, Effect: "allow",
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
		m3.Charges = append(m3.Charges, domain.Charge{
			Metadata: meta("charge-1", 1, "system"), BusinessKey: "bk-charge-1", RequestID: "req-recharge", AttemptNo: 1,
			Amount: "120", Currency: "CNY", Status: "posted",
		})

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
		return nil
	})
}
