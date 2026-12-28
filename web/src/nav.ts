export interface NavTab {
  /** 稳定的页面路由 ID（沿用历史路由 ID，作为页面组件挂载键）。 */
  id: string;
  /** 业务标签页名称。 */
  label: string;
  /** 新入口下的规范路径。 */
  path: string;
}

export interface NavItem {
  /** 合并后入口 ID（用于路径别名与当前项判定）。 */
  id: string;
  ic: string;
  tx: string;
  /** 入口默认路径（默认打开首个有权限的标签页）。 */
  path: string;
  tabs: NavTab[];
}

export interface NavGroup {
  id: string;
  ic?: string;
  group: string;
  direct?: boolean;
  items: NavItem[];
}

/** 工厂内部角色使用：V2.1 最终 8 个业务分组（经营总览为直达项），顺序固定（D-01）。 */
export const NAV_GROUPS: NavGroup[] = [
  {
    id: 'overview', ic: 'home', group: '经营总览', direct: true,
    items: [
      {
        id: 'overview', ic: 'home', tx: '经营总览', path: '/overview',
        tabs: [{ id: 'ops-overview', label: '经营总览', path: '/overview' }],
      },
    ],
  },
  {
    id: 'business', ic: 'briefcase', group: '商务管理',
    items: [
      {
        id: 'crm', ic: 'users', tx: '客户与商机', path: '/customers/clients',
        tabs: [
          { id: 'm2-customer', label: '客户', path: '/customers/clients' },
          { id: 'm2-opportunity', label: '商机', path: '/customers/opportunities' },
          { id: 'm2-requirement', label: '需求', path: '/customers/requirements' },
          { id: 'ops-tenant', label: '企业客户', path: '/customers/enterprises' },
        ],
      },
      {
        id: 'sales-contract', ic: 'file-text', tx: '报价与合同', path: '/sales/quotes',
        tabs: [
          { id: 'm2-quote', label: '报价', path: '/sales/quotes' },
          { id: 'm2-contract', label: '合同与开通', path: '/sales/contracts' },
          { id: 'm2-project', label: '项目与权益', path: '/sales/projects' },
        ],
      },
      {
        id: 'catalog', ic: 'package', tx: '商品管理', path: '/catalog/products',
        tabs: [
          { id: 'goods-list', label: '商品管理', path: '/catalog/products' },
          { id: 'm3-package', label: '套餐与额度', path: '/catalog/packages' },
          { id: 'goods-package', label: '商品套餐', path: '/catalog/product-packages' },
        ],
      },
      {
        id: 'pricing', ic: 'tag', tx: '价格与折扣', path: '/pricing/bases',
        tabs: [
          { id: 'm2-price', label: '价格基础', path: '/pricing/bases' },
          { id: 'goods-price', label: '定价管理', path: '/pricing/management' },
          { id: 'm3-price-publish', label: '价格发布', path: '/pricing/publish' },
          { id: 'm3-discount', label: '折扣授权', path: '/pricing/discounts' },
        ],
      },
    ],
  },
  {
    id: 'compute', ic: 'server', group: '算力管理',
    items: [
      {
        id: 'compute-centers', ic: 'server', tx: '算力中心', path: '/compute/centers',
        tabs: [
          { id: 'compute-centers', label: '算力中心', path: '/compute/centers' },
          { id: 'compute-build', label: '投建向导', path: '/compute/build' },
        ],
      },
      {
        id: 'compute-pool', ic: 'cpu', tx: '算力池', path: '/compute/pool',
        tabs: [
          { id: 'compute-pool', label: '算力池', path: '/compute/pool' },
          { id: 'res-node', label: '节点', path: '/compute/nodes' },
        ],
      },
      {
        id: 'compute-cluster', ic: 'layers', tx: '集群管理', path: '/compute/clusters',
        tabs: [
          { id: 'compute-clusters', label: '集群管理', path: '/compute/clusters' },
          { id: 'res-cluster', label: '历史集群接入', path: '/compute/cluster' },
        ],
      },
      {
        id: 'compute-groups', ic: 'layers', tx: '资源组管理', path: '/compute/groups',
        tabs: [{ id: 'compute-groups', label: '资源组管理', path: '/compute/groups' }],
      },
      {
        id: 'compute-demand', ic: 'package', tx: '算力申请', path: '/compute/demands',
        tabs: [
          { id: 'compute-demands', label: '算力申请', path: '/compute/demands' },
          { id: 'm1-supply', label: '供应与试租', path: '/supply/supply' },
        ],
      },
      {
        id: 'compute-operations', ic: 'activity', tx: '运维任务', path: '/compute/operations',
        tabs: [{ id: 'compute-operations', label: '运维任务', path: '/compute/operations' }],
      },
    ],
  },
  {
    id: 'models', ic: 'box', group: '模型管理',
    items: [
      {
        id: 'model-hub', ic: 'box', tx: '模型仓库', path: '/models/repository',
        tabs: [
          { id: 'model-list', label: '模型仓库', path: '/models/repository' },
          { id: 'model-eval', label: '模型评测', path: '/models/evaluation' },
        ],
      },
      {
        id: 'quality', ic: 'flask', tx: '配方与评测', path: '/quality/quality',
        tabs: [{ id: 'm1-quality', label: '配方与评测', path: '/quality/quality' }],
      },
    ],
  },
  {
    id: 'production', ic: 'factory', group: '生产管理',
    items: [
      {
        id: 'production-line', ic: 'factory', tx: '产线管理', path: '/production-line/lines',
        tabs: [
          { id: 'm1-line', label: '产线管理', path: '/production-line/lines' },
          { id: 'line-placement', label: '选址与联合验收', path: '/production-line/placement' },
          { id: 'endpoint-tech', label: '端点技术视图', path: '/production-line/endpoint-tech' },
          { id: 'model-deploy', label: '模型部署', path: '/production-line/deploy' },
          { id: 'model-endpoint', label: '推理服务 Endpoint', path: '/production-line/endpoints' },
        ],
      },
      {
        id: 'plan', ic: 'calendar', tx: '生产计划', path: '/planning/plans',
        tabs: [
          { id: 'm2-plan', label: '生产计划', path: '/planning/plans' },
          { id: 'm2-lowhit', label: '缓存压力测试', path: '/planning/cache-stress' },
        ],
      },
      {
        id: 'capacity', ic: 'bar-chart', tx: '产能台账', path: '/capacity/ledger',
        tabs: [
          { id: 'm2-capacity', label: '产能台账', path: '/capacity/ledger' },
          { id: 'm2-reservation', label: '产能锁定', path: '/capacity/locks' },
          { id: 'm1-capacity', label: '容量管理', path: '/capacity/snapshot' },
          { id: 'prod-capacity', label: '产能总览', path: '/capacity/overview' },
        ],
      },
    ],
  },
  {
    id: 'token-service', ic: 'zap', group: 'Token 服务',
    items: [
      {
        id: 'service-bindings', ic: 'route', tx: '服务接入', path: '/services/bindings',
        tabs: [{ id: 'service-bindings', label: '服务接入', path: '/services/bindings' }],
      },
      {
        id: 'dispatch-online', ic: 'zap', tx: '在线生产', path: '/dispatch/realtime',
        tabs: [
          { id: 'prod-realtime', label: '在线 Token 生产', path: '/dispatch/realtime' },
          { id: 'm3-trace', label: '请求追踪', path: '/dispatch/trace' },
        ],
      },
      {
        id: 'dispatch-batch', ic: 'list', tx: '批量任务', path: '/dispatch/batch-tasks',
        tabs: [
          { id: 'm3-batch', label: '批量任务', path: '/dispatch/batch-tasks' },
          { id: 'prod-batch', label: '批量 Token 生产', path: '/dispatch/batch-legacy' },
        ],
      },
      {
        id: 'dispatch-routing', ic: 'route', tx: '智能调度', path: '/dispatch/routing',
        tabs: [
          { id: 'prod-route', label: '智能调度', path: '/dispatch/routing' },
          { id: 'm3-policy', label: '策略版本', path: '/dispatch/policies' },
          { id: 'm3-replay', label: '路由回放', path: '/dispatch/replay' },
        ],
      },
    ],
  },
  {
    id: 'finance', ic: 'wallet', group: '财务管理',
    items: [
      {
        id: 'usage-fees', ic: 'bar-chart', tx: '用量与费用', path: '/settlement/usage',
        tabs: [
          { id: 'm3-usage', label: '用量查询', path: '/settlement/usage' },
          { id: 'm3-charge', label: '费用明细', path: '/settlement/fees' },
          { id: 'm3-export', label: '导出', path: '/settlement/export' },
        ],
      },
      {
        id: 'accounts', ic: 'wallet', tx: '账户管理', path: '/settlement/accounts',
        tabs: [{ id: 'm3-account', label: '账户', path: '/settlement/accounts' }],
      },
      {
        id: 'bills', ic: 'receipt', tx: '账单结算', path: '/settlement/bills',
        tabs: [
          { id: 'm4-bill', label: '账单与保底月结', path: '/settlement/bills' },
          { id: 'm3-reconcile', label: '对账差异', path: '/settlement/reconciliation' },
          { id: 'm4-reconcile', label: '底座/渠道对账', path: '/settlement/cost-reconciliation' },
        ],
      },
      {
        id: 'cost', ic: 'calculator', tx: '成本核算', path: '/cost/cost',
        tabs: [{ id: 'm4-cost', label: '成本导入与分摊', path: '/cost/cost' }],
      },
      {
        id: 'profit', ic: 'trending-up', tx: '利润分析', path: '/profit/profit',
        tabs: [{ id: 'm4-profit', label: '利润与多维下钻', path: '/profit/profit' }],
      },
    ],
  },
  {
    id: 'system', ic: 'settings', group: '系统管理',
    items: [
      {
        id: 'organization', ic: 'shield', tx: '组织与权限', path: '/system/factory',
        tabs: [
          { id: 'identity-factory', label: '工厂', path: '/system/factory' },
          { id: 'identity-departments', label: '部门', path: '/system/departments' },
          { id: 'identity-members', label: '人员', path: '/system/members' },
          { id: 'identity-roles', label: '角色与授权', path: '/system/roles' },
        ],
      },
      {
        id: 'alerts', ic: 'bell', tx: '告警中心', path: '/system/alerts',
        tabs: [{ id: 'ops-alert', label: '告警中心', path: '/system/alerts' }],
      },
      {
        id: 'audit', ic: 'clipboard', tx: '审计日志', path: '/system/audit',
        tabs: [
          { id: 'identity-audit', label: '授权审计', path: '/system/audit' },
          { id: 'ops-audit', label: '运营审计', path: '/system/audit/ops' },
        ],
      },
    ],
  },
];

/** 企业控制台独立导航：仅企业/租户角色展示，不展示工厂内部组。 */
export const ENTERPRISE_NAV: NavGroup[] = [
  {
    id: 'enterprise', ic: 'building', group: '企业控制台',
    items: [
      {
        id: 'ent-market-entry', ic: 'shopping-cart', tx: '商品市场', path: '/console/market',
        tabs: [{ id: 'ent-market', label: '商品市场', path: '/console/market' }],
      },
      {
        id: 'ent-order-entry', ic: 'file-text', tx: '我的订单', path: '/console/orders',
        tabs: [{ id: 'ent-order', label: '我的订单', path: '/console/orders' }],
      },
      {
        id: 'ent-key-entry', ic: 'key', tx: 'API Key 管理', path: '/console/keys',
        tabs: [{ id: 'ent-key', label: 'API Key 管理', path: '/console/keys' }],
      },
      {
        id: 'ent-usage-entry', ic: 'bar-chart', tx: '用量与账户', path: '/console/usage',
        tabs: [
          { id: 'ent-usage', label: '用量分析', path: '/console/usage' },
          { id: 'm3-ent-account', label: '企业账户/用量', path: '/console/account-usage' },
        ],
      },
      {
        id: 'ent-bill-entry', ic: 'receipt', tx: '账单与结算', path: '/console/bills',
        tabs: [
          { id: 'ent-bill', label: '账单与充值', path: '/console/bills' },
          { id: 'm4-ent-bill', label: '企业月结账单', path: '/console/monthly-bills' },
        ],
      },
    ],
  },
];

/** 流程演示（演示环境帮助入口，非主菜单）。 */
export const FLOW = [
  { id: 'res-cluster', short: '算力接入', name: '算力资源接入', desc: '发现资源底座集群与资源池' },
  { id: 'model-list', short: '模型注册', name: '模型注册', desc: '注册模型与 Tokenizer' },
  { id: 'model-deploy', short: '模型部署', name: '模型部署', desc: '申请算力并启动推理' },
  { id: 'model-endpoint', short: '服务发布', name: '服务发布', desc: '配置与发布上游推理服务' },
  { id: 'goods-list', short: '商品上架', name: '商品上架', desc: '定义 SKU 与价格版本' },
  { id: 'ent-market', short: '企业采购', name: '商品市场', desc: '选购并下单开通' },
  { id: 'ent-key', short: 'API Key', name: '密钥管理', desc: '创建调用凭证' },
  { id: 'prod-realtime', short: '调用生产', name: '在线生产', desc: '网关推理并计量 Token' },
  { id: 'ent-usage', short: '用量计量', name: '用量分析', desc: '多维用量统计与预算' },
  { id: 'ent-bill', short: '账单结算', name: '账单结算', desc: '对账、账单与账务流水' },
];

export interface RouteMeta {
  route: string;
  groupId: string;
  group: string;
  entryId: string;
  entry: string;
  tab: string;
  path: string;
  legacyPath: string;
  enterprise: boolean;
}

function collect(groups: NavGroup[], enterprise: boolean): RouteMeta[] {
  const out: RouteMeta[] = [];
  for (const g of groups) {
    for (const item of g.items) {
      for (const tab of item.tabs) {
        out.push({
          route: tab.id, groupId: g.id, group: g.group, entryId: item.id, entry: item.tx,
          tab: tab.label, path: tab.path, legacyPath: '/' + tab.id, enterprise,
        });
      }
    }
  }
  return out;
}

export const ROUTE_META: RouteMeta[] = [...collect(NAV_GROUPS, false), ...collect(ENTERPRISE_NAV, true)];

const ROUTE_BY_ID: Record<string, RouteMeta> = {};
const ROUTE_BY_PATH: Record<string, RouteMeta> = {};
const ENTRY_BY_ID: Record<string, { item: NavItem; group: NavGroup; enterprise: boolean }> = {};
const ENTRY_BY_PATH: Record<string, { item: NavItem; group: NavGroup; enterprise: boolean }> = {};
const GROUP_ALIAS: Record<string, string> = {};
for (const g of [...NAV_GROUPS, ...ENTERPRISE_NAV]) {
  if (g.items.length && g.items[0].tabs.length) GROUP_ALIAS[g.id] = g.items[0].tabs[0].path;
}
// 上一版分组 ID 的别名路径继续兼容重定向。
Object.assign(GROUP_ALIAS, {
  customers: '/customers/clients', catalog: '/catalog/products', compute: '/compute/centers',
  'compute-models': '/compute/centers',
  models: '/models/repository', 'production-line': '/production-line/lines', planning: '/planning/plans',
  settlement: '/settlement/usage', 'cost-profit': '/cost/cost',
  dispatch: '/dispatch/realtime',
});
for (const g of NAV_GROUPS) {
  for (const item of g.items) {
    ENTRY_BY_ID[item.id] = { item, group: g, enterprise: false };
    ENTRY_BY_PATH[item.path] = { item, group: g, enterprise: false };
    for (const tab of item.tabs) { ROUTE_BY_ID[tab.id] = ROUTE_META.find(r => r.route === tab.id)!; ROUTE_BY_PATH[tab.path] = ROUTE_BY_ID[tab.id]; }
  }
}
for (const g of ENTERPRISE_NAV) {
  for (const item of g.items) {
    ENTRY_BY_ID[item.id] = { item, group: g, enterprise: true };
    ENTRY_BY_PATH[item.path] = { item, group: g, enterprise: true };
    for (const tab of item.tabs) { ROUTE_BY_ID[tab.id] = ROUTE_META.find(r => r.route === tab.id)!; ROUTE_BY_PATH[tab.path] = ROUTE_BY_ID[tab.id]; }
  }
}

/** 演示帮助里保留的旧流程路由。 */
export const FLOW_ROUTE = 'ops-flow';
export const FLOW_PATH = '/help/flow';

/** 旧集群/资源池兼容跳转所需的“已验证映射”（仅存在验证映射才跳新详情，禁止按名跳全厂池）。 */
export const VERIFIED_CLUSTER_MAP: Record<string, string> = {
  // clusterUid -> 新集群详情路径（验证映射非空才生效）。
};
export const VERIFIED_POOL_MAP: Record<string, string> = {
  // 旧资源池 ID -> 新工厂池路径（仅经一致性校验后写入；禁止按名称匹配）。
};

export const LEGACY_CLUSTER_DETAIL_ROUTE = 'legacy-cluster-detail';
export const LEGACY_CLUSTER_DETAIL_PATH = '/compute/legacy/cluster';
export const LEGACY_POOL_DETAIL_ROUTE = 'legacy-pool-detail';
export const LEGACY_POOL_DETAIL_PATH = '/compute/legacy/pool';

/** 节点接管详情（V2.1 C 阶段）：独立详情页，节点 ID 经 ?nodeId= 传入。 */
export const NODE_TAKEOVER_ROUTE = 'node-takeover';
export const NODE_TAKEOVER_PATH = '/compute/nodes/takeover';

export function routeMeta(route: string): RouteMeta | null {
  return ROUTE_BY_ID[route] || null;
}

export function entryOfRoute(route: string) {
  const m = routeMeta(route);
  return m ? { ...ENTRY_BY_ID[m.entryId], meta: m } : null;
}

export function pathOfRoute(route: string): string {
  if (route === FLOW_ROUTE) return FLOW_PATH;
  if (route === LEGACY_CLUSTER_DETAIL_ROUTE) return LEGACY_CLUSTER_DETAIL_PATH;
  if (route === LEGACY_POOL_DETAIL_ROUTE) return LEGACY_POOL_DETAIL_PATH;
  if (route === NODE_TAKEOVER_ROUTE) return NODE_TAKEOVER_PATH;
  return ROUTE_BY_ID[route]?.path || '/overview';
}

export interface PathResolution {
  route: string;
  /** 旧路径 / 入口别名路径需重定向到的规范路径。 */
  redirect?: string;
  found: boolean;
}

/** 解析浏览器路径：支持规范路径、入口别名路径、旧路由路径（/{oldRouteId}）与 #/ 兼容。 */
export function resolvePath(pathname: string): PathResolution {
  let raw = pathname || '/';
  if (!raw.startsWith('/')) raw = '/' + raw;
  const clean = raw.replace(/\/+$/, '') || '/';
  if (clean === '/' || clean === '/index.html') return { route: '', found: false };

  // 直接命中规范标签页路径。
  const byPath = ROUTE_BY_PATH[clean];
  if (byPath) return { route: byPath.route, found: true, redirect: pathOfRoute(byPath.route) === clean ? undefined : pathOfRoute(byPath.route) };

  // 旧路由路径（/ops-overview、/m3-charge、/m4-bill ...）。
  const seg = clean.slice(1);
  if (seg === FLOW_ROUTE || clean === FLOW_PATH) return { route: FLOW_ROUTE, found: true, redirect: clean === FLOW_PATH ? undefined : FLOW_PATH };
  if (ROUTE_BY_ID[seg]) return { route: seg, found: true, redirect: ROLE_PATH(seg) };

  // 入口别名路径（/customers、/settlement ...）。
  const byEntry = ENTRY_BY_PATH[clean];
  if (byEntry) return { route: byEntry.item.tabs[0].id, found: true, redirect: pathOfRoute(byEntry.item.tabs[0].id) === clean ? undefined : pathOfRoute(byEntry.item.tabs[0].id) };
  if (ENTRY_BY_ID[seg]) return { route: ENTRY_BY_ID[seg].item.tabs[0].id, found: true, redirect: ROLE_PATH(ENTRY_BY_ID[seg].item.tabs[0].id) };
  // 分组别名路径（/customers、/settlement、/enterprise ...）。
  if (GROUP_ALIAS[seg]) {
    const target = ROUTE_BY_PATH[GROUP_ALIAS[seg]];
    if (target) return { route: target.route, found: true, redirect: target.path };
  }
  // 旧集群/旧资源池的历史只读详情兼容页（D-04/D-05）。
  if (clean === LEGACY_CLUSTER_DETAIL_PATH) return { route: LEGACY_CLUSTER_DETAIL_ROUTE, found: true };
  if (clean === LEGACY_POOL_DETAIL_PATH) return { route: LEGACY_POOL_DETAIL_ROUTE, found: true };
  // 节点接管详情（C 阶段）：?nodeId= 由页面从 search params 解析。
  if (clean === NODE_TAKEOVER_PATH) return { route: NODE_TAKEOVER_ROUTE, found: true };
  return { route: '', found: false };
}

function ROLE_PATH(route: string): string | undefined {
  const canonical = pathOfRoute(route);
  return canonical === '/' + route ? undefined : canonical;
}

/** 旧路由 → 新入口标签页的完整映射（用于兼容跳转与文档）。 */
export const LEGACY_ROUTE_REDIRECTS: Record<string, string> = (
  ROUTE_META.reduce((acc, m) => { acc[m.route] = m.path; return acc; }, {} as Record<string, string>)
);

/** 所有企业控制台路由 ID。 */
export const ENTERPRISE_ROUTES = ROUTE_META.filter(m => m.enterprise).map(m => m.route);

export const ENTERPRISE_ROUTE_SET = new Set(ENTERPRISE_ROUTES);

/**
 * 旧集群详情跳转决策（D-04）：有已验证映射才跳新集群详情，否则进入历史只读页。
 */
export function clusterDetailRedirect(clusterUid: string): { target: string; verified: boolean } {
  const mapped = VERIFIED_CLUSTER_MAP[clusterUid];
  if (mapped) return { target: mapped, verified: true };
  return { target: LEGACY_CLUSTER_DETAIL_PATH, verified: false };
}

/**
 * 旧资源池跳转决策（D-05）：只进入历史池详情，禁止按名称跳到全厂池。
 */
export function poolDetailRedirect(_poolId: string, _poolName?: string): { target: string; historyOnly: boolean } {
  return { target: LEGACY_POOL_DETAIL_PATH, historyOnly: true };
}

/**
 * 旧路由兼容重定向：给定旧路由 ID，返回规范路径；保留查询参数与 hash 由调用方拼接。
 */
export function legacyRedirectTarget(routeId: string): string | null {
  if (routeId === FLOW_ROUTE) return FLOW_PATH;
  return pathOfRoute(routeId);
}
