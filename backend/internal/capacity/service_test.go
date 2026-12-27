package capacity

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type allowAuth struct{}

func (allowAuth) Authorize(context.Context, string, string, domain.Scope, []string) error { return nil }

func TestService_QuerySnapshotsFilteredByScenario(t *testing.T) {
	st, err := store.New(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	now := time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC).Format(time.RFC3339)
	_, err = st.CommitM1(context.Background(), platform.Operation{}, func(m1 *domain.M1State, _ platform.Tx) (platform.Result, error) {
		m1.CapacitySnapshots = append(m1.CapacitySnapshots,
			domain.CapacitySnapshot{Metadata: m("cap-1", now), LineID: "line-1", Scenario: "scn-a", Start: "2026-12-28T00:00:00Z", End: "2026-12-28T01:00:00Z", Bottleneck: "mixed", SellableInputTps: 10, SellableOutputTps: 2},
			domain.CapacitySnapshot{Metadata: m("cap-2", now), LineID: "line-1", Scenario: "scn-b", Start: "2026-12-28T01:00:00Z", End: "2026-12-28T02:00:00Z", Bottleneck: "kv", SellableInputTps: 7, SellableOutputTps: 3},
			domain.CapacitySnapshot{Metadata: m("cap-3", now), LineID: "line-2", Scenario: "scn-a", Start: "2026-12-28T00:00:00Z", Bottleneck: "d"},
		)
		return platform.Result{Status: http.StatusOK, Body: []byte("{}")}, nil
	})
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	svc := New(st, allowAuth{}, WithSubjectResolver(func(*http.Request) (string, bool) { return "u-ops", true }))
	mux := http.NewServeMux()
	svc.Register(mux)

	get := func(path string) []map[string]any {
		req := httptest.NewRequest("GET", path, nil)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s = %d", path, w.Code)
		}
		var body struct {
			Items []map[string]any `json:"items"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode: %v", err)
		}
		return body.Items
	}

	items := get("/api/v2/capacity/lines/line-1")
	if len(items) != 2 {
		t.Fatalf("line-1 snapshots = %d, want 2", len(items))
	}
	items = get("/api/v2/capacity/lines/line-1?scenario=scn-a")
	if len(items) != 1 || items[0]["scenario"] != "scn-a" {
		t.Fatalf("scn-a filter = %+v", items)
	}
	items = get("/api/v2/capacity/lines/line-2")
	if len(items) != 1 || items[0]["bottleneck"] != "d" {
		t.Fatalf("line-2 filter = %+v", items)
	}
}

func m(id, now string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: now, UpdatedAt: now}
}