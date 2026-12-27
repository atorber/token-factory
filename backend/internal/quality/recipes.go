package quality

import (
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// recipeRequest is the create body for a recipe version. Metadata (id, revision,
// timestamps, actorId) is server-generated; status always starts "draft", so a
// client can never forge an already-certified recipe.
type recipeRequest struct {
	ModelDigest   string             `json:"modelDigest"`
	EngineDigest  string             `json:"engineDigest"`
	ImageRef      string             `json:"imageRef"`
	TokenizerRef  string             `json:"tokenizerRef"`
	Topology      string             `json:"topology"`
	Precision     string             `json:"precision"`
	Parallelism   string             `json:"parallelism"`
	CacheConfig   string             `json:"cacheConfig"`
	ContextConfig string             `json:"contextConfig"`
	GroupSpecs    []domain.GroupSpec `json:"groupSpecs"`
	Reason        string             `json:"reason"`
}

func (s *Service) handleCreateRecipe(w http.ResponseWriter, r *http.Request) {
	subject, ok := s.requireAction(w, r, "recipe.write")
	if !ok {
		return
	}
	var req recipeRequest
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTraceID(), false, nil)
		return
	}
	if strings.TrimSpace(req.Reason) == "" {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "reason 必填", newTraceID(), false, nil)
		return
	}
	groupSpecs := req.GroupSpecs
	if groupSpecs == nil {
		groupSpecs = []domain.GroupSpec{}
	}
	recipe := domain.RecipeVersion{
		ModelDigest:   strings.TrimSpace(req.ModelDigest),
		EngineDigest:  strings.TrimSpace(req.EngineDigest),
		ImageRef:      strings.TrimSpace(req.ImageRef),
		TokenizerRef:  strings.TrimSpace(req.TokenizerRef),
		Topology:      strings.TrimSpace(req.Topology),
		Precision:     strings.TrimSpace(req.Precision),
		Parallelism:   strings.TrimSpace(req.Parallelism),
		CacheConfig:   strings.TrimSpace(req.CacheConfig),
		ContextConfig: strings.TrimSpace(req.ContextConfig),
		GroupSpecs:    groupSpecs,
		Status:        "draft",
	}
	if err := validateRecipeInput(recipe); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, err.Error(), newTraceID(), false, nil)
		return
	}
	idemKey, _, okk := writeCommitParameters(w, r, false)
	if !okk {
		return
	}
	digest := requestDigest(r.Method, r.URL.Path, "", r.URL.Query(), req)
	traceID := traceFromRequest(r)
	res, err := s.runWrite(r.Context(), "quality:recipe:"+subject, idemKey, digest, func(st *domain.M1State, tx platform.Tx) (platform.Result, error) {
		if err := s.authz.Authorize(r.Context(), subject, "recipe.write", factoryScope(), nil); err != nil {
			return denyResult(traceID), nil
		}
		now := s.now()
		created := recipe
		created.Metadata = metadataOf(auth.RandomID("rcp"), 1, subject, now)
		st.RecipeVersions = append(st.RecipeVersions, created)
		appendAudit(tx.Identity(), now, subject, "recipe.create", created.ID, req.Reason, traceID, nil, created)
		tx.Emit(s.event(platform.Event{
			Type:    "RecipeCreated",
			Payload: marshalBody(map[string]any{"modelDigest": created.ModelDigest, "engineDigest": created.EngineDigest, "topology": created.Topology}),
		}, created.ID, 1, now, traceID))
		return platform.Result{Status: http.StatusCreated, Body: marshalBody(created)}, nil
	})
	s.writeResult(w, r, subject, "recipe.write", res, err)
}

func (s *Service) handleListRecipes(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "recipe.read"); !ok {
		return
	}
	limit, okLimit := limitFrom(r)
	if !okLimit {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "limit 须在 1–100", newTraceID(), false, nil)
		return
	}
	modelFilter := r.URL.Query().Get("modelDigest")
	statusFilter := r.URL.Query().Get("status")
	var items []domain.RecipeVersion
	s.db.ReadM1(func(st domain.M1State) {
		items = make([]domain.RecipeVersion, 0, len(st.RecipeVersions))
		for _, v := range st.RecipeVersions {
			if modelFilter != "" && v.ModelDigest != modelFilter {
				continue
			}
			if statusFilter != "" && v.Status != statusFilter {
				continue
			}
			items = append(items, v)
		}
	})
	page, next := paginate(items, r.URL.Query().Get("cursor"), limit,
		func(v domain.RecipeVersion) string { return v.CreatedAt },
		func(v domain.RecipeVersion) string { return v.ID })
	writeList(w, page, next)
}

func (s *Service) handleGetRecipe(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAction(w, r, "recipe.read"); !ok {
		return
	}
	id := r.PathValue("id")
	var found *domain.RecipeVersion
	s.db.ReadM1(func(st domain.M1State) {
		for i := range st.RecipeVersions {
			if st.RecipeVersions[i].ID == id {
				found = &st.RecipeVersions[i]
				return
			}
		}
	})
	if found == nil {
		writeAPIError(w, http.StatusNotFound, CodeNotFound, "配方不存在", newTraceID(), false, nil)
		return
	}
	writeJSON(w, http.StatusOK, *found)
}
