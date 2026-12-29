package fleet

import (
	"time"

	"token-factory/internal/v21"
)

// nowRFC3339 renders the current UTC time. Package-level for reuse; services
// replace it with an injected clock for determinism.
func nowRFC3339() string { return time.Now().UTC().Format(time.RFC3339) }

// HostIdentity is the virtual host fingerprint shape returned by a
// BootstrapAdapter connection check and asserted by the operator before any
// install. fingerprint is a synthetic identifier — never a real SSH host key.
type HostIdentity struct {
	NodeID          string `json:"nodeId"`
	AddressRef      string `json:"addressRef"`      // virtual management-address alias
	HostFingerprint string `json:"hostFingerprint"` // virtual host fingerprint
	SerialRef       string `json:"serialRef,omitempty"`
	OSRef           string `json:"osRef,omitempty"`
}

// BootstrapSpec is a node-takeover bootstrap request. ExpectedFingerprint must be
// supplied by the operator (asserted out-of-band); there is no auto-trust path
// for an unknown fingerprint.
type BootstrapSpec struct {
	NodeID              string `json:"nodeId"`
	CredentialRef       string `json:"credentialRef"`       // virtual node-scoped temp credential alias
	ExpectedFingerprint string `json:"expectedFingerprint"` // operator-asserted host identity
	AgentVersion        string `json:"agentVersion"`
}

// BootstrapSteps is the ordered bootstrap phase list; each entry is a persisted
// checkpoint so an interrupted install resumes from the last verified step.
var BootstrapSteps = []string{
	"connect",
	"verify_identity",
	"install_agent",
	"issue_bootstrap_cred",
	"register_agent",
	"revoke_bootstrap_cred",
}

// BootstrapState is the per-node persisted checkpoint of a bootstrap run.
type BootstrapState struct {
	NodeID          string   `json:"nodeId"`
	HostFingerprint string   `json:"hostFingerprint"`
	CompletedSteps  []string `json:"completedSteps"`
	FailedStep      string   `json:"failedStep,omitempty"`
	LastErrorCode   string   `json:"lastErrorCode,omitempty"`
}

// BootstrapResult reports a single bootstrap attempt outcome.
type BootstrapResult struct {
	Binding   *Binding       `json:"binding,omitempty"`
	Completed []string       `json:"completed"`
	Bootstrap BootstrapState `json:"bootstrap"`
}

// BootstrapError is a classified bootstrap failure carrying a stable error code.
type BootstrapError struct {
	Code    string // v21.Code* value
	Message string
}

func (e *BootstrapError) Error() string { return e.Message }

// cert is the virtual agent certificate reference. Ref is the only field ever
// exposed; issued/expiry are RFC3339 UTC. No private material exists in mock.
type cert struct {
	Ref       string `json:"ref"`
	IssuedAt  string `json:"issuedAt"`
	ExpiresAt string `json:"expiresAt"`
	Revoked   bool   `json:"revoked"`
}

// Binding is the mutable AgentBinding aggregate (v21.AgentBinding wire shape) plus
// the runtime fields the transport needs. One effective binding per node.
type Binding struct {
	v21.AgentBinding
	HostFingerprint string      `json:"hostFingerprint"`
	Health          string      `json:"health"`               // v21.Health* axis (healthy/unknown/...)
	SchedState      string      `json:"schedState,omitempty"` // v21.Sched* axis (schedulable/cordoned/isolated/disabled)
	Missed          int         `json:"missed"`               // consecutive missed heartbeats
	cert            cert        // runtime only (revocation persists via State)
	Audit           []AuditNote `json:"audit,omitempty"`
}

// AuditNote records a stale/out-of-order/rejected report for audit only. It never
// mutates current state.
type AuditNote struct {
	At         string `json:"at"`
	Generation int    `json:"generation"`
	Seq        int64  `json:"seq,omitempty"`
	Kind       string `json:"kind"`
	Message    string `json:"message"`
}

// certRef is the public remainder of a cert — never the full virtual cert.
func (b *Binding) certRef() string { return b.cert.Ref }

// effective returns whether the binding may act (managed, not revoked, not expired
// by hostile-generation). Expiry is checked by the transport with the clock.
func (b *Binding) effective() bool { return b.State == v21.TakeoverManaged && !b.cert.Revoked }

// HeartbeatConfig controls liveness thresholds (05-architecture §2: default 15s,
// 3 consecutive missed => 失联; both configurable per environment).
type HeartbeatConfig struct {
	IntervalSec int `json:"intervalSec"`
	MissLimit   int `json:"missLimit"`
}

// DefaultHeartbeat is the frozen default (v21.HeartbeatIntervalSec / MissedHeartbeatLimit).
func DefaultHeartbeat() HeartbeatConfig {
	return HeartbeatConfig{IntervalSec: v21.HeartbeatIntervalSec, MissLimit: v21.MissedHeartbeatLimit}
}

// Heartbeat carries one agent liveness report. Generation and Seq identify the
// reporting identity; version/components are the agent version observed.
type Heartbeat struct {
	Generation        int               `json:"generation"`
	Seq               int64             `json:"seq"`
	AgentVersion      string            `json:"agentVersion"`
	ComponentVersions map[string]string `json:"componentVersions,omitempty"`
	DeviceSummary     string            `json:"deviceSummary,omitempty"`
}

// PullRequest asks for the whitelist of signed, versioned, expiring tasks for an
// agent (generation-bound). Tasks are closures over the stored operation steps.
type PullRequest struct {
	Generation int `json:"generation"`
	Limit      int `json:"limit"`
}

// ReportResult carries an agent's step execution result back to the fleet.
type ReportResult struct {
	OperationID string `json:"operationId"`
	Step        string `json:"step"`
	Generation  int    `json:"generation"`
	OK          bool   `json:"ok"`
	ErrorCode   string `json:"errorCode,omitempty"`
	Evidence    string `json:"evidence,omitempty"`
}

// TargetRef is a resolved operation target reference (a node, usually).
type TargetRef struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}
