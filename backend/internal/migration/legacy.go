package migration

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// legacyState 完整镜像旧版 state.json 顶层字段（persistedEnvelope：扁平 State + usersWithHash + apiKeysWithHash）。
// 迁移预检对旧格式只读，采用自有 DTO，不依赖 store/identity/api 的共享结构。
type legacyState struct {
	AdapterConfig   json.RawMessage `json:"adapterConfig"`
	SyncTasks       json.RawMessage `json:"syncTasks"`
	Clusters        json.RawMessage `json:"clusters"`
	Pools           json.RawMessage `json:"pools"`
	Nodes           json.RawMessage `json:"nodes"`
	Models          json.RawMessage `json:"models"`
	Tokenizers      json.RawMessage `json:"tokenizers"`
	Deployments     json.RawMessage `json:"deployments"`
	Endpoints       json.RawMessage `json:"endpoints"`
	Evals           json.RawMessage `json:"evals"`
	Requests        json.RawMessage `json:"requests"`
	UsageEvents     json.RawMessage `json:"usageEvents"`
	Batches         json.RawMessage `json:"batches"`
	Routes          json.RawMessage `json:"routes"`
	Capacity        json.RawMessage `json:"capacity"`
	Reservations    json.RawMessage `json:"reservations"`
	Products        json.RawMessage `json:"products"`
	PriceVersions   json.RawMessage `json:"priceVersions"`
	TierPrices      json.RawMessage `json:"tierPrices"`
	Contracts       json.RawMessage `json:"contracts"`
	Packages        json.RawMessage `json:"packages"`
	Tenants         json.RawMessage `json:"tenants"`
	QuotaGrants     json.RawMessage `json:"quotaGrants"`
	APIKeys         json.RawMessage `json:"apiKeys"`
	Orders          json.RawMessage `json:"orders"`
	Bills           json.RawMessage `json:"bills"`
	Invoices        json.RawMessage `json:"invoices"`
	Ledger          json.RawMessage `json:"ledger"`
	Alerts          json.RawMessage `json:"alerts"`
	AuditLogs       json.RawMessage `json:"auditLogs"`
	Users           json.RawMessage `json:"users"`
	UsersWithHash   json.RawMessage `json:"usersWithHash"`
	APIKeysWithHash json.RawMessage `json:"apiKeysWithHash"`
	SchemaVersion   json.RawMessage `json:"schemaVersion"`
}

// businessCollections 是被迁移预检纳入归属与旧新 ID 映射的业务对象集合。
var businessCollections = []string{
	"tenants", "users", "apiKeys", "orders", "bills", "products", "priceVersions",
	"invoices", "ledger", "quotaGrants", "usageEvents", "batches", "packages",
	"contracts", "reservations", "requests", "deployments", "endpoints",
}

// infraCollections 是随旧 state.json 原样保留（补默认工厂但不再变换）的集合。
var infraCollections = []string{
	"syncTasks", "clusters", "pools", "nodes", "models", "tokenizers", "evals",
	"routes", "capacity", "tierPrices", "alerts", "auditLogs",
}

var knownTopLevel = map[string]bool{
	"adapterConfig": true, "syncTasks": true, "clusters": true, "pools": true,
	"nodes": true, "models": true, "tokenizers": true, "deployments": true,
	"endpoints": true, "evals": true, "requests": true, "usageEvents": true,
	"batches": true, "routes": true, "capacity": true, "reservations": true,
	"products": true, "priceVersions": true, "tierPrices": true, "contracts": true,
	"packages": true, "tenants": true, "quotaGrants": true, "apiKeys": true,
	"orders": true, "bills": true, "invoices": true, "ledger": true, "alerts": true,
	"auditLogs": true, "users": true, "usersWithHash": true, "apiKeysWithHash": true,
	"schemaVersion": true, "identity": true,
}

// source 是从只读源目录解析出的旧数据 + 目录级信息。
type source struct {
	dir        string
	state      legacyState
	rawTop     map[string]json.RawMessage
	unknownTop []string
	digestOf   map[string]string // relative path -> sha256 of the on-disk file
}

func loadSource(dir string) (*source, error) {
	st, err := os.Stat(dir)
	if err != nil {
		return nil, fmt.Errorf("source dir %s: %w", dir, err)
	}
	if !st.IsDir() {
		return nil, fmt.Errorf("source %s is not a directory", dir)
	}
	statePath := filepath.Join(dir, "state.json")
	raw, err := os.ReadFile(statePath)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", statePath, err)
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		return nil, fmt.Errorf("parse %s: %w", statePath, err)
	}
	src := &source{dir: dir, rawTop: top}
	for k := range top {
		if !knownTopLevel[k] {
			src.unknownTop = append(src.unknownTop, k)
		}
	}
	if err := json.Unmarshal(raw, &src.state); err != nil {
		return nil, fmt.Errorf("parse legacy state: %w", err)
	}
	if err := src.checkSchemaVersion(); err != nil {
		return nil, err
	}
	// 记录 state.json 的摘要，供只读预检确认源文件不被改动。
	src.digestOf = map[string]string{}
	if err := src.indexDigests(); err != nil {
		return nil, err
	}
	return src, nil
}

// checkSchemaVersion 检测输入是否为新版（schemaVersion!=1 或未知）格式，未知格式拒绝继续。
func (s *source) checkSchemaVersion() error {
	v, ok := s.rawTop["schemaVersion"]
	if !ok || bytes.Equal(bytes.TrimSpace(v), []byte("null")) || bytes.Equal(bytes.TrimSpace(v), []byte(`1`)) {
		return nil // 旧版或显式 v1，均在 M0 迁移范围
	}
	return fmt.Errorf("unsupported source schemaVersion %s (M0 仅迁移旧版 v1 快照)", string(bytes.TrimSpace(v)))
}

func (s *source) indexDigests() error {
	for _, rel := range []string{"state.json"} {
		p := filepath.Join(s.dir, rel)
		b, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		s.digestOf[rel] = sha256Hex(b)
	}
	return nil
}

// compiled returns the set of business/infra collections parsed into raw objects.
func (s *source) collection(name string) []rawObj {
	var raw json.RawMessage
	switch name {
	case "users":
		raw = s.authoritativeUsers()
	case "apiKeys":
		raw = s.authoritativeKeys()
	default:
		raw = s.rawTop[name]
	}
	objs, err := decodeRawArray(raw)
	if err != nil {
		return nil
	}
	return objs
}

// authoritativeUsers 优先取带摘要的 usersWithHash，回退到 users。
func (s *source) authoritativeUsers() json.RawMessage {
	if raw, ok := s.rawTop["usersWithHash"]; ok && len(nonWhitespace(raw)) > 0 {
		return raw
	}
	return s.rawTop["users"]
}

// authoritativeKeys 优先取带摘要的 apiKeysWithHash，回退到 apiKeys。
func (s *source) authoritativeKeys() json.RawMessage {
	if raw, ok := s.rawTop["apiKeysWithHash"]; ok && len(nonWhitespace(raw)) > 0 {
		return raw
	}
	return s.rawTop["apiKeys"]
}

func nonWhitespace(b []byte) []byte {
	return bytes.TrimSpace(b)
}
