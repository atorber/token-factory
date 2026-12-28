# V21-23 迁移演练证据

- 自动化：`backend/acceptance/f/f_migration_test.go`（`-tags=f`，5 测试）。
- 运行记录：`f-suite-verbose.txt`（本目录，含 5 条 TestF_V21_23_* 的通过断言）。
- 映射清单字段由 `backend/internal/migration/output.go` 产出（entries + source 摘要），
  断言见 `f_migration_test.go` 的 `TestF_V21_23_CrossCenterPoolPlaybook`。
- 只读纪律：源目录 t.TempDir()，dry-run 后源 state.json sha256 不变（断言内置）。
