package store

import (
	"encoding/json"
	"errors"
	"os"
	"sync"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// State holds all domain aggregates in memory and persists atomically to JSON.
// In future phases, each domain collection maps cleanly to PostgreSQL/ClickHouse tables.
type State struct {
	DeliveryFailures []platform.Inbox             `json:"deliveryFailures,omitempty"`
	Identity         domain.IdentityState         `json:"identity"`
	M1               domain.M1State               `json:"m1"`
	M2               domain.M2State               `json:"m2"`
	M3               domain.M3State               `json:"m3"`
	M4               domain.M4State               `json:"m4"`
	Users            []domain.User                `json:"users"`
	AdapterConfig    domain.AdapterConfig         `json:"adapterConfig"`
	SyncTasks        []domain.SyncTask            `json:"syncTasks"`
	Clusters         []domain.Cluster             `json:"clusters"`
	Pools            []domain.ResourcePool        `json:"pools"`
	Nodes            []domain.ComputeNode         `json:"nodes"`
	Models           []domain.Model               `json:"models"`
	Tokenizers       []domain.Tokenizer           `json:"tokenizers"`
	Deployments      []domain.Deployment          `json:"deployments"`
	Endpoints        []domain.Endpoint            `json:"endpoints"`
	Evals            []domain.EvalReport          `json:"evals"`
	Requests         []domain.InferenceRequest    `json:"requests"`
	UsageEvents      []domain.UsageEvent          `json:"usageEvents"`
	Batches          []domain.BatchJob            `json:"batches"`
	Routes           []domain.RoutingRule         `json:"routes"`
	Capacity         []domain.CapacityRecord      `json:"capacity"`
	Reservations     []domain.CapacityReservation `json:"reservations"`
	Products         []domain.TokenProduct        `json:"products"`
	PriceVersions    []domain.PriceVersion        `json:"priceVersions"`
	TierPrices       []domain.TierPrice           `json:"tierPrices"`
	Contracts        []domain.ContractPrice       `json:"contracts"`
	Packages         []domain.TokenPackage        `json:"packages"`
	Tenants          []domain.Tenant              `json:"tenants"`
	QuotaGrants      []domain.TokenQuotaGrant     `json:"quotaGrants"`
	APIKeys          []domain.APIKey              `json:"apiKeys"`
	Orders           []domain.Order               `json:"orders"`
	Bills            []domain.Bill                `json:"bills"`
	Invoices         []domain.Invoice             `json:"invoices"`
	Ledger           []domain.LedgerEntry         `json:"ledger"`
	Alerts           []domain.Alert               `json:"alerts"`
	AuditLogs        []domain.AuditLog            `json:"auditLogs"`

	// Inventory is the V2.1 phase-B physical-supply aggregate image
	// (中心/工厂/池/交付批次/节点/设备/租约/投建草稿). It is kept as an opaque
	// JSON blob so the store package stays dependency-free of the inventory
	// module (avoids a store<->inventory import cycle); the inventory module is
	// solely responsible for encode/decode. The field is additive and omitted
	// when empty, so legacy V2.0 state.json stays readable and is never rewritten
	// or upgraded on open. It is only written when the inventory module commits.
	Inventory json.RawMessage `json:"inventory,omitempty"`

	// ServiceBindings / SupplyEligibilities / LinePlacements / AttemptAttributions
	// are the V2.1 phase-D aggregates (服务绑定 / 供给资格 / 产线选址 / 尝试归属).
	// Like Inventory they are
	// opaque JSON blobs so the store package stays dependency-free of the
	// routing/quality/production modules (whose internal tests import store,
	// which would otherwise form an import cycle). Each owning module is solely
	// responsible for encode/decode through Store.ReadD / Store.CommitD. The
	// fields are additive and omitted when empty, so legacy V2.0 state.json stays
	// read-compatible and is never rewritten or upgraded on open; they are only
	// written when a D module commits.
	ServiceBindings     json.RawMessage `json:"serviceBindings,omitempty"`
	SupplyEligibilities json.RawMessage `json:"supplyEligibilities,omitempty"`
	LinePlacements      json.RawMessage `json:"linePlacements,omitempty"`
	AttemptAttributions json.RawMessage `json:"attemptAttributions,omitempty"`

	// Fleet / ClusterState are the V2.1 phase-C aggregate images (舰队接管 /
	// 集群与资源组与物理分配). Like Inventory and the D blobs they are opaque JSON
	// blobs so the store package stays dependency-free of the fleet/clusters
	// modules (which import store in their persist adapters — importing them back
	// would form a cycle). The fleet/clusters modules are solely responsible for
	// encode/decode through Store.ReadC / Store.CommitC. The fields are additive
	// and omitted when empty, so legacy V2.0 state.json stays read-compatible and
	// is never rewritten or upgraded on open; they are only written when a C
	// module commits.
	Fleet       json.RawMessage `json:"fleet,omitempty"`
	ClusterState json.RawMessage `json:"clusterState,omitempty"`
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

func decode(raw []byte) (*State, error) {
	var env persistedEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, err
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

	return &env.State, nil
}

// ReadLegacy only decodes a V1 envelope. Validation and reconciliation belong to cmd/migrate.
func ReadLegacy(path string) (*State, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	st, err := decode(raw)
	if err != nil {
		return nil, err
	}
	if len(st.Users) == 0 || len(st.Products) == 0 {
		return nil, os.ErrInvalid
	}
	return st, nil
}

func encode(st *State) ([]byte, error) {
	env := persistedEnvelope{
		State:           *st,
		UsersWithHash:   make([]persistedUser, 0, len(st.Users)),
		APIKeysWithHash: make([]persistedAPIKey, 0, len(st.APIKeys)),
	}
	for _, u := range st.Users {
		env.UsersWithHash = append(env.UsersWithHash, persistedUser{User: u, PasswordHash: u.PasswordHash})
	}
	for _, k := range st.APIKeys {
		env.APIKeysWithHash = append(env.APIKeysWithHash, persistedAPIKey{APIKey: k, KeyHash: k.KeyHash})
	}

	return json.Marshal(env)
}

// Published images are immutable. Readers only hold the lock to acquire an image.
type Store struct {
	mu            sync.RWMutex
	writer        sync.Mutex
	image         platform.Snapshot
	live          []byte // includes transient adapter credentials and telemetry
	dir           string
	lock, journal *os.File
	hook          platform.FaultHook
	stopped       error
	fresh         bool
	pending       int64                       // journal bytes appended since the last compaction
	journalSize   int64                       // current journal byte length (avoids per-commit Stat)
	receiptIndex  map[string]platform.Receipt // scope+NUL+key -> receipt, hot-path alias of image.Receipts
}

// receiptKey is the collision-free idempotency key: receipts are unique by
// (scope,key), and the NUL separator cannot appear in either for HTTP-derived
// values, unlike a plain concatenation.
func receiptKey(scope, key string) string { return scope + "\x00" + key }

var _ platform.Transactions = (*Store)(nil)
var _ platform.M1Store = (*Store)(nil)
var _ platform.M2Store = (*Store)(nil)
var _ platform.M3Store = (*Store)(nil)
var _ platform.M4Store = (*Store)(nil)

func New(path string) (*Store, error) { return Open(path, nil) }
func (s *Store) Fresh() bool          { return s.fresh }

func (s *Store) current() *State {
	s.mu.RLock()
	raw := s.live
	s.mu.RUnlock()
	st, err := decode(raw)
	if err != nil {
		panic(err)
	} // only validated encodings are published
	return st
}
func (s *Store) Read(fn func(*State))                       { fn(s.current()) }
func (s *Store) ReadIdentity(fn func(domain.IdentityState)) { fn(s.current().Identity) }
func (s *Store) ReadM1(fn func(domain.M1State))             { fn(s.current().M1) }
func (s *Store) ReadM2(fn func(domain.M2State))             { fn(s.current().M2) }
func (s *Store) ReadM3(fn func(domain.M3State))             { fn(s.current().M3) }
func (s *Store) ReadM4(fn func(domain.M4State))             { fn(s.current().M4) }

// rebuildReceiptIndex re-derives the idempotency hash index from the committed
// receipt image. Called at open/recover; subsequent keyed commits maintain it
// incrementally in CommitState.
func (s *Store) rebuildReceiptIndex() {
	s.receiptIndex = make(map[string]platform.Receipt, len(s.image.Receipts))
	for _, r := range s.image.Receipts {
		s.receiptIndex[receiptKey(r.Operation.Scope, r.Operation.Key)] = r
	}
}

var ErrUnavailable = errors.New("store unavailable")

func (s *Store) Mutate(fn func(*State) error) error {
	s.writer.Lock()
	defer s.writer.Unlock()
	if s.stopped != nil {
		return errors.Join(ErrUnavailable, s.stopped)
	}
	st := s.current()
	if err := fn(st); err != nil {
		return err
	}
	if err := s.publish(st, s.image, nil); err != nil {
		return errors.Join(ErrUnavailable, err)
	}
	return nil
}

// MutateNoFlush is reserved for disposable telemetry.
func (s *Store) MutateNoFlush(fn func(*State)) {
	s.writer.Lock()
	defer s.writer.Unlock()
	if s.stopped != nil {
		return
	}
	st := s.current()
	fn(st)
	raw, err := encode(st)
	if err != nil {
		return
	}
	s.mu.Lock()
	s.live = raw
	s.mu.Unlock()
}

func (s *Store) Reset() error {
	return s.Mutate(func(st *State) error {
		identity := st.Identity
		failures := st.DeliveryFailures
		*st = *DefaultSeedState()
		st.Identity = identity
		st.DeliveryFailures = failures
		return nil
	})
}

func (s *Store) Flush() error {
	s.writer.Lock()
	defer s.writer.Unlock()
	if s.stopped != nil {
		return s.stopped
	}
	if s.dir == "" {
		return nil
	}
	if err := s.publish(s.current(), s.image, nil); err != nil {
		return err
	}
	return s.checkpoint()
}

func (s *Store) Close() error {
	s.writer.Lock()
	defer s.writer.Unlock()
	if s.stopped == os.ErrClosed {
		return nil
	}
	s.stopped = os.ErrClosed
	if s.lock == nil {
		return nil
	}
	var err error
	if s.journal != nil {
		if s.dir != "" {
			err = s.mark(s.image.Checkpoint)
		}
		err = errors.Join(err, s.journal.Close())
	}
	return errors.Join(err, s.lock.Close())
}

func (s *Store) publish(st *State, next platform.Snapshot, events []platform.Event) error {
	live, err := encode(st)
	if err != nil {
		return err
	}
	// Credentials and sample prompts are process-local, never journaled. Scrub the
	// transaction-local struct in place (after `live` captured the credentials) to
	// produce the clean post-image without a second full decode+re-encode round
	// trip; `st` is discarded after publish so mutating it is safe.
	hadSecrets := scrubState(st)
	if hadSecrets {
		next.State, err = encode(st)
		if err != nil {
			return err
		}
	} else {
		next.State = live
	}
	if err = guard(st.Identity.Audits); err != nil {
		return err
	}
	next.SchemaVersion = platform.SchemaVersion
	next.Checkpoint++
	next.Checksum = ""
	if events == nil {
		events = []platform.Event{}
	}
	if next.Inbox == nil {
		next.Inbox = []platform.Inbox{}
	}
	if next.Outbox == nil {
		next.Outbox = []platform.Outbox{}
	}
	if next.Receipts == nil {
		next.Receipts = []platform.Receipt{}
	}
	record := s.buildCommit(next, events)
	if err = s.appendRecord(record); err != nil {
		return err
	}
	s.mu.Lock()
	s.image = next
	s.live = live
	s.mu.Unlock()
	s.maybeCompact()
	return nil
}

// scrubState blanks process-local credentials on st in place. It returns whether
// any scrubbable content was present before scrubbing (so the caller can decide
// whether the clean post-image differs from the credential-bearing `live`).
func scrubState(st *State) bool {
	sensitive := false
	if st.AdapterConfig.AccessKey != "" || st.AdapterConfig.SecretKey != "" {
		sensitive = true
	}
	st.AdapterConfig.AccessKey = ""
	st.AdapterConfig.SecretKey = ""
	for i := range st.Endpoints {
		up := &st.Endpoints[i].Upstream
		if up.APIKey != "" || up.HasAPIKey || len(up.ExtraHeaders) > 0 {
			sensitive = true
		}
		up.APIKey = ""
		up.HasAPIKey = false
		up.ExtraHeaders = nil
	}
	for i := range st.Batches {
		if len(st.Batches[i].SamplePrompts) > 0 {
			sensitive = true
		}
		st.Batches[i].SamplePrompts = nil
	}
	// Legacy audit bodies can embed entire jobs (including sample prompts).
	for i := range st.AuditLogs {
		a := &st.AuditLogs[i]
		if a.Before != nil {
			sensitive = true
			if guard(a.Before) != nil {
				a.Before = nil
				continue
			}
		}
		if a.After != nil {
			sensitive = true
			if guard(a.After) != nil {
				a.After = nil
			}
		}
	}
	for i := range st.Deployments {
		if st.Deployments[i].EnvVars != nil {
			sensitive = true
			if guard(st.Deployments[i].EnvVars) != nil {
				st.Deployments[i].EnvVars = nil
			}
		}
	}
	return sensitive
}

// buildCommit emits a delta commit (Base+Delta over a combined state+receipts+
// outbox+inbox document, State=null) when a smaller diff exists, otherwise a
// full-image commit. The first commit (seed) and any fallback are full-image so
// a delta chain always has a recoverable full anchor.
func (s *Store) buildCommit(next platform.Snapshot, events []platform.Event) platform.Commit {
	full := platform.Commit{
		SchemaVersion: next.SchemaVersion,
		Sequence:      next.Checkpoint,
		State:         next.State,
		Events:        events,
		Receipts:      next.Receipts,
		Outbox:        next.Outbox,
		Inbox:         next.Inbox,
	}
	if s.image.Checkpoint == 0 || len(s.image.State) == 0 {
		return full
	}
	delta := map[string]json.RawMessage{}
	if d := rawJSONDelta(s.image.State, next.State); d != nil {
		delta["state"] = d
	}
	if d := receiptsDelta(s.image.Receipts, next.Receipts); d != nil {
		delta["receipts"] = d
	}
	if d := inboxDelta(s.image.Inbox, next.Inbox); d != nil {
		delta["inbox"] = d
	}
	if d := outboxDelta(s.image.Outbox, next.Outbox); d != nil {
		delta["outbox"] = d
	}
	if len(delta) == 0 {
		delta["state"] = json.RawMessage("{}")
	}
	db, err := json.Marshal(delta)
	if err != nil || len(db) >= len(next.State) {
		return full
	}
	return platform.Commit{
		SchemaVersion: next.SchemaVersion,
		Sequence:      next.Checkpoint,
		Base:          s.image.Checkpoint,
		Delta:         db,
		State:         json.RawMessage("null"),
		Events:        events,
		Receipts:      []platform.Receipt{},
		Outbox:        []platform.Outbox{},
		Inbox:         []platform.Inbox{},
	}
}

// docOf materializes the snapshot's combined recoverable document (business
// state plus the receipt/outbox/inbox indexes) as a decoded value tree so the
// generic diff/apply can express appends and in-place Delivered mutations lossily
// efficiently (append-tail) without losing the Ack flag.
func docOf(s platform.Snapshot) map[string]any {
	state, _ := decodeAny(s.State)
	return map[string]any{
		"state":    state,
		"receipts": toAnySlice(s.Receipts),
		"outbox":   toAnySlice(s.Outbox),
		"inbox":    toAnySlice(s.Inbox),
	}
}

func toAnySlice[T any](s []T) any {
	b, _ := json.Marshal(s)
	v, _ := decodeAny(b)
	return v
}
