package production

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

var fixedTime = time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC)

type stubAuth struct{ st *store.Store }

func (a stubAuth) Authorize(_ context.Context, subject, action string, scope domain.Scope, _ []string) error {
	var err error
	a.st.ReadIdentity(func(id domain.IdentityState) { err = authorizeState(id, subject, action, scope) })
	return err
}

func newFixture(t *testing.T) (*Service, *store.Store, *MockRuntime, http.Handler) {
	t.Helper()
	st, err := store.New(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	seedIdentity(t, st)
	rt := NewMockRuntime(func() time.Time { return fixedTime })
	svc := New(st, stubAuth{st}, rt,
		WithSubjectResolver(func(r *http.Request) (string, bool) {
			s := r.Header.Get("X-Subject")
			if s == "" {
				s = "u-ops"
			}
			return s, true
		}),
		WithClock(func() time.Time { return fixedTime }),
	)
	mux := http.NewServeMux()
	svc.Register(mux)
	return svc, st, rt, mux
}

func seedIdentity(t *testing.T, st *store.Store) {
	t.Helper()
	_, err := st.Commit(context.Background(), platform.Operation{}, func(tx platform.Tx) (platform.Result, error) {
		id := tx.Identity()
		now := fixedTime.Format(time.RFC3339)
		id.Factory = domain.Factory{Metadata: metadataOf(domain.DefaultFactoryID, domain.DefaultFactoryID, "system", now), Name: "默认工厂"}
		id.Departments = append(id.Departments, domain.Department{Metadata: metadataOf("d-ops", domain.DefaultFactoryID, "system", now), Name: "运维"})
		id.Members = append(id.Members, domain.Membership{Metadata: metadataOf("mem-ops", domain.DefaultFactoryID, "system", now), Subject: "u-ops", Department: "d-ops", Enabled: true})
		for _, action := range []string{"line.deploy", "line.read", "capacity.read"} {
			id.Grants = append(id.Grants, domain.RoleGrant{
				Metadata:   metadataOf("grant-"+action, domain.DefaultFactoryID, "system", now),
				Subject:    "u-ops",
				Department: "d-ops",
				Role:       "ops",
				Action:     action,
				Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID},
				Effect:     "allow",
			})
		}
		return platform.Result{Status: http.StatusOK, Body: []byte("{}")}, nil
	})
	if err != nil {
		t.Fatalf("seedIdentity: %v", err)
	}
}

func seedM1(t *testing.T, st *store.Store, fn func(*domain.M1State)) {
	t.Helper()
	_, err := st.CommitM1(context.Background(), platform.Operation{}, func(m1 *domain.M1State, _ platform.Tx) (platform.Result, error) {
		fn(m1)
		return platform.Result{Status: http.StatusOK, Body: []byte("{}")}, nil
	})
	if err != nil {
		t.Fatalf("seedM1: %v", err)
	}
}

func doJSON(t *testing.T, h http.Handler, method, path, subject, idemKey, ifMatch, body string) (int, map[string]any) {
	t.Helper()
	var rd *strings.Reader
	if body == "" {
		rd = strings.NewReader("")
	} else {
		rd = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	if subject != "" {
		req.Header.Set("X-Subject", subject)
	}
	if idemKey != "" {
		req.Header.Set("Idempotency-Key", idemKey)
	}
	if ifMatch != "" {
		req.Header.Set("If-Match", ifMatch)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	var m map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &m)
	return w.Code, m
}

func meta(id, factoryID, actor, now string) domain.Metadata { return metadataOf(id, factoryID, actor, now) }

func seedMixedSupplies(t *testing.T, st *store.Store) {
	t.Helper()
	seedM1(t, st, func(m1 *domain.M1State) {
		now := fixedTime.Format(time.RFC3339)
		m1.RecipeVersions = append(m1.RecipeVersions, domain.RecipeVersion{
			Metadata: meta("rv-mixed", domain.DefaultFactoryID, "engineer", now),
			ModelDigest: "md-1", EngineDigest: "ed-1", Topology: "mixed", Precision: "FP8",
			GroupSpecs: []domain.GroupSpec{{Role: "full", Machine: "H20", CardsPerReplica: 8, Replicas: 2, Precision: "FP8"}},
			Status:     "certified",
		})
		m1.Baselines = append(m1.Baselines, domain.Baseline{
			Metadata: meta("bl-mixed", domain.DefaultFactoryID, "qa", now),
			RecipeVersionID: "rv-mixed", ModelDigest: "md-1", EngineDigest: "ed-1", Topology: "mixed", Scenario: "mixed-load",
			Evidence: domain.BaselineEvidence{Machine: "H20", EngineDigest: "ed-1", ModelDigest: "md-1", Topology: "mixed",
				JointPoints: []domain.JointPoint{{InputTps: 1000, OutputTps: 200}}},
			Status: "certified",
		})
		m1.Deliveries = append(m1.Deliveries, domain.Delivery{
			Metadata: meta("dl-1", domain.DefaultFactoryID, "planner", now),
			ExternalID: "ext-1", Machine: "H20", TotalCards: 16, AcceptedCards: 16, Status: "accepted",
		})
	})
}

func seedSplitSupplies(t *testing.T, st *store.Store) {
	t.Helper()
	seedM1(t, st, func(m1 *domain.M1State) {
		now := fixedTime.Format(time.RFC3339)
		m1.RecipeVersions = append(m1.RecipeVersions, domain.RecipeVersion{
			Metadata: meta("rv-split", domain.DefaultFactoryID, "engineer", now),
			ModelDigest: "md-1", EngineDigest: "ed-1", Topology: "split",
			GroupSpecs: []domain.GroupSpec{
				{Role: "p", Machine: "H20", CardsPerReplica: 8, Replicas: 2, Precision: "FP8"},
				{Role: "d", Machine: "A800", CardsPerReplica: 4, Replicas: 1, Precision: "FP8"},
			},
			Status: "certified",
		})
		m1.Baselines = append(m1.Baselines, domain.Baseline{
			Metadata: meta("bl-split", domain.DefaultFactoryID, "qa", now),
			RecipeVersionID: "rv-split", ModelDigest: "md-1", EngineDigest: "ed-1", Topology: "split", Scenario: "split-load",
			Evidence: domain.BaselineEvidence{Machine: "H20", EngineDigest: "ed-1", ModelDigest: "md-1", Topology: "split",
				JointPoints: []domain.JointPoint{{InputTps: 2000, OutputTps: 400, KVThroughputTps: 1500}}},
			Status: "certified",
		})
		m1.Deliveries = append(m1.Deliveries, domain.Delivery{
			Metadata: meta("dl-1", domain.DefaultFactoryID, "planner", now),
			ExternalID: "ext-1", Machine: "H20", TotalCards: 64, AcceptedCards: 64, Status: "accepted",
		})
	})
}

func createLine(t *testing.T, h http.Handler, body string) (int, string) {
	t.Helper()
	code, m := doJSON(t, h, "POST", "/api/v2/lines", "u-ops", "key-create", "", body)
	if code != http.StatusCreated {
		t.Fatalf("create line = %d, body=%s, want 201", code, body)
	}
	lineID, _ := m["lineId"].(string)
	if lineID == "" {
		t.Fatalf("create line returned no lineId: %v", m)
	}
	return code, lineID
}

func readLine(t *testing.T, st *store.Store, lineID string) (domain.Line, *domain.LineRevision, []domain.ResourceGroup, []domain.Instance) {
	t.Helper()
	var line domain.Line
	var rev *domain.LineRevision
	var groups []domain.ResourceGroup
	var instances []domain.Instance
	st.ReadM1(func(m1 domain.M1State) {
		l := findLine(&m1, lineID)
		if l != nil {
			line = *l
		}
		rev = activeRevision(&m1, lineID)
		if rev != nil {
			groups = revisionGroups(&m1, rev.ID)
			instances = revisionInstances(&m1, rev.ID)
		}
	})
	return line, rev, groups, instances
}

func eventsOfType(t *testing.T, st *store.Store, typ string) int {
	t.Helper()
	out, err := st.Pending(0)
	if err != nil {
		t.Fatalf("Pending: %v", err)
	}
	n := 0
	for _, o := range out {
		if o.Event.Type == typ {
			n++
		}
	}
	return n
}

func TestMixedLine_PreheatFail_RecoversIncrement(t *testing.T) {
	_, st, rt, h := newFixture(t)
	seedMixedSupplies(t, st)
	_, lineID := createLine(t, h, `{"name":"mixed-1","modelId":"m1","recipeVersionId":"rv-mixed","topology":"mixed","groups":[{"role":"full","machine":"H20","cardsPerReplica":8,"replicas":2}],"deliveryId":"dl-1","reason":"建线"}`)

	var allocCards int
	st.ReadM1(func(m1 domain.M1State) { allocCards = allocatedCardsForDelivery(&m1, "dl-1") })
	if allocCards != 16 {
		t.Fatalf("allocated cards = %d, want 16", allocCards)
	}
	line, rev, groups, instances := readLine(t, st, lineID)
	if len(groups) != 1 || groups[0].Role != "full" {
		t.Fatalf("mixed line groups = %+v, want single full group", groups)
	}
	if len(instances) != 2 {
		t.Fatalf("instances = %d, want 2", len(instances))
	}
	_ = line

	rt.SetBehavior(lineID, LineBehavior{PreheatFail: true})
	code, m := doJSON(t, h, "POST", "/api/v2/lines/"+lineID+"/preheat", "u-ops", "key-pre", "", `{"revisionId":"`+rev.ID+`","reason":"预热"}`)
	if code != http.StatusOK {
		t.Fatalf("preheat = %d, want 200: %v", code, m)
	}
	if st, _ := m["status"].(string); st != "preheat_failed" {
		t.Fatalf("preheat status = %q, want preheat_failed", st)
	}

	line, _, groups, instances = readLine(t, st, lineID)
	if line.Status != LinePlanned {
		t.Fatalf("line status = %q, want planned (increment recovered)", line.Status)
	}
	if len(groups) != 0 || len(instances) != 0 {
		t.Fatalf("increment not recovered: groups=%d instances=%d", len(groups), len(instances))
	}
	st.ReadM1(func(m1 domain.M1State) { allocCards = allocatedCardsForDelivery(&m1, "dl-1") })
	if allocCards != 0 {
		t.Fatalf("allocations not reclaimed: %d, want 0", allocCards)
	}
	if eventsOfType(t, st, "LinePreheatFailed") == 0 {
		t.Fatalf("expected LinePreheatFailed event")
	}
}

func TestSplitLine_DOnlyScale_KeepsP(t *testing.T) {
	_, st, _, h := newFixture(t)
	seedSplitSupplies(t, st)
	_, lineID := createLine(t, h, `{"name":"split-1","modelId":"m1","recipeVersionId":"rv-split","topology":"split","groups":[{"role":"p","machine":"H20","cardsPerReplica":8,"replicas":2},{"role":"d","machine":"A800","cardsPerReplica":4,"replicas":1}],"deliveryId":"dl-1","reason":"建线"}`)

	var dGroupID string
	var pCards, dCards, pInst, dInst int
	st.ReadM1(func(m1 domain.M1State) {
		rev := activeRevision(&m1, lineID)
		for _, g := range m1.ResourceGroups {
			if g.LineRevisionID != rev.ID {
				continue
			}
			if g.Role == "d" {
				dGroupID = g.ID
			}
		}
		for _, a := range m1.Allocations {
			for _, g := range m1.ResourceGroups {
				if g.ID == a.ResourceGroupID && g.LineRevisionID == rev.ID {
					if g.Role == "p" {
						pCards += a.Cards
					}
					if g.Role == "d" {
						dCards += a.Cards
					}
				}
			}
		}
		for _, in := range m1.Instances {
			for _, g := range m1.ResourceGroups {
				if g.ID == in.ResourceGroupID && g.LineRevisionID == rev.ID {
					if g.Role == "p" {
						pInst++
					}
					if g.Role == "d" {
						dInst++
					}
				}
			}
		}
	})
	if dGroupID == "" {
		t.Fatalf("no d group found")
	}
	if pCards != 16 || pInst != 2 || dCards != 4 || dInst != 1 {
		t.Fatalf("initial pCards=%d pInst=%d dCards=%d dInst=%d", pCards, pInst, dCards, dInst)
	}

	// D-only scale: 1 → 3 replicas. P group and its instances/cards must not change.
	code, _ := doJSON(t, h, "POST", "/api/v2/lines/"+lineID+"/scale", "u-ops", "key-scale", "", `{"groupIds":["`+dGroupID+`"],"targetReplicas":3,"reason":"扩D"}`)
	if code != http.StatusOK {
		t.Fatalf("scale = %d, want 200", code)
	}

	pCards, dCards, pInst, dInst = 0, 0, 0, 0
	st.ReadM1(func(m1 domain.M1State) {
		rev := activeRevision(&m1, lineID)
		for _, a := range m1.Allocations {
			for _, g := range m1.ResourceGroups {
				if g.ID == a.ResourceGroupID && g.LineRevisionID == rev.ID {
					if g.Role == "p" {
						pCards += a.Cards
					}
					if g.Role == "d" {
						dCards += a.Cards
					}
				}
			}
		}
		for _, in := range m1.Instances {
			for _, g := range m1.ResourceGroups {
				if g.ID == in.ResourceGroupID && g.LineRevisionID == rev.ID {
					if g.Role == "p" {
						pInst++
					}
					if g.Role == "d" {
						dInst++
					}
				}
			}
		}
	})
	if pCards != 16 || pInst != 2 {
		t.Fatalf("P changed after D-only scale: pCards=%d pInst=%d (want 16/2)", pCards, pInst)
	}
	if dCards != 12 || dInst != 3 {
		t.Fatalf("D after scale: dCards=%d dInst=%d (want 12/3)", dCards, dInst)
	}
}

func TestSplitLine_Commission_UpdatesSupply(t *testing.T) {
	_, st, _, h := newFixture(t)
	seedSplitSupplies(t, st)
	_, lineID := createLine(t, h, `{"name":"split-1","modelId":"m1","recipeVersionId":"rv-split","topology":"split","groups":[{"role":"p","machine":"H20","cardsPerReplica":8,"replicas":2},{"role":"d","machine":"A800","cardsPerReplica":4,"replicas":1}],"reason":"建线"}`)
	_, rev, _, _ := readLine(t, st, lineID)

	code, m := doJSON(t, h, "POST", "/api/v2/lines/"+lineID+"/preheat", "u-ops", "key-pre", "", `{"revisionId":"`+rev.ID+`","reason":"预热"}`)
	if code != http.StatusOK {
		t.Fatalf("preheat = %d: %v", code, m)
	}
	accID, _ := m["acceptanceId"].(string)
	if accID == "" {
		t.Fatalf("preheat returned no acceptanceId: %v", m)
	}

	var commRev string
	var wantLine domain.Line
	st.ReadM1(func(s domain.M1State) {
		if l := findLine(&s, lineID); l != nil {
			wantLine = *l
		}
		if r := activeRevision(&s, lineID); r != nil {
			commRev = r.ID
		}
	})
	code, m = doJSON(t, h, "POST", "/api/v2/lines/"+lineID+"/commission", "u-ops", "key-comm", "", `{"revisionId":"`+commRev+`","acceptanceId":"`+accID+`"}`)
	if code != http.StatusOK {
		t.Fatalf("commission = %d: %v", code, m)
	}
	if bi, _ := m["baselineId"].(string); bi != "bl-split" {
		t.Fatalf("baselineId = %q, want bl-split", bi)
	}
	_ = wantLine

	line, _, _, _ := readLine(t, st, lineID)
	if line.Status != LineServing || line.BaselineID != "bl-split" {
		t.Fatalf("line after commission = %+v, want serving with baseline bl-split", line)
	}
	var snaps []domain.CapacitySnapshot
	st.ReadM1(func(s domain.M1State) {
		for _, c := range s.CapacitySnapshots {
			if c.LineID == lineID {
				snaps = append(snaps, c)
			}
		}
	})
	if len(snaps) != 1 {
		t.Fatalf("capacity snapshots = %d, want 1", len(snaps))
	}
	if snaps[0].Topology != "split" || snaps[0].Bottleneck != "d" {
		t.Fatalf("snapshot topology/bottleneck = %q/%q, want split/d", snaps[0].Topology, snaps[0].Bottleneck)
	}
	if snaps[0].SellableOutputTps != 400 {
		t.Fatalf("sellableOutputTps = %d, want 400", snaps[0].SellableOutputTps)
	}
}

func TestCommission_DUnhealthy_BottleneckD_NoSellable(t *testing.T) {
	_, st, rt, h := newFixture(t)
	seedSplitSupplies(t, st)
	_, lineID := createLine(t, h, `{"name":"split-1","modelId":"m1","recipeVersionId":"rv-split","topology":"split","groups":[{"role":"p","machine":"H20","cardsPerReplica":8,"replicas":2},{"role":"d","machine":"A800","cardsPerReplica":4,"replicas":1}],"reason":"建线"}`)
	_, rev, _, _ := readLine(t, st, lineID)
	code, m := doJSON(t, h, "POST", "/api/v2/lines/"+lineID+"/preheat", "u-ops", "key-pre", "", `{"revisionId":"`+rev.ID+`","reason":"预热"}`)
	if code != http.StatusOK {
		t.Fatalf("preheat = %d", code)
	}
	accID, _ := m["acceptanceId"].(string)
	rt.SetBehavior(lineID, LineBehavior{DUnhealthy: true})
	var commRev string
	st.ReadM1(func(s domain.M1State) {
		if r := activeRevision(&s, lineID); r != nil {
			commRev = r.ID
		}
	})
	code, m = doJSON(t, h, "POST", "/api/v2/lines/"+lineID+"/commission", "u-ops", "key-comm", "", `{"revisionId":"`+commRev+`","acceptanceId":"`+accID+`"}`)
	if code != http.StatusOK {
		t.Fatalf("commission = %d: %v", code, m)
	}
	snap, _ := m["snapshot"].(map[string]any)
	if snap["bottleneck"] != "d" || snap["sellableOutputTps"] != float64(0) || snap["sellableInputTps"] != float64(0) {
		t.Fatalf("snapshot = %v, want bottleneck=d and sellable 0/0", snap)
	}
}

func TestStaleBaseline_RejectsCommission(t *testing.T) {
	_, st, _, h := newFixture(t)
	seedM1(t, st, func(m1 *domain.M1State) {
		now := fixedTime.Format(time.RFC3339)
		m1.RecipeVersions = append(m1.RecipeVersions, domain.RecipeVersion{
			Metadata: meta("rv-split-new", domain.DefaultFactoryID, "engineer", now),
			ModelDigest: "md-1", EngineDigest: "ed-2", Topology: "split",
			GroupSpecs: []domain.GroupSpec{{Role: "p", Machine: "H20", CardsPerReplica: 8, Replicas: 2}, {Role: "d", Machine: "A800", CardsPerReplica: 4, Replicas: 1}},
			Status:     "certified",
		})
		// A stale certified baseline: same topology but old engine/recipe — must not go to production.
		m1.Baselines = append(m1.Baselines, domain.Baseline{
			Metadata: meta("bl-stale", domain.DefaultFactoryID, "qa", now),
			RecipeVersionID: "rv-split-old", ModelDigest: "md-1", EngineDigest: "ed-stale", Topology: "split", Scenario: "split-load",
			Evidence: domain.BaselineEvidence{Machine: "H20", EngineDigest: "ed-stale", ModelDigest: "md-1", Topology: "split",
				JointPoints: []domain.JointPoint{{InputTps: 2000, OutputTps: 400, KVThroughputTps: 1500}}},
			Status: "certified",
		})
	})
	_, lineID := createLine(t, h, `{"name":"split-1","modelId":"m1","recipeVersionId":"rv-split-new","topology":"split","groups":[{"role":"p","machine":"H20","cardsPerReplica":8,"replicas":2},{"role":"d","machine":"A800","cardsPerReplica":4,"replicas":1}],"reason":"建线"}`)
	_, rev, _, _ := readLine(t, st, lineID)
	code, m := doJSON(t, h, "POST", "/api/v2/lines/"+lineID+"/preheat", "u-ops", "key-pre", "", `{"revisionId":"`+rev.ID+`","reason":"预热"}`)
	if code != http.StatusOK {
		t.Fatalf("preheat = %d", code)
	}
	accID, _ := m["acceptanceId"].(string)
	var commRev string
	st.ReadM1(func(s domain.M1State) {
		if r := activeRevision(&s, lineID); r != nil {
			commRev = r.ID
		}
	})
	code, m = doJSON(t, h, "POST", "/api/v2/lines/"+lineID+"/commission", "u-ops", "key-comm", "", `{"revisionId":"`+commRev+`","acceptanceId":"`+accID+`"}`)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("commission = %d, want 422: %v", code, m)
	}
}

func TestPermissionDenied_403(t *testing.T) {
	_, st, _, h := newFixture(t)
	seedSplitSupplies(t, st)
	code, _ := doJSON(t, h, "POST", "/api/v2/lines", "u-viewer", "key-1", "", `{"name":"x","modelId":"m1","recipeVersionId":"rv-split","topology":"split","groups":[{"role":"p","machine":"H20","cardsPerReplica":8,"replicas":1},{"role":"d","machine":"A800","cardsPerReplica":4,"replicas":1}],"reason":"建线"}`)
	if code != http.StatusForbidden {
		t.Fatalf("create with unauthorized subject = %d, want 403", code)
	}
}

func TestMixedLine_HasExactlyOneFullGroup(t *testing.T) {
	_, st, _, h := newFixture(t)
	seedMixedSupplies(t, st)
	// Reject: two full groups is one too many.
	body := `{"name":"m","modelId":"m1","recipeVersionId":"rv-mixed","topology":"mixed","groups":[{"role":"full","machine":"H20","cardsPerReplica":8,"replicas":1},{"role":"full","machine":"H20","cardsPerReplica":8,"replicas":1}],"reason":"x"}`
	code, _ := doJSON(t, h, "POST", "/api/v2/lines", "u-ops", "key-1", "", body)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("two full groups = %d, want 422", code)
	}
	// Reject: split line must not use a full group.
	body = `{"name":"m","modelId":"m1","recipeVersionId":"rv-split","topology":"split","groups":[{"role":"full","machine":"H20","cardsPerReplica":8,"replicas":1}],"reason":"x"}`
	code, _ = doJSON(t, h, "POST", "/api/v2/lines", "u-ops", "key-2", "", body)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("split with full group = %d, want 422", code)
	}
}

func TestSensitiveFieldGuard_RejectsReservedEventKey(t *testing.T) {
	_, st, _, _ := newFixture(t)
	// The store-level guard rejects event payloads whose field name normalizes
	// to a reserved word (e.g. "input"). M1 payloads avoid these (see event.go).
	_, err := st.CommitM1(context.Background(), platform.Operation{}, func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
		tx.Emit(platform.Event{
			EventID:       "evt-x",
			Type:          "LineDeployed",
			SchemaVersion: platform.SchemaVersion,
			FactoryID:     domain.DefaultFactoryID,
			AggregateID:   "line-x",
			Revision:      1,
			OccurredAt:    fixedTime.Format(time.RFC3339),
			TraceID:       "trace-x",
			Payload:       []byte(`{"input":1}`),
		})
		return platform.Result{Status: http.StatusOK, Body: []byte("{}")}, nil
	})
	if err == nil {
		t.Fatalf("expected sensitive-field rejection for reserved 'input' key")
	}
}

func TestServingMixedLineScalePreheatFailurePreservesCertifiedCapacity(t *testing.T) {
	_, st, rt, h := newFixture(t)
	seedMixedSupplies(t, st)
	seedM1(t, st, func(state *domain.M1State) {
		state.Deliveries[0].TotalCards = 24
		state.Deliveries[0].AcceptedCards = 24
	})
	_, lineID := createLine(t, h, `{"name":"serving-mixed","modelId":"m1","recipeVersionId":"rv-mixed","topology":"mixed","groups":[{"role":"full","machine":"H20","cardsPerReplica":8,"replicas":2}],"deliveryId":"dl-1","reason":"建线"}`)
	_, rev, groups, _ := readLine(t, st, lineID)
	path := "/api/v2/lines/" + lineID
	code, preheat := doJSON(t, h, "POST", path+"/preheat", "u-ops", "preheat", "", `{"revisionId":"`+rev.ID+`","reason":"预热"}`)
	acceptanceID, _ := preheat["acceptanceId"].(string)
	if code != http.StatusOK || acceptanceID == "" {
		t.Fatalf("preheat = %d, %v", code, preheat)
	}
	code, commissioned := doJSON(t, h, "POST", path+"/commission", "u-ops", "commission", "", `{"revisionId":"`+rev.ID+`","acceptanceId":"`+acceptanceID+`"}`)
	if code != http.StatusOK || commissioned["status"] != LineServing {
		t.Fatalf("commission = %d, %v", code, commissioned)
	}
	rt.SetBehavior(lineID, LineBehavior{IncrementPreheatFail: true})
	for range 2 {
		code, result := doJSON(t, h, "POST", path+"/scale", "u-ops", "scale", "", `{"groupIds":["`+groups[0].ID+`"],"targetReplicas":3,"reason":"扩容"}`)
		if code != http.StatusOK || result["status"] != "preheat_failed" {
			t.Fatalf("scale = %d, %v", code, result)
		}
	}
	line, active, groups, instances := readLine(t, st, lineID)
	if line.Status != LineServing || active.ID != rev.ID || groups[0].Replicas != 2 || len(instances) != 2 {
		t.Fatalf("existing revision lost serving state: line=%+v groups=%+v instances=%+v", line, groups, instances)
	}
	st.ReadM1(func(state domain.M1State) {
		if cards := allocatedCardsForDelivery(&state, "dl-1"); cards != 16 {
			t.Errorf("allocated cards = %d, want original 16", cards)
		}
		if len(state.CapacitySnapshots) != 1 {
			t.Errorf("certified capacity snapshots = %d, want original 1", len(state.CapacitySnapshots))
		}
	})
	runtime, err := rt.Inspect(t.Context(), lineID)
	if err != nil || !runtime.Healthy || len(runtime.Groups) != 1 || runtime.Groups[0].ReadyReplicas != 2 {
		t.Fatalf("runtime did not restore serving replicas: %+v (%v)", runtime, err)
	}
	if events := eventsOfType(t, st, "LinePreheatFailed"); events != 1 {
		t.Fatalf("failed scale event count = %d, want 1 across idempotent replay", events)
	}
}
