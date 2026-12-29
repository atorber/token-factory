//go:build e

package e

// Shared test harness for the E-acct acceptance suites (V21-21 traceability,
// V21-22 cross-period adjustments & unit cost, fault/decommission cost linkage).
// Boots isolated stores under t.TempDir() and wires identity → metering →
// billing → costing → analytics exactly as backend/cmd/server/main.go does.

import (
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"token-factory/internal/analytics"
	"token-factory/internal/auth"
	"token-factory/internal/billing"
	"token-factory/internal/costing"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/store"
)

const (
	eaFinance = "usr-ea-finance"
	eaOps     = "usr-ea-ops"
	eaAdmin   = "usr-ea-admin"
	eaReader  = "usr-ea-reader"
	eaNone    = "usr-ea-none"
)

type eaEnv struct {
	eenv
	billing   *billing.Service
	costing   *costing.Service
	analytics *analytics.Service
	metering  *metering.Service
}

func newEAAccountingEnv(t *testing.T) *eaEnv {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager("ea-acct-acceptance-secret-00000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin(eaAdmin, "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}

	seedESubject(t, st, eaFinance, "finance", []string{
		"bill.close", "bill.read", "bill.reverse", "bill.adjust", "bill.pay", "bill.invoice",
		"reconciliation.read", "reconciliation.write",
		"cost.import", "cost.allocate", "cost.read",
		"profit.read", "profit.export", "analytics.read", "period.close",
	})
	seedESubject(t, st, eaOps, "ops", []string{
		"cost.import", "cost.allocate", "cost.read", "profit.read", "analytics.read",
	})
	seedESubject(t, st, eaReader, "reader", []string{
		"cost.read", "profit.read", "bill.read", "reconciliation.read",
	})
	seedESubject(t, st, eaNone, "none", nil)

	fixed := func() time.Time { return time.Date(2027, 2, 1, 10, 0, 0, 0, time.UTC) }
	bsvc := billing.New(st, svc, st, st, st, billing.WithAuthenticator(mgr), billing.WithClock(fixed))
	csvc := costing.New(st, svc, st, st, costing.WithAuthenticator(mgr), costing.WithClock(fixed))
	asvc := analytics.New(st, svc, analytics.WithAuthenticator(mgr), analytics.WithClock(fixed))
	msvc := metering.New(st, nil, nil, metering.WithClock(fixed))

	mux := http.NewServeMux()
	bsvc.Register(mux)
	csvc.Register(mux)
	asvc.Register(mux)

	return &eaEnv{
		eenv:      eenv{st: st, mgr: mgr, h: mux},
		billing:   bsvc,
		costing:   csvc,
		analytics: asvc,
		metering:  msvc,
	}
}

func eaSeedMeta(id, at string) domain.Metadata {
	return domain.Metadata{
		ID:        id,
		FactoryID: domain.DefaultFactoryID,
		Revision:  1,
		CreatedAt: at,
		UpdatedAt: at,
		ActorID:   "system",
	}
}

func eaM4(t *testing.T, e *eaEnv) domain.M4State {
	t.Helper()
	var out domain.M4State
	e.st.ReadM4(func(s domain.M4State) { out = s })
	return out
}

func eaM3(t *testing.T, e *eaEnv) domain.M3State {
	t.Helper()
	var out domain.M3State
	e.st.ReadM3(func(s domain.M3State) { out = s })
	return out
}

func eaDrillMap(t *testing.T, e *eaEnv, path string) (map[string]any, map[string]map[string]any) {
	t.Helper()
	rec := eDo(t, &e.eenv, http.MethodGet, path, eaFinance, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s: %d %s", path, rec.Code, rec.Body.String())
	}
	body := eDecode(t, rec)
	rows := map[string]map[string]any{}
	for _, raw := range body["rows"].([]any) {
		m := raw.(map[string]any)
		rows[m["dimensionValue"].(string)] = m
	}
	return body, rows
}
