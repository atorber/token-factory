package pricing

import (
	"errors"
	"math/big"
	"strings"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// Config is the fully-resolved pricing context for one evaluation. Evaluate is
// pure: given the same input + config it returns the same snapshot and never
// writes business state (R5 §3.2.3 报价与成交共用同一纯函数).
type Config struct {
	// Rates is the base rate already resolved through the priority ladder
	// (合同固定成交价 > 协议基价 > 标准价). Rates are 元/百万 tokens.
	Rates Rates

	// TimeBandFactor multiplicatively scales the unit price (分时系数);
	// empty defaults to "1". Fixed prices suppress it (固定价不叠折).
	TimeBandFactor string

	// Discount is the single winning authorized discount (服务项→合同→客户
	// 首个有效); empty defaults to "1". Fixed prices suppress it.
	Discount string

	// TierSteps is the active ladder (阶梯累进). Empty => no tiering.
	// Each step is a left-closed right-open bracket with its own factor.
	TierSteps []domain.TierStep

	// PackageRemaining is the still-unconsumed billable INPUT tokens of the
	// winning active package (套餐抵扣默认先套餐后阶梯: the package takes
	// tokens off the top before the ladder is applied).
	PackageRemaining int64

	// Currency and Precision describe the contract settlement currency and the
	// number of fractional digits in its minimum unit (舍入到最小单位). Default
	// "CNY" with 2 fractional digits.
	Currency  string
	Precision int

	// EndAt optionally enables the cross-midnight split (T13 跨午夜拆两段).
	// When set and crossing a midnight boundary relative to AcceptedAt, the
	// request tokens are apportioned into two segments; both keep the accepted
	// price (跨段保持受理价).
	EndAt string
}

// Rates is the resolved base price in 元/百万 tokens before factors.
type Rates struct {
	InputRate  string // 未命中价 U
	HitRate    string // 命中价 H
	OutputRate string // 输出价 O
	Fixed      bool   // 合同固定成交价: suppress time-band/tier/discount factors
}

// DefaultCurrency and DefaultPrecision are the monetary fallbacks.
const (
	DefaultCurrency  = "CNY"
	DefaultPrecision = 2
)

// Evaluate computes the frozen acceptance-time price snapshot (R5/T13). It is
// the single pure function shared by real execution and price simulation.
func Evaluate(in platform.PricingInput, cfg Config) (domain.PriceSnapshot, error) {
	if strings.TrimSpace(in.AcceptedAt) == "" {
		return domain.PriceSnapshot{}, errors.New("acceptedAt is required")
	}
	currency := cfg.Currency
	if currency == "" {
		currency = DefaultCurrency
	}
	precision := cfg.Precision
	if precision <= 0 {
		precision = DefaultPrecision
	}

	inputRate, ok := ratFromDecimal(strings.TrimSpace(cfg.Rates.InputRate))
	if !ok {
		return domain.PriceSnapshot{}, errors.New("invalid inputRate")
	}
	hitRate, ok := ratFromDecimal(strings.TrimSpace(cfg.Rates.HitRate))
	if !ok {
		// Hit shares the input rate when omitted.
		hitRate = new(big.Rat).Set(inputRate)
	}
	outputRate, ok := ratFromDecimal(strings.TrimSpace(cfg.Rates.OutputRate))
	if !ok {
		return domain.PriceSnapshot{}, errors.New("invalid outputRate")
	}

	timeBandFactor := factorOrOne(cfg.TimeBandFactor)
	discount := factorOrOne(cfg.Discount)
	fixed := cfg.Rates.Fixed

	miss := in.InputTokens - in.HitTokens // 未命中 U = input − hit
	if miss < 0 {
		miss = 0
	}

	tfRat, _ := ratFromDecimal(timeBandFactor)
	dcRat, _ := ratFromDecimal(discount)
	if fixed {
		// 固定成交价关闭额外折扣/固定价不叠折: suppress all factors.
		tfRat, dcRat = big.NewRat(1, 1), big.NewRat(1, 1)
	}

	// Build chargeable segments (tier ladder + cross-midnight).
	segments, err := buildSegments(in, miss, inputRate, hitRate, outputRate, tfRat, dcRat, cfg, fixed)
	if err != nil {
		return domain.PriceSnapshot{}, err
	}

	snap := domain.PriceSnapshot{
		AcceptedAt:     in.AcceptedAt,
		UnitInputRate:  ratDec(inputRate),
		UnitHitRate:    ratDec(hitRate),
		UnitOutputRate: ratDec(outputRate),
		Segments:       segments,
		Currency:       currency,
		Precision:      precision,
	}
	if !fixed {
		snap.TimeBandFactor = timeBandFactor
		snap.Discount = discount
	}
	return snap, nil
}

// tokenSplit is an integer-token partition across one or more segments; amounts
// are computed as exact rationals afterwards.
type tokenPart struct {
	miss int64
	hit  int64
	out  int64
}

// buildSegments partitions miss/hit/output tokens across tier brackets and, when
// EndAt crosses midnight, further across two time windows. Amounts are exact
// rationals: (miss*in + hit*hit + out*out)/1e6 * tf * discount * tierFactor.
func buildSegments(in platform.PricingInput, miss int64, inRate, hitRate, outRate, tf, dc *big.Rat, cfg Config, fixed bool) ([]domain.ChargeSegment, error) {
	// 套餐先抵扣: the active package's remaining tokens cover input tokens (miss
	// first, then hit) BEFORE the tier ladder and before billing; the ladder then
	// applies only to the remaining billable input (缺省先套餐后阶梯).
	billMiss, billHit := miss, in.HitTokens
	if cfg.PackageRemaining > 0 && in.InputTokens > 0 {
		cover := cfg.PackageRemaining
		if cover > in.InputTokens {
			cover = in.InputTokens
		}
		if cover >= billMiss {
			cover -= billMiss
			billMiss = 0
		} else {
			billMiss -= cover
			cover = 0
		}
		if cover > 0 {
			if cover >= billHit {
				billHit = 0
			} else {
				billHit -= cover
			}
		}
	}
	chargeInput := billMiss + billHit

	// Determine ladder brackets: chargeable input volume distributed across
	// [from,to) steps. Output tokens are billed flat (no tier; 推理 Token 已
	// 在输出内不得重复计费) and folded into the last bracket segment.
	type bracket struct {
		factor string
		weight *big.Rat // fraction of chargeable input in this bracket
	}
	var brackets []bracket
	if len(cfg.TierSteps) > 0 && chargeInput > 0 {
		remaining := chargeInput
		for _, st := range cfg.TierSteps {
			from := st.From
			to := st.To
			if remaining <= 0 {
				break
			}
			if to > 0 && from >= to {
				continue
			}
			var span int64
			if to <= 0 {
				span = remaining
			} else {
				if remaining <= from {
					continue
				}
				span = to - from
				if span > remaining {
					span = remaining
				}
			}
			if span <= 0 {
				continue
			}
			remaining -= span
			w := new(big.Rat).SetFrac64(span, chargeInput)
			brackets = append(brackets, bracket{factor: factorOrOne(st.Factor), weight: w})
		}
		// fallthrough: tokens beyond the last To (or no explicit open step)
		if remaining > 0 {
			w := new(big.Rat).SetFrac64(remaining, chargeInput)
			brackets = append(brackets, bracket{factor: "1", weight: w})
		}
	} else {
		if chargeInput > 0 {
			brackets = append(brackets, bracket{factor: "1", weight: new(big.Rat).SetInt64(1)})
		}
	}

	// If no chargeable input but there is output (e.g. fully package-covered
	// input), still emit one bracket to carry the output charge.
	if len(brackets) == 0 && in.OutputTokens > 0 {
		brackets = append(brackets, bracket{factor: "1", weight: new(big.Rat)})
	}

	var parts []tokenPart
	var factors []*big.Rat
	for i, b := range brackets {
		// Apportion billable miss/hit by bracket weight (rational, exact).
		missRat := new(big.Rat).Mul(new(big.Rat).SetInt64(billMiss), b.weight)
		hitRat := new(big.Rat).Mul(new(big.Rat).SetInt64(billHit), b.weight)
		mi := ratFloorInt(missRat)
		hi := ratFloorInt(hitRat)
		last := i == len(brackets)-1
		if last {
			// Original output folded into the final bracket.
			parts = append(parts, tokenPart{miss: mi, hit: hi, out: in.OutputTokens})
		} else {
			parts = append(parts, tokenPart{miss: mi, hit: hi, out: 0})
		}
		tierFactor := b.factor
		if fixed {
			tierFactor = "1"
		}
		f, _ := ratFromDecimal(tierFactor)
		factors = append(factors, f)
	}

	// amountBase(miss,hit,out) = (miss*in + hit*hit + out*out)/1e6
	denom := new(big.Rat).SetInt64(1_000_000)
	// common time+fitted factor multiplier applied outside tier.
	commons := ratTimes(tf, dc)

	segs := make([]domain.ChargeSegment, 0, len(parts))
	for i, p := range parts {
		cur := ratFromInt(p.miss)
		cur = ratTimes(cur, inRate)
		cur = ratPlus(cur, ratTimes(ratFromInt(p.hit), hitRate))
		cur = ratPlus(cur, ratTimes(ratFromInt(p.out), outRate))
		cur.Quo(cur, denom)
		cur.Mul(cur, commons)
		cur.Mul(cur, factors[i])
		segs = append(segs, domain.ChargeSegment{
			SegmentIndex: i,
			InputTokens:  p.miss + p.hit,
			HitTokens:    p.hit,
			OutputTokens: p.out,
			Amount:       ratDec(cur),
		})
	}

	// Cross-midnight: split into two time windows, keeping the accepted price.
	if cfg.EndAt != "" {
		var err error
		segs, err = splitMidnight(segs, in.AcceptedAt, cfg.EndAt)
		if err != nil {
			return nil, err
		}
	}

	// Fill time windows when there is a single undated segment.
	if len(segs) == 1 {
		segs[0].StartAt = in.AcceptedAt
		segs[0].EndAt = cfg.EndAt
	}
	return segs, nil
}

// splitMidnight splits segments across a midnight boundary into two time
// windows proportionally to wall-clock duration. Both halves keep the original
// per-segment amount apportioned by time fraction, so the accepted price is
// held across the split (跨段保持受理价).
func splitMidnight(segs []domain.ChargeSegment, acceptedAt, endAt string) ([]domain.ChargeSegment, error) {
	start, err := time.Parse(time.RFC3339, acceptedAt)
	if err != nil {
		return nil, errors.New("invalid acceptedAt")
	}
	end, err := time.Parse(time.RFC3339, endAt)
	if err != nil {
		return nil, errors.New("invalid endAt")
	}
	// find the first midnight strictly after start
	mid := time.Date(start.Year(), start.Month(), start.Day()+1, 0, 0, 0, 0, start.Location())
	if !end.After(mid) {
		return segs, nil // no midnight crossing
	}
	total := end.Sub(start).Seconds()
	if total <= 0 {
		return segs, nil
	}
	firstFrac := new(big.Rat).SetFrac64(int64(mid.Sub(start).Seconds()), int64(total))
	if firstFrac.Cmp(big.NewRat(1, 1)) > 0 {
		firstFrac = big.NewRat(1, 1)
	}
	midVal := mid.Format(time.RFC3339)
	out := make([]domain.ChargeSegment, 0, len(segs)*2)
	for _, s := range segs {
		amt, _ := ratFromDecimal(s.Amount)
		firstAmt := ratTimes(amt, firstFrac)
		secondAmt := ratMinus(amt, firstAmt)
		// apportion tokens proportionally to the first window
		fracF := new(big.Rat).Quo(firstAmt, amtIfZero(amt))
		firstIn := ratFloorInt(new(big.Rat).Mul(new(big.Rat).SetInt64(s.InputTokens), fracF))
		firstHit := ratFloorInt(new(big.Rat).Mul(new(big.Rat).SetInt64(s.HitTokens), fracF))
		firstOut := ratFloorInt(new(big.Rat).Mul(new(big.Rat).SetInt64(s.OutputTokens), fracF))
		out = append(out,
			domain.ChargeSegment{SegmentIndex: len(out), StartAt: acceptedAt, EndAt: midVal,
				InputTokens: firstIn, HitTokens: firstHit, OutputTokens: firstOut, Amount: ratDec(firstAmt)},
			domain.ChargeSegment{SegmentIndex: len(out) + 1, StartAt: midVal, EndAt: endAt,
				InputTokens: s.InputTokens - firstIn, HitTokens: s.HitTokens - firstHit,
				OutputTokens: s.OutputTokens - firstOut, Amount: ratDec(secondAmt)},
		)
	}
	return out, nil
}

func amtIfZero(r *big.Rat) *big.Rat {
	if r != nil && r.Sign() != 0 {
		return r
	}
	return big.NewRat(1, 1)
}

func ratFloorInt(r *big.Rat) int64 {
	q := new(big.Int)
	q.Quo(r.Num(), r.Denom())
	if r.Sign() < 0 {
		q.Sub(q, big.NewInt(1))
	}
	return q.Int64()
}

func ratFromInt(v int64) *big.Rat { return new(big.Rat).SetInt64(v) }
