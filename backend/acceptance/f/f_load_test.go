//go:build f

package f

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"testing"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// —— V21-27 负载 / 性能观测（控制面写路径：心跳 / 任务状态 / 在线计量叠加）——
//
// 本测试测量真实单写者 store 的写路径（每次 keyed CommitState 一个 journal append +
// fsync），在并发 1/8/32 下的逐提交延迟、吞吐与错误率。这是「控制面 P95 ≤ 500ms」目标
// 对应的写路径口径；「网关附加延迟 P95 ≤ 50ms」由 acceptance/perf 的 TestM5Latency
// （m3&&!race）按「chain − upstream mock 延迟」独立复跑并记录。
//
// 为避免状态无界增长使 O(n²) 整体重编组污染延迟样本，每个工作负载只改变一个固定大小
// 的已播种对象（单节点心跳字段 / 单任务状态 / 单用量事件计数）——状态规模保持 ~常数，
// 因此观测即为单写者 commit 串行化 + journal append + fsync 的纯写路径成本；无界追加
// 场景（状态随批量行增长）由 acceptor/perf 与 cmd/perfprobe（含 checkpoint/compaction）
// 覆盖。仅在 -short 时跳过；数值为当前主机 best-effort wall clock，记录不断言、不冒充实机。

const fLoadTotalPerScenario = 240

type fLoadPoint struct {
	Workload    string  `json:"workload"`
	Conc        int     `json:"concurrency"`
	Samples     int     `json:"samples"`
	Errors      int     `json:"errors"`
	P50         string  `json:"p50"`
	P95         string  `json:"p95"`
	P99         string  `json:"p99"`
	Max         string  `json:"max"`
	Mean        string  `json:"mean"`
	Wall        string  `json:"wall"`
	Throughput  float64 `json:"throughputPerSec"`
}

func fPct(sorted []time.Duration, q float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	i := int(math.Ceil(q*float64(len(sorted)))) - 1
	if i < 0 {
		i = 0
	}
	if i >= len(sorted) {
		i = len(sorted) - 1
	}
	return sorted[i]
}

func fSortDurs(in []time.Duration) []time.Duration {
	c := append([]time.Duration(nil), in...)
	sort.Slice(c, func(i, j int) bool { return c[i] < c[j] })
	return c
}

func fMean(in []time.Duration) time.Duration {
	if len(in) == 0 {
		return 0
	}
	var s time.Duration
	for _, d := range in {
		s += d
	}
	return s / time.Duration(len(in))
}

// seedControlPlane seeds a small constant-size state: one node (heartbeat), one
// sync task (task), one usage event (online). Each workload mutates only its own
// object, keeping the overall state size constant across all commits.
func seedControlPlane(st *store.Store) error {
	return st.Mutate(func(s *store.State) error {
		s.Nodes = append(s.Nodes, domain.ComputeNode{ID: "f-beat", Name: "心跳", Status: "idle"})
		s.SyncTasks = append(s.SyncTasks, domain.SyncTask{ID: "f-task", Name: "任务", Status: "run"})
		s.UsageEvents = append(s.UsageEvents, domain.UsageEvent{ID: "f-use", InputTokens: 0, BillableUsage: 0})
		return nil
	})
}

// driveControlPlane runs conc goroutines each doing per sequential keyed commits
// of the given workload through the same single-writer store, recording per-round
// commit latency and any commit error.
func driveControlPlane(st *store.Store, workload string, conc, total int) (lats []time.Duration, errors int, wall time.Duration) {
	var mu sync.Mutex
	lats = make([]time.Duration, 0, total)
	var errCount int
	start := time.Now()
	var wg sync.WaitGroup
	per := total / conc
	rem := total % conc
	for g := 0; g < conc; g++ {
		wg.Add(1)
		go func(g, n int) {
			defer wg.Done()
			for i := 0; i < n; i++ {
				id := fmt.Sprintf("%s-%d-%d", workload, g, i)
				c0 := time.Now()
				_, err := st.CommitState(context.Background(),
					platform.Operation{Scope: "f/v21-27/" + workload, Key: id, PayloadDigest: "d-" + id},
					func(s *store.State, tx platform.Tx) (platform.Result, error) {
						switch workload {
						case "heartbeat":
							s.Nodes[0].GPUUtil = float64(i % 100)
						case "task":
							s.SyncTasks[0].Status = "run"
						case "online":
							s.UsageEvents[0].InputTokens++
						}
						return platform.Result{Status: 201, Body: json.RawMessage(`{}`)}, nil
					})
				mu.Lock()
				lats = append(lats, time.Since(c0))
				if err != nil {
					errCount++
				}
				mu.Unlock()
			}
		}(g, per+b2i(g < rem))
	}
	wg.Wait()
	wall = time.Since(start)
	return lats, errCount, wall
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

func fLogLoad(t *testing.T, workload string, conc int, lats []time.Duration, errors int, wall time.Duration) fLoadPoint {
	t.Helper()
	s := fSortDurs(lats)
	p := fLoadPoint{
		Workload: workload, Conc: conc, Samples: len(s), Errors: errors,
		P50: fPct(s, 0.50).Round(time.Microsecond).String(),
		P95: fPct(s, 0.95).Round(time.Microsecond).String(),
		P99: fPct(s, 0.99).Round(time.Microsecond).String(),
		Max: fPct(s, 1.0).Round(time.Microsecond).String(),
		Mean: fMean(s).Round(time.Microsecond).String(),
		Wall: wall.Round(time.Millisecond).String(),
		Throughput: float64(len(s)) / wall.Seconds(),
	}
	t.Logf("f[%s conc=%d] n=%d err=%d: p50=%s p95=%s p99=%s max=%s mean=%s wall=%s throughput=%.1f op/s",
		p.Workload, p.Conc, p.Samples, p.Errors, p.P50, p.P95, p.P99, p.Max, p.Mean, p.Wall, p.Throughput)
	return p
}

// TestF_V21_27_ControlPlaneWriteLoad 心跳/任务/在线计量三工作负载 × 并发 1/8/32 的
// 控制面写路径逐提交延迟与吞吐观测（记录不断言）。
func TestF_V21_27_ControlPlaneWriteLoad(t *testing.T) {
	if testing.Short() {
		t.Skip("control-plane write load measurement skipped in -short")
	}
	var points []fLoadPoint
	for _, conc := range []int{1, 8, 32} {
		for _, wl := range []string{"heartbeat", "task", "online"} {
			st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
			if err != nil {
				t.Fatalf("open: %v", err)
			}
			if err := seedControlPlane(st); err != nil {
				t.Fatalf("seed: %v", err)
			}
			lats, errs, wall := driveControlPlane(st, wl, conc, fLoadTotalPerScenario)
			points = append(points, fLogLoad(t, wl, conc, lats, errs, wall))
			_ = st.Close()
		}
	}
	// 若设定 F_LOAD_OUT，则把观测落为 JSON（供 F-REPORT/证据引用）。
	if out := os.Getenv("F_LOAD_OUT"); out != "" {
		b, _ := json.MarshalIndent(points, "", "  ")
		if err := os.WriteFile(out, b, 0o644); err != nil {
			t.Logf("write F_LOAD_OUT: %v", err)
		} else {
			t.Logf("f load summary written to %s", out)
		}
	}
}