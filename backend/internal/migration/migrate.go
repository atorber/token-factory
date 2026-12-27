package migration

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"token-factory/internal/domain"
)

const (
	reportSchemaVersion = 2
	defaultDepartmentID = "dep-default"
	approvalAction      = "migration.pending_to_draft"
	unknownOwnerAction  = "migration.ownership_unknown"
)

// migrationResult 是内存中的迁移结果（报告字段已填，校验在 checks.go 补齐）。
type migrationResult struct {
	state    *migratedState
	mappings []domain.IDMapping
	pending  []domain.PendingOwner
	checks   []domain.MigrationCheck
	ready    bool
}

func runMigration(src *source, mode, batchID, sourceDigest string) (*migrationResult, error) {
	r := &migrationResult{
		state:    &migratedState{},
		mappings: []domain.IDMapping{},
		pending:  []domain.PendingOwner{},
	}
	ms := r.state
	ms.SchemaVersion = reportSchemaVersion
	ms.BatchID = batchID
	ms.SourceDigest = sourceDigest
	ms.Mode = mode
	ms.Factory = migratedFactory{ID: domain.DefaultFactoryID, Name: "默认工厂"}
	ms.Departments = []migratedDepartment{{ID: defaultDepartmentID, Name: "默认部门", FactoryID: domain.DefaultFactoryID}}
	ms.Business = map[string]json.RawMessage{}
	ms.Infra = map[string]json.RawMessage{}
	ms.ProductionLines = []migratedLine{}
	ms.Audit = []migratedAudit{}
	ms.Projects = []migratedProject{}
	ms.Pending = []domain.PendingOwner{}

	// 1) 默认工厂、部门归属映射
	r.mappings = append(r.mappings, domain.IDMapping{Kind: "factory", OldID: "", NewID: domain.DefaultFactoryID})
	r.mappings = append(r.mappings, domain.IDMapping{Kind: "department", OldID: "", NewID: defaultDepartmentID})

	// 2) 保留性映射：租户 / 用户 / Key 摘要 / 订单 / 账单 / 价格版本 / 用量（ID 可用则保留）
	tenantIDs := map[string]bool{}
	for _, t := range sortedByID(src.collection("tenants")) {
		if id := t.str("id"); id != "" {
			tenantIDs[id] = true
			r.mappings = append(r.mappings, domain.IDMapping{Kind: "tenant", OldID: id, NewID: id})
		}
	}
	for _, u := range sortedByID(src.collection("users")) {
		if id := u.str("id"); id != "" {
			r.mappings = append(r.mappings, domain.IDMapping{Kind: "user", OldID: id, NewID: id})
		}
	}
	for _, k := range sortedByID(src.collection("apiKeys")) {
		if id := k.str("id"); id != "" {
			r.mappings = append(r.mappings, domain.IDMapping{Kind: "key", OldID: id, NewID: id})
		}
	}
	for _, kind := range []struct{ name, mapKind string }{
		{"orders", "order"}, {"bills", "bill"}, {"priceVersions", "priceVersion"}, {"usageEvents", "usage"},
	} {
		for _, o := range sortedByID(src.collection(kind.name)) {
			if id := o.str("id"); id != "" {
				r.mappings = append(r.mappings, domain.IDMapping{Kind: kind.mapKind, OldID: id, NewID: id})
			}
		}
	}

	// 3) 项目：由名称字符串派生稳定 ID 并归因租户
	projects, projectTenant := deriveProjects(src, tenantIDs)
	for _, p := range projects {
		r.mappings = append(r.mappings, domain.IDMapping{Kind: "project", OldID: p.Name, NewID: p.ID})
	}
	ms.Projects = projects

	// 4) 兼容产线映射（先于业务集合变换，用于部署/端点补 lineId）
	lines, depToLine := buildProductionLines(src)
	ms.ProductionLines = lines
	for _, l := range lines {
		for _, oldID := range l.OldIDs {
			// 仅为旧 Deployment ID 生成 line 映射（Endpoint 归并到其 Deployment）
			if isDeploymentID(src, oldID) {
				r.mappings = append(r.mappings, domain.IDMapping{Kind: "line", OldID: oldID, NewID: l.ID})
			}
		}
	}

	// 5) 待审批记录（review）转未发布草稿 + 审计
	for _, name := range []string{"products", "priceVersions", "invoices"} {
		ms.Business[name] = transformApproval(src.collection(name), &ms.Audit)
	}

	// 6) 其余业务集合：补默认工厂 + projectId + lineId，金额/用量保持旧口径
	for _, name := range businessCollections {
		if name == "products" || name == "priceVersions" || name == "invoices" {
			continue
		}
		objs := sortedByID(src.collection(name))
		out := make([]rawObj, 0, len(objs))
		for _, o := range objs {
			o = cloneObj(o)
			o.setString("factoryId", domain.DefaultFactoryID)
			if pn := o.str("project"); pn != "" {
				if pid, ok := projectByName(projects, pn); ok {
					o.setString("projectId", pid)
				}
			}
			if name == "deployments" {
				if lid, ok := depToLine[o.str("id")]; ok {
					o.setString("lineId", lid)
				}
			}
			if name == "endpoints" {
				if lid, ok := depToLine[o.str("deploymentId")]; ok {
					o.setString("lineId", lid)
				}
			}
			out = append(out, o)
		}
		ms.Business[name] = marshalArray(out)
	}

	// 7) 未知归属清单（挂起，不授予额外访问权）
	collectPending(src, tenantIDs, projectTenant, &r.pending, &ms.Audit)
	ms.Pending = r.pending

	// 8) 基础设施集合原样保留；适配器凭据脱敏
	for _, name := range infraCollections {
		ms.Infra[name] = marshalArray(sortedByID(src.collectionRaw(name)))
	}
	ms.AdapterConfig = redactAdapterConfig(src.state.AdapterConfig)

	// 9) 稳定排序
	sortMappings(r.mappings)
	sortPending(r.pending)
	sort.SliceStable(ms.Audit, func(i, j int) bool {
		if ms.Audit[i].Action != ms.Audit[j].Action {
			return ms.Audit[i].Action < ms.Audit[j].Action
		}
		return ms.Audit[i].TargetID < ms.Audit[j].TargetID
	})
	return r, nil
}

func isDeploymentID(src *source, id string) bool {
	for _, d := range src.collection("deployments") {
		if d.str("id") == id {
			return true
		}
	}
	return false
}

func sortedByID(objs []rawObj) []rawObj {
	out := append([]rawObj(nil), objs...)
	sortRawByID(out)
	return out
}

func marshalArray(objs []rawObj) json.RawMessage {
	if objs == nil {
		objs = []rawObj{}
	}
	parts := make([]json.RawMessage, 0, len(objs))
	for _, o := range objs {
		parts = append(parts, o.marshal())
	}
	b, _ := json.Marshal(parts)
	return b
}

func sortMappings(ms []domain.IDMapping) {
	sort.SliceStable(ms, func(i, j int) bool {
		if ms[i].Kind != ms[j].Kind {
			return ms[i].Kind < ms[j].Kind
		}
		return ms[i].OldID < ms[j].OldID
	})
}

func sortPending(ps []domain.PendingOwner) {
	sort.SliceStable(ps, func(i, j int) bool {
		if ps[i].Kind != ps[j].Kind {
			return ps[i].Kind < ps[j].Kind
		}
		return ps[i].OldID < ps[j].OldID
	})
}

// deriveProjects 汇总所有以名称字符串引用的项目，派生确定性 ID。
func deriveProjects(src *source, tenantIDs map[string]bool) ([]migratedProject, map[string]string) {
	names := map[string]map[string]bool{}
	for _, name := range []string{"apiKeys", "orders", "usageEvents", "requests"} {
		for _, o := range src.collection(name) {
			pn := o.str("project")
			if pn == "" {
				continue
			}
			if names[pn] == nil {
				names[pn] = map[string]bool{}
			}
			if tn := o.str("tenantId"); tn != "" {
				names[pn][tn] = true
			}
		}
	}
	sortedNames := make([]string, 0, len(names))
	for n := range names {
		sortedNames = append(sortedNames, n)
	}
	sort.Strings(sortedNames)
	var projects []migratedProject
	projectTenant := map[string]string{}
	for i, n := range sortedNames {
		id := fmt.Sprintf("prj-%04d", i+1)
		var known []string
		for t := range names[n] {
			if tenantIDs[t] {
				known = append(known, t)
			}
		}
		sort.Strings(known)
		tid := ""
		if len(known) == 1 {
			tid = known[0]
		} else if len(names[n]) == 1 {
			for t := range names[n] {
				tid = t
			}
		}
		projectTenant[n] = tid
		projects = append(projects, migratedProject{ID: id, Name: n, FactoryID: domain.DefaultFactoryID, TenantID: tid})
	}
	return projects, projectTenant
}

func projectByName(projects []migratedProject, name string) (string, bool) {
	for _, p := range projects {
		if p.Name == name {
			return p.ID, true
		}
	}
	return "", false
}

// collectPending 识别未知归属：悬空租户引用 + 无法归因租户的项目。
func collectPending(src *source, tenantIDs map[string]bool, projectTenant map[string]string, pending *[]domain.PendingOwner, audit *[]migratedAudit) {
	tenantRefCollections := []string{"apiKeys", "orders", "bills", "usageEvents", "requests", "batches", "quotaGrants", "contracts", "reservations", "ledger", "invoices"}
	for _, name := range tenantRefCollections {
		for _, o := range sortedByID(src.collection(name)) {
			tn := o.str("tenantId")
			if tn == "" || tenantIDs[tn] {
				continue
			}
			*pending = append(*pending, domain.PendingOwner{Kind: name, OldID: o.str("id"), Reason: "dangling tenant reference: " + tn})
		}
	}
	seenProj := map[string]bool{}
	for _, name := range []string{"apiKeys", "orders", "usageEvents", "requests"} {
		for _, o := range sortedByID(src.collection(name)) {
			pn := o.str("project")
			if pn == "" || seenProj[pn] {
				continue
			}
			seenProj[pn] = true
			if tenantID, ok := projectTenant[pn]; !ok || tenantID == "" {
				*pending = append(*pending, domain.PendingOwner{Kind: "project", OldID: pn, Reason: "project tenant unknown"})
			}
		}
	}
	for _, p := range *pending {
		*audit = append(*audit, migratedAudit{Action: unknownOwnerAction, Kind: p.Kind, TargetID: p.OldID, Reason: p.Reason})
	}
}

// transformApproval 将待审批（status=review）记录转为未发布草稿并写审计。
func transformApproval(objs []rawObj, audit *[]migratedAudit) json.RawMessage {
	out := make([]rawObj, 0, len(objs))
	for _, o := range sortedByID(objs) {
		o = cloneObj(o)
		o.setString("factoryId", domain.DefaultFactoryID)
		old := o.str("status")
		if old == "review" {
			o.setString("status", "draft")
			*audit = append(*audit, migratedAudit{
				Action: approvalAction, Kind: "product", TargetID: o.str("id"),
				OldStatus: old, NewStatus: "draft", Reason: "待审批记录迁为未发布草稿，原状态入审计",
			})
		}
		out = append(out, o)
	}
	return marshalArray(out)
}

func cloneObj(o rawObj) rawObj {
	c := rawObj{}
	for k, v := range o {
		c[k] = v
	}
	return c
}

// redactAdapterConfig 脱敏适配器凭据字段，候选产物不含明文密钥。
func redactAdapterConfig(raw json.RawMessage) json.RawMessage {
	if len(raw) == 0 {
		return json.RawMessage("{}")
	}
	var o rawObj
	if err := json.Unmarshal(raw, &o); err != nil {
		return raw
	}
	for _, k := range []string{"secretKey", "accessKey"} {
		if o.has(k) {
			o.setString(k, "***redacted***")
		}
	}
	return o.marshal()
}

func lineIDForDeploy(depID string) string {
	return "line-" + depID
}

// buildProductionLines 构造旧 Deployment/Endpoint 的历史兼容产线映射，返回产线列表与
// 旧 Deployment ID -> 产线 ID 的映射。仅有明确证据（已发布健康 Endpoint / 上架准入 eval
// pass / 显式 P、D 角色配对）标记混合或分离拓扑；无证据保持历史调用映射，一律不生成可售保障。
func buildProductionLines(src *source) ([]migratedLine, map[string]string) {
	deploys := sortedByID(src.collection("deployments"))
	endpoints := src.collection("endpoints")
	evals := src.collection("evals")

	epByDeploy := map[string][]rawObj{}
	for _, e := range endpoints {
		epByDeploy[e.str("deploymentId")] = append(epByDeploy[e.str("deploymentId")], e)
	}
	evalPassModel := map[string]bool{}
	for _, e := range evals {
		if e.str("result") == "pass" {
			evalPassModel[e.str("modelId")] = true
		}
	}

	// 显式 P/D 分离证据：envVars.tf_topology_role = prefill|decode，按 tf_topology_id 分组
	groups := map[string][]rawObj{}
	var groupOrder []string
	var standalone []rawObj
	for _, d := range deploys {
		env := d.envMap()
		role := strings.ToLower(env["tf_topology_role"])
		if role == "prefill" || role == "decode" {
			gid := env["tf_topology_id"]
			if gid == "" {
				gid = "sep-" + d.str("modelId")
			}
			if len(groups[gid]) == 0 {
				groupOrder = append(groupOrder, gid)
			}
			groups[gid] = append(groups[gid], d)
		} else {
			standalone = append(standalone, d)
		}
	}

	var lines []migratedLine
	depToLine := map[string]string{}
	for _, gid := range groupOrder {
		members := groups[gid]
		var hasP, hasD bool
		for _, d := range members {
			switch strings.ToLower(d.envMap()["tf_topology_role"]) {
			case "prefill":
				hasP = true
			case "decode":
				hasD = true
			}
		}
		oldIDs := deploymentOldIDs(members, endpoints)
		topology := ""
		evidence := []string{"P/D 角色不完整，保持历史调用映射"}
		if hasP && hasD {
			topology = "separate"
			evidence = []string{"显式 P/D 角色配对（envVars.tf_topology_role）"}
		}
		lines = append(lines, migratedLine{
			ID: "line-" + gid, Name: "兼容产线 " + gid, FactoryID: domain.DefaultFactoryID,
			Topology: topology, HistoricalOnly: true, Sellable: false, OldIDs: oldIDs,
			Evidence: evidence,
		})
		for _, d := range members {
			depToLine[d.str("id")] = "line-" + gid
		}
	}

	for _, d := range standalone {
		depID := d.str("id")
		var evidence []string
		published := false
		for _, e := range epByDeploy[depID] {
			if e.bool("published") {
				published = true
			}
		}
		if published {
			evidence = append(evidence, "有已发布 Endpoint")
		}
		if evalPassModel[d.str("modelId")] {
			evidence = append(evidence, "模型存在上架准入 eval（pass）")
		}
		topology := ""
		if len(evidence) > 0 {
			topology = "mixed"
		}
		lines = append(lines, migratedLine{
			ID: lineIDForDeploy(depID), Name: "兼容产线 " + depID, FactoryID: domain.DefaultFactoryID,
			Topology: topology, HistoricalOnly: true, Sellable: false,
			OldIDs: deploymentOldIDs([]rawObj{d}, endpoints), Evidence: evidence,
		})
		depToLine[depID] = lineIDForDeploy(depID)
	}
	sort.SliceStable(lines, func(i, j int) bool { return lines[i].ID < lines[j].ID })
	return lines, depToLine
}

func deploymentOldIDs(deps []rawObj, endpoints []rawObj) []string {
	var ids []string
	for _, d := range deps {
		ids = append(ids, d.str("id"))
	}
	for _, e := range endpoints {
		for _, d := range deps {
			if e.str("deploymentId") == d.str("id") {
				ids = append(ids, e.str("id"))
			}
		}
	}
	sort.Strings(ids)
	return uniqueStrings(ids)
}

func uniqueStrings(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}
