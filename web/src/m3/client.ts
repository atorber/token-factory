// M3 API 客户端 · 按 M3-CONTRACTS §4 冻结面封装。
// 复用 api.ts 的 apiV2（Bearer/Content-Type/Idempotency-Key/If-Match:"revision"/403 回调）与
// m1/client.ts 的 m1List/m1Get/m1Write/buildQuery/errText + 统一错误分级。
// 补充 M3 特有：402 额度不足、504 网关超时、只读模拟/回放（无 Idempotency-Key 不产写）、导出无正文。
import { apiV2, getToken, ApiError, type Paged } from '../api';
import { m1List, m1Get, m1Write, buildQuery, errText, newIdemSlot, isForbidden } from '../m1/client';

export { buildQuery, errText, newIdemSlot, m1List, m1Get, m1Write, isForbidden };

/** M3 列表 / 单对象 / 写别名（与 M1/M2 一致）。 */
export const m3List = m1List;
export const m3Get = m1Get;
export const m3Write = m1Write;

/** 只读模拟/回放 POST（routing/replay）：隔离数据，不扣费/不占产能，不落业务态，不带 Idempotency-Key。 */
export function m3Simulate<T>(path: string, body: unknown): Promise<T> {
  return apiV2<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
}

/* ---------------- 错误分级扩展（402 额度不足 / 504 网关超时） ---------------- */

export const isPaymentRequired = (e: unknown): boolean => e instanceof ApiError && e.status === 402;
export const isGatewayTimeout = (e: unknown): boolean => e instanceof ApiError && e.status === 504;
export const isRateLimited = (e: unknown): boolean => e instanceof ApiError && e.status === 429;
export const isConflict = (e: unknown): boolean => e instanceof ApiError && e.status === 409;
export const isUnavailable = (e: unknown): boolean => e instanceof ApiError && e.status === 503;
export const isNotFound = (e: unknown): boolean => e instanceof ApiError && e.status === 404;
export const isValidation = (e: unknown): boolean => e instanceof ApiError && e.status === 422;

/** 402/429/503/504 视为可重试（额度/限流/暂不可用）；409/422 人工修正后新键重试。 */
export const isRetryableM3 = (e: unknown): boolean =>
  e instanceof ApiError && (e.retryable === true || e.status === 402 || e.status === 429 || e.status === 503 || e.status === 504);

/* ---------------- 写操作统一入口（409 保留草稿人工重试，负向/高风险由页面确认） ---------------- */

export async function m3WriteRouted<T>(
  path: string,
  body: unknown,
  opts: { ifMatch?: number; slot: { get: () => string } },
  notify: (m: string, t?: 'ok' | 'err' | 'warn') => void,
  onConflict?: () => void
): Promise<T | null> {
  try {
    return await m3Write<T>(path, body, { ifMatch: opts.ifMatch, idempotencyKey: opts.slot.get() });
  } catch (e) {
    if (isConflict(e)) {
      notify(`${errText(e)}（已保留草稿，请刷新后人工重试）`, 'warn');
      onConflict?.();
    } else if (isPaymentRequired(e)) {
      notify('额度不足：' + errText(e), 'warn');
    } else if (isForbidden(e)) {
      notify('无权执行此操作：' + errText(e), 'err');
    } else if (isRateLimited(e) || isUnavailable(e) || isGatewayTimeout(e)) {
      notify(errText(e) + '（可稍后重试，将复用业务键）', 'warn');
    } else {
      notify(errText(e), 'err');
    }
    return null;
  }
}

/* ---------------- 导出（无正文，触发浏览器下载） ---------------- */

/** GET /api/v2/export?kind=&channel=：带 Bearer，无密钥与提示词正文，按权限（export 动作）。 */
export async function m3Download(
  path: string,
  params: Record<string, string | number | undefined>,
  notify: (m: string, t?: 'ok' | 'err' | 'warn') => void
): Promise<void> {
  const token = getToken();
  try {
    const res = await fetch(path + buildQuery(params), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { const j = await res.json(); msg = j?.message || j?.error || msg; } catch {}
      if (res.status === 403) throw new ApiError(403, '无权导出（export 动作）');
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const cd = res.headers.get('Content-Disposition') || '';
    const m = cd.match(/filename="?([^";]+)"?/i);
    a.href = url;
    a.download = m?.[1] || `export-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notify('导出已开始（不含密钥与正文）', 'ok');
  } catch (e) {
    notify(errText(e), 'err');
  }
}

export const EXPORT_NOTE = '导出仅含明细与金额聚合，不含 API Key 明文与提示词正文（无密钥/正文）。';

/**
 * 财务字段可见性守卫：成本/金额字段仅在有财务分授时展示。
 * 前端无法可靠判断后端字段白名单，由传入的 canSeeFinance 决定；false 时隐藏并提示 admin 无隐式财务权。
 */
export function financeGuard(canSeeFinance: boolean, value: string | number | undefined | null): string {
  if (!canSeeFinance) return '已隐藏（需成本/金额分授）';
  if (value === undefined || value === null || value === '') return '-';
  return String(value);
}