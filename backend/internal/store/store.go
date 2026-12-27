package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"

	"token-factory/internal/domain"
)

// State holds all domain aggregates in memory and persists atomically to JSON.
// In future phases, each domain collection maps cleanly to PostgreSQL/ClickHouse tables.
type State struct {
	Users         []domain.User                `json:"users"`
	AdapterConfig domain.AdapterConfig         `json:"adapterConfig"`
	SyncTasks     []domain.SyncTask            `json:"syncTasks"`
	Clusters      []domain.Cluster             `json:"clusters"`
	Pools         []domain.ResourcePool        `json:"pools"`
	Nodes         []domain.ComputeNode         `json:"nodes"`
	Models        []domain.Model               `json:"models"`
	Tokenizers    []domain.Tokenizer           `json:"tokenizers"`
	Deployments   []domain.Deployment          `json:"deployments"`
	Endpoints     []domain.Endpoint            `json:"endpoints"`
	Evals         []domain.EvalReport          `json:"evals"`
	Requests      []domain.InferenceRequest    `json:"requests"`
	UsageEvents   []domain.UsageEvent          `json:"usageEvents"`
	Batches       []domain.BatchJob            `json:"batches"`
	Routes        []domain.RoutingRule         `json:"routes"`
	Capacity      []domain.CapacityRecord      `json:"capacity"`
	Reservations  []domain.CapacityReservation `json:"reservations"`
	Products      []domain.TokenProduct        `json:"products"`
	PriceVersions []domain.PriceVersion        `json:"priceVersions"`
	TierPrices    []domain.TierPrice           `json:"tierPrices"`
	Contracts     []domain.ContractPrice       `json:"contracts"`
	Packages      []domain.TokenPackage        `json:"packages"`
	Tenants       []domain.Tenant              `json:"tenants"`
	QuotaGrants   []domain.TokenQuotaGrant     `json:"quotaGrants"`
	APIKeys       []domain.APIKey              `json:"apiKeys"`
	Orders        []domain.Order               `json:"orders"`
	Bills         []domain.Bill                `json:"bills"`
	Invoices      []domain.Invoice             `json:"invoices"`
	Ledger        []domain.LedgerEntry         `json:"ledger"`
	Alerts        []domain.Alert               `json:"alerts"`
	AuditLogs     []domain.AuditLog            `json:"auditLogs"`
}

// PersistedState mirrors State but keeps secret hashes when saving/loading JSON.
type persistedUser struct {
	domain.User
	PasswordHash string `json:"passwordHash"`
}
type persistedAPIKey struct {
	domain.APIKey
	KeyHash string `json:"keyHash"`
}
type persistedEnvelope struct {
	State
	UsersWithHash   []persistedUser   `json:"usersWithHash"`
	APIKeysWithHash []persistedAPIKey `json:"apiKeysWithHash"`
}

type Store struct {
	mu       sync.RWMutex
	filePath string
	state    *State
}

func New(filePath string) (*Store, error) {
	s := &Store{filePath: filePath}
	if filePath != "" {
		if err := s.loadFromDisk(); err == nil {
			return s, nil
		}
	}
	s.state = DefaultSeedState()
	if filePath != "" {
		_ = s.saveLocked()
	}
	return s, nil
}

func (s *Store) Read(fn func(st *State)) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	fn(s.state)
}

func (s *Store) Mutate(fn func(st *State) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := fn(s.state); err != nil {
		return err
	}
	if s.filePath != "" {
		_ = s.saveLocked()
	}
	return nil
}

// MutateNoFlush mutates memory without immediately writing to disk (for high-frequency telemetry ticks).
func (s *Store) MutateNoFlush(fn func(st *State)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	fn(s.state)
}

func (s *Store) Flush() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.filePath == "" {
		return nil
	}
	return s.saveLocked()
}

func (s *Store) Reset() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state = DefaultSeedState()
	if s.filePath != "" {
		return s.saveLocked()
	}
	return nil
}

func (s *Store) loadFromDisk() error {
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		return err
	}
	var env persistedEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return err
	}
	if len(env.UsersWithHash) > 0 {
		env.State.Users = make([]domain.User, 0, len(env.UsersWithHash))
		for _, pu := range env.UsersWithHash {
			u := pu.User
			u.PasswordHash = pu.PasswordHash
			env.State.Users = append(env.State.Users, u)
		}
	}
	if len(env.APIKeysWithHash) > 0 {
		env.State.APIKeys = make([]domain.APIKey, 0, len(env.APIKeysWithHash))
		for _, pk := range env.APIKeysWithHash {
			k := pk.APIKey
			k.KeyHash = pk.KeyHash
			env.State.APIKeys = append(env.State.APIKeys, k)
		}
	}
	if len(env.State.Users) == 0 || len(env.State.Products) == 0 {
		return os.ErrInvalid
	}
	s.state = &env.State
	return nil
}

func (s *Store) saveLocked() error {
	if err := os.MkdirAll(filepath.Dir(s.filePath), 0o755); err != nil {
		return err
	}
	env := persistedEnvelope{
		State:           *s.state,
		UsersWithHash:   make([]persistedUser, 0, len(s.state.Users)),
		APIKeysWithHash: make([]persistedAPIKey, 0, len(s.state.APIKeys)),
	}
	for _, u := range s.state.Users {
		env.UsersWithHash = append(env.UsersWithHash, persistedUser{User: u, PasswordHash: u.PasswordHash})
	}
	for _, k := range s.state.APIKeys {
		env.APIKeysWithHash = append(env.APIKeysWithHash, persistedAPIKey{APIKey: k, KeyHash: k.KeyHash})
	}
	data, err := json.MarshalIndent(env, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.filePath + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.filePath)
}
