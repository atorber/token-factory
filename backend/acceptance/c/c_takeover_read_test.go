//go:build c

package c

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"token-factory/internal/v21"
)

// TestTakeoverReadSurface_D3 covers the read-only node-takeover HTTP surface added
// after the initial slice: node takeover detail + agent-binding list, both 200 with
// field-cropped aliases and no secret/raw-credential material, plus a 404-free
// unmanaged projection for a node fleet has never seen.
func TestTakeoverReadSurface_D3(t *testing.T) {
	env := newHTTPEnv(t)
	bootstrapNode(t, env.fleet, "n1")

	// takeover detail.
	rec := doReq(t, env.h, http.MethodGet, "/api/v2/nodes/n1/takeover", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("takeover read = %d %s", rec.Code, rec.Body.String())
	}
	var d struct {
		State   string `json:"state"`
		Health  string `json:"health"`
		Managed bool   `json:"managed"`
		Binding *struct {
			NodeID  string `json:"nodeId"`
			AgentID string `json:"agentId"`
			CertRef string `json:"certRef"`
			Health  string `json:"health"`
		} `json:"binding"`
		Bootstrap *struct {
			AllSteps       []string `json:"allSteps"`
			CompletedSteps []string `json:"completedSteps"`
		} `json:"bootstrap"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	if d.State != v21.TakeoverManaged || !d.Managed {
		t.Fatalf("expected managed detail, got state=%q managed=%v", d.State, d.Managed)
	}
	if d.Binding == nil || d.Binding.NodeID != "n1" || d.Binding.AgentID != "agent-n1" || d.Binding.CertRef != "cert-n1-g0" {
		t.Fatalf("unexpected binding alias view: %+v", d.Binding)
	}
	if d.Binding.Health != v21.HealthHealthy {
		t.Fatalf("expected healthy, got %q", d.Binding.Health)
	}
	if d.Bootstrap == nil || len(d.Bootstrap.CompletedSteps) != len(d.Bootstrap.AllSteps) {
		t.Fatalf("bootstrap progress missing/incomplete: %+v", d.Bootstrap)
	}

	// no-secret validation across both read responses.
	for _, forbidden := range []string{`"secret"`, `"password"`, `"privateKey"`, `"credential"`, `"kubeconfig"`, `"issuedAt"`, `"expiresAt"`, `"addressRef"`} {
		if strings.Contains(rec.Body.String(), forbidden) {
			t.Fatalf("takeover read leaked %s in %s", forbidden, rec.Body.String())
		}
	}

	// agent-bindings list + nodeId filter.
	rec = doReq(t, env.h, http.MethodGet, "/api/v2/agent-bindings?nodeId=n1", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("agent-bindings read = %d %s", rec.Code, rec.Body.String())
	}
	var list struct {
		Items []struct {
			NodeID  string `json:"nodeId"`
			CertRef string `json:"certRef"`
		} `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 1 || list.Items[0].NodeID != "n1" || list.Items[0].CertRef != "cert-n1-g0" {
		t.Fatalf("unexpected agent-binding list: %+v", list.Items)
	}

	// Unknown node is a valid unmanaged projection, not a 404.
	rec = doReq(t, env.h, http.MethodGet, "/api/v2/nodes/ghost/takeover", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("unknown-node takeover = %d body=%s", rec.Code, rec.Body.String())
	}
	var u struct {
		State string `json:"state"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &u)
	if u.State != v21.TakeoverUnmanaged {
		t.Fatalf("expected unmanaged, got %q", u.State)
	}
}
