package pricing

import (
	"math/big"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

func snapshotTotal(snap domain.PriceSnapshot) string {
	total := new(big.Rat)
	for _, seg := range snap.Segments {
		r, ok := new(big.Rat).SetString(seg.Amount)
		if !ok {
			total.Add(total, new(big.Rat))
			continue
		}
		total.Add(total, r)
	}
	return ratDec(total)
}

func TestEvaluateBaseT13(t *testing.T) {
	in := platform.PricingInput{
		AcceptedAt:  "2026-01-15T10:00:00Z",
		InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000,
	}
	cfg := Config{Rates: Rates{InputRate: "2", HitRate: "0.5", OutputRate: "8"}}
	snap, err := Evaluate(in, cfg)
	if err != nil {
		t.Fatalf("Evaluate: %v", err)
	}
	// U=8000, H=12000, O=5000 → (8000*2+12000*0.5+5000*8)/1e6 = 0.062
	if got := snapshotTotal(snap); got != "0.062" {
		t.Fatalf("base amount = %s, want 0.062", got)
	}
	if snap.UnitInputRate != "2" || snap.UnitHitRate != "0.5" || snap.UnitOutputRate != "8" {
		t.Fatalf("unit rates wrong: %+v", snap)
	}
}

func TestEvaluateValleyTimesDiscount(t *testing.T) {
	in := platform.PricingInput{AcceptedAt: "2026-01-15T10:00:00Z", InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000}
	cfg := Config{Rates: Rates{InputRate: "2", HitRate: "0.5", OutputRate: "8"}, TimeBandFactor: "0.5", Discount: "0.8"}
	snap, err := Evaluate(in, cfg)
	if err != nil {
		t.Fatalf("Evaluate: %v", err)
	}
	// 0.062 × 0.5 × 0.8 = 0.0248
	if got := snapshotTotal(snap); got != "0.0248" {
		t.Fatalf("valley+discount amount = %s, want 0.0248", got)
	}
	if snap.TimeBandFactor != "0.5" || snap.Discount != "0.8" {
		t.Fatalf("factors not held: %+v", snap)
	}
}

func TestEvaluateFixedPriceNoStacking(t *testing.T) {
	in := platform.PricingInput{AcceptedAt: "2026-01-15T10:00:00Z", InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000}
	cfg := Config{Rates: Rates{InputRate: "2", HitRate: "0.5", OutputRate: "8", Fixed: true}, TimeBandFactor: "0.5", Discount: "0.8"}
	snap, err := Evaluate(in, cfg)
	if err != nil {
		t.Fatalf("Evaluate: %v", err)
	}
	// fixed price closes time band + discount → base 0.062
	if got := snapshotTotal(snap); got != "0.062" {
		t.Fatalf("fixed amount = %s, want 0.062", got)
	}
	if snap.TimeBandFactor != "" || snap.Discount != "" {
		t.Fatalf("fixed price must not carry factors: %+v", snap)
	}
}

func TestEvaluateCrossMidnight(t *testing.T) {
	in := platform.PricingInput{AcceptedAt: "2026-01-01T23:00:00Z", InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000}
	cfg := Config{
		Rates: Rates{InputRate: "2", HitRate: "0.5", OutputRate: "8"},
		EndAt: "2026-01-02T01:00:00Z",
	}
	snap, err := Evaluate(in, cfg)
	if err != nil {
		t.Fatalf("Evaluate: %v", err)
	}
	if len(snap.Segments) != 2 {
		t.Fatalf("cross-midnight segments = %d, want 2", len(snap.Segments))
	}
	// accepted price held across the split → total unchanged.
	if got := snapshotTotal(snap); got != "0.062" {
		t.Fatalf("cross-midnight total = %s, want 0.062", got)
	}
	if snap.Segments[0].EndAt != "2026-01-02T00:00:00Z" || snap.Segments[1].StartAt != "2026-01-02T00:00:00Z" {
		t.Fatalf("midnight boundary wrong: %+v", snap.Segments)
	}
}

func TestEvaluateTierSplit(t *testing.T) {
	in := platform.PricingInput{AcceptedAt: "2026-01-15T10:00:00Z", InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000}
	cfg := Config{
		Rates:     Rates{InputRate: "2", HitRate: "0.5", OutputRate: "8"},
		TierSteps: []domain.TierStep{{From: 0, To: 10000, Factor: "1"}, {From: 10000, Factor: "0.5"}},
	}
	snap, err := Evaluate(in, cfg)
	if err != nil {
		t.Fatalf("Evaluate: %v", err)
	}
	if len(snap.Segments) != 2 {
		t.Fatalf("tier segments = %d, want 2", len(snap.Segments))
	}
	// 8000 miss / 12000 hit split 50/50 across the two brackets; output folded
	// into the last bracket. tier0=(4000*2+6000*0.5)/1e6=0.011,
	// tier1=((4000*2+6000*0.5+5000*8)/1e6)*0.5=0.0255 → total 0.0365.
	if got := snapshotTotal(snap); got != "0.0365" {
		t.Fatalf("tier amount = %s, want 0.0365", got)
	}
}

func TestByKindPriority(t *testing.T) {
	rules := ByKind{
		{Kind: "standard", InputRate: "2", OutputRate: "8"},
		{Kind: "agreement", InputRate: "1.5", OutputRate: "7"},
		{Kind: "contractFixed", InputRate: "1", OutputRate: "5"},
	}
	w := rules.winning()
	if w == nil || w.Kind != "contractFixed" || w.InputRate != "1" {
		t.Fatalf("winning = %+v, want contractFixed", w)
	}
}
