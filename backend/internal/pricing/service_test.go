package pricing

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type fakeAuthz struct{ allow map[string]bool }

func (f *fakeAuthz) Authorize(_ context.Context, subject, action string, _ domain.Scope, _ []string) error {
	if f.allow[subject+"/"+action] {
		return nil
	}
	return errors.New("forbidden")
}

func fixedClock() time.Time { return time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC) }

func pricingHarness(t *testing.T, allowed map[string]bool) (*Service, *store.Store, http.Handler) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	authz := &fakeAuthz{allow: allowed}
	svc := New(st, authz,
		WithSubjectResolver(func(r *http.Request) (string, bool) {
			s := r.Header.Get("X-Subject")
			return s, s != ""
		}),
		WithClock(fixedClock),
	)
	mux := http.NewServeMux()
	svc.Register(mux)
	return svc, st, mux
}

func do(t *testing.T, h http.Handler, method, path, subject, idem string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	if subject != "" {
		req.Header.Set("X-Subject", subject)
	}
	if idem != "" {
		req.Header.Set("Idempotency-Key", idem)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func seedM3(t *testing.T, st *store.Store, fn func(*domain.M3State)) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error { fn(&s.M3); return nil }); err != nil {
		t.Fatalf("seed M3: %v", err)
	}
}

func pendingEvents(st *store.Store) []string {
	evs, _ := st.Pending(200)
	var types []string
	for _, e := range evs {
		types = append(types, e.Event.Type)
	}
	return types
}

func TestDiscountSubmitAuthorized(t *testing.T) {
	svc, st, h := pricingHarness(t, map[string]bool{"sales1/discount.submit": true})
	_ = svc
	rec := do(t, h, "POST", "/api/v2/discounts", "sales1", "idem-1", map[string]any{
		"serviceItemId": "si-1", "discount": "0.8", "reason": "sales",
	})
	if rec.Code != 200 {
		t.Fatalf("discount submit = %d (%s)", rec.Code, rec.Body.String())
	}
	var got domain.DiscountAuthorization
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if got.Discount != "0.8" || got.Status != "active" {
		t.Fatalf("discount = %+v", got)
	}
	types := pendingEvents(st)
	if !contains(types, "DiscountAuthorized") {
		t.Fatalf("DiscountAuthorized event missing: %v", types)
	}
}

func TestDiscountSubmitUnauthorizedNoAudit(t *testing.T) {
	_, st, h := pricingHarness(t, map[string]bool{})
	rec := do(t, h, "POST", "/api/v2/discounts", "nobody", "idem-1", map[string]any{
		"serviceItemId": "si-1", "discount": "0.8", "reason": "x",
	})
	if rec.Code != 403 {
		t.Fatalf("unauthorized discount = %d, want 403", rec.Code)
	}
	if types := pendingEvents(st); len(types) != 0 {
		t.Fatalf("unauthorized discount must not emit events: %v", types)
	}
	var audits int
	st.Read(func(s *store.State) { audits = len(s.Identity.Audits) })
	if audits != 0 {
		t.Fatalf("unauthorized discount must not audit: %d audits", audits)
	}
}

func TestPublishEmptyBandBlocked(t *testing.T) {
	_, st, h := pricingHarness(t, map[string]bool{"ops1/price.publish": true})
	seedM3(t, st, func(m *domain.M3State) {
		m.PriceCalendars = []domain.PriceCalendar{{
			Metadata: metadataOf("cal-1", 1, "u", fixedClock().Format(time.RFC3339)),
			Version:  "v1", Timezone: "UTC", WeeklyTemplate: map[string]string{"1": "missing-band"}, Status: "draft",
		}}
	})
	rec := do(t, h, "POST", "/api/v2/prices/publish", "ops1", "idem-1", map[string]any{
		"priceCalendarId": "cal-1", "reason": "publish",
	})
	if rec.Code != 409 {
		t.Fatalf("empty-band publish = %d, want 409 (%s)", rec.Code, rec.Body.String())
	}
}

func TestPublishValidCalendar(t *testing.T) {
	_, st, h := pricingHarness(t, map[string]bool{"ops1/price.publish": true})
	seedM3(t, st, func(m *domain.M3State) {
		m.TimeBands = []domain.TimeBand{{Metadata: metadataOf("tb-1", 1, "u", ""), CalendarID: "cal-1", Code: "valley", StartHHMM: "0000", EndHHMM: "2359", Factor: "0.5"}}
		m.PriceCalendars = []domain.PriceCalendar{{
			Metadata: metadataOf("cal-1", 1, "u", ""), Version: "v1", Timezone: "UTC",
			WeeklyTemplate: map[string]string{"0": "valley", "1": "valley", "2": "valley", "3": "valley", "4": "valley", "5": "valley", "6": "valley"},
			Status:         "draft",
		}}
	})
	rec := do(t, h, "POST", "/api/v2/prices/publish", "ops1", "idem-1", map[string]any{
		"priceCalendarId": "cal-1", "reason": "publish",
	})
	if rec.Code != 200 {
		t.Fatalf("publish = %d (%s)", rec.Code, rec.Body.String())
	}
	types := pendingEvents(st)
	if !contains(types, "PriceCalendarPublished") {
		t.Fatalf("PriceCalendarPublished missing: %v", types)
	}
	// version immutable: original draft still present, new active appended.
	var drafts, active int
	st.Read(func(s *store.State) {
		for _, c := range s.M3.PriceCalendars {
			if c.Status == "draft" {
				drafts++
			}
			if c.Status == "active" {
				active++
			}
		}
	})
	if drafts != 1 || active != 1 {
		t.Fatalf("version immutability: draft=%d active=%d", drafts, active)
	}
}

func TestWinningDiscountOrder(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()
	svc := New(st, &fakeAuthz{}, WithClock(fixedClock))
	seedM3(t, st, func(m *domain.M3State) {
		m.DiscountAuths = []domain.DiscountAuthorization{
			{Metadata: metadataOf("d1", 1, "u", ""), ServiceItemID: "si-1", Discount: "0.9", Status: "active"},
			{Metadata: metadataOf("d2", 1, "u", ""), ServiceItemID: "si-1", ContractID: "ct-1", Discount: "0.8", Status: "active"},
			{Metadata: metadataOf("d3", 1, "u", ""), ServiceItemID: "si-1", ContractID: "ct-1", CustomerID: "cu-1", Discount: "0.7", Status: "active"},
		}
	})
	// customer-specific wins (服务项→合同→客户)。
	got := svc.winningDiscount(platform.PricingInput{ServiceItemID: "si-1", ContractID: "ct-1", CustomerID: "cu-1"}, fixedClock().Format(time.RFC3339))
	if got != "0.7" {
		t.Fatalf("winning discount = %s, want 0.7", got)
	}
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}
