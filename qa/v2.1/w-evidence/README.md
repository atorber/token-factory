# V2.1 W Track 证据 — V21-25 六步向导 / V21-26 窄屏差异

分支：`atorber/tf-v2.1-w`（基线 `b920e40`）。本目录为 W 分支新增证据，未修改既有
`qa/v2.1/` 报告/证据文件、未改 `docs/v2.1/` 七册与 `A-CONTRACTS`、未触碰 `data/`、
未连接真实机器/SSH/kubeconfig/凭据。

## 1. V21-25 从空中心到首笔调用（真实浏览器逐步操作，D4）

- 脚本：`qa/v2.1/w-evidence/run-w-browser.sh` / `run-w-browser.mjs`
- 环境：空库隔离 server（临时 `DATA_FILE`/`OBJECT_DIR`，**无业务预置**；仅通过真实
  授权 API 配置角色成员与授权作为访问配置）+ 真实 headless Chrome。
- 数据目录（临时，已清理）：`/tmp/tf-w-browser.*/data/state.json`
- 命令：`PORT=18320 bash qa/v2.1/w-evidence/run-w-browser.sh`
- 结果：**26/26 通过，0 失败，1 跳过（边界记录）**；`w-e2e-results.json`、
  `w-e2e-run.txt`、截图 `shots/01..17b-*.png`。
- 首笔追踪号（本轮）：`req-db865471`；路由 `line-2386cf4a` / 策略 `v1`；尝试 1 次；
  用量输入 10 / 输出 5 Token；费用 `4.00 CNY`；产能台账锁定前 0/0 → 锁定后
  10,000/2,000，剩余可售 90,000/18,000（窗口 2027-01-01 ~ 2027-02-01）。
- 覆盖步骤（全部由页面逐屏填写/点击提交，经真实 HTTP API）：
  1. 中心与工厂：`/compute/build` → 创建中心（`hz-w01`）、验证连接、创建工厂/唯一池/
     首份查询授权；保存草稿 `draft-932f039c` 并进入第 2 步。  
  2. 节点交付：计划员通过待办链接接手 → 登记 `DLV-W-001`、2 节点×8 卡验收（16 设备）。  
  3. 接管与环境：节点运维通过待办链接接手 → 2 节点接管、Agent 注册与自检通过
     （凭据仅引用别名 `cred-ref://mock-ssh`，不落库；接管读面 managed/healthy）。  
  4. 集群与分组：节点运维创建集群（ready）+ 资源组并分配 8 张空卡。  
  5. 模型与产线：产线工程师通过待办链接接手 → 配方、基线对比运行（passed）、认证
     基线、产线预热/投产（serving）、联合验收与认证产能窗口。  
  6. 服务上线：商务通过待办链接接手 → 服务绑定/探测/发布 + 路由版本；**未开通权益
     时直接首笔试调用被阻断**，确认已验收产线仍 serving 且无合同被自动创建；随后
     明确点击“创建并开通权益合同”（权益 1 项、锁定 10,000/2,000）并成功发起首笔
     测试调用；刷新后按工厂+草稿恢复第 6 步并读回首笔追踪结果；撤权后再写被阻断并
     提示待办链接移交；无授权角色打开待办链接被拒（无白屏/越权）。
- 跳过：`VP.SCROLL_360x800_BOUNDARY`（360x800 `/overview` 折叠态侧栏一屏
  `scrollHeight=694/clientHeight=694` 无需滚动，按边界实记，不虚报为已滚动）；
  内容溢出场景（360 抽屉展开组）已实测键盘 ArrowDown 滚动 `scrollTop=134` 且焦点
  保持在侧栏内，滚轮滚动 `scrollTop=187`。

## 2. V21-26 窄屏/深链/角色复测（真实 Chrome）

- 既有 D4 回归（未改 QA 脚本/报告/证据，输出重定向到本目录）：
  `TF_SHOTS=$PWD/qa/v2.1/w-evidence/shots-d4 TF_OUT=$PWD/qa/v2.1/w-evidence/d4-rerun-results.json PORT=18281 bash qa/v2.1/scripts/run-browser-d4.sh`
  → **93/93 通过**（`d4-rerun-results.json`、`d4-rerun.txt`、`shots-d4/`）：
  61/61 旧深链保留 query/hash、9/9 新入口、5 角色期望导航与无空组、企业账号仅企业
  控制台且无内部标识泄漏、planner 无权限直达被拒、产能台账兜底“不可售”。
- 口径差异结论：F 报告此前 91/93 的两个失败项（`VIEWPORT.768`、
  `VIEWPORT.360.drawer-nav`）在本次复测均为通过。根因是 F 脚本在
  `waitAppReady` 判定后固定 300/350ms、以及组展开后固定 180ms 等待，在重放 61
  深链/多角色后高负载下早于权限/导航/React 状态落盘；权限与页面本身无布局溢出。
  W 脚本对每个步骤/移交均等待目标文案/抽屉可见后再操作，并在 `App.tsx` 侧栏权限
  读取阶段渲染“正在读取权限…”占位（避免 `waitAppReady` 误判就绪），复测稳定通过。
  既有 D4 的 93/93 口径保持不变，无新增角色/导航回归（跨角色直达仅对
  `/compute/build` 待办链接放行，不改变侧栏 `v21Actions` oracle）。
- W 自测补充（`w-e2e-results.json`）：1440 `/compute/centers` bodyLen=362；
  768 `main.content` 文本 270 字符、`docW=bodyW=768` 无横向溢出；360 `/overview`
  可渲染/移动按钮可见/无横向溢出、抽屉展开点击“算力中心”跳转 `/compute/centers`
  并关闭抽屉。

## 3. 后端回归（仅功能，不跑 V21-27/perf）

- `cd backend && go build ./... && go vet ./...`：绿。
- `go test ./...`：绿（含 `internal/inventory` 新增向导草稿 6 步扩展/凭据嵌套拒绝/
  接管节点查询测试；`cmd/server` 真实路由装配通过）。
- `go test -tags=b ./acceptance/b/...`：绿。
- `go test -tags=m0|m1|m2|m3|m4|m5 ./acceptance/<t>/...`：m0–m5 全绿。
- `go test -tags=integration ./acceptance/integration/...`：绿；
  `go test -tags=v21qa ./acceptance/qa/...`：绿。
- `cd web && npm run build`：绿（`tsc -b` + vite，仅既有单包体积提示）。

## 4. 交叉接线项（回报总控 / 后续归属）

为在**空库**关闭 V21-25 端到端，本分支新增隔离集成桥 `backend/internal/v21wizard`
（仅调用各 Track 导出方法，不改 Track 模块内部），并在 `cmd/server/main.go` 装配：
1. `POST /api/v2/build-wizard/node-onboard`：调用 `fleet.Bootstrap/Heartbeat` 完成
   节点接管/Agent 注册/自检，并通过 `clusters.RegisterNode` 把 B 验收节点与设备接入
   集群节点清单（空库缺失的 B→C 接缝）。
2. `POST /api/v2/build-wizard/service-route`：登记 active M3 `RoutingProduct` +
   `SupplyBinding(line)`，使 D 服务接入可被 M3 网关路由（空库缺失的 D→M3 接缝）。
3. `POST /api/v2/build-wizard/capacity-window`：为 commission 生成但 `end` 为空的
   认证产能快照补齐有效期终点，使 E 合同激活/锁定可写入产能台账（空库缺失的
   M1→E 接缝；根因侧建议后续在 M1 commission 直接填写窗口止）。
4. `quality.New(..., quality.WithRunner(...))`：为 `wizard-baseline` 场景提供确定性
   可行点，避免空库下模拟 QA runner 场景未配置导致基线对比运行失败。
以上均为空库端到端所需的集成接线，桥接不接收/不回传凭据；如需归位到各 Track，
可替换为对应 Track 正式接口后移除本桥。
- 另发现既有 C/identity 缺口（本向导未使用，未修）：
  `POST /api/v2/node-operations` 在真实 server 下因 `fleet.RunOperation` 校验
  `operation.execute` 而任何角色角色表均无该 action，会返回
  `FORBIDDEN 发起权限已撤销`；运维任务页“发起任务”端到端需后续补 action/接线。
- 非默认工厂授权：本 E2E 在创建工厂后由管理员通过真实授权 API 给后续步骤负责人
  授予该工厂 `build.read/write` 等（访问配置）。前端 `/api/v2/me` 目前始终返回
  默认工厂上下文，非默认工厂范围的导航/权限投影（含草稿恢复）仍建议后续接线。
- 限流：向导页收集并在服务结果/草稿进度记录 RPM/TPM；首笔测试走已登录测试入口
  `/api/v1/production/try`，本流程不签发/保存 API Key（避免在向导落凭据），按
  Key 生效的网关限流路径留待企业密钥开通路径。

## 5. 改动文件

- 后端：`backend/internal/inventory/{drafts.go,types.go}`（六步草稿引用/进度与
  递归凭据字段校验、接管节点查询）、`backend/internal/inventory/wizard_drafts_test.go`、
  `backend/internal/v21wizard/wizard.go`、`backend/cmd/server/main.go`（桥接/runner 装配）。
- 前端：`web/src/v21/WizardPages.tsx`（六步向导）、`web/src/App.tsx`（compute-build
  路由、待办直达放行、侧栏权限加载占位）、`web/src/styles.css`（向导与导航占位样式）。
- 证据/脚本：`qa/v2.1/w-evidence/**`（本目录）。
