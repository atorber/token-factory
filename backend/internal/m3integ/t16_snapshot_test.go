package m3integ

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"token-factory/internal/auth"
	"token-factory/internal/batch"
	"token-factory/internal/domain"
	"token-factory/internal/gateway"
	"token-factory/internal/identity"
	"token-factory/internal/metering"
	"token-factory/internal/routing"
	"token-factory/internal/sse"
	"token-factory/internal/store"
)

func t16Wire(t *testing.T, rawKey string) (*store.Store, *http.ServeMux, *Wiring) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("m5-t16-secret-0000000000000000000000000000")
	svc := identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	seedM3IntegrationState(t, st, rawKey)
	if err := st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			if s.M2.Contracts[i].ID == "c-1" {
				s.M2.Contracts[i].SalesID = "sales-old"
			}
		}
		s.M1.Lines = append(s.M1.Lines, domain.Line{
			Metadata: meta("line-a"), Name: "old-line", ModelID: "model-m3", RecipeVersionID: "rv-a", Topology: "mixed", Status: "active",
		})
		s.M1.RecipeVersions = append(s.M1.RecipeVersions, domain.RecipeVersion{
			Metadata: meta("rv-a"), Topology: "mixed", Status: "certified",
			GroupSpecs: []domain.GroupSpec{{Role: "full", Machine: "m-full"}},
		})
		s.M1.ResourceGroups = append(s.M1.ResourceGroups, domain.ResourceGroup{
			Metadata: meta("rg-a"), LineID: "line-a", LineRevisionID: "rev-a", Role: "full", Machine: "m-full",
		})
		s.M1.Deliveries = append(s.M1.Deliveries, domain.Delivery{Metadata: meta("DEL-A"), Machine: "m-full", Status: "active"})
		s.M1.Allocations = append(s.M1.Allocations, domain.Allocation{Metadata: meta("al-a"), DeliveryID: "DEL-A", ResourceGroupID: "rg-a", Machine: "m-full"})
		s.M1.Instances = append(s.M1.Instances, domain.Instance{Metadata: meta("inst-a"), ResourceGroupID: "rg-a", LineID: "line-a", Status: "running", Health: "healthy"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	w := New(Deps{Store: st, Authz: svc, Subject: svc.SubjectFromRequest, Upstream: routing.NewMockUpstream(nil)})
	gw := gateway.New(st, metering.NewEngine(st), sse.NewBroker())
	gw.SetM3Chain(&gateway.M3Chain{Router: w.Routing, Pricer: w.Pricing, Accountant: w.Accounts, Meter: w.Metering, Upstream: w.Upstream})
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/embeddings", gw.HandleEmbeddings)
	return st, mux, w
}

func findT16Request(t *testing.T, st *store.Store, requestID string) domain.Request {
	t.Helper()
	var out domain.Request
	st.ReadM3(func(m domain.M3State) {
		for _, r := range m.Requests {
			if r.RequestID == requestID {
				out = r
			}
		}
	})
	if out.RequestID == "" {
		t.Fatalf("request %s not found", requestID)
	}
	return out
}

// Acceptance snapshots are fixed on all M3 unified-chain entry paths
// (/v1/embeddings here; batch rows below) and never drift after sales
// reassignment or line rename.
func TestT16EmbeddingsAcceptanceSnapshotAndHistoryFreeze(t *testing.T) {
	rawKey := "sk-tf-t16-embed-0000000000000000"
	st, mux, _ := t16Wire(t, rawKey)
	do := func(idem string) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/v1/embeddings", strings.NewReader(`{"model":"sku-m3","input":"hello t16"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+rawKey)
		req.Header.Set("Idempotency-Key", idem)
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("embeddings %s: %d %s", idem, rec.Code, rec.Body.String())
		}
	}
	do("idem-t16-old")
	r1 := findT16Request(t, st, "idem-t16-old")
	if r1.SalesID != "sales-old" || r1.CustomerID != "cust-1" || r1.Channel != "open" || r1.ContractID != "c-1" {
		t.Fatalf("embedding sales snapshot: %+v", r1)
	}
	if r1.LineID != "line-a" || r1.LineName != "old-line" || r1.ResourceGroupID != "rg-a" || r1.ResourceGroupRole != "full" || r1.MachineModel != "m-full" || r1.Topology != "mixed" || r1.ResourceBatchID != "DEL-A" || r1.GroupID != "line-a" {
		t.Fatalf("embedding line/resource snapshot: %+v", r1)
	}
	// Attempt records line/group/instance on the unified chain.
	var att domain.Attempt
	st.ReadM3(func(m domain.M3State) {
		for _, a := range m.Attempts {
			if a.RequestID == "idem-t16-old" {
				att = a
			}
		}
	})
	if att.LineID != "line-a" || att.GroupID != "line-a" || att.InstanceID != "inst-a" {
		t.Fatalf("attempt line/group/instance: %+v", att)
	}

	// Sales reassignment + line rename after the request.
	if err := st.Mutate(func(s *store.State) error {
		for i := range s.M2.Contracts {
			if s.M2.Contracts[i].ID == "c-1" {
				s.M2.Contracts[i].SalesID = "sales-new"
			}
		}
		for i := range s.M1.Lines {
			if s.M1.Lines[i].ID == "line-a" {
				s.M1.Lines[i].Name = "new-line"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	do("idem-t16-new")
	if old := findT16Request(t, st, "idem-t16-old"); old.SalesID != "sales-old" || old.LineName != "old-line" {
		t.Fatalf("historical request drifted: %+v", old)
	}
	if nw := findT16Request(t, st, "idem-t16-new"); nw.SalesID != "sales-new" || nw.LineName != "new-line" {
		t.Fatalf("new request snapshot: %+v", nw)
	}
}

// Batch rows executed through ChainRowRunner also capture the acceptance snapshot.
func TestT16BatchRowAcceptanceSnapshot(t *testing.T) {
	rawKey := "sk-tf-t16-batch-0000000000000000"
	st, _, w := t16Wire(t, rawKey)
	runner := &ChainRowRunner{W: w}
	out, err := runner.RunRow(context.Background(), batch.RowInput{
		TaskID:    "bt-1",
		Row:       domain.BatchRow{IdempotencyKey: "row-1"},
		TenantID:  "t-int",
		ProjectID: "proj-1",
		Payload:   []byte(`{"model":"sku-m3","prompt":"hello"}`),
	})
	if err != nil {
		t.Fatalf("RunRow: %v", err)
	}
	if out.Error != "" {
		t.Fatalf("row error: %s", out.Error)
	}
	r := findT16Request(t, st, out.RequestID)
	if r.SalesID != "sales-old" || r.LineID != "line-a" || r.LineName != "old-line" || r.MachineModel != "m-full" || r.Topology != "mixed" || r.ResourceBatchID != "DEL-A" || r.ResourceGroupID != "rg-a" {
		t.Fatalf("batch row snapshot: %+v", r)
	}
	var att domain.Attempt
	st.ReadM3(func(m domain.M3State) {
		for _, a := range m.Attempts {
			if a.RequestID == out.RequestID {
				att = a
			}
		}
	})
	if att.LineID != "line-a" || att.GroupID != "line-a" || att.InstanceID != "inst-a" {
		t.Fatalf("batch attempt attribution: %+v", att)
	}
}
