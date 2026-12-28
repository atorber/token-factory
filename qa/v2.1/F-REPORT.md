# Token 工厂 V2.1 · F 阶段联验/收口报告（V21-23..28 + 综合复核）

- 分支/HEAD：`atorber/tf-v2.1-f` @ `d32c7f4`（基线 main d32c7f4，A/B/C/D/E 已集成；F 未合 main，待总控安排最终合入/QA 复验）。
- 环境：darwin/arm64 · go1.24.3 · Node v26.14.0 · 真实 headless Chrome（`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`）。
- 隔离：全部 Go 验收用 `t.TempDir()`；浏览器用 `/tmp` 副本（`DATA_FILE`/`OBJECT_DIR` 指向临时目录，`WEB_DIST_DIR` 指向仓库 `web/dist`）。**未触碰仓库 `data/`、未接真实机器/SSH/kubeconfig/凭据、未执行原地升级/自动 apply。**
- 证据级别：D0 契约文字 / D1 骨架编译 / D2 单元断言 / D3 验收套件自动化（隔离数据，go test / HTTP / 领域事件）/ D4 浏览器端到端（真实 Chrome + 截图）。测试类型逐项标注：模拟器断言 / HTTP 调用 / 页面点击。

---

## 0. 变更与交付物清单

| 类别 | 路径 | 说明 |
|---|---|---|
| 新增（F 验收套件） | `backend/acceptance/f/{doc.go,f_migration_test.go,f_recovery_test.go,f_load_test.go}` | V21-23/V21-24/V21-27 D3 自动化（`-tags=f`，11 测试） |
| 修改（迁移清单字段） | `backend/internal/migration/output.go` | 映射清单新增 `entries`（sourceType/sourceId/targetType/targetId/evidenceRef/confidence/reason）+ `source` 摘要，`mappings` 兼容保留 |
| 修改（接线收口） | `backend/internal/migration/migrate.go` `migration.go` | dry-run 落盘注入 `computedManifest` 源摘要 |
| 修改（合同一致修复） | `docs/v2/DEPLOYMENT-CONTRACT.md` | 补 `BOTTLENECK_BUDGETS` 环境变量（D-DE-02 接线新增）；m5 合同一致性测试恢复绿 |
| 修改（回归测试） | `backend/acceptance/m5/m5_deploy_contract_test.go` | `wantEnvs` 增加 `BOTTLENECK_BUDGETS` |
| 新增（浏览器 D4 复用） | `qa/v2.1/browser/{manifest.mjs,run-v21-browser.mjs,run-v21-pages.mjs}` | 61 旧路由清单 + 真实 Chrome 走查（自 QA 分支只读复用为 F 所属副本） |
| 新增（脚本） | `qa/v2.1/scripts/{isolated-server.sh,run-browser.sh,run-browser-d4.sh,baseline-smoke.sh,run-f-regression.sh}` | 隔离服务器/浏览器/回归引导；修正版 baseline-smoke（D-QA-01） |
| 新增（浏览器种子） | `backend/acceptance/qa/{seed,browserseed}/main.go` | 隔离演示种子（V2.1 D4 走查用，不接入生产） |
| 证据 | `qa/v2.1/f-evidence/{acceptance,browser,load,migration}/` | 套件原始输出、截图 16 张、负载 JSON、性能延迟、web 构建日志 |
| 报告 | `qa/v2.1/F-REPORT.md`（本文件） | 逐项 V21-23..28 + 复核结果/缺口/切换建议 |

---

## 1. 综合复核（每项独立运行并记录）

| 项 | 命令/口径 | 结果 |
|---|---|---|
| go build | `go build ./...` | **通过**（0 错误） |
| go vet | `go vet ./...` | **通过**（0 问题） |
| web build | `cd web && npm run build` | **通过**（548ms，仅 chunk-size 告警） |
| integration | `go test -tags=integration ./acceptance/integration/...` | **6/6 通过**（2.09s） |
| v21qa | `go test -tags=v21qa ./acceptance/qa/...` | **4/4 通过**（2.66s）：BindingResolvesStableSupplyID / SharedBottleneckJointlyAccounted / SharedBottleneckReleaseFreesBudget / SharedBottleneckAbsentDeclarationStaysIndependent |
| B/C/D/E 套件 | `-tags=b/c/d/e` | b 6、c 8、d 14、e 22 **全绿** |
| m0..m5 回归 | `-tags=m0..m5` | m0 13、m1 23、m2 19、m3 25、m4 33、m5 22 **全绿**（m5 合同一致性经 F 修复后恢复） |
| internal | `go test ./internal/...` | **25 包全绿，352 测试，0 skip/FAIL**（含 v21 金标/迁移/store 恢复） |
| f（新增） | `go test -tags=f ./acceptance/f/...` | **11/11 通过**（14.1s） |

G-1..G-6 真实写入口在 `acceptance/e`（22）+ `acceptance/integration`（6/6）复跑通过；不同 supplyId 共享瓶颈预算、故障后释放旧锁、展示兜底不可售均在 integration/e 套件断言（见 `f-evidence/acceptance/{e,integration}-suite.txt`）。

---

## 2. V21-23 迁移演练（D3，HTTP 只读 + 模拟器断言；`f_migration_test.go`）

结果：**5/5 通过**。

- **只读盘点 + dry-run**：`migration.New().Run(check/dry-run)` 只读源目录，check 不写输出（`TestF_V21_23_CheckModeReadOnly` 断言源 `state.json` sha256 前后一致、无输出目录）。
- **旧池跨中心**：合成旧 `pool-prod`（`clusterIds:[cls-hz,cls-bj]`，两集群不同 center）演练后 **保留原样**（pools/nodes/clusters 逐 ID 不变），**不虚构节点、不新增供给**；adapterConfig 凭据脱敏为 `***redacted***`。
- **映射清单**：`mapping.json` 落 `schemaVersion/batchId/mode/source{digest,counts,amounts,usedQuota}` + `entries[]`（sourceType/sourceId/targetType/targetId/evidenceRef/confidence/reason），confidence ∈ {verified,historical,derived,pending}；历史兼容产线恒 `sellable=false`。
- **缺清单**：无 `manifest.json` 时按重算清单继续演练、仍 ready、不虚构节点/不新增供给（`manifest` check 如实标注 `no stored manifest (recomputed)`）。
- **重复演练稳定**：同一副本两次 dry-run 的 `report.json/state.json/mapping.json` **逐字节一致**，源摘要不变。
- **阻断条件**：重复主键（重复节点 ID）→ `primaryKeys` 未通过 → `ready=false`；异批写同一输出目录被拒（`拒写异批`，防已确认写入丢失）。

**已知缺口（记录，不改业务语义）**：06-delivery §2「旧池跨中心/一厂历史跨中心按物理证据拆候选待归属」的**自动化拆分未实现**——当前迁移把 infra 原样保留为历史（不整体映射成同中心全厂池、不虚构），拆候选交负责人决定为**人工步骤**，仅在报告标注。F 未在迁移包实现跨中心拆分语义，已回报总控。

---

## 3. V21-24 崩溃 / 回执丢失 / 检查点损坏（D3，store WAL + fault hook）

结果：**5/5 通过**（复用 `store.Open(path, faultHook)` 的 `beforeAppend/beforeSync/afterSync/beforeRename` 四阶段注入）。

- **提交前崩溃不丢确认交易/无幽灵交易**：`beforeSync` 注入故障 → Commit 报错 → 重启后节点数回基线（无未确认写入）。
- **提交后崩溃（未到 checkpoint）恢复**：Commit 成功即关（Close 仅写 `head` 下界），重开从 WAL 恢复，已确认节点不丢。
- **外部成功但回执丢失 → 不重复外部动作**：同键同 digest 重放**返回缓存结果且不再执行回调**（atomic 计数=1）；同键异 digest → `IDEMPOTENCY_CONFLICT`。
- **检查点损坏隔离并恢复**：篡改 `snapshot.json` checksum → 重开自动隔离损坏快照（`quarantine/snapshot.json-*`）+ 从 WAL 恢复，节点不误释放。
- **日志损坏拒开不误判新库**：篡改 `commits.jsonl` checksum → 拒开（非空库不重新播种，现场保留取证）。

---

## 4. V21-25 浏览器端到端（D4，空中心 → 首笔调用）

结果：**部分完成（页面走查 D4 24/24；完整向导点击→首笔调用留缺口）**。

- 空库/隔离数据 + 真实 Chrome 页面走查由 `run-browser.sh`（`run-v21-pages.mjs`，`V21_PRESEED=1` 隔离 M1 夹具）执行，**24/24 通过**：八项导航/61 深链红向、B/D/E 新页面（新建中心/算力池/算力申请/投建向导前两步/服务绑定/产线选址/端点技术/产能台账）在真实 Chrome 下标题可达、768/360 无横向溢出、360 抽屉可开、768 侧栏可收起、只读角色无锁定按钮、越权角色无权限页。截图 19 张 + 结果 JSON 见 `f-evidence/browser/pages/`。
- **修复复核**：`E2E.OVERVIEW` PASS（D-B-02 空库 /overview 不再 .map 崩溃，`bodyLen=708`）、`E2E.E.mockMark` PASS（D-E-01 E 台账页已展示「模拟环境」标识）——两项缺陷在真实 Chrome 下确认闭合。
- **首笔调用数据链**由真实网关链覆盖：`acceptance/perf` `TestM5Latency` 走 `POST /v1/chat/completions` → router→pricing→accounts→metering 真链并在 0/50/200ms 上游下量测；metering→billing→cost 归属由 m3/m4 套件断言。
- **缺口**：从空中心**逐屏点击**走完「建中心→工厂→节点交付/接管→集群→资源组→产线/联合验收→服务绑定/发布→合同/权益→首笔调用」的完整向导连点 E2E **未自动化**（页面级走查覆盖各独立页首屏与投建向导前两步，未覆盖整条向导的连点提交流程）；列为 V21-25 残余缺口，建议后续补向导连点 D4。

---

## 5. V21-26 浏览器兼容 / 深链 / 权限（D4）

结果：**91/93 通过**（真实 Chrome，隔离数据，`run-browser-d4.sh`）。

- **61/61** 旧深链启动/刷新/popstate `replaceState` 重定向到规范路径并**保留 `?query`/`#hash`**；
- **9/9** 新入口（算力中心/算力池/资源组/算力申请/运维任务/服务接入等）可达；
- 5 角色导航 oracle（无空组）、**单项角色**直达、**企业账号 guosen** 仅企业控制台且无内部标识泄漏、`planner` 无权限直达被拒、产能台账兜底「展示值·不可售」、1440/360 无横向溢出、360 抽屉可开；
- **2 项失败（残缺口，非后端回归）**：
  1. `VIEWPORT.768`：768 宽 `/compute/centers` 下 `main.content` innerText=0（截图已渲染、`docW==bodyW==innerW=768` 无横向溢出），疑为算力中心页在平板宽的容器/时序问题，待前端复验；
  2. `VIEWPORT.360.drawer-nav`：360 抽屉展开「算力管理」后点击「算力中心」未跳转（`clicked=false path=/overview`），侧栏键盘滚动在 1440/360 均因一屏无需滚动未触发（QA 已登记此边界）。
- 这两项即 QA-REPORT §4 明示「留 F」的侧栏键盘/滚轮滚动与逐屏交互项，本阶段在 d32c7f4 复测确认仍未闭合，证据与截图见 `f-evidence/browser/`。

---

## 6. V21-27 负载与性能（D3，HTTP 负载 + 性能观测）

### 6.1 控制面写路径（`f_load_test.go`，心跳/任务/在线 × 并发 1/8/32，每情景 240 样本）

| workload | conc | p50 | p95 | p99 | 吞吐 |
|---|---|---|---|---|---|
| heartbeat | 1 | 4.97ms | 7.94ms | 9.00ms | 196.1 op/s |
| task | 1 | 4.97ms | 7.95ms | 8.95ms | 200.5 op/s |
| online | 1 | 4.99ms | 7.96ms | 9.94ms | 190.9 op/s |
| heartbeat | 8 | 40.0ms | 44.9ms | 54.0ms | 199.7 op/s |
| task | 8 | 39.0ms | 44.0ms | 51.9ms | 203.0 op/s |
| online | 8 | 40.3ms | 47.8ms | 52.0ms | 194.3 op/s |
| heartbeat | 32 | 192ms | 251ms | 252ms | 153.6 op/s |
| task | 32 | 244ms | 291ms | 295ms | 128.1 op/s |
| online | 32 | 245ms | 249ms | 250ms | 131.1 op/s |

**观测**：逐提交延迟随并发的增量主要是**单写者串行排队等待**（吞吐在 conc1/8 稳定 ~190–203 op/s，单一提交 fsync 成本 ~5ms）；`控制面 P95 ≤ 500ms` 目标**达成**（最坏 conc32 p95≈291ms）。数值为 wall-clock 观测、随主机负载波动（本次与综合复核并发执行）。完整 JSON：`f-evidence/load/f-load-summary.json`。

### 6.2 网关链（`acceptance/perf` `TestM5Latency`，链−上游附加延迟，剥 0/50/200ms 上游）

| 场景 | 样本 | chain p50 / p95 / p99 | 网关附加 p95 |
|---|---|---|---|
| 非流式 upstream=0ms 单飞 | 500 | 90.9 / 259.2 / 313.7ms | **259.2ms** |
| 非流式 upstream=200ms 单飞 | 150 | 257.1 / 283.9 / 357.3ms | 81.8ms |
| 流式 upstream=0ms 单飞 | 200 | 46.1 / 74.0 / 142.8ms | **74.0ms** |
| 非流式 conc=8 | 800 | 674 / 3027 / 3149ms | 3027ms |
| 非流式 conc=32 | 800 | 2958 / 12452 / 13439ms | 12452ms |
| 批量行提交 | 1000 | 7.9 / 9.6 / 10.0ms（131.9 row/s） | — |

**结论（如实报告）**：**网关附加延迟 P95 ≤ 50ms 目标未达成**（非流式单飞 p95≈259ms、流式 p95≈74ms，与 V2.0 M5-ACCEPTANCE-REPORT「非流式单飞 P95 260.8ms、流式 70.9ms」一致，缺口仍在）。并发 8/32 下全链在线调用因单写者串行 + 多提交写放大，端到端排队达秒级（控制面纯写路径本身达标，见 6.1）。异步受理与完成时长分开：本阶段为同步写路径（`GET /api/v2/operations/{id}` 恒 completed，见 §8 缺口），无独立异步完成时长可测。原始输出：`f-evidence/load/f-perf-gateway-latency.txt`。

---

## 7. V21-28 V2.0 回归（D3/D4）

- 重放 V2.0 T01–T20：`-tags=m0..m5` 全绿（m0 13 / m1 23 / m2 19 / m3 25 / m4 33 / m5 22，合计 135 测试）；internal 352 测试全绿。T01–T20 与 M 批次映射见 QA-PLAN §3。
- 三渠道（企业/内部/开放平台）开通、调用、月结：由 m2（合同/计划）、m3（路由/计量/定价/账户）、m4（账单/成本）套件覆盖；`/v1/batches` 受理边界、`/api/v2/batches` 行级计量/重试/取消/下载、旧 `/v1` 兼容读由 m3/m4 套件覆盖。
- 独立披露：本阶段未另做三渠道逐屏月结的浏览器点击；性能结果与未覆盖路径见 §6/§8。

---

## 8. 缺陷与剩余缺口（如实记录，回报总控）

| ID / 项 | 级别 | 状态 | 说明 |
|---|---|---|---|
| 网关 p95 ≤ 50ms | 已知缺口 | 未闭合 | 非流式 259ms / 流式 74ms（§6.2 复测复现） |
| 并发在线调用排队 | 已知边界 | 未闭合 | 单写者串行，conc8/32 端到端 3s/12s（§6.2） |
| `GET /api/v2/operations/{id}` 恒 completed | 已知 | 未闭合 | 无独立任务服务；V21-05/06/08/19/20 异步语义为模拟/同步 |
| D-E-02（V21-04 认证后重算交期/成本为传值回显） | Low | 未闭合（B+E 复核） | `inventory.go:290-294` 原样写回 `RecomputedDate/Cost`；F 范围不改业务语义，记录 |
| D-QA-01（旧 `qa/scripts/baseline-smoke.sh` 无法启动） | Low | F 已提供修正版 | 修正版 `qa/v2.1/scripts/baseline-smoke.sh` 落 F 分支；原 `qa/scripts/baseline-smoke.sh`（V2.0）未改，记已知缺口 |
| 旧池跨中心按物理证据拆候选待归属 | 缺口 | 未自动化 | 迁移保留历史原样；拆分交负责人为人工步骤（§2） |
| V21-25 完整向导连点→首笔调用 | 缺口 | 部分 | 页面走查 D4 达成；整条向导连点 E2E 未自动化（§4） |
| V21-26 VIEWPORT.768 / 360.drawer-nav | Low | 未闭合 | 浏览器交互层 2 项，证据见 `f-evidence/browser/f-browser-d4-results.json`（§5） |
| C3 共享瓶颈预算需运行时声明 | 说明 | 已文档化 | `BOTTLENECK_BUDGETS` 缺省为空=按 supply 独立核算，安全；联合扣减需运维显式声明预算上限（docs/v2 §2 已补） |
| 迁移映射清单 | 已补 | F 已增强 | `entries[]` + `source` 摘要满足 06-delivery §2 字段（§0） |

---

## 9. 切换建议

1. **可切换**：B/C/D/E 写路径与读面在真实 server 接线（含 `WithSupplyResolver` 稳定 supplyId 解析 + `WithBottleneckGroups` 共享瓶颈、`WithSupplyQualifier` 资格/供给版本、G-1..G-6 真实写入口）已闭合；integration 6/6、v21qa 4/4、e/d/c/b、m0–m5、internal 352、f 11 全绿，可进入 QA 最终复验。
2. **切换前须确认**：对外宣称台账 C1/C2/C3 与 DIFF-4 达标依赖 `BOTTLENECK_BUDGETS` 的运维显式声明（缺省安全但共享瓶颈不联合扣减）；三项阻塞差异（DIFF-2 维护扣减/DIFF-3 供给版本资格禁用/DIFF-4 多商品去重）的写路径口径由 E/D 落地并经 `acceptance/e`+`integration` 验证，切换前由总控核对归属。
3. **暂缓/披露**：网关 50ms 缺口、并发在线调用排队、`operations` 恒 completed、D-E-02、V21-25 向导连点与 V21-26 两项交互残缺口均如实披露，不冒充实机/不把模拟或批量行达标替代网关达标。

---

*本报告由 F Track（atorber/tf-v2.1-f）独立生成；证据原始文件见 `qa/v2.1/f-evidence/**`；未修改 docs/v2.1 七册与 contracts/A-CONTRACTS，未修改 QA 分支既有报告。*