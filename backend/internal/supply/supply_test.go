package supply_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
	"token-factory/internal/store"
	"token-factory/internal/supply"
)

const (
	testSecret  = "m1-test-secret-00000000000000000000000000000000"
	fixedNow    = "2026-01-01T00:00:00Z"
	plannerID   = "usr-planner"
	strangerID  = "usr-stranger"
	defaultDept = "dept-default"
)

func offerRef(provider, external string) string { return provider + ":" + external }

type env struct {
	st  *store.Store
	mgr *auth.Manager
	mkt *compute.Marketplace
	h   http.Handler
}

func newEnv(t *testing.T, cfg compute.Config) *env {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	mgr := auth.NewManager(testSecret)
	idSvc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := idSvc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	seedSubject(t, st, plannerID, "planner", []string{"demand.submit", "offer.read", "demand.read", "charge.read"})
	seedSubject(t, st, strangerID, "planner", nil)
	if cfg.Now == nil {
		cfg.Now = func() string { return fixedNow }
	}
	mkt := compute.NewMarketplace(cfg)
	svc := supply.New(st, idSvc, mkt, supply.WithAuthenticator(mgr), supply.WithClock(func() string { return fixedNow }))
	mux := http.NewServeMux()
	svc.Register(mux)
	return &env{st: st, mgr: mgr, mkt: mkt, h: mux}
}

// seedSubject writes an enabled membership (plus optional grants) directly into
// the identity state, bypassing the grant-create endpoint's role-action table.
func seedSubject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	op := platform.Operation{Scope: "test:seed", Key: subject, PayloadDigest: "seed-" + subject}
	_, err := st.Commit(context.Background(), op, func(tx platform.Tx) (platform.Result, error) {
		ids := tx.Identity()
		hasMembership := false
		for _, m := range ids.Members {
			if m.Subject == subject && m.Department == defaultDept {
				hasMembership = true
				break
			}
		}
		if !hasMembership {
			ids.Members = append(ids.Members, domain.Membership{
				Metadata:   domain.Metadata{ID: "mem-" + subject, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
				Subject:    subject,
				Department: defaultDept,
				Enabled:    true,
			})
		}
		for _, action := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{
				Metadata:   domain.Metadata{ID: "g-" + subject + "-" + action, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: fixedNow, UpdatedAt: fixedNow, ActorID: "system"},
				Subject:    subject,
				Department: defaultDept,
				Role:       role,
				Action:     action,
				Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID},
				Fields:     []string{},
				Effect:     "allow",
			})
		}
		return platform.Result{Status: http.StatusOK, Body: json.RawMessage(`{"ok":true}`)}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func signToken(t *testing.T, mgr *auth.Manager, id, name string, role domain.Role) string {
	t.Helper()
	token, _, err := mgr.Sign(&domain.User{ID: id, Username: name, Role: role}, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func get(t *testing.T, h http.Handler, path, token string) *httptest.ResponseRecorder {
	t.Helper()
	return do(t, h, "GET", path, token, nil)
}

func do(t *testing.T, h http.Handler, method, path, token string, body any, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *strings.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = strings.NewReader(string(b))
	} else {
		rdr = strings.NewReader("")
	}
	req := httptest.NewRequest(method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for _, kv := range headers {
		i := strings.IndexByte(kv, ':')
		req.Header.Set(kv[:i], kv[i+2:])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func testCatalog() []domain.Offer {
	return []domain.Offer{
		{Provider: "mock", ExternalID: "a100-n1", Machine: "A100", Cards: 100, Region: "cn-north", Rate: "8.00", BillFrom: fixedNow, BillTo: "2026-12-31T00:00:00Z"},
		{Provider: "mock", ExternalID: "a100-s1", Machine: "A100", Cards: 40, Region: "cn-south", Rate: "8.50", BillFrom: fixedNow, BillTo: "2026-12-31T00:00:00Z"},
		{Provider: "mock", ExternalID: "h800-n1", Machine: "H800", Cards: 80, Region: "cn-north", Rate: "5.50", BillFrom: fixedNow, BillTo: "2026-12-31T00:00:00Z"},
		{Provider: "mock", ExternalID: "b200-trial", Machine: "B200", Cards: 200, Region: "cn-north", Rate: "9.00", BillFrom: fixedNow, BillTo: "2026-12-31T00:00:00Z"},
	}
}

func TestOffersFilterAndSnapshot(t *testing.T) {
	e := newEnv(t, compute.Config{Catalog: testCatalog(), Certified: map[string]bool{"A100": true, "H800": true}})
	planner := signToken(t, e.mgr, plannerID, "planner", domain.RoleEnterpriseAdmin)

	rec := get(t, e.h, "/api/v2/supply/offers?machine=A100", planner)
	if rec.Code != http.StatusOK {
		t.Fatalf("offers: %d %s", rec.Code, rec.Body.String())
	}
	var list struct {
		Items []domain.Offer `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 2 {
		t.Fatalf("expected 2 A100 offers, got %d", len(list.Items))
	}
	for _, o := range list.Items {
		if o.Machine != "A100" {
			t.Fatalf("unexpected machine %s", o.Machine)
		}
	}

	// Snapshot is idempotent: re-listing must not duplicate offers.
	rec = get(t, e.h, "/api/v2/supply/offers", planner)
	if rec.Code != http.StatusOK {
		t.Fatalf("offers: %d", rec.Code)
	}
	var all struct {
		Items []domain.Offer `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &all)
	if len(all.Items) != 4 {
		t.Fatalf("expected 4 unique offers after snapshot, got %d", len(all.Items))
	}
	seen := map[string]bool{}
	for _, o := range all.Items {
		key := offerRef(o.Provider, o.ExternalID)
		if seen[key] {
			t.Fatalf("duplicate offer snapshot %s", key)
		}
		seen[key] = true
	}
}

func TestDemandSubmitIdempotencyAndConflict(t *testing.T) {
	e := newEnv(t, compute.Config{
		Catalog:   testCatalog(),
		Certified: map[string]bool{"A100": true, "H800": true},
		BatchPlan: map[string][]int{"mock:a100-n1": {40, 40, 20}},
	})
	planner := signToken(t, e.mgr, plannerID, "planner", domain.RoleEnterpriseAdmin)
	body := map[string]any{"planId": "plan-1", "offerId": "mock:a100-n1", "quantity": 100, "reason": "备货"}

	rec := do(t, e.h, "POST", "/api/v2/compute-demands", planner, body, "Idempotency-Key: dk-1")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create demand: %d %s", rec.Code, rec.Body.String())
	}
	var created domain.ComputeDemand
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	if created.ID == "" || created.Status != "submitted" {
		t.Fatalf("bad demand: %s", rec.Body.String())
	}

	// Idempotent replay returns the same demand id.
	rec = do(t, e.h, "POST", "/api/v2/compute-demands", planner, body, "Idempotency-Key: dk-1")
	var replayed domain.ComputeDemand
	_ = json.Unmarshal(rec.Body.Bytes(), &replayed)
	if replayed.ID != created.ID {
		t.Fatalf("replay should return original id %s, got %s", created.ID, replayed.ID)
	}

	// Same key, different body -> 409 IDEMPOTENCY_CONFLICT.
	rec = do(t, e.h, "POST", "/api/v2/compute-demands", planner, map[string]any{"planId": "plan-1", "offerId": "mock:a100-n1", "quantity": 200, "reason": "加量"}, "Idempotency-Key: dk-1")
	if rec.Code != http.StatusConflict {
		t.Fatalf("idempotency conflict should be 409: %d %s", rec.Code, rec.Body.String())
	}
	assertErrorCode(t, rec, "IDEMPOTENCY_CONFLICT")

	// Unknown offer -> 422.
	rec = do(t, e.h, "POST", "/api/v2/compute-demands", planner, map[string]any{"planId": "p", "offerId": "mock:nope", "quantity": 10, "reason": "x"}, "Idempotency-Key: dk-2")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("unknown offer should be 422: %d %s", rec.Code, rec.Body.String())
	}
}

func TestPartialDeliveryAcceptAndRemaining(t *testing.T) {
	e := newEnv(t, compute.Config{
		Catalog:   testCatalog(),
		Certified: map[string]bool{"A100": true, "H800": true},
		BatchPlan: map[string][]int{"mock:a100-n1": {40, 40, 20}},
	})
	planner := signToken(t, e.mgr, plannerID, "planner", domain.RoleEnterpriseAdmin)

	rec := do(t, e.h, "POST", "/api/v2/compute-demands", planner, map[string]any{"planId": "plan-1", "offerId": "mock:a100-n1", "quantity": 100, "reason": "部分交付"}, "Idempotency-Key: dk")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	var demand domain.ComputeDemand
	_ = json.Unmarshal(rec.Body.Bytes(), &demand)

	// Fetch detail with deliveries.
	rec = get(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	if rec.Code != http.StatusOK {
		t.Fatalf("detail: %d %s", rec.Code, rec.Body.String())
	}
	var detail struct {
		Demand     domain.ComputeDemand `json:"demand"`
		Deliveries []domain.Delivery    `json:"deliveries"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if len(detail.Deliveries) != 3 {
		t.Fatalf("expected 3 partial batches, got %d", len(detail.Deliveries))
	}
	totals := []int{40, 40, 20}
	for i, d := range detail.Deliveries {
		if d.TotalCards != totals[i] {
			t.Fatalf("batch %d totalCards = %d, want %d", i, d.TotalCards, totals[i])
		}
	}

	// Accept batch 1 -> remaining 60, demand partiallyDelivered.
	rec = do(t, e.h, "POST", "/api/v2/deliveries/"+detail.Deliveries[0].ID+"/accept", planner,
		map[string]any{"acceptedCards": 40, "inspection": "首轮验收"},
		"Idempotency-Key: ak-1", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("accept: %d %s", rec.Code, rec.Body.String())
	}
	var acc1 struct {
		Delivery       domain.Delivery `json:"delivery"`
		RemainingCards int             `json:"remainingCards"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &acc1)
	if acc1.RemainingCards != 60 || acc1.Delivery.AcceptedCards != 40 || acc1.Delivery.Status != "accepted" {
		t.Fatalf("accept1 wrong: %s", rec.Body.String())
	}

	// Stale If-Match on batch 2 -> 409.
	rec = do(t, e.h, "POST", "/api/v2/deliveries/"+detail.Deliveries[1].ID+"/accept", planner,
		map[string]any{"acceptedCards": 40, "inspection": "二轮验收"},
		"Idempotency-Key: ak-2", "If-Match: \"99\"")
	if rec.Code != http.StatusConflict {
		t.Fatalf("stale if-match should be 409: %d %s", rec.Code, rec.Body.String())
	}
	assertErrorCode(t, rec, "REVISION_CONFLICT")

	// Accept batch 2 -> remaining 20.
	rec = do(t, e.h, "POST", "/api/v2/deliveries/"+detail.Deliveries[1].ID+"/accept", planner,
		map[string]any{"acceptedCards": 40, "inspection": "二轮验收"},
		"Idempotency-Key: ak-2b", "If-Match: \"1\"")
	var acc2 struct {
		Delivery       domain.Delivery `json:"delivery"`
		RemainingCards int             `json:"remainingCards"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &acc2)
	if acc2.RemainingCards != 20 {
		t.Fatalf("accept2 remaining = %d, want 20", acc2.RemainingCards)
	}

	// Accept batch 3 -> remaining 0, fulfilled.
	rec = do(t, e.h, "POST", "/api/v2/deliveries/"+detail.Deliveries[2].ID+"/accept", planner,
		map[string]any{"acceptedCards": 20, "inspection": "末轮验收"},
		"Idempotency-Key: ak-3", "If-Match: \"1\"")
	var acc3 struct {
		Delivery       domain.Delivery `json:"delivery"`
		RemainingCards int             `json:"remainingCards"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &acc3)
	if acc3.RemainingCards != 0 {
		t.Fatalf("accept3 remaining = %d, want 0", acc3.RemainingCards)
	}

	rec = get(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if detail.Demand.Status != "fulfilled" {
		t.Fatalf("demand should be fulfilled, got %q", detail.Demand.Status)
	}
}

func TestAlternativeBoundary(t *testing.T) {
	e := newEnv(t, compute.Config{
		Catalog:      testCatalog(),
		Certified:    map[string]bool{"A100": true, "H800": true},
		OutOfStock:   map[string]bool{"mock:a100-n1": true},
		Alternatives: map[string][]string{"mock:a100-n1": {"mock:b200-trial"}},
	})
	planner := signToken(t, e.mgr, plannerID, "planner", domain.RoleEnterpriseAdmin)

	rec := do(t, e.h, "POST", "/api/v2/compute-demands", planner, map[string]any{"planId": "plan-1", "offerId": "mock:a100-n1", "quantity": 100, "reason": "缺货"}, "Idempotency-Key: dk")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	var demand domain.ComputeDemand
	_ = json.Unmarshal(rec.Body.Bytes(), &demand)
	if demand.Status != "draft" {
		t.Fatalf("unavailable demand should be draft, got %q", demand.Status)
	}
	if demand.OfferID != "mock:a100-n1" {
		t.Fatalf("offerId must not auto-switch, got %q", demand.OfferID)
	}
	if len(demand.Alternatives) != 1 || demand.Alternatives[0] != "mock:b200-trial" {
		t.Fatalf("alternatives not reported: %v", demand.Alternatives)
	}

	// No deliveries were created.
	rec = get(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	var detail struct {
		Deliveries []domain.Delivery `json:"deliveries"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if len(detail.Deliveries) != 0 {
		t.Fatalf("draft demand must have no deliveries, got %d", len(detail.Deliveries))
	}
}

func TestTrialCostReleaseAndCertificationRecompute(t *testing.T) {
	e := newEnv(t, compute.Config{
		Catalog:   testCatalog(),
		Certified: map[string]bool{"A100": true, "H800": true}, // B200 uncertified -> trial-only
		BatchPlan: map[string][]int{"mock:b200-trial": {100, 100}},
	})
	planner := signToken(t, e.mgr, plannerID, "planner", domain.RoleEnterpriseAdmin)

	rec := do(t, e.h, "POST", "/api/v2/compute-demands", planner, map[string]any{"planId": "trial-1", "offerId": "mock:b200-trial", "quantity": 200, "reason": "试租"}, "Idempotency-Key: dk")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create trial: %d %s", rec.Code, rec.Body.String())
	}
	var demand domain.ComputeDemand
	_ = json.Unmarshal(rec.Body.Bytes(), &demand)

	rec = get(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	var detail struct {
		Deliveries []domain.Delivery `json:"deliveries"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if len(detail.Deliveries) != 2 {
		t.Fatalf("expected 2 trial batches, got %d", len(detail.Deliveries))
	}
	dlv1, dlv2 := detail.Deliveries[0], detail.Deliveries[1]

	// Uncertified machine -> trial billing window (+24h).
	const trialBillTo = "2026-01-02T00:00:00Z"
	const rentBillTo = "2026-01-31T00:00:00Z"
	if dlv1.BillTo != trialBillTo {
		t.Fatalf("uncertified billTo = %s, want %s", dlv1.BillTo, trialBillTo)
	}

	// Accept batch 1 -> trial cost (kind=trial, 不入可售).
	rec = do(t, e.h, "POST", "/api/v2/deliveries/"+dlv1.ID+"/accept", planner,
		map[string]any{"acceptedCards": 100, "inspection": "试租验收"},
		"Idempotency-Key: ak1", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("accept1: %d %s", rec.Code, rec.Body.String())
	}
	rec = get(t, e.h, "/api/v2/deliveries/"+dlv1.ID+"/charges", planner)
	var charges struct {
		Items []domain.TrialRentCost `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &charges)
	if len(charges.Items) == 0 || charges.Items[0].Kind != "trial" {
		t.Fatalf("expected a trial charge, got %s", rec.Body.String())
	}
	if charges.Items[0].Amount != compute.MulDec("9.00", 100) || charges.Items[0].Amount != "900.00" {
		t.Fatalf("trial amount = %q, want 900.00", charges.Items[0].Amount)
	}

	// Certification recomputes the delivery window: flip B200 to certified and
	// accept batch 2; the accept handler refreshes the base window to rent (+720h).
	e.mkt.SetCertified("B200", true)
	rec = do(t, e.h, "POST", "/api/v2/deliveries/"+dlv2.ID+"/accept", planner,
		map[string]any{"acceptedCards": 100, "inspection": "认证后验收"},
		"Idempotency-Key: ak2", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("accept2: %d %s", rec.Code, rec.Body.String())
	}
	var acc2 struct {
		Delivery domain.Delivery `json:"delivery"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &acc2)
	if acc2.Delivery.BillTo != rentBillTo {
		t.Fatalf("certified billTo = %s, want %s (rent window recomputed)", acc2.Delivery.BillTo, rentBillTo)
	}

	// Release batch 2 -> receipt + final release charge, reconciled.
	rec = do(t, e.h, "POST", "/api/v2/deliveries/"+dlv2.ID+"/release", planner, map[string]string{"reason": "试租结束"}, "Idempotency-Key: rk", "If-Match: \"2\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("release: %d %s", rec.Code, rec.Body.String())
	}
	var released domain.Delivery
	_ = json.Unmarshal(rec.Body.Bytes(), &released)
	if released.Status != "released" || released.ReleaseReceipt == "" {
		t.Fatalf("release receipt missing: %s", rec.Body.String())
	}
	rec = get(t, e.h, "/api/v2/deliveries/"+dlv2.ID+"/charges", planner)
	_ = json.Unmarshal(rec.Body.Bytes(), &charges)
	foundRelease := false
	for _, c := range charges.Items {
		if c.Kind == "release" {
			foundRelease = true
			if c.Amount != "900.00" {
				t.Fatalf("release settlement = %q, want 900.00", c.Amount)
			}
		}
	}
	if !foundRelease {
		t.Fatalf("no release charge line: %s", rec.Body.String())
	}

	// TrialCostRecorded events: accept recorded a trial kind, release recorded a
	// release kind; both carry the {kind, amount, from, to} minimal payload.
	evs, err := e.st.Pending(100)
	if err != nil {
		t.Fatal(err)
	}
	sawTrial, sawRelease := false, false
	for _, it := range evs {
		if it.Event.Type != "TrialCostRecorded" {
			continue
		}
		var p map[string]any
		if err := json.Unmarshal(it.Event.Payload, &p); err != nil {
			t.Fatalf("TrialCostRecorded payload not JSON: %v", err)
		}
		for _, k := range []string{"kind", "amount", "from", "to"} {
			if _, ok := p[k]; !ok {
				t.Fatalf("TrialCostRecorded payload missing %s", k)
			}
		}
		switch p["kind"] {
		case "trial":
			sawTrial = true
		case "release":
			sawRelease = true
		}
	}
	if !sawTrial || !sawRelease {
		t.Fatalf("expected trial and release TrialCostRecorded events (trial=%v release=%v)", sawTrial, sawRelease)
	}
}

func TestForbiddenAuditAndEvents(t *testing.T) {
	e := newEnv(t, compute.Config{Catalog: testCatalog(), Certified: map[string]bool{"A100": true, "H800": true}})
	planner := signToken(t, e.mgr, plannerID, "planner", domain.RoleEnterpriseAdmin)
	stranger := signToken(t, e.mgr, strangerID, "stranger", domain.RoleEnterpriseAdmin)

	// No grant -> 403.
	rec := do(t, e.h, "POST", "/api/v2/compute-demands", stranger, map[string]any{"planId": "p", "offerId": "mock:a100-n1", "quantity": 10, "reason": "x"}, "Idempotency-Key: sk")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("stranger submit should be 403: %d %s", rec.Code, rec.Body.String())
	}
	assertErrorCode(t, rec, "FORBIDDEN")

	// No token -> 401.
	rec = get(t, e.h, "/api/v2/supply/offers", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("no token should be 401: %d", rec.Code)
	}

	// Authorized submit + accept -> audit + event committed together.
	rec = do(t, e.h, "POST", "/api/v2/compute-demands", planner, map[string]any{"planId": "p", "offerId": "mock:h800-n1", "quantity": 80, "reason": "x"}, "Idempotency-Key: ok1")
	if rec.Code != http.StatusCreated {
		t.Fatalf("submit: %d %s", rec.Code, rec.Body.String())
	}
	var demand domain.ComputeDemand
	_ = json.Unmarshal(rec.Body.Bytes(), &demand)
	rec = get(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	var detail struct {
		Deliveries []domain.Delivery `json:"deliveries"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if len(detail.Deliveries) != 1 {
		t.Fatalf("expected 1 delivery, got %d", len(detail.Deliveries))
	}
	rec = do(t, e.h, "POST", "/api/v2/deliveries/"+detail.Deliveries[0].ID+"/accept", planner,
		map[string]any{"acceptedCards": 80, "inspection": "验收"}, "Idempotency-Key: ok2", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("accept: %d %s", rec.Code, rec.Body.String())
	}

	// Audit entry recorded in the identity state.
	var audits []domain.AuditEntry
	e.st.ReadIdentity(func(is domain.IdentityState) {
		audits = append(audits, is.Audits...)
	})
	if len(audits) == 0 {
		t.Fatal("expected audits")
	}

	// DeliveryAccepted and TrialCostRecorded events emitted together, and the
	// TrialCostRecorded payload carries {kind, amount, from, to} (sensitive-field
	// guard safe: no bare input/output/key/token).
	count := func() (accepted int, cost int) {
		items, err := e.st.Pending(100)
		if err != nil {
			t.Fatal(err)
		}
		for _, it := range items {
			switch it.Event.Type {
			case "DeliveryAccepted":
				accepted++
			case "TrialCostRecorded":
				cost++
			}
		}
		return accepted, cost
	}
	accepted, costs := count()
	if accepted != 1 || costs != 1 {
		t.Fatalf("expected 1 DeliveryAccepted + 1 TrialCostRecorded, got %d + %d", accepted, costs)
	}
	items, _ := e.st.Pending(100)
	for _, it := range items {
		if it.Event.Type != "TrialCostRecorded" {
			continue
		}
		var payload map[string]any
		if err := json.Unmarshal(it.Event.Payload, &payload); err != nil {
			t.Fatalf("TrialCostRecorded payload not JSON: %v", err)
		}
		for _, k := range []string{"kind", "amount", "from", "to"} {
			if _, ok := payload[k]; !ok {
				t.Fatalf("TrialCostRecorded payload missing %s", k)
			}
		}
		if payload["kind"] != "rent" || payload["amount"] != "440.00" {
			t.Fatalf("unexpected TrialCostRecorded: %s", it.Event.Payload)
		}
	}

	// Idempotent replay must not re-run the commit callback, hence no duplicate
	// events: the same key + If-Match + body returns the stored result.
	rec = do(t, e.h, "POST", "/api/v2/deliveries/"+detail.Deliveries[0].ID+"/accept", planner,
		map[string]any{"acceptedCards": 80, "inspection": "验收"}, "Idempotency-Key: ok2", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("replay accept: %d %s", rec.Code, rec.Body.String())
	}
	if a2, c2 := count(); a2 != accepted || c2 != costs {
		t.Fatalf("idempotent replay duplicated events: %d->%d accepted, %d->%d costs", accepted, a2, costs, c2)
	}
}

func assertErrorCode(t *testing.T, rec *httptest.ResponseRecorder, want string) {
	t.Helper()
	var e struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatalf("error body not JSON: %q", rec.Body.String())
	}
	if e.Code != want {
		t.Fatalf("error code = %q, want %q (body %s)", e.Code, want, rec.Body.String())
	}
}
