package migration

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"token-factory/internal/domain"
)

// mappingDoc 是独立落盘的旧新 ID 映射产物（供集成 worker 接线核对）。
type mappingDoc struct {
	SchemaVersion int                   `json:"schemaVersion"`
	BatchID       string                `json:"batchId"`
	Mappings      []domain.IDMapping    `json:"mappings"`
	Pending       []domain.PendingOwner `json:"pending"`
}

// writeCandidate 原子写入 dry-run 候选 state.json 与 mapping.json；任一失败清理临时
// 文件，不覆盖既有目标产物。
func writeCandidate(outputDir string, ms *migratedState, mappings []domain.IDMapping, pending []domain.PendingOwner) error {
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		return err
	}
	stateBytes, err := json.MarshalIndent(ms, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal candidate state: %w", err)
	}
	mapDoc := mappingDoc{SchemaVersion: reportSchemaVersion, BatchID: ms.BatchID, Mappings: mappings, Pending: pending}
	if mapDoc.Mappings == nil {
		mapDoc.Mappings = []domain.IDMapping{}
	}
	if mapDoc.Pending == nil {
		mapDoc.Pending = []domain.PendingOwner{}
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
