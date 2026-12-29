import type { ActionResult, AuditEntry, Identity, V3State } from './types';

export interface ActionContext {
  actor: string;
  role: string;
  identity: Identity;
}

export function fail<T = never>(
  error: string,
  code?: string,
  audit?: ActionResult<T>['audit'],
): ActionResult<T> {
  return { ok: false, error, code, audit };
}

export function ok<T>(data?: T): ActionResult<T> {
  return { ok: true, data };
}

export function nextId(state: V3State, key: string, prefix: string, pad = 2): string {
  const n = (state.seq[key] || 0) + 1;
  state.seq[key] = n;
  return `${prefix}${String(n).padStart(pad, '0')}`;
}

export function actorName(_state: V3State, ctx: ActionContext): string {
  return ctx.actor || '未知操作人';
}

export function maskAuditValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(maskAuditValue);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(value|apiKey|secret|password)$/i.test(k)) {
        out[k] = typeof v === 'string' && v.length > 4 ? `***${v.slice(-4)}` : '***';
      } else if (/key$/i.test(k) && typeof v === 'string' && v.startsWith('tf-demo-')) {
        out[k] = `***${v.slice(-4)}`;
      } else {
        out[k] = maskAuditValue(v);
      }
    }
    return out;
  }
  if (typeof value === 'string' && value.startsWith('tf-demo-')) {
    return `***${value.slice(-4)}`;
  }
  return value;
}

export function pushAudit(
  state: V3State,
  ctx: ActionContext,
  entry: {
    action: string;
    actionLabel: string;
    objectType: string;
    objectId: string;
    objectName: string;
    result?: 'ok' | 'fail';
    taskId?: string | null;
    before?: unknown;
    after?: unknown;
    reason?: string | null;
    at?: string;
    actor?: string;
    actorRole?: string;
  },
): AuditEntry {
  const id = nextId(state, 'audit', 'AUD-', 4);
  const record: AuditEntry = {
    id,
    at: entry.at || state.clock,
    actor: entry.actor || ctx.actor,
    actorRole: entry.actorRole || ctx.role,
    action: entry.action,
    actionLabel: entry.actionLabel,
    objectType: entry.objectType,
    objectId: entry.objectId,
    objectName: entry.objectName,
    result: entry.result || 'ok',
    taskId: entry.taskId ?? null,
    before: maskAuditValue(entry.before),
    after: maskAuditValue(entry.after),
    reason: entry.reason ?? null,
  };
  state.audit.push(record);
  if (state.audit.length > 600) state.audit = state.audit.slice(-600);
  return record;
}

/** 供失败审计使用：为失败结果补充元信息。 */
export function failWithAudit<T = never>(
  error: string,
  code: string | undefined,
  audit: NonNullable<ActionResult<T>['audit']>,
): ActionResult<T> {
  return { ok: false, error, code, audit };
}

