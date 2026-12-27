package api_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"token-factory/internal/api"
	"token-factory/internal/auth"
	"token-factory/internal/compute"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/sse"
	"token-factory/internal/store"
	"token-factory/internal/worker"
)

func integrated(t *testing.T, hook platform.FaultHook) (*store.Store, http.Handler, string) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.json"), hook)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := st.Close(); err != nil {
			t.Error(err)
		}
	})
	mgr := auth.NewManager("integration")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-ops-1", "admin"))
	if err := svc.Bootstrap(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := svc.SeedDemoIdentities(t.Context()); err != nil {
		t.Fatal(err)
	}
	broker := sse.NewBroker()
	comp := compute.NewMockProvider(st)
	meter := metering.NewEngine(st)
	srv := api.NewServer(st, mgr, comp, meter, gateway.New(st, meter, broker), worker.New(st, comp, broker, t.TempDir()), broker, "")
	srv.EnableDemo()
	srv.AttachIdentity(svc)
	return st, svc.Wrap(srv.RoutesWith(svc.Register, srv.RegisterDiscountSubmit(svc))), dir
}
func postOnce(h http.Handler, path, token, body, key string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", key)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}
func TestM0ReplayCurrentFields(t *testing.T) {
	st, h, _ := integrated(t, nil)
	token := login(t, h, "admin", "admin123")
	const url = "/api/v2/departments"
	const body = `{"name":"private","reason":"integration"}`
	post := func(body string) *httptest.ResponseRecorder { return postOnce(h, url, token, body, "same") }
	first := post(body)
	if first.Code != 201 || !strings.Contains(first.Body.String(), "private") {
		t.Fatalf("first %d %s", first.Code, first.Body)
	}
	if got := post(strings.Replace(body, "private", "changed", 1)); got.Code != 409 {
		t.Fatalf("conflict %d", got.Code)
	}
	for _, revoke := range []bool{false, true} {
		if err := st.Mutate(func(state *store.State) error {
			for i := range state.Identity.Grants {
				g := &state.Identity.Grants[i]
				if g.Action == "department.manage" {
					g.Fields = []string{"id"}
					g.Revoked = revoke
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		replay := post(body)
		if revoke {
			if replay.Code != 403 {
				t.Fatal(replay.Code)
			}
			continue
		}
		var fields map[string]any
		if replay.Code != 201 || json.Unmarshal(replay.Body.Bytes(), &fields) != nil || len(fields) != 1 || fields["id"] == nil {
			t.Fatal(replay.Body.String())
		}
	}
}
func TestM0KeyOnceAndRevocation(t *testing.T) {
	st, h, dir := integrated(t, nil)
	token := login(t, h, "guosen", "guosen123")
	const url = "/api/v1/enterprise/keys"
	create := func() *httptest.ResponseRecorder { return postOnce(h, url, token, `{"name":"once"}`, "create") }
	first := create()
	var response struct {
		Key       domain.APIKey
		PlainText string
	}
	if first.Code != 201 || json.Unmarshal(first.Body.Bytes(), &response) != nil || response.PlainText == "" || response.Key.ID == "" {
		t.Fatalf("create status %d", first.Code)
	}
	if r := create(); r.Code != 201 || strings.Contains(r.Body.String(), "plainText") {
		t.Fatal("unsafe create replay")
	}
	path := url + "/" + response.Key.ID
	reset := func() *httptest.ResponseRecorder { return postOnce(h, path+"/reset", token, "", "rotate") }
	rotated := reset()
	var next struct{ PlainText string }
	if rotated.Code != 200 || json.Unmarshal(rotated.Body.Bytes(), &next) != nil || next.PlainText == "" {
		t.Fatalf("rotate status %d", rotated.Code)
	}
	if r := reset(); r.Code != 200 || strings.Contains(r.Body.String(), "plainText") {
		t.Fatal("unsafe reset replay")
	}
	if r := doJSON(t, h, "GET", "/v1/models", response.PlainText, nil); r.Code != 401 {
		t.Fatal("old credential active")
	}
	if r := postOnce(h, path+"/toggle", token, "", "disable"); r.Code != 200 {
		t.Fatal(r.Code)
	}
	if r := doJSON(t, h, "DELETE", path, token, nil); r.Code != 200 {
		t.Fatal(r.Code)
	}
	events, err := st.Pending(1000)
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, item := range events {
		if item.Event.Type == "KeyRevoked" && item.Event.AggregateID == response.Key.ID {
			count++
			if item.Event.Revision != uint64(count) {
				t.Fatal("revision gap")
			}
		}
	}
	if count != 3 {
		t.Fatal(count)
	}
	if err := st.Checkpoint(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{platform.JournalFile, platform.SnapshotFile, platform.PreviousFile} {
		b, err := os.ReadFile(filepath.Join(dir, "m0", name))
		if err != nil {
			t.Fatal(err)
		}
		for _, plain := range []string{response.PlainText, next.PlainText, store.DemoGuosenAPIKey} {
			if bytes.Contains(b, []byte(plain)) {
				t.Fatalf("credential in %s", name)
			}
		}
	}
}
func TestM0WriteFailureHTTP(t *testing.T) {
	fail := false
	_, h, _ := integrated(t, func(stage platform.Stage) error {
		if fail && stage == platform.BeforeAppend {
			return errors.New("disk")
		}
		return nil
	})
	user := login(t, h, "guosen", "guosen123")
	admin := login(t, h, "admin", "admin123")
	fail = true
	for _, tc := range []struct{ url, token, body string }{
		{"/api/v1/auth/login", "", `{"username":"admin","password":"admin123"}`},
		{"/api/v1/enterprise/keys", user, `{"name":"once"}`},
		{"/api/v2/departments", admin, `{"name":"test","reason":"test"}`},
		{"/v1/chat/completions", store.DemoGuosenAPIKey, `{"model":"tf-general","messages":[{"role":"user","content":"hello"}]}`},
	} {
		r := postOnce(h, tc.url, tc.token, tc.body, "fail")
		if r.Code != 503 {
			t.Errorf("%s got %d", tc.url, r.Code)
		}
	}
}

func TestM0BrowserConfigAndPreflight(t *testing.T) {
	_, h, _ := integrated(t, nil)
	health := doJSON(t, h, "GET", "/healthz", "", nil)
	if !strings.Contains(health.Body.String(), `"demo":true`) {
		t.Fatal("demo state missing")
	}
	req := httptest.NewRequest("OPTIONS", "/api/v2/role-grants/id", nil)
	r := httptest.NewRecorder()
	h.ServeHTTP(r, req)
	if r.Code != 204 || !strings.Contains(r.Header().Get("Access-Control-Allow-Methods"), "DELETE") {
		t.Fatal(r.Code)
	}
	for _, header := range []string{"Idempotency-Key", "If-Match"} {
		if !strings.Contains(r.Header().Get("Access-Control-Allow-Headers"), header) {
			t.Fatal(header)
		}
	}
}
func TestM0KeyReplayAfterRevocation(t *testing.T) {
	st, h, _ := integrated(t, nil)
	token := login(t, h, "guosen", "guosen123")
	const url = "/api/v1/enterprise/keys"
	post := func(name string) *httptest.ResponseRecorder {
		return postOnce(h, url, token, `{"name":"`+name+`"}`, "one")
	}
	if r := post("one"); r.Code != 201 {
		t.Fatal(r.Code)
	}
	if r := post("two"); r.Code != 409 {
		t.Fatal(r.Code)
	}
	if err := st.Mutate(func(state *store.State) error {
		for i := range state.Identity.Grants {
			g := &state.Identity.Grants[i]
			if g.Action == "key.manage" {
				g.Revoked = true
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if r := post("one"); r.Code != 403 || strings.Contains(r.Body.String(), "plainText") {
		t.Fatal("replayed after revocation")
	}
}
func TestM0StreamingCommitFailure(t *testing.T) {
	fail := false
	_, h, _ := integrated(t, func(stage platform.Stage) error {
		if fail && stage == platform.BeforeSync {
			return errors.New("disk")
		}
		return nil
	})
	fail = true
	r := postOnce(h, "/v1/chat/completions", store.DemoGuosenAPIKey, `{"model":"tf-general","stream":true,"messages":[{"role":"user","content":"hello"}]}`, "")
	if strings.Contains(r.Body.String(), "[DONE]") || !strings.Contains(r.Body.String(), "commit failed") {
		t.Fatal("stream incorrectly completed")
	}
}
