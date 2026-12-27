package quality

import (
	"context"

	"token-factory/internal/domain"
)

// Runner is the fixed-scenario mock QA runner. It turns a validated run input
// into measured feasible points plus a pass/fail verdict, so the quality track
// can produce T03/T05 evidence without a real GPU test bed. M1 keeps it
// deterministic and configurable; a real performance harness replaces it later.
type Runner interface {
	Run(ctx context.Context, run domain.BaselineRun) (points []domain.FeasiblePoint, passed bool, failReason string)
}

// MockRunner is a configurable, map-driven Runner. Each scenario is mapped to a
// fixed outcome; an unknown scenario fails with an explicit reason rather than
// fabricating capacity.
type MockRunner struct {
	specs map[string]ScenarioSpec
}

// ScenarioSpec is one fixed outcome for a scenario name.
type ScenarioSpec struct {
	Points     []domain.FeasiblePoint
	Passed     bool
	FailReason string
}

// NewMockRunner returns an empty runner; add scenarios with Set.
func NewMockRunner() *MockRunner {
	return &MockRunner{specs: map[string]ScenarioSpec{}}
}

// Set configures (or replaces) the fixed outcome for a scenario.
func (m *MockRunner) Set(scenario string, spec ScenarioSpec) {
	m.specs[scenario] = spec
}

// Run implements Runner. Unknown scenarios fail rather than fabricate a peak.
func (m *MockRunner) Run(_ context.Context, run domain.BaselineRun) ([]domain.FeasiblePoint, bool, string) {
	spec, ok := m.specs[run.Scenario]
	if !ok {
		return nil, false, "scenario not configured: " + run.Scenario
	}
	return append([]domain.FeasiblePoint(nil), spec.Points...), spec.Passed, spec.FailReason
}
