package store

import (
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"

	"token-factory/internal/platform"
)

// go test ./internal/store -run '^$' -bench BenchmarkJournal -benchtime=1x -count=1
// Fixed-size workload: seed plus N single-field legacy mutations, no new indexes.
// Cold Store instance, OS page cache left intact. Retained heap is process-wide.
func BenchmarkJournal(b *testing.B) {
	for _, count := range []int{100, 1000} {
		b.Run(strconv.Itoa(count), func(b *testing.B) {
			for i := 0; i < b.N; i++ {
				path := filepath.Join(b.TempDir(), "state.json")
				s, err := New(path)
				if err != nil {
					b.Fatal(err)
				}
				size := func(name string) int64 {
					info, err := os.Stat(s.path(name))
					if err != nil {
						b.Fatal(err)
					}
					return info.Size()
				}
				initial := size(platform.JournalFile)
				for n := 1; n <= count; n++ {
					if err = s.Mutate(func(st *State) error { st.APIKeys[0].UsedTokens = int64(n); return nil }); err != nil {
						b.Fatal(err)
					}
				}
				b.ReportMetric(float64(size(platform.JournalFile)), "log-B")
				b.ReportMetric(float64(size(platform.JournalFile)-initial)/float64(count), "B/commit")
				if err = s.Close(); err != nil {
					b.Fatal(err)
				}
				runtime.GC()
				start := time.Now()
				s, err = New(path)
				if err != nil {
					b.Fatal(err)
				}
				b.ReportMetric(float64(time.Since(start).Microseconds())/1000, "reopen-ms")
				runtime.GC()
				var m runtime.MemStats
				runtime.ReadMemStats(&m)
				b.ReportMetric(float64(m.HeapAlloc), "live-heap-B")
				if err = s.Checkpoint(); err != nil {
					b.Fatal(err)
				}
				b.ReportMetric(float64(size(platform.SnapshotFile)), "snapshot-B")
				if s.current().APIKeys[0].UsedTokens != int64(count) {
					b.Fatal("lost update")
				}
				if err = s.Close(); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
