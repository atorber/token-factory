package quality

import (
	"errors"
	"math"
	"strconv"
	"strings"

	"token-factory/internal/domain"
)

// This file holds the R1 metering & QA-baseline rules as pure, exported
// functions so the QA/capacity tracks can reuse them verbatim. None of these
// mutate state. All token rates are int64 tokens/second; ratios and efficiency
// factors are decimal strings (never float) per 05 §2.

// ErrInvalidRate marks a feasibility constraint violation (R1: 0 ≤ H ≤ I).
var ErrInvalidRate = errors.New("invalid token rate")

// MissTps computes the missed rate U = I − H. ok is false when the hit rate is
// negative or exceeds the input rate (R1 invariant 0 ≤ H ≤ I).
func MissTps(inputTps, hitTps int64) (miss int64, ok bool) {
	if inputTps < 0 || hitTps < 0 || hitTps > inputTps {
		return 0, false
	}
	return inputTps - hitTps, true
}

// AggHitRatio returns the aggregate hit ratio ΣH/ΣI as a decimal string
// ("0.7500"); hasSamples is false for zero input, meaning "无样本". Missing H is
// never conflated with an all-miss ratio; callers keep measuredHitRatio unknown
// when a sample is absent.
func AggHitRatio(totalInput, totalHit int64) (ratio string, hasSamples bool) {
	if totalInput <= 0 {
		return "", false
	}
	if totalHit < 0 {
		return "", totalInput > 0
	}
	if totalHit > totalInput {
		totalHit = totalInput
	}
	return formatRatio(totalHit, totalInput), true
}

// formatRatio renders hit/input with 4 decimal places, e.g. 3/8 -> "0.3750".
func formatRatio(hit, input int64) string {
	if input == 0 {
		return ""
	}
	n, d := hit*10000, input
	q := n / d
	frac := q % 10000
	sign := ""
	if q < 0 {
		q = -q
		frac = q % 10000
		sign = "-"
	}
	return sign + strconv.FormatInt(q/10000, 10) + "." + pad4(frac)
}

func pad4(v int64) string {
	s := strconv.FormatInt(v, 10)
	for len(s) < 4 {
		s = "0" + s
	}
	return s
}

// TtftSeconds returns the time-to-first-token window (request acceptance to the
// first output token) in milliseconds-derived seconds string. Both args are
// milliseconds; ok is false when firstOutputAt < acceptedAt.
func TtftMillis(acceptedAtMillis, firstOutputAtMillis int64) (ttftMs int64, ok bool) {
	if firstOutputAtMillis < acceptedAtMillis {
		return 0, false
	}
	return firstOutputAtMillis - acceptedAtMillis, true
}

// TpotMillis computes (lastOutput − firstOutput)/(outputCount − 1). With fewer
// than two output tokens there is no sample (R1).
func TpotMillis(firstOutputAtMillis, lastOutputAtMillis int64, outputCount int) (tpotMs int64, ok bool) {
	if outputCount < 2 || lastOutputAtMillis < firstOutputAtMillis {
		return 0, false
	}
	return (lastOutputAtMillis - firstOutputAtMillis) / int64(outputCount-1), true
}

// ValidateFeasiblePoint enforces 0 ≤ hitTps ≤ inputTps, non-negative output and
// a present window on a single measured point (R1 / FeasiblePoint).
func ValidateFeasiblePoint(p domain.FeasiblePoint) error {
	if p.InputTps < 0 || p.OutputTps < 0 {
		return ErrInvalidRate
	}
	if p.HitTps < 0 || p.HitTps > p.InputTps {
		return ErrInvalidRate
	}
	return nil
}

// ValidateFeasibleSet rejects any single-peak stitching across different test
// windows: every point must share the same (windowStart, windowEnd) because only
// simultaneously-feasible points may be certified together (R1 §4).
func ValidateFeasibleSet(points []domain.FeasiblePoint) error {
	if len(points) == 0 {
		return errors.New("no feasible points")
	}
	for _, p := range points {
		if err := ValidateFeasiblePoint(p); err != nil {
			return err
		}
		if p.WindowStart == "" || p.WindowEnd == "" {
			return errors.New("feasible point window missing")
		}
		if p.WindowStart != points[0].WindowStart || p.WindowEnd != points[0].WindowEnd {
			return errors.New("feasible points span different test windows")
		}
		if p.WindowEnd <= p.WindowStart {
			return errors.New("feasible point window inverted")
		}
	}
	return nil
}

// ValidateJointPoints validates split-line joint P/D points; KVThroughputTps must
// be present and positive so the transfer stage is not silently ignored.
func ValidateJointPoints(joints []domain.JointPoint) error {
	if len(joints) == 0 {
		return errors.New("no joint points")
	}
	for _, j := range joints {
		if j.InputTps < 0 || j.OutputTps < 0 {
			return ErrInvalidRate
		}
		if j.KVThroughputTps <= 0 {
			return errors.New("split line requires KV transfer bandwidth")
		}
	}
	return nil
}

// WithinPoint is the conservative coverage default: a single simultaneously
// feasible point covers a load only when the load is ≤ the point on both axes.
// Any unverified region must be re-tested (R1 §5).
func WithinPoint(point domain.FeasiblePoint, wantInputTps, wantOutputTps int64) bool {
	return wantInputTps <= point.InputTps && wantOutputTps <= point.OutputTps
}

// parseDecimalFactor parses a decimal string factor into a float64 for planning
// math only. Scale estimates are for planning, never for certified supply.
func parseDecimalFactor(s string) (float64, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 1, true
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || f < 0 || f > 1 {
		return 0, false
	}
	return f, true
}

// ScaleEstimate returns the planning estimate
//
//	single-copy baseline × ready replicas × measured efficiency.
//
// When coversWholeGroup is true the baseline already covers the entire group, so
// it must NOT be multiplied by the replica count again (R1 §5) — the function
// returns the baseline unchanged with multiplied=false.
func ScaleEstimate(singleCopyBaselineTps int64, readyReplicas int, efficiency string, coversWholeGroup bool) (estimated int64, ok bool) {
	if singleCopyBaselineTps < 0 || readyReplicas < 0 {
		return 0, false
	}
	eff, okE := parseDecimalFactor(efficiency)
	if !okE {
		return 0, false
	}
	if coversWholeGroup {
		return singleCopyBaselineTps, true
	}
	est := float64(singleCopyBaselineTps) * float64(readyReplicas) * eff
	return int64(math.Round(est)), true
}

// BaselineCompatible reports whether a certified baseline may still be
// commissioned directly for a target configuration, comparing the dimensions the
// Baseline itself carries: machine, engine digest and topology. Precision is
// compared by CheckBaselineUsable against the recipe (a Baseline does not store
// precision; the frozen domain keeps it on RecipeVersion).
//
// This is the exported hook for the production/capacity tracks.
func BaselineCompatible(b domain.Baseline, machine, engineDigest, topology string) (ok bool, reason string) {
	switch b.Status {
	case "certified":
	case "retired":
		return false, "baseline retired"
	default:
		return false, "baseline not certified"
	}
	if changed(b.Evidence.Machine, machine) {
		return false, "machine changed"
	}
	if changed(b.EngineDigest, engineDigest) {
		return false, "engine changed"
	}
	if changed(b.Topology, topology) {
		return false, "topology changed"
	}
	return true, ""
}

func changed(have, want string) bool { return have != "" && want != "" && have != want }

// CheckBaselineUsable resolves a baseline within committed M1 state and checks a
// target (machine, engine digest, topology, precision) for direct production use.
// Precision is read from the recipe the baseline was certified for, so a
// same-model precision switch blocks the old baseline (T03). It is the
// integration entry point for M1-P / capacity before filling Line.BaselineID or
// promising supply.
func CheckBaselineUsable(st domain.M1State, baselineID, machine, engineDigest, topology, precision string) (ok bool, reason string) {
	var b *domain.Baseline
	for i := range st.Baselines {
		if st.Baselines[i].ID == baselineID {
			b = &st.Baselines[i]
			break
		}
	}
	if b == nil {
		return false, "baseline not found"
	}
	if ok, reason = BaselineCompatible(*b, machine, engineDigest, topology); !ok {
		return ok, reason
	}
	for i := range st.RecipeVersions {
		if st.RecipeVersions[i].ID != b.RecipeVersionID {
			continue
		}
		if precision != "" && changed(st.RecipeVersions[i].Precision, precision) {
			return false, "precision changed"
		}
		return true, ""
	}
	return false, "recipe version not resolvable"
}

// FeasibleCoveredPoints returns the certified input/output envelope: points a
// conservative coverage check may promise simultaneously (R1 §5).
func FeasibleCoveredPoints(points []domain.FeasiblePoint) []domain.FeasiblePoint {
	out := make([]domain.FeasiblePoint, 0, len(points))
	for _, p := range points {
		if ValidateFeasiblePoint(p) == nil {
			out = append(out, p)
		}
	}
	return out
}
