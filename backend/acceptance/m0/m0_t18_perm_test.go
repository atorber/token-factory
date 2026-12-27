//go:build m0

package m0

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"token-factory/internal/domain"
)

// TestT18 covers the M0 permission base (architecture-review scoped):
// price.publish authorization + audit trail on the real price write route,
// discount.submit rejected/authorized with audit and no approval task.
// Scheduled price effect and discount execution are deferred to M3.
func TestT18(t *testing.T) {
	t.Run("price_publish_authorized_and_audited", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		s.createMember(t, admin, "qa-commerce", "dept-default", true)
		s.createGrant(t, admin, grantSpec{Subject: "qa-commerce", Department: "dept-default",
			Role: "commerce", Action: "price.publish", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID},
			Fields: nil, Reason: "商品运营发布价格"})

		// Authorizer: granted subject passes, unknown subject is refused.
		if err := s.svc.Authorize(context.Background(), "qa-commerce", "price.publish",
			domain.Scope{FactoryID: domain.DefaultFactoryID}, nil); err != nil {
			t.Fatalf("price.publish should be authorized: %v", err)
		}
		if err := s.svc.Authorize(context.Background(), "qa-unknown-publisher", "price.publish",
			domain.Scope{FactoryID: domain.DefaultFactoryID}, nil); err == nil {
			t.Error("unauthorized price.publish must be forbidden")
		}

		// Real price write route: authorized subject (ops-role token so legacy
		// requireOps passes) publishes; unauthorized subject is refused by policy.
		body := map[string]any{
			"productId": "sku-general", "inPrice": 1.2, "outPrice": 3.6,
			"cachedPrice": 0.3, "effectiveFrom": "2026-12-27", "reason": "M0 权限底座",
		}
		authorizedTok := s.token(t, "qa-commerce", domain.RoleOpsOperator, "")
		rec := doJSONH(t, s.h, http.MethodPost, "/api/v1/catalog/pricing/adjust", authorizedTok, body,
			map[string]string{"X-Trace-Id": "tr-qa-price-1"})
		if rec.Code != http.StatusCreated {
			t.Fatalf("authorized price publish expected 201, got %d %s", rec.Code, rec.Body.String())
		}
		unauthTok := s.token(t, "qa-no-publish", domain.RoleOpsOperator, "")
		if rec := doJSON(t, s.h, http.MethodPost, "/api/v1/catalog/pricing/adjust", unauthTok, body); rec.Code != http.StatusForbidden {
			t.Errorf("unauthorized price publish expected 403, got %d %s", rec.Code, rec.Body.String())
		}

		// Identity audit trail records price.publish with actor/reason/before/after/traceId.
		audits := s.listAudits(t, admin, "actorId=qa-commerce")
		found := false
		for _, a := range audits {
			if a.Action == "price.publish" && a.ActorID == "qa-commerce" && a.TraceID == "tr-qa-price-1" && a.TargetID == "sku-general" {
				found = true
				if a.Reason != "M0 权限底座" || len(a.Before) == 0 || len(a.After) == 0 {
					t.Errorf("price.publish audit incomplete: %+v", a)
				}
			}
		}
		if !found {
			t.Error("price.publish audit entry missing")
		}
	})

	t.Run("discount_submit_rejected", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		disc := map[string]any{"tenantId": "t-gx", "projectId": "p1", "reason": "申请折扣"}

		// Unauthorized subject cannot submit a discount.
		noTok := s.token(t, "qa-no-sales", domain.RoleEnterpriseAdmin, "t-gx")
		rec := doJSONH(t, s.h, http.MethodPost, "/api/v1/pricing/discounts", noTok, disc,
			map[string]string{"X-Trace-Id": "tr-qa-disc-deny"})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("unauthorized discount.submit should be 403, got %d %s", rec.Code, rec.Body.String())
		}
		// Denied attempt is audited; no approval task is created.
		deniedAudited := false
		for _, a := range s.listAudits(t, admin, "actorId=qa-no-sales") {
			if a.Action == "discount.submit" && a.TraceID == "tr-qa-disc-deny" {
				deniedAudited = true
				after := string(a.After)
				if !strings.Contains(after, `"decision":"denied"`) || !strings.Contains(after, `"approvalTask":false`) {
					t.Errorf("denied discount audit malformed: %s", after)
				}
			}
		}
		if !deniedAudited {
			t.Error("denied discount.submit not audited")
		}

		// Role that cannot be granted discount.submit is rejected at grant creation.
		badGrant := doJSONH(t, s.h, http.MethodPost, "/api/v2/role-grants", admin, map[string]any{
			"subject": "qa-no-sales", "department": "dept-default", "role": "developer",
			"action": "discount.submit", "effect": "allow", "fields": []string{},
			"scope": domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"}, "reason": "越权折扣",
		}, map[string]string{"Idempotency-Key": s.nextIdem("baddiscount")})
		if badGrant.Code != http.StatusUnprocessableEntity {
			t.Errorf("developer role must not be granted discount.submit, got %d %s", badGrant.Code, badGrant.Body.String())
		}

		// Scoped sales grant is authorized within its tenant and refused outside it.
		s.createMember(t, admin, "qa-sales-gx", "dept-default", true)
		s.createGrant(t, admin, grantSpec{Subject: "qa-sales-gx", Department: "dept-default", Role: "sales",
			Action: "discount.submit", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID, TenantID: "t-gx"},
			Fields: nil, Reason: "折扣提交"})
		salesTok := s.token(t, "qa-sales-gx", domain.RoleEnterpriseAdmin, "t-gx")
		okRec := doJSONH(t, s.h, http.MethodPost, "/api/v1/pricing/discounts", salesTok, disc,
			map[string]string{"X-Trace-Id": "tr-qa-disc-allow"})
		if okRec.Code != http.StatusOK {
			t.Fatalf("in-scope discount.submit should be 200, got %d %s", okRec.Code, okRec.Body.String())
		}
		out := decodeMap(t, okRec)
		if v, ok := out["approvalTask"].(bool); !ok || v {
			t.Errorf("M0 must not create an approval task: %v", out)
		}
		if out["execution"] != "deferred-m3" {
			t.Errorf("discount execution must be deferred to M3: %v", out)
		}
		authorizedAudited := false
		for _, a := range s.listAudits(t, admin, "actorId=qa-sales-gx") {
			if a.Action == "discount.submit" && a.TraceID == "tr-qa-disc-allow" {
				authorizedAudited = true
				after := string(a.After)
				if !strings.Contains(after, `"decision":"authorized"`) || !strings.Contains(after, `"approvalTask":false`) {
					t.Errorf("authorized discount audit malformed: %s", after)
				}
			}
		}
		if !authorizedAudited {
			t.Error("authorized discount.submit not audited")
		}
		// Out-of-scope tenant is rejected.
		outScope := map[string]any{"tenantId": "t-cmb", "reason": "跨租户折扣"}
		if rec := doJSON(t, s.h, http.MethodPost, "/api/v1/pricing/discounts", salesTok, outScope); rec.Code != http.StatusForbidden {
			t.Errorf("out-of-scope discount.submit must be 403, got %d", rec.Code)
		}
	})

	t.Run("no_approval_task_created", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		disc := map[string]any{"tenantId": "t-gx", "reason": "无审批任务"}
		s.createMember(t, admin, "qa-nosales", "dept-default", true)
		noTok := s.token(t, "qa-nosales", domain.RoleEnterpriseAdmin, "t-gx")
		if rec := doJSON(t, s.h, http.MethodPost, "/api/v1/pricing/discounts", noTok, disc); rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403, got %d", rec.Code)
		}
		if rec := doJSON(t, s.h, http.MethodPost, "/api/v2/approvals", admin, map[string]any{"reason": "x"}); rec.Code == http.StatusOK || rec.Code == http.StatusCreated {
			t.Errorf("no approval task API may exist in M0, got %d", rec.Code)
		}
		// No approval-type event was enqueued in the outbox.
		pending, err := s.st.Pending(500)
		if err != nil {
			t.Fatalf("pending: %v", err)
		}
		for _, item := range pending {
			lt := strings.ToLower(item.Event.Type)
			if strings.Contains(lt, "approv") || strings.Contains(lt, "task") {
				t.Errorf("unexpected approval task event: %s", item.Event.Type)
			}
		}
		// Identity audit explicitly records approvalTask=false.
		found := false
		for _, a := range s.listAudits(t, admin, "actorId=qa-nosales") {
			if a.Action == "discount.submit" {
				found = true
				if strings.Contains(string(a.After), `"approvalTask":true`) {
					t.Errorf("audit says approval task created: %s", a.After)
				}
			}
		}
		if !found {
			t.Error("discount.submit decision not audited")
		}
	})

	t.Run("self_privilege_escalation_rejected", func(t *testing.T) {
		s := newM0Stack(t, false)
		admin := s.adminToken(t)
		// Grantor holds only grant.manage; it must not grant itself an action it lacks.
		s.createMember(t, admin, "qa-grantor", "dept-default", true)
		s.createGrant(t, admin, grantSpec{Subject: "qa-grantor", Department: "dept-default", Role: "admin",
			Action: "grant.manage", Scope: domain.Scope{FactoryID: domain.DefaultFactoryID}, Fields: nil, Reason: "授权管理"})
		tok := s.token(t, "qa-grantor", domain.RoleOpsOperator, "")
		rec := doJSONH(t, s.h, http.MethodPost, "/api/v2/role-grants", tok, map[string]any{
			"subject": "qa-grantor", "department": "dept-default", "role": "commerce",
			"action": "price.publish", "effect": "allow", "fields": []string{},
			"scope": domain.Scope{FactoryID: domain.DefaultFactoryID}, "reason": "自行提权",
		}, map[string]string{"Idempotency-Key": s.nextIdem("selfgrant")})
		if rec.Code != http.StatusForbidden {
			t.Errorf("self privilege escalation must be rejected, got %d %s", rec.Code, rec.Body.String())
		}
		// Confirm the grantor still cannot publish prices.
		if err := s.svc.Authorize(context.Background(), "qa-grantor", "price.publish",
			domain.Scope{FactoryID: domain.DefaultFactoryID}, nil); err == nil {
			t.Error("grantor must not hold price.publish after rejected self-grant")
		}
	})

	t.Run("legacy_price_write_is_ops_only", func(t *testing.T) {
		s := newM0Stack(t, false)
		body := map[string]any{
			"productId": "sku-general", "inPrice": 1.2, "outPrice": 3.6,
			"cachedPrice": 0.3, "effectiveFrom": "2026-12-27", "reason": "M0 权限底座",
		}
		if rec := doJSON(t, s.h, http.MethodPost, "/api/v1/catalog/pricing/adjust", s.adminToken(t), body); rec.Code != http.StatusCreated {
			t.Errorf("authorized ops price write expected 201, got %d %s", rec.Code, rec.Body.String())
		}
		if rec := doJSON(t, s.h, http.MethodPost, "/api/v1/catalog/pricing/adjust", s.guosenToken(t), body); rec.Code != http.StatusForbidden {
			t.Errorf("enterprise role price write expected 403, got %d", rec.Code)
		}
	})
}
