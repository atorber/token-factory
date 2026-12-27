package migration

import (
	"encoding/json"

	"token-factory/internal/domain"
)

// migratedState 是 dry-run 产出的候选状态（演练产物，非切换结果）。
// ready 仅表示预检/演练通过，可安全进入后续切换阶段；不表示已 apply。
type migratedState struct {
	SchemaVersion   int                        `json:"schemaVersion"`
	BatchID         string                     `json:"batchId"`
	SourceDigest    string                     `json:"sourceDigest"`
	Mode            string                     `json:"mode"`
	Factory         migratedFactory            `json:"factory"`
	Departments     []migratedDepartment       `json:"departments"`
	Projects        []migratedProject          `json:"projects"`
	ProductionLines []migratedLine             `json:"productionLines"`
	Audit           []migratedAudit            `json:"audit"`
	Pending         []domain.PendingOwner      `json:"pending"`
	AdapterConfig   json.RawMessage            `json:"adapterConfig"`
	Business        map[string]json.RawMessage `json:"business"`
	Infra           map[string]json.RawMessage `json:"infra"`
}

type migratedFactory struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type migratedDepartment struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	FactoryID string `json:"factoryId"`
}

type migratedProject struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	FactoryID string `json:"factoryId"`
	TenantID  string `json:"tenantId"`
}

type migratedLine struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	FactoryID      string   `json:"factoryId"`
	Topology       string   `json:"topology"` // "mixed" | "separate" | "" (unknown)
	HistoricalOnly bool     `json:"historicalOnly"`
	Sellable       bool     `json:"sellable"` // 迁移阶段恒为 false，禁止自动生成新可售保障
	OldIDs         []string `json:"oldIds"`   // 旧 Deployment/Endpoint ID
	Evidence       []string `json:"evidence"` // 混合/分离拓扑的证据说明（空 = 无证据保持历史映射）
}

type migratedAudit struct {
	Action    string `json:"action"`
	Kind      string `json:"kind"`
	TargetID  string `json:"targetId"`
	OldStatus string `json:"oldStatus,omitempty"`
	NewStatus string `json:"newStatus,omitempty"`
	Reason    string `json:"reason"`
}

func (s *migratedState) collection(name string) []rawObj {
	if name == "users" || name == "apiKeys" || name == "tenants" ||
		name == "orders" || name == "bills" || name == "products" ||
		name == "priceVersions" || name == "invoices" || name == "ledger" ||
		name == "quotaGrants" || name == "usageEvents" || name == "batches" ||
		name == "packages" || name == "contracts" || name == "reservations" ||
		name == "requests" || name == "deployments" || name == "endpoints" {
		objs, _ := decodeRawArray(s.Business[name])
		return objs
	}
	objs, _ := decodeRawArray(s.Infra[name])
	return objs
}
