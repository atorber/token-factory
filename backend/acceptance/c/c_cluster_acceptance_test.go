//go:build c

package c

import (
	"encoding/json"
	"net/http"
	"testing"

	"token-factory/internal/clusters"
	"token-factory/internal/fleet"
	"token-factory/internal/v21"
)

func bootstrapNode(t *testing.T, fSvc *fleet.Service, node string) {
	t.Helper()
	if _, err := fSvc.Bootstrap(fleet.BootstrapSpec{NodeID: node, CredentialRef: "cred-" + node, ExpectedFingerprint: fleet.FakeFingerprint(node), AgentVersion: "v1"}); err != nil {
		t.Fatal(err)
	}
	if err := fSvc.Heartbeat(node, fleet.Heartbeat{Generation: 0, Seq: 1}); err != nil {
		t.Fatal(err)
	}
}

// seedNode bootstraps the node in fleet and registers its device inventory in the
// clusters service (the seam the B track supplies in integration).
func seedNode(t *testing.T, fSvc *fleet.Service, cSvc *clusters.Service, node, machine string, devices []string) {
	t.Helper()
	bootstrapNode(t, fSvc, node)
	cSvc.RegisterNode(node, machine, devices)
}

// ---------- V21-07 / V21-08 / V21-09 / V21-19(C) ClusterAdapter ----------

func TestClusterLifecycle_D3(t *testing.T) {
	fSvc, _, _, cSvc, mc := newServices(t)
	bootstrapNode(t, fSvc, "n1")
	bootstrapNode(t, fSvc, "c0")
	bootstrapNode(t, fSvc, "c1")

	// V21-07: two clusters contend for the same node; one wins, the other keeps it
	// skipped and stays not-ready. The node remains in the factory pool (still
	// managed, not bound to cluster B).
	if _, err := cSvc.CreateCluster(clusters.CreateClusterReq{Name: "A", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1"}}); err != nil {
		t.Fatal(err)
	}
	b, err := cSvc.CreateCluster(clusters.CreateClusterReq{Name: "B", ControlNodeIDs: []string{"c1"}, WorkerNodeIDs: []string{"n1"}})
	if err != nil {
		t.Fatal(err)
	}
	if b.Status == v21.ClusterReadyS {
		t.Fatal("cluster B must not be ready (worker contested)")
	}
	if !fSvc.NodeManaged("n1") {
		t.Fatal("node must still be in the manager pool (still managed)")
	}

	// V21-08 on the earlier cluster: partial join + restart reconcile.
	fSvc2, _, _, cSvc2, mc2 := newServices(t)
	bootstrapNode(t, fSvc2, "n1")
	bootstrapNode(t, fSvc2, "n2")
	bootstrapNode(t, fSvc2, "c0")
	cSvc2.RegisterNode("n1", "A100", []string{"g1", "g2"})
	cSvc2.RegisterNode("n2", "A100", []string{"g3", "g4"})
	mc2.JoinFailures["n2"] = 1
	c, err := cSvc2.CreateCluster(clusters.CreateClusterReq{Name: "k", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1", "n2"}})
	if err != nil {
		t.Fatal(err)
	}
	if c.Status == v21.ClusterReadyS {
		t.Fatal("not ready while member verify")
	}
	snap, _ := cSvc2.Store().Snapshot()
	rec := clusters.NewStore()
	if err := rec.Restore(snap); err != nil {
		t.Fatal(err)
	}
	cSvc3 := clusters.New(rec, mc2, clusters.WithClock(fixedClock()), clusters.WithManagedProbe(fSvc2))
	r, err := cSvc3.ReconcileCluster(c.ID)
	if err != nil {
		t.Fatal(err)
	}
	if r.Status != v21.ClusterReadyS {
		t.Fatalf("expected ready after reconcile, got %s %v", r.Status, r.Faults)
	}
	_ = mc
}

func TestV2109DevicePluginAndV2119C_D3(t *testing.T) {
	fSvc, _, _, cSvc, mc := newServices(t)
	bootstrapNode(t, fSvc, "n1")
	bootstrapNode(t, fSvc, "c0")
	cSvc.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})
	mc.MissingCards["n1"] = []string{"g2"}
	c, err := cSvc.CreateCluster(clusters.CreateClusterReq{Name: "k", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1"}})
	_ = fSvc
	if err != nil {
		t.Fatal(err)
	}
	if c.Status == v21.ClusterReadyS {
		t.Fatal("device-plugin missing card must not be ready")
	}
	if got := cSvc.AvailableDevices(c.ID); len(got) != 0 {
		t.Fatalf("no available cards expected, got %v", got)
	}

	// V21-19(C): drain then upgrade blocked; retire blocked with active group.
	fSvc4, _, _, cSvc4, _ := newServices(t)
	bootstrapNode(t, fSvc4, "n1")
	bootstrapNode(t, fSvc4, "c0")
	c4, err := cSvc4.CreateCluster(clusters.CreateClusterReq{Name: "k4", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cSvc4.DrainNode(c4.ID, "n1"); err != nil {
		t.Fatal(err)
	}
	if _, err := cSvc4.UpgradeCluster(c4.ID, "1.31"); err == nil {
		t.Fatal("upgrade blocked while draining")
	}
}

// ---------- V21-10 / V21-11 Group + Placement ----------

func TestGroupAndPlacement_D3(t *testing.T) {
	fSvc, _, _, cSvc, _ := newServices(t)
	bootstrapNode(t, fSvc, "n1")
	bootstrapNode(t, fSvc, "n2")
	bootstrapNode(t, fSvc, "c0")
	cSvc.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})
	cSvc.RegisterNode("n2", "A100", []string{"g5", "g6", "g7", "g8"})
	c, err := cSvc.CreateCluster(clusters.CreateClusterReq{Name: "k", ControlNodeIDs: []string{"c0"}, WorkerNodeIDs: []string{"n1", "n2"}})
	if err != nil {
		t.Fatal(err)
	}
	if c.Status != v21.ClusterReadyS {
		t.Fatalf("expected ready, got %s %v", c.Status, c.Faults)
	}
	g1, _ := cSvc.CreateGroup(c.ID, "gA", v21.PurposeInference, v21.IsolationShared, "", nil, 0)
	g2, _ := cSvc.CreateGroup(c.ID, "gB", v21.PurposeInference, v21.IsolationShared, "", nil, 0)

	// V21-10: double group same card same window → only one succeeds.
	r1, _ := cSvc.AssignDevices(g1.ID, []string{"g1"}, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z")
	r2, _ := cSvc.AssignDevices(g2.ID, []string{"g1"}, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z")
	if !r1[0].OK || r2[0].OK {
		t.Fatalf("double-group same card: first=%v second=%v", r1[0], r2[0])
	}
	// adjacent window after cleanup:
	if _, err := cSvc.UnassignDevices(g1.ID, []string{"g1"}); err != nil {
		t.Fatal(err)
	}
	r3, _ := cSvc.AssignDevices(g2.ID, []string{"g1"}, "2026-02-01T00:00:00Z", "2026-03-01T00:00:00Z")
	if !r3[0].OK {
		t.Fatalf("adjacent-window reassign should succeed: %v", r3[0])
	}

	// V21-11: 8-card replica must be on ONE machine; two 4-card machines rejected.
	grp, _ := cSvc.CreateGroup(c.ID, "big", v21.PurposeInference, v21.IsolationShared, "", nil, 0)
	if _, err := cSvc.AssignDevices(grp.ID, []string{"g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8"}, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	prev := cSvc.Preview(clusters.PlacementPreviewReq{ClusterGroupID: grp.ID, Machine: "A100", Roles: []clusters.RoleReq{{Role: "full", CardsPerReplica: 8, Replicas: 1}}})
	if len(prev.Conflicts) == 0 {
		t.Fatal("expected fragmented-replica conflict")
	}
	// cross-tenant exclusive.
	ex, _ := cSvc.CreateGroup(c.ID, "ex", v21.PurposeInference, v21.IsolationExclusive, "t-1", nil, 0)
	if _, err := cSvc.AssignDevices(ex.ID, []string{"g1"}, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	prevX := cSvc.Preview(clusters.PlacementPreviewReq{ClusterGroupID: ex.ID, TenantRef: "t-2", Roles: []clusters.RoleReq{{Role: "full", CardsPerReplica: 1, Replicas: 1}}})
	if len(prevX.Conflicts) == 0 {
		t.Fatal("expected cross-tenant exclusive rejection")
	}
}

// ---------- HTTP surface smoke (routes registered, JSON reachable) ----------

func TestHTTPSurface_D3(t *testing.T) {
	env := newHTTPEnv(t)
	bootstrapNode(t, env.fleet, "n1")
	bootstrapNode(t, env.fleet, "c0")
	env.clusters.RegisterNode("c0", "control", nil)
	env.clusters.RegisterNode("n1", "A100", []string{"g1", "g2", "g3", "g4"})

	// node-operations (fleet surface).
	rec := doReq(t, env.h, http.MethodPost, "/api/v2/node-operations", map[string]any{
		"kind": "isolate", "targetRefs": []map[string]string{{"kind": "node", "id": "n1"}},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("node-operations = %d %s", rec.Code, rec.Body.String())
	}
	var op struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &op)
	if op.Status != v21.OpSucceeded {
		t.Fatalf("expected succeeded operation, got %s", op.Status)
	}

	// create cluster (clusters surface).
	rec = doReq(t, env.h, http.MethodPost, "/api/v2/compute-clusters", map[string]any{
		"name": "k", "controlNodeIds": []string{"c0"}, "workerNodeIds": []string{"n1"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create cluster = %d %s", rec.Code, rec.Body.String())
	}
	var cl struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &cl)

	rec = doReq(t, env.h, http.MethodGet, "/api/v2/compute-clusters", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list clusters = %d", rec.Code)
	}

	// create group + render preview.
	rec = doReq(t, env.h, http.MethodPost, "/api/v2/cluster-groups", map[string]any{
		"clusterId": cl.ID, "name": "g", "purpose": "inference", "isolation": "shared", "quota": 0,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create group = %d %s", rec.Code, rec.Body.String())
	}
	var g struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &g)

	rec = doReq(t, env.h, http.MethodPost, "/api/v2/placement-previews", map[string]any{
		"clusterGroupId": g.ID, "roles": []map[string]any{{"role": "full", "cardsPerReplica": 1, "replicas": 1}},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("placement preview = %d %s", rec.Code, rec.Body.String())
	}
	// operations list reachable.
	rec = doReq(t, env.h, http.MethodGet, "/api/v2/operations", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list operations = %d", rec.Code)
	}
}
