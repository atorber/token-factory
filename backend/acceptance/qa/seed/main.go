// QA-only isolated seed fixture for V2.1 browser verification.
//
// Creates (in an isolated /tmp directory, never the repository data/) a fresh
// M0 store with the bootstrap admin identity plus a minimal M1 fixture:
//   - two serving lines: ln-e-a (split, 6 units) / ln-e-b (mixed, 4 units)
//   - two certified capacity windows:
//       [2027-01-01, 2027-02-01): A 30,000/6,000 ; B 20,000/4,000
//       [2027-02-01, 2027-03-01): A 20,000/4,000 ; B 10,000/2,000
//   - two published line endpoints (for the D endpoint-tech page rows)
//
// Used by qa/v2.1/scripts/run-browser.sh to start an isolated server whose E
// capacity-ledger page renders real per-window dual-dimension rows (C/L/S/gap).
// It does NOT touch production code, repository data/, real machines, SSH,
// kubeconfig, or any credentials.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/store"
)

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func main() {
	dataFile := flag.String("data", "", "isolated DATA_FILE path under /tmp")
	password := flag.String("password", envOr("BOOTSTRAP_ADMIN_PASSWORD", "bootstrap-pass-123456"), "bootstrap admin password")
	secret := flag.String("secret", envOr("JWT_SECRET", "qa-v21-isolated-jwt-secret-0123456789abcdef"), "JWT secret (only used to build the identity service)")
	flag.Parse()
	if *dataFile == "" {
		log.Fatal("--data is required (isolated /tmp path)")
	}

	st, err := store.OpenWithSeed(*dataFile, nil, func() *store.State {
		return &store.State{Users: []domain.User{{
			ID: "usr-admin", Username: "admin", DisplayName: "管理员",
			PasswordHash: auth.HashPassword(*password), Role: domain.RolePlatformAdmin, Status: "active",
		}}}
	})
	if err != nil {
		log.Fatalf("open isolated store: %v", err)
	}
	defer func() { _ = st.Close() }()

	mgr := auth.NewManager(*secret)
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		log.Fatalf("identity bootstrap: %v", err)
	}

	const now = "2026-01-02T03:04:05Z"
	const w0, w1, w2 = "2027-01-01T00:00:00Z", "2027-02-01T00:00:00Z", "2027-03-01T00:00:00Z"
	meta := func(id string) domain.Metadata {
		return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "qa-seed"}
	}
	snap := func(id, line, ws, we, topology string, in, out int64) domain.CapacitySnapshot {
		return domain.CapacitySnapshot{
			Metadata: meta(id), LineID: line, Scenario: "default", Start: ws, End: we, Topology: topology,
			InputTps: in, OutputTps: out, Bottleneck: "mixed",
			JointPoints:       []domain.JointPoint{{InputTps: in, OutputTps: out}},
			SellableInputTps:  in,
			SellableOutputTps: out,
		}
	}

	err = st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines,
			domain.Line{Metadata: meta("ln-e-a"), Name: "产线A-分离线", ModelID: "model-eqa", RecipeVersionID: "rv-eqa", Topology: "split", Status: "serving", BaselineID: "bl-eqa"},
			domain.Line{Metadata: meta("ln-e-b"), Name: "产线B-混合线", ModelID: "model-eqa", RecipeVersionID: "rv-eqa", Topology: "mixed", Status: "serving", BaselineID: "bl-eqa"},
		)
		s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots,
			snap("snap-e-a-w1", "ln-e-a", w0, w1, "split", 30000, 6000),
			snap("snap-e-b-w1", "ln-e-b", w0, w1, "mixed", 20000, 4000),
			snap("snap-e-a-w2", "ln-e-a", w1, w2, "split", 20000, 4000),
			snap("snap-e-b-w2", "ln-e-b", w1, w2, "mixed", 10000, 2000),
		)
		s.M1.LineEndpoints = append(s.M1.LineEndpoints,
			domain.LineEndpoint{Metadata: meta("ep-e-a"), LineID: "ln-e-a", LineRevisionID: "rev-e-a", URL: "https://mock.qa/ep-e-a.local", Protocol: "openai", Status: "healthy"},
			domain.LineEndpoint{Metadata: meta("ep-e-b"), LineID: "ln-e-b", LineRevisionID: "rev-e-b", URL: "https://mock.qa/ep-e-b.local", Protocol: "openai", Status: "healthy"},
		)
		return nil
	})
	if err != nil {
		log.Fatalf("seed M1 fixture: %v", err)
	}
	fmt.Printf("seeded isolated store %s (2 lines, 4 snapshots, 2 endpoints)\n", *dataFile)
}