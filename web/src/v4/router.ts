/**
 * V4 路由（History API，独立于 V3）。
 * - `/` → `/overview` 重定向
 * - 未知路径 → V4 内可恢复提示（not_found），不跳旧版
 * - 未授权页面 → no_permission 说明（不短暂显示原数据）
 */
import { useSyncExternalStore } from 'react';
import { pageMetaOfPath, type PageMeta } from './nav';
import { canAccessPage, type Role } from './permissions';

export interface LocationSnapshot {
  path: string;
  search: string;
  fullPath: string;
}

function normalizePath(pathname: string): string {
  let p = pathname || '/';
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

function readLocation(): LocationSnapshot {
  if (typeof window === 'undefined') return { path: '/', search: '', fullPath: '/' };
  const path = normalizePath(window.location.pathname);
  return {
    path,
    search: window.location.search || '',
    fullPath: `${path}${window.location.search || ''}`,
  };
}

let snapshot: LocationSnapshot = readLocation();
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = readLocation();
  listeners.forEach((l) => l());
}

export function subscribeLocation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', emit);
}

export function navigate(to: string, opts?: { replace?: boolean }): void {
  if (typeof window === 'undefined') return;
  const url = new URL(to.startsWith('/') ? to : `/${to}`, window.location.origin);
  const nextFull = `${normalizePath(url.pathname)}${url.search}`;
  try {
    if (opts?.replace) window.history.replaceState({}, '', nextFull);
    else window.history.pushState({}, '', nextFull);
  } catch {
    window.location.hash = '';
  }
  emit();
}

export function useLocation(): LocationSnapshot {
  return useSyncExternalStore(subscribeLocation, () => snapshot, () => snapshot);
}

export type RouteResolution =
  | { kind: 'page'; meta: PageMeta; path: string; search: string }
  | { kind: 'redirect'; to: string; path: string }
  | { kind: 'no_permission'; meta: PageMeta; path: string; search: string }
  | { kind: 'not_found'; path: string; search: string };

export function resolveRoute(location: LocationSnapshot, role: Role): RouteResolution {
  const path = normalizePath(location.path);
  if (path === '/' || path === '') return { kind: 'redirect', to: '/overview', path };
  const meta = pageMetaOfPath(path);
  if (!meta) return { kind: 'not_found', path, search: location.search };
  if (!canAccessPage(role, meta.id)) return { kind: 'no_permission', meta, path, search: location.search };
  return { kind: 'page', meta, path: meta.path, search: location.search };
}

export function queryOf(search: string): URLSearchParams {
  return new URLSearchParams(search || '');
}

/** 供页面构造带查询参数的路径（保留筛选等）。 */
export function withQuery(path: string, params: Record<string, string | undefined | null>): string {
  const sp = new URLSearchParams();
  Object.keys(params).forEach((k) => {
    const v = params[k];
    if (v !== undefined && v !== null && v !== '') sp.set(k, v);
  });
  const q = sp.toString();
  return q ? `${path}?${q}` : path;
}