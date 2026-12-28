package platform

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"token-factory/internal/domain"
)

const (
	SchemaVersion       = 2
	JournalFile         = "commits.jsonl"
	SnapshotFile        = "snapshot.json"
	PreviousFile        = "snapshot.prev.json"
	BeforeAppend  Stage = "beforeAppend"
	BeforeSync    Stage = "beforeSync"
	AfterSync     Stage = "afterSync"
	BeforeRename  Stage = "beforeRename"
)

type Stage string
type FaultHook func(Stage) error
type RegisterRoutes func(*http.ServeMux)

type APIError struct {
	Code      string         `json:"code"`
	Message   string         `json:"message"`
	TraceID   string         `json:"traceId"`
	Retryable bool           `json:"retryable"`
	Details   map[string]any `json:"details"`
}

type Event struct {
	EventID       string          `json:"eventId"`
	Type          string          `json:"type"`
	SchemaVersion int             `json:"schemaVersion"`
	FactoryID     string          `json:"factoryId"`
	TenantID      string          `json:"tenantId"`
	AggregateID   string          `json:"aggregateId"`
	Revision      uint64          `json:"revision"`
	OccurredAt    string          `json:"occurredAt"`
	TraceID       string          `json:"traceId"`
	Payload       json.RawMessage `json:"payload"`
}

type Operation struct {
	Scope         string `json:"scope"`
	Key           string `json:"key"`
	PayloadDigest string `json:"payloadDigest"`
}

type Result struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

type Receipt struct {
	Operation Operation `json:"operation"`
	Result    Result    `json:"result"`
}

type Outbox struct {
	Event     Event  `json:"event"`
	Offset    uint64 `json:"offset"`
	Delivered bool   `json:"delivered"`
}

type Inbox struct {
	Consumer string `json:"consumer"`
	EventID  string `json:"eventId"`
}

type Commit struct {
	SchemaVersion int             `json:"schemaVersion"`
	Sequence      uint64          `json:"sequence"`
	State         json.RawMessage `json:"state"`
	Events        []Event         `json:"events"`
	Receipts      []Receipt       `json:"receipts"`
	Outbox        []Outbox        `json:"outbox"`
	Inbox         []Inbox         `json:"inbox"`
	Checksum      string          `json:"checksum"`

	// Delta is the incremental payload relative to Base (the most recent
	// snapshot/checkpoint sequence). When Delta is non-empty the commit is a
	// delta commit: State may be null, Receipts/Outbox/Inbox may be empty (but
	// still marshal as [] not null), and the store-defined Delta format carries
	// the business-state delta plus receipt/outbox/inbox deltas and any index
	// info needed for replay. When Delta is empty and Base==0 the commit is a
	// legacy full-image commit — byte-for-byte identical to the pre-delta JSON
	// (omitempty keeps both fields absent), so old logs/snapshots stay
	// parseable and the checksum rules are unchanged. Recovery applies Deltas
	// in sequence order over the last valid snapshot/checkpoint, still
	// requiring a provably complete committed prefix.
	Base  uint64          `json:"base,omitempty"`
	Delta json.RawMessage `json:"delta,omitempty"`
}

type Snapshot struct {
	SchemaVersion int             `json:"schemaVersion"`
	Checkpoint    uint64          `json:"checkpoint"`
	State         json.RawMessage `json:"state"`
	Receipts      []Receipt       `json:"receipts"`
	Outbox        []Outbox        `json:"outbox"`
	Inbox         []Inbox         `json:"inbox"`
	Checksum      string          `json:"checksum"`
}

type Authorizer interface {
	Authorize(ctx context.Context, subject, action string, scope domain.Scope, fields []string) error
}

type Tx interface {
	Identity() *domain.IdentityState
	Emit(Event)
	Accept(Inbox) bool
	Ack(eventID string)
}

type Transactions interface {
	ReadIdentity(func(domain.IdentityState))
	Commit(context.Context, Operation, func(Tx) (Result, error)) (Result, error)
	Pending(limit int) ([]Outbox, error)
	Checkpoint() error
}

type Migrator interface {
	Run(ctx context.Context, mode, sourceDir, outputDir string) (domain.MigrationReport, error)
}

var ErrIdempotencyConflict = errors.New("IDEMPOTENCY_CONFLICT")
