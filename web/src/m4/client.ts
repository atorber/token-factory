// M4 API 客户端 · 按 M4-CONTRACTS §4 冻结面封装。
// 复用 api.ts 的 apiV2（Bearer/Content-Type/Idempotency-Key/If-Match:"revision"/403 回调）与
// m1/client.ts 的 m1List/m1Get/m1Write/buildQuery/errText/newIdemSlot + 统一错误分级。
// M4 补充：任务状态 /api/v2/operations/{id}、只读分析/下钻不触发业务写、
// 409 保留草稿人工重试、财务字段白名单守卫。
import { apiV2, apiFetch, ApiError, type Paged } from '../api';
import { m1List, m1Get, m1Write, buildQuery, errText, newIdemSlot } from '../m1/client';

export { buildQuery, errText, newIdemSlot };

/** M4 列表 / 单对象 / 写别名（与 M1–M3 一致，复用同一年语法）。 */
export const m4List = m1List;
export const m4Get = m1Get;
export const m4Write = m1Write;

/** 任务状态查询（月结/分摊/对账 202 → GET /api/v2/operations/{id}）。 */
export function m4Task(id: string): Promise<{ id: string; status: string; message?: string }> {
  return apiFetch(`/api/v2/operations/${id}`);
}

/* ---------------- 错误分级（401/403/404/409/422/429/503） ---------------- */

export const isAuthError = (e: unknown): boolean => e instanceof ApiError && e.status === 401;
export const isForbidden = (e: unknown): boolean => e instanceof ApiError && e.status === 403;
export const isNotFound = (e: unknown): boolean => e instanceof ApiError && e.status === 404;
export const isConflict = (e: unknown): boolean => e instanceof ApiError && e.status === 409;
export const isValidation = (e: unknown): boolean => e instanceof ApiError && e.status === 422;
export const isRateLimited = (e: unknown): boolean => e instanceof ApiError && e.status === 429;
export const isUnavailable = (e: unknown): boolean => e instanceof ApiError && e.status === 503;

/** 429/503 官方 retryable；409/422 人工修正后新键重试（不复用旧 key）。 */
export const isRetryableM4 = (e: unknown): boolean =>
  e instanceof ApiError && (e.retryable === true || e.status === 429 || e.status === 503);

/** 金额/成本/利润字段守卫：未授权返回隐藏占位（admin 无隐式财务权）。 */
export function financeGuard(canSeeFinance: boolean, value: string | number | undefined | null): string {
  if (!canSeeFinance) return '已隐藏（需成本/金额分授）';
  if (value === undefined || value === null || value === '') return '-';
  return String(value);
}

/* ---------------- 高风险写操作统一入口 ---------------- */

/**
 * M4 写操作：自动 Idempotency-Key（重试复用）+ 可选 If-Match，分类处理冲突。
 * 409 保留草稿人工重试（原 key 保留，内容变化需调用方 reset 新键）；业务写必须带 reason。
 */
export async function m4WriteRouted<T>(
  path: string,
  body: unknown,
  opts: { ifMatch?: number; slot: { get: () => string } },
  notify: (m: string, t?: 'ok' | 'err' | 'warn') => void,
  onConflict?: () => void
): Promise<T | null> {
  try {
    return await m4Write<T>(path, body, { ifMatch: opts.ifMatch, idempotencyKey: opts.slot.get() });
  } catch (e) {
    if (isConflict(e)) {
      notify(`${errText(e)}（已保留草稿，请刷新后人工重试）`, 'warn');
      onConflict?.();
    } else if (isForbidden(e)) {
      notify('无权执行此操作：' + errText(e), 'err');
    } else if (isValidation(e)) {
      notify('请求参数不合法：' + errText(e), 'warn');
    } else if (isRateLimited(e) || isUnavailable(e)) {
      notify(errText(e) + '（可稍后重试，将复用业务键）', 'warn');
    } else if (isNotFound(e)) {
      notify(errText(e), 'err');
    } else {
      notify(errText(e), 'err');
    }
    return null;
  }
}

/** 只读模拟/分析查询（利润下钻、缓存偏差、成本层级）：不落业务态、不发事件、不触发业务写。 */
export function m4ReadOnlyPost<T>(path: string, body: unknown): Promise<T> {
  return apiV2<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
}

/** 关账/分摊/对账等异步任务 POST：返回 202 {taskId,status}，随后轮询 /operations/{id}。 */
export interface M4TaskAccept {
  taskId: string;
  status: string;
}
export function m4SubmitTask<T = M4TaskAccept>(path: string, body: unknown, slot: { get: () => string }): Promise<T> {
  return m4Write<T>(path, body, { idempotencyKey: slot.get() });
}