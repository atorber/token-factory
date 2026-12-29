import type {
  ActionResult, AppRecord, DemandEvalResult, DemandRecord, GrantRecord, GuaranteeRecord,
  LineAssignment, LineRecord, RequestRecord, RoutingPolicy, ServiceRecord, TaskRecord, V3State,
} from './types';
import { ActionContext, fail, nextId, ok, pushAudit } from './actions-utils';
import {
  computeServiceCapacity, evaluateDemand, evaluateDemandRecord, lineFaultInfo,
  pickLineForPolicy, previewPolicy,
} from './selectors';
import { addDays, parseMs, toShDay } from './time';
import { deptForAppId, deptOfDemand, deptOfGrant, deptOfGuarantee, lenderDeptOf, resolveDept } from './depts';
import { validateRecipeImage, isRecipeEligibleModel, recipeScopeError } from './selectors';

function recipeImageCode(state: V3State, recipe: { imageVersionId?: string | null }): string {
  if (!recipe.imageVersionId) return 'NO_IMAGE';
  const img = state.imageVersions.find((x) => x.id === recipe.imageVersionId);
  if (!img) return 'IMAGE_NOT_FOUND';
  if (img.status === 'disabled') return 'IMAGE_DISABLED';
  if (img.status !== 'enabled') return 'IMAGE_NOT_ENABLED';
  return 'IMAGE_MISMATCH';
}

function makeTask(state: V3State, task: Omit<TaskRecord, 'id'>): TaskRecord {
  const t: TaskRecord = { id: nextId(state, 'task', 'TASK-', 3), ...task };
  state.tasks.push(t);
  return t;
}

function pushTaskAlert(state: V3State, task: TaskRecord, lineId: string, error: string, level: 'warning' | 'critical' = 'critical') {
  state.alerts.push({
    id: nextId(state, 'alert', 'AL-', 3), code: 'TASK-FAILED', dedupeKey: `task:${task.id}`, level, type: 'task',
    title: `任务失败：${task.title}`, desc: `${error}。可在产线详情“清理失败占用”后重试；恢复入口：演示控制对应开关。`,
    resourceType: 'line', resourceId: lineId, status: 'open', createdAt: state.clock,
    ackedAt: null, ackedBy: null, recoveredAt: null, closedAt: null, updatedAt: state.clock, taskId: task.id,
    impact: { serviceId: state.lines.find((l) => l.id === lineId)?.serviceId || undefined, note: error },
  });
}

function closeActiveOccupancy(state: V3State, nodeId: string, endIso: string) {
  for (const o of state.occupancy) {
    if (o.nodeId === nodeId && o.end === null) o.end = endIso;
  }
}

function recoverTaskAlert(state: V3State, taskId: string, now: string) {
  for (const a of state.alerts) {
    if (a.type === 'task' && a.taskId === taskId && !a.recoveredAt) {
      a.recoveredAt = now;
      a.desc = `${a.desc || ''}（失败占用已清理，可关闭告警）`;
      a.updatedAt = now;
    }
  }
}

function startOccupancy(state: V3State, nodeId: string, lineId: string, role: 'mixed' | 'prefill' | 'decode', atIso: string) {
  closeActiveOccupancy(state, nodeId, atIso);
  const id = `OCC-${state.occupancy.length + 1}-${Math.floor(parseMs(atIso) / 1000)}`;
  state.occupancy.push({ id, nodeId, lineId, role, start: atIso, end: null });
}

function effectiveBaseline(state: V3State, recipeId: string, recipeVersion: number) {
  return state.baselines.find((b) => b.recipeId === recipeId && b.recipeVersion === recipeVersion && b.status === 'published') || null;
}

/* ==================== 生产需求 / 保障 ==================== */

export interface DemandInput {
  name: string; dept?: string; appId?: string; modelId: string; versionId: string; serviceId: string;
  mode?: 'guarantee' | 'shared'; input: number; output: number; hitRatePct: number;
  concurrency?: number; contextLen?: number; qualityNote?: string;
  startDate: string; endDate: string; dailyStart: string; dailyEnd: string;
}

function validateDemandInput(state: V3State, p: DemandInput, excludeGuaranteeId?: string | null): { error?: string; code?: string; evalResult?: DemandEvalResult } {
  const dept = (p.dept || '').trim() || (p.appId && state.apps.some((a) => a.id === p.appId) ? deptForAppId(p.appId, state.apps) : '');
  if (!dept) return { error: '请选择需求部门', code: 'VALIDATION' };
  if (!p.modelId || !state.models.some((m) => m.id === p.modelId)) return { error: '请选择模型', code: 'VALIDATION' };
  const model = state.models.find((m) => m.id === p.modelId);
  if (!model?.versions.some((v) => v.id === p.versionId)) return { error: '请选择模型版本', code: 'VALIDATION' };
  const svc = state.services.find((s) => s.id === p.serviceId);
  if (!svc) return { error: '请选择模型服务', code: 'VALIDATION' };
  if (svc.modelId !== p.modelId || svc.versionId !== p.versionId) return { error: `服务 ${svc.callId} 固定模型版本 ${svc.modelId} ${svc.versionId}，与需求所选模型版本不一致`, code: 'VERSION' };
  const input = Number(p.input); const output = Number(p.output); const hit = Number(p.hitRatePct);
  if (!Number.isFinite(input) || input <= 0) return { error: '输入保障量必须为正数（Token/s）', code: 'VALIDATION' };
  if (!Number.isFinite(output) || output <= 0) return { error: '输出保障量必须为正数（Token/s）', code: 'VALIDATION' };
  if (!Number.isFinite(hit) || hit < 0 || hit > 100) return { error: '预计命中率须在 0–100% 之间', code: 'VALIDATION' };
  if (!p.startDate || !p.endDate || p.endDate < p.startDate) return { error: '保障周期结束日期须不早于开始日期', code: 'VALIDATION' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(p.endDate)) return { error: '日期格式应为 YYYY-MM-DD', code: 'VALIDATION' };
  const toMin = (t: string) => { const [h, m] = (t || '').split(':').map(Number); return h * 60 + (m || 0); };
  if (toMin(p.dailyStart) < 0 || toMin(p.dailyEnd) > 1440 || toMin(p.dailyStart) >= toMin(p.dailyEnd)) return { error: '每日时段需满足 开始 < 结束 且位于 00:00–24:00', code: 'VALIDATION' };
  const evalResult = evaluateDemand(state, {
    appId: p.appId || '', dept, modelId: p.modelId, versionId: p.versionId, serviceId: p.serviceId,
    input, output, hitRatePct: hit, startDate: p.startDate, endDate: p.endDate, dailyStart: p.dailyStart, dailyEnd: p.dailyEnd,
  }, excludeGuaranteeId);
  return { evalResult };
}

export function createDemand(state: V3State, payload: Partial<DemandInput> & { status?: 'draft' | 'pending_eval' }, ctx: ActionContext): ActionResult<DemandRecord> {
  const p = payload as DemandInput;
  const name = (p.name || '').trim();
  if (!name) return fail('请填写需求名称', 'VALIDATION', { actionLabel: '新建生产需求', objectType: 'demand' });
  const v = validateDemandInput(state, p);
  if (v.error) return fail(v.error, v.code, { actionLabel: '新建生产需求', objectType: 'demand', objectName: name });
  const id = nextId(state, 'demand', 'D-', 2);
  const legacyApp = p.appId ? state.apps.find((a) => a.id === p.appId) : undefined;
  const demand: DemandRecord = {
    id, name, dept: (p.dept || '').trim() || deptForAppId(p.appId, state.apps),
    appId: legacyApp?.id || '', modelId: p.modelId, versionId: p.versionId, serviceId: p.serviceId,
    mode: p.mode || 'guarantee', input: Number(p.input), output: Number(p.output), hitRatePct: Number(p.hitRatePct),
    concurrency: p.concurrency, contextLen: p.contextLen, qualityNote: p.qualityNote,
    startDate: p.startDate, endDate: p.endDate, dailyStart: p.dailyStart, dailyEnd: p.dailyEnd,
    status: payload.status === 'draft' ? 'draft' : 'pending_eval', evalResult: null, guaranteeId: null,
    version: 1, createdAt: state.clock, updatedAt: state.clock,
  };
  state.demands.push(demand);
  pushAudit(state, ctx, { action: 'demand.create', actionLabel: '新建生产需求', objectType: 'demand', objectId: demand.id, objectName: demand.name, after: { dept: demand.dept, serviceId: demand.serviceId, input: demand.input, output: demand.output, startDate: demand.startDate, endDate: demand.endDate, dailyStart: demand.dailyStart, dailyEnd: demand.dailyEnd, status: demand.status } });
  return ok(demand);
}

export function evaluateDemandAction(state: V3State, payload: { demandId: string }, ctx: ActionContext): ActionResult<DemandEvalResult & { demand: DemandRecord }> {
  const d = state.demands.find((x) => x.id === payload.demandId);
  if (!d) return fail(`未找到生产需求 ${payload.demandId}`, 'NOT_FOUND', { actionLabel: '评估生产需求', objectType: 'demand', objectId: payload.demandId });
  if (d.status === 'ended') return fail('需求已结束，无法评估', 'INVALID_STATE', { actionLabel: '评估生产需求', objectType: 'demand', objectId: d.id, objectName: d.name });
  const result = evaluateDemandRecord(state, d);
  const before = { status: d.status, gapInput: d.evalResult?.gapInput ?? null, gapOutput: d.evalResult?.gapOutput ?? null };
  d.evalResult = result;
  if (d.status !== 'active') d.status = result.feasible ? 'deliverable' : 'gap';
  d.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'demand.evaluate', actionLabel: '评估生产需求（只读）', objectType: 'demand', objectId: d.id, objectName: d.name, before, after: { status: d.status, gapInput: result.gapInput, gapOutput: result.gapOutput, feasible: result.feasible, summary: result.summary } });
  return ok({ ...result, demand: d });
}

export function previewDemandChange(state: V3State, demandId: string, patch: Partial<DemandInput>): ActionResult<{ evalResult: DemandEvalResult; before: DemandRecord }> {
  const d = state.demands.find((x) => x.id === demandId);
  if (!d) return fail(`未找到生产需求 ${demandId}`, 'NOT_FOUND', { actionLabel: '变更生产需求', objectType: 'demand', objectId: demandId });
  const merged: DemandInput = {
    name: patch.name ?? d.name, dept: patch.dept ?? d.dept, appId: patch.appId ?? d.appId,
    modelId: patch.modelId ?? d.modelId, versionId: patch.versionId ?? d.versionId, serviceId: patch.serviceId ?? d.serviceId,
    input: patch.input ?? d.input, output: patch.output ?? d.output, hitRatePct: patch.hitRatePct ?? d.hitRatePct,
    startDate: patch.startDate ?? d.startDate, endDate: patch.endDate ?? d.endDate,
    dailyStart: patch.dailyStart ?? d.dailyStart, dailyEnd: patch.dailyEnd ?? d.dailyEnd,
    mode: patch.mode ?? d.mode, concurrency: patch.concurrency ?? d.concurrency, contextLen: patch.contextLen ?? d.contextLen, qualityNote: patch.qualityNote ?? d.qualityNote,
  };
  const v = validateDemandInput(state, merged, d.guaranteeId);
  if (v.error) return fail(v.error, v.code || 'VALIDATION', { actionLabel: '变更生产需求', objectType: 'demand', objectId: d.id, objectName: d.name });
  return ok({ evalResult: v.evalResult!, before: d });
}

export function changeDemand(state: V3State, payload: { demandId: string; patch: Partial<DemandInput>; expectedVersion?: number; commit?: boolean }, ctx: ActionContext): ActionResult<{ demand: DemandRecord; evalResult: DemandEvalResult }> {
  const d = state.demands.find((x) => x.id === payload.demandId);
  if (!d) return fail(`未找到生产需求 ${payload.demandId}`, 'NOT_FOUND', { actionLabel: '变更生产需求', objectType: 'demand', objectId: payload.demandId });
  if (d.status === 'ended') return fail('需求已结束，无法变更', 'INVALID_STATE', { actionLabel: '变更生产需求', objectType: 'demand', objectId: d.id, objectName: d.name });
  if (payload.expectedVersion !== undefined && payload.expectedVersion !== d.version) {
    return fail(`需求已被其他操作修改（当前版本 v${d.version}，你查看的是 v${payload.expectedVersion}），请刷新后重试；草稿已保留`, 'CONFLICT', { actionLabel: '变更生产需求', objectType: 'demand', objectId: d.id, objectName: d.name });
  }
  const patch = payload.patch || {};
  const merged: DemandInput = {
    name: patch.name ?? d.name, dept: patch.dept ?? d.dept, appId: patch.appId ?? d.appId,
    modelId: patch.modelId ?? d.modelId, versionId: patch.versionId ?? d.versionId, serviceId: patch.serviceId ?? d.serviceId,
    input: patch.input ?? d.input, output: patch.output ?? d.output, hitRatePct: patch.hitRatePct ?? d.hitRatePct,
    startDate: patch.startDate ?? d.startDate, endDate: patch.endDate ?? d.endDate,
    dailyStart: patch.dailyStart ?? d.dailyStart, dailyEnd: patch.dailyEnd ?? d.dailyEnd,
    mode: patch.mode ?? d.mode, concurrency: patch.concurrency ?? d.concurrency, contextLen: patch.contextLen ?? d.contextLen, qualityNote: patch.qualityNote ?? d.qualityNote,
  };
  const v = validateDemandInput(state, merged, d.guaranteeId);
  if (v.error) return fail(v.error, v.code || 'VALIDATION', { actionLabel: '变更生产需求', objectType: 'demand', objectId: d.id, objectName: d.name });
  const evalResult = v.evalResult!;
  if (d.status === 'active' && d.guaranteeId) {
    if (!evalResult.feasible) {
      return fail(`变更后存在缺口 ${Math.round(evalResult.gapInput).toLocaleString('en-US')} / ${Math.round(evalResult.gapOutput).toLocaleString('en-US')}，变更失败并保留原保障`, 'GAP', { actionLabel: '变更生产需求', objectType: 'demand', objectId: d.id, objectName: d.name });
    }
    const g = state.guarantees.find((x) => x.id === d.guaranteeId);
    if (g) {
      const gBefore = { input: g.input, output: g.output, dailyStart: g.dailyStart, dailyEnd: g.dailyEnd, startDate: g.startDate, endDate: g.endDate, version: g.version };
      g.input = merged.input; g.output = merged.output; g.hitRatePct = merged.hitRatePct;
      g.dailyStart = merged.dailyStart; g.dailyEnd = merged.dailyEnd; g.startDate = merged.startDate; g.endDate = merged.endDate;
      g.allDay = merged.dailyStart === '00:00' && merged.dailyEnd === '24:00';
      g.version += 1; g.updatedAt = state.clock;
      pushAudit(state, ctx, { action: 'guarantee.change', actionLabel: '变更保障（先扣旧再评新）', objectType: 'guarantee', objectId: g.id, objectName: `${deptOfGuarantee(g, state.apps)} · ${g.serviceId} 保障`, before: gBefore, after: { ...gBefore, input: g.input, output: g.output, dailyStart: g.dailyStart, dailyEnd: g.dailyEnd, startDate: g.startDate, endDate: g.endDate, version: g.version } });
    }
  }
  const before = { name: d.name, input: d.input, output: d.output, dailyStart: d.dailyStart, dailyEnd: d.dailyEnd, startDate: d.startDate, endDate: d.endDate, version: d.version };
  d.name = merged.name; d.dept = merged.dept || deptOfDemand(d, state.apps); d.appId = merged.appId || ''; d.modelId = merged.modelId; d.versionId = merged.versionId; d.serviceId = merged.serviceId;
  d.mode = merged.mode || d.mode; d.input = merged.input; d.output = merged.output; d.hitRatePct = merged.hitRatePct;
  d.startDate = merged.startDate; d.endDate = merged.endDate; d.dailyStart = merged.dailyStart; d.dailyEnd = merged.dailyEnd;
  d.evalResult = evalResult;
  d.version += 1;
  if (d.status !== 'active') d.status = evalResult.feasible ? 'deliverable' : 'gap';
  d.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'demand.change', actionLabel: '变更生产需求', objectType: 'demand', objectId: d.id, objectName: d.name, before, after: { ...before, name: d.name, input: d.input, output: d.output, dailyStart: d.dailyStart, dailyEnd: d.dailyEnd, version: d.version, status: d.status, gapInput: evalResult.gapInput, gapOutput: evalResult.gapOutput } });
  return ok({ demand: d, evalResult });
}

export function activateDemand(state: V3State, payload: { demandId: string }, ctx: ActionContext): ActionResult<{ demand: DemandRecord; guarantee: GuaranteeRecord; idempotent?: boolean }> {
  const d = state.demands.find((x) => x.id === payload.demandId);
  if (!d) return fail(`未找到生产需求 ${payload.demandId}`, 'NOT_FOUND', { actionLabel: '开通生產需求保障', objectType: 'demand', objectId: payload.demandId });
  if (d.status === 'active' && d.guaranteeId) {
    const g = state.guarantees.find((x) => x.id === d.guaranteeId);
    if (g) return ok({ demand: d, guarantee: g, idempotent: true });
  }
  if (d.status === 'ended') return fail('需求已结束，无法开通', 'INVALID_STATE', { actionLabel: '开通生产需求保障', objectType: 'demand', objectId: d.id, objectName: d.name });
  if (d.mode === 'shared') return fail('共享需求无需开通保障，请直接使用共享授权', 'INVALID_STATE', { actionLabel: '开通生产需求保障', objectType: 'demand', objectId: d.id, objectName: d.name });
  const dept = deptOfDemand(d, state.apps);
  const grant = state.grants.find((g) => g.serviceId === d.serviceId && g.status === 'active' && deptOfGrant(g, state.apps) === dept);
  if (!grant) return fail('部门尚未授权该服务，请先在模型服务页完成授权（开通前可补选）', 'NO_GRANT', { actionLabel: '开通生产需求保障', objectType: 'demand', objectId: d.id, objectName: d.name });
  const evalResult = evaluateDemandRecord(state, d);
  if (!evalResult.feasible) {
    return fail(`存在保障缺口 ${Math.round(evalResult.gapInput).toLocaleString('en-US')} / ${Math.round(evalResult.gapOutput).toLocaleString('en-US')} Token/s，无法开通。请先扩产或调整需求`, 'GAP', { actionLabel: '开通生产需求保障', objectType: 'demand', objectId: d.id, objectName: d.name, after: { gapInput: evalResult.gapInput, gapOutput: evalResult.gapOutput } });
  }
  const existingForDemand = state.guarantees.find((g) => g.demandId === d.id && g.status === 'active');
  if (existingForDemand) {
    d.guaranteeId = existingForDemand.id;
    d.status = 'active';
    return ok({ demand: d, guarantee: existingForDemand, idempotent: true });
  }
  const id = nextId(state, 'guarantee', 'G-', 2);
  const guarantee: GuaranteeRecord = {
    id, appId: d.appId || '', dept, serviceId: d.serviceId, grantId: grant.id, mode: 'guarantee',
    input: d.input, output: d.output, hitRatePct: d.hitRatePct,
    allDay: d.dailyStart === '00:00' && d.dailyEnd === '24:00', dailyStart: d.dailyStart, dailyEnd: d.dailyEnd,
    startDate: d.startDate, endDate: d.endDate, status: 'active', allowBorrow: grant.allowBorrow, demandId: d.id,
    version: 1, createdAt: state.clock, updatedAt: state.clock,
  };
  if (grant.mode === 'shared') {
    grant.mode = 'guarantee';
    grant.fallbackMode = 'shared';
  }
  state.guarantees.push(guarantee);
  d.guaranteeId = guarantee.id;
  d.status = 'active';
  d.evalResult = evalResult;
  d.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'demand.activate', actionLabel: '开通生产需求保障', objectType: 'demand', objectId: d.id, objectName: d.name, after: { status: 'active', guaranteeId: guarantee.id, input: guarantee.input, output: guarantee.output, dailyStart: guarantee.dailyStart, dailyEnd: guarantee.dailyEnd, version: guarantee.version } });
  pushAudit(state, ctx, { action: 'guarantee.create', actionLabel: '写入保障记录（开通锁一次）', objectType: 'guarantee', objectId: guarantee.id, objectName: `${dept} · ${d.serviceId} 时段保障`, after: { dept, input: guarantee.input, output: guarantee.output, dailyStart: guarantee.dailyStart, dailyEnd: guarantee.dailyEnd, startDate: guarantee.startDate, endDate: guarantee.endDate } });
  return ok({ demand: d, guarantee });
}

export function endDemand(state: V3State, payload: { demandId: string }, ctx: ActionContext): ActionResult<{ demand: DemandRecord; releasedGuaranteeId: string | null }> {
  const d = state.demands.find((x) => x.id === payload.demandId);
  if (!d) return fail(`未找到生产需求 ${payload.demandId}`, 'NOT_FOUND', { actionLabel: '结束生产需求', objectType: 'demand', objectId: payload.demandId });
  if (d.status === 'ended') return ok({ demand: d, releasedGuaranteeId: null });
  let released: string | null = null;
  if (d.guaranteeId) {
    const g = state.guarantees.find((x) => x.id === d.guaranteeId);
    if (g && (g.status === 'active' || g.status === 'pending')) {
      g.status = 'released'; g.updatedAt = state.clock; released = g.id;
    }
  }
  d.status = 'ended'; d.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'demand.end', actionLabel: '结束生产需求', objectType: 'demand', objectId: d.id, objectName: d.name, after: { status: 'ended', releasedGuaranteeId: released } });
  return ok({ demand: d, releasedGuaranteeId: released });
}

export function releaseGuarantee(state: V3State, payload: { guaranteeId: string }, ctx: ActionContext): ActionResult<GuaranteeRecord> {
  const g = state.guarantees.find((x) => x.id === payload.guaranteeId);
  if (!g) return fail(`未找到保障记录 ${payload.guaranteeId}`, 'NOT_FOUND', { actionLabel: '释放保障', objectType: 'guarantee', objectId: payload.guaranteeId });
  if (g.status === 'released' || g.status === 'expired') return ok(g);
  g.status = 'released'; g.updatedAt = state.clock;
  if (g.demandId) {
    const d = state.demands.find((x) => x.id === g.demandId);
    if (d && d.status !== 'ended') { d.status = 'ended'; d.updatedAt = state.clock; }
  }
  pushAudit(state, ctx, { action: 'guarantee.release', actionLabel: '释放保障', objectType: 'guarantee', objectId: g.id, objectName: `${deptOfGuarantee(g, state.apps)} · ${g.serviceId} 保障`, before: { status: 'active', input: g.input, output: g.output }, after: { status: 'released' } });
  return ok(g);
}

export function adjustGuarantee(state: V3State, payload: { guaranteeId: string; patch: { input?: number; output?: number; dailyStart?: string; dailyEnd?: string; startDate?: string; endDate?: string | null } }, ctx: ActionContext): ActionResult<GuaranteeRecord> {
  const g = state.guarantees.find((x) => x.id === payload.guaranteeId);
  if (!g) return fail(`未找到保障记录 ${payload.guaranteeId}`, 'NOT_FOUND', { actionLabel: '调整保障', objectType: 'guarantee', objectId: payload.guaranteeId });
  if (g.status !== 'active' && g.status !== 'pending') return fail('仅生效中/待生效保障可调整', 'INVALID_STATE', { actionLabel: '调整保障', objectType: 'guarantee', objectId: g.id });
  const p = payload.patch || {};
  const input = Number(p.input ?? g.input); const output = Number(p.output ?? g.output);
  const dailyStart = p.dailyStart ?? g.dailyStart; const dailyEnd = p.dailyEnd ?? g.dailyEnd;
  const startDate = p.startDate ?? g.startDate; const endDate = p.endDate !== undefined ? p.endDate : g.endDate;
  if (!Number.isFinite(input) || input <= 0 || !Number.isFinite(output) || output <= 0) return fail('保障量必须为正数', 'VALIDATION', { actionLabel: '调整保障', objectType: 'guarantee', objectId: g.id });
  const today = toShDay(parseMs(state.clock));
  const evalEnd = endDate || addDays(today, 6);
  const evalStart = startDate > today ? startDate : today;
  if (evalEnd < evalStart) return fail('保障周期不合法', 'VALIDATION', { actionLabel: '调整保障', objectType: 'guarantee', objectId: g.id });
  const svc = state.services.find((s) => s.id === g.serviceId);
  const evalRes = evaluateDemand(state, {
    appId: g.appId || '', dept: deptOfGuarantee(g, state.apps), modelId: svc?.modelId || '', versionId: svc?.versionId || '', serviceId: g.serviceId,
    input, output, hitRatePct: g.hitRatePct, startDate: evalStart, endDate: evalEnd, dailyStart, dailyEnd,
  }, g.id);
  if (!evalRes.feasible) {
    return fail(`调整后存在缺口 ${Math.round(evalRes.gapInput).toLocaleString('en-US')} / ${Math.round(evalRes.gapOutput).toLocaleString('en-US')}，失败并保留原保障`, 'GAP', { actionLabel: '调整保障', objectType: 'guarantee', objectId: g.id });
  }
  const before = { input: g.input, output: g.output, dailyStart: g.dailyStart, dailyEnd: g.dailyEnd, startDate: g.startDate, endDate: g.endDate, version: g.version };
  g.input = input; g.output = output; g.dailyStart = dailyStart; g.dailyEnd = dailyEnd; g.startDate = startDate; g.endDate = endDate;
  g.allDay = dailyStart === '00:00' && dailyEnd === '24:00';
  g.version += 1; g.updatedAt = state.clock;
  if (g.demandId) {
    const d = state.demands.find((x) => x.id === g.demandId);
    if (d) {
      d.input = input; d.output = output; d.dailyStart = dailyStart; d.dailyEnd = dailyEnd; d.startDate = startDate; d.endDate = endDate || d.endDate;
      d.evalResult = evalRes; d.version += 1; d.updatedAt = state.clock;
    }
  }
  pushAudit(state, ctx, { action: 'guarantee.adjust', actionLabel: '调整保障', objectType: 'guarantee', objectId: g.id, objectName: `${deptOfGuarantee(g, state.apps)} · ${g.serviceId} 保障`, before, after: { ...before, input, output, dailyStart, dailyEnd, startDate, endDate, version: g.version } });
  return ok(g);
}

export function createGuarantee(state: V3State, payload: { dept?: string; appId?: string; serviceId: string; input: number; output: number; hitRatePct?: number; dailyStart?: string; dailyEnd?: string; startDate?: string; endDate?: string; allowBorrow?: boolean }, ctx: ActionContext): ActionResult<GuaranteeRecord> {
  const app = payload.appId ? state.apps.find((a) => a.id === payload.appId) : undefined;
  if (payload.appId && !app) return fail(`未找到部门/旧应用标识 ${payload.appId}`, 'NOT_FOUND', { actionLabel: '开通保障', objectType: 'guarantee' });
  const dept = (payload.dept || '').trim() || (app ? deptForAppId(app.id, state.apps) : '');
  if (!dept) return fail('请选择部门', 'VALIDATION', { actionLabel: '开通保障', objectType: 'guarantee' });
  const svc = state.services.find((s) => s.id === payload.serviceId);
  if (!svc) return fail('模型服务不存在', 'NOT_FOUND', { actionLabel: '开通保障', objectType: 'guarantee' });
  const grant = state.grants.find((g) => g.serviceId === svc.id && g.status === 'active' && deptOfGrant(g, state.apps) === dept);
  if (!grant) return fail('部门尚未授权该服务，请先授权', 'NO_GRANT', { actionLabel: '开通保障', objectType: 'guarantee', objectName: `${dept} · ${svc.id}` });
  const today = toShDay(parseMs(state.clock));
  const dailyStart = payload.dailyStart || '00:00';
  const dailyEnd = payload.dailyEnd || '24:00';
  const startDate = payload.startDate || today;
  const endDate = payload.endDate || addDays(today, 6);
  const evalRes = evaluateDemand(state, {
    appId: app?.id || '', dept, modelId: svc.modelId, versionId: svc.versionId, serviceId: svc.id,
    input: payload.input, output: payload.output, hitRatePct: payload.hitRatePct ?? 70,
    startDate, endDate, dailyStart, dailyEnd,
  });
  if (!evalRes.feasible) return fail(`存在保障缺口 ${Math.round(evalRes.gapInput).toLocaleString('en-US')} / ${Math.round(evalRes.gapOutput).toLocaleString('en-US')}，无法开通`, 'GAP', { actionLabel: '开通保障', objectType: 'guarantee', objectName: `${dept} · ${svc.id}` });
  const id = nextId(state, 'guarantee', 'G-', 2);
  const g: GuaranteeRecord = {
    id, appId: app?.id || '', dept, serviceId: svc.id, grantId: grant.id, mode: 'guarantee',
    input: Number(payload.input), output: Number(payload.output), hitRatePct: payload.hitRatePct ?? 70,
    allDay: dailyStart === '00:00' && dailyEnd === '24:00', dailyStart, dailyEnd,
    startDate, endDate: payload.endDate || null, status: 'active', allowBorrow: payload.allowBorrow ?? grant.allowBorrow,
    demandId: null, version: 1, createdAt: state.clock, updatedAt: state.clock,
  };
  state.guarantees.push(g);
  const wasShared = grant.mode === 'shared';
  grant.mode = 'guarantee';
  if (wasShared) grant.fallbackMode = 'shared';
  grant.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'guarantee.create', actionLabel: '开通保障', objectType: 'guarantee', objectId: g.id, objectName: `${dept} · ${svc.id} 保障`, after: { dept, input: g.input, output: g.output, dailyStart, dailyEnd, startDate, endDate: g.endDate, status: 'active', grantMode: grant.mode, fallbackMode: grant.fallbackMode || null } });
  return ok(g);
}

/* ==================== 产线 ==================== */

interface LineAssignmentInput { nodeId: string; role?: 'mixed' | 'prefill' | 'decode' }

function validateAssignments(
  state: V3State,
  recipeId: string,
  clusterId: string,
  topology: 'mixed' | 'pd',
  raw: LineAssignmentInput[],
  opts: { allowSingleRole?: boolean } = {},
): { error?: string; code?: string; assignments?: LineAssignment[]; recipe?: V3State['recipes'][number]; baseline?: V3State['baselines'][number] } {
  const f = state.factory;
  if (!f) return { error: '尚未建厂，无法创建产线', code: 'NO_FACTORY' };
  const recipe = state.recipes.find((r) => r.id === recipeId);
  if (!recipe) return { error: `未找到配方 ${recipeId}`, code: 'NOT_FOUND' };
  if (recipe.status !== 'published') return { error: `配方 ${recipe.id} 当前为${recipe.status === 'disabled' ? '已停用' : '未发布'}，不可投产`, code: 'RECIPE_NOT_PUBLISHED' };
  if (recipe.topology !== topology) return { error: `配方拓扑为${recipe.topology === 'pd' ? '分离' : '混合'}，与产线拓扑不一致`, code: 'TOPOLOGY_MISMATCH' };
  const baseline = effectiveBaseline(state, recipe.id, recipe.version);
  if (!baseline) return { error: `配方 ${recipe.id} 无有效 QA 基线，禁止投产`, code: 'NO_BASELINE' };
  const cluster = state.clusters.find((c) => c.id === clusterId);
  if (!cluster) return { error: `未找到集群 ${clusterId}`, code: 'NOT_FOUND' };
  if (cluster.status !== 'ready') return { error: `集群 ${cluster.id} 当前状态为${cluster.status}，未就绪`, code: 'CLUSTER_NOT_READY' };
  if (cluster.factoryId !== f.id) return { error: '集群不属于当前工厂', code: 'CLUSTER_FACTORY_MISMATCH' };
  if (!raw.length) return { error: '请选择要部署的节点', code: 'VALIDATION' };
  const assignments: LineAssignment[] = [];
  const errors: string[] = [];
  for (const item of raw) {
    const node = state.nodes.find((n) => n.id === item.nodeId || n.name === item.nodeId);
    if (!node) { errors.push(`节点 ${item.nodeId} 不存在`); continue; }
    if (assignments.some((a) => a.nodeId === node.id)) { errors.push(`节点 ${node.name} 重复选择`); continue; }
    if (node.factoryId !== f.id) { errors.push(`节点 ${node.name} 尚未分配给当前工厂`); continue; }
    if (node.clusterId !== cluster.id) { errors.push(`节点 ${node.name} 属于集群 ${node.clusterId || '—'}，与产线集群 ${cluster.id} 不一致`); continue; }
    if (!node.groupId) { errors.push(`节点 ${node.name} 尚未入资源组，请先在 P05 分组`); continue; }
    const grp = state.groups.find((g) => g.id === node.groupId && g.clusterId === cluster.id);
    if (!grp) { errors.push(`节点 ${node.name} 所属资源组无效`); continue; }
    if (state.occupancy.some((o) => o.nodeId === node.id && o.end === null)) {
      const lineId = state.occupancy.find((o) => o.nodeId === node.id && o.end === null)?.lineId;
      errors.push(`节点 ${node.name} 已被产线 ${lineId || '—'} 占用`);
      continue;
    }
    if (node.vendor !== recipe.vendor || node.model !== recipe.chipModel) {
      errors.push(`节点 ${node.name} 型号 ${node.chipLabel} 与配方 ${recipe.chipModel} 不匹配`);
      continue;
    }
    if (node.health !== 'healthy' || node.fault || node.isolated || node.maintenance) { errors.push(`节点 ${node.name} 健康异常/已隔离`); continue; }
    const now = parseMs(state.clock);
    if (parseMs(node.leaseStart) > now || parseMs(node.leaseEnd) < now) { errors.push(`节点 ${node.name} 租约不覆盖当前时间`); continue; }
    let role: 'mixed' | 'prefill' | 'decode';
    if (topology === 'mixed') {
      role = item.role || 'mixed';
      if (role !== 'mixed') { errors.push(`混合部署节点 ${node.name} 角色须为混合`); continue; }
    } else {
      if (item.role !== 'prefill' && item.role !== 'decode') { errors.push(`分离部署请为节点 ${node.name} 指定 Prefill/Decode 角色`); continue; }
      role = item.role;
    }
    assignments.push({ nodeId: node.id, role, groupId: node.groupId });
  }
  if (errors.length) return { error: errors.join('；'), code: 'VALIDATION' };
  if (topology === 'mixed') {
    const per = Math.max(1, recipe.roleSpec.mixed?.nodesPerUnit || 1);
    if (assignments.length < per || assignments.length % per !== 0) {
      return { error: `混合部署需要完整的 ${per} 台/单元，当前选择 ${assignments.length} 台`, code: 'UNIT_INCOMPLETE' };
    }
  } else {
    const pd = recipe.roleSpec.pd;
    const perP = Math.max(1, pd?.prefill.nodesPerUnit || 1);
    const perD = Math.max(1, pd?.decode.nodesPerUnit || 1);
    const pCount = assignments.filter((a) => a.role === 'prefill').length;
    const dCount = assignments.filter((a) => a.role === 'decode').length;
    if (!opts.allowSingleRole) {
      if (pCount < perP || dCount < perD) {
        return { error: `分离部署需要至少 ${perP} 台 Prefill + ${perD} 台 Decode，当前选择 ${pCount}P + ${dCount}D`, code: 'UNIT_INCOMPLETE' };
      }
    } else {
      if (pCount > 0 && pCount < perP) return { error: `Prefill 角色至少需要 ${perP} 台完整单元`, code: 'UNIT_INCOMPLETE' };
      if (dCount > 0 && dCount < perD) return { error: `Decode 角色至少需要 ${perD} 台完整单元`, code: 'UNIT_INCOMPLETE' };
    }
    if (pCount % perP !== 0 || dCount % perD !== 0) {
      return { error: `分离部署各角色节点数须为单元规格整数倍（当前 ${pCount}P + ${dCount}D）`, code: 'UNIT_INCOMPLETE' };
    }
  }
  return { assignments, recipe, baseline };
}

function recomputeLineStandard(state: V3State, line: LineRecord): { standardInput: number; standardOutput: number } {
  const b = line.baselineSnapshot;
  const eff = state.config.extensionEfficiency;
  if (line.topology === 'mixed') {
    const recipe = state.recipes.find((r) => r.id === line.recipeId);
    const per = Math.max(1, recipe?.roleSpec.mixed?.nodesPerUnit || 1);
    const units = Math.floor(line.assignments.filter((a) => a.role === 'mixed').length / per);
    return { standardInput: b.inputThroughput * units * eff, standardOutput: b.outputThroughput * units * eff };
  }
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  const pPer = Math.max(1, recipe?.roleSpec.pd?.prefill.nodesPerUnit || 1);
  const dPer = Math.max(1, recipe?.roleSpec.pd?.decode.nodesPerUnit || 1);
  const p = Math.floor(line.assignments.filter((a) => a.role === 'prefill').length / pPer);
  const d = Math.floor(line.assignments.filter((a) => a.role === 'decode').length / dPer);
  const units = Math.min(p, d);
  return { standardInput: b.inputThroughput * units * eff, standardOutput: b.outputThroughput * units * eff };
}

export function createLine(state: V3State, payload: {
  name?: string; modelId: string; versionId: string; recipeId: string; clusterId: string;
  topology?: 'mixed' | 'pd'; assignments: LineAssignmentInput[]; autoDeploy?: boolean;
}, ctx: ActionContext): ActionResult<{ line: LineRecord; task: TaskRecord | null; warning?: string }> {
  const recipe = state.recipes.find((r) => r.id === payload.recipeId);
  if (!recipe) return fail(`未找到配方 ${payload.recipeId}`, 'NOT_FOUND', { actionLabel: '创建生产线', objectType: 'line' });
  if (payload.modelId !== recipe.modelId || payload.versionId !== recipe.versionId) {
    return fail('模型版本与配方不一致', 'VERSION_MISMATCH', { actionLabel: '创建生产线', objectType: 'line', objectName: payload.name || '新产线' });
  }
  const lineModel = state.models.find((x) => x.id === recipe.modelId);
  if (lineModel && !isRecipeEligibleModel(lineModel)) {
    return fail(recipeScopeError(lineModel), 'MODEL_SCOPE', { actionLabel: '创建生产线', objectType: 'line', objectName: payload.name || '新产线' });
  }
  const imgCheck = validateRecipeImage(state, recipe);
  if (!imgCheck.ok) {
    return fail(imgCheck.reason, recipeImageCode(state, recipe), { actionLabel: '创建生产线', objectType: 'line', objectName: payload.name || '新产线' });
  }
  const topology = payload.topology || recipe.topology;
  const v = validateAssignments(state, payload.recipeId, payload.clusterId, topology, payload.assignments || []);
  if (v.error) return fail(v.error, v.code, { actionLabel: '创建生产线', objectType: 'line', objectName: payload.name || '新产线' });
  const id = nextId(state, 'line', 'L', 2);
  const name = (payload.name || '').trim() || id;
  const baseline = v.baseline!;
  const storedAssignments = v.assignments!.map((a) => ({ ...a }));
  const line: LineRecord = {
    id, name, modelId: recipe.modelId, versionId: recipe.versionId,
    recipeId: recipe.id, recipeVersion: recipe.version, baselineId: baseline.id,
    baselineSnapshot: { code: baseline.code, version: baseline.recipeVersion, inputThroughput: baseline.inputThroughput, hitRatePct: baseline.hitRatePct, outputThroughput: baseline.outputThroughput },
    clusterId: payload.clusterId, topology, status: 'draft', assignments: storedAssignments,
    serviceId: null, standardInput: 0, standardOutput: 0, endpoints: [],
    createdAt: state.clock, deployedAt: null, stoppedAt: null, offlineAt: null, pendingScale: null, failure: null,
    scaleHistory: [{ at: state.clock, action: payload.autoDeploy === false ? '创建产线草稿（已选节点）' : '创建产线草稿', nodeIds: storedAssignments.map((a) => a.nodeId), detail: `模型 ${recipe.modelId} ${recipe.versionId} · 配方 ${recipe.id} · 基线 ${baseline.code}` }],
  };
  state.lines.push(line);
  pushAudit(state, ctx, { action: 'line.create', actionLabel: '创建生产线', objectType: 'line', objectId: line.id, objectName: line.name, after: { recipeId: recipe.id, clusterId: payload.clusterId, topology, status: 'draft', assignments: storedAssignments.map((a) => ({ nodeId: a.nodeId, role: a.role })) } });
  if (payload.autoDeploy === false) return ok({ line, task: null });
  const dep = deployInternal(state, line, v.assignments!, ctx);
  if (!dep.ok) return dep as ActionResult<{ line: LineRecord; task: TaskRecord | null; warning?: string }>;
  return ok({ line, task: dep.data?.task || null, warning: dep.data?.warning });
}

function deployInternal(
  state: V3State,
  line: LineRecord,
  assignments: LineAssignment[],
  ctx: ActionContext,
  opts: { isRetry?: boolean; isStartFromStopped?: boolean } = {},
): ActionResult<{ line: LineRecord; task: TaskRecord; warning?: string }> {
  const now = state.clock;
  const baseline = effectiveBaseline(state, line.recipeId, line.recipeVersion);
  if (!baseline && !state.faults.weightUnreachable && !state.faults.warmupFail) {
    return fail(`配方 ${line.recipeId} 无有效 QA 基线，禁止部署`, 'NO_BASELINE', { actionLabel: '部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  }
  for (const a of assignments) startOccupancy(state, a.nodeId, line.id, a.role, now);
  const baseSteps: TaskRecord['steps'] = [
    { name: '占用节点', status: 'success', note: `${assignments.length} 台 / ${assignments.length * 8} 卡` },
    { name: '加载权重', status: 'success' },
    { name: '预热', status: 'success' },
    { name: '健康检查', status: 'success' },
    { name: '投产', status: 'success' },
  ];
  if (state.faults.weightUnreachable || state.faults.warmupFail) {
    const failIdx = state.faults.weightUnreachable ? 1 : 2;
    const errMsg = state.faults.weightUnreachable
      ? '加载权重失败：权重地址不可达（演示开关）'
      : '预热失败：模拟预热阶段未通过（演示开关）';
    for (let i = 0; i < baseSteps.length; i++) {
      if (i < failIdx) baseSteps[i].status = 'success';
      else if (i === failIdx) { baseSteps[i].status = 'failed'; baseSteps[i].note = errMsg; }
      else baseSteps[i].status = 'pending';
    }
    const task = makeTask(state, {
      type: 'deploy', title: `部署产线 ${line.id}`, targetType: 'line', targetId: line.id,
      status: 'failed', steps: baseSteps, startedAt: now, finishedAt: now, error: errMsg,
      errorCode: state.faults.weightUnreachable ? 'WEIGHT_UNREACHABLE' : 'WARMUP_FAILED',
    });
    line.assignments = assignments;
    line.status = 'failed';
    line.endpoints = line.endpoints.map((e) => ({ ...e, status: 'unhealthy' }));
    line.failure = { taskId: task.id, step: baseSteps[failIdx].name, error: errMsg, at: now, addedNodeIds: assignments.map((a) => a.nodeId) };
    line.scaleHistory = [...(line.scaleHistory || []), { at: now, action: '部署失败', nodeIds: assignments.map((a) => a.nodeId), detail: errMsg }];
    pushTaskAlert(state, task, line.id, errMsg);
    pushAudit(state, ctx, { action: 'line.deploy.fail', actionLabel: '部署产线（失败）', objectType: 'line', objectId: line.id, objectName: line.name, result: 'fail', taskId: task.id, reason: errMsg, after: { status: 'failed', step: baseSteps[failIdx].name } });
    return ok({ line, task, warning: errMsg });
  }
  line.assignments = assignments;
  line.baselineId = baseline!.id;
  line.baselineSnapshot = { code: baseline!.code, version: baseline!.recipeVersion, inputThroughput: baseline!.inputThroughput, hitRatePct: baseline!.hitRatePct, outputThroughput: baseline!.outputThroughput };
  line.status = 'running';
  line.deployedAt = line.deployedAt || now;
  line.stoppedAt = null;
  line.failure = null;
  if (!line.endpoints.some((e) => e.lineId === line.id)) {
    line.endpoints = [{ id: `EP-${line.id}`, lineId: line.id, url: `mock://endpoint/${line.id}`, status: 'healthy' }];
  } else {
    line.endpoints = line.endpoints.map((e) => ({ ...e, status: 'healthy' }));
  }
  const cap = recomputeLineStandard(state, line);
  line.standardInput = cap.standardInput;
  line.standardOutput = cap.standardOutput;
  const task = makeTask(state, {
    type: 'deploy', title: opts.isRetry ? `重试部署产线 ${line.id}` : opts.isStartFromStopped ? `重启产线 ${line.id}` : `部署产线 ${line.id}`,
    targetType: 'line', targetId: line.id, status: 'success', steps: baseSteps, startedAt: now, finishedAt: now,
  });
  const f = state.factory;
  if (f) { f.ownershipLocked = true; f.timezoneLocked = true; f.status = 'operating'; }
  line.scaleHistory = [...(line.scaleHistory || []), { at: now, action: opts.isRetry ? '重试部署成功' : '部署投产', nodeIds: assignments.map((a) => a.nodeId), detail: `标准吞吐 ${line.standardInput.toLocaleString('en-US')} / ${line.standardOutput.toLocaleString('en-US')} Token/s` }];
  pushAudit(state, ctx, { action: 'line.deploy', actionLabel: opts.isRetry ? '重试部署产线' : '部署产线', objectType: 'line', objectId: line.id, objectName: line.name, taskId: task.id, after: { status: 'running', nodes: assignments.map((a) => a.nodeId), standardInput: line.standardInput, standardOutput: line.standardOutput } });
  return ok({ line, task });
}

export function deployLine(state: V3State, payload: { lineId: string }, ctx: ActionContext): ActionResult<{ line: LineRecord; task: TaskRecord | null; warning?: string }> {
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '部署产线', objectType: 'line', objectId: payload.lineId });
  if (line.status === 'running') return ok({ line, task: null });
  if (line.status === 'failed' && line.failure) return fail('产线处于失败状态且占用未清理，请先执行“清理失败占用”后重试', 'CLEANUP_REQUIRED', { actionLabel: '部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  if (line.status === 'offline') return fail('产线已下线，不能重新部署', 'INVALID_STATE', { actionLabel: '部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  const imgCheck = validateRecipeImage(state, recipe);
  if (!imgCheck.ok) return fail(imgCheck.reason, recipe ? recipeImageCode(state, recipe) : 'IMAGE_NOT_FOUND', { actionLabel: '部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const raw: LineAssignmentInput[] = line.assignments.map((a) => ({ nodeId: a.nodeId, role: a.role }));
  if (!raw.length) return fail('产线尚未选择节点，请在创建产线时选择资源组内空闲节点', 'VALIDATION', { actionLabel: '部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const v = validateAssignments(state, line.recipeId, line.clusterId, line.topology, raw);
  if (v.error) return fail(v.error, v.code, { actionLabel: '部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  return deployInternal(state, line, v.assignments!, ctx, { isRetry: true });
}

export function cleanupFailedDeployment(state: V3State, payload: { lineId: string }, ctx: ActionContext): ActionResult<{ line: LineRecord; releasedNodes: string[]; recoveredStandardInput: number; recoveredStandardOutput: number }> {
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '清理失败占用', objectType: 'line', objectId: payload.lineId });
  if (!line.failure && !line.pendingScale) return fail('当前没有待清理的失败占用', 'INVALID_STATE', { actionLabel: '清理失败占用', objectType: 'line', objectId: line.id, objectName: line.name });
  const now = state.clock;
  const released: string[] = [];
  if (line.pendingScale) {
    for (const nid of line.pendingScale.nodeIds) { closeActiveOccupancy(state, nid, now); released.push(nid); }
    const task = state.tasks.find((t) => t.id === line.pendingScale!.taskId);
    if (task) task.steps = task.steps.map((s) => s.status === 'failed' ? { ...s, note: (s.note || '') + '（已清理占用）' } : s);
    recoverTaskAlert(state, line.pendingScale.taskId, now);
    line.pendingScale = null;
  }
  if (line.failure) {
    const failInfo = line.failure;
    for (const nid of failInfo.addedNodeIds) { closeActiveOccupancy(state, nid, now); if (!released.includes(nid)) released.push(nid); }
    recoverTaskAlert(state, failInfo.taskId, now);
    line.failure = null;
    if (!line.deployedAt) {
      // 初次部署失败：释放本次新增节点占用，但保留草稿所选节点分配，便于清理后直接重试部署。
      line.status = 'draft';
      line.standardInput = 0; line.standardOutput = 0;
      line.scaleHistory = [...(line.scaleHistory || []), { at: now, action: '清理失败占用', nodeIds: released, detail: '本次新增节点占用已释放（部署开始至清理期间照常计费）；草稿节点分配保留，可关闭开关后重试部署' }];
    } else {
      line.assignments = line.assignments.filter((a) => !failInfo.addedNodeIds.includes(a.nodeId));
      if (line.status === 'failed') line.status = line.assignments.length > 0 ? 'stopped' : 'draft';
      const cap = recomputeLineStandard(state, line);
      line.standardInput = cap.standardInput; line.standardOutput = cap.standardOutput;
      line.scaleHistory = [...(line.scaleHistory || []), { at: now, action: '清理失败占用', nodeIds: released, detail: '本次新增节点占用已释放（部署开始至清理期间照常计费）' }];
    }
  }
  const capNow = line.deployedAt ? recomputeLineStandard(state, line) : { standardInput: 0, standardOutput: 0 };
  pushAudit(state, ctx, { action: 'line.cleanup_failed', actionLabel: '清理失败占用', objectType: 'line', objectId: line.id, objectName: line.name, after: { releasedNodes: released, status: line.status, restoredInput: capNow.standardInput, restoredOutput: capNow.standardOutput } });
  return ok({ line, releasedNodes: released, recoveredStandardInput: capNow.standardInput, recoveredStandardOutput: capNow.standardOutput });
}

export function retryDeployLine(state: V3State, payload: { lineId: string }, ctx: ActionContext): ActionResult<{ line: LineRecord; task: TaskRecord | null; warning?: string }> {
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '重试部署产线', objectType: 'line', objectId: payload.lineId });
  if (line.status === 'running') return ok({ line, task: null });
  if (line.status === 'failed' && line.failure) return fail('存在未清理的失败占用，请先执行“清理失败占用”', 'CLEANUP_REQUIRED', { actionLabel: '重试部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  if (state.faults.warmupFail || state.faults.weightUnreachable) return fail('演示开关仍开启（预热失败/权重地址不可用），重试仍会失败。请先关闭开关', 'FAULT_ACTIVE', { actionLabel: '重试部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  if (!line.assignments.length) return fail('产线尚未选择节点，请在创建产线时选择资源组内空闲节点', 'VALIDATION', { actionLabel: '重试部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  const imgCheck = validateRecipeImage(state, recipe);
  if (!imgCheck.ok) return fail(imgCheck.reason, recipe ? recipeImageCode(state, recipe) : 'IMAGE_NOT_FOUND', { actionLabel: '重试部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const raw = line.assignments.map((a) => ({ nodeId: a.nodeId, role: a.role }));
  const v = validateAssignments(state, line.recipeId, line.clusterId, line.topology, raw);
  if (v.error) return fail(v.error, v.code, { actionLabel: '重试部署产线', objectType: 'line', objectId: line.id, objectName: line.name });
  return deployInternal(state, line, v.assignments!, ctx, { isRetry: true });
}

export function scaleLine(state: V3State, payload: { lineId: string; addNodeIds?: string[]; roles?: Record<string, 'prefill' | 'decode' | 'mixed'>; removeNodeIds?: string[] }, ctx: ActionContext): ActionResult<{ line: LineRecord; task: TaskRecord | null; warning?: string; failed?: boolean }> {
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '扩缩容产线', objectType: 'line', objectId: payload.lineId });
  if (line.status !== 'running') return fail(`仅运行中产线可扩缩容（当前：${line.status}）`, 'INVALID_STATE', { actionLabel: '扩缩容产线', objectType: 'line', objectId: line.id, objectName: line.name });
  if (line.pendingScale) return fail('上次扩容失败占用尚未清理，请先执行“清理失败占用”', 'CLEANUP_REQUIRED', { actionLabel: '扩缩容产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const addIds = payload.addNodeIds || [];
  const removeIds = payload.removeNodeIds || [];
  if (!addIds.length && !removeIds.length) return fail('请选择要扩缩容的节点', 'VALIDATION', { actionLabel: '扩缩容产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  if (!recipe) return fail('产线配方不存在', 'NOT_FOUND', { actionLabel: '扩缩容产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const now = state.clock;
  if (addIds.length) {
    const imgCheck = validateRecipeImage(state, recipe);
    if (!imgCheck.ok) return fail(imgCheck.reason, recipeImageCode(state, recipe), { actionLabel: '扩缩容产线', objectType: 'line', objectId: line.id, objectName: line.name });
    const raw: LineAssignmentInput[] = addIds.map((nid) => ({
      nodeId: nid,
      role: payload.roles?.[nid] || (line.topology === 'mixed' ? 'mixed' : (line.assignments.filter((a) => a.role === 'decode').length <= line.assignments.filter((a) => a.role === 'prefill').length ? 'decode' : 'prefill')),
    }));
    const v = validateAssignments(state, line.recipeId, line.clusterId, line.topology, raw, { allowSingleRole: line.topology === 'pd' });
    if (v.error) return fail(v.error, v.code, { actionLabel: '扩缩容产线', objectType: 'line', objectId: line.id, objectName: line.name });
    const additions = v.assignments!;
    if (state.faults.warmupFail || state.faults.weightUnreachable) {
      for (const a of additions) startOccupancy(state, a.nodeId, line.id, a.role, now);
      const failIdx = state.faults.weightUnreachable ? 1 : 2;
      const errMsg = state.faults.weightUnreachable ? '加载权重失败：权重地址不可达（演示开关）' : '预热失败：模拟预热阶段未通过（演示开关）';
      const steps: TaskRecord['steps'] = [
        { name: '占用新增节点', status: 'success' },
        { name: '加载权重', status: failIdx === 1 ? 'failed' : 'success', note: failIdx === 1 ? errMsg : undefined },
        { name: '预热', status: failIdx === 2 ? 'failed' : (failIdx === 1 ? 'pending' : 'success'), note: failIdx === 2 ? errMsg : undefined },
        { name: '健康检查', status: 'pending' }, { name: '纳入服务', status: 'pending' },
      ];
      const task = makeTask(state, {
        type: 'scale', title: `扩容产线 ${line.id}`, targetType: 'line', targetId: line.id,
        status: 'failed', steps, startedAt: now, finishedAt: now, error: errMsg,
        errorCode: state.faults.weightUnreachable ? 'WEIGHT_UNREACHABLE' : 'WARMUP_FAILED',
      });
      line.pendingScale = { nodeIds: additions.map((a) => a.nodeId), startedAt: now, taskId: task.id, error: errMsg };
      line.scaleHistory = [...(line.scaleHistory || []), { at: now, action: '扩容失败（待清理）', nodeIds: additions.map((a) => a.nodeId), detail: errMsg }];
      pushTaskAlert(state, task, line.id, `${errMsg}；原供给保持不变`);
      pushAudit(state, ctx, { action: 'line.scale.fail', actionLabel: '扩容产线（预热失败）', objectType: 'line', objectId: line.id, objectName: line.name, result: 'fail', taskId: task.id, reason: errMsg, after: { status: 'running', pendingScale: line.pendingScale } });
      return ok({ line, task, warning: errMsg, failed: true });
    }
    for (const a of additions) startOccupancy(state, a.nodeId, line.id, a.role, now);
    line.assignments = [...line.assignments, ...additions];
    const cap = recomputeLineStandard(state, line);
    line.standardInput = cap.standardInput; line.standardOutput = cap.standardOutput;
    const task = makeTask(state, {
      type: 'scale', title: `扩容产线 ${line.id}`, targetType: 'line', targetId: line.id, status: 'success',
      steps: [{ name: '占用新增节点', status: 'success' }, { name: '加载权重', status: 'success' }, { name: '预热', status: 'success' }, { name: '健康检查', status: 'success' }, { name: '纳入服务', status: 'success' }],
      startedAt: now, finishedAt: now,
    });
    line.scaleHistory = [...(line.scaleHistory || []), { at: now, action: '扩容', nodeIds: additions.map((a) => a.nodeId), detail: `新增 ${additions.length} 台 ${additions.length * 8} 卡，标准吞吐 ${cap.standardInput.toLocaleString('en-US')} / ${cap.standardOutput.toLocaleString('en-US')} Token/s` }];
    pushAudit(state, ctx, { action: 'line.scale', actionLabel: '扩容产线', objectType: 'line', objectId: line.id, objectName: line.name, taskId: task.id, after: { added: additions.map((a) => a.nodeId), nodes: line.assignments.length, standardInput: cap.standardInput, standardOutput: cap.standardOutput } });
    return ok({ line, task });
  }
  const errors: string[] = [];
  for (const nid of removeIds) {
    if (!line.assignments.some((a) => a.nodeId === nid)) { errors.push(`节点 ${nid} 不属于产线 ${line.id}`); continue; }
  }
  if (errors.length) return fail(errors.join('；'), 'VALIDATION', { actionLabel: '缩容产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const remainingRaw = line.assignments.filter((a) => !removeIds.includes(a.nodeId)).map((a) => ({ nodeId: a.nodeId, role: a.role }));
  if (remainingRaw.length > 0) {
    const per = line.topology === 'mixed' ? Math.max(1, recipe.roleSpec.mixed?.nodesPerUnit || 1) : 1;
    if (line.topology === 'mixed' && remainingRaw.length % per !== 0) return fail(`缩容后混合节点数须为 ${per} 的整数倍，保持原分配`, 'UNIT_INCOMPLETE', { actionLabel: '缩容产线', objectType: 'line', objectId: line.id, objectName: line.name });
    if (line.topology === 'pd') {
      const p = remainingRaw.filter((a) => a.role === 'prefill').length;
      const d = remainingRaw.filter((a) => a.role === 'decode').length;
      if (p < 1 || d < 1) return fail('缩容后分离产线缺少完整 Prefill/Decode 单元，保持原分配', 'UNIT_INCOMPLETE', { actionLabel: '缩容产线', objectType: 'line', objectId: line.id, objectName: line.name });
    }
  }
  for (const nid of removeIds) closeActiveOccupancy(state, nid, now);
  line.assignments = line.assignments.filter((a) => !removeIds.includes(a.nodeId));
  const cap = recomputeLineStandard(state, line);
  line.standardInput = cap.standardInput; line.standardOutput = cap.standardOutput;
  line.scaleHistory = [...(line.scaleHistory || []), { at: now, action: '缩容', nodeIds: removeIds, detail: `移出 ${removeIds.length} 台节点，占用结束转闲置计费` }];
  const task = makeTask(state, {
    type: 'scale_down', title: `缩容产线 ${line.id}`, targetType: 'line', targetId: line.id, status: 'success',
    steps: [{ name: '摘流', status: 'success' }, { name: '释放节点', status: 'success' }, { name: '更新调度', status: 'success' }],
    startedAt: now, finishedAt: now,
  });
  pushAudit(state, ctx, { action: 'line.scale_down', actionLabel: '缩容产线', objectType: 'line', objectId: line.id, objectName: line.name, taskId: task.id, after: { removed: removeIds, nodes: line.assignments.length, standardInput: cap.standardInput, standardOutput: cap.standardOutput } });
  return ok({ line, task });
}

export function stopLine(state: V3State, payload: { lineId: string }, ctx: ActionContext): ActionResult<LineRecord> {
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '停止产线', objectType: 'line', objectId: payload.lineId });
  if (line.status === 'stopped') return ok(line);
  if (line.status !== 'running') return fail(`仅运行中产线可停止（当前：${line.status}）`, 'INVALID_STATE', { actionLabel: '停止产线', objectType: 'line', objectId: line.id, objectName: line.name });
  line.status = 'stopped';
  line.stoppedAt = state.clock;
  line.endpoints = line.endpoints.map((e) => ({ ...e, status: 'unhealthy' }));
  const task = makeTask(state, { type: 'stop', title: `停止产线 ${line.id}`, targetType: 'line', targetId: line.id, status: 'success', steps: [{ name: '摘流', status: 'success' }, { name: '停止端点', status: 'success' }, { name: '保留节点', status: 'success' }], startedAt: state.clock, finishedAt: state.clock });
  pushAudit(state, ctx, { action: 'line.stop', actionLabel: '停止产线（保留节点继续计费）', objectType: 'line', objectId: line.id, objectName: line.name, taskId: task.id, after: { status: 'stopped', nodesRetained: line.assignments.map((a) => a.nodeId) } });
  return ok(line);
}

export function startLine(state: V3State, payload: { lineId: string }, ctx: ActionContext): ActionResult<{ line: LineRecord; task: TaskRecord | null }> {
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '启动产线', objectType: 'line', objectId: payload.lineId });
  if (line.status === 'running') return ok({ line, task: null });
  if (line.status === 'offline') return fail('产线已下线，不能启动', 'INVALID_STATE', { actionLabel: '启动产线', objectType: 'line', objectId: line.id, objectName: line.name });
  if (line.status === 'failed' && line.failure) return fail('产线存在失败占用，请先清理后重试', 'CLEANUP_REQUIRED', { actionLabel: '启动产线', objectType: 'line', objectId: line.id, objectName: line.name });
  if (line.status === 'draft') return deployLine(state, payload, ctx);
  if (state.faults.warmupFail || state.faults.weightUnreachable) return fail('预热失败/权重不可用开关开启，无法启动', 'FAULT_ACTIVE', { actionLabel: '启动产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const before = line.status;
  line.status = 'running';
  line.stoppedAt = null;
  line.endpoints = line.endpoints.map((e) => ({ ...e, status: 'healthy' }));
  const task = makeTask(state, { type: 'start', title: `启动产线 ${line.id}`, targetType: 'line', targetId: line.id, status: 'success', steps: [{ name: '加载权重', status: 'success' }, { name: '预热', status: 'success' }, { name: '健康检查', status: 'success' }], startedAt: state.clock, finishedAt: state.clock });
  pushAudit(state, ctx, { action: 'line.start', actionLabel: '启动产线', objectType: 'line', objectId: line.id, objectName: line.name, taskId: task.id, before: { status: before }, after: { status: 'running' } });
  return ok({ line, task });
}

export function restartLine(state: V3State, payload: { lineId: string }, ctx: ActionContext): ActionResult<{ line: LineRecord; task: TaskRecord | null }> {
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '重启产线', objectType: 'line', objectId: payload.lineId });
  if (line.status === 'running' && !line.pendingScale) {
    if (state.faults.warmupFail || state.faults.weightUnreachable) return fail('预热失败/权重不可用开关开启，无法重启', 'FAULT_ACTIVE', { actionLabel: '重启产线', objectType: 'line', objectId: line.id, objectName: line.name });
    const task = makeTask(state, { type: 'restart', title: `重启产线 ${line.id}`, targetType: 'line', targetId: line.id, status: 'success', steps: [{ name: '摘流', status: 'success' }, { name: '预热', status: 'success' }, { name: '健康检查', status: 'success' }], startedAt: state.clock, finishedAt: state.clock });
    pushAudit(state, ctx, { action: 'line.restart', actionLabel: '重启产线', objectType: 'line', objectId: line.id, objectName: line.name, taskId: task.id, after: { status: 'running' } });
    return ok({ line, task });
  }
  if (line.status === 'stopped') {
    const r = startLine(state, payload, ctx);
    if (!r.ok) return r;
    pushAudit(state, ctx, { action: 'line.restart', actionLabel: '重启产线', objectType: 'line', objectId: line.id, objectName: line.name, after: { status: 'running' } });
    return r;
  }
  return fail(`当前状态 ${line.status} 不可重启`, 'INVALID_STATE', { actionLabel: '重启产线', objectType: 'line', objectId: line.id, objectName: line.name });
}

export function offlineLine(state: V3State, payload: { lineId: string; force?: boolean }, ctx: ActionContext): ActionResult<LineRecord> {
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '下线产线', objectType: 'line', objectId: payload.lineId });
  if (line.status === 'offline') return ok(line);
  if (line.pendingScale) return fail('存在扩容失败待清理占用，请先清理失败占用', 'CLEANUP_REQUIRED', { actionLabel: '下线产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const activeBinding = state.lineBindings.find((b) => b.lineId === line.id && b.to === null);
  if (line.serviceId || activeBinding) {
    const svcId = line.serviceId || activeBinding?.serviceId;
    const guards = state.guarantees.filter((g) => g.serviceId === svcId && (g.status === 'active' || g.status === 'pending'));
    return fail(`产线 ${line.id} 仍绑定服务 ${svcId}${guards.length ? `（关联保障 ${guards.map((g) => g.id).join('、')}）` : ''}，请先摘除绑定并迁移/释放受影响保障后再下线`, 'BOUND_SERVICE', { actionLabel: '下线产线', objectType: 'line', objectId: line.id, objectName: line.name });
  }
  if (line.failure) return fail('存在失败占用，请先清理失败占用', 'CLEANUP_REQUIRED', { actionLabel: '下线产线', objectType: 'line', objectId: line.id, objectName: line.name });
  const now = state.clock;
  const released = line.assignments.map((a) => a.nodeId);
  for (const nid of released) closeActiveOccupancy(state, nid, now);
  line.assignments = [];
  line.status = 'offline';
  line.offlineAt = now;
  line.endpoints = [];
  line.standardInput = 0;
  line.standardOutput = 0;
  const task = makeTask(state, { type: 'offline', title: `下线产线 ${line.id}`, targetType: 'line', targetId: line.id, status: 'success', steps: [{ name: '摘流', status: 'success' }, { name: '释放节点', status: 'success' }, { name: '转闲置计费', status: 'success' }], startedAt: now, finishedAt: now });
  line.scaleHistory = [...(line.scaleHistory || []), { at: now, action: '下线释放节点', nodeIds: released, detail: '资源释放，停止该线部署计费并转入闲置' }];
  pushAudit(state, ctx, { action: 'line.offline', actionLabel: '下线产线', objectType: 'line', objectId: line.id, objectName: line.name, taskId: task.id, after: { status: 'offline', releasedNodes: released } });
  return ok(line);
}

/* ==================== 模型服务 ==================== */

function policyIsValid(state: V3State, serviceId: string, policy: Partial<RoutingPolicy>): { error?: string; normalized?: RoutingPolicy } {
  const svc = state.services.find((s) => s.id === serviceId);
  if (!svc) return { error: '服务不存在' };
  const type = policy.type || svc.policy.type;
  if (!['round_robin', 'weighted', 'capacity', 'pinned'].includes(type)) return { error: `未知调度策略 ${String(type)}` };
  const nextVersion = (svc.policy.version || 1) + 1;
  if (type === 'weighted') {
    const weights: Record<string, number> = {};
    for (const lineId of svc.lineIds) {
      const raw = Number((policy.weights || {})[lineId]);
      if (!Number.isInteger(raw) || raw <= 0) return { error: `加权轮询权重须为正整数（产线 ${lineId} 当前为 ${(policy.weights || {})[lineId] ?? '未填'}）` };
      weights[lineId] = raw;
    }
    return { normalized: { type, weights, pinnedLineId: null, version: nextVersion, updatedAt: state.clock } };
  }
  if (type === 'pinned') {
    const target = policy.pinnedLineId ?? svc.policy.pinnedLineId ?? svc.lineIds[0] ?? null;
    if (!target) return { error: '指定产线策略需要选择至少一条已绑定产线' };
    if (!svc.lineIds.includes(target)) return { error: `指定产线 ${target} 未绑定到当前服务` };
    return { normalized: { type, weights: {}, pinnedLineId: target, version: nextVersion, updatedAt: state.clock } };
  }
  return { normalized: { type, weights: {}, pinnedLineId: null, version: nextVersion, updatedAt: state.clock } };
}

export function createService(state: V3State, payload: { name?: string; displayName?: string; callId?: string; modelId: string; versionId: string; description?: string; lineIds?: string[] }, ctx: ActionContext): ActionResult<ServiceRecord> {
  const m = state.models.find((x) => x.id === payload.modelId);
  if (!m) return fail('请选择模型', 'VALIDATION', { actionLabel: '新建模型服务', objectType: 'service' });
  if (!m.versions.some((v) => v.id === payload.versionId)) return fail('请选择模型版本', 'VALIDATION', { actionLabel: '新建模型服务', objectType: 'service' });
  const callId = (payload.callId || payload.name || '').trim();
  if (!callId) return fail('请填写调用标识', 'VALIDATION', { actionLabel: '新建模型服务', objectType: 'service' });
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(callId)) return fail('调用标识仅支持小写字母、数字、点、下划线与连字符', 'VALIDATION', { actionLabel: '新建模型服务', objectType: 'service', objectName: callId });
  if (state.services.some((s) => s.callId === callId)) return fail(`调用标识 ${callId} 已被占用`, 'DUPLICATE', { actionLabel: '新建模型服务', objectType: 'service', objectName: callId });
  if (payload.lineIds && payload.lineIds.length) {
    for (const lid of payload.lineIds) {
      const line = state.lines.find((l) => l.id === lid);
      if (!line) return fail(`产线 ${lid} 不存在`, 'NOT_FOUND', { actionLabel: '新建模型服务', objectType: 'service', objectName: callId });
      if (line.modelId !== m.id || line.versionId !== payload.versionId) return fail(`产线 ${lid} 模型版本与所需版本不一致，禁止绑定`, 'VERSION_MISMATCH', { actionLabel: '新建模型服务', objectType: 'service', objectName: callId });
      if (line.status !== 'running') return fail(`产线 ${lid} 当前非运行中状态（${line.status}）`, 'INVALID_STATE', { actionLabel: '新建模型服务', objectType: 'service', objectName: callId });
      if (line.serviceId) return fail(`产线 ${lid} 已绑定服务 ${line.serviceId}`, 'IN_USE', { actionLabel: '新建模型服务', objectType: 'service', objectName: callId });
    }
  }
  const id = nextId(state, 'service', 'S', 2);
  const svc: ServiceRecord = {
    id, name: (payload.name || callId).trim(), displayName: (payload.displayName || `${m.name} 推理服务`).trim(), callId,
    modelId: m.id, versionId: payload.versionId, lineIds: [], status: 'draft',
    policy: { type: 'capacity', weights: {}, pinnedLineId: null, version: 1, updatedAt: state.clock },
    gatewayUrl: `mock://gateway/v1/${callId}`, description: payload.description || '', createdAt: state.clock,
  };
  state.services.push(svc);
  state.policyVersions.push({ id: `PV-${id}-1`, serviceId: id, version: 1, policy: { type: 'capacity', weights: {}, pinnedLineId: null, version: 1 }, effectiveFrom: state.clock, createdBy: ctx.actor, note: '默认按产能分配' });
  if (payload.lineIds && payload.lineIds.length) {
    for (const lid of payload.lineIds) {
      const line = state.lines.find((l) => l.id === lid)!;
      line.serviceId = id;
      svc.lineIds.push(lid);
      state.lineBindings.push({ id: `LB-${state.lineBindings.length + 1}`, lineId: lid, serviceId: id, from: state.clock, to: null });
    }
  }
  pushAudit(state, ctx, { action: 'service.create', actionLabel: '新建模型服务', objectType: 'service', objectId: svc.id, objectName: svc.callId, after: { modelId: svc.modelId, versionId: svc.versionId, callId: svc.callId, lineIds: svc.lineIds, status: 'draft' } });
  return ok(svc);
}

export function bindServiceLine(state: V3State, payload: { serviceId: string; lineId: string }, ctx: ActionContext): ActionResult<ServiceRecord> {
  const svc = state.services.find((s) => s.id === payload.serviceId);
  if (!svc) return fail(`未找到模型服务 ${payload.serviceId}`, 'NOT_FOUND', { actionLabel: '绑定产线', objectType: 'service', objectId: payload.serviceId });
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '绑定产线', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  if (svc.lineIds.includes(line.id)) return ok(svc);
  if (line.modelId !== svc.modelId || line.versionId !== svc.versionId) {
    return fail(`产线 ${line.id} 模型版本（${line.modelId} ${line.versionId}）与服务 ${svc.id}（${svc.modelId} ${svc.versionId}）不一致，禁止绑定`, 'VERSION_MISMATCH', { actionLabel: '绑定产线', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  }
  if (line.status !== 'running') return fail(`产线 ${line.id} 当前状态为${line.status}，仅运行中产线可绑定`, 'INVALID_STATE', { actionLabel: '绑定产线', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  const fault = lineFaultInfo(state, line);
  if (fault.faulted) return fail(`产线 ${line.id} 故障/不可用（${fault.reason}），不能绑定`, 'LINE_UNAVAILABLE', { actionLabel: '绑定产线', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  if (line.serviceId && line.serviceId !== svc.id) {
    return fail(`产线 ${line.id} 已绑定服务 ${line.serviceId}，同一时刻一条产线至多归属一个服务`, 'LINE_OCCUPIED_BY_SERVICE', { actionLabel: '绑定产线', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  }
  for (const b of state.lineBindings) if (b.lineId === line.id && b.to === null) b.to = state.clock;
  line.serviceId = svc.id;
  svc.lineIds.push(line.id);
  state.lineBindings.push({ id: `LB-${state.lineBindings.length + 1}`, lineId: line.id, serviceId: svc.id, from: state.clock, to: null });
  pushAudit(state, ctx, { action: 'service.bind_line', actionLabel: '服务绑定产线', objectType: 'service', objectId: svc.id, objectName: svc.callId, after: { lineId: line.id, lineIds: [...svc.lineIds] } });
  return ok(svc);
}

export function unbindServiceLine(state: V3State, payload: { serviceId: string; lineId: string }, ctx: ActionContext): ActionResult<ServiceRecord> {
  const svc = state.services.find((s) => s.id === payload.serviceId);
  if (!svc) return fail(`未找到模型服务 ${payload.serviceId}`, 'NOT_FOUND', { actionLabel: '摘除产线', objectType: 'service', objectId: payload.serviceId });
  const line = state.lines.find((l) => l.id === payload.lineId);
  if (!line) return fail(`未找到产线 ${payload.lineId}`, 'NOT_FOUND', { actionLabel: '摘除产线', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  if (!svc.lineIds.includes(line.id) || line.serviceId !== svc.id) {
    return fail(`产线 ${line.id} 未绑定到服务 ${svc.id}`, 'VALIDATION', { actionLabel: '摘除产线', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  }
  const guards = state.guarantees.filter((g) => g.serviceId === svc.id && g.status === 'active');
  for (const b of state.lineBindings) if (b.lineId === line.id && b.to === null) b.to = state.clock;
  line.serviceId = null;
  svc.lineIds = svc.lineIds.filter((x) => x !== line.id);
  pushAudit(state, ctx, { action: 'service.unbind_line', actionLabel: '模型服务摘除产线', objectType: 'service', objectId: svc.id, objectName: svc.callId, after: { removedLineId: line.id, lineIds: [...svc.lineIds], affectedGuarantees: guards.map((g) => g.id) } });
  return ok(svc);
}

export function publishService(state: V3State, payload: { serviceId: string }, ctx: ActionContext): ActionResult<ServiceRecord> {
  const svc = state.services.find((s) => s.id === payload.serviceId);
  if (!svc) return fail(`未找到模型服务 ${payload.serviceId}`, 'NOT_FOUND', { actionLabel: '发布模型服务', objectType: 'service', objectId: payload.serviceId });
  if (svc.status === 'enabled') return ok(svc);
  const cap = computeServiceCapacity(state, svc.id);
  if (cap.schedulableLineIds.length === 0) {
    return fail('至少需要一条同版本运行中且健康端点的产线才能发布服务', 'NO_HEALTHY_LINE', { actionLabel: '发布模型服务', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  }
  const before = svc.status;
  svc.status = 'enabled';
  const task = makeTask(state, { type: 'service_publish', title: `发布模型服务 ${svc.callId}`, targetType: 'service', targetId: svc.id, status: 'success', steps: [{ name: '校验端点', status: 'success', note: cap.schedulableLineIds.join('、') }, { name: '开放网关入口', status: 'success', note: svc.gatewayUrl }], startedAt: state.clock, finishedAt: state.clock });
  pushAudit(state, ctx, { action: 'service.publish', actionLabel: '发布模型服务', objectType: 'service', objectId: svc.id, objectName: svc.callId, taskId: task.id, before: { status: before }, after: { status: 'enabled', gatewayUrl: svc.gatewayUrl, healthyLines: cap.schedulableLineIds } });
  return ok(svc);
}

export function toggleServiceStatus(state: V3State, payload: { serviceId: string; enabled: boolean }, ctx: ActionContext): ActionResult<ServiceRecord> {
  const svc = state.services.find((s) => s.id === payload.serviceId);
  if (!svc) return fail(`未找到模型服务 ${payload.serviceId}`, 'NOT_FOUND', { actionLabel: '启停模型服务', objectType: 'service', objectId: payload.serviceId });
  if (payload.enabled) {
    if (svc.status === 'enabled') return ok(svc);
    return publishService(state, { serviceId: svc.id }, ctx);
  }
  if (svc.status === 'disabled') return ok(svc);
  const before = svc.status;
  svc.status = 'disabled';
  pushAudit(state, ctx, { action: 'service.disable', actionLabel: '停用模型服务', objectType: 'service', objectId: svc.id, objectName: svc.callId, before: { status: before }, after: { status: 'disabled' } });
  return ok(svc);
}

export function setServicePolicy(state: V3State, payload: { serviceId: string; policy: Partial<RoutingPolicy> }, ctx: ActionContext): ActionResult<{ service: ServiceRecord; policy: RoutingPolicy }> {
  const svc = state.services.find((s) => s.id === payload.serviceId);
  if (!svc) return fail(`未找到模型服务 ${payload.serviceId}`, 'NOT_FOUND', { actionLabel: '保存调度策略', objectType: 'service', objectId: payload.serviceId });
  if (svc.status === 'disabled') return fail('服务已停用，无法保存策略', 'INVALID_STATE', { actionLabel: '保存调度策略', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  const val = policyIsValid(state, svc.id, payload.policy || {});
  if (val.error || !val.normalized) return fail(val.error || '策略无效', 'VALIDATION', { actionLabel: '保存调度策略', objectType: 'service', objectId: svc.id, objectName: svc.callId });
  const before = JSON.parse(JSON.stringify(svc.policy)) as RoutingPolicy;
  const next = val.normalized;
  svc.policy = next;
  state.policyVersions.push({ id: `PV-${svc.id}-${next.version}`, serviceId: svc.id, version: next.version, policy: JSON.parse(JSON.stringify(next)) as RoutingPolicy, effectiveFrom: state.clock, createdBy: ctx.actor, note: `策略更新为 ${next.type}` });
  delete state.routeCursors[`${svc.id}:v${next.version}`];
  pushAudit(state, ctx, { action: 'service.policy.update', actionLabel: '修改调度策略', objectType: 'service', objectId: svc.id, objectName: svc.callId, before, after: next });
  return ok({ service: svc, policy: next });
}

export function previewPolicyAction(state: V3State, payload: { serviceId: string; policy?: Partial<RoutingPolicy> }) {
  return previewPolicy(state, payload.serviceId, payload.policy);
}

/* ==================== 业务应用 / 授权 / Key ==================== */

export function createApp(state: V3State, payload: { name: string; dept?: string; owner?: string; ownerUserId?: string; description?: string }, ctx: ActionContext): ActionResult<AppRecord> {
  const name = (payload?.name || '').trim();
  if (!name) return fail('请填写应用名称', 'VALIDATION', { actionLabel: '创建业务应用', objectType: 'app' });
  if (state.apps.some((a) => a.name === name)) return fail(`应用「${name}」已存在`, 'DUPLICATE', { actionLabel: '创建业务应用', objectType: 'app', objectName: name });
  const id = nextId(state, 'app', 'A', 2);
  const app: AppRecord = {
    id, name, dept: (payload.dept || '').trim() || '未分配部门', owner: (payload.owner || '').trim() || '综合操作员',
    ownerUserId: payload.ownerUserId || 'u-operator', description: payload.description || '', status: 'enabled', keys: [], createdAt: state.clock,
  };
  state.apps.push(app);
  pushAudit(state, ctx, { action: 'app.create', actionLabel: '创建业务应用', objectType: 'app', objectId: app.id, objectName: app.name, after: { dept: app.dept, owner: app.owner, status: app.status } });
  return ok(app);
}

export function updateApp(state: V3State, payload: { appId: string; patch: { name?: string; dept?: string; owner?: string; description?: string } }, ctx: ActionContext): ActionResult<AppRecord> {
  const app = state.apps.find((a) => a.id === payload.appId);
  if (!app) return fail(`未找到业务应用 ${payload.appId}`, 'NOT_FOUND', { actionLabel: '修改业务应用', objectType: 'app', objectId: payload.appId });
  const before = { name: app.name, dept: app.dept, owner: app.owner, description: app.description };
  const p = payload.patch || {};
  if (p.name !== undefined) {
    const nm = p.name;
    if (!nm.trim()) return fail('应用名称不能为空', 'VALIDATION', { actionLabel: '修改业务应用', objectType: 'app', objectId: app.id, objectName: app.name });
    if (state.apps.some((a) => a.id !== app.id && a.name === nm.trim())) return fail('应用名称已存在', 'DUPLICATE', { actionLabel: '修改业务应用', objectType: 'app', objectId: app.id, objectName: app.name });
    app.name = nm.trim();
  }
  if (p.dept !== undefined) app.dept = p.dept.trim();
  if (p.owner !== undefined) app.owner = p.owner.trim();
  if (p.description !== undefined) app.description = p.description;
  pushAudit(state, ctx, { action: 'app.update', actionLabel: '修改业务应用', objectType: 'app', objectId: app.id, objectName: app.name, before, after: { name: app.name, dept: app.dept, owner: app.owner, description: app.description } });
  return ok(app);
}

export function toggleAppStatus(state: V3State, payload: { appId: string; enabled: boolean }, ctx: ActionContext): ActionResult<AppRecord> {
  const app = state.apps.find((a) => a.id === payload.appId);
  if (!app) return fail(`未找到业务应用 ${payload.appId}`, 'NOT_FOUND', { actionLabel: '启停业务应用', objectType: 'app', objectId: payload.appId });
  const before = app.status;
  app.status = payload.enabled ? 'enabled' : 'disabled';
  pushAudit(state, ctx, { action: payload.enabled ? 'app.enable' : 'app.disable', actionLabel: payload.enabled ? '启用业务应用' : '停用业务应用', objectType: 'app', objectId: app.id, objectName: app.name, before: { status: before }, after: { status: app.status } });
  return ok(app);
}

export function grantServiceAccess(state: V3State, payload: {
  appId?: string; dept?: string; serviceId: string; mode?: 'guarantee' | 'shared'; allowBorrow?: boolean;
  rpm?: number; tpm?: number; maxConcurrency?: number; validFrom?: string; validTo?: string | null;
  guarantee?: { input: number; output: number; hitRatePct?: number; dailyStart?: string; dailyEnd?: string; startDate?: string; endDate?: string | null };
}, ctx: ActionContext): ActionResult<{ grant: GrantRecord; guarantee?: GuaranteeRecord }> {
  const app = payload.appId ? state.apps.find((a) => a.id === payload.appId) : undefined;
  if (payload.appId && !app) return fail(`未找到部门/旧应用标识 ${payload.appId}`, 'NOT_FOUND', { actionLabel: '授权服务', objectType: 'grant' });
  const dept = (payload.dept || '').trim() || (app ? deptForAppId(app.id, state.apps) : '');
  if (!dept) return fail('请选择授权部门', 'VALIDATION', { actionLabel: '授权服务', objectType: 'grant' });
  const svc = state.services.find((s) => s.id === payload.serviceId);
  if (!svc) return fail(`未找到模型服务 ${payload.serviceId}`, 'NOT_FOUND', { actionLabel: '授权服务', objectType: 'grant', objectName: dept });
  const existing = state.grants.find((g) => g.serviceId === svc.id && g.status === 'active' && deptOfGrant(g, state.apps) === dept);
  if (existing) return fail(`部门 ${dept} 已授权服务 ${svc.callId}，请修改现有授权`, 'DUPLICATE', { actionLabel: '授权服务', objectType: 'grant', objectId: existing.id, objectName: `${dept} · ${svc.id}` });
  if (svc.status !== 'enabled') return fail(`模型服务 ${svc.callId} 未启用，无法授权`, 'INVALID_STATE', { actionLabel: '授权服务', objectType: 'grant', objectName: dept });
  const rpm = payload.rpm !== undefined ? Number(payload.rpm) : 300;
  const tpm = payload.tpm !== undefined ? Number(payload.tpm) : 3_000_000;
  const conc = payload.maxConcurrency !== undefined ? Number(payload.maxConcurrency) : 32;
  if (!Number.isInteger(rpm) || rpm <= 0) return fail('RPM 须为正整数', 'VALIDATION', { actionLabel: '授权服务', objectType: 'grant' });
  if (!Number.isInteger(tpm) || tpm <= 0) return fail('TPM 须为正整数', 'VALIDATION', { actionLabel: '授权服务', objectType: 'grant' });
  if (!Number.isInteger(conc) || conc <= 0) return fail('最大并发须为正整数', 'VALIDATION', { actionLabel: '授权服务', objectType: 'grant' });
  const today = toShDay(parseMs(state.clock));
  const mode = payload.mode || (payload.guarantee ? 'guarantee' : 'shared');
  let guarantee: GuaranteeRecord | undefined;
  if (payload.guarantee) {
    const gIn = Number(payload.guarantee.input); const gOut = Number(payload.guarantee.output);
    if (!Number.isFinite(gIn) || gIn <= 0 || !Number.isFinite(gOut) || gOut <= 0) return fail('保障量须为正数', 'VALIDATION', { actionLabel: '授权服务', objectType: 'grant', objectName: dept });
    const dailyStart = payload.guarantee.dailyStart || '00:00';
    const dailyEnd = payload.guarantee.dailyEnd || '24:00';
    const startDate = payload.guarantee.startDate || today;
    const endDate = payload.guarantee.endDate || today;
    const evalRes = evaluateDemand(state, {
      dept, appId: app?.id || '', modelId: svc.modelId, versionId: svc.versionId, serviceId: svc.id,
      input: gIn, output: gOut, hitRatePct: payload.guarantee.hitRatePct ?? 70, startDate, endDate, dailyStart, dailyEnd,
    });
    if (!evalRes.feasible) {
      return fail(`保障量超出可分配余量：缺口 ${Math.round(evalRes.gapInput).toLocaleString('en-US')} / ${Math.round(evalRes.gapOutput).toLocaleString('en-US')}（${evalRes.summary}）`, 'GAP', { actionLabel: '授权服务', objectType: 'grant', objectName: dept });
    }
    const gid = nextId(state, 'guarantee', 'G-', 2);
    guarantee = {
      id: gid, appId: app?.id || '', dept, serviceId: svc.id, grantId: '', mode: 'guarantee',
      input: gIn, output: gOut, hitRatePct: payload.guarantee.hitRatePct ?? 70,
      allDay: dailyStart === '00:00' && dailyEnd === '24:00', dailyStart, dailyEnd, startDate, endDate: payload.guarantee.endDate || null,
      status: 'active', allowBorrow: !!payload.allowBorrow, demandId: null, version: 1, createdAt: state.clock, updatedAt: state.clock,
    };
  }
  const baseGid = app ? `GR-${app.id}-${svc.id}` : `GR-${dept}-${svc.id}`;
  let grantId = baseGid;
  if (state.grants.some((g) => g.id === grantId)) {
    let suffix = state.seq.grant || 0;
    do { suffix += 1; grantId = `${baseGid}-${suffix}`; } while (state.grants.some((g) => g.id === grantId));
    state.seq.grant = suffix;
  }
  const grant: GrantRecord = {
    id: grantId, appId: app?.id || '', dept, serviceId: svc.id, mode: payload.guarantee ? 'guarantee' : mode,
    allowBorrow: !!payload.allowBorrow, limits: { rpm, tpm, maxConcurrency: conc },
    status: 'active', validFrom: payload.validFrom || state.clock, validTo: payload.validTo ?? null,
    createdAt: state.clock, updatedAt: state.clock,
  };
  if (guarantee) { guarantee.grantId = grant.id; state.guarantees.push(guarantee); }
  state.grants.push(grant);
  pushAudit(state, ctx, { action: 'grant.create', actionLabel: '授权服务', objectType: 'grant', objectId: grant.id, objectName: `${dept} · ${svc.id}`, after: { dept, mode: grant.mode, allowBorrow: grant.allowBorrow, limits: grant.limits, guaranteeId: guarantee?.id || null, guarantee: guarantee ? { input: guarantee.input, output: guarantee.output, dailyStart: guarantee.dailyStart, dailyEnd: guarantee.dailyEnd } : null } });
  return ok({ grant, guarantee });
}

export function updateGrant(state: V3State, payload: { grantId: string; patch: { allowBorrow?: boolean; mode?: 'guarantee' | 'shared'; limits?: Partial<GrantRecord['limits']>; validTo?: string | null } }, ctx: ActionContext): ActionResult<GrantRecord> {
  const grant = state.grants.find((g) => g.id === payload.grantId);
  if (!grant) return fail(`未找到授权 ${payload.grantId}`, 'NOT_FOUND', { actionLabel: '修改服务授权', objectType: 'grant', objectId: payload.grantId });
  if (grant.status !== 'active') return fail('授权已失效/撤销，请重新授权', 'INVALID_STATE', { actionLabel: '修改服务授权', objectType: 'grant', objectId: grant.id });
  const p = payload.patch || {};
  if (p.limits) {
    const rpm = Number(p.limits.rpm ?? grant.limits.rpm);
    const tpm = Number(p.limits.tpm ?? grant.limits.tpm);
    const conc = Number(p.limits.maxConcurrency ?? grant.limits.maxConcurrency);
    if (!Number.isInteger(rpm) || rpm <= 0) return fail('RPM 须为正整数', 'VALIDATION', { actionLabel: '修改服务授权', objectType: 'grant', objectId: grant.id });
    if (!Number.isInteger(tpm) || tpm <= 0) return fail('TPM 须为正整数', 'VALIDATION', { actionLabel: '修改服务授权', objectType: 'grant', objectId: grant.id });
    if (!Number.isInteger(conc) || conc <= 0) return fail('最大并发须为正整数', 'VALIDATION', { actionLabel: '修改服务授权', objectType: 'grant', objectId: grant.id });
    const guard = state.guarantees.find((g) => g.grantId === grant.id && g.status === 'active');
    if (guard) {
      const minTpm = (guard.input + guard.output) * 60;
      if (tpm < minTpm) return fail(`TPM 配置 ${tpm.toLocaleString('en-US')} 低于保障需求下限 ${minTpm.toLocaleString('en-US')}（(输入+输出)×60），存在冲突`, 'CONFLICT', { actionLabel: '修改服务授权', objectType: 'grant', objectId: grant.id });
    }
  }
  const before = { mode: grant.mode, allowBorrow: grant.allowBorrow, limits: { ...grant.limits }, validTo: grant.validTo };
  if (p.limits) grant.limits = { rpm: Number(p.limits.rpm ?? grant.limits.rpm), tpm: Number(p.limits.tpm ?? grant.limits.tpm), maxConcurrency: Number(p.limits.maxConcurrency ?? grant.limits.maxConcurrency) };
  if (p.allowBorrow !== undefined) {
    const guard = state.guarantees.find((g) => g.grantId === grant.id && g.status === 'active');
    if (p.allowBorrow && !guard) return fail('仅保障授权可开启借用许可', 'VALIDATION', { actionLabel: '修改服务授权', objectType: 'grant', objectId: grant.id });
    grant.allowBorrow = p.allowBorrow;
    if (guard) guard.allowBorrow = p.allowBorrow;
  }
  if (p.mode !== undefined) grant.mode = p.mode;
  if (p.validTo !== undefined) grant.validTo = p.validTo;
  grant.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'grant.update', actionLabel: '修改服务授权', objectType: 'grant', objectId: grant.id, objectName: `${deptOfGrant(grant, state.apps)} · ${grant.serviceId}`, before, after: { mode: grant.mode, allowBorrow: grant.allowBorrow, limits: grant.limits, validTo: grant.validTo } });
  return ok(grant);
}

export function revokeGrant(state: V3State, payload: { grantId?: string; appId?: string; dept?: string; serviceId?: string }, ctx: ActionContext): ActionResult<GrantRecord> {
  let grant: GrantRecord | undefined;
  if (payload.grantId) {
    grant = state.grants.find((g) => g.id === payload.grantId);
  } else if (payload.appId) {
    grant = state.grants.find((g) => g.appId === payload.appId && (!payload.serviceId || g.serviceId === payload.serviceId) && g.status === 'active');
  } else if (payload.dept) {
    const dept = resolveDept(payload.dept, state.apps);
    grant = state.grants.find((g) => (!payload.serviceId || g.serviceId === payload.serviceId) && g.status === 'active' && deptOfGrant(g, state.apps) === dept);
  }
  if (!grant) return fail('未找到有效授权记录', 'NOT_FOUND', { actionLabel: '撤销服务授权', objectType: 'grant', objectId: payload.grantId || `${payload.dept || payload.appId || ''}·${payload.serviceId || ''}` });
  const grantDept = deptOfGrant(grant, state.apps);
  if (grant.status !== 'active') return ok(grant);
  grant.status = 'revoked';
  grant.updatedAt = state.clock;
  const releasedGuarantees: string[] = [];
  for (const g of state.guarantees) {
    if (g.grantId === grant.id && (g.status === 'active' || g.status === 'pending')) {
      g.status = 'released'; g.updatedAt = state.clock; releasedGuarantees.push(g.id);
    }
  }
  const reclaimingBorrows: string[] = [];
  for (const b of state.borrows) {
    if (b.status === 'active' && (lenderDeptOf(b, state.apps) === grantDept || b.borrowerGrantId === grant.id)) {
      b.status = 'reclaiming'; b.reclaimStartedAt = state.clock; reclaimingBorrows.push(b.id);
    }
  }
  for (const d of state.demands) {
    if (d.guaranteeId && releasedGuarantees.includes(d.guaranteeId) && d.status === 'active') { d.status = 'ended'; d.updatedAt = state.clock; }
  }
  pushAudit(state, ctx, { action: 'grant.revoke', actionLabel: '撤销服务授权', objectType: 'grant', objectId: grant.id, objectName: `${grantDept} · ${grant.serviceId}`, before: { status: 'active', mode: grant.mode, allowBorrow: grant.allowBorrow }, after: { status: 'revoked', releasedGuarantees, reclaimingBorrows } });
  return ok(grant);
}

export function setBorrowPolicy(state: V3State, payload: { grantId: string; allowBorrow: boolean }, ctx: ActionContext): ActionResult<GrantRecord> {
  const grant = state.grants.find((g) => g.id === payload.grantId);
  if (!grant) return fail(`未找到授权 ${payload.grantId}`, 'NOT_FOUND', { actionLabel: '配置借用策略', objectType: 'grant', objectId: payload.grantId });
  if (grant.status !== 'active') return fail('授权未生效', 'INVALID_STATE', { actionLabel: '配置借用策略', objectType: 'grant', objectId: grant.id });
  const guard = state.guarantees.find((g) => g.grantId === grant.id && g.status === 'active');
  if (!guard) return fail('仅保障授权可配置借用策略（共享授权无保障可借出）', 'VALIDATION', { actionLabel: '配置借用策略', objectType: 'grant', objectId: grant.id });
  if (grant.allowBorrow === payload.allowBorrow) return ok(grant);
  const before = { allowBorrow: grant.allowBorrow, guaranteeAllowBorrow: guard.allowBorrow };
  grant.allowBorrow = payload.allowBorrow;
  guard.allowBorrow = payload.allowBorrow;
  grant.updatedAt = state.clock; guard.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'grant.borrow_policy', actionLabel: '配置借用策略', objectType: 'grant', objectId: grant.id, objectName: `${deptOfGrant(grant, state.apps)} · ${grant.serviceId}`, before, after: { allowBorrow: payload.allowBorrow } });
  return ok(grant);
}

export function issueApiKey(state: V3State, payload: { appId: string; name?: string }, ctx: ActionContext): ActionResult<AppRecord['keys'][number]> {
  const app = state.apps.find((a) => a.id === payload.appId);
  if (!app) return fail(`未找到业务应用 ${payload.appId}`, 'NOT_FOUND', { actionLabel: '发放 API Key', objectType: 'app', objectId: payload.appId });
  const allKeyIds = new Set(state.apps.flatMap((a) => a.keys.map((k) => k.id)));
  let n = state.seq.key || 0;
  for (const kid of allKeyIds) {
    const m = /-(\d+)$/.exec(kid);
    if (m) n = Math.max(n, Number(m[1]));
  }
  do { n += 1; } while (allKeyIds.has(`KEY-${app.id}-${n}`));
  state.seq.key = n;
  const tail = ((app.id.toLowerCase() + n + 'x' + (n * 7).toString(36)).slice(-2) + n + (n * 3).toString(36)).slice(-4).padStart(4, '0');
  const value = `tf-demo-${app.id.toLowerCase()}-${String(n).padStart(4, '0')}${(n * 31).toString(16).padStart(4, '0')}-${tail}`;
  const key = {
    id: `KEY-${app.id}-${n}`, name: (payload.name || `演示 Key ${n}`).trim(), prefix: `tf-demo-${app.id.toLowerCase()}`,
    tail, value, status: 'active' as const, createdAt: state.clock, revealedOnce: false,
  };
  app.keys.push(key);
  pushAudit(state, ctx, { action: 'app.key.issue', actionLabel: '发放 API Key', objectType: 'app', objectId: app.id, objectName: app.name, after: { keyId: key.id, prefix: key.prefix, tail: key.tail, status: 'active' } });
  return ok(key);
}

export function rotateApiKey(state: V3State, payload: { appId: string; keyId: string }, ctx: ActionContext): ActionResult<AppRecord['keys'][number]> {
  const app = state.apps.find((a) => a.id === payload.appId);
  if (!app) return fail(`未找到业务应用 ${payload.appId}`, 'NOT_FOUND', { actionLabel: '轮换 API Key', objectType: 'app', objectId: payload.appId });
  const old = app.keys.find((k) => k.id === payload.keyId);
  if (!old) return fail(`未找到 Key ${payload.keyId}`, 'NOT_FOUND', { actionLabel: '轮换 API Key', objectType: 'app', objectId: app.id, objectName: app.name });
  if (old.status !== 'active') return fail('仅启用中的 Key 可轮换', 'INVALID_STATE', { actionLabel: '轮换 API Key', objectType: 'app', objectId: app.id, objectName: app.name });
  old.status = 'rotated';
  old.rotatedAt = state.clock;
  const issued = issueApiKey(state, { appId: app.id, name: `${old.name}（轮换）` }, ctx);
  if (!issued.ok) return issued;
  pushAudit(state, ctx, { action: 'app.key.rotate', actionLabel: '轮换 API Key', objectType: 'app', objectId: app.id, objectName: app.name, before: { keyId: old.id, tail: old.tail, status: 'active' }, after: { oldKeyId: old.id, oldStatus: 'rotated', newKeyId: issued.data?.id, newTail: issued.data?.tail } });
  return ok(issued.data!);
}

export function disableApiKey(state: V3State, payload: { appId: string; keyId: string }, ctx: ActionContext): ActionResult<AppRecord['keys'][number]> {
  const app = state.apps.find((a) => a.id === payload.appId);
  if (!app) return fail(`未找到业务应用 ${payload.appId}`, 'NOT_FOUND', { actionLabel: '禁用 API Key', objectType: 'app', objectId: payload.appId });
  const key = app.keys.find((k) => k.id === payload.keyId);
  if (!key) return fail(`未找到 Key ${payload.keyId}`, 'NOT_FOUND', { actionLabel: '禁用 API Key', objectType: 'app', objectId: app.id, objectName: app.name });
  if (key.status === 'disabled') return ok(key);
  const before = key.status;
  key.status = 'disabled';
  key.disabledAt = state.clock;
  pushAudit(state, ctx, { action: 'app.key.disable', actionLabel: '禁用 API Key', objectType: 'app', objectId: app.id, objectName: app.name, before: { keyId: key.id, tail: key.tail, status: before }, after: { status: 'disabled' } });
  return ok(key);
}

/* ==================== 统一网关模拟调用（支持新调用：仅 serviceId + 可选 dept，无需 appId/key） ==================== */

export interface SimulateCallInput {
  appId?: string;
  serviceId: string;
  /** 调用归属部门（新流程；缺省 '平台演示'；不选部门也可调用）。 */
  dept?: string;
  /** 旧调用兼容参数。 */
  key?: string;
  requestNo?: string;
  prompt?: string;
  inputTokens?: number;
  hitTokens?: number;
  outputTokens?: number;
  streaming?: boolean;
  streamInterrupted?: boolean;
}

function rejectEvent(
  state: V3State,
  ctx: ActionContext,
  opts: {
    appId?: string; dept?: string; serviceId: string; requestNo: string; keyTail?: string | null; keyId?: string | null;
    code: string; reason: string; policyVersion?: number | null; policyType?: string | null;
    authInfo?: string; throttleInfo?: string; promptPreview?: string; streaming?: boolean;
  },
): RequestRecord {
  const seq = (state.seq.request || 0) + 1;
  state.seq.request = seq;
  const id = `REQ-${String(seq).padStart(5, '0')}`;
  const rec: RequestRecord = {
    id, requestNo: opts.requestNo, traceId: `TRC-${toShDay(parseMs(state.clock)).replace(/-/g, '')}-${String(seq).padStart(5, '0')}`,
    appId: opts.appId || '', dept: opts.dept || '', serviceId: opts.serviceId, lineId: null, endpointId: null, endpointUrl: null,
    keyId: opts.keyId || null, keyTail: opts.keyTail || null,
    timestamp: state.clock, status: 'rejected', rejectCode: opts.code, rejectReason: opts.reason,
    error: opts.reason, inputTokens: 0, hitTokens: 0, outputTokens: 0, usageKnown: false,
    firstTokenLatencyMs: null, durationMs: 0, streaming: !!opts.streaming, streamingInterrupted: false,
    policyVersion: opts.policyVersion ?? null, policyType: (opts.policyType as RequestRecord['policyType']) ?? null,
    routeBasis: `未路由：${opts.reason}`, throttleInfo: opts.throttleInfo, authInfo: opts.authInfo,
    promptPreview: opts.promptPreview,
  };
  state.requests.push(rec);
  pushAudit(state, ctx, { action: 'gateway.call', actionLabel: '网关模拟调用（拒绝）', objectType: 'request', objectId: rec.id, objectName: rec.requestNo, result: 'fail', reason: opts.reason, after: { rejectCode: opts.code, dept: opts.dept || '', serviceId: opts.serviceId } });
  return rec;
}

function policyBasisText(service: ServiceRecord, preview: ReturnType<typeof previewPolicy>): string {
  const p = service.policy;
  if (p.type === 'round_robin') return `轮询：候选 [${preview.rows.filter((r) => r.weight > 0).map((r) => r.lineId).join(', ')}] 按稳定顺序循环`;
  if (p.type === 'weighted') {
    const parts = preview.rows.filter((r) => r.weight > 0).map((r) => `${r.lineId}=${r.weight}`);
    return `加权轮询：${parts.join('，')}（健康候选重新归一）`;
  }
  if (p.type === 'pinned') return `指定产线：${p.pinnedLineId}`;
  const parts = preview.rows.filter((r) => r.weight > 0).map((r) => `${r.lineId} 权重 ${Number.isInteger(r.weight) ? r.weight : r.weight.toFixed(2)}（${r.percentLabel}）`);
  return `按产能分配：${parts.join('，')}`;
}

function defaultRequestNo(state: V3State): string {
  return `REQ-${toShDay(parseMs(state.clock)).replace(/-/g, '')}-${String((state.seq.request || 0) + 1).padStart(5, '0')}`;
}

function validateCallTokens(state: V3State, payload: SimulateCallInput): { error?: string; input?: number; hit?: number; output?: number } {
  const input = payload.inputTokens !== undefined ? Number(payload.inputTokens) : state.config.sampleRequest.inputTokens;
  const hit = payload.hitTokens !== undefined ? Number(payload.hitTokens) : state.config.sampleRequest.hitTokens;
  const output = payload.outputTokens !== undefined ? Number(payload.outputTokens) : state.config.sampleRequest.outputTokens;
  if (!Number.isInteger(input) || input < 0 || !Number.isInteger(hit) || hit < 0 || !Number.isInteger(output) || output < 0) {
    return { error: 'Token 用量须为非负整数' };
  }
  if (hit > input) return { error: '命中 Token 不能超过输入 Token（0 ≤ 命中 ≤ 输入）' };
  return { input, hit, output };
}

type CallResult = ActionResult<{ request: RequestRecord; accepted: boolean; deduplicated?: boolean; reason?: string }>;

/** 新流程：在线体验直接按模型服务调用（无需 appId/key/授权/限流），校验服务启用、健康端点、调度策略。 */
function simulateDirectCall(state: V3State, service: ServiceRecord, payload: SimulateCallInput, ctx: ActionContext): CallResult {
  const requestNo = payload.requestNo || defaultRequestNo(state);
  const dept = (payload.dept || '').trim() || '平台演示';
  const dup = state.requests.find((r) => !r.isSample && !r.inAggregate && !r.appId && r.serviceId === service.id && r.requestNo === requestNo);
  if (dup) {
    return ok({ request: { ...dup, deduplicated: true }, accepted: dup.status !== 'rejected', deduplicated: true, reason: dup.rejectReason || undefined });
  }
  const tok = validateCallTokens(state, payload);
  if (tok.error) return fail(tok.error, 'VALIDATION', { actionLabel: '在线体验调用', objectType: 'request' });
  const { input, hit, output } = tok as { input: number; hit: number; output: number };
  const streaming = payload.streaming !== undefined ? payload.streaming : true;
  const promptPreview = (payload.prompt || state.formExamples.prompt || '').slice(0, 80);
  const reject = (code: string, reason: string, authInfo: string, throttleInfo: string, extra?: { policy?: boolean }) => rejectEvent(state, ctx, {
    appId: '', dept, serviceId: service.id, requestNo, keyTail: null, keyId: null, code, reason,
    policyVersion: extra?.policy ? service.policy.version : null, policyType: extra?.policy ? service.policy.type : null,
    authInfo, throttleInfo, promptPreview, streaming,
  });
  // 1) 服务启用校验
  if (service.status !== 'enabled') {
    const rec = reject('SERVICE_DISABLED', `模型服务 ${service.callId} 当前未启用（${service.status}）`, `在线体验直连：服务状态 ${service.status}`, '未进入调度校验');
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  // 2) 路由：健康端点 + 四种策略（记录策略版本、路由依据、实际产线/端点）
  const preview = previewPolicy(state, service.id, service.policy);
  const healthyIds = preview.rows.filter((r) => r.weight > 0).map((r) => r.lineId);
  if (healthyIds.length === 0) {
    if (service.policy.type === 'pinned') {
      const target = service.policy.pinnedLineId;
      const row = preview.rows.find((r) => r.lineId === target);
      const why = row ? (!row.healthy ? (row.reason || '不可调度') : '策略未选中') : '未绑定当前服务';
      const rec = reject('PINNED_LINE_UNAVAILABLE', `指定产线 ${target || '（未选择）'} 当前不可用（${why}），请恢复产线或修改策略选择`, `在线体验直连：服务已启用（部门：${dept}）`, '路由目标不可用', { policy: true });
      return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
    }
    const rec = reject('NO_HEALTHY_ENDPOINT', '无健康端点：同一模型版本的产线均不可用（停机/故障/端点异常）', `在线体验直连：服务已启用（部门：${dept}）`, '无健康端点', { policy: true });
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  const cursorKey = `${service.id}:${service.policy.version}:${healthyIds.join(',')}`;
  const prevCursor = state.routeCursors[cursorKey] || { current: {}, rrIndex: 0, count: 0, lineKey: healthyIds.join(',') };
  const pick = pickLineForPolicy(preview, prevCursor);
  state.routeCursors[cursorKey] = { ...pick.nextCursor, lineKey: healthyIds.join(',') };
  if (!pick.lineId) {
    const rec = reject('NO_HEALTHY_ENDPOINT', pick.error || '无健康端点', `在线体验直连：服务已启用（部门：${dept}）`, '无健康端点', { policy: true });
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  const line = state.lines.find((l) => l.id === pick.lineId)!;
  const endpoint = line.endpoints.find((e) => e.status === 'healthy' && !(line.id === 'L01' && state.faults.endpointFail));
  const seq = (state.seq.request || 0) + 1;
  state.seq.request = seq;
  const id = `REQ-${String(seq).padStart(5, '0')}`;
  const streamInterrupted = !!payload.streamInterrupted;
  const policy = service.policy;
  const basis = policyBasisText(service, preview);
  const rec: RequestRecord = {
    id, requestNo, traceId: `TRC-${toShDay(parseMs(state.clock)).replace(/-/g, '')}-${String(seq).padStart(5, '0')}`,
    appId: '', dept, serviceId: service.id, lineId: line.id, endpointId: endpoint?.id || `EP-${line.id}`, endpointUrl: endpoint?.url || `mock://endpoint/${line.id}`,
    keyId: null, keyTail: null, timestamp: state.clock,
    status: streamInterrupted ? 'failed' : 'success',
    rejectCode: null, rejectReason: null,
    error: streamInterrupted ? '流式中断：连接中断，保留实际已输出用量（异常）' : null,
    inputTokens: input, hitTokens: hit, outputTokens: output, usageKnown: true,
    firstTokenLatencyMs: streamInterrupted && output === 0 ? null : 150 + (seq % 50),
    durationMs: 500 + Math.round((input + output) / 20),
    streaming, streamingInterrupted: streamInterrupted,
    policyVersion: policy.version, policyType: policy.type,
    routeBasis: `${basis}；实际选择 ${line.id}`,
    throttleInfo: '在线体验直连：按服务调度策略路由（不校验授权与限流）',
    authInfo: `在线体验直连模型服务（部门：${dept}）；服务已启用`,
    promptPreview,
  };
  state.requests.push(rec);
  pushAudit(state, ctx, { action: 'gateway.call', actionLabel: streamInterrupted ? '在线体验调用（流式中断）' : '在线体验调用', objectType: 'request', objectId: rec.id, objectName: rec.requestNo, result: streamInterrupted ? 'fail' : 'ok', reason: rec.error || null, after: { dept, serviceId: rec.serviceId, lineId: rec.lineId, endpointId: rec.endpointId, inputTokens: input, hitTokens: hit, outputTokens: output, status: rec.status, policyVersion: policy.version, policyType: policy.type } });
  return ok({ request: rec, accepted: true, reason: rec.error || undefined });
}

export function simulateCall(state: V3State, payload: SimulateCallInput, ctx: ActionContext): CallResult {
  if (!payload || !payload.serviceId) return fail('请选择要调用的模型服务', 'VALIDATION', { actionLabel: '网关模拟调用', objectType: 'request' });
  const service = state.services.find((s) => s.id === payload.serviceId);
  if (!service) return fail(`未找到模型服务 ${payload.serviceId}`, 'NOT_FOUND', { actionLabel: '网关模拟调用', objectType: 'service', objectId: payload.serviceId });

  // 新流程：不传 appId/key，直接按模型服务调用。
  if (!payload.appId && !payload.key) return simulateDirectCall(state, service, payload, ctx);

  // 旧调用路径（保留兼容旧脚本/旧数据）：appId + Key + 授权/限流校验。
  let app: AppRecord | undefined = payload.appId ? state.apps.find((a) => a.id === payload.appId) : undefined;
  let keyRec: AppRecord['keys'][number] | undefined;
  if (payload.key) {
    for (const a of state.apps) {
      const k = a.keys.find((x) => x.value === payload.key);
      if (k) { keyRec = k; if (!app) app = a; break; }
    }
    if (!app) return fail(`API Key 无效：未找到对应接入主体（Key 尾号 ${payload.key.slice(-4)}）`, 'KEY_INVALID', { actionLabel: '网关模拟调用', objectType: 'request', objectName: '未识别 Key' });
    const requestNo0 = payload.requestNo || defaultRequestNo(state);
    const dept0 = (payload.dept || '').trim() || deptForAppId(app.id, state.apps);
    if (payload.appId && app.id !== payload.appId) {
      const rec = rejectEvent(state, ctx, {
        appId: payload.appId, dept: dept0, serviceId: service.id, requestNo: requestNo0, keyTail: keyRec?.tail || null, keyId: keyRec?.id || null,
        code: 'KEY_INVALID', reason: 'API Key 与所选旧调用主体不匹配（Key 无效）', policyVersion: service.policy.version, policyType: service.policy.type,
        authInfo: `Key ${keyRec?.tail || '????'} 不属于旧调用主体 ${payload.appId}`, throttleInfo: '未进入限流校验',
      });
      return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
    }
  }
  if (!app) return fail('请选择模型服务直接调用（旧调用需提供 appId 或有效 API Key）', 'VALIDATION', { actionLabel: '网关模拟调用', objectType: 'request', objectName: '未指定调用主体' });
  const requestNo = payload.requestNo || defaultRequestNo(state);
  const dup = state.requests.find((r) => !r.isSample && !r.inAggregate && r.appId === app!.id && r.requestNo === requestNo);
  if (dup) {
    return ok({ request: { ...dup, deduplicated: true }, accepted: dup.status !== 'rejected', deduplicated: true, reason: dup.rejectReason || undefined });
  }
  const tok = validateCallTokens(state, payload);
  if (tok.error) return fail(tok.error, 'VALIDATION', { actionLabel: '网关模拟调用', objectType: 'request' });
  const { input, hit, output } = tok as { input: number; hit: number; output: number };
  const dept = (payload.dept || '').trim() || deptForAppId(app.id, state.apps);
  if (!keyRec) keyRec = app.keys.find((k) => k.status === 'active');
  const keyTail = keyRec?.tail || null;
  const keyId = keyRec?.id || null;
  const streaming = payload.streaming !== undefined ? payload.streaming : true;
  const promptPreview = (payload.prompt || state.formExamples.prompt || '').slice(0, 80);
  const reject = (code: string, reason: string, authInfo: string, throttleInfo: string, extra?: { policy?: boolean }) => rejectEvent(state, ctx, {
    appId: app!.id, dept, serviceId: service.id, requestNo, keyTail, keyId, code, reason,
    policyVersion: extra?.policy ? service.policy.version : null, policyType: extra?.policy ? service.policy.type : null,
    authInfo, throttleInfo, promptPreview, streaming,
  });

  // 1) Key 校验
  if (!keyRec) {
    const rec = reject('KEY_DISABLED', '接入主体无可用 API Key（未发放，或已禁用/轮换）', 'Key 校验失败：无可用 Key', '未进入限流校验');
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  if (keyRec.status !== 'active') {
    const rec = reject('KEY_DISABLED', keyRec.status === 'rotated' ? `API Key 已轮换（尾号 ${keyRec.tail}），请使用新 Key` : `API Key 已禁用（尾号 ${keyRec.tail}）`, `Key 尾号 ${keyRec.tail} 校验失败：${keyRec.status}`, '未进入限流校验');
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  // 2) 接入主体状态
  if (app.status !== 'enabled') {
    const rec = reject('APP_DISABLED', `旧调用主体「${app.name}」（部门：${dept}）已停用`, `Key 尾号 ${keyTail} 通过；状态：已停用`, '未进入限流校验');
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  // 3) 服务授权与有效期（按部门匹配，兼容旧 appId 授权）
  const nowMs = parseMs(state.clock);
  const grant = state.grants.find((g) => g.serviceId === service.id && g.status === 'active' && (g.appId === app!.id || deptOfGrant(g, state.apps) === dept) && parseMs(g.validFrom) <= nowMs && (!g.validTo || parseMs(g.validTo) >= nowMs));
  if (!grant) {
    const anyGrant = state.grants.find((g) => g.serviceId === service.id && (g.appId === app!.id || deptOfGrant(g, state.apps) === dept));
    const why = anyGrant ? (anyGrant.status === 'revoked' ? '授权已被撤销' : anyGrant.status === 'expired' ? '授权已过期' : '授权尚未生效或已过期') : '未授权该服务';
    const rec = reject('NOT_AUTHORIZED', `部门「${dept}」${why}：${service.id} ${service.callId}`, `Key 尾号 ${keyTail} 通过；授权校验失败：${why}`, '未进入限流校验');
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  // 4) 服务状态
  if (service.status !== 'enabled') {
    const rec = reject('SERVICE_DISABLED', `模型服务 ${service.callId} 当前未启用（${service.status}）`, `Key 尾号 ${keyTail} 通过；授权通过；服务状态：${service.status}`, '未进入限流校验');
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  // 5) 限流（RPM / TPM / 最大并发）
  const windowFrom = nowMs - 60 * 1000;
  const recent = state.requests.filter((r) => !r.isSample && !r.inAggregate && r.appId === app!.id && r.serviceId === service.id && parseMs(r.timestamp) >= windowFrom && parseMs(r.timestamp) <= nowMs);
  const rpmCount = recent.filter((r) => r.status !== 'rejected').length;
  const tpmUsed = recent.filter((r) => r.status !== 'rejected' && r.usageKnown).reduce((a, r) => a + r.inputTokens + r.outputTokens, 0);
  const runningCount = recent.filter((r) => r.status === 'running' || r.status === 'accepted').length;
  if (rpmCount + 1 > grant.limits.rpm) {
    const rec = reject('RATE_LIMIT', `触发 RPM 限流：${rpmCount}/${grant.limits.rpm} 次/分钟`, `Key 尾号 ${keyTail} 通过；授权通过`, `RPM 超限：近 60 秒 ${rpmCount} 次，上限 ${grant.limits.rpm}`);
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  if (tpmUsed + input + output > grant.limits.tpm) {
    const rec = reject('RATE_LIMIT', `触发 TPM 限流：近 60 秒已用 ${tpmUsed.toLocaleString('en-US')} + 本次 ${(input + output).toLocaleString('en-US')} 超过上限 ${grant.limits.tpm.toLocaleString('en-US')}`, `Key 尾号 ${keyTail} 通过；授权通过`, `TPM 超限：窗口 ${tpmUsed} + ${input + output} > ${grant.limits.tpm}`);
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  if (runningCount + 1 > grant.limits.maxConcurrency) {
    const rec = reject('RATE_LIMIT', `触发最大并发限流：执行中 ${runningCount}/${grant.limits.maxConcurrency}`, `Key 尾号 ${keyTail} 通过；授权通过`, `最大并发超限：${runningCount}+1 > ${grant.limits.maxConcurrency}`);
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  // 6) 路由：同版本健康端点 + 四种策略
  const preview = previewPolicy(state, service.id, service.policy);
  const healthyIds = preview.rows.filter((r) => r.weight > 0).map((r) => r.lineId);
  if (healthyIds.length === 0) {
    if (service.policy.type === 'pinned') {
      const target = service.policy.pinnedLineId;
      const row = preview.rows.find((r) => r.lineId === target);
      const why = row ? (!row.healthy ? (row.reason || '不可调度') : '策略未选中') : '未绑定当前服务';
      const rec = reject('PINNED_LINE_UNAVAILABLE', `指定产线 ${target || '（未选择）'} 当前不可用（${why}），请恢复产线或修改策略选择`, `Key 尾号 ${keyTail} 通过；授权通过；限流通过`, '限流校验通过；路由目标不可用', { policy: true });
      return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
    }
    const rec = reject('NO_HEALTHY_ENDPOINT', '无健康端点：同一模型版本的产线均不可用（停机/故障/端点异常）', `Key 尾号 ${keyTail} 通过；授权通过；限流通过`, '限流校验通过；无健康端点', { policy: true });
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  const cursorKey = `${service.id}:${service.policy.version}:${healthyIds.join(',')}`;
  const prevCursor = state.routeCursors[cursorKey] || { current: {}, rrIndex: 0, count: 0, lineKey: healthyIds.join(',') };
  const pick = pickLineForPolicy(preview, prevCursor);
  state.routeCursors[cursorKey] = { ...pick.nextCursor, lineKey: healthyIds.join(',') };
  if (!pick.lineId) {
    const rec = reject('NO_HEALTHY_ENDPOINT', pick.error || '无健康端点', `Key 尾号 ${keyTail} 通过；授权通过；限流通过`, '限流校验通过；无健康端点', { policy: true });
    return ok({ request: rec, accepted: false, reason: rec.rejectReason || '' });
  }
  const line = state.lines.find((l) => l.id === pick.lineId)!;
  const endpoint = line.endpoints.find((e) => e.status === 'healthy' && !(line.id === 'L01' && state.faults.endpointFail));
  const seq = (state.seq.request || 0) + 1;
  state.seq.request = seq;
  const id = `REQ-${String(seq).padStart(5, '0')}`;
  const streamInterrupted = !!payload.streamInterrupted;
  const policy = service.policy;
  const basis = policyBasisText(service, preview);
  const rec: RequestRecord = {
    id, requestNo, traceId: `TRC-${toShDay(nowMs).replace(/-/g, '')}-${String(seq).padStart(5, '0')}`,
    appId: app.id, dept, serviceId: service.id, lineId: line.id, endpointId: endpoint?.id || `EP-${line.id}`, endpointUrl: endpoint?.url || `mock://endpoint/${line.id}`,
    keyId: keyId, keyTail: keyTail, timestamp: state.clock,
    status: streamInterrupted ? 'failed' : 'success',
    rejectCode: null, rejectReason: null,
    error: streamInterrupted ? '流式中断：连接中断，保留实际已输出用量（异常）' : null,
    inputTokens: input, hitTokens: hit, outputTokens: output, usageKnown: true,
    firstTokenLatencyMs: streamInterrupted && output === 0 ? null : 150 + (seq % 50),
    durationMs: 500 + Math.round((input + output) / 20),
    streaming, streamingInterrupted: streamInterrupted,
    policyVersion: policy.version, policyType: policy.type,
    routeBasis: `${basis}；实际选择 ${line.id}`,
    throttleInfo: 'RPM/TPM/并发校验通过',
    authInfo: `Key 尾号 ${keyTail} 通过；部门已启用；授权有效；服务已启用`,
    promptPreview,
  };
  state.requests.push(rec);
  pushAudit(state, ctx, { action: 'gateway.call', actionLabel: streamInterrupted ? '网关模拟调用（流式中断）' : '网关模拟调用', objectType: 'request', objectId: rec.id, objectName: rec.requestNo, result: streamInterrupted ? 'fail' : 'ok', reason: rec.error || null, after: { dept, serviceId: rec.serviceId, lineId: rec.lineId, endpointId: rec.endpointId, inputTokens: input, hitTokens: hit, outputTokens: output, status: rec.status, policyVersion: policy.version, policyType: policy.type } });
  return ok({ request: rec, accepted: true, reason: rec.error || undefined });
}

export function onlineTrial(state: V3State, payload: { appId?: string; dept?: string; serviceId: string; prompt?: string; requestNo?: string; inputTokens?: number; hitTokens?: number; outputTokens?: number }, ctx: ActionContext) {
  return simulateCall(state, { ...payload, streaming: true }, ctx);
}

/** 两两比较配方差异（纯函数，供 P07 比较使用）。 */
export function compareRecipes(state: V3State, idA: string, idB: string): Array<{ field: string; label: string; a: string; b: string; diff: boolean }> {
  const a = state.recipes.find((r) => r.id === idA);
  const b = state.recipes.find((r) => r.id === idB);
  if (!a || !b) return [];
  const rows: Array<[string, string, string, string]> = [
    ['modelId', '模型版本', `${a.modelId} ${a.versionId}`, `${b.modelId} ${b.versionId}`],
    ['chip', '机型', `${a.chipLabel} ${a.vendor}`, `${b.chipLabel} ${b.vendor}`],
    ['engine', '引擎', `${a.engine} ${a.engineVersion}`, `${b.engine} ${b.engineVersion}`],
    ['topology', '拓扑', a.topology === 'pd' ? 'PD 分离' : 'PD 混合', b.topology === 'pd' ? 'PD 分离' : 'PD 混合'],
    ['roleSpec', '角色规格', JSON.stringify(a.roleSpec), JSON.stringify(b.roleSpec)],
    ['precision', '精度', a.inference.precision, b.inference.precision],
    ['concurrency', '最大并发', String(a.inference.maxConcurrency), String(b.inference.maxConcurrency)],
    ['context', '最大上下文', String(a.inference.maxContext), String(b.inference.maxContext)],
    ['kv', 'KV 缓存策略', a.inference.kvCache, b.inference.kvCache],
    ['gpu', '显存使用比例', String(a.inference.gpuMemUtil), String(b.inference.gpuMemUtil)],
    ['status', '状态', a.status, b.status],
    ['baseline', '有效基线', a.baselineId || '—', b.baselineId || '—'],
  ];
  return rows.map(([field, label, va, vb]) => ({ field, label, a: va, b: vb, diff: va !== vb }));
}