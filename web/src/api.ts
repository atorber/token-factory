export interface UserClaims {
  sub: string;
  usr: string;
  name: string;
  role: 'platform_admin' | 'ops_operator' | 'enterprise_admin' | 'developer' | 'finance';
  tid?: string;
  tname?: string;
  avatar: string;
}

const TOKEN_KEY = 'tf_jwt_token';

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(t: string) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

// v2 list contract: {"items":[],"nextCursor":""} — cursor/limit 分页，空数组不可为 null。
export interface Paged<T> {
  items: T[];
  nextCursor: string;
}

// v2 error contract: {"code","message","traceId","retryable","details"}.
export interface ApiErrorBody {
  code?: string;
  message?: string;
  traceId?: string;
  retryable?: boolean;
  details?: Record<string, unknown>;
}

export class ApiError extends Error {
  status: number;
  code: string;
  traceId?: string;
  retryable?: boolean;
  details?: Record<string, unknown>;
  constructor(status: number, msg: string, body: ApiErrorBody = {}) {
    super(msg || `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code || '';
    this.traceId = body.traceId;
    this.retryable = body.retryable;
    this.details = body.details;
  }
}

// On 403 the app clears its cached token so the next navigation re-reads the
// current identity context instead of repeating a stale session.
let onForbidden: (() => void) | null = null;
export function setForbiddenHandler(fn: (() => void) | null) {
  onForbidden = fn;
}

export function genIdempotencyKey(): string {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch {}
  return 'idem-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export interface ApiFetchOptions extends RequestInit {
  /** 可选/背景子请求 403 时仅本地降级，不触发全局整页无权限。 */
  allowForbidden?: boolean;
}

export async function apiFetch<T = any>(path: string, init?: ApiFetchOptions): Promise<T> {
  const token = getToken();
  const { allowForbidden, ...rest } = init || {};
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(rest.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await fetch(path, { ...rest, headers });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const msg = data?.message || data?.error?.message || data?.error || `HTTP ${res.status}`;
    const readMethod = !rest.method || rest.method === 'GET' || rest.method === 'HEAD';
    // 全局 403 仅对主数据读取（GET）生效；写操作与显式标记的可选/背景请求仅本地报错。
    if (res.status === 403 && !allowForbidden && readMethod && path !== '/api/v2/me' && token === getToken()) {
      onForbidden?.();
    }
    throw new ApiError(res.status, typeof msg === 'string' ? msg : `HTTP ${res.status}`, {
      code: data?.code,
      traceId: data?.traceId,
      retryable: data?.retryable,
      details: data?.details,
    });
  }
  return data as T;
}

// apiV2 adds the Idempotency-Key / If-Match headers the v2 write surface
// requires and surfaces the structured error body as ApiError.
export async function apiV2<T = any>(
  path: string,
  init?: ApiFetchOptions & { idempotencyKey?: string; ifMatch?: string | number }
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.idempotencyKey) headers['Idempotency-Key'] = init.idempotencyKey;
  if (init?.ifMatch !== undefined) {
    const v = String(init.ifMatch);
    headers['If-Match'] = v.startsWith('"') ? v : `"${v}"`;
  }
  const { idempotencyKey: _ik, ifMatch: _im, ...rest } = init || {};
  return apiFetch<T>(path, { ...rest, headers });
}

export async function streamPost(
  path: string,
  body: any,
  onChunk: (text: string) => void,
  onMeta?: (meta: { requestId?: string; endpoint?: string; upstream?: string; usage?: any }) => void
): Promise<{ text: string; usage?: any; requestId?: string; endpoint?: string; upstream?: string }> {
  const token = getToken();
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const requestId = res.headers.get('X-Request-Id') || undefined;
  const endpoint = res.headers.get('X-Token-Factory-Endpoint') || undefined;
  const upstream = res.headers.get('X-Token-Factory-Upstream') || undefined;

  if (!res.ok) {
    const errText = await res.text();
    let msg = `HTTP ${res.status}`;
    try {
      const j = JSON.parse(errText);
      msg = j?.error?.message || j?.error || msg;
    } catch {}
    throw new Error(msg);
  }

  const ct = res.headers.get('Content-Type') || '';
  if (!ct.includes('text/event-stream')) {
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content || JSON.stringify(json, null, 2);
    onChunk(content);
    onMeta?.({ requestId, endpoint, upstream, usage: json?.usage });
    return { text: content, usage: json?.usage, requestId, endpoint, upstream };
  }

  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  let usage: any = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const ln of lines) {
      const trimmed = ln.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload);
        const delta = parsed?.choices?.[0]?.delta?.content;
        if (delta) {
          full += delta;
          onChunk(full);
        }
        if (parsed?.usage) {
          usage = parsed.usage;
        }
      } catch {}
    }
  }
  onMeta?.({ requestId, endpoint, upstream, usage });
  return { text: full, usage, requestId, endpoint, upstream };
}

export const fmt = (n: number | string | null | undefined) => {
  if (n === null || n === undefined || n === '-') return '-';
  const num = Number(n);
  return Number.isNaN(num) ? String(n) : num.toLocaleString('zh-CN');
};

export const fmtTokens = (n: number) => {
  if (n >= 1e8) return (n / 1e8).toFixed(2) + ' 亿';
  if (n >= 1e4) return (n / 1e4).toFixed(1) + ' 万';
  return fmt(n);
};

export const yuan = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '-';
  return '¥' + Number(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

export const pct = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '-';
  return (n * 100).toFixed(1) + '%';
};
