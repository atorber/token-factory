package inventory

import (
	"context"
	"encoding/json"
	"strings"

	"token-factory/internal/domain"
)

// ============ 首次投建向导草稿 (03-pages §4 六步) ============

// Wizard step markers (03-pages §4). Steps 3-6 persist only object references
// and progress — never credentials.
const (
	StepTakeover = "takeover_env"
	StepCluster  = "cluster_groups"
	StepLine     = "model_line"
	StepService  = "service_online"
)

// WizardSteps lists the six steps in order; drafts validate against it.
var WizardSteps = []string{
	StepCenterFactory, StepNodeDelivery, StepTakeover, StepCluster, StepLine, StepService,
}

// ValidStep reports whether step is one of the six wizard steps (empty = default).
func ValidStep(step string) bool {
	for _, s := range WizardSteps {
		if s == step {
			return true
		}
	}
	return false
}

// DraftInput creates/updates a build draft. It carries only references to
// already-created objects and the current step — never credentials.
type DraftInput struct {
	DraftID           string            `json:"draftId,omitempty"`
	FactoryID         string            `json:"factoryId"`
	Step              string            `json:"step"` // center_factory|node_delivery|takeover_env|cluster_groups|model_line|service_online
	CenterID          string            `json:"centerId,omitempty"`
	DeliveryID        string            `json:"deliveryId,omitempty"`
	NodeIDs           []string          `json:"nodeIds,omitempty"`
	DeviceIDs         []string          `json:"deviceIds,omitempty"`
	ClusterID         string            `json:"clusterId,omitempty"`
	GroupID           string            `json:"groupId,omitempty"`
	RecipeID          string            `json:"recipeId,omitempty"`
	BaselineID        string            `json:"baselineId,omitempty"`
	LineID            string            `json:"lineId,omitempty"`
	LineRevisionID    string            `json:"lineRevisionId,omitempty"`
	PlacementID       string            `json:"placementId,omitempty"`
	BindingID         string            `json:"bindingId,omitempty"`
	ContractID        string            `json:"contractId,omitempty"`
	ProductID         string            `json:"productId,omitempty"`
	TraceID           string            `json:"traceId,omitempty"`
	CompletedSteps    []string          `json:"completedSteps,omitempty"`
	Progress          map[string]string `json:"progress,omitempty"`
	VerifiedRevisions map[string]uint64 `json:"verifiedRevisions,omitempty"`
	Reason            string            `json:"reason"`
}

// DraftResume is the result of restoring a draft: the draft plus any objects
// whose revision changed since it was saved (must be re-confirmed) and whether
// the caller still has permission.
type DraftResume struct {
	Draft          BuildDraft `json:"draft"`
	StaleRevisions []string   `json:"staleRevisions"`
	PermissionOK   bool       `json:"permissionOk"`
}

var credentialKeys = []string{"credential", "password", "secret", "privatekey", "apikey", "accesskey", "token", "kubeconfig"}

// ValidateDraftPayload rejects a raw draft JSON body that carries any
// credential-shaped field, at any nesting depth (drafts must never store
// credentials or raw key material).
func ValidateDraftPayload(raw []byte) error {
	var m any
	if err := json.Unmarshal(raw, &m); err != nil {
		return errInvalid(CodeInvalidArgument, "草稿载荷格式错误")
	}
	if hasCredentialField(m) {
		return errInvalid(CodeInvalidArgument, "投建草稿不得存储凭据字段")
	}
	return nil
}

func hasCredentialField(v any) bool {
	switch t := v.(type) {
	case map[string]any:
		for k, val := range t {
			n := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(k, "_", ""), "-", ""))
			for _, c := range credentialKeys {
				if strings.Contains(n, c) {
					return true
				}
			}
			if hasCredentialField(val) {
				return true
			}
		}
	case []any:
		for _, it := range t {
			if hasCredentialField(it) {
				return true
			}
		}
	}
	return false
}

// CreateDraft creates a first-two-step draft keyed by factoryId+draftId.
func (s *Service) CreateDraft(ctx context.Context, op Operation, subject string, in DraftInput) (BuildDraft, error) {
	var out BuildDraft
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "build.write", domain.Scope{FactoryID: in.FactoryID}); err != nil {
			return Result{}, ErrForbidden
		}
		at := s.now()
		if in.FactoryID == "" {
			return Result{}, errInvalid(CodeInvalidArgument, "工厂 ID 必填")
		}
		if in.Step == "" {
			in.Step = StepCenterFactory
		}
		if !ValidStep(in.Step) {
			return Result{}, errInvalid(CodeInvalidArgument, "草稿步骤非法")
		}
		id := in.DraftID
		if id == "" {
			id = newID("draft")
		}
		if findDraft(st, id) != nil {
			return Result{}, errConflict(CodeDuplicate, "草稿已存在", map[string]any{"draftId": id})
		}
		// 引用对象必须存在（仅引用已创建对象）。
		if in.CenterID != "" && findCenter(st, in.CenterID) == nil {
			return Result{}, errNotFound("中心不存在")
		}
		if in.DeliveryID != "" && findDelivery(st, in.DeliveryID) == nil {
			return Result{}, errNotFound("交付批次不存在")
		}
		for _, nid := range in.NodeIDs {
			if findNode(st, nid) == nil {
				return Result{}, errNotFound("节点不存在: " + nid)
			}
		}
		d := &BuildDraft{
			ID: id, FactoryID: in.FactoryID, Step: in.Step, CenterID: in.CenterID,
			DeliveryID: in.DeliveryID, NodeIDs: cloneStrings(in.NodeIDs), DeviceIDs: cloneStrings(in.DeviceIDs),
			ClusterID: in.ClusterID, GroupID: in.GroupID, RecipeID: in.RecipeID, BaselineID: in.BaselineID,
			LineID: in.LineID, LineRevisionID: in.LineRevisionID, PlacementID: in.PlacementID,
			BindingID: in.BindingID, ContractID: in.ContractID, ProductID: in.ProductID, TraceID: in.TraceID,
			CompletedSteps: cloneStrings(in.CompletedSteps), Progress: cloneMap(in.Progress),
			VerifiedRevisions: cloneRevisions(in.VerifiedRevisions),
			Revision:          1, CreatedAt: nowRFC3339(at), UpdatedAt: nowRFC3339(at), ActorID: subject,
		}
		st.Drafts = append(st.Drafts, d)
		s.appendChange(st, "draft", d.ID, subject, in.Reason, "", 0, 1, at)
		out = *d
		return result(201, d)
	})
	if err != nil {
		return BuildDraft{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

// GetDraft restores a draft by factoryId+draftId, re-checking permission and
// object revisions. Going back a step never undoes created resources; the draft
// only records references.
func (s *Service) GetDraft(ctx context.Context, subject, factoryID, draftID string) (DraftResume, error) {
	var out DraftResume
	found := false
	s.store.Read(func(st *State) {
		d := findDraft(st, draftID)
		if d == nil || d.FactoryID != factoryID {
			return
		}
		found = true
		out.Draft = *d
		out.StaleRevisions = []string{}
		for objID, rev := range d.VerifiedRevisions {
			if cur, ok := currentRevision(st, objID); ok && cur != rev {
				out.StaleRevisions = append(out.StaleRevisions, objID)
			}
		}
	})
	if !found {
		return DraftResume{}, errNotFound("草稿不存在")
	}
	if err := s.authorize(subject, "build.read", domain.Scope{FactoryID: factoryID}); err != nil {
		out.PermissionOK = false
		return out, ErrForbidden
	}
	out.PermissionOK = true
	return out, nil
}

// UpdateDraft advances or rewinds the draft step (back = previous step). It
// never removes created resources; it only rewrites the draft's references.
func (s *Service) UpdateDraft(ctx context.Context, op Operation, subject, factoryID, draftID string, in DraftInput) (BuildDraft, error) {
	var out BuildDraft
	res, err := s.store.Commit(ctx, op, func(st *State) (Result, error) {
		if err := s.require(ctx, st, subject, "build.write", domain.Scope{FactoryID: factoryID}); err != nil {
			return Result{}, ErrForbidden
		}
		d := findDraft(st, draftID)
		if d == nil || d.FactoryID != factoryID {
			return Result{}, errNotFound("草稿不存在")
		}
		at := s.now()
		if in.Step != "" {
			if !ValidStep(in.Step) {
				return Result{}, errInvalid(CodeInvalidArgument, "草稿步骤非法")
			}
			d.Step = in.Step
		}
		if in.CenterID != "" {
			if findCenter(st, in.CenterID) == nil {
				return Result{}, errNotFound("中心不存在")
			}
			d.CenterID = in.CenterID
		}
		if in.DeliveryID != "" {
			if findDelivery(st, in.DeliveryID) == nil {
				return Result{}, errNotFound("交付批次不存在")
			}
			d.DeliveryID = in.DeliveryID
		}
		if in.NodeIDs != nil {
			for _, nid := range in.NodeIDs {
				if findNode(st, nid) == nil {
					return Result{}, errNotFound("节点不存在: " + nid)
				}
			}
			d.NodeIDs = cloneStrings(in.NodeIDs)
		}
		if in.DeviceIDs != nil {
			d.DeviceIDs = cloneStrings(in.DeviceIDs)
		}
		for dst, src := range map[*string]string{
			&d.ClusterID: in.ClusterID, &d.GroupID: in.GroupID, &d.RecipeID: in.RecipeID,
			&d.BaselineID: in.BaselineID, &d.LineID: in.LineID, &d.LineRevisionID: in.LineRevisionID,
			&d.PlacementID: in.PlacementID, &d.BindingID: in.BindingID, &d.ContractID: in.ContractID,
			&d.ProductID: in.ProductID, &d.TraceID: in.TraceID,
		} {
			if src != "" {
				*dst = src
			}
		}
		if in.CompletedSteps != nil {
			d.CompletedSteps = cloneStrings(in.CompletedSteps)
		}
		if in.Progress != nil {
			d.Progress = cloneMap(in.Progress)
		}
		if in.VerifiedRevisions != nil {
			d.VerifiedRevisions = cloneRevisions(in.VerifiedRevisions)
		}
		d.Revision++
		d.UpdatedAt = nowRFC3339(at)
		d.ActorID = subject
		s.appendChange(st, "draft", d.ID, subject, in.Reason, "", d.Revision-1, d.Revision, at)
		out = *d
		return result(200, d)
	})
	if err != nil {
		return BuildDraft{}, err
	}
	populate(res.Body, &out)
	return out, nil
}

// currentRevision returns the current revision of a referenced object by id.
func currentRevision(st *State, id string) (uint64, bool) {
	for _, c := range st.Centers {
		if c.ID == id {
			return c.Revision, true
		}
	}
	for _, f := range st.Factories {
		if f.ID == id {
			return f.Revision, true
		}
	}
	for _, d := range st.Deliveries {
		if d.ID == id {
			return d.Revision, true
		}
	}
	for _, n := range st.Nodes {
		if n.ID == id {
			return n.Revision, true
		}
	}
	return 0, false
}

func cloneStrings(in []string) []string {
	if in == nil {
		return nil
	}
	return append([]string(nil), in...)
}

func cloneMap(in map[string]string) map[string]string {
	if in == nil {
		return nil
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func cloneRevisions(in map[string]uint64) map[string]uint64 {
	if in == nil {
		return nil
	}
	out := make(map[string]uint64, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

// NodeForOnboarding returns the accepted inventory node plus its device ids for
// the build wizard's takeover step (bridge reads the B-owned aggregate without
// widening the ordinary read surface). It only returns nodes in the named factory.
func (s *Service) NodeForOnboarding(nodeID, factoryID string) (Node, []string, bool) {
	var out Node
	var devIDs []string
	found := false
	s.store.Read(func(st *State) {
		n := findNode(st, nodeID)
		if n == nil || (factoryID != "" && n.FactoryID != factoryID) {
			return
		}
		out = *n
		found = true
		for _, d := range st.Devices {
			if d.NodeID == nodeID {
				devIDs = append(devIDs, d.ID)
			}
		}
	})
	if !found {
		return Node{}, nil, false
	}
	return out, devIDs, true
}
