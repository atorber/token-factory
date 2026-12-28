// API 客户端：JSON / Bearer / 分页 cursor~limit / Idempotency-Key / If-Match。
// 底层复用 api.ts 的 apiV2（已带 Bearer、Content-Type、Idempotency-Key、If-Match:"revision" 引号格式与 403 回调）。
import { apiV2, apiFetch, genIdempotencyKey, ApiError, type Paged } from '../api';

/** 构造查询串，跳过空值，保证 cursor/limit 不扩大分页范围。 */
export function buildQuery(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    q.set(k, String(v));
  }
  const s = q.toString();
  return s ? '?' + s : '';
}

/** 分页列表读取，返回空列表时保持 []，绝不改写为 null。 */
export function m1List<T>(path: string, params?: Record<string, string | number | undefined>, opts?: { allowForbidden?: boolean }): Promise<Paged<T>> {
  return apiV2<Paged<T>>(path + buildQuery(params || {}), opts);
}

/** 单对象读取。 */
export function m1Get<T>(path: string, opts?: { allowForbidden?: boolean }): Promise<T> {
  return apiV2<T>(path, opts);
}

export interface M1WriteOpts {
  method?: 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  idempotencyKey: string;
  ifMatch?: number; // revision（apiV2 负责加双引号）
}

/** 写操作。调用方负责在 body 中携带非空 reason（审计必填）。 */
export function m1Write<T>(path: string, body: unknown, opts: M1WriteOpts): Promise<T> {
  return apiV2<T>(path, {
    method: opts.method || 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
    idempotencyKey: opts.idempotencyKey,
    ifMatch: opts.ifMatch,
    allowForbidden: true,
  });
}

/** 异步任务状态查询（部署/扩缩容/排空/预热 202 → GET /operations/{id}）。 */
export function m1Task(id: string): Promise<{ id: string; status: string; message?: string }> {
  return apiFetch(`/api/v2/operations/${id}`);
}

/* ---------------- 统一错误分类（错误体 {code,message,traceId,retryable,details}） ---------------- */

export const isAuthError = (e: unknown): boolean => e instanceof ApiError && e.status === 401;
export const isForbidden = (e: unknown): boolean => e instanceof ApiError && e.status === 403;
export const isNotFound = (e: unknown): boolean => e instanceof ApiError && e.status === 404;
export const isConflict = (e: unknown): boolean => e instanceof ApiError && e.status === 409;
export const isValidation = (e: unknown): boolean => e instanceof ApiError && e.status === 422;
export const isRateLimited = (e: unknown): boolean => e instanceof ApiError && e.status === 429;
export const isUnavailable = (e: unknown): boolean => e instanceof ApiError && e.status === 503;
// 仅 429/503 官方 retryable=true；409/422 人工修正后重试不复用旧 key。
export const isRetryableError = (e: unknown): boolean =>
  e instanceof ApiError && (e.retryable === true || e.status === 429 || e.status === 503);

/** 统一展示错误信息（带 traceId）。 */
export function errText(e: unknown): string {
  if (e instanceof ApiError) {
    const trail = e.traceId ? `（traceId: ${e.traceId}）` : '';
    return `${e.message} ${trail}`.trim();
  }
  return e instanceof Error ? e.message : String(e);
}

/* ------------------ 幂等键：写操作生成、重试复用、成功清除 ------------------ */

export interface IdemSlot {
  /** 已有可供重试的 key 则复用；否则生成新 key。 */
  get: () => string;
  /** 业务成功或明确放弃后清除，释放下一次新写的 key。 */
  clear: () => void;
}

/** 轻量幂等键槽：同一表单重试时复用业务键，避免重复写。 */
export function newIdemSlot(): IdemSlot {
  let key = '';
  return {
    get: () => {
      if (!key) key = genIdempotencyKey();
      return key;
    },
    clear: () => { key = ''; },
  };
}