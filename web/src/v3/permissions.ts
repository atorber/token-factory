import type { Identity, IdentityInfo, V3State } from './mock/types';
import { NAV_GROUPS, PAGE_BY_PATH, basePath, type NavGroupDef, type NavItemDef, type PageMeta } from './nav';
import { parseMs } from './mock/time';
import { searchObjects, type SearchHit } from './mock/selectors';
import { deptOfGrant, deptOfRequest, resolveDept } from './mock/depts';

export const IDENTITY_META: Record<Identity, IdentityInfo> = {
  operator: {
    key: 'operator',
    userId: 'u-operator',
    name: '综合操作员',
    roleLabel: '综合操作员 · 全部 21 页与全部动作（含成本）',
    dept: '平台运营',
    defaultPath: '/overview',
  },
  appowner: {
    key: 'appowner',
    userId: 'u-appowner',
    name: '林晓',
    roleLabel: '部门负责人（客服部）',
    dept: '客服部',
    appId: 'A01',
    defaultPath: '/services/bindings',
  },
};

export const APP_OWNER_ALLOWED_PATHS = ['/services/bindings', '/services/requests', '/analytics/usage'];

/** 部门负责人数据范围：仅本人部门（如客服部）；operator 返回 null 表示不受限。 */
export function deptScopeIds(state: V3State, identity: Identity): string[] | null {
  if (identity === 'operator') return null;
  const meta = IDENTITY_META.appowner;
  const user = state.users.find((u) => u.id === meta.userId);
  if (user && user.scope !== 'all') {
    const scope = user.scope as { appIds?: string[]; depts?: string[] };
    if (Array.isArray(scope.depts) && scope.depts.length > 0) return [...scope.depts];
    if (user.dept) return [user.dept];
  }
  return [meta.dept || '客服部'];
}

/** 兼容旧 helper：返回范围内的旧 appId（按部门映射）；operator 返回 null。 */
export function appScopeIds(state: V3State, identity: Identity): string[] | null {
  if (identity === 'operator') return null;
  const meta = IDENTITY_META.appowner;
  const user = state.users.find((u) => u.id === meta.userId);
  if (user && user.scope !== 'all') {
    const scope = user.scope as { appIds?: string[]; depts?: string[] };
    if (Array.isArray(scope.depts) && scope.depts.length > 0) {
      return state.apps.filter((a) => scope.depts!.includes(a.dept)).map((a) => a.id);
    }
    if (Array.isArray(scope.appIds) && scope.appIds.length > 0) return [...scope.appIds];
  }
  const depts = deptScopeIds(state, identity) || [];
  return state.apps.filter((a) => depts.includes(a.dept)).map((a) => a.id);
}

export function appIdsForIdentity(state: V3State, identity: Identity): string[] | null {
  return appScopeIds(state, identity);
}

/** 部门当前有效授权对应的服务（动态：综合操作员撤权后立即失效）；兼容传入旧 appId。 */
export function authorizedServiceIds(state: V3State, deptOrAppId: string): string[] {
  const now = parseMs(state.clock);
  const dept = resolveDept(deptOrAppId, state.apps);
  const ids: string[] = [];
  for (const g of state.grants) {
    if (g.status !== 'active') continue;
    if (deptOfGrant(g, state.apps) !== dept) continue;
    if (parseMs(g.validFrom) > now) continue;
    if (g.validTo && parseMs(g.validTo) < now) continue;
    if (!state.services.some((s) => s.id === g.serviceId)) continue;
    if (!ids.includes(g.serviceId)) ids.push(g.serviceId);
  }
  return ids;
}

/** 当前身份可调用的服务 ID；operator 返回 null 表示不受限。 */
export function allowedServiceIds(state: V3State, identity: Identity): string[] | null {
  if (identity === 'operator') return null;
  const depts = deptScopeIds(state, identity) || [];
  const out: string[] = [];
  for (const dept of depts) {
    for (const sid of authorizedServiceIds(state, dept)) if (!out.includes(sid)) out.push(sid);
  }
  return out;
}

export function canAccessPath(state: V3State, identity: Identity, path: string): boolean {
  if (identity === 'operator') return true;
  const base = basePath(path);
  if (PAGE_BY_PATH[base] && APP_OWNER_ALLOWED_PATHS.includes(base)) return true;
  return false;
}

export function canViewCost(identity: Identity): boolean {
  return identity === 'operator';
}

export function canTrialService(state: V3State, identity: Identity, serviceId: string): boolean {
  if (identity === 'operator') return true;
  const allowed = allowedServiceIds(state, identity);
  return !!allowed && allowed.includes(serviceId);
}

export function canManageApp(state: V3State, identity: Identity, appId: string): boolean {
  if (identity === 'operator') return true;
  const depts = deptScopeIds(state, identity) || [];
  const app = state.apps.find((a) => a.id === appId);
  return !!app && depts.includes(app.dept);
}

export function canConfigureService(identity: Identity): boolean {
  return identity === 'operator';
}

export function filterAppsForIdentity<T extends { id: string; dept?: string }>(state: V3State, identity: Identity, apps: T[]): T[] {
  const depts = deptScopeIds(state, identity);
  if (!depts) return apps;
  return apps.filter((a) => !!a.dept && depts.includes(a.dept));
}

export function filterServicesForIdentity<T extends { id: string }>(state: V3State, identity: Identity, services: T[]): T[] {
  const allowed = allowedServiceIds(state, identity);
  if (!allowed) return services;
  return services.filter((s) => allowed.includes(s.id));
}

export function filterGrantsForIdentity<T extends { appId: string; dept?: string }>(state: V3State, identity: Identity, grants: T[]): T[] {
  const depts = deptScopeIds(state, identity);
  if (!depts) return grants;
  return grants.filter((g) => depts.includes(deptOfGrant(g as unknown as V3State['grants'][number], state.apps)));
}

export function filterRequestsForIdentity<T extends { appId: string; dept?: string }>(state: V3State, identity: Identity, requests: T[]): T[] {
  const depts = deptScopeIds(state, identity);
  if (!depts) return requests;
  return requests.filter((r) => depts.includes(deptOfRequest(r as unknown as V3State['requests'][number], state.apps)));
}

export function canAccessObject(state: V3State, identity: Identity, type: string, id: string): boolean {
  if (identity === 'operator') return true;
  const depts = deptScopeIds(state, identity) || [];
  const svcIds = allowedServiceIds(state, identity) || [];
  if (type === '业务应用' || type === 'app') {
    const app = state.apps.find((a) => a.id === id);
    return !!app && depts.includes(app.dept);
  }
  if (type === '请求' || type === 'request') {
    const r = state.requests.find((x) => x.id === id);
    return !!r && depts.includes(deptOfRequest(r, state.apps));
  }
  if (type === '模型服务' || type === 'service') return svcIds.includes(id);
  if (type === '用量行' || type === 'grant') {
    const g = state.grants.find((x) => x.id === id);
    return !!g && depts.includes(deptOfGrant(g, state.apps));
  }
  return false;
}

export interface VisibleNavGroup {
  id: string;
  label: string;
  icon: string;
  direct: boolean;
  promoted: boolean;
  items: NavItemDef[];
}

/** 按身份过滤后的导航；空组隐藏；组内仅一项时提升为一级直达项。 */
export function visibleNav(identity: Identity): VisibleNavGroup[] {
  const out: VisibleNavGroup[] = [];
  for (const g of NAV_GROUPS as NavGroupDef[]) {
    const items = g.items.filter((it) => {
      if (identity === 'operator') return true;
      return APP_OWNER_ALLOWED_PATHS.includes(it.path);
    });
    if (items.length === 0) continue;
    if (g.direct) {
      out.push({ id: g.id, label: g.label, icon: g.icon, direct: true, promoted: false, items });
      continue;
    }
    if (items.length === 1) {
      const it = items[0];
      out.push({ id: g.id, label: it.label, icon: it.icon || g.icon, direct: true, promoted: true, items });
    } else {
      out.push({ id: g.id, label: g.label, icon: g.icon, direct: false, promoted: false, items });
    }
  }
  return out;
}

export interface SearchGroupResult {
  pages: PageMeta[];
  hits: SearchHit[];
}

/** 搜索：页面与对象结果均按当前身份权限过滤（不含应用对象，含推理镜像）。 */
export function scopedSearch(state: V3State, identity: Identity, query: string): SearchGroupResult {
  const q = query.trim().toLowerCase();
  const pages = Object.values(PAGE_BY_PATH).filter((p) => {
    if (identity !== 'operator' && !APP_OWNER_ALLOWED_PATHS.includes(p.path)) return false;
    return !q || p.label.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.path.toLowerCase().includes(q);
  });
  if (!q) return { pages, hits: [] };
  const hits = searchObjects(state, q).filter((h) => {
    const pathOk = canAccessPath(state, identity, h.path);
    if (!pathOk) return false;
    return canAccessObject(state, identity, h.type, h.id);
  });
  return { pages, hits };
}

export function defaultLandingPath(identity: Identity): string {
  return IDENTITY_META[identity].defaultPath;
}

export function scopeHint(identity: Identity, state: V3State): string {
  if (identity === 'operator') return '综合操作员可访问全部 21 个页面、全部动作并查看成本。';
  const depts = deptScopeIds(state, identity) || ['客服部'];
  const svcs = allowedServiceIds(state, identity) || [];
  const svcText = svcs.length > 0
    ? `当前获授权服务：${svcs.map((id) => {
      const s = state.services.find((x) => x.id === id);
      return `${id} ${s?.callId || ''}`.trim();
    }).join('、')}。`
    : '当前没有有效的服务授权（可能已被撤销或过期），模型服务无服务可在线体验；请求记录与用量仅含本部门数据。';
  return `部门负责人（${depts.join('、')}）仅可访问与客服部相关的页面：模型服务、请求记录、用量分析；仅显示本部门的已授权服务、请求与用量；成本、配置/系统页不可见。${svcText}`;
}