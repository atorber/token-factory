package routing

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// PolicyPublishRequest is the POST /api/v2/policies/publish payload.
type PolicyPublishRequest struct {
	Version           string            `json:"version"`
	ScoreWeights      map[string]string `json:"scoreWeights"`
	ScoreBounds       map[string]string `json:"scoreBounds"`
	CacheAffinityTTL  string            `json:"cacheAffinityTtl,omitempty"`
	MinResidence      string            `json:"minResidence,omitempty"`
	CircuitWindow     string            `json:"circuitWindow,omitempty"`
	HalfOpenProbe     int               `json:"halfOpenProbe,omitempty"`
	RecoveryThreshold string            `json:"recoveryThreshold,omitempty"`
	StaticFallback    map[string]string `json:"staticFallback,omitempty"`
	Reason            string            `json:"reason"`
}

// policyDigest computes the content digest (发布一致性摘要).
func policyDigest(p domain.PolicyVersion) string {
	canonical := struct {
		Version           string            `json:"version"`
		ScoreWeights      map[string]string `json:"scoreWeights"`
		ScoreBounds       map[string]string `json:"scoreBounds"`
		CacheAffinityTTL  string            `json:"cacheAffinityTtl"`
		MinResidence      string            `json:"minResidence"`
		CircuitWindow     string            `json:"circuitWindow"`
		HalfOpenProbe     int               `json:"halfOpenProbe"`
		RecoveryThreshold string            `json:"recoveryThreshold"`
		StaticFallback    map[string]string `json:"staticFallback"`
	}{
		Version: p.Version, ScoreWeights: p.ScoreWeights, ScoreBounds: p.ScoreBounds,
		CacheAffinityTTL: p.CacheAffinityTTL, MinResidence: p.MinResidence,
		CircuitWindow: p.CircuitWindow, HalfOpenProbe: p.HalfOpenProbe,
		RecoveryThreshold: p.RecoveryThreshold, StaticFallback: p.StaticFallback,
	}
	raw, _ := json.Marshal(canonical)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// PublishPolicy creates an immutable new policy version (version 追加不可变),
// supersedes the current active one (Snapshot switch) and emits PolicyPublished +
// PolicySnapshotSwitched. Idempotent on idemKey.
func (s *Service) PublishPolicy(ctx context.Context, subject, traceID, idemKey string, req PolicyPublishRequest) (domain.PolicyVersion, error) {
	now := s.nowStr()
	p := domain.PolicyVersion{
		Metadata:          metadataOf(auth.RandomID("pol"), 1, subject, now),
		Version:           req.Version,
		ScoreWeights:      req.ScoreWeights,
		ScoreBounds:       req.ScoreBounds,
		CacheAffinityTTL:  req.CacheAffinityTTL,
		MinResidence:      req.MinResidence,
		CircuitWindow:     req.CircuitWindow,
		HalfOpenProbe:     req.HalfOpenProbe,
		RecoveryThreshold: req.RecoveryThreshold,
		StaticFallback:    req.StaticFallback,
		Status:            policyActive,
	}
	p.Digest = policyDigest(p)

	op := platform.Operation{Scope: "routing:policy", Key: idemKey, PayloadDigest: requestDigest("POST", "/api/v2/policies/publish", "", nil, req)}
	res, err := s.commiter.Commit(ctx, []platform.M3Command{{
		Operation: op,
		Apply: func(m *domain.M3State, tx platform.Tx) (platform.Result, error) {
			var prev string
			for i := range m.PolicyVersions {
				if m.PolicyVersions[i].Status == policyActive {
					prev = m.PolicyVersions[i].Version
					m.PolicyVersions[i].Status = policySuperseded
					m.PolicyVersions[i].UpdatedAt = now
				}
			}
			m.PolicyVersions = append(m.PolicyVersions, p)
			tx.Emit(event(map[string]string{"version": p.Version, "digest": p.Digest}, "PolicyPublished", p.ID, now, traceID))
			if prev != "" {
				tx.Emit(event(map[string]string{"version": p.Version, "fromVersion": prev}, "PolicySnapshotSwitched", p.ID, now, traceID))
			}
			return platform.Result{Status: http.StatusCreated, Body: marshalBody(p)}, nil
		},
	}})
	if err != nil {
		return p, err
	}
	_ = res
	return p, nil
}
