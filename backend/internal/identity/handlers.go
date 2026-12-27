package identity

import (
	"encoding/base64"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"token-factory/internal/domain"
)

// ---- pagination ----

func encodeCursor(createdAt, id string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(createdAt + "\x00" + id))
}

func decodeCursor(cursor string) (createdAt, id string, ok bool) {
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return "", "", false
	}
	parts := strings.SplitN(string(raw), "\x00", 2)
	if len(parts) != 2 {
		return "", "", false
	}
	return parts[0], parts[1], true
}

func limitFrom(r *http.Request) (int, bool) {
	q := r.URL.Query().Get("limit")
	if q == "" {
		return 50, true
	}
	n, err := strconv.Atoi(q)
	if err != nil || n < 1 || n > 100 {
		return 0, false
	}
	return n, true
}

// paginate sorts ascending by (createdAt, id), seeks past an opaque cursor and
// returns one page plus the next cursor (empty when exhausted).
func paginate[T any](items []T, cursor string, limit int, createdAt, ident func(T) string) ([]T, string) {
	sort.SliceStable(items, func(i, j int) bool {
		ci, cj := createdAt(items[i]), createdAt(items[j])
		if ci != cj {
			return ci < cj
		}
		return ident(items[i]) < ident(items[j])
	})
	start := 0
	if cursor != "" {
		if c, id, ok := decodeCursor(cursor); ok {
			for i := range items {
				ci, ii := createdAt(items[i]), ident(items[i])
				if ci > c || (ci == c && ii > id) {
					start = i
					break
				}
			}
		}
	}
	if start > len(items) {
		start = len(items)
	}
	end := start + limit
	if end > len(items) {
		end = len(items)
	}
	page := items[start:end]
	next := ""
	if end < len(items) {
		next = encodeCursor(createdAt(items[end-1]), ident(items[end-1]))
	}
	if page == nil {
		page = []T{}
	}
	return page, next
}

// ---- context & read helpers ----

// requireAction authenticates the request and authorizes the factory-wide
// management action. On failure it writes the standard error body.
func (s *Service) requireAction(w http.ResponseWriter, r *http.Request, action string) (string, bool) {
	subject, ok := s.subjectFromRequest(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未登录或登录已过期", newTrace(), false, nil)
		return "", false
	}
	if err := s.Authorize(r.Context(), subject, action, domain.Scope{FactoryID: domain.DefaultFactoryID}, nil); err != nil {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return "", false
	}
	return subject, true
}

func writeList[T any](w http.ResponseWriter, items []T, next string) {
	if items == nil {
		items = []T{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextCursor": next})
}

// ---- handlers ----

func (s *Service) handleMe(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.subjectFromRequest(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未登录或登录已过期", newTrace(), false, nil)
		return
	}
	var members []domain.Membership
	var grants []domain.RoleGrant
	s.db.ReadIdentity(func(st domain.IdentityState) {
		members = make([]domain.Membership, 0)
		grants = make([]domain.RoleGrant, 0)
		for _, m := range st.Members {
			if m.Subject == subject {
				members = append(members, m)
			}
		}
		for _, g := range st.Grants {
			if g.Subject == subject && !g.Revoked {
				grants = append(grants, g)
			}
		}
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"subject":   subject,
		"factoryId": domain.DefaultFactoryID,
		"members":   nonNil(members),
		"grants":    nonNil(grants),
	})
}

func (s *Service) handleListFactories(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "factory.read"); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var factories []domain.Factory
	s.db.ReadIdentity(func(st domain.IdentityState) {
		factories = []domain.Factory{st.Factory}
	})
	page, next := paginate(factories, r.URL.Query().Get("cursor"), limit, func(f domain.Factory) string { return f.CreatedAt }, func(f domain.Factory) string { return f.ID })
	writeList(w, page, next)
}

func (s *Service) handleListDepartments(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "department.manage"); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	var depts []domain.Department
	s.db.ReadIdentity(func(st domain.IdentityState) {
		depts = append([]domain.Department(nil), st.Departments...)
	})
	page, next := paginate(depts, r.URL.Query().Get("cursor"), limit, func(d domain.Department) string { return d.CreatedAt }, func(d domain.Department) string { return d.ID })
	writeList(w, page, next)
}

func (s *Service) handleListMembers(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "member.manage"); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	subjectFilter := r.URL.Query().Get("subject")
	deptFilter := r.URL.Query().Get("department")
	var members []domain.Membership
	s.db.ReadIdentity(func(st domain.IdentityState) {
		members = make([]domain.Membership, 0, len(st.Members))
		for _, m := range st.Members {
			if subjectFilter != "" && m.Subject != subjectFilter {
				continue
			}
			if deptFilter != "" && m.Department != deptFilter {
				continue
			}
			members = append(members, m)
		}
	})
	page, next := paginate(members, r.URL.Query().Get("cursor"), limit, func(m domain.Membership) string { return m.CreatedAt }, func(m domain.Membership) string { return m.ID })
	writeList(w, page, next)
}

func (s *Service) handleListGrants(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "grant.manage"); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	fSubject, fDept, fRole := r.URL.Query().Get("subject"), r.URL.Query().Get("department"), r.URL.Query().Get("role")
	fRevoked := r.URL.Query().Get("revoked")
	var grants []domain.RoleGrant
	s.db.ReadIdentity(func(st domain.IdentityState) {
		grants = make([]domain.RoleGrant, 0, len(st.Grants))
		for _, g := range st.Grants {
			if fSubject != "" && g.Subject != fSubject {
				continue
			}
			if fDept != "" && g.Department != fDept {
				continue
			}
			if fRole != "" && g.Role != fRole {
				continue
			}
			if fRevoked == "true" && !g.Revoked {
				continue
			}
			if fRevoked == "false" && g.Revoked {
				continue
			}
			grants = append(grants, g)
		}
	})
	page, next := paginate(grants, r.URL.Query().Get("cursor"), limit, func(g domain.RoleGrant) string { return g.CreatedAt }, func(g domain.RoleGrant) string { return g.ID })
	writeList(w, page, next)
}

func (s *Service) handleGetGrant(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "grant.manage"); !ok {
		return
	}
	id := r.PathValue("id")
	var found *domain.RoleGrant
	s.db.ReadIdentity(func(st domain.IdentityState) {
		for i := range st.Grants {
			if st.Grants[i].ID == id {
				g := st.Grants[i]
				found = &g
				return
			}
		}
	})
	if found == nil {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "授权不存在", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, *found)
}

func (s *Service) handleListAudits(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "audit.read"); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	fActor, fTarget, fTrace := r.URL.Query().Get("actorId"), r.URL.Query().Get("targetId"), r.URL.Query().Get("traceId")
	var audits []domain.AuditEntry
	s.db.ReadIdentity(func(st domain.IdentityState) {
		audits = make([]domain.AuditEntry, 0, len(st.Audits))
		for _, a := range st.Audits {
			if fActor != "" && a.ActorID != fActor {
				continue
			}
			if fTarget != "" && a.TargetID != fTarget {
				continue
			}
			if fTrace != "" && a.TraceID != fTrace {
				continue
			}
			audits = append(audits, a)
		}
	})
	page, next := paginate(audits, r.URL.Query().Get("cursor"), limit, func(a domain.AuditEntry) string { return a.CreatedAt }, func(a domain.AuditEntry) string { return a.ID })
	writeList(w, page, next)
}

func nonNil[T any](v []T) []T {
	if v == nil {
		return []T{}
	}
	return v
}