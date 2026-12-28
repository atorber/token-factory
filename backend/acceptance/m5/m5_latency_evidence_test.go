//go:build m5

package m5

import (
	"os"
	"strings"
	"testing"
)

// TestM5LatencyEvidenceConsistency verifies the M5-P latency evidence and test
// source agree with each other and with the preserved M3 end-to-end baseline:
// the 241.6ms original observation is kept untouched, the 50ms gateway-added
// conclusion is reported separately as NOT met, and the measurement separates
// upstream delay / end-to-end / gateway-added latency across single-flight,
// streaming, concurrency 8/32 and batch-row paths.
func TestM5LatencyEvidenceConsistency(t *testing.T) {
	report, err := os.ReadFile("../../../docs/v2/evidence/M5-latency.md")
	if err != nil {
		t.Fatalf("read M5-latency.md: %v", err)
	}
	r := string(report)
	for _, want := range []string{
		"241.6ms", // preserved M3 end-to-end observation
		"不重跑改写",   // not rewritten
		"网关附加延迟 P95 ≤ 50ms 目标未达标", // separate 50ms verdict
		"p50 217ms / p95 465ms / p99 607ms",
		"115.0 / 206.8 / 306.0",
		"1777 / 4825 / 5400",
		"6976 / 20999 / 21309",
		"32.1ms",
		"上游耗时",
		"端到端",
		"网关附加延迟",
	} {
		if !strings.Contains(r, want) {
			t.Fatalf("M5-latency.md missing %q", want)
		}
	}
	// The M3 integration evidence must still contain the original 241.6ms record.
	m3ev, err := os.ReadFile("../../../docs/v2/evidence/M3-integration.md")
	if err != nil {
		t.Fatalf("read M3-integration.md: %v", err)
	}
	if !strings.Contains(string(m3ev), "241.6ms") {
		t.Fatal("M3-integration.md must preserve the original 241.6ms end-to-end record")
	}

	// The perf test source measures all separated series and stays non-race.
	perfSrc, err := os.ReadFile("../perf/m5_latency_test.go")
	if err != nil {
		t.Fatalf("read m5_latency_test.go: %v", err)
	}
	ps := string(perfSrc)
	for _, want := range []string{
		"//go:build m3 && !race",
		"TestM5Latency",
		"upstream-0ms",
		"upstream-50ms",
		"upstream-200ms",
		"chain-nonstream-delay0-single",
		"chain-stream-delay0-single",
		"chain-nonstream-conc",
		"batch-row-commit",
		"DelayMs",
		"gateway-added",
		"nChain      = 500",
		"nConc       = 800",
	} {
		if !strings.Contains(ps, want) {
			t.Fatalf("m5_latency_test.go missing %q", want)
		}
	}
	// The perf test lives under m3 && !race and writes only TempDir.
	if !strings.Contains(ps, "t.TempDir()") {
		t.Fatal("m5_latency_test.go must isolate data in t.TempDir()")
	}

	// M5 latency optimization evidence (main 10918b7): the optimization report
	// and integration re-measurement are separate from the preserved M5-P doc;
	// they must keep the 50ms target verdict as NOT met and preserve 241.6ms.
	opt, err := os.ReadFile("../../../docs/v2/evidence/M5-latency-opt.md")
	if err != nil {
		t.Fatalf("read M5-latency-opt.md: %v", err)
	}
	os_ := string(opt)
	for _, want := range []string{
		"241.6ms", "保留不改写",
		"50ms 附加延迟目标仍未达标",
		"p50 88.0 / p95 260.8 / p99 324.7ms",
		"p50 45.0 / p95 70.9 / p99 135.0ms",
		"p95 3.006s", "p95 11.138s", "p95 9.16",
		"p50 217 / p95 465 / p99 607",
	} {
		if !strings.Contains(os_, want) {
			t.Fatalf("M5-latency-opt.md missing %q", want)
		}
	}
	// The original M5-P evidence document stays unchanged (新证据不覆盖旧数据).
	if !strings.Contains(r, "p50 217ms / p95 465ms / p99 607ms") {
		t.Fatal("M5-latency.md original numbers must be preserved")
	}
	integ, err := os.ReadFile("../../../docs/v2/evidence/M5-integration.md")
	if err != nil {
		t.Fatalf("read M5-integration.md: %v", err)
	}
	is := string(integ)
	for _, want := range []string{
		"241.6ms", "50ms 附加延迟结论", "仍未达标",
		"p50 88.0 / p95 260.8 / p99 324.7ms",
		"p95 3.006s", "p95 11.138s", "p95 9.16",
	} {
		if !strings.Contains(is, want) {
			t.Fatalf("M5-integration.md missing %q", want)
		}
	}
}
