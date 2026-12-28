// Command browserseed presets an isolated demo store for V2.1 D4 browser
// acceptance (V21-25/V21-26). QA fixture only — NOT wired into production.
//
// It writes a brand-new temporary directory (never the repo data/ dir) with the
// standard demo seed (admin/guosen/cmb users for real UI login) plus:
//   - QA role subjects matching web/tests/navigation/roles.mjs, extended with
//     the V2.1 phase-B/D actions so the eight-item navigation and the new
//     pages can be walked under a single role;
//   - an R24 6/4 line+capacity fixture (A split 6 units / B mixed 4 units);
//   - a historical ledger row without a covering snapshot (ln-ghost) so the
//     capacity ledger page's non-authoritative display fallback ("展示值·不可售")
//     can be asserted in a real browser.
//
// Usage:
//
//	go run ./acceptance/qa/browserseed -data /tmp/<fresh>/data/state.json
//
// The parent directory of -data must be empty; store.Open seeds it.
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

type subj struct {
	subject string
	role    string
	actions []string
}

var subjects = []subj{
	// M1 producer roles + V2.1 phase-B/D actions from internal/identity/roles.go.
	{"usr-planner", "planner", []string{
		"demand.submit", "offer.read", "demand.read", "charge.read", "capacity.read", "requirement.read", "plan.read", "plan.write", "reservation.read", "reservation.write",
		"demand.write", "inventory.read", "placement.read", "eligibility.read",
	}},
	{"usr-engineer", "engineer", []string{"recipe.write", "recipe.read", "baseline.read"}},
	{"usr-qa", "qa", []string{"baseline.publish", "recipe.read", "baseline.read", "eligibility.manage", "eligibility.read"}},
	{"usr-ops", "ops", []string{
		"line.deploy", "line.isolate", "line.switch", "alert.manage", "request.read", "line.read", "capacity.read", "stream", "plan.read", "reservation.read", "reservation.write", "contract.activate", "routing.policy", "routing.replay", "routing.trace", "batch.write", "batch.read", "usage.read", "cost.import", "cost.allocate", "cost.read", "profit.read", "profit.export", "analytics.read",
		"node.accept", "node.release", "binding.manage", "binding.read", "placement.manage", "placement.read", "eligibility.manage", "eligibility.read",
	}},
	{"usr-commerce", "commerce", []string{"product.write", "price.publish", "cost.read", "customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "price.read", "contract.read", "contract.write", "contract.sign", "contract.activate", "package.manage", "project.manage", "entitlement.read"}},
	{"usr-sales", "sales", []string{"customer.write", "customer.read", "opportunity.write", "opportunity.read", "requirement.write", "requirement.read", "quote.write", "quote.read", "price.read", "contract.read", "reservation.read", "contract.write", "contract.sign", "discount.submit", "cost.read", "request.read", "export", "stream"}},
	{"usr-finance", "finance", []string{"allocation.write", "bill.close", "bill.read", "bill.reverse", "profit.read", "charge.read", "export", "price.read", "contract.read", "account.manage", "account.recharge", "account.write", "account.reverse", "account.read", "usage.read", "billing.read", "package.manage", "bill.adjust", "bill.pay", "bill.invoice", "reconciliation.read", "reconciliation.write", "cost.import", "cost.allocate", "cost.read", "profit.export", "analytics.read", "period.close"}},
	{"usr-tenant-finance", "tenant_finance", []string{"account.manage", "account.read", "usage.read", "billing.read", "bill.read", "invoice.manage", "export", "price.read", "contract.read", "bill.invoice", "reconciliation.read", "reconciliation.write", "profit.read", "profit.export", "analytics.read"}},
	{"usr-owner", "owner", []string{"goal.write", "budget.write", "profit.read", "profit.export", "analytics.read", "export"}},
	{"usr-dispatcher", "dispatcher", []string{"routing.policy", "routing.replay", "routing.trace", "policy.publish", "price.read", "price.publish", "binding.read"}},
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
			id.Members = append(id.Members, domain.Membership{Metadata: meta("mem-v21-"+subject, 1, "system"), Subject: subject, Department: "dept-default", Enabled: true})
		}
		for _, a := range actions {
			id.Grants = append(id.Grants, domain.RoleGrant{
				Metadata: meta("g-v21-"+subject+"-"+a, 1, "system"), Subject: subject, Department: "dept-default",
				Role: role, Action: a, Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
				Effect: "allow",
			})
		}
		return nil
	}); err != nil {
		log.Fatalf("seed subject %s: %v", subject, err)
	}
}

func seedV21Fixtures(st *store.Store) {
	if err := st.Mutate(func(s *store.State) error {
		m1 := &s.M1
		// R24 6/4: A split = 6 units (30,000/6,000), B mixed = 4 units (20,000/4,000).
		m1.Lines = append(m1.Lines,
			domain.Line{
				Metadata: meta("ln-a", 1, "system"), Name: "R24 分离线 A", ModelID: "tf-general",
				RecipeVersionID: "rv-a", Topology: "split", Status: "serving",
			},
			domain.Line{
				Metadata: meta("ln-b", 1, "system"), Name: "R24 混合线 B", ModelID: "tf-general",
				RecipeVersionID: "rv-b", Topology: "mixed", Status: "serving",
			},
		)
		m1.CapacitySnapshots = append(m1.CapacitySnapshots,
			domain.CapacitySnapshot{
				Metadata: meta("cs-a", 1, "system"), LineID: "ln-a", Scenario: "default",
				Start: "2027-01-01T00:00:00Z", End: "2027-02-01T00:00:00Z", Topology: "split",
				InputTps: 6 * 5000, OutputTps: 6 * 1000, Bottleneck: "kv",
				JointPoints:        []domain.JointPoint{{InputTps: 6 * 5000, OutputTps: 6 * 1000}},
				SellableInputTps:   6 * 5000,
				SellableOutputTps:  6 * 1000,
			},
			domain.CapacitySnapshot{
				Metadata: meta("cs-b", 1, "system"), LineID: "ln-b", Scenario: "default",
				Start: "2027-01-01T00:00:00Z", End: "2027-02-01T00:00:00Z", Topology: "mixed",
				InputTps: 4 * 5000, OutputTps: 4 * 1000, Bottleneck: "mixed",
				JointPoints:        []domain.JointPoint{{InputTps: 4 * 5000, OutputTps: 4 * 1000}},
				SellableInputTps:   4 * 5000,
				SellableOutputTps:  4 * 1000,
			},
		)
		// Historical ledger with no covering certified snapshot: the read surface
		// must present it as non-authoritative ("展示值·不可售"), never sellable.
		m2 := &s.M2
		m2.CapacityLedgers = append(m2.CapacityLedgers, domain.CapacityLedger{
			Metadata: meta("led-ghost", 1, "system"), LineID: "line-ghost",
			WindowStart: "2027-01-01T00:00:00Z", WindowEnd: "2027-02-01T00:00:00Z",
			CommittedInputTps: 7000, CommittedOutputTps: 3000,
			ReservedInputTps: 2000, ReservedOutputTps: 1000,
		})
		return nil
	}); err != nil {
		log.Fatalf("seed V2.1 fixtures: %v", err)
	}
}

func main() {
	path := flag.String("data", "", "state.json path (must be in an empty dir)")
	flag.Parse()
	if *path == "" {
		log.Fatal("usage: browserseed -data /tmp/.../data/state.json")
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

	// Demo dev secret matches web/tests/navigation/roles.mjs mintJwt.
	mgr := auth.NewManager("token-factory-local-dev-secret-2026")
	svc := identity.New(st, mgr, true,
		identity.WithBootstrapAdmin("usr-ops-1", "管理员"),
		identity.WithDemoKeys(store.DemoGuosenAPIKey, store.DemoCMBAPIKey, store.DemoEmbedAPIKey))
	if err := svc.Bootstrap(context.Background()); err != nil {
		log.Fatalf("bootstrap: %v", err)
	}
	if err := svc.SeedDemoIdentities(context.Background()); err != nil {
		log.Fatalf("seed demo identities: %v", err)
	}
	for _, s := range subjects {
		seedSubject(st, s.subject, s.role, s.actions)
	}
	seedV21Fixtures(st)
	log.Printf("seeded V2.1 browser state at %s", *path)
}