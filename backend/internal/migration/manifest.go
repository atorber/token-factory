package migration

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// schemaVersion 1 备份清单：一致性冻结备份 state.json、objects/ 和部署配置。
// 每个普通文件一项，路径相对源根并排序；禁止符号链接与越界路径；不含明文凭据。
type manifestDoc struct {
	SchemaVersion int               `json:"schemaVersion"`
	Version       string            `json:"version"`
	Files         []manifestFile    `json:"files"`
	Counts        map[string]int    `json:"counts"`
	Amounts       map[string]string `json:"amounts"`
	UsedQuota     int64             `json:"usedQuota"`
	BatchFiles    []string          `json:"batchFiles"`
}

type manifestFile struct {
	Path   string `json:"path"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}

// manifestJSON returns the canonical (deterministic, sorted-key) serialization.
func (m *manifestDoc) manifestJSON() []byte {
	b, _ := json.Marshal(m)
	return b
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func sha256File(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

// walkFiles recursively lists regular files under dir (relative paths, sorted),
// following no symlinks (symlink entries are rejected).
func walkFiles(dir string) ([]manifestFile, []string, error) {
	var files []manifestFile
	var batchFiles []string
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type()&fs.ModeSymlink != 0 {
			return fmt.Errorf("source contains symlink %s, refusing (禁止符号链接)", path)
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if strings.HasPrefix(rel, "../") || filepath.IsAbs(rel) {
			return fmt.Errorf("source entry escapes root: %s", path)
		}
		if rel == "manifest.json" {
			return nil // 清单不自我引用
		}
		sum, n, err := sha256File(path)
		if err != nil {
			return err
		}
		files = append(files, manifestFile{Path: rel, Bytes: n, SHA256: sum})
		if strings.HasPrefix(rel, "objects/") {
			batchFiles = append(batchFiles, rel)
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	sort.Strings(batchFiles)
	return files, batchFiles, nil
}

// computeManifest 由只读源目录独立重算清单，摘要不包含任何明文凭据。
func computeManifest(src *source) (*manifestDoc, error) {
	files, batchFiles, err := walkFiles(src.dir)
	if err != nil {
		return nil, err
	}
	m := &manifestDoc{
		SchemaVersion: 1,
		Version:       "v1",
		Files:         files,
		Counts:        map[string]int{},
		Amounts:       map[string]string{},
		BatchFiles:    batchFiles,
	}
	for _, name := range businessCollections {
		m.Counts[name] = len(src.collection(name))
	}
	for _, name := range infraCollections {
		m.Counts[name] = len(src.collectionRaw(name))
	}
	// 金额精确十进制：账单、订单总额、账户余额
	var billAmts, orderAmts, balAmts []string
	for _, b := range src.collection("bills") {
		billAmts = append(billAmts, b.num("amount"))
	}
	for _, o := range src.collection("orders") {
		orderAmts = append(orderAmts, o.num("totalPrice"))
	}
	for _, t := range src.collection("tenants") {
		balAmts = append(balAmts, t.num("cashAvailable"))
	}
	m.Amounts["bills"] = decimalSum(billAmts)
	m.Amounts["orders"] = decimalSum(orderAmts)
	m.Amounts["balances"] = decimalSum(balAmts)

	// 已用额度：Key 已用 + 套餐额度已用
	var used int64
	for _, k := range src.collection("apiKeys") {
		used += k.i64("usedTokens")
	}
	for _, g := range src.collection("quotaGrants") {
		used += g.i64("usedTokens")
	}
	m.UsedQuota = used
	return m, nil
}

// collectionRaw returns an infra collection as raw objects (count only).
func (s *source) collectionRaw(name string) []rawObj {
	objs, _ := decodeRawArray(s.rawTop[name])
	return objs
}

// verifyManifest 对比存储清单与重算清单，返回逐项差异描述（空 = 一致）。
func verifyManifest(stored, computed *manifestDoc) []string {
	var diffs []string
	if stored == nil {
		return []string{"manifest 缺失（未提供清单）"}
	}
	if stored.SchemaVersion != computed.SchemaVersion {
		diffs = append(diffs, fmt.Sprintf("schemaVersion stored=%d computed=%d", stored.SchemaVersion, computed.SchemaVersion))
	}
	storedFiles := map[string]manifestFile{}
	for _, f := range stored.Files {
		storedFiles[f.Path] = f
	}
	computedFiles := map[string]manifestFile{}
	for _, f := range computed.Files {
		computedFiles[f.Path] = f
	}
	for path, cf := range computedFiles {
		sf, ok := storedFiles[path]
		if !ok {
			diffs = append(diffs, fmt.Sprintf("file %s missing from manifest", path))
			continue
		}
		if sf.SHA256 != cf.SHA256 || sf.Bytes != cf.Bytes {
			diffs = append(diffs, fmt.Sprintf("file %s digest mismatch (stored %s/%d != actual %s/%d)", path, sf.SHA256, sf.Bytes, cf.SHA256, cf.Bytes))
		}
	}
	for path := range storedFiles {
		if _, ok := computedFiles[path]; !ok {
			diffs = append(diffs, fmt.Sprintf("manifest lists %s but file absent on disk", path))
		}
	}
	// counts 与 amounts 一致性
	if len(stored.Counts) != len(computed.Counts) {
		diffs = append(diffs, "counts key set size mismatch")
	}
	for k, cv := range computed.Counts {
		if sv, ok := stored.Counts[k]; !ok || sv != cv {
			diffs = append(diffs, fmt.Sprintf("counts.%s stored=%d computed=%d", k, sv, cv))
		}
	}
	for k, cv := range computed.Amounts {
		if sv, ok := stored.Amounts[k]; !ok || sv != cv {
			diffs = append(diffs, fmt.Sprintf("amounts.%s stored=%s computed=%s", k, sv, cv))
		}
	}
	if stored.UsedQuota != computed.UsedQuota {
		diffs = append(diffs, fmt.Sprintf("usedQuota stored=%d computed=%d", stored.UsedQuota, computed.UsedQuota))
	}
	sort.Strings(diffs)
	return diffs
}

func readStoredManifest(path string) (*manifestDoc, []byte, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, err
	}
	var m manifestDoc
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, nil, fmt.Errorf("parse manifest %s: %w", path, err)
	}
	return &m, raw, nil
}
