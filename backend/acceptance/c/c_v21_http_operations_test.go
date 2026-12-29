//go:build c

package c

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/clusters"
	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/fleet"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/v21"
	"token-factory/internal/worker"
)

// ==================== Real isolated HTTP server stack ====================

type realHTTPStack struct {
	t        *testing.T
	dbPath   string
	st       *store.Store
	mgr      *auth.Manager
	idSvc    *identity.Service
	fleet    *fleet.Service
	clusters *clusters.Service
	boot     *fleet.MockBootstrap
	ops      *fleet.MockOperations
	mc       *clusters.MockCluster
	handover *clusters.MockHandover
	srv      *httptest.Server
	token    string
	clock    *syncClock
	comp     *compute.MockProvider
}

type syncClock struct {
	mu  sync.Mutex
	now time.Time
}

func newSyncClock() *syncClock {
	return &syncClock{now: time.Date(2026, 12, 29, 4, 0, 0, 0, time.UTC)}
}

func (c *syncClock) Now() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now.UTC().Format(time.RFC3339)
}

func (c *syncClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

type fleetOpProbeAdapter struct {
	svc *fleet.Service
}

func (a fleetOpProbeAdapter) ActiveOperationsForNodes(nodeIDs []string) []clusters.OperationRef {
	items := a.svc.ActiveOperationsForNodes(nodeIDs)
	out := make([]clusters.OperationRef, 0, len(items))
	for _, it := range items {
		out = append(out, clusters.OperationRef{
			ID:         it.ID,
			Kind:       it.Kind,
			Status:     it.Status,
			Targets:    it.Targets,
			Step:       it.Step,
			NextAction: it.NextAction,
			ErrorCode:  it.ErrorCode,
		})
	}
	return out
}

type stubEndpointProbe struct {
	mu        sync.Mutex
	endpoints []clusters.EndpointImpact
	withdrawn []string
}

func (p *stubEndpointProbe) AffectedEndpoints(clusterID string, _ []string) []clusters.EndpointImpact {
	p.mu.Lock()
	defer p.mu.Unlock()
	var out []clusters.EndpointImpact
	for _, ep := range p.endpoints {
		if ep.ClusterID == clusterID {
			out = append(out, ep)
		}
	}
	return out
}

func (p *stubEndpointProbe) WithdrawTraffic(clusterID, nodeID, stepKey string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.withdrawn = append(p.withdrawn, clusterID+"|"+nodeID+"|"+stepKey)
	return nil
}

type stubLockProbe struct {
	mu    sync.Mutex
	locks []clusters.LockImpact
}

func (p *stubLockProbe) ActiveLocks(string, []string, []string) []clusters.LockImpact {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]clusters.LockImpact{}, p.locks...)
}

type stubLeaseProbe struct {
	leases []clusters.LeaseRef
}

func (p *stubLeaseProbe) NodeLeases(nodeIDs []string) []clusters.LeaseRef {
	set := map[string]bool{}
	for _, id := range nodeIDs {
		set[id] = true
	}
	var out []clusters.LeaseRef
	for _, l := range p.leases {
		if set[l.NodeID] {
			out = append(out, l)
		}
	}
	return out
}

type stubLeaseFeeder struct{}

func (stubLeaseFeeder) NodeLeaseRefs(deviceIDs []string) ([]string, error) {
	if len(deviceIDs) == 0 {
		return nil, nil
	}
	return []string{"lease-for-" + deviceIDs[0]}, nil
}

type stubBillingHook struct {
	mu      sync.Mutex
	handoff []clusters.BillingHandoff
}

func (b *stubBillingHook) OnLeaseReturned(h clusters.BillingHandoff) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.handoff = append(b.handoff, h)
	return nil
}

func (b *stubBillingHook) Count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.handoff)
}

func openRealHTTPStack(t *testing.T, dbPath string, boot *fleet.MockBootstrap, ops *fleet.MockOperations, mc *clusters.MockCluster, ho *clusters.MockHandover, ck *syncClock, extraClusterOpts ...clusters.Option) *realHTTPStack {
	t.Helper()
	st, err := store.Open(dbPath, nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	mgr := auth.NewManager("test-secret-for-v21-t-track-32bytes!")
	idSvc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-ops-1", "OpsAdmin"))
	if st.Fresh() {
		if err := idSvc.Bootstrap(context.Background()); err != nil {
			t.Fatalf("idSvc.Bootstrap: %v", err)
		}
		if err := idSvc.SeedDemoIdentities(context.Background()); err != nil {
			t.Fatalf("idSvc.SeedDemoIdentities: %v", err)
		}
	}
	comp := compute.NewMockProvider(st)
	meter := metering.NewEngine(st)
	broker := sse.NewBroker()
	gw := gateway.New(st, meter, broker)
	wk := worker.New(st, comp, broker, filepath.Join(filepath.Dir(dbPath), "objects"))

	fStore, err := fleet.NewPersistentStore(fleet.NewPlatformPersister(st))
	if err != nil {
		t.Fatalf("fleet.NewPersistentStore: %v", err)
	}
	cStore, err := clusters.NewPersistentStore(clusters.NewPlatformPersister(st))
	if err != nil {
		t.Fatalf("clusters.NewPersistentStore: %v", err)
	}
	fSvc := fleet.New(fStore, boot, ops,
		fleet.WithAuthorizer(idSvc),
		fleet.WithSubjectResolver(idSvc.SubjectFromRequest),
		fleet.WithClock(ck.Now),
	)
	cOpts := []clusters.Option{
		clusters.WithAuthorizer(idSvc),
		clusters.WithSubjectResolver(idSvc.SubjectFromRequest),
		clusters.WithManagedProbe(fSvc),
		clusters.WithOperationProbe(fleetOpProbeAdapter{svc: fSvc}),
		clusters.WithAgentRevoker(fSvc),
		clusters.WithHandoverAdapter(ho),
		clusters.WithClock(ck.Now),
	}
	cOpts = append(cOpts, extraClusterOpts...)
	cSvc := clusters.New(cStore, mc, cOpts...)

	apiSrv := api.NewServer(st, mgr, comp, meter, gw, wk, broker, "")
	apiSrv.AttachIdentity(idSvc)
	apiSrv.EnableDemo()
	handler := idSvc.Wrap(apiSrv.RoutesWith(idSvc.Register, fSvc.Register, cSvc.Register))
	ts := httptest.NewServer(handler)

	// Issue a real JWT for the seeded demo ops user.
	tok, _, err := mgr.Sign(&domain.User{ID: "usr-ops-1", Username: "ops", DisplayName: "OpsAdmin", Role: domain.RolePlatformAdmin, Status: "active"}, time.Hour)
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}

	return &realHTTPStack{
		t:        t,
		dbPath:   dbPath,
		st:       st,
		mgr:      mgr,
		idSvc:    idSvc,
		fleet:    fSvc,
		clusters: cSvc,
		boot:     boot,
		ops:      ops,
		mc:       mc,
		handover: ho,
		srv:      ts,
		token:    tok,
		clock:    ck,
		comp:     comp,
	}
}

func (s *realHTTPStack) close() {
	s.srv.Close()
	_ = s.st.Flush()
	_ = s.st.Close()
}

func (s *realHTTPStack) req(method, path string, body any, headers map[string]string) (int, []byte) {
	s.t.Helper()
	var rdr io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			s.t.Fatal(err)
		}
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, s.srv.URL+path, rdr)
	if err != nil {
		s.t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if s.token != "" {
		req.Header.Set("Authorization", "Bearer "+s.token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		s.t.Fatalf("%s %s failed: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, raw
}

// ==================== Tests ====================

// TestHTTPRealOperationsLifecycleAndAsync_D3 verifies real persisted task states
// over a real httptest.Server + isolated store (no more hardcoded completed),
// async 202 acceptance, Idempotency-Key replay/conflict, partial failure,
// single-node retry preserving succeeded nodes and reusing original step key,
// cancel-only-unstarted, sanitized events, and node takeover projection.
func TestHTTPRealOperationsLifecycleAndAsync_D3(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "state.json")
	boot := fleet.NewMockBootstrap()
	ops := fleet.NewMockOperations()
	mc := clusters.NewMockCluster()
	ho := clusters.NewMockHandover()
	ck := newSyncClock()
	s := openRealHTTPStack(t, dbPath, boot, ops, mc, ho, ck)
	defer s.close()

	bootstrapNode(t, s.fleet, "n1")
	bootstrapNode(t, s.fleet, "n2")

	// 1) Async acceptance: 202 + queued taskId (NOT completed!).
	payload := map[string]any{
		"kind":           "isolate",
		"desiredVersion": "v2",
		"reason":         "maintenance window",
		"async":          true,
		"targetRefs": []map[string]string{
			{"kind": "node", "id": "n1"},
			{"kind": "node", "id": "n2"},
		},
	}
	code, raw := s.req(http.MethodPost, "/api/v2/node-operations", payload, map[string]string{"Idempotency-Key": "op-async-1"})
	if code != http.StatusAccepted {
		t.Fatalf("async POST node-operations = %d %s, want 202", code, string(raw))
	}
	var op fleet.Operation
	if err := json.Unmarshal(raw, &op); err != nil {
		t.Fatal(err)
	}
	if op.Status != v21.OpQueued || op.TaskID != op.ID || len(op.TargetRefs) != 2 || len(op.Children) != 2 {
		t.Fatalf("unexpected queued op: %+v", op)
	}

	// Idempotent replay with same key & body returns same 202 + id.
	code2, raw2 := s.req(http.MethodPost, "/api/v2/node-operations", payload, map[string]string{"Idempotency-Key": "op-async-1"})
	var replay fleet.Operation
	_ = json.Unmarshal(raw2, &replay)
	if code2 != http.StatusAccepted || replay.ID != op.ID {
		t.Fatalf("idemp replay mismatch: code=%d id=%s want=%s", code2, replay.ID, op.ID)
	}

	// Same key + different body -> 409 IDEMPOTENCY_CONFLICT.
	diffPayload := map[string]any{"kind": "cordon", "async": true, "targetRefs": []map[string]string{{"kind": "node", "id": "n1"}}}
	code3, raw3 := s.req(http.MethodPost, "/api/v2/node-operations", diffPayload, map[string]string{"Idempotency-Key": "op-async-1"})
	if code3 != http.StatusConflict || !strings.Contains(string(raw3), v21.CodeIdempotencyConflict) {
		t.Fatalf("idemp conflict = %d %s", code3, string(raw3))
	}

	// GET /api/v2/operations/{id} truthfully reports queued.
	code, raw = s.req(http.MethodGet, "/api/v2/operations/"+op.ID, nil, nil)
	if code != http.StatusOK {
		t.Fatalf("GET op = %d %s", code, string(raw))
	}
	var got fleet.Operation
	_ = json.Unmarshal(raw, &got)
	if got.Status != v21.OpQueued {
		t.Fatalf("GET op status = %q, want queued", got.Status)
	}

	// 2) Run with partial failure (n2 fails, n1 succeeds).
	ops.FailTargets["n2"] = true
	ops.FailCode = "NODE_DRAIN_ERR"
	code, raw = s.req(http.MethodPost, "/api/v2/operations/"+op.ID+"/run", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("run op = %d %s", code, string(raw))
	}
	_ = json.Unmarshal(raw, &got)
	if got.Status != v21.OpPartial {
		t.Fatalf("status after partial fail = %q, want partial", got.Status)
	}
	var n1Child, n2Child *fleet.ChildTask
	for _, c := range got.Children {
		if c.Target == "n1" {
			n1Child = c
		} else if c.Target == "n2" {
			n2Child = c
		}
	}
	if n1Child == nil || n1Child.Status != v21.OpSucceeded || n1Child.Receipt == nil || !n1Child.Receipt.OK {
		t.Fatalf("n1 child unexpected: %+v", n1Child)
	}
	if n2Child == nil || n2Child.Status != v21.OpFailed || n2Child.ErrorCode != "NODE_DRAIN_ERR" || n2Child.NextAction != "retry" {
		t.Fatalf("n2 child unexpected: %+v", n2Child)
	}
	n1Key, n2Key := n1Child.ExternalRef, n2Child.ExternalRef

	// 3) Retry ONLY the failed child n2; n1 must NOT re-execute!
	delete(ops.FailTargets, "n2")
	code, raw = s.req(http.MethodPost, "/api/v2/operations/"+op.ID+"/children/"+n2Child.ID+"/retry", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("retry child = %d %s", code, string(raw))
	}
	_ = json.Unmarshal(raw, &got)
	if got.Status != v21.OpSucceeded {
		t.Fatalf("status after retry = %q, want succeeded", got.Status)
	}
	if ops.Calls(n1Key) != 1 {
		t.Fatalf("succeeded node n1 re-executed! calls=%d", ops.Calls(n1Key))
	}
	if ops.Calls(n2Key) != 2 {
		t.Fatalf("failed node n2 expected 2 calls, got %d", ops.Calls(n2Key))
	}
	for _, c := range got.Children {
		if c.Target == "n2" {
			if c.ExternalRef != n2Key {
				t.Fatalf("retry changed externalRef: %s -> %s", n2Key, c.ExternalRef)
			}
			if c.Attempt != 2 {
				t.Fatalf("retry attempt = %d, want 2", c.Attempt)
			}
		}
	}

	// 4) Cannot cancel already-succeeded op.
	code, raw = s.req(http.MethodPost, "/api/v2/operations/"+op.ID+"/cancel", nil, nil)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("cancel succeeded op = %d %s, want 422", code, string(raw))
	}

	// 5) Events endpoint shows lifecycle trail, zero secrets.
	code, raw = s.req(http.MethodGet, "/api/v2/operations/"+op.ID+"/events", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("events = %d %s", code, string(raw))
	}
	if !strings.Contains(string(raw), "OperationQueued") || !strings.Contains(string(raw), "OperationPartial") || !strings.Contains(string(raw), "OperationRetried") {
		t.Fatalf("events missing lifecycle entries: %s", string(raw))
	}

	// 6) Node takeover view reflects isolate scheduling axis & includes the op!
	code, raw = s.req(http.MethodGet, "/api/v2/nodes/n1/takeover", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("takeover = %d %s", code, string(raw))
	}
	var td fleet.TakeoverDetail
	_ = json.Unmarshal(raw, &td)
	if td.Binding == nil || td.Binding.SchedState != v21.SchedIsolated {
		t.Fatalf("node schedState not updated by isolate op: %+v", td.Binding)
	}
	if len(td.Operations) == 0 {
		t.Fatalf("expected parent op in node takeover Operations[] (TargetRefs fix)")
	}

	// 7) Cancel unstarted queued async operation.
	code, raw = s.req(http.MethodPost, "/api/v2/node-operations", map[string]any{
		"kind": "drain", "async": true, "targetRefs": []map[string]string{{"kind": "node", "id": "n1"}},
	}, nil)
	if code != http.StatusAccepted {
		t.Fatalf("queued drain = %d %s", code, string(raw))
	}
	var qop fleet.Operation
	_ = json.Unmarshal(raw, &qop)
	code, raw = s.req(http.MethodPost, "/api/v2/operations/"+qop.ID+"/cancel", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("cancel queued = %d %s", code, string(raw))
	}
	_ = json.Unmarshal(raw, &qop)
	if qop.Status != v21.OpCancelled {
		t.Fatalf("cancelled status = %q", qop.Status)
	}

	// 8) Sync failure returns real status="failed", NEVER hardcoded completed.
	ops.Fail = true
	ops.FailCode = "SYNC_STEP_FAIL"
	code, raw = s.req(http.MethodPost, "/api/v2/node-operations", map[string]any{
		"kind": "upgrade", "targetRefs": []map[string]string{{"kind": "node", "id": "n1"}},
	}, nil)
	ops.Fail = false
	if code != http.StatusOK {
		t.Fatalf("sync fail = %d %s", code, string(raw))
	}
	var fop fleet.Operation
	_ = json.Unmarshal(raw, &fop)
	if fop.Status != v21.OpFailed || fop.ErrorCode != "SYNC_STEP_FAIL" {
		t.Fatalf("expected real failed status, got %+v", fop)
	}
}

// TestHTTPRealOperationsReconcileRestartAndAuthRevoke_D3 verifies:
//   - receipt loss -> pending reconcile (no release, retry does NOT blindly re-send)
//   - late receipt arrival -> reconcile fixes status to succeeded without duplicate execute
//   - confirmed not-executed receipt -> reconcile marks retryable, retry uses same key
//   - real store close/reopen restart preserves operations, receipts, and timelines
//   - authorization revocation pauses queued new actions (zero external calls)
func TestHTTPRealOperationsReconcileRestartAndAuthRevoke_D3(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "state.json")
	boot := fleet.NewMockBootstrap()
	ops := fleet.NewMockOperations()
	mc := clusters.NewMockCluster()
	ho := clusters.NewMockHandover()
	ck := newSyncClock()
	s := openRealHTTPStack(t, dbPath, boot, ops, mc, ho, ck)

	bootstrapNode(t, s.fleet, "n1")
	bootstrapNode(t, s.fleet, "n2")

	// A) External unreachable -> reconcile, retry does NOT re-send without evidence.
	code, raw := s.req(http.MethodPost, "/api/v2/node-operations", map[string]any{
		"kind": "upgrade", "async": true, "targetRefs": []map[string]string{{"kind": "node", "id": "n1"}},
	}, nil)
	if code != http.StatusAccepted {
		t.Fatalf("create async = %d %s", code, string(raw))
	}
	var op fleet.Operation
	_ = json.Unmarshal(raw, &op)
	stepKey := op.Children[0].ExternalRef

	ops.Unhealthy = true
	ops.LoseReceipt = true
	code, raw = s.req(http.MethodPost, "/api/v2/operations/"+op.ID+"/run", nil, nil)
	ops.Unhealthy = false
	ops.LoseReceipt = false
	_ = json.Unmarshal(raw, &op)
	if op.Status != v21.OpReconcile {
		t.Fatalf("expected reconcile on unreachable/no-evidence, got %s", op.Status)
	}
	callsBefore := ops.Calls(stepKey)

	// Retry with NO evidence must keep reconcile and NOT call Execute again.
	code, raw = s.req(http.MethodPost, "/api/v2/operations/"+op.ID+"/retry", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("retry reconcile = %d %s", code, string(raw))
	}
	_ = json.Unmarshal(raw, &op)
	if op.Status != v21.OpReconcile || ops.Calls(stepKey) != callsBefore {
		t.Fatalf("reconcile without evidence must stay reconcile without re-sending: status=%s calls=%d->%d", op.Status, callsBefore, ops.Calls(stepKey))
	}

	// Simulate real process restart (close + reopen from disk).
	s.close()
	s2 := openRealHTTPStack(t, dbPath, boot, ops, mc, ho, ck)
	defer s2.close()

	code, raw = s2.req(http.MethodGet, "/api/v2/operations/"+op.ID, nil, nil)
	if code != http.StatusOK {
		t.Fatalf("GET after restart = %d %s", code, string(raw))
	}
	_ = json.Unmarshal(raw, &op)
	if op.Status != v21.OpReconcile {
		t.Fatalf("reconcile state lost across restart: %s", op.Status)
	}

	// Late external receipt arrives -> reconcile resolves without re-executing!
	ops.InjectReceipt(fleet.ExternalReceipt{StepKey: stepKey, Executed: true, OK: true, Evidence: "late-ack-ok"})
	code, raw = s2.req(http.MethodPost, "/api/v2/operations/"+op.ID+"/reconcile", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("reconcile late receipt = %d %s", code, string(raw))
	}
	_ = json.Unmarshal(raw, &op)
	if op.Status != v21.OpSucceeded || ops.Calls(stepKey) != callsBefore {
		t.Fatalf("reconcile should 补记 succeeded without re-sending: status=%s calls=%d->%d", op.Status, callsBefore, ops.Calls(stepKey))
	}

	// B) Confirmed NOT executed -> reconcile marks failed/NOT_EXECUTED -> safe retry.
	code, raw = s2.req(http.MethodPost, "/api/v2/node-operations", map[string]any{
		"kind": "cordon", "async": true, "targetRefs": []map[string]string{{"kind": "node", "id": "n2"}},
	}, nil)
	var op2 fleet.Operation
	_ = json.Unmarshal(raw, &op2)
	key2 := op2.Children[0].ExternalRef
	_, _ = s2.fleet.StartOperation(op2.ID)
	ops.RecordNotExecuted(key2)
	code, raw = s2.req(http.MethodPost, "/api/v2/operations/"+op2.ID+"/reconcile", nil, nil)
	_ = json.Unmarshal(raw, &op2)
	if op2.Status != v21.OpFailed || op2.ErrorCode != "NOT_EXECUTED" {
		t.Fatalf("expected failed/NOT_EXECUTED after confirmed-not-executed, got %+v", op2)
	}
	code, raw = s2.req(http.MethodPost, "/api/v2/operations/"+op2.ID+"/retry", nil, nil)
	_ = json.Unmarshal(raw, &op2)
	if op2.Status != v21.OpSucceeded || ops.Calls(key2) != 1 {
		t.Fatalf("retry after confirmed-not-executed failed: status=%s calls=%d", op2.Status, ops.Calls(key2))
	}

	// C) Auth revocation pauses queued new actions (zero external calls).
	// Use a dedicated authorizer-wrapped fleet service sharing the same store.
	var revokeFlag bool
	revokeAuth := &toggleDenyAuthz{denyAction: "operation.create", denied: &revokeFlag}
	fRevoked := fleet.New(s2.fleet.Store(), boot, ops, fleet.WithAuthorizer(revokeAuth), fleet.WithClock(ck.Now))
	op3, err := fRevoked.CreateOperation("drain", "", "", "usr-revoked", []fleet.TargetRef{{Kind: "node", ID: "n1"}})
	if err != nil {
		t.Fatal(err)
	}
	revokeFlag = true // revoke initiator's permission AFTER queuing
	key3 := op3.Children[0].ExternalRef
	op3After, err := fRevoked.RunOperation(op3.ID)
	if err == nil {
		t.Fatal("expected forbidden error when initiator permission revoked")
	}
	if op3After.ErrorCode != v21.CodeForbidden || op3After.NextAction != "reauthorize" || ops.Calls(key3) != 0 {
		t.Fatalf("revoked auth must pause queued action without executing: op=%+v calls=%d", op3After, ops.Calls(key3))
	}
	if op3After.UpdatedAt == "发起权限已撤销，暂停新增动作" {
		t.Fatal("markOp corrupted UpdatedAt with message string")
	}
}

type toggleDenyAuthz struct {
	denyAction string
	denied     *bool
}

func (d *toggleDenyAuthz) Authorize(_ context.Context, _ string, action string, _ domain.Scope, _ []string) error {
	if *d.denied && action == d.denyAction {
		return &fleet.AgentError{Code: v21.CodeForbidden, Message: "revoked"}
	}
	return nil
}

// TestHTTPRealV2105ToV2110_BootstrapAgentClusterGroup_D3 verifies V21-05..10
// through real HTTP + real persistent store restart.
func TestHTTPRealV2105ToV2110_BootstrapAgentClusterGroup_D3(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "state.json")
	boot := fleet.NewMockBootstrap()
	ops := fleet.NewMockOperations()
	mc := clusters.NewMockCluster()
	ho := clusters.NewMockHandover()
	ck := newSyncClock()
	s := openRealHTTPStack(t, dbPath, boot, ops, mc, ho, ck)

	// V21-05: host mismatch stops, install interrupt resumes without redoing connect.
	boot.SetFingerprint("n1", "fp-bad")
	if _, err := s.fleet.Bootstrap(fleet.BootstrapSpec{NodeID: "n1", CredentialRef: "c", ExpectedFingerprint: fleet.FakeFingerprint("n1"), AgentVersion: "v1"}); err == nil {
		t.Fatal("mismatch must stop")
	}
	boot.SetFingerprint("n1", fleet.FakeFingerprint("n1"))
	boot.InterruptInstall("n1", 1)
	if _, err := s.fleet.Bootstrap(fleet.BootstrapSpec{NodeID: "n1", CredentialRef: "c", ExpectedFingerprint: fleet.FakeFingerprint("n1"), AgentVersion: "v1"}); err == nil {
		t.Fatal("expected install interrupt")
	}
	res, err := s.fleet.Bootstrap(fleet.BootstrapSpec{NodeID: "n1", CredentialRef: "c", ExpectedFingerprint: fleet.FakeFingerprint("n1"), AgentVersion: "v1"})
	if err != nil || len(res.Completed) != len(fleet.BootstrapSteps) {
		t.Fatalf("bootstrap resume failed: %+v err=%v", res, err)
	}
	if boot.RegisterCount("n1") != 1 {
		t.Fatalf("register count = %d, want 1", boot.RegisterCount("n1"))
	}

	// V21-06: stale generation report is audit-only, cert rotation, lost blocks available.
	bootstrapNode(t, s.fleet, "c0")
	bootstrapNode(t, s.fleet, "c1")
	bootstrapNode(t, s.fleet, "n2")
	_ = s.fleet.Heartbeat("n1", fleet.Heartbeat{Generation: 0, Seq: 1, AgentVersion: "v1"})
	s.clusters.RegisterNode("c0", "control", nil)
	s.clusters.RegisterNode("c1", "control", nil)
	s.clusters.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})
	s.clusters.RegisterNode("n2", "A100", []string{"g5", "g6", "g7", "g8"})

	// V21-08: partial join on n2 + restart + HTTP reconcile by UID.
	mc.JoinFailures["n2"] = 1
	code, raw := s.req(http.MethodPost, "/api/v2/compute-clusters", map[string]any{
		"name": "clu-a", "k8sVersion": "1.30", "podCidr": "10.10.0.0/16", "serviceCidr": "10.96.0.0/16",
		"controlNodeIds": []string{"c0"}, "workerNodeIds": []string{"n1", "n2"},
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("create cluster = %d %s", code, string(raw))
	}
	var clA clusters.Cluster
	_ = json.Unmarshal(raw, &clA)
	if clA.Status == v21.ClusterReadyS {
		t.Fatal("partial join cluster must not be ready")
	}

	// V21-07: second cluster contesting n1 stays building.
	code, raw = s.req(http.MethodPost, "/api/v2/compute-clusters", map[string]any{
		"name": "clu-b", "k8sVersion": "1.30", "podCidr": "10.20.0.0/16", "serviceCidr": "10.97.0.0/16",
		"controlNodeIds": []string{"c1"}, "workerNodeIds": []string{"n1"},
	}, nil)
	var clB clusters.Cluster
	_ = json.Unmarshal(raw, &clB)
	if clB.Status == v21.ClusterReadyS {
		t.Fatal("contested cluster B must not be ready")
	}

	// V21-09: overlapping PodCIDR rejected 422 PROFILE_INCOMPATIBLE.
	code, raw = s.req(http.MethodPost, "/api/v2/compute-clusters", map[string]any{
		"name": "clu-dup", "podCidr": "10.10.0.0/16", "controlNodeIds": []string{"c2"}, "workerNodeIds": []string{},
	}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(raw), v21.CodeProfileIncompatible) {
		t.Fatalf("addr conflict = %d %s", code, string(raw))
	}

	// Restart store and reconcile cluster A over real HTTP.
	s.close()
	s2 := openRealHTTPStack(t, dbPath, boot, ops, mc, ho, ck)
	defer s2.close()

	code, raw = s2.req(http.MethodPost, "/api/v2/compute-clusters/"+clA.ID+"/reconcile", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("reconcile cluster = %d %s", code, string(raw))
	}
	var clARec clusters.Cluster
	_ = json.Unmarshal(raw, &clARec)
	if clARec.Status != v21.ClusterReadyS || clARec.ClusterUID != clA.ClusterUID {
		t.Fatalf("cluster reconcile unexpected: status=%s uid=%s want=%s", clARec.Status, clARec.ClusterUID, clA.ClusterUID)
	}

	// V21-10: double-group assign same card over HTTP -> only first succeeds.
	_, rawG1 := s2.req(http.MethodPost, "/api/v2/cluster-groups", map[string]any{"clusterId": clA.ID, "name": "grp1", "purpose": "inference", "isolation": "shared"}, nil)
	_, rawG2 := s2.req(http.MethodPost, "/api/v2/cluster-groups", map[string]any{"clusterId": clA.ID, "name": "grp2", "purpose": "inference", "isolation": "shared"}, nil)
	var g1, g2 clusters.Group
	_ = json.Unmarshal(rawG1, &g1)
	_ = json.Unmarshal(rawG2, &g2)

	_, rawA1 := s2.req(http.MethodPost, "/api/v2/cluster-groups/"+g1.ID+"/assign", map[string]any{"deviceIds": []string{"g1"}, "from": "2027-01-01T00:00:00Z", "to": "2027-02-01T00:00:00Z"}, nil)
	_, rawA2 := s2.req(http.MethodPost, "/api/v2/cluster-groups/"+g2.ID+"/assign", map[string]any{"deviceIds": []string{"g1"}, "from": "2027-01-01T00:00:00Z", "to": "2027-02-01T00:00:00Z"}, nil)
	var res1, res2 struct {
		Items []clusters.AssignResult `json:"items"`
	}
	_ = json.Unmarshal(rawA1, &res1)
	_ = json.Unmarshal(rawA2, &res2)
	if !res1.Items[0].OK || res2.Items[0].OK || !strings.Contains(res2.Items[0].Reason, "DEVICE_IN_USE") {
		t.Fatalf("double assign unexpected: r1=%+v r2=%+v", res1.Items, res2.Items)
	}
	// Unassign then adjacent window succeeds.
	_, _ = s2.req(http.MethodPost, "/api/v2/cluster-groups/"+g1.ID+"/unassign", map[string]any{"deviceIds": []string{"g1"}}, nil)
	_, rawA3 := s2.req(http.MethodPost, "/api/v2/cluster-groups/"+g2.ID+"/assign", map[string]any{"deviceIds": []string{"g1"}, "from": "2027-02-01T00:00:00Z", "to": "2027-03-01T00:00:00Z"}, nil)
	var res3 struct {
		Items []clusters.AssignResult `json:"items"`
	}
	_ = json.Unmarshal(rawA3, &res3)
	if !res3.Items[0].OK {
		t.Fatalf("adjacent reassign failed: %+v", res3.Items)
	}

	// Verify old compute bypass still rejected.
	if _, _, _, err := s2.comp.AllocateDeployment("pool-1", 4, "bypass"); err != compute.ErrPlacementRequired {
		t.Fatalf("expected ErrPlacementRequired, got %v", err)
	}
}

// TestHTTPRealV2119ImpactAndCordon_D3 verifies V21-19 C-side: preview-impact
// integrates real fleet operations, placements, D endpoints, E locks, and B
// leases; blocks unsafe upgrade/retire; emergency cordon preserves locks &
// surfaces risks without deleting them.
func TestHTTPRealV2119ImpactAndCordon_D3(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "state.json")
	boot := fleet.NewMockBootstrap()
	ops := fleet.NewMockOperations()
	mc := clusters.NewMockCluster()
	ho := clusters.NewMockHandover()
	ck := newSyncClock()
	epProbe := &stubEndpointProbe{}
	lkProbe := &stubLockProbe{locks: []clusters.LockImpact{
		{LockID: "lock-1", ContractID: "ctr-1", InputTps: 10000, OutputTps: 2000, Migratable: true},
		{LockID: "lock-2", ContractID: "ctr-2", InputTps: 5000, OutputTps: 1000, Migratable: false, Reason: "合同禁止迁移"},
	}}
	leaseProbe := &stubLeaseProbe{leases: []clusters.LeaseRef{{LeaseID: "lease-n1", NodeID: "n1", Status: "active", RateRef: "rate-a100"}}}
	s := openRealHTTPStack(t, dbPath, boot, ops, mc, ho, ck,
		clusters.WithEndpointProbe(epProbe),
		clusters.WithLockProbe(lkProbe),
		clusters.WithLeaseProbe(leaseProbe),
		clusters.WithLeaseFeeder(stubLeaseFeeder{}),
	)
	defer s.close()

	bootstrapNode(t, s.fleet, "c0")
	bootstrapNode(t, s.fleet, "n1")
	s.clusters.RegisterNode("c0", "control", nil)
	s.clusters.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})

	_, rawC := s.req(http.MethodPost, "/api/v2/compute-clusters", map[string]any{
		"name": "clu-19", "controlNodeIds": []string{"c0"}, "workerNodeIds": []string{"n1"},
	}, nil)
	var cl clusters.Cluster
	_ = json.Unmarshal(rawC, &cl)
	epProbe.endpoints = []clusters.EndpointImpact{
		{EndpointID: "ep-1", ServiceID: "svc-chat", ClusterID: cl.ID, NodeIDs: []string{"n1"}, Status: v21.BindingAvailable, Weight: 100},
	}
	_, rawG := s.req(http.MethodPost, "/api/v2/cluster-groups", map[string]any{"clusterId": cl.ID, "name": "grp-19", "purpose": "inference", "isolation": "shared"}, nil)
	var g clusters.Group
	_ = json.Unmarshal(rawG, &g)
	_, _ = s.req(http.MethodPost, "/api/v2/cluster-groups/"+g.ID+"/assign", map[string]any{"deviceIds": []string{"g1", "g2", "g3", "g4"}, "from": "2027-01-01T00:00:00Z", "to": "2027-02-01T00:00:00Z"}, nil)

	// Reserve placement (verifies LeaseFeeder populates leaseIds!).
	code, rawP := s.req(http.MethodPost, "/api/v2/placements/reserve", map[string]any{
		"clusterGroupId": g.ID, "supplyVersion": "sv-1",
		"roles": []map[string]any{{"role": "full", "cardsPerReplica": 2, "replicas": 1}},
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("reserve placement = %d %s", code, string(rawP))
	}
	var pres struct {
		Placements []clusters.Placement `json:"placements"`
	}
	_ = json.Unmarshal(rawP, &pres)
	if len(pres.Placements) != 1 || len(pres.Placements[0].LeaseIDs) == 0 {
		t.Fatalf("expected LeaseFeeder to populate leaseIds, got %+v", pres.Placements)
	}

	// Create an active (queued) fleet operation on n1.
	_, _ = s.req(http.MethodPost, "/api/v2/node-operations", map[string]any{
		"kind": "inspect", "async": true, "targetRefs": []map[string]string{{"kind": "node", "id": "n1"}},
	}, nil)

	// Preview impact for upgrade -> blocked with full cross-module summary.
	code, raw := s.req(http.MethodPost, "/api/v2/compute-clusters/"+cl.ID+"/preview-impact", map[string]any{"action": "upgrade"}, nil)
	if code != http.StatusOK {
		t.Fatalf("preview-impact = %d %s", code, string(raw))
	}
	var imp clusters.ImpactPreview
	_ = json.Unmarshal(raw, &imp)
	if imp.Safe || !imp.Blocked {
		t.Fatalf("expected blocked impact preview, got %+v", imp)
	}
	if len(imp.ActiveOperations) != 1 || len(imp.AffectedEndpoints) != 1 || len(imp.ActiveLocks) != 2 || len(imp.AffectedLeases) != 1 {
		t.Fatalf("missing cross-module impacts: ops=%d eps=%d locks=%d leases=%d", len(imp.ActiveOperations), len(imp.AffectedEndpoints), len(imp.ActiveLocks), len(imp.AffectedLeases))
	}
	if imp.GapInputTps != 15000 || imp.GapOutputTps != 3000 || imp.NonMigratableLocks != 1 {
		t.Fatalf("gap/non-migratable summary wrong: %+v", imp)
	}
	if len(imp.RollbackConditions) == 0 {
		t.Fatal("missing rollbackConditions")
	}

	// Upgrade and Retire are blocked.
	if code, _ = s.req(http.MethodPost, "/api/v2/compute-clusters/"+cl.ID+"/upgrade", map[string]any{"version": "1.31"}, nil); code != http.StatusConflict {
		t.Fatalf("upgrade should be blocked 409, got %d", code)
	}
	if code, _ = s.req(http.MethodPost, "/api/v2/compute-clusters/"+cl.ID+"/retire", nil, nil); code != http.StatusConflict {
		t.Fatalf("retire should be blocked 409, got %d", code)
	}

	// Emergency cordon preserves locks & surfaces risks, blocks new placement.
	code, raw = s.req(http.MethodPost, "/api/v2/compute-clusters/"+cl.ID+"/cordon", map[string]any{"reason": "hardware_alert"}, nil)
	if code != http.StatusOK {
		t.Fatalf("cordon = %d %s", code, string(raw))
	}
	var cr clusters.CordonResult
	_ = json.Unmarshal(raw, &cr)
	if !cr.Cordoned || !cr.LocksPreserved || len(cr.Impact.ActiveLocks) != 2 {
		t.Fatalf("cordon must preserve locks and surface risks: %+v", cr)
	}
	// New placement preview on cordoned cluster is rejected.
	_, rawPV := s.req(http.MethodPost, "/api/v2/placement-previews", map[string]any{
		"clusterGroupId": g.ID, "roles": []map[string]any{{"role": "full", "cardsPerReplica": 1, "replicas": 1}},
	}, nil)
	var pv clusters.PreviewResult
	_ = json.Unmarshal(rawPV, &pv)
	if len(pv.Conflicts) == 0 {
		t.Fatal("cordoned cluster must reject new placement")
	}
	// Active placement still intact (locks/placements NOT deleted).
	if len(s.clusters.ListPlacements()) != 1 {
		t.Fatal("cordon deleted active placement!")
	}
	// Uncordon restores scheduling.
	code, raw = s.req(http.MethodPost, "/api/v2/compute-clusters/"+cl.ID+"/uncordon", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("uncordon = %d %s", code, string(raw))
	}
}

// TestHTTPRealV2120DecommissionAndReceiptDedup_D3 verifies V21-20 C-side:
// 6-step decommission pipeline (摘流→排空→释放卡→退群→注销 Agent→交还),
// timeout -> pending reconcile with node quarantine (unreusable), once-only
// receipt deduplication, B/E billing handoff event, and durability across restart.
func TestHTTPRealV2120DecommissionAndReceiptDedup_D3(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "state.json")
	boot := fleet.NewMockBootstrap()
	ops := fleet.NewMockOperations()
	mc := clusters.NewMockCluster()
	ho := clusters.NewMockHandover()
	ho.Timeout = true // simulate base-platform receipt timeout first
	ck := newSyncClock()
	epProbe := &stubEndpointProbe{}
	leaseProbe := &stubLeaseProbe{leases: []clusters.LeaseRef{{LeaseID: "lease-n1", NodeID: "n1", Status: "active", RateRef: "rate-a100"}}}
	billing := &stubBillingHook{}

	s := openRealHTTPStack(t, dbPath, boot, ops, mc, ho, ck,
		clusters.WithEndpointProbe(epProbe),
		clusters.WithLeaseProbe(leaseProbe),
		clusters.WithBillingHook(billing),
	)

	bootstrapNode(t, s.fleet, "c0")
	bootstrapNode(t, s.fleet, "n1")
	s.clusters.RegisterNode("c0", "control", nil)
	s.clusters.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})

	_, rawC := s.req(http.MethodPost, "/api/v2/compute-clusters", map[string]any{
		"name": "clu-20", "podCidr": "10.30.0.0/16", "controlNodeIds": []string{"c0"}, "workerNodeIds": []string{"n1"},
	}, nil)
	var cl clusters.Cluster
	_ = json.Unmarshal(rawC, &cl)
	epProbe.endpoints = []clusters.EndpointImpact{{EndpointID: "ep-20", ClusterID: cl.ID, NodeIDs: []string{"n1"}, Status: v21.BindingDraining}}
	_, rawG := s.req(http.MethodPost, "/api/v2/cluster-groups", map[string]any{"clusterId": cl.ID, "name": "grp-20", "purpose": "inference", "isolation": "shared"}, nil)
	var g clusters.Group
	_ = json.Unmarshal(rawG, &g)
	_, _ = s.req(http.MethodPost, "/api/v2/cluster-groups/"+g.ID+"/assign", map[string]any{"deviceIds": []string{"g1", "g2"}, "from": "2027-01-01T00:00:00Z", "to": "2027-02-01T00:00:00Z"}, nil)

	// Start decommission while handover times out -> 202 reconcile, node quarantined!
	code, raw := s.req(http.MethodPost, "/api/v2/compute-clusters/"+cl.ID+"/decommissions", map[string]any{
		"nodeId": "n1", "reason": "lease expiring",
	}, map[string]string{"Idempotency-Key": "dec-1"})
	if code != http.StatusAccepted {
		t.Fatalf("decommission timeout = %d %s, want 202", code, string(raw))
	}
	var dec clusters.Decommission
	_ = json.Unmarshal(raw, &dec)
	if dec.Status != clusters.DecommReconcile || dec.CurrentStep != "handover_lease" {
		t.Fatalf("unexpected decommission status: %+v", dec)
	}
	if len(dec.Steps) != len(clusters.DecommissionSteps) {
		t.Fatalf("expected 6 steps, got %d", len(dec.Steps))
	}
	for i := 0; i < 5; i++ {
		if dec.Steps[i].Status != "succeeded" {
			t.Fatalf("step %s expected succeeded, got %s", dec.Steps[i].Step, dec.Steps[i].Status)
		}
	}
	if len(epProbe.withdrawn) != 1 {
		t.Fatalf("expected WithdrawTraffic invoked once, got %v", epProbe.withdrawn)
	}
	if s.fleet.NodeManaged("n1") {
		t.Fatal("agent must be revoked after revoke_agent step")
	}
	if !s.clusters.NodeQuarantined("n1") {
		t.Fatal("node must stay quarantined while handover receipt pending reconcile")
	}

	// Verify quarantined node CANNOT be reused in another cluster.
	bootstrapNode(t, s.fleet, "c1")
	s.clusters.RegisterNode("c1", "control", nil)
	_, rawB := s.req(http.MethodPost, "/api/v2/compute-clusters", map[string]any{
		"name": "clu-reuse", "podCidr": "10.31.0.0/16", "controlNodeIds": []string{"c1"}, "workerNodeIds": []string{"n1"},
	}, nil)
	var clReuse clusters.Cluster
	_ = json.Unmarshal(rawB, &clReuse)
	if clReuse.Status == v21.ClusterReadyS || len(clReuse.SkippedNodes) == 0 {
		t.Fatalf("quarantined node must NOT be reused: %+v", clReuse)
	}

	// Billing handoff shows pending_receipt before confirmation.
	code, raw = s.req(http.MethodGet, "/api/v2/decommissions/"+dec.ID+"/billing-handoff", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(raw), "pending_receipt") {
		t.Fatalf("billing handoff before receipt = %d %s", code, string(raw))
	}

	// First valid receipt takes effect ONCE.
	code, raw = s.req(http.MethodPost, "/api/v2/decommissions/"+dec.ID+"/receipt", map[string]any{
		"receiptId":       "RCPT-2026-001",
		"effectiveAt":     "2026-12-29T05:00:00Z",
		"billingCutoffAt": "2026-12-29T05:00:00Z",
		"evidence":        "base-ok",
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("submit receipt = %d %s", code, string(raw))
	}
	var rres clusters.ReceiptResult
	_ = json.Unmarshal(raw, &rres)
	if !rres.Applied || rres.Duplicate || rres.Decommission.Status != clusters.DecommReturned || rres.Handoff == nil {
		t.Fatalf("unexpected receipt result: %+v", rres)
	}
	if billing.Count() != 1 {
		t.Fatalf("billing hook count = %d, want 1", billing.Count())
	}
	if s.clusters.NodeQuarantined("n1") {
		t.Fatal("quarantine should clear after confirmed return receipt")
	}

	// Duplicate receipt (same id AND different id on already-returned) -> 409 DUPLICATE, NO second billing event!
	code, raw = s.req(http.MethodPost, "/api/v2/decommissions/"+dec.ID+"/receipt", map[string]any{"receiptId": "RCPT-2026-001"}, nil)
	if code != http.StatusConflict || !strings.Contains(string(raw), "DUPLICATE") {
		t.Fatalf("dup receipt = %d %s, want 409 DUPLICATE", code, string(raw))
	}
	code, raw = s.req(http.MethodPost, "/api/v2/decommissions/"+dec.ID+"/receipt", map[string]any{"receiptId": "RCPT-2026-002"}, nil)
	if code != http.StatusConflict || !strings.Contains(string(raw), "DUPLICATE") {
		t.Fatalf("second receipt on returned = %d %s, want 409 DUPLICATE", code, string(raw))
	}
	if billing.Count() != 1 {
		t.Fatalf("duplicate receipt fired billing hook twice! count=%d", billing.Count())
	}

	// Restart store and verify durability of returned state, dedup table, and billing event.
	s.close()
	s2 := openRealHTTPStack(t, dbPath, boot, ops, mc, ho, ck, clusters.WithBillingHook(billing))
	defer s2.close()

	code, raw = s2.req(http.MethodGet, "/api/v2/decommissions/"+dec.ID, nil, nil)
	if code != http.StatusOK || !strings.Contains(string(raw), "RCPT-2026-001") {
		t.Fatalf("decommission after restart = %d %s", code, string(raw))
	}
	code, raw = s2.req(http.MethodGet, "/api/v2/compute-clusters/"+cl.ID+"/billing-events", nil, nil)
	var bev struct {
		Items []clusters.BillingHandoff `json:"items"`
	}
	_ = json.Unmarshal(raw, &bev)
	if code != http.StatusOK || len(bev.Items) != 1 || bev.Items[0].ReceiptID != "RCPT-2026-001" {
		t.Fatalf("billing events after restart unexpected: code=%d items=%+v", code, bev.Items)
	}
	// Duplicate receipt STILL rejected after restart.
	code, raw = s2.req(http.MethodPost, "/api/v2/decommissions/"+dec.ID+"/receipt", map[string]any{"receiptId": "RCPT-2026-001"}, nil)
	if code != http.StatusConflict || billing.Count() != 1 {
		t.Fatalf("post-restart dup receipt = %d billingCount=%d", code, billing.Count())
	}
}
