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

/**
 * 各实体现有 ID 的来源与编号提取规则。
 * 用于 1) seed/持久化状态加载时对齐 seq；2) nextId 生成前扫描现有 ID 取 max+1 兜底。
 * 注意：只提取符合该实体编号格式的 ID，避免把不相关对象（如 AUD-SEED-1、样本请求）计入。
 */
const ID_SOURCES: Record<string, { ids: (state: V3State) => string[]; re: RegExp }> = {
  center: { ids: (s) => s.centers.flatMap((c) => [c.id, c.code]), re: /^DC(\d+)$/ },
  factory: { ids: (s) => (s.factory ? [s.factory.id, s.factory.code] : []), re: /^F(\d+)$/ },
  cluster: { ids: (s) => s.clusters.map((c) => c.id), re: /^K-.*-(\d+)$/ },
  group: { ids: (s) => s.groups.map((g) => g.id), re: /^G-(\d+)$/ },
  model: { ids: (s) => s.models.map((m) => m.id), re: /^M(\d+)$/ },
  recipe: { ids: (s) => s.recipes.map((r) => r.id), re: /^R(\d+)$/ },
  imageVersion: { ids: (s) => (s.imageVersions || []).map((i) => i.id), re: /^IV-(\d+)$/ },
  baseline: { ids: (s) => s.baselines.map((b) => b.id), re: /^QA-(\d+)$/ },
  demand: { ids: (s) => s.demands.map((d) => d.id), re: /^D-(\d+)$/ },
  line: { ids: (s) => s.lines.map((l) => l.id), re: /^L(\d+)$/ },
  service: { ids: (s) => s.services.map((x) => x.id), re: /^S(\d+)$/ },
  app: { ids: (s) => s.apps.map((a) => a.id), re: /^A(\d+)$/ },
  grant: { ids: (s) => s.grants.map((g) => g.id), re: /-(\d+)$/ },
  guarantee: { ids: (s) => s.guarantees.map((g) => g.id), re: /^G-(\d+)$/ },
  key: { ids: (s) => s.apps.flatMap((a) => a.keys.map((k) => k.id)), re: /-(\d+)$/ },
  request: { ids: (s) => s.requests.map((r) => r.id), re: /^REQ-(\d+)$/ },
  alert: { ids: (s) => s.alerts.map((a) => a.id), re: /^AL-(\d+)$/ },
  task: { ids: (s) => s.tasks.map((t) => t.id), re: /^TASK-(\d+)$/ },
  user: { ids: (s) => s.users.map((u) => u.id), re: /^u-(\d+)$/ },
  audit: { ids: (s) => s.audit.map((a) => a.id), re: /^AUD-(\d+)$/ },
  borrow: { ids: (s) => s.borrows.map((b) => b.id), re: /^BR-(\d+)$/ },
};

function scannedMax(state: V3State, key: string): number {
  const src = ID_SOURCES[key];
  if (!src) return 0;
  let max = 0;
  for (const id of src.ids(state)) {
    const m = src.re.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/** 按既有对象最大编号对齐所有 seq 字段（可重复执行，只增不减）。 */
export function syncSeq(state: V3State): void {
  if (!state.seq) state.seq = {};
  const keys = new Set<string>([...Object.keys(state.seq), ...Object.keys(ID_SOURCES)]);
  for (const key of keys) {
    const max = scannedMax(state, key);
    if ((state.seq[key] || 0) < max) state.seq[key] = max;
  }
}

/** 生成下一个编号：取 seq 与既有对象最大编号的较大者 +1，并再次检查 ID 是否已占用。 */
export function nextId(state: V3State, key: string, prefix: string, pad = 2): string {
  if (!state.seq) state.seq = {};
  const existing = ID_SOURCES[key] ? new Set(ID_SOURCES[key].ids(state)) : null;
  let n = Math.max(state.seq[key] || 0, scannedMax(state, key));
  let id: string;
  do {
    n += 1;
    id = `${prefix}${String(n).padStart(pad, '0')}`;
  } while (existing && existing.has(id));
  state.seq[key] = n;
  return id;
}

export function actorName(_state: V3State, ctx: ActionContext): string {
  return ctx.actor || '未知操作人';
}

const SECRET_KEY_RE = /^(value|apiKey|api_key|secret|password|token|rawBody|raw|body|prompt|promptPreview|text|content|completion|message)$/i;
const ADDRESS_KEY_RE = /(weightUri|weight_uri|modelUri|storageUri|gatewayUrl|endpointUrl|adminAddress|managementAddress|adminIp|managementIp|^ip$|^address$)/i;

function maskStringValue(tailSource: string): string {
  if (tailSource.length > 4) return `***${tailSource.slice(-4)}`;
  return '***';
}

function maskAddressString(s: string): string {
  const scheme = /^([a-z][a-z0-9+.-]*:\/\/)/i.exec(s);
  if (scheme) return `${scheme[1]}***`;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return '***.***.**.*';
  return maskStringValue(s);
}

function maskFreeText(s: string): string {
  return s ? '***（已脱敏）' : s;
}

/** 脱敏任意审计值：密钥/API Key/value、权重与管理地址、IP、提示词与原始正文。 */
export function maskAuditValue(value: unknown, keyName?: string): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => maskAuditValue(v));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = maskAuditValue(v, k);
    }
    return out;
  }
  if (typeof value === 'string') {
    const k = keyName || '';
    if (SECRET_KEY_RE.test(k)) {
      if (/^(prompt|promptPreview|text|content|raw|rawBody|body|completion|message)$/i.test(k)) {
        return maskFreeText(value);
      }
      return maskStringValue(value);
    }
    if (ADDRESS_KEY_RE.test(k)) return maskAddressString(value);
    if (/^key$/i.test(k) && (value.startsWith('tf-demo-') || value.length >= 16)) return maskStringValue(value);
    if (value.startsWith('mock://weights/')) return 'mock://weights/***';
    if (value.startsWith('mock://gateway/')) return maskAddressString(value);
    if (value.startsWith('tf-demo-')) return maskStringValue(value);
    if (/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(value)) {
      return value.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '***.***.**.*');
    }
    return value;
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