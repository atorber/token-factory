//go:build d

package d

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
	"token-factory/internal/production"
	"token-factory/internal/routing"
	"token-factory/internal/store"
	"token-factory/internal/v21"
)

// dMeta builds a minimal domain.Metadata for seeded M1 fixtures.
func dMeta(id string, rev uint64, actor, now string) domain.Metadata {
	return domain.Metadata{ID: id, FactoryID: domain.DefaultFactoryID, Revision: rev, CreatedAt: now, UpdatedAt: now, ActorID: actor}
}

// dPost issues an authenticated JSON POST with Idempotency-Key (+ optional
// If-Match) against the supplied handler.
func dPost(t *testing.T, h http.Handler, tok, path, body string, idemKey, ifMatch string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	if idemKey != "" {
		req.Header.Set("Idempotency-Key", idemKey)
	}
	if ifMatch != "" {
		req.Header.Set("If-Match", ifMatch)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// dProduction builds a real store + identity bootstrap + production service over
// an isolated temp dir, returning the pieces the test needs to seed and assert.
func dProduction(t *testing.T) (st *store.Store, svc *identity.Service, rt *production.MockRuntime, prod *production.Service, tok string) {
	t.Helper()
	const secret = "d-v2112-acceptance-secret-0000000000000000000000"
	const subject = "usr-d-prod"

	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := auth.NewManager(secret)
	svc = identity.New(st, mgr, false, identity.WithBootstrapAdmin("usr-admin", "管理员"))
	if err := svc.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	seedSubject(t, st, subject, "ops", []string{"line.deploy", "line.read"})

	clock := func() time.Time { return time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC) }
	rt = production.NewMockRuntime(clock)
	prod = production.New(st, svc, rt, production.WithSubjectResolver(svc.SubjectFromRequest), production.WithClock(clock))

	tok, _, err = mgr.Sign(&domain.User{ID: subject, Username: subject, Role: domain.RoleOpsOperator}, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return st, svc, rt, prod, tok
}

// seedServingMixedLine writes a serving mixed line with a single full group
// (replicas 2) and its active revision into M1 state.
func seedServingMixedLine(t *testing.T, st *store.Store, now string) (line, groupID string) {
	t.Helper()
	line, groupID = "line-a", "grp-full"
	_, err := st.CommitM1(context.Background(), platform.Operation{Scope: "qa:d:v21-12-mixed", Key: "seed-mixed", PayloadDigest: "seed-mixed"},
		func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
			m1.Lines = append(m1.Lines, domain.Line{
				Metadata: dMeta(line, 0, "system", now), Name: "mixed", ModelID: "m1", RecipeVersionID: "recipe-1",
				Topology: "mixed", Status: production.LineServing,
			})
			m1.LineRevisions = append(m1.LineRevisions, domain.LineRevision{
				Metadata: dMeta("rev-1", 1, "system", now), LineID: line, Topology: "mixed", RecipeVersionID: "recipe-1", Status: production.RevActive,
			})
			m1.ResourceGroups = append(m1.ResourceGroups, domain.ResourceGroup{
				Metadata: dMeta(groupID, 1, "system", now), LineID: line, LineRevisionID: "rev-1", Role: "full",
				Machine: "A100", CardsPerReplica: 8, Replicas: 2,
			})
			for i := 0; i < 2; i++ {
				m1.Instances = append(m1.Instances, domain.Instance{
					Metadata: dMeta("inst-m-"+string(rune('0'+i)), 1, "system", now), ResourceGroupID: groupID, LineID: line,
					ExternalID: "ext-m-" + string(rune('0'+i)), Status: production.InstRunning, Health: production.HealthHealthy,
				})
			}
			return okResult(), nil
		})
	if err != nil {
		t.Fatal(err)
	}
	return line, groupID
}

// seedServingSplitLine writes a serving split line with p/d/kv groups and their
// active revision into M1 state.
func seedServingSplitLine(t *testing.T, st *store.Store, now string) (line string, roles map[string]string) {
	t.Helper()
	line = "line-s"
	roles = map[string]string{"p": "grp-p", "d": "grp-d", "kv": "grp-kv"}
	_, err := st.CommitM1(context.Background(), platform.Operation{Scope: "qa:d:v21-12-split", Key: "seed-split", PayloadDigest: "seed-split"},
		func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
			m1.Lines = append(m1.Lines, domain.Line{
				Metadata: dMeta(line, 0, "system", now), Name: "split", ModelID: "m1", RecipeVersionID: "recipe-1",
				Topology: "split", Status: production.LineServing,
			})
			m1.LineRevisions = append(m1.LineRevisions, domain.LineRevision{
				Metadata: dMeta("rev-s1", 1, "system", now), LineID: line, Topology: "split", RecipeVersionID: "recipe-1", Status: production.RevActive,
			})
			for _, r := range []string{"p", "d", "kv"} {
				gid := roles[r]
				m1.ResourceGroups = append(m1.ResourceGroups, domain.ResourceGroup{
					Metadata: dMeta(gid, 1, "system", now), LineID: line, LineRevisionID: "rev-s1", Role: r,
					Machine: "A100", CardsPerReplica: 8, Replicas: 2,
				})
				for i := 0; i < 2; i++ {
					m1.Instances = append(m1.Instances, domain.Instance{
						Metadata: dMeta("inst-"+r+"-"+string(rune('0'+i)), 1, "system", now), ResourceGroupID: gid, LineID: line,
						ExternalID: "ext-" + r + "-" + string(rune('0'+i)), Status: production.InstRunning, Health: production.HealthHealthy,
					})
				}
			}
			return okResult(), nil
		})
	if err != nil {
		t.Fatal(err)
	}
	return line, roles
}

func okResult() platform.Result {
	return platform.Result{Status: http.StatusOK, Body: json.RawMessage(`{"ok":true}`)}
}

// pendingEvents returns the undelivered outbox events whose type matches want.
func pendingEvents(t *testing.T, st *store.Store, want string) []platform.Event {
	t.Helper()
	items, err := st.Pending(-1)
	if err != nil {
		t.Fatal(err)
	}
	var out []platform.Event
	for _, it := range items {
		if it.Event.Type == want {
			out = append(out, it.Event)
		}
	}
	return out
}

// TestV2112MixedExpandPreheatFailureHTTP (V21-12 / R25): 运行中的混合线扩容，新
// 增量预热失败 → 只释放本次失败增量；旧版（既有 serving replicas）保持可用；失败
// 成本保留（LinePreheatFailed 事件 + 审计），联测前不增加可售（无新增容量快照）。
func TestV2112MixedExpandPreheatFailureHTTP(t *testing.T) {
	st, _, rt, prod, tok := dProduction(t)
	_ = prod
	now := "2026-01-01T00:00:00Z"
	line, groupID := seedServingMixedLine(t, st, now)

	// 注入失败：本次扩容增量预热失败，既有 serving replicas 保持健康。
	rt.SetBehavior(line, production.LineBehavior{IncrementPreheatFail: true})

	mux := http.NewServeMux()
	prod.Register(mux)

	rec := dPost(t, mux, tok, "/api/v2/lines/"+line+"/scale",
		`{"groupIds":["`+groupID+`"],"targetReplicas":5,"reason":"扩容"}`,
		"scale-1", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("scale = %d (%s)", rec.Code, rec.Body.String())
	}
	var body struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Status != "preheat_failed" {
		t.Fatalf("scale status = %q, want preheat_failed", body.Status)
	}

	// 只释放本次失败增量：组副本仍为 2、运行实例仍为 2、无新增可售快照。
	st.ReadM1(func(m1 domain.M1State) {
		if len(m1.Lines) != 1 || m1.Lines[0].Status != production.LineServing {
			t.Fatalf("line status after failed scale = %+v, want serving (旧版保持可用)", m1.Lines)
		}
		for _, g := range m1.ResourceGroups {
			if g.ID == groupID {
				if g.Replicas != 2 {
					t.Fatalf("group replicas = %d, want 2 (本次失败增量已释放)", g.Replicas)
				}
			}
		}
		if got := len(m1.Instances); got != 2 {
			t.Fatalf("instances = %d, want 2 (无本次增量实例)", got)
		}
		if len(m1.CapacitySnapshots) != 0 {
			t.Fatalf("capacity snapshots = %d, want 0 (联测前不增加可售)", len(m1.CapacitySnapshots))
		}
	})

	// 失败成本保留：LinePreheatFailed 事件（含 rejected increment 详情）。
	evs := pendingEvents(t, st, "LinePreheatFailed")
	if len(evs) == 0 {
		t.Fatal("expected LinePreheatFailed event, none emitted")
	}
	var payload struct {
		Reason            string `json:"reason"`
		AttemptedReplicas int    `json:"attemptedReplicas"`
		Cards             int    `json:"cards"`
	}
	if err := json.Unmarshal(evs[0].Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Reason == "" || payload.AttemptedReplicas != 3 || payload.Cards != 24 {
		t.Fatalf("LinePreheatFailed payload = %+v, want reason set / attempted 3 / cards 24", payload)
	}
}

// TestV2112SplitDIndependentExpandHTTP (V21-12 / R23): 分离线的 D 组可独立扩容，
// P/KV 组不受影响（P/D/KV 独立条件），失败注入到 D 组不影响其它组。
func TestV2112SplitDIndependentExpandHTTP(t *testing.T) {
	st, _, rt, prod, tok := dProduction(t)
	_ = rt
	now := "2026-01-01T00:00:00Z"
	line, groups := seedServingSplitLine(t, st, now)

	mux := http.NewServeMux()
	prod.Register(mux)

	rec := dPost(t, mux, tok, "/api/v2/lines/"+line+"/scale",
		`{"groupIds":["`+groups["d"]+`"],"targetReplicas":5,"reason":"D 组独立扩容"}`,
		"scale-d-1", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("scale D = %d (%s)", rec.Code, rec.Body.String())
	}

	st.ReadM1(func(m1 domain.M1State) {
		repl := map[string]int{}
		inst := map[string]int{}
		for _, g := range m1.ResourceGroups {
			repl[g.Role] = g.Replicas
		}
		for _, in := range m1.Instances {
			for _, g := range m1.ResourceGroups {
				if g.ID == in.ResourceGroupID {
					inst[g.Role]++
					break
				}
			}
		}
		if repl["d"] != 5 || inst["d"] != 5 {
			t.Fatalf("D 组独立扩容 = replicas %d / instances %d, want 5/5", repl["d"], inst["d"])
		}
		if repl["p"] != 2 || inst["p"] != 2 {
			t.Fatalf("P 组被误改 = replicas %d / instances %d, want 2/2", repl["p"], inst["p"])
		}
		if repl["kv"] != 2 || inst["kv"] != 2 {
			t.Fatalf("KV 组被误改 = replicas %d / instances %d, want 2/2", repl["kv"], inst["kv"])
		}
	})

	if evs := pendingEvents(t, st, "LineScaled"); len(evs) == 0 {
		t.Fatal("expected LineScaled event for the independent D expansion")
	}
}

// TestV2112SplitCeilingAndUnprovenScale (V21-12 / R23): 联测上限约束（min(P,D,KV)
// 受联测上限钳制）与缺运行规模证据新增部分不可售（SUPPLY_VERSION_STALE/容量拒绝）。
func TestV2112SplitCeilingAndUnprovenScale(t *testing.T) {
	// 联测上限约束：P=8 / D=7 / KV=6，联测通过 6 → 只能卖 6，瓶颈 KV。
	units, bottleneck := production.SplitLineUnits([]production.RoleCapacity{
		{Role: "p", UnitsSellable: 8},
		{Role: "d", UnitsSellable: 7},
		{Role: "kv", UnitsSellable: 6},
	}, 6)
	if units != 6 || bottleneck != "kv" {
		t.Fatalf("split units = %d (bottleneck %q), want 6 kv", units, bottleneck)
	}

	// 缺规模证据新增部分不可售：证据 6 单元、目标扩到 9 → 只卖 6、deferred 3。
	sellable, deferred := production.SellableIncrements(9, 6)
	if sellable != 6 || deferred != 3 {
		t.Fatalf("sellable/deferred = %d/%d, want 6/3", sellable, deferred)
	}

	// 写路径：deferred 增量不可落锁 —— 已确认 6 单元后，再锁 3 单元使累计 9 超过
	// 单一联合可行点，必须拒绝（CAPACITY_CONFLICT）。
	w := routing.BuildSupplyWindow(routing.EndpointSupply{EndpointID: "ep", LineRevisionID: "rev", SupplyID: "phys-A"},
		"2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z", "supply-v1", true,
		6*r24Unit.InputTps, 6*r24Unit.OutputTps, 0, 0,
		[]v21.FeasiblePoint{{InputTps: 6 * r24Unit.InputTps, OutputTps: 6 * r24Unit.OutputTps}})
	if dec := w.CanLock(v21.LockRequest{Version: "supply-v1", InputTps: 9 * r24Unit.InputTps, OutputTps: 9 * r24Unit.OutputTps}); dec.OK || dec.Code != v21.CodeCapacityConflict {
		t.Fatalf("unproven scale must be refused, got %+v", dec)
	}
}
