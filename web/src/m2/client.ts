// M2 API 客户端 · 按 M2-CONTRACTS §4 冻结面封装。
// 复用 m1/client.ts 的 m1List/m1Get/m1Write 与错误分级（JSON/Bearer/分页/Idempotency-Key/If-Match 引号/reason）。
// 补充：M2 权限提示维度（成本/毛利/金额字段仅在授权时展示）、CAPACITY_CONFLICT 解析、只读模拟约定。
import { apiV2, ApiError, type Paged } from '../api';
import { m1List, m1Get, m1Write, buildQuery, errText } from '../m1/client';
import type { CapacityConflict } from './types';

export { buildQuery, errText, m1List, m1Get, m1Write, newIdemSlot } from '../m1/client';

/** M2 列表 / 单对象读取别名（与 M1 一致）。 */
export const m2List = m1List;
export const m2Get = m1Get;
export const m2Write = m1Write;

/** 只读模拟 POST（normalize/quotes/simulate/plans/simulate）：不带 Idempotency-Key，不产写。 */
export function m2Simulate<T>(path: string, body: unknown): Promise<T> {
  return apiV2<T>(path, { method: 'POST', body: JSON.stringify(body) });
}

export function capacityList<T>(path: string, params?: Record<string, string | number | undefined>): Promise<Paged<T>> {
  return m1List<T>(path, params);
}

/** 解析 409/422 错误体中的 CAPACITY_CONFLICT（details）。 */
export function parseConflict(e: unknown): CapacityConflict | null {
  if (!(e instanceof ApiError)) return null;
  if (e.code !== 'CAPACITY_CONFLICT') return null;
  const d = e.details as Partial<CapacityConflict> | undefined;
  if (!d) return null;
  return {
    start: d.start || '',
    end: d.end || '',
    required: d.required || { inputTps: 0, outputTps: 0 },
    available: d.available || { inputTps: 0, outputTps: 0 },
    shortfall: d.shortfall || { inputTps: 0, outputTps: 0 },
    bottleneck: (e.details as any)?.bottleneck,
    gap: (e.details as any)?.gap,
  };
}

/** 只读模拟统一说明文案。 */
export const SIM_NOTE = '只读模拟：不占产能、不改变业务状态、不落业务态。';

/**
 * 财务字段可见性守卫：成本/毛利/金额字段仅在有财务分授时展示。
 * frontend 无法可靠判断后端字段白名单，统一由 `canSeeFinance` 传入；false 时隐藏并提示。
 */
export function financeGuard(canSeeFinance: boolean, value: string | number | undefined | null): string {
  if (!canSeeFinance) return '已隐藏（需成本/毛利/金额分授）';
  if (value === undefined || value === null || value === '') return '-';
  return String(value);
}