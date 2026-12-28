package commerce

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
	"token-factory/internal/planning"
	"token-factory/internal/v21"
)

// ---- finders ----

func findContract(st domain.M2State, id string) (int, bool) {
	for i := range st.Contracts {
		if st.Contracts[i].ID == id {
			return i, true
		}
	}
	return 0, false
}

func findContractVersion(st domain.M2State, id string) (int, bool) {
	for i := range st.ContractVersions {
		if st.ContractVersions[i].ID == id {
			return i, true
		}
	}
	return 0, false
}

func findServiceItem(st domain.M2State, id string) (int, bool) {
	for i := range st.ServiceItems {
		if st.ServiceItems[i].ID == id {
			return i, true
		}
	}
	return 0, false
}

func serviceItemsForVersion(st domain.M2State, v domain.ContractVersion) []domain.ServiceItem {
	out := make([]domain.ServiceItem, 0, len(v.ServiceItemIDs))
	for _, sid := range v.ServiceItemIDs {
		if i, ok := findServiceItem(st, sid); ok {
			out = append(out, st.ServiceItems[i])
		}
	}
	return out
}

// ---- request shapes ----

type serviceItemReq struct {
	SKUCode      string                 `json:"skuCode"`
	Guarantee    bool                   `json:"guarantee"`
	FloorGroupID string                 `json:"floorGroupId"`
	Source       domain.RequirementInput `json:"source"`
	Spec         domain.ServiceSpec      `json:"spec"`
	ValidFrom    string                 `json:"validFrom"`
	ValidTo      string                 `json:"validTo"`
}

type versionReq struct {
	ServiceItems []serviceItemReq `json:"serviceItems"`
	PriceBaseIDs []string         `json:"priceBaseIds"`
	EffectiveAt  string           `json:"effectiveAt"`
	ExpiresAt    string           `json:"expiresAt"`
	ChangeReason string           `json:"changeReason"`
	FloorGroup   *floorGroupReq   `json:"floorGroup"`
}

type floorGroupReq struct {
	Name        string `json:"name"`
	Period      string `json:"period"`
	FloorAmount string `json:"floorAmount"`
}

// deriveSpec normalizes a service item's spec: source kind wins (T01 fold), then
// overlays the provided spec's business constraints (SLA/timezone/…); otherwise
// the provided spec is used directly with a zero derivation.
func deriveSpec(it serviceItemReq) (domain.ServiceSpec, error) {
	if it.Source.Kind != "" {
		spec, err := NormalizeSpec(it.Source)
		if err != nil {
			return domain.ServiceSpec{}, err
		}
		overlay(&spec, it.Spec)
		return spec, nil
	}
	spec := it.Spec
	if spec.InputTps <= 0 || spec.OutputTps <= 0 {
		return domain.ServiceSpec{}, errors.New("服务项缺双维规格")
	}
	return spec, nil
}

// missingTerms enumerates the required terms a contract must satisfy before it
// may formally take effect (T01 §3.1.4): 窗口/规格/价格版本/保底/SLA.
func missingTerms(version domain.ContractVersion, items []domain.ServiceItem, hasFloor bool) []string {
	var missing []string
	if len(version.PriceBaseIDs) == 0 {
		missing = append(missing, "价格版本")
	}
	if !hasFloor {
		missing = append(missing, "保底")
	}
	for _, it := range items {
		if it.ValidFrom == "" || it.ValidTo == "" || it.ValidFrom >= it.ValidTo {
			missing = append(missing, "时窗")
			break
		}
	}
	for _, it := range items {
		if it.Spec.InputTps <= 0 || it.Spec.OutputTps <= 0 {
			missing = append(missing, "规格")
			break
		}
	}
	for _, it := range items {
		if strings.TrimSpace(it.Spec.SLA) == "" {
			missing = append(missing, "SLA")
			break
		}
	}
	return dedupe(missing)
}

func dedupe(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

// capacityRequests builds windowed lock requests from the guarantee items only
// (T06: only guarantee service items lock physical capacity).
func capacityRequests(contractID string, items []domain.ServiceItem) []platform.CapacityRequest {
	var reqs []platform.CapacityRequest
	for _, it := range items {
		if !it.Guarantee {
			continue
		}
		reqs = append(reqs, platform.CapacityRequest{
			ContractID:    contractID,
			ServiceItemID: it.ID,
			WindowStart:   it.ValidFrom,
			WindowEnd:     it.ValidTo,
			InputTps:      it.Spec.InputTps,
			OutputTps:     it.Spec.OutputTps,
		})
	}
	return reqs
}

// nextVersionNumber derives the next contract version label ("v1","v2",…).
func nextVersionNumber(st domain.M2State, contractID string) string {
	n := 0
	for _, v := range st.ContractVersions {
		if v.ContractID == contractID {
			n++
		}
	}
	return fmt.Sprintf("v%d", n+1)
}

// reserve runs the capacity lock inside the commit callback (Reserve mutates the
// M2 copy so reservations/slices land in the same CommitM2).
func (s *Service) reserve(ctx context.Context, st *domain.M2State, m1 domain.M1State, actor, reason, traceID string, now time.Time, reqs []platform.CapacityRequest) ([]domain.Reservation, *platform.CapacityConflict, error) {
	if s.locker == nil {
		return nil, nil, errors.New("capacity locker not configured")
	}
	return s.locker.Reserve(ctx, st, m1, actor, reason, traceID, now, reqs)
}

// reserveBound locks capacity with an optional stable-supply / previewed-version
// binding. A refused lock is returned as a rejection (nothing was written).
func (s *Service) reserveBound(st *domain.M2State, m1 domain.M1State, actor, reason, traceID string, now time.Time, reqs []platform.CapacityRequest, lineID, supplyVersion string) ([]domain.Reservation, *planning.LockRejection) {
	if s.locker == nil {
		return nil, &planning.LockRejection{Code: v21.CodeUnavailable, Reason: "capacity locker not configured"}
	}
	bound, ok := s.locker.(planning.BoundCapacityLocker)
	if !ok {
		res, conflict, err := s.locker.Reserve(context.Background(), st, m1, actor, reason, traceID, now, reqs)
		if err != nil {
			return nil, &planning.LockRejection{Code: v21.CodeUnavailable, Reason: err.Error()}
		}
		if conflict != nil {
			return nil, &planning.LockRejection{Code: v21.CodeCapacityConflict, Reason: "产能冲突", Conflict: conflict}
		}
		return res, nil
	}
	return bound.ReserveBoundLock(context.Background(), st, m1, actor, reason, traceID, now, reqs, lineID, supplyVersion)
}

func (s *Service) release(ctx context.Context, st *domain.M2State, contractID, actor, reason, traceID string, now time.Time) ([]domain.Reservation, error) {
	if s.locker == nil {
		return nil, nil
	}
	return s.locker.Release(ctx, st, contractID, actor, reason, traceID, now)
}

// ---- POST /api/v2/contracts ----

func (s *Service) handleCreateContract(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "contract.write", factoryScope())
	if !ok {
		return
	}
	var req struct {
		CustomerID string `json:"customerId"`
		TenantID   string `json:"tenantId"`
		SalesID    string `json:"salesId"`
		Reason     string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.CustomerID) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "customerId 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	scope := "commerce:contract:" + subject + ":" + r.Method

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "contract.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		c, ok := findCustomer(*st, req.CustomerID)
		if !ok {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "客户不存在", traceID, false, nil))}, nil
		}
		now := s.nowStr()
		ct := domain.Contract{
			Metadata:   metadataOf(auth.RandomID("ctr"), 1, subject, now),
			CustomerID: c.ID,
			TenantID:   req.TenantID,
			SalesID:    req.SalesID,
			Status:     statusDraft,
		}
		if ct.TenantID == "" {
			ct.TenantID = c.TenantID
		}
		if ct.SalesID == "" {
			ct.SalesID = subject
		}
		st.Contracts = append(st.Contracts, ct)
		appendAudit(ident, now, subject, "contract.write", ct.ID, req.Reason, traceID, nil, ct)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(ct)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- POST /api/v2/contracts/{id}/versions ----

func (s *Service) handleAddContractVersion(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "contract.write", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req versionReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if len(req.ServiceItems) == 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "serviceItems 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.ChangeReason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "changeReason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	scope := "commerce:contract:" + subject + ":" + r.Method + ":" + id

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "contract.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		ci, ok := findContract(*st, id)
		if !ok {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "合同不存在", traceID, false, nil))}, nil
		}
		now := s.nowStr()
		c := &st.Contracts[ci]

		var items []domain.ServiceItem
		for _, it := range req.ServiceItems {
			spec, err := deriveSpec(it)
			if err != nil {
				return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, err.Error(), traceID, false, nil))}, nil
			}
			item := domain.ServiceItem{
				Metadata:     metadataOf(auth.RandomID("srv"), 1, subject, now),
				ContractID:   c.ID,
				SKUCode:      it.SKUCode,
				FloorGroupID: it.FloorGroupID,
				Guarantee:    it.Guarantee,
				Source:       it.Source,
				Spec:         spec,
				ValidFrom:    it.ValidFrom,
				ValidTo:      it.ValidTo,
				Status:       statusDraft,
			}
			st.ServiceItems = append(st.ServiceItems, item)
			items = append(items, item)
		}
		itemIDs := make([]string, len(items))
		for i := range items {
			itemIDs[i] = items[i].ID
		}
		// Floor group (保底), linking all items in this version (§2 FloorGroup).
		if req.FloorGroup != nil && strings.TrimSpace(req.FloorGroup.Name) != "" {
			fg := domain.FloorGroup{
				Metadata:       metadataOf(auth.RandomID("flr"), 1, subject, now),
				ContractID:     c.ID,
				Name:           req.FloorGroup.Name,
				Period:         req.FloorGroup.Period,
				FloorAmount:    req.FloorGroup.FloorAmount,
				ServiceItemIDs: itemIDs,
			}
			st.FloorGroups = append(st.FloorGroups, fg)
			for i := range itemIDs {
				if j, ok := findServiceItem(*st, itemIDs[i]); ok {
					st.ServiceItems[j].FloorGroupID = fg.ID
				}
			}
		}
		version := domain.ContractVersion{
			Metadata:      metadataOf(auth.RandomID("cvr"), 1, subject, now),
			ContractID:    c.ID,
			Version:       nextVersionNumber(*st, c.ID),
			EffectiveAt:   req.EffectiveAt,
			ExpiresAt:     req.ExpiresAt,
			ServiceItemIDs: itemIDs,
			PriceBaseIDs:  req.PriceBaseIDs,
			ChangeReason:  req.ChangeReason,
			Status:        statusDraft,
		}
		st.ContractVersions = append(st.ContractVersions, version)
		c.CurrentVersionID = version.ID
		c.Revision++
		c.UpdatedAt = now
		c.ActorID = subject
		appendAudit(ident, now, subject, "contract.write", c.ID, req.ChangeReason, traceID, nil, version)
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(version)}, nil
	})
	s.writeResult(w, res, err)
}

// contractFloorAmount reports whether the contract has any floor group with a
// non-empty floor amount (保底 term satisfied).
func contractHasFloor(st domain.M2State, contractID string) bool {
	for _, f := range st.FloorGroups {
		if f.ContractID == contractID && strings.TrimSpace(f.FloorAmount) != "" {
			return true
		}
	}
	return false
}

// ---- POST /api/v2/contracts/{id}/sign ----

func (s *Service) handleSignContract(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "contract.sign", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req struct {
		Reason string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, wantRev, ok := writeParams(w, r, true)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	scope := "commerce:contract:" + subject + ":" + r.Method + ":" + id

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "contract.sign", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		ci, ok := findContract(*st, id)
		if !ok {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "合同不存在", traceID, false, nil))}, nil
		}
		c := &st.Contracts[ci]
		if c.Revision != wantRev {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"revision": c.Revision}))}, nil
		}
		if c.Status != statusDraft && c.Status != statusSigned {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "当前状态不可签署", traceID, false, nil))}, nil
		}
		vi, ok := findContractVersion(*st, c.CurrentVersionID)
		if !ok {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "合同无版本", traceID, false, nil))}, nil
		}
		v := st.ContractVersions[vi]
		items := serviceItemsForVersion(*st, v)
		if missing := missingTerms(v, items, contractHasFloor(*st, c.ID)); len(missing) > 0 {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "缺必填条款："+strings.Join(missing, "、"), traceID, false, map[string]any{"missing": missing}))}, nil
		}
		now := s.nowStr()
		c.Status = statusSigned
		c.Revision++
		c.UpdatedAt = now
		c.ActorID = subject
		st.ContractVersions[vi].Status = statusSigned
		st.ContractVersions[vi].Revision++
		st.ContractVersions[vi].UpdatedAt = now
		st.ContractVersions[vi].ActorID = subject
		appendAudit(ident, now, subject, "contract.sign", c.ID, req.Reason, traceID, nil, c)
		tx.Emit(event(map[string]any{"contractId": c.ID, "version": v.Version}, "ContractSigned", v.ID, 1, now, traceID))
		return platform.Result{Status: http.StatusOK, Body: marshalBody(c)}, nil
	})
	s.writeResult(w, res, err)
}

// ---- POST /api/v2/contracts/{id}/activate ----

func (s *Service) handleActivateContract(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "contract.activate", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req struct {
		ProjectID     string `json:"projectId"`
		LineID        string `json:"lineId"`        // optional: bind the guarantee to one stable supply
		SupplyVersion string `json:"supplyVersion"` // optional: previewed supply version, re-verified in this commit
		Reason        string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, wantRev, ok := writeParams(w, r, true)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	scope := "commerce:contract:" + subject + ":" + r.Method + ":" + id
	m1 := s.m1Snapshot() // read-only snapshot for the capacity lock (outside the writer)

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "contract.activate", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		ci, ok := findContract(*st, id)
		if !ok {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "合同不存在", traceID, false, nil))}, nil
		}
		c := &st.Contracts[ci]
		if c.Revision != wantRev {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"revision": c.Revision}))}, nil
		}
		if c.Status != statusSigned {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "合同必须先签署（signed）", traceID, false, nil))}, nil
		}
		vi, ok := findContractVersion(*st, c.CurrentVersionID)
		if !ok {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "合同无版本", traceID, false, nil))}, nil
		}
		v := st.ContractVersions[vi]
		items := serviceItemsForVersion(*st, v)
		if missing := missingTerms(v, items, contractHasFloor(*st, c.ID)); len(missing) > 0 {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "缺必填条款："+strings.Join(missing, "、"), traceID, false, map[string]any{"missing": missing}))}, nil
		}

		now := s.now()
		reqs := capacityRequests(c.ID, items)
		reservations, rj := s.reserveBound(st, m1, subject, req.Reason, traceID, now, reqs, req.LineID, req.SupplyVersion)
		if rj != nil {
			// Atomic lock refused (capacity / stale supply version / ineligible /
			// explicit zero): the commit callback aborts and the M2 copy is
			// discarded — no partial occupation, no change to confirmed locks.
			return lockRejectionResult(rj, traceID), nil
		}

		nowStr := now.Format(time.RFC3339)
		// Activate contract + version + service items.
		c.Status = statusActive
		c.CurrentVersionID = v.ID
		c.Revision++
		c.UpdatedAt = nowStr
		c.ActorID = subject
		for i := range st.ContractVersions {
			if st.ContractVersions[i].ID == v.ID {
				st.ContractVersions[i].Revision++
				st.ContractVersions[i].UpdatedAt = nowStr
				st.ContractVersions[i].ActorID = subject
			}
		}
		for i := range st.ServiceItems {
			item := &st.ServiceItems[i]
			if item.ContractID == c.ID {
				for _, it := range items {
					if item.ID == it.ID {
						item.Status = statusActive
						item.Revision++
						item.UpdatedAt = nowStr
						item.ActorID = subject
					}
				}
			}
		}
		// Entitlements + quotas (权益/额度) when a project is supplied.
		entitlements := s.grantEntitlements(st, subject, nowStr, c.ID, req.ProjectID, items)
		var entitlementIDs []string
		for _, e := range entitlements {
			entitlementIDs = append(entitlementIDs, e.ID)
		}
		_ = entitlementIDs

		// Supply provenance of this activation (§2.3): the versions and eligibility
		// the locks were committed against in this very commit.
		supplyVersions, supplyEligible := reservationsSupply(st, m1, reservations)

		// Events + audit in the same commit (§7.10): commerce activates emits
		// ContractActivated + one ReservationLocked/CapacityLocked per lock. The
		// capacity events mirror planning's convention (aggregate = reservation /
		// ledger id, revision = that aggregate's current Version) so the sameStream
		// revisions stay continuous across activate / terminate / re-reserve.
		tx.Emit(event(map[string]any{
			"contractId":        c.ID,
			"entitlementCount":  len(entitlements),
			"reservationCount":  len(reservations),
			"supplyVersion":    supplyVersions,
			"eligible":         supplyEligible,
		}, "ContractActivated", c.ID, 1, nowStr, traceID))
		for i := range reservations {
			emitReservationLocked(tx, st, m1, reservations[i], nowStr, traceID)
			emitCapacityLockedForReservation(tx, st, m1, reservations[i], nowStr, traceID)
		}
		appendAudit(ident, nowStr, subject, "contract.activate", c.ID, req.Reason, traceID, nil, map[string]any{
			"contractId":       c.ID,
			"reservationCount": len(reservations),
			"entitlementCount": len(entitlements),
			"supplyVersion":    supplyVersions,
			"eligible":         supplyEligible,
		})
		return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
			"entitlements":   entitlements,
			"reservationIds": reservationIDs(reservations),
			"version":        v.Version,
			"supplyVersion":  supplyVersions,
			"eligible":       supplyEligible,
		})}, nil
	})
	s.writeResult(w, res, err)
}

func reservationIDs(rs []domain.Reservation) []string {
	out := make([]string, len(rs))
	for i, r := range rs {
		out[i] = r.ID
	}
	return out
}

// lineIDFor is no longer used; capacity events are emitted per-touched-ledger
// via emitCapacityLockedForReservation (see below).

// emitReservationLocked emits a ReservationLocked event on the reservation's own
// stream at its current Version (mirrors planning: aggregate=reservation id,
// revision=.Version). The payload carries only §5 minimal fields.
func emitReservationLocked(tx platform.Tx, st *domain.M2State, m1 domain.M1State, rv domain.Reservation, now, traceID string) {
	version, eligible := planning.ReservationSupply(st, m1, rv)
	tx.Emit(event(map[string]any{
		"contractId":      rv.ContractID,
		"serviceItemId":   rv.ServiceItemID,
		"windowStart":     rv.WindowStart,
		"windowEnd":       rv.WindowEnd,
		"lockedInputTps":  rv.LockedInputTps,
		"lockedOutputTps": rv.LockedOutputTps,
		"supplyVersion":   version,
		"eligible":        eligible,
	}, "ReservationLocked", rv.ID, rv.Version, now, traceID))
}

// reservationsSupply returns the distinct supply versions and the combined
// eligibility the reservations were committed against.
func reservationsSupply(st *domain.M2State, m1 domain.M1State, rs []domain.Reservation) (string, bool) {
	versions := []string{}
	eligible := true
	for _, rv := range rs {
		v, e := planning.ReservationSupply(st, m1, rv)
		versions = append(versions, v)
		eligible = eligible && e
	}
	return strings.Join(dedupe(versions), "+"), eligible
}

// lockRejectionResult renders a refused capacity lock on the commerce surface.
// A capacity conflict keeps the V2.0 commerce answer (409 "产能冲突" with the
// conflict window); the V2.1 codes follow §2.4 through planning's mapping.
func lockRejectionResult(rj *planning.LockRejection, traceID string) platform.Result {
	status, message := planning.RejectionStatus(rj), planning.RejectionMessage(rj)
	if rj.Code == v21.CodeCapacityConflict {
		status, message = http.StatusConflict, "产能冲突"
	}
	return platform.Result{Status: status, Body: marshalBody(errorBody(rj.Code, message, traceID, false, planning.RejectionDetails(rj)))}
}

// emitReservationReleased emits a ReservationReleased event (used by terminate /
// change that frees locks) at the released reservation's Version.
func emitReservationReleased(tx platform.Tx, rv domain.Reservation, now, traceID string) {
	tx.Emit(event(map[string]any{
		"reservationId": rv.ID,
		"windowStart":   rv.WindowStart,
		"windowEnd":     rv.WindowEnd,
	}, "ReservationReleased", rv.ID, rv.Version, now, traceID))
}

// emitCapacityLockedForReservation emits one CapacityLocked event per capacity
// ledger touched by rv (resolved through its slices' LedgerID, deduped by ledger
// id). The event uses the ledger's own id + current Version so the ledger stream
// stays continuous across Reserve/Release/Reserve cycles. It mirrors planning's
// /reservations event convention exactly.
func emitCapacityLockedForReservation(tx platform.Tx, st *domain.M2State, m1 domain.M1State, rv domain.Reservation, now, traceID string) {
	seen := map[string]bool{}
	for _, sid := range rv.SliceIDs {
		sl, ok := sliceByID(st, sid)
		if !ok || sl.LedgerID == "" || seen[sl.LedgerID] {
			continue
		}
		seen[sl.LedgerID] = true
		led, ok := ledgerByID(st, sl.LedgerID)
		if !ok {
			continue
		}
		version, eligible := planning.LedgerSupply(st, m1, led)
		tx.Emit(event(map[string]any{
			"lineId":            led.LineID,
			"windowStart":       led.WindowStart,
			"windowEnd":         led.WindowEnd,
			"reservedInputTps":  led.ReservedInputTps,
			"reservedOutputTps": led.ReservedOutputTps,
			"supplyVersion":     version,
			"eligible":          eligible,
		}, "CapacityLocked", led.ID, led.Version, now, traceID))
	}
}

func sliceByID(st *domain.M2State, id string) (domain.CapacitySlice, bool) {
	for _, s := range st.CapacitySlices {
		if s.ID == id {
			return s, true
		}
	}
	return domain.CapacitySlice{}, false
}

func ledgerByID(st *domain.M2State, id string) (domain.CapacityLedger, bool) {
	for _, l := range st.CapacityLedgers {
		if l.ID == id {
			return l, true
		}
	}
	return domain.CapacityLedger{}, false
}

// grantEntitlements creates active entitlements + quotas for a project (or an
// unprojected grant when projectId is empty). Activation makes the contract and
// its service items effective, so the granted rights are immediately consumable
// (M2 state machine: Entitlement active, Quota active).
func (s *Service) grantEntitlements(st *domain.M2State, actor, now, contractID, projectID string, items []domain.ServiceItem) []domain.Entitlement {
	out := make([]domain.Entitlement, 0, len(items))
	for _, it := range items {
		e := domain.Entitlement{
			Metadata:      metadataOf(auth.RandomID("ent"), 1, actor, now),
			ProjectID:     projectID,
			ContractID:    contractID,
			ServiceItemID: it.ID,
			ValidFrom:     it.ValidFrom,
			ValidTo:       it.ValidTo,
			Status:        statusActive,
		}
		st.Entitlements = append(st.Entitlements, e)
		q := domain.Quota{
			Metadata:        metadataOf(auth.RandomID("qta"), 1, actor, now),
			ProjectID:       projectID,
			EntitlementID:   e.ID,
			SKUCode:         it.SKUCode,
			LimitInputTps:   it.Spec.InputTps,
			LimitOutputTps:  it.Spec.OutputTps,
			Status:          statusActive,
		}
		st.Quotas = append(st.Quotas, q)
		out = append(out, e)
	}
	return out
}

// expireEntitlementsFor marks every entitlement (and its quota) that grants a set
// of service items as expired, so termination/replacement takes effect immediately
// for admission decisions (撤销即时生效). touchedItemIDs==nil expires by contract
// id instead (terminate path).
func expireEntitlementsFor(st *domain.M2State, now, actor string, contractID string, serviceItemIDs []string) {
	byItem := make(map[string]bool, len(serviceItemIDs))
	for _, id := range serviceItemIDs {
		byItem[id] = true
	}
	for i := range st.Entitlements {
		e := &st.Entitlements[i]
		// Contract-scoped (terminate) or service-item-scoped (replace) matching.
		matches := false
		if len(serviceItemIDs) == 0 {
			matches = e.ContractID == contractID && e.Status == statusActive
		} else {
			matches = byItem[e.ServiceItemID] && e.Status == statusActive
		}
		if !matches {
			continue
		}
		e.Status = statusExpired
		e.Revision++
		e.UpdatedAt = now
		e.ActorID = actor
		// Fail the linked quota too (额度的失效即时生效).
		for j := range st.Quotas {
			if st.Quotas[j].EntitlementID == e.ID && st.Quotas[j].Status == statusActive {
				st.Quotas[j].Status = statusExpired
				st.Quotas[j].Revision++
				st.Quotas[j].UpdatedAt = now
				st.Quotas[j].ActorID = actor
			}
		}
	}
}

// EntitlementEffective reports whether an entitlement currently grants consumable
// access (integration admission check: expiry/suspension disables immediately).
func EntitlementEffective(e domain.Entitlement) bool { return e.Status == statusActive }

// QuotaEffective reports whether a quota is currently countable/consumable.
func QuotaEffective(q domain.Quota) bool { return q.Status == statusActive }

// ---- POST /api/v2/contracts/{id}/renew ----

func (s *Service) handleRenewContract(w http.ResponseWriter, r *http.Request) {
	s.handleContractVersionChange(w, r, true /* append */)
}

// ---- POST /api/v2/contracts/{id}/change ----

func (s *Service) handleChangeContract(w http.ResponseWriter, r *http.Request) {
	s.handleContractVersionChange(w, r, false /* replace */)
}

// handleContractVersionChange implements renew (append new service items) and
// change (supersede old service items) with atomic semantics: validate the new
// plan and Reserve only the ADDED guarantee windows; on conflict keep the old
// allocation untouched (no partial writes, no supersede).
func (s *Service) handleContractVersionChange(w http.ResponseWriter, r *http.Request, appendMode bool) {
	subject, ok := s.require(w, r, "contract.write", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req versionReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if len(req.ServiceItems) == 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "serviceItems 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.ChangeReason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "changeReason 必填", newTrace(), false, nil)
		return
	}
	idemKey, wantRev, ok := writeParams(w, r, true)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	scope := "commerce:contract:" + subject + ":" + r.Method + ":" + id
	m1 := s.m1Snapshot()

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "contract.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		ci, ok := findContract(*st, id)
		if !ok {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "合同不存在", traceID, false, nil))}, nil
		}
		c := &st.Contracts[ci]
		if c.Revision != wantRev {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"revision": c.Revision}))}, nil
		}
		now := s.nowStr()

		// Build the new service items (derived specs) without committing yet.
		var items []domain.ServiceItem
		for _, it := range req.ServiceItems {
			spec, err := deriveSpec(it)
			if err != nil {
				return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, err.Error(), traceID, false, nil))}, nil
			}
			items = append(items, domain.ServiceItem{
				Metadata:     metadataOf(auth.RandomID("srv"), 1, subject, now),
				ContractID:   c.ID,
				SKUCode:      it.SKUCode,
				FloorGroupID: it.FloorGroupID,
				Guarantee:    it.Guarantee,
				Source:       it.Source,
				Spec:         spec,
				ValidFrom:    it.ValidFrom,
				ValidTo:      it.ValidTo,
				Status:       statusDraft,
			})
		}
		// Validate new plan before touching old allocation (§3.5.2).
		newVersion := domain.ContractVersion{
			Metadata:       metadataOf(auth.RandomID("cvr"), 1, subject, now),
			ContractID:     c.ID,
			Version:        nextVersionNumber(*st, c.ID),
			EffectiveAt:    req.EffectiveAt,
			ExpiresAt:      req.ExpiresAt,
			ServiceItemIDs: idsOf(items),
			PriceBaseIDs:   req.PriceBaseIDs,
			ChangeReason:   req.ChangeReason,
			Status:         statusDraft,
		}
		hasFloor := false
		if req.FloorGroup != nil && strings.TrimSpace(req.FloorGroup.Name) != "" {
			hasFloor = true
		}
		if missing := missingTerms(newVersion, items, hasFloor || contractHasFloor(*st, c.ID)); len(missing) > 0 {
			return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "缺必填条款："+strings.Join(missing, "、"), traceID, false, map[string]any{"missing": missing}))}, nil
		}

		// Lock only the windows genuinely added (renew/change 仅占新增时段).
		added := addedRequests(c.ID, items, *st)
		var addedReservations []domain.Reservation
		if len(added) > 0 {
			rs, rj := s.reserveBound(st, m1, subject, req.ChangeReason, traceID, s.now(), added, "", "")
			if rj != nil {
				// Refused → old allocation preserved (callback aborts, no writes).
				return lockRejectionResult(rj, traceID), nil
			}
		addedReservations = rs
		}

		// Commit: append service items + new version; if replace mode, supersede
		// the old version and its service items.
		for i := range items {
			items[i].Status = statusActive
			st.ServiceItems = append(st.ServiceItems, items[i])
		}
		if !appendMode {
			if old, ok := findContractVersion(*st, c.CurrentVersionID); ok {
				st.ContractVersions[old].Status = statusSuperseded
				st.ContractVersions[old].Revision++
				st.ContractVersions[old].UpdatedAt = now
				st.ContractVersions[old].ActorID = subject
				for _, sid := range st.ContractVersions[old].ServiceItemIDs {
					if j, ok := findServiceItem(*st, sid); ok {
						st.ServiceItems[j].Status = statusSuperseded
						st.ServiceItems[j].Revision++
						st.ServiceItems[j].UpdatedAt = now
						st.ServiceItems[j].ActorID = subject
					}
				}
				// 替换语义：被替换服务项的权益/额度即时失效（保留旧锁定不变）。
				expireEntitlementsFor(st, now, subject, c.ID, st.ContractVersions[old].ServiceItemIDs)
			}
		}
		if req.FloorGroup != nil && strings.TrimSpace(req.FloorGroup.Name) != "" {
			st.FloorGroups = append(st.FloorGroups, domain.FloorGroup{
				Metadata:       metadataOf(auth.RandomID("flr"), 1, subject, now),
				ContractID:     c.ID,
				Name:           req.FloorGroup.Name,
				Period:         req.FloorGroup.Period,
				FloorAmount:    req.FloorGroup.FloorAmount,
				ServiceItemIDs: idsOf(items),
			})
		}
		st.ContractVersions = append(st.ContractVersions, newVersion)
		c.CurrentVersionID = newVersion.ID
		c.Revision++
		c.UpdatedAt = now
		c.ActorID = subject
		appendAudit(ident, now, subject, "contract.write", c.ID, req.ChangeReason, traceID, nil, newVersion)
		tx.Emit(event(map[string]any{"contractId": c.ID, "version": newVersion.Version, "changeReason": req.ChangeReason}, "ContractChanged", newVersion.ID, 1, now, traceID))
		for _, rv := range addedReservations {
			emitReservationLocked(tx, st, m1, rv, now, traceID)
			emitCapacityLockedForReservation(tx, st, m1, rv, now, traceID)
		}
		return platform.Result{Status: http.StatusOK, Body: marshalBody(newVersion)}, nil
	})
	s.writeResult(w, res, err)
}

func idsOf(items []domain.ServiceItem) []string {
	out := make([]string, len(items))
	for i := range items {
		out[i] = items[i].ID
	}
	return out
}

// addedRequests returns only the guarantee windows not already locked under the
// contract (renew/change lock only genuinely new windows).
func addedRequests(contractID string, items []domain.ServiceItem, st domain.M2State) []platform.CapacityRequest {
	locked := map[string]bool{}
	for _, r := range st.Reservations {
		if r.ContractID == contractID {
			locked[r.WindowStart+"|"+r.WindowEnd] = true
		}
	}
	var out []platform.CapacityRequest
	for _, it := range items {
		if !it.Guarantee {
			continue
		}
		if locked[it.ValidFrom+"|"+it.ValidTo] {
			continue
		}
		out = append(out, platform.CapacityRequest{
			ContractID: contractID, ServiceItemID: it.ID, WindowStart: it.ValidFrom, WindowEnd: it.ValidTo, InputTps: it.Spec.InputTps, OutputTps: it.Spec.OutputTps,
		})
	}
	return out
}

// ---- POST /api/v2/contracts/{id}/terminate ----

func (s *Service) handleTerminateContract(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "contract.write", factoryScope())
	if !ok {
		return
	}
	id := r.PathValue("id")
	var req struct {
		Reason string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, wantRev, ok := writeParams(w, r, true)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	scope := "commerce:contract:" + subject + ":" + r.Method + ":" + id

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "contract.write", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		ci, ok := findContract(*st, id)
		if !ok {
			return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, "合同不存在", traceID, false, nil))}, nil
		}
		c := &st.Contracts[ci]
		if c.Revision != wantRev {
			return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"revision": c.Revision}))}, nil
		}
		now := s.now()
		// Release all capacity locks under the contract (CapacityLocker.Release).
		released, err := s.release(r.Context(), st, c.ID, subject, req.Reason, traceID, now)
		if err != nil {
			return platform.Result{}, err
		}
		nowStr := now.Format(time.RFC3339)
		c.Status = statusTerminated
		c.Revision++
		c.UpdatedAt = nowStr
		c.ActorID = subject
		for i := range st.ContractVersions {
			if st.ContractVersions[i].ContractID == c.ID && st.ContractVersions[i].Status != statusTerminated {
				st.ContractVersions[i].Status = statusTerminated
				st.ContractVersions[i].Revision++
				st.ContractVersions[i].UpdatedAt = nowStr
				st.ContractVersions[i].ActorID = subject
			}
		}
		for i := range st.ServiceItems {
			if st.ServiceItems[i].ContractID == c.ID && st.ServiceItems[i].Status != statusSuperseded {
				st.ServiceItems[i].Status = statusSuperseded
				st.ServiceItems[i].Revision++
				st.ServiceItems[i].UpdatedAt = nowStr
				st.ServiceItems[i].ActorID = subject
			}
		}
		// 撤销即时生效：派生权益/额度同步失效（entitlement → expired, quota → expired）。
		expireEntitlementsFor(st, nowStr, subject, c.ID, nil)
		// Release bumps ledger/reservation versions: emit the matching capacity
		// events in the same commit so the ledger/reservation streams stay
		// continuous (no revision gap on a later Reserve).
		for i := range released {
			emitReservationReleased(tx, released[i], nowStr, traceID)
			emitCapacityLockedForReservation(tx, st, s.m1Snapshot(), released[i], nowStr, traceID)
		}
		appendAudit(ident, nowStr, subject, "contract.write", c.ID, req.Reason, traceID, nil, c)
		return platform.Result{Status: http.StatusOK, Body: marshalBody(c)}, nil
	})
	s.writeResult(w, res, err)
}