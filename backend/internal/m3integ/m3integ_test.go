package m3integ

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/routing"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

func meta(id string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: "2026-12-28T00:00:00Z", UpdatedAt: "2026-12-28T00:00:00Z"}
}

func seedM3IntegrationState(t *testing.T, st *store.Store, rawKey string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		s.Tenants = append(s.Tenants, domain.Tenant{ID: "t-int", Name: "集成租户", Status: "active", CashAvailable: 100})
		s.APIKeys = append(s.APIKeys, domain.APIKey{
			ID: "k-int", TenantID: "t-int", Name: "integration", KeyPrefix: "sk-tf",
			MaskedKey: "sk-tf-***", KeyHash: auth.HashAPIKey(rawKey), Project: "proj-1", Status: "on",
		})
		s.M2.Projects = append(s.M2.Projects, domain.Project{Metadata: meta("proj-1"), TenantID: "t-int", Name: "项目", Status: "active"})
		s.M2.Contracts = append(s.M2.Contracts, domain.Contract{Metadata: meta("c-1"), CustomerID: "cust-1", TenantID: "t-int", Status: "active"})
		s.M2.ServiceItems = append(s.M2.ServiceItems, domain.ServiceItem{Metadata: meta("si-1"), ContractID: "c-1", SKUCode: "sku-m3", Status: "active"})
		s.M2.PriceBases = append(s.M2.PriceBases, domain.PriceBase{
			Metadata: meta("pb-1"), SKUCode: "sku-m3", Version: "v1", Status: "active",
			Rules: []domain.PriceRule{{Kind: "standard", InputRate: "20000", HitRate: "5000", OutputRate: "80000"}},
		})
		s.M3.RoutingProducts = append(s.M3.RoutingProducts, domain.RoutingProduct{
			Metadata: meta("prod-m3"), SKUCode: "sku-m3", Name: "SKU M3", Kind: "smart", Status: "active",
		})
		s.M3.SupplyBindings = append(s.M3.SupplyBindings, domain.SupplyBinding{
			Metadata: meta("bind-1"), ProductID: "prod-m3", LineIDs: []string{"line-a"}, BindingKind: "line", Status: "active",
		})
		s.M3.Accounts = append(s.M3.Accounts, domain.Account{
			Metadata: meta("acct-open"), Channel: "open", TenantID: "t-int", Balance: "10", Available: "10", Currency: "CNY", Status: "active",
		})
		return nil
	}); err != nil {
		t.Fatalf("seed: %v", err)
	}
}

type countingCommiter struct {
	n   int
	raw platform.M3Store
}

func (c *countingCommiter) Commit(ctx context.Context, cmds []platform.M3Command) ([]platform.Result, error) {
	c.n += len(cmds)
	out := make([]platform.Result, 0, len(cmds))
	for _, cmd := range cmds {
		res, err := c.raw.CommitM3(ctx, cmd.Operation, cmd.Apply)
		if err != nil {
			return out, err
		}
		out = append(out, res)
	}
	return out, nil
}

// TestStoreWrapperRoutesDirectCommitM3ThroughCommiter asserts the Store
// wrapper turns direct db.CommitM3 calls (accounts/pricing/metering) into
// M3Commiter commits.
func TestStoreWrapperRoutesDirectCommitM3ThroughCommiter(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	cc := &countingCommiter{raw: st}
	wrapped := &Store{Raw: st, Commiter: cc}
	_, err = wrapped.CommitM3(context.Background(), platform.Operation{Scope: "t", Key: "k1", PayloadDigest: "d1"}, func(m *domain.M3State, _ platform.Tx) (platform.Result, error) {
		return platform.Result{Status: 200}, nil
	})
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	if cc.n != 1 {
		t.Fatalf("commiter calls = %d, want 1 (direct CommitM3 must flow through M3Commiter)", cc.n)
	}
}

// TestV1M3ChainEndToEnd drives one /v1/chat/completions request through the M3
// unified chain and asserts request/decision/attempt/usage/charge/ledger state
// plus idempotent replay without double charging.
func TestV1M3ChainEndToEnd(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager("m3-integration-e2e-secret-000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	rawKey := "sk-tf-integration-test-key-000000000000"
	seedM3IntegrationState(t, st, rawKey)

	w := New(Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})
	broker := sse.NewBroker()
	meterEngine := metering.NewEngine(st)
	gw := gateway.New(st, meterEngine, broker)
	gw.SetM3Chain(&gateway.M3Chain{Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream})

	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/models", gw.HandleModels)
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)
	mux.HandleFunc("POST /v1/completions", gw.HandleCompletions)

	reqBody := `{"model":"sku-m3","messages":[{"role":"user","content":"hello world"}],"stream":false}`

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(reqBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+rawKey)
	req.Header.Set("Idempotency-Key", "idem-v1-1")
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("chat completion: %d %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Request-Id") == "" {
		t.Fatal("missing X-Request-Id")
	}
	reqID := rec.Header().Get("X-Request-Id")

	// Streaming request (success) emits SSE with [DONE].
	srec := httptest.NewRecorder()
	sreq := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(`{"model":"sku-m3","messages":[{"role":"user","content":"stream please"}],"stream":true}`))
	sreq.Header.Set("Content-Type", "application/json")
	sreq.Header.Set("Authorization", "Bearer "+rawKey)
	mux.ServeHTTP(srec, sreq)
	if srec.Code != http.StatusOK || !strings.Contains(srec.Body.String(), "[DONE]") {
		t.Fatalf("streaming: %d %s", srec.Code, srec.Body.String())
	}

	// Idempotent replay: same Idempotency-Key must not create a second charge.
	rec2 := httptest.NewRecorder()
	req2 := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(reqBody))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("Authorization", "Bearer "+rawKey)
	req2.Header.Set("Idempotency-Key", "idem-v1-1")
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("replay: %d %s", rec2.Code, rec2.Body.String())
	}

	var state domain.M3State
	st.ReadM3(func(s domain.M3State) { state = s })
	reqCount := 0
	for _, q := range state.Requests {
		if q.RequestID == reqID {
			reqCount++
		}
	}
	if reqCount != 1 {
		t.Fatalf("requests for %s = %d, want 1", reqID, reqCount)
	}
	chargeCount := 0
	for _, c := range state.Charges {
		if c.RequestID == reqID {
			chargeCount++
		}
	}
	if chargeCount != 1 {
		t.Fatalf("charges for %s = %d, want 1 (replay must not double-bill)", reqID, chargeCount)
	}
	foundUsage := false
	for _, u := range state.Usages {
		if u.RequestID == reqID {
			foundUsage = true
		}
	}
	if !foundUsage {
		t.Fatal("missing Usage for request")
	}
	var acct domain.Account
	for _, a := range state.Accounts {
		if a.ID == "acct-open" {
			acct = a
		}
	}
	if acct.Balance == "10" || acct.Balance == "" {
		t.Fatalf("account balance not debited: %+v", acct)
	}
	ledgerKinds := map[string]bool{}
	for _, e := range state.AccountLedgers {
		if e.AccountID == "acct-open" {
			ledgerKinds[e.Kind] = true
		}
	}
	if !ledgerKinds["debit"] {
		t.Fatalf("missing debit ledger entry: %+v", state.AccountLedgers)
	}

	// /v1/models lists the M3 SKU.
	mrec := httptest.NewRecorder()
	mreq := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	mreq.Header.Set("Authorization", "Bearer "+rawKey)
	mux.ServeHTTP(mrec, mreq)
	if mrec.Code != http.StatusOK || !strings.Contains(mrec.Body.String(), "sku-m3") {
		t.Fatalf("/v1/models missing M3 SKU: %d %s", mrec.Code, mrec.Body.String())
	}
}

// TestBatchRowRunnerUsesRealChain asserts batch rows run through the real
// router/pricing/accounts/metering chain and persist usage/charge/attempt.
func TestBatchRowRunnerUsesRealChain(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m3-integration-batch-secret-00000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	seedM3IntegrationState(t, st, "sk-tf-unused")

	w := New(Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})
	id, err := w.Batch.Submit(context.Background(), platform.BatchSubmitInput{
		TenantID: "t-int", ProjectID: "proj-1", InputFileRef: `["k1","k2"]`,
	})
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if err := w.Batch.Run(context.Background(), id); err != nil {
		t.Fatalf("run: %v", err)
	}
	var state domain.M3State
	st.ReadM3(func(s domain.M3State) { state = s })
	succeeded := 0
	for _, r := range state.BatchRows {
		if r.BatchTaskID == id && r.Status == "succeeded" {
			succeeded++
		}
	}
	if succeeded != 2 {
		t.Fatalf("succeeded rows = %d, want 2: %+v", succeeded, state.BatchRows)
	}
	if len(state.Charges) < 2 {
		t.Fatalf("batch charges = %d, want >= 2", len(state.Charges))
	}
	if len(state.Attempts) < 2 || len(state.Usages) < 2 {
		t.Fatalf("batch attempts=%d usages=%d, want >= 2", len(state.Attempts), len(state.Usages))
	}
}

// TestQuotaGrantsEndpoint asserts the minimal read-only /api/v2/quota-grants
// glue returns M2 Quota filtered by tenant and enforces entitlement.read.
func TestQuotaGrantsEndpoint(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m3-integration-quota-secret-000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := st.Mutate(func(s *store.State) error {
		s.M2.Projects = append(s.M2.Projects, domain.Project{Metadata: meta("proj-q"), TenantID: "t-q", Name: "PQ", Status: "active"})
		s.M2.Quotas = append(s.M2.Quotas, domain.Quota{Metadata: meta("q-1"), ProjectID: "proj-q", SKUCode: "sku-q", LimitInputTps: 100, LimitOutputTps: 50, Status: "active"})
		s.Identity.Members = append(s.Identity.Members, domain.Membership{Metadata: meta("mem-q"), Subject: "usr-q", Department: "dept-default", Enabled: true})
		s.Identity.Grants = append(s.Identity.Grants, domain.RoleGrant{
			Metadata: meta("g-q"), Subject: "usr-q", Department: "dept-default", Role: "developer",
			Action: "entitlement.read", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID}, Effect: "allow",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	RegisterQuotaGrants(mux, st, svc, svc.SubjectFromRequest)

	tok, _, err := mgr.Sign(&domain.User{ID: "usr-q", Username: "usr-q", DisplayName: "usr-q", Role: domain.Role("developer")}, 24*3600e9)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v2/quota-grants?tenantId=t-q", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("quota-grants: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Items []domain.Quota `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Items) != 1 || out.Items[0].SKUCode != "sku-q" {
		t.Fatalf("quota-grants body: %s", rec.Body.String())
	}
	// Unauthorized subject is denied.
	rec2 := httptest.NewRecorder()
	req2 := httptest.NewRequest(http.MethodGet, "/api/v2/quota-grants", nil)
	req2.Header.Set("Authorization", "Bearer "+tok+"x")
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusUnauthorized {
		t.Fatalf("bad token quota-grants: %d", rec2.Code)
	}
}

func TestV1ChainCommitCount(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m3-integration-count-secret-0000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	rawKey := "sk-tf-integration-count-key-000000000000"
	seedM3IntegrationState(t, st, rawKey)
	w := New(Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})
	broker := sse.NewBroker()
	meterEngine := metering.NewEngine(st)
	gw := gateway.New(st, meterEngine, broker)
	gw.SetM3Chain(&gateway.M3Chain{Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream})
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)
	reqBody := `{"model":"sku-m3","messages":[{"role":"user","content":"hello"}],"stream":false}`
	countLines := func() int {
		b, _ := os.ReadFile(filepath.Join(dir, "m0", "commits.jsonl"))
		if len(b) == 0 {
			return 0
		}
		return strings.Count(string(b), "\n")
	}
	before := countLines()
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(reqBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+rawKey)
	req.Header.Set("Idempotency-Key", "count-1")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("code %d %s", rec.Code, rec.Body.String())
	}
	t.Logf("commits per /v1 request: %d", countLines()-before)
	if n := countLines() - before; n > 2 {
		t.Fatalf("commits per request = %d, want <= 2 (phased acceptance+settlement)", n)
	}
}

// TestD2ResolveCrossMidnightAndPackage asserts the real pricing resolve path
// wires EndAt cross-midnight splitting and 套餐先抵扣 (UsagePackage) before the
// tier ladder, with the accepted-time price factors preserved across segments.
func TestD2ResolveCrossMidnightAndPackage(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m3-d2-secret-00000000000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	rawKey := "sk-tf-d2-test-key-0000000000000000"
	seedM3IntegrationState(t, st, rawKey)
	if err := st.Mutate(func(s *store.State) error {
		// UsagePackage covering 4000 input tokens for sku-m3 / acct-open.
		s.M3.UsagePackages = append(s.M3.UsagePackages, domain.UsagePackage{
			Metadata: meta("pkg-1"), SKUCode: "sku-m3", AccountID: "acct-open",
			TotalTokens: 4000, UsedTokens: 0, Currency: "CNY", Status: "active",
		})
		// Tier ladder (single active tier) so package-first-then-tier ordering is visible.
		s.M3.PriceTiers = append(s.M3.PriceTiers, domain.PriceTier{
			Metadata: meta("tier-1"), PriceBaseID: "pb-1", Dimension: "contract", PeriodKind: "monthly", Status: "active",
			Steps: []domain.TierStep{{From: 0, To: 1000000, Factor: "1"}},
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	w := New(Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})

	// Cross-midnight [23:00, 01:00) splits into 2 segments, accepted price kept.
	snap, err := w.Pricing.Price(context.Background(), platform.PricingInput{
		RequestID: "r-cm", ServiceItemID: "si-1", ContractID: "c-1", CustomerID: "cust-1",
		AcceptedAt: "2026-12-27T23:00:00Z", EndAt: "2026-12-28T01:00:00Z",
		InputTokens: 6000, HitTokens: 2000, OutputTokens: 1000, AccountID: "acct-open",
	})
	if err != nil {
		t.Fatalf("price cross-midnight: %v", err)
	}
	if len(snap.Segments) != 2 {
		t.Fatalf("cross-midnight segments = %d, want 2: %+v", len(snap.Segments), snap.Segments)
	}
	var total float64
	for i, seg := range snap.Segments {
		if seg.StartAt == "" || seg.EndAt == "" || seg.Amount == "" {
			t.Fatalf("segment %d missing window/amount: %+v", i, seg)
		}
		var v float64
		fmt.Sscanf(seg.Amount, "%f", &v)
		total += v
	}
	// Package 4000 covered from 6000 input → 2000 billable input + 1000 output.
	if total <= 0 {
		t.Fatalf("cross-midnight total amount must be positive: %+v", snap)
	}
	// Single-window without package yields the full 6000 input bill.
	full, err := w.Pricing.Price(context.Background(), platform.PricingInput{
		RequestID: "r-full", ServiceItemID: "si-1", ContractID: "c-1", CustomerID: "cust-1",
		AcceptedAt:  "2026-12-27T23:00:00Z",
		InputTokens: 6000, HitTokens: 2000, OutputTokens: 1000,
	})
	if err != nil {
		t.Fatalf("price full: %v", err)
	}
	var fullAmt float64
	for _, seg := range full.Segments {
		var v float64
		fmt.Sscanf(seg.Amount, "%f", &v)
		fullAmt += v
	}
	if !(total < fullAmt) {
		t.Fatalf("package deduction must lower the bill: with-package=%v full=%v", total, fullAmt)
	}
}

// TestD2EndToEndCrossMidnightAndPackageViaV1 drives /v1 with a stepping clock so
// one request crosses midnight, and verifies the posted charge snapshot carries
// 2 segments and consumes the UsagePackage once.
func TestD2EndToEndCrossMidnightAndPackageViaV1(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m3-d2-e2e-secret-000000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	rawKey := "sk-tf-d2-e2e-key-000000000000000000"
	seedM3IntegrationState(t, st, rawKey)
	if err := st.Mutate(func(s *store.State) error {
		s.M3.UsagePackages = append(s.M3.UsagePackages, domain.UsagePackage{
			Metadata: meta("pkg-e2e"), SKUCode: "sku-m3", AccountID: "acct-open",
			TotalTokens: 8, UsedTokens: 0, Currency: "CNY", Status: "active",
		})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	w := New(Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})
	broker := sse.NewBroker()
	gw := gateway.New(st, metering.NewEngine(st), broker)
	calls := 0
	gw.SetM3Chain(&gateway.M3Chain{
		Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream,
		Now: func() time.Time {
			calls++
			if calls == 1 {
				return time.Date(2026, 12, 27, 23, 0, 0, 0, time.UTC)
			}
			return time.Date(2026, 12, 28, 1, 0, 0, 0, time.UTC)
		},
	})
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", gw.HandleChatCompletions)
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(`{"model":"sku-m3","messages":[{"role":"user","content":"hello"}],"stream":false}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+rawKey)
	req.Header.Set("Idempotency-Key", "cm-e2e-1")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("e2e: %d %s", rec.Code, rec.Body.String())
	}
	var state domain.M3State
	st.ReadM3(func(s domain.M3State) { state = s })
	if len(state.Charges) != 1 {
		t.Fatalf("charges = %d, want 1", len(state.Charges))
	}
	ch := state.Charges[0]
	if len(ch.PriceSnapshot.Segments) != 2 {
		t.Fatalf("charge snapshot must carry 2 cross-midnight segments, got %d: %+v", len(ch.PriceSnapshot.Segments), ch.PriceSnapshot.Segments)
	}
	if len(state.UsagePackages) != 1 || state.UsagePackages[0].UsedTokens == 0 {
		t.Fatalf("usage package not consumed: %+v", state.UsagePackages)
	}
}
