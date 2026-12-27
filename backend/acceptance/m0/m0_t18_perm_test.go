//go:build m0

package m0

import (
	"net/http"
	"testing"
)

// TestT18 covers M0 permission base per the architecture-review scope adjustment:
// M0 only verifies price.publish authorization+audit and that an unauthorized
// discount.submit is rejected with no approval task. Actual scheduled price
// effect and discount execution are deferred to M3.
//
// The contract actions (price.publish / discount.submit) do not exist in the
// frozen baseline (no price-publish authorization endpoint, no discount endpoint,
// no approval-task entity), so those sub-tests are pending. The legacy ops-only
// price write control is asserted here as the present-day authorization slice.
func TestT18(t *testing.T) {
	t.Run("legacy_price_write_is_ops_only", func(t *testing.T) {
		h := newTestServer(t, t.TempDir())
		ops := login(t, h, "admin", "admin123")
		ent := login(t, h, "guosen", "guosen123")

		body := map[string]any{
			"productId": "sku-general", "inPrice": 1.2, "outPrice": 3.6,
			"cachedPrice": 0.3, "effectiveFrom": "2026-12-27", "reason": "M0 权限底座",
		}
		if rec := doJSON(t, h, http.MethodPost, "/api/v1/catalog/pricing/adjust", ops, body); rec.Code != http.StatusCreated {
			t.Errorf("authorized ops price write expected 201, got %d", rec.Code)
		}
		if rec := doJSON(t, h, http.MethodPost, "/api/v1/catalog/pricing/adjust", ent, body); rec.Code != http.StatusForbidden {
			t.Errorf("enterprise role price write expected 403, got %d", rec.Code)
		}
	})

	t.Run("price_publish_authorized_and_audited", pendingSkip("pending A/commerce: price.publish authorization + audit not implemented"))
	t.Run("discount_submit_rejected", pendingSkip("pending A/commerce: discount.submit action not implemented; no discount endpoint"))
	t.Run("no_approval_task_created", pendingSkip("pending: no approval-task entity; M0 must not create one"))
}
