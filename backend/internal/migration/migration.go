// Package migration 实现 Token 工厂 V2.0 M0 迁移预检与演练（纵向切片）。
//
// 本包只读解析旧版 state.json（自有 DTO，不依赖 store/identity/api 共享结构），
// 执行一致性备份清单生成/校验、旧新 ID 映射、默认工厂归属、未知归属挂起、
// 旧 Deployment/Endpoint 历史兼容产线映射、待审批转草稿审计，并输出核对报告与
// dry-run 候选 state.json / mapping.json。M0 仅支持 check / dry-run，禁止 apply；
// ready 仅表示预检/演练通过，不表示已切换或已 apply。
//
// 运行方式（从 backend 目录）：
//
//	go run ./cmd/migrate --mode check   --source /tmp/m0-copy --out /tmp/m0-result
//	go run ./cmd/migrate --mode dry-run --source /tmp/m0-copy --out /tmp/m0-result
//	go run ./cmd/migrate backup  --source /tmp/m0-copy --out /tmp/m0-backup
//	go run ./cmd/migrate rollback --backup /tmp/m0-backup --target /tmp/m0-copy
//
// 退出码：0 = ready，2 = 有差异/未 ready，1 = 执行错误。
package migration

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"token-factory/internal/domain"
	"token-factory/internal/platform"
)

// 运行模式（platform.Migrator 仅接受 check / dry-run）。
const (
	ModeCheck  = "check"
	ModeDryRun = "dry-run"
)

// 输出产物文件名。
const (
	ReportFile  = "report.json"
	StateFile   = "state.json"
	MappingFile = "mapping.json"
)

// Migrator 实现 platform.Migrator。
type Migrator struct{}

// New 返回迁移预检器。
func New() *Migrator { return &Migrator{} }

var _ platform.Migrator = (*Migrator)(nil)

// Run 执行预检（check）或演练（dry-run）。源目录只读；输出目录写入候选产物。
// M0 不接受 apply 模式，传入会返回错误。
func (m *Migrator) Run(ctx context.Context, mode, sourceDir, outputDir string) (domain.MigrationReport, error) {
	if err := ctx.Err(); err != nil {
		return domain.MigrationReport{}, err
	}
	if mode != ModeCheck && mode != ModeDryRun {
		return domain.MigrationReport{}, fmt.Errorf("migration: unsupported mode %q (M0 仅支持 check / dry-run，禁止 apply)", mode)
	}
	if err := validateDirs(sourceDir, outputDir); err != nil {
		return domain.MigrationReport{}, err
	}
	src, err := loadSource(sourceDir)
	if err != nil {
		return domain.MigrationReport{}, err
	}
	computedManifest, err := computeManifest(src)
	if err != nil {
		return domain.MigrationReport{}, err
	}
	storedManifest, raw, err := readStoredManifest(filepath.Join(sourceDir, "manifest.json"))
	if os.IsNotExist(err) {
		raw = computedManifest.manifestJSON()
	} else if err != nil {
		return domain.MigrationReport{}, err
	}
	sourceDigest := sha256Hex(raw)
	batchID := "m0-" + sourceDigest

	res, err := runMigration(src, mode, batchID, sourceDigest)
	if err != nil {
		return domain.MigrationReport{}, err
	}

	var disk *migratedState
	if mode == ModeDryRun {
		if err := refuseForeignBatch(outputDir, batchID); err != nil {
			return domain.MigrationReport{}, err
		}
		if err := writeCandidate(outputDir, res.state, res.mappings, res.pending, computedManifest); err != nil {
			return domain.MigrationReport{}, err
		}
		disk, err = readCandidate(outputDir)
		if err != nil {
			return domain.MigrationReport{}, err
		}
	}

	report := buildReport(res, src, storedManifest, computedManifest, disk)

	// dry-run 时回读报告也落盘；check 模式仅依赖 stdout 输出，不落盘（源只读、目标不写）。
	if mode == ModeDryRun {
		if err := writeReport(outputDir, report); err != nil {
			return domain.MigrationReport{}, err
		}
	}
	return report, nil
}

// validateDirs 强制源/目标显式且隔离：源必须存在且只读、源目标不得重叠、不得指向同一目录。
func validateDirs(sourceDir, outputDir string) error {
	if strings.TrimSpace(sourceDir) == "" || strings.TrimSpace(outputDir) == "" {
		return fmt.Errorf("migration: --source 与 --out 必须显式指定")
	}
	absSrc, err := filepath.Abs(sourceDir)
	if err != nil {
		return err
	}
	absOut, err := filepath.Abs(outputDir)
	if err != nil {
		return err
	}
	if absSrc == absOut {
		return fmt.Errorf("migration: 源与输出目录不得相同")
	}
	if isWithin(absSrc, absOut) || isWithin(absOut, absSrc) {
		return fmt.Errorf("migration: 源与输出目录必须隔离且不重叠")
	}
	st, err := os.Stat(absSrc)
	if err != nil {
		return fmt.Errorf("migration: source dir: %w", err)
	}
	if !st.IsDir() {
		return fmt.Errorf("migration: source %s is not a directory", absSrc)
	}
	return nil
}

func isWithin(child, parent string) bool {
	rel, err := filepath.Rel(parent, child)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// refuseForeignBatch 拒绝向已含不同批次结果的输出目录写入（同批可幂等覆盖）。
func refuseForeignBatch(outputDir, batchID string) error {
	path := filepath.Join(outputDir, ReportFile)
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil // 不存在，允许写
	}
	var r domain.MigrationReport
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil
	}
	if r.BatchID != "" && r.BatchID != batchID {
		return fmt.Errorf("migration: 输出目录已有批次 %s 的结果，拒写异批 %s（换空输出目录）", r.BatchID, batchID)
	}
	return nil
}
