package routing

import (
	"sort"
	"strings"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// AttributionReader exposes the read-only M1/M2 state used to capture the
// acceptance-time attribution snapshot (M5-T16). *store.Store satisfies it; the
// m3integ commiter-wrapped store does not, so integration injects the raw store
// via WithAttributionReader.
type AttributionReader interface {
	ReadM1(func(domain.M1State))
	ReadM2(func(domain.M2State))
}

// acceptanceSnapshot is the M5-T16 optional Request attribution snapshot.
type acceptanceSnapshot struct {
	SalesID           string
	CustomerID        string
	Channel           string
	ContractID        string
	LineID            string
	LineName          string
	GroupID           string
	ResourceGroupID   string
	ResourceGroupRole string
	ResourceBatchID   string
	MachineModel      string
	Topology          string
	PolicyVersion     string
}

func (s *Service) attributionReader() AttributionReader {
	if s.reader != nil {
		return s.reader
	}
	if r, ok := s.db.(AttributionReader); ok {
		return r
	}
	return nil
}

// snapshotFor resolves the acceptance-time attribution snapshot from the
// committed M2 contract/service item (sales/customer/contract), M3 account
// (channel) and M1 line/resource group/allocation/delivery state (line, machine,
// topology, resource batch). Missing pieces remain empty (unknown) and are
// never backfilled from later configuration. It reads only committed snapshots,
// so it is safe inside the acceptance commit callback.
func (s *Service) snapshotFor(st domain.M3State, in platform.RouterInput, decision domain.RouteDecision) acceptanceSnapshot {
	snap := acceptanceSnapshot{PolicyVersion: decision.PolicyVersion, GroupID: decision.ChosenGroup}

	// Channel at acceptance: active M3 account for the tenant (open → enterprise → internal).
	if in.TenantID != "" {
		pref := []string{"open", "enterprise", "internal"}
		done := false
		for _, ch := range pref {
			for _, a := range st.Accounts {
				if a.TenantID == in.TenantID && a.Status == "active" && a.Channel == ch {
					snap.Channel = a.Channel
					done = true
					break
				}
			}
			if done {
				break
			}
		}
		if !done {
			for _, a := range st.Accounts {
				if a.TenantID == in.TenantID && a.Status == "active" {
					snap.Channel = a.Channel
					break
				}
			}
		}
	}

	// Routing product (for SKU-based service item resolution when ServiceItemID was not passed).
	var product domain.RoutingProduct
	hasProduct := false
	if p, ok := findProduct(activeProducts(st), in.ProductOrModel); ok {
		product = p
		hasProduct = true
	}

	// Candidate chosen by the route plan (lineID if present, else supply pool group).
	var cand candidate
	hasCand := false
	if hasProduct {
		for _, c := range boundCandidates(activeBindings(st, product.ID)) {
			if c.label() == decision.ChosenGroup {
				cand = c
				hasCand = true
				break
			}
		}
		if !hasCand && len(boundCandidates(activeBindings(st, product.ID))) == 1 {
			cand = boundCandidates(activeBindings(st, product.ID))[0]
			hasCand = true
		}
	}

	reader := s.attributionReader()
	if reader == nil {
		if hasCand {
			snap.LineID = cand.lineID
			if snap.GroupID == "" {
				snap.GroupID = cand.groupID
			}
		}
		return snap
	}

	var m2 domain.M2State
	reader.ReadM2(func(st domain.M2State) { m2 = st })
	var si *domain.ServiceItem
	if in.ServiceItemID != "" {
		for i := range m2.ServiceItems {
			if m2.ServiceItems[i].ID == in.ServiceItemID {
				si = &m2.ServiceItems[i]
				break
			}
		}
	}
	if si == nil && hasProduct && product.SKUCode != "" {
		for i := range m2.ServiceItems {
			if m2.ServiceItems[i].SKUCode == product.SKUCode && m2.ServiceItems[i].Status == "active" {
				si = &m2.ServiceItems[i]
				break
			}
		}
	}
	if si != nil {
		snap.ContractID = si.ContractID
		for i := range m2.Contracts {
			if m2.Contracts[i].ID == si.ContractID {
				snap.SalesID = m2.Contracts[i].SalesID
				snap.CustomerID = m2.Contracts[i].CustomerID
				break
			}
		}
	}

	var m1 domain.M1State
	reader.ReadM1(func(st domain.M1State) { m1 = st })

	lineID := ""
	if hasCand {
		lineID = cand.lineID
		if snap.GroupID == "" {
			snap.GroupID = cand.groupID
		}
	}
	findLine := func(id string) *domain.Line {
		for i := range m1.Lines {
			if m1.Lines[i].ID == id {
				return &m1.Lines[i]
			}
		}
		return nil
	}
	findGroup := func(id string) *domain.ResourceGroup {
		for i := range m1.ResourceGroups {
			if m1.ResourceGroups[i].ID == id {
				return &m1.ResourceGroups[i]
			}
		}
		return nil
	}
	findDelivery := func(id string) *domain.Delivery {
		for i := range m1.Deliveries {
			if m1.Deliveries[i].ID == id {
				return &m1.Deliveries[i]
			}
		}
		return nil
	}

	// Resolve the resource group: chosen group directly, or the line's primary group.
	var rg *domain.ResourceGroup
	chosen := strings.TrimSpace(decision.ChosenGroup)
	if chosen != "" {
		rg = findGroup(chosen)
	}
	if rg == nil && hasCand && cand.groupID != "" {
		rg = findGroup(cand.groupID)
	}
	if rg != nil && lineID == "" {
		lineID = rg.LineID
	}
	if lineID == "" && chosen != "" {
		if l := findLine(chosen); l != nil {
			lineID = l.ID
		}
	}
	line := findLine(lineID)
	if rg == nil && lineID != "" {
		var groups []domain.ResourceGroup
		for _, g := range m1.ResourceGroups {
			if g.LineID == lineID {
				groups = append(groups, g)
			}
		}
		sort.SliceStable(groups, func(i, j int) bool {
			ri, rj := roleOrder(groups[i].Role), roleOrder(groups[j].Role)
			if ri != rj {
				return ri < rj
			}
			return groups[i].ID < groups[j].ID
		})
		if len(groups) > 0 {
			rg = &groups[0]
		}
	}
	if lineID != "" {
		snap.LineID = lineID
	}
	if line != nil {
		snap.LineName = line.Name
		snap.Topology = line.Topology
	}
	if rg != nil {
		snap.ResourceGroupID = rg.ID
		snap.ResourceGroupRole = rg.Role
		if rg.Machine != "" {
			snap.MachineModel = rg.Machine
		}
		if lineID == "" && rg.LineID != "" {
			snap.LineID = rg.LineID
			if l := findLine(rg.LineID); l != nil {
				snap.LineName = l.Name
				if snap.Topology == "" {
					snap.Topology = l.Topology
				}
			}
		}
	}
	// Topology fallback from the line's recipe version / group roles (snapshot at acceptance).
	if snap.Topology == "" && line != nil && line.RecipeVersionID != "" {
		for _, rv := range m1.RecipeVersions {
			if rv.ID == line.RecipeVersionID {
				snap.Topology = rv.Topology
				break
			}
		}
	}
	if snap.Topology == "" && rg != nil {
		hasFull, hasPD := false, false
		for _, g := range m1.ResourceGroups {
			if g.LineID == snap.LineID {
				switch strings.ToLower(g.Role) {
				case "full":
					hasFull = true
				case "p", "d", "kv":
					hasPD = true
				}
			}
		}
		if hasFull {
			snap.Topology = "mixed"
		} else if hasPD {
			snap.Topology = "split"
		}
	}
	// Machine fallback from recipe group spec / allocated delivery.
	if snap.MachineModel == "" && line != nil && line.RecipeVersionID != "" && rg != nil {
		for _, rv := range m1.RecipeVersions {
			if rv.ID != line.RecipeVersionID {
				continue
			}
			for _, gs := range rv.GroupSpecs {
				if strings.EqualFold(gs.Role, rg.Role) && gs.Machine != "" {
					snap.MachineModel = gs.Machine
					break
				}
			}
		}
	}
	// Resource batch = the delivery batch allocated to this resource group (snapshot).
	var deliveryIDs []string
	seen := map[string]bool{}
	groupIDMatch := ""
	if rg != nil {
		groupIDMatch = rg.ID
	}
	for _, a := range m1.Allocations {
		matches := (groupIDMatch != "" && a.ResourceGroupID == groupIDMatch) ||
			(groupIDMatch == "" && snap.LineID != "" && a.ResourceGroupID != "" && isGroupOfLine(m1, a.ResourceGroupID, snap.LineID))
		if matches && a.DeliveryID != "" && !seen[a.DeliveryID] {
			seen[a.DeliveryID] = true
			deliveryIDs = append(deliveryIDs, a.DeliveryID)
		}
	}
	sort.Strings(deliveryIDs)
	if len(deliveryIDs) > 0 {
		snap.ResourceBatchID = deliveryIDs[0]
		if d := findDelivery(deliveryIDs[0]); d != nil && snap.MachineModel == "" {
			snap.MachineModel = d.Machine
		}
	}
	return snap
}

func isGroupOfLine(m1 domain.M1State, groupID, lineID string) bool {
	for i := range m1.ResourceGroups {
		if m1.ResourceGroups[i].ID == groupID {
			return m1.ResourceGroups[i].LineID == lineID
		}
	}
	return false
}

func roleOrder(role string) int {
	switch strings.ToLower(role) {
	case "full":
		return 0
	case "p":
		return 1
	case "d":
		return 2
	case "kv":
		return 3
	}
	return 4
}

// instanceFor resolves the concrete M1 instance that executed an attempt (for
// Attempt.InstanceID), preferring running+healthy instances and a stable ID order.
func (s *Service) instanceFor(lineID, groupID string) string {
	reader := s.attributionReader()
	if reader == nil {
		return ""
	}
	var m1 domain.M1State
	reader.ReadM1(func(st domain.M1State) { m1 = st })
	lineID, groupID = strings.TrimSpace(lineID), strings.TrimSpace(groupID)
	pick := func(match func(domain.Instance) bool) string {
		var cands []domain.Instance
		for _, in := range m1.Instances {
			if match(in) {
				cands = append(cands, in)
			}
		}
		if len(cands) == 0 {
			return ""
		}
		sort.SliceStable(cands, func(i, j int) bool {
			si, sj := instanceRank(cands[i]), instanceRank(cands[j])
			if si != sj {
				return si < sj
			}
			return cands[i].ID < cands[j].ID
		})
		return cands[0].ID
	}
	if lineID != "" {
		if id := pick(func(in domain.Instance) bool { return in.LineID == lineID }); id != "" {
			return id
		}
	}
	if groupID != "" {
		if id := pick(func(in domain.Instance) bool { return in.ResourceGroupID == groupID || in.LineID == groupID }); id != "" {
			return id
		}
	}
	// Chosen candidate may itself be a resource group id recorded as LineID.
	if lineID != "" {
		if id := pick(func(in domain.Instance) bool { return in.ResourceGroupID == lineID }); id != "" {
			return id
		}
	}
	return ""
}

func instanceRank(in domain.Instance) int {
	rank := 0
	if in.Status != "running" {
		rank += 2
	}
	if in.Health != "healthy" {
		rank++
	}
	return rank
}
