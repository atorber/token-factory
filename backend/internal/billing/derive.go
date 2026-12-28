package billing

import (
	"context"
	"math/big"
	"net/http"
	"sort"
	"strings"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// ============ M3 → consumption BillLines 喂线 ============
//
// billing close historically consumed pre-seeded M4 BillLines(kind=consumption).
// This file derives consumption lines from the M3 read-only state
// (Request/Attempt/Usage/Charge/PriceSnapshot + Account) joined with the M2
// Contract/ServiceItem/FloorGroup, so T14/T19Full can run end-to-end from M3
// usage/charges. Derivation is idempotent by itemKey ("cons:charge:<businessKey>")
// and only runs when the bill scope has no consumption lines yet, preserving the
// pre-seeded BillLines compatibility path.

// billScope is the set of contracts a billing period covers: a single contract
// when the BillPeriod pins contractId, or all contracts of a channel when it is
// channel-wide (contractId empty + channel set).
type billScope struct {
	contractID string
	channel    string
	contracts  map[string]bool
	wildcard   bool
}

func (sc billScope) hasContract(contractID string) bool {
	if sc.wildcard {
		return true
	}
	if contractID == "" {
		return false
	}
	return sc.contracts[contractID]
}

// scopeForPeriod resolves the billing scope of a BillPeriod against M2 contracts.
func scopeForPeriod(m2 domain.M2State, period *domain.BillPeriod) billScope {
	sc := billScope{contractID: period.ContractID, channel: period.Channel, contracts: map[string]bool{}}
	if period.ContractID != "" {
		sc.contracts[period.ContractID] = true
		return sc
	}
	if strings.TrimSpace(period.Channel) == "" {
		sc.wildcard = true
		return sc
	}
	for _, c := range m2.Contracts {
		ch := contractChannel(m2, c.ID)
		if ch != "" && ch != period.Channel {
			continue
		}
		sc.contracts[c.ID] = true
	}
	return sc
}

// normalizeChannel maps the M2 customer channel vocabulary (外部企业/内部业务/开放平台
// and synonyms) onto the frozen M3/M4 channel codes open/internal/enterprise.
func normalizeChannel(ch string) string {
	switch strings.TrimSpace(ch) {
	case ChannelOpen, "开放平台", "open-platform":
		return ChannelOpen
	case ChannelInternal, "内部业务", "internal-cost-center":
		return ChannelInternal
	case ChannelEnterprise, "外部企业", "enterprise-monthly":
		return ChannelEnterprise
	}
	return strings.TrimSpace(ch)
}

func findCustomer(cs []domain.Customer, id string) *domain.Customer {
	for i := range cs {
		if cs[i].ID == id {
			return &cs[i]
		}
	}
	return nil
}

// contractChannel resolves a contract's channel through its M2 customer.
func contractChannel(m2 domain.M2State, contractID string) string {
	contract := findContract(m2.Contracts, contractID)
	if contract == nil {
		return ""
	}
	cust := findCustomer(m2.Customers, contract.CustomerID)
	if cust == nil {
		return ""
	}
	return normalizeChannel(cust.Channel)
}

// m3ChannelForContract falls back to the M3 account channel matched by the
// contract's request tenant or enterprise id.
func m3ChannelForContract(m3 domain.M3State, m2 domain.M2State, contractID string) string {
	if contractID == "" {
		return ""
	}
	tenants := map[string]bool{}
	for _, r := range m3.Requests {
		if r.ContractID == contractID && r.TenantID != "" {
			tenants[r.TenantID] = true
		}
	}
	customerID := ""
	if c := findContract(m2.Contracts, contractID); c != nil {
		customerID = c.CustomerID
	}
	for _, a := range m3.Accounts {
		if customerID != "" && a.EnterpriseID != "" && a.EnterpriseID == customerID {
			if ch := normalizeChannel(a.Channel); ch != "" {
				return ch
			}
		}
	}
	for _, a := range m3.Accounts {
		if a.TenantID != "" && tenants[a.TenantID] {
			if ch := normalizeChannel(a.Channel); ch != "" {
				return ch
			}
		}
	}
	return ""
}

// resolveChannelForBill picks the bill channel: explicit BillPeriod channel first,
// then M2 customer channel, then M3 account channel, defaulting to enterprise.
func resolveChannelForBill(m2 domain.M2State, m3 domain.M3State, period *domain.BillPeriod) string {
	if ch := normalizeChannel(period.Channel); ch != "" {
		return ch
	}
	if ch := contractChannel(m2, period.ContractID); ch != "" {
		return ch
	}
	if ch := m3ChannelForContract(m3, m2, period.ContractID); ch != "" {
		return ch
	}
	return ChannelEnterprise
}

// resolveEnterpriseForBill resolves the enterprise/cost-center id for the bill:
// the contract's M2 customer first, then the matching M3 account EnterpriseID /
// CostCenterID.
func resolveEnterpriseForBill(m2 domain.M2State, m3 domain.M3State, period *domain.BillPeriod) string {
	if c := findContract(m2.Contracts, period.ContractID); c != nil && c.CustomerID != "" {
		return c.CustomerID
	}
	if period.ContractID == "" {
		return ""
	}
	for _, r := range m3.Requests {
		if r.ContractID != period.ContractID {
			continue
		}
		for _, a := range m3.Accounts {
			if a.TenantID != "" && a.TenantID == r.TenantID {
				if a.Channel == ChannelInternal && a.CostCenterID != "" {
					return a.CostCenterID
				}
				if a.EnterpriseID != "" {
					return a.EnterpriseID
				}
			}
		}
	}
	return ""
}

// billableCharge applies the M3 charge inclusion rules: pending charges are not
// billed; a bare "reversed" original is excluded; a negative 冲正 row (ReversedRef
// set, status reversed) is included as its own negative line referencing the
// original (不改原价、不计双重), unless the original was itself marked reversed.
func billableCharge(c domain.Charge, byKey map[string]domain.Charge) bool {
	if c.Status == "pending" {
		return false
	}
	if c.ReversedRef != "" {
		if orig, ok := byKey[c.ReversedRef]; ok && orig.Status == "reversed" && orig.ReversedRef == "" {
			return false
		}
		return true
	}
	if c.Status == "reversed" {
		return false
	}
	return true
}

// withinPeriod reports whether ts falls in [start,end). Empty bounds are open;
// an empty ts is included (lenient for fixtures without timestamps).
func withinPeriod(ts, start, end string) bool {
	if ts == "" {
		return true
	}
	if start != "" && ts < start {
		return false
	}
	if end != "" && ts >= end {
		return false
	}
	return true
}

func floorGroupForItem(groups []domain.FloorGroup, serviceItemID string) string {
	if serviceItemID == "" {
		return ""
	}
	for _, g := range groups {
		for _, sid := range g.ServiceItemIDs {
			if sid == serviceItemID {
				return g.ID
			}
		}
	}
	return ""
}

// deriveConsumptionLines derives consumption BillLines from M3 charges within a
// billing period scope. Each posted charge becomes one line keyed by
// "cons:charge:<businessKey>"; a negative 冲正 becomes its own line referencing
// the original via RefLineID. It returns the lines plus the summed M3 rounding
// tail (尾差单列) for the included charges.
func deriveConsumptionLines(m3 domain.M3State, m2 domain.M2State, sc billScope, period *domain.BillPeriod, actor, now string) ([]domain.BillLine, *big.Rat) {
	reqByID := map[string]domain.Request{}
	for _, r := range m3.Requests {
		if r.RequestID != "" {
			reqByID[r.RequestID] = r
		}
		if r.ID != "" {
			if _, exists := reqByID[r.ID]; !exists {
				reqByID[r.ID] = r
			}
		}
	}
	siByID := map[string]domain.ServiceItem{}
	for _, si := range m2.ServiceItems {
		siByID[si.ID] = si
	}
	// earliest attempt / usage timestamps as acceptedAt fallbacks.
	attemptTS := map[string]string{}
	for _, a := range m3.Attempts {
		ts := a.Metadata.CreatedAt
		if a.RequestID == "" || ts == "" {
			continue
		}
		if cur, ok := attemptTS[a.RequestID]; !ok || ts < cur {
			attemptTS[a.RequestID] = ts
		}
	}
	usageTS := map[string]string{}
	for _, u := range m3.Usages {
		ts := u.RecordedAt
		if u.RequestID == "" || ts == "" {
			continue
		}
		if cur, ok := usageTS[u.RequestID]; !ok || ts < cur {
			usageTS[u.RequestID] = ts
		}
	}
	chargeByKey := map[string]domain.Charge{}
	for _, c := range m3.Charges {
		if c.BusinessKey != "" {
			chargeByKey[c.BusinessKey] = c
		}
	}

	var lines []domain.BillLine
	rounding := ratZero()
	for _, c := range m3.Charges {
		if !billableCharge(c, chargeByKey) {
			continue
		}
		contractID, serviceItemID, acceptedAt := "", "", ""
		if req, ok := reqByID[c.RequestID]; ok {
			contractID = req.ContractID
			serviceItemID = req.ServiceItemID
			acceptedAt = req.AcceptedAt
			if acceptedAt == "" {
				acceptedAt = req.Snapshot.AcceptedAt
			}
		}
		if contractID == "" && serviceItemID != "" {
			if si, ok := siByID[serviceItemID]; ok {
				contractID = si.ContractID
			}
		}
		if contractID == "" && sc.contractID != "" {
			contractID = sc.contractID
		}
		if contractID == "" || !sc.hasContract(contractID) {
			continue
		}
		if acceptedAt == "" {
			acceptedAt = attemptTS[c.RequestID]
		}
		if acceptedAt == "" {
			acceptedAt = usageTS[c.RequestID]
		}
		if acceptedAt == "" {
			acceptedAt = c.Metadata.CreatedAt
		}
		if !withinPeriod(acceptedAt, period.StartAt, period.EndAt) {
			continue
		}
		floorGroupID := ""
		if si, ok := siByID[serviceItemID]; ok && si.FloorGroupID != "" {
			floorGroupID = si.FloorGroupID
		}
		if floorGroupID == "" {
			floorGroupID = floorGroupForItem(m2.FloorGroups, serviceItemID)
		}
		currency := c.Currency
		if currency == "" {
			currency = c.PriceSnapshot.Currency
		}
		if currency == "" {
			currency = "CNY"
		}
		refLineID := ""
		if c.ReversedRef != "" {
			refLineID = "cons:charge:" + c.ReversedRef
		}
		lines = append(lines, domain.BillLine{
			Metadata:      metadataOf(auth.RandomID("bline"), 1, actor, now),
			LineKind:      LineConsumption,
			ItemKey:       "cons:charge:" + c.BusinessKey,
			ContractID:    contractID,
			ServiceItemID: serviceItemID,
			FloorGroupID:  floorGroupID,
			RefLineID:     refLineID,
			Amount:        c.Amount,
			Currency:      currency,
			PeriodStart:   period.StartAt,
			PeriodEnd:     period.EndAt,
			Status:        LineStatusPosted,
		})
		if c.RoundingDebit != "" {
			if r, ok := ratFromDecimal(c.RoundingDebit); ok {
				rounding = ratAdd(rounding, r)
			}
		}
	}
	sortLines(lines)
	return lines, rounding
}

// mergeConsumptionLines merges derived lines into st.BillLines idempotently by
// itemKey (existing keys are skipped, never double-counted) and resolves a
// reversal line's RefLineID from the original line's itemKey to its line id.
func mergeConsumptionLines(st *domain.M4State, derived []domain.BillLine) []domain.BillLine {
	existing := map[string]string{} // itemKey -> lineID
	for _, ln := range st.BillLines {
		if ln.ItemKey != "" {
			existing[ln.ItemKey] = ln.ID
		}
	}
	var created []domain.BillLine
	for _, d := range derived {
		if _, ok := existing[d.ItemKey]; ok {
			continue
		}
		if strings.HasPrefix(d.RefLineID, "cons:charge:") {
			if id, ok := existing[d.RefLineID]; ok {
				d.RefLineID = id
			}
		}
		st.BillLines = append(st.BillLines, d)
		existing[d.ItemKey] = d.ID
		created = append(created, d)
	}
	return created
}

// m3RoundingForLines sums the M3 rounding tail (尾差) for charges that back the
// given consumption lines.
func m3RoundingForLines(m3 domain.M3State, lines []domain.BillLine) *big.Rat {
	keys := map[string]bool{}
	for _, ln := range lines {
		if ln.LineKind == LineConsumption {
			keys[ln.ItemKey] = true
		}
	}
	sum := ratZero()
	for _, c := range m3.Charges {
		if keys["cons:charge:"+c.BusinessKey] && c.RoundingDebit != "" {
			if r, ok := ratFromDecimal(c.RoundingDebit); ok {
				sum = ratAdd(sum, r)
			}
		}
	}
	return sum
}

// FeedResult summarizes one M3→M4 consumption feed.
type FeedResult struct {
	BillPeriodID     string `json:"billPeriodId"`
	Created          int    `json:"created"`
	Existing         int    `json:"existing"`
	ConsumptionTotal string `json:"consumptionTotal"`
}

// applyFeedWithTx is applyFeed with the commit transaction so audit is written in
// the same commit.
func (s *Service) FeedConsumption(ctx context.Context, billPeriodID, actor, reason, traceID string) (FeedResult, error) {
	m2 := s.readM2()
	m3 := s.readM3()
	var out FeedResult
	_, err := s.db.CommitM4(ctx, platform.Operation{}, func(st *domain.M4State, tx platform.Tx) (platform.Result, error) {
		res, err := s.applyFeedWithTx(st, tx, m2, m3, billPeriodID, actor, reason, traceID)
		if err != nil {
			return platform.Result{}, err
		}
		out = res
		return platform.Result{Status: http.StatusOK, Body: marshalBody(res)}, nil
	})
	return out, err
}

// applyFeedWithTx is applyFeed with the commit transaction so audit is written in
// the same commit.
func (s *Service) applyFeedWithTx(st *domain.M4State, tx platform.Tx, m2 domain.M2State, m3 domain.M3State, billPeriodID, actor, reason, traceID string) (FeedResult, error) {
	period := findBillPeriod(st.BillPeriods, billPeriodID)
	if period == nil {
		return FeedResult{}, ErrBillPeriodNotFound
	}
	sc := scopeForPeriod(m2, period)
	derived, _ := deriveConsumptionLines(m3, m2, sc, period, actor, s.nowStr())
	created := mergeConsumptionLines(st, derived)
	existing := 0
	total := ratZero()
	for _, ln := range st.BillLines {
		if ln.LineKind != LineConsumption || !sc.hasContract(ln.ContractID) || ln.Status == LineStatusReversed {
			continue
		}
		if !withinWindow(ln.PeriodStart, ln.PeriodEnd, period.StartAt, period.EndAt) {
			continue
		}
		existing++
		if r, ok := ratFromDecimal(ln.Amount); ok {
			total = ratAdd(total, r)
		}
	}
	appendAudit(tx.Identity(), s.nowStr(), actor, "bill.feedConsumption", billPeriodID, reason, traceID, nil, map[string]any{"created": len(created), "existing": existing})
	return FeedResult{BillPeriodID: billPeriodID, Created: len(created), Existing: existing, ConsumptionTotal: ratDec(total)}, nil
}

// sortBillLines is a stable deterministic order used by feeds/tests.
func sortBillLines(lines []domain.BillLine) {
	sort.SliceStable(lines, func(i, j int) bool { return lines[i].ItemKey < lines[j].ItemKey })
}
