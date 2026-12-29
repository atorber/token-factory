package analytics

import (
	"net/http"
	"sort"
	"strings"
	"time"

	"token-factory/internal/domain"
)

// Register mounts the /api/v2 profit surface (§4.1). Read-only queries do not
// emit business events (只读模拟/分析查询不发业务事件).
func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v2/profits", s.handleProfits)
	mux.HandleFunc("GET /api/v2/profits/drill", s.handleDrill)
}

// ---- kinds / statuses (read-only recognition) ----

var recognizedBillStatus = map[string]bool{"closed": true, "adjusted": true, "finalized": true}

// revenueAndElim returns recognized revenue (确认收入) and the internal-revenue
// elimination sum for a period. Recognized revenue = totalReceivable of bills in
// closed/adjusted/finalized state whose BillPeriod matches the requested period
// label (empty period = all recognized).
func revenueAndElim(st domain.M4State, period string) (string, string) {
	rev := ratZero()
	elim := ratZero()
	for _, b := range st.Bills {
		if !recognizedBillStatus[b.Status] {
			continue
		}
		if period != "" {
			if bp := billPeriodByID(st, b.BillPeriodID); bp == nil || bp.Period != period {
				continue
			}
		}
		rev = ratAdd(rev, ratOrZero(b.TotalReceivable))
	}
	for _, r := range st.CostReconciliations {
		if !windowContainsLabel(period, r.PeriodStart, r.PeriodEnd) {
			continue
		}
		elim = ratAdd(elim, ratOrZero(r.InternalEliminated))
	}
	return ratDec(rev), ratDec(elim)
}

func parseTimeBound(s string) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	if len(s) == 7 {
		if t, err := time.Parse("2006-01", s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

func labelWindow(label string) (string, string) {
	label = strings.TrimSpace(label)
	if len(label) == 7 {
		if t, err := time.Parse("2006-01", label); err == nil {
			return t.UTC().Format(time.RFC3339), t.UTC().AddDate(0, 1, 0).Format(time.RFC3339)
		}
	}
	if len(label) == 10 {
		if t, err := time.Parse("2006-01-02", label); err == nil {
			return t.UTC().Format(time.RFC3339), t.UTC().AddDate(0, 0, 1).Format(time.RFC3339)
		}
	}
	return "", ""
}

// windowContainsLabel reports whether a period label (YYYY-MM / YYYY-MM-DD)
// overlaps [start,end) left-closed right-open using UTC time bounds.
func windowContainsLabel(label, start, end string) bool {
	if label == "" {
		return true
	}
	if start == "" && end == "" {
		return true
	}
	ls, le := labelWindow(label)
	if ls != "" || le != "" {
		tls, _ := parseTimeBound(ls)
		tle, _ := parseTimeBound(le)
		ts, okS := parseTimeBound(start)
		te, okE := parseTimeBound(end)
		if (start == "" || okS) && (end == "" || okE) {
			if okS && !ts.Before(tle) {
				return false
			}
			if okE && !te.After(tls) {
				return false
			}
			return true
		}
	}
	if start == "" {
		return true
	}
	if strings.HasPrefix(start, label) {
		return true
	}
	if end == "" {
		return label >= start
	}
	return label >= start && label < end
}

func entryMatchesPeriod(e domain.CostEntry, period string) bool {
	if period == "" || (e.PeriodStart == "" && e.PeriodEnd == "") {
		return true
	}
	return windowContainsLabel(period, e.PeriodStart, e.PeriodEnd)
}

func allocationMatchesPeriod(st domain.M4State, a domain.CostPoolAllocation, period string) bool {
	if period == "" {
		return true
	}
	if a.CostPeriodID != "" {
		for i := range st.CostPeriods {
			if st.CostPeriods[i].ID == a.CostPeriodID {
				return st.CostPeriods[i].Period == period
			}
		}
	}
	if a.AcceptedAt != "" {
		return windowContainsLabel(period, a.AcceptedAt, "")
	}
	return true
}

type adjustmentRef struct {
	ID                  string `json:"id"`
	Kind                string `json:"kind"`
	Amount              string `json:"amount"`
	SourceCostPeriodID  string `json:"sourceCostPeriodId,omitempty"`
	SourceBillID        string `json:"sourceBillId,omitempty"`
	RefLineID           string `json:"refLineId,omitempty"`
	RelatedAdjustmentID string `json:"relatedAdjustmentId,omitempty"`
	Status              string `json:"status"`
}

func periodAdjustmentsRollup(st domain.M4State, period string) (string, []adjustmentRef) {
	total := ratZero()
	refs := []adjustmentRef{}
	if period == "" {
		return "0", refs
	}
	targetIDs := map[string]bool{}
	for _, p := range st.CostPeriods {
		if p.Period == period {
			targetIDs[p.ID] = true
		}
	}
	if len(targetIDs) == 0 {
		return "0", refs
	}
	fpaByID := map[string]domain.FinalPeriodAdjustment{}
	for _, fpa := range st.FinalPeriodAdjustments {
		fpaByID[fpa.ID] = fpa
	}
	for _, la := range st.LateAdjustments {
		if !targetIDs[la.TargetCostPeriodID] || la.Status != "applied" {
			continue
		}
		amt, ok := ratFromDecimal(la.Amount)
		if !ok {
			continue
		}
		total = ratAdd(total, amt)
		ref := adjustmentRef{
			ID:                  la.ID,
			Kind:                la.Kind,
			Amount:              la.Amount,
			SourceBillID:        la.TargetBillID,
			RelatedAdjustmentID: la.RelatedAdjustmentID,
			Status:              la.Status,
		}
		if fpa, ok := fpaByID[la.RelatedAdjustmentID]; ok {
			ref.SourceCostPeriodID = fpa.CostPeriodID
			ref.RefLineID = fpa.RefLineID
			if ref.SourceBillID == "" {
				ref.SourceBillID = fpa.BillID
			}
		}
		refs = append(refs, ref)
	}
	return ratDec(total), refs
}

func billPeriodByID(st domain.M4State, id string) *domain.BillPeriod {
	for i := range st.BillPeriods {
		if st.BillPeriods[i].ID == id {
			return &st.BillPeriods[i]
		}
	}
	return nil
}

// costLayers sums L1/L2/L3 cumulative cost across entries matching period.
// Provisional pending-receipt entries are tracked separately so they do not
// mis-state confirmed period costs.
func costLayers(st domain.M4State, period string) (l1, l2, l3, provisional string) {
	rawL1 := ratZero()
	rawL2 := ratZero()
	rawL3 := ratZero()
	prov := ratZero()
	for _, e := range st.CostEntries {
		if !entryMatchesPeriod(e, period) {
			continue
		}
		if e.Status == "provisional" {
			prov = ratAdd(prov, ratOrZero(e.Amount))
			continue
		}
		switch e.Stage {
		case "L1":
			rawL1 = ratAdd(rawL1, ratOrZero(e.Amount))
		case "L2":
			rawL2 = ratAdd(rawL2, ratOrZero(e.Amount))
		case "L3":
			rawL3 = ratAdd(rawL3, ratOrZero(e.Amount))
		}
	}
	l1r := rawL1
	l2r := ratAdd(rawL1, rawL2)
	l3r := ratAdd(l2r, rawL3)
	return ratDec(l1r), ratDec(l2r), ratDec(l3r), ratDec(prov)
}

// margin returns profit/revenue as a decimal rate, empty when revenue is zero
// (收入为零时利润率空).
func margin(profit, revenue string) string {
	rv, okR := ratFromDecimal(revenue)
	if !okR || ratIsZero(rv) {
		return ""
	}
	pf, _ := ratFromDecimal(profit)
	return ratDec(ratDiv(pf, rv))
}

// ---- GET /api/v2/profits ----

func (s *Service) handleProfits(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "profit.read", domain.Scope{FactoryID: factoryID}); !ok {
		return
	}
	period := r.URL.Query().Get("period")
	var out profitPayload
	s.db.ReadM4(func(st domain.M4State) {
		rev, elim := revenueAndElim(st, period)
		l1, l2, l3, prov := costLayers(st, period)
		periodAdj, adjRefs := periodAdjustmentsRollup(st, period)
		gross := ratDec(ratSub(ratOrZero(rev), ratOrZero(l2)))
		full := ratDec(ratSub(ratOrZero(rev), ratOrZero(l3)))
		out = profitPayload{
			Period:             period,
			Revenue:            rev,
			L1Cost:             l1,
			L2Cost:             l2,
			L3Cost:             l3,
			ProvisionalCost:    prov,
			PeriodAdjustments:  periodAdj,
			AdjustmentRefs:     adjRefs,
			GrossProfit:        gross,
			FullCostProfit:     full,
			GrossMargin:        margin(gross, rev),
			FullCostMargin:     margin(full, rev),
			InternalEliminated: elim,
			Lines: []domain.ProfitLine{
				{Period: period, Layer: "L1", Revenue: rev, Cost: l1},
				{Period: period, Layer: "L2", Revenue: rev, Cost: l2, GrossProfit: gross},
				{Period: period, Layer: "L3", Revenue: rev, Cost: l3, FullCostProfit: full},
			},
		}
	})
	writeJSON(w, http.StatusOK, out)
}

type profitPayload struct {
	Period             string              `json:"period"`
	Revenue            string              `json:"revenue"`
	L1Cost             string              `json:"l1Cost"`
	L2Cost             string              `json:"l2Cost"`
	L3Cost             string              `json:"l3Cost"`
	ProvisionalCost    string              `json:"provisionalCost,omitempty"`
	PeriodAdjustments  string              `json:"periodAdjustments,omitempty"`
	AdjustmentRefs     []adjustmentRef     `json:"adjustmentRefs,omitempty"`
	GrossProfit        string              `json:"grossProfit"`
	FullCostProfit     string              `json:"fullCostProfit"`
	GrossMargin        string              `json:"grossMargin,omitempty"`
	FullCostMargin     string              `json:"fullCostMargin,omitempty"`
	InternalEliminated string              `json:"internalEliminated"`
	Lines              []domain.ProfitLine `json:"lines"`
}

// ---- GET /api/v2/profits/drill ----

func (s *Service) handleDrill(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "profit.read", domain.Scope{FactoryID: factoryID}); !ok {
		return
	}
	dimension := r.URL.Query().Get("dimension")
	if dimension == "" {
		dimension = "bucket"
	}
	period := r.URL.Query().Get("period")
	var out drillPayload
	s.db.ReadM4(func(st domain.M4State) {
		out = s.drill(st, dimension, period)
	})
	writeJSON(w, http.StatusOK, out)
}

type drillPayload struct {
	Dimension       string                  `json:"dimension"`
	Period          string                  `json:"period"`
	Totals          map[string]string       `json:"totals"`
	Rows            []domain.DimensionDrill `json:"rows"`
	CacheDeviations []domain.CacheDeviation `json:"cacheDeviations"`
}

func (s *Service) drill(st domain.M4State, dimension, period string) drillPayload {
	rev, elim := revenueAndElim(st, period)
	revRat := ratOrZero(rev)

	// raw per-key stage sums
	type keyAgg struct{ l1, l2, l3 string }
	keys := map[string]*keyAgg{}
	var order []string

	add := func(key string, stage, amount string) {
		a := keys[key]
		if a == nil {
			a = &keyAgg{}
			keys[key] = a
			order = append(order, key)
		}
		switch stage {
		case "L1":
			a.l1 = ratDec(ratAdd(ratOrZero(a.l1), ratOrZero(amount)))
		case "L2":
			a.l2 = ratDec(ratAdd(ratOrZero(a.l2), ratOrZero(amount)))
		case "L3":
			a.l3 = ratDec(ratAdd(ratOrZero(a.l3), ratOrZero(amount)))
		}
	}

	// Cost attribution per dimension:
	// - bucket/resourceBatch/resourceGroup: direct entry attribution (stable baseline).
	// - sales/customer/channel/line/machine/topology/stageRole/contract/policy/time:
	//   allocated production fees are attributed through each CostPoolAllocation's
	//   acceptance-time request snapshot; non-allocated fees (idle/reserve/failureLoss/
	//   abnormal/unallocated production) are attributed from their own entry snapshot.
	//   Missing snapshot fields (legacy data) map to "unallocated" and are never
	//   backfilled from current contract/line configuration.
	if requestSnapshotDimension(dimension) {
		for _, a := range st.CostPoolAllocations {
			if !allocationMatchesPeriod(st, a, period) {
				continue
			}
			stage := a.Stage
			if stage == "" {
				stage = "L1"
			}
			add(allocationDimensionKey(a, dimension), stage, a.ShareAmount)
		}
		for _, e := range st.CostEntries {
			if !entryMatchesPeriod(e, period) {
				continue
			}
			if e.Status == "provisional" {
				continue
			}
			if e.Bucket == "production" && e.Status == "allocated" {
				continue // represented by CostPoolAllocations (no double count)
			}
			k := entryDimensionKey(e, dimension)
			if e.Bucket == "abnormal" {
				k = "unallocated" // 异常池 = 未归属/未知
			}
			add(k, e.Stage, e.Amount)
		}
	} else {
		for _, e := range st.CostEntries {
			if !entryMatchesPeriod(e, period) {
				continue
			}
			if e.Status == "provisional" {
				continue
			}
			k := entryDimensionKey(e, dimension)
			if e.Bucket == "abnormal" && dimension != "bucket" {
				add("unallocated", e.Stage, e.Amount)
				continue
			}
			add(k, e.Stage, e.Amount)
		}
	}

	// cumulative totals across all dimension keys (for conservation / 回总额)
	totalL1 := ratZero()
	totalL2 := ratZero()
	totalL3 := ratZero()
	for _, k := range order {
		a := keys[k]
		l1 := ratOrZero(a.l1)
		l2 := ratAdd(ratOrZero(a.l1), ratOrZero(a.l2))
		l3 := ratAdd(l2, ratOrZero(a.l3))
		totalL1 = ratAdd(totalL1, l1)
		totalL2 = ratAdd(totalL2, l2)
		totalL3 = ratAdd(totalL3, l3)
	}
	totalL1Str := ratDec(totalL1)
	totalL2Str := ratDec(totalL2)
	totalL3Str := ratDec(totalL3)

	sort.Strings(order)
	rows := make([]domain.DimensionDrill, 0, len(order))
	for _, k := range order {
		a := keys[k]
		l1 := a.l1
		l2 := ratDec(ratAdd(ratOrZero(a.l1), ratOrZero(a.l2)))
		l3 := ratDec(ratAdd(ratOrZero(l2), ratOrZero(a.l3)))
		// revenue attribution proportional to L3 share (Σ dimension revenue == factory revenue)
		var rowRev string
		if !ratIsZero(totalL3) {
			rowRev = ratDec(ratMul(revRat, ratDiv(ratOrZero(l3), totalL3)))
		} else {
			rowRev = "0"
		}
		unallocated := (dimension == "bucket" && k == "abnormal") || k == "unallocated"
		rows = append(rows, domain.DimensionDrill{
			Dimension:      dimension,
			DimensionValue: k,
			Period:         period,
			Revenue:        rowRev,
			L1Cost:         l1,
			L2Cost:         l2,
			L3Cost:         l3,
			GrossProfit:    ratDec(ratSub(ratOrZero(rowRev), ratOrZero(l2))),
			FullCostProfit: ratDec(ratSub(ratOrZero(rowRev), ratOrZero(l3))),
			Unallocated:    unallocated,
		})
	}
	if len(rows) == 0 {
		rows = []domain.DimensionDrill{}
	}

	// cache deviations are analysis-only and never added into cost/revenue totals.
	cache := []domain.CacheDeviation{}
	for _, c := range st.CacheDeviations {
		if period != "" && c.Period != period {
			continue
		}
		cache = append(cache, c)
	}

	return drillPayload{
		Dimension: dimension,
		Period:    period,
		Totals: map[string]string{
			"revenue":            rev,
			"l1Cost":             totalL1Str,
			"l2Cost":             totalL2Str,
			"l3Cost":             totalL3Str,
			"internalEliminated": elim,
		},
		Rows:            rows,
		CacheDeviations: cache,
	}
}

func nonEmptyOrUnallocated(v string) string {
	v = strings.TrimSpace(v)
	if v == "" {
		return "unallocated"
	}
	return v
}

func lineLabel(id, name string) string {
	if strings.TrimSpace(name) != "" {
		return strings.TrimSpace(name)
	}
	return nonEmptyOrUnallocated(id)
}

// requestSnapshotDimension reports dimensions whose request-level attribution
// follows acceptance-time snapshots persisted on CostPoolAllocation.
func requestSnapshotDimension(dimension string) bool {
	switch dimension {
	case "sales", "customer", "channel", "line", "machine", "topology",
		"stageRole", "contract", "policy", "time":
		return true
	}
	return false
}

func allocationDimensionKey(a domain.CostPoolAllocation, dimension string) string {
	switch dimension {
	case "sales":
		return nonEmptyOrUnallocated(a.SalesID)
	case "customer":
		return nonEmptyOrUnallocated(a.CustomerID)
	case "channel":
		return nonEmptyOrUnallocated(a.Channel)
	case "line":
		return lineLabel(a.LineID, a.LineName)
	case "machine", "model":
		return nonEmptyOrUnallocated(a.MachineModel)
	case "topology":
		return nonEmptyOrUnallocated(a.Topology)
	case "stageRole", "stage":
		role := strings.ToLower(strings.TrimSpace(a.StageRole))
		if role == "kv" {
			role = "transport"
		}
		if role == "full" {
			role = "mixed"
		}
		return nonEmptyOrUnallocated(role)
	case "contract":
		return nonEmptyOrUnallocated(a.ContractID)
	case "policy":
		return nonEmptyOrUnallocated(a.PolicyVersion)
	case "time":
		at := strings.TrimSpace(a.AcceptedAt)
		if at == "" {
			return "unallocated"
		}
		if len(at) >= 7 {
			return at[:7]
		}
		return at
	}
	return nonEmptyOrUnallocated(a.SalesID)
}

func entryDimensionKey(e domain.CostEntry, dimension string) string {
	switch dimension {
	case "resourceBatch":
		if e.ResourceBatchID != "" {
			return e.ResourceBatchID
		}
		return "unallocated"
	case "resourceGroup":
		if e.ResourceGroupID != "" {
			return e.ResourceGroupID
		}
		return "unallocated"
	case "sales":
		return nonEmptyOrUnallocated(e.SalesID)
	case "customer":
		return nonEmptyOrUnallocated(e.CustomerID)
	case "channel":
		return nonEmptyOrUnallocated(e.Channel)
	case "line":
		return lineLabel(e.LineID, e.LineName)
	case "machine", "model":
		return nonEmptyOrUnallocated(e.MachineModel)
	case "topology":
		return nonEmptyOrUnallocated(e.Topology)
	case "stageRole", "stage":
		role := strings.ToLower(strings.TrimSpace(e.StageRole))
		if role == "kv" {
			role = "transport"
		}
		if role == "full" {
			role = "mixed"
		}
		return nonEmptyOrUnallocated(role)
	case "contract":
		return nonEmptyOrUnallocated(e.ContractID)
	case "policy":
		return nonEmptyOrUnallocated(e.PolicyVersion)
	case "time":
		at := strings.TrimSpace(e.PeriodStart)
		if at == "" {
			return "unallocated"
		}
		if len(at) >= 7 {
			return at[:7]
		}
		return at
	default: // bucket
		if e.Bucket == "" {
			return "unallocated"
		}
		return e.Bucket
	}
}
