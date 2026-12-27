package commerce

import (
	"fmt"
	"math/big"
	"strconv"
	"strings"
	"time"

	"token-factory/internal/domain"
)

// ============ decimal helpers (元 precise, no float) ============

func rat(s string) *big.Rat {
	s = strings.TrimSpace(s)
	if s == "" || s == "0" {
		return new(big.Rat)
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok {
		return new(big.Rat)
	}
	return r
}

// ratStr renders a rational to prec decimal places (decimal strings exchange).
func ratStr(r *big.Rat, prec int) string {
	return r.FloatString(prec)
}

// unit converts a t/s throughput over a day-window into "millions of tokens":
// tokens = tps * 86400 * days / 1e6.
func unit(tps int64, days int) *big.Rat {
	r := new(big.Rat).SetInt64(tps)
	r.Mul(r, new(big.Rat).SetInt64(86400))
	r.Mul(r, new(big.Rat).SetInt64(int64(days)))
	r.Quo(r, new(big.Rat).SetInt64(1_000_000))
	return r
}

// ============ T01 requirement normalization (pure) ============

// NormalizeSpec folds one of the three T01 business spec forms into the same
// dual dimension (inputTps, outputTps), keeping the derivation kind and the
// rule version. See docs/v2/contracts/M2-CONTRACTS.md §3.1.
func NormalizeSpec(in domain.RequirementInput) (domain.ServiceSpec, error) {
	var input, output int64
	switch in.Kind {
	case "independent":
		input, output = in.InputTps, in.OutputTps
	case "ratio":
		a, b, err := parseRatio(in.IORatio)
		if err != nil {
			return domain.ServiceSpec{}, err
		}
		output = in.OutputTps
		input = output * a / b
	case "units":
		input, output = int64(in.Units)*in.UnitInputTps, int64(in.Units)*in.UnitOutputTps
	default:
		return domain.ServiceSpec{}, fmt.Errorf("unknown requirement kind %q", in.Kind)
	}
	if input <= 0 || output <= 0 {
		return domain.ServiceSpec{}, fmt.Errorf("normalized throughput must be positive")
	}
	// Burst/window/timezone/calendar constraints apply outside the pure fold.
	spec := domain.ServiceSpec{
		InputTps:    input,
		OutputTps:   output,
		Derivation:  in.Kind,
		RuleVersion: ruleVersion,
	}
	return spec, nil
}

// parseRatio parses an "a:b" input:output token ratio into (a, b).
func parseRatio(s string) (int64, int64, error) {
	s = strings.TrimSpace(s)
	parts := strings.SplitN(s, ":", 2)
	if len(parts) != 2 {
		return 0, 0, fmt.Errorf("invalid ioRatio %q", s)
	}
	a, errA := strconv.ParseInt(strings.TrimSpace(parts[0]), 10, 64)
	b, errB := strconv.ParseInt(strings.TrimSpace(parts[1]), 10, 64)
	if errA != nil || errB != nil || b == 0 || a <= 0 {
		return 0, 0, fmt.Errorf("invalid ioRatio %q", s)
	}
	return a, b, nil
}

// ============ quote/contract price pure function ============

// standardRates extracts the standard price cell; contractFixed closes any
// additional discount (R5: fixed成交价 closes extra discount, empty factor = 1,
// empty discount = 1).
type rates struct {
	input  *big.Rat
	hit    *big.Rat
	output *big.Rat
	factor *big.Rat
	disc   *big.Rat
	fixed  bool
}

func extractRates(p domain.PriceBase) rates {
	r := rates{factor: big.NewRat(1, 1), disc: big.NewRat(1, 1)}
	for _, rule := range p.Rules {
		if rule.Kind == "contractFixed" {
			r.fixed = true
		}
		if rule.Kind == "standard" {
			r.input = rat(rule.InputRate)
			r.hit = rat(rule.HitRate)
			r.output = rat(rule.OutputRate)
			if rule.Factor != "" {
				r.factor = rat(rule.Factor)
			}
			if rule.Discount != "" {
				r.disc = rat(rule.Discount)
			}
		}
	}
	if r.fixed {
		// Fixed成交价: close extra discount and force the fractional factor to 1.
		r.disc = big.NewRat(1, 1)
		r.factor = big.NewRat(1, 1)
	}
	return r
}

// computeScenarios is THE pure quote function shared by quote simulation and
// saved quotes (R3 §3.5.1). It produces the three cached scenarios (economic =
// historical weighted mean, conservative = low measured, stress = worst contract
// load + zero-hit) with lead time, cost, profit, assumptions, shortfall and
// validity. The guaranteed spec (input/output) is NEVER reduced by a low hit
// ratio (T08): hit only affects the internal cost, and the extra cost is borne
// by the factory (no risk surcharge, no retroactive repricing).
func computeScenarios(spec domain.ServiceSpec, price domain.PriceBase, from, to string, now string) []domain.QuoteScenario {
	r := extractRates(price)
	days := windowDays(from, to)
	if days < 1 {
		days = 1
	}
	// Scenario hit-ratio assumptions.
	type scenario struct {
		kind     string
		hitRatio *big.Rat
		lead     int
	}
	hits := []scenario{
		{"economic", big.NewRat(70, 100), 7},
		{"conservative", big.NewRat(30, 100), 10},
		{"stress", big.NewRat(0, 100), 21},
	}

	inputM := unit(spec.InputTps, days)
	outputM := unit(spec.OutputTps, days)

	out := make([]domain.QuoteScenario, 0, len(hits))
	baseCost := economicCost(inputM, outputM, r)
	for _, sc := range hits {
		hitM := new(big.Rat).Mul(inputM, sc.hitRatio)
		missM := new(big.Rat).Sub(inputM, hitM)

		// internal production cost = miss(hit reprocessing at full input rate +
		// output regeneration) + hit(cache-served at hit rate).
		cost := new(big.Rat).Add(
			new(big.Rat).Mul(missM, r.input),
			new(big.Rat).Mul(hitM, r.hit),
		)
		cost.Add(cost, new(big.Rat).Mul(outputM, r.output))
		// Factor is always 1 here (timing factors are M3); apply factor to base.
		cost.Mul(cost, r.factor)

		// Revenue at discounted rates (fixed成交价 has disc=1).
		revenue := new(big.Rat).Add(
			new(big.Rat).Add(new(big.Rat).Mul(inputM, r.input), new(big.Rat).Mul(hitM, r.hit)),
			new(big.Rat).Mul(outputM, r.output),
		)
		revenue.Mul(revenue, r.disc)

		profit := new(big.Rat).Sub(revenue, cost)
		extra := new(big.Rat).Sub(cost, baseCost)
		if extra.Sign() < 0 {
			extra = new(big.Rat)
		}

		assumptions := fmt.Sprintf("hit=%s factor=%s discount=%s windowDays=%d", ratStr(sc.hitRatio, 2), ratStr(r.factor, 2), ratStr(r.disc, 2), days)
		shortfall := ""
		if sc.kind == "stress" {
			shortfall = ratStr(missM, 2) + "M miss tokens"
		}
		_ = extra // reserved: extraCost is a factory-borne field, not a surcharge.

		out = append(out, domain.QuoteScenario{
			Kind:             sc.kind,
			HitRatio:         ratStr(sc.hitRatio, 2),
			LeadTimeDays:     sc.lead,
			EarliestDelivery: shiftDays(now, sc.lead),
			Cost:             ratStr(cost, 4),
			Profit:           ratStr(profit, 4),
			Assumptions:      assumptions,
			Shortfall:        shortfall,
			ValidUntil:       shiftDays(now, 30),
		})
	}
	return out
}

// economicCost is the economic-scenario cost, used only to bound extra-cost
// comparisons (never charged back — the extra cost is factory-borne).
func economicCost(inputM, outputM *big.Rat, r rates) *big.Rat {
	hitM := new(big.Rat).Mul(inputM, big.NewRat(70, 100))
	missM := new(big.Rat).Sub(inputM, hitM)
	cost := new(big.Rat).Add(
		new(big.Rat).Mul(missM, r.input),
		new(big.Rat).Mul(hitM, r.hit),
	)
	cost.Add(cost, new(big.Rat).Mul(outputM, r.output))
	cost.Mul(cost, r.factor)
	return cost
}

// shiftDays returns now shifted by n days in RFC3339.
func shiftDays(now string, n int) string {
	t, err := time.Parse(time.RFC3339, now)
	if err != nil {
		return now
	}
	return t.UTC().AddDate(0, 0, n).Format(time.RFC3339)
}