package planning

import (
	"sort"

	"token-factory/internal/v21"
)

// BottleneckBudget is a capacity ceiling shared by several independent supplies
// (different stable supplyIds), e.g. two production lines behind one KV-transfer
// or network bottleneck. Declaring the budget is the EXPLICIT joint accounting
// required by A-CONTRACTS §3.3 C3: every member supply is deducted against the
// same budget, so two supplies that each have room cannot together oversell it.
type BottleneckBudget struct {
	InputTps  int64               `json:"inputTps"`
	OutputTps int64               `json:"outputTps"`
	Feasible  []v21.FeasiblePoint `json:"feasible,omitempty"` // optional joint points; default = the budget vector
}

// BottleneckGroup is a neutral membership carrier (bottleneckId → distinct
// supplyIds). The D-track routing.SharedBottleneckGroups resolution (over
// ServiceBinding → EndpointSupply closures) converts into this shape so planning
// stays free of a routing import; WithBottleneckGroups turns it into the members
// map of WithBottleneckBudgets.
type BottleneckGroup struct {
	BottleneckID string
	SupplyIDs    []string
}

// WithBottleneckGroups declares shared bottleneck budgets from resolved groups:
// budgets maps a bottleneck id to its ceiling; groups carries the membership
// (which supplies share each bottleneck). A shared group without a ceiling
// blocks new locks until a budget is declared.
func WithBottleneckGroups(budgets map[string]BottleneckBudget, groups []BottleneckGroup) Option {
	members := map[string][]string{}
	for _, g := range groups {
		members[g.BottleneckID] = append(members[g.BottleneckID], g.SupplyIDs...)
	}
	return WithBottleneckBudgets(budgets, members)
}

// WithBottleneckBudgets declares shared bottleneck budgets. budgets maps a budget
// id to its ceiling; members maps a budget id to the line ids (stable supplyIds)
// that share it.
func WithBottleneckBudgets(budgets map[string]BottleneckBudget, members map[string][]string) Option {
	return func(s *Service) {
		s.budgets = map[string]BottleneckBudget{}
		for id, b := range budgets {
			s.budgets[id] = b
		}
		s.budgetOf = map[string]string{}
		s.missingBudgetOf = map[string]string{}
		ids := make([]string, 0, len(members))
		for id := range members {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		for _, id := range ids {
			if id == "" {
				continue
			}
			distinct := map[string]struct{}{}
			for _, line := range members[id] {
				if line != "" {
					distinct[line] = struct{}{}
				}
			}
			_, declared := budgets[id]
			for line := range distinct {
				if declared {
					s.budgetOf[line] = id
				} else if len(distinct) >= 2 {
					s.missingBudgetOf[line] = id
				}
			}
		}
	}
}

// BottleneckBudgetOf reports the declared shared bottleneck budget of a supply.
func (s *Service) BottleneckBudgetOf(lineID string) (string, bool) {
	id, ok := s.budgetOf[lineID]
	return id, ok
}

func (s *Service) budgetIDFor(lineID string) string { return s.budgetOf[lineID] }

func (s *Service) budgetMembers(budgetID string) []string {
	var out []string
	for ln, id := range s.budgetOf {
		if id == budgetID {
			out = append(out, ln)
		}
	}
	return out
}
