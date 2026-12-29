package fleet

import (
	"fmt"
	"strings"
	"sync"
)

// StepEvent records one state transition on a parent operation or child task
// (步骤时间线). Never carries secrets, credentials, or raw request payloads.
type StepEvent struct {
	At          string `json:"at"`
	Status      string `json:"status"`
	Step        string `json:"step,omitempty"`
	Attempt     int    `json:"attempt,omitempty"`
	ErrorCode   string `json:"errorCode,omitempty"`
	ExternalRef string `json:"externalRef,omitempty"`
	Message     string `json:"message,omitempty"`
}

// DesensitizedReceipt is the redacted external receipt persisted on a child task.
// Sensitive markers in evidence are scrubbed before storage or serialization.
type DesensitizedReceipt struct {
	StepKey    string `json:"stepKey"`
	Executed   bool   `json:"executed"`
	OK         bool   `json:"ok"`
	ErrorCode  string `json:"errorCode,omitempty"`
	Evidence   string `json:"evidence,omitempty"`
	ReceivedAt string `json:"receivedAt,omitempty"`
}

// Operation is the parent node-operation task (parent records child tasks per
// node, per 02-domain §1 Operation). Status follows v21.Op*.
type Operation struct {
	ID             string       `json:"id"`
	TaskID         string       `json:"taskId,omitempty"`
	FactoryID      string       `json:"factoryId,omitempty"`
	Revision       uint64       `json:"revision"`
	Kind           string       `json:"kind"`
	TargetRefs     []TargetRef  `json:"targetRefs"`
	DesiredVersion string       `json:"desiredVersion,omitempty"`
	Step           string       `json:"step,omitempty"`
	Attempt        int          `json:"attempt"`
	Deadline       string       `json:"deadline,omitempty"`
	ExternalRef    string       `json:"externalRef,omitempty"`
	Status         string       `json:"status"`
	ErrorCode      string       `json:"errorCode,omitempty"`
	ErrorMessage   string       `json:"errorMessage,omitempty"`
	NextAction     string       `json:"nextAction,omitempty"`
	Reason         string       `json:"reason,omitempty"`
	Async          bool         `json:"async,omitempty"`
	CreatedAt      string       `json:"createdAt"`
	UpdatedAt      string       `json:"updatedAt"`
	ActorID        string       `json:"actorId"`
	Timeline       []StepEvent  `json:"timeline,omitempty"`
	Children       []*ChildTask `json:"children,omitempty"`
}

// ChildTask is one (operation, node, step) unit. ExternalRef holds the stable
// external step key (retry reuses it). Status follows v21.Op*.
type ChildTask struct {
	ID                string               `json:"id"`
	OperationID       string               `json:"operationId"`
	Target            string               `json:"target"`
	Step              string               `json:"step"`
	DesiredGeneration int                  `json:"desiredGeneration"`
	Attempt           int                  `json:"attempt"`
	Deadline          string               `json:"deadline,omitempty"`
	ExternalRef       string               `json:"externalRef,omitempty"`
	Status            string               `json:"status"`
	ErrorCode         string               `json:"errorCode,omitempty"`
	ErrorMessage      string               `json:"errorMessage,omitempty"`
	NextAction        string               `json:"nextAction,omitempty"`
	StartedAt         string               `json:"startedAt,omitempty"`
	CompletedAt       string               `json:"completedAt,omitempty"`
	UpdatedAt         string               `json:"updatedAt"`
	Receipt           *DesensitizedReceipt `json:"receipt,omitempty"`
	Timeline          []StepEvent          `json:"timeline,omitempty"`
}

// StepKey is the stable external step key = task no + target + step + desired
// generation (A-CONTRACTS §2.5). Retry reuses the SAME key, never a new one.
func StepKey(operationID, target, step string, desiredGeneration int) string {
	return strings.Join([]string{operationID, target, step, fmt.Sprintf("g%d", desiredGeneration)}, "|")
}

// StepKeyOf recomputes a child's stable step key from its fields.
func StepKeyOf(c *ChildTask) string {
	return StepKey(c.OperationID, c.Target, c.Step, c.DesiredGeneration)
}

// sanitizeEvidence redacts obvious secret/credential fragments from external
// evidence strings before persisting them into task receipts.
func sanitizeEvidence(raw string) string {
	if raw == "" {
		return ""
	}
	lower := strings.ToLower(raw)
	for _, marker := range []string{"password", "secret", "privatekey", "kubeconfig", "bearer ", "token="} {
		if strings.Contains(lower, marker) {
			return "[redacted]"
		}
	}
	return raw
}

// toDesensitizedReceipt converts an ExternalReceipt into a redacted task receipt.
func toDesensitizedReceipt(rc ExternalReceipt) *DesensitizedReceipt {
	return &DesensitizedReceipt{
		StepKey:    rc.StepKey,
		Executed:   rc.Executed,
		OK:         rc.OK,
		ErrorCode:  rc.ErrorCode,
		Evidence:   sanitizeEvidence(rc.Evidence),
		ReceivedAt: rc.ReceivedAt,
	}
}

// ExternalJob is one task execution request handed to the external ops platform.
type ExternalJob struct {
	StepKey           string `json:"stepKey"`
	Kind              string `json:"kind"`
	Target            string `json:"target"`
	Step              string `json:"step"`
	DesiredGeneration int    `json:"desiredGeneration"`
}

// ExternalReceipt is the external platform's acknowledgment for a step. It is
// persisted OUTSIDE the local store (it survives a local crash) so the executor
// can query it during recovery (02-domain §5: 先查外部回执).
type ExternalReceipt struct {
	StepKey    string `json:"stepKey"`
	Executed   bool   `json:"executed"`
	OK         bool   `json:"ok"`
	ErrorCode  string `json:"errorCode,omitempty"`
	Evidence   string `json:"evidence,omitempty"`
	ReceivedAt string `json:"receivedAt"`
}

// OperationsAdapter is the reserved external ops platform port. It is OFF by
// default: an unconfigured Service answers ADAPTER_UNAVAILABLE (v21.AdapterOperations).
type OperationsAdapter interface {
	// Execute performs a step and returns its receipt (executed=true on contact).
	Execute(job ExternalJob) (ExternalReceipt, error)
	// QueryReceipt returns the receipt for a step key if the external platform
	// recorded one (used for crash recovery). ok=false means "no evidence".
	QueryReceipt(stepKey string) (ExternalReceipt, bool)
}

// UnavailableOperations is returned by an unconfigured adapter.
var UnavailableOperations OperationsAdapter = nil

// MockOperations is the fault-injectable external ops platform (in-memory, pure).
// Receipts persist independently of the fleet Store, as the external platform
// outlives a local process crash.
type MockOperations struct {
	mu           sync.Mutex
	receipts     map[string]ExternalReceipt
	executeCalls map[string]int
	// Faults
	LoseReceipt bool            // drop the receipt on Execute (simulates lost ack)
	Fail        bool            // Execute reports failure (executed but not ok)
	FailTargets map[string]bool // Fail only specific target nodes (partial failure)
	FailSteps   map[string]bool // Fail only specific steps
	FailCode    string
	Unhealthy   bool // Execute returns an error (platform unreachable)
}

func NewMockOperations() *MockOperations {
	return &MockOperations{
		receipts:     map[string]ExternalReceipt{},
		executeCalls: map[string]int{},
		FailTargets:  map[string]bool{},
		FailSteps:    map[string]bool{},
	}
}

func (m *MockOperations) Execute(job ExternalJob) (ExternalReceipt, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.executeCalls[job.StepKey]++
	if m.Unhealthy {
		return ExternalReceipt{}, fmt.Errorf("ops platform unreachable")
	}
	shouldFail := m.Fail || m.FailTargets[job.Target] || m.FailSteps[job.Step]
	ok := !shouldFail
	code := ""
	if shouldFail {
		code = m.FailCode
		if code == "" {
			code = "EXTERNAL_STEP_FAILED"
		}
	}
	rc := ExternalReceipt{
		StepKey:    job.StepKey,
		Executed:   true,
		OK:         ok,
		ErrorCode:  code,
		Evidence:   "evidence-" + job.StepKey,
		ReceivedAt: nowRFC3339(),
	}
	if !m.LoseReceipt {
		m.receipts[job.StepKey] = rc
	}
	return rc, nil
}

func (m *MockOperations) QueryReceipt(stepKey string) (ExternalReceipt, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.receipts[stepKey]
	return r, ok
}

// Calls returns how many times Execute was invoked for a step key (test helper).
func (m *MockOperations) Calls(stepKey string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.executeCalls[stepKey]
}

// InjectReceipt stores a synthetic external receipt (e.g. late-arriving receipt
// or confirmed-not-executed record) for recovery/reconcile tests.
func (m *MockOperations) InjectReceipt(rc ExternalReceipt) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rc.ReceivedAt == "" {
		rc.ReceivedAt = nowRFC3339()
	}
	m.receipts[rc.StepKey] = rc
}

// RecordNotExecuted stores explicit evidence that a step was NOT executed
// externally (safe to re-send on retry/reconcile).
func (m *MockOperations) RecordNotExecuted(stepKey string) {
	m.InjectReceipt(ExternalReceipt{
		StepKey:    stepKey,
		Executed:   false,
		OK:         false,
		Evidence:   "not-executed-" + stepKey,
		ReceivedAt: nowRFC3339(),
	})
}

// Receipts returns all recorded receipts (test helper).
func (m *MockOperations) Receipts() map[string]ExternalReceipt {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]ExternalReceipt{}
	for k, v := range m.receipts {
		out[k] = v
	}
	return out
}
