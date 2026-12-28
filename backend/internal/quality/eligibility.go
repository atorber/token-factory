package quality

// D-track 资格指纹、资格禁用与供给版本数据契约 (docs/v2.1/04-rules.md R23;
// A-CONTRACTS.md §3 DIFF-3, D+E). 权重、引擎、精度、机型、拓扑、并行度、缓存配置及
// 影响性能的环境版本共同组成资格指纹；变更先判兼容，无证据时重新测试；旧生产版本仍
// 按自身指纹评估。
//
// This file is pure data + pure functions: no store, no transaction. It is the
// machine-checkable D-side contract the E track (供给版本 / 资格禁用 / 物理故障原子
// 禁用) and the D/E integration write path build against.

import (
	"strconv"
	"strings"

	"token-factory/internal/domain"
)

// QualificationFingerprint is the 资格指纹 (R23). The eight dimensions are the
// performance-affecting configuration that must be re-evaluated whenever one of
// them changes. A dimension left empty means "unspecified"; comparing an
// unspecified dimension against a specified one is treated as a change (no
// evidence), never as compatible.
type QualificationFingerprint struct {
	ModelDigest  string `json:"modelDigest"`  // 权重
	EngineDigest string `json:"engineDigest"` // 引擎
	Precision    string `json:"precision"`    // 精度
	Machine      string `json:"machine"`      // 机型
	Topology     string `json:"topology"`     // 拓扑 (mixed|split)
	Parallelism  string `json:"parallelism"`  // 并行度
	CacheConfig  string `json:"cacheConfig"`  // 缓存配置
	EnvVersion   string `json:"envVersion"`   // 影响性能的环境版本
}

// BuildFingerprint derives the qualification fingerprint for a recipe + machine
// + environment version. Machine is the canonical machine string for the role
// group(s) the fingerprint evaluates (the P/full machine for a production line).
// envVersion carries the environment version that affects performance (driver /
// runtime / accelerator stack revision); an empty envVersion is preserved and
// later comparisons against a specified envVersion count as a change.
func BuildFingerprint(recipe domain.RecipeVersion, machine, envVersion string) QualificationFingerprint {
	return QualificationFingerprint{
		ModelDigest:  recipe.ModelDigest,
		EngineDigest: recipe.EngineDigest,
		Precision:    recipe.Precision,
		Machine:      machine,
		Topology:     recipe.Topology,
		Parallelism:  recipe.Parallelism,
		CacheConfig:  recipe.CacheConfig,
		EnvVersion:   envVersion,
	}
}

// Diff returns the changed dimensions between this fingerprint (the evaluated
// "old" reference) and target (the incoming configuration). A non-empty result
// means the evidence bound to this fingerprint does not cover target: no
// evidence → re-test. Two fingerprints are compatible only when every changed
// dimension is "" on both sides AND every non-empty dimension is equal.
//
// The "unspecified → specified" edge is a change on purpose: an empty dimension
// carries no evidence, so it cannot vouch for a now-specified value.
func (f QualificationFingerprint) Diff(target QualificationFingerprint) []string {
	var changed []string
	pairs := []struct {
		name       string
		have, want string
	}{
		{"modelDigest", f.ModelDigest, target.ModelDigest},
		{"engineDigest", f.EngineDigest, target.EngineDigest},
		{"precision", f.Precision, target.Precision},
		{"machine", f.Machine, target.Machine},
		{"topology", f.Topology, target.Topology},
		{"parallelism", f.Parallelism, target.Parallelism},
		{"cacheConfig", f.CacheConfig, target.CacheConfig},
		{"envVersion", f.EnvVersion, target.EnvVersion},
	}
	for _, p := range pairs {
		if p.have != p.want {
			changed = append(changed, p.name)
		}
	}
	return changed
}

// Compatible reports whether the evidence bound to f still covers target
// directly (no re-test), i.e. an empty Diff.
func (f QualificationFingerprint) Compatible(target QualificationFingerprint) bool {
	return len(f.Diff(target)) == 0
}

// SupplyEligibility is the D-side data contract for 供给版本 / 资格禁用 / 供给版本
// 提升 (DIFF-3). A physical fault must first atomically disable eligibility or bump
// the supply version so an old ledger cannot keep selling; a stale version or a
// disabled eligibility fails the write path (SUPPLY_VERSION_STALE / NOT_ELIGIBLE).
type SupplyEligibility struct {
	SupplyID       string                   `json:"supplyId"`      // 稳定供给标识 (C3 去重)
	SupplyVersion  string                   `json:"supplyVersion"` // 供给版本 (每次资格/物理变化提升)
	Fingerprint    QualificationFingerprint `json:"fingerprint"`   // 评估时的资格指纹
	Eligible       bool                     `json:"eligible"`
	DisabledReason string                   `json:"disabledReason,omitempty"` // 资格禁用/维护/故障原因
	Revision       uint64                   `json:"revision"`                 // 每供给单调递增，供 If-Match
	UpdatedAt      string                   `json:"updatedAt,omitempty"`      // 最后变更时间（UTC RFC3339）
}

// Ineligible produces a disabled eligibility snapshot at a bumped supply version.
// The new version guarantees an old ledger still bound to the previous version
// fails the write path (SUPPLY_VERSION_STALE), achieving 故障先原子禁用资格或提升供给版本.
func (e SupplyEligibility) Ineligible(reason string) SupplyEligibility {
	return SupplyEligibility{
		SupplyID:       e.SupplyID,
		SupplyVersion:  BumpSupplyVersion(e.SupplyVersion),
		Fingerprint:    e.Fingerprint,
		Eligible:       false,
		DisabledReason: reason,
	}
}

// Reeligible re-enables a previously disabled supply at a fresh version after
// re-check (复检通过才恢复). The version bump again invalidates old previews.
func (e SupplyEligibility) Reeligible() SupplyEligibility {
	return SupplyEligibility{
		SupplyID:      e.SupplyID,
		SupplyVersion: BumpSupplyVersion(e.SupplyVersion),
		Fingerprint:   e.Fingerprint,
		Eligible:      true,
	}
}

// BumpSupplyVersion increments a supply version counter. Supply versions are
// monotonic within one SupplyID; the +1 preserves the "stale preview fails" rule.
// Accepted shapes are a bare decimal ("7") or a prefixed decimal ("v7"); an empty
// or non-numeric version restarts at "1".
func BumpSupplyVersion(v string) string {
	s := strings.TrimSpace(v)
	if s == "" {
		return "1"
	}
	prefix, digits := splitTrailingDigits(s)
	if digits == "" {
		return "1"
	}
	n, err := strconv.ParseUint(digits, 10, 64)
	if err != nil {
		return "1"
	}
	return prefix + strconv.FormatUint(n+1, 10)
}

// splitTrailingDigits returns (prefix, trailingDigits) of s. "v7" → ("v","7"),
// "12" → ("","12"), "abc" → ("abc","").
func splitTrailingDigits(s string) (prefix, digits string) {
	i := len(s)
	for i > 0 && s[i-1] >= '0' && s[i-1] <= '9' {
		i--
	}
	return s[:i], s[i:]
}

// QAObservation is one same-window I/H/O throughput point plus the R23 quality
// gates (质量/错误率/时延/稳定性). Only a point that satisfies every gate AND the
// 0 ≤ H ≤ I invariant may be adopted into certified supply.
type QAObservation struct {
	domain.FeasiblePoint
	KVThroughputTps int64 `json:"kvThroughputTps,omitempty"` // 分离线 KV 传输带宽 (>0 才形成联合点)
	QualityOK       bool  `json:"qualityOk"`                 // 质量达标
	ErrorRateOK     bool  `json:"errorRateOk"`               // 错误率达标
	LatencyOK       bool  `json:"latencyOk"`                 // 时延达标
	StabilityOK     bool  `json:"stabilityOk"`               // 稳定性达标
}

// PassesGates reports whether the observation satisfies every quality gate.
func (o QAObservation) PassesGates() bool {
	return o.QualityOK && o.ErrorRateOK && o.LatencyOK && o.StabilityOK
}

// AllGatesOK is the companion predicate over a slice (convenience for callers
// that want to label the missing gate before adoption).
func AllGatesOK(o QAObservation) (missing []string) {
	if !o.QualityOK {
		missing = append(missing, "quality")
	}
	if !o.ErrorRateOK {
		missing = append(missing, "errorRate")
	}
	if !o.LatencyOK {
		missing = append(missing, "latency")
	}
	if !o.StabilityOK {
		missing = append(missing, "stability")
	}
	return missing
}

// AdoptedSupply is the certified subset of QA points after applying the R23
// gates. HitRatio is the aggregate ΣH/ΣI across adopted points; an empty string
// with HasSample=false means "无样本" (zero input → 缺测显示未知).
type AdoptedSupply struct {
	Feasible  []domain.FeasiblePoint `json:"feasible"`
	Joints    []domain.JointPoint    `json:"joints,omitempty"`
	HitRatio  string                 `json:"hitRatio,omitempty"`
	HasSample bool                   `json:"hasSample"`
}

// AdoptQA distills QA observations into certified supply for a topology:
//   - every input point must satisfy 0 ≤ H ≤ I (ValidateFeasibleSet);
//   - only points passing all quality gates are adopted;
//   - Mixed lines adopt the feasible set (same-window joint input/output points).
//   - Split lines additionally require joint P/D points with KV transfer bandwidth.
//
// It errors (ErrRetestRequired) when no point survives the gates — the new
// configuration has no evidence and must be re-tested before it may sell
// anything. Hit ratio is ΣH/ΣI over the adopted points (无样本 when no input).
func AdoptQA(topology string, obs []QAObservation) (AdoptedSupply, error) {
	if len(obs) == 0 {
		return AdoptedSupply{}, ErrRetestRequired
	}
	var feasible []domain.FeasiblePoint
	var joints []domain.JointPoint
	var totalIn, totalHit int64
	for _, o := range obs {
		if err := ValidateFeasiblePoint(o.FeasiblePoint); err != nil {
			return AdoptedSupply{}, err
		}
		if !o.PassesGates() {
			continue
		}
		feasible = append(feasible, o.FeasiblePoint)
		totalIn += o.InputTps
		totalHit += o.HitTps
	}
	if len(feasible) == 0 {
		return AdoptedSupply{}, ErrRetestRequired
	}
	if err := ValidateFeasibleSet(feasible); err != nil {
		return AdoptedSupply{}, err
	}
	out := AdoptedSupply{Feasible: feasible}
	if out.HitRatio, out.HasSample = AggHitRatio(totalIn, totalHit); out.HasSample && out.HitRatio == "" && totalIn > 0 {
		// AggHitRatio with a negative hit can't happen after ValidateFeasiblePoint,
		// but preserve the invariant defensively.
		out.HitRatio = "0.0000"
	}
	if topology == domainTopologySplit {
		for _, o := range obs {
			if !o.PassesGates() || o.KVThroughputTps <= 0 {
				continue
			}
			joints = append(joints, domain.JointPoint{
				InputTps:        o.InputTps,
				OutputTps:       o.OutputTps,
				KVThroughputTps: o.KVThroughputTps,
			})
		}
		if len(joints) == 0 {
			return AdoptedSupply{}, ErrRetestRequired
		}
		if err := ValidateJointPoints(joints); err != nil {
			return AdoptedSupply{}, err
		}
		out.Joints = joints
	}
	return out, nil
}

// ErrRetestRequired is returned when no QA point survives the R23 gates: the
// configuration lacks evidence and must be re-tested before it can sell. It is
// the D-side signal that 缺规模证据/无证据 → 重新测试.
var ErrRetestRequired = errRetestRequired{}

type errRetestRequired struct{}

func (errRetestRequired) Error() string { return "retest required: no qualified joint point" }

// domainTopologySplit avoids importing v21 for the already-frozen "split" value
// (v21.TopologySplit is the same string, but quality keeps its own literal so
// this package does not grow a cross-track dependency).
const domainTopologySplit = "split"
