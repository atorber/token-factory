// C 阶段 API 客户端。底层复用 api.ts 的 apiV2（已带 Bearer / Content-Type /
// Idempotency-Key / If-Match 引号格式与 403 回调）。C 接口未接线时（404/503）由
// 页面侧以 safeGet/空态降级，绝不白屏。
import { apiV2, ApiError, genIdempotencyKey, type Paged } from '../api';
import type { TakeoverDetail } from './types';

/** 列表读取：C 列表返回 {"items":[]}（无分页），空列表保持 [] 不改为 null。 */
export function v21List<T>(path: string, opts?: { allowForbidden?: boolean }): Promise<Paged<T>> {
  return apiV2<Paged<T>>(path, opts);
}

/** 单对象读取。 */
export function v21Get<T>(path: string, opts?: { allowForbidden?: boolean }): Promise<T> {
  return apiV2<T>(path, opts);
}

/** 幂等写入口：POST + Idempotency-Key，可选 If-Match（revision）。 */
export function v21Write<T>(
  path: string,
  body: unknown,
  opts: { idempotencyKey?: string; ifMatch?: number; allowForbidden?: boolean } = {}
): Promise<T> {
  return apiV2<T>(path, {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
    idempotencyKey: opts.idempotencyKey,
    ifMatch: opts.ifMatch,
    allowForbidden: opts.allowForbidden ?? true,
  });
}

/** 生成新幂等键（页面侧按一次业务动作复用、成功后清除）。 */
export const newIdem = () => genIdempotencyKey();

/*
 * C 阶段 required actions 清单（与 backend/internal/{fleet,clusters} 的 require /
 * authorize 动作一一对应；集成侧挂到 App.tsx 的 *Actions 集合并做 grants 接线，
 * 属于后续 nav/App/grants/route mount 集成项，本轮仅读面落地）：
 *   GET  /api/v2/nodes/{nodeId}/takeover  → takeover.read
 *   GET  /api/v2/agent-bindings           → takeover.read
 *   GET  /api/v2/operations[/{id}]        → operation.read
 *   POST /api/v2/node-operations          → operation.create
 *   POST /api/v2/operations/{id}/retry    → operation.retry
 *   POST /api/v2/operations/{id}/cancel   → operation.cancel
 *   POST /api/v2/operations/{id}/reconcile→ operation.reconcile
 *   GET/POST /api/v2/compute-clusters*     → cluster.read / cluster.manage / cluster.reconcile
 *   GET/POST /api/v2/cluster-groups*       → clusterGroup.read / clusterGroup.manage
 *   GET/POST /api/v2/placements*           → placement.read / placement.preview / placement.reserve
 * 读面 403=SCOPE_DENIED / 404=NOT_FOUND（A-CONTRACTS §2.4），页面以 safeGet 空态降级。
 */

/** 节点接管详情读取（返回权限裁剪后的 takever 读面，含绑定/初始化进度/任务步骤）。 */
export function takeoverDetail(nodeId: string): Promise<{ ok: boolean; status: number; data: TakeoverDetail | null }> {
  return safeGet<TakeoverDetail>(`/api/v2/nodes/${encodeURIComponent(nodeId)}/takeover`);
}

/* ---------------- 统一错误分类（对齐 m1/client 语义） ---------------- */

export const isForbidden = (e: unknown): boolean => e instanceof ApiError && e.status === 403;
export const isNotFound = (e: unknown): boolean => e instanceof ApiError && e.status === 404;
export const isConflict = (e: unknown): boolean => e instanceof ApiError && e.status === 409;
export const isValidation = (e: unknown): boolean => e instanceof ApiError && e.status === 422;
export const isUnavailable = (e: unknown): boolean => e instanceof ApiError && e.status === 503;
export const isRetryableError = (e: unknown): boolean =>
  e instanceof ApiError && (e.retryable === true || e.status === 429 || e.status === 503);

/** 统一错误文案（带 traceId；404 回退为「待接线」语义交由调用方决定）。 */
export function errText(e: unknown): string {
  if (e instanceof ApiError) {
    const trail = e.traceId ? `（traceId: ${e.traceId}）` : '';
    return `${e.message} ${trail}`.trim();
  }
  return e instanceof Error ? e.message : String(e);
}

/** 按 C 冻结错误码给出可读的业务提示（用于写失败映射）。 */
export function friendlyError(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'SCOPE_DENIED': return '当前账号无权执行该操作';
      case 'IDEMPOTENCY_CONFLICT': return '重复提交的参数不一致，请刷新后重试';
      case 'REVISION_CONFLICT': return '对象已被更新，请刷新后重试';
      case 'NOT_FOUND': return '对象不存在或尚未接线';
      case 'DEVICE_IN_USE': return '该卡在其他组占用中（见冲突时窗）';
      case 'ADAPTER_UNAVAILABLE': return '外部平台未配置，能力暂不可用';
      case 'PROFILE_INCOMPATIBLE': return '与既有配置冲突，阻断本次操作';
      case 'INVALID_ARGUMENT':
      case 'NOT_ELIGIBLE': return e.message || '参数不符合要求';
      default: return errText(e);
    }
  }
  return errText(e);
}

/** 安全读取：404/403/503 均返回 ok=false + 空态（供未接线/无权限时降级）。 */
export async function safeGet<T = any>(path: string): Promise<{ ok: boolean; status: number; data: T | null }> {
  try {
    const data = await apiV2<T>(path, { allowForbidden: true });
    return { ok: true, status: 200, data };
  } catch (e) {
    return { ok: false, status: e instanceof ApiError ? e.status : 0, data: null };
  }
}