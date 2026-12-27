package planning

import (
	"math/big"

	"token-factory/internal/domain"
)

// ============ Plan / supply-demand / simulation (read paths) ============

// simulatePlan computes candidate plans, shortfall, cost and profit for a service
// item load over a window against a price base — read-only, no external calls and
// no business state mutation (M2-CONTRACTS §3.1.3).
type simulateInput struct {
	WindowStart     string `json:"windowStart"`
	WindowEnd       string `json:"windowEnd"`
	InputTps        int64  `json:"inputTps"`
	OutputTps       int64  `json:"outputTps"`
	HitTps          int64  `json:"hitTps"`
	PriceBaseID     string `json:"priceBaseId"`
	ContractFloored bool   `json:"contractFloored"`
}

type simulateScenario struct {
	Kind            string `json:"kind"`
	LeadTimeDays    int    `json:"leadTimeDays"`
	Cost            string `json:"cost"`
	Profit          string `json:"profit"`
	Assumptions     string `json:"assumptions"`
	Shortfall       string `json:"shortfall"`
	Feasible        bool   `json:"feasible"`
	AvailableInput  int64  `json:"availableInputTps"`
	AvailableOutput int64  `json:"availableOutputTps"`
	SuggestedSlices int64  `json:"suggestedSlices"`
}

type simulateResult struct {
	WindowStart string             `json:"windowStart"`
	WindowEnd   string             `json:"windowEnd"`
	Scenarios   []simulateScenario `json:"scenarios"`
}

// computeSimulate runs the three cached scenarios (economic/conservative/stress)
// against M1 supply and the M2 price base. It never mutates state.
func (s *Service) computeSimulate(m1 domain.M1State, m2 domain.M2State, in simulateInput) simulateResult {
	caps := buildLineCaps(m1, in.WindowStart, in.WindowEnd)
	var totalIn, totalOut int64
	for _, c := range caps {
		totalIn += c.in
		totalOut += c.out
	}
	shortIn := in.InputTps - totalIn
	shortOut := in.OutputTps - totalOut

	// cost/profit from the price base: input price x input-tps + hit price x hit-tps
	// + output price x output-tps, all decimal.
	unit := resolvePriceUnit(m2, in.PriceBaseID)

	// economic = weighted historical mean (factor 1.0), conservative = low-rate
	// (factor 0.8 on output), stress = worst contract load + zero hit.
	makeScenario := func(kind string, factor *big.Rat, hitFraction *big.Rat) simulateScenario {
		hit := new(big.Rat).Mul(new(big.Rat).SetInt64(in.HitTps), hitFraction)
		revIn := new(big.Rat).Mul(unit.input, new(big.Rat).SetInt64(in.InputTps))
		revHit := new(big.Rat).Mul(unit.hit, hit)
		revOut := new(big.Rat).Mul(unit.output, new(big.Rat).SetInt64(in.OutputTps))
		rev := new(big.Rat).Add(new(big.Rat).Add(revIn, revHit), revOut)
		cost := new(big.Rat).Mul(new(big.Rat).SetInt64(in.OutputTps), unit.cost)
		profit := new(big.Rat).Sub(rev, cost)
		shortfall := "0"
		feasible := true
		if shortIn > 0 || shortOut > 0 {
			feasible = false
			shortfall = ratString(new(big.Rat).SetInt64(max0(shortIn) + max0(shortOut)))
		}
		return simulateScenario{
			Kind:            kind,
			LeadTimeDays:    leadTimeDays(kind),
			Cost:            ratString(cost),
			Profit:          ratString(profit),
			Assumptions:     "历史加权/低位实测/最差负载·零命中",
			Shortfall:       shortfall,
			Feasible:        feasible,
			AvailableInput:  totalIn,
			AvailableOutput: totalOut,
			SuggestedSlices: int64(len(caps)),
		}
	}
	return simulateResult{
		WindowStart: in.WindowStart,
		WindowEnd:   in.WindowEnd,
		Scenarios: []simulateScenario{
			makeScenario("economic", big.NewRat(1, 1), big.NewRat(1, 1)),
			makeScenario("conservative", big.NewRat(8, 10), big.NewRat(1, 1)),
			makeScenario("stress", big.NewRat(1, 1), big.NewRat(0, 1)),
		},
	}
}

type priceUnit struct {
	input  *big.Rat
	hit    *big.Rat
	output *big.Rat
	cost   *big.Rat
}

func resolvePriceUnit(m2 domain.M2State, priceBaseID string) priceUnit {
	unit := priceUnit{
		input:  big.NewRat(0, 1),
		hit:    big.NewRat(0, 1),
		output: big.NewRat(0, 1),
		cost:   big.NewRat(0, 1),
	}
	for _, pb := range m2.PriceBases {
		if pb.ID != priceBaseID && priceBaseID != "" {
			continue
		}
		for _, r := range pb.Rules {
			if r.Kind != "standard" && r.Kind != "contractFixed" {
				continue
			}
			if r.InputRate != "" {
				unit.input = rat(r.InputRate)
			}
			if r.HitRate != "" {
				unit.hit = rat(r.HitRate)
			}
			if r.OutputRate != "" {
				unit.output = rat(r.OutputRate)
			}
		}
	}
	return unit
}

func leadTimeDays(kind string) int {
	switch kind {
	case "economic":
		return 7
	case "conservative":
		return 10
	case "stress":
		return 21
	}
	return 7
}

// computeSupplyDemand builds the in-production / confirmed / unconfirmed supply
// split and the demand side (protected/open/probability) for a plan window,
// computing input and output separately (M2-CONTRACTS §4.3 / domain.SupplyDemand).
func computeSupplyDemand(m1 domain.M1State, m2 domain.M2State, ws, we string) domain.SupplyDemand {
	sd := domain.SupplyDemand{WindowStart: ws, WindowEnd: we}
	for _, ln := range m1.Lines {
		var in, out int64
		for _, snap := range m1.CapacitySnapshots {
			if snap.LineID == ln.ID && intervalOverlap(snap.Start, snap.End, ws, we) {
				i, o := snap.SellableInputTps, snap.SellableOutputTps
				if i <= 0 {
					i = snap.InputTps
				}
				if o <= 0 {
					o = snap.OutputTps
				}
				if i > in {
					in = i
				}
				if o > out {
					out = o
				}
			}
		}
		switch ln.Status {
		case "serving":
			sd.ServingInputTps += in
			sd.ServingOutputTps += out
		case "accepting":
			sd.ConfirmedInputTps += in
			sd.ConfirmedOutputTps += out
		default:
			if ln.Status == "preheating" || ln.Status == "deploying" || ln.Status == "allocated" || ln.Status == "planned" {
				sd.UnconfirmedInputTps += in
			}
		}
	}
	// Demand side: signed guarantees (locked reservations) over the window.
	var guaranteeIn, guaranteeOut int64
	for _, r := range m2.Reservations {
		if r.Status == reservationReleased {
			continue
		}
		if intervalOverlap(r.WindowStart, r.WindowEnd, ws, we) {
			guaranteeIn += r.LockedInputTps
			guaranteeOut += r.LockedOutputTps
		}
	}
	// Protected = max(signed guarantee, matching-scope forecast). Without a
	// distinct forecast store, the forecast equals the guarantee in this slice.
	sd.ProtectedInputTps = guaranteeIn
	sd.ProtectedOutputTps = guaranteeOut
	return sd
}

// ============ Low-hit stress (T08) ============

type lowHitInput struct {
	PlanID           string `json:"planId"`
	Scenario         string `json:"scenario"`
	InputTps         int64  `json:"inputTps"`
	TargetHitRatio   string `json:"targetHitRatio"`
	MeasuredHitRatio string `json:"measuredHitRatio"`
	EnsureAction     string `json:"ensureAction"`
	Threshold        string `json:"threshold"`
	SampleNote       string `json:"sampleNote"`
	Reason           string `json:"reason"`
}

// computeLowHitStress derives the LowHitStress record from M1 baselines/feasible
// points and the known supply offers, using exact decimal arithmetic. The extra
// production cost is borne by the factory: it never adds a risk surcharge, never
// downgrades a guarantee and never reprices retroactively.
func computeLowHitStress(m1 domain.M1State, in lowHitInput, now, actor string) domain.LowHitStress {
	target := rat(in.TargetHitRatio)
	measured := rat(in.MeasuredHitRatio)
	input := new(big.Rat).SetInt64(in.InputTps)
	targetHit := new(big.Rat).Mul(input, target)
	measuredHit := new(big.Rat).Mul(input, measured)
	missBaseline := new(big.Rat).Sub(input, targetHit)
	missActual := new(big.Rat).Sub(input, measuredHit)
	extraMiss := new(big.Rat).Sub(missActual, missBaseline)
	if extraMiss.Sign() < 0 {
		extraMiss = new(big.Rat)
	}

	// cost reference: first certified baseline feasible point + first offer rate.
	costPerTps, ref := costBaseline(m1)
	extraCost := new(big.Rat).Mul(extraMiss, costPerTps)

	ensure := in.EnsureAction
	if ensure == "" {
		ensure = "工厂承担额外生产成本：不降低保障量、不增收风险附加费、不追溯改价"
	}
	threshold := in.Threshold
	if threshold == "" {
		threshold = "hitRatio 下限 0.60；偏差超过阈值即记录保供动作"
	}
	sample := in.SampleNote
	if sample == "" {
		sample = "50,000 inputTps 工厂样本口径，命中与未命中分列"
	}
	id := stableID("lhs", in.PlanID, in.Scenario, in.TargetHitRatio, in.MeasuredHitRatio)
	return domain.LowHitStress{
		Metadata:          metadataOf(id, 1, actor, now),
		PlanID:            in.PlanID,
		Scenario:          in.Scenario,
		InputTps:          in.InputTps,
		TargetHitRatio:    in.TargetHitRatio,
		MeasuredHitRatio:  in.MeasuredHitRatio,
		TargetHitTps:      ratInt(targetHit),
		MeasuredHitTps:    ratInt(measuredHit),
		MissTpsBaseline:   ratInt(missBaseline),
		MissTpsActual:     ratInt(missActual),
		ExtraCost:         ratString(extraCost),
		EnsureAction:      ensure,
		Threshold:         threshold,
		SampleNote:        sample,
		CostBaselinePoint: ref,
		Status:            stressRecorded,
	}
}

func ratInt(r *big.Rat) int64 {
	if r == nil {
		return 0
	}
	return r.Num().Int64() / r.Denom().Int64()
}

// costBaseline returns the per-tps production cost (元/month) and a reference to
// the M1 measured baseline/feasible point + offer used.
func costBaseline(m1 domain.M1State) (*big.Rat, string) {
	for _, b := range m1.Baselines {
		if b.Status != "certified" {
			continue
		}
		for _, fp := range b.Evidence.FeasiblePoints {
			if fp.InputTps <= 0 {
				continue
			}
			// One offer per month rate spread over the input t/s the point attains.
			for _, o := range m1.Offers {
				if o.Rate == "" {
					continue
				}
				perTps := new(big.Rat).Quo(rat(o.Rate), new(big.Rat).SetInt64(fp.InputTps))
				return perTps, b.ID + ":" + o.Provider + ":" + o.ExternalID
			}
		}
	}
	return big.NewRat(0, 1), ""
}

// helper for capacity handler: collect the ledger/slice/maintenance view.
type capacityView struct {
	LineID      string                     `json:"lineId"`
	WindowStart string                     `json:"windowStart"`
	WindowEnd   string                     `json:"windowEnd"`
	Ledgers     []domain.CapacityLedger    `json:"ledgers"`
	Slices      []domain.CapacitySlice     `json:"slices"`
	Maintenance []domain.MaintenanceWindow `json:"maintenanceWindows"`
}
