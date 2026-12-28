// Command perfprobe measures the M3 write-path hot costs of the M0/M1/M2
// single-writer store ahead of large-scale M3 (metering) implementation.
//
// It uses the real store.Open (default 4 MiB compaction threshold) against a
// throwaway temp directory, seeds state to a realistic size, and drives two
// workloads:
//
//  1. Continuous inference metering — each request appends one or more usage
//     records via keyed (idempotent-receipt) or unkeyed commits (acceptance
//     reservation + attempt/usage + charge settlement, streaming chunks).
//  2. Batch metering — M rows committed per-row vs. merged per-batch commits,
//     plus checkpoint / idempotent-replay cost.
//
// It never touches a repository data/ directory and changes no production
// code. Run:  go run ./cmd/perfprobe -run all -out <file>.md
//
// The report is self-contained: environment, state sizes, per-scenario
// p50/p95/p99/max commit latency, throughput, bytes/commit and bytes/request,
// write amplification, and compaction counts.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// scenario holds the raw measurements of one benchmark run.
type scenario struct {
	name        string
	commits     int
	requests    int
	wall        time.Duration
	commitLatNS []int64
	requestNS   []int64 // per-request wall time (group of commits), if grouped
	appendB     []int64 // journal bytes appended per commit (post-image size)
	businessB   int64   // business delta bytes actually produced this run (total)
	compactions int
	startDirB   int64
	endDirB     int64
	endSnapB    int64
	extra       map[string]string
}

func percentile(sorted []int64, p float64) int64 {
	if len(sorted) == 0 {
		return 0
	}
	i := int(p/100.0*float64(len(sorted)-1) + 0.5)
	if i >= len(sorted) {
		i = len(sorted) - 1
	}
	return sorted[i]
}

func ms(ns int64) float64 { return float64(ns) / 1e6 }

func cloneSorted(v []int64) []int64 {
	c := make([]int64, len(v))
	copy(c, v)
	sort.Slice(c, func(i, j int) bool { return c[i] < c[j] })
	return c
}

func median(sorted []int64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	return float64(sorted[len(sorted)/2])
}

func dirBytes(root string) (total int64, journal int64, snap int64) {
	m0 := filepath.Join(root, "m0")
	_ = filepath.Walk(m0, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		total += info.Size()
		switch info.Name() {
		case platform.JournalFile:
			journal = info.Size()
		case platform.SnapshotFile:
			snap = info.Size()
		}
		return nil
	})
	return
}

func openStore(root string) (*store.Store, error) {
	return store.Open(filepath.Join(root, "state"), nil)
}

// journalPath is where the store appends commits.jsonl under <root>/m0.
func journalPath(root string) string { return filepath.Join(root, "m0", platform.JournalFile) }

func journalSize(root string) int64 {
	info, err := os.Stat(journalPath(root))
	if err != nil {
		return 0
	}
	return info.Size()
}

// ---- synthetic business records (metering deltas) ----

func usageEvent(n int) domain.UsageEvent {
	return domain.UsageEvent{
		ID:              fmt.Sprintf("u-%08d", n),
		IdempotencyKey:  fmt.Sprintf("req-%08d", n),
		RequestID:       fmt.Sprintf("req-%08d", n),
		TenantID:        "t-cust",
		TenantName:      "Acme",
		Project:         "proj-a",
		Department:      "dept-x",
		APIKeyID:        fmt.Sprintf("apik-%06d", n%97),
		ProductID:       "prod-mixed",
		ProductName:     "conversation",
		ModelName:       "demo",
		EndpointID:      "ep-1",
		InputTokens:     int64(1200 + n%800),
		OutputTokens:    int64(300 + n%200),
		CachedTokens:    int64(n % 50),
		ReasoningTokens: 0,
		ModelUsage:      int64(1500 + n%800),
		BillableUsage:   int64(1500 + n%800),
		CostUsage:       int64(1500 + n%800),
		CostAmount:      float64(n%97) * 0.01,
		BillableAmount:  float64(n%97) * 0.012,
		PriceVersionID:  "pv-1",
		IsAdjustment:    false,
		CreatedAt:       domain.NowDateTimeStr(),
	}
}

func ledgerEntry(n int) domain.LedgerEntry {
	return domain.LedgerEntry{
		ID:           fmt.Sprintf("l-%08d", n),
		Time:         domain.NowDateTimeStr(),
		TenantID:     "t-cust",
		TenantName:   "Acme",
		Type:         "消费扣减",
		Description:  "batch row",
		CashDelta:    -0.012 * float64(n%97),
		QuotaDelta:   int64(-(1200 + n%800)),
		CashBalance:  float64(1e6 - n),
		ReferenceID:  fmt.Sprintf("batch-%06d", n%100),
		ImmutableRef: fmt.Sprintf("imm-%08d", n),
	}
}

func supplyDemand(n int) domain.SupplyDemand {
	return domain.SupplyDemand{
		Metadata: domain.Metadata{
			ID:        fmt.Sprintf("sd-%08d", n),
			FactoryID: domain.DefaultFactoryID,
			Revision:  1,
			CreatedAt: domain.NowDateTimeStr(),
			UpdatedAt: domain.NowDateTimeStr(),
			ActorID:   "sys",
		},
		PlanID:      fmt.Sprintf("plan-%06d", n%50),
		WindowStart: "2026-01-01T00:00:00Z",
		WindowEnd:   "2026-01-01T01:00:00Z",
		LoadType:    "serviceItem",
	}
}

func marshalLen(v any) int64 {
	b, _ := json.Marshal(v)
	return int64(len(b))
}

// ---- measurement harness ----

type runner struct {
	root string
	s    *store.Store
}

func newRunner(tag string) (*runner, error) {
	root, err := os.MkdirTemp("", "m3perf-"+tag+"-")
	if err != nil {
		return nil, err
	}
	s, err := openStore(root)
	if err != nil {
		return nil, err
	}
	return &runner{root: root, s: s}, nil
}

func (r *runner) close() { _ = r.s.Close(); _ = os.RemoveAll(r.root) }

// keyedCommit runs one idempotent keyed commit appending a usage event.
func (r *runner) keyedUsage(n int) error {
	e := usageEvent(n)
	op := platform.Operation{
		Scope:         "meter:usage",
		Key:           fmt.Sprintf("req-%08d", n),
		PayloadDigest: fmt.Sprintf("d-%d", n),
	}
	_, err := r.s.CommitState(context.Background(), op, func(st *store.State, _ platform.Tx) (platform.Result, error) {
		st.UsageEvents = append(st.UsageEvents, e)
		return platform.Result{Status: 201, Body: json.RawMessage(fmt.Sprintf(`{"seq":%d}`, n))}, nil
	})
	return err
}

// unkeyedUsage runs one non-receipt commit appending a usage event (streaming chunk).
func (r *runner) unkeyedUsage(n int) error {
	e := usageEvent(n)
	_, err := r.s.CommitState(context.Background(), platform.Operation{}, func(st *store.State, _ platform.Tx) (platform.Result, error) {
		st.UsageEvents = append(st.UsageEvents, e)
		return platform.Result{Status: 200}, nil
	})
	return err
}

func (r *runner) keyedLedger(n int) error {
	l := ledgerEntry(n)
	op := platform.Operation{
		Scope:         "meter:ledger",
		Key:           fmt.Sprintf("row-%08d", n),
		PayloadDigest: fmt.Sprintf("d-%d", n),
	}
	_, err := r.s.CommitState(context.Background(), op, func(st *store.State, _ platform.Tx) (platform.Result, error) {
		st.Ledger = append(st.Ledger, l)
		return platform.Result{Status: 201, Body: json.RawMessage(fmt.Sprintf(`{"seq":%d}`, n))}, nil
	})
	return err
}

// measure wraps a commit workload with journal/compaction instrumentation.
type commitFn func() error

func (r *runner) measure(name string, requests, commits int, businessPer float64, fn commitFn) *scenario {
	sc := &scenario{name: name, commits: commits, requests: requests}
	if requests == 0 {
		requests = commits
		sc.requests = requests
	}
	sc.extra = map[string]string{}
	totalB, _, _ := dirBytes(r.root)
	sc.startDirB = totalB
	sc.businessB = int64(businessPer * float64(commits))
	prev := journalSize(r.root)
	start := time.Now()
	for i := 0; i < commits; i++ {
		t0 := time.Now()
		if err := fn(); err != nil {
			panic(fmt.Sprintf("%s: commit %d: %v", name, i, err))
		}
		sc.commitLatNS = append(sc.commitLatNS, time.Since(t0).Nanoseconds())
		cur := journalSize(r.root)
		if cur < prev {
			sc.compactions++
			sc.appendB = append(sc.appendB, cur) // journal replaced by baseline post-image
		} else {
			sc.appendB = append(sc.appendB, cur-prev)
		}
		prev = cur
	}
	sc.wall = time.Since(start)
	totalE, _, snap := dirBytes(r.root)
	sc.endDirB = totalE
	sc.endSnapB = snap
	return sc
}

// measureGrouped is like measure but also times each request (group of k commits).
func (r *runner) measureGrouped(name string, requests, k int, businessPerCommit float64, fn func(req, chunk int) error) *scenario {
	sc := &scenario{name: name, requests: requests, commits: requests * k}
	totalB, _, _ := dirBytes(r.root)
	sc.startDirB = totalB
	sc.extra = map[string]string{}
	prev := journalSize(r.root)
	start := time.Now()
	for i := 0; i < requests; i++ {
		rt0 := time.Now()
		for c := 0; c < k; c++ {
			t0 := time.Now()
			if err := fn(i, c); err != nil {
				panic(fmt.Sprintf("%s: req %d chunk %d: %v", name, i, c, err))
			}
			sc.commitLatNS = append(sc.commitLatNS, time.Since(t0).Nanoseconds())
			cur := journalSize(r.root)
			if cur < prev {
				sc.compactions++
				sc.appendB = append(sc.appendB, cur)
			} else {
				sc.appendB = append(sc.appendB, cur-prev)
			}
			prev = cur
		}
		sc.requestNS = append(sc.requestNS, time.Since(rt0).Nanoseconds())
	}
	sc.wall = time.Since(start)
	sc.commits = requests * k
	sc.businessB = int64(businessPerCommit * float64(sc.commits))
	totalE, _, snap := dirBytes(r.root)
	sc.endDirB = totalE
	sc.endSnapB = snap
	return sc
}

// ---- report ----

func (r *runner) report(sc *scenario, out io.Writer) {
	cl := cloneSorted(sc.commitLatNS)
	rl := cloneSorted(sc.requestNS)
	ap := cloneSorted(sc.appendB)
	throughput := float64(sc.commits) / sc.wall.Seconds()
	reqThroughput := float64(sc.requests) / sc.wall.Seconds()
	var cumAppend int64
	for _, b := range sc.appendB {
		cumAppend += b
	}
	medAppend := median(ap)
	avgBusiness := float64(sc.businessB) / float64(max(len(sc.appendB), 1))
	writeAmp := 0.0
	cumAmp := 0.0
	if avgBusiness > 0 {
		writeAmp = medAppend / avgBusiness
	}
	if sc.businessB > 0 {
		cumAmp = float64(cumAppend) / float64(sc.businessB)
	}

	line := func(k, v string) { fmt.Fprintf(out, "| %s | %s |\n", k, v) }
	fmt.Fprintf(out, "\n### %s\n\n", sc.name)
	line("commits / requests", fmt.Sprintf("%d / %d", sc.commits, sc.requests))
	line("wall", sc.wall.Round(time.Millisecond).String())
	line("throughput", fmt.Sprintf("%.1f commit/s · %.1f req/s", throughput, reqThroughput))
	line("commit latency p50/p95/p99/max", fmt.Sprintf("%.2f / %.2f / %.2f / %.2f ms",
		ms(percentile(cl, 50)), ms(percentile(cl, 95)), ms(percentile(cl, 99)), ms(percentile(cl, 100))))
	if len(rl) > 0 {
		line("request latency p50/p95/p99/max", fmt.Sprintf("%.2f / %.2f / %.2f / %.2f ms",
			ms(percentile(rl, 50)), ms(percentile(rl, 95)), ms(percentile(rl, 99)), ms(percentile(rl, 100))))
	}
	line("journal append B/commit (median)", strconv.FormatInt(int64(medAppend), 10))
	line("business delta B/commit (avg)", strconv.FormatInt(sc.businessB/int64(max(len(sc.appendB), 1)), 10))
	line("write amplification (median append / delta)", fmt.Sprintf("%.1f×", writeAmp))
	line("write amplification (cumulative / delta)", fmt.Sprintf("%.1f×", cumAmp))
	line("journal bytes written (total)", strconv.FormatInt(cumAppend, 10))
	line("write bytes / request (journal)", strconv.FormatInt(cumAppend/int64(max(sc.requests, 1)), 10))
	line("compactions", strconv.Itoa(sc.compactions))
	line("est. fsyncs (3/commit + ~7/compaction)", strconv.Itoa(3*sc.commits+7*sc.compactions))
	line("dir bytes start → end", fmt.Sprintf("%d → %d", sc.startDirB, sc.endDirB))
	line("snapshot bytes (end)", strconv.FormatInt(sc.endSnapB, 10))
	for k, v := range sc.extra {
		line(k, v)
	}
	fmt.Fprintf(out, "\n")
}

func main() {
	runFlag := flag.String("run", "all", "comma list: all | prep | a1 | a2 | a3 | b1 | b2 | conc | checkpoint | replay")
	outFlag := flag.String("out", "", "write markdown report to this file (streamed, also echoed to stdout)")
	fullFlag := flag.Int("full", 6000, "chunky records to bulk-load for the full-state prep")
	fullReqs := flag.Int("fullreqs", 400, "requests for the full-state A1 continuous metering run")
	flag.Parse()

	var out io.Writer = os.Stdout
	var outFile *os.File
	if *outFlag != "" {
		if err := os.Remove(*outFlag); err != nil && !os.IsNotExist(err) {
			panic(err)
		}
		f, err := os.OpenFile(*outFlag, os.O_CREATE|os.O_WRONLY, 0644)
		if err != nil {
			panic(err)
		}
		outFile = f
		out = io.MultiWriter(os.Stdout, f)
	}
	now := time.Now()
	fmt.Fprintf(out, "# M3 写路径性能预检原始测量\n\n")
	fmt.Fprintf(out, "run: %s · %s/%s · Go %s · store default compaction 4 MiB\n\n",
		now.Format("2006-01-02 15:04:05"), runtime.GOOS, runtime.GOARCH, runtime.Version())
	fmt.Fprintf(out, "env note: `%s`\n", envNote())

	want := map[string]bool{}
	for _, s := range strings.Split(*runFlag, ",") {
		want[strings.TrimSpace(s)] = true
	}
	all := want["all"]
	has := func(k string) bool { return all || want[k] }

	// ---- business delta sizes (fixed) ----
	ueB := marshalLen(usageEvent(1))
	leB := marshalLen(ledgerEntry(1))
	sdB := marshalLen(supplyDemand(1))
	fmt.Fprintf(out, "business delta sizes: UsageEvent=%dB · LedgerEntry=%dB · SupplyDemand=%dB\n\n", ueB, leB, sdB)

	// ---- prep seed ----
	if has("prep") || all {
		r, err := newRunner("seed")
		if err != nil {
			panic(err)
		}
		total, j, snap := dirBytes(r.root)
		fmt.Fprintf(out, "### prep-seed\n\n| seed dir B | journal B | snapshot B |\n|---|---|---|\n| %d | %d | %d |\n\n", total, j, snap)
		r.close()
	}

	// ---- prep full ----
	if has("prep") || all {
		r, err := newRunner("full")
		if err != nil {
			panic(err)
		}
		n := *fullFlag
		_, err = r.s.CommitM2(context.Background(), platform.Operation{}, func(st *domain.M2State, _ platform.Tx) (platform.Result, error) {
			sd := make([]domain.SupplyDemand, 0, n)
			for i := 0; i < n; i++ {
				sd = append(sd, supplyDemand(i))
			}
			st.SupplyDemands = append(st.SupplyDemands, sd...)
			return platform.Result{Status: 200}, nil
		})
		if err != nil {
			panic(err)
		}
		total, j, snap := dirBytes(r.root)
		fmt.Fprintf(out, "### prep-full (bulk %d SupplyDemand records, 1 commit)\n\n| seed dir B | journal B | snapshot B |\n|---|---|---|\n| %d | %d | %d |\n\n", n, total, j, snap)
		r.close()
	}

	// ---- A1: continuous metering, 1 keyed commit per request ----
	if has("a1") || all {
		for _, reqs := range []int{1000, 5000, 10000} {
			r, err := newRunner(fmt.Sprintf("a1-%d", reqs))
			if err != nil {
				panic(err)
			}
			sc := r.measure(fmt.Sprintf("A1 continuous metering (seed) — 1 keyed UsageEvent commit/request × %d", reqs), reqs, reqs, float64(ueB), func() error {
				return r.keyedUsage(cnt())
			})
			r.report(sc, out)
			r.close()
		}
		// full-state variant
		r, err := newRunner("a1full")
		if err != nil {
			panic(err)
		}
		if _, err = r.s.CommitM2(context.Background(), platform.Operation{}, func(st *domain.M2State, _ platform.Tx) (platform.Result, error) {
			n := *fullFlag
			sd := make([]domain.SupplyDemand, 0, n)
			for i := 0; i < n; i++ {
				sd = append(sd, supplyDemand(i))
			}
			st.SupplyDemands = append(st.SupplyDemands, sd...)
			return platform.Result{Status: 200}, nil
		}); err != nil {
			panic(err)
		}
		sc := r.measure(fmt.Sprintf("A1 continuous metering (full ~multi-MB state) — 1 keyed commit/request × %d", *fullReqs), *fullReqs, *fullReqs, float64(ueB), func() error {
			return r.keyedUsage(cnt())
		})
		r.report(sc, out)
		r.close()
	}

	// ---- A2: 3 keyed commits per request (reserve + usage settle + charge) ----
	if has("a2") || all {
		reqs := 1000
		r, err := newRunner("a2")
		if err != nil {
			panic(err)
		}
		k := 3
		sc := r.measureGrouped("A2 continuous metering — 3 keyed commits/request (受理预占 + usage 结算 + charge 结算) × 1000", reqs, k, float64(ueB), func(req, chunk int) error {
			n := req*k + chunk
			return r.keyedUsage(n)
		})
		r.report(sc, out)
		r.close()
	}

	// ---- A3: streaming / unknown usage — 5 unkeyed commits per request ----
	if has("a3") || all {
		reqs := 1000
		r, err := newRunner("a3")
		if err != nil {
			panic(err)
		}
		k := 5
		sc := r.measureGrouped("A3 streaming — 5 unkeyed UsageEvent commits/request (分片/未知用量) × 1000", reqs, k, float64(ueB), func(req, chunk int) error {
			return r.unkeyedUsage(req*k + chunk)
		})
		r.report(sc, out)
		r.close()
	}

	// ---- B1: batch metering per-row commit ----
	if has("b1") || all {
		for _, rows := range []int{1000, 5000} {
			r, err := newRunner(fmt.Sprintf("b1-%d", rows))
			if err != nil {
				panic(err)
			}
			sc := r.measure(fmt.Sprintf("B1 batch metering — per-row keyed LedgerEntry commit × %d (100-row batches, committed one row at a time)", rows), rows, rows, float64(leB), func() error {
				return r.keyedLedger(cnt())
			})
			r.report(sc, out)
			r.close()
		}
	}

	// ---- B2: batch metering merged commit (100 rows per commit) ----
	if has("b2") || all {
		for _, rows := range []int{1000, 5000} {
			r, err := newRunner(fmt.Sprintf("b2-%d", rows))
			if err != nil {
				panic(err)
			}
			batch := 100
			commits := rows / batch
			sc := r.measure(fmt.Sprintf("B2 batch metering — merged commit, %d rows/commit × %d (%d total rows)", batch, commits, rows), rows, commits, float64(leB)*float64(batch), func() error {
				base := cnt() * batch
				op := platform.Operation{
					Scope:         "meter:ledger",
					Key:           fmt.Sprintf("batch-%08d", base/batch),
					PayloadDigest: fmt.Sprintf("d-%d", base/batch),
				}
				_, err := r.s.CommitState(context.Background(), op, func(st *store.State, _ platform.Tx) (platform.Result, error) {
					for j := 0; j < batch; j++ {
						st.Ledger = append(st.Ledger, ledgerEntry(base+j))
					}
					return platform.Result{Status: 201, Body: json.RawMessage(fmt.Sprintf(`{"rows":%d}`, batch))}, nil
				})
				return err
			})
			r.report(sc, out)
			r.close()
		}
	}

	// ---- concurrency: 8 goroutines, single-writer queue ----
	if has("conc") || all {
		reqs := 2000
		g := 8
		r, err := newRunner("conc")
		if err != nil {
			panic(err)
		}
		per := reqs / g
		var wg sync.WaitGroup
		var mu sync.Mutex
		totalB, _, _ := dirBytes(r.root)
		var allLat []int64
		var compactions int
		prev := journalSize(r.root)
		start := time.Now()
		for w := 0; w < g; w++ {
			wg.Add(1)
			go func(w int) {
				defer wg.Done()
				for i := 0; i < per; i++ {
					t0 := time.Now()
					if err := r.keyedUsage(w*per + i); err != nil {
						panic(err)
					}
					mu.Lock()
					allLat = append(allLat, time.Since(t0).Nanoseconds())
					cur := journalSize(r.root)
					if cur < prev {
						compactions++
					}
					prev = cur
					mu.Unlock()
				}
			}(w)
		}
		wg.Wait()
		wall := time.Since(start)
		totalE, _, snap := dirBytes(r.root)
		cl := cloneSorted(allLat)
		fmt.Fprintf(out, "\n### conc — 8 goroutines × %d = %d keyed commits (single-writer queue)\n\n", per, reqs)
		fmt.Fprintf(out, "| throughput | commit p50/p95/p99/max | compactions | dir B start→end | snapshot B |\n|---|---|---|---|---|---|\n")
		fmt.Fprintf(out, "| %.1f commit/s | %.2f / %.2f / %.2f / %.2f ms | %d | %d→%d | %d |\n\n",
			float64(reqs)/wall.Seconds(), ms(percentile(cl, 50)), ms(percentile(cl, 95)), ms(percentile(cl, 99)), ms(percentile(cl, 100)),
			compactions, totalB, totalE, snap)
		r.close()
	}

	// ---- checkpoint cost ----
	if has("checkpoint") || all {
		for _, tag := range []string{"seed", "full"} {
			r, err := newRunner(tag)
			if err != nil {
				panic(err)
			}
			if tag == "full" {
				if _, err = r.s.CommitM2(context.Background(), platform.Operation{}, func(st *domain.M2State, _ platform.Tx) (platform.Result, error) {
					n := *fullFlag
					sd := make([]domain.SupplyDemand, 0, n)
					for i := 0; i < n; i++ {
						sd = append(sd, supplyDemand(i))
					}
					st.SupplyDemands = append(st.SupplyDemands, sd...)
					return platform.Result{Status: 200}, nil
				}); err != nil {
					panic(err)
				}
			}
			t0 := time.Now()
			if err := r.s.Checkpoint(); err != nil {
				panic(err)
			}
			ck := time.Since(t0)
			_, j, snap := dirBytes(r.root)
			fmt.Fprintf(out, "### checkpoint (%s) — full snapshot write + fsync + rename\n\n| latency | journal B | snapshot B |\n|---|---|---|\n| %s | %d | %d |\n\n", tag, ck.Round(time.Microsecond), j, snap)
			r.close()
		}
	}

	// ---- idempotent replay cost (receipt scan) ----
	if has("replay") || all {
		r, err := newRunner("replay")
		if err != nil {
			panic(err)
		}
		fmt.Fprintf(out, "\n### replay — idempotent keyed replay latency (linear receipt scan)\n\n")
		fmt.Fprintf(out, "| receipts present | replay p50/p95/max (N=200) |\n|---|---|---|\n")
		rec := 0 // locally tracked committed receipt count
		for _, target := range []int{0, 1000, 2000} {
			for rec < target {
				if err := r.keyedUsage(rec); err != nil {
					panic(err)
				}
				rec++
			}
			var lats []int64
			for rep := 0; rep < 200; rep++ {
				n := target - 1
				if n < 0 {
					n = 0
				}
				op := platform.Operation{Scope: "meter:usage", Key: fmt.Sprintf("req-%08d", n), PayloadDigest: fmt.Sprintf("d-%d", n)}
				t0 := time.Now()
				_, err := r.s.CommitState(context.Background(), op, func(st *store.State, _ platform.Tx) (platform.Result, error) {
					return platform.Result{Status: 201}, nil
				})
				if err != nil {
					panic(err)
				}
				lats = append(lats, time.Since(t0).Nanoseconds())
			}
			cl := cloneSorted(lats)
			fmt.Fprintf(out, "| %d | %.3f / %.3f / %.3f ms |\n", rec, ms(percentile(cl, 50)), ms(percentile(cl, 95)), ms(percentile(cl, 100)))
		}
		fmt.Fprintf(out, "\n")
		r.close()
	}

	if outFile != nil {
		if err := outFile.Sync(); err != nil {
			panic(err)
		}
		if err := outFile.Close(); err != nil {
			panic(err)
		}
		fmt.Fprintf(os.Stderr, "\nreport written to %s\n", *outFlag)
	}
}

// ---- tiny helpers ----

var net = 0

// cnt returns a monotonic counter shared across the single-threaded runs.
func cnt() int { net++; return net }

func envNote() string {
	hn, _ := os.Hostname()
	return fmt.Sprintf("host=%s · cpus=%d · GOMAXPROCS=%d", hn, runtime.NumCPU(), runtime.GOMAXPROCS(0))
}
