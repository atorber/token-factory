//go:build integration

package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/capacity"
	"token-factory/internal/commerce"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/m3integ"
	"token-factory/internal/planning"
	"token-factory/internal/production"
	"token-factory/internal/quality"
	"token-factory/internal/routing"
	"token-factory/internal/routing/dstore"
	"token-factory/internal/store"
	"token-factory/internal/v21"
)

const (
	integSecret = "integration-acceptance-secret-0000000000000000000000000"

	// R24 unit: 5,000 input / 1,000 output Token/s.
	iUnitIn  = int64(5000)
	iUnitOut = int64(1000)

	// Half-open windows (left-closed, right-open) matching the E suite.
	iW0  = "2027-01-01T00:00:00Z"
	iW0b = "2027-01-15T00:00:00Z"
	iW1  = "2027-02-01T00:00:00Z"
	iW2  = "2027-03-01T00:00:00Z"

	// D deterministic clock.
	iDNow   = "2026-01-02T03:04:05Z"
	iENow   = "2027-01-01T00:00:00Z"
	iDeptID = "dept-default"

	// Subjects.
	iPlanner  = "usr-i-planner"
	iCommerce = "usr-i-commerce"
	iOps      = "usr-i-ops"
	iStranger = "usr-i-stranger"
)

type ienv struct {
	t      *testing.T
	st     *store.Store
	mgr    *auth.Manager
	srv    *httptest.Server
	client *http.Client
	data   string // isolated DATA_FILE
	objDir string // isolated OBJECT_DIR

	qualitySvc  *quality.Service
	planningSvc *planning.Service
	routeSvc    *routing.Service
	prodSvc     *production.Service

	// supplyByRevision is the D binding → EndpointSupply closure resolved by the
	// routing service (C3/DIFF-4). Tests populate it before creating bindings.
	supplyByRevision map[string]routing.EndpointSupply
}

type iresp struct {
	Code int
	Body []byte
}

func (r iresp) String() string { return string(r.Body) }

func iMeta(id string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: iDNow, UpdatedAt: iDNow, ActorID: "system"}
}

var iKeySeq int64

// newIEnv boots an isolated store (temp DATA_FILE + temp OBJECT_DIR), identity,
// and assembles the same services cmd/server/main.go wires — D store-backed
// collections, E capacity/planning/commerce, and the D→E supply qualifier — over
// a real HTTP server.
func newIEnv(t *testing.T, opts ...planning.Option) *ienv {
	t.Helper()
	root := t.TempDir()
	dataFile := filepath.Join(root, "state.json")
	// OBJECT_DIR lives in its own isolated temp dir, never inside the store's
	// (must-be-empty-to-seed) directory.
	objDir := filepath.Join(t.TempDir(), "objects")
	if err := os.MkdirAll(objDir, 0700); err != nil {
		t.Fatalf("mkdir object dir: %v", err)
	}

	st, err := store.Open(dataFile, nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager(integSecret)
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	seedISubject(t, st, iPlanner, "planner", []string{
		"capacity.read", "reservation.write", "reservation.read", "plan.read",
		"binding.read", "placement.read", "eligibility.read",
	})
	seedISubject(t, st, iCommerce, "commerce", []string{
		"customer.write", "customer.read", "price.publish", "price.read", "contract.write", "contract.read",
		"contract.sign", "contract.activate", "project.manage", "entitlement.read", "capacity.read", "reservation.read",
	})
	seedISubject(t, st, iOps, "ops", []string{
		"binding.manage", "binding.read", "placement.manage", "placement.read",
		"eligibility.manage", "eligibility.read", "line.read", "recipe.read", "routing.policy",
	})
	_ = iStranger // seeded implicitly: no membership/grants → default deny.

	dClock := func() time.Time {
		tm, _ := time.Parse(time.RFC3339, iDNow)
		return tm
	}
	eClock := func() string { return iENow }
	eTime := func() time.Time {
		tm, _ := time.Parse(time.RFC3339, iENow)
		return tm
	}

	supplyByRevision := map[string]routing.EndpointSupply{}

	// D-track services over the REAL store (no dstore in-memory adapter).
	prodSvc := production.New(st, svc, production.NewMockRuntime(dClock),
		production.WithSubjectResolver(svc.SubjectFromRequest),
		production.WithPlacementsStore(dstore.NewStoreCollection[production.StoredLinePlacement](st, dstore.LinePlacementsSlot)),
		production.WithClock(dClock))
	qualitySvc := quality.New(st, svc, quality.WithAuthManager(mgr),
		quality.WithEligibilityStore(dstore.NewStoreCollection[quality.SupplyEligibility](st, dstore.SupplyEligibilitiesSlot)),
		quality.WithNow(func() string { return iDNow }))

	// M3 wiring: routing over the single-writer store with the D binding store and
	// the binding → EndpointSupply closure.
	m3w := m3integ.New(m3integ.Deps{
		Store:    st,
		Authz:    svc,
		Subject:  svc.SubjectFromRequest,
		Upstream: routing.NewMockUpstream(nil),
		Clock:    dClock,
		RoutingOptions: []routing.Option{
			routing.WithBindingsStore(dstore.NewStoreCollection[v21.ServiceBinding](st, dstore.ServiceBindingsSlot)),
			routing.WithSupplyResolver(func(b routing.ServiceBinding) routing.EndpointSupply {
				return supplyByRevision[b.LineRevisionID]
			}),
		},
	})

	// E-track planning/commerce over the same store, with the D supply qualifier.
	pOpts := []planning.Option{
		planning.WithM1Store(st),
		planning.WithSubjectResolver(svc.SubjectFromRequest),
		planning.WithClock(eClock),
		planning.WithSupplyQualifier(func(supplyID string) (string, bool, bool) {
			e, ok := qualitySvc.CurrentEligibility(supplyID)
			if !ok {
				return "", false, false
			}
			return e.SupplyVersion, e.Eligible, true
		}),
	}
	pOpts = append(pOpts, opts...)
	planningSvc := planning.New(st, svc, pOpts...)
	commerceSvc := commerce.New(st, svc, commerce.WithCapacityLocker(planningSvc), commerce.WithM1Store(st),
		commerce.WithAuthenticator(mgr), commerce.WithClock(eTime))
	capSvc := capacity.New(st, svc, capacity.WithSubjectResolver(svc.SubjectFromRequest))

	mux := http.NewServeMux()
	// Frozen M0-M4 capacity surface (also proves D routes do not shadow it).
	capSvc.Register(mux)
	commerceSvc.Register(mux)
	planningSvc.Register(mux)
	// D-track surfaces, assembled identically to main.go.
	prodSvc.RegisterPlacements(mux)
	qualitySvc.RegisterEligibility(mux)
	m3w.Routing.RegisterServiceBindings(mux)

	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)

	return &ienv{
		t: t, st: st, mgr: mgr, srv: srv, client: srv.Client(),
		data: dataFile, objDir: objDir,
		qualitySvc: qualitySvc, planningSvc: planningSvc, routeSvc: m3w.Routing, prodSvc: prodSvc,
		supplyByRevision: supplyByRevision,
	}
}

func seedISubject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		ids := &s.Identity
		ids.Members = append(ids.Members, domain.Membership{Metadata: iMeta("mem-" + subject), Subject: subject, Department: iDeptID, Enabled: true})
		for _, a := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{
				Metadata: iMeta("g-" + subject + "-" + a), Subject: subject, Department: iDeptID,
				Role: role, Action: a, Scope: domain.Scope{FactoryID: domain.DefaultFactoryID}, Effect: "allow",
			})
		}
		return nil
	}); err != nil {
		t.Fatalf("seed subject %s: %v", subject, err)
	}
}

func (e *ienv) token(subject string) string {
	e.t.Helper()
	tok, _, err := e.mgr.Sign(&domain.User{ID: subject, Username: subject, Role: domain.Role("planner")}, 24*time.Hour)
	if err != nil {
		e.t.Fatalf("sign %s: %v", subject, err)
	}
	return tok
}

// do sends one real HTTP request; every POST gets a unique Idempotency-Key unless
// the caller supplies one. Extra headers are "Name: value".
func (e *ienv) do(method, path, subject string, body any, headers ...string) iresp {
	e.t.Helper()
	var rdr io.Reader = bytes.NewReader(nil)
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal body: %v", err)
		}
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, e.srv.URL+path, rdr)
	if err != nil {
		e.t.Fatalf("new request %s %s: %v", method, path, err)
	}
	req.Header.Set("Content-Type", "application/json")
	if subject != "" {
		req.Header.Set("Authorization", "Bearer "+e.token(subject))
	}
	hasIdem := false
	for _, kv := range headers {
		i := strings.IndexByte(kv, ':')
		key, val := strings.TrimSpace(kv[:i]), strings.TrimSpace(kv[i+1:])
		if key == "Idempotency-Key" {
			hasIdem = true
		}
		req.Header.Set(key, val)
	}
	if method == http.MethodPost && !hasIdem {
		req.Header.Set("Idempotency-Key", fmt.Sprintf("i-%d", atomic.AddInt64(&iKeySeq, 1)))
	}
	resp, err := e.client.Do(req)
	if err != nil {
		e.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return iresp{Code: resp.StatusCode, Body: data}
}

type iErr struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details"`
}

func (e *ienv) wantError(r iresp, status int, code string) iErr {
	e.t.Helper()
	var out iErr
	if err := json.Unmarshal(r.Body, &out); err != nil {
		e.t.Fatalf("body is not an API error: %v\n%s", err, r)
	}
	if r.Code != status || out.Code != code {
		e.t.Fatalf("want %d %s, got %d %s (%s)", status, code, r.Code, out.Code, r)
	}
	return out
}

// ---- fixtures ----

type iSnap struct {
	id              string
	line            string
	start, end      string
	sellIn, sellOut int64
	joints          [][2]int64
}

func seedIFixture(t *testing.T, e *ienv, lines []domain.Line, snaps []iSnap) {
	t.Helper()
	if err := e.st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines, lines...)
		for _, sn := range snaps {
			jps := make([]domain.JointPoint, 0, len(sn.joints))
			for _, j := range sn.joints {
				jps = append(jps, domain.JointPoint{InputTps: j[0], OutputTps: j[1]})
			}
			s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots, domain.CapacitySnapshot{
				Metadata: iMeta(sn.id), LineID: sn.line, Scenario: "default", Start: sn.start, End: sn.end,
				Topology: "mixed", InputTps: sn.sellIn, OutputTps: sn.sellOut, Bottleneck: "mixed",
				JointPoints: jps, SellableInputTps: sn.sellIn, SellableOutputTps: sn.sellOut,
			})
		}
		return nil
	}); err != nil {
		t.Fatalf("seed fixture: %v", err)
	}
}

func iLine(id, topology, status string) domain.Line {
	return domain.Line{Metadata: iMeta(id), Name: "line-" + id, ModelID: "model-x", RecipeVersionID: "rv-1", Topology: topology, Status: status}
}

func iUnits(n int64) (int64, int64) { return n * iUnitIn, n * iUnitOut }

// seedR24 installs the R24 6/4 fixture: line A (split, 6 units) commits
// 30,000/6,000 and line B (mixed, 4 units) commits 20,000/4,000; total 10 units.
func seedR24(t *testing.T, e *ienv) {
	t.Helper()
	seedIFixture(t, e,
		[]domain.Line{iLine("ln-a", "split", "serving"), iLine("ln-b", "mixed", "serving")},
		[]iSnap{
			{id: "cs-a", line: "ln-a", start: iW0, end: iW1, sellIn: 6 * iUnitIn, sellOut: 6 * iUnitOut, joints: [][2]int64{{6 * iUnitIn, 6 * iUnitOut}}},
			{id: "cs-b", line: "ln-b", start: iW0, end: iW1, sellIn: 4 * iUnitIn, sellOut: 4 * iUnitOut, joints: [][2]int64{{4 * iUnitIn, 4 * iUnitOut}}},
		})
}

// ---- E-track real write entrypoints ----

func (e *ienv) lock(lineID, si, ws, we string, in, out int64, extra map[string]any, headers ...string) iresp {
	e.t.Helper()
	body := map[string]any{"contractId": "c-int", "serviceItemId": si, "windowStart": ws, "windowEnd": we, "inputTps": in, "outputTps": out, "reason": "集成验收锁定"}
	if lineID != "" {
		body["lineId"] = lineID
	}
	for k, v := range extra {
		body[k] = v
	}
	return e.do(http.MethodPost, "/api/v2/reservations", iPlanner, body, headers...)
}

func (e *ienv) lockUnits(lineID, si, ws, we string, n int64, extra map[string]any) domain.Reservation {
	e.t.Helper()
	in, out := iUnits(n)
	r := e.lock(lineID, si, ws, we, in, out, extra)
	if r.Code != http.StatusCreated {
		e.t.Fatalf("reserve %s/%s [%s,%s) %d units: %d %s", lineID, si, ws, we, n, r.Code, r)
	}
	var res struct {
		Reservations []domain.Reservation `json:"reservations"`
	}
	_ = json.Unmarshal(r.Body, &res)
	if len(res.Reservations) != 1 {
		e.t.Fatalf("reserve response = %s", r)
	}
	return res.Reservations[0]
}

func (e *ienv) lockUnitsWant(lineID, si, ws, we string, n int64, status int, code string, extra map[string]any) iErr {
	e.t.Helper()
	in, out := iUnits(n)
	return e.wantError(e.lock(lineID, si, ws, we, in, out, extra), status, code)
}

func (e *ienv) move(res domain.Reservation, ws, we, lineID, version string) iresp {
	e.t.Helper()
	body := map[string]any{"windowStart": ws, "windowEnd": we, "reason": "集成验收移动"}
	if lineID != "" {
		body["lineId"] = lineID
	}
	if version != "" {
		body["supplyVersion"] = version
	}
	return e.do(http.MethodPost, "/api/v2/reservations/"+res.ID+"/move", iPlanner, body, fmt.Sprintf("If-Match: %q", fmt.Sprint(res.Version)))
}

func (e *ienv) release(res domain.Reservation) iresp {
	e.t.Helper()
	return e.do(http.MethodPost, "/api/v2/reservations/"+res.ID+"/release", iPlanner,
		map[string]any{"reason": "集成验收释放"}, fmt.Sprintf("If-Match: %q", fmt.Sprint(res.Version)))
}

// ---- reads ----

type iPoint struct {
	LedgerID     string `json:"ledgerId"`
	LineID       string `json:"lineId"`
	WindowStart  string `json:"windowStart"`
	WindowEnd    string `json:"windowEnd"`
	CommittedIn  int64  `json:"committedInputTps"`
	LockedIn     int64  `json:"lockedInputTps"`
	SellableIn   int64  `json:"sellableInputTps"`
	GapIn        int64  `json:"gapInputTps"`
	CommittedOut int64  `json:"committedOutputTps"`
	LockedOut    int64  `json:"lockedOutputTps"`
	SellableOut  int64  `json:"sellableOutputTps"`
	GapOut       int64  `json:"gapOutputTps"`

	SupplyID       string `json:"supplyId"`
	SupplyVersion  string `json:"supplyVersion"`
	Eligible       bool   `json:"eligible"`
	Authoritative  bool   `json:"authoritative"`
	BlockedByMaint bool   `json:"blockedByMaintenance"`
	BottleneckID   string `json:"bottleneckBudgetId"`
}

type iPage struct {
	Items []iPoint `json:"items"`
}

func (e *ienv) points(path string) []iPoint {
	e.t.Helper()
	r := e.do(http.MethodGet, path, iPlanner, nil)
	if r.Code != http.StatusOK {
		e.t.Fatalf("GET %s: %d %s", path, r.Code, r)
	}
	var page iPage
	if err := json.Unmarshal(r.Body, &page); err != nil {
		e.t.Fatalf("GET %s: %v (%s)", path, err, r)
	}
	return page.Items
}

func (e *ienv) ledgers() []iPoint { return e.points("/api/v2/capacity/ledgers?limit=100") }

func (e *ienv) supplyVersionOf(lineID, ws, we string) (string, bool) {
	e.t.Helper()
	for _, p := range e.points("/api/v2/capacity/supply?lineId=" + lineID + "&windowStart=" + ws + "&windowEnd=" + we) {
		if p.LineID == lineID && p.WindowStart >= ws && p.WindowEnd <= we {
			return p.SupplyVersion, p.Eligible
		}
	}
	e.t.Fatalf("no supply window for %s over [%s,%s)", lineID, ws, we)
	return "", false
}

func (e *ienv) state() domain.M2State {
	var m domain.M2State
	e.st.ReadM2(func(st domain.M2State) { m = st })
	return m
}

func totals(pts []iPoint) (c, l, s, g [2]int64) {
	for _, p := range pts {
		c[0] += p.CommittedIn
		c[1] += p.CommittedOut
		l[0] += p.LockedIn
		l[1] += p.LockedOut
		s[0] += p.SellableIn
		s[1] += p.SellableOut
		g[0] += p.GapIn
		g[1] += p.GapOut
	}
	return
}

func setSellable(t *testing.T, e *ienv, snapID string, in, out int64) {
	t.Helper()
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M1.CapacitySnapshots {
			if s.M1.CapacitySnapshots[i].ID == snapID {
				s.M1.CapacitySnapshots[i].SellableInputTps = in
				s.M1.CapacitySnapshots[i].SellableOutputTps = out
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

type iSummary struct {
	CommittedIn  int64    `json:"committedInputTps"`
	LockedIn     int64    `json:"lockedInputTps"`
	SellableIn   int64    `json:"sellableInputTps"`
	GapIn        int64    `json:"gapInputTps"`
	CommittedOut int64    `json:"committedOutputTps"`
	LockedOut    int64    `json:"lockedOutputTps"`
	SellableOut  int64    `json:"sellableOutputTps"`
	GapOut       int64    `json:"gapOutputTps"`
	BySupply     []iPoint `json:"bySupply"`
}

func (e *ienv) summary(ws, we string) iSummary {
	e.t.Helper()
	r := e.do(http.MethodGet, "/api/v2/capacity/summary?windowStart="+ws+"&windowEnd="+we, iPlanner, nil)
	if r.Code != http.StatusOK {
		e.t.Fatalf("summary: %d %s", r.Code, r)
	}
	var out iSummary
	if err := json.Unmarshal(r.Body, &out); err != nil {
		e.t.Fatal(err)
	}
	return out
}

// ---- D-track real write entrypoints ----

func (e *ienv) dPost(path string, body any, headers ...string) iresp {
	e.t.Helper()
	return e.do(http.MethodPost, path, iOps, body, headers...)
}

func (e *ienv) dGet(path string) iresp {
	e.t.Helper()
	return e.do(http.MethodGet, path, iOps, nil)
}

// ---- contract helpers (commerce activation) ----

func (e *ienv) signedContract(tag string, n int64) string {
	e.t.Helper()
	cus := e.do(http.MethodPost, "/api/v2/customers", iCommerce, map[string]any{
		"name": "客户-" + tag, "channel": "外部企业", "tenantId": "t-" + tag, "reason": "集成验收",
	})
	var c struct{ ID string `json:"id"` }
	_ = json.Unmarshal(cus.Body, &c)
	price := e.do(http.MethodPost, "/api/v2/prices", iCommerce, map[string]any{
		"skuCode": "sku-" + tag, "version": "v1",
		"rules": []map[string]any{{"kind": "standard", "inputRate": "0.40", "hitRate": "0.04", "outputRate": "0.60"}}, "reason": "集成验收",
	})
	var p struct{ ID string `json:"id"` }
	_ = json.Unmarshal(price.Body, &p)
	ct := e.do(http.MethodPost, "/api/v2/contracts", iCommerce, map[string]any{"customerId": c.ID, "reason": "集成验收"})
	if ct.Code != http.StatusCreated {
		e.t.Fatalf("create contract: %d %s", ct.Code, ct)
	}
	var contract struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(ct.Body, &contract)
	in, out := iUnits(n)
	ver := e.do(http.MethodPost, "/api/v2/contracts/"+contract.ID+"/versions", iCommerce, map[string]any{
		"serviceItems": []map[string]any{{
			"skuCode": "sku-" + tag, "guarantee": true,
			"source": map[string]any{"kind": "independent", "inputTps": in, "outputTps": out},
			"spec":   map[string]any{"sla": "99.9%"}, "validFrom": iW0, "validTo": iW1,
		}},
		"priceBaseIds": []string{p.ID}, "changeReason": "v1",
		"floorGroup": map[string]any{"name": "保底", "period": "monthly", "floorAmount": "100000"},
	})
	if ver.Code != http.StatusCreated {
		e.t.Fatalf("add version: %d %s", ver.Code, ver)
	}
	rev := e.contractRevision(contract.ID)
	sign := e.do(http.MethodPost, "/api/v2/contracts/"+contract.ID+"/sign", iCommerce, map[string]any{"reason": "签署"}, fmt.Sprintf("If-Match: %q", fmt.Sprint(rev)))
	if sign.Code != http.StatusOK {
		e.t.Fatalf("sign: %d %s", sign.Code, sign)
	}
	return contract.ID
}

func (e *ienv) contractRevision(id string) uint64 {
	e.t.Helper()
	r := e.do(http.MethodGet, "/api/v2/contracts/"+id, iCommerce, nil)
	var out struct {
		Revision uint64 `json:"revision"`
		Status   string `json:"status"`
	}
	_ = json.Unmarshal(r.Body, &out)
	return out.Revision
}

func (e *ienv) contractStatus(id string) string {
	e.t.Helper()
	r := e.do(http.MethodGet, "/api/v2/contracts/"+id, iCommerce, nil)
	var out struct {
		Status string `json:"status"`
	}
	_ = json.Unmarshal(r.Body, &out)
	return out.Status
}

func (e *ienv) activate(contractID, lineID, version string, wantStatus int, wantCode string) {
	e.t.Helper()
	rev := e.contractRevision(contractID)
	body := map[string]any{"reason": "开通"}
	if lineID != "" {
		body["lineId"] = lineID
	}
	if version != "" {
		body["supplyVersion"] = version
	}
	rec := e.do(http.MethodPost, "/api/v2/contracts/"+contractID+"/activate", iCommerce, body, fmt.Sprintf("If-Match: %q", fmt.Sprint(rev)))
	if rec.Code != wantStatus {
		e.t.Fatalf("activate %s: %d %s, want %d %s", contractID, rec.Code, rec, wantStatus, wantCode)
	}
	if wantCode != "" {
		e.wantError(rec, wantStatus, wantCode)
	}
}

// auditActions returns the audit actions recorded for a target id.
func (e *ienv) auditActions(targetID string) []string {
	var out []string
	e.st.Read(func(s *store.State) {
		for _, a := range s.Identity.Audits {
			if a.TargetID == targetID {
				out = append(out, a.Action)
			}
		}
	})
	return out
}

// pendingEvents returns the un-delivered outbox events (all when limit<=0).
func (e *ienv) pendingEvents() []platformOutbox {
	e.t.Helper()
	items, err := e.st.Pending(0)
	if err != nil {
		e.t.Fatalf("pending events: %v", err)
	}
	out := make([]platformOutbox, 0, len(items))
	for _, it := range items {
		out = append(out, platformOutbox{Type: it.Event.Type, AggregateID: it.Event.AggregateID, Revision: it.Event.Revision, Payload: it.Event.Payload})
	}
	return out
}

type platformOutbox struct {
	Type        string
	AggregateID string
	Revision    uint64
	Payload     []byte
}

func findEvent(events []platformOutbox, typ, aggregateID string) bool {
	for _, ev := range events {
		if ev.Type == typ && ev.AggregateID == aggregateID {
			return true
		}
	}
	return false
}
