package commerce

import (
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ---- POST /api/v2/projects ----

func (s *Service) handleCreateProject(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.require(w, r, "project.manage", factoryScope())
	if !ok {
		return
	}
	var req struct {
		TenantID   string `json:"tenantId"`
		CustomerID string `json:"customerId"`
		Name       string `json:"name"`
		ContractID string `json:"contractId"`
		Reason     string `json:"reason"`
	}
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "name 必填", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	if tenant := auth.TenantScope(r.Context()); tenant != "" {
		if strings.TrimSpace(req.TenantID) != "" && strings.TrimSpace(req.TenantID) != tenant {
			writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
			return
		}
		req.TenantID = tenant
	}
	idemKey, _, ok := writeParams(w, r, false)
	if !ok {
		return
	}
	traceID := traceFromRequest(r)
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	scope := "commerce:project:" + subject + ":" + r.Method

	res, err := s.db.CommitM2(r.Context(), platform.Operation{Scope: scope, Key: idemKey, PayloadDigest: digest}, func(st *domain.M2State, tx platform.Tx) (platform.Result, error) {
		ident := tx.Identity()
		if !authorizeState(*ident, subject, "project.manage", factoryScope()) {
			return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, nil
		}
		now := s.nowStr()
		p := domain.Project{
			Metadata:   metadataOf(auth.RandomID("prj"), 1, subject, now),
			TenantID:   strings.TrimSpace(req.TenantID),
			CustomerID: strings.TrimSpace(req.CustomerID),
			Name:       strings.TrimSpace(req.Name),
			Status:     statusActive,
		}
		st.Projects = append(st.Projects, p)

		// Link an existing active contract: grant entitlements + quotas from its
		// active service items (项目权益＝服务项子集).
		var entitlements []domain.Entitlement
		if req.ContractID != "" {
			if ci, ok := findContract(*st, req.ContractID); ok {
				c := st.Contracts[ci]
				if c.Status == statusActive {
					if vi, ok := findContractVersion(*st, c.CurrentVersionID); ok {
						items := serviceItemsForVersion(*st, st.ContractVersions[vi])
						var active []domain.ServiceItem
						for _, it := range items {
							if it.Status == statusActive {
								active = append(active, it)
							}
						}
						entitlements = s.grantEntitlements(st, subject, now, c.ID, p.ID, active)
					}
				}
			}
		}
		appendAudit(ident, now, subject, "project.manage", p.ID, req.Reason, traceID, nil, p)
		tx.Emit(event(map[string]any{"tenantId": p.TenantID, "name": p.Name}, "ProjectActivated", p.ID, 1, now, traceID))
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(map[string]any{
			"project":      p,
			"entitlements": entitlements,
		})}, nil
	})
	s.writeResult(w, res, err)
}

// ---- GET /api/v2/projects/{id}/entitlements ----

func (s *Service) handleListEntitlements(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "entitlement.read", factoryScope()); !ok {
		return
	}
	id := r.PathValue("id")
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var (
		ents           []domain.Entitlement
		quotas         []domain.Quota
		found          bool
		tenantMismatch bool
	)
	tenant := auth.TenantScope(r.Context())
	s.db.ReadM2(func(st domain.M2State) {
		for _, p := range st.Projects {
			if p.ID == id {
				found = true
				tenantMismatch = tenant != "" && p.TenantID != tenant
				break
			}
		}
		if !found || tenantMismatch {
			return
		}
		ents = make([]domain.Entitlement, 0)
		quotas = make([]domain.Quota, 0)
		for _, e := range st.Entitlements {
			if e.ProjectID == id {
				ents = append(ents, e)
			}
		}
		for _, q := range st.Quotas {
			if q.ProjectID == id {
				quotas = append(quotas, q)
			}
		}
	})
	if !found {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "项目不存在", newTrace(), false, nil)
		return
	}
	if tenantMismatch {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return
	}
	ePage, eNext := paginate(ents, r.URL.Query().Get("cursor"), limit,
		func(e domain.Entitlement) string { return e.CreatedAt },
		func(e domain.Entitlement) string { return e.ID })
	writeJSON(w, http.StatusOK, map[string]any{
		"items":      nonNilEntitlements(ePage),
		"quotas":     nonNilQuotas(quotas),
		"nextCursor": eNext,
	})
}

func nonNilEntitlements(e []domain.Entitlement) []domain.Entitlement {
	if e == nil {
		return []domain.Entitlement{}
	}
	return e
}

func nonNilQuotas(q []domain.Quota) []domain.Quota {
	if q == nil {
		return []domain.Quota{}
	}
	return q
}
