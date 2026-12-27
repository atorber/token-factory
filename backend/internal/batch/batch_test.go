package batch

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

type fakeAuthz struct {
	tenantOf func(subject string) string
}

func (f fakeAuthz) Authorize(_ context.Context, subject, action string, scope domain.Scope, _ []string) error {
	if f.tenantOf == nil {
		return nil
	}
	t := f.tenantOf(subject)
	if t == "" {
		return nil
	}
	if scope.TenantID != "" && scope.TenantID != t {
		return errors.New("forbidden")
	}
	return nil
}

func openBatch(t *testing.T, opts ...Option) (*Service, *store.Store) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := New(st, fakeAuthz{}, nil, opts...)
	return svc, st
}

type runnerFn func(in RowInput) (RowOutput, error)

func (f runnerFn) RunRow(ctx context.Context, in RowInput) (RowOutput, error) { return f(in) }

func submit3(t *testing.T, svc *Service) string {
	id, err := svc.Submit(context.Background(), platform.BatchSubmitInput{TenantID: "t-a", ProjectID: "proj-a", InputFileRef: `["k1","k2","k3"]`})
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	return id
}

func TestT12ResumeAndRetryFailedRows(t *testing.T) {
	runCount := map[int]int{}
	svc, st := openBatch(t, WithRowRunner(runnerFn(func(in RowInput) (RowOutput, error) {
		runCount[in.Row.RowNo]++
		if in.Row.RowNo == 2 && in.Row.RetryCount == 0 {
			return RowOutput{Error: "boom"}, nil
		}
		return MockRowRunner{}.RunRow(context.Background(), in)
	})))

	id := submit3(t, svc)
	if err := svc.Run(context.Background(), id); err != nil {
		t.Fatalf("run: %v", err)
	}

	// first run: row2 failed → partialFailed; rows 1,3 succeeded.
	var st1 domain.M3State
	st.ReadM3(func(m domain.M3State) { st1 = m })
	if taskStatus(t, svc, id) != taskPartialFailed {
		t.Fatalf("status=%s, want partialFailed", taskStatus(t, svc, id))
	}

	if err := svc.RetryFailed(context.Background(), id, "usr-a", "重试失败行"); err != nil {
		t.Fatalf("retry: %v", err)
	}
	if err := svc.Run(context.Background(), id); err != nil {
		t.Fatalf("run2: %v", err)
	}

	if taskStatus(t, svc, id) != taskCompleted {
		t.Fatalf("status=%s, want completed", taskStatus(t, svc, id))
	}
	// 成功行不重复生产：rows 1,3 只执行一次；row2 两次（retryCount=1）。
	if runCount[1] != 1 || runCount[3] != 1 || runCount[2] != 2 {
		t.Fatalf("run counts = %+v, want {1:1,2:2,3:1}", runCount)
	}
	st.ReadM3(func(m domain.M3State) { st1 = m })
	if len(st1.Charges) != 3 {
		t.Fatalf("charges=%d, want 3 (完成行费用保留)", len(st1.Charges))
	}
	for _, r := range st1.BatchRows {
		if r.RowNo == 2 && (r.RetryCount != 1 || r.Status != rowSucceeded) {
			t.Fatalf("row2 = %+v, want retried then succeeded", r)
		}
	}
}

func TestT12CancelRemainingKeepsCompletedCharges(t *testing.T) {
	svc, st := openBatch(t, WithRowRunner(runnerFn(func(in RowInput) (RowOutput, error) {
		if in.Row.RowNo == 2 {
			return RowOutput{}, ErrCancel
		}
		return MockRowRunner{}.RunRow(context.Background(), in)
	})))

	id := submit3(t, svc)
	if err := svc.Run(context.Background(), id); err != nil {
		t.Fatalf("run: %v", err)
	}
	if taskStatus(t, svc, id) != taskCancelled {
		t.Fatalf("status=%s, want cancelled", taskStatus(t, svc, id))
	}
	var st1 domain.M3State
	st.ReadM3(func(m domain.M3State) { st1 = m })
	var ok1, canc2, canc3 bool
	for _, r := range st1.BatchRows {
		switch r.RowNo {
		case 1:
			ok1 = r.Status == rowSucceeded
		case 2, 3:
			if r.Status == rowCancelled {
				if r.RowNo == 2 {
					canc2 = true
				} else {
					canc3 = true
				}
			}
		}
	}
	if !ok1 || !canc2 || !canc3 {
		t.Fatalf("rows not as expected: ok1=%v canc2=%v canc3=%v rows=%+v", ok1, canc2, canc3, st1.BatchRows)
	}
	if len(st1.Charges) != 1 {
		t.Fatalf("charges=%d, want 1 (仅完成行 row1 费用保留)", len(st1.Charges))
	}
}

func TestT12DownloadPermissionCrossTenantDenied(t *testing.T) {
	svc, st := openBatch(t, WithRowRunner(MockRowRunner{}))
	id := submitXL(t, svc, "t-a", "proj-a")
	if err := svc.Run(context.Background(), id); err != nil {
		t.Fatalf("run: %v", err)
	}

	svc.authz = fakeAuthz{tenantOf: func(s string) string {
		if s == "usr-a" {
			return "t-a"
		}
		return "t-b"
	}}
	svc.subject = func(r *http.Request) (string, bool) { return r.Header.Get("X-Subject"), true }
	mux := http.NewServeMux()
	svc.Register(mux)

	// 同租户可下载
	req := httptest.NewRequest(http.MethodGet, "/api/v2/batches/"+id+"/output", nil)
	req.Header.Set("X-Subject", "usr-a")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("same-tenant code=%d body=%s", rec.Code, rec.Body.String())
	}

	// 跨租户拒绝
	req2 := httptest.NewRequest(http.MethodGet, "/api/v2/batches/"+id+"/output", nil)
	req2.Header.Set("X-Subject", "usr-b")
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant code=%d body=%s, want 403", rec2.Code, rec2.Body.String())
	}
	_ = st
}

func TestT12IdempotentSubmit(t *testing.T) {
	svc, st := openBatch(t, WithRowRunner(MockRowRunner{}))
	id1 := submit3(t, svc)
	id2, _ := svc.Submit(context.Background(), platform.BatchSubmitInput{TenantID: "t-a", ProjectID: "proj-a", InputFileRef: `["k1","k2","k3"]`})
	if id1 != id2 {
		t.Fatalf("idempotent submit mismatch: %q != %q", id1, id2)
	}
	var n int
	st.ReadM3(func(m domain.M3State) { n = len(m.BatchTasks) })
	if n != 1 {
		t.Fatalf("batch tasks=%d, want 1", n)
	}
}

func taskStatus(t *testing.T, svc *Service, id string) string {
	t.Helper()
	var s string
	svc.db.ReadM3(func(m domain.M3State) {
		for _, x := range m.BatchTasks {
			if x.ID == id {
				s = x.Status
			}
		}
	})
	return s
}

func submitXL(t *testing.T, svc *Service, tenant, project string) string {
	id, err := svc.Submit(context.Background(), platform.BatchSubmitInput{TenantID: tenant, ProjectID: project, InputFileRef: `["k1"]`})
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	return id
}
