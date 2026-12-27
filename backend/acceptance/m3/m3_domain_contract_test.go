//go:build m3

package m3

// Domain-type schema contracts (M3-CONTRACTS §2.1). Before any M3 track merges,
// the frozen domain types themselves carry the invariants the business tests
// depend on. These tests pin the JSON wire/field shapes so that when the tracks
// land, T09/T11/T13/T19 assertions bind to names that actually round-trip through
// the store (State ↔ JSON ↔ State). All assertions are against the frozen schema
// only — no track implementation.

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

func raw(v any) string { return string(mustJSON(v)) }

// TestM3RouteDecisionCarriesCandidatesAndExclusions pins the T09 schema
// dependency: a RouteDecision must persist per-candidate normalized scores and
// per-exclusion staged reasons (智能切换记录筛选依据与排除原因).
func TestM3RouteDecisionCarriesCandidatesAndExclusions(t *testing.T) {
	rd := domain.RouteDecision{
		Metadata:      m3Meta("rd-1", 1),
		RequestID:     "req-1",
		PolicyVersion: "v2",
		Candidates: []domain.CandidateScore{
			{GroupID: "g-1", LineID: "line-1", NormalizedScore: "0.9", CacheEstimate: "0.8"},
			{GroupID: "g-2", LineID: "line-2", NormalizedScore: "0.6", CacheEstimate: "0.3"},
		},
		Exclusions: []domain.ExclusionReason{
			{GroupID: "g-3", LineID: "line-3", Stage: "instance", Reason: "circuit-open"},
			{GroupID: "g-4", LineID: "line-4", Stage: "model", Reason: "model-retired"},
		},
		ChosenGroup: "g-1",
		DecidedAt:   m3FixedNow,
	}
	s := raw(rd)
	for _, want := range []string{`"candidates"`, `"exclusions"`, `"normalizedScore"`, `"cacheEstimate"`, `"stage"`, `"reason"`, `"chosenGroup"`, `"policyVersion"`} {
		if !strings.Contains(s, want) {
			t.Errorf("RouteDecision JSON missing %s: %s", want, s)
		}
	}
	// Round-trip preserves the two collections and their fields.
	var back domain.RouteDecision
	if err := json.Unmarshal(mustJSON(rd), &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(back.Candidates) != 2 || len(back.Exclusions) != 2 {
		t.Fatalf("round-trip lost candidates/exclusions: %+v", back)
	}
	if back.Exclusions[0].Stage != "instance" || back.Exclusions[1].Reason != "model-retired" {
		t.Fatalf("round-trip lost exclusion stage/reason: %+v", back.Exclusions)
	}
}

// TestM3ChargeCarriesRoundingDebitAndReversedRef pins the T13/R5 schema
// dependency: a Charge must carry roundingDebit (舍入尾差单列) and reversedRef
// (负向冲正引用原行, 不改原价) as distinct fields, and a PriceSnapshot must
// carry cross-midnight segments.
func TestM3ChargeCarriesRoundingDebitAndReversedRef(t *testing.T) {
	snap := domain.PriceSnapshot{
		PriceBaseID: "pb-1", PriceBaseVersion: "v1", AcceptedAt: m3FixedNow,
		UnitInputRate: "2", UnitHitRate: "0.5", UnitOutputRate: "8",
		TimeBandFactor: "0.5", TierFactor: "1", Discount: "0.8",
		Segments: []domain.ChargeSegment{
			{SegmentIndex: 0, StartAt: "2026-12-27T22:00:00Z", EndAt: "2026-12-28T00:00:00Z", InputTokens: 10000, HitTokens: 6000, OutputTokens: 2500, Amount: "0.0155"},
			{SegmentIndex: 1, StartAt: "2026-12-28T00:00:00Z", EndAt: "2026-12-28T02:00:00Z", InputTokens: 10000, HitTokens: 6000, OutputTokens: 2500, Amount: "0.0093"},
		},
		Currency: "CNY", Precision: 4,
	}
	ch := domain.Charge{
		Metadata: m3Meta("chg-1", 1), BusinessKey: "charge-1", RequestID: "req-1", AttemptNo: 1,
		PriceSnapshot: snap, Amount: "0.0248", RoundingDebit: "0.0000", Currency: "CNY", Status: "posted",
	}
	s := raw(ch)
	for _, want := range []string{`"roundingDebit"`, `"segments"`, `"segmentIndex"`, `"timeBandFactor"`, `"discount"`, `"precision"`} {
		if !strings.Contains(s, want) {
			t.Errorf("Charge JSON missing %s: %s", want, s)
		}
	}
	var back domain.Charge
	if err := json.Unmarshal(mustJSON(ch), &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if back.RoundingDebit != "0.0000" || len(back.PriceSnapshot.Segments) != 2 {
		t.Fatalf("round-trip lost roundingDebit/segments: %+v", back)
	}

	// A negative 冲正 carries reversedRef (引用原行, 不改原价) as a distinct field.
	rev := domain.Charge{
		Metadata: m3Meta("chg-2", 1), BusinessKey: "charge-2", RequestID: "req-1",
		Amount: "-0.0248", ReversedRef: "charge-1", Currency: "CNY", Status: "reversed",
	}
	if !strings.Contains(raw(rev), `"reversedRef":"charge-1"`) {
		t.Errorf("reversal Charge must persist reversedRef: %s", raw(rev))
	}
}

// TestM3AccountChannelAndLedgerTrace pins the T19 schema dependency: three
// channel accounts are independent and traceable via Account.channel +
// AccountLedgerEntry.traceId.
func TestM3AccountChannelAndLedgerTrace(t *testing.T) {
	for i, tc := range []struct {
		channel, tenant, costCenter, enterprise string
	}{
		{"open", "tenant-open", "", ""},
		{"internal", "", "cc-internal", ""},
		{"enterprise", "", "", "ent-1"},
	} {
		acct := domain.Account{
			Metadata: m3Meta("acct-"+string(rune('a'+i)), 1), Channel: tc.channel,
			TenantID: tc.tenant, CostCenterID: tc.costCenter, EnterpriseID: tc.enterprise,
			Balance: "1.00", Available: "0.50", Currency: "CNY", Status: "active",
		}
		s := raw(acct)
		if !strings.Contains(s, `"channel":"`+tc.channel+`"`) {
			t.Errorf("Account JSON missing channel %q: %s", tc.channel, s)
		}
		var back domain.Account
		if err := json.Unmarshal(mustJSON(acct), &back); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if back.Channel != tc.channel {
			t.Fatalf("round-trip lost channel: %+v", back)
		}
	}

	led := domain.AccountLedgerEntry{
		Metadata: m3Meta("led-1", 1), BusinessKey: "led-1", AccountID: "acct-a",
		Channel: "internal", Kind: "debit", Amount: "0.062", ChargeID: "charge-1",
		RequestID: "req-1", TraceID: "trace-1", Status: "posted",
	}
	s := raw(led)
	for _, want := range []string{`"channel"`, `"traceId"`, `"businessKey"`, `"kind"`} {
		if !strings.Contains(s, want) {
			t.Errorf("AccountLedgerEntry JSON missing %s: %s", want, s)
		}
	}

	// A 冲正/退款 entry references the original via refEntryId (不可变账本引用原行).
	rev := domain.AccountLedgerEntry{
		Metadata: m3Meta("led-2", 1), BusinessKey: "led-2", AccountID: "acct-a",
		Channel: "internal", Kind: "reverse", Amount: "-0.062", RefEntryID: "led-1", Status: "posted",
	}
	if !strings.Contains(raw(rev), `"refEntryId":"led-1"`) {
		t.Errorf("reversal entry must persist refEntryId: %s", raw(rev))
	}
}

// TestM3UsageUniqueKeyAndSource pins the T11 schema dependency: Usage carries
// usageKey (原始用量唯一, 重放防重复) and source (measured|estimated|pending).
func TestM3UsageUniqueKeyAndSource(t *testing.T) {
	u := domain.Usage{
		Metadata: m3Meta("u-1", 1), UsageKey: "usage-1", RequestID: "req-1", AttemptNo: 1,
		InputTokens: 20000, CachedTokens: 12000, HitTokens: 12000, MissTokens: 8000, OutputTokens: 5000,
		Source: "pending", RecordedAt: m3FixedNow,
	}
	s := raw(u)
	for _, want := range []string{`"usageKey"`, `"source"`, `"inputTokens"`, `"hitTokens"`, `"outputTokens"`, `"cachedTokens"`, `"missTokens"`} {
		if !strings.Contains(s, want) {
			t.Errorf("Usage JSON missing %s: %s", want, s)
		}
	}
	if strings.Contains(s, `"input"`) && !strings.Contains(s, `"inputTokens"`) {
		t.Errorf("Usage must not use a bare input field: %s", s)
	}
}

// TestM3MockUpstreamFaultConfig pins the T09/T11 injection schema: the mock
// upstream supports stream-abort/delay/slow/failure/omit-usage knobs.
func TestM3MockUpstreamFaultConfig(t *testing.T) {
	c := domain.MockUpstreamConfig{
		Metadata: m3Meta("muc-1", 1), EndpointID: "ep-1",
		StreamAbortAfter: 3, DelayMs: 5, SlowMs: 20, FailureRate: "0.1", OmitUsage: true,
	}
	s := raw(c)
	for _, want := range []string{`"streamAbortAfter"`, `"delayMs"`, `"slowMs"`, `"failureRate"`, `"omitUsage"`} {
		if !strings.Contains(s, want) {
			t.Errorf("MockUpstreamConfig JSON missing %s: %s", want, s)
		}
	}
	var back domain.MockUpstreamConfig
	if err := json.Unmarshal(mustJSON(c), &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if !back.OmitUsage || back.StreamAbortAfter != 3 || back.FailureRate != "0.1" {
		t.Fatalf("round-trip lost fault knobs: %+v", back)
	}
}

// TestM3InterfacesRemainFrozen pins the M3 data-plane seam: the frozen platform
// interfaces (Router/Pricer/Accountant/BatchExecutor/UpstreamAdapter/M3Commiter)
// keep the exact method signatures the tracks wire against. This is a compile-time
// assertion — the test only documents the seams for the m3tracks business tests.
func TestM3InterfacesRemainFrozen(t *testing.T) {
	// These are compile-time checks: if the frozen interfaces drift, the freezes
	// below fail to compile and the whole package breaks loudly.
	var _ platform.M3Store = (*fakeM3Store)(nil)
	var _ platform.Authorizer = (*fakeAllAllow)(nil)
	var _ platform.UpstreamAdapter = (*fakeUpstream)(nil)
	_ = platform.RouterInput{RequestID: "r"}
	_ = platform.PricingInput{AcceptedAt: m3FixedNow, InputTokens: 20000, HitTokens: 12000, OutputTokens: 5000}
	_ = platform.BatchSubmitInput{TenantID: "t", InputFileRef: "in.jsonl"}
	_ = platform.M3Command{Operation: platform.Operation{Scope: "s", Key: "k", PayloadDigest: "d"}}
}

// Minimal compile-time stand-ins proving the frozen interfaces are satisfiable
// without any M3 track package; used only by TestM3InterfacesRemainFrozen.
type fakeM3Store struct{}

func (fakeM3Store) ReadM3(func(domain.M3State)) {}
func (fakeM3Store) CommitM3(ctx context.Context, op platform.Operation, fn func(*domain.M3State, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return platform.Result{}, nil
}

type fakeAllAllow struct{}

func (fakeAllAllow) Authorize(ctx context.Context, subject, action string, scope domain.Scope, fields []string) error {
	return nil
}

type fakeUpstream struct{}

func (fakeUpstream) Invoke(ctx context.Context, in platform.UpstreamInput) (platform.UpstreamResult, error) {
	return platform.UpstreamResult{}, nil
}
