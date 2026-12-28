package migration

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"token-factory/internal/domain"
)

// mappingDoc 是独立落盘的旧新 ID 映射产物（供集成 worker 接线核对）。
// 除兼容的扁平 mappings（kind/oldId/newId）外，另落 entries（sourceType/sourceId/
// targetType/targetId/evidenceRef/confidence/reason）与 source 摘要，满足 06-delivery
// §2「映射清单」的逐项字段要求（批次/版本/源摘要）。
type mappingDoc struct {
	SchemaVersion int                   `json:"schemaVersion"`
	BatchID       string                `json:"batchId"`
	Mode          string                `json:"mode"`
	Source        mappingSourceSummary  `json:"source"`
	Mappings      []domain.IDMapping    `json:"mappings"`
	Entries       []mappingEntry        `json:"entries"`
	Pending       []domain.PendingOwner `json:"pending"`
}

// mappingSourceSummary 是映射清单附带的源快照摘要（不含明文凭据，仅计数/金额/配额）。
type mappingSourceSummary struct {
	Digest       string            `json:"digest"`
	SchemaVersion int              `json:"schemaVersion"`
	FileCount    int               `json:"fileCount"`
	ObjectCount  int               `json:"objectCount"`
	Counts       map[string]int    `json:"counts"`
	Amounts      map[string]string `json:"amounts"`
	UsedQuota    int64             `json:"usedQuota"`
}

// mappingEntry 是逐项迁移映射的完整元数据（06-delivery §2 字段）。
type mappingEntry struct {
	SourceType  string `json:"sourceType"`
	SourceID    string `json:"sourceId"`
	TargetType  string `json:"targetType"`
	TargetID    string `json:"targetId"`
	EvidenceRef string `json:"evidenceRef"`
	Confidence  string `json:"confidence"`
	Reason      string `json:"reason"`
}

// buildMappingEntries 从扁平 mappings + pending 派生完整映射条目（确定性、稳定排序）。
func buildMappingEntries(mappings []domain.IDMapping, pending []domain.PendingOwner) []mappingEntry {
	pendingByKey := map[string]string{}
	for _, p := range pending {
		pendingByKey[p.Kind+"\x00"+p.OldID] = p.Reason
	}
	entries := make([]mappingEntry, 0, len(mappings))
	for _, m := range mappings {
		e := mappingEntry{
			SourceType: m.Kind,
			SourceID:   m.OldID,
			TargetType: m.Kind,
			TargetID:   m.NewID,
		}
		switch {
		case m.Kind == "factory":
			e.Confidence, e.EvidenceRef, e.Reason = "verified", "none", "旧版无显式工厂标识，归属唯一默认工厂"
		case m.Kind == "department":
			e.Confidence, e.EvidenceRef, e.Reason = "verified", "none", "旧版无显式部门标识，归属唯一默认部门"
		case m.Kind == "line":
			e.Confidence, e.EvidenceRef, e.Reason = "historical", "old/deployment/"+m.OldID, "历史兼容映射，一律不生成可售保障（sellable=false）"
		case m.Kind == "project":
			e.Confidence, e.EvidenceRef, e.Reason = "derived", "old/project/"+m.OldID, "旧项目以名称字符串引用，按去重后字典序派生稳定 ID"
		case m.OldID != "":
			e.Confidence, e.EvidenceRef, e.Reason = "verified", "old/"+m.Kind+"/"+m.OldID, "保留可用旧 ID"
		default:
			e.Confidence, e.EvidenceRef, e.Reason = "verified", "none", "默认归属"
		}
		if reason, ok := pendingByKey[m.Kind+"\x00"+m.OldID]; ok {
			e.Confidence = "pending"
			e.Reason = reason
		}
		entries = append(entries, e)
	}
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].SourceType != entries[j].SourceType {
			return entries[i].SourceType < entries[j].SourceType
		}
		return entries[i].SourceID < entries[j].SourceID
	})
	return entries
}

// writeCandidate 原子写入 dry-run 候选 state.json 与 mapping.json；任一失败清理临时
// 文件，不覆盖既有目标产物。
func writeCandidate(outputDir string, ms *migratedState, mappings []domain.IDMapping, pending []domain.PendingOwner, manifest *manifestDoc) error {
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		return err
	}
	stateBytes, err := json.MarshalIndent(ms, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal candidate state: %w", err)
	}
	src := mappingSourceSummary{
		Digest:        ms.SourceDigest,
		SchemaVersion: 1,
		Counts:        map[string]int{},
		Amounts:       map[string]string{},
	}
	if manifest != nil {
		src.FileCount = len(manifest.Files)
		src.ObjectCount = len(manifest.BatchFiles)
		src.Counts = manifest.Counts
		src.Amounts = manifest.Amounts
		src.UsedQuota = manifest.UsedQuota
	}
	mapDoc := mappingDoc{
		SchemaVersion: reportSchemaVersion,
		BatchID:       ms.BatchID,
		Mode:          ms.Mode,
		Source:        src,
		Mappings:      mappings,
		Entries:       buildMappingEntries(mappings, pending),
		Pending:       pending,
	}
	if mapDoc.Mappings == nil {
		mapDoc.Mappings = []domain.IDMapping{}
	}
	if mapDoc.Entries == nil {
		mapDoc.Entries = []mappingEntry{}
	}
	if mapDoc.Pending == nil {
		mapDoc.Pending = []domain.PendingOwner{}
	}
	if mapDoc.Source.Counts == nil {
		mapDoc.Source.Counts = map[string]int{}
	}
	if mapDoc.Source.Amounts == nil {
		mapDoc.Source.Amounts = map[string]string{}
	}
	mapBytes, err := json.MarshalIndent(mapDoc, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal mapping: %w", err)
	}
	// 先全部写入临时文件，再统一 rename；任一写失败即清理，不动目标。
	if err := writeFileAtomic(filepath.Join(outputDir, StateFile), stateBytes); err != nil {
		return err
	}
	if err := writeFileAtomic(filepath.Join(outputDir, MappingFile), mapBytes); err != nil {
		return err
	}
	return nil
}

func writeReport(outputDir string, report domain.MigrationReport) error {
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal report: %w", err)
	}
	return writeFileAtomic(filepath.Join(outputDir, ReportFile), b)
}

// readCandidate 回读落盘的候选 state，供核对（dry-run 回读校验）。
func readCandidate(outputDir string) (*migratedState, error) {
	raw, err := os.ReadFile(filepath.Join(outputDir, StateFile))
	if err != nil {
		return nil, fmt.Errorf("read back candidate state: %w", err)
	}
	var ms migratedState
	if err := json.Unmarshal(raw, &ms); err != nil {
		return nil, fmt.Errorf("parse candidate state: %w", err)
	}
	return &ms, nil
}

// writeFileAtomic 先写临时文件并 Sync，再原子 rename；写失败不覆盖目标文件。
func writeFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}
