//go:build m5

package m5

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"token-factory/internal/api"
	"token-factory/internal/domain"
	"token-factory/internal/metering"
	"token-factory/internal/store"
)

// TestM5LegacyBatchesAdmissionIdempotencyIsolation verifies the M5 gateway
// coverage of the legacy /v1/batches submit/query surface: Key auth, unified
// admission (terminated ServiceItem 403 / missing account 402 when the model
// maps to an active M3 RoutingProduct), Idempotency-Key replay (same batch, no
// duplicate job), same-tenant isolation/cross-tenant 404, SamplePrompts guard,
// and the explicit boundary: legacy /v1/batches does NOT do line-level
// metering, cancel, retry or download.
func TestM5LegacyBatchesAdmissionIdempotencyIsolation(t *testing.T) {
	e := newM5Env(t)
	seedM5Fixtures(t, e.st, m5RawKey)
	seedOtherTenant(t, e.st, m5OtherKey)

	// Reject unauthenticated create.
	rec := doRaw(t, e.h, http.MethodPost, "/v1/batches", "", "batch-auth", map[string]any{"input_file_id": "file-1", "model": "sku-m3"})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated batch create: %d %s, want 401", rec.Code, rec.Body.String())
	}

	// Create with Idempotency-Key → stable id, one job persisted.
	rec = doRaw(t, e.h, http.MethodPost, "/v1/batches", m5RawKey, "batch-idem-1",
		map[string]any{"input_file_id": "file-1", "endpoint": "/v1/chat/completions", "model": "sku-m3", "completion_window": "24h"})
	if rec.Code != http.StatusOK {
		t.Fatalf("batch create: %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		ID          string `json:"id"`
		Object      string `json:"object"`
		Status      string `json:"status"`
		InputFileID string `json:"input_file_id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || created.ID == "" {
		t.Fatalf("batch create body: %s", rec.Body.String())
	}
	if created.Object != "batch" || created.Status != "queued" || created.InputFileID != "file-1" {
		t.Fatalf("legacy batch response shape wrong: %+v", created)
	}
	if strings.Contains(rec.Body.String(), "samplePrompts") || strings.Contains(rec.Body.String(), `"prompt"`) {
		t.Fatalf("batch create leaked prompt body: %s", rec.Body.String())
	}

	countBatches := func(tenantID string) int {
		n := 0
		e.st.Read(func(s *store.State) {
			for _, b := range s.Batches {
				if b.TenantID == tenantID {
					n++
				}
			}
		})
		return n
	}
	if countBatches("t-int") != 1 {
		t.Fatalf("t-int batches = %d, want 1", countBatches("t-int"))
	}

	// Replay same Idempotency-Key → same id, still one job.
	rec2 := doRaw(t, e.h, http.MethodPost, "/v1/batches", m5RawKey, "batch-idem-1",
		map[string]any{"input_file_id": "file-1", "endpoint": "/v1/chat/completions", "model": "sku-m3", "completion_window": "24h"})
	if rec2.Code != http.StatusOK {
		t.Fatalf("batch replay: %d %s", rec2.Code, rec2.Body.String())
	}
	var replay struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec2.Body.Bytes(), &replay)
	if replay.ID != created.ID {
		t.Fatalf("idempotent replay returned new id %q (want %q)", replay.ID, created.ID)
	}
	if countBatches("t-int") != 1 {
		t.Fatalf("replay duplicated batch: count=%d", countBatches("t-int"))
	}

	// Same-tenant GET succeeds; SamplePrompts are stripped even if stored.
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.Batches {
			if s.Batches[i].ID == created.ID {
				s.Batches[i].SamplePrompts = []string{"titok-secret-prompt-text"}
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	getRec := doRaw(t, e.h, http.MethodGet, "/v1/batches/"+created.ID, m5RawKey, "", nil)
	if getRec.Code != http.StatusOK {
		t.Fatalf("same-tenant batch get: %d %s", getRec.Code, getRec.Body.String())
	}
	if strings.Contains(getRec.Body.String(), "titok-secret-prompt-text") || strings.Contains(getRec.Body.String(), "samplePrompts") {
		t.Fatalf("batch get leaked prompt正文: %s", getRec.Body.String())
	}

	// Cross-tenant GET → 404 (no leakage of another tenant's batch).
	xRec := doRaw(t, e.h, http.MethodGet, "/v1/batches/"+created.ID, m5OtherKey, "", nil)
	if xRec.Code != http.StatusNotFound {
		t.Fatalf("cross-tenant batch get: %d %s, want 404", xRec.Code, xRec.Body.String())
	}

	// No line-level metering: legacy batch create must not post M3 Usage/Charge.
	st := readM3(t, e.st)
	if len(st.Usages) != 0 || len(st.Charges) != 0 || len(st.AccountLedgers) != 0 {
		t.Fatalf("legacy /v1/batches boundary violated (line-level metering): usage=%d charge=%d ledger=%d",
			len(st.Usages), len(st.Charges), len(st.AccountLedgers))
	}

	// Legacy surface only has submit/query: cancel/retry/download routes are 404.
	for _, tc := range []struct{ method, path string }{
		{http.MethodPost, "/v1/batches/" + created.ID + "/cancel"},
		{http.MethodPost, "/v1/batches/" + created.ID + "/retry"},
		{http.MethodGet, "/v1/batches/" + created.ID + "/output"},
		{http.MethodGet, "/v1/batches/" + created.ID + "/result"},
	} {
		r := doRaw(t, e.h, tc.method, tc.path, m5RawKey, "", nil)
		if r.Code != http.StatusNotFound && r.Code != http.StatusMethodNotAllowed {
			t.Fatalf("legacy %s %s unexpectedly supported: %d %s", tc.method, tc.path, r.Code, r.Body.String())
		}
	}

	// Terminated service item (model mapped to M3 product) → 403, no job created.
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M2.ServiceItems {
			if s.M2.ServiceItems[i].ID == "si-1" {
				s.M2.ServiceItems[i].Status = "superseded"
			}
		}
		for i := range s.M2.Contracts {
			if s.M2.Contracts[i].ID == "c-1" {
				s.M2.Contracts[i].Status = "terminated"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	before := countBatches("t-int")
	rec = doRaw(t, e.h, http.MethodPost, "/v1/batches", m5RawKey, "batch-term",
		map[string]any{"input_file_id": "file-2", "model": "sku-m3"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("terminated batch admission: %d %s, want 403", rec.Code, rec.Body.String())
	}
	if !hasErrCode(rec, "service_item_unavailable") {
		t.Fatalf("expected service_item_unavailable: %s", rec.Body.String())
	}
	if countBatches("t-int") != before {
		t.Fatalf("terminated batch request must not persist a job")
	}

	// Missing active account for a mapped model → 402.
	e2 := newM5Env(t)
	seedM5Fixtures(t, e2.st, m5RawKey)
	if err := e2.st.Mutate(func(s *store.State) error {
		for i := range s.M3.Accounts {
			s.M3.Accounts[i].Status = "suspended"
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	rec = doRaw(t, e2.h, http.MethodPost, "/v1/batches", m5RawKey, "batch-no-acct",
		map[string]any{"input_file_id": "file-3", "model": "sku-m3"})
	if rec.Code != http.StatusPaymentRequired {
		t.Fatalf("batch without active account: %d %s, want 402", rec.Code, rec.Body.String())
	}

	// Legacy model (not mapped to an M3 product) keeps legacy behavior.
	e3 := newM5Env(t)
	seedM5Fixtures(t, e3.st, m5RawKey)
	rec = doRaw(t, e3.h, http.MethodPost, "/v1/batches", m5RawKey, "batch-legacy",
		map[string]any{"input_file_id": "file-4", "model": "legacy-model"})
	if rec.Code != http.StatusOK {
		t.Fatalf("legacy model batch create: %d %s", rec.Code, rec.Body.String())
	}
	var legacy struct{ ID string }
	_ = json.Unmarshal(rec.Body.Bytes(), &legacy)
	var modelName string
	e3.st.Read(func(s *store.State) {
		for _, b := range s.Batches {
			if b.ID == legacy.ID {
				modelName = b.ModelName
			}
		}
	})
	if modelName != "legacy-model" {
		t.Fatalf("legacy model batch stored ModelName=%q, want legacy-model", modelName)
	}
}

// TestM5APIServerLegacyBatchWiring asserts the real api.Server mux wires
// POST /v1/batches and GET /v1/batches/{id} to the unified handlers (not the
// old random-id handleOpenAICreateBatch): Idempotency-Key produces a stable
// deterministic id, the requested model is persisted, and termination is
// enforced at the real server route.
func TestM5APIServerLegacyBatchWiring(t *testing.T) {
	e := newM5Env(t)
	seedM5Fixtures(t, e.st, m5RawKey)
	seedOtherTenant(t, e.st, m5OtherKey)

	srv := api.NewServer(e.st, e.mgr, nil, metering.NewEngine(e.st), e.gw, nil, nil, "")
	h := srv.Routes()

	post := func(idem, model string) *httptest.ResponseRecorder {
		return doRaw(t, h, http.MethodPost, "/v1/batches", m5RawKey, idem,
			map[string]any{"input_file_id": "file-api", "endpoint": "/v1/chat/completions", "model": model, "completion_window": "24h"})
	}
	r1 := post("api-wiring-1", "sku-m3")
	if r1.Code != http.StatusOK {
		t.Fatalf("api /v1/batches create: %d %s", r1.Code, r1.Body.String())
	}
	var b1 struct{ ID string }
	if err := json.Unmarshal(r1.Body.Bytes(), &b1); err != nil || b1.ID == "" {
		t.Fatalf("api batch create body: %s", r1.Body.String())
	}
	r2 := post("api-wiring-1", "sku-m3")
	if r2.Code != http.StatusOK {
		t.Fatalf("api /v1/batches replay: %d %s", r2.Code, r2.Body.String())
	}
	var b2 struct{ ID string }
	_ = json.Unmarshal(r2.Body.Bytes(), &b2)
	if b2.ID != b1.ID {
		t.Fatalf("api server route is not wired to the idempotent unified handler: replay id %q != %q", b2.ID, b1.ID)
	}
	count, modelName := 0, ""
	e.st.Read(func(s *store.State) {
		for _, b := range s.Batches {
			if b.TenantID == "t-int" {
				count++
				if b.ID == b1.ID {
					modelName = b.ModelName
				}
			}
		}
	})
	if count != 1 || modelName != "sku-m3" {
		t.Fatalf("api wired batch state: count=%d model=%q (want 1/sku-m3; old handler stores Qwen3-14B and random ids)", count, modelName)
	}

	// Cross-tenant GET through the real server → 404.
	x := doRaw(t, h, http.MethodGet, "/v1/batches/"+b1.ID, m5OtherKey, "", nil)
	if x.Code != http.StatusNotFound {
		t.Fatalf("api cross-tenant batch get: %d %s, want 404", x.Code, x.Body.String())
	}

	// Terminate the service item → unified admission rejects through the real route.
	if err := e.st.Mutate(func(s *store.State) error {
		for i := range s.M2.ServiceItems {
			if s.M2.ServiceItems[i].ID == "si-1" {
				s.M2.ServiceItems[i].Status = "superseded"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	r3 := post("api-wiring-term", "sku-m3")
	if r3.Code != http.StatusForbidden {
		t.Fatalf("api /v1/batches terminated admission: %d %s, want 403 (old handler admits unconditionally)", r3.Code, r3.Body.String())
	}
}

// TestM5V2BatchSurfaceCoverageMatrix pins the /api/v2/batches coverage matrix:
// the M3 data-plane batch API is the surface that owns row-level metering,
// cancel, retry and permissioned result download (T12); the legacy /v1/batches
// surface (above) owns only admission + idempotent submit/query.
func TestM5V2BatchSurfaceCoverageMatrix(t *testing.T) {
	e := newM5Env(t)
	seedM5Fixtures(t, e.st, m5RawKey)

	submit := func(idem, tenant string) *httptest.ResponseRecorder {
		return doAPI(t, e, http.MethodPost, "/api/v2/batches", m5TenantAdmin, idem, map[string]any{
			"tenantId": tenant, "projectId": "proj-1", "inputFileRef": `["k1","k2"]`,
			"windowEnd": "2026-12-28T12:00:00Z", "reason": "qa matrix",
		})
	}
	// Missing Idempotency-Key → 422 (write path contract).
	if r := doAPI(t, e, http.MethodPost, "/api/v2/batches", m5TenantAdmin, "", map[string]any{"tenantId": "t-int", "inputFileRef": `["k"]`, "reason": "x"}); r.Code != http.StatusUnprocessableEntity {
		t.Fatalf("missing Idempotency-Key: %d %s, want 422", r.Code, r.Body.String())
	}

	r := submit("v2-batch-1", "t-int")
	if r.Code != http.StatusAccepted {
		t.Fatalf("POST /api/v2/batches: %d %s, want 202", r.Code, r.Body.String())
	}
	var sub struct {
		TaskID string `json:"taskId"`
	}
	if err := json.Unmarshal(r.Body.Bytes(), &sub); err != nil || sub.TaskID == "" {
		t.Fatalf("submit body: %s", r.Body.String())
	}
	// Idempotent re-submit returns the same task.
	r2 := submit("v2-batch-1", "t-int")
	if r2.Code != http.StatusAccepted {
		t.Fatalf("re-submit: %d %s", r2.Code, r2.Body.String())
	}
	var sub2 struct {
		TaskID string `json:"taskId"`
	}
	_ = json.Unmarshal(r2.Body.Bytes(), &sub2)
	if sub2.TaskID != sub.TaskID {
		t.Fatalf("batch re-submit task drifted: %q vs %q", sub2.TaskID, sub.TaskID)
	}

	// Rows readable (row-level state present → row-level metering path executed).
	rows := doAPI(t, e, http.MethodGet, "/api/v2/batches/"+sub.TaskID+"/rows?limit=10", m5TenantAdmin, "", nil)
	if rows.Code != http.StatusOK {
		t.Fatalf("GET rows: %d %s", rows.Code, rows.Body.String())
	}
	var rowsBody struct {
		Items []domain.BatchRow `json:"items"`
	}
	if err := json.Unmarshal(rows.Body.Bytes(), &rowsBody); err != nil || len(rowsBody.Items) == 0 {
		t.Fatalf("rows body: %s", rows.Body.String())
	}

	// Permissioned result download: authorized tenant_admin succeeds, stranger denied.
	out := doAPI(t, e, http.MethodGet, "/api/v2/batches/"+sub.TaskID+"/output", m5TenantAdmin, "", nil)
	if out.Code != http.StatusOK {
		t.Fatalf("authorized output download: %d %s", out.Code, out.Body.String())
	}
	stranger := doAPI(t, e, http.MethodGet, "/api/v2/batches/"+sub.TaskID+"/output", m5StrangerSubj, "", nil)
	if stranger.Code == http.StatusOK {
		t.Fatalf("stranger must not download batch output: %s", stranger.Body.String())
	}

	// Retry endpoint exists and succeeds as a no-op on a task without failed rows.
	retry := doAPI(t, e, http.MethodPost, "/api/v2/batches/"+sub.TaskID+"/retry", m5TenantAdmin, "v2-retry-1", map[string]any{"reason": "qa retry"})
	if retry.Code != http.StatusOK {
		t.Fatalf("POST retry: %d %s", retry.Code, retry.Body.String())
	}
	// Cancel endpoint is mounted on /api/v2/batches (not on legacy /v1/batches).
	cancel := doAPI(t, e, http.MethodPost, "/api/v2/batches/"+sub.TaskID+"/cancel", m5TenantAdmin, "v2-cancel-1", map[string]any{"reason": "qa cancel"})
	if cancel.Code == http.StatusNotFound || cancel.Code == http.StatusMethodNotAllowed {
		t.Fatalf("GET/POST cancel route missing on /api/v2/batches: %d %s", cancel.Code, cancel.Body.String())
	}

	// Stranger has no batch.write/read → denied on v2 batch routes.
	denied := doAPI(t, e, http.MethodPost, "/api/v2/batches", m5StrangerSubj, "v2-stranger", map[string]any{"tenantId": "t-int", "inputFileRef": `["k"]`, "reason": "x"})
	if denied.Code != http.StatusForbidden {
		t.Fatalf("stranger batch submit: %d %s, want 403", denied.Code, denied.Body.String())
	}
}
