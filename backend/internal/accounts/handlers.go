package accounts

import (
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Register mounts the /api/v2 account surface (§4.1).
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v2/accounts", s.handleCreateAccount)
	mux.HandleFunc("GET /api/v2/accounts", s.handleListAccounts)
	mux.HandleFunc("POST /api/v2/accounts/{id}/recharge", s.handleRecharge)
	mux.HandleFunc("POST /api/v2/accounts/{id}/hold", s.handleHold)
	mux.HandleFunc("POST /api/v2/accounts/{id}/debit", s.handleDebit)
	mux.HandleFunc("POST /api/v2/accounts/{id}/release", s.handleRelease)
	mux.HandleFunc("GET /api/v2/accounts/{id}/ledger", s.handleLedger)
	mux.HandleFunc("GET /api/v2/usage", s.handleUsage)
	mux.HandleFunc("GET /api/v2/charges", s.handleCharges)
	mux.HandleFunc("GET /api/v2/reconciliations", s.handleReconciliations)
	mux.HandleFunc("GET /api/v2/export", s.handleExport)
}

// ---- POST /api/v2/accounts ----

type createAccountReq struct {
	Channel      string `json:"channel"`
	TenantID     string `json:"tenantId"`
	CostCenterID string `json:"costCenterId"`
	EnterpriseID string `json:"enterpriseId"`
	Balance      string `json:"balance"`
	Credit       string `json:"credit"`
	Budget       string `json:"budget"`
	Reason       string `json:"reason"`
}

func (s *Service) handleCreateAccount(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "account.manage", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req createAccountReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if !validChannel(req.Channel) || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "channel 无效或 reason 缺失", newTrace(), false, nil)
		return
	}
	if tenant := requestTenant(r); tenant != "" {
		if strings.TrimSpace(req.TenantID) != "" && req.TenantID != tenant {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
			return
		}
		req.TenantID = tenant
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM3(r.Context(), platform.Operation{Scope: "account", Key: idem, PayloadDigest: digest}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		acc := domain.Account{
			Metadata:     metadataOf(auth.RandomID("acct"), 1, actor, now),
			Channel:      req.Channel,
			TenantID:     req.TenantID,
			CostCenterID: req.CostCenterID,
			EnterpriseID: req.EnterpriseID,
			Balance:      req.Balance,
			Credit:       req.Credit,
			Budget:       req.Budget,
			Currency:     "CNY",
			Status:       statusActive,
		}
		if acc.Balance == "" {
			acc.Balance = "0"
		}
		if acc.Credit == "" {
			acc.Credit = "0"
		}
		if acc.Budget == "" {
			acc.Budget = "0"
		}
		s.recomputeAvailable(&acc)
		if strings.TrimSpace(acc.Available) == "" || acc.Available == "0" {
			acc.Available = acc.Balance
			if acc.Channel == ChannelInternal {
				acc.Available = acc.Budget
			}
			if acc.Channel == ChannelEnterprise {
				acc.Available = acc.Credit
			}
		}
		st.Accounts = append(st.Accounts, acc)
		appendAudit(tx.Identity(), now, actor, "account.manage", acc.ID, req.Reason, traceID, nil, acc)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(acc)}, nil
	})
	s.writeResult(w, res, err)
}

func validChannel(c string) bool {
	return c == ChannelOpen || c == ChannelInternal || c == ChannelEnterprise
}

// ---- POST /api/v2/accounts/{id}/recharge ----

type moneyReq struct {
	Amount string `json:"amount"`
	Reason string `json:"reason"`
}

func (s *Service) handleRecharge(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "account.recharge", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req moneyReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Amount == "" || !req.isPositive() || req.Reason == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "amount 须为正且 reason 必填", newTrace(), false, nil)
		return
	}
	id := r.PathValue("id")
	now := s.nowStr()
	traceID := traceFromRequest(r)
	tenant := requestTenant(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM3(r.Context(), platform.Operation{Scope: "recharge", Key: idem, PayloadDigest: digest}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		acc := findAccount(st.Accounts, id)
		if acc == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "账户不存在"})}, nil
		}
		if tenant != "" && acc.TenantID != tenant {
			return forbiddenResult(), nil
		}
		for _, e := range st.AccountLedgers {
			if e.BusinessKey == bkey(kindRecharge, idem) {
				return platform.Result{Status: http.StatusOK, Body: marshalBody(*acc)}, nil
			}
		}
		amt, _ := ratFromDecimal(req.Amount)
		switch acc.Channel {
		case ChannelInternal:
			acc.Budget = ratDec(ratAdd(ratOrZero(acc.Budget), amt))
		case ChannelEnterprise:
			acc.Credit = ratDec(ratAdd(ratOrZero(acc.Credit), amt))
		default:
			acc.Balance = ratDec(ratAdd(ratOrZero(acc.Balance), amt))
		}
		s.recomputeAvailable(acc)
		entry := domain.AccountLedgerEntry{
			Metadata:    metadataOf(auth.RandomID("lgr"), 1, actor, now),
			BusinessKey: bkey(kindRecharge, idem),
			AccountID:   acc.ID,
			Channel:     acc.Channel,
			Kind:        kindRecharge,
			Amount:      req.Amount,
			TraceID:     traceID,
			Status:      "posted",
		}
		s.prependLedger(st, entry)
		tx.Emit(event(map[string]any{"accountId": acc.ID, "channel": acc.Channel, "amount": req.Amount},
			"AccountRecharged", acc.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "account.recharge", acc.ID, req.Reason, traceID, nil, acc)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(*acc)}, nil
	})
	s.writeResult(w, res, err)
}

func (m moneyReq) isPositive() bool {
	r, ok := ratFromDecimal(m.Amount)
	return ok && r.Sign() > 0
}

// ---- POST /api/v2/accounts/{id}/hold ----

type holdReq struct {
	Amount    string `json:"amount"`
	RequestID string `json:"requestId"`
}

func (s *Service) handleHold(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "account.write", requestScope(r)); !ok {
		return
	}
	var req holdReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if tenant := requestTenant(r); tenant != "" {
		acc := s.getAccount(r.PathValue("id"))
		if acc == nil || acc.TenantID != tenant {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
			return
		}
	}
	if _, err := s.db.CommitM3(r.Context(), platform.Operation{}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		return platform.Result{}, s.applyHold(st, platform.HoldInput{AccountID: r.PathValue("id"), Amount: req.Amount, RequestID: req.RequestID})
	}); err != nil {
		writeDataErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok"})
}

// ---- POST /api/v2/accounts/{id}/debit ----

type debitReq struct {
	Amount    string `json:"amount"`
	ChargeID  string `json:"chargeId"`
	RequestID string `json:"requestId"`
	Reason    string `json:"reason"`
}

func (s *Service) handleDebit(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "account.write", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req debitReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if req.Amount == "" || req.ChargeID == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "amount 与 chargeId 必填", newTrace(), false, nil)
		return
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	tenant := requestTenant(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM3(r.Context(), platform.Operation{Scope: "debit", Key: idem, PayloadDigest: digest}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		acc := findAccount(st.Accounts, r.PathValue("id"))
		if acc == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "账户不存在"})}, nil
		}
		if tenant != "" && acc.TenantID != tenant {
			return forbiddenResult(), nil
		}
		if err := s.applyDebit(st, platform.DebitInput{AccountID: acc.ID, ChargeID: req.ChargeID, Amount: req.Amount, RequestID: req.RequestID}); err != nil {
			return platform.Result{Status: mapDataErr(err), Body: marshalBody(map[string]any{"code": dataErrCode(err), "message": err.Error()})}, nil
		}
		tx.Emit(event(map[string]any{"accountId": acc.ID, "chargeId": req.ChargeID, "amount": req.Amount},
			"AccountDebited", acc.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "account.write", acc.ID, req.Reason, traceID, nil, acc)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(*acc)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- POST /api/v2/accounts/{id}/release ----

type releaseReq struct {
	Amount    string `json:"amount"`
	RequestID string `json:"requestId"`
	Reason    string `json:"reason"`
}

func (s *Service) handleRelease(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.require(w, r, "account.reverse", requestScope(r))
	if !ok {
		return
	}
	idem, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	var req releaseReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	now := s.nowStr()
	traceID := traceFromRequest(r)
	tenant := requestTenant(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	res, err := s.db.CommitM3(r.Context(), platform.Operation{Scope: "release", Key: idem, PayloadDigest: digest}, func(st *domain.M3State, tx platform.Tx) (platform.Result, error) {
		acc := findAccount(st.Accounts, r.PathValue("id"))
		if acc == nil {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(map[string]any{"code": CodeNotFound, "message": "账户不存在"})}, nil
		}
		if tenant != "" && acc.TenantID != tenant {
			return forbiddenResult(), nil
		}
		// find original hold entry id for the ref (冲正引用原行).
		var refID string
		for _, e := range st.AccountLedgers {
			if e.AccountID == acc.ID && e.Kind == kindHold && e.RequestID == req.RequestID {
				refID = e.ID
				break
			}
		}
		if err := s.applyRelease(st, platform.ReleaseInput{AccountID: acc.ID, Amount: req.Amount, RequestID: req.RequestID}); err != nil {
			return platform.Result{Status: mapDataErr(err), Body: marshalBody(map[string]any{"code": dataErrCode(err), "message": err.Error()})}, nil
		}
		tx.Emit(event(map[string]any{"accountId": acc.ID, "refEntryId": refID, "amount": req.Amount},
			"AccountAdjusted", acc.ID, 1, now, traceID))
		appendAudit(tx.Identity(), now, actor, "account.reverse", acc.ID, req.Reason, traceID, nil, acc)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(*acc)}, nil
	})
	s.writeResult(w, res, err)
}

func (s *Service) getAccount(id string) *domain.Account {
	var out *domain.Account
	s.db.ReadM3(func(st domain.M3State) { out = findAccount(st.Accounts, id) })
	return out
}

// ---- GET /api/v2/accounts (list; §4.1 未显式列出，UI 依赖) ----

func (s *Service) handleListAccounts(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "account.read", requestScope(r)); !ok {
		return
	}
	channel := r.URL.Query().Get("channel")
	tenant := requestTenant(r)
	if q := strings.TrimSpace(r.URL.Query().Get("tenantId")); q != "" {
		if tenant != "" && q != tenant {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
			return
		}
		if tenant == "" {
			tenant = q
		}
	}
	items := []domain.Account{}
	s.db.ReadM3(func(st domain.M3State) {
		for _, a := range st.Accounts {
			if channel != "" && a.Channel != channel {
				continue
			}
			if tenant != "" && a.TenantID != tenant {
				continue
			}
			items = append(items, a)
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

// ---- GET ledger / usage / charges / reconciliations / export ----

func (s *Service) handleLedger(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "account.read", requestScope(r)); !ok {
		return
	}
	tenant := requestTenant(r)
	id := r.PathValue("id")
	var (
		acc   *domain.Account
		items []domain.AccountLedgerEntry
	)
	s.db.ReadM3(func(st domain.M3State) {
		acc = findAccount(st.Accounts, id)
		for _, e := range st.AccountLedgers {
			if e.AccountID == id {
				items = append(items, e)
			}
		}
	})
	if tenant != "" {
		if acc == nil {
			writeAPIError(w, http.StatusNotFound, CodeNotFound, "账户不存在", newTrace(), false, nil)
			return
		}
		if acc.TenantID != tenant {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

func (s *Service) handleUsage(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "usage.read", requestScope(r)); !ok {
		return
	}
	requestID := r.URL.Query().Get("requestId")
	source := r.URL.Query().Get("source")
	tenant := requestTenant(r)
	if q := strings.TrimSpace(r.URL.Query().Get("tenantId")); q != "" {
		if tenant != "" && q != tenant {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
			return
		}
		if tenant == "" {
			tenant = q
		}
	}
	items := []domain.Usage{}
	s.db.ReadM3(func(st domain.M3State) {
		reqTenant := requestTenantMap(st.Requests)
		for _, u := range st.Usages {
			if requestID != "" && u.RequestID != requestID {
				continue
			}
			if source != "" && u.Source != source {
				continue
			}
			if tenant != "" && reqTenant[u.RequestID] != tenant {
				continue
			}
			items = append(items, u)
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

// requestTenantMap maps M3 request identifiers to their owning tenant so
// usage/charge rows (which carry only requestId) are tenant-filtered.
func requestTenantMap(requests []domain.Request) map[string]string {
	out := make(map[string]string, len(requests)*2)
	for _, req := range requests {
		if req.TenantID == "" {
			continue
		}
		if req.ID != "" {
			out[req.ID] = req.TenantID
		}
		if req.RequestID != "" {
			out[req.RequestID] = req.TenantID
		}
	}
	return out
}

func (s *Service) handleCharges(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "billing.read", requestScope(r)); !ok {
		return
	}
	requestID := r.URL.Query().Get("requestId")
	stt := r.URL.Query().Get("status")
	tenant := requestTenant(r)
	items := []domain.Charge{}
	s.db.ReadM3(func(st domain.M3State) {
		reqTenant := requestTenantMap(st.Requests)
		for _, c := range st.Charges {
			if requestID != "" && c.RequestID != requestID {
				continue
			}
			if stt != "" && c.Status != stt {
				continue
			}
			if tenant != "" && reqTenant[c.RequestID] != tenant {
				continue
			}
			items = append(items, c)
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": ""})
}

// handleReconciliations runs a per-channel usage/charge/ledger reconciliation:
// missing charge-vs-usage and ledger-vs-charge rows surface as items, and the
// internal channel's revenue is netted (内部收入合并抵消数据).
func (s *Service) handleReconciliations(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "billing.read", requestScope(r)); !ok {
		return
	}
	channel := r.URL.Query().Get("channel")
	start := r.URL.Query().Get("periodStart")
	end := r.URL.Query().Get("periodEnd")
	recs := s.reconcile(channel, start, end)
	writeJSON(w, http.StatusOK, map[string]any{"items": recs})
}

// handleExport exports usage/charges/ledger rows with no secret or prompt
// content (无密钥/正文). Sensitive fields are never part of these aggregates.
func (s *Service) handleExport(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "export", requestScope(r)); !ok {
		return
	}
	kind := r.URL.Query().Get("kind")
	channel := r.URL.Query().Get("channel")
	tenant := requestTenant(r)
	var rows []any
	s.db.ReadM3(func(st domain.M3State) {
		reqTenant := requestTenantMap(st.Requests)
		acctTenant := map[string]string{}
		for _, a := range st.Accounts {
			acctTenant[a.ID] = a.TenantID
		}
		switch kind {
		case "usage":
			for _, u := range st.Usages {
				if tenant != "" && reqTenant[u.RequestID] != tenant {
					continue
				}
				rows = append(rows, u)
			}
		case "charges":
			for _, c := range st.Charges {
				if tenant != "" && reqTenant[c.RequestID] != tenant {
					continue
				}
				rows = append(rows, c)
			}
		case "ledger":
			for _, e := range st.AccountLedgers {
				if channel != "" && e.Channel != channel {
					continue
				}
				if tenant != "" && acctTenant[e.AccountID] != tenant {
					continue
				}
				rows = append(rows, e)
			}
		default:
			rows = []any{}
		}
		if rows == nil {
			rows = []any{}
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{"kind": kind, "items": rows})
}

func mapDataErr(err error) int {
	switch {
	case err == ErrAccountNotFound:
		return http.StatusNotFound
	case err == ErrAccountSuspended:
		return http.StatusConflict
	case err == ErrInsufficientFunds, err == ErrInsufficientBudget:
		return http.StatusPaymentRequired
	default:
		return http.StatusUnprocessableEntity
	}
}

func dataErrCode(err error) string {
	switch {
	case err == ErrAccountNotFound:
		return CodeNotFound
	case err == ErrAccountSuspended:
		return CodeAccountSuspended
	case err == ErrInsufficientFunds, err == ErrInsufficientBudget:
		return CodeInsufficientFunds
	default:
		return CodeInvalidArgument
	}
}
