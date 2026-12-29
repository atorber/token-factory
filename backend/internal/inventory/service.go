package inventory

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"time"

	"token-factory/internal/auth"
	"token-factory/internal/domain"
)

// Authorizer is the permission boundary the module consumes. It reuses the same
// (subject, action, scope, fields) shape as platform.Authorizer so the identity
// service can satisfy it later; the acceptance suite wires a small in-memory
// implementation that exercises scope isolation and revocation.
type Authorizer interface {
	Authorize(subject, action string, scope domain.Scope, fields []string) error
}

// Service is the phase-B physical-supply vertical slice. It is constructed over
// a self-contained Store; the HTTP surface and the acceptance suite both drive it
// through the exported methods below.
type Service struct {
	store              *Store
	authz              Authorizer
	clock              func() time.Time
	simText            string // environment marker (03-pages §2 常驻标识)
	subject            SubjectResolver
	substituteEvidence SubstituteEvidenceResolver
}

// Option customizes a Service.
type Option func(*Service)

// WithClock fixes the service clock (deterministic timestamps).
func WithClock(fn func() time.Time) Option { return func(s *Service) { s.clock = fn } }

// WithSimulatedText sets the environment marker text (default "模拟环境").
func WithSimulatedText(t string) Option { return func(s *Service) { s.simText = t } }

// New constructs the service. authz may be nil (then a default-deny Noop
// authorizer is used so read tests without grants still get explicit denials).
func New(st *Store, authz Authorizer, opts ...Option) *Service {
	s := &Service{store: st, authz: authz, clock: time.Now, simText: "模拟环境"}
	for _, o := range opts {
		o(s)
	}
	if s.authz == nil {
		s.authz = noopAuthorizer{}
	}
	return s
}

// Store exposes the underlying store for fixtures/assertions.
func (s *Service) Store() *Store { return s.store }

// SimulatedText returns the environment marker.
func (s *Service) SimulatedText() string { return s.simText }

// noopAuthorizer denies everything (default deny) when no authorizer is wired.
type noopAuthorizer struct{}

func (noopAuthorizer) Authorize(string, string, domain.Scope, []string) error { return ErrForbidden }

// ErrForbidden is returned when a subject may not act over the requested scope/fields.
var ErrForbidden = errors.New("forbidden")

// nowLike is the clock result type used across the package (deterministic in tests).
type nowLike = time.Time

// --- plumbing ---

func (s *Service) now() time.Time { return s.clock() }

func nowRFC3339(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func newID(prefix string) string { return auth.RandomID(prefix) }

func (s *Service) appendChange(st *State, kind, id, operator, reason, requestID string, from, to uint64, at time.Time) {
	st.Changes = append(st.Changes, &Change{
		ID: newID("chg"), ObjectKind: kind, ObjectID: id, Operator: operator,
		Reason: reason, RequestID: requestID, VersionFrom: from, VersionTo: to,
		OccurredAt: nowRFC3339(at),
	})
}

func (s *Service) appendEvent(st *State, typ, factoryID, aggregateID string, revision uint64, payload map[string]any, at time.Time) {
	st.Events = append(st.Events, &Event{
		ID: newID("evt"), Type: typ, FactoryID: factoryID, AggregateID: aggregateID,
		Revision: revision, OccurredAt: nowRFC3339(at), TraceID: newID("trace"), Payload: payload,
	})
}

// authorize performs default-deny authorization for a whole-object action.
func (s *Service) authorize(subject, action string, scope domain.Scope) error {
	if err := s.authz.Authorize(subject, action, scope, nil); err != nil {
		return ErrForbidden
	}
	return nil
}

// marshalBody encodes v as a JSON body for a command Result.
func marshalBody(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

// populate decodes a replayed Result body into the caller's output value (the
// command closure populates it on first execution; a keyed replay skips the
// closure and only returns the cached body, so we decode it here).
func populate(body json.RawMessage, dst any) {
	if len(body) > 0 {
		_ = json.Unmarshal(body, dst)
	}
}

// ok returns a 200/201-style Result payload.
func result(status int, v any) (Result, error) {
	if v == nil {
		return Result{Status: status, Body: marshalBody(map[string]any{"ok": true})}, nil
	}
	return Result{Status: status, Body: marshalBody(v)}, nil
}

// errResult returns an error the caller maps to an HTTP error body. The status
// is carried so the handler does not have to re-map business semantics.
type APIError struct {
	Status    int            `json:"-"`
	Code      string         `json:"code"`
	Message   string         `json:"message"`
	TraceID   string         `json:"traceId"`
	Retryable bool           `json:"retryable"`
	Details   map[string]any `json:"details,omitempty"`
}

func (e *APIError) Error() string { return e.Code + ": " + e.Message }

func apiErr(status int, code, msg string, details map[string]any) error {
	return &APIError{Status: status, Code: code, Message: msg, Retryable: status == 429 || status == 503, Details: details}
}

func errConflict(code, msg string, details map[string]any) error {
	return apiErr(409, code, msg, details)
}
func errInvalid(code, msg string) error { return apiErr(422, code, msg, nil) }
func errNotFound(msg string) error      { return apiErr(404, CodeNotFound, msg, nil) }
func errForbidden(msg string) error     { return apiErr(403, CodeForbidden, msg, nil) }

// --- in-state lookups (operate on a committed state snapshot or a clone) ---

// resolveReadFactory resolves an empty factory selector on list/read endpoints to
// the historical default factory, matching the identity grant API which maps an
// empty scope.factoryId to factory-default. An explicit factory is preserved so a
// caller still fails default-deny when it is not granted that factory.
func resolveReadFactory(factoryID string) string {
	if factoryID == "" {
		return domain.DefaultFactoryID
	}
	return factoryID
}

func findCenter(st *State, id string) *Center {
	for _, c := range st.Centers {
		if c.ID == id {
			return c
		}
	}
	return nil
}

func findCenterByCode(st *State, code string) *Center {
	for _, c := range st.Centers {
		if c.Code == code {
			return c
		}
	}
	return nil
}

func findFactory(st *State, id string) *Factory {
	for _, f := range st.Factories {
		if f.ID == id {
			return f
		}
	}
	return nil
}

func findPool(st *State, factoryID string) *Pool {
	for _, p := range st.Pools {
		if p.FactoryID == factoryID {
			return p
		}
	}
	return nil
}

func findDelivery(st *State, id string) *NodeDelivery {
	for _, d := range st.Deliveries {
		if d.ID == id {
			return d
		}
	}
	return nil
}

func findNode(st *State, id string) *Node {
	for _, n := range st.Nodes {
		if n.ID == id {
			return n
		}
	}
	return nil
}

func findNodeByProviderExternal(st *State, providerID, externalID string) *Node {
	for _, n := range st.Nodes {
		if n.ProviderID == providerID && n.ExternalNodeID == externalID {
			return n
		}
	}
	return nil
}

func findNodeBySerial(st *State, serial string) *Node {
	for _, n := range st.Nodes {
		if n.SerialRef == serial {
			return n
		}
	}
	return nil
}

func findDeviceByUUID(st *State, uuid string) *Device {
	for _, d := range st.Devices {
		if d.DeviceUUID == uuid {
			return d
		}
	}
	return nil
}

func findLease(st *State, id string) *Lease {
	for _, l := range st.Leases {
		if l.ID == id {
			return l
		}
	}
	return nil
}

func findDraft(st *State, id string) *BuildDraft {
	for _, d := range st.Drafts {
		if d.ID == id {
			return d
		}
	}
	return nil
}

// factoriesOf returns factories (filtered) attached to a centre.
func (s *Service) factoriesOf(st *State, centerID string) []*Factory {
	var out []*Factory
	for _, f := range st.Factories {
		if f.CenterID == centerID {
			out = append(out, f)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt < out[j].CreatedAt })
	return out
}

// activeFactoryCount returns the number of non-archived factories under a centre.
func (s *Service) activeFactoryCount(st *State, centerID string) int {
	n := 0
	for _, f := range st.Factories {
		if f.CenterID == centerID && f.Status != CenterArchived {
			n++
		}
	}
	return n
}

// requireOperation is a guard used by command methods to enforce authorization
// inside the transaction clone (so a revocation observed before the commit is
// honoured on replay). It lives here so every command re-checks current grants.
func (s *Service) require(ctx context.Context, st *State, subject, action string, scope domain.Scope) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
	}
	return s.authorize(subject, action, scope)
}
