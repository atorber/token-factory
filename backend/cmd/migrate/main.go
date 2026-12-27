// Command migrate 是 Token 工厂 V2.0 M0 迁移预检/演练 CLI。
//
//	check / dry-run：只读源目录，执行预检与演练（M0 禁止 apply，--mode apply 会被拒绝）。
//	backup    ：生成一致性备份与 manifest.json。
//	rollback  ：按备份清单校验后恢复快照。
//
// 退出码：0 = ready，2 = 有差异/未 ready，1 = 执行错误。
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"token-factory/internal/migration"
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	if len(args) == 0 {
		usage(os.Stderr)
		return 1
	}
	switch args[0] {
	case "backup":
		return cmdBackup(args[1:])
	case "rollback", "restore":
		return cmdRollback(args[1:])
	case "-h", "--help", "help":
		usage(os.Stdout)
		return 0
	default:
		return cmdMigrate(args)
	}
}

func cmdMigrate(args []string) int {
	fs := flag.NewFlagSet("migrate", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	mode := fs.String("mode", "", "运行模式：check | dry-run（apply 在 M0 被禁止）")
	source := fs.String("source", "", "旧版快照源目录（只读）")
	out := fs.String("out", "", "输出目录（与源隔离，不写默认 data/）")
	if err := fs.Parse(args); err != nil {
		return 1
	}

	if *mode == "apply" {
		fmt.Fprintln(os.Stderr, "migrate: M0 严格禁止 apply")
		fmt.Fprintln(os.Stderr, "migrate: 本阶段仅支持 check / dry-run 预检与演练；生产切换留待后续阶段，未产生任何目标写入。")
		return 1
	}
	if *mode != migration.ModeCheck && *mode != migration.ModeDryRun {
		fmt.Fprintln(os.Stderr, "migrate: --mode 必须为 check 或 dry-run（apply 在 M0 被禁止）")
		return 1
	}
	if err := guardDataDir(*source, *out); err != nil {
		fmt.Fprintf(os.Stderr, "migrate: %v\n", err)
		return 1
	}

	ctx := context.Background()
	report, err := migration.New().Run(ctx, *mode, *source, *out)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate: %v\n", err)
		return 1
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(report)

	fmt.Fprintf(os.Stderr, "migrate: mode=%s batchId=%s ready=%v pending=%d checks=%d\n",
		report.Mode, report.BatchID, report.Ready, len(report.Pending), len(report.Checks))
	if report.Ready {
		return 0
	}
	return 2
}

func cmdBackup(args []string) int {
	fs := flag.NewFlagSet("backup", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	source := fs.String("source", "", "旧版快照源目录（只读）")
	out := fs.String("out", "", "备份输出目录（写入快照副本与 manifest.json）")
	if err := fs.Parse(args); err != nil {
		return 1
	}
	if err := guardDataDir(*source, *out); err != nil {
		fmt.Fprintf(os.Stderr, "migrate backup: %v\n", err)
		return 1
	}
	mf, err := migration.Backup(context.Background(), *source, *out)
	if err != nil {
		fmt.Fprintf(os.Stderr, "migrate backup: %v\n", err)
		return 1
	}
	b, _ := json.MarshalIndent(mf, "", "  ")
	fmt.Println(string(b))
	fmt.Fprintf(os.Stderr, "migrate backup: 已写入 %s/manifest.json，%d 个文件，usedQuota=%d\n", *out, len(mf.Files), mf.UsedQuota)
	return 0
}

func cmdRollback(args []string) int {
	fs := flag.NewFlagSet("rollback", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	backup := fs.String("backup", "", "备份目录（含 manifest.json）")
	target := fs.String("target", "", "恢复目标目录")
	if err := fs.Parse(args); err != nil {
		return 1
	}
	if err := guardDataDir("", *target); err != nil {
		fmt.Fprintf(os.Stderr, "migrate rollback: %v\n", err)
		return 1
	}
	if err := migration.Restore(context.Background(), *backup, *target); err != nil {
		fmt.Fprintf(os.Stderr, "migrate rollback: %v\n", err)
		return 1
	}
	fmt.Fprintf(os.Stderr, "migrate rollback: 已从 %s 恢复快照到 %s\n", *backup, *target)
	return 0
}

// guardDataDir 拒绝把默认生产 data 目录用作输出/恢复目标（源目录只读不受影响）。
func guardDataDir(source, out string) error {
	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	defaultDataDir := filepath.Clean(filepath.Join(cwd, "..", "data"))
	for _, p := range []string{out} {
		if strings.TrimSpace(p) == "" {
			continue
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			return err
		}
		abs = filepath.Clean(abs)
		if abs == defaultDataDir || within(abs, defaultDataDir) || within(defaultDataDir, abs) {
			return fmt.Errorf("拒绝写默认 data/（%s）；请显式指定隔离目录", defaultDataDir)
		}
	}
	_ = source
	return nil
}

func within(child, parent string) bool {
	rel, err := filepath.Rel(parent, child)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

func usage(w *os.File) {
	fmt.Fprintln(w, `migrate — Token 工厂 V2.0 M0 迁移预检/演练 CLI

用法：
  migrate --mode check   --source <源目录> --out <输出目录>
  migrate --mode dry-run --source <源目录> --out <输出目录>
  migrate backup  --source <源目录> --out <备份目录>
  migrate rollback --backup <备份目录> --target <目标目录>

M0 仅支持 check / dry-run；--mode apply 会被拒绝（生产切换留待后续阶段）。
源目录严格只读，源与输出目录必须隔离且不重叠，拒绝误写默认 data/。`)
}
