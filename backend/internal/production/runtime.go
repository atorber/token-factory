package production

import (
	"context"
	"fmt"
	"sync"
	"time"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// LineBehavior is the injectable failure profile of the mock runtime for one
// line (M1-CONTRACTS §4.3, platform/m1.go comments).
type LineBehavior struct {
	PreheatFail          bool  // preheat stage reports failure (PreheatHealthy=false)
	IncrementPreheatFail bool  // the new replicas fail warmup while the serving replicas stay healthy
	KVSaturated          bool  // split-line KV transfer is capped (bottleneck kv)
	KVCapTps             int64 // the capped KV transfer throughput when KVSaturated
	KVThroughputTps      int64 // explicit KV throughput override (0 = unreported/uncapped)
	DUnhealthy           bool  // d-group reports unhealthy independent of p-groups
}

// Task is a mock runtime task record, kept so QA/integration can observe the
// task id and progress deterministically (M1-CONTRACTS §4 synchronous commands).
type Task struct {
	ID      string `json:"id"`
	Op      string `json:"op"` // deploy | scale | drain | rollback
	LineID  string `json:"lineId"`
	GroupID string `json:"groupId,omitempty"`
	Status  string `json:"status"` // queued | running | done | failed
}

type mockGroup struct {
	role           string
	replicas       int
	readyReplicas  int
	health         string
}

type mockLine struct {
	groups []mockGroup
}

// MockRuntime implements platform.RuntimeAdapter with configurable failure
// knobs and a fixed clock. It is the M1-P mock adapter; a real engine adapter
// replaces it in later phases.
type MockRuntime struct {
	mu        sync.Mutex
	clock     func() time.Time
	seq       int
	lines     map[string]*mockLine
	behaviors map[string]LineBehavior
	tasks     map[string]Task
	taskOrder []string
}

var _ platform.RuntimeAdapter = (*MockRuntime)(nil)
var _ interface{ PreheatHealthy(string) bool } = (*MockRuntime)(nil)

// NewMockRuntime builds a mock runtime with a fixed clock.
func NewMockRuntime(clock func() time.Time) *MockRuntime {
	if clock == nil {
		clock = time.Now
	}
	return &MockRuntime{
		clock:     clock,
		lines:     make(map[string]*mockLine),
		behaviors: make(map[string]LineBehavior),
		tasks:     make(map[string]Task),
	}
}

// SetBehavior installs the failure profile for a line.
func (m *MockRuntime) SetBehavior(lineID string, b LineBehavior) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.behaviors[lineID] = b
}

// Behavior returns the current profile for a line.
func (m *MockRuntime) Behavior(lineID string) LineBehavior {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.behaviors[lineID]
}

// Tasks returns the recorded tasks in creation order (observability hook).
func (m *MockRuntime) Tasks() []Task {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Task, 0, len(m.taskOrder))
	for _, id := range m.taskOrder {
		out = append(out, m.tasks[id])
	}
	return out
}

// PreheatHealthy reports whether the preheat stage passes for a line.
func (m *MockRuntime) PreheatHealthy(lineID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return !m.behaviors[lineID].PreheatFail
}

// IncrementPreheatHealthy reports on the just-added replicas of a serving group.
func (m *MockRuntime) IncrementPreheatHealthy(lineID, _ string) bool {
	return !m.Behavior(lineID).IncrementPreheatFail
}

func (m *MockRuntime) newTask(op, lineID, groupID string) (string, Task) {
	m.seq++
	id := fmt.Sprintf("task-%s-%04d", op, m.seq)
	t := Task{ID: id, Op: op, LineID: lineID, GroupID: groupID, Status: "running"}
	m.tasks[id] = t
	m.taskOrder = append(m.taskOrder, id)
	return id, t
}

func (m *MockRuntime) groupHealth(role string, b LineBehavior) string {
	if role == "d" && b.DUnhealthy {
		return HealthUnhealthy
	}
	if b.PreheatFail {
		return HealthUnhealthy
	}
	return HealthHealthy
}

// Deploy records the line groups and returns a task id.
func (m *MockRuntime) Deploy(_ context.Context, spec domain.LineDeploySpec) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b := m.behaviors[spec.LineID]
	line := &mockLine{}
	for _, g := range spec.Groups {
		h := m.groupHealth(g.Role, b)
		line.groups = append(line.groups, mockGroup{role: g.Role, replicas: g.Replicas, readyReplicas: g.Replicas, health: h})
	}
	m.lines[spec.LineID] = line
	id, _ := m.newTask("deploy", spec.LineID, "")
	return id, nil
}

// Scale updates a group's replicas and creates/removes runtime replicas.
func (m *MockRuntime) Scale(_ context.Context, groupID string, targetReplicas int) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	lineID, role := splitGroupID(groupID)
	line, ok := m.lines[lineID]
	if !ok {
		line = &mockLine{}
		m.lines[lineID] = line
	}
	b := m.behaviors[lineID]
	found := false
	for i := range line.groups {
		if line.groups[i].role == role {
			line.groups[i].replicas = targetReplicas
			line.groups[i].readyReplicas = targetReplicas
			line.groups[i].health = m.groupHealth(role, b)
			found = true
			break
		}
	}
	if !found {
		line.groups = append(line.groups, mockGroup{role: role, replicas: targetReplicas, readyReplicas: targetReplicas, health: m.groupHealth(role, b)})
	}
	id, _ := m.newTask("scale", lineID, groupID)
	return id, nil
}

// Drain marks a group drained.
func (m *MockRuntime) Drain(_ context.Context, lineID, groupID string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	line, ok := m.lines[lineID]
	if !ok {
		line = &mockLine{}
		m.lines[lineID] = line
	}
	for i := range line.groups {
		if groupID == "" || line.groups[i].role == groupID {
			line.groups[i].readyReplicas = 0
			line.groups[i].health = HealthDegraded
		}
	}
	id, _ := m.newTask("drain", lineID, groupID)
	return id, nil
}

// Rollback marks a rollback task (runtime state is restored by the service).
func (m *MockRuntime) Rollback(_ context.Context, lineID, revisionID string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	id, _ := m.newTask("rollback", lineID, revisionID)
	return id, nil
}

// Inspect returns the runtime view of a line's groups and KV throughput,
// applying the configured KV saturation and D-unhealthy knobs.
func (m *MockRuntime) Inspect(_ context.Context, lineID string) (domain.LineRuntimeState, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b := m.behaviors[lineID]
	line := m.lines[lineID]
	st := domain.LineRuntimeState{LineID: lineID, Groups: []domain.GroupRuntime{}, Healthy: true}
	if line == nil {
		return st, nil
	}
	for _, g := range line.groups {
		h := m.groupHealth(g.role, b)
		ready := g.readyReplicas
		if b.PreheatFail {
			ready = 0
		}
		st.Groups = append(st.Groups, domain.GroupRuntime{
			GroupID:       groupIDFor(lineID, g.role),
			Role:          g.role,
			ReadyReplicas: ready,
			Health:        h,
		})
		if h == HealthUnhealthy {
			st.Healthy = false
		}
	}
	switch {
	case b.KVThroughputTps > 0:
		st.KVThroughputTps = b.KVThroughputTps
	case b.KVSaturated:
		st.KVThroughputTps = b.KVCapTps
	}
	return st, nil
}

// groupIDFor derives the runtime group id convention (line + role); the store
// groups are matched by role within a revision.
func groupIDFor(lineID, role string) string { return lineID + "/" + role }

func splitGroupID(groupID string) (lineID, role string) {
	for i := len(groupID) - 1; i >= 0; i-- {
		if groupID[i] == '/' {
			return groupID[:i], groupID[i+1:]
		}
	}
	return groupID, groupID
}
