package inventory

import (
	"context"

	"token-factory/internal/domain"
)

// ============ 中心与工厂 (V21-01 / V21-02 B) ============

// CenterInput is a create/validate centre payload.
type CenterInput struct {
	Code              string   `json:"code"`
	Region            string   `json:"region"`
	Zone              string   `json:"zone"`
	Timezone          string   `json:"timezone"`
	FailureDomains    []string `json:"failureDomains"`
	ProviderRef       string   `json:"providerRef"`
	NetworkProfileRef string   `json:"networkProfileRef"`
	Reason            string   `json:"reason"`
}

// FactoryInput is a create-factory payload.
type FactoryInput struct {
	FactoryID string `json:"factoryId,omitempty"` // 复用既有 ID（绑定），新建时留空
	Name      string `json:"name"`
	CenterID  string `json:"centerId"`
	OwnerID   string `json:"ownerId"` // 首位工厂管理员
	Timezone  string `json:"timezone"`
	Reason    string `json:"reason"`
}

// platformScope is the factory-wide scope for centre management actions.
func platformScope() domain.Scope { return domain.Scope{FactoryID: domain.DefaultFactoryID} }

// RegisterCenter creates a compute centre (code unique). New centres are draft
// until connection references are validated.
func (s *Service) RegisterCenter(ctx context.Context, op Operation, subject string, in CenterInput) (Center, error) {
	var out Center
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "center.manage", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		at := s.now()
		if in.Code == "" {
			return Result{}, errInvalid(CodeInvalidArgument, "中心编码必填")
		}
		if findCenterByCode(st, in.Code) != nil {
			return Result{}, errConflict(CodeDuplicate, "中心编码已存在", map[string]any{"code": in.Code})
		}
		c := &Center{
			ID: newID("center"), Code: in.Code, Region: in.Region, Zone: in.Zone,
			Timezone: in.Timezone, FailureDomains: in.FailureDomains,
			ProviderRef: in.ProviderRef, NetworkProfileRef: in.NetworkProfileRef,
			Status: CenterDraft, ConnectionVerified: false,
			Revision: 1, CreatedAt: nowRFC3339(at), UpdatedAt: nowRFC3339(at), ActorID: subject,
		}
		st.Centers = append(st.Centers, c)
		s.appendChange(st, "center", c.ID, subject, in.Reason, "", 0, 1, at)
		out = *c
		return result(201, c)
	})
	if err != nil {
		return Center{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

// GetCenter returns a centre by id.
func (s *Service) GetCenter(ctx context.Context, subject, id string) (Center, error) {
	var out Center
	found := false
	s.store.Read(func(st *State) {
		if c := findCenter(st, id); c != nil {
			out = *c
			found = true
		}
	})
	if !found {
		return Center{}, errNotFound("中心不存在")
	}
	if err := s.authorize(subject, "center.read", platformScope()); err != nil {
		return Center{}, ErrForbidden
	}
	return out, nil
}

// ListCenters lists all centres (authorized).
func (s *Service) ListCenters(ctx context.Context, subject string) ([]Center, error) {
	if err := s.authorize(subject, "center.read", platformScope()); err != nil {
		return nil, ErrForbidden
	}
	var out []Center
	s.store.Read(func(st *State) {
		for _, c := range st.Centers {
			out = append(out, *c)
		}
	})
	if out == nil {
		out = []Center{}
	}
	return out, nil
}

// ValidateCenter records a (simulated) connection-reference validation. A
// verified centre becomes active; an unverified centre stays draft.
func (s *Service) ValidateCenter(ctx context.Context, op Operation, subject, id string, verified bool, reason string) (Center, error) {
	var out Center
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "center.manage", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		c := findCenter(st, id)
		if c == nil {
			return Result{}, errNotFound("中心不存在")
		}
		at := s.now()
		c.ConnectionVerified = verified
		if verified {
			c.Status = CenterActive
		} else {
			c.Status = CenterDraft
		}
		c.Revision++
		c.UpdatedAt = nowRFC3339(at)
		c.ActorID = subject
		s.appendChange(st, "center", c.ID, subject, reason, "", c.Revision-1, c.Revision, at)
		out = *c
		return result(200, c)
	})
	if err != nil {
		return Center{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

// ListFactories returns the factories bound to a centre (cross-factory query is
// scoped by the centre; a caller without centre/factory scope is denied).
func (s *Service) ListFactories(ctx context.Context, subject, centerID string) ([]Factory, error) {
	if err := s.authorize(subject, "factory.read", platformScope()); err != nil {
		return nil, ErrForbidden
	}
	var out []Factory
	s.store.Read(func(st *State) {
		for _, f := range s.factoriesOf(st, centerID) {
			out = append(out, *f)
		}
	})
	if out == nil {
		out = []Factory{}
	}
	return out, nil
}

// BindFactory binds an EXISTING factory to a centre (never copies it). A factory
// has unique attribution: it cannot be bound to two centres simultaneously. The
// historical default factory (factory-default) is a projection (LegacyFactory)
// that may not be persisted on an empty store; binding it materializes a real
// factory + its unique pool + attribution without auto-seeding any demo data.
func (s *Service) BindFactory(ctx context.Context, op Operation, subject, centerID, factoryID, reason string) (Factory, error) {
	var out Factory
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "factory.bind", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		c := findCenter(st, centerID)
		if c == nil {
			return Result{}, errNotFound("中心不存在")
		}
		f := findFactory(st, factoryID)
		materialized := false
		if f == nil {
			if factoryID != domain.DefaultFactoryID {
				return Result{}, errNotFound("工厂不存在")
			}
			// Historical default factory projection: materialize on bind.
			legacy := s.LegacyFactory()
			f = &legacy
			materialized = true
		}
		// Unique attribution: bound to another centre → conflict.
		if f.CenterID != "" && f.CenterID != centerID {
			return Result{}, errConflict(CodeDuplicate, "工厂已归属其他中心", map[string]any{"centerId": f.CenterID})
		}
		at := s.now()
		if f.CenterID == "" {
			f.CenterID = centerID
			if f.CreatedAt == "" {
				f.CreatedAt = nowRFC3339(at)
			}
			f.Revision++
			f.UpdatedAt = nowRFC3339(at)
			f.ActorID = subject
			s.appendChange(st, "factory", f.ID, subject, reason, "", f.Revision-1, f.Revision, at)
		}
		if materialized {
			st.Factories = append(st.Factories, f)
		}
		// The factory now carries a unique attribution: ensure its unique pool
		// exists (idempotent — an existing pool is never duplicated).
		if findPool(st, f.ID) == nil {
			st.Pools = append(st.Pools, &Pool{ID: "pool-" + f.ID, FactoryID: f.ID, SnapshotAt: nowRFC3339(at)})
		}
		out = *f
		return result(200, f)
	})
	if err != nil {
		return Factory{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

// ArchiveCenter archives a centre. It is blocked while the centre still has
// active (non-archived) factories beneath it.
func (s *Service) ArchiveCenter(ctx context.Context, op Operation, subject, id, reason string) (Center, error) {
	var out Center
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "center.manage", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		c := findCenter(st, id)
		if c == nil {
			return Result{}, errNotFound("中心不存在")
		}
		if n := s.activeFactoryCount(st, id); n > 0 {
			return Result{}, errConflict(CodeInvalidArgument, "中心下辖活跃工厂，不可归档", map[string]any{"activeFactories": n})
		}
		at := s.now()
		c.Status = CenterArchived
		c.Revision++
		c.UpdatedAt = nowRFC3339(at)
		c.ActorID = subject
		s.appendChange(st, "center", c.ID, subject, reason, "", c.Revision-1, c.Revision, at)
		out = *c
		return result(200, c)
	})
	if err != nil {
		return Center{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

// CreateFactory creates a factory + its unique pool + the first admin grant in a
// SINGLE transaction (V21-01). Replayed with the same key/digest it returns the
// same result; same key with different parameters conflicts; a mid-write fault
// leaves no orphan (the store only swaps on success).
func (s *Service) CreateFactory(ctx context.Context, op Operation, subject string, in FactoryInput) (Factory, error) {
	var out Factory
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "factory.create", platformScope()); err != nil {
			return Result{}, ErrForbidden
		}
		at := s.now()
		if in.Name == "" {
			return Result{}, errInvalid(CodeInvalidArgument, "工厂名称必填")
		}
		if in.OwnerID == "" {
			return Result{}, errInvalid(CodeInvalidArgument, "首位工厂管理员必填")
		}
		c := findCenter(st, in.CenterID)
		if c == nil {
			return Result{}, errNotFound("中心不存在")
		}
		// 存量厂走绑定、禁止复制：同名/同 ID 已存在 → 不得再建一份。
		if in.FactoryID != "" && findFactory(st, in.FactoryID) != nil {
			return Result{}, errConflict(CodeDuplicate, "工厂已存在，请走绑定流程", map[string]any{"factoryId": in.FactoryID})
		}
		if factoryByName(st, in.Name) != nil {
			return Result{}, errConflict(CodeDuplicate, "工厂名称已存在", map[string]any{"name": in.Name})
		}
		fid := in.FactoryID
		if fid == "" {
			fid = newID("factory")
		}
		f := &Factory{
			ID: fid, Name: in.Name, CenterID: in.CenterID, OwnerID: in.OwnerID,
			Status: CenterActive, Timezone: in.Timezone,
			Revision: 1, CreatedAt: nowRFC3339(at), UpdatedAt: nowRFC3339(at), ActorID: subject,
		}
		pool := &Pool{ID: "pool-" + fid, FactoryID: fid, SnapshotAt: nowRFC3339(at)}
		grant := &FactoryGrant{ID: newID("fgrt"), FactoryID: fid, SubjectID: in.OwnerID, Role: "factory_admin", Revision: 1, CreatedAt: nowRFC3339(at)}
		st.Factories = append(st.Factories, f)
		st.Pools = append(st.Pools, pool)
		st.FactoryGrants = append(st.FactoryGrants, grant)
		s.appendChange(st, "factory", fid, subject, in.Reason, "", 0, 1, at)
		s.appendEvent(st, "FactoryCreated", fid, fid, 1, map[string]any{"factoryId": fid, "centerId": in.CenterID, "poolId": pool.ID}, at)
		out = *f
		return result(201, map[string]any{"factory": f, "pool": pool})
	})
	if err != nil {
		return Factory{}, err
	}
	var wrap struct {
		Factory *Factory `json:"factory"`
	}
	populate(res.Body, &wrap)
	if wrap.Factory != nil {
		out = *wrap.Factory
	}
	return out, nil
}

func factoryByName(st *State, name string) *Factory {
	for _, f := range st.Factories {
		if f.Name == name {
			return f
		}
	}
	return nil
}

// LegacyFactory seeds the historical default factory (factory-default) with NO
// centre attribution. It must never be used to infer a physical location
// (D-11/D-12: 默认 factory-default 保留仅历史兼容).
func (s *Service) LegacyFactory() Factory {
	return Factory{ID: domain.DefaultFactoryID, Name: "历史兼容工厂", Legacy: true, Status: CenterActive}
}

// FindFactory resolves a factory by id, including the historical default factory
// projection (which may not yet be persisted on an empty store). ok is false
// only when the factory genuinely does not exist.
func (s *Service) FindFactory(factoryID string) (Factory, bool) {
	if factoryID == domain.DefaultFactoryID {
		var out Factory
		found := false
		s.store.Read(func(st *State) {
			if f := findFactory(st, factoryID); f != nil {
				out = *f
				found = true
			}
		})
		if found {
			return out, true
		}
		return s.LegacyFactory(), true
	}
	var out Factory
	found := false
	s.store.Read(func(st *State) {
		if f := findFactory(st, factoryID); f != nil {
			out = *f
			found = true
		}
	})
	return out, found
}
