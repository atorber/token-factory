# V2.0 产品导航与界面文案整改映射清单

版本 2.0 · 2026-12-28 · 对应提交：`feat(v2/ui): final navigation, sidebar visual system and QA fixes`（本文件与 `web/src/**` 同批；并保留 236d658 的旧路由/Tab/文案兼容）。范围仅限前端 `web/src/**`、本清单与 `docs/v2/README.md` 索引；未改 `backend/**`、未读写仓库 `data/`。

## 1. 结论与范围

- 左侧导航按已确认设计的最终结构展示：**经营总览（直达，无组标题/箭头）** + **商务管理、算力与模型、生产与产能、生产调度、财务管理、系统管理** 6 个业务分组（固定顺序）；权限过滤后空组隐藏，**仅有 1 个可达菜单项的分组自动提升为同级直达菜单项**（不显示组标题/折叠箭头/不产生重复或无组名面包屑）；多入口组可折叠，默认仅展开当前所在组、当前组自动展开。
- 企业控制台独立导航（仅企业/租户角色）：**企业控制台**（商品市场、我的订单、API Key 管理、用量与账户、账单与结算）；企业/租户角色不展示工厂内部组，内部角色不展示企业控制台。
- 收录并映射 **61 个路由**（旧 23 页含 `ops-flow` + 身份 5 页 + M1 4 页 + M2 11 页 + M3 13 页 + M4 5 页；其中 7 个为企业控制台路由）。工厂内部 **23 个入口 / 53 个标签页**，企业控制台 **5 个入口 / 7 个标签页**（多 Tab 合并入口 18 个、单页入口 10 个），另演示帮助入口 1 个（`ops-flow`）。所有旧路由 ID 继续作为页面挂载键；旧路径 `/{旧路由ID}` 访问/刷新时重定向到新入口对应 Tab 的规范路径，保留查询参数与 `hash`。
- 权限模型与字段边界未放宽：沿用 `identityActions/m1Actions/m2Actions/m3Actions/m4Actions/enterpriseActions/actionReadable/factoryAccess` 与 `MoneyCell/GuardedAmount/canSeeFinance` 等守卫，并与后端 handlers/legacy policy 实际所需动作逐项对齐（见 §6.2）；合并入口的每个 Tab 单独按原路由动作过滤，入口仅在任一 Tab 可达时渲染，空分组不渲染；全局 403 仅对主数据 GET 触发整页无权限，可选/背景请求 403 本地降级。
- 流程演示从左侧主菜单迁至**演示环境顶栏帮助入口 → 流程演示**（个人中心亦有入口）；旧 `ops-flow` 路由兼容跳转 `/help/flow`；非演示环境不渲染任何流程演示 chrome/标签/按钮/帮助入口，直接无权限提示。实际业务标识（如算力「交付批次」、`交付验收`、`联合验收`、`验收投产`、`批量任务`、`模拟数据/只读模拟/只读模拟/回放`、`冻结金额`（财务））保留。

## 2. 新导航结构

### 2.1 工厂内部最终 7 组（固定顺序；经营总览直达）

| 顺序 | 分组 | 入口 | 入口标签页（Tabs） | 视觉/折叠规则 |
|---|---|---|---|---|
| 1 | —（直达） | 经营总览 | 经营总览 | 直达菜单项，无组标题/箭头；面包屑仅“经营总览” |
| 2 | 商务管理 | 客户与商机 | 客户 / 商机 / 需求 / 企业客户 | 多入口可折叠；子项无图标、统一缩进 |
| 2 | 商务管理 | 报价与合同 | 报价 / 合同与开通 / 项目与权益 | 同上 |
| 2 | 商务管理 | 商品管理 | 商品管理 / 套餐与额度 / 商品套餐 | 同上 |
| 2 | 商务管理 | 价格与折扣 | 价格基础 / 定价管理 / 价格发布 / 折扣授权 | 同上 |
| 3 | 算力与模型 | 算力资源 | 集群与资源池 / 节点监控 | 多入口可折叠 |
| 3 | 算力与模型 | 算力供应 | 供应与试租 | 同上 |
| 3 | 算力与模型 | 模型仓库 | 模型仓库 / 模型评测 | 同上 |
| 3 | 算力与模型 | 配方与评测 | 配方与评测 | 同上 |
| 4 | 生产与产能 | 产线管理 | 产线管理 / 模型部署 / 推理服务 Endpoint | 多入口可折叠 |
| 4 | 生产与产能 | 生产计划 | 生产计划 / 缓存压力测试 | 同上 |
| 4 | 生产与产能 | 产能台账 | 产能台账 / 产能锁定 / 容量管理 / 产能总览 | 同上 |
| 5 | 生产调度 | 在线生产 | 在线 Token 生产 / 请求追踪 | 多入口可折叠 |
| 5 | 生产调度 | 批量任务 | 批量任务 / 批量 Token 生产 | 同上 |
| 5 | 生产调度 | 智能调度 | 智能调度 / 策略版本 / 路由回放 | 同上 |
| 6 | 财务管理 | 用量与费用 | 用量查询 / 费用明细 / 导出 | 多入口可折叠 |
| 6 | 财务管理 | 账户管理 | 账户 | 同上 |
| 6 | 财务管理 | 账单结算 | 账单与保底月结 / 对账差异 / 底座/渠道对账 | 同上 |
| 6 | 财务管理 | 成本核算 | 成本导入与分摊 | 同上 |
| 6 | 财务管理 | 利润分析 | 利润与多维下钻 | 同上 |
| 7 | 系统管理 | 组织与权限 | 工厂 / 部门 / 人员 / 角色与授权 | 多入口可折叠 |
| 7 | 系统管理 | 告警中心 | 告警中心 | 同上 |
| 7 | 系统管理 | 审计日志 | 授权审计 / 运营审计 | 同上 |

### 2.2 企业控制台（企业/租户角色独立展示）

| 入口 | 入口标签页（Tabs） |
|---|---|
| 商品市场 | 商品市场 |
| 我的订单 | 我的订单 |
| API Key 管理 | API Key 管理 |
| 用量与账户 | 用量分析 / 企业账户/用量 |
| 账单与结算 | 账单与充值 / 企业月结账单 |

### 2.3 演示环境帮助入口

| 入口 | 可见条件 | 路由 | 旧路由兼容 |
|---|---|---|---|
| 顶栏帮助图标/个人中心 → 流程演示 | 仅演示环境（`/healthz` 返回 `demo:true`）渲染帮助按钮与“流程演示”入口 | `/help/flow`（渲染原 `OpsFlowPage` 与演示 Tab，移除 S01–S08、SOW 等开发期话术） | `/ops-flow` → `/help/flow`（演示环境）；非演示环境该路由渲染无权限提示，**不渲染流程演示标签栏/返回按钮/帮助入口/流程按钮** |

## 3. 旧路由 → 新分组 / 入口 / 标签页 / 重定向路径（61 条逐条）

说明：规范路径也是刷新/深链路径；`旧路径` 列即 `/{旧路由ID}`，启动或 `popstate` 时 `history.replaceState` 重定向到规范路径并保留 `?query` 与 `#hash`。括号中为合并/保留说明。

### 3.1 经营总览直达与演示帮助（2 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| ops-overview | 运营总览 | —（直达） | 经营总览 | 经营总览 | `/ops-overview` → `/overview` | 直达菜单项（无组标题/箭头）；页面标题/菜单统一为“经营总览”；移除页内“闭环流程演示”按钮（改由帮助入口） |
| ops-flow | 闭环流程演示 | 帮助（演示环境） | 流程演示 | 流程演示 | `/ops-flow` → `/help/flow` | 迁出左侧菜单到演示帮助；演示环境保留原 `OpsFlowPage` 与 10 步流程/重置进度；非演示环境不渲染任何流程 chrome |

### 3.2 商务管理 · 客户与销售（7 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| m2-customer | 客户 | 商务管理 | 客户与商机 | 客户 | `/m2-customer` → `/customers/clients` | 新旧客户合并到单入口 Tab |
| m2-opportunity | 商机 | 商务管理 | 客户与商机 | 商机 | `/m2-opportunity` → `/customers/opportunities` | 合并 Tab；去除 P01 收集编号话术 |
| m2-requirement | 需求录入与标准化 | 商务管理 | 客户与商机 | 需求 | `/m2-requirement` → `/customers/requirements` | 合并 Tab；保留三规格标准化与模拟预览 |
| ops-tenant | 企业客户管理 | 商务管理 | 客户与商机 | 企业客户 | `/ops-tenant` → `/customers/enterprises` | 旧企业客户管理并入客户入口 Tab（仍仅平台运营可见） |
| m2-quote | 报价模拟与草稿 | 商务管理 | 报价与合同 | 报价 | `/m2-quote` → `/sales/quotes` | 与合同/项目同一入口，保留三情景模拟 |
| m2-contract | 合同与开通 | 商务管理 | 报价与合同 | 合同与开通 | `/m2-contract` → `/sales/contracts` | 合并 Tab；保留版本/签署/开通/续约/变更/终止 |
| m2-project | 项目与权益 | 商务管理 | 报价与合同 | 项目与权益 | `/m2-project` → `/sales/projects` | 合并 Tab；保留权益/额度查看 |

### 3.3 商务管理 · 商品与定价（7 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| goods-list | Token 商品管理 | 商务管理 | 商品管理 | 商品管理 | `/goods-list` → `/catalog/products` | 入口主 Tab，保留旧商品 CRUD/上下架 |
| m3-package | 套餐管理 | 商务管理 | 商品管理 | 套餐与额度 | `/m3-package` → `/catalog/packages` | 合并 Tab；页面标题同步“套餐与额度”，保留套餐创建与额度查询 |
| goods-package | 套餐管理 | 商务管理 | 商品管理 | 商品套餐 | `/goods-package` → `/catalog/product-packages` | 与 m3-package 重名但功能不同（旧用量包），改名“商品套餐”Tab 保留 |
| m2-price | 价格基础 | 商务管理 | 价格与折扣 | 价格基础 | `/m2-price` → `/pricing/bases` | 合并 Tab；保留规则版本创建 |
| goods-price | 定价管理 | 商务管理 | 价格与折扣 | 定价管理 | `/goods-price` → `/pricing/management` | 合并 Tab；保留标准/阶梯/合同价与毛利测算 |
| m3-price-publish | 价格发布 | 商务管理 | 价格与折扣 | 价格发布 | `/m3-price-publish` → `/pricing/publish` | 合并 Tab；保留定时发布/冲突空档/回滚 |
| m3-discount | 折扣授权 | 商务管理 | 价格与折扣 | 折扣授权 | `/m3-discount` → `/pricing/discounts` | 合并 Tab；保留授权留痕与越权拒绝 |

### 3.4 算力与模型 · 算力资源与算力供应（3 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| res-cluster | 集群与资源池 | 算力与模型 | 算力资源 | 集群与资源池 | `/res-cluster` → `/compute/cluster` | 与节点监控同入口；保留集群/资源池/适配器内部 Tab |
| res-node | 节点监控 | 算力与模型 | 算力资源 | 节点监控 | `/res-node` → `/compute/nodes` | 合并 Tab；保留隔离/恢复 |
| m1-supply | 供应与试租 | 算力与模型 | 算力供应 | 供应与试租 | `/m1-supply` → `/supply/supply` | 单页入口；保留报价/需求/交付与费用内部 Tab 及真实「交付批次/交付验收」标识 |

### 3.5 算力与模型 · 模型与质量（3 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| model-list | 模型仓库 | 算力与模型 | 模型仓库 | 模型仓库 | `/model-list` → `/models/repository` | 与模型评测同入口；保留模型/Tokenizer/生命周期内部 Tab |
| model-eval | 模型评测 | 算力与模型 | 模型仓库 | 模型评测 | `/model-eval` → `/models/evaluation` | 合并 Tab；保留性能/质量评测 |
| m1-quality | 配方与 QA 基线 | 算力与模型 | 配方与评测 | 配方与评测 | `/m1-quality` → `/quality/quality` | 单页入口；保留配方版本/测试运行/基线矩阵内部 Tab；去除“契约冻结项”话术 |

### 3.6 生产与产能 · 产线管理（3 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| m1-line | 产线管理 | 生产与产能 | 产线管理 | 产线管理 | `/m1-line` → `/production-line/lines` | 入口主 Tab；保留建设向导/列表/详情/扩缩容/验收投产/运维 |
| model-deploy | 模型部署 | 生产与产能 | 产线管理 | 模型部署 | `/model-deploy` → `/production-line/deploy` | 旧模型部署并入产线入口 Tab，保留原功能 |
| model-endpoint | 推理服务 Endpoint | 生产与产能 | 产线管理 | 推理服务 Endpoint | `/model-endpoint` → `/production-line/endpoints` | 合并 Tab；保留端点/上游配置/协议开放接口/在线测试 |

### 3.7 生产与产能 · 计划与产能（6 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| m2-plan | 生产计划 | 生产与产能 | 生产计划 | 生产计划 | `/m2-plan` → `/planning/plans` | 与缓存压力测试同入口；保留计划/模拟/供需表内部 Tab |
| m2-lowhit | 低命中压力 | 生产与产能 | 生产计划 | 缓存压力测试 | `/m2-lowhit` → `/planning/cache-stress` | **改名“缓存压力测试”**；页面标题/空态/提示/Toast 同步；保留计算/偏差记录功能 |
| m2-capacity | 产能台账（按线/时窗） | 生产与产能 | 产能台账 | 产能台账 | `/m2-capacity` → `/capacity/ledger` | 产能入口主 Tab；保留台账/维护窗口 |
| m2-reservation | 产能锁定 | 生产与产能 | 产能台账 | 产能锁定 | `/m2-reservation` → `/capacity/locks` | 合并 Tab；保留列表/详情/分片/移动/释放 |
| m1-capacity | 容量管理 | 生产与产能 | 产能台账 | 容量管理 | `/m1-capacity` → `/capacity/snapshot` | 合并 Tab；保留容量快照、联合瓶颈、模拟数据标签 |
| prod-capacity | 产能管理 | 生产与产能 | 产能台账 | 产能总览 | `/prod-capacity` → `/capacity/overview` | 旧产能页并入第 4 个 Tab，改名“产能总览”避免重名；保留旧生产能力展示 |

### 3.8 生产调度（7 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| prod-realtime | 在线 Token 生产 | 生产调度 | 在线生产 | 在线 Token 生产 | `/prod-realtime` → `/dispatch/realtime` | 与请求追踪同入口；保留实时在线调用/用量冲正 |
| m3-trace | 请求追踪 | 生产调度 | 在线生产 | 请求追踪 | `/m3-trace` → `/dispatch/trace` | 合并 Tab；保留请求 ID 追踪/尝试/成本授权展示 |
| m3-batch | 批量任务 | 生产调度 | 批量任务 | 批量任务 | `/m3-batch` → `/dispatch/batch-tasks` | 入口主 Tab；保留提交/重试失败行/取消余行/结果下载 |
| prod-batch | 批量 Token 生产 | 生产调度 | 批量任务 | 批量 Token 生产 | `/prod-batch` → `/dispatch/batch-legacy` | 旧批量生产并入批量任务入口 Tab；保留原 JSONL 批处理界面 |
| prod-route | 智能调度 | 生产调度 | 智能调度 | 智能调度 | `/prod-route` → `/dispatch/routing` | 入口主 Tab；保留三级调度/商品路由展示 |
| m3-policy | 策略版本 | 生产调度 | 智能调度 | 策略版本 | `/m3-policy` → `/dispatch/policies` | 合并 Tab；保留发布/摘要/权重/熔断/回滚 |
| m3-replay | 路由回放 | 生产调度 | 智能调度 | 路由回放 | `/m3-replay` → `/dispatch/replay` | 合并 Tab；保留脱敏样本隔离回放/对比 |

### 3.9 财务管理 · 计量与结算（7 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| m3-usage | 用量查询 | 财务管理 | 用量与费用 | 用量查询 | `/m3-usage` → `/settlement/usage` | 入口主 Tab；保留实测/估计/待核对挂账 |
| m3-charge | 费用行 | 财务管理 | 用量与费用 | 费用明细 | `/m3-charge` → `/settlement/fees` | **改名“费用明细”**；页面标题/查询标题/空态/导出选项/企业入口文案同步；保留冲正/尾差 |
| m3-export | 导出 | 财务管理 | 用量与费用 | 导出 | `/m3-export` → `/settlement/export` | 合并 Tab；保留用量/费用/账本导出（无密钥与正文） |
| m3-account | 账户 | 财务管理 | 账户管理 | 账户 | `/m3-account` → `/settlement/accounts` | 单页入口；保留三渠道账户与账本流水 |
| m4-bill | 账单与保底月结 | 财务管理 | 账单结算 | 账单与保底月结 | `/m4-bill` → `/settlement/bills` | 账单入口主 Tab；保留账单/关账/调整/核销/开票 |
| m3-reconcile | 对账差异 | 财务管理 | 账单结算 | 对账差异 | `/m3-reconcile` → `/settlement/reconciliation` | 合并 Tab；保留三渠道对账差异/内部抵消 |
| m4-reconcile | 底座/渠道对账 | 财务管理 | 账单结算 | 底座/渠道对账 | `/m4-reconcile` → `/settlement/cost-reconciliation` | 合并 Tab；保留底座费用对账/差异项/发起对账 |

### 3.10 财务管理 · 成本与利润（2 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| m4-cost | 成本导入与分摊 | 财务管理 | 成本核算 | 成本导入与分摊 | `/m4-cost` → `/cost/cost` | 单页入口；保留费用导入/成本期间/分摊/关账 |
| m4-profit | 利润与多维下钻 | 财务管理 | 利润分析 | 利润与多维下钻 | `/m4-profit` → `/profit/profit` | 单页入口；保留利润视图/多维下钻/缓存偏差 |

### 3.11 系统管理（7 条）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| identity-factory | 工厂 | 系统管理 | 组织与权限 | 工厂 | `/identity-factory` → `/system/factory` | 组织入口主 Tab；保留工厂与身份上下文 |
| identity-departments | 部门 | 系统管理 | 组织与权限 | 部门 | `/identity-departments` → `/system/departments` | 合并 Tab；保留部门管理 |
| identity-members | 人员 | 系统管理 | 组织与权限 | 人员 | `/identity-members` → `/system/members` | 合并 Tab；保留成员关系 |
| identity-roles | 角色与授权 | 系统管理 | 组织与权限 | 角色与授权 | `/identity-roles` → `/system/roles` | 合并 Tab；保留授权预览/新增/撤销 |
| identity-audit | 审计日志 | 系统管理 | 审计日志 | 授权审计 | `/identity-audit` → `/system/audit` | 新旧两个审计页合并；身份/授权审计为主 Tab，保留变更前后值/traceId |
| ops-audit | 审计日志 | 系统管理 | 审计日志 | 运营审计 | `/ops-audit` → `/system/audit/ops` | 合并 Tab；保留运营操作审计/详情抽屉 |
| ops-alert | 告警中心 | 系统管理 | 告警中心 | 告警中心 | `/ops-alert` → `/system/alerts` | 单页入口；保留确认/全部确认/去处置 |

### 3.12 企业控制台（7 条，仅企业/租户角色）

| 旧路由 ID | 旧页面/标签 | 新分组 | 新入口 | 新标签页 | 旧路径 → 规范路径 | 决策/保留差异 |
|---|---|---|---|---|---|---|
| ent-market | 商品市场 | 企业控制台 | 商品市场 | 商品市场 | `/ent-market` → `/console/market` | 入口主 Tab；保留商品浏览/对比/采购/额度包 |
| ent-order | 我的订单 | 企业控制台 | 我的订单 | 我的订单 | `/ent-order` → `/console/orders` | 单页入口；保留订单支付/取消/续费/详情 |
| ent-key | API Key 管理 | 企业控制台 | API Key 管理 | API Key 管理 | `/ent-key` → `/console/keys` | 单页入口；保留密钥创建/重置/启停/白名单/API 文档 |
| ent-usage | 用量分析 | 企业控制台 | 用量与账户 | 用量分析 | `/ent-usage` → `/console/usage` | 与 m3-ent-account 合并入口；保留多维用量/预算/额度 |
| m3-ent-account | 企业控制台（账户/用量/费用） | 企业控制台 | 用量与账户 | 企业账户/用量 | `/m3-ent-account` → `/console/account-usage` | 合并 Tab；页面标题改“企业账户与用量”，保留账户/用量/费用/对账入口与服务支持 |
| ent-bill | 账单与充值 | 企业控制台 | 账单与结算 | 账单与充值 | `/ent-bill` → `/console/bills` | 与月结账单合并入口；保留账单/费用明细/三方对账/发票/流水/充值 |
| m4-ent-bill | 企业月结账单视图 | 企业控制台 | 账单与结算 | 企业月结账单 | `/m4-ent-bill` → `/console/monthly-bills` | 合并 Tab；标题改“企业月结账单”，保留保底进度/应付/支付/开票/调整明细（不展示内部机型成本） |

合计：**61 条旧路由**全部有明确分组、入口、标签页与规范路径；其中 **7 个**企业控制台路由独立展示、**1 个**（`ops-flow`）迁到演示帮助。

## 4. 合并 / 拆分决策

| 决策 | 旧路由/页面 | 新归属与理由 |
|---|---|---|
| 合并 | m2-customer / m2-opportunity / m2-requirement / ops-tenant | 商务管理 · 客户与商机同一入口，4 个 Tab 承接差异功能（客户主数据、商机要素、需求标准化、企业客户准入）；不丢任一功能 |
| 合并 | m2-quote / m2-contract / m2-project | 商务管理 · 报价与合同同一入口（报价→合同开通→项目权益），保持字段/动作权限独立过滤 |
| 合并 | goods-list / m3-package / goods-package | 商务管理 · 商品管理同一入口；m3-package（套餐与额度）与 goods-package（商品套餐）保留为两个 Tab，避免重名且功能不丢失 |
| 合并 | m2-price / goods-price / m3-price-publish / m3-discount | 商务管理 · 价格与折扣同一入口，4 个 Tab 保留完整定价能力 |
| 合并 | res-cluster / res-node | 算力与模型 · 算力资源同一入口（集群/资源池、节点监控） |
| 合并 | model-list / model-eval | 算力与模型 · 模型仓库入口，2 个 Tab 保留 |
| 合并 | m1-line / model-deploy / model-endpoint | 生产与产能 · 产线管理入口，3 个 Tab 保留 |
| 合并 | m2-plan / m2-lowhit | 生产与产能 · 生产计划入口；低命中压力改名“缓存压力测试” |
| 合并 | m2-capacity / m2-reservation / m1-capacity / prod-capacity | 生产与产能 · 产能台账入口，4 个 Tab；旧 prod-capacity 标签改“产能总览”避免重名 |
| 合并 | prod-realtime / m3-trace | 在线生产与请求追踪同一入口 |
| 合并 | m3-batch / prod-batch | 新批量任务与旧批量 Token 生产同一入口（批量任务主 Tab + 批量 Token 生产 Tab） |
| 合并 | prod-route / m3-policy / m3-replay | 智能调度、策略版本、路由回放合并为调度入口 3 个 Tab |
| 合并 | m3-usage / m3-charge / m3-export | 财务管理 · 用量与费用入口 3 个 Tab；费用行改名“费用明细” |
| 合并 | m4-bill / m3-reconcile / m4-reconcile | 财务管理 · 账单结算入口 3 个 Tab，按权限分别控制账单/渠道对账/底座对账 |
| 合并 | identity-factory / identity-departments / identity-members / identity-roles | 系统管理 · 组织与权限入口 4 个 Tab，保留各自动作权限（factory.read / department.manage / member.manage / grant.manage） |
| 合并 | identity-audit / ops-audit | 系统管理 · 审计日志入口双 Tab（授权审计 / 运营审计），权限分别为 identity `audit.read` 与 isOps，入口任一可达即展示 |
| 合并 | ent-usage / m3-ent-account | 企业控制台“用量与账户”入口双 Tab |
| 合并 | ent-bill / m4-ent-bill | 企业控制台“账单与结算”入口双 Tab |
| 拆分/保留独立 Tab | 所有原页面内部 Tab（如供应报价/需求/交付、配方/测试/基线、商品/套餐、定价版本历史、账单详情等） | 原页面组件与内部交互不重写，作为入口内对应页面组件原样挂载，内部 Tab 保持不变 |
| 保留单页 | ops-overview、m1-supply、m1-quality、m3-account、m4-cost、m4-profit、ent-market、ent-order、ent-key、ops-alert 等 | 无新旧重叠业务，直接作为单 Tab 入口 |
| 迁出 | ops-flow | 流程演示迁至演示环境帮助入口，旧路由兼容跳转 `/help/flow` |

## 5. 术语表与全局清理清单

### 5.1 术语/标签对照（旧 → 新）

| 旧文案/术语 | 新文案/术语 | 覆盖位置 |
|---|---|---|
| 费用行（菜单/页面标题/查询标题/空态/导出选项/企业入口） | 费用明细 | `nav.ts`、`m3/SettlementPages.tsx`、`m3/EnterprisePages.tsx`、`m3/common.tsx` 注释与导出选项 |
| 低命中压力（菜单/标题/Toast/空态） | 缓存压力测试 | `nav.ts`、`m2/PlanningPages.tsx` |
| 生产批次 M1 / 经营批次 M2 / 交付批次 M3 · xxx / 核算批次 M4 · xxx | 去除分组后缀与批次名；改为 7 个最终业务分组（经营概览…系统管理） | `nav.ts`、`App.tsx` 面包屑/导航、`m1~m4/index.ts` 注释 |
| M0–M5 编号、M1/M2/M3/M4 徽章（🟦/bd） | 全部移除徽章与编号；页面内开发批次说明移除 | `nav.ts`、`App.tsx`、各页面 `M*Head` 描述 |
| S01 算力资源接入系统 / S02 模型工厂 / S03 核心 / S04 商品化基础 / S06 / S07 / S08 安全审计 | 删除编号前缀，改写业务描述 | `pages/ComputeModelPages.tsx`、`ProdCatalogPages.tsx`、`EnterprisePages.tsx`、`OpsPages.tsx`、`nav.ts` FLOW |
| P01 收集项 / T01 标准化规则 / T08 命中偏差 / T11 未知用量挂账 / T18 定时发布 / R6 §3.2.1 / T11·T13·T19·R5 | 删除测试/契约编号，改为业务文案（需求要素、命中偏差、未知用量挂账、定时发布等） | `m2/CustomerSalesPages.tsx`、`m2/PlanningPages.tsx`、`m3/*`、`m4/*` |
| 契约冻结项 / 契约约定 / 冻结面 / grants / role_grant / admin 无隐式财务权 / 越权折扣 | 改为“必填校验项/默认规则/按授权展示/超出授权范围的折扣”等业务表述；权限动作标识（如 `customer.read`）仅保留在系统管理授权维护表格真实数据中 | `m1/QualityPages.tsx`、`m3/RoutingPages.tsx`、`m3/PricingPages.tsx`、`m3/SettlementPages.tsx`、`m3/common.tsx`、`m4/*`、`identity/IdentityPages.tsx` |
| 后端未接线 / 端点未接线 / 不伪造 / 不伪造数据 | 改为“暂未接入/暂无数据/可稍后重试或调整筛选条件” | `m2/*`、`m3/*`、`m4/*` |
| 闭环流程演示 / 业务闭环 / 闭环引导 / 业务闭环流程演示 | 迁到演示帮助“流程演示”；顶栏移除“闭环引导”与 flowbar | `App.tsx`、`pages/OpsPages.tsx`、`nav.ts` |
| 真实 Go 后端 / Go 后端已连接 · SSE 实时 / SSE 已暂停/重连中 / 暂停 SSE / 开启 SSE | 改为“实时数据已连接 / 实时连接已暂停，重连中 / 暂停实时更新 / 开启实时更新”等业务文案 | `App.tsx` 顶栏与侧栏底部 |
| 切换真实 JWT 演示身份 / 已切换真实 JWT 会话 | 改为“切换演示身份 / 已切换演示身份” | `App.tsx` |
| 重置测试数据 / 平台内存与持久化快照已重置为初始基线 | 改为“重置演示数据 / 演示数据已重置为初始状态” | `App.tsx` |
| 正在连接 Token 工厂 Go 服务… | 正在连接平台服务… | `App.tsx` 登录前加载 |
| Mock 算力底座 / 内置 Mock 模拟 / Mock 模拟 | 模拟算力底座 / 内置模拟 / 模拟模式 | `pages/ComputeModelPages.tsx`、`ProdCatalogPages.tsx` |
| 幂等计量与账务入账 / 幂等 Usage / 幂等 UsageEvent / 幂等 usageKey/businessKey | 保留业务含义但文案改为计量入账、用量记录、同一请求重放不重复扣费等；技术字段名仍可在数据表中展示 | `ProdCatalogPages.tsx`、`EnterprisePages.tsx`、`m3/EnterprisePages.tsx` |
| 实时对账中心 desc=自动比对 Gateway 请求日志、幂等 UsageEvent 与计费明细 | 自动比对推理网关请求日志、用量记录与计费明细 | `pages/EnterprisePages.tsx` |
| 企业控制台（账户/用量/费用） | 企业账户与用量 | `m3/EnterprisePages.tsx`、`nav.ts` |
| 企业月结账单视图（企业财务角色） | 企业月结账单（页面标题）/ 企业月结账单 Tab | `m4/EnterpriseConsolePages.tsx`、`nav.ts` |
| 套餐管理（m3） | 套餐与额度（保留 goods-package 为“商品套餐”） | `m3/PricingPages.tsx`、`nav.ts` |
| 供应与试租（入口） | 算力供应（页内 Tab 仍为“供应与试租”） | `nav.ts` |
| 配方与 QA（入口/页标题） | 配方与评测 | `nav.ts`、`m1/QualityPages.tsx` |
| 产能管理（入口） | 产能台账 | `nav.ts` |
| 账单与对账（入口） | 账单结算 | `nav.ts`、`m4/CostProfitPages.tsx` 文案 |
| 成本导入与分摊（入口） / 利润与多维下钻（入口） | 成本核算 / 利润分析（页内 Tab 名称保留） | `nav.ts`、`m4/CostProfitPages.tsx` |
| 产能管理（旧 prod-capacity） | 产能总览（新入口“产能管理”下 Tab） | `nav.ts` |
| 固定成交价（contractFixed） / 缺口 shortfall / 输入输出比 | 去除括号内英文契约字段名，保留业务中文（固定成交价、缺口） | `m2/CustomerSalesPages.tsx`、`m2/common.tsx` |
| 成本导入/成本期间/分摊（sourceId 去重, deduplicated, provisional, abnormal, internalEliminated, totals, unallocated, drill.cacheDeviations） | 改为单据号去重、暂估/未知不填零、内部收入抵消、守恒核对、未归属/未分配、缓存偏差等业务文案 | `m4/CostProfitPages.tsx`、`m4/ReconciliationPages.tsx`、`m4/SettlementBillPages.tsx` |
| 账单明细 itemKey / refLineId / offset / billPeriodId / businessKey 等表格标题 | 改为明细键、引用原行、核销记录、出账周期等；字段键仍作为数据展示（mono 列） | `m4/SettlementBillPages.tsx`、`m4/ReconciliationPages.tsx` |

### 5.2 全局清理范围（逐文件）

- `web/src/nav.ts`：重写导航注册表（最终 7 组固定顺序、经营总览直达、企业控制台独立、Tabs、旧路由/规范路径映射、流程演示 FLOW 去除 S01–S08/内部术语）；无任何 M/S 编号徽章；图标改为单色语义名（由 `components/Icon.tsx` 渲染内联 SVG）。
- `web/src/App.tsx`：分组可折叠（`button` + `aria-expanded/aria-controls`，当前组自动展开，空组不渲染）；合并入口 Tabs 与面包屑（组/入口/Tab）；路径路由（`pushState/popstate/replaceState`，旧路径重定向保留 query/hash）；角色落首页；演示帮助入口；SSE 文案/连接状态/登录加载/重置数据/身份切换文案清理；移除 flowbar/闭环引导。
- `web/src/pages/OpsPages.tsx`：经营总览移除“闭环流程演示”入口按钮；流程演示页改名为帮助内“流程演示”，删除 SOW 第十八章/七大架构约束与 S06/S07/S08 标题；审计描述去编号。
- `web/src/pages/ComputeModelPages.tsx`：S01/S02 标题改业务描述；Mock 文案改“模拟”；方案/接口描述保留真实 OpenAI 兼容协议。
- `web/src/pages/ProdCatalogPages.tsx`：S03/S04 标题、实时计量/模拟底座/SSE 文案清理。
- `web/src/pages/EnterprisePages.tsx`：S06 注释清理；三口径/对账/Usage/Gateway/哈希说明业务化。
- `web/src/identity/IdentityPages.tsx`：工厂/角色/审计页描述去除 M0 与 role_grant/接口路径话术；授权数据列保留动作名（真实权限数据）。
- `web/src/m1/**`：页面描述去掉 API/权限后缀；“契约冻结项”改“压测必填参数”；“M1 子集”改基础口径；保留真实「交付批次/交付验收/联合验收/验收投产/试租」标识与模拟数据标签。
- `web/src/m2/**`：客户/商机/需求/报价/合同/项目/计划/产能描述去掉 API/权限/编号；低命中压力全部改缓存压力测试；M2 批次注释清理；保留模拟/只读模拟标签。
- `web/src/m3/**`：费用行全部改费用明细；页面描述去掉 GET 接口/权限/编号；企业页去 M3/M4 边界与“不伪造”；Pricing 去 T18/越权审批话术；路由/批量回放去测试编号/契约话术；common 的 M4 边界提示、审批/财务权提示业务化。
- `web/src/m4/**`：账单/对账/成本/利润/企业月结描述去除 M4/M4-C/接口/契约字段名话术；空态“后端未接线/不伪造”清理；保留财务金额显示授权守卫（默认隐藏 + “显示金额”开关）。
- `web/src/styles.css`：新增可折叠分组 header、聚焦可见样式、帮助下拉、窄屏（≤900px）抽屉导航/遮罩与移动端布局；保留原视觉风格与组件。
- 说明：组件/函数内部标识符（如 `M1Tag`、`M1Head`、`M2Head`、`M3Status`、`M4Head`、`useM1Write`）未重命名以避免跨文件大范围重写；它们不出现在界面文案中。

## 6. 兼容 / 授权 / 字段边界

1. **旧路由兼容**：61 条旧路径 `/{旧路由ID}` 在启动、刷新、直接深链、浏览器前进/后退（`popstate`）时均可解析；命中后重定向到对应规范 Tab 路径并保留 `?query`/`#hash`；未命中路径不扩权，按“当前权限无法访问此页面”展示。
2. **参数/详情/刷新保持**：查询参数在旧→新重定向中保留（冒烟验证 `/m3-charge?requestId=nav-smoke&x=1` → `/settlement/fees?requestId=nav-smoke&x=1`）；刷新规范路径 `/settlement/fees` 保持页面与 Tab；页面内详情仍是原组件状态/抽屉，不丢功能。
3. **面包屑**：显示 `分组 / 入口 / 标签页`（多 Tab 入口）或 `分组 / 入口`（单 Tab），流程演示显示 `帮助 / 流程演示`。
4. **角色与首页**：
   - 演示环境 `platform_admin` 自动登录后落 `/overview`；企业角色（`tid` 或 `enterprise_admin/developer/tenant_admin/tenant_finance`）仅渲染“企业控制台”并落首个可达入口（如 `/console/market`）；内部角色（如 finance/planner）落其首个可达 Tab（冒烟实测 finance → `/sales/contracts`，planner → `/customers/requirements`），无任何可达菜单时显示既有提示。
   - 无权限显式深链（如 admin 访问 `/m2-customer`）：保留既有“当前权限无法访问此页面”提示，不自动跳转绕过。
5. **权限不变**：入口/Tab 可见性仍由原 `identityActions/m1Actions/m2Actions/m3Actions/m4Actions/actionReadable/factoryAccess` 判定，无新增 action、无放宽；合并入口只显示当前用户可达的 Tab（例如 finance 的“用量与费用”显示 3 个 Tab；admin 无 `billing.read` 时不显示费用明细 Tab）。企业控制台对内部非运营角色直接深链也拒绝（不扩权/不泄露）。
6. **字段白名单/敏感字段**：金额/成本/利润仍通过 `MoneyCell`、`GuardedAmount`、`canSeeFinance`、`显示金额（已获财务分授）` 默认隐藏控制；请求追踪/用量/账单/对账字段按后端返回与既有前端守卫展示，未因合并新增字段或放宽导出。

## 7. 验证记录（236d658 阶段记录；最终复验见 §9）

### 7.1 构建

```bash
cd web && npm run build
# tsc -b && vite build：PASS（70 modules，dist/assets JS 671.62KB / gzip 172.81KB；chunk 体积 warning 为既有）
```

复用了现有 `web/node_modules`，未执行 `npm install` 变更锁定依赖；未改写 `backend/**` 或 `data/`。

### 7.2 真实浏览器冒烟（临时 DATA_DIR + 临时二进制）

启动（未读写仓库 `data/`）：

```bash
cd backend && go build -o /tmp/tf-nav-smoke-bin/token-factory ./cmd/server
rm -rf /tmp/tf-nav-smoke-data && mkdir -p /tmp/tf-nav-smoke-data
DATA_FILE=/tmp/tf-nav-smoke-data/state.json OBJECT_DIR=/tmp/tf-nav-smoke-data/objects \
  WEB_DIST_DIR=$PWD/../web/dist PORT=18181 APP_ENV=development ENABLE_DEMO=true \
  /tmp/tf-nav-smoke-bin/token-factory &
```

使用临时 CDP 脚本（未修改 QA 脚本，复用 `web/tests/browser/cdp.mjs` 的 headless Chrome 驱动，临时用户/授权只写入临时库）执行 **30 项断言，30/30 PASS**：

- admin 自动登录落 `/overview`；最终 6 个多入口组按固定顺序渲染（经营总览为直达项）；导航/经营总览无 M0–M5/S01–S08/批次/契约/闭环/费用行/低命中压力等开发期文案；
- 分组折叠/展开（含键盘 Space 激活 `button` 与 `aria-expanded`）、空分组不渲染；窄屏 390px 无横向溢出且抽屉导航可打开；
- `/ops-flow` → `/help/flow`，流程演示不在主菜单，仅演示帮助菜单项可见；面包屑 `帮助 / 流程演示`；
- `/m3-charge?requestId=nav-smoke&x=1` → `/settlement/fees?requestId=nav-smoke&x=1`，finance 下渲染“费用明细”，用量与费用入口 Tabs 为 `用量查询/费用明细/导出`，切换 Tab 更新 URL 与页面；
- `/m4-bill` → `/settlement/bills`，账单与对账入口 3 个 Tab，财务金额显示开关存在；内部非运营角色直接深链企业控制台被拒绝；
- planner 落有权页面，`/m2-lowhit` → `/planning/cache-stress`（页面显示“缓存压力测试”），`/m1-supply` → `/supply/supply` 且保留真实「交付批次」；
- 企业视角切换后仅“企业控制台”一组，隐藏工厂内部组，落 `/console/market`；`/ent-bill` → `/console/bills` 合并 Tab；
- **全部 61 条旧路由** 经 `pushState + popstate` 验证均重定向到规范 Tab 路径；分组别名 `/customers` → `/customers/clients`；admin 未授权旧路由 `/m2-customer` 显示既有拒绝提示。

## 8. 遗留风险 / 未覆盖项 / 需后端与 QA 注意

### 需 QA 注意（既有脚本断言需更新）

1. **导航标签/结构变化**：旧脚本 `clickNav('费用行')` 需改 `clickNav('费用明细')`（或先点入口“用量与费用”再点 Tab）；`低命中压力/成本导入与分摊/账单与保底月结/底座/渠道对账` 等现在是合并入口内 Tab，需先点击分组入口（如“账单与对账”“成本导入与分摊”本身仍是入口可直接点）或通过新路径深链；`经营批次 M2`/`M1` 等断言应改为业务分组与入口；`客户/商机/需求/报价/合同与开通/项目与权益/产能台账/产能锁定/价格基础/价格发布` 等标签从左侧移到 Tab；`供应与试租`、`配方与 QA`、`产线管理`、`容量管理`、`企业月结账单视图`（现标题“企业月结账单”）等需按新映射核对。
2. **角色切换按钮文案已兼容保留** `运营视角 (admin)` / `企业视角 (国信证券)`；企业视角高亮按角色类型判定。
3. **样式类名保留**：`.nav-item`、`.tabs`、`.page-head`、`.card` 等保持，新增 `.entry-tabs`、`.gt-btn`、`.help-menu`、`.side-mask`、`.mobile-only`；旧测试 `clickNav` 搜索 `.nav-item, .fs, .tabs button...` 仍可用（`.fs`/flowbar 已移除）。
4. **仍存在真实技术/业务标识**：系统管理授权维护表格中的动作码（`customer.read`、`bill.close` 等）、接口协议文档中的 `/v1/models`、`/v1/chat/completions` 等为管理员/开发者必需的真实标识；算力供应页的 `交付批次 ID`、`交付验收`、`验收投产`、`联合验收`，商品/生产/模拟标签（`模拟数据`、`只读模拟/回放`）、财务 `冻结金额` 为必须保留的真实业务词。
5. **需后端/QA 关注（本次未改 backend）**：
   - 本次合并入口/Tab 纯前端路由层实现，未新增后端端点；若后续需要把新规范路径服务端直接重定向或支持 `/help/flow` 后端直达，需要部署层 SPA fallback（现状已对非 `/api/`、`/v1/` 返回 `index.html`，无需改后端）。
   - M5 报告登记的后端缺口仍在（`/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations` 独立 GET 缺失、`GET /api/v2/bills` 无 `enterpriseId` 过滤），本次未新增依赖；合并后的账单/成本/利润页继续沿用现有容错空态。
   - 企业控制台入口按角色互斥展示（企业/租户只看控制台，内部非运营角色直链控制台拒绝），若后续需要平台运营代客查看企业页，已保留 `isOps` 直链访问；前端未改可授动作表。
   - 原 `web/tests/`/QA 专用脚本未修改（按任务约束）；QA 复验请按 §7.2 新路径/新文案更新选择器，并可用新规范路径直接深链做刷新与权限断言。

### 未覆盖项/已知风险

- 旧浏览器脚本中依赖旧标题/旧标签的断言（如 `费用行`、`低命中压力`、按旧 M1/M2 分组文本定位）未在本次修改（任务禁止改 QA 脚本），预计需 QA 按本清单更新；这不是产品功能回归。
- 本次未逐一进行 61 页的写操作按钮级回归（仅做构建、路由重定向、各组合并 Tab/代表页面渲染、权限/字段开关、响应式与键盘冒烟）；既有 M0–M5 业务逻辑/组件未重写，写链沿用原实现。
- 规范路径/旧路径的重定向基于浏览器 History API，依赖部署层 SPA fallback（已验证本地 Go 服务 `WEB_DIST_DIR` 支持；若采用其他静态服务器，需同样配置 fallback 到 `index.html`）。
- 未修改 `web/index.html` 标题/静态资源文案（已是“Token 工厂管理平台”）；未修改 `backend/**`、未推送远端、未删除 worktree、未读写仓库 `data/`。
## 9. 最终版本（本提交）导航体验、QA 缺陷修复与复验

### 9.1 最终导航与侧栏体验（深蓝视觉版已被 §11 浅色高效版取代，导航规则继续有效）

- 分组固定顺序：**经营总览（直达）**、**商务管理**、**算力与模型**、**生产与产能**、**生产调度**、**财务管理**、**系统管理**；入口/页内 Tab 名称见 §2.1。企业控制台仍为独立分组（商品市场 / 我的订单 / API Key 管理 / 用量与账户 / 账单与结算）。
- 空组隐藏；权限过滤后仅 1 个可达项的组自动提升为同级直达菜单项（不渲染组标题/折叠箭头/不产生重复或无组名面包屑，例：planner 的“客户与商机”“算力供应”）；多入口组为手风琴折叠，**默认仅展开当前所在组**，路由变化时当前组自动展开，其余折叠；点击其他组会折叠前一组。收起模式（桌面 ≥901px 宽度 64px）展示扁平图标菜单与完整 tooltip，仍可导航全部可达入口；窄屏/移动端为抽屉导航，折叠状态不破坏文字展示。
- 视觉：深蓝侧栏（#0b1b33 渐变）、顶栏白底、浅灰内容背景（#f4f6f9）+ 白卡、统一表格（表头 #f6f8fb、12.5px/6px 圆角与边框）与按钮（36px/8px 圆角/主按钮 #2563eb）；所有侧栏图标由 `web/src/components/Icon.tsx` 内联 SVG 渲染（stroke=currentColor，统一 18/20px，无彩色 emoji）；顶级行 42px/500 字重、子项 38px/缩进 45px/无图标，选中态主蓝底白字；顶部面包屑按 `分组 / 入口 / 页内 Tab` 去重（直达/单项提升组不出现组名，单 Tab 不重复入口名）。
- 侧栏仅隐藏滚动条（`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`），保留滚轮/触控/键盘滚动；`side-nav` 支持 Tab 聚焦、`focus-visible` 可见、ArrowUp/ArrowDown 在菜单项间移动聚焦并 `scrollIntoView({block:'nearest'})`；内容区滚动条保持原样。
- 顶栏实用功能：**搜索**（真实过滤当前身份可达菜单/入口/标签页并支持 Enter/点击跳转）、**通知**（管理员读取真实 `/api/v1/ops/alerts?status=open` 展示待处理告警，无数据/非运营角色显示真实空态；可选请求 403 本地降级）、**个人中心**（当前身份/角色/租户、演示环境身份切换、流程演示帮助、暂停/开启实时更新、演示数据重置、退出登录）；演示环境保留独立帮助按钮入口，非演示环境不渲染帮助/流程入口。
- 产能台账页未照搬设计图示例数字、错误参考线或部署类型：保留真实 `/api/v2/capacity` 台账字段（入/出双维 Token/s、核定/冗余/承诺/占用/余缺、时窗/维护窗口/版本）、缺测/无样本/模拟标签语义。

### 9.2 首轮 QA 缺陷逐项修复

| 缺陷 | 修复结果 |
|---|---|
| 高｜企业控制台商品市场白屏（quotaGrants:null） | `EnterprisePages.tsx` 对 market/orders/keys/usage/billing 等所有接口数组字段用 `Array.isArray(...) ? ... : []` 与对象空值兜底（`products/packages/quotaGrants/orders/keys/breakdown/summary/bills/usageDetails/invoices/ledger/reconciliation/tenant`）；新增空租户（`quotaGrants:null`）浏览器用例正常渲染（PASS）。 |
| 高｜企业入口未按 grants 过滤 | 新增 `enterpriseActions` 精确映射（见 §9.3）；developer 仅 商品市场/我的订单/用量与账户；tenant_admin 仅 商品市场/我的订单/API Key 管理；tenant_finance 仅 商品市场/用量与账户（企业账户/用量）/账单与结算；guosen 全部可达；三角色均落到可见页面（/console/market）且不出现 403 死链；隐藏入口通过旧路径直达时按无权限提示处理。 |
| 中｜企业月结账单 403（后端租户 scope 待合并） | `m4/EnterpriseConsolePages.tsx` 使用 `allowForbidden:true` + `Array.isArray(items)` 解析真实 `{items,nextCursor}`；403 在 Tab 内显示“当前账号暂无权查看企业月结账单…”业务提示，不白屏、不触发全局整页无权限；用 `7ea82f0` 后端预览构建实测 `GET /api/v2/bills?limit=50 → 200` 且页面正常渲染（待后端分支合入 main 后复验即可）。 |
| 中｜入口可见动作与页面/后端所需动作不一致 | 统一动作映射并修正：`m3-reconcile=billing.read`（admin 隐藏/直链拒绝）、`m3-price-publish=price.read`（admin 隐藏；finance 只读，隐藏定时发布按钮）、`m3-package=package.manage`（commerce/finance 可见；额度查询可选 403 本地显示无权区块）、`m1-supply=offer.read`（finance 隐藏/直链拒绝）、`m4-cost=cost.read`（owner 隐藏成本入口，仅保留利润/导出可达）、`m4-profit=profit.read`、`m3-account=account.read`、`m3-usage=usage.read`、`m3-charge=billing.read`、`m3-export=export`、`m4-bill=bill.read`、`m4-reconcile=reconciliation.read`、`m4-ent-bill=bill.read` 等；Trace 页仅在具备 `usage.read` 时发 `/api/v2/usage` 背景探测并 `allowForbidden`，sales/dispatcher/ops 打开 `/dispatch/trace` 无 usage 403 踢出；`m2/m3/m4` 写操作不再触发全局 403 踢出，页面内写 403 走 Toast/错误提示。 |
| 中｜企业账户/用量卡片死链 | `m3/EnterprisePages.tsx` 卡片改为企业控制台内可达路由（ent-market / ent-order / ent-key / ent-usage / ent-bill / m4-ent-bill）并由 `canAccess` 按当前角色隐藏不可达卡片；追踪按钮按 `routing.trace` 显示，可选追踪请求 403 本地提示。 |
| 低｜非演示 /ops-flow /help/flow chrome | `App.tsx` 流程标签栏、帮助按钮、帮助菜单、个人中心流程入口及流程面包屑全部仅在 `demo===true` 渲染；非演示环境 `/ops-flow` 与 `/help/flow` 均显示无权限提示且无任何流程演示标签/按钮/帮助入口（独立非演示服务 5/5 PASS）。 |
| 全局 403 策略 | `api.ts` 新增 `allowForbidden`；仅无 `allowForbidden` 的主数据 GET 403 触发整页无权限，写操作（POST/PUT/DELETE 等）不触发全局踢出；可选/背景请求（quota-grants、usage 探测、企业月结账单、企业追踪、企业产品列表等）显式降级。 |

### 9.3 统一入口/页面/Tab 动作映射（与后端对齐）

| 路由/入口 | 可见动作（任一 allow grant 命中） | 说明/后端口径 |
|---|---|---|
| ent-market（企业控制台·商品市场） | 企业角色（无动作） | `GET /api/v1/enterprise/market` 仅需登录 |
| ent-order（我的订单） | `project.manage` \| `request.read` | legacy policy `/api/v1/enterprise/orders` |
| ent-key（API Key 管理） | `key.manage` \| `project.manage` | legacy policy keys |
| ent-usage（用量分析） | `request.read` | legacy policy usage（无权限角色隐藏，如 tenant_finance 无 request.read） |
| ent-bill（账单与充值） | `bill.read` | legacy policy billing |
| m3-ent-account（企业账户/用量） | `usage.read` \| `billing.read` \| `account.read` | 企业控制台 Tab；页面无主 GET，卡片按 canAccess 过滤 |
| m4-ent-bill（企业月结账单） | `bill.read` | GET `/api/v2/bills` 需 bill.read（租户 scope 由后端修复提供） |
| 经营/订单/商品/定价/客户/合同/计划/产能/供应/质量/产线 | 既有 m1/m2Actions（`offer.read`、`recipe.read`/`baseline.read`、`line.read`、`capacity.read`、`plan.read`、`reservation.read`、`customer.read`、`opportunity.read`、`requirement.read`、`quote.read`、`price.read`、`contract.read`、`entitlement.read`） | 保留原口径；supply 因默认 GET offers 需 `offer.read` |
| dispatch（trace/batch/policy/replay） | trace: `routing.trace` \| `request.read`；batch: `batch.read` \| `batch.write`；policy: `routing.policy`；replay: `routing.replay` | trace 端点后端要求 `routing.trace`；页面背景 usage 探测仅在 `usage.read` 时发 |
| 商品管理/价格与折扣 | package: `package.manage`；price-publish: `price.read`（按钮另需 `price.publish`）；discount: `discount.submit` | packages GET 需 package.manage；quota-grants 需 entitlement.read，前端作为可选区块降级 |
| 财务管理 | usage: `usage.read`；charge: `billing.read`；account: `account.read`；export: `export`；bill: `bill.read`；reconcile: `billing.read`；cost-reconcile: `reconciliation.read`；cost: `cost.read`；profit: `profit.read` | admin 无 price.read/billing.read；owner 无 cost.read；finance 无 offer.read；均按授权隐藏/Tab 拆分 |
| 系统管理 | 各身份页原 `identityActions`（factory/department/member/grant/audit）；ops 页仅 isOps | 不扩权；告警/审计仍按原权限 |

### 9.4 构建与真实浏览器冒烟（本提交复验）

- 构建：`cd web && npm run build` → **PASS**（`tsc -b && vite build`，71 modules，`dist/assets/index-*.js` 687.72KB / gzip 178.01KB，CSS 32.49KB / gzip 7.21KB；chunk 体积 warning 为既有）；未改 `backend/**`、未读写仓库 `data/`。
- 浏览器冒烟（临时 DATA_DIR `/tmp/tf-nav2-data` + 本地服务端口 18183 + headless Chrome CDP；临时用户/授权仅写入临时库）：**64/64 PASS**。覆盖：最终 7 组/直达/顺序、空组隐藏、单项提升（planner 客户与商机/算力供应无组头且无重复面包屑）、手风琴默认仅当前组展开/当前组自动展开、收起模式、侧栏滚动条隐藏且滚轮与键盘 Arrow 可滚动、内容区滚动条保留、SVG 图标单选色、搜索过滤+点击跳转、管理员真实告警通知、个人中心身份/角色/切换/退出、面包屑、360/768 窄屏无溢出且抽屉可用、企业三角色（developer/tenant_admin/tenant_finance）市场渲染（含 quotaGrants:null 空租户）与入口过滤/页面可达、企业卡片仅控制台内跳转、企业月结账单 403 本地业务提示、guosen 企业控制台、finance/owner/planner/ops/sales/dispatcher/commerce 动作对齐与 403 不死链、admin reconciliation/pricing 隐藏与直链拒绝、非演示外全部 61 条旧路由重定向与分组别名、文案清理。
- 非演示环境冒烟（独立生产模式服务端口 18184，`demo:false`）：**5/5 PASS**——`/ops-flow`、`/help/flow` 无流程 Tab/返回按钮/帮助入口/个人中心流程项，面包屑/正文无流程 chrome。
- 后端待合入租户 scope 修复预览（`git archive 7ea82f0` 构建临时二进制，端口 18185，临时 DATA_DIR）：**2/2 PASS**——`GET /api/v2/bills?limit=50` 对 guosen 返回 200；前端 `/console/monthly-bills` 正常渲染无 403 提示。
- 截图（本地 `/tmp/tf-final-shots/`，QA 最终入库）：`01-admin-desktop.png`、`02-developer-market.png`、`03-tenant-finance.png`、`04-mobile-360.png`、`04-mobile-768.png`。

### 9.5 剩余风险 / 需后端点

1. **后端租户 scope 修复已合入 main（集成 checkpoint `e0a8dc0`）**：`atorber/tf-v2-nav-backend @ 7ea82f0` 已无冲突并入 main `5b3ba6e`（含 T16/延迟优化/M4-UI/浏览器/部署边界收口）；集成实测 guosen/cmb/tenant_finance `GET /api/v2/bills?limit=50` 200 且仅本租户、跨租户详情 403、企业角色 `/console/monthly-bills` 正常渲染真实账单（见 §10）。原「待合入」表述保留为历史记录。
2. **后端列表端点/字段缺口延续**：M5 登记缺口（`/bill-periods`、`/bills/{id}/lines|payments|invoices` 等独立 GET、成本/对账分析维度 UI 下拉）未在本次前端整改中新增依赖；不伪造数据，空态/降级文案保持。
3. **QA 旧脚本标签漂移**：`web/tests/**` 未修改（任务约束）；旧选择器需按 §2/§9 更新（入口名称、页内 Tab、`费用行→费用明细`、`低命中压力→缓存压力测试`、最终 7 组、默认仅当前组展开需先点击组头/入口、企业入口按角色过滤、个人中心/搜索/通知新 DOM）。
4. **写操作按钮级全量回归**：本次以构建、路由/权限/字段边界/角色页面渲染与关键 Tab/搜索/通知/移动端冒烟为主；既有写业务逻辑未重写，仍沿用原组件与后端事务校验；Owner/Finance 等按动作隐藏写按钮（如价格发布只读、成本导入/关账按动作门控）。
5. **视觉仅覆盖侧栏/顶栏/表格/按钮/卡片基础风格**：页面内部既有 emoji 图标未逐一替换为 SVG（设计重点与要求为侧栏；如需全站去 emoji 可后续统一清扫），产能台账保持真实数据与字段未照搬设计示例。

## 10. 集成复核（导航后端 `7ea82f0` 合入 main 后）

- **合并**：`atorber/tf-v2-nav-backend @ 7ea82f073400381a1729ceee9c49ef542a9d30be` 无冲突并入 main `5b3ba6e`（merge `e0a8dc0`，未推送、未删 worktree、未碰 `data/`）；前端最终导航 5b3ba6e 与后端租户解析/租户域 scope（identity claims tenant scope、billing/accounts/commerce/m3integ 租户归属过滤、seed 动作契约对齐）共同生效；`backend/acceptance/browser/seed/main.go` 保留双方动作对齐（ops 增加 routing.*/batch.*/usage.read/profit.export，commerce 增加 package.manage）。
- **全量验证（main `e0a8dc0`）**：
  - `cd backend && go build ./... && go vet ./... && go vet -tags=m5 ./acceptance/m5/...` clean（exit 0）。
  - `go test -count=1 ./...` 与 `go test -race -count=1 ./...` exit 0，全部包 ok，0 失败（-race store 32.7s）；新增 `identity`/`billing`/`accounts` 租户 scope 测试与 `TestRoleActionsContractAlignment` 全过。
  - 验收 -race：m0 PASS 45.8s、m1 PASS 55.0s、m2 PASS 6.5s、m3 PASS 5.9s、m4 PASS 7.3s（32 顶层 + 22 子测试，0 fail/0 skip）、m5 PASS 15.7s（22 函数 / 30 叶，0 fail/0 skip）。
  - `cd web && npm install && npm run build` PASS：71 modules，JS 687.72KB / gzip 178.01KB，CSS 32.49KB / gzip 7.21KB。
- **真实进程 + 浏览器种子冒烟（临时库/临时二进制；browser seed）**：
  - 先用 factory-wide finance 经真实 API 关账 `bp-2026-01`（t-gx）与 `bp-ent`（t-enterprise）生成两张账单；随后：
    - guosen（登录 `/api/v1/auth/login`，tid=t-gx）`GET /api/v2/bills?limit=50` → **200**，仅含 `bill-*:c-bill`（本租户），不含 enterprise 账单；`GET /api/v2/bills/{ent}` → **403**；`GET /api/v2/bills/{gx}` → **200**。
    - cmb（登录，tid=t-cmb）`GET /api/v2/bills?limit=50` → **200**，列表为空（无本租户账单，不含 gx/enterprise）；`GET /api/v2/bills/{gx}` → **403**。
    - tenant_finance（token tid=t-gx）`GET /api/v2/bills?limit=50` → **200**，仅含本租户 `bill-*:c-bill`；跨租户 `GET /bills/{ent}` → **403**。
  - **admin 无隐式财务权**：生产模式 fresh 库 admin（`usr-admin`）`GET /api/v2/bills?limit=50` → **403**、`POST /api/v2/bills/close` → **403**；demo 种子 admin 因 `legacyReadActions` 只读 `bill.read` 可 200，但 `POST /bills/close` → **403**（写权仍拒绝，非生产例外）。
  - **企业角色入口无白屏**：guosen 冷启动 `/` 自动落到允许页 `/console/market`（`企业控制台` 独立导航 5 项：商品市场/我的订单/API Key 管理/用量与账户/账单与结算），市场卡片与额度/账户正常渲染，无 JS 报错/权限拒绝；`/console/monthly-bills` 直接打开显示真实本租户月结账单（`bp-2026-01`、净消费 ¥65,000.00、保障费 ¥8,000.00、已关账），无 403 提示、无白屏。
  - 说明：旧浏览器脚本 `web/tests/**` 标签/选择器漂移未在本次修改（按任务约束留 QA 更新）；本轮集成冒烟使用临时脚本，不改 QA 脚本。
- **仍缺 / 风险**：后端列表端点缺口延续（`/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations`，`bills` 不支持 `enterpriseId` 过滤）；T16 下钻维度 UI 下拉未暴露；M5-G7 / 50ms 延迟未达标 / 部署首期外项等 M5 登记缺口不变；QA 旧脚本需按 §2/§9 更新；写操作按钮级全量回归与 61 页逐页写链未在本次导航整改中扩展（既有 M0–M5 验收与浏览器 M5 矩阵仍通过）。

## 11. 浅色高效版管理控制台（最终设计）与产能台账真实数据映射

> 本章为最新用户确认设计，**视觉部分取代 §9.1 此前深蓝侧栏版本**；导航 7 组结构、入口命名、单项提升、空组隐藏、默认仅当前组展开、收起模式、旧路由兼容、权限/字段边界及首轮 QA 缺陷修复全部保留。

### 11.1 视觉与布局（浅灰侧栏 + 白底扁平工作区）

- 全局：浅灰背景/侧栏 `#f5f6f8`；侧栏去深蓝、去彩色 emoji，全部使用 `web/src/components/Icon.tsx` 单色内联 SVG（`stroke=currentColor`，统一 18/20px）；当前菜单为淡蓝圆角底 `#e8f2ff` + 蓝色文字/图标 `#1f6bff`；顶级行 40px/600，子项 38px/45px 缩进/500，组头仅图标+文字+折叠箭头；顶部 logo 为蓝色层叠图标 + “Token 工厂”。侧栏底部保留真实连接状态“系统正常/连接重连中”（绿色状态点）。
- 顶栏：白底 60px 高、无重阴影、底部分隔线；面包屑灰字+当前黑体；搜索改为设计图同款浅色搜索框（含 `⌘K` 提示，支持点击/⌘K/Ctrl+K 打开并真实过滤当前身份可达菜单/标签页、Enter/点击跳转）；通知铃铛读取真实 `/api/v1/ops/alerts?status=open`（管理员真实告警、非运营/空数据真实空态）；帮助图标仅演示环境展示；个人中心为灰色圆形头像按钮，下拉包含真实身份/角色/租户、演示身份切换（仅 demo）、流程演示（仅 demo）、实时更新暂停/开启、演示数据重置（仅 demo 运营）、退出登录（“个人中心”显示身份/角色，顶部保持简洁头像）。
- 内容区：白色扁平主区域，浅灰分隔线、弱边框；`Card` 弱化为圆角 10px/1px 淡边框/无阴影；KPI 指标条改为无卡片顶/底分隔线的横向并列指标（竖线分隔、黑体数值、灰标签），大数值自动适配避免裁切；面包屑/标题层级 24px 粗体 + 13px 灰描述。
- 表格：统一紧凑表格（表头 `#f7f8fa`、12.5px 灰字、9/12px 内边距、行高约 42px、弱分隔线、hover 浅灰蓝）；所有数值列表头与单元格右对齐（`className="num"`，`font-variant-numeric: tabular-nums`；产能台账表头可售输入/输出已验证右对齐）；操作列文字链接蓝色；分页统一为底部右侧 `共 N 条 · N 条/页 · ‹ 页码 ›`（新增 `Pagination` 组件，产能台账/锁定记录已接入）。
- 弹窗/抽屉/表单/按钮/标签/空态：弹窗白底 12px 圆角、浅阴影、统一栅格表单与 footer；抽屉同风格；按钮统一 34px/8px 圆角、主按钮蓝底白字、次按钮白底浅边框；标签改为浅色无边框胶囊（状态点+文字）；空态去彩色 emoji 保留标题/说明/首动作；告警条统一浅色底+单色提示符；登录页改为浅灰背景+白卡+蓝色 logo，演示环境显示快捷登录账号列表（真实登录接口）。
- 响应式：901px+ 桌面完整侧栏；≤900px 抽屉导航+遮罩，顶栏搜索折叠为图标，弹出层自适应左右 10px 全宽；≤520px KPI 两列、指标/详情栅格单列、弹窗 94vw、表单标签 96px；实测 360/768 无横向溢出（容量台账/导航/弹窗均正常）。

### 11.2 产能台账页（`/capacity/ledger`，路由 `m2-capacity`）真实数据映射

参考图视觉落地：标题「产能台账」+ 右侧蓝色主按钮「+ 锁定产能」（按 `reservation.write` 权限显示；另保留「缓存压力测试」入口按 `m2-lowhit` 可达显示）；顶部三组横向指标（竖线分隔、无卡片背景）；页内 Tab「产线明细（默认）/ 锁定记录 / 变化趋势」；筛选行（搜索产线、全部机型、全部状态）；表格列：产线名称、机型、部署方式、可售输入 (Token/s)、可售输出 (Token/s)、状态、操作（详情/更多）；紧凑表格、数值右对齐、分页。未照搬图中示例数字/错误参考线/部署类型。

| 页面元素 | 真实后端字段/计算（禁止伪造） | 说明 |
|---|---|---|
| 可承诺产能（输入/输出） | `GET /api/v2/capacity` 台账行 `committedInputTps` / `committedOutputTps` 按当前全部产线聚合（sum；初始等于 `certified*`） | 仅当无 M2 台账时，用具备 `line.read` 的产线 + `GET /api/v2/capacity/lines/{id}` 的真实 M1 核定快照 `sellableInputTps/OutputTps`（回退 `inputTps/outputTps`）作为可承诺值，行内标注“M1 核定快照”，已锁定=0 |
| 已锁定产能（输入/输出） | `reservedInputTps` / `reservedOutputTps` 聚合（= 已锁定分片 `CapacitySlice` 合计；Move/Release 后实时变化） | 无台账时真实为 0，不伪造锁定 |
| 剩余可售（输入/输出） | `surplusInputTps` / `surplusOutputTps` 聚合（= 承诺 − 占用，负数保留为缺口并红色显示） | 契约 M2-CONTRACTS §2 `余量=承诺−占用`；详情抽屉同时展示 `certified`（核定）、`redundant`（冗余）、`version` |
| 表格 可售输入/输出 | 每行 `surplusInputTps` / `surplusOutputTps` | 行副标题显示真实 lineId、时间窗与数据来源；数值右对齐 |
| 产线名称 | `GET /api/v2/lines` 的 `name`（需 `line.read`）；无权限时回退真实 `lineId` | 台账行本身只有 `lineId`，由前端关联产线列表 |
| 机型 | `GET /api/v2/lines/{id}` 的当前修订 `groups[].machine` 去重聚合（需 `line.read`）；无资源组机型/无权限显示 `-` 并提示 | 后端 capacity/ledger 行不含机型；Q1 种子 line-e2e 未配置资源组机型时显示 `-`（真实缺口，不伪造 H800 等示例机型） |
| 部署方式 | 产线 `topology`（`mixed` → 「PD 混合」，`split` → 「PD 分离」）；产线不可读时回退 `capacity/lines/{id}` 快照 `topology` | 保留真实 topology 字段 |
| 状态 | 产线 `status` 映射：`serving`→运行中（绿点）、`accepting`→验收中、`preheating`→预热中、`deploying`→部署中、`planned`→已规划、`allocated`→已分配、`draining`→排空中、`offline`→已下线；维护窗口命中（planned/active）→维护中；仅快照回退时→已核定 | 状态点颜色由真实状态决定，不写死“运行中” |
| 筛选/分页 | 产线名称/lineId 本地搜索、机型下拉（来自真实行值）、状态下拉（来自真实行状态）；客户端分页 10/20/50 条 | 数据量受后端 `/api/v2/capacity?limit=100` 约束；筛选只影响表格，顶部指标/趋势保持全部真实台账行聚合 |
| 锁定产能（+ 按钮/弹窗） | 真实 `POST /api/v2/reservations`（Idempotency-Key，`contractId/serviceItemId/windowStart/windowEnd/inputTps/outputTps/reason`） | 需 `reservation.write`；冲突解析 `CAPACITY_CONFLICT` 并展示最早冲突时窗/缺口（ConflictBox）；成功后刷新台账并切换/更新锁定记录；不做部分占用 |
| 锁定记录 Tab | 复用真实 `ReservationPage`：`GET /api/v2/reservations?status=`、`GET /api/v2/reservations/{id}`、`/slices`、`POST /{id}/move`、`POST /{id}/release` | 内嵌模式隐藏重复标题；新增合同/服务项/ID 搜索 + 客户端分页；详情/移动/释放保留原高风险确认与冲突处理；操作成功后刷新产能台账指标 |
| 变化趋势 Tab | 基于真实台账行按 `windowStart+windowEnd` 时窗聚合 `committed/reserved/surplus` 输入/输出；≥2 个时窗时用 `MultiLineChart` 绘制真实折线，仅 1 个时窗时明确提示“样本不足，后端无独立趋势序列接口”并展示真实时窗汇总表 | 无历史趋势端点，不伪造平滑曲线/示例趋势 |
| 维护窗口 | `GET /api/v2/capacity/maintenance` 真实窗口在表格上方条带展示（前 6 条 + 数量），详情抽屉按产线列出对应维护窗口 | 保留“维护缺口不可锁定”语义，不丢失原功能 |
| 详情/更多 | 详情抽屉展示真实台账/快照字段；⋯ 菜单提供查看详情/查看锁定记录/锁定产能（有权限）/缓存压力测试（有权限 `m2-lowhit`）/刷新台账 | 保留缓存压力测试入口与合并 Tabs（外层层级 Tabs：产能台账/产能锁定/容量管理/产能总览仍可切换且旧路由/深链兼容） |

**产能台账已知后端缺口（前端不伪造，如实反馈）**：
1. 无独立趋势/历史序列端点；趋势 Tab 仅能聚合当前台账时窗（`/api/v2/capacity` 返回行），≥2 时窗才可画线，否则显示样本不足/真实汇总。
2. `/api/v2/capacity` 台账行不含产线名称/机型/部署方式/状态，前端通过 `/api/v2/lines` + `/api/v2/lines/{id}` + `/api/v2/capacity/lines/{id}` 关联；无 `line.read` 的角色显示 lineId/占位 `-`/已核定回退；产线资源组未配置机型时显示 `-`（QA 种子 `line-e2e` 无 groups）。
3. 无 `/api/v2/capacity/{id}/slices` 路由（planning 注释已登记与 M1 容量路径冲突），分片仅经 `/api/v2/reservations/{id}/slices` 查看；锁定记录未直接携带 lineId（经 slices 关联）。
4. 台账查询仅 cursor/limit 分页（页上限 100），前端采用单次 limit=100 + 客户端分页；大规模台账/跨时窗汇总需后端提供分页/趋势接口。

### 11.3 演示环境直达入口（仅 demo=true；生产环境忽略）

- **机制（仅 `/healthz` 返回 `demo:true` 时生效）**：URL `/?demo=<admin|guosen|cmb>&next=<规范或旧路径>`；前端自动调用真实登录接口 `POST /api/v1/auth/login`（使用演示种子账号密码），成功后用 `history.replaceState` 把地址清理为 `next` 对应的规范路径（可分享、刷新保持；保留 query/hash 处理与旧路由重定向）。`next` 仅接受单个 `/` 开头且非 `/api`、`/v1` 的站内路径；缺省使用账号默认页。非 demo 服务完全忽略 `demo/next` 参数，停留在普通登录页，不展示演示账号/快捷登录/帮助流程入口。
- **演示账号（仅 demo 种子，真实密码）**：
  - `admin` / `admin123`（平台管理员，默认落 `/overview`）；`guosen` / `guosen123`（企业管理员·国信证券，落 `/console/market`）；`cmb` / `cmb123`（企业管理员·招商银行，落 `/console/market`）。登录页（演示环境、未登录/退出后）展示“演示环境快捷登录”列表，一键登录同样走 `/api/v1/auth/login`；普通账号密码登录保留。
- **产能台账直达与演示引导授权**：新鲜演示种子中 `admin` 仅有 `legacyReadActions`（无 `capacity.read/line.read/reservation.read/reservation.write`），无法打开真实产能台账。仅当 demo 且 `?demo=admin&next=` 解析到产能相关路由（`m2-capacity / m2-reservation / m1-capacity / m2-lowhit`，含 `/capacity/*` 与旧 `/m2-capacity` 等）时，前端在隔离演示库内通过**真实授权 API**完成一次性演示引导（幂等，审计留痕，不改 `roleActions`、不改生产）：
  1) 用 admin 真实会话 `POST /api/v2/role-grants` 为演示协作账号 `usr-ent-gx` 授予 `admin / grant.manage`（factory-wide）；
  2) 用 `guosen / guosen123` 真实登录，再以 guosen 会话 `POST /api/v2/role-grants` 为 `usr-ops-1` 授予 `ops` 角色的最小动作：`capacity.read`、`reservation.read`、`reservation.write`、`line.read`；
  3) 保留原 admin token 并刷新 `/api/v2/me`，随后直达产能台账。已有 `capacity.read` 时跳过；生产模式不执行任何演示引导；不硬编码绕过鉴权、不伪造数据。
- **示例 URL（隔离临时服务）**：
  - `http://localhost:18190/?demo=admin&next=/capacity/ledger`（自动登录 admin 后落到 `/capacity/ledger`，显示真实产能台账/指标/产线明细，可点「+ 锁定产能」写入临时库并刷新指标/锁定记录；直接打开 `/?demo=admin` 落 `/overview`）；
  - `http://localhost:18190/?demo=guosen&next=/console/monthly-bills`（企业月结账单，后端租户 scope 已修复）；`http://localhost:18190/?demo=cmb&next=/console/market`。
- **推荐预览启动（隔离临时 DATA_DIR，不碰仓库 `data/`）**：使用 QA 种子可让产能台账有真实产线/容量快照样本（`line-e2e`、200,000/40,000 Token/s）：
  ```bash
  cd backend && go build -o /tmp/tf-light-seed ./acceptance/browser/seed && go build -o /tmp/tf-light-server ./cmd/server
  rm -rf /tmp/tf-light-preview && mkdir -p /tmp/tf-light-preview
  /tmp/tf-light-seed -data /tmp/tf-light-preview/state.json
  DATA_FILE=/tmp/tf-light-preview/state.json OBJECT_DIR=/tmp/tf-light-preview/objects \
    WEB_DIST_DIR=$PWD/../web/dist PORT=18190 APP_ENV=development ENABLE_DEMO=true \
    /tmp/tf-light-server &
  # 浏览器打开：http://localhost:18190/?demo=admin&next=/capacity/ledger
  ```
  （若只用默认空种子，`admin` 直达仍可打开产能台账并显示真实空态“暂无产能台账”，但无产线样本；建议用上述 QA 种子预览。）

### 11.4 构建 / 冒烟 / 截图

- 构建：`cd web && npm install && npm run build` 通过（复用已有 `web/node_modules`；`tsc -b && vite build`，**71 modules**，JS **712.19KB / gzip 184.87KB**，CSS **51.49KB / gzip 10.24KB**；chunk 体积 warning 既有）。
- 真实 Chrome 冒烟（临时 DATA_DIR `/tmp/tf-light-final2-data`（QA 种子）+ 服务 18193 + headless CDP）：**29/29 PASS**，覆盖：
  - 演示直达 `/?demo=admin&next=/capacity/ledger` 真实登录（无登录页）→ `/capacity/ledger`；真实快照回退行（E2E 混合产线，200,000/40,000）；三组指标、三个页内 Tab、筛选、空态、分页、详情抽屉；`+ 锁定产能`弹窗真实 `POST /api/v2/reservations` 创建锁定 → 指标变为 已锁定 1,000/100、剩余可售 199,000/39,900，锁定记录真实显示 `c-light-demo / si-light-demo / locked / 共 1 条`；变化趋势真实时窗汇总与“样本不足”提示；搜索/个人中心/通知/退出/演示账号快捷登录/`?demo=guosen&next=/console/monthly-bills`；360/768 窄屏无横向溢出且仅一个汉堡按钮、抽屉导航正常；浅灰侧栏/淡蓝选中/SVG 无 emoji/数值右对齐；文案清理。
  - 另：默认空种子演示直达 + 演示引导授权 3/3 PASS；非演示 `?demo` 忽略仍为登录页且无快捷账号 PASS。
  - 既有最终导航/角色/权限/旧路由回归脚本（`/tmp/final-smoke.mjs`）在新版上复跑 **64/64 PASS**（11? 最终 7 组、单项提升、手风琴、滚动、61 旧路由、企业角色入口过滤、admin/finance/owner/planner/ops/sales/dispatcher/commerce 权限边界等）。
- 截图（本地 `/tmp/tf-light-final-shots/`，QA 最终入库）：`01-capacity-ledger.png`、`02-lock-modal.png`、`03-capacity-locked.png`、`04-capacity-detail.png`、`05-capacity-trend.png`、`06-admin-overview.png`、`07-catalog-products.png`、`07-settlement-bills.png`、`07-system-roles.png`、`08-login-demo.png`、`09-guosen-monthly-bills.png`、`10-mobile-capacity-360.png`、`10-mobile-capacity-768.png`、`11-mobile-nav-360.png`、`11-mobile-nav-768.png`。

### 11.5 剩余风险 / 未覆盖项

1. **产能台账后端缺口**：无趋势序列/历史接口、台账行不含产线名/机型/状态（前端 join `/api/v2/lines` 等，需 `line.read`）、无 `/capacity/{id}/slices`、锁定记录无 lineId；QA 种子 `line-e2e` 无资源组机型所以机型列显示 `-`；默认空种子无产线样本（需 QA 种子或真实业务数据）。
2. **演示引导授权为 demo 专属最小权限**：仅演示直达产能路由时在隔离临时库中通过真实授权接口为 admin 补充 `capacity.read/reservation.read/reservation.write/line.read`（并通过 guosen 中转授予 grant.manage 以完成真实 API 授权）；生产模式不执行；若后续后端提供专用具备产能权限的演示账号/种子快捷入口，可移除该引导步骤。
3. **视觉统一范围**：全局样式/弹窗/抽屉/表单/按钮/标签/空态/分页/侧栏/顶栏/登录已完成浅色改版；页面内部既有文本 emoji（如部分页头按钮的 🔔/⚙️ 等）未逐页替换为 SVG，后续可按需统一清扫；旧深蓝视觉样式仍在 `styles.css` 中作为历史层，最终层已覆盖（建议后续清理冗余 CSS）。
4. **QA 旧脚本漂移**：`web/tests/**` 未修改；新增搜索 pill/个人中心 DOM/演示直达参数/容量页结构需 QA 按本映射更新选择器。
5. **UI 文案**：新设计保留真实业务识别（交付批次/交付验收、模拟数据、费用明细、缓存压力测试），无 M0–M5/S01/开发批次/契约验收话术。

## 12. QA 最终验收 D1–D4 最小修复记录（main `62ba4d7` 之后）

| 缺陷 | 修复内容与验证 |
|---|---|
| D1 中｜容量管理 `/capacity/snapshot` 读取 line-e2e 快照白屏 | `web/src/m1/CapacityPages.tsx` 按后端真实响应解包 `GET /api/v2/capacity/lines/{id}` → `{items:[CapacitySnapshot], nextCursor}`（兼容单对象/数组信封；取最新 start 快照，空数组显示“暂无容量快照”）；新增 `normalizeSnapshot` 对 `jointPoints`（null/undefined/非数组→`[]`，过滤无效点，`kvThroughputTps` null/undefined/空→缺测）、`inputTps/outputTps/sellable*Tps` 数值、`lineId/scenario/topology/bottleneck/start/end` 空值统一兜底；渲染改用 `points` 空数组安全路径；联合可行点表头改为业务语言（输入/输出 Token/s、KV 传输带宽）；错误请求不触发整页崩溃。真实 QA 种子 `line-e2e` 冒烟：`{items:1,nextCursor:""}`，`/capacity/snapshot` 正常渲染 200,000/40,000、PD 混合、联合可行点空态“无样本”，无 console error/exception。 |
| D2 低｜顶级直达项选中态文字深灰非品牌蓝 | `web/src/styles.css` 末尾补充 `.nav-item.nav-top.active / .nav-item.nav-top.has-active`（含 hover）及 `.ic` 颜色 = `var(--brand)`（`#1f6bff`），与淡蓝选中底 `#e8f2ff` 一致；同时确认子项 active、分组父项 `has-active`（文字/箭头/图标）、收起模式 active 图标均为品牌蓝；键盘焦点样式保持可见。 |
| D3 低-中｜产能台账内部话术/编号/接口名残留 | `web/src/m2/CapacityPages.tsx` 可见文案全部业务化：指标 tooltip 去掉 `committed/certified/reserved/surplus` 字段名与 `M1`（“台账承诺产能/初始等于核定产能/已核定容量快照”）；行副标题 `M1 核定快照`→“已核定容量快照”；机型缺省 tooltip “需产线查看权限”；趋势空态/说明去掉“后端接口/GET /api/v2/capacity/committed…”改为“暂无可用时窗台账数据/按时窗汇总/可承诺−已锁定”；抽屉“数据来源”改“产能台账/已核定容量快照”；锁定弹窗去掉 `POST /api/v2/reservations` 改为业务说明，输入占位改为“请输入合同 ID/服务项 ID/输入吞吐量/输出吞吐量/锁定原因（必填）”；锁定列表空态去 `active/locked`；同步清理 `m1/CapacityPages.tsx` 表头字段名（`inputTps/outputTps/kvThroughputTps`→业务中文）与瓶颈文案。全局扫描产能台账（含 title/placeholder/aria-label、详情抽屉、锁定弹窗、趋势 Tab）无 `M1/M2/line.read/capacity.read/reservation.*/api/POST/GET/committed/reserved/surplus/certified/redundant/CapacityLedger/contractId/serviceItemId/inputTps/outputTps/契约/接口`；保留“模拟数据/已核定容量快照/缓存压力测试/费用明细”等真实业务词。 |
| D4 观察·既有｜M3 结算页金额默认隐藏无开关 | `web/src/m3/SettlementPages.tsx` 为 **费用明细（ChargePage）/ 账户（AccountPage）/ 对账差异（ReconciliationPage）** 补充与 M4 一致的 `显示金额（已获财务分授）` checkbox：默认关闭（`canSeeFinance=false`，`MoneyCell` 显示 🔒 已隐藏）；switch 按权限显示——费用明细需 `billing.read`\|`charge.read`、账户需 `account.read`\|`account.manage`、对账需 `billing.read`\|`usage.read`（`can` 由 App 传入，基于真实 grants）；勾选后显示真实金额，取消恢复隐藏；未放宽字段白名单或接口权限。用量查询页（`UsagePage`）后端 `/api/v2/usage` 仅返回 token 用量字段（无金额字段），故无金额类展示/无需 toggle；`owner` 仍无法访问账户/结算页（无扩权）。真实 QA 种子 finance 冒烟：账户页默认隐藏→勾选显示 ¥ 金额、费用明细/对账页 toggle 存在且默认隐藏；owner 访问 `/settlement/accounts` 仍为无权限提示。 |

**D1–D4 复验**：`cd web && npm run build` PASS（71 modules，JS 714.10KB / gzip 185.24KB，CSS 51.76KB / gzip 10.28KB）；临时 QA 种子（`/tmp/tf-fix-data`）+ 真实 Chrome：缺陷专项冒烟 **15/15 PASS**（D1 快照渲染/无错误、D2 顶/子/父/收起选中色、D3 文案扫描全通过、D4 toggle 与权限边界）；浅色版回归 **29/29 PASS**（D3 文案调整后更新旧断言）。截图：`/tmp/tf-fix-shots/01-overview-top-active.png`、`02-capacity-snapshot.png`、`03-capacity-detail-clean.png`、`04-lock-modal-clean.png`、`05-accounts-amounts.png`；浅色版回归截图继续使用 `/tmp/tf-light-final-shots/`。未改 `backend/**`、未碰 `data/`、未推送。

## 13. QA 最终验收合并、集成复跑与本地隔离预览实跑（final main）

### 13.1 合并与最终验证

- **合并**：`atorber/tf-v2-nav-qa @ 3ac3d20`（已同步 main `f42c315`：QA 报告/脚本/种子/103 张最终浅色截图与归档）无冲突并入 main（merge `b8fde9b`）；最终 main HEAD 为本节所在本地提交（`git log -1` / 协调人回报），未推送远端、未删 worktree、未碰仓库 `data/`。
- **QA 最终结果**：D1–D4 全部关闭，无未关闭缺陷；定向复验 16/16、UI 56/56、补验 7/7；最终浅色截图 103 张 `docs/v2/acceptance/navigation/screenshots/`（历史 `archive-62ba4d7` 92、`archive-236d658` 37、`archive-ce5f53e-deepblue` 63 保留作对照）；`QA-report.md` / `PREVIEW.md` / 脚本 `web/tests/navigation/` / 隔离种子 `backend/acceptance/browser/seed/main.go` 全部保留。
- **集成复跑（final main）**：`cd backend && go build ./... && go vet ./...` clean；`go test -count=1 ./...` exit 0，全部包 ok，0 失败（store 21.6s）；`-race -tags=m4` 7.1s PASS、`-race -tags=m5` 15.4s PASS（22 函数 / 30 叶 0 fail/0 skip）；`cd web && npm install && npm run build` PASS（**71 modules**，JS **714.10KB / gzip 185.24KB**，CSS **51.76KB / gzip 10.28KB**）。

### 13.2 隔离演示预览服务（用户原数据/仓库 `data/` 未触碰）

- 种子：`/tmp/tf-v2-preview-seed-bin -data /tmp/tf-v2-preview-data/state.json`（QA 扩展种子，仅写 `/tmp`；日志 `/tmp/tf-v2-preview-seed.log`）。
- 启动（macOS 无 `setsid`，使用 `nohup` + `disown` 持久后台）：`DATA_FILE=/tmp/tf-v2-preview-data/state.json OBJECT_DIR=/tmp/tf-v2-preview-data/objects WEB_DIST_DIR=<repo>/web/dist PORT=18190 APP_ENV=development ENABLE_DEMO=true /tmp/tf-v2-preview-server > /tmp/tf-v2-preview-server.log 2>&1 &`；**端口 18190**（未被占用），**PID 13991**（`/tmp/tf-v2-preview-server.pid`），服务持续运行。
- 健康/登录：`GET /healthz` 200 `{"demo":true,"status":"ok"}`；`POST /api/v1/auth/login` admin/admin123 200（role platform_admin）；`GET /?demo=admin&next=/capacity/ledger` 200。

### 13.3 真实 headless Chrome 验证（直达 URL，final main）

- `http://localhost:18190/?demo=admin&next=/capacity/ledger`：自动登录成功（`localStorage tf_jwt_token` 存在、0 密码输入、无登录页）并清理落规范路径 `/capacity/ledger`；浅色新版（侧栏 `rgb(245,246,248)`、内容白底 `rgb(255,255,255)`，非旧深蓝）；标题「产能台账」。
- 三组横向真实指标与种子一致：**可承诺产能 496,650 输入 / 99,330 输出；已锁定产能 180,600 输入 / 36,120 输出；剩余可售 225,750 输入 / 45,150 输出**（Token/s）。
- 默认产线明细 10 行（共 12 条分页）：表头 `产线名称/机型/部署方式/可售输入 (Token/s)/可售输出 (Token/s)/状态/操作`；行含 `QA 产线 01 line-qa-01 … A100 PD 混合 30,000 6,000 运行中` 至 `line-qa-10`（含维护中 `line-qa-05`）。
- 页内 Tab 可切换：`锁定记录` 2 条（`c-bill si-bill-1 66,000 / 13,200`、`52,800 / 10,560`，生效中）；`变化趋势` 2 个真实时窗汇总 + SVG 折线（2026H1/H2，无设计示例 80,000/55,000 假线）；`产线明细` 可返回。
- 搜索/筛选/分页/弹窗：搜索 `line-qa-03` → 1 行；机型 `A100` → 4 行；第 2 页 2 行 / 返第 1 页 10 行；点「锁定产能」打开白色弹窗（标题「锁定产能」、合同/服务项/时间/输入/输出/原因字段，12px 圆角）并取消关闭（未产生写操作）。
- 诊断：**0 console error、0 log error、0 HTTP 4xx/5xx**；无 403/白屏。
- 企业直达 `/?demo=guosen&next=/console/monthly-bills`：自动登录落 `/console/monthly-bills`（`企业月结账单`），无 403/白屏/错误；当前隔离预览种子未关账月结，显示真实空态「暂无月结账单」（种子无预置已关账账单，属预期）。

### 13.4 打开页面（一次性）

- 执行 `open "http://localhost:18190/?demo=admin&next=/capacity/ledger"` **一次**：exit 0，stdout/stderr 均为空；打开后 `healthz` 200、页面 index 200，服务 PID 13991 继续运行（验证 `open` 后仍可访问）。

### 13.5 已知限制 / 仍存缺口

- 预览种子企业月结未关账，企业直达页为真实空态（无预置已关账单，不虚报）；如需展示月结账单可在隔离库内以 finance 关账后再看。
- 后端产能趋势/历史序列接口、台账行产线名/机型/状态 join 依赖与 M5 登记后端列表端点缺口（`/bill-periods`、`/bills/{id}/lines|payments|invoices`、`/cache-deviations`、`/final-adjustments`、`/cost-import-batches`、`/allocation-rules`、`/cost-allocations`、`bills enterpriseId` 过滤）延续，未在本次新增；M5-G7 / 50ms 延迟未达标 / 部署首期外项不变。
- 页面内部既有文本 emoji 未全站替换为 SVG（侧栏已全 SVG）；旧深蓝 CSS 冗余层仍在 styles.css；61 页写操作未逐页按钮级全量回归（既有 M0–M5 与导航/UI 矩阵通过）。
- 预览服务仅本机 `/tmp` 隔离数据，停止后临时目录可直接删除；未读写仓库 `data/` 或用户原运行数据。
