// Package m3integ is integration-owned glue for the M3 (交付批次) batch.
//
// It carries three seams that M3-CONTRACTS §7 reserves for integration:
//   - platform.M3Commiter: the single write-path adapter. Every M3 business
//     write (routing/batch via WithCommiter, accounts/pricing/metering via the
//     Store wrapper) funnels through Commiter.Commit, so the M3-W delta/group
//     commit implementation can replace its body without touching any track
//     call site (§7.8).
//   - Wiring: assembles routing/batch/pricing/accounts/metering over the
//     commiter-wrapped store and injects the authenticated subject resolver.
//   - HTTP glue: the batch submit→Run driver and the GET /api/v2/quota-grants
//     read endpoint (minimal read-only glue over M2 Quota).
package m3integ

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/accounts"
	"token-factory/internal/batch"
	"token-factory/internal/domain"
	"token-factory/internal/metering"
	"token-factory/internal/platform"
	"token-factory/internal/pricing"
	"token-factory/internal/routing"
	"token-factory/internal/store"
)

// Commiter is the platform.M3Commiter adapter. Each M3Command is forwarded to
// the wrapped M3Store.CommitM3 (the single-command reference implementation).
// This is the one place M3-W swaps for delta/group commit without changing
// business call sites.
type Commiter struct {
	DB platform.M3Store
}

// Commit applies each command under the single writer, preserving idempotent
// receipt, event and audit semantics.
func (c *Commiter) Commit(ctx context.Context, cmds []platform.M3Command) ([]platform.Result, error) {
	out := make([]platform.Result, 0, len(cmds))
	for _, cmd := range cmds {
		res, err := c.DB.CommitM3(ctx, cmd.Operation, cmd.Apply)
		if err != nil {
			return out, err
		}
		out = append(out, res)
	}
	return out, nil
}

// Store wraps platform.M3Store so direct CommitM3 calls from account/pricing/
// metering services are redirected through the M3Commiter instead of bypassing
// it. ReadM3 forwards untouched to the underlying store.
type Store struct {
	Raw      platform.M3Store
	Commiter platform.M3Commiter
}

var _ platform.M3Store = (*Store)(nil)

func (s *Store) ReadM3(fn func(domain.M3State)) { s.Raw.ReadM3(fn) }

func (s *Store) CommitM3(ctx context.Context, op platform.Operation, fn func(*domain.M3State, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	res, err := s.Commiter.Commit(ctx, []platform.M3Command{{Operation: op, Apply: fn}})
	if err != nil {
		return platform.Result{}, err
	}
	if len(res) == 0 {
		return platform.Result{}, nil
	}
	return res[0], nil
}

// Deps carries the wiring inputs for the assembled M3 services.
type Deps struct {
	Store    *store.Store
	Authz    platform.Authorizer
	Subject  func(*http.Request) (string, bool)
	Upstream platform.UpstreamAdapter
	Clock    func() time.Time
}

// Wiring holds the M3 services assembled over the commiter-wrapped store.
type Wiring struct {
	RawStore *store.Store
	Commiter platform.M3Commiter
	Store    platform.M3Store
	Routing  *routing.Service
	Batch    *batch.Service
	Pricing  *pricing.Service
	Accounts *accounts.Service
	Metering *metering.Service
	Upstream platform.UpstreamAdapter
	Authz    platform.Authorizer
	Subject  func(*http.Request) (string, bool)
}

// New assembles the M3 services so that every write goes through the M3Commiter
// adapter (including accounts/pricing/metering which call db.CommitM3 directly).
func New(d Deps) *Wiring {
	raw := platform.M3Store(d.Store)
	com := &Commiter{DB: raw}
	wrapped := &Store{Raw: raw, Commiter: com}
	upstream := d.Upstream
	if upstream == nil {
		upstream = routing.NewMockUpstream(nil)
	}

	rOpts := []routing.Option{routing.WithCommiter(com)}
	if d.Subject != nil {
		rOpts = append(rOpts, routing.WithSubjectResolver(d.Subject))
	}
	if d.Clock != nil {
		rOpts = append(rOpts, routing.WithClock(d.Clock))
	}
	routingSvc := routing.New(wrapped, d.Authz, upstream, rOpts...)

	pOpts := []pricing.Option{pricing.WithM2Store(d.Store)}
	if d.Subject != nil {
		pOpts = append(pOpts, pricing.WithSubjectResolver(d.Subject))
	}
	if d.Clock != nil {
		pOpts = append(pOpts, pricing.WithClock(d.Clock))
	}
	pricingSvc := pricing.New(wrapped, d.Authz, pOpts...)

	aOpts := []accounts.Option{}
	if d.Subject != nil {
		aOpts = append(aOpts, accounts.WithSubjectResolver(d.Subject))
	}
	if d.Clock != nil {
		aOpts = append(aOpts, accounts.WithClock(d.Clock))
	}
	accountsSvc := accounts.New(wrapped, d.Authz, aOpts...)

	meterOpts := []metering.Option{}
	if d.Clock != nil {
		meterOpts = append(meterOpts, metering.WithClock(d.Clock))
	}
	meteringSvc := metering.New(wrapped, pricingSvc, accountsSvc, meterOpts...)

	w := &Wiring{
		RawStore: d.Store,
		Commiter: com,
		Store:    wrapped,
		Routing:  routingSvc,
		Pricing:  pricingSvc,
		Accounts: accountsSvc,
		Metering: meteringSvc,
		Upstream: upstream,
		Authz:    d.Authz,
		Subject:  d.Subject,
	}

	bOpts := []batch.Option{batch.WithCommiter(com), batch.WithRowRunner(&ChainRowRunner{W: w})}
	if d.Subject != nil {
		bOpts = append(bOpts, batch.WithSubjectResolver(d.Subject))
	}
	if d.Clock != nil {
		bOpts = append(bOpts, batch.WithClock(d.Clock))
	}
	w.Batch = batch.New(wrapped, d.Authz, nil, bOpts...)
	return w
}

// Register mounts the M3 /api/v2 surfaces: routing, batch (with the submit→Run
// driver), pricing, accounts and the quota-grants read glue.
func (w *Wiring) Register(mux *http.ServeMux) {
	w.Routing.Register(mux)
	RegisterBatchWithRun(mux, w.Batch)
	w.Pricing.Register(mux)
	w.Accounts.Register(mux)
	RegisterQuotaGrants(mux, w.RawStore, w.Authz, w.Subject)
}

// ---- Batch submit → Run driver (M3-CONTRACTS §3.3 / §7.6) ----

// RegisterBatchWithRun mounts the batch Service surface and drives Run after a
// successful POST /api/v2/batches (Submit returns 202 queued per contract).
// The background Run is synchronous after the 202 response is flushed so a
// subsequent GET sees the finalized task/output deterministically.
func RegisterBatchWithRun(mux *http.ServeMux, svc *batch.Service) {
	sub := http.NewServeMux()
	svc.Register(sub)
	forward := func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/v2/batches" {
			buf := &bufferedResponse{header: make(http.Header)}
			sub.ServeHTTP(buf, r)
			copyHeader(w.Header(), buf.header)
			w.WriteHeader(buf.code)
			_, _ = w.Write(buf.body.Bytes())
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			if buf.code == http.StatusAccepted {
				var resp struct {
					TaskID string `json:"taskId"`
				}
				if json.Unmarshal(buf.body.Bytes(), &resp) == nil && strings.TrimSpace(resp.TaskID) != "" {
					_ = svc.Run(context.Background(), resp.TaskID)
				}
			}
			return
		}
		sub.ServeHTTP(w, r)
	}
	mux.HandleFunc("/api/v2/batches", forward)
	mux.HandleFunc("/api/v2/batches/", forward)
}

type bufferedResponse struct {
	header http.Header
	code   int
	body   bytes.Buffer
}

func (b *bufferedResponse) Header() http.Header { return b.header }
func (b *bufferedResponse) WriteHeader(code int) {
	if b.code == 0 {
		b.code = code
	}
}
func (b *bufferedResponse) Write(p []byte) (int, error) {
	if b.code == 0 {
		b.code = http.StatusOK
	}
	return b.body.Write(p)
}

func copyHeader(dst, src http.Header) {
	for k, vs := range src {
		for _, v := range vs {
			dst.Add(k, v)
		}
	}
}

// ---- GET /api/v2/quota-grants (minimal read-only glue over M2 Quota) ----

// RegisterQuotaGrants mounts GET /api/v2/quota-grants (M3-CONTRACTS §4.1,
// entitlement.read, ?tenantId=). M2 Quota rows are returned filtered via their
// project's tenantId; empty items serialize as [].
func RegisterQuotaGrants(mux *http.ServeMux, raw *store.Store, authz platform.Authorizer, subject func(*http.Request) (string, bool)) {
	mux.HandleFunc("GET /api/v2/quota-grants", func(w http.ResponseWriter, r *http.Request) {
		if subject == nil {
			writeAPIError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "未配置令牌校验")
			return
		}
		sub, ok := subject(r)
		if !ok {
			writeAPIError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "未登录或登录已过期")
			return
		}
		if authz == nil || authz.Authorize(r.Context(), sub, "entitlement.read", domain.Scope{FactoryID: domain.DefaultFactoryID}, nil) != nil {
			writeAPIError(w, http.StatusForbidden, "FORBIDDEN", "越权访问")
			return
		}
		tenantID := strings.TrimSpace(r.URL.Query().Get("tenantId"))
		items := []domain.Quota{}
		if raw != nil {
			raw.ReadM2(func(m2 domain.M2State) {
				projectTenant := map[string]string{}
				for _, p := range m2.Projects {
					projectTenant[p.ID] = p.TenantID
				}
				for _, q := range m2.Quotas {
					if tenantID != "" && projectTenant[q.ProjectID] != tenantID {
						continue
					}
					items = append(items, q)
				}
			})
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{"items": items, "nextCursor": ""})
	})
}

func writeAPIError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(platform.APIError{Code: code, Message: message, Details: map[string]any{}})
}
