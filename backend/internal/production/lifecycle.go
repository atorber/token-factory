package production

import (
	"context"
	"net/http"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// IncrementPreheatProber lets runtime adapters validate new serving replicas
// independently of the existing live instances.
type IncrementPreheatProber interface {
	IncrementPreheatHealthy(lineID, groupID string) bool
}

type scaleReq struct {
	GroupIDs       []string `json:"groupIds"`
	TargetReplicas int      `json:"targetReplicas"`
	Reason         string   `json:"reason"`
}

func (s *Service) handleScale(w http.ResponseWriter, r *http.Request) {
	lineID := r.PathValue("id")
	subject, ok := s.authorize(w, r, ActionLineDeploy, lineScope(lineID))
	if !ok {
		return
	}
	var req scaleReq
	if err := decodeStrict(r, &req); err != nil {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "请求体非法或含未知字段", newTrace(), false, nil)
		return
	}
	if len(req.GroupIDs) == 0 || req.TargetReplicas <= 0 {
		writeAPIError(w, http.StatusUnprocessableEntity, CodeInvalidArgument, "groupIds 与 targetReplicas 必填且为正整数", newTrace(), false, nil)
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
	ifMatch := strings.TrimSpace(r.Header.Get("If-Match"))
	wantRev, hasIfMatch := parseIfMatch(ifMatch)
	res, err := s.db.CommitM1(r.Context(), platform.Operation{Scope: "m1:line:" + subject + ":scale:" + lineID, Key: idemKey, PayloadDigest: digest},
		func(m1 *domain.M1State, tx platform.Tx) (platform.Result, error) {
			if res, ok := reauthorizeTx(tx, subject, ActionLineDeploy, lineScope(lineID), traceID); !ok {
				return res, nil
			}
			line := findLine(m1, lineID)
			if line == nil {
				return notFound("产线不存在", traceID), nil
			}
			if hasIfMatch && line.Revision != wantRev {
				return platform.Result{Status: http.StatusConflict, Body: marshalBody(errorBody(CodeRevisionConflict, "版本已变化", traceID, false, map[string]any{"revision": line.Revision}))}, nil
			}
			if line.Status != LineDeploying && line.Status != LinePreheating && line.Status != LineAccepting && line.Status != LineServing && line.Status != LineAllocated {
				return badArg("当前状态不允许扩缩容", traceID), nil
			}
			rev := activeRevision(m1, lineID)
			if rev == nil {
				return badArg("产线无活动修订", traceID), nil
			}
			if line.Status == LineServing && line.Topology == "mixed" && len(req.GroupIDs) != 1 {
				return badArg("运行中的混合线必须指定一个全量组", traceID), nil
			}
			type scaled struct {
				GroupID  string `json:"groupId"`
				Replicas int    `json:"replicas"`
			}
			var changed []scaled
			var taskID string
			changedAny := false
			for _, gid := range req.GroupIDs {
				g := findGroup(m1, gid)
				if g == nil || g.LineRevisionID != rev.ID {
					return badArg("组不存在或不属于当前修订", traceID), nil
				}
				delta := req.TargetReplicas - g.Replicas
				if delta == 0 {
					taskID, _ = s.rt.Scale(context.Background(), gid, req.TargetReplicas)
					changed = append(changed, scaled{GroupID: gid, Replicas: g.Replicas})
					continue // 重发同目标不重复加卡/实例
				}
				runtimeScaled := false
				if delta > 0 {
					if !scaleAllocate(m1, g, delta) {
						return badArg("交付批次卡数不足，无法扩到目标副本数", traceID), nil
					}
					if prober, ok := s.rt.(IncrementPreheatProber); ok && line.Status == LineServing && line.Topology == "mixed" {
						var err error
						taskID, err = s.rt.Scale(r.Context(), gid, req.TargetReplicas)
						if err != nil {
							return platform.Result{}, err
						}
						runtimeScaled = true
						if !prober.IncrementPreheatHealthy(lineID, gid) {
							if _, err := s.rt.Scale(context.WithoutCancel(r.Context()), gid, g.Replicas); err != nil {
								return platform.Result{}, err
							}
							scaleFree(m1, g, delta)
							bump(&line.Metadata, subject, now)
							details := map[string]any{
								"revisionId": rev.ID, "groupId": gid, "taskId": taskID,
								"attemptedReplicas": delta, "cards": delta * g.CardsPerReplica, "reason": "预热失败",
							}
							emitEvent(tx, "LinePreheatFailed", lineID, line.Revision, now, traceID, details)
							appendAudit(tx.Identity(), "line.scale", lineID, subject, req.Reason, traceID, now, nil, details)
							return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{
								"taskId": taskID, "lineId": lineID, "status": "preheat_failed",
							})}, nil
						}
					}

					for i := 0; i < delta; i++ {
						m1.Instances = append(m1.Instances, domain.Instance{
							Metadata:        metadataOf(auth.RandomID("instm"), domain.DefaultFactoryID, subject, now),
							ResourceGroupID: g.ID,
							LineID:          lineID,
							ExternalID:      nextExternalID(),
							Status:          InstRunning,
							Health:          HealthHealthy,
						})
					}
					g.Replicas = req.TargetReplicas
				} else {
					remove := -delta
					terminated := 0
					for i := range m1.Instances {
						in := &m1.Instances[i]
						if in.ResourceGroupID != g.ID || in.Status == InstTerminated {
							continue
						}
						if terminated < remove {
							in.Status = InstTerminated
							in.Health = HealthHealthy
							bump(&in.Metadata, subject, now)
							terminated++
						}
					}
					g.Replicas = req.TargetReplicas
					scaleFree(m1, g, remove)
				}
				bump(&g.Metadata, subject, now)
				if !runtimeScaled {
					taskID, _ = s.rt.Scale(context.Background(), gid, req.TargetReplicas)
				}
				changed = append(changed, scaled{GroupID: gid, Replicas: g.Replicas})
				changedAny = true
			}
			if changedAny {
				bump(&line.Metadata, subject, now)
				emitEvent(tx, "LineScaled", lineID, line.Revision, now, traceID, map[string]any{"revisionId": rev.ID, "groups": changed})
				appendAudit(tx.Identity(), "line.scale", lineID, subject, req.Reason, traceID, now, nil, map[string]any{"groups": changed, "status": line.Status})
			}
			return platform.Result{Status: http.StatusOK, Body: marshalBody(map[string]any{"taskId": taskID, "lineId": lineID, "status": line.Status, "groups": changed})}, nil
		})
	writeResult(w, res, err)
}

// scaleAllocate verifies and grows the allocation for a scale-up of delta
// replicas (cards = delta × cardsPerReplica).
func scaleAllocate(m1 *domain.M1State, g *domain.ResourceGroup, delta int) bool {
	extra := delta * g.CardsPerReplica
	for i := range m1.Allocations {
		a := &m1.Allocations[i]
		if a.ResourceGroupID == g.ID {
			if !canAllocate(m1, a.DeliveryID, extra) {
				return false
			}
			a.Cards += extra
			return true
		}
	}
	// No allocation yet (logical line); scale-up is allowed without cards.
	return true
}

// scaleFree trims the allocation by freed replicas × cardsPerReplica cards.
func scaleFree(m1 *domain.M1State, g *domain.ResourceGroup, freed int) {
	released := freed * g.CardsPerReplica
	for i := range m1.Allocations {
		a := &m1.Allocations[i]
		if a.ResourceGroupID == g.ID {
			a.Cards -= released
			if a.Cards < 0 {
				a.Cards = 0
			}
			return
		}
	}
}

func taskFor(op string) string { return auth.RandomID("task-" + op) }

func notFound(msg, traceID string) platform.Result {
	return platform.Result{Status: http.StatusNotFound, Body: marshalBody(errorBody(CodeNotFound, msg, traceID, false, nil))}
}
func badArg(msg, traceID string) platform.Result {
	return platform.Result{Status: http.StatusUnprocessableEntity, Body: marshalBody(errorBody(CodeInvalidArgument, msg, traceID, false, nil))}
}
