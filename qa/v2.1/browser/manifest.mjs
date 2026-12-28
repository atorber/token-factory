// V2.1 61 条旧路由 → 八项导航 逐项映射（A-CONTRACTS §1.1 D-01/D-02）。
// 供 D4 浏览器验收（V21-26）与 F 集成收口复用；本文件是数据清单，不含执行逻辑。
// 每条: { id: 旧路由ID, path: 规范路径, group: 一级/二级, tab: 二级入口, v21new: 是否 V2.1 新增入口 }
export const ROUTES61 = [
  // 经营总览（直达 2）
  { id: 'ops-overview', path: '/overview', group: '经营总览', tab: '直达' },
  { id: 'ops-flow', path: '/help/flow', group: '经营总览', tab: '演示帮助' },
  // 商务管理 · 客户与商机（4）
  { id: 'm2-customer', path: '/customers/clients', group: '商务管理', tab: '客户与商机' },
  { id: 'm2-opportunity', path: '/customers/opportunities', group: '商务管理', tab: '客户与商机' },
  { id: 'm2-requirement', path: '/customers/requirements', group: '商务管理', tab: '客户与商机' },
  { id: 'ops-tenant', path: '/customers/enterprises', group: '商务管理', tab: '客户与商机' },
  // 商务管理 · 报价与合同（3）
  { id: 'm2-quote', path: '/sales/quotes', group: '商务管理', tab: '报价与合同' },
  { id: 'm2-contract', path: '/sales/contracts', group: '商务管理', tab: '报价与合同' },
  { id: 'm2-project', path: '/sales/projects', group: '商务管理', tab: '报价与合同' },
  // 商务管理 · 商品管理（3）
  { id: 'goods-list', path: '/catalog/products', group: '商务管理', tab: '商品管理' },
  { id: 'm3-package', path: '/catalog/packages', group: '商务管理', tab: '商品管理' },
  { id: 'goods-package', path: '/catalog/product-packages', group: '商务管理', tab: '商品管理' },
  // 商务管理 · 价格与折扣（4）
  { id: 'm2-price', path: '/pricing/bases', group: '商务管理', tab: '价格与折扣' },
  { id: 'goods-price', path: '/pricing/management', group: '商务管理', tab: '价格与折扣' },
  { id: 'm3-price-publish', path: '/pricing/publish', group: '商务管理', tab: '价格与折扣' },
  { id: 'm3-discount', path: '/pricing/discounts', group: '商务管理', tab: '价格与折扣' },
  // 算力管理（旧路由 3 条承接 + 3 新增入口）
  { id: 'res-node', path: '/compute/nodes', group: '算力管理', tab: '算力池·节点标签' },
  { id: 'res-cluster', path: '/compute/cluster', group: '算力管理', tab: '集群管理' },
  { id: 'm1-supply', path: '/supply/supply', group: '算力管理', tab: '算力申请' },
  // 模型管理（3）
  { id: 'model-list', path: '/models/repository', group: '模型管理', tab: '模型仓库' },
  { id: 'model-eval', path: '/models/evaluation', group: '模型管理', tab: '模型仓库' },
  { id: 'm1-quality', path: '/quality/quality', group: '模型管理', tab: '配方与评测' },
  // 生产管理（9）
  { id: 'm1-line', path: '/production-line/lines', group: '生产管理', tab: '产线管理' },
  { id: 'model-deploy', path: '/production-line/deploy', group: '生产管理', tab: '产线管理' },
  { id: 'model-endpoint', path: '/production-line/endpoints', group: '生产管理', tab: '产线管理' },
  { id: 'm2-plan', path: '/planning/plans', group: '生产管理', tab: '生产计划' },
  { id: 'm2-lowhit', path: '/planning/cache-stress', group: '生产管理', tab: '生产计划·缓存压力测试' },
  { id: 'm2-capacity', path: '/capacity/ledger', group: '生产管理', tab: '产能台账' },
  { id: 'm2-reservation', path: '/capacity/locks', group: '生产管理', tab: '产能台账' },
  { id: 'm1-capacity', path: '/capacity/snapshot', group: '生产管理', tab: '产能台账' },
  { id: 'prod-capacity', path: '/capacity/overview', group: '生产管理', tab: '产能台账' },
  // Token 服务（7）
  { id: 'prod-realtime', path: '/dispatch/realtime', group: 'Token 服务', tab: '在线生产' },
  { id: 'm3-trace', path: '/dispatch/trace', group: 'Token 服务', tab: '在线生产' },
  { id: 'm3-batch', path: '/dispatch/batch-tasks', group: 'Token 服务', tab: '批量任务' },
  { id: 'prod-batch', path: '/dispatch/batch-legacy', group: 'Token 服务', tab: '批量任务' },
  { id: 'prod-route', path: '/dispatch/routing', group: 'Token 服务', tab: '智能调度' },
  { id: 'm3-policy', path: '/dispatch/policies', group: 'Token 服务', tab: '智能调度' },
  { id: 'm3-replay', path: '/dispatch/replay', group: 'Token 服务', tab: '智能调度' },
  // 财务管理（9）
  { id: 'm3-usage', path: '/settlement/usage', group: '财务管理', tab: '用量与费用' },
  { id: 'm3-charge', path: '/settlement/fees', group: '财务管理', tab: '用量与费用·费用明细' },
  { id: 'm3-export', path: '/settlement/export', group: '财务管理', tab: '用量与费用' },
  { id: 'm3-account', path: '/settlement/accounts', group: '财务管理', tab: '账户管理' },
  { id: 'm4-bill', path: '/settlement/bills', group: '财务管理', tab: '账单结算' },
  { id: 'm3-reconcile', path: '/settlement/reconciliation', group: '财务管理', tab: '账单结算' },
  { id: 'm4-reconcile', path: '/settlement/cost-reconciliation', group: '财务管理', tab: '账单结算' },
  { id: 'm4-cost', path: '/cost/cost', group: '财务管理', tab: '成本核算' },
  { id: 'm4-profit', path: '/profit/profit', group: '财务管理', tab: '利润分析' },
  // 系统管理（7）
  { id: 'identity-factory', path: '/system/factory', group: '系统管理', tab: '组织与权限' },
  { id: 'identity-departments', path: '/system/departments', group: '系统管理', tab: '组织与权限' },
  { id: 'identity-members', path: '/system/members', group: '系统管理', tab: '组织与权限' },
  { id: 'identity-roles', path: '/system/roles', group: '系统管理', tab: '组织与权限' },
  { id: 'ops-alert', path: '/system/alerts', group: '系统管理', tab: '告警中心' },
  { id: 'identity-audit', path: '/system/audit', group: '系统管理', tab: '审计日志' },
  { id: 'ops-audit', path: '/system/audit/ops', group: '系统管理', tab: '审计日志' },
  // 企业控制台（独立，7）
  { id: 'ent-market', path: '/console/market', group: '企业控制台', tab: '独立' },
  { id: 'ent-order', path: '/console/orders', group: '企业控制台', tab: '独立' },
  { id: 'ent-key', path: '/console/keys', group: '企业控制台', tab: '独立' },
  { id: 'ent-usage', path: '/console/usage', group: '企业控制台', tab: '独立' },
  { id: 'm3-ent-account', path: '/console/account-usage', group: '企业控制台', tab: '独立' },
  { id: 'ent-bill', path: '/console/bills', group: '企业控制台', tab: '独立' },
  { id: 'm4-ent-bill', path: '/console/monthly-bills', group: '企业控制台', tab: '独立' },
];

// V2.1 新增入口（无旧路由，D-01 八项；F 集成后验证其可达性与权限过滤）。
export const NEW_ENTRIES_V21 = [
  { path: '/compute/centers', group: '算力管理', tab: '算力中心' },
  { path: '/compute/pool', group: '算力管理', tab: '算力池' },
  { path: '/compute/groups', group: '算力管理', tab: '资源组管理' },
  { path: '/compute/operations', group: '算力管理', tab: '运维任务' },
  { path: '/services/bindings', group: 'Token 服务', tab: '服务接入' },
];

export const count61 = ROUTES61.length; // 必须是 61

// 桌面 / 360 / 768 三档视口（V21-26）：360 筛选收抽屉、表格局部横滚；768 支持收起侧栏。
export const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: '768', width: 768, height: 900 },
  { name: '360', width: 360, height: 720 },
];