//go:build m1

package m1

// M1 write-path cross-cutting acceptance: 权限拒绝 403、跨边界隔离、
// Idempotency-Key/If-Match、审计与事件同提交、payload 敏感字段守卫、
// 幂等重放当前权限。

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/quality"
)

func setGrantRevoked(t *testing.T, e *m1env, subject, action string, revoked bool) {
	t.Helper()
	if _, err := e.st.Commit(context.Background(),
		platform.Operation{Scope: "qa:m1:revoke:" + subject + ":" + action, Key: "revoke", PayloadDigest: "revoke-" + revokedString(revoked)},
		func(tx platform.Tx) (platform.Result, error) {
			ids := tx.Identity()
			for i := range ids.Grants {
				if ids.Grants[i].Subject == subject && ids.Grants[i].Action == action {
					ids.Grants[i].Revoked = revoked
				}
			}
			return platform.Result{Status: http.StatusOK, Body: json.RawMessage(`{"ok":true}`)}, nil
		}); err != nil {
		t.Fatal(err)
	}
}

func revokedString(b bool) string {
	if b {
		return "1"
	}
	return "0"
}

// TEST WRITE-PATH AUTH / ISOLATION
func TestWritePathAuthzIsolation(t *testing.T) {
	e := newM1Env(t, deliveryCatalog())
	planner := e.token(t, plannerID, domain.RoleEnterpriseAdmin)
	stranger := e.token(t, strangerID, domain.RoleEnterpriseAdmin)
	limited := e.token(t, limitedID, domain.RoleEnterpriseAdmin)

	// 无授权 → 403。
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", stranger,
		map[string]any{"planId": "p", "offerId": "mock:a100-rel", "quantity": 8, "reason": "x"}, "Idempotency-Key: wp-1")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("stranger submit = %d, want 403", rec.Code)
	}
	assertErrCode(t, rec, "FORBIDDEN")
	// 未登录 → 401。
	rec = getReq(t, e.h, "/api/v2/supply/offers", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("no token = %d, want 401", rec.Code)
	}

	// 跨边界隔离：limited 只有 demand.submit（无 demand.read），可写不可读。
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", limited,
		map[string]any{"planId": "p", "offerId": "mock:a100-rel", "quantity": 8, "reason": "x"}, "Idempotency-Key: wp-2")
	if rec.Code != http.StatusCreated {
		t.Fatalf("limited submit = %d %s, want 201", rec.Code, rec.Body.String())
	}
	var demand domain.ComputeDemand
	decode(t, rec, &demand)
	rec = getReq(t, e.h, "/api/v2/compute-demands/"+demand.ID, limited)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("limited read = %d, want 403 (no demand.read)", rec.Code)
	}
	// planner 有 demand.read，可读。
	rec = getReq(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	if rec.Code != http.StatusOK {
		t.Fatalf("planner read = %d, want 200", rec.Code)
	}
}

// TEST IDEMPOTENCY + IF-MATCH
func TestWritePathIdempotencyAndConflict(t *testing.T) {
	e := newM1Env(t, deliveryCatalog())
	planner := e.token(t, plannerID, domain.RoleEnterpriseAdmin)

	body := map[string]any{"planId": "p", "offerId": "mock:a100-rel", "quantity": 8, "reason": "x"}
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", planner, body, "Idempotency-Key: wp-idem")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var first domain.ComputeDemand
	decode(t, rec, &first)

	// 同键同摘要 → 回放原结果。
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", planner, body, "Idempotency-Key: wp-idem")
	var replayed domain.ComputeDemand
	decode(t, rec, &replayed)
	if replayed.ID != first.ID {
		t.Fatalf("replay id = %s, want %s", replayed.ID, first.ID)
	}

	// 同键异内容 → 409 IDEMPOTENCY_CONFLICT。
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", planner,
		map[string]any{"planId": "p", "offerId": "mock:a100-rel", "quantity": 7, "reason": "改单"}, "Idempotency-Key: wp-idem")
	if rec.Code != http.StatusConflict {
		t.Fatalf("conflict = %d, want 409", rec.Code)
	}
	assertErrCode(t, rec, "IDEMPOTENCY_CONFLICT")

	// If-Match 过期 → 409 REVISION_CONFLICT（交付批次 revision 1 时提 If-Match "9"）。
	rec = getReq(t, e.h, "/api/v2/compute-demands/"+first.ID, planner)
	var detail struct {
		Deliveries []domain.Delivery `json:"deliveries"`
	}
	decode(t, rec, &detail)
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/deliveries/"+detail.Deliveries[0].ID+"/accept", planner,
		map[string]any{"acceptedCards": 1, "inspection": "x"}, "Idempotency-Key: wp-im", "If-Match: \"9\"")
	if rec.Code != http.StatusConflict {
		t.Fatalf("stale if-match = %d, want 409", rec.Code)
	}
	assertErrCode(t, rec, "REVISION_CONFLICT")
}

// TEST AUDIT + EVENT SAME COMMIT (HTTP)
func TestWritePathAuditEventSameCommit(t *testing.T) {
	e := newM1Env(t, deliveryCatalog())
	planner := e.token(t, plannerID, domain.RoleEnterpriseAdmin)

	rec := doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", planner,
		map[string]any{"planId": "p", "offerId": "mock:a100-rel", "quantity": 8, "reason": "x"}, "Idempotency-Key: wp-ae")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var demand domain.ComputeDemand
	decode(t, rec, &demand)
	rec = getReq(t, e.h, "/api/v2/compute-demands/"+demand.ID, planner)
	var detail struct {
		Deliveries []domain.Delivery `json:"deliveries"`
	}
	decode(t, rec, &detail)
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/deliveries/"+detail.Deliveries[0].ID+"/accept", planner,
		map[string]any{"acceptedCards": 8, "inspection": "验收"}, "Idempotency-Key: wp-ae-a", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("accept = %d %s", rec.Code, rec.Body.String())
	}

	if evs := e.pendingEvents(t, "DeliveryAccepted"); len(evs) == 0 {
		t.Fatal("DeliveryAccepted event not emitted")
	}
	var sawAudit bool
	e.st.ReadIdentity(func(is domain.IdentityState) {
		for _, a := range is.Audits {
			if a.Action == "delivery.accept" {
				sawAudit = true
			}
		}
	})
	if !sawAudit {
		t.Fatal("delivery.accept audit not recorded")
	}
}

// TEST SENSITIVE-FIELD GUARD AT THE HTTP SURFACE
func TestWritePathSensitiveGuardHTTP(t *testing.T) {
	e := newM1Env(t, computeTestConfig(), func(e *m1env) {
		e.run.Set("s1", quality.ScenarioSpec{Points: []domain.FeasiblePoint{mixedPoint()}, Passed: true})
	})
	engineer := e.token(t, engineerID, domain.RoleEnterpriseAdmin)
	qa := e.token(t, qaID, domain.RoleEnterpriseAdmin)

	full := []domain.GroupSpec{{Role: "full", Machine: "A100", CardsPerReplica: 8, Replicas: 1, Precision: "fp16"}}
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/recipes", engineer, recipeBody("mdl-g", "eng-g", "fp16", "mixed", full), "Idempotency-Key: wp-rcp")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recipe: %d %s", rec.Code, rec.Body.String())
	}
	var recipe domain.RecipeVersion
	decode(t, rec, &recipe)
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/recipes/"+recipe.ID+"/baseline-runs", qa, baselineRunBody("s1", "A100", "fp16", "eng-g"), "Idempotency-Key: wp-run")
	if rec.Code != http.StatusAccepted {
		t.Fatalf("run: %d %s", rec.Code, rec.Body.String())
	}
	bl := listBaselines(t, e, qa, recipe.ID)[0]

	// publish evidence carrying the sanctioned fields must pass the guard.
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/baselines/"+bl.ID+"/publish", qa,
		map[string]any{"evidence": domain.BaselineEvidence{
			Machine: "A100", EngineDigest: "eng-g", ModelDigest: "mdl-g", Topology: "mixed",
			FeasiblePoints: []domain.FeasiblePoint{mixedPoint()},
		}, "thresholds": map[string]string{"inputTps": "1000"}, "reason": "认证"},
		"Idempotency-Key: wp-pub-ok", "If-Match: \"1\"")
	if rec.Code != http.StatusOK {
		t.Fatalf("compound threshold keys must pass guard: %d %s", rec.Code, rec.Body.String())
	}

	// A bare reserved threshold key (裸 input) is rejected up front as 422 rather
	// than tripping the commit guard (which would surface as an opaque 503).
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/baselines/"+bl.ID+"/publish", qa,
		map[string]any{"evidence": domain.BaselineEvidence{
			Machine: "A100", EngineDigest: "eng-g", ModelDigest: "mdl-g", Topology: "mixed",
			FeasiblePoints: []domain.FeasiblePoint{mixedPoint()},
		}, "thresholds": map[string]string{"input": "leak"}, "reason": "认证"},
		"Idempotency-Key: wp-pub-bad", "If-Match: \"2\"")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("bare reserved threshold key should be 422: %d %s", rec.Code, rec.Body.String())
	}
	assertErrCode(t, rec, "INVALID_ARGUMENT")
}

// TEST IDEMPOTENT REPLAY RE-AUTH (幂等重放当前权限)
func TestWritePathReplayReauth(t *testing.T) {
	e := newM1Env(t, deliveryCatalog())
	planner := e.token(t, plannerID, domain.RoleEnterpriseAdmin)

	body := map[string]any{"planId": "p", "offerId": "mock:a100-rel", "quantity": 8, "reason": "x"}
	rec := doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", planner, body, "Idempotency-Key: wp-reauth")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}

	// 撤销 demand.submit 后，同键重放按当前权限重新鉴权 → 403。
	setGrantRevoked(t, e, plannerID, "demand.submit", true)
	rec = doReq(t, e.h, http.MethodPost, "/api/v2/compute-demands", planner, body, "Idempotency-Key: wp-reauth")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("replay after revoke = %d, want 403", rec.Code)
	}
}
