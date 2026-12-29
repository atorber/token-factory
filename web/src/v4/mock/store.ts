/**
 * V4 统一可重置隔离 Mock Store（契约冻结）。
 * - localStorage 独立 key：tf-v4:scenario:fresh:v1 / tf-v4:scenario:ops:v1 / tf-v4:active-scenario:v1
 *   （角色保存在 tf-v4:role:v1；均为 tf-v4: 前缀，不触碰 V3 任何 key）
 * - 统一写入口 tx()：权限校验、防重复提交、操作日志、持久化、订阅通知
 * - advanceClock / setClock / switchScenario / resetScenario（仅当前场景）/ 故障注入
 */
import { useSyncExternalStore } from 'react';
import type { Role } from '../permissions';
import { can, isRole, ROLE_LABEL, type Action } from '../permissions';
import type { AuditLog, FaultRecord, Scenario, V4State } from './types';
import { STATE_VERSION } from './types';
import { buildSeed, emptyStateShell } from './seed';
import { addHours, atBeijingTime, beijingParts, parseTime, toBeijingIso } from './time';
import { bindingsAt, currentActor, findActiveAccount, productLineCapacityAt } from './core';

/* ------------------------------------------------------------------ */
/* 审计文本脱敏（写入前统一处理，确保 auditLogs/持久化不含明文凭据）      */
/* ------------------------------------------------------------------ */

/** 敏感凭据/密钥/请求正文/环境变量等模式（不匹配裸 "token" 业务词，保持正常文本可读）。 */
const SENSITIVE_AUDIT_RE =
  /(?:password|passwd|secret|credential|authorization|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|request[ _-]?(?:body|payload)|bearer\s|private[ _-]?key|口令|密码|密钥|凭据|请求正文|环境变量|sk-[A-Za-z0-9_-]{6,}|ghp_[A-Za-z0-9]{6,}|github_pat_[A-Za-z0-9_]{6,}|AKIA[A-Z0-9]{12,}|:\/\/[^\s/@]+@)/i;
const MAX_AUDIT_TEXT = 300;

/** 统一脱敏单个审计文本字段：命中敏感模式标“（已脱敏）”；超长截断并标“（已截断）”。 */
export function sanitizeAuditText(value?: string | null): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = String(value);
  if (!text) return text;
  if (SENSITIVE_AUDIT_RE.test(text)) return '（已脱敏）';
  if (text.length > MAX_AUDIT_TEXT) return `${text.slice(0, MAX_AUDIT_TEXT)}…（已截断）`;
  return text;
}

function sanitizeAuditResult(result: string): string {
  if (!result) return result;
  if (result.startsWith('失败')) {
    const raw = result.replace(/^失败[：:]?\s*/, '');
    if (!raw) return '失败';
    const clean = sanitizeAuditText(raw);
    return `失败：${clean || '操作失败'}`;
  }
  return sanitizeAuditText(result) || result;
}

function sanitizeAuditFields(log: AuditLog): AuditLog {
  return {
    ...log,
    actorId: sanitizeAuditText(log.actorId) || '—',
    actorName: sanitizeAuditText(log.actorName) || '—',
    action: sanitizeAuditText(log.action) || '—',
    objectType: sanitizeAuditText(log.objectType) || 'system',
    objectId: sanitizeAuditText(log.objectId) || '—',
    objectName: sanitizeAuditText(log.objectName),
    taskId: sanitizeAuditText(log.taskId),
    reason: sanitizeAuditText(log.reason),
    before: sanitizeAuditText(log.before),
    after: sanitizeAuditText(log.after),
    result: sanitizeAuditResult(log.result),
  };
}

export const STORAGE_PREFIX = 'tf-v4:';
export const KEY_SCENARIO_FRESH = 'tf-v4:scenario:fresh:v1';
export const KEY_SCENARIO_OPS = 'tf-v4:scenario:ops:v1';
export const KEY_ACTIVE_SCENARIO = 'tf-v4:active-scenario:v1';
export const KEY_ROLE = 'tf-v4:role:v1';

export const STORAGE_KEYS = {
  fresh: KEY_SCENARIO_FRESH,
  ops: KEY_SCENARIO_OPS,
  active: KEY_ACTIVE_SCENARIO,
  role: KEY_ROLE,
} as const;

function hasStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function readStorage(key: string): string | null {
  if (!hasStorage()) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  if (!hasStorage()) return;
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 存储配额/隐私模式失败时保持内存态可用 */
  }
}

function removeStorage(key: string): void {
  if (!hasStorage()) return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function keyOfScenario(scenario: Scenario): string {
  return scenario === 'fresh' ? KEY_SCENARIO_FRESH : KEY_SCENARIO_OPS;
}

function isScenario(v: unknown): v is Scenario {
  return v === 'fresh' || v === 'ops';
}

const ARRAY_FIELDS: Array<keyof V4State> = [
  'centers',
  'pools',
  'nodes',
  'cards',
  'occupancies',
  'agents',
  'clusters',
  'groups',
  'models',
  'modelVersions',
  'weights',
  'images',
  'recipes',
  'qaRecords',
  'qaBaselines',
  'sceneBaselines',
  'productLines',
  'lineBindings',
  'productionLines',
  'instances',
  'customers',
  'demands',
  'reservations',
  'gateways',
  'policies',
  'requests',
  'alerts',
  'alertRules',
  'auditLogs',
  'users',
  'usage',
  'costs',
  'monitorSamples',
  'faults',
];

export function isValidState(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Partial<V4State>;
  if (r.version !== STATE_VERSION) return false;
  if (!isScenario(r.scenario)) return false;
  if (typeof r.clock !== 'string' || Number.isNaN(Date.parse(r.clock))) return false;
  if (typeof r.seq !== 'number' || !Number.isFinite(r.seq)) return false;
  for (const k of ARRAY_FIELDS) {
    const v = (r as Record<string, unknown>)[k];
    if (v !== undefined && !Array.isArray(v)) return false;
  }
  if (r.factory !== null && r.factory !== undefined && typeof r.factory !== 'object') return false;
  return true;
}

/** 合法但缺字段的旧状态补齐为完整 V4State（保留已有数据，不重置）。 */
export function normalizeState(raw: unknown, scenario: Scenario): V4State | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<V4State>;
  if (r.version !== STATE_VERSION) return null;
  if (r.scenario !== scenario) return null;
  if (typeof r.clock !== 'string' || Number.isNaN(Date.parse(r.clock))) return null;
  if (typeof r.seq !== 'number' || !Number.isFinite(r.seq)) return null;
  for (const k of ARRAY_FIELDS) {
    const v = (r as Record<string, unknown>)[k];
    if (v !== undefined && !Array.isArray(v)) return null;
  }
  const shell = emptyStateShell(scenario);
  const merged = { ...shell, ...r, scenario } as V4State;
  for (const k of ARRAY_FIELDS) {
    const v = (merged as unknown as Record<string, unknown>)[k];
    if (!Array.isArray(v)) (merged as unknown as Record<string, unknown>)[k] = [];
  }
  if (!merged.factory && merged.factory !== null) merged.factory = null;
  merged.catalog = r.catalog && typeof r.catalog === 'object' ? r.catalog : shell.catalog;
  merged.settings = { ...shell.settings, ...(r.settings && typeof r.settings === 'object' ? r.settings : {}) };
  merged.history = r.history && Array.isArray(r.history.daily) ? r.history : { daily: [] };
  merged.flags = r.flags && typeof r.flags === 'object' ? r.flags : {};
  merged.meta = r.meta && typeof r.meta === 'object' ? r.meta : {};
  merged.ext = r.ext && typeof r.ext === 'object' ? r.ext : {};
  if (!Array.isArray(merged.auditLogs)) merged.auditLogs = [];
  merged.auditLogs = merged.auditLogs.map(sanitizeAuditFields);
  return merged;
}

function loadScenarioState(scenario: Scenario): V4State {
  const raw = readStorage(keyOfScenario(scenario));
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      const normalized = normalizeState(parsed, scenario);
      if (normalized) return normalized;
    } catch {
      /* 损坏数据回退到 seed */
    }
  }
  const seeded = buildSeed(scenario);
  writeStorage(keyOfScenario(scenario), JSON.stringify(seeded));
  return seeded;
}

function deepClone<T>(v: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(v);
    } catch {
      /* fallthrough */
    }
  }
  return JSON.parse(JSON.stringify(v)) as T;
}

/* ------------------------------------------------------------------ */
/* 内存状态与订阅                                                        */
/* ------------------------------------------------------------------ */

type Listener = () => void;
const listeners = new Set<Listener>();

function initScenario(): Scenario {
  const raw = readStorage(KEY_ACTIVE_SCENARIO);
  return raw === 'fresh' || raw === 'ops' ? raw : 'ops';
}

function initRole(): Role {
  const raw = readStorage(KEY_ROLE);
  return isRole(raw) ? raw : 'admin';
}

let activeScenario: Scenario = initScenario();
let role: Role = initRole();
const states: Partial<Record<Scenario, V4State>> = {};
states[activeScenario] = loadScenarioState(activeScenario);
if (hasStorage() && readStorage(KEY_ACTIVE_SCENARIO) === null) {
  writeStorage(KEY_ACTIVE_SCENARIO, activeScenario);
}

function emit(): void {
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      /* 单个监听器异常不影响其他订阅者 */
    }
  });
}

export function subscribeStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getState(): V4State {
  const s = states[activeScenario];
  if (!s) {
    const loaded = loadScenarioState(activeScenario);
    states[activeScenario] = loaded;
    return loaded;
  }
  return s;
}

export function useV4<T>(selector: (state: V4State) => T): T {
  const state = useSyncExternalStore(subscribeStore, getState, getState);
  return selector(state);
}

export function useV4Store(): V4State {
  return useSyncExternalStore(subscribeStore, getState, getState);
}

function commitState(scenario: Scenario, next: V4State, persist = true): void {
  states[scenario] = next;
  if (persist) writeStorage(keyOfScenario(scenario), JSON.stringify(next));
  if (scenario === activeScenario) emit();
}

/* ------------------------------------------------------------------ */
/* 场景 / 角色 / 存储恢复                                               */
/* ------------------------------------------------------------------ */

export function getScenario(): Scenario {
  return activeScenario;
}

export function switchScenario(scenario: Scenario): V4State {
  if (!isScenario(scenario)) throw new Error(`未知场景：${String(scenario)}`);
  if (!states[scenario]) states[scenario] = loadScenarioState(scenario);
  activeScenario = scenario;
  writeStorage(KEY_ACTIVE_SCENARIO, scenario);
  emit();
  return getState();
}

/** 重置场景：仅允许重置当前场景（或显式传入当前场景），另一场景保持不变。 */
export function resetScenario(scenario?: Scenario): V4State {
  if (scenario && scenario !== activeScenario) {
    throw new Error('重置只影响当前场景；请先切换到目标场景再重置');
  }
  const fresh = buildSeed(activeScenario);
  states[activeScenario] = fresh;
  writeStorage(keyOfScenario(activeScenario), JSON.stringify(fresh));
  writeStorage(KEY_ACTIVE_SCENARIO, activeScenario);
  emit();
  return fresh;
}

/** 从 localStorage 重新加载当前场景与角色（用于刷新/自检恢复）。 */
export function reloadFromStorage(): V4State {
  const sc = initScenario();
  const rl = initRole();
  activeScenario = sc;
  role = rl;
  (Object.keys(states) as Scenario[]).forEach((k) => delete states[k]);
  states[sc] = loadScenarioState(sc);
  emit();
  return getState();
}

export function getRole(): Role {
  return role;
}

export function setRole(next: Role): void {
  if (!isRole(next)) throw new Error(`未知角色：${String(next)}`);
  role = next;
  writeStorage(KEY_ROLE, next);
  // 以新引用触发 useSyncExternalStore 重新渲染（不改变业务数据）
  const cur = getState();
  states[activeScenario] = { ...cur };
  emit();
}

/* ------------------------------------------------------------------ */
/* 产品线可用性告警：已启用产品线的关联生产线全部失效 → 紧急告警，恢复后自动恢复      */
/* ------------------------------------------------------------------ */

const AUTO_AVAIL_NOTE = 'auto:product-line-availability';

export function syncProductLineAvailabilityAlerts(draft: V4State): void {
  draft.productLines.forEach((pl) => {
    if (pl.status !== '已启用' && pl.status !== '降级') return;
    const bound = bindingsAt(draft, pl.id, draft.clock);
    const lines = productLineCapacityAt(draft, pl.id, draft.clock).lines;
    const unavailable = bound.length > 0 && lines.length > 0 && lines.every((l) => !l.healthy);
    const open = draft.alerts.find(
      (a) => a.ruleId === 'R-GW-NO-TARGET' && a.productLineId === pl.id && a.status !== '已恢复' && a.status !== '已关闭',
    );
    if (unavailable) {
      if (open) return;
      const gw = draft.gateways[0];
      const custIds = Array.from(
        new Set(
          draft.reservations
            .filter((r) => r.productLineId === pl.id && r.status !== '已释放' && r.status !== '已取消' && parseTime(r.startIso) <= parseTime(draft.clock) && parseTime(draft.clock) < parseTime(r.endIso))
            .map((r) => r.customerId),
        ),
      );
      const seq = draft.seq + 1;
      draft.alerts.unshift({
        id: `AL-${draft.clock.replace(/[^0-9]/g, '').slice(0, 12)}-${String(seq).padStart(2, '0')}-${pl.code}-U`,
        ruleId: 'R-GW-NO-TARGET',
        level: '紧急',
        status: '待确认',
        title: `产品线不可用（${pl.code} 关联生产线全部失效）`,
        objectType: 'productLine',
        objectId: pl.id,
        objectName: pl.name,
        productLineId: pl.id,
        startedAt: draft.clock,
        recoveredAt: null,
        closedAt: null,
        count: 1,
        assignee: null,
        impactCustomers: custIds,
        impact: `${pl.code} 无健康可接流生产线；已预留不等于运行时保供`,
        timeline: [{ at: draft.clock, action: '触发', note: '关联生产线全部不可用' }],
        note: AUTO_AVAIL_NOTE,
      });
    } else if (open && open.note === AUTO_AVAIL_NOTE) {
      open.status = '已恢复';
      open.recoveredAt = draft.clock;
      open.timeline.push({ at: draft.clock, action: '恢复', note: '至少一条关联生产线恢复健康，自动恢复' });
    }
  });
}

/* ------------------------------------------------------------------ */
/* 写入口 tx                                                             */
/* ------------------------------------------------------------------ */

export interface TxMeta {
  action: string;
  objectType?: string;
  objectId?: string;
  objectName?: string;
  reason?: string;
  before?: string;
  after?: string;
  permission?: Action;
  taskId?: string;
  dedupeKey?: string;
  skipAudit?: boolean;
  actorName?: string;
}

export class TxPermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TxPermissionError';
  }
}

const inFlightKeys = new Set<string>();
let txLock = false;

function nextAuditId(state: V4State): string {
  const used = new Set(state.auditLogs.map((l) => l.id));
  let n = state.auditLogs.length + 1;
  let id = `AUD-${String(n).padStart(4, '0')}`;
  while (used.has(id)) {
    n += 1;
    id = `AUD-${String(n).padStart(4, '0')}`;
  }
  return id;
}

interface CapturedActor {
  id: string;
  name: string;
  account: string;
}

function appendAudit(
  state: V4State,
  meta: TxMeta,
  result: string,
  actorAtEntry: CapturedActor,
  roleAtEntry: Role,
): void {
  if (meta.skipAudit) return;
  const log: AuditLog = {
    id: nextAuditId(state),
    at: state.clock,
    actorId: actorAtEntry.id,
    actorName: meta.actorName || actorAtEntry.name,
    role: roleAtEntry,
    action: meta.action,
    objectType: meta.objectType || 'system',
    objectId: meta.objectId || '—',
    objectName: meta.objectName,
    reason: meta.reason,
    before: meta.before,
    after: meta.after,
    result,
    taskId: meta.taskId,
  };
  // 写入前统一脱敏：状态内存与持久化均不含明文凭据；正常业务文本保持可读。
  state.auditLogs.push(sanitizeAuditFields(log));
  if (state.auditLogs.length > 1000) state.auditLogs = state.auditLogs.slice(state.auditLogs.length - 1000);
}

/**
 * 统一写入口：fn 接收可安全修改的 draft（副本）。
 * 自动完成：权限校验 → 防重复 → 执行 → seq+1 → 操作日志 → 持久化 → 通知。
 * 失败时保留原状态（仅追加失败日志）并抛出异常。
 */
export function tx<T>(fn: (draft: V4State) => T, meta?: TxMeta): T {
  const effectiveMeta: TxMeta = meta || { action: '更新数据', skipAudit: true };
  const need = effectiveMeta.permission || 'write';
  const roleAtEntry = getRole();
  if (!can(roleAtEntry, need)) {
    throw new TxPermissionError(`无权限：当前角色（${ROLE_LABEL[roleAtEntry]}）不能执行「${effectiveMeta.action}」`);
  }
  const current = getState();
  // 业务写操作（非 demo:control）要求当前演示角色存在同工厂/场景下 status='正常' 且角色匹配的有效账号。
  // 撤权/停用后即使演示角色仍切到该角色，也不能通过共享 tx 写入，避免日志出现 ROLE-<role> 的放行记录。
  if (need !== 'demo:control') {
    const activeAccount = findActiveAccount(current, roleAtEntry);
    if (!activeAccount) {
      throw new TxPermissionError(
        `当前演示身份已停用或撤权：${ROLE_LABEL[roleAtEntry]}没有有效账号，不能执行「${effectiveMeta.action}」`,
      );
    }
  }
  // 写前身份捕获：事务内修改当前账号自身角色/状态时，成功/失败日志仍归属操作前身份。
  const actorAtEntry: CapturedActor = currentActor(current, roleAtEntry);
  const dedupeKey = effectiveMeta.dedupeKey;
  if (dedupeKey) {
    if (inFlightKeys.has(dedupeKey)) throw new Error('重复提交：相同操作正在处理中');
    inFlightKeys.add(dedupeKey);
  }
  if (txLock) {
    if (dedupeKey) inFlightKeys.delete(dedupeKey);
    throw new Error('重复提交：检测到嵌套写操作');
  }
  txLock = true;
  const scenario = activeScenario;
  const draft = deepClone(current);
  try {
    const result = fn(draft);
    syncProductLineAvailabilityAlerts(draft);
    draft.seq = current.seq + 1;
    if (!effectiveMeta.skipAudit) appendAudit(draft, effectiveMeta, '成功', actorAtEntry, roleAtEntry);
    commitState(scenario, draft);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const failed = deepClone(current);
    failed.seq = current.seq + 1;
    if (!effectiveMeta.skipAudit) appendAudit(failed, effectiveMeta, `失败：${message}`, actorAtEntry, roleAtEntry);
    commitState(scenario, failed);
    throw err;
  } finally {
    txLock = false;
    if (dedupeKey) inFlightKeys.delete(dedupeKey);
  }
}

/* ------------------------------------------------------------------ */
/* 时钟控制（演示控制，允许三类角色操作）                                 */
/* ------------------------------------------------------------------ */

function resolveTargetClock(currentClock: string, msOrToIso: number | string): string {
  if (typeof msOrToIso === 'number') {
    if (!Number.isFinite(msOrToIso)) throw new Error('无效的时钟推进毫秒数');
    return toBeijingIso(parseTime(currentClock) + msOrToIso);
  }
  const raw = String(msOrToIso).trim();
  if (/^\d{2}:\d{2}$/.test(raw)) {
    return atBeijingTime(beijingParts(currentClock).dateStr, raw);
  }
  const parsed = parseTime(raw);
  if (Number.isNaN(parsed)) throw new Error(`无法解析目标时间：${raw}`);
  return toBeijingIso(parsed);
}

/** 推进模拟时钟：number 为增量毫秒；字符串为绝对时间（ISO 或 HH:mm，只能向前）。 */
export function advanceClock(msOrToIso: number | string): V4State {
  const current = getState();
  const targetIso = resolveTargetClock(current.clock, msOrToIso);
  if (parseTime(targetIso) < parseTime(current.clock)) {
    throw new Error(`时钟不能回退：当前 ${current.clock}，目标 ${targetIso}`);
  }
  tx(
    (draft) => {
      const prev = draft.clock;
      draft.clock = targetIso;
      draft.flags.lastClockAdvanceFrom = prev;
      draft.flags.lastClockAdvanceAt = targetIso;
    },
    {
      action: '演示：推进时钟',
      objectType: 'clock',
      objectId: 'clock',
      objectName: '模拟时钟',
      before: current.clock,
      after: targetIso,
      permission: 'demo:control',
    },
  );
  return getState();
}

/** 直接设置模拟时钟（允许任意方向，供演示/QA 使用）。 */
export function setClock(iso: string): V4State {
  const targetIso = resolveTargetClock(getState().clock, iso);
  tx(
    (draft) => {
      draft.clock = targetIso;
    },
    {
      action: '演示：设置时钟',
      objectType: 'clock',
      objectId: 'clock',
      objectName: '模拟时钟',
      after: targetIso,
      permission: 'demo:control',
    },
  );
  return getState();
}

/* ------------------------------------------------------------------ */
/* 故障注入与恢复                                                        */
/* ------------------------------------------------------------------ */

export interface FaultTarget {
  targetType: 'line' | 'node' | 'card';
  targetId: string;
  reason?: string;
}

function normalizeFaultTarget(target?: FaultTarget | string): FaultTarget | null {
  const state = getState();
  if (!target) {
    const l02 = state.productionLines.find((l) => l.id === 'L02' || l.code === 'L02') || state.productionLines.find((l) => l.status === '生产中');
    if (!l02) throw new Error('当前场景没有可注入故障的生产线');
    return { targetType: 'line', targetId: l02.id };
  }
  if (typeof target === 'string') {
    if (state.productionLines.some((l) => l.id === target || l.code === target)) return { targetType: 'line', targetId: target };
    if (state.nodes.some((n) => n.id === target || n.code === target)) return { targetType: 'node', targetId: target };
    if (state.cards.some((c) => c.id === target)) return { targetType: 'card', targetId: target };
    throw new Error(`找不到故障目标：${target}`);
  }
  return target;
}

/**
 * 注入故障（默认 ops 场景的 L02 整线故障）。
 * 已存在同目标未恢复故障时直接返回该故障，不重复创建告警。
 */
export function injectFault(target?: FaultTarget | string): FaultRecord {
  const t = normalizeFaultTarget(target);
  if (!t) throw new Error('无法确定故障目标');
  const state = getState();
  const existing = state.faults.find(
    (f) => f.status === 'active' && f.targetType === t.targetType && f.targetId === t.targetId,
  );
  if (existing) return existing;
  let createdId = '';
  tx(
    (draft) => {
      const actor = currentActor(draft, getRole());
      const seq = draft.seq + 1;
      const faultId = `FLT-${String(seq).padStart(4, '0')}`;
      createdId = faultId;
      const line = t.targetType === 'line' ? draft.productionLines.find((l) => l.id === t.targetId || l.code === t.targetId) : undefined;
      const lineIdResolved = line ? line.id : t.targetId;
      const node = t.targetType === 'node' ? draft.nodes.find((n) => n.id === t.targetId || n.code === t.targetId) : undefined;
      const nodeIdResolved = node ? node.id : t.targetId;
      const impactedNodes: string[] = [];
      if (line) {
        line.nodeIds.forEach((n) => impactedNodes.push(n));
      } else if (node) {
        impactedNodes.push(node.id);
      } else if (t.targetType === 'card') {
        const card = draft.cards.find((c) => c.id === t.targetId);
        if (card) impactedNodes.push(card.nodeId);
      }
      const title = line
        ? `生产线 ${line.code} 整线故障`
        : t.targetType === 'node'
          ? `节点 ${node?.code || nodeIdResolved} 故障`
          : `单卡故障 ${t.targetId}`;
      const reason = t.reason || (line ? '演示故障注入：整线故障，暂不替换节点' : '演示故障注入：硬件故障');
      const fault: FaultRecord = {
        id: faultId,
        targetType: t.targetType,
        targetId: line ? line.id : t.targetType === 'node' ? nodeIdResolved : t.targetId,
        startedAt: draft.clock,
        recoveredAt: null,
        status: 'active',
        reason,
        impact: line ? `${line.name} 全部实例不可用；轮询目标仅剩其他健康产线` : `影响节点 ${nodeIdResolved}`,
      };
      draft.faults.push(fault);
      if (line) {
        line.health = '故障';
        draft.instances.forEach((inst) => {
          if (inst.lineId === line.id && inst.status === '运行中') inst.status = '异常';
        });
      }
      impactedNodes.forEach((nid) => {
        const n = draft.nodes.find((x) => x.id === nid);
        if (n) n.health = '故障';
      });
      // 影响客户：当前时刻覆盖中的保障客户
      const impactCustomers = Array.from(
        new Set(
          draft.reservations
            .filter((r) => r.status !== '已释放' && r.status !== '已取消' && parseTime(r.startIso) <= parseTime(draft.clock) && parseTime(draft.clock) < parseTime(r.endIso) && (!line || r.productLineId === line.productLineId || true))
            .map((r) => r.customerId),
        ),
      );
      const alertId = `AL-${draft.clock.replace(/[^0-9]/g, '').slice(0, 12)}-${String(seq).padStart(2, '0')}`;
      draft.alerts.unshift({
        id: alertId,
        ruleId: line ? 'R-INST-ABN' : t.targetType === 'card' ? 'R-CARD-FAULT' : 'R-NODE-OFFLINE',
        level: '严重',
        status: '待确认',
        title,
        objectType: line ? 'productionLine' : t.targetType === 'node' ? 'node' : 'card',
        objectId: fault.targetId,
        objectName: line ? line.name : fault.targetId,
        productLineId: line?.productLineId || (t.targetType === 'node' && node ? draft.productionLines.find((l) => l.nodeIds.includes(node.id))?.productLineId || undefined : undefined),
        startedAt: draft.clock,
        recoveredAt: null,
        closedAt: null,
        count: 1,
        assignee: null,
        impactCustomers,
        impact: line
          ? `${line.code} 有效产能降为 0，全厂有效产能下降；保障不变，出现保障缺口`
          : fault.impact,
        timeline: [
          { at: draft.clock, action: '触发', note: line ? '整线故障；有效产能降为 0，轮询仅可选健康产线' : reason },
        ],
      });
      // 网关健康目标数更新
      const gw = draft.gateways[0];
      if (gw) {
        gw.healthyTargets = draft.productionLines.filter((l) => l.status === '生产中' && l.health === '健康').length;
        gw.totalTargets = draft.productionLines.filter((l) => l.status !== '已归档' && l.status !== '已停产').length;
        gw.status = gw.healthyTargets > 0 ? '降级' : '停用';
      }
      void actor;
    },
    {
      action: '演示：注入故障',
      objectType: t.targetType === 'line' ? 'productionLine' : t.targetType,
      objectId: t.targetId,
      objectName: `故障注入 ${t.targetId}`,
      reason: '演示故障注入',
      after: `注入 ${t.targetType} ${t.targetId} 故障`,
      permission: 'demo:control',
    },
  );
  const rec = getState().faults.find((f) => f.id === createdId);
  return rec || getState().faults[getState().faults.length - 1];
}

/** 恢复故障（按 faultId / targetId 指定，省略则恢复全部 active 故障）；自动恢复对应告警。 */
export function recoverFault(targetOrFaultId?: string): FaultRecord[] {
  const state = getState();
  const actives = state.faults.filter((f) => f.status === 'active' && (!targetOrFaultId || f.id === targetOrFaultId || f.targetId === targetOrFaultId));
  if (actives.length === 0) return [];
  const recoveredIds = actives.map((f) => f.id);
  const recoveredTargets = actives.map((f) => ({ targetType: f.targetType, targetId: f.targetId }));
  tx(
    (draft) => {
      const actor = currentActor(draft, getRole());
      draft.faults.forEach((f) => {
        if (!recoveredIds.includes(f.id)) return;
        f.status = 'recovered';
        f.recoveredAt = draft.clock;
        f.recoveredBy = actor.name;
      });
      recoveredTargets.forEach((t) => {
        if (t.targetType === 'line') {
          const line = draft.productionLines.find((l) => l.id === t.targetId);
          const otherActive = draft.faults.some((f) => f.status === 'active' && (f.targetId === t.targetId || line?.nodeIds.includes(f.targetId)));
          if (line && !otherActive) {
            line.health = '健康';
            draft.instances.forEach((inst) => {
              if (inst.lineId === line.id && inst.status === '异常') inst.status = '运行中';
            });
            line.nodeIds.forEach((nid) => {
              const n = draft.nodes.find((x) => x.id === nid);
              if (n) n.health = '健康';
            });
          }
        } else if (t.targetType === 'node') {
          const n = draft.nodes.find((x) => x.id === t.targetId);
          if (n && !draft.faults.some((f) => f.status === 'active' && f.targetId === t.targetId)) n.health = '健康';
        }
      });
      // 自动恢复相关告警
      draft.alerts.forEach((a) => {
        if ((a.status === '待确认' || a.status === '处理中') && a.recoveredAt == null) {
          const match = actives.some((f) => {
            if (f.targetType === 'line') {
              const line = draft.productionLines.find((l) => l.id === f.targetId);
              return a.objectId === f.targetId || (line && a.productLineId === line.productLineId && a.ruleId !== 'R-CARD-FAULT' && a.ruleId !== 'R-GW-NO-TARGET');
            }
            return a.objectId === f.targetId && a.ruleId === (f.targetType === 'card' ? 'R-CARD-FAULT' : 'R-NODE-OFFLINE');
          });
          if (match) {
            a.status = '已恢复';
            a.recoveredAt = draft.clock;
            a.timeline.push({ at: draft.clock, action: '恢复', note: '故障已排除，复检通过，告警自动恢复' });
          }
        }
      });
      const gw = draft.gateways[0];
      if (gw) {
        gw.healthyTargets = draft.productionLines.filter((l) => l.status === '生产中' && l.health === '健康').length;
        gw.totalTargets = draft.productionLines.filter((l) => l.status !== '已归档' && l.status !== '已停产').length;
        gw.status = gw.healthyTargets > 0 ? '运行中' : '停用';
      }
    },
    {
      action: '演示：恢复故障',
      objectType: 'fault',
      objectId: recoveredIds.join(','),
      objectName: '故障恢复',
      reason: '故障排除并完成复检',
      after: `恢复 ${recoveredIds.length} 条故障`,
      permission: 'demo:control',
    },
  );
  return getState().faults.filter((f) => recoveredIds.includes(f.id));
}

/** 故障注入开关：false 恢复全部活动故障；true 注入默认故障；字符串/对象注入指定目标。 */
export function setFaultInjection(target: boolean | string | FaultTarget = true): FaultRecord | FaultRecord[] | null {
  if (target === false) return recoverFault();
  return injectFault(typeof target === 'boolean' ? undefined : target);
}

/** 便捷别名：恢复指定生产线（默认最新活动故障）。 */
export function restoreLine(lineId?: string): FaultRecord[] {
  return recoverFault(lineId);
}

/** 仅用于自检/演示清理：清除当前场景所有活动故障（不写日志）。 */
export function clearFaultsSilently(): void {
  const current = getState();
  const draft = deepClone(current);
  let changed = false;
  draft.faults.forEach((f) => {
    if (f.status === 'active') {
      f.status = 'recovered';
      f.recoveredAt = draft.clock;
      changed = true;
    }
  });
  if (changed) commitState(activeScenario, draft);
}

export { addHours };

/** 存储键快照（自检/测试用）：返回 tf-v4: 相关 key 与 V3 key 列表。 */
export function storageSnapshot(): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  out[KEY_SCENARIO_FRESH] = readStorage(KEY_SCENARIO_FRESH);
  out[KEY_SCENARIO_OPS] = readStorage(KEY_SCENARIO_OPS);
  out[KEY_ACTIVE_SCENARIO] = readStorage(KEY_ACTIVE_SCENARIO);
  out[KEY_ROLE] = readStorage(KEY_ROLE);
  return out;
}

export function restoreStorageSnapshot(snap: Record<string, string | null>): void {
  Object.keys(snap).forEach((k) => {
    const v = snap[k];
    if (v === null || v === undefined) removeStorage(k);
    else writeStorage(k, v);
  });
  reloadFromStorage();
}

export { removeStorage };
export type { V4State };