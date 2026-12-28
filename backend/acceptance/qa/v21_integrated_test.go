//go:build v21qa

// Package qa hosts the independent V2.1 QA acceptance suite (batch 2: acceptance
// of the integrated B/D/E slices on main 0961d83).
//
// Unlike the per-track acceptance suites (acceptance/b|d|e|integration, which
// mostly assemble services in-process), these tests boot the REAL server binary
// (backend/cmd/server) against an isolated temporary DATA_FILE/OBJECT_DIR,
// authenticate through real /api/v1/auth/login + JWT subjects, and drive the
// real HTTP write entrypoints (POST /api/v2/reservations, /move, /release,
// contract/cost imports, D placement/preview/eligibility/binding/center/factory).
// The store is never the repository data/ dir; every test uses t.TempDir().
//
// Build tag: v21qa (excluded from default go test ./...).
//
// Run:
//
//	cd backend && go test -count=1 -tags=v21qa -v ./acceptance/qa/
package qa

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/store"
)

const (
	qaSecret = "qa-v21-acceptance-secret-0123456789abcdef"
	qaPass   = "qa-admin-pass-2026"

	w0  = "2027-01-01T00:00:00Z"
	w0b = "2027-01-15T00:00:00Z"
	w1  = "2027-02-01T00:00:00Z"
	w2  = "2027-03-01T00:00:00Z"

	unitIn  = int64(5000)
	unitOut = int64(1000)

	qaAdmin     = "usr-admin"
	qaPlanner   = "qa-planner"
	qaCommerce  = "qa-commerce"
	qaOps       = "qa-ops"
	qaFinance   = "qa-finance"
	qaStranger  = "qa-stranger"
	qaOtherFact = "qa-other-factory"
)

var (
	serverBin string
	keySeq    int64
)

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "tf-v21-qa-server-")
	if err != nil {
		fmt.Fprintln(os.Stderr, "mkdir temp:", err)
		os.Exit(1)
	}
	backendRoot, err := filepath.Abs("../..")
	if err == nil {
		bin := filepath.Join(dir, "server")
		cmd := exec.Command("go", "build", "-o", bin, "./cmd/server")
		cmd.Dir = backendRoot
		if out, buildErr := cmd.CombinedOutput(); buildErr != nil {
			fmt.Fprintf(os.Stderr, "build server: %v\n%s\n", buildErr, out)
			err = buildErr
		} else {
			serverBin = bin
		}
	}
	if err != nil {
		_ = os.RemoveAll(dir)
		os.Exit(1)
	}
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

// ---- fixtures ----

func qaMeta(id string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1,
		CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z", ActorID: "system"}
}

func qaLine(id, topology, status string) domain.Line {
	return domain.Line{Metadata: qaMeta(id), Name: "line-" + id, ModelID: "model-x",
		RecipeVersionID: "rv-" + id, Topology: topology, Status: status}
}

func qaSnap(id, line, start, end string, sellIn, sellOut int64, joints ...[2]int64) domain.CapacitySnapshot {
	jps := make([]domain.JointPoint, 0, len(joints))
	for _, j := range joints {
		jps = append(jps, domain.JointPoint{InputTps: j[0], OutputTps: j[1]})
	}
	return domain.CapacitySnapshot{Metadata: qaMeta(id), LineID: line, Scenario: "default",
		Start: start, End: end, Topology: "mixed", InputTps: sellIn, OutputTps: sellOut,
		Bottleneck: "mixed", JointPoints: jps, SellableInputTps: sellIn, SellableOutputTps: sellOut}
}

func seedSubject(st *store.Store, subject, role string, actions ...string) error {
	return st.Mutate(func(s *store.State) error {
		ids := &s.Identity
		ids.Members = append(ids.Members, domain.Membership{Metadata: qaMeta("mem-" + subject),
			Subject: subject, Department: "dept-default", Enabled: true})
		for _, a := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{Metadata: qaMeta("g-" + subject + "-" + a),
				Subject: subject, Department: "dept-default", Role: role, Action: a,
				Scope: domain.Scope{FactoryID: domain.DefaultFactoryID}, Effect: "allow"})
		}
		return nil
	})
}

func withR24Subjects(st *store.Store) error {
	if err := seedSubject(st, qaPlanner, "planner",
		"capacity.read", "reservation.write", "reservation.read", "plan.read", "plan.write",
		"demand.read", "offer.read", "inventory.read", "placement.read", "eligibility.read"); err != nil {
		return err
	}
	if err := seedSubject(st, qaCommerce, "commerce",
		"customer.write", "customer.read", "price.publish", "price.read",
		"contract.write", "contract.read", "contract.sign", "contract.activate",
		"project.manage", "entitlement.read", "capacity.read", "reservation.read"); err != nil {
		return err
	}
	if err := seedSubject(st, qaOps, "ops",
		"binding.manage", "binding.read", "placement.manage", "placement.read",
		"eligibility.manage", "eligibility.read", "line.read", "recipe.read",
		"capacity.read", "reservation.read", "reservation.write", "routing.policy"); err != nil {
		return err
	}
	return seedSubject(st, qaFinance, "finance",
		"cost.import", "cost.allocate", "cost.read", "profit.read")
}

func withR24Fixture(st *store.Store) error {
	return st.Mutate(func(s *store.State) error {
		// R24 6/4: A split = 6 units (30,000/6,000), B mixed = 4 units (20,000/4,000).
		s.M1.Lines = append(s.M1.Lines, qaLine("ln-a", "split", "serving"), qaLine("ln-b", "mixed", "serving"))
		s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots,
			qaSnap("cs-a", "ln-a", w0, w1, 6*unitIn, 6*unitOut, [2]int64{6 * unitIn, 6 * unitOut}),
			qaSnap("cs-b", "ln-b", w0, w1, 4*unitIn, 4*unitOut, [2]int64{4 * unitIn, 4 * unitOut}),
		)
		return nil
	})
}

func seedR24(st *store.Store) error {
	if err := withR24Subjects(st); err != nil {
		return err
	}
	return withR24Fixture(st)
}

// ---- isolated real-server harness ----

type qaEnv struct {
	t        *testing.T
	port     string
	dataFile string
	objDir   string
	base     string
	client   *http.Client
	mgr      *auth.Manager
	cmd      *exec.Cmd
	logs     *bytes.Buffer
	adminTok string
	tokens   map[string]string
}

func newEnv(t *testing.T, seed func(*store.Store) error) *qaEnv {
	t.Helper()
	root := t.TempDir()
	dataDir := filepath.Join(root, "data")
	dataFile := filepath.Join(dataDir, "state.json")
	objDir := filepath.Join(root, "objects")

	st, err := store.OpenWithSeed(dataFile, nil, func() *store.State {
		return &store.State{Users: []domain.User{{
			ID: qaAdmin, Username: "admin", DisplayName: "管理员",
			PasswordHash: auth.HashPassword(qaPass), Role: domain.RolePlatformAdmin, Status: "active",
		}}}
	})
	if err != nil {
		t.Fatalf("seed store: %v", err)
	}
	mgr := auth.NewManager(qaSecret)
	svc := identity.New(st, mgr, true, identity.WithBootstrapAdmin(qaAdmin, "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		_ = st.Close()
		t.Fatalf("identity bootstrap: %v", err)
	}
	if seed != nil {
		if err := seed(st); err != nil {
			_ = st.Close()
			t.Fatalf("seed fixture: %v", err)
		}
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close seeded store: %v", err)
	}

	port := freePort(t)
	e := &qaEnv{t: t, port: port, dataFile: dataFile, objDir: objDir, base: "http://127.0.0.1:" + port,
		client: &http.Client{Timeout: 15 * time.Second}, mgr: mgr, tokens: map[string]string{}}
	e.start()
	t.Cleanup(e.stop)
	e.adminTok = e.login("admin", qaPass)
	return e
}

func freePort(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("free port: %v", err)
	}
	defer l.Close()
	return fmt.Sprintf("%d", l.Addr().(*net.TCPAddr).Port)
}

func (e *qaEnv) start() {
	e.t.Helper()
	env := make([]string, 0, 8)
	for _, kv := range os.Environ() {
		key := kv
		if i := strings.IndexByte(kv, '='); i >= 0 {
			key = kv[:i]
		}
		switch key {
		case "ENABLE_DEMO", "APP_ENV", "JWT_SECRET", "BOOTSTRAP_ADMIN_PASSWORD",
			"DATA_FILE", "OBJECT_DIR", "WEB_DIST_DIR", "PORT":
			continue
		}
		env = append(env, kv)
	}
	env = append(env,
		"DATA_FILE="+e.dataFile, "OBJECT_DIR="+e.objDir, "WEB_DIST_DIR=", "PORT="+e.port,
		"JWT_SECRET="+qaSecret, "BOOTSTRAP_ADMIN_PASSWORD="+qaPass,
	)
	cmd := exec.Command(serverBin)
	cmd.Env = env
	var logs bytes.Buffer
	cmd.Stdout = &logs
	cmd.Stderr = &logs
	if err := cmd.Start(); err != nil {
		e.t.Fatalf("start server: %v", err)
	}
	e.cmd = cmd
	e.logs = &logs
	deadline := time.Now().Add(12 * time.Second)
	for time.Now().Before(deadline) {
		resp, err := e.client.Get(e.base + "/healthz")
		if err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return
			}
		}
		time.Sleep(80 * time.Millisecond)
	}
	_ = cmd.Process.Kill()
	e.t.Fatalf("server did not become healthy; log:\n%s", logs.String())
}

func (e *qaEnv) stop() {
	if e.cmd == nil || e.cmd.Process == nil {
		return
	}
	_ = e.cmd.Process.Signal(os.Interrupt)
	done := make(chan struct{})
	go func() { _, _ = e.cmd.Process.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(4 * time.Second):
		_ = e.cmd.Process.Kill()
		<-done
	}
	e.cmd = nil
	// wait until the port is released so a restart can bind it again.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		l, err := net.Listen("tcp", "127.0.0.1:"+e.port)
		if err == nil {
			_ = l.Close()
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// restart stops the server, lets the test mutate the isolated store (fixture
// fault injection / persistence assertions), then boots it again on the same
// isolated data directory (exercising WAL recovery).
func (e *qaEnv) restart(mutate func(*store.Store) error) {
	e.t.Helper()
	e.stop()
	if mutate != nil {
		st, err := store.Open(e.dataFile, nil)
		if err != nil {
			e.t.Fatalf("reopen isolated store: %v", err)
		}
		if err := mutate(st); err != nil {
			_ = st.Close()
			e.t.Fatalf("mutate isolated store: %v", err)
		}
		if err := st.Close(); err != nil {
			e.t.Fatalf("close isolated store: %v", err)
		}
	}
	e.start()
}

func (e *qaEnv) login(username, password string) string {
	e.t.Helper()
	code, body := e.raw(http.MethodPost, "/api/v1/auth/login", "", map[string]any{
		"username": username, "password": password,
	})
	if code != http.StatusOK {
		e.t.Fatalf("login %s: %d %s", username, code, body)
	}
	var out struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &out); err != nil || out.Token == "" {
		e.t.Fatalf("login %s: no token in %s", username, body)
	}
	return out.Token
}

func (e *qaEnv) token(subject string) string {
	e.t.Helper()
	if subject == "" {
		return ""
	}
	if subject == qaAdmin {
		return e.adminTok
	}
	if tok, ok := e.tokens[subject]; ok {
		return tok
	}
	tok, _, err := e.mgr.Sign(&domain.User{ID: subject, Username: subject, Role: domain.Role("planner")}, 24*time.Hour)
	if err != nil {
		e.t.Fatalf("sign %s: %v", subject, err)
	}
	e.tokens[subject] = tok
	return tok
}

func (e *qaEnv) raw(method, path, subject string, body any, headers ...string) (int, []byte) {
	e.t.Helper()
	var rdr io.Reader = bytes.NewReader(nil)
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal body: %v", err)
		}
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, e.base+path, rdr)
	if err != nil {
		e.t.Fatalf("new request %s %s: %v", method, path, err)
	}
	req.Header.Set("Content-Type", "application/json")
	if tok := e.token(subject); tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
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
		req.Header.Set("Idempotency-Key", fmt.Sprintf("qa-%d", atomic.AddInt64(&keySeq, 1)))
	}
	resp, err := e.client.Do(req)
	if err != nil {
		e.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, data
}

func (e *qaEnv) must(method, path, subject string, want int, body any, headers ...string) []byte {
	e.t.Helper()
	code, data := e.raw(method, path, subject, body, headers...)
	if code != want {
		e.t.Fatalf("%s %s: got %d %s, want %d", method, path, code, data, want)
	}
	return data
}

type apiErr struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details"`
}

func (e *qaEnv) mustErr(method, path, subject string, wantStatus int, wantCode string, body any, headers ...string) apiErr {
	e.t.Helper()
	code, data := e.raw(method, path, subject, body, headers...)
	var out apiErr
	_ = json.Unmarshal(data, &out)
	if code != wantStatus || out.Code != wantCode {
		e.t.Fatalf("%s %s: got %d %s (%s), want %d %s", method, path, code, out.Code, data, wantStatus, wantCode)
	}
	return out
}

// ---- capacity HTTP helpers ----

type qaPoint struct {
	LedgerID       string `json:"ledgerId"`
	LineID         string `json:"lineId"`
	WindowStart    string `json:"windowStart"`
	WindowEnd      string `json:"windowEnd"`
	CommittedIn    int64  `json:"committedInputTps"`
	CommittedOut   int64  `json:"committedOutputTps"`
	LockedIn       int64  `json:"lockedInputTps"`
	LockedOut      int64  `json:"lockedOutputTps"`
	SellableIn     int64  `json:"sellableInputTps"`
	SellableOut    int64  `json:"sellableOutputTps"`
	GapIn          int64  `json:"gapInputTps"`
	GapOut         int64  `json:"gapOutputTps"`
	SupplyID       string `json:"supplyId"`
	SupplyVersion  string `json:"supplyVersion"`
	Eligible       bool   `json:"eligible"`
	Authoritative  bool   `json:"authoritative"`
	BlockedByMaint bool   `json:"blockedByMaintenance"`
	BottleneckID   string `json:"bottleneckBudgetId"`
}

type qaTotals struct {
	C, L, S, G [2]int64
}

func sumPoints(pts []qaPoint) qaTotals {
	var t qaTotals
	for _, p := range pts {
		t.C[0] += p.CommittedIn
		t.C[1] += p.CommittedOut
		t.L[0] += p.LockedIn
		t.L[1] += p.LockedOut
		t.S[0] += p.SellableIn
		t.S[1] += p.SellableOut
		t.G[0] += p.GapIn
		t.G[1] += p.GapOut
	}
	return t
}

func (e *qaEnv) points(path string) []qaPoint {
	e.t.Helper()
	data := e.must(http.MethodGet, path, qaPlanner, http.StatusOK, nil)
	var page struct {
		Items []qaPoint `json:"items"`
	}
	if err := json.Unmarshal(data, &page); err != nil {
		e.t.Fatalf("decode %s: %v (%s)", path, err, data)
	}
	return page.Items
}

type qaReservation struct {
	ID          string `json:"id"`
	Version     uint64 `json:"version"`
	Status      string `json:"status"`
	WindowStart string `json:"windowStart"`
	WindowEnd   string `json:"windowEnd"`
}

func (e *qaEnv) reserve(subject, lineID, serviceItem, ws, we string, in, out int64, extra map[string]any, headers ...string) (int, []byte) {
	e.t.Helper()
	body := map[string]any{"contractId": "c-qa", "serviceItemId": serviceItem,
		"windowStart": ws, "windowEnd": we, "inputTps": in, "outputTps": out, "reason": "QA 验收锁定"}
	if lineID != "" {
		body["lineId"] = lineID
	}
	for k, v := range extra {
		body[k] = v
	}
	return e.raw(http.MethodPost, "/api/v2/reservations", subject, body, headers...)
}

func (e *qaEnv) lockUnits(subject, lineID, serviceItem string, n int64, extra map[string]any) qaReservation {
	e.t.Helper()
	code, data := e.reserve(subject, lineID, serviceItem, w0, w1, n*unitIn, n*unitOut, extra)
	if code != http.StatusCreated {
		e.t.Fatalf("reserve %s/%s %d units: %d %s", lineID, serviceItem, n, code, data)
	}
	var out struct {
		Reservations []qaReservation `json:"reservations"`
	}
	if err := json.Unmarshal(data, &out); err != nil || len(out.Reservations) != 1 {
		e.t.Fatalf("reserve response = %s", data)
	}
	return out.Reservations[0]
}

func (e *qaEnv) move(subject string, r qaReservation, ws, we, lineID, version string) (int, []byte) {
	e.t.Helper()
	body := map[string]any{"windowStart": ws, "windowEnd": we, "reason": "QA 验收移动"}
	if lineID != "" {
		body["lineId"] = lineID
	}
	if version != "" {
		body["supplyVersion"] = version
	}
	return e.raw(http.MethodPost, "/api/v2/reservations/"+r.ID+"/move", subject, body,
		fmt.Sprintf("If-Match: %q", fmt.Sprint(r.Version)))
}

func (e *qaEnv) release(subject string, r qaReservation) (int, []byte) {
	e.t.Helper()
	return e.raw(http.MethodPost, "/api/v2/reservations/"+r.ID+"/release", subject,
		map[string]any{"reason": "QA 验收释放"}, fmt.Sprintf("If-Match: %q", fmt.Sprint(r.Version)))
}

func (e *qaEnv) supplyVersionOf(lineID string) (string, bool) {
	e.t.Helper()
	for _, p := range e.points("/api/v2/capacity/supply?lineId=" + lineID + "&windowStart=" + w0 + "&windowEnd=" + w1) {
		if p.LineID == lineID {
			return p.SupplyVersion, p.Eligible
		}
	}
	e.t.Fatalf("no supply row for %s", lineID)
	return "", false
}

// ============ V21-13 / G-6: R24 normal + same-window parallel + product dedup ============

func TestQA_V21_13_R24NormalAndDedupRealWriteEntry(t *testing.T) {
	e := newEnv(t, seedR24)

	supply := e.points("/api/v2/capacity/supply?windowStart=" + w0 + "&windowEnd=" + w1)
	if len(supply) != 2 {
		t.Fatalf("supply rows = %d, want 2 (A and B counted once each)", len(supply))
	}
	tot := sumPoints(supply)
	if tot.C != [2]int64{50000, 10000} || tot.S != [2]int64{50000, 10000} || tot.G != [2]int64{0, 0} {
		t.Fatalf("preview C/S/gap = %v/%v/%v, want 50000/10000, 50000/10000, 0/0", tot.C, tot.S, tot.G)
	}

	// Independent supplies (different supplyId) lock in the SAME window without
	// time-window exclusion: A 5 units (3+2) and B 2 units.
	rA3 := e.lockUnits(qaPlanner, "ln-a", "si-a1", 3, nil)
	e.lockUnits(qaPlanner, "ln-a", "si-a2", 2, nil)
	e.lockUnits(qaPlanner, "ln-b", "si-b1", 2, nil)

	pts := e.points("/api/v2/capacity/ledgers?limit=100")
	if len(pts) != 2 {
		t.Fatalf("ledgers = %d, want 2", len(pts))
	}
	for _, p := range pts {
		if !p.Authoritative || !p.Eligible {
			t.Fatalf("ledger %s must be authoritative and eligible: %+v", p.LineID, p)
		}
	}
	tot = sumPoints(pts)
	if tot.C != [2]int64{50000, 10000} || tot.L != [2]int64{35000, 7000} || tot.S != [2]int64{15000, 3000} || tot.G != [2]int64{0, 0} {
		t.Fatalf("R24 normal C/L/S/gap = %v/%v/%v/%v, want 50k/10k, 35k/7k, 15k/3k, 0/0", tot.C, tot.L, tot.S, tot.G)
	}

	// Same stable supply, another product/service item: draws on the same single
	// ledger (no second sellable supply); over-lock is refused with no partial state.
	e.lockUnits(qaPlanner, "ln-a", "si-a-other-product", 1, nil)
	e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-a-over", "lineId": "ln-a",
			"windowStart": w0, "windowEnd": w1, "inputTps": unitIn, "outputTps": unitOut, "reason": "over"})
	e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-b-over", "lineId": "ln-b",
			"windowStart": w0, "windowEnd": w1, "inputTps": 3 * unitIn, "outputTps": 3 * unitOut, "reason": "over"})
	pts = e.points("/api/v2/capacity/ledgers?limit=100")
	if len(pts) != 2 {
		t.Fatalf("multi-product locks must share the two ledgers, got %d", len(pts))
	}
	tot = sumPoints(pts)
	if tot.L != [2]int64{40000, 8000} || tot.S != [2]int64{10000, 2000} {
		t.Fatalf("after other-product lock L/S = %v/%v, want 40k/8k and 10k/2k", tot.L, tot.S)
	}
	_ = rA3
}

// ============ V21-14 / G-4: A·D failure → gap clamp + migration net amount ============

func TestQA_V21_14_FaultMigrationGapClampRealWriteEntry(t *testing.T) {
	e := newEnv(t, seedR24)
	e.lockUnits(qaPlanner, "ln-a", "si-a1", 3, nil)
	rA2 := e.lockUnits(qaPlanner, "ln-a", "si-a2", 2, nil)
	e.lockUnits(qaPlanner, "ln-b", "si-b1", 2, nil)

	// Fixture fault injection: A's D stage collapses (certified sellable → 0) while
	// occupied cards/locks stay. The server is restarted on the same isolated data
	// dir, additionally exercising WAL recovery.
	e.restart(func(st *store.Store) error {
		return st.Mutate(func(s *store.State) error {
			for i := range s.M1.CapacitySnapshots {
				if s.M1.CapacitySnapshots[i].ID == "cs-a" {
					s.M1.CapacitySnapshots[i].SellableInputTps = 0
					s.M1.CapacitySnapshots[i].SellableOutputTps = 0
				}
			}
			return nil
		})
	})

	sumData := e.must(http.MethodGet, "/api/v2/capacity/summary?windowStart="+w0+"&windowEnd="+w1, qaPlanner, http.StatusOK, nil)
	var sum struct {
		CommittedIn  int64 `json:"committedInputTps"`
		CommittedOut int64 `json:"committedOutputTps"`
		LockedIn     int64 `json:"lockedInputTps"`
		LockedOut    int64 `json:"lockedOutputTps"`
		SellableIn   int64 `json:"sellableInputTps"`
		SellableOut  int64 `json:"sellableOutputTps"`
		GapIn        int64 `json:"gapInputTps"`
		GapOut       int64 `json:"gapOutputTps"`
	}
	if err := json.Unmarshal(sumData, &sum); err != nil {
		t.Fatalf("decode summary: %v (%s)", err, sumData)
	}
	if sum.CommittedIn != 20000 || sum.CommittedOut != 4000 || sum.LockedIn != 35000 || sum.LockedOut != 7000 ||
		sum.SellableIn != 0 || sum.SellableOut != 0 || sum.GapIn != 15000 || sum.GapOut != 3000 {
		t.Fatalf("R24 failure summary = %+v, want C 20000/4000 L 35000/7000 S 0/0 gap 15000/3000", sum)
	}
	for _, p := range e.points("/api/v2/capacity/ledgers?limit=100") {
		if p.SellableIn < 0 || p.SellableOut < 0 {
			t.Fatalf("S must never be negative (gap clamped): %+v", p)
		}
		if p.LineID == "ln-a" && (p.CommittedIn != 0 || p.LockedIn != 25000 || p.GapIn != 25000 || p.SellableIn != 0) {
			t.Fatalf("A point after fault = %+v, want C 0 L 25000 gap 25000 S 0", p)
		}
		if p.LineID == "ln-b" && (p.CommittedIn != 20000 || p.SellableIn != 10000 || p.GapIn != 0) {
			t.Fatalf("B point after fault = %+v, want C 20000 S 10000 gap 0", p)
		}
	}

	// Contract migration: move 2 units of the guarantee A→B on the same window.
	if code, data := e.move(qaPlanner, rA2, w0, w1, "ln-b", ""); code != http.StatusOK {
		t.Fatalf("migrate 2 units A→B: %d %s", code, data)
	}
	// Locked is conserved; per-supply occupancy moves 2 units from A to B.
	sum2Data := e.must(http.MethodGet, "/api/v2/capacity/summary?windowStart="+w0+"&windowEnd="+w1, qaPlanner, http.StatusOK, nil)
	var sum2 struct {
		CommittedIn int64 `json:"committedInputTps"`
		LockedIn    int64 `json:"lockedInputTps"`
		SellableIn  int64 `json:"sellableInputTps"`
		GapIn       int64 `json:"gapInputTps"`
	}
	_ = json.Unmarshal(sum2Data, &sum2)
	if sum2.CommittedIn != 20000 || sum2.LockedIn != 35000 || sum2.SellableIn != 0 || sum2.GapIn != 15000 {
		t.Fatalf("post-migration summary = %+v, want C 20000 L 35000 S 0 gap 15000", sum2)
	}
	for _, p := range e.points("/api/v2/capacity/ledgers?limit=100") {
		switch p.LineID {
		case "ln-a":
			if p.LockedIn != 15000 || p.GapIn != 15000 {
				t.Fatalf("A after migration = %+v, want locked 15000 gap 15000", p)
			}
		case "ln-b":
			if p.LockedIn != 20000 || p.SellableIn != 0 {
				t.Fatalf("B after migration = %+v, want locked 20000 sellable 0", p)
			}
		}
	}
}

// ============ G-1: no cross-snapshot peak stitching ============

func seedTwoPointLine(st *store.Store) error {
	if err := seedSubject(st, qaPlanner, "planner", "capacity.read", "reservation.write", "reservation.read"); err != nil {
		return err
	}
	return st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines, qaLine("ln-j", "mixed", "serving"))
		s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots, qaSnap("cs-j", "ln-j", w0, w1, 50000, 10000,
			[2]int64{50000, 6000}, [2]int64{30000, 10000}))
		return nil
	})
}

func TestQA_G1_G5_RealWriteEntry(t *testing.T) {
	t.Run("G1-stitched-peak-refused", func(t *testing.T) {
		e := newEnv(t, seedTwoPointLine)
		e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
			map[string]any{"contractId": "c-qa", "serviceItemId": "si-stitch", "windowStart": w0, "windowEnd": w1,
				"inputTps": 50000, "outputTps": 10000, "reason": "G-1 stitch"})
		// No partial reservation/ledger left behind.
		if pts := e.points("/api/v2/capacity/ledgers?limit=100"); len(pts) != 0 {
			t.Fatalf("refused stitch left ledgers: %+v", pts)
		}
		// Each single joint point is individually feasible (fresh servers).
		for _, pt := range [][2]int64{{50000, 6000}, {30000, 10000}} {
			e2 := newEnv(t, seedTwoPointLine)
			if code, data := e2.reserve(qaPlanner, "ln-j", "si-ok", w0, w1, pt[0], pt[1], nil); code != http.StatusCreated {
				t.Fatalf("single joint point (%d,%d): %d %s", pt[0], pt[1], code, data)
			}
			for _, p := range e2.points("/api/v2/capacity/ledgers?limit=100") {
				if p.CommittedIn != 50000 || p.CommittedOut != 10000 {
					t.Fatalf("committed ceiling = %d/%d, want 50000/10000", p.CommittedIn, p.CommittedOut)
				}
			}
		}
	})

	t.Run("G5-cumulative-joint-feasible-set", func(t *testing.T) {
		e := newEnv(t, seedTwoPointLine)
		if code, data := e.reserve(qaPlanner, "ln-j", "si-1", w0, w1, 30000, 6000, nil); code != http.StatusCreated {
			t.Fatalf("seed lock: %d %s", code, data)
		}
		// Column-wise remainder 20k/4k fits, but cumulative (50k,10k) is on no single point.
		err := e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
			map[string]any{"contractId": "c-qa", "serviceItemId": "si-2", "windowStart": w0, "windowEnd": w1,
				"inputTps": 20000, "outputTps": 4000, "reason": "G-5"})
		if err.Details["required"] == nil {
			t.Fatalf("conflict details must carry the required vector: %+v", err.Details)
		}
		pts := e.points("/api/v2/capacity/ledgers?limit=100")
		if len(pts) != 1 || pts[0].LockedIn != 30000 || pts[0].LockedOut != 6000 {
			t.Fatalf("refused lock changed confirmed state: %+v", pts)
		}
		// Staying on one joint point passes: (30k,6k)+(0,4k) = (30k,10k).
		if code, data := e.reserve(qaPlanner, "ln-j", "si-2", w0, w1, 0, 4000, nil); code != http.StatusCreated {
			t.Fatalf("single-point increment: %d %s", code, data)
		}
		pts = e.points("/api/v2/capacity/ledgers?limit=100")
		if len(pts) != 1 || pts[0].LockedIn != 30000 || pts[0].LockedOut != 10000 {
			t.Fatalf("cumulative lock = %+v, want 30000/10000 on one point", pts)
		}
	})
}

// ============ G-2: explicit zero sellable never falls back to historical baseline ============

func seedZeroSellable(st *store.Store) error {
	if err := seedSubject(st, qaPlanner, "planner", "capacity.read", "reservation.write", "reservation.read"); err != nil {
		return err
	}
	return st.Mutate(func(s *store.State) error {
		ln := qaLine("ln-z", "split", "serving")
		ln.BaselineID = "bl-z"
		s.M1.Lines = append(s.M1.Lines, ln)
		snap := qaSnap("cs-z", "ln-z", w0, w1, 0, 0, [2]int64{50000, 10000})
		snap.InputTps = 50000
		snap.OutputTps = 10000
		s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots, snap)
		s.M1.Baselines = append(s.M1.Baselines, domain.Baseline{
			Metadata: qaMeta("bl-z"), Topology: "split", Status: "certified",
			Evidence: domain.BaselineEvidence{
				FeasiblePoints: []domain.FeasiblePoint{{InputTps: 50000, HitTps: 35000, OutputTps: 10000, WindowStart: w0, WindowEnd: w1}},
				JointPoints:    []domain.JointPoint{{InputTps: 50000, OutputTps: 10000}},
			},
		})
		return nil
	})
}

func TestQA_G2_ExplicitZeroSellableNoFallbackRealWriteEntry(t *testing.T) {
	e := newEnv(t, seedZeroSellable)
	for name, lineID := range map[string]string{"bound": "ln-z", "across": ""} {
		e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusConflict, "SELLABLE_ZERO",
			map[string]any{"contractId": "c-qa", "serviceItemId": "si-" + name, "windowStart": w0, "windowEnd": w1,
				"inputTps": unitIn, "outputTps": unitOut, "reason": "G-2 " + name,
				"lineId": lineID})
	}
	for _, p := range e.points("/api/v2/capacity/supply?lineId=ln-z") {
		if p.CommittedIn != 0 || p.CommittedOut != 0 || p.SellableIn != 0 || p.SellableOut != 0 {
			t.Fatalf("explicit zero must stay 0 (no raw/baseline fallback): %+v", p)
		}
	}
	// Refused locks left no ledger / reservation behind.
	if pts := e.points("/api/v2/capacity/ledgers?limit=100&lineId=ln-z"); len(pts) != 0 {
		t.Fatalf("SELLABLE_ZERO left ledger rows: %+v", pts)
	}
}

// ============ G-3a / G-3b (C2): fault disables eligibility; old lock kept; explicit release ============

func seedDSubjects(st *store.Store) error {
	if err := seedSubject(st, qaPlanner, "planner", "capacity.read", "reservation.write", "reservation.read", "plan.read"); err != nil {
		return err
	}
	if err := seedSubject(st, qaOps, "ops", "eligibility.manage", "eligibility.read", "binding.read", "placement.read"); err != nil {
		return err
	}
	return nil
}

func TestQA_G3_FaultAndVersionGateRealWriteEntry(t *testing.T) {
	e := newEnv(t, func(st *store.Store) error {
		if err := seedDSubjects(st); err != nil {
			return err
		}
		return withR24Fixture(st)
	})

	v0, eligible := e.supplyVersionOf("ln-a")
	if !eligible || v0 == "" {
		t.Fatalf("ln-a must be eligible with a version before the fault: eligible=%v version=%q", eligible, v0)
	}
	rA := e.lockUnits(qaPlanner, "ln-a", "si-a1", 5, map[string]any{"supplyVersion": v0})

	// D fault through the real eligibility endpoint.
	code, data := e.raw(http.MethodPost, "/api/v2/supply-eligibility/ln-a/disable", qaOps, map[string]any{"reason": "QA D fault"})
	if code != http.StatusCreated {
		t.Fatalf("eligibility disable: %d %s", code, data)
	}
	v1, elig1 := e.supplyVersionOf("ln-a")
	if elig1 {
		t.Fatalf("D-disabled supply must read ineligible")
	}
	if v1 == v0 {
		t.Fatalf("D disable must bump supply version: %q == %q", v1, v0)
	}

	// Old preview bound to v0 → SUPPLY_VERSION_STALE; unversioned → NOT_ELIGIBLE.
	e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusConflict, "SUPPLY_VERSION_STALE",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-a2", "lineId": "ln-a",
			"windowStart": w0, "windowEnd": w1, "inputTps": unitIn, "outputTps": unitOut,
			"reason": "G-3a stale", "supplyVersion": v0})
	e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusUnprocessableEntity, "NOT_ELIGIBLE",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-a3", "lineId": "ln-a",
			"windowStart": w0, "windowEnd": w1, "inputTps": unitIn, "outputTps": unitOut,
			"reason": "G-3b ineligible"})

	// Old lock is kept untouched; move with stale version is refused and keeps it.
	if code, data := e.move(qaPlanner, rA, w1, w2, "ln-a", v0); code != http.StatusConflict {
		t.Fatalf("stale move: %d %s, want 409", code, data)
	}
	pts := e.points("/api/v2/capacity/ledgers?limit=100")
	if len(pts) != 1 || pts[0].LineID != "ln-a" || pts[0].LockedIn != 25000 || pts[0].LockedOut != 5000 {
		t.Fatalf("old lock after refused commits = %+v, want A locked 25000/5000", pts)
	}

	// Explicit authorised release succeeds while the supply is still faulted.
	if code, data := e.release(qaPlanner, rA); code != http.StatusOK {
		t.Fatalf("explicit release: %d %s", code, data)
	}
	pts = e.points("/api/v2/capacity/ledgers?limit=100")
	if len(pts) != 1 || pts[0].LockedIn != 0 || pts[0].LockedOut != 0 {
		t.Fatalf("release did not free old lock: %+v", pts)
	}
	// Second release must not double-decrement.
	cur := e.must(http.MethodGet, "/api/v2/reservations/"+rA.ID, qaPlanner, http.StatusOK, nil)
	var rRel qaReservation
	if err := json.Unmarshal(cur, &rRel); err != nil {
		t.Fatalf("decode current reservation: %v (%s)", err, cur)
	}
	if code, data := e.release(qaPlanner, rRel); code != http.StatusOK {
		t.Fatalf("second release: %d %s", code, data)
	}
	if pts = e.points("/api/v2/capacity/ledgers?limit=100"); len(pts) != 1 || pts[0].LockedIn != 0 {
		t.Fatalf("second release changed ledger: %+v", pts)
	}

	// G-3a version gate without eligibility loss: disable→recheck healthy→promote
	// on ln-b through the real D eligibility endpoints; the old preview goes stale.
	vb0, eligB0 := e.supplyVersionOf("ln-b")
	if !eligB0 {
		t.Fatalf("ln-b must be eligible")
	}
	if code, data := e.raw(http.MethodPost, "/api/v2/supply-eligibility/ln-b/disable", qaOps, map[string]any{"reason": "QA fault probe"}); code != http.StatusCreated {
		t.Fatalf("disable ln-b: %d %s", code, data)
	}
	if code, data := e.raw(http.MethodPost, "/api/v2/supply-eligibility/ln-b/recheck", qaOps, map[string]any{"healthy": true, "reason": "QA recovered"}, `If-Match: "1"`); code != http.StatusOK {
		t.Fatalf("recheck ln-b: %d %s", code, data)
	}
	vb1, eligB1 := e.supplyVersionOf("ln-b")
	if !eligB1 || vb1 == vb0 {
		t.Fatalf("recheck: eligible=%v version %q → %q (must be eligible and bumped)", eligB1, vb0, vb1)
	}
	// Lock one unit bound to vb1, then promote the supply version.
	code, data = e.reserve(qaPlanner, "ln-b", "si-b1", w0, w1, unitIn, unitOut, map[string]any{"supplyVersion": vb1})
	if code != http.StatusCreated {
		t.Fatalf("lock with rechecked version: %d %s", code, data)
	}
	var bLock struct {
		Reservations []qaReservation `json:"reservations"`
	}
	_ = json.Unmarshal(data, &bLock)
	if len(bLock.Reservations) != 1 {
		t.Fatalf("lock response = %s", data)
	}
	rB := bLock.Reservations[0]
	if code, data := e.raw(http.MethodPost, "/api/v2/supply-eligibility/ln-b/promote", qaOps, map[string]any{}, `If-Match: "2"`); code != http.StatusOK {
		t.Fatalf("promote ln-b: %d %s", code, data)
	}
	vb2, eligB2 := e.supplyVersionOf("ln-b")
	if !eligB2 || vb2 == vb1 {
		t.Fatalf("promote: eligible=%v version %q → %q (must stay eligible and bump)", eligB2, vb1, vb2)
	}
	e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusConflict, "SUPPLY_VERSION_STALE",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-b-stale", "lineId": "ln-b",
			"windowStart": w0, "windowEnd": w1, "inputTps": unitIn, "outputTps": unitOut,
			"reason": "G-3a promote", "supplyVersion": vb1})
	if code, data := e.move(qaPlanner, rB, w1, w2, "ln-b", vb1); code != http.StatusConflict {
		t.Fatalf("stale move after promote: %d %s, want 409", code, data)
	}
	// The old lock is kept; a lock bound to the new version succeeds.
	for _, p := range e.points("/api/v2/capacity/ledgers?limit=100") {
		if p.LineID == "ln-b" && (p.LockedIn != 5000 || p.LockedOut != 1000) {
			t.Fatalf("old B lock after promote = %+v, want locked 5000/1000 kept", p)
		}
	}
	if code, data := e.reserve(qaPlanner, "ln-b", "si-b2", w0, w1, unitIn, unitOut, map[string]any{"supplyVersion": vb2}); code != http.StatusCreated {
		t.Fatalf("lock with current version: %d %s", code, data)
	}
}

// ============ G-6 overlap (C3 same physical allocation) ============

func TestQA_G6_SameSupplyOverlappingWindowsRealWriteEntry(t *testing.T) {
	e := newEnv(t, func(st *store.Store) error {
		if err := seedSubject(st, qaPlanner, "planner", "capacity.read", "reservation.write", "reservation.read"); err != nil {
			return err
		}
		return st.Mutate(func(s *store.State) error {
			s.M1.Lines = append(s.M1.Lines, qaLine("ln-o", "mixed", "serving"))
			s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots,
				qaSnap("cs-o", "ln-o", w0, w2, 5*unitIn, 5*unitOut, [2]int64{5 * unitIn, 5 * unitOut}))
			return nil
		})
	})
	// Lock [w0,w1) 4 units.
	if code, data := e.reserve(qaPlanner, "ln-o", "si-1", w0, w1, 4*unitIn, 4*unitOut, nil); code != http.StatusCreated {
		t.Fatalf("first lock: %d %s", code, data)
	}
	// Overlapping [w0b,w2): 4+2 > 5 → refused; 4+1 lands.
	e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-2", "lineId": "ln-o",
			"windowStart": w0b, "windowEnd": w2, "inputTps": 2 * unitIn, "outputTps": 2 * unitOut, "reason": "overlap"})
	if code, data := e.reserve(qaPlanner, "ln-o", "si-2", w0b, w2, unitIn, unitOut, nil); code != http.StatusCreated {
		t.Fatalf("overlap 1 unit: %d %s", code, data)
	}
	// Abutting [w1,w2): overlaps the 1-unit lock on [w0b,w2), 4 units remain there.
	e.mustErr(http.MethodPost, "/api/v2/reservations", qaPlanner, http.StatusUnprocessableEntity, "CAPACITY_CONFLICT",
		map[string]any{"contractId": "c-qa", "serviceItemId": "si-3", "lineId": "ln-o",
			"windowStart": w1, "windowEnd": w2, "inputTps": 5 * unitIn, "outputTps": 5 * unitOut, "reason": "abut"})
	if code, data := e.reserve(qaPlanner, "ln-o", "si-3", w1, w2, 4*unitIn, 4*unitOut, nil); code != http.StatusCreated {
		t.Fatalf("abut 4 units: %d %s", code, data)
	}
	for _, p := range e.points("/api/v2/capacity/ledgers?limit=100") {
		if p.LockedIn != 25000 || p.SellableIn != 0 {
			t.Fatalf("point [%s,%s) = %+v, want L 25000 S 0", p.WindowStart, p.WindowEnd, p)
		}
	}
}

// ============ display fallback is never authoritative + DIFF-7 route coexistence + auth ============

func TestQA_DisplayFallbackRouteCoexistenceAndAuth(t *testing.T) {
	e := newEnv(t, func(st *store.Store) error {
		if err := seedR24(st); err != nil {
			return err
		}
		if err := seedSubject(st, qaOtherFact, "planner", "capacity.read"); err != nil {
			return err
		}
		// a grant for another factory must not open this factory's ledgers
		if err := st.Mutate(func(s *store.State) error {
			for i := range s.Identity.Grants {
				if s.Identity.Grants[i].Subject == qaOtherFact {
					s.Identity.Grants[i].Scope = domain.Scope{FactoryID: "factory-other"}
				}
			}
			// historical ledger with no covering snapshot (display fallback)
			s.M2.CapacityLedgers = append(s.M2.CapacityLedgers, domain.CapacityLedger{
				Metadata: qaMeta("led-ghost"), LineID: "line-ghost", WindowStart: w0, WindowEnd: w1,
				CommittedInputTps: 7000, CommittedOutputTps: 3000,
				ReservedInputTps: 2000, ReservedOutputTps: 1000,
			})
			return nil
		}); err != nil {
			return err
		}
		return nil
	})

	// Display fallback: a ledger with no covering snapshot is non-authoritative,
	// S=0, and the supply preview never lists it as sellable.
	rows := e.points("/api/v2/capacity/ledgers?lineId=line-ghost&limit=100")
	if len(rows) != 1 {
		t.Fatalf("ghost ledger rows = %d, want 1", len(rows))
	}
	if rows[0].Authoritative || rows[0].SellableIn != 0 || rows[0].SellableOut != 0 {
		t.Fatalf("display fallback must not be authoritative sellable: %+v", rows[0])
	}
	if got := e.points("/api/v2/capacity/supply?lineId=line-ghost&windowStart=" + w0 + "&windowEnd=" + w1); len(got) != 0 {
		t.Fatalf("supply preview must not list a supply without certified capacity: %+v", got)
	}

	// DIFF-7 route coexistence: M1 line route + frozen ledger routes + D surfaces.
	e.lockUnits(qaPlanner, "ln-a", "si-a1", 1, nil)
	led := e.points("/api/v2/capacity/ledgers?limit=100")[0]
	if code, data := e.raw(http.MethodGet, "/api/v2/capacity/lines/ln-a", qaPlanner, nil); code != http.StatusOK {
		t.Fatalf("M1 line route: %d %s", code, data)
	}
	if code, data := e.raw(http.MethodGet, "/api/v2/capacity/ledgers/"+led.LedgerID+"/slices", qaPlanner, nil); code != http.StatusOK {
		t.Fatalf("ledger slices: %d %s", code, data)
	}
	if code, data := e.raw(http.MethodGet, "/api/v2/capacity/ledgers/"+led.LedgerID, qaPlanner, nil); code != http.StatusOK {
		t.Fatalf("ledger detail: %d %s", code, data)
	}
	if code, _ := e.raw(http.MethodGet, "/api/v2/capacity/ledgers/led-missing", qaPlanner, nil); code != http.StatusNotFound {
		t.Fatalf("unknown ledger = %d, want 404", code)
	}
	for _, p := range []string{"/api/v2/service-bindings", "/api/v2/supply-eligibility", "/api/v2/line-placements", "/api/v2/line-endpoints"} {
		if code, data := e.raw(http.MethodGet, p, qaOps, nil); code != http.StatusOK {
			t.Fatalf("GET %s: %d %s", p, code, data)
		}
	}

	// Auth: default deny, no token 401, other-factory grant 403, own-factory 200.
	for _, tc := range []struct {
		path, subject string
		want          int
	}{
		{"/api/v2/capacity/ledgers", "", http.StatusUnauthorized},
		{"/api/v2/capacity/ledgers", qaStranger, http.StatusForbidden},
		{"/api/v2/capacity/ledgers", qaOtherFact, http.StatusForbidden},
		{"/api/v2/capacity/ledgers", qaPlanner, http.StatusOK},
		{"/api/v2/service-bindings", "", http.StatusUnauthorized},
		{"/api/v2/service-bindings", qaStranger, http.StatusForbidden},
		{"/api/v2/nodes?factoryId=factory-other", qaPlanner, http.StatusForbidden},
	} {
		if code, data := e.raw(http.MethodGet, tc.path, tc.subject, nil); code != tc.want {
			t.Fatalf("GET %s as %q: got %d %s, want %d", tc.path, tc.subject, code, data, tc.want)
		}
	}
	if code, data := e.raw(http.MethodPost, "/api/v2/reservations", qaStranger, map[string]any{
		"contractId": "c", "serviceItemId": "s", "windowStart": w0, "windowEnd": w1,
		"inputTps": 1, "outputTps": 1, "reason": "x"}); code != http.StatusForbidden {
		t.Fatalf("stranger reserve: %d %s, want 403", code, data)
	}
}

// ============ V21-11: placement preview (whole-machine / exclusive) over HTTP ============

func TestQA_V21_11_PlacementPreviewHTTP(t *testing.T) {
	e := newEnv(t, func(st *store.Store) error {
		return seedSubject(st, qaOps, "ops", "placement.read", "placement.manage", "binding.manage", "binding.read", "eligibility.read")
	})

	// Two 4-free-card nodes cannot assemble one 8-card replica.
	body := map[string]any{
		"lineRevisionId": "rev-x",
		"groups": []map[string]any{{
			"resourceGroupId": "rg-1", "clusterGroupId": "cg-1", "role": "replica",
			"cardsPerReplica": 8, "replicas": 1,
		}},
		"machines": []map[string]any{
			{"nodeId": "n1", "cardsPerNode": 8, "freeCards": 4},
			{"nodeId": "n2", "cardsPerNode": 8, "freeCards": 4},
		},
	}
	data := e.must(http.MethodPost, "/api/v2/placement-previews", qaOps, http.StatusOK, body)
	var out struct {
		Assignments []map[string]any `json:"assignments"`
		Exclusions  []struct {
			ResourceGroupID string `json:"resourceGroupId"`
			Reason          string `json:"reason"`
			Detail          string `json:"detail"`
		} `json:"exclusions"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("decode preview: %v (%s)", err, data)
	}
	if len(out.Assignments) != 0 || len(out.Exclusions) != 1 || out.Exclusions[0].Reason != "fragment" {
		t.Fatalf("4+4 whole-machine preview = %s, want one fragment exclusion, no assignment", data)
	}

	// Borrowing another tenant's exclusive cards is refused with isolation reason.
	body = map[string]any{
		"lineRevisionId": "rev-y", "tenant": "tenant-B",
		"groups": []map[string]any{{
			"resourceGroupId": "rg-2", "clusterGroupId": "cg-2", "role": "replica",
			"cardsPerReplica": 4, "replicas": 1,
		}},
		"machines": []map[string]any{
			{"nodeId": "n3", "cardsPerNode": 8, "freeCards": 8, "exclusiveTenant": "tenant-A"},
		},
	}
	out.Assignments, out.Exclusions = nil, nil
	data = e.must(http.MethodPost, "/api/v2/placement-previews", qaOps, http.StatusOK, body)
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("decode preview: %v (%s)", err, data)
	}
	if len(out.Assignments) != 0 || len(out.Exclusions) != 1 || out.Exclusions[0].Reason != "isolation" {
		t.Fatalf("exclusive borrow preview = %s, want one isolation exclusion, no assignment", data)
	}
}

// ============ V21-01: center/factory creation idempotency + persistence ============

func TestQA_V21_01_CenterFactoryRealWriteEntryAndRestart(t *testing.T) {
	e := newEnv(t, nil)
	centerBody := map[string]any{
		"code": "hz-01", "region": "hangzhou", "zone": "hz-a", "timezone": "Asia/Shanghai",
		"failureDomains": []string{"az-a"}, "providerRef": "mock://p",
		"networkProfileRef": "net-a", "reason": "QA 登记中心",
	}
	data := e.must(http.MethodPost, "/api/v2/compute-centers", qaAdmin, http.StatusCreated, centerBody, "Idempotency-Key: qa-center-1")
	var center struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	_ = json.Unmarshal(data, &center)
	if center.ID == "" || center.Status != "draft" {
		t.Fatalf("new centre = %s, want draft with id", data)
	}
	// Duplicate code (fresh key) conflicts.
	e.mustErr(http.MethodPost, "/api/v2/compute-centers", qaAdmin, http.StatusConflict, "DUPLICATE",
		map[string]any{"code": "hz-01", "reason": "重复"})
	e.must(http.MethodPost, "/api/v2/compute-centers/"+center.ID+"/validate", qaAdmin, http.StatusOK,
		map[string]any{"verified": true, "reason": "连接已验证"})

	// Factory + unique pool + initial grant in one commit; idempotent replay.
	factoryBody := map[string]any{"name": "杭州一厂", "centerId": center.ID, "ownerId": "qa-owner", "timezone": "Asia/Shanghai", "reason": "QA 建厂"}
	data = e.must(http.MethodPost, "/api/v2/compute-factories", qaAdmin, http.StatusCreated, factoryBody, "Idempotency-Key: qa-factory-1")
	var created struct {
		Factory struct {
			ID string `json:"id"`
		} `json:"factory"`
		Pool struct {
			ID        string `json:"poolId"`
			FactoryID string `json:"factoryId"`
		} `json:"pool"`
	}
	if err := json.Unmarshal(data, &created); err != nil || created.Factory.ID == "" || created.Pool.ID == "" {
		t.Fatalf("factory create = %s", data)
	}
	if created.Pool.FactoryID != created.Factory.ID {
		t.Fatalf("factory pool ownership = %s, want %s", created.Pool.FactoryID, created.Factory.ID)
	}
	data = e.must(http.MethodPost, "/api/v2/compute-factories", qaAdmin, http.StatusCreated, factoryBody, "Idempotency-Key: qa-factory-1")
	var replay struct {
		Factory struct {
			ID string `json:"id"`
		} `json:"factory"`
	}
	_ = json.Unmarshal(data, &replay)
	if replay.Factory.ID != created.Factory.ID {
		t.Fatalf("idempotent replay returned different factory: %s vs %s", replay.Factory.ID, created.Factory.ID)
	}
	// Same key, different body → IDEMPOTENCY_CONFLICT, still one factory.
	e.mustErr(http.MethodPost, "/api/v2/compute-factories", qaAdmin, http.StatusConflict, "IDEMPOTENCY_CONFLICT",
		map[string]any{"name": "杭州二厂", "centerId": center.ID, "ownerId": "qa-owner"}, "Idempotency-Key: qa-factory-1")
	facs := e.must(http.MethodGet, "/api/v2/compute-centers/"+center.ID+"/factories", qaAdmin, http.StatusOK, nil)
	if !strings.Contains(string(facs), created.Factory.ID) {
		t.Fatalf("center factories after replay missing factory: %s", facs)
	}

	// Restart against the same isolated store: center + factory survive.
	e.restart(nil)
	centers := e.must(http.MethodGet, "/api/v2/compute-centers", qaAdmin, http.StatusOK, nil)
	if !strings.Contains(string(centers), center.ID) {
		t.Fatalf("center not persisted across restart: %s", centers)
	}
	facs = e.must(http.MethodGet, "/api/v2/compute-centers/"+center.ID+"/factories", qaAdmin, http.StatusOK, nil)
	if !strings.Contains(string(facs), created.Factory.ID) {
		t.Fatalf("factory not persisted across restart: %s", facs)
	}
}

// ============ V21-22: 80-yuan whole-machine split + dedup + conservation ============

func TestQA_V21_22_CostingSplitRealWriteEntry(t *testing.T) {
	e := newEnv(t, func(st *store.Store) error {
		if err := seedSubject(st, qaFinance, "finance", "cost.import", "cost.allocate", "cost.read", "profit.read"); err != nil {
			return err
		}
		return st.Mutate(func(s *store.State) error {
			s.M4.CostPeriods = append(s.M4.CostPeriods, domain.CostPeriod{Metadata: qaMeta("cp1"), Period: "2027-01", Status: "estimated"})
			s.M4.AllocationRules = append(s.M4.AllocationRules, domain.AllocationRuleVersion{
				Metadata: qaMeta("ar1"), Version: "v1", CostBasis: "actual", FactorA: "1", FactorB: "1", FactorC: "1", Status: "active",
			})
			return nil
		})
	})
	doc := map[string]any{
		"sourceKind": "lease", "sourceId": "QA-NODE-1-HOUR", "amount": "80", "currency": "CNY",
		"periodStart": w0, "periodEnd": w1, "reason": "QA V21-22",
		"splits": []map[string]any{
			{"bucket": "production", "weight": "4", "resourceGroupId": "rg-a-p"},
			{"bucket": "test", "weight": "2"},
			{"bucket": "idle", "weight": "2"},
		},
	}
	e.must(http.MethodPost, "/api/v2/costs/import", qaFinance, http.StatusOK, doc)
	type costEntry struct {
		SourceID string `json:"sourceId"`
		Bucket string `json:"bucket"`
		Amount string `json:"amount"`
	}
	listCosts := func() []costEntry {
		data := e.must(http.MethodGet, "/api/v2/costs", qaFinance, http.StatusOK, nil)
		var out struct {
			Items []costEntry `json:"items"`
		}
		if err := json.Unmarshal(data, &out); err != nil {
			t.Fatalf("decode costs: %v (%s)", err, data)
		}
		own := make([]costEntry, 0, len(out.Items))
		for _, it := range out.Items {
			if it.SourceID == "QA-NODE-1-HOUR" {
				own = append(own, it)
			}
		}
		return own
	}
	items := listCosts()
	byBucket := map[string]string{}
	for _, it := range items {
		byBucket[it.Bucket] = it.Amount
	}
	if byBucket["production"] != "40" || byBucket["test"] != "20" || byBucket["idle"] != "20" {
		t.Fatalf("80 split = %v, want production 40 / test 20 / idle 20", byBucket)
	}

	// Duplicate import adds no cost (the node-hour stays one source of 80).
	e.must(http.MethodPost, "/api/v2/costs/import", qaFinance, http.StatusOK, doc)
	items = listCosts()
	if len(items) != 3 {
		t.Fatalf("duplicate import added entries: %+v", items)
	}

	// Allocation conserves the production pool (40) across requests.
	alloc := e.must(http.MethodPost, "/api/v2/costs/allocate", qaFinance, http.StatusOK, map[string]any{
		"costPeriodId": "cp1", "allocationRuleVersion": "v1",
		"weights": []map[string]any{{"requestId": "r1", "missTokens": 3}, {"requestId": "r2", "missTokens": 1}},
		"reason":  "QA V21-22",
	})
	var allocOut struct {
		Conservation struct {
			Balanced bool   `json:"balanced"`
			Residual string `json:"residual"`
		} `json:"conservation"`
	}
	if err := json.Unmarshal(alloc, &allocOut); err != nil {
		t.Fatalf("decode allocate: %v (%s)", err, alloc)
	}
	if !allocOut.Conservation.Balanced || allocOut.Conservation.Residual != "0" {
		t.Fatalf("allocation not conserved: %+v (%s)", allocOut.Conservation, alloc)
	}
	if code, data := e.raw(http.MethodPost, "/api/v2/costs/import", qaStranger, doc); code != http.StatusForbidden {
		t.Fatalf("stranger import: %d %s, want 403", code, data)
	}
}

// ============ Known integration gaps (reported as defects; tripwires not acceptance) ============

// TestQA_GapTripwires_ServiceBindingSupplyAndBottleneck pins two wiring gaps the
// QA review found in cmd/server/main.go on main 0961d83. These are NOT acceptance
// passes: they document the currently observed limited behaviour so the QA report
// can cite an executable check. When D/F fixes the wiring these tripwires fail
// and must be flipped into acceptance assertions.
//
//	GAP-1 (DIFF-4/C3): main wires routing.WithBindingsStore but not
//	  WithSupplyResolver, so a binding created on the real server resolves no
//	  stable supplyId (empty) and the binding→placement closure is absent.
//	GAP-2 (C3 shared bottleneck budget): main declares no bottleneck budget /
//	  membership source, so two supplies that share one bottleneck are accounted
//	  independently on the real lock path (X 7 + Y 4 both succeed).
func TestQA_GapTripwires_ServiceBindingSupplyAndBottleneck(t *testing.T) {
	e := newEnv(t, func(st *store.Store) error {
		if err := seedR24(st); err != nil {
			return err
		}
		if err := seedSubject(st, qaOps, "ops", "binding.manage", "binding.read", "placement.manage", "placement.read", "eligibility.manage", "eligibility.read", "line.read", "capacity.read", "reservation.read", "reservation.write"); err != nil {
			return err
		}
		return st.Mutate(func(s *store.State) error {
			// two distinct supplies sharing a nominal bottleneck "kv-north"
			s.M1.Lines = append(s.M1.Lines, qaLine("ln-x", "split", "serving"), qaLine("ln-y", "split", "serving"))
			sn := qaSnap("cs-x", "ln-x", w0, w1, 10*unitIn, 10*unitOut, [2]int64{10 * unitIn, 10 * unitOut})
			sn.Bottleneck = "kv-north"
			sn2 := qaSnap("cs-y", "ln-y", w0, w1, 10*unitIn, 10*unitOut, [2]int64{10 * unitIn, 10 * unitOut})
			sn2.Bottleneck = "kv-north"
			s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots, sn, sn2)
			return nil
		})
	})

	// GAP-1 observation: placement + binding on the real server; supplyId empty.
	e.must(http.MethodPost, "/api/v2/line-placements", qaOps, http.StatusCreated,
		map[string]any{"lineRevisionId": "rev-1", "clusterId": "cluster-a", "placementVersion": 1, "reason": "gap probe"})
	data := e.must(http.MethodPost, "/api/v2/service-bindings", qaOps, http.StatusCreated,
		map[string]any{"serviceId": "svc-gap", "lineRevisionId": "rev-1", "endpointId": "ep-gap",
			"policyVersion": "p1", "weight": 10, "reason": "gap probe"})
	var binding struct {
		ID       string `json:"id"`
		SupplyID string `json:"supplyId"`
		Revision uint64 `json:"revision"`
	}
	_ = json.Unmarshal(data, &binding)
	t.Logf("GAP-1 observed: binding supplyId=%q (placement cluster-a:rev-1 exists)", binding.SupplyID)
	if binding.SupplyID != "" {
		t.Fatalf("GAP-1 appears FIXED (supplyId=%q): flip this tripwire to an acceptance assertion", binding.SupplyID)
	}
	// publish succeeds, but supply identity stays empty in the detail view.
	if binding.ID != "" && binding.Revision > 0 {
		detail := e.must(http.MethodGet, "/api/v2/service-bindings/"+binding.ID, qaOps, http.StatusOK, nil)
		var got struct {
			SupplyID string `json:"supplyId"`
		}
		_ = json.Unmarshal(detail, &got)
		if got.SupplyID != "" {
			t.Fatalf("GAP-1 detail supplyId=%q: flip this tripwire", got.SupplyID)
		}
	}

	// GAP-2 observation: X locks 7 units, Y locks 4 units — both succeed because
	// no shared bottleneck budget is wired; inverse rows carry no bottleneck id.
	for _, p := range e.points("/api/v2/capacity/supply?windowStart=" + w0 + "&windowEnd=" + w1) {
		if p.LineID == "ln-x" || p.LineID == "ln-y" {
			if p.BottleneckID != "" {
				t.Fatalf("GAP-2 appears FIXED (%s has bottleneckBudgetId=%q): flip this tripwire", p.LineID, p.BottleneckID)
			}
		}
	}
	if code, data := e.reserve(qaPlanner, "ln-x", "si-x1", w0, w1, 7*unitIn, 7*unitOut, nil); code != http.StatusCreated {
		t.Fatalf("X lock: %d %s", code, data)
	}
	code, data := e.reserve(qaPlanner, "ln-y", "si-y1", w0, w1, 4*unitIn, 4*unitOut, nil)
	t.Logf("GAP-2 observed: after X 7 units on shared bottleneck kv-north, Y 4 units → HTTP %d %s", code, data)
	if code != http.StatusCreated {
		t.Fatalf("GAP-2 appears FIXED (Y 4 units refused: %d %s): flip this tripwire", code, data)
	}
}
