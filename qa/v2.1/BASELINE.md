# V2.1 QA 基线验证记录（本批实测）

- 提交基线：`main` @ `108833a`；QA 分支 `atorber/tf-v2.1-qa`；实测日期 2026-12-28
- 环境：darwin/arm64，`go1.24.3`
- 原则：不伪造、不跳过、不虚报；以下数字全部为本次命令实测输出。

## 1. A 契约金标（TestGolden*，应有 7 条）

命令：`go test ./internal/v21/ -run 'TestGolden' -count=1 -v`

| 金标 | 覆盖约束 | 结果 |
|---|---|---|
| TestGoldenNoCrossSnapshotPeakStitching | C1 禁跨快照拼峰 | **PASS** |
| TestGoldenExplicitZeroSellableNoFallback | G-2 显式零售 0 不回退 | **PASS** |
| TestGoldenStaleSupplyVersionRejected | C2/G-3a 供给版本过期 | **PASS** |
| TestGoldenIneligibleAfterFault | C2/G-3b 资格失效 | **PASS** |
| TestGoldenSurplusGapClampedColumnar | DIFF-1/G-4 S/gap 钳制 | **PASS** |
| TestGoldenCumulativeJointFeasibleSet | C1/G-5 累计联合点 | **PASS** |
| TestGoldenC3IndependentParallelSameWindowAndOverlap | C3/G-6 同窗并行+overlap | **PASS** |

**计数：7 / 7 通过，0 失败，0 跳过。** 另有 3 条契约守卫（`TestContractConstantsSanity`、`TestContractTypesMarshalNoBareReservedWords`、`TestContractTypesRoundtrip`）同样通过。

## 2. 构建与静态检查

| 命令 | 结果 |
|---|---|
| `go build ./...` | **OK**（含新增 `backend/acceptance/qa/fixtures`） |
| `go vet ./...` | **OK** |

## 3. internal 单元测试

命令：`go test -count=1 ./internal/...`（20 个含测试包）

**260 PASS / 0 FAIL / 2 SKIP。**

2 条 SKIP 均为显式 gated 的性能/容量 harness（默认回归不跑，非缺陷）：

| Skip 测试 | 门控 | 说明 |
|---|---|---|
| `TestM2ECapacityGovernance` (`internal/store/capacity_compact_test.go:168`) | `TF_M2E_CAP=1` | M2-E 容量治理 harness（N=1000，非 race） |
| `TestM3WritePathPerf` (`internal/store/write_path_test.go:75`) | `TF_M3W_PERF=1` | M3-W 写路径性能 harness（N=1000，非 race） |

## 4. V2.0 现有回归基线（验收套件，`-race`）

命令：`go test -race -count=1 -tags=mX ./acceptance/mX/...`（X∈0..5）

| 套件 | 函数计数 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|---:|
| acceptance/m0 | 13 | 13 | 0 | 0 |
| acceptance/m1 | 23 | 23 | 0 | 0 |
| acceptance/m2 | 18 | 18 | 0 | 0 |
| acceptance/m3 | 23 | 23 | 0 | 0 |
| acceptance/m4 | 32 | 32 | 0 | 0 |
| acceptance/m5 | 22 | 22 | 0 | 0 |
| **合计** | **131** | **131** | **0** | **0** |

## 5. 新增 QA 夹具自检

命令：`go test ./acceptance/qa/... -v` → **11 / 11 通过**（R24 库存求和、设备/租约去重、集群成员 3/2、占用=Placement 24、供给窗 A 6/B 4、正常/故障 CapacityPoint、C3 去重、R26 分摊、身份夹具、故障矩阵枚举；首份记录误计为 10，已在第二批更正）。

## 6. 已知缺口（如实登记，不伪造）

1. V21-01..V21-28 业务验收**待 B–F 集成后执行**（A 阶段仅契约，无写路径实现）。
2. V2.0 性能缺口转入 V21-27：非流式单飞 p95 **260.8ms**、流式 **70.9ms**，未达 50ms 网关附加延迟目标（沿用 M5-ACCEPTANCE-REPORT，不覆盖）。
3. DIFF-2/3/4（维护扣减、供给版本/资格禁用、多商品去重）阻塞对外台账口径，待 D/E 落地。
4. `GET /api/v2/operations/{id}` 恒 completed，异步任务语义待 Task 落地。
5. 浏览器 V21-25/26 完整走查待 F 集成（八项导航未实现）；本批仅交付清单 + 三档视口冒烟 + 断言骨架，结果标注 pending，不虚报为实机/浏览器验收。
6. G-6 金标 A/B 分配（8/2）与 R24 行级口径（6/4）不一致（见 [QA-PLAN.md](QA-PLAN.md) §7.1），E 落地 V21-13 时须按 6/4。

## 7. 隔离保障

所有命令均为只读/隔离：`go test` 使用 `t.TempDir()` 与 `/tmp` 副本；`isolated-server.sh` 以 `DATA_FILE`/`OBJECT_DIR` 指向 `/tmp` 并自行清理；未写仓库 `data/`、未接触真实机器/SSH/kubeconfig/凭据。V2.0 验收套件与 `qa/scripts/baseline-smoke.sh` 均按既有隔离约定执行。

## 8. 复跑命令摘要

```sh
# 金标 + 契约守卫 + 夹具自检
bash qa/v2.1/scripts/run-golden.sh
# internal + V2.0 验收套件（-race）
bash qa/v2.1/scripts/run-regression.sh
# 夹具自检单独
cd backend && go test -count=1 -v ./acceptance/qa/...
```