package fleet

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"token-factory/internal/v21"
)

// BootstrapAdapter models the SSH first-contact channel (05-architecture §2).
// It NEVER touches a real machine: host fingerprints and credentials are virtual
// identifiers produced deterministically by the mock.
type BootstrapAdapter interface {
	CheckConnection(ctx context.Context, nodeID, credentialRef string) (HostIdentity, error)
	InstallAgent(ctx context.Context, nodeID, version string) error
	RegisterAgent(ctx context.Context, nodeID, agentID string) error
}

// Sentinel faults the mock can raise; the Service classifies them into frozen
// error codes so a bootstrap can be retried from its last verified step.
var (
	errCredentialExpired = errors.New("fleet: bootstrap credential expired")
	errHostMismatch      = errors.New("fleet: host identity mismatch")
	errInstallInterrupt  = errors.New("fleet: install interrupted")
)

// MockBootstrap is the fault-injectable virtual SSH adapter (V21-05).
type MockBootstrap struct {
	mu            sync.Mutex
	fingerprints  map[string]string // nodeID -> actual virtual fingerprint
	expired       map[string]bool   // nodeID -> credential currently expired
	interrupt     map[string]int    // nodeID -> remaining install interruptions
	installs      map[string]int
	registrations map[string]int
}

func NewMockBootstrap() *MockBootstrap {
	return &MockBootstrap{
		fingerprints:  map[string]string{},
		expired:       map[string]bool{},
		interrupt:     map[string]int{},
		installs:      map[string]int{},
		registrations: map[string]int{},
	}
}

// FakeFingerprint is the deterministic virtual host fingerprint for a node.
func FakeFingerprint(nodeID string) string { return "fp-" + nodeID }

// SetFingerprint overrides the actual host fingerprint the mock presents.
func (m *MockBootstrap) SetFingerprint(nodeID, fp string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fingerprints[nodeID] = fp
}

// ExpireCredential marks a node's credential expired (recoverable: the operator
// renews it and calls back). ClearCredential restores it.
func (m *MockBootstrap) ExpireCredential(nodeID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.expired[nodeID] = true
}
func (m *MockBootstrap) ClearCredential(nodeID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.expired, nodeID)
}

// InterruptInstall queues n install interruptions for a node (installed step
// fails, resumas from the last verified step on retry).
func (m *MockBootstrap) InterruptInstall(nodeID string, n int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.interrupt[nodeID] = n
}

func (m *MockBootstrap) CheckConnection(_ context.Context, nodeID, credentialRef string) (HostIdentity, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.expired[nodeID] {
		return HostIdentity{}, errCredentialExpired
	}
	fp := m.fingerprints[nodeID]
	if fp == "" {
		fp = FakeFingerprint(nodeID)
	}
	return HostIdentity{NodeID: nodeID, AddressRef: "mgmt-" + nodeID, HostFingerprint: fp, SerialRef: "serial-" + nodeID, OSRef: "base-os-1"}, nil
}

// HostFingerprint exposes the *currently presented* fingerprint for a node
// without a connection attempt (used by "stop and verify" flows to assert what
// the host would present after the operator confirms). Test helper only.
func (m *MockBootstrap) HostFingerprint(nodeID string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if fp := m.fingerprints[nodeID]; fp != "" {
		return fp
	}
	return FakeFingerprint(nodeID)
}

func (m *MockBootstrap) InstallAgent(_ context.Context, nodeID, version string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.installs[nodeID]++
	if m.interrupt[nodeID] > 0 {
		m.interrupt[nodeID]--
		return errInstallInterrupt
	}
	_ = version
	return nil
}

func (m *MockBootstrap) RegisterAgent(_ context.Context, nodeID, agentID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.registrations[nodeID]++
	_ = agentID
	return nil
}

// InstallCount returns how many times InstallAgent ran for a node (test helper).
func (m *MockBootstrap) InstallCount(nodeID string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.installs[nodeID]
}

// RegisterCount returns how many times RegisterAgent ran for a node (test helper).
func (m *MockBootstrap) RegisterCount(nodeID string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.registrations[nodeID]
}

// ============ Service orchestration ============

// Bootstrap drives the ordered bootstrap state machine (connect → verify_identity
// → install_agent → issue_bootstrap_cred → register_agent → revoke_bootstrap_cred),
// persisting a checkpoint after each verified step. It resumes from the last
// completed step, so interrupted installs and renewed credentials recover without
// redoing prior steps. It never auto-trusts a new host fingerprint.
func (s *Service) Bootstrap(spec BootstrapSpec) (BootstrapResult, error) {
	if s.bootstrap == nil {
		return BootstrapResult{}, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "BootstrapAdapter 未配置"}
	}
	if spec.NodeID == "" || spec.CredentialRef == "" || spec.ExpectedFingerprint == "" {
		return BootstrapResult{}, &BootstrapError{Code: v21.CodeInvalidArgument, Message: "nodeId/credentialRef/expectedFingerprint 必填"}
	}

	// Load or initialize the checkpoint.
	var bs BootstrapState
	s.store.View(func(st *state) {
		bs = st.Bootstraps[spec.NodeID]
		if bs.NodeID == "" {
			bs = BootstrapState{NodeID: spec.NodeID}
		}
	})
	done := stringSet(bs.CompletedSteps)
	ctx := context.Background()

	// connect + verify identity
	if !done["connect"] {
		ident, err := s.bootstrap.CheckConnection(ctx, spec.NodeID, spec.CredentialRef)
		if err != nil {
			if errors.Is(err, errCredentialExpired) {
				s.recordBootstrapFail(bs, "connect", v21.CodeInvalidArgument, "凭据过期，续凭据后重试")
				return BootstrapResult{}, &BootstrapError{Code: v21.CodeInvalidArgument, Message: "凭据已过期，须续凭据后从最后核实步骤重试"}
			}
			s.recordBootstrapFail(bs, "connect", v21.CodeAdapterUnavailable, err.Error())
			return BootstrapResult{}, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "连接检查失败: " + err.Error()}
		}
		if ident.HostFingerprint != spec.ExpectedFingerprint {
			s.recordBootstrapFail(bs, "verify_identity", v21.CodeProfileIncompatible, "主机身份不符，须人工核对指纹")
			return BootstrapResult{}, &BootstrapError{Code: v21.CodeProfileIncompatible, Message: "主机身份不符：实际指纹与核对值不一致，禁止自动信任，须人工核对"}
		}
		bs.HostFingerprint = ident.HostFingerprint
		bs.CompletedSteps = appendStep(bs.CompletedSteps, "connect", "verify_identity")
		bs.FailedStep = ""
		bs.LastErrorCode = ""
		s.persistBootstrap(bs)
	}

	// install agent (fault-injectable, resumable)
	if !done["install_agent"] {
		if err := s.bootstrap.InstallAgent(ctx, spec.NodeID, spec.AgentVersion); err != nil {
			if errors.Is(err, errInstallInterrupt) {
				s.recordBootstrapFail(bs, "install_agent", v21.CodeAdapterUnavailable, "安装中断，可从最后核实步骤继续")
				return BootstrapResult{}, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "安装中断，重试将从最后核实步骤继续"}
			}
			s.recordBootstrapFail(bs, "install_agent", v21.CodeAdapterUnavailable, err.Error())
			return BootstrapResult{}, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "安装失败: " + err.Error()}
		}
		bs.CompletedSteps = appendStep(bs.CompletedSteps, "install_agent", "issue_bootstrap_cred")
		bs.FailedStep = ""
		bs.LastErrorCode = ""
		s.persistBootstrap(bs)
	}

	// The bootstrap credential is node+generation bound and one-time; it is a
	// virtual reference only (no secret material).
	if !done["register_agent"] {
		// Duplicate registration protection lives in registerAgent: at most one
		// effective binding per node survives.
		agentID := "agent-" + spec.NodeID
		if err := s.bootstrap.RegisterAgent(ctx, spec.NodeID, agentID); err != nil {
			s.recordBootstrapFail(bs, "register_agent", v21.CodeAdapterUnavailable, err.Error())
			return BootstrapResult{}, &BootstrapError{Code: v21.CodeAdapterUnavailable, Message: "注册引导失败: " + err.Error()}
		}
		if _, err := s.registerAgentInternal(spec.NodeID, bs.HostFingerprint, spec.AgentVersion); err != nil {
			return BootstrapResult{}, err
		}
		bs.CompletedSteps = appendStep(bs.CompletedSteps, "register_agent")
		bs.FailedStep = ""
		bs.LastErrorCode = ""
		s.persistBootstrap(bs)
	}

	// Revoke the temporary authorization after a completed registration (05 §2).
	// Revocation is idempotent and recorded even when the checkpoint was partial.
	var bnd *Binding
	s.store.View(func(st *state) { bnd = st.Bindings[spec.NodeID] })
	if !stringSet(bs.CompletedSteps)["revoke_bootstrap_cred"] {
		bs.CompletedSteps = appendStep(bs.CompletedSteps, "revoke_bootstrap_cred")
		s.persistBootstrap(bs)
	}

	return BootstrapResult{Binding: bnd, Completed: bs.CompletedSteps, Bootstrap: bs}, nil
}

// registerAgentInternal records ONE effective binding for the node (duplicate
// registration returns the existing binding; re-takeover bumps the generation —
// see ReTakeover). It is called under the bootstrap flow only.
func (s *Service) registerAgentInternal(nodeID, fingerprint, agentVersion string) (*Binding, error) {
	var out *Binding
	err := s.store.Update(func(st *state) error {
		if b := st.Bindings[nodeID]; b != nil && b.State == v21.TakeoverManaged {
			out = b
			return nil // duplicate → single valid binding (V21-05)
		}
		now := s.now()
		id := idAlloc(st, "bnd")
		b := &Binding{
			AgentBinding: v21.AgentBinding{
				Metadata:   v21.Metadata{ID: id, FactoryID: s.factoryID, Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "system"},
				NodeID:     nodeID,
				Generation: 0,
				AgentID:    "agent-" + nodeID,
				CertRef:    "cert-" + nodeID + "-g0",
				Version:    agentVersion,
				LastSeen:   now,
				State:      v21.TakeoverManaged,
			},
			HostFingerprint: fingerprint,
			Health:          v21.HealthUnknown,
			cert:            cert{Ref: "cert-" + nodeID + "-g0", IssuedAt: now, ExpiresAt: shiftRFC3339(now, certTTL)},
		}
		st.Bindings[nodeID] = b
		appendEvent(st, s.factoryID, v21.EventAgentRegistered, nodeID, b.Revision, "system", "bootstrap", now, map[string]any{
			"nodeId":     nodeID,
			"generation": b.Generation,
			"agentId":    b.AgentID,
			"certRef":    b.CertRef,
		})
		out = b
		return nil
	})
	if err != nil {
		return nil, &BootstrapError{Code: v21.CodeUnavailable, Message: err.Error()}
	}
	return out, nil
}

// ReTakeover revokes the old identity and bumps the generation (05 §2/§3:
// 重新接管须撤销旧身份并提升代次).
func (s *Service) ReTakeover(nodeID, fingerprint, agentVersion string) (*Binding, error) {
	var out *Binding
	err := s.store.Update(func(st *state) error {
		old := st.Bindings[nodeID]
		now := s.now()
		id := idAlloc(st, "bnd")
		oldGen := 0
		if old != nil {
			oldGen = old.Generation
			old.State = v21.TakeoverRevoked
			old.cert.Revoked = true
			old.Audit = append(old.Audit, AuditNote{At: now, Generation: old.Generation, Kind: "revoke", Message: "重新接管，旧身份撤销并提升代次"})
			appendEvent(st, s.factoryID, v21.EventAgentRevoked, nodeID, old.Revision+1, "system", "retakeover", now, map[string]any{
				"nodeId":     nodeID,
				"generation": old.Generation,
				"reason":     "retakeover",
			})
		}
		g := oldGen + 1
		b := &Binding{
			AgentBinding: v21.AgentBinding{
				Metadata:   v21.Metadata{ID: id, FactoryID: s.factoryID, Revision: 1, CreatedAt: now, UpdatedAt: now, ActorID: "system"},
				NodeID:     nodeID,
				Generation: g,
				AgentID:    "agent-" + nodeID + "-g" + itoa(g),
				CertRef:    fmt.Sprintf("cert-%s-g%d", nodeID, g),
				Version:    agentVersion,
				LastSeen:   now,
				State:      v21.TakeoverManaged,
			},
			HostFingerprint: fingerprint,
			Health:          v21.HealthUnknown,
			cert:            cert{Ref: fmt.Sprintf("cert-%s-g%d", nodeID, g), IssuedAt: now, ExpiresAt: shiftRFC3339(now, certTTL)},
		}
		st.Bindings[nodeID] = b
		appendEvent(st, s.factoryID, v21.EventAgentRegistered, nodeID, b.Revision, "system", "retakeover", now, map[string]any{
			"nodeId":     nodeID,
			"generation": b.Generation,
			"agentId":    b.AgentID,
			"certRef":    b.CertRef,
		})
		out = b
		return nil
	})
	if err != nil {
		return nil, &BootstrapError{Code: v21.CodeUnavailable, Message: err.Error()}
	}
	return out, nil
}

func (s *Service) recordBootstrapFail(bs BootstrapState, step, code, msg string) {
	bs.FailedStep = step
	bs.LastErrorCode = code
	_ = msg
	s.persistBootstrap(bs)
}

func (s *Service) persistBootstrap(bs BootstrapState) {
	_ = s.store.Update(func(st *state) error {
		st.Bootstraps[bs.NodeID] = bs
		return nil
	})
}

func stringSet(items []string) map[string]bool {
	m := map[string]bool{}
	for _, it := range items {
		m[it] = true
	}
	return m
}

func appendStep(existing []string, steps ...string) []string {
	for _, stp := range steps {
		if !stringSet(existing)[stp] {
			existing = append(existing, stp)
		}
	}
	return existing
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	if neg {
		b = append([]byte{'-'}, b...)
	}
	return string(b)
}
