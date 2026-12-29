import type { BorrowRecord, DemandRecord, GrantRecord, GuaranteeRecord, RequestRecord, UsageRow, V3State } from './types';

/** 旧 apps → 部门 映射（用于部门主维度与旧 appId 数据兼容兜底）。 */
export const LEGACY_APP_DEPT: Record<string, string> = {
  A01: '客服部',
  A02: '产品部',
  A03: '办公室',
};

export const DEFAULT_DEPT = '平台演示';
export const UNASSIGNED_DEPT = '未分配部门';

/** 厂商别名归一（NVIDIA / Ascend=华为=昇腾），用于机型匹配与筛选。 */
export function normalizeVendor(vendor?: string | null): string {
  const v = (vendor || '').trim().toLowerCase();
  if (!v) return '';
  if (v === 'nvidia' || v === '英伟达') return 'NVIDIA';
  if (v === 'ascend' || v === 'huawei' || v === '华为' || v === '昇腾') return 'Ascend';
  return vendor!.trim();
}

export function normalizeEngine(engine?: string | null): string {
  return (engine || '').trim().toLowerCase();
}

export function normalizeChipModel(chipModel?: string | null): string {
  return (chipModel || '').trim().toUpperCase();
}

/** appId → 部门（内置映射优先，其次 apps 里的 dept / 名称，否则未分配部门）。 */
export function deptForAppId(appId?: string | null, apps?: Array<{ id: string; name?: string; dept?: string }>): string {
  if (!appId) return UNASSIGNED_DEPT;
  if (LEGACY_APP_DEPT[appId]) return LEGACY_APP_DEPT[appId];
  const app = apps?.find((a) => a.id === appId);
  if (app?.dept && app.dept.trim()) return app.dept.trim();
  if (app?.name && app.name.trim()) return app.name.trim();
  return UNASSIGNED_DEPT;
}

/** 将「部门名或旧 appId」统一解析为部门名。 */
export function resolveDept(deptOrAppId?: string | null, apps?: Array<{ id: string; name?: string; dept?: string }>): string {
  const raw = (deptOrAppId || '').trim();
  if (!raw) return UNASSIGNED_DEPT;
  if (LEGACY_APP_DEPT[raw]) return LEGACY_APP_DEPT[raw];
  if (apps?.some((a) => a.id === raw)) return deptForAppId(raw, apps);
  return raw;
}

type Apps = V3State['apps'] | undefined;

export function deptOfGrant(g: GrantRecord, apps?: Apps): string {
  return (g.dept && g.dept.trim()) || deptForAppId(g.appId, apps);
}

export function deptOfGuarantee(g: GuaranteeRecord, apps?: Apps): string {
  return (g.dept && g.dept.trim()) || deptForAppId(g.appId, apps);
}

export function deptOfDemand(d: DemandRecord, apps?: Apps): string {
  return (d.dept && d.dept.trim()) || deptForAppId(d.appId, apps);
}

export function deptOfRequest(r: RequestRecord, apps?: Apps): string {
  if (r.dept && r.dept.trim()) return r.dept.trim();
  if (r.appId) return deptForAppId(r.appId, apps);
  return DEFAULT_DEPT;
}

export function deptOfUsageRow(r: UsageRow, apps?: Apps): string {
  if (r.dept && r.dept.trim()) return r.dept.trim();
  if (r.appId) return deptForAppId(r.appId, apps);
  return UNASSIGNED_DEPT;
}

export function lenderDeptOf(b: BorrowRecord, apps?: Apps): string {
  return (b.lenderDept && b.lenderDept.trim()) || deptForAppId(b.lenderAppId, apps);
}

export function borrowerDeptOf(b: BorrowRecord, apps?: Apps): string {
  return (b.borrowerDept && b.borrowerDept.trim()) || deptForAppId(b.borrowerAppId, apps);
}

export function matchesDept(entityDept: string, depts?: string[] | null): boolean {
  if (!depts) return true;
  return depts.includes(entityDept);
}