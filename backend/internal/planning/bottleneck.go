package planning

import "token-factory/internal/v21"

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
		for id, lines := range members {
			for _, ln := range lines {
				s.budgetOf[ln] = id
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
