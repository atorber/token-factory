# 测试夹具说明

本目录（`internal/migration/testdata/`）按 M0-CONTRACTS.md 归属于 Track C。

夹具**不落盘为 JSON 数据文件**，而是在 `internal/migration/migration_test.go` 中以 Go
代码确定性生成：全部 ID/名称/金额为合成示例值，不包含任何真实客户数据、密钥或隐私。
金额采用精确十进制文本（`json.Number`）以覆盖尾零保留路径。

真实数据（`/Users/luyuchao/token-factory-backups/2026-12-27-baseline/` 副本）仅用于
只读演练取证，演练产物写入 `/tmp`，**绝不提交进版本库**（仓库 `data/` 已在 `.gitignore`）。