package inventory

import (
	"context"
	"errors"
	"testing"
	"time"

	"token-factory/internal/domain"
)

func ctx() context.Context { return context.Background() }

func testOp(key string) Operation {
	return Operation{Scope: "test", Key: key, PayloadDigest: HashDigest([]byte(key))}
}

func newSvc(t *testing.T) (*Service, *Store, *GrantAuthorizer) {
	t.Helper()
	st := NewStore()
	ga := NewGrantAuthorizer()
	svc := New(st, ga, WithClock(FixtureClock()))
	return svc, st, ga
}

func svcWithR24(t *testing.T) (*Service, *Store, *GrantAuthorizer) {
	t.Helper()
	st := NewStoreWith(SeedR24())
	ga := NewGrantAuthorizer()
	svc := New(st, ga, WithClock(FixtureClock()))
	return svc, st, ga
}

func grantCenterAdmin(ga *GrantAuthorizer, subject string) {
	ga.Allow(subject, "center.manage", domain.Scope{})
	ga.Allow(subject, "center.read", domain.Scope{})
	ga.Allow(subject, "factory.read", domain.Scope{})
	ga.Allow(subject, "factory.bind", domain.Scope{})
	ga.Allow(subject, "factory.create", domain.Scope{})
}

func grantFactoryOps(ga *GrantAuthorizer, subject string) {
	ga.Allow(subject, "demand.write", domain.Scope{})
	ga.Allow(subject, "node.accept", domain.Scope{})
	ga.Allow(subject, "node.release", domain.Scope{})
	ga.Allow(subject, "inventory.read", domain.Scope{})
	ga.Allow(subject, "build.write", domain.Scope{})
	ga.Allow(subject, "build.read", domain.Scope{})
}

func TestRegisterValidateCenter(t *testing.T) {
	svc, _, ga := newSvc(t)
	grantCenterAdmin(ga, "u-admin")
	subject := "u-admin"

	c, err := svc.RegisterCenter(ctx(), testOp("c1"), subject, CenterInput{Code: "hz-01", Region: "hangzhou", Timezone: "Asia/Shanghai"})
	if err != nil {
		t.Fatalf("register center: %v", err)
	}
	if c.Status != CenterDraft || c.ConnectionVerified {
		t.Fatalf("new center must be draft/unverified, got %s verified=%v", c.Status, c.ConnectionVerified)
	}
	// Duplicate code rejected.
	if _, err := svc.RegisterCenter(ctx(), testOp("c2"), subject, CenterInput{Code: "hz-01"}); err == nil {
		t.Fatal("duplicate center code must fail")
	}
	// Validate -> active.
	c2, err := svc.ValidateCenter(ctx(), testOp("v1"), subject, c.ID, true, "连接已验证")
	if err != nil {
		t.Fatalf("validate: %v", err)
	}
	if c2.Status != CenterActive || !c2.ConnectionVerified {
		t.Fatalf("validated center must be active, got %s", c2.Status)
	}
}

func TestCreateFactoryAtomicIdempotentNoOrphan(t *testing.T) {
	svc, store, ga := newSvc(t)
	const subject = "u-admin"
	grantCenterAdmin(ga, subject)
	c, err := svc.RegisterCenter(ctx(), testOp("c"), subject, CenterInput{Code: "c1"})
	if err != nil {
		t.Fatal(err)
	}

	op := Operation{Scope: "factory", Key: "create-1", PayloadDigest: HashDigest([]byte("body-1"))}
	f, err := svc.CreateFactory(ctx(), op, subject, FactoryInput{Name: "厂一", CenterID: c.ID, OwnerID: "u-owner", Timezone: "Asia/Shanghai", Reason: "建厂"})
	if err != nil {
		t.Fatalf("create factory: %v", err)
	}
	if f.ID == "" || f.CenterID != c.ID || f.OwnerID != "u-owner" {
		t.Fatalf("bad factory: %+v", f)
	}
	// Exactly one pool + one initial admin grant.
	var pools, grants int
	store.Read(func(st *State) {
		for _, p := range st.Pools {
			if p.FactoryID == f.ID {
				pools++
			}
		}
		for _, g := range st.FactoryGrants {
			if g.FactoryID == f.ID {
				grants++
			}
		}
	})
	if pools != 1 || grants != 1 {
		t.Fatalf("want 1 pool and 1 grant, got pools=%d grants=%d", pools, grants)
	}

	// Idempotent replay (same digest) -> same result, still one.
	f2, err := svc.CreateFactory(ctx(), op, subject, FactoryInput{Name: "厂一", CenterID: c.ID, OwnerID: "u-owner", Timezone: "Asia/Shanghai", Reason: "建厂"})
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if f2.ID != f.ID {
		t.Fatalf("replay returned different factory: %s vs %s", f2.ID, f.ID)
	}
	var factories int
	store.Read(func(st *State) { factories = len(st.Factories) })
	if factories != 1 {
		t.Fatalf("replay must not duplicate factory, got %d", factories)
	}

	// Same key, different digest -> IDEMPOTENCY_CONFLICT.
	badOp := Operation{Scope: "factory", Key: "create-1", PayloadDigest: HashDigest([]byte("body-other"))}
	if _, err := svc.CreateFactory(ctx(), badOp, subject, FactoryInput{Name: "厂二", CenterID: c.ID, OwnerID: "u-owner"}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("want idempotency conflict, got %v", err)
	}

	// Mid-write fault -> no orphan (factory/pool/grant counts unchanged).
	store.SetFaultHook(func(stage string) error {
		if stage == StageBeforeAppend {
			return ErrWriteFault
		}
		return nil
	})
	opFault := Operation{Scope: "factory", Key: "create-fail", PayloadDigest: HashDigest([]byte("body-fail"))}
	if _, err := svc.CreateFactory(ctx(), opFault, subject, FactoryInput{Name: "厂三", CenterID: c.ID, OwnerID: "u-owner"}); err == nil {
		t.Fatal("faulted write must fail")
	}
	store.SetFaultHook(nil)
	var fCount, pCount, gCount int
	store.Read(func(st *State) {
		fCount, pCount, gCount = len(st.Factories), len(st.Pools), len(st.FactoryGrants)
	})
	if fCount != 1 || pCount != 1 || gCount != 1 {
		t.Fatalf("fault left orphans: factories=%d pools=%d grants=%d", fCount, pCount, gCount)
	}
	// Retry after fault with a fresh key succeeds (one new factory/pool/grant).
	if _, err := svc.CreateFactory(ctx(), Operation{Scope: "factory", Key: "create-retry", PayloadDigest: HashDigest([]byte("retry"))}, subject,
		FactoryInput{Name: "厂三", CenterID: c.ID, OwnerID: "u-owner"}); err != nil {
		t.Fatalf("retry after fault: %v", err)
	}
	store.Read(func(st *State) {
		fCount, pCount, gCount = len(st.Factories), len(st.Pools), len(st.FactoryGrants)
	})
	if fCount != 2 || pCount != 2 || gCount != 2 {
		t.Fatalf("after retry want 2/2/2, got %d/%d/%d", fCount, pCount, gCount)
	}
}

func TestArchiveCenterBlockedByActiveFactory(t *testing.T) {
	svc, _, ga := newSvc(t)
	const subject = "u-admin"
	grantCenterAdmin(ga, subject)
	c, _ := svc.RegisterCenter(ctx(), testOp("c"), subject, CenterInput{Code: "c1"})
	if _, err := svc.CreateFactory(ctx(), testOp("f"), subject, FactoryInput{Name: "厂一", CenterID: c.ID, OwnerID: "u-owner"}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ArchiveCenter(ctx(), testOp("a"), subject, c.ID, "归档"); err == nil {
		t.Fatal("archive with active factory must be blocked")
	}
}

func TestBindFactoryUniqueAndCrossCenter(t *testing.T) {
	svc, _, ga := newSvc(t)
	const admin, ops = "u-admin", "u-ops"
	grantCenterAdmin(ga, admin)
	ga.Allow(ops, "factory.bind", domain.Scope{})
	c1, _ := svc.RegisterCenter(ctx(), testOp("c1"), admin, CenterInput{Code: "c1"})
	c2, _ := svc.RegisterCenter(ctx(), testOp("c2"), admin, CenterInput{Code: "c2"})
	f, _ := svc.CreateFactory(ctx(), testOp("f"), admin, FactoryInput{Name: "厂一", CenterID: c1.ID, OwnerID: "u-owner"})

	// Factory already attributed to c1 -> cannot bind to c2.
	if _, err := svc.BindFactory(ctx(), testOp("b1"), admin, c2.ID, f.ID, "跨中心"); err == nil {
		t.Fatal("cross-center bind of attributed factory must conflict")
	}
	// Existing legacy factory (unbound) can be bound by an authorized subject.
	// Seed a fresh fixture with an unbound legacy factory-default.
	st2 := SeedR24()
	svc2 := New(NewStoreWith(st2), ga, WithClock(FixtureClock()))
	// ops has factory.bind but nothing else; bind legacy factory-default which is unbound.
	bound, err := svc2.BindFactory(ctx(), testOp("b2"), ops, FixtureCenterID, "factory-default", "绑定存量厂")
	if err != nil {
		t.Fatalf("bind legacy factory: %v", err)
	}
	if bound.ID != "factory-default" || bound.CenterID != FixtureCenterID {
		t.Fatalf("bind result wrong: %+v", bound)
	}
	// Bind is not a copy: factory count unchanged.
	var n int
	svc2.Store().Read(func(st *State) { n = len(st.Factories) })
	if n != 3 {
		t.Fatalf("bind must not copy factory, got factories=%d", n)
	}
}

func TestCrossFactoryQueryIsolationAndRevocation(t *testing.T) {
	svc, _, ga := svcWithR24(t)
	const subject = "u-r24"
	ga.Allow(subject, "inventory.read", domain.Scope{FactoryID: FixtureFactoryID})

	nodes, err := svc.ListNodes(ctx(), subject, FixtureFactoryID)
	if err != nil {
		t.Fatalf("list own factory: %v", err)
	}
	if len(nodes) != 6 {
		t.Fatalf("want 6 nodes, got %d", len(nodes))
	}
	// Cross-factory query without grant -> forbidden (no leak).
	if _, err := svc.ListNodes(ctx(), subject, FixtureNoPermFactoryID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("cross-factory query must be forbidden, got %v", err)
	}
	// Revocation: subsequent queries and replay are denied.
	ga.RevokeAction(subject, "inventory.read")
	if _, err := svc.ListNodes(ctx(), subject, FixtureFactoryID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("revoked query must be forbidden, got %v", err)
	}
	// A write authorized then revoked must also deny on replay.
	const ops = "u-ops"
	ga.Allow(ops, "node.accept", domain.Scope{})
	ga.RevokeAction(ops, "node.accept")
	if _, err := svc.AcceptNodes(ctx(), testOp("x"), ops, "dlv-r24", AcceptNodesInput{}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("revoked write must be forbidden, got %v", err)
	}
}

func TestDeliveryAcceptDedupPartialAndMismatch(t *testing.T) {
	svc, store, ga := svcWithR24(t)
	const subject = "u-ops"
	grantFactoryOps(ga, subject)

	d, err := svc.RegisterNodeDelivery(ctx(), testOp("d1"), subject, NodeDeliveryInput{
		FactoryID: FixtureFactoryID, ExternalID: "ext-batch-1", ProviderID: "prov-r24",
		CenterID: FixtureCenterID, Machine: "H800-8", TotalCards: 16,
		BillFrom: "2027-01-01T00:00:00Z", BillTo: "2027-12-31T00:00:00Z",
		Nodes: []NodeSpec{{ExternalNodeID: "e1", SerialRef: "SN-N1", Machine: "H800-8", CardCount: 8, DeviceUUIDs: []string{"NEW-1", "NEW-2", "NEW-3", "NEW-4", "NEW-5", "NEW-6", "NEW-7", "NEW-8"}}},
	})
	if err != nil {
		t.Fatalf("register delivery: %v", err)
	}

	// Batch: 2 valid nodes (16 cards), 1 duplicate serial, 1 duplicate card, 1 divergent machine.
	valid1 := NodeSpec{ExternalNodeID: "n1", SerialRef: "SN-NEW-1", Machine: "H800-8", CardCount: 8,
		DeviceUUIDs: []string{"U1-1", "U1-2", "U1-3", "U1-4", "U1-5", "U1-6", "U1-7", "U1-8"}}
	valid2 := NodeSpec{ExternalNodeID: "n2", SerialRef: "SN-NEW-2", Machine: "H800-8", CardCount: 8,
		DeviceUUIDs: []string{"U2-1", "U2-2", "U2-3", "U2-4", "U2-5", "U2-6", "U2-7", "U2-8"}}
	dupSerial := NodeSpec{ExternalNodeID: "n3", SerialRef: "SN-NEW-1", Machine: "H800-8", CardCount: 8,
		DeviceUUIDs: []string{"U3-1", "U3-2", "U3-3", "U3-4", "U3-5", "U3-6", "U3-7", "U3-8"}}
	dupDevice := NodeSpec{ExternalNodeID: "n4", SerialRef: "SN-NEW-4", Machine: "H800-8", CardCount: 8,
		DeviceUUIDs: []string{"U1-1", "U4-2", "U4-3", "U4-4", "U4-5", "U4-6", "U4-7", "U4-8"}}
	divergent := NodeSpec{ExternalNodeID: "n5", SerialRef: "SN-NEW-5", Machine: "A100-8", CardCount: 8,
		DeviceUUIDs: []string{"U5-1", "U5-2", "U5-3", "U5-4", "U5-5", "U5-6", "U5-7", "U5-8"}}

	res, err := svc.AcceptNodes(ctx(), testOp("a1"), subject, d.ID, AcceptNodesInput{
		Nodes: []NodeSpec{valid1, valid2, dupSerial, dupDevice, divergent}, Reason: "验收",
	})
	if err != nil {
		t.Fatalf("accept nodes: %v", err)
	}
	if len(res.AcceptedNodes) != 2 || res.AcceptedCards != 16 {
		t.Fatalf("want 2 accepted nodes/16 cards, got %d/%d", len(res.AcceptedNodes), res.AcceptedCards)
	}
	kinds := map[string]int{}
	for _, e := range res.Exceptions {
		kinds[e.Kind]++
	}
	if kinds[ExceptionDuplicateSerial] == 0 || kinds[ExceptionDuplicateDevice] == 0 || kinds[ExceptionDivergentMachine] == 0 {
		t.Fatalf("missing isolation exceptions: %+v", kinds)
	}
	// No duplicate cards in the store: every accepted device UUID is unique.
	store.Read(func(st *State) {
		seen := map[string]int{}
		for _, dev := range st.Devices {
			seen[dev.DeviceUUID]++
			if seen[dev.DeviceUUID] > 1 {
				t.Errorf("duplicate device UUID in store: %s", dev.DeviceUUID)
			}
		}
	})
	// Partial acceptance 2/16 against TotalCards=16 -> count mismatch blocks.
	if !res.CountMismatch || !res.Blocked {
		t.Fatalf("partial acceptance must flag count mismatch + block: %+v", res)
	}

	// A mismatched checklist (accepted != checklist) triggers count mismatch.
	d2, err := svc.RegisterNodeDelivery(ctx(), testOp("d2"), subject, NodeDeliveryInput{
		FactoryID: FixtureFactoryID, ExternalID: "ext-batch-2", ProviderID: "prov-r24",
		CenterID: FixtureCenterID, Machine: "H800-8", TotalCards: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !d2.Pending {
		t.Fatal("quantity-first delivery (no checklist) must be pending")
	}
}

func TestSubstituteMachine(t *testing.T) {
	svc, _, ga := svcWithR24(t)
	WithSubstituteEvidence(func(context.Context, NodeDelivery, string) (SubstituteEvidence, error) {
		return SubstituteEvidence{
			OfferID: "offer-b200", QAVersion: "qa-1", Certified: true,
			CardsAvailable: 8, CertifiedCards: 8, MonthlyCardRate: "125.25",
			AvailableAt: FixtureClock()().AddDate(0, 0, 2), LeadTimeDays: 3,
		}, nil
	})(svc)
	const subject = "u-ops"
	grantFactoryOps(ga, subject)
	d, err := svc.RegisterNodeDelivery(ctx(), testOp("d1"), subject, NodeDeliveryInput{
		FactoryID: FixtureFactoryID, ExternalID: "sub-1", ProviderID: "p", CenterID: FixtureCenterID,
		Machine: "H800-8", TotalCards: 8,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Unconfirmed -> no replacement.
	r1, err := svc.HandleSubstitute(ctx(), testOp("s1"), subject, SubstituteInput{DeliveryID: d.ID, Machine: "B200-8", Confirmed: false})
	if err != nil || r1.Replaced || r1.Disposition != "not_confirmed" {
		t.Fatalf("unconfirmed: %+v err=%v", r1, err)
	}
	// Confirmed but uncertified -> trial only.
	r2, err := svc.HandleSubstitute(ctx(), testOp("s2"), subject, SubstituteInput{DeliveryID: d.ID, Machine: "B200-8", Confirmed: true, Certified: false})
	if err != nil || r2.Replaced || !r2.TrialOnly || r2.Disposition != "trial_only" {
		t.Fatalf("uncertified: %+v err=%v", r2, err)
	}
	// Certified -> recompute date/cost + replace machine.
	r3, err := svc.HandleSubstitute(ctx(), testOp("s3"), subject, SubstituteInput{
		DeliveryID: d.ID, Machine: "B200-8", Confirmed: true, Certified: true,
		RecomputedDate: "2027-02-01T00:00:00Z", RecomputedCost: "1200.00",
	})
	if err != nil || !r3.Replaced || r3.Disposition != "certified_recomputed" || r3.RecomputedDate != "2026-12-31T00:00:00Z" || r3.RecomputedCost != "1002.00" {
		t.Fatalf("certified: %+v err=%v", r3, err)
	}
}

func TestReturnReceiptTimeoutReconcileAndDuplicate(t *testing.T) {
	svc, store, ga := svcWithR24(t)
	const subject = "u-ops"
	grantFactoryOps(ga, subject)
	// node-c from R24 has lease status active.
	const nodeID = "node-c"

	// Timeout: empty receipt -> reconcile, disputed, cannot be reused.
	r1, err := svc.ReturnNode(ctx(), testOp("r1"), subject, ReleaseNodesInput{NodeIDs: []string{nodeID}, Receipt: ""})
	if err != nil {
		t.Fatalf("return timeout: %v", err)
	}
	if len(r1.Reconcile) != 1 || len(r1.Effective) != 0 {
		t.Fatalf("timeout must reconcile: %+v", r1)
	}
	store.Read(func(st *State) {
		n := findNode(st, nodeID)
		if n.LeaseStatus != LeaseDisputed {
			t.Errorf("timeout node must be disputed, got %s", n.LeaseStatus)
		}
	})
	// Receipt arrives -> effective once.
	r2, err := svc.ReturnNode(ctx(), testOp("r2"), subject, ReleaseNodesInput{NodeIDs: []string{nodeID}, Receipt: "RCPT-1"})
	if err != nil || len(r2.Effective) != 1 {
		t.Fatalf("receipt must take effect once: %+v err=%v", r2, err)
	}
	// Duplicate receipt -> rejected, no second effect.
	r3, err := svc.ReturnNode(ctx(), testOp("r3"), subject, ReleaseNodesInput{NodeIDs: []string{nodeID}, Receipt: "RCPT-1"})
	if err != nil || len(r3.Duplicates) != 1 || len(r3.Effective) != 0 {
		t.Fatalf("duplicate receipt must be rejected: %+v err=%v", r3, err)
	}
	// Lease is queryable for accounting (returned status with receipt).
	leases, err := svc.ListLeases(ctx(), subject, FixtureFactoryID)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, l := range leases {
		if l.NodeID == nodeID && l.Status == LeaseReturned && l.ReleaseReceipt == "RCPT-1" {
			found = true
		}
	}
	if !found {
		t.Fatal("returned lease not queryable with receipt")
	}
}

func TestInventoryR21FiveBuckets(t *testing.T) {
	svc, _, ga := svcWithR24(t)
	const subject = "u-r24"
	ga.Allow(subject, "inventory.read", domain.Scope{FactoryID: FixtureFactoryID})

	sum, err := svc.Inventory(ctx(), subject, FixtureFactoryID, time.Time{})
	if err != nil {
		t.Fatalf("inventory: %v", err)
	}
	if sum.OnLeaseCards != 48 {
		t.Fatalf("want 48 on-lease cards, got %d", sum.OnLeaseCards)
	}
	want := R24ExpectedBuckets()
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
}

func TestInventoryExpiredOccupiedLeavesOnLease(t *testing.T) {
	st := SeedR24()
	svc := New(NewStoreWith(st), func() *GrantAuthorizer {
		ga := NewGrantAuthorizer()
		ga.Allow("u", "inventory.read", domain.Scope{})
		return ga
	}(), WithClock(FixtureClock()))
	// Advance time past lease end (2027-12-31) -> expired-not-returned.
	at := time.Date(2028, 1, 1, 0, 0, 0, 0, time.UTC)
	sum, err := svc.Inventory(ctx(), "u", FixtureFactoryID, at)
	if err != nil {
		t.Fatal(err)
	}
	if sum.OnLeaseCards != 0 {
		t.Fatalf("expired cards must leave on-lease: %d", sum.OnLeaseCards)
	}
	if sum.ExpiredNotReturnedCards != 48 {
		t.Fatalf("want 48 expired-not-returned, got %d", sum.ExpiredNotReturnedCards)
	}
	foundExpired := false
	for _, e := range sum.Exceptions {
		if e.Kind == ExceptionExpiredOccupied {
			foundExpired = true
		}
	}
	if !foundExpired {
		t.Fatal("expired occupied must enter exception list")
	}
}

func TestDraftWizard(t *testing.T) {
	svc, _, ga := svcWithR24(t)
	const subject = "u-ops"
	grantFactoryOps(ga, subject)

	// Credential-shaped payload rejected.
	if err := ValidateDraftPayload([]byte(`{"factoryId":"f","password":"x"}`)); err == nil {
		t.Fatal("draft must reject credential fields")
	}

	d, err := svc.CreateDraft(ctx(), testOp("dr1"), subject, DraftInput{
		FactoryID: FixtureFactoryID, Step: StepCenterFactory, CenterID: FixtureCenterID,
		VerifiedRevisions: map[string]uint64{FixtureCenterID: 1},
	})
	if err != nil {
		t.Fatalf("create draft: %v", err)
	}
	res, err := svc.GetDraft(ctx(), subject, FixtureFactoryID, d.ID)
	if err != nil {
		t.Fatalf("resume draft: %v", err)
	}
	if !res.PermissionOK || len(res.StaleRevisions) != 0 {
		t.Fatalf("fresh draft resume: %+v", res)
	}
	// Back step (update) keeps references — no resource undone.
	d2, err := svc.UpdateDraft(ctx(), testOp("dr2"), subject, FixtureFactoryID, d.ID, DraftInput{Step: StepNodeDelivery})
	if err != nil {
		t.Fatalf("update draft: %v", err)
	}
	if d2.CenterID != FixtureCenterID {
		t.Fatalf("back step must not drop created-resource references, centerId=%q", d2.CenterID)
	}
}
func TestRenewLeaseNonOverlapAndKeepsOldSegment(t *testing.T) {
	svc, store, ga := svcWithR24(t)
	const subject = "u-ops"
	grantFactoryOps(ga, subject)
	// node-a1 lease occupies [2027-01-01, 2027-12-31).
	// Overlapping renewal is rejected.
	if _, err := svc.RenewLease(ctx(), testOp("renew-bad"), subject, RenewLeaseInput{
		NodeID: "node-a1", NewStart: "2027-06-01T00:00:00Z", NewEnd: "2028-06-01T00:00:00Z", Reason: "重叠续租",
	}); err == nil {
		t.Fatal("overlapping renewal must be rejected")
	}
	// Touching boundary (half-open) renewal succeeds and keeps the old segment.
	if _, err := svc.RenewLease(ctx(), testOp("renew-ok"), subject, RenewLeaseInput{
		NodeID: "node-a1", NewStart: "2027-12-31T00:00:00Z", NewEnd: "2028-12-31T00:00:00Z", Reason: "续租",
	}); err != nil {
		t.Fatalf("non-overlapping renewal: %v", err)
	}
	var segs int
	store.Read(func(st *State) {
		for _, l := range st.Leases {
			if l.NodeID == "node-a1" {
				segs++
			}
		}
	})
	if segs != 2 {
		t.Fatalf("renewal must keep old segment and append new one, got %d segments", segs)
	}
}
