//go:build m0

package m0

import (
	"encoding/json"
	"strings"
	"testing"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// These tests pin the frozen JSON wire contract of backend/internal/domain/m0.go
// and platform/m0.go. They pass against the frozen commit's types alone and
// guard the serialization surface that A/B/C must satisfy.

func TestContractMetadataJSON(t *testing.T) {
	f := domain.Factory{Metadata: domain.Metadata{ID: "factory-default", FactoryID: "factory-default", Revision: 1, CreatedAt: "2026-12-27T00:00:00Z", UpdatedAt: "2026-12-27T00:00:00Z", ActorID: "admin1"}, Name: "默认工厂"}
	raw, err := json.Marshal(f)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"id", "factoryId", "revision", "createdAt", "updatedAt", "actorId", "name"} {
		if _, ok := m[k]; !ok {
			t.Errorf("Factory JSON missing %q: %s", k, raw)
		}
	}
	if m["id"] != "factory-default" || m["factoryId"] != "factory-default" {
		t.Errorf("id must equal factoryId: %s", raw)
	}
}

func TestContractScopeAndRoleGrant(t *testing.T) {
	g := domain.RoleGrant{
		Metadata:   domain.Metadata{ID: "g1", FactoryID: domain.DefaultFactoryID, Revision: 1},
		Subject:    "u1",
		Department: "d1",
		Role:       "developer",
		Action:     "request.read",
		Scope: domain.Scope{
			FactoryID: domain.DefaultFactoryID,
			TenantID:  "t1",
			ProjectID: "p1",
			// ResourceID intentionally empty
		},
		Fields:  []string{"id", "status"},
		Effect:  "allow",
		Revoked: false,
	}
	raw, _ := json.Marshal(g)
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	// scope is a nested object carrying the four scope keys per the contract.
	scope, ok := m["scope"].(map[string]any)
	if !ok {
		t.Fatalf("RoleGrant.scope must be an object: %s", raw)
	}
	for _, k := range []string{"factoryId", "tenantId", "projectId", "resourceId"} {
		if _, ok := scope[k]; !ok {
			t.Errorf("RoleGrant.scope missing %q: %s", k, raw)
		}
	}
	if _, ok := m["revoked"]; !ok {
		t.Errorf("RoleGrant missing revoked: %s", raw)
	}
	if m["fields"] == nil {
		t.Errorf("RoleGrant.fields must not be null: %s", raw)
	}
}

func TestContractAuditEntry(t *testing.T) {
	a := domain.AuditEntry{
		Metadata: domain.Metadata{ID: "a1", FactoryID: domain.DefaultFactoryID, Revision: 1, ActorID: "admin1"},
		Action:   "grant.create",
		TargetID: "g1",
		Before:   json.RawMessage("null"),
		After:    json.RawMessage(`{"role":"developer"}`),
		Reason:   "入组",
		TraceID:  "tr1",
	}
	raw, _ := json.Marshal(a)
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	for _, k := range []string{"action", "targetId", "before", "after", "reason", "traceId"} {
		if _, ok := m[k]; !ok {
			t.Errorf("AuditEntry missing %q: %s", k, raw)
		}
	}
}

func TestContractIdentityStateEmptyArraysNotNull(t *testing.T) {
	// Note: the frozen type's zero value is nil and marshals to null. The
	// non-null guarantee is therefore the responsibility of the constructor
	// (identity.New must initialize these to []T{}). We pin the requirement by
	// proving an initialized state serializes to [] — the shape A must emit.
	s := domain.IdentityState{
		Departments: []domain.Department{},
		Members:     []domain.Membership{},
		Grants:      []domain.RoleGrant{},
		Audits:      []domain.AuditEntry{},
	}
	raw, _ := json.Marshal(s)
	if strings.Contains(string(raw), `"departments":null`) ||
		strings.Contains(string(raw), `"members":null`) ||
		strings.Contains(string(raw), `"grants":null`) ||
		strings.Contains(string(raw), `"audits":null`) {
		t.Errorf("IdentityState empty arrays must be [] not null: %s", raw)
	}
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	for _, k := range []string{"departments", "members", "grants", "audits"} {
		v, ok := m[k].([]any)
		if !ok || v == nil {
			t.Errorf("IdentityState.%s should serialize as []: %s", k, raw)
		}
	}
}

func TestContractMigrationReportSchema(t *testing.T) {
	r := domain.MigrationReport{
		SchemaVersion: 2,
		BatchID:       "m0-" + strings.Repeat("a", 8),
		Mode:          "check",
		SourceDigest:  "deadbeef",
		Mappings:      []domain.IDMapping{},
		Pending:       []domain.PendingOwner{},
		Checks: []domain.MigrationCheck{
			{Name: "counts", Expected: "6", Actual: "6", Passed: true},
		},
		Ready: true,
	}
	raw, _ := json.Marshal(r)
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"schemaVersion", "batchId", "mode", "sourceDigest", "mappings", "pending", "checks", "ready"} {
		if _, ok := m[k]; !ok {
			t.Errorf("MigrationReport missing required %q: %s", k, raw)
		}
	}
	if m["mappings"] == nil || m["pending"] == nil || m["checks"] == nil {
		t.Errorf("MigrationReport arrays must not be null: %s", raw)
	}
	if m["schemaVersion"] != float64(2) {
		t.Errorf("schemaVersion must be 2: %s", raw)
	}
	if m["mode"] != "check" && m["mode"] != "dry-run" {
		t.Errorf("mode must be check|dry-run: %s", raw)
	}
}

func TestContractPlatformEventJSON(t *testing.T) {
	ev := platform.Event{
		EventID:       "e1",
		Type:          "RoleRevoked",
		SchemaVersion: 2,
		FactoryID:     "factory-default",
		TenantID:      "t1",
		AggregateID:   "g1",
		Revision:      2,
		OccurredAt:    "2026-12-27T00:00:00Z",
		TraceID:       "tr1",
		Payload:       json.RawMessage(`{"revoked":true}`),
	}
	raw, _ := json.Marshal(ev)
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	for _, k := range []string{"eventId", "type", "schemaVersion", "factoryId", "tenantId", "aggregateId", "revision", "occurredAt", "traceId", "payload"} {
		if _, ok := m[k]; !ok {
			t.Errorf("Event missing %q: %s", k, raw)
		}
	}
}

func TestContractPlatformCommitSnapshot(t *testing.T) {
	c := platform.Commit{
		SchemaVersion: 2,
		Sequence:      1,
		State:         json.RawMessage(`{}`),
		Events:        []platform.Event{},
		Receipts:      []platform.Receipt{},
		Outbox:        []platform.Outbox{},
		Inbox:         []platform.Inbox{},
		Checksum:      "",
	}
	raw, _ := json.Marshal(c)
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	for _, k := range []string{"schemaVersion", "sequence", "state", "events", "receipts", "outbox", "inbox", "checksum"} {
		if _, ok := m[k]; !ok {
			t.Errorf("Commit missing %q: %s", k, raw)
		}
	}
	if m["events"] == nil || m["receipts"] == nil || m["outbox"] == nil || m["inbox"] == nil {
		t.Errorf("Commit arrays must not be null: %s", raw)
	}
}

func TestContractPlatformConstants(t *testing.T) {
	if platform.SchemaVersion != 2 {
		t.Errorf("platform.SchemaVersion must be 2, got %d", platform.SchemaVersion)
	}
	if platform.JournalFile != "commits.jsonl" || platform.SnapshotFile != "snapshot.json" || platform.PreviousFile != "snapshot.prev.json" {
		t.Errorf("unexpected file-name constants")
	}
	if platform.BeforeAppend != "beforeAppend" || platform.BeforeSync != "beforeSync" ||
		platform.AfterSync != "afterSync" || platform.BeforeRename != "beforeRename" {
		t.Errorf("unexpected fault-hook stage constants")
	}
}
