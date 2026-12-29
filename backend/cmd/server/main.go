package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"token-factory/internal/analytics"
	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/billing"
	"token-factory/internal/capacity"
	"token-factory/internal/clusters"
	"token-factory/internal/commerce"
	"token-factory/internal/compute"
	"token-factory/internal/costing"
	"token-factory/internal/domain"
	"token-factory/internal/fleet"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/inventory"
	"token-factory/internal/m3integ"
	"token-factory/internal/metering"
	"token-factory/internal/migration"
	"token-factory/internal/planning"
	"token-factory/internal/production"
	"token-factory/internal/quality"
	"token-factory/internal/routing"
	"token-factory/internal/routing/dstore"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/supply"
	"token-factory/internal/v21"
	"token-factory/internal/v21wizard"
	"token-factory/internal/worker"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

const devSecret = "token-factory-local-dev-secret-2026"

func run() (result error) {
	port := envOr("PORT", "8080")
	dataFile := envOr("DATA_FILE", filepath.Join("..", "data", "state.json"))
	objectDir := envOr("OBJECT_DIR", filepath.Join(filepath.Dir(dataFile), "objects"))
	webDistDir := envOr("WEB_DIST_DIR", filepath.Join("..", "web", "dist"))
	demo := os.Getenv("APP_ENV") == "development" && os.Getenv("ENABLE_DEMO") == "true"
	secret := strings.TrimSpace(os.Getenv("JWT_SECRET"))
	password := os.Getenv("BOOTSTRAP_ADMIN_PASSWORD")
	subject := "usr-admin"
	if demo {
		subject = "usr-ops-1"
		if secret == "" {
			secret = devSecret
		}
	} else if os.Getenv("ENABLE_DEMO") == "true" || len(secret) < 32 || secret == devSecret || len(strings.TrimSpace(password)) < 12 {
		// Still diagnose a legacy directory without opening or modifying it.
		if _, err := os.Lstat(dataFile); err == nil {
			return legacyError(dataFile)
		}
		return errors.New("require JWT_SECRET (32+ bytes), BOOTSTRAP_ADMIN_PASSWORD (12+ bytes) and demo disabled")
	}
	var st *store.Store
	var err error
	if demo {
		st, err = store.Open(dataFile, nil)
	} else {
		st, err = store.OpenWithSeed(dataFile, nil, func() *store.State {
			return &store.State{Users: []domain.User{{ID: subject, Username: "admin", DisplayName: "管理员", PasswordHash: auth.HashPassword(password), Role: domain.RolePlatformAdmin, Status: "active"}}}
		})
	}
	if errors.Is(err, store.ErrLegacy) {
		return legacyError(dataFile)
	}
	if err != nil {
		return err
	}
	defer func() { result = errors.Join(result, st.Close()) }()
	mgr := auth.NewManager(secret)
	svc := identity.New(st, mgr, !demo, identity.WithBootstrapAdmin(subject, "管理员"), identity.WithDemoKeys(store.DemoGuosenAPIKey, store.DemoCMBAPIKey, store.DemoEmbedAPIKey))
	if st.Fresh() {
		if err = svc.Bootstrap(context.Background()); err != nil {
			return err
		}
		if demo {
			if err = svc.SeedDemoIdentities(context.Background()); err != nil {
				return err
			}
		}
	}
	valid := false
	st.Read(func(state *store.State) {
		valid = state.Identity.Factory.ID == domain.DefaultFactoryID && len(state.Users) > 0 && state.Users[0].ID == subject
	})
	if !valid {
		return errors.New("database initialization incomplete or deployment mode mismatch")
	}
	if err = os.MkdirAll(objectDir, 0700); err != nil {
		return err
	}
	broker := sse.NewBroker()
	compProvider := compute.NewMockProvider(st)
	meterEngine := metering.NewEngine(st)
	gw := gateway.New(st, meterEngine, broker)
	wk := worker.New(st, compProvider, broker, objectDir)

	// M1 (生产批次) module assembly — mock adapters only, no external services.
	// The default marketplace carries no seeded offers (empty catalog); QA and
	// demo fixtures configure their own catalog/batch/behavior via the mock knobs.
	mkt := compute.NewMarketplace(compute.Config{
		Now: func() string { return time.Now().UTC().Format(time.RFC3339) },
	})
	prodRuntime := production.NewMockRuntime(func() time.Time { return time.Now().UTC() })
	supplySvc := supply.New(st, svc, mkt, supply.WithAuthenticator(mgr))
	// V21-25 empty-center wizard: a deterministic QA scenario lets the real
	// baseline-run API produce measured feasible points for commissioning without
	// a GPU test bed (other scenarios stay fail-closed as before).
	qRunner := quality.NewMockRunner()
	qRunner.Set("wizard-baseline", quality.ScenarioSpec{
		Points: []domain.FeasiblePoint{{
			InputTps: 100000, HitTps: 70000, OutputTps: 20000,
			WindowStart: "2027-01-01T00:00:00Z", WindowEnd: "2027-02-01T00:00:00Z",
		}},
		Passed: true,
	})
	qualitySvc := quality.New(st, svc, quality.WithAuthManager(mgr), quality.WithRunner(qRunner), quality.WithEligibilityStore(dstore.NewStoreCollection[quality.SupplyEligibility](st, dstore.SupplyEligibilitiesSlot)))
	placementsColl := dstore.NewStoreCollection[production.StoredLinePlacement](st, dstore.LinePlacementsSlot)
	prodSvc := production.New(st, svc, prodRuntime, production.WithSubjectResolver(svc.SubjectFromRequest), production.WithPlacementsStore(placementsColl))
	capSvc := capacity.New(st, svc, capacity.WithSubjectResolver(svc.SubjectFromRequest))

	// M2 (经营批次) module assembly — mock adapters only, no external services.
	// planning is the sole capacity write entrypoint (CapacityLocker); commerce
	// consumes it for contract activation. Both read M1 baselines/offers through
	// the shared *store.Store and resolve the caller via the shared JWT manager
	// (commerce) / identity SubjectFromRequest (planning), mirroring M1 wiring.
	//
	// V2.1 phase-E shared bottleneck budgets (A-CONTRACTS §3.3 C3): the planning
	// option WithBottleneckGroups declares ceilings shared across several stable
	// supplyIds and is enforced on the write path (joint accounting / unified
	// deduction). The budget CEILINGS come from the explicit, auditable
	// BOTTLENECK_BUDGETS runtime declaration (no auto-seed: an absent declaration
	// means no shared bottleneck is jointly accounted and the lock path keeps its
	// per-supply independent accounting). The MEMBERSHIP (which line supplyIds
	// share which bottleneck) is derived from the persisted M1 capacity snapshots'
	// Bottleneck attribution, gated to the declared ceilings.
	bottleneckBudgets := bottleneckBudgetsFromEnv()
	var bottleneckGroups []planning.BottleneckGroup
	st.ReadM1(func(m1 domain.M1State) { bottleneckGroups = sharedBottleneckGroups(m1, bottleneckBudgets) })
	planningSvc := planning.New(st, svc,
		planning.WithM1Store(st),
		planning.WithSubjectResolver(svc.SubjectFromRequest),
		// D/E integration (A-CONTRACTS §3.3 C2 / DIFF-3): the D-track supply
		// eligibility snapshot is authoritative for the E write/read path — a
		// disabled supply fails NOT_ELIGIBLE and a bumped supply version makes a
		// prior preview SUPPLY_VERSION_STALE. Absent a D record the planning path
		// falls back to its line-status/SHA derivation unchanged.
		planning.WithSupplyQualifier(func(supplyID string) (string, bool, bool) {
			e, ok := qualitySvc.CurrentEligibility(supplyID)
			if !ok {
				return "", false, false
			}
			return e.SupplyVersion, e.Eligible, true
		}),
		// Shared bottleneck joint accounting (C3): a nil/empty declaration is safe.
		planning.WithBottleneckGroups(bottleneckBudgets, bottleneckGroups),
	)
	commerceSvc := commerce.New(st, svc, commerce.WithCapacityLocker(planningSvc), commerce.WithM1Store(st), commerce.WithAuthenticator(mgr))

	// M3 (交付批次) module assembly — routing/batch (M3-R) and pricing/accounts/
	// metering (M3-F), assembled through the integration-owned m3integ wiring so
	// every M3 write funnels through the platform.M3Commiter adapter (including
	// accounts/pricing/metering which call db.CommitM3 directly). The mock
	// upstream is injectable (stream abort / delay / failure / omit-usage) and
	// the /v1 gateway is wired to the same M3 chain (Router → Pricer → Accountant
	// → Metering); models without an active M3 RoutingProduct keep legacy M0–M2
	// behaviour. The data-plane batch RowRunner executes rows through the real
	// router/pricing/accounts/metering chain.
	m3w := m3integ.New(m3integ.Deps{
		Store:    st,
		Authz:    svc,
		Subject:  svc.SubjectFromRequest,
		Upstream: routing.NewMockUpstream(nil),
		RoutingOptions: []routing.Option{
			routing.WithBindingsStore(dstore.NewStoreCollection[v21.ServiceBinding](st, dstore.ServiceBindingsSlot)),
			// V21-21 attempt provenance: durable append-only physical-attribution
			// rows (store.DState.AttemptAttributions via dstore.AttemptsSlot).
			routing.WithAttemptStore(dstore.NewStoreCollection[routing.AttemptAttribution](st, dstore.AttemptsSlot)),
			// D-track binding → endpoint → lineRevision → placement closure (C3/DIFF-4):
			// resolves the stable physical-allocation SupplyID (cluster:lineRevision)
			// from the persisted line placement and the shared-bottleneck attribution
			// from the M1 capacity snapshot. A binding with no placement keeps an empty
			// SupplyID (identity not established → never counted sellable).
			buildSupplyResolver(st, placementsColl),
		},
	})
	gw.SetM3Chain(&gateway.M3Chain{
		Router:     m3w.Routing,
		Pricer:     m3w.Pricing,
		Accountant: m3w.Accounts,
		Meter:      m3w.Metering,
		Upstream:   m3w.Upstream,
	})

	// M4 (核算批次) module assembly — billing / costing / analytics read M1/M2/M3
	// state as inputs and own the M4 write path exclusively (platform.M4Store
	// CommitM4, which rides the M3-W delta/group-commit baseline). *store.Store
	// satisfies M4Store/M1Store/M2Store/M3Store; identity.Service satisfies
	// platform.Authorizer; bearer-token subject resolution reuses the shared JWT
	// manager (M4-CONTRACTS.md §7).
	billingSvc := billing.New(st, svc, st, st, st, billing.WithAuthenticator(mgr))
	costingSvc := costing.New(st, svc, st, st, costing.WithAuthenticator(mgr))
	analyticsSvc := analytics.New(st, svc, analytics.WithAuthenticator(mgr))

	// V2.1 phase-B (中心与节点) module assembly — the physical-supply vertical
	// slice. Its aggregate image persists through the shared single-writer store
	// (opaque `inventory` blob: same WAL/journal/recovery as M0–M4, additive and
	// read-compatible with legacy V2.0 state.json; no auto-seed, old data is
	// never upgraded or rewritten on open). Authorization reuses the identity
	// policy engine (default-deny), subject resolution reuses the shared JWT
	// manager, and routes mount via Server.RoutesWith per A-CONTRACTS §4.
	invStore, err := inventory.NewPersistentStore(inventory.NewPlatformPersister(st))
	if err != nil {
		return err
	}
	invSvc := inventory.New(invStore,
		inventory.IdentityAuthorizer{Authz: svc},
		inventory.WithSubjectResolver(svc.SubjectFromRequest),
		// V21-04 B substitute-machine evidence: resolve the authoritative offer +
		// certified QA baseline from the M1 catalog (fail-closed when absent).
		inventory.WithSubstituteEvidence(buildSubstituteEvidenceResolver(st)))

	// Wire the inventory factory registry into the identity grant API so role
	// grants can target a real (non-default) factory scope (D-B-01b). factory-default
	// is always resolvable; unknown factories are rejected (fail-closed).
	svc.SetFactoryResolver(func(factoryID string) (string, bool) {
		f, ok := invSvc.FindFactory(factoryID)
		if !ok {
			return "", false
		}
		return f.CenterID, true
	})

	// V2.1 phase-C (接管与集群) module assembly — the fleet/clusters vertical
	// slice. Its aggregate image persists through the shared single-writer store
	// (opaque `fleet` / `clusterState` blobs: same WAL/journal/recovery as
	// M0–M4, additive and read-compatible with legacy V2.0 state.json; no
	// auto-seed, old data is never upgraded or rewritten on open; no data/
	// touch). Authorization reuses the identity policy engine (default-deny),
	// subject resolution reuses the shared JWT manager, the fleet takeover/agent
	// state feeds the clusters join gate via ManagedProbe, and routes mount via
	// Server.RoutesWith per A-CONTRACTS §4.
	fleetStore, err := fleet.NewPersistentStore(fleet.NewPlatformPersister(st))
	if err != nil {
		return err
	}
	clusterStore, err := clusters.NewPersistentStore(clusters.NewPlatformPersister(st))
	if err != nil {
		return err
	}
	fleetSvc := fleet.New(fleetStore, fleet.NewMockBootstrap(), fleet.NewMockOperations(),
		fleet.WithAuthorizer(svc),
		fleet.WithSubjectResolver(svc.SubjectFromRequest))
	clusterSvc := clusters.New(clusterStore, clusters.NewMockCluster(),
		clusters.WithAuthorizer(svc),
		clusters.WithSubjectResolver(svc.SubjectFromRequest),
		clusters.WithManagedProbe(fleetSvc),
		// V21-19/20 cross-module seams (WIRING.md §7.1): real adapters where the
		// owning module exposes a Go-level seam (fleet operations/revoker, B
		// inventory leases); clearly-marked stubs where it does not (D routing
		// endpoints, E planning locks, B/E billing hook).
		clusters.WithOperationProbe(fleetOperationProbe{svc: fleetSvc}),
		clusters.WithAgentRevoker(fleetSvc),
		clusters.WithLeaseProbe(inventoryLeaseProbe{svc: invSvc}),
		clusters.WithLeaseFeeder(inventoryLeaseFeeder{svc: invSvc}),
		clusters.WithHandoverAdapter(clusters.NewMockHandover()),
		clusters.WithEndpointProbe(endpointProbeStub{}),
		clusters.WithLockProbe(lockProbeStub{}),
		clusters.WithBillingHook(billingHookStub{}))

	// V21-25 build-wizard integration bridge: additive /api/v2/build-wizard/*
	// routes closing the empty-store seams between B inventory, C fleet/clusters,
	// M1 line commissioning and M3 routing (no secret material accepted/stored).
	wizardSvc := v21wizard.New(st, invSvc, fleetSvc, clusterSvc, svc, svc.SubjectFromRequest)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := wk.Start(ctx)

	srv := api.NewServer(st, mgr, compProvider, meterEngine, gw, wk, broker, webDistDir)
	srv.AttachIdentity(svc)
	if demo {
		srv.EnableDemo()
	}
	httpServer := &http.Server{
		Addr:              ":" + port,
		Handler:           svc.Wrap(srv.RoutesWith(svc.Register, supplySvc.Register, qualitySvc.Register, prodSvc.Register, capSvc.Register, commerceSvc.Register, planningSvc.Register, m3w.Register, billingSvc.Register, costingSvc.Register, analyticsSvc.Register, invSvc.Register, prodSvc.RegisterPlacements, qualitySvc.RegisterEligibility, m3w.Routing.RegisterServiceBindings, m3w.Routing.RegisterDispatch, fleetSvc.Register, clusterSvc.Register, wizardSvc.Register, srv.RegisterDiscountSubmit(svc))),
		BaseContext:       func(net.Listener) context.Context { return ctx },
		ReadHeaderTimeout: 15 * time.Second,
	}

	sigCtx, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	serveErr := make(chan error, 1)
	go func() { log.Printf("listening on :%s", port); serveErr <- httpServer.ListenAndServe() }()
	select {
	case <-sigCtx.Done():
	case result = <-serveErr:
	}
	cancel()
	shutdown, finish := context.WithTimeout(context.Background(), 5*time.Second)
	defer finish()
	if err = httpServer.Shutdown(shutdown); err != nil {
		result = errors.Join(result, err, httpServer.Close())
	}
	<-done
	return errors.Join(result, st.Flush())
}

func legacyError(path string) error {
	// ModeCheck only reads the source and computes a report in memory.
	dir := filepath.Dir(path)
	report, err := migration.New().Run(context.Background(), migration.ModeCheck, dir, dir+".check")
	if err != nil || !report.Ready {
		return errors.Join(store.ErrLegacy, errors.New("legacy read-only preflight failed"))
	}
	return store.ErrLegacy
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// bottleneckBudgetsFromEnv reads the optional BOTTLENECK_BUDGETS declaration:
// a JSON object { "<bottleneckId>": { "inputTps": N, "outputTps": N,
// "feasible": [ { "inputTps": N, "outputTps": N } ] } }. This is the explicit,
// auditable ceiling source for the C3 shared-bottleneck joint accounting
// (A-CONTRACTS §3.3). An absent/empty declaration is safe: no budget is declared,
// no shared bottleneck is jointly accounted, and the lock path keeps per-supply
// independent accounting. A malformed declaration is logged and ignored (fail
// open to per-supply accounting, never a fabricated budget).
func bottleneckBudgetsFromEnv() map[string]planning.BottleneckBudget {
	raw := strings.TrimSpace(os.Getenv("BOTTLENECK_BUDGETS"))
	if raw == "" {
		return nil
	}
	var budgets map[string]planning.BottleneckBudget
	if err := json.Unmarshal([]byte(raw), &budgets); err != nil {
		log.Printf("ignoring malformed BOTTLENECK_BUDGETS: %v", err)
		return nil
	}
	out := make(map[string]planning.BottleneckBudget, len(budgets))
	for id, b := range budgets {
		if strings.TrimSpace(id) == "" || (b.InputTps <= 0 && b.OutputTps <= 0) {
			continue
		}
		out[id] = b
	}
	return out
}

// sharedBottleneckGroups derives the shared-bottleneck membership (which line
// supplyIds share which bottleneck) from the persisted M1 capacity snapshots.
// Every bottleneck shared by >= 2 distinct supplies is reported, whether or not a
// ceiling is declared: planning.WithBottleneckGroups turns a shared group with a
// declared ceiling into joint accounting and a shared group WITHOUT a ceiling into
// missingBudgetOf — which fails new locks closed (anti-oversell) instead of
// silently staying per-supply independent. A bottleneck bound to a single supply
// stays per-supply independent. The snapshot Bottleneck field carries the
// shared-bottleneck attribution for V2.1.
func sharedBottleneckGroups(m1 domain.M1State, budgets map[string]planning.BottleneckBudget) []planning.BottleneckGroup {
	members := map[string]map[string]bool{}
	var order []string
	for _, snap := range m1.CapacitySnapshots {
		if snap.Bottleneck == "" || snap.LineID == "" {
			continue
		}
		if members[snap.Bottleneck] == nil {
			members[snap.Bottleneck] = map[string]bool{}
			order = append(order, snap.Bottleneck)
		}
		members[snap.Bottleneck][snap.LineID] = true
	}
	groups := make([]planning.BottleneckGroup, 0, len(order))
	for _, id := range order {
		supplyIDs := make([]string, 0, len(members[id]))
		for ln := range members[id] {
			supplyIDs = append(supplyIDs, ln)
		}
		if len(supplyIDs) < 2 {
			continue // 单一供给不构成共享瓶颈，仍按独立供给核算
		}
		sort.Strings(supplyIDs)
		groups = append(groups, planning.BottleneckGroup{BottleneckID: id, SupplyIDs: supplyIDs})
	}
	return groups
}

// buildSupplyResolver wires the binding → EndpointSupply closure (C3/DIFF-4) used
// on the D-track binding surface and by the gateway. SupplyID is the stable
// physical-allocation identity (clusterID:lineRevisionID), resolved from the
// persisted line placement; BottleneckID is the line's shared-bottleneck
// attribution, resolved from the M1 capacity snapshot through lineRevision→line.
// A binding with no persisted placement keeps an empty SupplyID (identity not
// established → never counted sellable), per A-CONTRACTS §3.3 C3.
func buildSupplyResolver(st *store.Store, placements *dstore.StoreCollection[production.StoredLinePlacement]) routing.Option {
	return routing.WithSupplyResolver(func(b routing.ServiceBinding) routing.EndpointSupply {
		sup := routing.EndpointSupply{EndpointID: b.EndpointID, LineRevisionID: b.LineRevisionID}
		placements.Snapshot(func(items []production.StoredLinePlacement) {
			for _, p := range items {
				if p.LineRevisionID == b.LineRevisionID {
					sup.SupplyID = p.ClusterID + ":" + p.LineRevisionID
					return
				}
			}
		})
		st.ReadM1(func(m1 domain.M1State) { sup.BottleneckID = bottleneckForRevision(m1, b.LineRevisionID) })
		return sup
	})
}

// lineIDForRevision maps a line revision id to its owning line id through the
// persisted M1 line revisions and line endpoints.
func lineIDForRevision(m1 domain.M1State, lineRevisionID string) string {
	for _, lr := range m1.LineRevisions {
		if lr.ID == lineRevisionID {
			return lr.LineID
		}
	}
	for _, ep := range m1.LineEndpoints {
		if ep.LineRevisionID == lineRevisionID {
			return ep.LineID
		}
	}
	return ""
}

// bottleneckForRevision resolves the shared-bottleneck attribution of the line a
// revision belongs to, from the M1 capacity snapshots.
func bottleneckForRevision(m1 domain.M1State, lineRevisionID string) string {
	lineID := lineIDForRevision(m1, lineRevisionID)
	if lineID == "" {
		return ""
	}
	for _, snap := range m1.CapacitySnapshots {
		if snap.LineID == lineID && snap.Bottleneck != "" {
			return snap.Bottleneck
		}
	}
	return ""
}

// buildSubstituteEvidenceResolver wires the B-track substitute-machine evidence
// seam (V21-04 B) to the authoritative M1 offer catalog + certified QA baseline.
// A substitute machine is only accepted when a certified QA baseline and a rated
// offer exist for the requested machine; otherwise the substitute stays
// trial/rejected (fail-closed, matching inventory.recomputeSubstitute).
func buildSubstituteEvidenceResolver(st *store.Store) inventory.SubstituteEvidenceResolver {
	return func(_ context.Context, _ inventory.NodeDelivery, machine string) (inventory.SubstituteEvidence, error) {
		var m1 domain.M1State
		st.ReadM1(func(s domain.M1State) { m1 = s })

		qaVersion, certified := "", false
		for _, b := range m1.Baselines {
			if b.Status == "certified" && b.Evidence.Machine == machine {
				certified = true
				qaVersion = b.RecipeVersionID
				if qaVersion == "" {
					qaVersion = b.ID
				}
				break
			}
		}
		if !certified || qaVersion == "" {
			return inventory.SubstituteEvidence{}, errors.New("机器未通过当前配方认证基线")
		}

		offerID, rate, cards := "", "", 0
		var availableAt time.Time
		for _, o := range m1.Offers {
			if o.Machine != machine {
				continue
			}
			offerID = o.ExternalID
			if offerID == "" {
				offerID = o.Provider + "-" + o.ExternalID
			}
			rate, cards = o.Rate, o.Cards
			if t, err := time.Parse(time.RFC3339, o.BillFrom); err == nil {
				availableAt = t
			}
			break
		}
		if offerID == "" {
			return inventory.SubstituteEvidence{}, errors.New("无替代机型供给报价")
		}

		return inventory.SubstituteEvidence{
			OfferID: offerID, QAVersion: qaVersion, Certified: true,
			CardsAvailable: cards, CertifiedCards: cards,
			MonthlyCardRate: rate, AvailableAt: availableAt, LeadTimeDays: 0,
		}, nil
	}
}
