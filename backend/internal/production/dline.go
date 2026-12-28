package production

// D-track 混合线/分离线可售产能口径 (docs/v2.1/04-rules.md R23/R24). 混合线按同场
// 实测联合点同时覆盖输入输出；分离线对固定工作负载分别计算 P、D、KV 可支撑的业务单元
// 数，取 min 并受联测上限约束。缺规模证据时新增部分不可售 (quality.AdoptQA 返回
// ErrRetestRequired 时本包一律不得放行产能)。

import "token-factory/internal/domain"

// WorkloadUnit is the R24 business-unit definition (每单元输入 5,000、输出 1,000
// Token/s). Callers supply their own unit to keep capacity in business units.
type WorkloadUnit struct {
	InputTps  int64 `json:"inputTps"`
	OutputTps int64 `json:"outputTps"`
}

// UnitsFromJointPoint floors one jointly-tested point into whole business units.
// Both axes are floored by the SAME point (never the input peak stitched to the
// output peak), which is exactly the joint-point rule.
func UnitsFromJointPoint(p domain.FeasiblePoint, unit WorkloadUnit) int64 {
	if unit.InputTps <= 0 || unit.OutputTps <= 0 || p.InputTps < 0 || p.OutputTps < 0 {
		return 0
	}
	in := p.InputTps / unit.InputTps
	out := p.OutputTps / unit.OutputTps
	if in < out {
		return in
	}
	return out
}

// MixedLineUnits returns the maximum whole business-unit count covered by any
// single jointly-tested point in the feasible set. A feasible point covers a
// load only when the load is ≤ the point on both axes simultaneously; the largest
// covered unit count is therefore the max over points of UnitsFromJointPoint
// (each point independently covers both dimensions).
func MixedLineUnits(feasible []domain.FeasiblePoint, unit WorkloadUnit) int64 {
	var max int64
	for _, p := range feasible {
		if u := UnitsFromJointPoint(p, unit); u > max {
			max = u
		}
	}
	return max
}

// RoleCapacity is one split-line role's certified business-unit support at the
// fixed test workload.
type RoleCapacity struct {
	Role          string `json:"role"` // p | d | kv
	UnitsSellable int64  `json:"unitsSellable"`
}

// SplitLineUnits returns min(P,D,KV) capped by the joint-test ceiling (联测上限).
// The joint-test ceiling is the count the combined split line passed in joint
// acceptance; an individual role may individually support more, but the line
// sells no more than the jointly-tested count.
func SplitLineUnits(roles []RoleCapacity, jointTestCeiling int64) (units int64, bottleneck string) {
	if len(roles) == 0 || jointTestCeiling <= 0 {
		return 0, ""
	}
	units = roles[0].UnitsSellable
	bottleneck = roles[0].Role
	for _, r := range roles[1:] {
		if r.UnitsSellable < units {
			units = r.UnitsSellable
			bottleneck = r.Role
		}
	}
	if units > jointTestCeiling {
		units = jointTestCeiling
		bottleneck = "jointTest"
	}
	return units, bottleneck
}

// SellableIncrements applies the R23 "缺规模证据新增部分不可售" rule to a scale-out:
// certified units were proven at evidencedUnits; a target scale beyond that must
// be re-tested before the INCREMENT may be counted sellable. It returns the
// sellable units (capped at evidence) and the deferred increment (not sellable).
func SellableIncrements(targetUnits, evidencedUnits int64) (sellable, deferred int64) {
	if targetUnits < 0 {
		targetUnits = 0
	}
	if evidencedUnits < 0 {
		evidencedUnits = 0
	}
	if targetUnits <= evidencedUnits {
		return targetUnits, 0
	}
	return evidencedUnits, targetUnits - evidencedUnits
}
