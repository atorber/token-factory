package domain

import "encoding/json"

const DefaultFactoryID = "factory-default"

type Metadata struct {
	ID        string `json:"id"`
	FactoryID string `json:"factoryId"`
	Revision  uint64 `json:"revision"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
	ActorID   string `json:"actorId"`
}

type Factory struct {
	Metadata
	Name string `json:"name"`
}

type Department struct {
	Metadata
	Name string `json:"name"`
}

type Membership struct {
	Metadata
	Subject    string `json:"subject"`
	Department string `json:"department"`
	Enabled    bool   `json:"enabled"`
}

type Scope struct {
	FactoryID  string `json:"factoryId"`
	TenantID   string `json:"tenantId"`
	ProjectID  string `json:"projectId"`
	ResourceID string `json:"resourceId"`
}

type RoleGrant struct {
	Metadata
	Subject    string   `json:"subject"`
	Department string   `json:"department"`
	Role       string   `json:"role"`
	Action     string   `json:"action"`
	Scope      Scope    `json:"scope"`
	Fields     []string `json:"fields"`
	Effect     string   `json:"effect"`
	Revoked    bool     `json:"revoked"`
}

type AuditEntry struct {
	Metadata
	Action   string          `json:"action"`
	TargetID string          `json:"targetId"`
	Before   json.RawMessage `json:"before"`
	After    json.RawMessage `json:"after"`
	Reason   string          `json:"reason"`
	TraceID  string          `json:"traceId"`
}

type IdentityState struct {
	Factory     Factory      `json:"factory"`
	Departments []Department `json:"departments"`
	Members     []Membership `json:"members"`
	Grants      []RoleGrant  `json:"grants"`
	Audits      []AuditEntry `json:"audits"`
}

type IDMapping struct {
	Kind  string `json:"kind"`
	OldID string `json:"oldId"`
	NewID string `json:"newId"`
}

type PendingOwner struct {
	Kind   string `json:"kind"`
	OldID  string `json:"oldId"`
	Reason string `json:"reason"`
}

type MigrationReport struct {
	SchemaVersion int              `json:"schemaVersion"`
	BatchID       string           `json:"batchId"`
	Mode          string           `json:"mode"`
	SourceDigest  string           `json:"sourceDigest"`
	Mappings      []IDMapping      `json:"mappings"`
	Pending       []PendingOwner   `json:"pending"`
	Checks        []MigrationCheck `json:"checks"`
	Ready         bool             `json:"ready"`
}

type MigrationCheck struct {
	Name     string `json:"name"`
	Expected string `json:"expected"`
	Actual   string `json:"actual"`
	Passed   bool   `json:"passed"`
}

// Marshal empty collections as arrays, including zero-valued bootstrap states.
func (s IdentityState) MarshalJSON() ([]byte, error) {
	type wire IdentityState
	if s.Departments == nil {
		s.Departments = []Department{}
	}
	if s.Members == nil {
		s.Members = []Membership{}
	}
	if s.Grants == nil {
		s.Grants = []RoleGrant{}
	}
	if s.Audits == nil {
		s.Audits = []AuditEntry{}
	}
	return json.Marshal(wire(s))
}
func (s MigrationReport) MarshalJSON() ([]byte, error) {
	type wire MigrationReport
	if s.Mappings == nil {
		s.Mappings = []IDMapping{}
	}
	if s.Pending == nil {
		s.Pending = []PendingOwner{}
	}
	if s.Checks == nil {
		s.Checks = []MigrationCheck{}
	}
	return json.Marshal(wire(s))
}
