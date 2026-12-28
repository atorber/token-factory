//go:build m4

package m4

// Domain-type schema contracts (M4-CONTRACTS §2.1). Before any M4 track merges,
// the frozen domain types themselves carry the invariants the business tests
// depend on. These tests pin the JSON wire/field shapes so that when the tracks
// land, T14/T15/T16/T19 assertions bind to names that actually round-trip through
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

func rawM4(v any) string { return string(mustJSON(v)) }

// TestM4SettlementBillCarriesFloorTopUpAndRoundingDebit pins the T14/R5 schema
// dependency: a SettlementBill must persist netConsumption/floorTopUps/
// guaranteeFees/otherAdjustments/roundingDebit/totalReceivable/outstanding and
// channel/status; a BillLine must persist itemKey (行唯一) and refLineId (冲正
// 引用原行).
func TestM4SettlementBillCarriesFloorTopUpAndRoundingDebit(t *testing.T) {
	bill := domain.SettlementBill{
		Metadata: m4Meta("bill-1", 1), BillPeriodID: "bp1", ContractID: "c1",
		EnterpriseID: "ent-1", Channel: "enterprise", NetConsumption: "65000",
		FloorTopUps: "35000", GuaranteeFees: "8000", OtherAdjustments: "0",
		RoundingDebit: "-0.00", TotalReceivable: "108000", PrepaidApplied: "8000",
		BalanceApplied: "0", ReceivedApplied: "20000", Outstanding: "80000",
		Currency: "CNY", Status: "adjusted",
	}
	s := rawM4(bill)
	for _, want := range []string{`"netConsumption"`, `"floorTopUps"`, `"guaranteeFees"`, `"otherAdjustments"`,
		`"roundingDebit"`, `"totalReceivable"`, `"outstanding"`, `"channel":"enterprise"`, `"status":"adjusted"`,
		`"prepaidApplied"`, `"balanceApplied"`, `"receivedApplied"`} {
		if !strings.Contains(s, want) {
			t.Errorf("SettlementBill JSON missing %s: %s", want, s)
		}
	}
	var back domain.SettlementBill
	if err := json.Unmarshal(mustJSON(bill), &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if back.FloorTopUps != "35000" || back.TotalReceivable != "108000" || back.Channel != "enterprise" {
		t.Fatalf("round-trip lost bill aggregates: %+v", back)
	}

	// 负向冲正引用原行（RefLineID），不改原价。
	ln := domain.BillLine{
		Metadata: m4Meta("bline-2", 1), BillID: "bill-1", LineKind: "refund",
		ItemKey: "refund:1", ContractID: "c1", RefLineID: "bline-1", Amount: "-500",
		Currency: "CNY", Status: "posted",
	}
	ls := rawM4(ln)
	for _, want := range []string{`"itemKey":"refund:1"`, `"refLineId":"bline-1"`, `"lineKind":"refund"`} {
		if !strings.Contains(ls, want) {
			t.Errorf("BillLine JSON missing %s: %s", want, ls)
		}
	}
}

// TestM4CostEntryBucketAndDedupKey pins the T15/T16 schema dependency: CostEntry
// carries stage (L1/L2/L3), bucket (production/reserve/idle/fault/failureLoss/
// test/build/abnormal), sourceId (单去重键), and resource/time-split fields; a
// CostSource dedups on SourceID.
func TestM4CostEntryBucketAndDedupKey(t *testing.T) {
	entry := domain.CostEntry{
		Metadata: m4Meta("ce-1", 1), ImportBatchID: "cib-1", SourceID: "doc-1",
		Stage: "L2", Bucket: "failureLoss", Amount: "120", Currency: "CNY",
		PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01",
		ResourceBatchID: "rb-1", ResourceGroupID: "rg-1",
		OverlapStart: "2026-01-10", OverlapEnd: "2026-01-20", Status: "allocated",
	}
	s := rawM4(entry)
	for _, want := range []string{`"stage":"L2"`, `"bucket":"failureLoss"`, `"sourceId":"doc-1"`,
		`"importBatchId"`, `"resourceBatchId"`, `"resourceGroupId"`, `"overlapStart"`, `"overlapEnd"`} {
		if !strings.Contains(s, want) {
			t.Errorf("CostEntry JSON missing %s: %s", want, s)
		}
	}
	var back domain.CostEntry
	if err := json.Unmarshal(mustJSON(entry), &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if back.Bucket != "failureLoss" || back.Stage != "L2" || back.SourceID != "doc-1" {
		t.Fatalf("round-trip lost bucket/stage/sourceId: %+v", back)
	}

	src := domain.CostSource{
		Metadata: m4Meta("cs-1", 1), SourceKind: "lease", SourceID: "doc-1",
		DeliveryID: "d1", AllocationID: "a1", ChargeID: "chg1", Amount: "300",
		Currency: "CNY", Status: "imported",
	}
	if !strings.Contains(rawM4(src), `"sourceId":"doc-1"`) {
		t.Errorf("CostSource must persist sourceId dedup anchor: %s", rawM4(src))
	}
}

// TestM4AllocationWeightAndConservationShape pins the T15 schema dependency:
// CostPoolAllocation carries weight/shareAmount/bucket/stage, and
// RequestCostWeight carries the frozen w = U*a + H*b + O*c inputs
// (missTokens/hitTokens/outputTokens) with compound field names.
func TestM4AllocationWeightAndConservationShape(t *testing.T) {
	alloc := domain.CostPoolAllocation{
		Metadata: m4Meta("cpa-1", 1), CostPeriodID: "cp1",
		AllocationRuleVersion: "v1", PoolID: "cp1:production", RequestID: "r1",
		Weight: "2", ShareAmount: "200", Bucket: "production", Stage: "L1",
	}
	s := rawM4(alloc)
	for _, want := range []string{`"weight":"2"`, `"shareAmount":"200"`, `"bucket":"production"`, `"allocationRuleVersion":"v1"`} {
		if !strings.Contains(s, want) {
			t.Errorf("CostPoolAllocation JSON missing %s: %s", want, s)
		}
	}
	var back domain.CostPoolAllocation
	if err := json.Unmarshal(mustJSON(alloc), &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if back.ShareAmount != "200" || back.Weight != "2" {
		t.Fatalf("round-trip lost allocation: %+v", back)
	}

	w := domain.RequestCostWeight{
		Metadata: m4Meta("rcw-1", 1), RequestID: "r1", Period: "2026-01", Stage: "L1",
		MissTokens: 2, HitTokens: 0, OutputTokens: 0, FactorA: "1", FactorB: "1", FactorC: "1", Weight: "2",
	}
	ws := rawM4(w)
	for _, want := range []string{`"missTokens":2`, `"hitTokens":0`, `"outputTokens":0`, `"factorA"`, `"factorB"`, `"factorC"`, `"weight":"2"`} {
		if !strings.Contains(ws, want) {
			t.Errorf("RequestCostWeight JSON missing %s: %s", want, ws)
		}
	}
	if strings.Contains(ws, `"input"`) {
		t.Errorf("RequestCostWeight must not use bare input: %s", ws)
	}
}

// TestM4CostPeriodZeroVolumeAndLayerCumulative pins the T16/T19 schema: a
// CostPeriod's unitCost is optional (零产量单位成本空); ProfitLine layers are
// cumulative; DimensionDrill flags unallocated and carries the three cumulative
// buckets; CacheDeviation is analysis-only.
func TestM4CostPeriodZeroVolumeAndLayerCumulative(t *testing.T) {
	cp := domain.CostPeriod{
		Metadata: m4Meta("cp1", 1), Period: "2026-01", StartAt: "2026-01-01",
		EndAt: "2026-02-01", Status: "closed",
	}
	if strings.Contains(rawM4(cp), `"unitCost"`) {
		t.Errorf("zero-volume CostPeriod must omit unitCost: %s", rawM4(cp))
	}
	var back domain.CostPeriod
	if err := json.Unmarshal(mustJSON(cp), &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if back.UnitCost != "" {
		t.Fatalf("omitted unitCost must decode empty: %+v", back)
	}

	drill := domain.DimensionDrill{
		Metadata: m4Meta("dd-1", 1), Dimension: "bucket", DimensionValue: "abnormal",
		Period: "2026-01", Revenue: "0", L1Cost: "40", L2Cost: "40", L3Cost: "40",
		Unallocated: true,
	}
	ds := rawM4(drill)
	for _, want := range []string{`"dimension":"bucket"`, `"dimensionValue":"abnormal"`, `"unallocated":true`, `"l1Cost"`, `"l2Cost"`, `"l3Cost"`} {
		if !strings.Contains(ds, want) {
			t.Errorf("DimensionDrill JSON missing %s: %s", want, ds)
		}
	}
	var db domain.DimensionDrill
	if err := json.Unmarshal(mustJSON(drill), &db); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if !db.Unallocated || db.L3Cost != "40" {
		t.Fatalf("round-trip lost drill flags: %+v", db)
	}

	cache := domain.CacheDeviation{
		Metadata: m4Meta("cd-1", 1), Period: "2026-01", MachineModel: "m1",
		LeasePriceID: "lp1", TrafficVolume: "1000", PlannedCost: "120", ActualCost: "100",
		Deviation: "20", Status: "analysis",
	}
	if !strings.Contains(rawM4(cache), `"status":"analysis"`) {
		t.Errorf("CacheDeviation must be analysis-only: %s", rawM4(cache))
	}
}

// TestM4CostReconciliationInternalEliminated pins the T19 schema dependency: a
// CostReconciliation carries items (with diff "unknown"/"provisional") and
// internalEliminated, distinct from M3's Reconciliation.
func TestM4CostReconciliationInternalEliminated(t *testing.T) {
	rec := domain.CostReconciliation{
		Metadata: m4Meta("rec-1", 1), Channel: "internal", CostPeriodID: "cp1",
		PeriodStart: "2026-01-01", PeriodEnd: "2026-02-01",
		Items: []domain.CostReconciliationItem{
			{Kind: "unknown", ItemKey: "delivery:d2", Diff: "unknown"},
			{Kind: "provisional", ItemKey: "delivery:d3", ActualAmount: "500", Diff: "provisional"},
			{Kind: "internal", ItemKey: "internal-revenue-netted", Diff: "9000"},
		},
		InternalEliminated: "-9000", Status: "unbalanced",
	}
	s := rawM4(rec)
	for _, want := range []string{`"internalEliminated":"-9000"`, `"channel":"internal"`, `"items"`, `"diff":`, `"status":"unbalanced"`} {
		if !strings.Contains(s, want) {
			t.Errorf("CostReconciliation JSON missing %s: %s", want, s)
		}
	}
	var back domain.CostReconciliation
	if err := json.Unmarshal(mustJSON(rec), &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if back.InternalEliminated != "-9000" || len(back.Items) != 3 {
		t.Fatalf("round-trip lost reconciliation: %+v", back)
	}
	if back.Items[0].Diff != "unknown" {
		t.Fatalf("missing cost must be 'unknown', not zero: %+v", back.Items[0])
	}
}

// TestM4LateAdjustmentReferencesOriginal pins the T16/T19 schema dependency: a
// FinalPeriodAdjustment references the original line (refLineId) and the
// BusinessKey/composite names carry over.
func TestM4LateAdjustmentReferencesOriginal(t *testing.T) {
	fpa := domain.FinalPeriodAdjustment{
		Metadata: m4Meta("fpa-1", 1), CostPeriodID: "cp1", BillID: "bill-1",
		Kind: "refund", Amount: "-500", RefLineID: "bline-1", Status: "applied",
	}
	s := rawM4(fpa)
	for _, want := range []string{`"kind":"refund"`, `"amount":"-500"`, `"refLineId":"bline-1"`, `"status":"applied"`} {
		if !strings.Contains(s, want) {
			t.Errorf("FinalPeriodAdjustment JSON missing %s: %s", want, s)
		}
	}
	var back domain.FinalPeriodAdjustment
	if err := json.Unmarshal(mustJSON(fpa), &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if back.RefLineID != "bline-1" || back.Amount != "-500" {
		t.Fatalf("round-trip lost adjustment ref: %+v", back)
	}
}

// TestM4InterfacesRemainFrozen pins the M4 persistence seam: the frozen platform
// interfaces (M4Store/M4Commiter) keep the exact method signatures the tracks
// wire against. This is a compile-time assertion.
func TestM4InterfacesRemainFrozen(t *testing.T) {
	var _ platform.M4Store = (*fakeM4Store)(nil)
	var _ platform.Authorizer = (*fakeAllAllow)(nil)
	var _ platform.M4Commiter = (*fakeM4Commiter)(nil)
	_ = platform.M4Command{Operation: platform.Operation{Scope: "s", Key: "k", PayloadDigest: "d"}}
	_ = platform.M4Command{Apply: func(*domain.M4State, platform.Tx) (platform.Result, error) {
		return platform.Result{}, nil
	}}
}

// Minimal compile-time stand-ins proving the frozen interfaces are satisfiable
// without any M4 track package; used only by TestM4InterfacesRemainFrozen.
type fakeM4Store struct{}

func (fakeM4Store) ReadM4(func(domain.M4State)) {}
func (fakeM4Store) CommitM4(ctx context.Context, op platform.Operation, fn func(*domain.M4State, platform.Tx) (platform.Result, error)) (platform.Result, error) {
	return platform.Result{}, nil
}

type fakeAllAllow struct{}

func (fakeAllAllow) Authorize(ctx context.Context, subject, action string, scope domain.Scope, fields []string) error {
	return nil
}

type fakeM4Commiter struct{}

func (fakeM4Commiter) Commit(ctx context.Context, cmds []platform.M4Command) ([]platform.Result, error) {
	return nil, nil
}
