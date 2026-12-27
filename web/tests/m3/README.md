# M3 浏览器 / 端到端验收（待人工，与浏览器 QA worker 协作）

本目录承载 M3 浏览器与端到端证据计划。由于 M3-UI 与 D2 读端点/ROLE_ACTIONS 修复尚未全部合入，本页先锁定验收范围与脚步，具体轨迹/截图在集成 checkpoint 后由浏览器 QA worker 或 QA 复跑留档，**不重复两份全量报告**。

## 1. 范围（M3-CONTRACTS §6.5）

1. **合同开通全链路**（隔离环境）：经营 → 报价 → 签约 → 开通 → 权益可见，页面轨迹 + 请求号 + 决策版本留档。
2. **撤销即时生效**：合同终止后权益不可受理、调用拒绝（权益到期/撤销立即生效，406/403 拒绝新增调用）。
3. **并发变更失败旧保障仍在**：合同/预留并发变更冲突时，旧锁定/权限不丢（失败无部分占用），断言失败后旧 `Reservation`/`Entitlement` 原样保留。
4. **M3 页面角色链路**（`web/src/m3/**` 合并后）：生产调度（实时/批量/策略/回放/追踪）、计量与结算（请求/用量/费用/账户/对账/冲正/导出）、价格发布与折扣授权、企业账户/用量/账单入口。

## 2. 脚本复用

- `web/tests/browser/cdp.mjs`：CDP 驱动；`run-browser-qa.mjs` / `run-phase2.mjs` / `run-phase3.mjs`：分阶段角色链路。
- 角色矩阵（M3 §4.3）：dispatcher、ops、developer、tenant_admin、finance、tenant_finance、commerce、sales、admin。

## 3. 证据规范

- 每条链路记录：环境 commit、页面轨迹截图、请求号（traceId）、决策版本（policyVersion/priceBaseVersion）、财务差异表（若涉及）。
- 不落盘明文密钥/提示词正文；导出断言无密钥/正文。
- 结论合并进 `docs/v2/acceptance/m3/M3-RESULTS.md` §5。

## 4. 状态

- [ ] 合同开通全链路（待 D2 读端点 + ROLE_ACTIONS 修复 + M3-UI）
- [ ] 撤销即时生效（待 M2 终止/权益到期端点）
- [ ] 并发变更失败旧保障仍在（待 M3-UI/浏览器 worker 协作）
- [ ] M3 页面角色链路（待 M3-UI 合并）