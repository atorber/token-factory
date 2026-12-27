# M0 浏览器角色链路（web/tests/m0）

QA 的浏览器 E2E 目录。按 [M0-CONTRACTS](../../../backend/../../docs/v2/contracts/M0-CONTRACTS.md) 的身份与策略，用角色账号跑完整链路并留存操作轨迹、请求号、决策版本。**前端构建较重，需时再跑**（`make build` 或复用 main 的 node_modules 缓存），不阻塞后端验收。

## 计划（待 A 身份模块合并后执行）

| 用例 | 角色 | 验证点 |
|---|---|---|
| 企业隔离链路 | guosen / cmb | 订单、密钥、用量、账单仅见本租户 |
| 运营全链路 | admin | S01–S08 管理动作 + 审计可见 |
| 角色越权 | 多部门账号 | 页面菜单/字段/动作按 grants 裁剪，403 清理缓存重读 |
| Key 撤销即时 | tenant_admin | 创建 Key → 调用 `/v1` → 关闭 → 立即 401 |
| SSE 订阅撤销 | 有 stream 授权账号 | 撤销后既有订阅断开 |

记录：账号、环境、traceId、结果、缺陷链接 → 存入 `docs/v2/acceptance/m0/` 证据。

本目录当前为占位，后端 `TestT17` 的浏览器子项 pending A 实现。