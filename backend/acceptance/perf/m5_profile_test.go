//go:build m3 && !race

package perf

import (
	"os"
	"strconv"
	"testing"
)

// TestM5Profile is a small, profile-friendly driver of the /v1 phased chain used
// to collect CPU/alloc profiles (M5 latency optimization). Run with:
//
//	cd backend && go test -tags=m3 -count=1 ./acceptance/perf -run TestM5Profile -v \
//	  -cpuprofile=/tmp/m5.cpu.prof -memprofile=/tmp/m5.mem.prof -blockprofile=/tmp/m5.block.prof
//
// TF_M5_N sets the request count (default 100); TF_M5_CONC sets concurrency (default 1).
func TestM5Profile(t *testing.T) {
	n := 100
	if v := os.Getenv("TF_M5_N"); v != "" {
		if x, err := strconv.Atoi(v); err == nil && x > 0 {
			n = x
		}
	}
	conc := 1
	if v := os.Getenv("TF_M5_CONC"); v != "" {
		if x, err := strconv.Atoi(v); err == nil && x > 0 {
			conc = x
		}
	}
	_, h, _, _ := newM5Gateway(t, 0)
	lats, wall := runChain(h, m5RawKey, n, false, conc)
	logSeries(t, "profile", lats, wall)
	t.Logf("m5 throughput=%.1f req/s", float64(n)/wall.Seconds())
}
