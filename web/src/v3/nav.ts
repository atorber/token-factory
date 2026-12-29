/** V3.0 导航、页面注册表与路由元数据（7 个一级入口 / 21 页 / 20 个二级菜单）。 */

export type PageId =
  | 'P01' | 'P02' | 'P03' | 'P04' | 'P05' | 'P06' | 'P07' | 'P08' | 'P09' | 'P10' | 'P11'
  | 'P12' | 'P13' | 'P14' | 'P15' | 'P16' | 'P17' | 'P18' | 'P19' | 'P20' | 'P21';

export interface PageMeta {
  id: PageId;
  path: string;
  label: string;
  groupId: string;
  groupLabel: string;
}

export interface NavItemDef {
  pageId: PageId;
  path: string;
  label: string;
  icon: string;
}

export interface NavGroupDef {
  id: string;
  label: string;
  icon: string;
  direct?: boolean;
  items: NavItemDef[];
}

export const PAGE_META: PageMeta[] = [
  { id: 'P01', path: '/overview', label: '生产总览', groupId: 'overview', groupLabel: '生产总览' },
  { id: 'P02', path: '/compute/centers', label: '算力中心', groupId: 'compute', groupLabel: '算力管理' },
  { id: 'P03', path: '/compute/pool', label: '算力池', groupId: 'compute', groupLabel: '算力管理' },
  { id: 'P04', path: '/compute/clusters', label: '计算集群', groupId: 'compute', groupLabel: '算力管理' },
  { id: 'P05', path: '/compute/groups', label: '资源组', groupId: 'compute', groupLabel: '算力管理' },
  { id: 'P06', path: '/models/repository', label: '模型仓库', groupId: 'models', groupLabel: '模型管理' },
  { id: 'P07', path: '/models/recipes', label: '生产配方', groupId: 'models', groupLabel: '模型管理' },
  { id: 'P08', path: '/models/baselines', label: 'QA 基线', groupId: 'models', groupLabel: '模型管理' },
  { id: 'P09', path: '/planning/demands', label: '生产需求', groupId: 'production', groupLabel: '生产管理' },
  { id: 'P10', path: '/capacity/ledger', label: '产能台账', groupId: 'production', groupLabel: '生产管理' },
  { id: 'P11', path: '/production-line/lines', label: '生产线', groupId: 'production', groupLabel: '生产管理' },
  { id: 'P12', path: '/services/bindings', label: '模型服务', groupId: 'services', groupLabel: '服务管理' },
  { id: 'P13', path: '/services/apps', label: '业务应用', groupId: 'services', groupLabel: '服务管理' },
  { id: 'P14', path: '/services/requests', label: '请求记录', groupId: 'services', groupLabel: '服务管理' },
  { id: 'P15', path: '/analytics/production', label: '生产分析', groupId: 'analytics', groupLabel: '运营分析' },
  { id: 'P16', path: '/analytics/usage', label: '用量分析', groupId: 'analytics', groupLabel: '运营分析' },
  { id: 'P17', path: '/analytics/cost', label: '成本分析', groupId: 'analytics', groupLabel: '运营分析' },
  { id: 'P18', path: '/system/factory', label: '工厂设置', groupId: 'system', groupLabel: '系统管理' },
  { id: 'P19', path: '/system/users', label: '用户与权限', groupId: 'system', groupLabel: '系统管理' },
  { id: 'P20', path: '/system/alerts', label: '告警中心', groupId: 'system', groupLabel: '系统管理' },
  { id: 'P21', path: '/system/audit', label: '操作日志', groupId: 'system', groupLabel: '系统管理' },
];

export const NAV_GROUPS: NavGroupDef[] = [
  {
    id: 'overview', label: '生产总览', icon: 'bar-chart', direct: true,
    items: [{ pageId: 'P01', path: '/overview', label: '生产总览', icon: 'bar-chart' }],
  },
  {
    id: 'compute', label: '算力管理', icon: 'server',
    items: [
      { pageId: 'P02', path: '/compute/centers', label: '算力中心', icon: 'server' },
      { pageId: 'P03', path: '/compute/pool', label: '算力池', icon: 'cpu' },
      { pageId: 'P04', path: '/compute/clusters', label: '计算集群', icon: 'layers' },
      { pageId: 'P05', path: '/compute/groups', label: '资源组', icon: 'box' },
    ],
  },
  {
    id: 'models', label: '模型管理', icon: 'box',
    items: [
      { pageId: 'P06', path: '/models/repository', label: '模型仓库', icon: 'box' },
      { pageId: 'P07', path: '/models/recipes', label: '生产配方', icon: 'flask' },
      { pageId: 'P08', path: '/models/baselines', label: 'QA 基线', icon: 'shield' },
    ],
  },
  {
    id: 'production', label: '生产管理', icon: 'factory',
    items: [
      { pageId: 'P09', path: '/planning/demands', label: '生产需求', icon: 'calendar' },
      { pageId: 'P10', path: '/capacity/ledger', label: '产能台账', icon: 'clipboard' },
      { pageId: 'P11', path: '/production-line/lines', label: '生产线', icon: 'factory' },
    ],
  },
  {
    id: 'services', label: '服务管理', icon: 'layers',
    items: [
      { pageId: 'P12', path: '/services/bindings', label: '模型服务', icon: 'zap' },
      { pageId: 'P13', path: '/services/apps', label: '业务应用', icon: 'briefcase' },
      { pageId: 'P14', path: '/services/requests', label: '请求记录', icon: 'list' },
    ],
  },
  {
    id: 'analytics', label: '运营分析', icon: 'trending-up',
    items: [
      { pageId: 'P15', path: '/analytics/production', label: '生产分析', icon: 'activity' },
      { pageId: 'P16', path: '/analytics/usage', label: '用量分析', icon: 'bar-chart' },
      { pageId: 'P17', path: '/analytics/cost', label: '成本分析', icon: 'calculator' },
    ],
  },
  {
    id: 'system', label: '系统管理', icon: 'settings',
    items: [
      { pageId: 'P18', path: '/system/factory', label: '工厂设置', icon: 'building' },
      { pageId: 'P19', path: '/system/users', label: '用户与权限', icon: 'users' },
      { pageId: 'P20', path: '/system/alerts', label: '告警中心', icon: 'bell' },
      { pageId: 'P21', path: '/system/audit', label: '操作日志', icon: 'clipboard' },
    ],
  },
];

export const PAGE_BY_PATH: Record<string, PageMeta> = Object.fromEntries(PAGE_META.map((p) => [p.path, p]));
export const PAGE_BY_ID: Record<string, PageMeta> = Object.fromEntries(PAGE_META.map((p) => [p.id, p]));

export function pageMetaOfPath(path: string): PageMeta | null {
  const clean = path.split('?')[0].replace(/\/+$/, '') || '/';
  return PAGE_BY_PATH[clean] || null;
}

export function basePath(path: string): string {
  return path.split('?')[0].replace(/\/+$/, '') || '/';
}

export const PAGES_BY_GROUP: Record<string, string[]> = NAV_GROUPS.reduce((acc, g) => {
  acc[g.id] = g.items.map((i) => i.path);
  return acc;
}, {} as Record<string, string[]>);