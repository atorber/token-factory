//go:build v21qa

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

func qaMeta(id string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1,
		CreatedAt: "2027-01-01T00:00:00Z", UpdatedAt: "2027-01-01T00:00:00Z", ActorID: "system"}
}

func qaLine(id, topology, status string) domain.Line {
	return domain.Line{Metadata: qaMeta(id), Name: "line-" + id, ModelID: "model-x",
		RecipeVersionID: "rv-" + id, Topology: topology, Status: status}
}

func qaSnap(id, line, start, end string, sellIn, sellOut int64, bottleneck string, joints ...[2]int64) domain.CapacitySnapshot {
	jps := make([]domain.JointPoint, 0, len(joints))
	for _, j := range joints {
		jps = append(jps, domain.JointPoint{InputTps: j[0], OutputTps: j[1]})
	}
	return domain.CapacitySnapshot{Metadata: qaMeta(id), LineID: line, Scenario: "default",
		Start: start, End: end, Topology: "mixed", InputTps: sellIn, OutputTps: sellOut,
		Bottleneck: bottleneck, JointPoints: jps, SellableInputTps: sellIn, SellableOutputTps: sellOut}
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

// seedSharedBottleneck installs two serving lines whose capacity snapshots carry
// the SAME shared-bottleneck attribution ("kv-north"), 10 units each.
func seedSharedBottleneck(st *store.Store) error {
	if err := seedSubject(st, qaPlanner, "planner",
		"capacity.read", "reservation.write", "reservation.read", "plan.read", "plan.write",
		"placement.read", "eligibility.read"); err != nil {
		return err
	}
	if err := seedSubject(st, qaOps, "ops",
		"binding.manage", "binding.read", "placement.manage", "placement.read",
		"eligibility.manage", "eligibility.read", "line.read", "capacity.read",
		"reservation.read", "reservation.write", "routing.policy"); err != nil {
		return err
	}
	return st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines, qaLine("ln-x", "split", "serving"), qaLine("ln-y", "split", "serving"))
		s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots,
			qaSnap("cs-x", "ln-x", w0, w1, 10*unitIn, 10*unitOut, "kv-north", [2]int64{10 * unitIn, 10 * unitOut}),
			qaSnap("cs-y", "ln-y", w0, w1, 10*unitIn, 10*unitOut, "kv-north", [2]int64{10 * unitIn, 10 * unitOut}),
		)
		return nil
	})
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
	env      []string
	tokens   map[string]string
}

// newEnv boots the REAL server binary against an isolated seeded store. env is a
// set of additional KEY=VALUE entries the server receives (e.g. the
// BOTTLENECK_BUDGETS declaration).
func newEnv(t *testing.T, seed func(*store.Store) error, env ...string) *qaEnv {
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
	e.env = append(e.env, env...)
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
	env := make([]string, 0, 16)
	for _, kv := range os.Environ() {
		key := kv
		if i := strings.IndexByte(kv, '='); i >= 0 {
			key = kv[:i]
		}
		switch key {
		case "ENABLE_DEMO", "APP_ENV", "JWT_SECRET", "BOOTSTRAP_ADMIN_PASSWORD",
			"DATA_FILE", "OBJECT_DIR", "WEB_DIST_DIR", "PORT", "BOTTLENECK_BUDGETS":
			continue
		}
		env = append(env, kv)
	}
	env = append(env,
		"DATA_FILE="+e.dataFile, "OBJECT_DIR="+e.objDir, "WEB_DIST_DIR=", "PORT="+e.port,
		"JWT_SECRET="+qaSecret, "BOOTSTRAP_ADMIN_PASSWORD="+qaPass,
	)
	env = append(env, e.env...)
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
	LedgerID      string `json:"ledgerId"`
	LineID        string `json:"lineId"`
	WindowStart   string `json:"windowStart"`
	WindowEnd     string `json:"windowEnd"`
	CommittedIn   int64  `json:"committedInputTps"`
	CommittedOut  int64  `json:"committedOutputTps"`
	LockedIn      int64  `json:"lockedInputTps"`
	LockedOut     int64  `json:"lockedOutputTps"`
	SellableIn    int64  `json:"sellableInputTps"`
	SellableOut   int64  `json:"sellableOutputTps"`
	GapIn         int64  `json:"gapInputTps"`
	GapOut        int64  `json:"gapOutputTps"`
	SupplyID      string `json:"supplyId"`
	SupplyVersion string `json:"supplyVersion"`
	Eligible      bool   `json:"eligible"`
	Authoritative bool   `json:"authoritative"`
	BottleneckID  string `json:"bottleneckBudgetId"`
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

func (e *qaEnv) reserve(subject, lineID, serviceItem, ws, we string, in, out int64, extra map[string]any) (int, []byte) {
	e.t.Helper()
	body := map[string]any{"contractId": "c-qa", "serviceItemId": serviceItem,
		"windowStart": ws, "windowEnd": we, "inputTps": in, "outputTps": out, "reason": "QA 验收锁定"}
	if lineID != "" {
		body["lineId"] = lineID
	}
	for k, v := range extra {
		body[k] = v
	}
	return e.raw(http.MethodPost, "/api/v2/reservations", subject, body)
}

type qaReservation struct {
	ID      string `json:"id"`
	Version uint64 `json:"version"`
	Status  string `json:"status"`
}

func (e *qaEnv) parseReservation(data []byte) qaReservation {
	e.t.Helper()
	var out struct {
		Reservations []qaReservation `json:"reservations"`
	}
	if err := json.Unmarshal(data, &out); err != nil || len(out.Reservations) != 1 {
		e.t.Fatalf("reserve response = %s", data)
	}
	return out.Reservations[0]
}

func (e *qaEnv) release(subject string, r qaReservation) (int, []byte) {
	e.t.Helper()
	return e.raw(http.MethodPost, "/api/v2/reservations/"+r.ID+"/release", subject,
		map[string]any{"reason": "QA 验收释放"}, fmt.Sprintf("If-Match: %q", fmt.Sprint(r.Version)))
}
