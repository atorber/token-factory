package costing

import (
	"math/big"
	"sort"
	"strings"

	"token-factory/internal/domain"
)

// canonicalStageRole normalizes M1 roles/imported stageRole values. kv (传输) is
// mapped to "transport"; full (mixed-line resource group role) is mapped to
// "mixed". Empty stays empty = unknown (legacy data; never backfilled from
// current configuration).
func canonicalStageRole(role string) string {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case "p":
		return StageRoleP
	case "d":
		return StageRoleD
	case "transport", "kv":
		return StageRoleTransport
	case "mixed", "full":
		return StageRoleMixed
	}
	return ""
}

func validStageRoleInput(role string) bool {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case "", "p", "d", "transport", "kv", "mixed", "full":
		return true
	}
	return false
}

// resolvedImport is the stage/attribution metadata captured for a NEW import
// from the then-current M1 line/resource-group/allocation snapshot. Legacy
// persisted entries missing these fields stay unknown and are never rewritten.
type resolvedImport struct {
	StageRole       string
	LineID          string
	LineName        string
	MachineModel    string
	Topology        string
	ResourceBatchID string
}

func (s *Service) resolveImportMetadata(stageRole, lineID, machineModel, topology, resourceGroupID, resourceBatchID string) resolvedImport {
	out := resolvedImport{
		StageRole:       canonicalStageRole(stageRole),
		LineID:          strings.TrimSpace(lineID),
		MachineModel:    strings.TrimSpace(machineModel),
		Topology:        strings.ToLower(strings.TrimSpace(topology)),
		ResourceBatchID: strings.TrimSpace(resourceBatchID),
	}
	if s.m1 == nil {
		return out
	}
	if out.StageRole != "" && out.LineID != "" && out.MachineModel != "" && out.Topology != "" && out.ResourceBatchID != "" {
		return out
	}
	var m1 domain.M1State
	s.m1.ReadM1(func(st domain.M1State) { m1 = st })
	var rg *domain.ResourceGroup
	groupID := strings.TrimSpace(resourceGroupID)
	if groupID != "" {
		for i := range m1.ResourceGroups {
			if m1.ResourceGroups[i].ID == groupID {
				rg = &m1.ResourceGroups[i]
				break
			}
		}
	}
	if rg == nil && out.LineID != "" {
		// No explicit resource group: only resolve role when the line has a single group.
		var groups []domain.ResourceGroup
		for _, g := range m1.ResourceGroups {
			if g.LineID == out.LineID {
				groups = append(groups, g)
			}
		}
		if len(groups) == 1 {
			rg = &groups[0]
		}
	}
	if rg != nil {
		if out.StageRole == "" {
			out.StageRole = canonicalStageRole(rg.Role)
		}
		if out.LineID == "" && rg.LineID != "" {
			out.LineID = rg.LineID
		}
		if out.MachineModel == "" && rg.Machine != "" {
			out.MachineModel = rg.Machine
		}
	}
	var line *domain.Line
	if out.LineID != "" {
		for i := range m1.Lines {
			if m1.Lines[i].ID == out.LineID {
				line = &m1.Lines[i]
				break
			}
		}
	}
	if line != nil {
		out.LineName = line.Name
		if out.Topology == "" {
			out.Topology = strings.ToLower(strings.TrimSpace(line.Topology))
		}
		if out.Topology == "" && line.RecipeVersionID != "" {
			for _, rv := range m1.RecipeVersions {
				if rv.ID == line.RecipeVersionID && rv.Topology != "" {
					out.Topology = strings.ToLower(strings.TrimSpace(rv.Topology))
					break
				}
			}
		}
	}
	if out.Topology == "" && line != nil {
		hasFull, hasPD := false, false
		for _, g := range m1.ResourceGroups {
			if g.LineID != line.ID {
				continue
			}
			switch strings.ToLower(g.Role) {
			case "full":
				hasFull = true
			case "p", "d", "kv":
				hasPD = true
			}
		}
		if hasFull {
			out.Topology = "mixed"
		} else if hasPD {
			out.Topology = "split"
		}
	}
	// A mixed topology unambiguously maps to the mixed pool (full-line role);
	// split topology without a known group role stays unknown (no guessing).
	if out.StageRole == "" && out.Topology == "mixed" {
		out.StageRole = StageRoleMixed
	}
	if out.ResourceBatchID == "" {
		var deliveries []string
		seen := map[string]bool{}
		for _, a := range m1.Allocations {
			match := (rg != nil && a.ResourceGroupID == rg.ID) ||
				(rg == nil && out.LineID != "" && a.ResourceGroupID != "" && groupLine(m1, a.ResourceGroupID) == out.LineID)
			if match && a.DeliveryID != "" && !seen[a.DeliveryID] {
				seen[a.DeliveryID] = true
				deliveries = append(deliveries, a.DeliveryID)
			}
		}
		sort.Strings(deliveries)
		if len(deliveries) > 0 {
			out.ResourceBatchID = deliveries[0]
			if out.MachineModel == "" {
				for _, d := range m1.Deliveries {
					if d.ID == deliveries[0] && d.Machine != "" {
						out.MachineModel = d.Machine
						break
					}
				}
			}
		}
	}
	return out
}

func groupLine(m1 domain.M1State, groupID string) string {
	for i := range m1.ResourceGroups {
		if m1.ResourceGroups[i].ID == groupID {
			return m1.ResourceGroups[i].LineID
		}
	}
	return ""
}

// requestSnapshot is the acceptance-time attribution snapshot read from the
// requestId-keyed M3 Request. Missing Request or empty fields remain empty =
// unknown / unallocated; never inferred from current contract/line config.
type requestSnapshot struct {
	SalesID       string
	CustomerID    string
	Channel       string
	LineID        string
	LineName      string
	MachineModel  string
	Topology      string
	ContractID    string
	PolicyVersion string
	AcceptedAt    string
}

func (s *Service) requestSnapshots(ids []string) map[string]requestSnapshot {
	out := map[string]requestSnapshot{}
	if s.m3 == nil {
		return out
	}
	want := map[string]bool{}
	for _, id := range ids {
		if id != "" {
			want[id] = true
		}
	}
	if len(want) == 0 {
		return out
	}
	s.m3.ReadM3(func(st domain.M3State) {
		for _, r := range st.Requests {
			if !want[r.RequestID] {
				continue
			}
			out[r.RequestID] = requestSnapshot{
				SalesID:       r.SalesID,
				CustomerID:    r.CustomerID,
				Channel:       r.Channel,
				LineID:        r.LineID,
				LineName:      r.LineName,
				MachineModel:  r.MachineModel,
				Topology:      r.Topology,
				ContractID:    r.ContractID,
				PolicyVersion: r.PolicyVersion,
				AcceptedAt:    r.AcceptedAt,
			}
		}
	})
	return out
}

// poolSpec is one separable production fee pool: entries are grouped by cost
// layer (L1/L2/L3) and stage/attribution snapshot (P/D/transport/mixed, line,
// machine, topology). Each production entry belongs to exactly one pool, so
// across-pool allocation never double-counts a fee.
type poolSpec struct {
	key          string
	poolID       string
	stage        string
	stageRole    string
	lineID       string
	machineModel string
	topology     string
	entries      []int
	amount       *big.Rat
}

func normalizeTopology(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func (s *Service) buildPools(st *domain.M4State, period *domain.CostPeriod, explicitPoolID string) []*poolSpec {
	periodID := ""
	if period != nil {
		periodID = period.ID
	}
	byKey := map[string]*poolSpec{}
	var order []string
	for i := range st.CostEntries {
		e := &st.CostEntries[i]
		if e.Status != entryImported || e.Bucket != BucketProduction {
			continue
		}
		if !entryMatchesPeriod(*e, period) {
			continue
		}
		amt, okA := ratFromDecimal(e.Amount)
		if !okA {
			continue // missing amount = provisional/unknown (never zero-filled)
		}
		role := canonicalStageRole(e.StageRole)
		stage := e.Stage
		if stage == "" {
			stage = StageL1
		}
		key := strings.Join([]string{stage, role, strings.TrimSpace(e.LineID), strings.TrimSpace(e.MachineModel), normalizeTopology(e.Topology)}, "|")
		p := byKey[key]
		if p == nil {
			p = &poolSpec{
				key:          key,
				stage:        stage,
				stageRole:    role,
				lineID:       strings.TrimSpace(e.LineID),
				machineModel: strings.TrimSpace(e.MachineModel),
				topology:     normalizeTopology(e.Topology),
				amount:       ratZero(),
			}
			byKey[key] = p
			order = append(order, key)
		}
		p.entries = append(p.entries, i)
		p.amount = ratAdd(p.amount, amt)
	}
	pools := make([]*poolSpec, 0, len(order))
	for _, k := range order {
		pools = append(pools, byKey[k])
	}
	if len(pools) == 0 {
		// Preserve legacy behaviour (T15): no allocatable production fee yields
		// zero shares for the supplied weights.
		pools = append(pools, &poolSpec{key: "default", stage: StageL1, amount: ratZero()})
	}
	for i, p := range pools {
		if len(pools) == 1 {
			if explicitPoolID != "" {
				p.poolID = explicitPoolID
			} else {
				p.poolID = periodID + ":production"
			}
			continue
		}
		base := explicitPoolID
		if base == "" {
			base = periodID + ":production"
		}
		parts := []string{p.stage}
		if p.stageRole != "" {
			parts = append(parts, p.stageRole)
		}
		if p.lineID != "" {
			parts = append(parts, p.lineID)
		}
		if p.machineModel != "" {
			parts = append(parts, p.machineModel)
		}
		if p.topology != "" {
			parts = append(parts, p.topology)
		}
		p.poolID = base + ":" + strings.Join(parts, ":")
		if i > 0 && pools[i-1].poolID == p.poolID {
			p.poolID = p.poolID + ":" + itoaPool(i)
		}
	}
	return pools
}

func itoaPool(i int) string {
	if i == 0 {
		return "0"
	}
	var b [20]byte
	pos := len(b)
	for i > 0 {
		pos--
		b[pos] = byte('0' + i%10)
		i /= 10
	}
	return string(b[pos:])
}
