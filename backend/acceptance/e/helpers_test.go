//go:build e

package e

import (
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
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
	"token-factory/internal/planning"
	"token-factory/internal/store"
)

// Subjects (grants per A-CONTRACTS §4 / V2.0 M2 §4.4). A stranger has no grant.
const (
	ePlanner  = "usr-e-planner"
	eCommerce = "usr-e-commerce"
	eStranger = "usr-e-stranger"

	eDept = "dept-default"

	// Half-open windows (left-closed, right-open).
	eW0  = "2027-01-01T00:00:00Z"
	eW0b = "2027-01-15T00:00:00Z" // middle of [eW0,eW1)
	eW1  = "2027-02-01T00:00:00Z"
	eW2  = "2027-03-01T00:00:00Z"

	// R24 unit: 5,000 input / 1,000 output Token/s.
	eUnitIn  = int64(5000)
	eUnitOut = int64(1000)
)

type eenv struct {
	st  *store.Store
	mgr *auth.Manager
	h   http.Handler
}

func eMeta(id string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: eW0, UpdatedAt: eW0, ActorID: "system"}
}

// newEEnv boots the isolated store and wires identity → capacity (M1 read) →
// commerce → planning in the server's registration order.
func newEEnv(t *testing.T, opts ...planning.Option) *eenv {
	t.Helper()
	return newEEnvAt(t, "2027-01-01T00:00:00Z", opts...)
}

func newEEnvAt(t *testing.T, now string, opts ...planning.Option) *eenv {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("e-qa-acceptance-secret-0000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	seedESubject(t, st, ePlanner, "planner", []string{"capacity.read", "reservation.write", "reservation.read", "plan.read"})
	seedESubject(t, st, eCommerce, "commerce", []string{
		"customer.write", "customer.read", "price.publish", "price.read", "contract.write", "contract.read",
		"contract.sign", "contract.activate", "project.manage", "entitlement.read", "capacity.read", "reservation.read",
	})

	clock := func() string { return now }
	at := func() time.Time {
		tm, _ := time.Parse(time.RFC3339, now)
		return tm
	}
	planningSvc := planning.New(st, svc, append([]planning.Option{planning.WithM1Store(st), planning.WithAuthenticator(mgr), planning.WithClock(clock)}, opts...)...)
	commerceSvc := commerce.New(st, svc, commerce.WithCapacityLocker(planningSvc), commerce.WithM1Store(st), commerce.WithAuthenticator(mgr), commerce.WithClock(at))
	capSvc := capacity.New(st, svc, capacity.WithSubjectResolver(svc.SubjectFromRequest))

	mux := http.NewServeMux()
	capSvc.Register(mux)
	commerceSvc.Register(mux)
	planningSvc.Register(mux)
	return &eenv{st: st, mgr: mgr, h: mux}
}

func seedESubject(t *testing.T, st *store.Store, subject, role string, actions []string) {
	t.Helper()
	if err := st.Mutate(func(s *store.State) error {
		ids := &s.Identity
		ids.Members = append(ids.Members, domain.Membership{Metadata: eMeta("mem-" + subject), Subject: subject, Department: eDept, Enabled: true})
		for _, a := range actions {
			ids.Grants = append(ids.Grants, domain.RoleGrant{
				Metadata: eMeta("g-" + subject + "-" + a), Subject: subject, Department: eDept,
				Role: role, Action: a, Scope: domain.Scope{FactoryID: domain.DefaultFactoryID}, Effect: "allow",
			})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func (e *eenv) token(t *testing.T, subject string) string {
	t.Helper()
	u := &domain.User{ID: subject, Username: subject, DisplayName: subject, Role: domain.Role("planner")}
	tok, _, err := e.mgr.Sign(u, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

var eKeySeq int64

// eDo performs an HTTP request; every write gets a distinct Idempotency-Key unless
// the caller passes one (replay assertions). Extra headers are "Name: value".
func eDo(t *testing.T, e *eenv, method, path, subject string, body any, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *strings.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = strings.NewReader(string(b))
	} else {
		rdr = strings.NewReader("")
	}
	req := httptest.NewRequest(method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	if subject != "" {
		req.Header.Set("Authorization", "Bearer "+e.token(t, subject))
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
		req.Header.Set("Idempotency-Key", fmt.Sprintf("e-%d", atomic.AddInt64(&eKeySeq, 1)))
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

type eErr struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details"`
}

func eError(t *testing.T, rec *httptest.ResponseRecorder) eErr {
	t.Helper()
	var out eErr
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("body is not an API error: %v\n%s", err, rec.Body.String())
	}
	return out
}

// eWantError asserts the status and the frozen error code.
func eWantError(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) eErr {
	t.Helper()
	got := eError(t, rec)
	if rec.Code != status || got.Code != code {
		t.Fatalf("want %d %s, got %d %s (%s)", status, code, rec.Code, got.Code, rec.Body.String())
	}
	return got
}

// ---- fixtures ----

type eSnap struct {
	id              string
	line            string
	start, end      string
	sellIn, sellOut int64
	rawIn, rawOut   int64 // Input/Output columns (may exceed sellable)
	joints          [][2]int64
}

func seedE(t *testing.T, e *eenv, lines []domain.Line, snaps []eSnap) {
	t.Helper()
	if err := e.st.Mutate(func(s *store.State) error {
		s.M1.Lines = append(s.M1.Lines, lines...)
		for _, sn := range snaps {
			jps := make([]domain.JointPoint, 0, len(sn.joints))
			for _, j := range sn.joints {
				jps = append(jps, domain.JointPoint{InputTps: j[0], OutputTps: j[1]})
			}
			in, out := sn.rawIn, sn.rawOut
			if in == 0 && out == 0 {
				in, out = sn.sellIn, sn.sellOut
			}
			s.M1.CapacitySnapshots = append(s.M1.CapacitySnapshots, domain.CapacitySnapshot{
				Metadata: eMeta(sn.id), LineID: sn.line, Scenario: "default", Start: sn.start, End: sn.end,
				Topology: "mixed", InputTps: in, OutputTps: out, Bottleneck: "mixed",
				JointPoints: jps, SellableInputTps: sn.sellIn, SellableOutputTps: sn.sellOut,
			})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func eLine(id, topology, status string) domain.Line {
	return domain.Line{Metadata: eMeta(id), Name: "line-" + id, ModelID: "model-x", RecipeVersionID: "rv-1", Topology: topology, Status: status}
}

// seedR24 installs the R24 fixture at the 6/4 split: line A (separated, P/D
// tested jointly for 6 units) commits 30,000/6,000; line B (mixed, 4 units)
// commits 20,000/4,000. Total supply 10 units = 50,000/10,000.
func seedR24(t *testing.T, e *eenv) {
	t.Helper()
	seedE(t, e,
		[]domain.Line{eLine("ln-a", "split", "serving"), eLine("ln-b", "mixed", "serving")},
		[]eSnap{
			{id: "cs-a", line: "ln-a", start: eW0, end: eW1, sellIn: 6 * eUnitIn, sellOut: 6 * eUnitOut, joints: [][2]int64{{6 * eUnitIn, 6 * eUnitOut}}},
			{id: "cs-b", line: "ln-b", start: eW0, end: eW1, sellIn: 4 * eUnitIn, sellOut: 4 * eUnitOut, joints: [][2]int64{{4 * eUnitIn, 4 * eUnitOut}}},
		})
}

// units converts R24 units to the dual-dimension vector.
func units(n int64) (int64, int64) { return n * eUnitIn, n * eUnitOut }

// ---- write entrypoints ----

// lock performs a real Reserve over HTTP. lineID empty = place across supplies.
func (e *eenv) lock(t *testing.T, lineID, si, ws, we string, in, out int64, extra map[string]any, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	body := map[string]any{"contractId": "c-e", "serviceItemId": si, "windowStart": ws, "windowEnd": we, "inputTps": in, "outputTps": out, "reason": "E 验收锁定"}
	if lineID != "" {
		body["lineId"] = lineID
	}
	for k, v := range extra {
		body[k] = v
	}
	return eDo(t, e, http.MethodPost, "/api/v2/reservations", ePlanner, body, headers...)
}

// lockUnits reserves n R24 units; it returns the new reservation.
func lockUnits(t *testing.T, e *eenv, lineID, si, ws, we string, n int64, extra map[string]any) domain.Reservation {
	t.Helper()
	in, out := units(n)
	rec := e.lock(t, lineID, si, ws, we, in, out, extra)
	if rec.Code != http.StatusCreated {
		t.Fatalf("reserve %s/%s [%s,%s) %d units: %d %s", lineID, si, ws, we, n, rec.Code, rec.Body.String())
	}
	var res struct {
		Reservations []domain.Reservation `json:"reservations"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &res)
	if len(res.Reservations) != 1 {
		t.Fatalf("reserve response = %s", rec.Body.String())
	}
	return res.Reservations[0]
}

// lockUnitsWant asserts a refused reserve of n units.
func lockUnitsWant(t *testing.T, e *eenv, lineID, si, ws, we string, n int64, status int, code string, extra map[string]any) eErr {
	t.Helper()
	in, out := units(n)
	rec := e.lock(t, lineID, si, ws, we, in, out, extra)
	return eWantError(t, rec, status, code)
}

func (e *eenv) move(t *testing.T, res domain.Reservation, ws, we, lineID, version string) *httptest.ResponseRecorder {
	t.Helper()
	body := map[string]any{"windowStart": ws, "windowEnd": we, "reason": "E 验收移动"}
	if lineID != "" {
		body["lineId"] = lineID
	}
	if version != "" {
		body["supplyVersion"] = version
	}
	return eDo(t, e, http.MethodPost, "/api/v2/reservations/"+res.ID+"/move", ePlanner, body, fmt.Sprintf("If-Match: %q", fmt.Sprint(res.Version)))
}

func (e *eenv) release(t *testing.T, res domain.Reservation) *httptest.ResponseRecorder {
	t.Helper()
	return eDo(t, e, http.MethodPost, "/api/v2/reservations/"+res.ID+"/release", ePlanner,
		map[string]any{"reason": "E 验收释放"}, fmt.Sprintf("If-Match: %q", fmt.Sprint(res.Version)))
}

// ---- reads ----

type ePoint struct {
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
}

type ePage struct {
	Items []ePoint `json:"items"`
}

func ePoints(t *testing.T, e *eenv, path string) []ePoint {
	t.Helper()
	rec := eDo(t, e, http.MethodGet, path, ePlanner, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s: %d %s", path, rec.Code, rec.Body.String())
	}
	var page ePage
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("GET %s: %v", path, err)
	}
	return page.Items
}

func eLedgers(t *testing.T, e *eenv) []ePoint {
	return ePoints(t, e, "/api/v2/capacity/ledgers?limit=100")
}

// supplyVersionOf reads the previewed supply version of one line over a window.
func supplyVersionOf(t *testing.T, e *eenv, lineID, ws, we string) (string, bool) {
	t.Helper()
	for _, p := range ePoints(t, e, "/api/v2/capacity/supply?lineId="+lineID+"&windowStart="+ws+"&windowEnd="+we) {
		if p.LineID == lineID && p.WindowStart >= ws && p.WindowEnd <= we {
			return p.SupplyVersion, p.Eligible
		}
	}
	t.Fatalf("no supply window for %s over [%s,%s)", lineID, ws, we)
	return "", false
}

func eState(t *testing.T, e *eenv) domain.M2State {
	t.Helper()
	var m domain.M2State
	e.st.ReadM2(func(st domain.M2State) { m = st })
	return m
}

// totals sums C/L/S/gap over the ledger points of one window (per line, then
// added: same load unit, every line reported separately before summing).
func totals(pts []ePoint) (c, l, s, g [2]int64) {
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

func eAuditActions(t *testing.T, e *eenv, targetID string) []string {
	t.Helper()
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

func setLineStatus(t *testing.T, e *eenv, lineID, status string) {
	t.Helper()
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M1.Lines {
			if s.M1.Lines[i].ID == lineID {
				s.M1.Lines[i].Status = status
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// setSellable changes a snapshot's sellable columns (a supply change).
func setSellable(t *testing.T, e *eenv, snapID string, in, out int64) {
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

// capacitySummaryJSON mirrors GET /api/v2/capacity/summary.
type capacitySummaryJSON struct {
	CommittedIn  int64    `json:"committedInputTps"`
	LockedIn     int64    `json:"lockedInputTps"`
	SellableIn   int64    `json:"sellableInputTps"`
	GapIn        int64    `json:"gapInputTps"`
	CommittedOut int64    `json:"committedOutputTps"`
	LockedOut    int64    `json:"lockedOutputTps"`
	SellableOut  int64    `json:"sellableOutputTps"`
	GapOut       int64    `json:"gapOutputTps"`
	BySupply     []ePoint `json:"bySupply"`
}

// eSummary reads the deduplicated window summary (netted over the supplies).
func eSummary(t *testing.T, e *eenv, ws, we string) capacitySummaryJSON {
	t.Helper()
	rec := eDo(t, e, http.MethodGet, "/api/v2/capacity/summary?windowStart="+ws+"&windowEnd="+we, ePlanner, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("summary: %d %s", rec.Code, rec.Body.String())
	}
	var out capacitySummaryJSON
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func eDecode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	return out
}

// addDec adds two non-negative decimal strings exactly.
func addDec(t *testing.T, a, b string) string {
	t.Helper()
	x, ok1 := new(big.Rat).SetString(a)
	y, ok2 := new(big.Rat).SetString(b)
	if !ok1 || !ok2 {
		t.Fatalf("bad decimal %q / %q", a, b)
	}
	s := new(big.Rat).Add(x, y).FloatString(4)
	return strings.TrimRight(strings.TrimRight(s, "0"), ".")
}
