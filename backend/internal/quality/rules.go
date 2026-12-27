package quality

import (
	"errors"
	"strings"

	"token-factory/internal/domain"
)

// Business validation shared by the recipe / baseline handlers. Field names in
// error messages mirror the JSON tags so QA can map a 422 to a missing field.

func validTopology(t string) bool { return t == "mixed" || t == "split" }

// reservedFieldNames mirrors the store's §2.4 sensitive-field guard so threshold
// keys are rejected before they can trip the commit guard (which would surface as
// an opaque 503). Normalization strips '_'/'-' and lower-cases.
var reservedFieldNames = map[string]struct{}{
	"rawprompt": {}, "prompttext": {}, "outputtext": {}, "rawoutput": {},
	"privatekey": {}, "clientsecret": {}, "auth": {}, "authheader": {}, "xapikey": {},
	"plaintextkey": {}, "key": {}, "apikey": {}, "rawkey": {}, "plainkey": {},
	"keyhash": {}, "passwordhash": {}, "password": {}, "credential": {}, "credentials": {},
	"accesstoken": {}, "refreshtoken": {}, "token": {}, "secret": {}, "secretkey": {},
	"accesskey": {}, "authorization": {}, "prompt": {}, "prompts": {}, "sampleprompts": {},
	"messages": {}, "content": {}, "input": {}, "output": {}, "completion": {}, "responsebody": {},
}

var normalizeField = strings.NewReplacer("_", "", "-", "")

func isReservedField(name string) bool {
	_, ok := reservedFieldNames[strings.ToLower(normalizeField.Replace(name))]
	return ok
}

// validateThresholdKeys rejects threshold keys whose normalized form collides
// with a reserved field name, guaranteeing the publish receipt clears the guard.
func validateThresholdKeys(thresholds map[string]string) string {
	for k := range thresholds {
		if strings.TrimSpace(k) == "" {
			return "thresholds 键不能为空"
		}
		if isReservedField(k) {
			return "thresholds 键 " + k + " 命中敏感字段守卫"
		}
	}
	return ""
}

// validateRecipeInput checks the versioned recipe fields that must be present on
// creation. The (modelDigest, engineDigest) combination may coexist across many
// versions (append-only), so duplicates are never rejected here.
func validateRecipeInput(r domain.RecipeVersion) error {
	switch {
	case strings.TrimSpace(r.ModelDigest) == "":
		return errors.New("modelDigest 必填")
	case strings.TrimSpace(r.EngineDigest) == "":
		return errors.New("engineDigest 必填")
	case strings.TrimSpace(r.ImageRef) == "":
		return errors.New("imageRef 必填")
	case strings.TrimSpace(r.TokenizerRef) == "":
		return errors.New("tokenizerRef 必填")
	case !validTopology(r.Topology):
		return errors.New("topology 须为 mixed 或 split")
	case r.Precision == "":
		return errors.New("precision 必填")
	case strings.TrimSpace(r.Parallelism) == "":
		return errors.New("parallelism 必填")
	case strings.TrimSpace(r.CacheConfig) == "":
		return errors.New("cacheConfig 必填")
	case strings.TrimSpace(r.ContextConfig) == "":
		return errors.New("contextConfig 必填")
	}
	for _, g := range r.GroupSpecs {
		switch g.Role {
		case "full", "p", "d", "kv":
		default:
			return errors.New("groupSpecs[].role 须为 full/p/d/kv")
		}
		if g.Machine == "" {
			return errors.New("groupSpecs[].machine 必填")
		}
		if g.CardsPerReplica <= 0 {
			return errors.New("groupSpecs[].cardsPerReplica 须为正数")
		}
	}
	if r.Topology == "split" {
		roles := map[string]bool{}
		for _, g := range r.GroupSpecs {
			roles[g.Role] = true
		}
		if !roles["p"] || !roles["d"] {
			return errors.New("分离线 recipe 至少需要 p 与 d 组")
		}
	}
	return nil
}

// mandatoryRunFields enumerates the BaselineRun fields QA must record (R1 §3).
// A missing value is rejected with 422 before the run is persisted.
func validateRunInput(r domain.BaselineRun) error {
	switch {
	case strings.TrimSpace(r.ModelVersion) == "":
		return errors.New("modelVersion 必填")
	case strings.TrimSpace(r.TokenizerVersion) == "":
		return errors.New("tokenizerVersion 必填")
	case strings.TrimSpace(r.EngineDigest) == "":
		return errors.New("engineDigest 必填")
	case strings.TrimSpace(r.Machine) == "":
		return errors.New("machine 必填")
	case r.CardCount <= 0:
		return errors.New("cardCount 须为正数")
	case strings.TrimSpace(r.Precision) == "":
		return errors.New("precision 必填")
	case strings.TrimSpace(r.Parallel) == "":
		return errors.New("parallel 必填")
	case strings.TrimSpace(r.CacheConfig) == "":
		return errors.New("cacheConfig 必填")
	case strings.TrimSpace(r.ContextDist) == "":
		return errors.New("contextDist 必填")
	case strings.TrimSpace(r.IORatio) == "":
		return errors.New("ioRatio 必填")
	case r.Concurrency <= 0:
		return errors.New("concurrency 须为正数")
	case strings.TrimSpace(r.Warmup) == "":
		return errors.New("warmup 必填")
	case strings.TrimSpace(r.ObservedWindow) == "":
		return errors.New("observedWindow 必填")
	case r.Repetitions <= 0:
		return errors.New("repetitions 须为正数")
	case strings.TrimSpace(r.ErrorRate) == "":
		return errors.New("errorRate 必填")
	case strings.TrimSpace(r.QualityResult) == "":
		return errors.New("qualityResult 必填")
	case strings.TrimSpace(r.LatencyP50) == "":
		return errors.New("latencyP50 必填")
	case strings.TrimSpace(r.LatencyP95) == "":
		return errors.New("latencyP95 必填")
	case strings.TrimSpace(r.LatencyP99) == "":
		return errors.New("latencyP99 必填")
	case strings.TrimSpace(r.TargetHitRatio) == "":
		return errors.New("targetHitRatio 必填")
	case strings.TrimSpace(r.MeasuredHitRatio) == "":
		return errors.New("measuredHitRatio 必填")
	}
	return nil
}

// validateEvidence enforces the R1 topology-specific evidence contract before a
// baseline is certified:
//   - mixed: feasible points must share one test window and satisfy 0 ≤ H ≤ I;
//   - split: joint P/D points with KV transfer bandwidth must be present.
//
// No single-peak value may be stitched from another test window.
func validateEvidence(t domain.BaselineEvidence) error {
	switch t.Topology {
	case "split":
		if len(t.FeasiblePoints) == 0 && len(t.JointPoints) == 0 {
			return errors.New("evidence 缺少可行点")
		}
		if err := ValidateJointPoints(t.JointPoints); err != nil {
			return err
		}
	case "mixed":
		if err := ValidateFeasibleSet(t.FeasiblePoints); err != nil {
			return err
		}
	default:
		return errors.New("evidence.topology 须为 mixed 或 split")
	}
	if strings.TrimSpace(t.ModelDigest) == "" || strings.TrimSpace(t.EngineDigest) == "" || strings.TrimSpace(t.Machine) == "" {
		return errors.New("evidence 的 machine/engineDigest/modelDigest 必填")
	}
	return nil
}

// invalidationDimensionChanged reports whether publishing a new baseline with the
// given evidence invalidates an older certified baseline for the same model: a
// precision / machine / engine / topology switch means the old one cannot be
// commissioned directly (T03).
func invalidationDimensionChanged(old domain.Baseline, oldPrecision string, new domain.BaselineEvidence, newPrecision string) bool {
	if old.Evidence.Machine != new.Machine {
		return true
	}
	if old.EngineDigest != new.EngineDigest {
		return true
	}
	if old.Topology != new.Topology {
		return true
	}
	if oldPrecision != newPrecision {
		return true
	}
	return false
}

func retireReasonParts(changedMachine, changedEngine, changedTopology, changedPrecision bool) string {
	parts := make([]string, 0, 4)
	if changedPrecision {
		parts = append(parts, "precision")
	}
	if changedMachine {
		parts = append(parts, "machine")
	}
	if changedEngine {
		parts = append(parts, "engine")
	}
	if changedTopology {
		parts = append(parts, "topology")
	}
	return "superseded: " + strings.Join(parts, "/") + " changed; re-baseline required"
}

// recipePrecision resolves a recipe's precision within a collection.
func recipePrecision(recipes []domain.RecipeVersion, recipeVersionID string) (string, bool) {
	for i := range recipes {
		if recipes[i].ID == recipeVersionID {
			return recipes[i].Precision, true
		}
	}
	return "", false
}
