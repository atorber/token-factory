package quality_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/quality"
	"token-factory/internal/store"
)

// ---- test doubles ----

type fakeAuth struct {
	mu      sync.Mutex
	allowed map[string]map[string]bool
	calls   []string
}

func (f *fakeAuth) allow(subject string, actions ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.allowed == nil {
		f.allowed = map[string]map[string]bool{}
	}
	if f.allowed[subject] == nil {
		f.allowed[subject] = map[string]bool{}
	}
	for _, a := range actions {
		f.allowed[subject][a] = true
	}
}

func (f *fakeAuth) deny(subject, action string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.allowed[subject] == nil {
		f.allowed[subject] = map[string]bool{}
	}
	f.allowed[subject][action] = false
}

func (f *fakeAuth) Authorize(_ context.Context, subject, action string, _ domain.Scope, _ []string) error {
	f.mu.Lock()
	f.calls = append(f.calls, subject+":"+action)
	f.mu.Unlock()
	if f.allowed[subject] != nil && f.allowed[subject][action] {
		return nil
	}
	return errors.New("forbidden")
}

type testClock struct {
	mu sync.Mutex
	n  int
}

func (c *testClock) next() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.n++
	return time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC).Add(time.Duration(c.n) * time.Second).Format(time.RFC3339)
}

type harness struct {
	t     *testing.T
	st    *store.Store
	svc   *quality.Service
	mux   *http.ServeMux
	mgr   *auth.Manager
	authz *fakeAuth
	seq   int
}

func (h *harness) ik() string {
	h.seq++
	return fmt.Sprintf("ik-%d", h.seq)
}

func newHarness(t *testing.T, runner quality.Runner) *harness {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	az := &fakeAuth{}
	mgr := auth.NewManager("qa-test-secret-0123456789abcdef0123456789abcdef")
	clk := &testClock{}
	opts := []quality.Option{quality.WithAuthManager(mgr), quality.WithNow(clk.next)}
	if runner != nil {
		opts = append(opts, quality.WithRunner(runner))
	}
	svc := quality.New(st, az, opts...)
	mux := http.NewServeMux()
	svc.Register(mux)
	return &harness{t: t, st: st, svc: svc, mux: mux, mgr: mgr, authz: az}
}

func (h *harness) bearer(subject string) string {
	h.t.Helper()
	tok, _, err := h.mgr.Sign(&domain.User{ID: subject, Role: domain.RolePlatformAdmin, Username: subject}, time.Hour)
	if err != nil {
		h.t.Fatalf("sign: %v", err)
	}
	return "Bearer " + tok
}

func (h *harness) do(method, path, bearer, idemKey, ifMatch string, body any) *httptest.ResponseRecorder {
	h.t.Helper()
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", bearer)
	}
	if idemKey != "" {
		req.Header.Set("Idempotency-Key", idemKey)
	}
	if ifMatch != "" {
		req.Header.Set("If-Match", ifMatch)
	}
	rec := httptest.NewRecorder()
	h.mux.ServeHTTP(rec, req)
	return rec
}

func decodeBody[T any](h *harness, rec *httptest.ResponseRecorder) T {
	h.t.Helper()
	var v T
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		h.t.Fatalf("decode response: %v (body=%s)", err, rec.Body.String())
	}
	return v
}

type apiErr struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type listResp[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"nextCursor"`
}

// ---- request fixtures ----

type recipeReq struct {
	ModelDigest   string             `json:"modelDigest"`
	EngineDigest  string             `json:"engineDigest"`
	ImageRef      string             `json:"imageRef"`
	TokenizerRef  string             `json:"tokenizerRef"`
	Topology      string             `json:"topology"`
	Precision     string             `json:"precision"`
	Parallelism   string             `json:"parallelism"`
	CacheConfig   string             `json:"cacheConfig"`
	ContextConfig string             `json:"contextConfig"`
	GroupSpecs    []domain.GroupSpec `json:"groupSpecs"`
	Reason        string             `json:"reason"`
}

func mixedRecipe(model, engine, precision string) recipeReq {
	return recipeReq{
		ModelDigest:   model,
		EngineDigest:  engine,
		ImageRef:      "img-v1",
		TokenizerRef:  "tok-v1",
		Topology:      "mixed",
		Precision:     precision,
		Parallelism:   "tp2",
		CacheConfig:   "prefix",
		ContextConfig: "8k",
		GroupSpecs: []domain.GroupSpec{
			{Role: "full", Machine: "H100", CardsPerReplica: 8, Replicas: 1},
		},
		Reason: "登记配方",
	}
}

func splitRecipe(model, engine, precision string) recipeReq {
	r := mixedRecipe(model, engine, precision)
	r.Topology = "split"
	r.GroupSpecs = []domain.GroupSpec{
		{Role: "p", Machine: "H100", CardsPerReplica: 4, Replicas: 1},
		{Role: "d", Machine: "A100", CardsPerReplica: 4, Replicas: 1},
	}
	return r
}

type runReq struct {
	Scenario         string `json:"scenario"`
	ModelVersion     string `json:"modelVersion"`
	TokenizerVersion string `json:"tokenizerVersion"`
	EngineDigest     string `json:"engineDigest"`
	Machine          string `json:"machine"`
	CardCount        int    `json:"cardCount"`
	Precision        string `json:"precision"`
	Parallel         string `json:"parallel"`
	CacheConfig      string `json:"cacheConfig"`
	ContextDist      string `json:"contextDist"`
	IORatio          string `json:"ioRatio"`
	Concurrency      int    `json:"concurrency"`
	Warmup           string `json:"warmup"`
	ObservedWindow   string `json:"observedWindow"`
	Repetitions      int    `json:"repetitions"`
	ErrorRate        string `json:"errorRate"`
	QualityResult    string `json:"qualityResult"`
	LatencyP50       string `json:"latencyP50"`
	LatencyP95       string `json:"latencyP95"`
	LatencyP99       string `json:"latencyP99"`
	TargetHitRatio   string `json:"targetHitRatio"`
	MeasuredHitRatio string `json:"measuredHitRatio"`
	Reason           string `json:"reason"`
}

func validRun(scenario, precision string) runReq {
	return runReq{
		Scenario:         scenario,
		ModelVersion:     "m-1",
		TokenizerVersion: "tok-1",
		EngineDigest:     "eng-1",
		Machine:          "H100",
		CardCount:        8,
		Precision:        precision,
		Parallel:         "tp2",
		CacheConfig:      "prefix",
		ContextDist:      "1k-8k",
		IORatio:          "5:1",
		Concurrency:      64,
		Warmup:           "60s",
		ObservedWindow:   "300s",
		Repetitions:      3,
		ErrorRate:        "0.001",
		QualityResult:    "pass",
		LatencyP50:       "120",
		LatencyP95:       "200",
		LatencyP99:       "260",
		TargetHitRatio:   "0.70",
		MeasuredHitRatio: "0.68",
		Reason:           "跑基线",
	}
}

func peakRunner() *quality.MockRunner {
	r := quality.NewMockRunner()
	r.Set("peak", quality.ScenarioSpec{Passed: true, Points: []domain.FeasiblePoint{
		{InputTps: 1000, HitTps: 700, OutputTps: 1900, WindowStart: "t0", WindowEnd: "t1"},
	}})
	return r
}

func (h *harness) createRecipe(subject string, req recipeReq) domain.RecipeVersion {
	h.t.Helper()
	rec := h.do(http.MethodPost, "/api/v2/recipes", h.bearer(subject), h.ik(), "", req)
	if rec.Code != http.StatusCreated {
		h.t.Fatalf("create recipe: status %d body=%s", rec.Code, rec.Body.String())
	}
	return decodeBody[domain.RecipeVersion](h, rec)
}

func (h *harness) createRun(subject, recipeID string, req runReq) string {
	h.t.Helper()
	rec := h.do(http.MethodPost, "/api/v2/recipes/"+recipeID+"/baseline-runs", h.bearer(subject), h.ik(), "", req)
	if rec.Code != http.StatusAccepted {
		h.t.Fatalf("create run: status %d body=%s", rec.Code, rec.Body.String())
	}
	var v map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		h.t.Fatalf("decode run resp: %v", err)
	}
	id, _ := v["baselineRunId"].(string)
	if id == "" {
		h.t.Fatalf("no baselineRunId in %v", v)
	}
	return id
}

func (h *harness) listBaselines(subject string) []domain.Baseline {
	h.t.Helper()
	rec := h.do(http.MethodGet, "/api/v2/baselines", h.bearer(subject), "", "", nil)
	if rec.Code != http.StatusOK {
		h.t.Fatalf("list baselines: status %d body=%s", rec.Code, rec.Body.String())
	}
	return decodeBody[listResp[domain.Baseline]](h, rec).Items
}

func (h *harness) m1State() domain.M1State {
	h.t.Helper()
	var st domain.M1State
	h.st.ReadM1(func(s domain.M1State) { st = s })
	return st
}

// ---- tests ----

func TestRecipeCreateAndAppendOnly(t *testing.T) {
	h := newHarness(t, nil)
	h.authz.allow("usr-eng", "recipe.write")

	first := h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "fp16"))
	if first.Status != "draft" || first.Revision != 1 {
		t.Fatalf("first recipe status/revision = %q/%d, want draft/1", first.Status, first.Revision)
	}
	// Same (model, engine) creates a NEW version; the original is unchanged.
	second := h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "bf16"))
	if second.ID == first.ID {
		t.Fatalf("append-only violated: same id reused %q", second.ID)
	}

	st := h.m1State()
	if len(st.RecipeVersions) != 2 {
		t.Fatalf("got %d versions, want 2", len(st.RecipeVersions))
	}
	if st.RecipeVersions[0].Precision != "fp16" || st.RecipeVersions[0].ModelDigest != "m1" {
		t.Fatalf("first version mutated: %+v", st.RecipeVersions[0])
	}
}

func TestRecipeListAndSplitValidation(t *testing.T) {
	h := newHarness(t, nil)
	h.authz.allow("usr-eng", "recipe.write", "recipe.read")

	h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "fp16"))
	h.createRecipe("usr-eng", splitRecipe("m2", "eng-2", "bf16"))

	rec := h.do(http.MethodGet, "/api/v2/recipes", h.bearer("usr-eng"), "", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list: %d", rec.Code)
	}
	if items := decodeBody[listResp[domain.RecipeVersion]](h, rec).Items; len(items) != 2 {
		t.Fatalf("want 2 recipes, got %d", len(items))
	}

	// A split recipe missing a d-group is rejected.
	bad := splitRecipe("m3", "eng-3", "bf16")
	bad.GroupSpecs = bad.GroupSpecs[:1]
	rec = h.do(http.MethodPost, "/api/v2/recipes", h.bearer("usr-eng"), "ik-bad-split", "", bad)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("split recipe without d-group should 422, got %d", rec.Code)
	}
}

func TestBaselineRunMissingMandatoryField422(t *testing.T) {
	h := newHarness(t, nil)
	h.authz.allow("usr-eng", "recipe.write")
	h.authz.allow("usr-qa", "baseline.publish")

	rcp := h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "fp16"))
	req := validRun("peak", "fp16")
	req.ModelVersion = ""
	rec := h.do(http.MethodPost, "/api/v2/recipes/"+rcp.ID+"/baseline-runs", h.bearer("usr-qa"), "ik-run-missing", "", req)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("want 422, got %d body=%s", rec.Code, rec.Body.String())
	}
	if e := decodeBody[apiErr](h, rec); e.Code != "INVALID_ARGUMENT" || !strings.Contains(e.Message, "modelVersion") {
		t.Fatalf("unexpected error %+v", e)
	}
}

func TestBaselineRunFeasiblePoints(t *testing.T) {
	h := newHarness(t, peakRunner())
	h.authz.allow("usr-eng", "recipe.write")
	h.authz.allow("usr-qa", "baseline.publish", "baseline.read")

	rcp := h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "fp16"))
	runID := h.createRun("usr-qa", rcp.ID, validRun("peak", "fp16"))

	rec := h.do(http.MethodGet, "/api/v2/baseline-runs/"+runID, h.bearer("usr-qa"), "", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("get run: %d %s", rec.Code, rec.Body.String())
	}
	run := decodeBody[domain.BaselineRun](h, rec)
	if run.Status != "passed" || len(run.FeasiblePoints) != 1 {
		t.Fatalf("run status/points = %q/%d", run.Status, len(run.FeasiblePoints))
	}
	if run.FeasiblePoints[0].HitTps > run.FeasiblePoints[0].InputTps {
		t.Fatal("hit > input")
	}
}

// TestCrossWindowStitchingRejected verifies mixed-topology points spanning two
// windows are refused (no single-peak stitching across tests).
func TestCrossWindowStitchingRejected(t *testing.T) {
	points := []domain.FeasiblePoint{
		{InputTps: 1000, HitTps: 700, OutputTps: 1900, WindowStart: "t0", WindowEnd: "t1"},
		{InputTps: 2000, HitTps: 1400, OutputTps: 3800, WindowStart: "t2", WindowEnd: "t3"},
	}
	if err := quality.ValidateFeasibleSet(points); err == nil || !strings.Contains(err.Error(), "span different") {
		t.Fatalf("expected cross-window rejection, got %v", err)
	}
}

func TestR1Functions(t *testing.T) {
	if _, ok := quality.MissTps(100, 150); ok {
		t.Fatal("MissTps should reject h > i")
	}
	if miss, ok := quality.MissTps(100, 30); !ok || miss != 70 {
		t.Fatalf("MissTps(100,30) = %d,%v", miss, ok)
	}
	if ratio, has := quality.AggHitRatio(0, 0); has || ratio != "" {
		t.Fatalf("zero input must be no-sample, got %q,%v", ratio, has)
	}
	if ratio, has := quality.AggHitRatio(1000, 700); !has || ratio != "0.7000" {
		t.Fatalf("AggHitRatio(1000,700) = %q,%v", ratio, has)
	}
	if err := quality.ValidateFeasiblePoint(domain.FeasiblePoint{InputTps: 10, HitTps: 11, OutputTps: 1}); err == nil {
		t.Fatal("ValidateFeasiblePoint should reject hit>input")
	}
	if est, ok := quality.ScaleEstimate(1000, 4, "0.80", false); !ok || est != 3200 {
		t.Fatalf("ScaleEstimate = %d,%v want 3200", est, ok)
	}
	if est, ok := quality.ScaleEstimate(4000, 4, "0.80", true); !ok || est != 4000 {
		t.Fatalf("coversWholeGroup should keep baseline, got %d", est)
	}
}

func TestSplitJointPoints(t *testing.T) {
	if err := quality.ValidateJointPoints([]domain.JointPoint{{InputTps: 1000, OutputTps: 5000, KVThroughputTps: 6000}}); err != nil {
		t.Fatalf("valid joint points rejected: %v", err)
	}
	if err := quality.ValidateJointPoints([]domain.JointPoint{{InputTps: 1000, OutputTps: 5000}}); err == nil {
		t.Fatal("joint points without KV bandwidth should be rejected")
	}
}

func TestBaselinePublishEvidenceImmutabilityAndRetire(t *testing.T) {
	h := newHarness(t, peakRunner())
	h.authz.allow("usr-eng", "recipe.write")
	h.authz.allow("usr-qa", "baseline.publish", "baseline.read")

	rcp := h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "fp16"))
	h.createRun("usr-qa", rcp.ID, validRun("peak", "fp16"))
	bs := h.listBaselines("usr-qa")
	if len(bs) != 1 || bs[0].Status != "testing" {
		t.Fatalf("expected one testing baseline, got %+v", bs)
	}
	baselineID := bs[0].ID
	evidence := domain.BaselineEvidence{
		Machine: "H100", EngineDigest: "eng-1", ModelDigest: "m1", Topology: "mixed",
		FeasiblePoints: []domain.FeasiblePoint{{InputTps: 1000, HitTps: 700, OutputTps: 1900, WindowStart: "t0", WindowEnd: "t1"}},
	}
	pub := map[string]any{"evidence": evidence, "thresholds": map[string]string{"errorRate": "0.001"}, "reason": "认证"}
	if rec := h.do(http.MethodPost, "/api/v2/baselines/"+baselineID+"/publish", h.bearer("usr-qa"), "ik-pub-1", `"1"`, pub); rec.Code != http.StatusOK {
		t.Fatalf("publish: %d %s", rec.Code, rec.Body.String())
	}
	// Re-publish with different evidence must be refused (evidence immutable).
	pub2 := map[string]any{"evidence": domain.BaselineEvidence{
		Machine: "H100", EngineDigest: "eng-1", ModelDigest: "m1", Topology: "mixed",
		FeasiblePoints: []domain.FeasiblePoint{{InputTps: 999, HitTps: 500, OutputTps: 1800, WindowStart: "t0", WindowEnd: "t1"}},
	}, "thresholds": map[string]string{"errorRate": "0.001"}, "reason": "再认证"}
	rec := h.do(http.MethodPost, "/api/v2/baselines/"+baselineID+"/publish", h.bearer("usr-qa"), "ik-pub-2", `"2"`, pub2)
	if rec.Code != http.StatusConflict {
		t.Fatalf("re-publish should 409, got %d %s", rec.Code, rec.Body.String())
	}

	// Retire keeps history and records retireReason; If-Match is current rev 2.
	rec = h.do(http.MethodPost, "/api/v2/baselines/"+baselineID+"/retire", h.bearer("usr-qa"), "ik-retire-1", `"2"`, map[string]any{"reason": "维护停用"})
	if rec.Code != http.StatusOK {
		t.Fatalf("retire: %d %s", rec.Code, rec.Body.String())
	}
	if retired := decodeBody[domain.Baseline](h, rec); retired.Status != "retired" || retired.RetireReason != "维护停用" {
		t.Fatalf("retire result %+v", retired)
	}
	after := h.listBaselines("usr-qa")
	if len(after) != 1 || after[0].Status != "retired" {
		t.Fatalf("retired baseline must be retained: %+v", after)
	}
}

func TestT03ModelSwitchInvalidatesOldBaseline(t *testing.T) {
	h := newHarness(t, peakRunner())
	h.authz.allow("usr-eng", "recipe.write")
	h.authz.allow("usr-qa", "baseline.publish", "baseline.read")

	// Baseline A: precision fp16, machine H100, engine eng-1, topology mixed.
	rcpA := h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "fp16"))
	h.createRun("usr-qa", rcpA.ID, validRun("peak", "fp16"))
	idA := h.listBaselines("usr-qa")[0].ID
	evA := domain.BaselineEvidence{
		Machine: "H100", EngineDigest: "eng-1", ModelDigest: "m1", Topology: "mixed",
		FeasiblePoints: []domain.FeasiblePoint{{InputTps: 1000, HitTps: 700, OutputTps: 1900, WindowStart: "t0", WindowEnd: "t1"}},
	}
	if rec := h.do(http.MethodPost, "/api/v2/baselines/"+idA+"/publish", h.bearer("usr-qa"), "ik-pubA", `"1"`, map[string]any{"evidence": evA, "thresholds": map[string]string{}, "reason": "认证"}); rec.Code != http.StatusOK {
		t.Fatalf("publish A: %d %s", rec.Code, rec.Body.String())
	}

	// Baseline B: same model digest, precision swictched fp8, engine changed.
	rcpB := h.createRecipe("usr-eng", mixedRecipe("m1", "eng-2", "fp8"))
	h.createRun("usr-qa", rcpB.ID, validRun("peak", "fp8"))
	var idB string
	for _, b := range h.listBaselines("usr-qa") {
		if b.ID != idA {
			idB = b.ID
		}
	}
	evB := domain.BaselineEvidence{
		Machine: "H100", EngineDigest: "eng-2", ModelDigest: "m1", Topology: "mixed",
		FeasiblePoints: []domain.FeasiblePoint{{InputTps: 1100, HitTps: 800, OutputTps: 2100, WindowStart: "t0", WindowEnd: "t1"}},
	}
	if rec := h.do(http.MethodPost, "/api/v2/baselines/"+idB+"/publish", h.bearer("usr-qa"), "ik-pubB", `"1"`, map[string]any{"evidence": evB, "thresholds": map[string]string{}, "reason": "切换精度认证"}); rec.Code != http.StatusOK {
		t.Fatalf("publish B: %d %s", rec.Code, rec.Body.String())
	}

	var a, b domain.Baseline
	for _, x := range h.listBaselines("usr-qa") {
		switch x.ID {
		case idA:
			a = x
		case idB:
			b = x
		}
	}
	if a.Status != "retired" || a.RetireReason == "" {
		t.Fatalf("old baseline not invalidated: %+v", a)
	}
	if !strings.Contains(a.RetireReason, "precision") || !strings.Contains(a.RetireReason, "engine") {
		t.Fatalf("retire reason should mention switched dims: %q", a.RetireReason)
	}
	if b.Status != "certified" {
		t.Fatalf("new baseline not certified: %+v", b)
	}
	if len(b.Evidence.FeasiblePoints) == 0 || b.Evidence.FeasiblePoints[0].InputTps == 0 || b.Evidence.FeasiblePoints[0].OutputTps == 0 {
		t.Fatalf("new baseline evidence missing rates: %+v", b.Evidence)
	}
	// Exported hook: the superseded baseline A is retired and blocked (T03).
	if ok, reason := quality.CheckBaselineUsable(h.m1State(), idA, "H100", "eng-2", "mixed", "fp8"); ok || reason != "baseline retired" {
		t.Fatalf("old baseline should be blocked as retired, got ok=%v reason=%q", ok, reason)
	}
	// A still-certified baseline blocks on a precision switch; matching config passes.
	if ok, reason := quality.CheckBaselineUsable(h.m1State(), idB, "H100", "eng-2", "mixed", "fp16"); ok || reason != "precision changed" {
		t.Fatalf("precision switch should block, got ok=%v reason=%q", ok, reason)
	}
	if ok, _ := quality.CheckBaselineUsable(h.m1State(), idB, "H100", "eng-2", "mixed", "fp8"); !ok {
		t.Fatal("matching config should be usable")
	}
}

func TestIdempotencyAndVersionConflict(t *testing.T) {
	h := newHarness(t, nil)
	h.authz.allow("usr-eng", "recipe.write")

	req := mixedRecipe("m1", "eng-1", "fp16")
	rec1 := h.do(http.MethodPost, "/api/v2/recipes", h.bearer("usr-eng"), "same-key", "", req)
	if rec1.Code != http.StatusCreated {
		t.Fatalf("first create: %d %s", rec1.Code, rec1.Body.String())
	}
	rec2 := h.do(http.MethodPost, "/api/v2/recipes", h.bearer("usr-eng"), "same-key", "", req)
	if rec2.Code != http.StatusCreated || rec2.Body.String() != rec1.Body.String() {
		t.Fatalf("idempotent replay mismatch: %d %s vs %d %s", rec2.Code, rec2.Body.String(), rec1.Code, rec1.Body.String())
	}
	if st := h.m1State(); len(st.RecipeVersions) != 1 {
		t.Fatalf("idempotent replay must not duplicate, got %d", len(st.RecipeVersions))
	}
	// Same key, different content → 409 idempotency conflict.
	req2 := req
	req2.Precision = "bf16"
	rec3 := h.do(http.MethodPost, "/api/v2/recipes", h.bearer("usr-eng"), "same-key", "", req2)
	if rec3.Code != http.StatusConflict {
		t.Fatalf("want 409 idempotency conflict, got %d %s", rec3.Code, rec3.Body.String())
	}
}

// TestVersionConflictOnIfMatch drives a stale If-Match on publish to 409.
func TestVersionConflictOnIfMatch(t *testing.T) {
	h := newHarness(t, peakRunner())
	h.authz.allow("usr-eng", "recipe.write")
	h.authz.allow("usr-qa", "baseline.publish", "baseline.read")

	rcp := h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "fp16"))
	h.createRun("usr-qa", rcp.ID, validRun("peak", "fp16"))
	id := h.listBaselines("usr-qa")[0].ID
	ev := domain.BaselineEvidence{
		Machine: "H100", EngineDigest: "eng-1", ModelDigest: "m1", Topology: "mixed",
		FeasiblePoints: []domain.FeasiblePoint{{InputTps: 1000, HitTps: 700, OutputTps: 1900, WindowStart: "t0", WindowEnd: "t1"}},
	}
	// Stale If-Match "99".
	rec := h.do(http.MethodPost, "/api/v2/baselines/"+id+"/publish", h.bearer("usr-qa"), "ik-vc", `"99"`, map[string]any{"evidence": ev, "thresholds": map[string]string{}, "reason": "认证"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("want 409 revision conflict, got %d %s", rec.Code, rec.Body.String())
	}
	if e := decodeBody[apiErr](h, rec); e.Code != "REVISION_CONFLICT" {
		t.Fatalf("unexpected code %q", e.Code)
	}
}

func TestForbiddenAndUnauthenticated(t *testing.T) {
	h := newHarness(t, nil)
	rec := h.do(http.MethodPost, "/api/v2/recipes", h.bearer("usr-eng"), "ik-x", "", mixedRecipe("m1", "eng-1", "fp16"))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("want 403, got %d %s", rec.Code, rec.Body.String())
	}
	rec = h.do(http.MethodGet, "/api/v2/recipes", "", "", "", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("want 401, got %d", rec.Code)
	}
}

func TestReplayReauthorizesAfterRevocation(t *testing.T) {
	h := newHarness(t, nil)
	h.authz.allow("usr-eng", "recipe.write")
	req := mixedRecipe("m1", "eng-1", "fp16")

	if rec := h.do(http.MethodPost, "/api/v2/recipes", h.bearer("usr-eng"), "replay-key", "", req); rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	// Revoke then replay the exact request: must be re-authorized to 403, and the
	// receipt must not surface (no new object).
	h.authz.deny("usr-eng", "recipe.write")
	rec := h.do(http.MethodPost, "/api/v2/recipes", h.bearer("usr-eng"), "replay-key", "", req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("replay after revocation should 403, got %d %s", rec.Code, rec.Body.String())
	}
	if n := len(h.m1State().RecipeVersions); n != 1 {
		t.Fatalf("revoked replay must not add objects, got %d", n)
	}
}

func TestAuditAndEventsEmitted(t *testing.T) {
	h := newHarness(t, nil)
	h.authz.allow("usr-eng", "recipe.write")
	h.authz.allow("usr-qa", "baseline.publish", "baseline.read")

	h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "fp16"))

	var audits int
	h.st.ReadIdentity(func(st domain.IdentityState) { audits = len(st.Audits) })
	if audits == 0 {
		t.Fatal("expected an audit entry for recipe.create")
	}
	events, err := h.st.Pending(100)
	if err != nil {
		t.Fatalf("pending: %v", err)
	}
	found := false
	for _, e := range events {
		if e.Event.Type != "RecipeCreated" {
			continue
		}
		found = true
		var payload map[string]any
		_ = json.Unmarshal(e.Event.Payload, &payload)
		if payload["modelDigest"] != "m1" {
			t.Fatalf("recipe event payload %v", payload)
		}
	}
	if !found {
		t.Fatalf("no RecipeCreated event emitted, got %d events", len(events))
	}
}

func TestSensitiveThresholdRejected(t *testing.T) {
	h := newHarness(t, peakRunner())
	h.authz.allow("usr-eng", "recipe.write")
	h.authz.allow("usr-qa", "baseline.publish", "baseline.read")

	rcp := h.createRecipe("usr-eng", mixedRecipe("m1", "eng-1", "fp16"))
	h.createRun("usr-qa", rcp.ID, validRun("peak", "fp16"))
	id := h.listBaselines("usr-qa")[0].ID
	evidence := domain.BaselineEvidence{
		Machine: "H100", EngineDigest: "eng-1", ModelDigest: "m1", Topology: "mixed",
		FeasiblePoints: []domain.FeasiblePoint{{InputTps: 1000, HitTps: 700, OutputTps: 1900, WindowStart: "t0", WindowEnd: "t1"}},
	}
	rec := h.do(http.MethodPost, "/api/v2/baselines/"+id+"/publish", h.bearer("usr-qa"), "ik-secret", `"1"`, map[string]any{
		"evidence": evidence, "thresholds": map[string]string{"secret": "x"}, "reason": "认证",
	})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("reserved threshold key should 422, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestBaselineCompatibleDimensions(t *testing.T) {
	b := domain.Baseline{
		Status:       "certified",
		EngineDigest: "eng-1",
		Topology:     "mixed",
		Evidence:     domain.BaselineEvidence{Machine: "H100"},
	}
	if ok, _ := quality.BaselineCompatible(b, "H100", "eng-1", "mixed"); !ok {
		t.Fatal("identical dims should be compatible")
	}
	if ok, reason := quality.BaselineCompatible(b, "A100", "eng-1", "mixed"); ok || reason != "machine changed" {
		t.Fatalf("machine switch should block, got %v/%q", ok, reason)
	}
	if ok, _ := quality.BaselineCompatible(b, "H100", "eng-2", "mixed"); ok {
		t.Fatal("engine switch should block")
	}
}
