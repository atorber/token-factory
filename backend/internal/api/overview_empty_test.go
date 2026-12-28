package api_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/metering"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/worker"
)

// D-B-02: empty store must render productsRanking/alerts/auditLogs as [] (never
// null) so the /overview page never throws `.map` on null.
func TestOpsOverviewReturnsArraysOnEmptyStore(t *testing.T) {
	st, err := store.OpenWithSeed("", nil, func() *store.State {
		return &store.State{
			Users: []domain.User{{
				ID:           "usr-ops-1",
				Username:     "admin",
				PasswordHash: auth.HashPassword("admin123"),
				DisplayName:  "admin",
				Role:         domain.RolePlatformAdmin,
				Status:       "active",
			}},
		}
	})
	if err != nil {
		t.Fatalf("open empty store: %v", err)
	}
	defer st.Close()

	authMgr := auth.NewManager("test-secret")
	broker := sse.NewBroker()
	comp := compute.NewMockProvider(st)
	meter := metering.NewEngine(st)
	gw := gateway.New(st, meter, broker)
	wk := worker.New(st, comp, broker, t.TempDir())
	srv := api.NewServer(st, authMgr, comp, meter, gw, wk, broker, "")
	h := srv.Routes()

	token := login(t, h, "admin", "admin123")
	rec := doJSON(t, h, http.MethodGet, "/api/v1/ops/overview", token, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("ops overview: %d %s", rec.Code, rec.Body.String())
	}

	var out struct {
		ProductsRanking json.RawMessage `json:"productsRanking"`
		Alerts          json.RawMessage `json:"alerts"`
		AuditLogs       json.RawMessage `json:"auditLogs"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode overview: %v", err)
	}
	// All three collections must serialize as JSON arrays (never null). products and
	// alerts are empty on an empty store; auditLogs legitimately carries the login
	// entry recorded above, so only assert it is an array.
	assertArray := func(name, raw string) {
		if raw == "" || raw == "null" {
			t.Fatalf("%s must serialize as [] (not null): %s", name, raw)
		}
		var arr []json.RawMessage
		if err := json.Unmarshal([]byte(raw), &arr); err != nil {
			t.Fatalf("%s must be a JSON array: %v (%s)", name, err, raw)
		}
	}
	assertArray("productsRanking", string(out.ProductsRanking))
	assertArray("alerts", string(out.Alerts))
	assertArray("auditLogs", string(out.AuditLogs))

	var products []json.RawMessage
	_ = json.Unmarshal(out.ProductsRanking, &products)
	if len(products) != 0 {
		t.Fatalf("productsRanking must be empty on empty store, got %s", string(out.ProductsRanking))
	}
	var alerts []json.RawMessage
	_ = json.Unmarshal(out.Alerts, &alerts)
	if len(alerts) != 0 {
		t.Fatalf("alerts must be empty on empty store, got %s", string(out.Alerts))
	}
}