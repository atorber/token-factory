//go:build m5

package m5

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/analytics"
	"token-factory/internal/auth"
	"token-factory/internal/billing"
	"token-factory/internal/commerce"
	"token-factory/internal/costing"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/m3integ"
	"token-factory/internal/metering"
	"token-factory/internal/planning"
	"token-factory/internal/platform"
	"token-factory/internal/routing"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

const (
	m5Now      = "2026-01-15T10:00:00Z"
	m5TrackNow = "2026-01-01T00:00:00Z"

	m5RawKey   = "sk-tf-m5-key-open-000000000000000000000"
	m5OtherKey = "sk-tf-m5-key-other-00000000000000000000"

	m5FinanceSubj  = "usr-finance"
	m5OpsSubj      = "usr-ops"
	m5CommerceSubj = "usr-commerce"
	m5TenantAdmin  = "usr-tenant-admin"
	m5AdminSubj    = "usr-admin"
	m5StrangerSubj = "usr-stranger"
	m5Dept         = "dept-default"
)

var m5FixedTime = time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC)

func m5Meta(id string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: m5Now, UpdatedAt: m5Now, ActorID: "qa"}
}

type m5env struct {
	st        *store.Store
	mgr       *auth.Manager
	svc       *identity.Service
	w         *m3integ.Wiring
	gw        *gateway.Gateway
	billing   *billing.Service
	costing   *costing.Service
	analytics *analytics.Service
	commerce  *commerce.Service
	planning  *planning.Service
	h         http.Handler
}

func newM5Env(t *testing.T) *m5env {
	t.Helper()
	return newM5EnvWithUpstream(t, routing.NewMockUpstream(nil))
}

func newM5EnvWithUpstream(t *testing.T, up platform.UpstreamAdapter) *m5env {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager("m5-qa-acceptance-secret-0000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin(m5AdminSubj, "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}

	seedM5Subject(t, st, m5FinanceSubj, "finance", []string{
		"account.manage", "account.recharge", "account.write", "account.reverse", "account.read",
		"usage.read", "billing.read", "export",
		"bill.close", "bill.read", "bill.reverse", "bill.adjust", "bill.pay", "bill.invoice",
		"reconciliation.read", "reconciliation.write", "cost.import", "cost.allocate", "cost.read",
		"profit.read", "profit.export", "analytics.read", "period.close",
	})
	seedM5Subject(t, st, m5OpsSubj, "ops", []string{
		"routing.policy", "routing.replay", "routing.trace", "batch.read", "usage.read",
		"cost.import", "cost.allocate", "cost.read", "profit.read", "analytics.read",
	})
	seedM5Subject(t, st, m5CommerceSubj, "commerce", []string{
		"customer.write", "customer.read", "opportunity.write", "opportunity.read",
		"requirement.write", "requirement.read", "quote.write", "quote.read",
		"price.publish", "price.read", "contract.write", "contract.read", "contract.sign",
		"contract.activate", "project.manage", "entitlement.read",
	})
	seedM5Subject(t, st, m5TenantAdmin, "tenant_admin", []string{
		"routing.trace", "batch.write", "batch.read", "account.recharge", "usage.read",
	})
	seedM5Subject(t, st, m5AdminSubj, "admin", []string{"grant.manage"}) // admin: identity grant only, no implicit financial power
	seedM5Subject(t, st, m5StrangerSubj, "stranger", nil)

	planningSvc := planning.New(st, svc,
		planning.WithM1Store(st),
		planning.WithSubjectResolver(svc.SubjectFromRequest),
		planning.WithClock(func() string { return m5TrackNow }))
	commerceSvc := commerce.New(st, svc,
		commerce.WithCapacityLocker(planningSvc),
		commerce.WithM1Store(st),
		commerce.WithAuthenticator(mgr),
		commerce.WithClock(func() time.Time { return time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC) }))

	w := m3integ.New(m3integ.Deps{
		Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: up,
		Clock: func() time.Time { return m5FixedTime },
	})
	broker := sse.NewBroker()
	meterEngine := metering.NewEngine(st)
	gw := gateway.New(st, meterEngine, broker)
	gw.SetM3Chain(&gateway.M3Chain{
		Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts,
		Meter: w.Metering, Upstream: w.Upstream,
		Now: func() time.Time { return m5FixedTime },
	})
	bsvc := billing.New(st, svc, st, st, st, billing.WithAuthenticator(mgr), billing.WithClock(func() time.Time { return m5FixedTime }))
	csvc := costing.New(st, svc, st, st, costing.WithAuthenticator(mgr), costing.WithClock(func() time.Time { return m5FixedTime }))
	asvc := analytics.New(st, svc, analytics.WithAuthenticator(mgr), analytics.WithClock(func() time.Time { return m5FixedTime }))

	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)
	mux.HandleFunc("POST /v1/embeddings", gw.HandleEmbeddings)
	mux.HandleFunc("POST /v1/batches", gw.HandleLegacyBatchCreateV1)
	mux.HandleFunc("GET /v1/batches/{id}", gw.HandleLegacyBatchGetV1)
	svc.Register(mux)
	w.Register(mux)
	commerceSvc.Register(mux)
	planningSvc.Register(mux)
	bsvc.Register(mux)
	csvc.Register(mux)
	asvc.Register(mux)

	return &m5env{
		st: st, mgr: mgr, svc: svc, w: w, gw: gw,
		billing: bsvc, costing: csvc, analytics: asvc,
		commerce: commerceSvc, planning: planningSvc, h: mux,
	}
}

func seedM5Subject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		ids := &s.Identity
		has := false
		for _, mm := range ids.Members {
			if mm.Subject == subject && mm.Department == m5Dept {
				has = true
				break
			}
		}
		if !has {
			ids.Members = append(ids.Members, domain.Membership{Metadata: m5Meta("mem-" + subject), Subject: subject, Department: m5Dept, Enabled: true})
		}
		for _, a := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{
				Metadata: m5Meta("g-" + subject + "-" + a), Subject: subject, Department: m5Dept,
				Role: role, Action: a, Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
				Fields: []string{}, Effect: "allow",
			})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func (e *m5env) token(t *testing.T, subject string) string {
	t.Helper()
	u := &domain.User{ID: subject, Username: subject, DisplayName: subject, Role: domain.Role("developer")}
	tok, _, err := e.mgr.Sign(u, 24*time.Hour)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return tok
}

// seedM5Fixtures seeds one tenant/key + active contract/service item + M3
// routing product/binding + pricing rule + open account. SKU is "sku-m3";
// InputRate 1,000,000/1e6 = 1 CNY per input token for exact integer assertions.
func seedM5Fixtures(t *testing.T, st *store.Store, rawKey string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.Tenants = append(s.Tenants, domain.Tenant{ID: "t-int", Name: "联验租户", Status: "active", CashAvailable: 1000})
		s.APIKeys = append(s.APIKeys, domain.APIKey{
			ID: "k-int", TenantID: "t-int", Name: "m5", KeyPrefix: "sk-tf",
			MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey(rawKey), Project: "proj-1", Status: "on",
		})
		s.M2.Projects = append(s.M2.Projects, domain.Project{Metadata: m5Meta("proj-1"), TenantID: "t-int", Name: "项目", Status: "active"})
		s.M2.Contracts = append(s.M2.Contracts, domain.Contract{Metadata: m5Meta("c-1"), CustomerID: "cust-1", TenantID: "t-int", Status: "active"})
		s.M2.ServiceItems = append(s.M2.ServiceItems, domain.ServiceItem{Metadata: m5Meta("si-1"), ContractID: "c-1", SKUCode: "sku-m3", Status: "active"})
		s.M2.PriceBases = append(s.M2.PriceBases, domain.PriceBase{
			Metadata: m5Meta("pb-1"), SKUCode: "sku-m3", Version: "v1", Status: "active",
			Rules: []domain.PriceRule{{Kind: "standard", InputRate: "1000000", HitRate: "0", OutputRate: "0"}},
		})
		s.M3.RoutingProducts = append(s.M3.RoutingProducts, domain.RoutingProduct{
			Metadata: m5Meta("prod-m3"), SKUCode: "sku-m3", Name: "联验 SKU", Kind: "smart", Status: "active",
		})
		s.M3.SupplyBindings = append(s.M3.SupplyBindings, domain.SupplyBinding{
			Metadata: m5Meta("bind-1"), ProductID: "prod-m3", LineIDs: []string{"line-a"}, BindingKind: "line", Status: "active",
		})
		s.M3.Accounts = append(s.M3.Accounts, domain.Account{
			Metadata: m5Meta("acct-open"), Channel: "open", TenantID: "t-int",
			Balance: "1000", Available: "1000", Currency: "CNY", Status: "active",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// seedOtherTenant adds a second tenant + key for cross-tenant isolation tests.
func seedOtherTenant(t *testing.T, st *store.Store, rawKey string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.Tenants = append(s.Tenants, domain.Tenant{ID: "t-other", Name: "其他租户", Status: "active", CashAvailable: 100})
		s.APIKeys = append(s.APIKeys, domain.APIKey{
			ID: "k-other", TenantID: "t-other", Name: "other", KeyPrefix: "sk-tf",
			MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey(rawKey), Project: "proj-other", Status: "on",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// doRaw performs an HTTP request with an API key (v1 surface) or any bearer.
func doRaw(t *testing.T, h http.Handler, method, path, bearer, idem string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var rd *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		rd = bytes.NewReader(b)
	} else {
		rd = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	if idem != "" {
		req.Header.Set("Idempotency-Key", idem)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// doAPI performs a control-plane request authenticated as a signed subject.
func doAPI(t *testing.T, e *m5env, method, path, subject, idem string, body any) *httptest.ResponseRecorder {
	t.Helper()
	bearer := ""
	if subject != "" {
		bearer = e.token(t, subject)
	}
	return doRaw(t, e.h, method, path, bearer, idem, body)
}

func decodeMap(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("decode body: %v (body=%s)", err, rec.Body.String())
	}
	return m
}

func readM3(t *testing.T, st *store.Store) domain.M3State {
	t.Helper()
	var s domain.M3State
	st.ReadM3(func(x domain.M3State) { s = x })
	return s
}

func readM4(t *testing.T, st *store.Store) domain.M4State {
	t.Helper()
	var s domain.M4State
	st.ReadM4(func(x domain.M4State) { s = x })
	return s
}

func countRequests(st domain.M3State, reqID string) int {
	n := 0
	for _, r := range st.Requests {
		if r.RequestID == reqID {
			n++
		}
	}
	return n
}

func countCharges(st domain.M3State, reqID string) int {
	n := 0
	for _, c := range st.Charges {
		if c.RequestID == reqID {
			n++
		}
	}
	return n
}

func countUsages(st domain.M3State, reqID string) int {
	n := 0
	for _, u := range st.Usages {
		if u.RequestID == reqID {
			n++
		}
	}
	return n
}

func accountByID(st domain.M3State, id string) domain.Account {
	for _, a := range st.Accounts {
		if a.ID == id {
			return a
		}
	}
	return domain.Account{}
}

func ledgerKinds(st domain.M3State, accountID string) map[string][]domain.AccountLedgerEntry {
	out := map[string][]domain.AccountLedgerEntry{}
	for _, l := range st.AccountLedgers {
		if l.AccountID == accountID {
			out[l.Kind] = append(out[l.Kind], l)
		}
	}
	return out
}

func hasErrCode(rec *httptest.ResponseRecorder, want string) bool {
	var e platform.APIError
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err == nil {
		if e.Code == want {
			return true
		}
	}
	return strings.Contains(rec.Body.String(), want)
}

// seedM5Capacity seeds M1 serving lines/capacity/baseline/offer for the M2
// commerce/planning T01 & contract lifecycle flows (fixtures, not SUT).
func seedM5Capacity(t *testing.T, st *store.Store) {
	t.Helper()
	tw0, tw6 := "2026-01-01T00:00:00Z", "2026-01-01T06:00:00Z"
	meta := func(id string) domain.Metadata {
		return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: m5TrackNow, UpdatedAt: m5TrackNow}
	}
	if err := st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines, domain.Line{Metadata: meta("ln-1"), Name: "line-1", ModelID: "model-x", RecipeVersionID: "rv-1", Topology: "mixed", BaselineID: "bl-1", Status: "serving"})
		s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots, domain.CapacitySnapshot{
			Metadata: meta("cs-1"), LineID: "ln-1", Scenario: "test", Start: tw0, End: tw6,
			Topology: "mixed", InputTps: 100000, OutputTps: 20000, Bottleneck: "mixed",
			SellableInputTps: 100000, SellableOutputTps: 20000,
			JointPoints: []domain.JointPoint{{InputTps: 100000, OutputTps: 20000}},
		})
		s.M1.Offers = append(s.M1.Offers, domain.Offer{Provider: "base", ExternalID: "off-1", Machine: "gpu", Cards: 1, Region: "cn", Rate: "10", BillFrom: tw0, BillTo: "2026-02-01T00:00:00Z"})
		s.M1.Baselines = append(s.M1.Baselines, domain.Baseline{
			Metadata: meta("bl-1"), Topology: "mixed", Status: "certified",
			Evidence: domain.BaselineEvidence{
				FeasiblePoints: []domain.FeasiblePoint{{InputTps: 100000, OutputTps: 20000, WindowStart: tw0, WindowEnd: tw6}},
				JointPoints:    []domain.JointPoint{{InputTps: 100000, OutputTps: 20000, KVThroughputTps: 100000}},
			},
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// fillContract creates a customer/price/requirement/contract, adds one version
// and signs+activates it via the real M2 commerce HTTP surface. Returns contract id.
func fillM5Contract(t *testing.T, e *m5env, name string) string {
	t.Helper()
	req := func(method, path, idem string, body any) *httptest.ResponseRecorder {
		return doAPI(t, e, method, path, m5CommerceSubj, idem, body)
	}
	rec := req(http.MethodPost, "/api/v2/customers", "cus-"+name,
		map[string]any{"name": name, "channel": "外部企业", "tenantId": "t-" + name, "salesId": m5CommerceSubj, "reason": "r"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create customer: %d %s", rec.Code, rec.Body.String())
	}
	cus := decodeMap(t, rec)["id"].(string)

	rec = req(http.MethodPost, "/api/v2/prices", "price-"+name,
		map[string]any{"skuCode": "sku-m3", "version": "v1",
			"rules":  []map[string]any{{"kind": "standard", "inputRate": "2", "hitRate": "0.5", "outputRate": "8"}},
			"reason": "price"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create price: %d %s", rec.Code, rec.Body.String())
	}
	priceID := decodeMap(t, rec)["id"].(string)

	rec = req(http.MethodPost, "/api/v2/requirements", "req-"+name,
		map[string]any{"customerId": cus,
			"source":      map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
			"constraints": map[string]any{"sla": "99.9%", "windowStart": "2026-01-01T00:00:00Z", "windowEnd": "2026-01-01T01:00:00Z"},
			"reason":      "req"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create requirement: %d %s", rec.Code, rec.Body.String())
	}

	rec = req(http.MethodPost, "/api/v2/contracts", "ct-"+name, map[string]any{"customerId": cus, "reason": "c"})
	if rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("create contract: %d %s", rec.Code, rec.Body.String())
	}
	ctID := decodeMap(t, rec)["id"].(string)

	rec = req(http.MethodPost, "/api/v2/contracts/"+ctID+"/versions", "ver-"+name, map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-m3", "guarantee": true,
			"source":    map[string]any{"kind": "independent", "inputTps": 50000, "outputTps": 10000},
			"spec":      map[string]any{"sla": "99.9%"},
			"validFrom": "2026-01-01T00:00:00Z", "validTo": "2026-01-01T01:00:00Z",
		}},
		"priceBaseIds": []string{priceID},
		"changeReason": "v",
		"floorGroup":   map[string]any{"name": "保底", "period": "monthly", "floorAmount": "100000"},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("add version: %d %s", rec.Code, rec.Body.String())
	}
	rev := contractRev(e, ctID)
	rec = postWithIfMatch(t, e, "/api/v2/contracts/"+ctID+"/sign", m5CommerceSubj, "sign-"+name, rev, map[string]any{"reason": "ok"})
	if rec.Code != http.StatusOK {
		t.Fatalf("sign: %d %s", rec.Code, rec.Body.String())
	}
	rev = contractRev(e, ctID)
	rec = postWithIfMatch(t, e, "/api/v2/contracts/"+ctID+"/activate", m5CommerceSubj, "act-"+name, rev, map[string]any{"reason": "go"})
	if rec.Code != http.StatusOK {
		t.Fatalf("activate: %d %s", rec.Code, rec.Body.String())
	}
	return ctID
}

func contractRev(e *m5env, id string) uint64 {
	var rev uint64
	e.st.ReadM2(func(st domain.M2State) {
		for _, c := range st.Contracts {
			if c.ID == id {
				rev = c.Revision
			}
		}
	})
	return rev
}

func postWithIfMatch(t *testing.T, e *m5env, path, subject, idem string, rev uint64, body any) *httptest.ResponseRecorder {
	t.Helper()
	b, _ := json.Marshal(body)
	r := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(b))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", "Bearer "+e.token(t, subject))
	r.Header.Set("Idempotency-Key", idem)
	r.Header.Set("If-Match", fmt.Sprintf("%q", fmt.Sprint(rev)))
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, r)
	return rec
}

// decEq compares two decimal strings numerically (independent of trailing zeros).
func decEq(a, b string) bool {
	ra, ok1 := new(big.Rat).SetString(strings.TrimSpace(a))
	rb, ok2 := new(big.Rat).SetString(strings.TrimSpace(b))
	return ok1 && ok2 && ra.Cmp(rb) == 0
}

func assertDec(t *testing.T, label, got, want string) {
	t.Helper()
	if !decEq(got, want) {
		t.Fatalf("%s = %q, want %q", label, got, want)
	}
}
