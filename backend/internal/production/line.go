package production

import (
	"context"
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// M1 production line permission actions (M1-CONTRACTS §4.3/§4.4). M1-P may only
// rely on existing M0 roles; the read-side role mapping is an integration task.
const (
	ActionLineDeploy = "line.deploy"
	ActionLineRead   = "line.read"
)

type createLineReq struct {
	Name            string       `json:"name"`
	ModelID         string       `json:"modelId"`
	RecipeVersionID string       `json:"recipeVersionId"`
	Topology        string       `json:"topology"` // mixed | split
	Groups          []groupInput `json:"groups"`
	DeliveryID      string       `json:"deliveryId"` // optional: source delivery for card allocation
	Reason          string       `json:"reason"`
}

type groupInput struct {
	Role            string `json:"role"` // full | p | d | kv
	Machine         string `json:"machine"`
	CardsPerReplica int    `json:"cardsPerReplica"`
	Replicas        int    `json:"replicas"`
	Precision       string `json:"precision,omitempty"`
}

// authorize authenticates and authorizes a request against latest committed
// state, returning the principal subject (platform.Authorizer).
func (s *Service) authorize(w http.ResponseWriter, r *http.Request, action string, scope domain.Scope) (string, bool) {
	subject, ok := s.subject(r)
	if !ok {
		writeAPIError(w, http.StatusUnauthorized, CodeUnauthenticated, "未登录或登录已过期", newTrace(), false, nil)
		return "", false
	}
	if err := s.auth.Authorize(r.Context(), subject, action, scope, nil); err != nil {
		writeAPIError(w, http.StatusForbidden, CodeForbidden, "越权访问", newTrace(), false, nil)
		return "", false
	}
	return subject, true
}

// reauthorizeTx is the write-time permission re-check against the transaction's
// identity image (M1-CONTRACTS §7.6, no store re-entry).
func reauthorizeTx(tx platform.Tx, subject, action string, scope domain.Scope, traceID string) (platform.Result, bool) {
	if err := authorizeState(*tx.Identity(), subject, action, scope); err != nil {
		return platform.Result{Status: http.StatusForbidden, Body: marshalBody(errorBody(CodeForbidden, "越权访问", traceID, false, nil))}, false
	}
	return platform.Result{}, true
}

func (s *Service) handleCreateLine(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.authorize(w, r, ActionLineDeploy, factoryScope())
	if !ok {
		return
	}
	var req createLineReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Name) == "" || req.ModelID == "" || req.RecipeVersionID == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "name、modelId、recipeVersionId 必填", newTrace(), false, nil)
		return
	}
	if msg := validateTopology(req.Topology, req.Groups); msg != "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, msg, newTrace(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTrace(), false, nil)
		return
	}
	idemKey, _, _, ok := writeCommitParameters(w, r, false)
	if !ok {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, r.Header.Get("If-Match"), r.URL.Query(), req)
	traceID := traceFromRequest(r)
	now := s.now()
	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: "m1:line:" + subject, Key: idemKey, PayloadDigest: digest},
		func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
			if res, ok := reauthorizeTx(tx, subject, ActionLineDeploy, factoryScope(), traceID); !ok {
				return res, nil
			}
			if findRecipe(m1, req.RecipeVersionID) == nil {
				return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, "配方不存在", traceID, false, nil))}, nil
			}
			line, rev, groups, instances, endpoint, allocs, err := buildLine(m1, req, subject, now, auth.RandomID("line"), auth.RandomID("rev"))
			if err != nil {
				code, msg := CodeInvalidArgument, "参数非法"
				if err == errDeliveryShort {
					code, msg = CodeInvalidArgument, "交付批次卡数不足"
				}
				return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(code, msg, traceID, false, map[string]any{"error": err.Error()}))}, nil
			}
			spec := domain.LineDeploySpec{LineID: line.ID, LineRevisionID: rev.ID, Topology: line.Topology, Groups: toGroupSpecs(req.Groups), RecipeRef: req.RecipeVersionID}
			taskID, _ := s.rt.Deploy(context.Background(), spec)
			line.Status = LineDeploying
			rev.Status = RevDeploying
			for i := range instances {
				instances[i].Status = InstRunning
			}
			m1.Lines = append(m1.Lines, line)
			m1.LineRevisions = append(m1.LineRevisions, rev)
			m1.ResourceGroups = append(m1.ResourceGroups, groups...)
			m1.Instances = append(m1.Instances, instances...)
			m1.LineEndpoints = append(m1.LineEndpoints, endpoint)
			m1.Allocations = append(m1.Allocations, allocs...)
			emitEvent(tx, "LineDeployed", line.ID, line.Revision, now, traceID, map[string]any{"revisionId": rev.ID, "topology": line.Topology})
			appendAudit(tx.Identity(), "line.create", line.ID, subject, req.Reason, traceID, now, nil, map[string]any{"lineId": line.ID, "topology": line.Topology, "status": line.Status})
			return platform.Result{Status: http.StatusCreated, Body: marshalBody(map[string]any{"taskId": taskID, "lineId": line.ID, "status": line.Status})}, nil
		})
	writeResult(w, res, err)
}

// validateTopology enforces the line group rules: a mixed line has exactly one
// full group; a split line has at least a p and a d group (optionally kv) and
// must not reuse full groups (which forbids treating two unconnected mixed
// lines as P/D).
func validateTopology(topology string, groups []groupInput) string {
	if topology != "mixed" && topology != "split" {
		return "topology 须为 mixed 或 split"
	}
	if len(groups) == 0 {
		return "groups 必填"
	}
	count := map[string]int{}
	for _, g := range groups {
		if g.Role != "full" && g.Role != "p" && g.Role != "d" && g.Role != "kv" {
			return "组 role 须为 full/p/d/kv"
		}
		if g.CardsPerReplica <= 0 || g.Replicas <= 0 {
			return "cardsPerReplica 与 replicas 须为正整数"
		}
		count[g.Role]++
	}
	switch topology {
	case "mixed":
		if len(groups) != 1 || count["full"] != 1 {
			return "混合线须且仅有一个 full 组"
		}
	case "split":
		if count["p"] < 1 || count["d"] < 1 {
			return "分离线须至少一个 P 组与一个 D 组"
		}
		if count["full"] > 0 {
			return "分离线禁止 full 组（不得把两条混合线当 P/D）"
		}
	}
	return ""
}

func toGroupSpecs(in []groupInput) []domain.GroupSpec {
	out := make([]domain.GroupSpec, 0, len(in))
	for _, g := range in {
		out = append(out, domain.GroupSpec{Role: g.Role, Machine: g.Machine, CardsPerReplica: g.CardsPerReplica, Replicas: g.Replicas, Precision: g.Precision})
	}
	return out
}

var errDeliveryShort = &deliveryShort{}

type deliveryShort struct{}

func (d *deliveryShort) Error() string { return "delivery accepted cards exhausted" }

// buildLine constructs the full set of M1 objects for a new line/revision from
// the request, including card allocation when a delivery is referenced. It does
// not mutate any state; the caller appends the returned slices.
func buildLine(m1 *domain.M1State, req createLineReq, actor, now, lineID, revID string) (domain.Line, domain.LineRevision, []domain.ResourceGroup, []domain.Instance, domain.LineEndpoint, []domain.Allocation, error) {
	line := domain.Line{
		Metadata:        metadataOf(lineID, domain.DefaultFactoryID, actor, now),
		Name:            strings.TrimSpace(req.Name),
		ModelID:         req.ModelID,
		RecipeVersionID: req.RecipeVersionID,
		Topology:        req.Topology,
		Status:          LineAllocated,
	}
	rev := domain.LineRevision{
		Metadata:        metadataOf(revID, domain.DefaultFactoryID, actor, now),
		LineID:          lineID,
		Topology:        req.Topology,
		RecipeVersionID: req.RecipeVersionID,
		Status:          RevDeploying,
	}
	var groups []domain.ResourceGroup
	var instances []domain.Instance
	var allocs []domain.Allocation
	totalCards := 0
	for _, gi := range req.Groups {
		g := domain.ResourceGroup{
			Metadata:        metadataOf(auth.RandomID("grp"), domain.DefaultFactoryID, actor, now),
			LineID:          lineID,
			LineRevisionID:  revID,
			Role:            gi.Role,
			Machine:         gi.Machine,
			CardsPerReplica: gi.CardsPerReplica,
			Replicas:        gi.Replicas,
		}
		groups = append(groups, g)
		totalCards += gi.CardsPerReplica * gi.Replicas
		for i := 0; i < gi.Replicas; i++ {
			instances = append(instances, domain.Instance{
				Metadata:        metadataOf(auth.RandomID("instm"), domain.DefaultFactoryID, actor, now),
				ResourceGroupID: g.ID,
				LineID:          lineID,
				ExternalID:      nextExternalID(),
				Status:          InstPending,
				Health:          HealthHealthy,
			})
		}
		if req.DeliveryID != "" {
			allocs = append(allocs, domain.Allocation{
				Metadata:       metadataOf(auth.RandomID("alloc"), domain.DefaultFactoryID, actor, now),
				DeliveryID:     req.DeliveryID,
				ResourceGroupID: g.ID,
				Cards:          gi.CardsPerReplica * gi.Replicas,
				Machine:        gi.Machine,
			})
		}
	}
	if req.DeliveryID != "" {
		if !canAllocate(m1, req.DeliveryID, totalCards) {
			return domain.Line{}, domain.LineRevision{}, nil, nil, domain.LineEndpoint{}, nil, errDeliveryShort
		}
	}
	endpoint := domain.LineEndpoint{
		Metadata:       metadataOf(auth.RandomID("ep"), domain.DefaultFactoryID, actor, now),
		LineID:         lineID,
		LineRevisionID: revID,
		URL:            "https://lines.token-factory.local/v2/" + lineID,
		Protocol:       "OpenAI-compatible",
		Status:         HealthHealthy,
	}
	return line, rev, groups, instances, endpoint, allocs, nil
}

func (s *Service) handleListLines(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authorize(w, r, ActionLineRead, factoryScope()); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTrace(), false, nil)
		return
	}
	topologyFilter := r.URL.Query().Get("topology")
	statusFilter := r.URL.Query().Get("status")
	var lines []domain.Line
	s.db.ReadM1(func(m1 domain.M1State) {
		lines = make([]domain.Line, 0, len(m1.Lines))
		for _, l := range m1.Lines {
			if topologyFilter != "" && l.Topology != topologyFilter {
				continue
			}
			if statusFilter != "" && l.Status != statusFilter {
				continue
			}
			lines = append(lines, l)
		}
	})
	page, next := paginate(lines, r.URL.Query().Get("cursor"), limit, func(l domain.Line) string { return l.CreatedAt }, func(l domain.Line) string { return l.ID })
	writeList(w, page, next)
}

func (s *Service) handleGetLine(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok := s.authorize(w, r, ActionLineRead, lineScope(id)); !ok {
		return
	}
	var detail map[string]any
	s.db.ReadM1(func(m1 domain.M1State) {
		line := findLine(&m1, id)
		if line == nil {
			return
		}
		rev := activeRevision(&m1, id)
		var groups []domain.ResourceGroup
		var instances []domain.Instance
		var endpoint *domain.LineEndpoint
		if rev != nil {
			groups = revisionGroups(&m1, rev.ID)
			if groups == nil {
				groups = []domain.ResourceGroup{}
			}
			instances = revisionInstances(&m1, rev.ID)
			if instances == nil {
				instances = []domain.Instance{}
			}
			endpoint = revisionEndpoint(&m1, rev.ID)
		}
		detail = map[string]any{
			"line":            *line,
			"currentRevision": rev,
			"groups":          groups,
			"instances":       instances,
			"endpoint":        endpoint,
		}
	})
	if detail == nil {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "产线不存在", newTrace(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}