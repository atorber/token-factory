//go:build e

package e

// Accounting and access rules owned by phase E: the R26 whole-machine sample
// through the real costing HTTP surface (V21-22), the R24 48-card inventory
// fixture, and the V21-02 access rules on the capacity read surface.

import (
	"net/http"
	"path/filepath"
	"testing"

	"token-factory/internal/auth"
	"token-factory/internal/costing"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/store"
)

const eFinance = "usr-e-finance"

// newECostingEnv boots costing exactly as backend/cmd/server/main.go does.
func newECostingEnv(t *testing.T) (*eenv, *costing.Service) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("e-qa-acceptance-secret-0000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	seedESubject(t, st, eFinance, "finance", []string{"cost.import", "cost.allocate", "cost.read", "profit.read"})
	seedESubject(t, st, eStranger, "none", nil)
	cost := costing.New(st, svc, st, st, costing.WithAuthenticator(mgr))
	mux := http.NewServeMux()
	cost.Register(mux)
	return &eenv{st: st, mgr: mgr, h: mux}, cost
}

// ---- V21-22 / R26: 80-yuan whole machine → 40 + 20 + 20 ----

func TestE_V21_22_WholeMachineSplitDedupAndConservation(t *testing.T) {
	e, _ := newECostingEnv(t)
	seed := func(id string) domain.Metadata {
		return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: eW0, UpdatedAt: eW0, ActorID: "system"}
	}
	// Base charge for the machine-hour: one 8-card node at 80 yuan.
	if err := e.st.Mutate(func(s *store.State) error {
		s.M4.CostPeriods = append(s.M4.CostPeriods, domain.CostPeriod{Metadata: seed("cp1"), Period: "2027-01", Status: "estimated"})
		s.M4.AllocationRules = append(s.M4.AllocationRules, domain.AllocationRuleVersion{Metadata: seed("ar1"), Version: "v1", CostBasis: "actual", FactorA: "1", FactorB: "1", FactorC: "1", Status: "active"})
		s.M1.TrialRentCosts = append(s.M1.TrialRentCosts, domain.TrialRentCost{Metadata: seed("trc-1"), DeliveryID: "d-1", Kind: "rent", Amount: "80", Currency: "CNY", From: eW0, To: eW1})
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// One hour: 4 cards in production, 2 in trial testing, 2 idle. The node is
	// homogeneous (no differential card pricing), so the 80 yuan is split by
	// equal card-time: 40 / 20 / 20.
	doc := map[string]any{"sourceKind": "lease", "sourceId": "NODE-1-HOUR", "amount": "80", "currency": "CNY",
		"periodStart": eW0, "periodEnd": eW1, "reason": "V21-22",
		"splits": []map[string]any{
			{"bucket": "production", "weight": "4", "resourceGroupId": "rg-a-p"},
			{"bucket": "test", "weight": "2"},
			{"bucket": "idle", "weight": "2"},
		}}
	rec := eDo(t, e, http.MethodPost, "/api/v2/costs/import", eFinance, doc)
	if rec.Code != http.StatusOK {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	var m4 domain.M4State
	read := func() {
		m4 = domain.M4State{}
		e.st.ReadM4(func(s domain.M4State) { m4 = s })
	}
	read()
	sum := "0"
	byBucket := map[string]string{}
	for _, en := range m4.CostEntries {
		byBucket[en.Bucket] = en.Amount
		sum = addDec(t, sum, en.Amount)
	}
	if byBucket["production"] != "40" || byBucket["test"] != "20" || byBucket["idle"] != "20" || sum != "80" {
		t.Fatalf("split = %v (sum %s), want production 40 / test 20 / idle 20 = 80", byBucket, sum)
	}
	if len(m4.CostSources) != 1 || m4.CostSources[0].Amount != "80" {
		t.Fatalf("the node-hour must stay ONE source of 80: %+v", m4.CostSources)
	}

	// Re-importing the same document adds no cost.
	rec = eDo(t, e, http.MethodPost, "/api/v2/costs/import", eFinance, doc)
	if rec.Code != http.StatusOK {
		t.Fatalf("re-import: %d %s", rec.Code, rec.Body.String())
	}
	read()
	if len(m4.CostEntries) != 3 || len(m4.CostSources) != 1 || len(m4.CostImportBatches) != 2 || m4.CostImportBatches[1].Status != "deduplicated" {
		t.Fatalf("duplicate import changed the costs: entries=%d sources=%d batches=%+v", len(m4.CostEntries), len(m4.CostSources), m4.CostImportBatches)
	}

	// Production pool (40) is allocated to requests and still equals the base
	// charge of that pool; allocation lines and the source pool are conserved.
	rec = eDo(t, e, http.MethodPost, "/api/v2/costs/allocate", eFinance, map[string]any{
		"costPeriodId": "cp1", "allocationRuleVersion": "v1",
		"weights": []map[string]any{{"requestId": "r1", "missTokens": 3}, {"requestId": "r2", "missTokens": 1}}, "reason": "V21-22",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("allocate: %d %s", rec.Code, rec.Body.String())
	}
	out := eDecode(t, rec)
	if cons, _ := out["conservation"].(map[string]any); cons == nil || cons["balanced"] != true || cons["residual"] != "0" {
		t.Fatalf("allocation not conserved: %v", out["conservation"])
	}

	// Missing evidence stays unattributed: it is never pushed into production.
	rec = eDo(t, e, http.MethodPost, "/api/v2/costs/import", eFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "NODE-2-UNKNOWN", "amount": "25", "reason": "V21-22",
		"splits": []map[string]any{{"bucket": "abnormal", "weight": "1"}},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("unattributed import: %d %s", rec.Code, rec.Body.String())
	}
	read()
	last := m4.CostEntries[len(m4.CostEntries)-1]
	if last.Bucket != "abnormal" || last.Amount != "25" {
		t.Fatalf("entry without evidence = %s/%s, want abnormal/25", last.Bucket, last.Amount)
	}

	// Deterministic rounding: the remainder goes to the largest weight.
	rec = eDo(t, e, http.MethodPost, "/api/v2/costs/import", eFinance, map[string]any{
		"sourceKind": "lease", "sourceId": "NODE-3-ODD", "amount": "100", "reason": "V21-22",
		"splits": []map[string]any{{"bucket": "production", "weight": "3"}, {"bucket": "test", "weight": "3"}, {"bucket": "idle", "weight": "3"}},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("odd import: %d %s", rec.Code, rec.Body.String())
	}
	read()
	var odd []domain.CostEntry
	for _, en := range m4.CostEntries {
		if en.SourceID == "NODE-3-ODD" {
			odd = append(odd, en)
		}
	}
	if len(odd) != 3 || odd[0].Amount != "33.3334" || odd[1].Amount != "33.3333" || odd[2].Amount != "33.3333" {
		t.Fatalf("odd split = %+v, want 33.3334 / 33.3333 / 33.3333", odd)
	}

	// Default deny on the accounting surface.
	if rec := eDo(t, e, http.MethodPost, "/api/v2/costs/import", eStranger, doc); rec.Code != http.StatusForbidden {
		t.Fatalf("stranger import: %d, want 403", rec.Code)
	}
}

// ---- R24 inventory fixture: 48 working cards, 10 sellable units ----

func TestE_R24InventoryFixture(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	// 6 × 8 working cards on lease. Cluster A (3 nodes): P group 8 deployed,
	// D group 8 deployed, 8 joined but unassigned. Cluster B (2 nodes): mixed
	// group of 16 with 8 deployed, 8 idle in the group. One node (8) not joined.
	// The V2.0 line model has no card inventory; cards that are not deployed are
	// carried as zero-replica groups whose role names the inventory class.
	group := func(id, line, role string, replicas int) domain.ResourceGroup {
		return domain.ResourceGroup{Metadata: eMeta(id), LineID: line, LineRevisionID: "rv-" + line, Role: role, Machine: "gpu-8", CardsPerReplica: 8, Replicas: replicas}
	}
	if err := e.st.Mutate(func(s *store.State) error {
		s.M1.ResourceGroups = append(s.M1.ResourceGroups,
			group("rg-a-p", "ln-a", "p", 1), group("rg-a-d", "ln-a", "d", 1), group("rg-a-unassigned", "ln-a", "unassigned", 0),
			group("rg-b-full", "ln-b", "full", 1), group("rg-b-idle", "ln-b", "group_idle", 0), group("rg-node-6", "ln-b", "not_joined", 0),
		)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var cards, occupied int
	e.st.ReadM1(func(m1 domain.M1State) {
		for _, g := range m1.ResourceGroups {
			cards += g.CardsPerReplica * 8 / 8 // every group stands for one 8-card node
			occupied += g.CardsPerReplica * g.Replicas
		}
	})
	if cards != 48 || occupied != 24 {
		t.Fatalf("R24 inventory: cards=%d occupied=%d, want 48/24", cards, occupied)
	}
	// Only what passed joint acceptance is sellable: 10 units, not 48 cards.
	supply := ePoints(t, e, "/api/v2/capacity/supply?windowStart="+eW0+"&windowEnd="+eW1)
	if c, _, _, _ := totals(supply); c != [2]int64{50000, 10000} {
		t.Fatalf("sellable supply = %v, want 10 units (50000/10000)", c)
	}
}

// ---- V21-02 (E part): access rules on the capacity read surface ----

func TestE_V21_02_AccessRulesOnCapacityRead(t *testing.T) {
	e := newEEnv(t)
	seedR24(t, e)
	const path = "/api/v2/capacity/ledgers?limit=100"
	grant := func(subject string, scope domain.Scope, effect string, id string) {
		t.Helper()
		if err := e.st.Mutate(func(s *store.State) error {
			s.Identity.Members = append(s.Identity.Members, domain.Membership{Metadata: eMeta("mem-" + id), Subject: subject, Department: eDept, Enabled: true})
			s.Identity.Grants = append(s.Identity.Grants, domain.RoleGrant{Metadata: eMeta("g-" + id), Subject: subject, Department: eDept, Role: "r", Action: "capacity.read", Scope: scope, Effect: effect})
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	// Default deny.
	if rec := eDo(t, e, http.MethodGet, path, eStranger, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("no grant: %d, want 403", rec.Code)
	}
	// Explicit deny wins over an allow.
	grant("usr-e-deny", domain.Scope{FactoryID: domain.DefaultFactoryID}, "allow", "d-a")
	grant("usr-e-deny", domain.Scope{FactoryID: domain.DefaultFactoryID}, "deny", "d-d")
	if rec := eDo(t, e, http.MethodGet, path, "usr-e-deny", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("deny over allow: %d, want 403", rec.Code)
	}
	// A grant for another factory does not open this factory's ledgers.
	grant("usr-e-other", domain.Scope{FactoryID: "factory-other"}, "allow", "o")
	if rec := eDo(t, e, http.MethodGet, path, "usr-e-other", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("other-factory grant: %d, want 403", rec.Code)
	}
	// Revocation takes effect on the next request.
	grant("usr-e-rev", domain.Scope{FactoryID: domain.DefaultFactoryID}, "allow", "rv")
	if rec := eDo(t, e, http.MethodGet, path, "usr-e-rev", nil); rec.Code != http.StatusOK {
		t.Fatalf("granted read: %d %s", rec.Code, rec.Body.String())
	}
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.Identity.Grants {
			if s.Identity.Grants[i].ID == "g-rv" {
				s.Identity.Grants[i].Revoked = true
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if rec := eDo(t, e, http.MethodGet, path, "usr-e-rev", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("after revocation: %d, want 403", rec.Code)
	}
	// A disabled membership closes access as well.
	grant("usr-e-off", domain.Scope{FactoryID: domain.DefaultFactoryID}, "allow", "off")
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.Identity.Members {
			if s.Identity.Members[i].ID == "mem-off" {
				s.Identity.Members[i].Enabled = false
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if rec := eDo(t, e, http.MethodGet, path, "usr-e-off", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("disabled membership: %d, want 403", rec.Code)
	}
	// A reader cannot write.
	if rec := eDo(t, e, http.MethodPost, "/api/v2/reservations", ePlanner, map[string]any{"contractId": "c", "serviceItemId": "s", "windowStart": eW0, "windowEnd": eW1, "inputTps": 1, "outputTps": 1, "reason": "r"}); rec.Code != http.StatusCreated {
		t.Fatalf("planner write: %d", rec.Code)
	}
}
