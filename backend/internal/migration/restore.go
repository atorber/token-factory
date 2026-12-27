package migration

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Backup 执行一致性冻结备份：把源目录快照文件复制到 backupDir，并写入重算后的
// manifest.json（含逐文件 sha256、数量、金额、已用额度与批次文件引用，不含明文凭据）。
// 返回清单；源目录保持只读。
func Backup(ctx context.Context, sourceDir, backupDir string) (*manifestDoc, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(sourceDir) == "" || strings.TrimSpace(backupDir) == "" {
		return nil, fmt.Errorf("backup: --source 与 --out 必须显式指定")
	}
	if err := guardBackupDirs(sourceDir, backupDir); err != nil {
		return nil, err
	}
	src, err := loadSource(sourceDir)
	if err != nil {
		return nil, err
	}
	mf, err := computeManifest(src)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(backupDir, 0o755); err != nil {
		return nil, err
	}
	for _, f := range mf.Files {
		if err := copyFile(filepath.Join(sourceDir, filepath.FromSlash(f.Path)), filepath.Join(backupDir, filepath.FromSlash(f.Path))); err != nil {
			return nil, fmt.Errorf("backup copy %s: %w", f.Path, err)
		}
	}
	if err := writeFileAtomic(filepath.Join(backupDir, "manifest.json"), mf.manifestJSON()); err != nil {
		return nil, err
	}
	return mf, nil
}

// Restore 从一致性备份恢复：先校验 backupDir 内文件与 manifest.json 逐项摘要一致，
// 再复制回 targetDir；清单缺失或不一致时拒绝恢复，避免覆盖新流水。
func Restore(ctx context.Context, backupDir, targetDir string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if strings.TrimSpace(backupDir) == "" || strings.TrimSpace(targetDir) == "" {
		return fmt.Errorf("rollback: --backup 与 --target 必须显式指定")
	}
	mf, _, err := readStoredManifest(filepath.Join(backupDir, "manifest.json"))
	if err != nil {
		return fmt.Errorf("rollback: %w", err)
	}
	// 用 backupDir 内容重算并比对清单
	src, err := loadSource(backupDir)
	if err != nil {
		return fmt.Errorf("rollback: %w", err)
	}
	computed, err := computeManifest(src)
	if err != nil {
		return err
	}
	if diffs := verifyManifest(mf, computed); len(diffs) > 0 {
		return fmt.Errorf("rollback: 备份清单校验失败：%v", diffs)
	}
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return err
	}
	for _, f := range mf.Files {
		if err := copyFile(filepath.Join(backupDir, filepath.FromSlash(f.Path)), filepath.Join(targetDir, filepath.FromSlash(f.Path))); err != nil {
			return fmt.Errorf("rollback copy %s: %w", f.Path, err)
		}
	}
	return nil
}

func guardBackupDirs(sourceDir, backupDir string) error {
	absSrc, err := filepath.Abs(sourceDir)
	if err != nil {
		return err
	}
	absOut, err := filepath.Abs(backupDir)
	if err != nil {
		return err
	}
	if absSrc == absOut {
		return fmt.Errorf("backup: 源与备份目录不得相同")
	}
	if isWithin(absSrc, absOut) || isWithin(absOut, absSrc) {
		return fmt.Errorf("backup: 源与备份目录必须隔离且不重叠")
	}
	return nil
}

func copyFile(from, to string) error {
	src, err := os.Open(from)
	if err != nil {
		return err
	}
	defer src.Close()
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	dst, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		dst.Close()
		return err
	}
	if err := dst.Sync(); err != nil {
		dst.Close()
		return err
	}
	return dst.Close()
}
