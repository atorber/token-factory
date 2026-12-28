package quality

import (
	"errors"
	"testing"

	"token-factory/internal/domain"
)

func baseRecipe() domain.RecipeVersion {
	return domain.RecipeVersion{
		Metadata:     domain.Metadata{ID: "recipe-1", FactoryID: domain.DefaultFactoryID, Revision: 1},
		ModelDigest:  "md-1",
		EngineDigest: "ed-1",
		Topology:     "mixed",
		Precision:    "fp16",
		Parallelism:  "tp2",
		CacheConfig:  "prefix-1k",
	}
}

func fingerprint() QualificationFingerprint {
	return BuildFingerprint(baseRecipe(), "A100-80G", "env-1")
}

func TestFingerprintEmptyDiffIsCompatible(t *testing.T) {
	f := fingerprint()
	if d := f.Diff(f); len(d) != 0 {
		t.Fatalf("self diff = %v, want none", d)
	}
	if !f.Compatible(f) {
		t.Fatal("identical fingerprint must be compatible")
	}
}

func TestFingerprintAnyDimensionChangeRequiresRetest(t *testing.T) {
	f := fingerprint()
	target := fingerprint()
	for _, tc := range []struct {
		name   string
		mutate func(*QualificationFingerprint)
		want   string
	}{
		{"weights", func(x *QualificationFingerprint) { x.ModelDigest = "md-2" }, "modelDigest"},
		{"engine", func(x *QualificationFingerprint) { x.EngineDigest = "ed-2" }, "engineDigest"},
		{"precision", func(x *QualificationFingerprint) { x.Precision = "int8" }, "precision"},
		{"machine", func(x *QualificationFingerprint) { x.Machine = "H100" }, "machine"},
		{"topology", func(x *QualificationFingerprint) { x.Topology = "split" }, "topology"},
		{"parallelism", func(x *QualificationFingerprint) { x.Parallelism = "tp4" }, "parallelism"},
		{"cache", func(x *QualificationFingerprint) { x.CacheConfig = "none" }, "cacheConfig"},
		{"envVersion", func(x *QualificationFingerprint) { x.EnvVersion = "env-2" }, "envVersion"},
	} {
		tc.mutate(&target)
		d := f.Diff(target)
		if len(d) != 1 || d[0] != tc.want {
			t.Fatalf("%s: diff = %v, want [%s]", tc.name, d, tc.want)
		}
		if f.Compatible(target) {
			t.Fatalf("%s: change must require re-test", tc.name)
		}
		target = fingerprint()
	}
}

func TestFingerprintUnspecifiedToSpecifiedIsChange(t *testing.T) {
	f := fingerprint()
	// An empty envVersion carries no evidence; moving to a specified one is a change.
	f.EnvVersion = ""
	if f.Compatible(fingerprint()) {
		t.Fatal("unspecified->specified must be a change (no evidence)")
	}
	d := f.Diff(fingerprint())
	if len(d) != 1 || d[0] != "envVersion" {
		t.Fatalf("diff = %v, want [envVersion]", d)
	}
}

func TestBumpSupplyVersion(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"", "1"},
		{"7", "8"},
		{"v7", "v8"},
		{"v1", "v2"},
		{"12", "13"},
		{"v99", "v100"},
		{"abc", "1"},
	} {
		if got := BumpSupplyVersion(tc.in); got != tc.want {
			t.Fatalf("BumpSupplyVersion(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestSupplyEligibilityFaultDisablesAndBumps(t *testing.T) {
	e := SupplyEligibility{
		SupplyID:      "sup-a",
		SupplyVersion: "3",
		Fingerprint:   fingerprint(),
		Eligible:      true,
	}
	d := e.Ineligible("node fault")
	if d.Eligible {
		t.Fatal("Ineligible must flip eligibility off")
	}
	if d.DisabledReason != "node fault" {
		t.Fatalf("reason = %q", d.DisabledReason)
	}
	if d.SupplyVersion != "4" {
		t.Fatalf("version = %q, want bumped to 4", d.SupplyVersion)
	}
	if d.SupplyID != "sup-a" || d.Fingerprint != e.Fingerprint {
		t.Fatal("Ineligible must preserve supplyId + fingerprint")
	}
	r := d.Reeligible()
	if !r.Eligible || r.SupplyVersion != "5" {
		t.Fatalf("reeligible version = %q eligible=%v", r.SupplyVersion, r.Eligible)
	}
}

func TestAdoptQAMixedOnlyGatedPoints(t *testing.T) {
	obs := []QAObservation{
		{FeasiblePoint: domain.FeasiblePoint{InputTps: 50000, HitTps: 35000, OutputTps: 10000, WindowStart: "a", WindowEnd: "b"}, QualityOK: true, ErrorRateOK: true, LatencyOK: true, StabilityOK: true},
		{FeasiblePoint: domain.FeasiblePoint{InputTps: 30000, HitTps: 21000, OutputTps: 10000, WindowStart: "a", WindowEnd: "b"}, QualityOK: false, ErrorRateOK: true, LatencyOK: true, StabilityOK: true},
	}
	out, err := AdoptQA("mixed", obs)
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Feasible) != 1 {
		t.Fatalf("feasible = %d, want 1 (quality-gated exclusion)", len(out.Feasible))
	}
	if !out.HasSample || out.HitRatio != "0.7000" {
		t.Fatalf("hitRatio = %q hasSample=%v, want 0.7000", out.HitRatio, out.HasSample)
	}
}

func TestAdoptQARejectsHGreaterIAndAllGatedOut(t *testing.T) {
	// H > I violates 0 ≤ H ≤ I.
	if _, err := AdoptQA("mixed", []QAObservation{
		{FeasiblePoint: domain.FeasiblePoint{InputTps: 10, HitTps: 11, OutputTps: 1, WindowStart: "a", WindowEnd: "b"}, QualityOK: true, ErrorRateOK: true, LatencyOK: true, StabilityOK: true},
	}); !errors.Is(err, ErrInvalidRate) {
		t.Fatalf("err = %v, want ErrInvalidRate", err)
	}
	// All points gated out → retest.
	if _, err := AdoptQA("mixed", []QAObservation{
		{FeasiblePoint: domain.FeasiblePoint{InputTps: 10, HitTps: 5, OutputTps: 1, WindowStart: "a", WindowEnd: "b"}, QualityOK: false, ErrorRateOK: true, LatencyOK: true, StabilityOK: true},
	}); !errors.Is(err, ErrRetestRequired) {
		t.Fatalf("err = %v, want ErrRetestRequired", err)
	}
	// Split without KV joint point → retest.
	if _, err := AdoptQA("split", []QAObservation{
		{FeasiblePoint: domain.FeasiblePoint{InputTps: 10, HitTps: 5, OutputTps: 1, WindowStart: "a", WindowEnd: "b"}, QualityOK: true, ErrorRateOK: true, LatencyOK: true, StabilityOK: true},
	}); !errors.Is(err, ErrRetestRequired) {
		t.Fatalf("split-no-kv err = %v, want ErrRetestRequired", err)
	}
}

func TestAdoptQASplitJointWithKV(t *testing.T) {
	out, err := AdoptQA("split", []QAObservation{
		{FeasiblePoint: domain.FeasiblePoint{InputTps: 50000, HitTps: 35000, OutputTps: 8000, WindowStart: "a", WindowEnd: "b"}, KVThroughputTps: 9000, QualityOK: true, ErrorRateOK: true, LatencyOK: true, StabilityOK: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Joints) != 1 || out.Joints[0].KVThroughputTps != 9000 {
		t.Fatalf("joints = %+v, want one with KV=9000", out.Joints)
	}
}

func TestAdoptQAZeroInputNoSample(t *testing.T) {
	out, err := AdoptQA("mixed", []QAObservation{
		{FeasiblePoint: domain.FeasiblePoint{InputTps: 0, HitTps: 0, OutputTps: 0, WindowStart: "a", WindowEnd: "b"}, QualityOK: true, ErrorRateOK: true, LatencyOK: true, StabilityOK: true},
	})
	if err != nil {
		t.Fatalf("zero-input must still be valid as a gate-passing sample, got %v", err)
	}
	if out.HasSample || out.HitRatio != "" {
		t.Fatalf("zero input → 无样本: hasSample=%v ratio=%q", out.HasSample, out.HitRatio)
	}
}
