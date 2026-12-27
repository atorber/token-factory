package commerce_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/commerce"
	"token-factory/internal/domain"
	"token-factory/internal/identity"
	"token-factory/internal/platform"
	"token-factory/internal/store"
)

// ---- test harness ----

const (
	subjectSales    = "sales-1"
	subjectCommerce = "com-1"
	deptMain        = "dept-main"
)

type fakeLocker struct {
	mu           sync.Mutex
	inputCap     int64
	outputCap    int64
	reserveCalls int
	releaseCalls int
	gotM1        bool
	m1           domain.M1State
}

const fakeLine = "line-shared"

func fakeLedgerID(ws, we string) string { return fmt.Sprintf("led-%s-%s-%s", fakeLine, ws, we) }

func fakeFindLedger(st *domain.M2State, lineID, ws, we string) (int, bool) {
	for i := range st.CapacityLedgers {
		l := st.CapacityLedgers[i]
		if l.LineID == lineID && l.WindowStart == ws && l.WindowEnd == we {
			return i, true
		}
	}
	return -1, false
}

func fakeFindLedgerByID(st *domain.M2State, id string) (int, bool) {
	for i := range st.CapacityLedgers {
		if st.CapacityLedgers[i].ID == id {
			return i, true
		}
	}
	return -1, false
}

func (f *fakeLocker) Reserve(_ context.Context, st *domain.M2State, m1 domain.M1State, actorID, _, traceID string, now time.Time, reqs []platform.CapacityRequest) ([]domain.Reservation, *platform.CapacityConflict, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reserveCalls++
	f.m1 = m1
	f.gotM1 = m1.Offers != nil && len(m1.Offers) > 0

	// Aggregate currently-locked vectors per window (released reservations do
	// not consume), plus the requests already accepted in this call.
	used := map[string]platform.CapacityVector{}
	for _, r := range st.Reservations {
		if r.Status == "released" {
			continue
		}
		k := r.WindowStart + "|" + r.WindowEnd
		v := used[k]
		v.InputTps += r.LockedInputTps
		v.OutputTps += r.LockedOutputTps
		used[k] = v
	}
	var pending []platform.CapacityRequest
	for _, req := range reqs {
		k := req.WindowStart + "|" + req.WindowEnd
		v := used[k]
		for _, p := range pending {
			if p.WindowStart+"|"+p.WindowEnd == k {
				v.InputTps += p.InputTps
				v.OutputTps += p.OutputTps
			}
		}
		if req.InputTps > f.inputCap-v.InputTps || req.OutputTps > f.outputCap-v.OutputTps {
			avail := platform.CapacityVector{InputTps: f.inputCap - v.InputTps, OutputTps: f.outputCap - v.OutputTps}
			short := platform.CapacityVector{InputTps: req.InputTps - avail.InputTps, OutputTps: req.OutputTps - avail.OutputTps}
			if short.InputTps < 0 {
				short.InputTps = 0
			}
			if short.OutputTps < 0 {
				short.OutputTps = 0
			}
			return nil, &platform.CapacityConflict{
				Start:     req.WindowStart,
				End:       req.WindowEnd,
				Required:  platform.CapacityVector{InputTps: req.InputTps, OutputTps: req.OutputTps},
				Available: avail,
				Shortfall: short,
			}, nil
		}
		pending = append(pending, req)
	}

	// Success: atomically write reservations + slices + ledgers into the M2 copy,
	// mirroring planning's stable ledger-id and version-bump semantics so the
	// capacity event streams stay continuous across Reserve/Release/Reserve.
	nowStr := now.UTC().Format(time.RFC3339)
	out := make([]domain.Reservation, 0, len(pending))
	for i, req := range pending {
		resID := fmt.Sprintf("res-%d", f.reserveCalls*100+i)
		sliceID := fmt.Sprintf("slice-%d", f.reserveCalls*100+i)
		ledgerID := fakeLedgerID(req.WindowStart, req.WindowEnd)
		if li, ok := fakeFindLedger(st, fakeLine, req.WindowStart, req.WindowEnd); ok {
			l := &st.CapacityLedgers[li]
			l.ReservedInputTps += req.InputTps
			l.ReservedOutputTps += req.OutputTps
			l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
			l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
			l.Version++
			l.UpdatedAt = nowStr
			l.ActorID = actorID
		} else {
			st.CapacityLedgers = append(st.CapacityLedgers, domain.CapacityLedger{
				Metadata:           domain.Metadata{ID: ledgerID, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: nowStr, UpdatedAt: nowStr, ActorID: actorID},
				LineID:             fakeLine,
				WindowStart:        req.WindowStart,
				WindowEnd:          req.WindowEnd,
				CertifiedInputTps:  f.inputCap,
				RedundantInputTps:  0,
				CommittedInputTps:  f.inputCap,
				ReservedInputTps:   req.InputTps,
				CertifiedOutputTps: f.outputCap,
				CommittedOutputTps: f.outputCap,
				ReservedOutputTps:  req.OutputTps,
				SurplusInputTps:    f.inputCap - req.InputTps,
				SurplusOutputTps:   f.outputCap - req.OutputTps,
				Version:            1,
			})
		}
		st.CapacitySlices = append(st.CapacitySlices, domain.CapacitySlice{
			Metadata:    domain.Metadata{ID: sliceID, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: nowStr, UpdatedAt: nowStr, ActorID: actorID},
			LedgerID:    ledgerID,
			LineID:      fakeLine,
			WindowStart: req.WindowStart,
			WindowEnd:   req.WindowEnd,
			InputTps:    req.InputTps,
			OutputTps:   req.OutputTps,
			State:       "locked",
			Version:     1,
		})
		res := domain.Reservation{
			Metadata:        domain.Metadata{ID: resID, FactoryID: domain.DefaultFactoryID, Revision: 1, CreatedAt: nowStr, UpdatedAt: nowStr, ActorID: actorID},
			ContractID:      req.ContractID,
			ServiceItemID:   req.ServiceItemID,
			WindowStart:     req.WindowStart,
			WindowEnd:       req.WindowEnd,
			LockedInputTps:  req.InputTps,
			LockedOutputTps: req.OutputTps,
			SliceIDs:        []string{sliceID},
			Version:         1,
			Status:          "locked",
		}
		st.Reservations = append(st.Reservations, res)
		out = append(out, res)
	}
	return out, nil, nil
}

func (f *fakeLocker) Release(_ context.Context, st *domain.M2State, contractID, actorID, _, traceID string, now time.Time) ([]domain.Reservation, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.releaseCalls++
	nowStr := now.UTC().Format(time.RFC3339)
	_ = traceID
	var freed []domain.Reservation
	for i := range st.Reservations {
		r := &st.Reservations[i]
		if r.ContractID != contractID || r.Status == "released" {
			continue
		}
		r.Status = "released"
		r.Version++
		r.UpdatedAt = nowStr
		r.ActorID = actorID
		for _, sid := range r.SliceIDs {
			for j := range st.CapacitySlices {
				sl := &st.CapacitySlices[j]
				if sl.ID != sid {
					continue
				}
				sl.State = "idle"
				sl.UpdatedAt = nowStr
				sl.ActorID = actorID
				if li, ok := fakeFindLedgerByID(st, sl.LedgerID); ok {
					l := &st.CapacityLedgers[li]
					l.ReservedInputTps -= sl.InputTps
					l.ReservedOutputTps -= sl.OutputTps
					l.SurplusInputTps = l.CommittedInputTps - l.ReservedInputTps
					l.SurplusOutputTps = l.CommittedOutputTps - l.ReservedOutputTps
					l.Version++
					l.UpdatedAt = nowStr
					l.ActorID = actorID
				}
			}
		}
		freed = append(freed, *r)
	}
	return freed, nil
}

// ---- harness construction ----

type harness struct {
	t      *testing.T
	st     *store.Store
	svc    *commerce.Service
	locker *fakeLocker
	mux    *http.ServeMux
	mu     sync.Mutex
	seq    int
}

func (h *harness) nextKey() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.seq++
	return fmt.Sprintf("ik-%d", h.seq)
}

var fixedClock = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

// grantAll records the whole-object action set for a subject against the store's
// identity state (factory-scoped, one shared department).
func seedIdentity(t *testing.T, st *store.Store, actions map[string][]string) {
	t.Helper()
	err := st.Mutate(func(s *store.State) error {
		now := fixedClock.Format(time.RFC3339)
		if s.Identity.Factory.ID == "" {
			s.Identity.Factory = domain.Factory{Metadata: domain.Metadata{ID: domain.DefaultFactoryID, Revision: 1, CreatedAt: now, UpdatedAt: now}, Name: "默认工厂"}
		}
		if len(s.Identity.Departments) == 0 {
			s.Identity.Departments = append(s.Identity.Departments, domain.Department{Metadata: domain.Metadata{ID: deptMain, Revision: 1, CreatedAt: now, UpdatedAt: now}, Name: "总部"})
		}
		for subject, acts := range actions {
			s.Identity.Members = append(s.Identity.Members, domain.Membership{
				Metadata:   domain.Metadata{ID: "mem-" + subject, Revision: 1, CreatedAt: now, UpdatedAt: now},
				Subject:    subject,
				Department: deptMain,
				Enabled:    true,
			})
			for _, a := range acts {
				s.Identity.Grants = append(s.Identity.Grants, domain.RoleGrant{
					Metadata:   domain.Metadata{ID: "gr-" + subject + "-" + a, Revision: 1, CreatedAt: now, UpdatedAt: now},
					Subject:    subject,
					Department: deptMain,
					Action:     a,
					Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID},
					Effect:     "allow",
				})
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("seed identity: %v", err)
	}
}

func newHarness(t *testing.T, capacity int64) *harness {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"), nil)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := auth.NewManager("test-secret")
	idSvc := identity.New(st, mgr, false)

	// sales: own customers only (no price.publish). commerce: cross-customer.
	seedIdentity(t, st, map[string][]string{
		subjectSales: {
			"customer.write", "customer.read",
			"opportunity.write", "opportunity.read",
			"requirement.write", "requirement.read",
			"quote.write", "quote.read",
			"contract.write", "contract.read", "contract.sign",
		},
		subjectCommerce: {
			"customer.write", "customer.read",
			"opportunity.write", "opportunity.read",
			"requirement.write", "requirement.read",
			"quote.write", "quote.read",
			"price.publish", "price.read",
			"contract.write", "contract.read", "contract.sign", "contract.activate",
			"project.manage", "entitlement.read",
		},
	})

	locker := &fakeLocker{inputCap: capacity, outputCap: capacity / 5}
	svc := commerce.New(st, idSvc,
		commerce.WithSubjectResolver(func(r *http.Request) (string, bool) {
			s := r.Header.Get("X-Subject")
			if s == "" {
				return "", false
			}
			return s, true
		}),
		commerce.WithCapacityLocker(locker),
		commerce.WithM1Store(st),
		commerce.WithClock(func() time.Time { return fixedClock }),
	)
	mux := http.NewServeMux()
	svc.Register(mux)
	return &harness{t: t, st: st, svc: svc, locker: locker, mux: mux}
}

func (h *harness) do(method, path, subject string, body any) *httptest.ResponseRecorder {
	h.t.Helper()
	var raw []byte
	if body != nil {
		var err error
		raw, err = json.Marshal(body)
		if err != nil {
			h.t.Fatalf("marshal body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Subject", subject)
	req.Header.Set("Idempotency-Key", h.nextKey())
	rec := httptest.NewRecorder()
	h.mux.ServeHTTP(rec, req)
	return rec
}

func (h *harness) doIfMatch(method, path, subject, revision string, body any) *httptest.ResponseRecorder {
	h.t.Helper()
	var raw []byte
	if body != nil {
		var err error
		raw, err = json.Marshal(body)
		if err != nil {
			h.t.Fatalf("marshal body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Subject", subject)
	req.Header.Set("Idempotency-Key", h.nextKey())
	req.Header.Set("If-Match", `"`+revision+`"`)
	rec := httptest.NewRecorder()
	h.mux.ServeHTTP(rec, req)
	return rec
}

func decode(t *testing.T, rec *httptest.ResponseRecorder, dst any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), dst); err != nil {
		t.Fatalf("decode body %q: %v", rec.Body.String(), err)
	}
}

type apiErr struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details"`
}

func decodeErr(t *testing.T, rec *httptest.ResponseRecorder) apiErr {
	t.Helper()
	var e apiErr
	decode(t, rec, &e)
	return e
}

// seedFieldGrant adds a field-scoped allow grant (for finance-field visibility).
func seedFieldGrant(t *testing.T, st *store.Store, subject, action string, fields []string) {
	t.Helper()
	err := st.Mutate(func(s *store.State) error {
		now := fixedClock.Format(time.RFC3339)
		s.Identity.Grants = append(s.Identity.Grants, domain.RoleGrant{
			Metadata:   domain.Metadata{ID: "gr-field-" + subject + "-" + action, Revision: 1, CreatedAt: now, UpdatedAt: now},
			Subject:    subject,
			Department: deptMain,
			Action:     action,
			Scope:      domain.Scope{FactoryID: domain.DefaultFactoryID},
			Fields:     fields,
			Effect:     "allow",
		})
		return nil
	})
	if err != nil {
		t.Fatalf("seed field grant: %v", err)
	}
}

func httptestRecorder() *httptest.ResponseRecorder { return httptest.NewRecorder() }

func httptestRequest(method, path, subject string, body any, idemKey, ifMatch string) *http.Request {
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	if subject != "" {
		req.Header.Set("X-Subject", subject)
	}
	if idemKey != "" {
		req.Header.Set("Idempotency-Key", idemKey)
	}
	if ifMatch != "" {
		req.Header.Set("If-Match", `"`+ifMatch+`"`)
	}
	return req
}

func newNoSubjectReq(t *testing.T, path string) *http.Request {
	t.Helper()
	return httptest.NewRequest(http.MethodGet, path, nil)
}