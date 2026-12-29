import type { Identity, V3State } from './mock/types';
import { PAGE_BY_PATH, PAGE_META, basePath, type PageMeta } from './nav';
import { APP_OWNER_ALLOWED_PATHS, canAccessPath, defaultLandingPath, IDENTITY_META, allowedServiceIds, deptScopeIds } from './permissions';
import { deptForAppId, deptOfGrant, deptOfGuarantee, deptOfRequest, resolveDept } from './mock/depts';

export interface RouteResolution {
  kind: 'page' | 'no_permission' | 'not_found';
  page: PageMeta | null;
  path: string;
  query: URLSearchParams;
  fullPath: string;
  forbiddenPath?: string;
  redirectTo?: string;
  notice?: string;
  noticeTone?: 'ok' | 'err' | 'warn' | '';
}

/** 旧入口 → V3 规范路径（按 02-pages 导航迁移规范）。 */
const LEGACY_EXACT: Record<string, { target: string; notice?: string }> = {
  // 旧入口别名与子路径
  '/compute': { target: '/compute/centers' },
  '/compute/build': { target: '/compute/centers' },
  '/compute/nodes': { target: '/compute/pool' },
  '/compute/demands': { target: '/compute/centers' },
  '/compute/operations': { target: '/compute/pool' },
  '/compute/cluster': { target: '/compute/clusters' },
  '/compute/legacy/cluster': { target: '/compute/clusters' },
  '/compute/legacy/pool': { target: '/compute/pool' },
  '/compute/nodes/takeover': { target: '/compute/pool' },
  '/supply/supply': { target: '/capacity/ledger' },
  '/models': { target: '/models/repository' },
  '/models/evaluation': { target: '/models/baselines' },
  '/quality': { target: '/models/recipes' },
  '/quality/quality': { target: '/models/recipes' },
  '/production-line/placement': { target: '/production-line/lines' },
  '/production-line/endpoint-tech': { target: '/production-line/lines' },
  '/production-line/deploy': { target: '/production-line/lines' },
  '/production-line/endpoints': { target: '/production-line/lines' },
  '/planning': { target: '/planning/demands' },
  '/planning/plans': { target: '/planning/demands' },
  '/planning/cache-stress': { target: '/models/recipes' },
  '/capacity': { target: '/capacity/ledger' },
  '/capacity/locks': { target: '/capacity/ledger' },
  '/capacity/snapshot': { target: '/capacity/ledger' },
  '/capacity/overview': { target: '/capacity/ledger' },
  '/dispatch': { target: '/services/requests' },
  '/dispatch/realtime': { target: '/services/requests' },
  '/dispatch/trace': { target: '/services/requests' },
  '/dispatch/routing': { target: '/services/bindings' },
  '/dispatch/policies': { target: '/services/bindings' },
  '/dispatch/replay': { target: '/services/requests' },
  '/dispatch/batch-tasks': { target: '/services/requests', notice: '批量任务已退出 V3.0 MVP，已跳转到请求记录。' },
  '/dispatch/batch-legacy': { target: '/overview', notice: '批量入口已退出 V3.0 MVP，已跳转到生产总览。' },
  // 旧用量/成本入口按权限转 P16/P17
  '/settlement': { target: '/analytics/usage' },
  '/settlement/usage': { target: '/analytics/usage' },
  '/settlement/fees': { target: '/analytics/cost' },
  '/settlement/export': { target: '/analytics/usage' },
  '/settlement/accounts': { target: '/overview', notice: '账户与结算已退出 V3.0 MVP，已跳转到生产总览。' },
  '/settlement/bills': { target: '/overview', notice: '账单结算已退出 V3.0 MVP，已跳转到生产总览。' },
  '/settlement/reconciliation': { target: '/overview', notice: '对账差异已退出 V3.0 MVP，已跳转到生产总览。' },
  '/settlement/cost-reconciliation': { target: '/overview', notice: '对账已退出 V3.0 MVP，已跳转到生产总览。' },
  '/cost/cost': { target: '/analytics/cost' },
  '/cost': { target: '/analytics/cost' },
  '/profit/profit': { target: '/analytics/cost' },
  '/profit': { target: '/analytics/cost' },
  // 系统旧入口
  '/organization': { target: '/system/factory' },
  '/system/departments': { target: '/system/factory' },
  '/system/members': { target: '/system/users' },
  '/system/roles': { target: '/system/users' },
  '/system/audit/ops': { target: '/system/audit' },
  '/alerts': { target: '/system/alerts' },
  '/audit': { target: '/system/audit' },
  // 旧路由 ID（/{routeId}）
  '/ops-overview': { target: '/overview' },
  '/compute-centers': { target: '/compute/centers' },
  '/compute-build': { target: '/compute/centers' },
  '/compute-pool': { target: '/compute/pool' },
  '/res-node': { target: '/compute/pool' },
  '/compute-clusters': { target: '/compute/clusters' },
  '/compute-cluster': { target: '/compute/clusters' },
  '/res-cluster': { target: '/compute/clusters' },
  '/compute-groups': { target: '/compute/groups' },
  '/compute-demands': { target: '/compute/centers' },
  '/m1-supply': { target: '/capacity/ledger' },
  '/compute-operations': { target: '/compute/pool' },
  '/model-list': { target: '/models/repository' },
  '/model-eval': { target: '/models/baselines' },
  '/m1-quality': { target: '/models/recipes' },
  '/m1-line': { target: '/production-line/lines' },
  '/line-placement': { target: '/production-line/lines' },
  '/endpoint-tech': { target: '/production-line/lines' },
  '/model-deploy': { target: '/production-line/lines' },
  '/model-endpoint': { target: '/production-line/lines' },
  '/m2-plan': { target: '/planning/demands' },
  '/m2-lowhit': { target: '/models/recipes' },
  '/m2-capacity': { target: '/capacity/ledger' },
  '/m2-reservation': { target: '/capacity/ledger' },
  '/m1-capacity': { target: '/capacity/ledger' },
  '/prod-capacity': { target: '/capacity/ledger' },
  '/service-bindings': { target: '/services/bindings' },
  '/service-apps': { target: '/services/bindings', notice: '业务应用入口已下线，已转到模型服务' },
  '/prod-realtime': { target: '/services/requests' },
  '/m3-trace': { target: '/services/requests' },
  '/dispatch-batch': { target: '/overview', notice: '批量入口已退出 V3.0 MVP，已跳转到生产总览。' },
  '/m3-batch': { target: '/overview', notice: '批量入口已退出 V3.0 MVP，已跳转到生产总览。' },
  '/prod-batch': { target: '/overview', notice: '批量入口已退出 V3.0 MVP，已跳转到生产总览。' },
  '/prod-route': { target: '/services/bindings' },
  '/m3-policy': { target: '/services/bindings' },
  '/m3-replay': { target: '/services/requests' },
  '/usage-fees': { target: '/analytics/usage' },
  '/m3-usage': { target: '/analytics/usage' },
  '/m3-charge': { target: '/analytics/cost' },
  '/m3-export': { target: '/analytics/usage' },
  '/accounts': { target: '/analytics/cost' },
  '/m3-account': { target: '/overview', notice: '账户管理已退出 V3.0 MVP，已跳转到生产总览。' },
  '/bills': { target: '/overview', notice: '账单结算已退出 V3.0 MVP，已跳转到生产总览。' },
  '/m4-bill': { target: '/overview', notice: '账单结算已退出 V3.0 MVP，已跳转到生产总览。' },
  '/m3-reconcile': { target: '/overview', notice: '财务对账已退出 V3.0 MVP，已跳转到生产总览。' },
  '/m4-reconcile': { target: '/overview', notice: '财务对账已退出 V3.0 MVP，已跳转到生产总览。' },
  '/m4-cost': { target: '/analytics/cost' },
  '/m4-profit': { target: '/analytics/cost' },
  '/identity-factory': { target: '/system/factory' },
  '/identity-departments': { target: '/system/factory' },
  '/identity-members': { target: '/system/users' },
  '/identity-roles': { target: '/system/users' },
  '/ops-alert': { target: '/system/alerts' },
  '/identity-audit': { target: '/system/audit' },
  '/ops-audit': { target: '/system/audit' },
};

/** 已退出 MVP 的商务/企业/批量/结算入口分组 → 统一提示。 */
const EXITED_PREFIXES = ['/customers', '/sales', '/catalog', '/pricing', '/console', '/help', '/enterprise', '/finance', '/batch'];
const EXITED_EXACT = new Set(['/customers', '/sales', '/catalog', '/pricing', '/console', '/enterprise', '/finance', '/dispatch/batch-tasks']);

export const OBJECT_TYPES: Record<string, { type: string; label: string; list: (state: V3State) => Array<{ id: string }> }> = {
  '/compute/centers': { type: 'center', label: '算力中心', list: (s) => [...s.centers, ...(s.factory ? [s.factory] : []), ...s.nodes] },
  '/compute/pool': { type: 'node', label: '节点', list: (s) => s.nodes },
  '/compute/clusters': { type: 'cluster', label: '计算集群', list: (s) => s.clusters },
  '/compute/groups': { type: 'group', label: '资源组', list: (s) => s.groups },
  '/models/repository': { type: 'model', label: '模型', list: (s) => s.models },
  '/models/images': { type: 'imageVersion', label: '推理镜像', list: (s) => s.imageVersions || [] },
  '/models/recipes': { type: 'recipe', label: '配方', list: (s) => s.recipes },
  '/models/baselines': { type: 'baseline', label: 'QA 基线', list: (s) => s.baselines },
  '/planning/demands': { type: 'demand', label: '生产需求', list: (s) => s.demands },
  '/capacity/ledger': { type: 'service', label: '模型服务', list: (s) => s.services },
  '/production-line/lines': { type: 'line', label: '产线', list: (s) => s.lines },
  '/services/bindings': { type: 'service', label: '模型服务', list: (s) => s.services },
  '/services/requests': { type: 'request', label: '请求', list: (s) => s.requests },
  '/system/users': { type: 'user', label: '用户', list: (s) => s.users },
  '/system/alerts': { type: 'alert', label: '告警', list: (s) => s.alerts },
};

function objectVisible(state: V3State, identity: Identity, type: string, id: string): boolean {
  if (identity === 'operator') return true;
  if (type === 'app') {
    const app = state.apps.find((a) => a.id === id);
    const depts = deptScopeIds(state, identity) || [];
    return !!app && depts.includes(app.dept);
  }
  if (type === 'request') {
    const r = state.requests.find((x) => x.id === id);
    const depts = deptScopeIds(state, identity) || [];
    return !!r && depts.includes(deptOfRequest(r, state.apps));
  }
  if (type === 'service') return (allowedServiceIds(state, identity) || []).includes(id);
  if (type === 'alert') return false;
  if (type === 'user') return false;
  return false;
}

function existsForType(state: V3State, type: string, id: string): boolean {
  switch (type) {
    case 'center': return state.centers.some((x) => x.id === id) || (state.factory?.id === id);
    case 'node': return state.nodes.some((x) => x.id === id);
    case 'cluster': return state.clusters.some((x) => x.id === id);
    case 'group': return state.groups.some((x) => x.id === id);
    case 'model': return state.models.some((x) => x.id === id);
    case 'recipe': return state.recipes.some((x) => x.id === id);
    case 'baseline': return state.baselines.some((x) => x.id === id);
    case 'demand': return state.demands.some((x) => x.id === id);
    case 'line': return state.lines.some((x) => x.id === id);
    case 'service': return state.services.some((x) => x.id === id);
    case 'imageVersion': return (state.imageVersions || []).some((x) => x.id === id);
    case 'app': return state.apps.some((x) => x.id === id);
    case 'request': return state.requests.some((x) => x.id === id);
    case 'user': return state.users.some((x) => x.id === id);
    case 'alert': return state.alerts.some((x) => x.id === id);
    default: return false;
  }
}

function normalizePath(raw: string): string {
  let p = raw || '/';
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/+/g, '/');
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p || '/';
}

function joinPath(base: string, query: URLSearchParams): string {
  const qs = query.toString();
  return qs ? `${base}?${qs}` : base;
}

interface InternalResult extends RouteResolution {
  internalNotice?: string;
  internalTone?: 'ok' | 'err' | 'warn' | '';
}

export const LEGACY_APPS_NOTICE = '业务应用入口已下线，已转到模型服务';

/** 旧业务应用入口安全跳转：能识别关联服务且当前身份有权访问时带 ?service=，否则回模型服务列表/允许落地页/无权限提示。 */
function resolveLegacyApps(state: V3State, identity: Identity, pathname: string, query: URLSearchParams, depth: number): InternalResult {
  const segs = pathname.split('/').filter(Boolean);
  const extra = segs.slice(2);
  const rawApp = query.get('app') || query.get('id') || (extra.length ? extra[extra.length - 1] : '');
  let serviceId: string | null = null;
  if (rawApp) {
    if (state.services.some((s) => s.id === rawApp)) {
      serviceId = rawApp;
    } else {
      const dept = resolveDept(rawApp, state.apps);
      const nowMs = Date.parse(state.clock);
      const grant = state.grants.find((g) => g.status === 'active'
        && (g.appId === rawApp || deptOfGrant(g, state.apps) === dept)
        && Date.parse(g.validFrom) <= nowMs && (!g.validTo || Date.parse(g.validTo) >= nowMs));
      const guar = state.guarantees.find((g) => g.status === 'active' && (g.appId === rawApp || deptOfGuarantee(g, state.apps) === dept));
      if (grant?.serviceId) serviceId = grant.serviceId;
      else if (guar?.serviceId) serviceId = guar.serviceId;
      else if (dept !== '未分配部门') {
        const dg = state.grants.find((g) => g.status === 'active' && deptOfGrant(g, state.apps) === dept && state.services.some((s) => s.id === g.serviceId));
        if (dg) serviceId = dg.serviceId;
      }
    }
  }
  if (!canAccessPath(state, identity, '/services/bindings')) {
    const landing = defaultLandingPath(identity);
    if (landing !== '/services/bindings' && canAccessPath(state, identity, landing)) {
      const res = resolveInternal(state, identity, landing, new URLSearchParams(), depth + 1);
      return { ...res, redirectTo: res.fullPath, notice: LEGACY_APPS_NOTICE, noticeTone: 'warn' };
    }
    const full = '/services/bindings';
    return {
      kind: 'no_permission', page: PAGE_BY_PATH[full] || null, path: full,
      query: new URLSearchParams(), fullPath: full, forbiddenPath: full,
      notice: LEGACY_APPS_NOTICE, noticeTone: 'warn',
    };
  }
  const q = new URLSearchParams();
  const allowed = allowedServiceIds(state, identity);
  const canSee = !!serviceId && (identity === 'operator' || (allowed || []).includes(serviceId)) && state.services.some((s) => s.id === serviceId);
  if (canSee && serviceId) q.set('service', serviceId);
  const res = resolveInternal(state, identity, '/services/bindings', q, depth + 1);
  return { ...res, redirectTo: joinPath('/services/bindings', q), notice: LEGACY_APPS_NOTICE, noticeTone: 'warn' };
}

export function resolveRoute(state: V3State, identity: Identity, rawPathname: string, rawSearch: string): RouteResolution {
  const initialQuery = new URLSearchParams(rawSearch || '');
  if (!rawPathname || rawPathname === '/' || rawPathname === '/index.html') {
    const target = defaultLandingPath(identity);
    return {
      kind: 'page', page: PAGE_BY_PATH[target] || null, path: target,
      query: initialQuery, fullPath: joinPath(target, initialQuery), redirectTo: joinPath(target, initialQuery),
    };
  }
  return resolveInternal(state, identity, rawPathname, initialQuery, 0) as RouteResolution;
}

function resolveInternal(
  state: V3State,
  identity: Identity,
  rawPathname: string,
  query: URLSearchParams,
  depth: number,
): InternalResult {
  const pathname = normalizePath(rawPathname);
  let notice = '';
  let tone: 'ok' | 'err' | 'warn' | '' = '';
  let targetPath: string | null = null;
  let targetQuery = new URLSearchParams(query.toString());
  let explicitRedirect = false;

  // 0. 已下线的业务应用入口（含 /services/apps/...、?app=A01、?id=A01 等）安全重定向
  if (pathname === '/services/apps' || pathname.startsWith('/services/apps/')) {
    if (depth > 4) {
      return {
        kind: 'no_permission', page: PAGE_BY_PATH['/services/bindings'] || null, path: '/services/bindings',
        query: new URLSearchParams(), fullPath: '/services/bindings', forbiddenPath: '/services/bindings',
        notice: LEGACY_APPS_NOTICE, noticeTone: 'warn',
      };
    }
    return resolveLegacyApps(state, identity, pathname, targetQuery, depth);
  }

  // 1. 规范路径（含带对象 ID 的尾段）
  const exact = PAGE_BY_PATH[pathname];
  if (exact) {
    targetPath = pathname;
  } else {
    // 2. 规范路径前缀 + 尾段对象 ID：/compute/clusters/K-NV
    const segs = pathname.split('/').filter(Boolean);
    let matchedBase: string | null = null;
    for (let i = segs.length; i >= 1; i--) {
      const cand = '/' + segs.slice(0, i).join('/');
      if (PAGE_BY_PATH[cand]) { matchedBase = cand; break; }
    }
    if (matchedBase && segs.length > matchedBase.split('/').filter(Boolean).length) {
      const extra = segs.slice(matchedBase.split('/').filter(Boolean).length);
      const objDef = OBJECT_TYPES[matchedBase];
      const id = extra[extra.length - 1];
      targetPath = matchedBase;
      if (objDef && !targetQuery.get('id')) targetQuery.set('id', id);
      explicitRedirect = true;
    }
    if (!targetPath) {
      // 3. 旧路由/旧路径映射（先精确后最长前缀）
      const exactLegacy = LEGACY_EXACT[pathname];
      if (exactLegacy) {
        targetPath = exactLegacy.target;
        notice = exactLegacy.notice || '';
        explicitRedirect = true;
      } else if (exactLegacy === undefined) {
        for (let i = segs.length; i >= 1; i--) {
          const cand = '/' + segs.slice(0, i).join('/');
          if (LEGACY_EXACT[cand]) {
            const mapped = LEGACY_EXACT[cand];
            const rest = segs.slice(i);
            targetPath = mapped.target;
            notice = mapped.notice || '';
            if (rest.length > 0) {
              const objDef = OBJECT_TYPES[mapped.target];
              if (objDef && !targetQuery.get('id')) targetQuery.set('id', rest[rest.length - 1]);
            }
            explicitRedirect = true;
            break;
          }
        }
      }
    }
    if (!targetPath) {
      // 4. 已退出 MVP 的旧分组/入口
      const seg0 = '/' + (segs[0] || '');
      if (EXITED_EXACT.has(pathname) || EXITED_PREFIXES.some((pre) => pathname === pre || pathname.startsWith(pre + '/')) || EXITED_EXACT.has(seg0)) {
        targetPath = '/overview';
        notice = '该旧入口已退出 V3.0 MVP，已跳转到生产总览。';
        explicitRedirect = true;
      }
    }
    if (!targetPath) {
      return {
        kind: 'not_found', page: null, path: pathname, query: targetQuery,
        fullPath: joinPath(pathname, targetQuery),
      };
    }
  }

  // 旧对象深链含 app 信息：安全降级为部门筛选并说明原因（请求记录/操作日志）
  if ((targetPath === '/services/requests' || targetPath === '/system/audit') && targetQuery.get('app')) {
    const appRef = targetQuery.get('app') || '';
    const dept = resolveDept(appRef, state.apps);
    targetQuery.delete('app');
    if (dept && dept !== '未分配部门') {
      if (!targetQuery.get('dept')) targetQuery.set('dept', dept);
      notice = notice || `业务应用入口已下线，已按部门「${dept}」展示。`;
    } else {
      notice = notice || '业务应用入口已下线，已移除应用筛选条件。';
    }
    tone = 'warn';
    explicitRedirect = true;
  }

  // 对象 ID 校验（?id= 或旧路径段）
  const objDef = OBJECT_TYPES[targetPath];
  const id = targetQuery.get('id');
  if (objDef && id) {
    const exists = existsForType(state, objDef.type, id);
    const visible = exists && objectVisible(state, identity, objDef.type, id);
    if (!visible) {
      const q2 = new URLSearchParams(targetQuery.toString());
      q2.delete('id');
      const reason = !exists
        ? `${objDef.label} ${id} 不存在（可能已重置或尚未创建），已返回列表页。`
        : `无权查看${objDef.label} ${id}，已返回列表页。`;
      const cleaned = resolveInternal(state, identity, targetPath, q2, depth + 1);
      return {
        ...cleaned,
        redirectTo: joinPath(targetPath, q2),
        notice: notice ? `${notice} ${reason}` : reason,
        noticeTone: 'warn',
      };
    }
  }

  const fullPath = joinPath(targetPath, targetQuery);
  // 权限判断（对最终目标路径）
  if (!canAccessPath(state, identity, targetPath)) {
    const page = PAGE_BY_PATH[targetPath] || null;
    const res: InternalResult = {
      kind: 'no_permission', page, path: targetPath, query: targetQuery,
      fullPath, forbiddenPath: fullPath,
      notice: notice || undefined, noticeTone: notice ? tone || 'warn' : undefined,
      redirectTo: explicitRedirect ? fullPath : undefined,
    };
    return res;
  }

  const page = PAGE_BY_PATH[targetPath];
  if (!page) {
    return { kind: 'not_found', page: null, path: targetPath, query: targetQuery, fullPath };
  }
  return {
    kind: 'page', page, path: targetPath, query: targetQuery, fullPath,
    redirectTo: explicitRedirect || fullPath !== joinPath(normalizePath(pathname), new URLSearchParams(query.toString()))
      ? fullPath : undefined,
    notice: notice || undefined, noticeTone: notice ? 'warn' : undefined,
  };
}

export function pageIdForPath(path: string): string {
  const m = PAGE_META.find((p) => p.path === basePath(path));
  return m ? m.id : '';
}

export function allowedLandingFor(identity: Identity): string {
  return IDENTITY_META[identity].defaultPath;
}

export { APP_OWNER_ALLOWED_PATHS };