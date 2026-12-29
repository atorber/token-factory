//go:build b

package b

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"token-factory/internal/inventory"
)

// V21-01: 新建中心、工厂，重复提交及中途落盘失败 → 成功一次仅一池一份初始授权，
// 失败无孤儿对象.
func TestV21_01_CenterFactoryIdempotentNoOrphan(t *testing.T) {
	s := newStack(t, nil)
	const admin = "u-admin"
	grantCenterAdmin(s.authz, admin)

	// 1) Register centre -> draft (unverified only draft).
	rec := s.do(t, http.MethodPost, "/api/v2/compute-centers", admin, "center-1", map[string]any{
		"code": "hz-01", "region": "hangzhou", "zone": "hz-a", "timezone": "Asia/Shanghai",
		"failureDomains": []string{"az-a"}, "providerRef": "mock://p", "networkProfileRef": "net-a", "reason": "登记中心",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("register center: %d %s", rec.Code, rec.Body.String())
	}
	var center inventory.Center
	decode(t, rec, &center)
	if center.Status != inventory.CenterDraft || center.ConnectionVerified {
		t.Fatalf("new centre must be draft/unverified: %+v", center)
	}
	// Duplicate code conflicts.
	rec = s.do(t, http.MethodPost, "/api/v2/compute-centers", admin, "center-2", map[string]any{"code": "hz-01"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate code should conflict: %d %s", rec.Code, rec.Body.String())
	}
	// 2) Validate -> active.
	rec = s.do(t, http.MethodPost, "/api/v2/compute-centers/"+center.ID+"/validate", admin, "validate-1", map[string]any{"verified": true, "reason": "连接已验证"})
	if rec.Code != http.StatusOK {
		t.Fatalf("validate: %d %s", rec.Code, rec.Body.String())
	}
	decode(t, rec, &center)
	if center.Status != inventory.CenterActive {
		t.Fatalf("validated centre must be active: %s", center.Status)
	}

	// 3) Create factory + unique pool + first admin grant in one transaction.
	body := map[string]any{"name": "杭州一厂", "centerId": center.ID, "ownerId": "u-owner", "timezone": "Asia/Shanghai", "reason": "建厂"}
	rec = s.do(t, http.MethodPost, "/api/v2/compute-factories", admin, "factory-1", body)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create factory: %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Factory inventory.Factory `json:"factory"`
		Pool    inventory.Pool    `json:"pool"`
	}
	decode(t, rec, &created)
	if created.Factory.ID == "" || created.Pool.FactoryID != created.Factory.ID || created.Pool.ID == "" {
		t.Fatalf("factory/pool not created atomically: %+v", created)
	}
	assertCounts := func(wantFactories, wantPools, wantGrants int) {
		t.Helper()
		s.store.Read(func(st *inventory.State) {
			if len(st.Factories) != wantFactories || len(st.Pools) != wantPools || len(st.FactoryGrants) != wantGrants {
				t.Errorf("want %d/%d/%d, got %d/%d/%d", wantFactories, wantPools, wantGrants,
					len(st.Factories), len(st.Pools), len(st.FactoryGrants))
			}
		})
	}
	assertCounts(1, 1, 1)

	// 4) Idempotent replay (same key+body) -> same factory, still one pool/grant.
	rec = s.do(t, http.MethodPost, "/api/v2/compute-factories", admin, "factory-1", body)
	if rec.Code != http.StatusCreated {
		t.Fatalf("replay: %d %s", rec.Code, rec.Body.String())
	}
	var replayed struct {
		Factory inventory.Factory `json:"factory"`
	}
	decode(t, rec, &replayed)
	if replayed.Factory.ID != created.Factory.ID {
		t.Fatalf("replay returned different factory: %s vs %s", replayed.Factory.ID, created.Factory.ID)
	}
	assertCounts(1, 1, 1)

	// 5) Same key, different params -> 409 IDEMPOTENCY_CONFLICT.
	other := map[string]any{"name": "杭州二厂", "centerId": center.ID, "ownerId": "u-owner"}
	rec = s.do(t, http.MethodPost, "/api/v2/compute-factories", admin, "factory-1", other)
	if rec.Code != http.StatusConflict || codeOf(t, rec) != inventory.CodeIdempotencyConflict {
		t.Fatalf("same key different body should conflict: %d %s", rec.Code, rec.Body.String())
	}
	assertCounts(1, 1, 1)

	// 6) Mid-write fault -> failure, NO orphan objects.
	s.store.SetFaultHook(func(stage string) error {
		if stage == inventory.StageBeforeAppend {
			return inventory.ErrWriteFault
		}
		return nil
	})
	faultBody := map[string]any{"name": "故障厂", "centerId": center.ID, "ownerId": "u-owner"}
	rec = s.do(t, http.MethodPost, "/api/v2/compute-factories", admin, "factory-fault", faultBody)
	if rec.Code < 500 {
		t.Fatalf("faulted write should fail with 5xx: %d %s", rec.Code, rec.Body.String())
	}
	assertCounts(1, 1, 1)
	s.store.SetFaultHook(nil)
	// Retry after fault with a fresh key succeeds.
	rec = s.do(t, http.MethodPost, "/api/v2/compute-factories", admin, "factory-retry", faultBody)
	if rec.Code != http.StatusCreated {
		t.Fatalf("retry after fault: %d %s", rec.Code, rec.Body.String())
	}
	assertCounts(2, 2, 2)

	// 7) Archive centre with an active factory is blocked.
	rec = s.do(t, http.MethodPost, "/api/v2/compute-centers/"+center.ID+"/archive", admin, "archive-1", map[string]any{"reason": "归档"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("archive with active factory must be blocked: %d %s", rec.Code, rec.Body.String())
	}

	// 8) factory-default is historical only: no inferred physical location.
	if legacy := s.svc.LegacyFactory(); legacy.CenterID != "" || !legacy.Legacy {
		t.Fatalf("factory-default must stay unbound/legacy: %+v", legacy)
	}
}

// V21-02 (B part): 跨中心绑定、跨厂查询、权限撤销后重放 → 未授权拒绝，汇总/导出/
// 任务/订阅不泄露.
func TestV21_02_B_CrossCenterCrossFactoryRevocation(t *testing.T) {
	s := newStack(t, inventory.SeedR24())
	const admin, ops, r24 = "u-admin", "u-ops", "u-r24"
	grantCenterAdmin(s.authz, admin)
	grantFactoryOps(s.authz, r24, inventory.FixtureFactoryID)
	s.authz.Allow(ops, "factory.bind", nilScope())

	// Cross-centre bind of an already-attributed factory -> conflict (no copy).
	rec := s.do(t, http.MethodPost, "/api/v2/compute-centers/"+inventory.FixtureOtherCenterID+"/bind-factory", admin, "bind-x", map[string]any{
		"factoryId": inventory.FixtureFactoryID, "reason": "跨中心绑定",
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("cross-center bind must conflict: %d %s", rec.Code, rec.Body.String())
	}
	// Binding the legacy unbound factory-default succeeds (existing factory, not copied).
	rec = s.do(t, http.MethodPost, "/api/v2/compute-centers/"+inventory.FixtureCenterID+"/bind-factory", ops, "bind-legacy", map[string]any{
		"factoryId": "factory-default", "reason": "绑定存量厂",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("bind legacy factory: %d %s", rec.Code, rec.Body.String())
	}
	// Binding must not copy the factory.
	s.store.Read(func(st *inventory.State) {
		if len(st.Factories) != 3 {
			t.Errorf("bind must not copy factory, got %d", len(st.Factories))
		}
	})

	// Cross-factory query without grant -> 403 (no leak).
	rec = s.do(t, http.MethodGet, "/api/v2/nodes?factoryId="+inventory.FixtureNoPermFactoryID, r24, "", nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-factory node query must be forbidden: %d %s", rec.Code, rec.Body.String())
	}
	// Own factory query -> 200.
	rec = s.do(t, http.MethodGet, "/api/v2/nodes?factoryId="+inventory.FixtureFactoryID, r24, "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("own factory query: %d %s", rec.Code, rec.Body.String())
	}
	// Cross-factory inventory summary -> 403.
	rec = s.do(t, http.MethodGet, "/api/v2/inventory?factoryId="+inventory.FixtureNoPermFactoryID, r24, "", nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-factory inventory must be forbidden: %d %s", rec.Code, rec.Body.String())
	}
	// Revocation: replay of a previously-allowed query is denied.
	s.authz.RevokeAction(r24, "inventory.read")
	rec = s.do(t, http.MethodGet, "/api/v2/nodes?factoryId="+inventory.FixtureFactoryID, r24, "", nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("revoked query must be forbidden: %d %s", rec.Code, rec.Body.String())
	}
	rec = s.do(t, http.MethodGet, "/api/v2/inventory?factoryId="+inventory.FixtureFactoryID, r24, "", nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("revoked inventory must be forbidden: %d %s", rec.Code, rec.Body.String())
	}
	// Field-level grant: only rack visible, managementAddr hidden.
	const fops = "u-fields"
	s.authz.Allow(fops, "inventory.read", inventoryScope(inventory.FixtureFactoryID), "rack")
	rec = s.do(t, http.MethodGet, "/api/v2/nodes/node-a1", fops, "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("node detail: %d %s", rec.Code, rec.Body.String())
	}
	var detail inventory.NodeDetail
	decode(t, rec, &detail)
	if detail.Rack == nil || *detail.Rack != "A-01" {
		t.Fatalf("rack should be visible: %+v", detail.Rack)
	}
	if detail.ManagementAddr != nil {
		t.Fatalf("managementAddr must be hidden without grant: %+v", *detail.ManagementAddr)
	}
}

// V21-03: 分批交付，混入重复序列号、重复卡和差异机 → 完整节点可部分验收，异常清单
// 隔离，无重复卡.
func TestV21_03_DeliveryDuplicatesAndPartialAccept(t *testing.T) {
	s := newStack(t, inventory.SeedR24())
	const ops = "u-ops"
	grantFactoryOps(s.authz, ops, inventory.FixtureFactoryID)

	rec := s.do(t, http.MethodPost, "/api/v2/deliveries", ops, "dlv-1", map[string]any{
		"factoryId": inventory.FixtureFactoryID, "externalId": "EXT-001", "providerId": "prov-r24",
		"centerId": inventory.FixtureCenterID, "machine": "H800-8", "totalCards": 16,
		"billFrom": "2027-01-01T00:00:00Z", "billTo": "2027-12-31T00:00:00Z",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("register delivery: %d %s", rec.Code, rec.Body.String())
	}
	var dlv inventory.NodeDelivery
	decode(t, rec, &dlv)
	if !dlv.Pending {
		t.Fatal("quantity-first (no checklist) delivery must be pending")
	}

	valid1 := nodeSpec("n1", "SN-NEW-1", "H800-8", "U1", 8)
	valid2 := nodeSpec("n2", "SN-NEW-2", "H800-8", "U2", 8)
	dupSerial := nodeSpec("n3", "SN-NEW-1", "H800-8", "U3", 8)
	dupDevice := nodeSpec("n4", "SN-NEW-4", "H800-8", "U1", 8) // reuses U1-1
	divergent := nodeSpec("n5", "SN-NEW-5", "A100-8", "U5", 8)

	rec = s.do(t, http.MethodPost, "/api/v2/deliveries/"+dlv.ID+"/accept-nodes", ops, "accept-1", map[string]any{
		"nodes":  []any{valid1, valid2, dupSerial, dupDevice, divergent},
		"reason": "整机部分验收",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("accept nodes: %d %s", rec.Code, rec.Body.String())
	}
	var res inventory.AcceptResult
	decode(t, rec, &res)
	if len(res.AcceptedNodes) != 2 || res.AcceptedCards != 16 {
		t.Fatalf("want 2 accepted nodes / 16 cards, got %d / %d", len(res.AcceptedNodes), res.AcceptedCards)
	}
	kinds := map[string]int{}
	for _, e := range res.Exceptions {
		kinds[e.Kind]++
	}
	if kinds[inventory.ExceptionDuplicateSerial] == 0 || kinds[inventory.ExceptionDuplicateDevice] == 0 || kinds[inventory.ExceptionDivergentMachine] == 0 {
		t.Fatalf("expected duplicate_serial/duplicate_device/divergent_machine exceptions, got %+v", kinds)
	}
	// No duplicate cards in the store after acceptance.
	s.store.Read(func(st *inventory.State) {
		seen := map[string]int{}
		for _, d := range st.Devices {
			if d.DeviceUUID == "" {
				continue
			}
			seen[d.DeviceUUID]++
			if seen[d.DeviceUUID] > 1 {
				t.Errorf("duplicate device UUID persisted: %s", d.DeviceUUID)
			}
		}
	})
	// Partial 16/16 checklist but TotalCards=16 matched; now drive a count mismatch:
	// accept a checklist whose accepted cards != total.
	dlv2rec := s.do(t, http.MethodPost, "/api/v2/deliveries", ops, "dlv-2", map[string]any{
		"factoryId": inventory.FixtureFactoryID, "externalId": "EXT-002", "providerId": "prov-r24",
		"centerId": inventory.FixtureCenterID, "machine": "H800-8", "totalCards": 16,
	})
	if dlv2rec.Code != http.StatusCreated {
		t.Fatalf("delivery 2: %d %s", dlv2rec.Code, dlv2rec.Body.String())
	}
	var dlv2 inventory.NodeDelivery
	decode(t, dlv2rec, &dlv2)
	rec = s.do(t, http.MethodPost, "/api/v2/deliveries/"+dlv2.ID+"/accept-nodes", ops, "accept-2", map[string]any{
		"nodes":  []any{nodeSpec("m1", "SN-M-1", "H800-8", "UM1", 8)},
		"reason": "部分验收（清单与批次数量不符）",
	})
	var res2 inventory.AcceptResult
	decode(t, rec, &res2)
	if !res2.CountMismatch || !res2.Blocked {
		t.Fatalf("accepted 8 vs total 16 must flag count mismatch + block: %+v", res2)
	}
	// The discrepancy is single-listed in the exception list.
	foundMismatch := false
	for _, e := range res2.Exceptions {
		if e.Kind == inventory.ExceptionCountMismatch {
			foundMismatch = true
		}
	}
	if !foundMismatch {
		t.Fatal("count mismatch must be listed in exceptions")
	}
}

// V21-04 (B part): 计划外替代机型到货 → 未确认不替换，未认证只进试租组，认证后
// 重算交期和成本.
func TestV21_04_B_SubstituteMachine(t *testing.T) {
	var certified atomic.Bool
	s := newStack(t, inventory.SeedR24(), inventory.WithSubstituteEvidence(
		func(_ context.Context, d inventory.NodeDelivery, machine string) (inventory.SubstituteEvidence, error) {
			return inventory.SubstituteEvidence{
				OfferID: "offer-b200", QAVersion: "qa-b200", Certified: certified.Load() && machine == "B200-8",
				CardsAvailable: 8, CertifiedCards: 8, MonthlyCardRate: "125.25",
				AvailableAt: inventory.FixtureClock()().AddDate(0, 0, 4), LeadTimeDays: 3,
			}, nil
		}))
	const ops = "u-ops"
	grantFactoryOps(s.authz, ops, inventory.FixtureFactoryID)

	server := httptest.NewServer(s.mux)
	t.Cleanup(server.Close)
	post := func(path, key string, body map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		payload, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequestWithContext(ctx(), http.MethodPost, server.URL+path, bytes.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Test-Subject", ops)
		req.Header.Set("Idempotency-Key", key)
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		rec := httptest.NewRecorder()
		rec.WriteHeader(res.StatusCode)
		if _, err := io.Copy(rec, res.Body); err != nil {
			t.Fatal(err)
		}
		return rec
	}

	rec := post("/api/v2/deliveries", "dlv-sub", map[string]any{
		"factoryId": inventory.FixtureFactoryID, "externalId": "EXT-SUB", "providerId": "prov-r24",
		"centerId": inventory.FixtureCenterID, "machine": "H800-8", "totalCards": 8,
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("register delivery: %d %s", rec.Code, rec.Body.String())
	}
	var dlv inventory.NodeDelivery
	decode(t, rec, &dlv)

	// Unconfirmed -> not replaced.
	rec = post("/api/v2/substitutes", "sub-1", map[string]any{
		"deliveryId": dlv.ID, "machine": "B200-8", "confirmed": false,
	})
	var r1 inventory.SubstituteResult
	decode(t, rec, &r1)
	if r1.Replaced || r1.Disposition != "not_confirmed" {
		t.Fatalf("unconfirmed substitute must not replace: %+v", r1)
	}
	// Confirmed, uncertified -> trial-only.
	rec = post("/api/v2/substitutes", "sub-2", map[string]any{
		"deliveryId": dlv.ID, "machine": "B200-8", "confirmed": true, "certified": false,
	})
	var r2 inventory.SubstituteResult
	decode(t, rec, &r2)
	if r2.Replaced || !r2.TrialOnly || r2.Disposition != "trial_only" {
		t.Fatalf("uncertified substitute must be trial-only: %+v", r2)
	}
	// A client claim cannot override a failed QA certification.
	rec = post("/api/v2/substitutes", "sub-rejected", map[string]any{
		"deliveryId": dlv.ID, "machine": "B200-8", "confirmed": true, "certified": true,
	})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("failed certification: %d %s", rec.Code, rec.Body.String())
	}
	// Certified -> recompute date + cost and replace.
	certified.Store(true)
	rec = post("/api/v2/substitutes", "sub-3", map[string]any{
		"deliveryId": dlv.ID, "machine": "B200-8", "confirmed": true, "certified": true,
		"recomputedDate": "2027-02-01T00:00:00Z", "recomputedCost": "1200.00",
	})
	var r3 inventory.SubstituteResult
	decode(t, rec, &r3)
	if !r3.Replaced || r3.Disposition != "certified_recomputed" || r3.RecomputedDate != "2027-01-01T00:00:00Z" || r3.RecomputedCost != "1002.00" {
		t.Fatalf("certified substitute must recompute date/cost: %+v", r3)
	}
	s.store.Read(func(st *inventory.State) {
		for _, event := range st.Events {
			if event.Type == "SubstituteRecomputed" && event.AggregateID == dlv.ID &&
				event.Payload["beforeMachine"] == "H800-8" && event.Payload["machine"] == "B200-8" &&
				event.Payload["monthlyCost"] == "1002.00" {
				return
			}
		}
		t.Error("missing substitute recomputation event")
	})
}

// V21-20 (B part): 退租回执超时、重复到达 → 待核对期间不复用，回执只生效一次，
// 账期可核对.
func TestV21_20_B_ReturnReceipt(t *testing.T) {
	s := newStack(t, inventory.SeedR24())
	const ops = "u-ops"
	grantFactoryOps(s.authz, ops, inventory.FixtureFactoryID)
	const nodeID = "node-c"

	// Timeout (empty receipt) -> reconcile / disputed.
	rec := s.do(t, http.MethodPost, "/api/v2/node-leases/return", ops, "ret-1", map[string]any{
		"nodeIds": []string{nodeID}, "releaseReceipt": "", "reason": "回执超时",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("return timeout: %d %s", rec.Code, rec.Body.String())
	}
	var r1 inventory.ReturnReceiptResult
	decode(t, rec, &r1)
	if len(r1.Reconcile) != 1 || len(r1.Effective) != 0 {
		t.Fatalf("timeout must reconcile: %+v", r1)
	}
	s.store.Read(func(st *inventory.State) {
		for _, n := range st.Nodes {
			if n.ID == nodeID && n.LeaseStatus != inventory.LeaseDisputed {
				t.Errorf("timeout node must be disputed, got %s", n.LeaseStatus)
			}
		}
	})
	// Receipt arrives -> effective exactly once.
	rec = s.do(t, http.MethodPost, "/api/v2/node-leases/return", ops, "ret-2", map[string]any{
		"nodeIds": []string{nodeID}, "releaseReceipt": "RCPT-1", "reason": "回执到达",
	})
	var r2 inventory.ReturnReceiptResult
	decode(t, rec, &r2)
	if len(r2.Effective) != 1 {
		t.Fatalf("receipt must take effect once: %+v", r2)
	}
	// Duplicate receipt -> rejected, no second effect.
	rec = s.do(t, http.MethodPost, "/api/v2/node-leases/return", ops, "ret-3", map[string]any{
		"nodeIds": []string{nodeID}, "releaseReceipt": "RCPT-1", "reason": "重复回执",
	})
	var r3 inventory.ReturnReceiptResult
	decode(t, rec, &r3)
	if len(r3.Duplicates) != 1 || len(r3.Effective) != 0 {
		t.Fatalf("duplicate receipt must be rejected: %+v", r3)
	}
	// Lease stays queryable with the receipt for accounting.
	rec = s.do(t, http.MethodGet, "/api/v2/node-leases?factoryId="+inventory.FixtureFactoryID, ops, "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list leases: %d %s", rec.Code, rec.Body.String())
	}
	var list struct {
		Items []inventory.Lease `json:"items"`
	}
	decode(t, rec, &list)
	found := false
	for _, l := range list.Items {
		if l.NodeID == nodeID && l.Status == inventory.LeaseReturned && l.ReleaseReceipt == "RCPT-1" {
			found = true
		}
	}
	if !found {
		t.Fatal("returned lease must remain queryable with receipt")
	}
}

// R21: 五类物理库存核算，在租/待生效/到期未交还分列，过期仍占用脱离在租进异常清单.
func TestR21_InventoryFiveBuckets(t *testing.T) {
	s := newStack(t, inventory.SeedR24())
	const r24 = "u-r24"
	s.authz.Allow(r24, "inventory.read", inventoryScope(inventory.FixtureFactoryID))

	rec := s.do(t, http.MethodGet, "/api/v2/inventory?factoryId="+inventory.FixtureFactoryID, r24, "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("inventory: %d %s", rec.Code, rec.Body.String())
	}
	var sum inventory.InventorySummary
	decode(t, rec, &sum)
	if sum.OnLeaseCards != 48 {
		t.Fatalf("want 48 on-lease cards, got %d", sum.OnLeaseCards)
	}
	want := inventory.R24ExpectedBuckets()
	total := 0
	for k, v := range want {
		if sum.Buckets[k] != v {
			t.Errorf("bucket %s = %d, want %d", k, sum.Buckets[k], v)
		}
		total += sum.Buckets[k]
	}
	if total != sum.OnLeaseCards {
		t.Fatalf("five buckets must sum to on-lease cards: %d != %d", total, sum.OnLeaseCards)
	}
	// Past lease end: expired-not-returned leaves on-lease and enters exceptions.
	rec = s.do(t, http.MethodGet, "/api/v2/inventory?factoryId="+inventory.FixtureFactoryID+"&at=2028-01-01T00:00:00Z", r24, "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("inventory expired: %d %s", rec.Code, rec.Body.String())
	}
	var expired inventory.InventorySummary
	decode(t, rec, &expired)
	if expired.OnLeaseCards != 0 || expired.ExpiredNotReturnedCards != 48 {
		t.Fatalf("expired cards must leave on-lease and be listed: %+v", expired)
	}
	found := false
	for _, e := range expired.Exceptions {
		if e.Kind == inventory.ExceptionExpiredOccupied {
			found = true
		}
	}
	if !found {
		t.Fatal("expired occupied must enter exception list")
	}
}

// --- helpers ---

func nodeSpec(nodeID, serial, machine, uuidPrefix string, cards int) map[string]any {
	uuids := make([]string, 0, cards)
	for i := 1; i <= cards; i++ {
		uuids = append(uuids, uuidPrefix+"-"+itoa(i))
	}
	return map[string]any{
		"externalNodeId": nodeID, "serialRef": serial, "machine": machine,
		"cardCount": cards, "deviceUuids": uuids,
	}
}

func itoa(i int) string {
	if i < 10 {
		return string(rune('0' + i))
	}
	return string(rune('0'+i/10)) + string(rune('0'+i%10))
}
