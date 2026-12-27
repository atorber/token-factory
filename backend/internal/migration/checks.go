package migration

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"token-factory/internal/domain"
)

// collectionsWithID 是主键唯一性校验覆盖的集合（capacity 无 id，adapterConfig 为单对象，均跳过）。
var collectionsWithID = []string{
	"tenants", "users", "apiKeys", "orders", "bills", "products", "priceVersions",
	"invoices", "ledger", "quotaGrants", "usageEvents", "batches", "packages",
	"contracts", "reservations", "requests", "deployments", "endpoints",
	"syncTasks", "clusters", "pools", "nodes", "models", "tokenizers", "evals",
	"routes", "tierPrices", "alerts", "auditLogs",
}

func idSet(objs []rawObj) map[string]bool {
	s := map[string]bool{}
	for _, o := range objs {
		if id := o.str("id"); id != "" {
			s[id] = true
		}
	}
	return s
}

// buildReport assembles the MigrationReport. disk 为 dry-run 回读的候选（nil 表示 check 模式仅内存预检）。
func buildReport(r *migrationResult, src *source, storedManifest, computedManifest *manifestDoc, disk *migratedState) domain.MigrationReport {
	report := domain.MigrationReport{
		SchemaVersion: reportSchemaVersion,
		BatchID:       r.state.BatchID,
		Mode:          r.state.Mode,
		SourceDigest:  r.state.SourceDigest,
		Mappings:      r.mappings,
		Pending:       r.pending,
	}
	report.Checks = buildChecks(src, r.state, disk, storedManifest, computedManifest)
	report.Ready = true
	if len(report.Pending) > 0 {
		report.Ready = false
	}
	for _, c := range report.Checks {
		if !c.Passed {
			report.Ready = false
		}
	}
	return report
}

func buildChecks(src *source, ms *migratedState, disk *migratedState, storedManifest, computedManifest *manifestDoc) []domain.MigrationCheck {
	var checks []domain.MigrationCheck
	checks = append(checks, checkManifest(storedManifest, computedManifest))
	checks = append(checks, checkPrimaryKeys(src))
	checks = append(checks, checkForeignKeys(src))
	checks = append(checks, checkCompare("counts", counter(sourceGetter(src)), counter(candidateGetter(ms, disk))))
	checks = append(checks, checkCompare("bills", billsMap(sourceGetter(src)), billsMap(candidateGetter(ms, disk))))
	checks = append(checks, checkCompare("orders", ordersMap(sourceGetter(src)), ordersMap(candidateGetter(ms, disk))))
	checks = append(checks, checkCompare("balances", balancesMap(sourceGetter(src)), balancesMap(candidateGetter(ms, disk))))
	checks = append(checks, checkCompare("usedQuota", quotaMap(sourceGetter(src)), quotaMap(candidateGetter(ms, disk))))
	checks = append(checks, checkObjects(src, computedManifest))
	checks = append(checks, checkUnknownFields(src))
	return checks
}

func sourceGetter(src *source) func(string) []rawObj {
	return func(name string) []rawObj {
		if isInfraCollection(name) {
			return src.collectionRaw(name)
		}
		return src.collection(name)
	}
}

func candidateGetter(ms *migratedState, disk *migratedState) func(string) []rawObj {
	getter := ms
	if disk != nil {
		getter = disk
	}
	return getter.collection
}

func isInfraCollection(name string) bool {
	for _, n := range infraCollections {
		if n == name {
			return true
		}
	}
	return false
}

// counter 统计 business + infra 各集合对象数量。
func counter(get func(string) []rawObj) map[string]int {
	m := map[string]int{}
	for _, n := range businessCollections {
		m[n] = len(get(n))
	}
	for _, n := range infraCollections {
		m[n] = len(get(n))
	}
	return m
}

func billsMap(get func(string) []rawObj) map[string]string {
	m := map[string]string{}
	for _, b := range get("bills") {
		m[b.str("id")] = b.num("amount")
	}
	return m
}

func ordersMap(get func(string) []rawObj) map[string]string {
	m := map[string]string{}
	for _, o := range get("orders") {
		m[o.str("id")] = o.num("totalPrice")
	}
	return m
}

func balancesMap(get func(string) []rawObj) map[string]string {
	m := map[string]string{}
	for _, t := range get("tenants") {
		m[t.str("id")] = t.num("cashAvailable") + "|" + t.num("cashFrozen")
	}
	return m
}

func quotaMap(get func(string) []rawObj) map[string]int64 {
	m := map[string]int64{}
	for _, k := range get("apiKeys") {
		m["key:"+k.str("id")] = k.i64("usedTokens")
	}
	for _, g := range get("quotaGrants") {
		m["grant:"+g.str("id")] = g.i64("usedTokens")
	}
	return m
}

func checkCompare[T any](name string, expected, actual map[string]T) domain.MigrationCheck {
	eb, _ := json.Marshal(expected)
	ab, _ := json.Marshal(actual)
	return domain.MigrationCheck{
		Name: name, Expected: string(eb), Actual: string(ab), Passed: string(eb) == string(ab),
	}
}

func checkManifest(stored, computed *manifestDoc) domain.MigrationCheck {
	diffs := verifyManifest(stored, computed)
	if stored == nil && computed != nil {
		// 未提供清单时按重算清单通过，但说明来源
		return domain.MigrationCheck{Name: "manifest", Expected: "manifest 重算", Actual: "no stored manifest (recomputed)", Passed: true}
	}
	passed := len(diffs) == 0
	actual := "ok"
	if !passed {
		actual = strings.Join(diffs, "; ")
	}
	return domain.MigrationCheck{Name: "manifest", Expected: "manifest 与源文件一致", Actual: actual, Passed: passed}
}

// checkPrimaryKeys 校验主键唯一性。
func checkPrimaryKeys(src *source) domain.MigrationCheck {
	var violations []string
	for _, name := range collectionsWithID {
		seen := map[string]bool{}
		var objs []rawObj
		if isInfraCollection(name) {
			objs = src.collectionRaw(name)
		} else {
			objs = src.collection(name)
		}
		for _, o := range objs {
			id := o.str("id")
			if id == "" {
				continue
			}
			if seen[id] {
				violations = append(violations, name+"."+id)
			}
			seen[id] = true
		}
	}
	sort.Strings(violations)
	actual := "ok"
	passed := len(violations) == 0
	if !passed {
		actual = "duplicate ids: " + strings.Join(violations, ", ")
	}
	return domain.MigrationCheck{Name: "primaryKeys", Expected: "各集合主键唯一", Actual: actual, Passed: passed}
}

// checkForeignKeys 校验引用归属：租户/项目/商品/账单/端点/部署/模型等引用可解析。
func checkForeignKeys(src *source) domain.MigrationCheck {
	tenants := idSet(src.collection("tenants"))
	products := idSet(src.collection("products"))
	packages := idSet(src.collection("packages"))
	bills := idSet(src.collection("bills"))
	endpoints := idSet(src.collection("endpoints"))
	deployments := idSet(src.collection("deployments"))
	models := idSet(src.collectionRaw("models"))
	apiKeys := idSet(src.collection("apiKeys"))
	priceVersions := idSet(src.collection("priceVersions"))

	type rule struct {
		coll, field string
		targetL     map[string]bool
		optional    bool
	}
	rules := []rule{
		{"orders", "tenantId", tenants, false}, {"orders", "productId", products, false}, {"orders", "packageId", packages, true},
		{"bills", "tenantId", tenants, false},
		{"invoices", "tenantId", tenants, false}, {"invoices", "billId", bills, false},
		{"apiKeys", "tenantId", tenants, false},
		{"usageEvents", "tenantId", tenants, false}, {"usageEvents", "productId", products, false},
		{"usageEvents", "endpointId", endpoints, false}, {"usageEvents", "apiKeyId", apiKeys, false}, {"usageEvents", "priceVersionId", priceVersions, true},
		{"requests", "tenantId", tenants, false}, {"requests", "productId", products, false},
		{"requests", "apiKeyId", apiKeys, false}, {"requests", "ep", endpoints, false},
		{"products", "eps", endpoints, true}, {"products", "modelIds", models, true},
		{"deployments", "endpoint", endpoints, true},
		{"endpoints", "deploymentId", deployments, false},
		{"reservations", "endpointId", endpoints, false}, {"reservations", "tenantId", tenants, false},
		{"contracts", "tenantId", tenants, false}, {"contracts", "productId", products, false},
		{"batches", "tenantId", tenants, false}, {"batches", "productId", products, false}, {"batches", "endpointId", endpoints, true},
		{"quotaGrants", "tenantId", tenants, false}, {"quotaGrants", "productId", products, false},
		{"ledger", "tenantId", tenants, true},
	}
	var violations []string
	for _, r := range rules {
		var objs []rawObj
		if isInfraCollection(r.coll) {
			objs = src.collectionRaw(r.coll)
		} else {
			objs = src.collection(r.coll)
		}
		for _, o := range objs {
			refs := o.strArray(r.field)
			if len(refs) == 0 {
				if v := o.str(r.field); v != "" {
					refs = []string{v}
				}
			}
			for _, ref := range refs {
				if ref == "" || ref == "-" {
					if r.optional {
						continue
					}
					violations = append(violations, fmt.Sprintf("%s[%s].%s empty", r.coll, o.str("id"), r.field))
					continue
				}
				if !r.targetL[ref] {
					violations = append(violations, fmt.Sprintf("%s[%s].%s -> %s 不可解析", r.coll, o.str("id"), r.field, ref))
				}
			}
		}
	}
	sort.Strings(violations)
	actual := "ok"
	passed := len(violations) == 0
	if !passed {
		actual = strings.Join(violations, "; ")
	}
	return domain.MigrationCheck{Name: "foreignKeys", Expected: "引用归属可解析", Actual: actual, Passed: passed}
}

// checkObjects 校验批次对象文件引用可读且与清单摘要一致。
func checkObjects(src *source, manifest *manifestDoc) domain.MigrationCheck {
	var violations []string
	manifestFile := map[string]manifestFile{}
	if manifest != nil {
		for _, f := range manifest.Files {
			manifestFile[f.Path] = f
		}
	}
	referenced := map[string]bool{}
	for _, b := range src.collection("batches") {
		// 仅检查输出对象文件（输入文件为客户上传，不在此快照范围）。
		name := b.str("outputFile")
		if name == "" || name == "-" {
			continue
		}
		rel := "objects/" + name
		referenced[rel] = true
		full := filepath.Join(src.dir, filepath.FromSlash(rel))
		data, err := os.ReadFile(full)
		if err != nil {
			violations = append(violations, "missing object: "+rel)
			continue
		}
		if mf, ok := manifestFile[rel]; ok && mf.SHA256 != sha256Hex(data) {
			violations = append(violations, "object digest mismatch: "+rel)
		}
	}
	// 清单中声明的批次文件必须存在
	if manifest != nil {
		for _, rel := range manifest.BatchFiles {
			if referenced[rel] {
				continue
			}
			full := filepath.Join(src.dir, filepath.FromSlash(rel))
			if _, err := os.ReadFile(full); err != nil {
				violations = append(violations, "manifest batch file unreadable: "+rel)
			}
		}
	}
	sort.Strings(violations)
	actual := "ok"
	passed := len(violations) == 0
	if !passed {
		actual = strings.Join(violations, "; ")
	}
	return domain.MigrationCheck{Name: "objects", Expected: "批次对象引用可读且摘要一致", Actual: actual, Passed: passed}
}

func checkUnknownFields(src *source) domain.MigrationCheck {
	passed := len(src.unknownTop) == 0
	actual := "ok"
	if !passed {
		sort.Strings(src.unknownTop)
		actual = "unknown top-level fields: " + strings.Join(src.unknownTop, ", ")
	}
	return domain.MigrationCheck{Name: "unknownFields", Expected: "无未知字段（不静默丢弃）", Actual: actual, Passed: passed}
}
