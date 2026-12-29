/**
 * V4 导航与页面元数据（契约冻结：8 个一级入口 / 30 个二级菜单 / 31 个页面）。
 * 路径严格对应 qa/v4/IMPLEMENTATION-PLAN.md §3。
 */
import { canAccessPage, type Role } from './permissions';

export type PageId =
  | 'overview'
  | 'compute-centers'
  | 'compute-pool'
  | 'compute-clusters'
  | 'compute-groups'
  | 'models-repository'
  | 'models-images'
  | 'models-recipes'
  | 'models-qa'
  | 'production-products'
  | 'production-lines'
  | 'production-customers'
  | 'production-demands'
  | 'production-ledger'
  | 'scheduling-gateway'
  | 'scheduling-policies'
  | 'scheduling-requests'
  | 'monitoring-compute'
  | 'monitoring-clusters'
  | 'monitoring-lines'
  | 'monitoring-products'
  | 'monitoring-gateway'
  | 'monitoring-alerts'
  | 'analytics-production'
  | 'analytics-efficiency'
  | 'analytics-quality'
  | 'analytics-cost'
  | 'analytics-customers'
  | 'system-factory'
  | 'system-users'
  | 'system-audit';

export interface PageMeta {
  id: PageId;
  code: string;
  title: string;
  path: string;
  groupId: string;
  groupLabel: string;
  icon: string;
  owner: string;
  description: string;
}

export interface NavGroupMeta {
  id: string;
  label: string;
  icon: string;
  /** 直达入口（生产总览）只含一个页面，不在侧栏折叠。 */
  direct?: boolean;
  items: PageMeta[];
}

const PAGES: PageMeta[] = [
  { id: 'overview', code: 'P01', title: '生产总览', path: '/overview', groupId: 'overview', groupLabel: '生产总览', icon: 'overview', owner: 'gg', description: '全厂运营入口：核心指标、生产趋势、资源运营、产品线运营与异常待办。' },

  { id: 'compute-centers', code: 'P02', title: '算力中心', path: '/compute/centers', groupId: 'compute', groupLabel: '算力管理', icon: 'center', owner: '算力与模型', description: '中心、工厂、已交付节点与未分配资源。' },
  { id: 'compute-pool', code: 'P03', title: '算力池', path: '/compute/pool', groupId: 'compute', groupLabel: '算力管理', icon: 'pool', owner: '算力与模型', description: '按型号、接入、健康与占用筛选节点，接管与维护。' },
  { id: 'compute-clusters', code: 'P04', title: '计算集群', path: '/compute/clusters', groupId: 'compute', groupLabel: '算力管理', icon: 'cluster', owner: '算力与模型', description: '同构 Kubernetes 集群、成员、健康与任务。' },
  { id: 'compute-groups', code: 'P05', title: '资源组', path: '/compute/groups', groupId: 'compute', groupLabel: '算力管理', icon: 'group', owner: '算力与模型', description: '整机划组、角色范围、隔离与关联生产线。' },

  { id: 'models-repository', code: 'P06', title: '模型仓库', path: '/models/repository', groupId: 'models', groupLabel: '模型管理', icon: 'model', owner: '算力与模型', description: '模型、版本与权重版本三级资产。' },
  { id: 'models-images', code: 'P07', title: '推理镜像', path: '/models/images', groupId: 'models', groupLabel: '模型管理', icon: 'image', owner: '算力与模型', description: '按机型与框架管理推理镜像版本及启停。' },
  { id: 'models-recipes', code: 'P08', title: '生产配方', path: '/models/recipes', groupId: 'models', groupLabel: '模型管理', icon: 'recipe', owner: '算力与模型', description: '权重、镜像、机型、拓扑与推理参数组成生产单元。' },
  { id: 'models-qa', code: 'P09', title: 'QA 评测', path: '/models/qa', groupId: 'models', groupLabel: '模型管理', icon: 'qa', owner: '算力与模型', description: '评测记录、标准基线与场景基线。' },

  { id: 'production-products', code: 'P10', title: '产品线', path: '/production/products', groupId: 'production', groupLabel: '生产管理', icon: 'product', owner: '生产与调度', description: '产品规格、准入、产线聚合与交付状态。' },
  { id: 'production-lines', code: 'P11', title: '生产线', path: '/production/lines', groupId: 'production', groupLabel: '生产管理', icon: 'line', owner: '生产与调度', description: '建线、扩缩、预热、暂停、恢复与释放。' },
  { id: 'production-customers', code: 'P12', title: '客户管理', path: '/production/customers', groupId: 'production', groupLabel: '生产管理', icon: 'customer', owner: '生产与调度', description: '客户档案、需求与保障概览。' },
  { id: 'production-demands', code: 'P13', title: '生产需求', path: '/production/demands', groupId: 'production', groupLabel: '生产管理', icon: 'demand', owner: '生产与调度', description: '需求录入、五类折算、评估与确认保障。' },
  { id: 'production-ledger', code: 'P14', title: '产能台账', path: '/production/ledger', groupId: 'production', groupLabel: '生产管理', icon: 'ledger', owner: '生产与调度', description: '逐窗计算有效、保障、剩余与缺口。' },

  { id: 'scheduling-gateway', code: 'P15', title: '推理网关', path: '/scheduling/gateway', groupId: 'scheduling', groupLabel: '生产调度', icon: 'gateway', owner: '生产与调度', description: '入口状态、健康目标、模拟调用与追踪。' },
  { id: 'scheduling-policies', code: 'P16', title: '调度策略', path: '/scheduling/policies', groupId: 'scheduling', groupLabel: '生产调度', icon: 'policy', owner: '生产与调度', description: '轮询、加权轮询、指定生产线策略与版本。' },
  { id: 'scheduling-requests', code: 'P17', title: '请求记录', path: '/scheduling/requests', groupId: 'scheduling', groupLabel: '生产调度', icon: 'request', owner: '生产与调度', description: '请求、追踪、尝试与处理量明细。' },

  { id: 'monitoring-compute', code: 'P18', title: '算力监控', path: '/monitoring/compute', groupId: 'monitoring', groupLabel: '生产监控', icon: 'monitor', owner: '监控分析与系统', description: '节点与单卡计算、显存、温度、功耗与健康。' },
  { id: 'monitoring-clusters', code: 'P19', title: '集群监控', path: '/monitoring/clusters', groupId: 'monitoring', groupLabel: '生产监控', icon: 'cluster', owner: '监控分析与系统', description: '节点健康、分组占用、资源余量与调度任务。' },
  { id: 'monitoring-lines', code: 'P20', title: '生产线监控', path: '/monitoring/lines', groupId: 'monitoring', groupLabel: '生产监控', icon: 'line', owner: '监控分析与系统', description: '实例健康、吞吐、命中率、队列与传输瓶颈。' },
  { id: 'monitoring-products', code: 'P21', title: '产品线监控', path: '/monitoring/products', groupId: 'monitoring', groupLabel: '生产监控', icon: 'product', owner: '监控分析与系统', description: '有效与实时可持续产能、负载与保障风险。' },
  { id: 'monitoring-gateway', code: 'P22', title: '网关监控', path: '/monitoring/gateway', groupId: 'monitoring', groupLabel: '生产监控', icon: 'gateway', owner: '监控分析与系统', description: 'QPS、RPM、TPM、延迟分位数与错误分布。' },
  { id: 'monitoring-alerts', code: 'P23', title: '告警中心', path: '/monitoring/alerts', groupId: 'monitoring', groupLabel: '生产监控', icon: 'alert', owner: '监控分析与系统', description: '当前、历史告警与规则管理。' },

  { id: 'analytics-production', code: 'P24', title: '生产分析', path: '/analytics/production', groupId: 'analytics', groupLabel: '运营分析', icon: 'analytics', owner: '监控分析与系统', description: '供需、产能、吞吐、处理量、命中率与峰值。' },
  { id: 'analytics-efficiency', code: 'P25', title: '效率分析', path: '/analytics/efficiency', groupId: 'analytics', groupLabel: '运营分析', icon: 'efficiency', owner: '监控分析与系统', description: '部署率、利用率、产能利用率与单卡效率。' },
  { id: 'analytics-quality', code: 'P26', title: '质量分析', path: '/analytics/quality', groupId: 'analytics', groupLabel: '运营分析', icon: 'quality', owner: '监控分析与系统', description: '评测结论、TTFT、TPOT、成功与超时中断。' },
  { id: 'analytics-cost', code: 'P27', title: '成本分析', path: '/analytics/cost', groupId: 'analytics', groupLabel: '运营分析', icon: 'cost', owner: '监控分析与系统', description: '租金、卡时、五类成本守恒与统一单位成本。' },
  { id: 'analytics-customers', code: 'P28', title: '客户分析', path: '/analytics/customers', groupId: 'analytics', groupLabel: '运营分析', icon: 'customer', owner: '监控分析与系统', description: '客户需求、保障、使用率、处理量与风险时长。' },

  { id: 'system-factory', code: 'P29', title: '工厂设置', path: '/system/factory', groupId: 'system', groupLabel: '系统管理', icon: 'settings', owner: '监控分析与系统', description: '工厂名称、编码、中心、时区、负责人与网关摘要。' },
  { id: 'system-users', code: 'P30', title: '用户与权限', path: '/system/users', groupId: 'system', groupLabel: '系统管理', icon: 'users', owner: '监控分析与系统', description: '用户、工厂、组织、固定角色与状态。' },
  { id: 'system-audit', code: 'P31', title: '操作日志', path: '/system/audit', groupId: 'system', groupLabel: '系统管理', icon: 'audit', owner: '监控分析与系统', description: '操作时间、人员、对象、动作、结果与关联任务。' },
];

export const PAGE_META: Record<PageId, PageMeta> = PAGES.reduce((acc, p) => {
  acc[p.id] = p;
  return acc;
}, {} as Record<PageId, PageMeta>);

export const PAGE_LIST: PageMeta[] = PAGES;

export const PAGE_BY_ID: Record<PageId, PageMeta> = PAGE_META;

/** 路径 → 页面元数据。 */
export const PAGE_BY_PATH: Record<string, PageMeta> = PAGES.reduce((acc, p) => {
  acc[p.path] = p;
  return acc;
}, {} as Record<string, PageMeta>);

const GROUP_ORDER: Array<{ id: string; label: string; icon: string; direct?: boolean }> = [
  { id: 'overview', label: '生产总览', icon: 'overview', direct: true },
  { id: 'compute', label: '算力管理', icon: 'compute' },
  { id: 'models', label: '模型管理', icon: 'model' },
  { id: 'production', label: '生产管理', icon: 'production' },
  { id: 'scheduling', label: '生产调度', icon: 'scheduling' },
  { id: 'monitoring', label: '生产监控', icon: 'monitoring' },
  { id: 'analytics', label: '运营分析', icon: 'analytics' },
  { id: 'system', label: '系统管理', icon: 'system' },
];

export const NAV_GROUPS: NavGroupMeta[] = GROUP_ORDER.map((g) => ({
  id: g.id,
  label: g.label,
  icon: g.icon,
  direct: g.direct,
  items: PAGES.filter((p) => p.groupId === g.id),
}));

export function pageMetaOfPath(pathname: string): PageMeta | null {
  let path = pathname.split('?')[0].split('#')[0];
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return PAGE_BY_PATH[path] || null;
}

/** 按角色过滤后的导航组（空组隐藏）。 */
export function navGroupsForRole(role: Role): NavGroupMeta[] {
  return NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((p) => canAccessPage(role, p.id)),
  })).filter((g) => g.items.length > 0);
}

export function pageMetaById(id: PageId): PageMeta {
  return PAGE_META[id];
}