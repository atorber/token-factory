# V2.1 证据规范（同一提交 · 逐项可复验）

统一证据口径（承接 A-CONTRACTS §6 / 06-delivery §6）。每份定稿证据**同一提交**内携带以下八要素，缺一不可：

| 要素 | 必填 | 说明 |
|---|---|---|
| 环境 | 是 | OS/架构、Go/Node 版本、构建 hash、`-race` 与否、数据目录（隔离 `/tmp` 副本路径） |
| 夹具 | 是 | 哪个夹具（R24/无权限工厂/专属租户/待验收机型/跨中心池/适配器故障注入），seed 方式与固定时钟 |
| 断言 | 是 | 每个观测点的预期值（HTTP 状态+错误码、事件名/聚合/revision、CapacityPoint 数值、页面可达/字段裁剪） |
| 观测值 | 是 | 实测输出（状态码、body 摘录、事件序列、截图路径、traceId/requestId 脱敏） |
| 失败 | 是 | 失败项逐条（命令、输入、期望、实际） |
| 跳过 | 是 | 跳过项逐条（原因、门控环境变量、是否永久 skip） |
| 命令 | 是 | 可复跑的完整命令 + 退出码 |
| 级别标注 | 是 | 模拟器断言 / HTTP 调用 / 页面点击 / 实机验证 四类，**不得互混** |

## 1. 各阶段证据形式

| 阶段 | 证据载体 | 级别标注 |
|---|---|---|
| A 契约 | `go test ./internal/v21/ -run TestGolden -v` 输出 + `go build/vet` | 模拟器断言（D2） |
| 夹具 | `go test ./acceptance/qa/... -v` 输出 | 模拟器断言（D2） |
| 基线 | `BASELINE.md` 计数表 + 命令 | HTTP 调用 / 模拟器断言（D3，复跑） |
| B–F 业务 | `backend/acceptance/{b,c,d,e,f}/` 套件 + 事件/回执脱敏摘录 | HTTP 调用 / 模拟器断言（D3） |
| 浏览器 | `qa/v2.1/browser/` 截图 + 操作轨迹 JSON | **页面点击** + HTTP（D4，真实 Chrome） |
| 性能 | `acceptance/perf/` 样本数/P50/P95/P99/吞吐/错误率/排队 vs 同步 | HTTP 负载（D3） |
| 实机 | 另行立项 | 实机验证（「实机」，不属本阶段） |

## 2. D/E 真实写入口金标证据（强制）

E Track 落地后，QA 复跑 G-1..G-6 时取证要求：

- **真实写入口**：`planning/capacity` 的 Reserve/Move、`commerce` 的 contract-activate 同一 `CommitM2`；断言错误码（`CAPACITY_CONFLICT`/`SUPPLY_VERSION_STALE`/`NOT_ELIGIBLE`/`SELLABLE_ZERO`）与「旧锁定不变、仅释放本次增量」的提交前后快照。
- **C3 去重**：不同 `supplyId` 同窗并行的锁定合计、同一 `supplyId` 重叠时窗 `CAPACITY_CONFLICT`；供给总数不重复。
- **故障后释放旧锁**：故障前锁定量 → 注入故障（版本过期/资格失效）→ 断言旧锁不变。
- **兜底不可标权威可售**：读侧 `buildLineCaps` 零值回退/分别取最大值时，页面必须标注「不可计算/不可售」；不得把兜底数写成可承诺 C。

证据样例字段（写路径一次提交）：

```text
env: darwin/arm64, go1.24.3, -race, DATA_FILE=/tmp/tf-v21-<run>/..., clock=2027-01-01T00:00:00Z
fixture: fixtures.BuildR24() (48卡; A split 6/B mixed 4)
assert: POST /api/v2/... Reserve supplyId=supply-A-split window=[2027-01-01,2027-02-01) req=(25k,5k) → 200; 同 supplyId 重叠窗再 Reserve → 409 CAPACITY_CONFLICT
observe: http=200 body={...} ; http=409 code=CAPACITY_CONFLICT details={...window...}
fail: none
skip: none
cmd: go test -race -tags=e ./acceptance/e/... -run 'TestV2113|TestEGoldenG1G6' -v
label: HTTP 调用 + 模拟器断言
```

## 3. V21-25/26 浏览器证据（D4）

- 真实 Chrome（`web/tests/browser/cdp.mjs`，Node≥22 全局 WebSocket，零新依赖）；三档视口 `1440/768/360`。
- 证据 = 截图（脱敏 traceId/requestId 打码）+ `v21-browser-results.json` 操作轨迹 + `Network.responseReceived` 里 `/api/` 请求状态码列表。
- 断言：61 旧深链 D-02 重定向保留 `?query`/`#hash`；单项角色空组隐藏/无权限页；企业账号不见物理拓扑与内部标识；键盘/滚轮滚动可用。
- **不得**把「清单计数通过 + 视口可渲染」写成 61 深链全部验收；未执行项标 pending（本批即如此）。

## 4. V21-27 性能与 V2.0 回归基线

- 口径：同设备、同状态规模、相同持久性策略；非流式/流式/批量分别注入 0/50/200ms 上游，并发 1/8/32；报告样本数、P50/P95/P99、吞吐、错误率、同步与排队耗时；异步任务受理与完成时长分开。
- 基线：V2.0 验收 131 叶/0 失败/0 跳过；`TestM2ECapacityGovernance`（`TF_M2E_CAP=1`）、`TestM3WritePathPerf`（`TF_M3W_PERF=1`）按需单独启用并记录 N。
- 保留既有结论：网关附加延迟 p95 260.8ms（非流式）/70.9ms（流式）未达 50ms；不得以减少持久性或批量行达标替代网关达标。

## 5. 隔离与清理

- 临时目录统一 `/tmp/tf-v21-*`，脚本 `isolated-server.sh` 通过 `trap`/`v21_server_stop` 清理；`go test` 用 `t.TempDir()`。
- 仓库 `data/`、真实机器/SSH/kubeconfig/凭据一律不接触；证据中的密钥/正文/管理地址脱敏或仅引引用别名。