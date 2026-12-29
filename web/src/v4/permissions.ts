/**
 * V4 权限模型（01 §4）：固定三角色 admin / operator / viewer。
 * 页面、搜索、详情、直接访问均需经过 canAccessPage / can 校验；越权写入在 store.tx 中拒绝。
 */
export type Role = 'admin' | 'operator' | 'viewer';

export type Action =
  | 'view'
  | 'write'
  | 'view:audit'
  | 'audit:all'
  | 'audit:own'
  | 'system:edit'
  | 'user:manage'
  | 'demo:control';

export const ROLE_LIST: Role[] = ['admin', 'operator', 'viewer'];

export const ROLE_LABEL: Record<Role, string> = {
  admin: '管理员',
  operator: '操作员',
  viewer: '查看者',
};

export function isRole(v: unknown): v is Role {
  return v === 'admin' || v === 'operator' || v === 'viewer';
}

export function can(role: Role, action: Action): boolean {
  switch (action) {
    case 'view':
      return true;
    case 'demo:control':
      // 演示控制属于模拟器基础设施（时钟/场景切换/故障注入/重置），三类角色都可操作，
      // 以便查看者也能观察场景变化；业务写操作仍严格按角色校验。
      return true;
    case 'write':
      return role === 'admin' || role === 'operator';
    case 'view:audit':
      return role === 'admin' || role === 'operator';
    case 'audit:all':
      return role === 'admin';
    case 'audit:own':
      return role === 'admin' || role === 'operator';
    case 'system:edit':
      return role === 'admin';
    case 'user:manage':
      return role === 'admin';
    default:
      return false;
  }
}

/** 仅管理员可访问的页面（用户与权限）；操作日志查看者不可见。 */
const ADMIN_ONLY_PAGES = new Set(['system-users']);
const AUDIT_PAGES = new Set(['system-audit']);

export function canAccessPage(role: Role, pageId: string): boolean {
  if (ADMIN_ONLY_PAGES.has(pageId)) return can(role, 'user:manage');
  if (AUDIT_PAGES.has(pageId)) return can(role, 'view:audit');
  return can(role, 'view');
}

export type AuditScope = 'all' | 'own' | 'none';

export function auditScopeOf(role: Role): AuditScope {
  if (can(role, 'audit:all')) return 'all';
  if (can(role, 'audit:own')) return 'own';
  return 'none';
}