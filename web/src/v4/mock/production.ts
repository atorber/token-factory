/**
 * 生产域 Mock（归属：生产与调度 Track）—— P10 产品线 / P11 生产线 / P12 客户 /
 * P13 生产需求与保障 / P14 产能台账。
 *
 * 保留基线导出兼容：productionSelectors、productionActions、convertDemandSpec，
 * 以及既有 actions：createCustomer / createDemand / evaluateDemand / confirmDemand /
 * expandLine / validateLine（06 运营主线与自检已依赖）。
 */
import type {
  ComputeNode,
  Customer,
  Demand,
  DemandMode,
  DemandRawSpec,
  Instance,
  LedgerCustomerRow,
  LedgerWindow,
  LineBinding,
  Occupancy,
  SchedulingPolicy,
  ProductLine,
  ProductionLine,
  RecipeVersion,
  Reservation,
  V4State,
  Vec,
} from './types';
import {
  bindingsAt,
  cloneVec,
  currentActor,
  formatInt,
  lineCapacityDetailAt,
  productLineCapacityAt,
  productLineLedger,
  reservationStatusAt,
  vAdd,
  vIsZero,
  vScale,
  vSubClampZero,
  ZERO_VEC,
} from './core';
import { computeSelectors } from './compute';
import {
  addHours,
  atBeijingTime,
  beijingParts,
  datesBetween,
  dateStrToDayStartMs,
  HOUR_MS,
  parseTime,
  toBeijingIso,
} from './time';
import { getRole, getState, tx } from './store';

/* ================================================================== */
/* 内部类型与 ext 持久化                                              */
/* ================================================================== */

export interface AdmissionCheck {
  key: string;
  label: string;
  pass: boolean;
  reason: string;
}

export interface AdmissionResult {
  ok: boolean;
  checks: AdmissionCheck[];
  failures: string[];
}

export interface DemandExtEntry {
  endDate?: string;
  startTime?: string;
  endTime?: string;
  basis?: string;
  assumptions?: string[];
  hitRate?: number;
  hit?: number;
  miss?: number;
  supplyKey?: string;
  cancelReason?: string;
  cancelledAt?: string;
  changeHistory?: Array<{ at: string; before: string; after: string; reason?: string }>;
}

export interface DemandWindowEval {
  startIso: string;
  endIso: string;
  effective: Vec;
  guaranteed: Vec;
  remaining: Vec;
  requested: Vec;
  gap: Vec;
  jointOk: boolean;
  jointGap?: Vec;
  note?: string;
}

export interface DemandEvalEntry {
  kind: 'expand' | 'new_line' | 'reevaluate' | 'ledger' | 'confirm' | 'change';
  label: string;
  path?: string;
  demandId?: string;
}

export interface ExpansionSuggestion {
  lineId: string;
  lineCode: string;
  nodeId: string;
  nodeCode: string;
  nodeModel: string;
  addCapacity: Vec;
  resolves: boolean;
  path: string;
}

export interface DemandEvalDetail {
  evaluatedAt: string;
  demandId?: string;
  windows: DemandWindowEval[];
  earliestConflict: string | null;
  worstGap: Vec;
  worstWindow?: { startIso: string; endIso: string } | null;
  requested: Vec;
  resolved: boolean;
  reason: string;
  jointOk: boolean;
  entries: DemandEvalEntry[];
  suggested?: ExpansionSuggestion | null;
  checks?: string[];
}

export interface DeploymentEntry {
  version: string;
  at: string;
  reason: string;
  nodeIds: string[];
  instanceIds?: string[];
  status: '当前' | '历史';
  deploymentId?: string;
}

export interface LineDiagnostic {
  at: string;
  step: string;
  status: '成功' | '失败' | '进行中';
  message: string;
}

export interface LineExtEntry {
  topology?: '混合' | '分离';
  roles?: { pScale: number; pPending: number; pTarget: number; dScale: number; dPending: number; dTarget: number; transportLimit?: number };
  deployments?: DeploymentEntry[];
  diagnostics?: LineDiagnostic[];
  prePauseStatus?: string;
  failureReason?: string;
  archivedAt?: string;
  lastReason?: string;
}

export interface ReservationExtEntry {
  release?: { at: string; fromIso: string; reason: string; kind?: 'release' | 'cancel' };
  changes?: Array<{ at: string; before: string; after: string; reason?: string }>;
}

export interface ProductionExt {
  demandExt?: Record<string, DemandExtEntry>;
  demandEval?: Record<string, DemandEvalDetail>;
  reservationExt?: Record<string, ReservationExtEntry>;
  lineExt?: Record<string, LineExtEntry>;
  lineFeasiblePoints?: Record<string, Vec[]>;
  sharedBudget?: Record<string, Vec | null>;
  sharedBudgetPending?: Record<string, boolean>;
  customerAuth?: Record<string, string[]>;
  failures?: Array<{ at: string; lineId?: string; demandId?: string; reason: string }>;
}

function readProdExt(s: V4State): ProductionExt {
  const ext = s.ext as Record<string, unknown> | undefined;
  const p = ext && typeof ext.production === 'object' && ext.production ? (ext.production as ProductionExt) : null;
  return p || {};
}

function ensureProdExt(s: V4State): ProductionExt {
  if (!s.ext || typeof s.ext !== 'object') s.ext = {};
  if (!s.ext.production || typeof s.ext.production !== 'object') s.ext.production = {};
  return s.ext.production as ProductionExt;
}

function cloneStateForCheck(s: V4State): V4State {
  return JSON.parse(JSON.stringify(s)) as V4State;
}

function fmtVec(v: Vec): string {
  return `${formatInt(v.in)} / ${formatInt(v.out)}`;
}

function fmtIsoShort(iso: string): string {
  const p = beijingParts(iso);
  return `${p.monthDay} ${p.timeStr}`;
}

function usageBucketCounted(state: V4State, u: { bucketEnd?: string; live?: boolean }): boolean {
  if (u.live === true) return true;
  if (!u.bucketEnd) return false;
  return parseTime(u.bucketEnd) <= parseTime(state.clock);
}

function vecGt(a: Vec, b: Vec, eps = 1e-6): boolean {
  return a.in > b.in + eps || a.out > b.out + eps;
}

function vecSum(v: Vec): number {
  return v.in + v.out;
}

function nextNumberId(existing: Set<string>, prefix: string, start: number, padLen = 2): string {
  let n = Math.max(1, start);
  let id = `${prefix}${String(n).padStart(padLen, '0')}`;
  while (existing.has(id)) {
    n += 1;
    id = `${prefix}${String(n).padStart(padLen, '0')}`;
  }
  return id;
}

function findProductLine(s: V4State, idOrCode: string): ProductLine | null {
  return s.productLines.find((p) => p.id === idOrCode || p.code === idOrCode) || null;
}

function findLine(s: V4State, idOrCode: string): ProductionLine | null {
  return s.productionLines.find((l) => l.id === idOrCode || l.code === idOrCode) || null;
}

function findCustomer(s: V4State, idOrCode: string): Customer | null {
  return s.customers.find((c) => c.id === idOrCode || c.code === idOrCode) || null;
}

function findDemand(s: V4State, id: string): Demand | null {
  return s.demands.find((d) => d.id === id) || null;
}

/* ================================================================== */
/* 04 §3 需求折算与校验                                                 */
/* ================================================================== */

export interface DemandSpecValidation {
  ok: boolean;
  errors: string[];
  vec: Vec;
  basis: string;
  assumptions: string[];
  hitRate?: number;
  hit?: number;
  miss?: number;
}

/** 04 §3 五种需求规格折算为 (输入, 输出) Token/s（中间保留精度）。 */
export function convertDemandSpec(raw: DemandRawSpec): Vec {
  const inOut = (i: number, o: number): Vec => ({ in: i, out: o });
  const nonNeg = (n: number | undefined, label: string): number => {
    const v = n ?? 0;
    if (!Number.isFinite(v) || v < 0) throw new Error(`${label}不能为负`);
    return v;
  };
  switch (raw.type) {
    case 'token_per_s':
      return inOut(nonNeg(raw.input, '输入吞吐'), nonNeg(raw.output, '输出吞吐'));
    case 'rpm': {
      const rpm = nonNeg(raw.rpm, 'RPM');
      return inOut((rpm / 60) * nonNeg(raw.inputPerReq, '平均输入长度'), (rpm / 60) * nonNeg(raw.outputPerReq, '平均输出长度'));
    }
    case 'tpm': {
      if (raw.input != null || raw.output != null) {
        return inOut(nonNeg(raw.input, '输入 TPM') / 60, nonNeg(raw.output, '输出 TPM') / 60);
      }
      const tpm = nonNeg(raw.tpm, '总 TPM');
      const ir = raw.inputRatio ?? 1;
      const or = raw.outputRatio ?? 1;
      if (!Number.isFinite(ir) || !Number.isFinite(or) || ir < 0 || or < 0) throw new Error('输入输出比例不能为负');
      const sum = ir + or;
      if (sum <= 0) throw new Error('输入输出比例之和必须为正');
      return inOut((tpm / 60) * (ir / sum), (tpm / 60) * (or / sum));
    }
    case 'concurrency': {
      const dur = raw.avgDurationSec ?? 0;
      if (!Number.isFinite(dur) || dur <= 0) throw new Error('平均请求持续秒数必须为正');
      const c = nonNeg(raw.concurrency, '并发请求数');
      return inOut((c / dur) * nonNeg(raw.inputPerReq, '平均输入长度'), (c / dur) * nonNeg(raw.outputPerReq, '平均输出长度'));
    }
    case 'daily_tokens': {
      const secs = raw.businessSecondsPerDay ?? 0;
      const peak = raw.peakFactor ?? 1;
      if (!Number.isFinite(secs) || secs <= 0) throw new Error('每日业务秒数必须为正');
      if (!Number.isFinite(peak) || peak < 1) throw new Error('峰值系数不小于 1');
      const ir = raw.inputRatio ?? 1;
      const or = raw.outputRatio ?? 1;
      if (!Number.isFinite(ir) || !Number.isFinite(or) || ir < 0 || or < 0) throw new Error('输入输出比例不能为负');
      const sum = ir + or;
      if (sum <= 0) throw new Error('输入输出比例之和必须为正');
      const base = (nonNeg(raw.dailyTokens, '日总量') / secs) * peak;
      return inOut(base * (ir / sum), base * (or / sum));
    }
    default:
      throw new Error(`未知需求规格类型：${String(raw.type)}`);
  }
}

export function validateDemandSpec(raw: DemandRawSpec | null | undefined): DemandSpecValidation {
  const errors: string[] = [];
  const assumptions: string[] = [];
  if (!raw || !raw.type) {
    return { ok: false, errors: ['缺少原始规格'], vec: { ...ZERO_VEC }, basis: '', assumptions };
  }
  if (raw.hitRate != null) {
    if (!Number.isFinite(raw.hitRate) || raw.hitRate < 0 || raw.hitRate > 100) errors.push('命中率必须在 0%–100% 之间');
  }
  let vec: Vec = { ...ZERO_VEC };
  try {
    vec = convertDemandSpec(raw);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  if (vec.in < 0 || vec.out < 0) errors.push('输入与输出需求必须非负');
  if (vec.in === 0 && vec.out === 0 && errors.length === 0) errors.push('输入输出不能同时为零');
  let basis = '';
  switch (raw.type) {
    case 'token_per_s':
      basis = `Token/s 直接取值：输入 ${formatInt(raw.input ?? 0)} / 输出 ${formatInt(raw.output ?? 0)}`;
      break;
    case 'rpm':
      basis = `${formatInt(raw.rpm ?? 0)} RPM ÷ 60 × (${formatInt(raw.inputPerReq ?? 0)}, ${formatInt(raw.outputPerReq ?? 0)}) = ${fmtVec(vec)} Token/s`;
      break;
    case 'tpm':
      basis =
        raw.input != null || raw.output != null
          ? `已分列输入/输出 TPM：输入 ${formatInt(raw.input ?? 0)} ÷ 60、输出 ${formatInt(raw.output ?? 0)} ÷ 60 = ${fmtVec(vec)} Token/s`
          : `${formatInt(raw.tpm ?? 0)} TPM ÷ 60 = ${formatInt((raw.tpm || 0) / 60)} Token/s，按 ${raw.inputRatio ?? 1}:${raw.outputRatio ?? 1} 分拆 = ${fmtVec(vec)} Token/s`;
      break;
    case 'concurrency':
      basis = `并发 ${formatInt(raw.concurrency ?? 0)} ÷ 平均持续 ${raw.avgDurationSec ?? 0} 秒 × (${formatInt(raw.inputPerReq ?? 0)}, ${formatInt(raw.outputPerReq ?? 0)}) = ${fmtVec(vec)} Token/s（稳态估算）`;
      break;
    case 'daily_tokens': {
      const base = (raw.dailyTokens || 0) / (raw.businessSecondsPerDay || 1);
      const peak = raw.peakFactor ?? 1;
      basis = `日总量 ${formatInt(raw.dailyTokens ?? 0)} ÷ 业务秒数 ${formatInt(raw.businessSecondsPerDay ?? 0)}（${((raw.businessSecondsPerDay || 0) / 3600).toFixed(1)} h）× 峰值系数 ${peak} = ${formatInt(base * peak)} Token/s，按 ${raw.inputRatio ?? 1}:${raw.outputRatio ?? 1} 分拆 = ${fmtVec(vec)} Token/s`;
      break;
    }
    default:
      break;
  }
  let hit: number | undefined;
  let miss: number | undefined;
  if (raw.hitRate != null && raw.hitRate >= 0 && raw.hitRate <= 100) {
    hit = Math.round(vec.in * (raw.hitRate / 100));
    miss = Math.max(0, Math.round(vec.in) - hit);
    assumptions.push(`命中率 ${raw.hitRate}%：命中 ${formatInt(hit)} / 未命中 ${formatInt(miss)}（保障输入仍为 ${formatInt(vec.in)}）`);
  }
  if (raw.type === 'concurrency') assumptions.push('稳态估算：并发数 ÷ 平均持续秒数，按稳态并发折算');
  if (raw.type === 'daily_tokens') assumptions.push('峰值口径：日均处理量 ÷ 每日业务秒数 × 峰值系数');
  assumptions.push('规则版本 v4-01 · 换算中间保留精度，预留需求最终逐维向上取整');
  return { ok: errors.length === 0, errors, vec, basis, assumptions, hitRate: raw.hitRate, hit, miss };
}

function ceilVec(v: Vec): Vec {
  if (v.in < 0 || v.out < 0 || (v.in === 0 && v.out === 0)) throw new Error('输入输出必须非负且不能同时为零');
  return { in: Math.ceil(v.in - 1e-9), out: Math.ceil(v.out - 1e-9) };
}

/** 06 ops 样例快速填入：C02，09:00–18:00，1,440 RPM × 5,000 / 1,000。 */
export const DEMAND_SAMPLE_C02 = {
  customerCode: 'C02',
  productLineCode: 'PL01',
  mode: 'guaranteed' as DemandMode,
  startTime: '09:00',
  endTime: '18:00',
  rawSpec: { type: 'rpm', rpm: 1440, inputPerReq: 5000, outputPerReq: 1000, hitRate: 60 } as DemandRawSpec,
  qualityReq: '效果评测通过；BF16；上下文 32K',
};

/** 需求时间窗计算（支持跨午夜与日期范围）；返回每日生效窗口。 */
export function computeDemandTimes(
  date: string,
  startTime: string,
  endTime: string,
  endDate?: string,
): { startIso: string; endIso: string; windows: Array<{ startIso: string; endIso: string }> } {
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRe.test(date)) throw new Error(`日期格式错误：${date}`);
  if (endDate && !dateRe.test(endDate)) throw new Error(`结束日期格式错误：${endDate}`);
  const tRe = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
  if (!tRe.test(startTime)) throw new Error(`开始时间格式错误：${startTime}`);
  if (!tRe.test(endTime)) throw new Error(`结束时间格式错误：${endTime}`);
  if (startTime === '24:00') throw new Error('开始时间必须早于 24:00');
  if (startTime === endTime) throw new Error('结束时间必须晚于开始时间');
  const dayWin = (d: string): { startIso: string; endIso: string } => {
    const start = atBeijingTime(d, startTime);
    let end = atBeijingTime(d, endTime);
    if (endTime !== '24:00' && endTime < startTime) {
      end = toBeijingIso(parseTime(atBeijingTime(d, endTime)) + 24 * HOUR_MS);
    }
    if (parseTime(end) <= parseTime(start)) throw new Error('结束时间必须晚于开始时间');
    return { startIso: start, endIso: end };
  };
  const dates = endDate ? datesBetween(atBeijingTime(date, '00:00'), toBeijingIso(parseTime(atBeijingTime(endDate, '00:00')) + HOUR_MS)) : [date];
  if (dates.length === 0) dates.push(date);
  const windows = dates.map((d) => dayWin(d));
  return { startIso: windows[0].startIso, endIso: windows[windows.length - 1].endIso, windows };
}

export function demandWindowList(s: V4State, demand: Demand): Array<{ startIso: string; endIso: string }> {
  const ext = readProdExt(s).demandExt?.[demand.id];
  if (ext?.endDate && ext.endDate > demand.date) {
    try {
      return computeDemandTimes(demand.date, ext.startTime || demand.startTime, ext.endTime || demand.endTime, ext.endDate).windows;
    } catch {
      return [{ startIso: demand.startIso, endIso: demand.endIso }];
    }
  }
  return [{ startIso: demand.startIso, endIso: demand.endIso }];
}

/* ================================================================== */
/* 可行性：联合可行点、共享预算、物理分配去重                            */
/* ================================================================== */

function feasiblePointsFor(state: V4State, line: ProductionLine): Vec[] {
  const ext = readProdExt(state);
  const override = ext.lineFeasiblePoints?.[line.id];
  if (override && override.length > 0) return override.map(cloneVec);
  const points: Vec[] = [];
  const n = Math.max(line.scale, 0);
  for (let k = 1; k <= n; k += 1) points.push(vScale(line.unitCapacity, k));
  return points;
}

function linePointsAt(state: V4State, plId: string, atIso: string): Vec[][] {
  const rows = bindingsAt(state, plId, atIso);
  return rows.map(({ line }) => {
    const detail = lineCapacityDetailAt(state, line, atIso);
    const eff = detail.effective;
    return feasiblePointsFor(state, line).filter((p) => p.in <= eff.in + 1e-9 && p.out <= eff.out + 1e-9);
  });
}

function fitsPoint(points: Vec[], v: Vec): boolean {
  return points.some((p) => p.in >= v.in - 1e-9 && p.out >= v.out - 1e-9);
}

/** 多线联合可行分配：每条产线累计占用须由同一可行点覆盖（不得拼接不连通可行点）。 */
function canAllocateOnLines(linesPoints: Vec[][], items: Vec[]): boolean {
  if (items.length === 0) return true;
  if (linesPoints.every((p) => p.length === 0)) return false;
  const sorted = [...items].sort((a, b) => vecSum(b) - vecSum(a));
  const cum: Vec[] = linesPoints.map(() => ({ ...ZERO_VEC }));
  const dfs = (idx: number): boolean => {
    if (idx === sorted.length) return true;
    const it = sorted[idx];
    const seen = new Set<string>();
    for (let i = 0; i < linesPoints.length; i += 1) {
      if (linesPoints[i].length === 0) continue;
      const next = { in: cum[i].in + it.in, out: cum[i].out + it.out };
      if (!fitsPoint(linesPoints[i], next)) continue;
      const key = `${i}:${next.in}:${next.out}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const prev = cum[i];
      cum[i] = next;
      if (dfs(idx + 1)) return true;
      cum[i] = prev;
    }
    return false;
  };
  return dfs(0);
}

function jointShortfall(linesPoints: Vec[][], items: Vec[]): Vec {
  let best: Vec | null = null;
  const cum: Vec[] = linesPoints.map(() => ({ ...ZERO_VEC }));
  const sorted = [...items].sort((a, b) => vecSum(b) - vecSum(a));
  const evalNow = (): Vec => {
    let totalShort: Vec = { ...ZERO_VEC };
    for (let i = 0; i < linesPoints.length; i += 1) {
      const c = cum[i];
      if (vIsZero(c)) continue;
      if (linesPoints[i].length === 0) {
        totalShort = vAdd(totalShort, c);
        continue;
      }
      let minShort: Vec | null = null;
      for (const p of linesPoints[i]) {
        const sh = vSubClampZero(c, p);
        if (minShort === null || vecSum(sh) < vecSum(minShort)) minShort = sh;
      }
      if (minShort) totalShort = vAdd(totalShort, minShort);
    }
    return totalShort;
  };
  const dfs = (idx: number): void => {
    if (idx === sorted.length) {
      const sh = evalNow();
      if (best === null || vecSum(sh) < vecSum(best)) best = sh;
      return;
    }
    const it = sorted[idx];
    for (let i = 0; i < linesPoints.length; i += 1) {
      if (linesPoints[i].length === 0) continue;
      const next = { in: cum[i].in + it.in, out: cum[i].out + it.out };
      if (!fitsPoint(linesPoints[i], next)) continue;
      const prev = cum[i];
      cum[i] = next;
      dfs(idx + 1);
      cum[i] = prev;
    }
  };
  dfs(0);
  return best || { in: items.reduce((a, b) => a + b.in, 0), out: items.reduce((a, b) => a + b.out, 0) };
}

function reservationsOverlapping(
  state: V4State,
  plId: string,
  startIso: string,
  endIso: string,
  opts?: { excludeIds?: Set<string>; excludeDemandId?: string },
): Reservation[] {
  const sMs = parseTime(startIso);
  const eMs = parseTime(endIso);
  return state.reservations.filter((r) => {
    if (r.productLineId !== plId) return false;
    if (r.status === '已释放' || r.status === '已取消') return false;
    if (opts?.excludeIds?.has(r.id)) return false;
    if (opts?.excludeDemandId && r.demandId === opts.excludeDemandId) return false;
    return parseTime(r.startIso) < eMs && parseTime(r.endIso) > sMs;
  });
}

function plCapacityAt(state: V4State, plId: string, atIso: string): { standard: Vec; effective: Vec; lines: LedgerWindow['lines'] } {
  const pl = findProductLine(state, plId);
  const cap = productLineCapacityAt(state, pl ? pl.id : plId, atIso);
  if (pl && (pl.status === '已停产' || pl.status === '待投产')) {
    return {
      standard: { ...ZERO_VEC },
      effective: { ...ZERO_VEC },
      lines: cap.lines.map((l) => ({ ...l, standard: { ...ZERO_VEC }, effective: { ...ZERO_VEC }, healthy: false })),
    };
  }
  return cap;
}

interface WindowCheck {
  ok: boolean;
  effective: Vec;
  guaranteed: Vec;
  remaining: Vec;
  gap: Vec;
  jointOk: boolean;
  jointGap?: Vec;
  shortfall: Vec;
  reason?: string;
  sharedReason?: string;
}

function checkReservationsAtWindow(
  state: V4State,
  plId: string,
  startIso: string,
  endIso: string,
  candidate: Vec | null,
  exclude?: { excludeIds?: Set<string>; excludeDemandId?: string },
  opts?: { checkSharedBudget?: boolean },
): WindowCheck {
  const cap = plCapacityAt(state, plId, startIso);
  const existing = reservationsOverlapping(state, plId, startIso, endIso, exclude);
  const existingVec = existing.reduce((acc, r) => vAdd(acc, r.guaranteed), { ...ZERO_VEC });
  const total = candidate ? vAdd(existingVec, candidate) : existingVec;
  const remaining = vSubClampZero(cap.effective, existingVec);
  const gap = vSubClampZero(total, cap.effective);
  const items: Vec[] = existing.map((r) => cloneVec(r.guaranteed));
  if (candidate) items.push(cloneVec(candidate));
  const pl = findProductLine(state, plId);
  const pts = linePointsAt(state, pl ? pl.id : plId, startIso);
  const jointOk = canAllocateOnLines(pts, items);
  const jointGap = jointOk ? undefined : jointShortfall(pts, items);
  const shortfall = vIsZero(gap) && !jointOk && jointGap ? jointGap : gap;
  let reason: string | undefined;
  if (!vIsZero(gap)) {
    reason = `时段 ${fmtIsoShort(startIso)}–${fmtIsoShort(endIso)} 有效产能 ${fmtVec(cap.effective)}，已保障 ${fmtVec(existingVec)}，剩余 ${fmtVec(remaining)}，本次申请/累计超出 ${fmtVec(gap)}`;
  } else if (!jointOk) {
    reason = `时段 ${fmtIsoShort(startIso)}–${fmtIsoShort(endIso)} 双维余量足够，但累计占用 ${fmtVec(total)} 无法由同一联合可行点覆盖（不可把坐标最大值当联合可承诺值；联合缺口 ${fmtVec(jointGap || ZERO_VEC)}）`;
  }
  let sharedReason: string | undefined;
  if (opts?.checkSharedBudget) {
    const ext = readProdExt(state);
    if (ext.sharedBudgetPending?.[plId]) {
      sharedReason = '共享传输预算缺失：共享瓶颈缺少预算依据，暂停新增保障';
    } else if (ext.sharedBudget?.[plId]) {
      const limit = ext.sharedBudget[plId] as Vec;
      const over = vSubClampZero(total, limit);
      if (!vIsZero(over)) sharedReason = `共享传输预算不足：预算 ${fmtVec(limit)}，累计 ${fmtVec(total)}，超出 ${fmtVec(over)}`;
    }
  }
  return { ok: !reason && !sharedReason, effective: cap.effective, guaranteed: existingVec, remaining, gap, jointOk, jointGap, shortfall, reason, sharedReason };
}

interface DemandPlanCheck {
  ok: boolean;
  windows: DemandWindowEval[];
  earliestConflict: string | null;
  worstGap: Vec;
  worstWindow: { startIso: string; endIso: string } | null;
  jointOk: boolean;
  reason: string;
  failure: string;
}

function checkCapacityPlan(
  state: V4State,
  plId: string,
  windows: Array<{ startIso: string; endIso: string }>,
  requested: Vec,
  exclude?: { excludeIds?: Set<string>; excludeDemandId?: string },
): DemandPlanCheck {
  const pl = findProductLine(state, plId);
  const plKey = pl ? pl.id : plId;
  const rows: DemandWindowEval[] = [];
  let earliestConflict: string | null = null;
  let worstGap: Vec = { ...ZERO_VEC };
  let worstWindow: { startIso: string; endIso: string } | null = null;
  let jointOkAll = true;
  let firstFailure = '';
  for (const win of windows) {
    const ledgerRows = productLineLedger(state, plKey, win.startIso, win.endIso);
    const subs: Array<{ startIso: string; endIso: string }> =
      ledgerRows.length > 0 ? ledgerRows.map((r) => ({ startIso: r.startIso, endIso: r.endIso })) : [win];
    for (const sw of subs) {
      const chk = checkReservationsAtWindow(state, plKey, sw.startIso, sw.endIso, requested, exclude, { checkSharedBudget: true });
      const row: DemandWindowEval = {
        startIso: sw.startIso,
        endIso: sw.endIso,
        effective: chk.effective,
        guaranteed: chk.guaranteed,
        remaining: chk.remaining,
        requested: cloneVec(requested),
        gap: chk.shortfall,
        jointOk: chk.jointOk,
        jointGap: chk.jointGap,
        note: chk.sharedReason || chk.reason,
      };
      rows.push(row);
      if (!chk.ok) {
        if (!earliestConflict) earliestConflict = sw.startIso;
        if (!firstFailure) {
          firstFailure = chk.sharedReason
            ? `${fmtIsoShort(sw.startIso)}–${fmtIsoShort(sw.endIso)} ${chk.sharedReason}`
            : chk.reason || '时段容量不足';
        }
        if (!chk.jointOk) jointOkAll = false;
        if (worstWindow === null || vecSum(row.gap) > vecSum(worstGap)) {
          worstGap = row.gap;
          worstWindow = { startIso: sw.startIso, endIso: sw.endIso };
        }
      }
    }
  }
  const ok = rows.every((r) => vIsZero(r.gap) && r.jointOk && !r.note);
  let reason: string;
  if (ok) reason = '全部生效窗口均满足：有效产能扣除已保障后剩余充足，联合可行点校验通过';
  else if (earliestConflict && worstWindow) {
    reason = `最早冲突 ${fmtIsoShort(earliestConflict)}；最严重缺口 ${fmtVec(worstGap)}（${fmtIsoShort(worstWindow.startIso)}–${fmtIsoShort(worstWindow.endIso)}）；${firstFailure}`;
  } else reason = firstFailure || '不满足';
  return { ok, windows: rows, earliestConflict, worstGap, worstWindow, jointOk: jointOkAll, reason, failure: firstFailure || reason };
}

/* ================================================================== */
/* 产品线准入检查                                                       */
/* ================================================================== */

export function admissionChecksFor(state: V4State, pl: ProductLine, line: ProductionLine): AdmissionResult {
  const checks: AdmissionCheck[] = [];
  const push = (key: string, label: string, pass: boolean, reason: string) => checks.push({ key, label, pass, reason });
  const otherBinding = state.lineBindings.find(
    (b) => b.status === 'active' && b.productionLineId === line.id && b.productLineId !== pl.id && (!b.effectiveTo || parseTime(b.effectiveTo) > parseTime(state.clock)),
  );
  if (otherBinding) {
    const other = findProductLine(state, otherBinding.productLineId);
    push('binding', '产线关联', false, `已被产品线 ${other?.code || otherBinding.productLineId} 占用（同一生产线不能同时关联两条产品线）`);
  } else push('binding', '产线关联', true, '当前未被其他产品线有效关联');
  if (line.status !== '生产中') {
    push('health', '健康与验收', false, `生产线状态：${line.status}（未验收/未运行产线不贡献有效产能）`);
  } else if (line.health !== '健康') {
    push('health', '健康与验收', false, `健康状态：${line.health}（故障或降级产线暂不准入）`);
  } else {
    const cap = lineCapacityDetailAt(state, line, state.clock);
    if (vIsZero(cap.effective)) push('health', '健康与验收', false, '有效产能为零（需通过验收且未被暂停/故障）');
    else push('health', '健康与验收', true, `生产中且健康，有效产能 ${fmtVec(cap.effective)}`);
  }
  const recipe = state.recipes.find((r) => r.id === line.recipeVersionId);
  const weight = recipe ? state.weights.find((w) => w.id === recipe.weightId) : undefined;
  const mv = recipe ? state.modelVersions.find((v) => v.id === recipe.modelVersionId) : undefined;
  const model = mv ? state.models.find((m) => m.id === mv.modelId) : undefined;
  const img = recipe ? state.images.find((i) => i.id === recipe.imageId) : undefined;
  if (!recipe) push('model', '模型版本', false, '配方不存在');
  else if (!mv) push('model', '模型版本', false, '配方缺少模型版本');
  else if (mv.id !== pl.modelVersionId) push('model', '模型版本', false, `模型版本不一致：配方为 ${mv.id}，产品线要求 ${pl.modelVersionId}`);
  else push('model', '模型版本', true, `模型版本一致：${mv.id}（${model?.name || '—'}）`);
  if (!weight) push('precision', '权重精度', false, '配方缺少权重版本');
  else if (weight.precision !== pl.precision) push('precision', '权重精度', false, `权重精度不符：配方 ${weight.precision}，产品线要求 ${pl.precision}`);
  else push('precision', '权重精度', true, `权重精度一致：${weight.precision}`);
  const recipeCtx = recipe?.inference.maxContext || 0;
  const mvCtx = mv?.maxContext || 0;
  if (recipeCtx < pl.maxContext || mvCtx < pl.maxContext) {
    push('context', '上下文上限', false, `上下文不足：配方 ${formatInt(recipeCtx)} / 模型 ${formatInt(mvCtx)} < 产品线要求 ${formatInt(pl.maxContext)}`);
  } else push('context', '上下文上限', true, `上下文满足：配方 ${formatInt(recipeCtx)} ≥ ${formatInt(pl.maxContext)}`);
  const mvOut = mv?.maxOutput || 0;
  if (mvOut < pl.maxOutput) push('output', '最大输出', false, `最大输出不足：模型 ${formatInt(mvOut)} < 产品线要求 ${formatInt(pl.maxOutput)}`);
  else push('output', '最大输出', true, `最大输出满足：${formatInt(mvOut)} ≥ ${formatInt(pl.maxOutput)}`);
  const caps = mv?.capabilities || [];
  const missingCaps = pl.capabilities.filter((c) => !caps.includes(c));
  if (missingCaps.length > 0) push('capability', '能力集', false, `能力不满足：缺少 ${missingCaps.join('、')}`);
  else push('capability', '能力集', true, `能力集覆盖：${pl.capabilities.join('、') || '—'}`);
  if (img && img.status !== '已启用') push('image', '推理镜像', false, `推理镜像未启用：${img.tag}（${img.status}）`);
  const qaPass = recipe ? state.qaRecords.filter((q) => q.recipeVersionId === recipe.id && q.conclusion === '通过') : [];
  if (qaPass.length === 0) push('quality', '质量报告', false, '缺少通过的 QA 质量评测报告（效果/稳定性/联合性能）');
  else push('quality', '质量报告', true, `QA 通过 ${qaPass.length} 份（${qaPass.map((q) => q.id).join('、')}）`);
  const baseline = recipe
    ? state.qaBaselines.find(
        (b) => b.recipeVersionId === recipe.id && b.kind === 'standard' && b.status === '生效' && parseTime(b.effectiveFrom) <= parseTime(state.clock),
      )
    : undefined;
  if (!baseline) push('baseline', 'QA 标准基线', false, '缺少生效的标准基线（需发布 QA 标准基线）');
  else if (!baseline.points.some((p) => p.method !== '待评测')) push('baseline', 'QA 标准基线', false, `标准基线 ${baseline.name} 仅有待评测点，不能确认产能`);
  else push('baseline', 'QA 标准基线', true, `标准基线 ${baseline.id} ${baseline.name} 生效`);
  if (recipe && recipe.status !== '已发布') push('recipe', '配方发布', false, `配方未发布：${recipe.status}`);
  const failures = checks.filter((c) => !c.pass).map((c) => `${c.label}：${c.reason}`);
  return { ok: failures.length === 0, checks, failures };
}

export function productLineCandidateChecks(state: V4State, pl: ProductLine): Array<{ line: ProductionLine; admission: AdmissionResult }> {
  return state.productionLines
    .filter((l) => l.status !== '已归档')
    .filter((l) => {
      const activeSame = state.lineBindings.some(
        (b) => b.status === 'active' && b.productionLineId === l.id && b.productLineId === pl.id && (!b.effectiveTo || parseTime(b.effectiveTo) > parseTime(state.clock)),
      );
      return !activeSame;
    })
    .map((line) => ({ line, admission: admissionChecksFor(state, pl, line) }));
}

export interface NodeBrief {
  id: string;
  code: string;
  nodeModel: string;
  cards: number;
  hourlyPrice: number;
  clusterId?: string | null;
  groupId?: string | null;
  usage?: string;
  health?: string;
}

function nodeBrief(n: ComputeNode): NodeBrief {
  return { id: n.id, code: n.code, nodeModel: n.nodeModel, cards: n.cards, hourlyPrice: n.hourlyPrice, clusterId: n.clusterId, groupId: n.groupId, usage: n.usage, health: n.health };
}

function occupiedNow(state: V4State, nodeId: string): boolean {
  return state.occupancies.some((o) => o.nodeId === nodeId && (!o.endedAt || parseTime(o.endedAt) > parseTime(state.clock)));
}

/** 域准入：心跳失联、租期、健康卡数/显存、集群初始化、资源组角色（compute.eligibility）。 */
function domainAdmissible(state: V4State, n: ComputeNode, recipeId: string | undefined, role?: Instance['role']): boolean {
  return computeSelectors.eligibility(state, n, recipeId, role).length === 0;
}

function freeNodesForLine(state: V4State, line: ProductionLine, role?: Instance['role']): ComputeNode[] {
  return state.nodes.filter((n) => {
    if (!domainAdmissible(state, n, line.recipeVersionId, role)) return false;
    if (n.factoryId && line.factoryId && n.factoryId !== line.factoryId) return false;
    if (n.clusterId !== line.clusterId) return false;
    if (n.nodeModel !== line.nodeModel) return false;
    if (n.usage !== '空闲') return false;
    if (n.health !== '健康') return false;
    if (n.takeoverStatus !== '已接管') return false;
    if (!n.groupId) return false;
    if (!line.groupIds.includes(n.groupId)) return false;
    if (line.nodeIds.includes(n.id)) return false;
    return !occupiedNow(state, n.id);
  });
}

function idleCandidateNodesForBuild(state: V4State, clusterId: string, nodeModel: string, groupIds: string[], factoryId?: string, recipeId?: string, role?: Instance['role']): ComputeNode[] {
  return state.nodes.filter((n) => {
    if (!domainAdmissible(state, n, recipeId, role)) return false;
    if (factoryId && n.factoryId && n.factoryId !== factoryId) return false;
    if (n.clusterId !== clusterId) return false;
    if (n.nodeModel !== nodeModel) return false;
    if (n.usage !== '空闲') return false;
    if (n.health !== '健康') return false;
    if (n.takeoverStatus !== '已接管') return false;
    if (!n.groupId) return false;
    if (groupIds.length > 0 && !groupIds.includes(n.groupId)) return false;
    if (occupiedNow(state, n.id)) return false;
    if (state.productionLines.some((l) => l.nodeIds.includes(n.id) && l.status !== '已停产' && l.status !== '已归档')) return false;
    return true;
  });
}

function unitCapacityForRecipe(state: V4State, recipe: RecipeVersion): { unit: Vec; baselineId?: string; method?: string; basis: string } {
  const baseline = state.qaBaselines.find(
    (b) => b.recipeVersionId === recipe.id && b.kind === 'standard' && b.status === '生效' && parseTime(b.effectiveFrom) <= parseTime(state.clock),
  );
  if (baseline) {
    const usable = baseline.points.filter((p) => p.method !== '待评测');
    const single = usable.find((p) => p.scaleNodes === 1);
    if (single) return { unit: cloneVec(single.throughput), baselineId: baseline.id, method: single.method, basis: `${baseline.id} 单节点实测点` };
    if (usable.length > 0) {
      const p = usable[0];
      return { unit: vScale(p.throughput, 1 / Math.max(1, p.scaleNodes)), baselineId: baseline.id, method: p.method, basis: `${baseline.id} 按 ${p.scaleNodes} 节点实测点兑换单节点` };
    }
  }
  return { unit: { ...ZERO_VEC }, basis: '缺少生效标准基线/待评测' };
}

export interface LineBuildPreview {
  ok: boolean;
  errors: string[];
  insufficientReasons: string[];
  clusterId: string;
  recipeVersionId: string;
  groupIds: string[];
  target: number;
  role: '混合' | 'P' | 'D';
  selectedNodes: NodeBrief[];
  cards: number;
  cardHoursPerHour: number;
  hourlyRent: number;
  unitCapacity: Vec;
  baselineText: string;
  standardCapacity: Vec;
  effectiveAfterAccept: Vec;
  capacityNote: string;
  autoSelect: boolean;
}

export function buildLinePreview(
  state: V4State,
  params: { clusterId: string; recipeVersionId: string; groupIds: string[]; target: number; nodeIds?: string[]; role?: '混合' | 'P' | 'D' },
): LineBuildPreview {
  const errors: string[] = [];
  const insufficientReasons: string[] = [];
  const cluster = state.clusters.find((c) => c.id === params.clusterId || c.code === params.clusterId) || null;
  const recipe = state.recipes.find((r) => r.id === params.recipeVersionId || r.code === params.recipeVersionId) || null;
  const groups = state.groups.filter((g) => params.groupIds.includes(g.id) || params.groupIds.includes(g.code));
  const target = Number.isFinite(params.target) ? Math.trunc(params.target) : 0;
  const role = params.role || '混合';
  const topology = recipe?.instanceSpec.topology || '混合';
  if (!cluster) errors.push('请选择集群');
  if (!recipe) errors.push('请选择配方');
  if (target < 1) errors.push('目标实例数必须为正整数');
  if (params.groupIds.length === 0) errors.push('至少选择一个资源组');
  let unit: Vec = { ...ZERO_VEC };
  let baselineText = '';
  if (recipe) {
    if (cluster && recipe.nodeModel !== cluster.nodeModel) errors.push(`配方机型 ${recipe.nodeModel} 与集群机型 ${cluster.nodeModel} 不一致`);
    if (recipe.status !== '已发布') errors.push(`配方未发布（当前：${recipe.status}）`);
    const img = state.images.find((i) => i.id === recipe.imageId);
    if (img && img.status !== '已启用') errors.push(`推理镜像未启用：${img.tag}`);
    const uc = unitCapacityForRecipe(state, recipe);
    unit = uc.unit;
    baselineText = uc.basis;
    if (vIsZero(unit)) errors.push('缺少生效的标准基线（需先发布 QA 标准基线；待评测点不能投产）');
    if (topology !== '分离' && role !== '混合') errors.push('混合配方仅支持混合角色');
    if (topology === '分离' && role === '混合') errors.push('分离配方需按 P / D 角色部署');
  }
  groups.forEach((g) => {
    if (cluster && g.clusterId !== cluster.id) errors.push(`资源组 ${g.code} 不属于所选集群`);
    if (!g.allowedRoles.includes(role)) errors.push(`资源组 ${g.code} 不允许角色 ${role}`);
  });
  let selected: ComputeNode[] = [];
  if (cluster && recipe && target >= 1) {
    if (params.nodeIds && params.nodeIds.length > 0) {
      if (params.nodeIds.length !== target) errors.push(`已选 ${params.nodeIds.length} 台节点，与目标实例数 ${target} 不一致（整机独占）`);
      for (const nid of params.nodeIds) {
        const n = state.nodes.find((x) => x.id === nid || x.code === nid);
        if (!n) {
          errors.push(`节点不存在：${nid}`);
          continue;
        }
        if (n.clusterId !== cluster.id) errors.push(`节点 ${n.code} 不属于集群 ${cluster.code}`);
        else if (n.nodeModel !== cluster.nodeModel) errors.push(`节点 ${n.code} 机型不符`);
        else if (n.usage !== '空闲' || n.health !== '健康' || n.takeoverStatus !== '已接管') insufficientReasons.push(`节点 ${n.code} 不可用（${n.usage}/${n.health}/${n.takeoverStatus}）`);
        else if (!n.groupId || !params.groupIds.includes(n.groupId)) insufficientReasons.push(`节点 ${n.code} 未在允许的资源组内`);
        else if (occupiedNow(state, n.id)) insufficientReasons.push(`节点 ${n.code} 已被其他占用`);
        else selected.push(n);
      }
    } else {
      const free = idleCandidateNodesForBuild(state, cluster.id, cluster.nodeModel, params.groupIds, state.factory?.id, recipe?.id, role);
      if (free.length < target) {
        const already = state.productionLines.flatMap((l) => l.nodeIds);
        const others = state.nodes.filter((n) => n.clusterId === cluster.id && n.nodeModel === cluster.nodeModel && !free.some((f) => f.id === n.id) && !already.includes(n.id));
        insufficientReasons.push(
          `空闲整机不足：需要 ${target} 台 ${cluster.nodeModel}，可用 ${free.length} 台` +
            (others.length > 0 ? `；${others.map((n) => `${n.code}(${n.usage}/${n.health}/${n.org})`).join('、')} 不可选（未分组/未接管/占用/故障）` : '') +
            '；需先释放资源或线下补充节点',
        );
      }
      selected = free.slice(0, target);
    }
  }
  const chosen = selected.slice(0, target);
  const cards = chosen.reduce((a, n) => a + n.cards, 0);
  const hourlyRent = chosen.reduce((a, n) => a + n.hourlyPrice, 0);
  const standard = vScale(unit, target);
  const ok = errors.length === 0 && insufficientReasons.length === 0 && chosen.length === target;
  return {
    ok,
    errors,
    insufficientReasons,
    clusterId: cluster?.id || params.clusterId,
    recipeVersionId: recipe?.id || params.recipeVersionId,
    groupIds: groups.map((g) => g.id),
    target,
    role,
    selectedNodes: chosen.map(nodeBrief),
    cards,
    cardHoursPerHour: cards,
    hourlyRent,
    unitCapacity: unit,
    baselineText,
    standardCapacity: standard,
    effectiveAfterAccept: standard,
    capacityNote: '新建生产线在关联产品线前不贡献产品线有效产能；部署后需完成预热与联验才计有效产能',
    autoSelect: !(params.nodeIds && params.nodeIds.length > 0),
  };
}

export interface GapImpact {
  blocked: boolean;
  window?: string;
  beforeGap?: Vec;
  afterGap?: Vec;
  delta?: Vec;
  affectedCustomers: string[];
  note: string;
}

function horizonEndMs(state: V4State): number {
  const now = parseTime(state.clock);
  let end = Math.max(now + 24 * HOUR_MS, now + HOUR_MS);
  state.reservations.forEach((r) => {
    if (r.status === '已释放' || r.status === '已取消') return;
    const e = parseTime(r.endIso);
    if (e > now && e > end) end = e;
  });
  state.demands.forEach((d) => {
    if (d.mode !== 'guaranteed' || d.status === '已取消' || d.status === '已失效') return;
    const e = parseTime(d.endIso);
    if (e > now && e > end) end = e;
  });
  return Math.min(end, now + 30 * 24 * HOUR_MS);
}

/** 变更计划前逐窗复算已确认保障：任何窗口新增/扩大已确认缺口则阻止。 */
function gapImpactAfter(state: V4State, plId: string, mutate: (clone: V4State) => void): GapImpact {
  const pl = findProductLine(state, plId);
  const plKey = pl ? pl.id : plId;
  const from = state.clock;
  const to = toBeijingIso(horizonEndMs(state));
  const afterState = cloneStateForCheck(state);
  mutate(afterState);
  const afterWindows = productLineLedger(afterState, plKey, from, to);
  const customerIds = new Set<string>();
  let blocked = false;
  let worst: { window?: string; beforeGap?: Vec; afterGap?: Vec; delta?: Vec } = {};
  let worstDelta = 0;
  for (const w of afterWindows) {
    const before = checkReservationsAtWindow(state, plKey, w.startIso, w.endIso, null);
    const after = checkReservationsAtWindow(afterState, plKey, w.startIso, w.endIso, null);
    if (vecGt(after.gap, before.gap)) {
      blocked = true;
      const delta = vSubClampZero(after.gap, before.gap);
      if (vecSum(delta) > worstDelta) {
        worstDelta = vecSum(delta);
        worst = { window: `${fmtIsoShort(w.startIso)}–${fmtIsoShort(w.endIso)}`, beforeGap: before.gap, afterGap: after.gap, delta };
      }
      reservationsOverlapping(state, plKey, w.startIso, w.endIso).forEach((r) => customerIds.add(r.customerId));
      reservationsOverlapping(afterState, plKey, w.startIso, w.endIso).forEach((r) => customerIds.add(r.customerId));
    }
  }
  return {
    blocked,
    window: worst.window,
    beforeGap: worst.beforeGap,
    afterGap: worst.afterGap,
    delta: worst.delta,
    affectedCustomers: Array.from(customerIds),
    note: blocked
      ? `会在 ${worst.window} 新增/扩大已确认保障缺口（${fmtVec(worst.beforeGap || ZERO_VEC)} → ${fmtVec(worst.afterGap || ZERO_VEC)}），受影响客户 ${Array.from(customerIds).map((id) => findCustomer(state, id)?.code || id).join('、')}；请先补充供给或显式调整/释放保障`
      : '逐窗复算已确认保障：不新增、不扩大已确认缺口',
  };
}

export interface LineActionPreview {
  ok: boolean;
  action: string;
  lineId: string;
  errors: string[];
  warnings: string[];
  insufficientReasons: string[];
  nodes: NodeBrief[];
  cards: number;
  hourlyRentDelta: number;
  hourlyRentAfter: number;
  effectiveBefore: Vec;
  effectiveAfter: Vec;
  standardBefore: Vec;
  standardAfter: Vec;
  capacityDelta: Vec;
  guaranteeImpact: GapImpact;
  notes: string[];
}

function boundProductLineOf(state: V4State, line: ProductionLine): ProductLine | null {
  const b = state.lineBindings.find((x) => x.status === 'active' && x.productionLineId === line.id && (!x.effectiveTo || parseTime(x.effectiveTo) > parseTime(state.clock)));
  if (b) return findProductLine(state, b.productLineId);
  if (line.productLineId) return findProductLine(state, line.productLineId);
  return null;
}

function lineHourlyRent(state: V4State, line: ProductionLine, extraNodeIds: string[] = []): number {
  return [...line.nodeIds, ...extraNodeIds].reduce((a, nid) => a + (state.nodes.find((n) => n.id === nid)?.hourlyPrice || 0), 0);
}

export function previewLineAction(
  state: V4State,
  lineId: string,
  action: 'expand' | 'shrink' | 'pause' | 'resume' | 'release' | 'archive' | 'reject',
  params?: { nodeId?: string; nodeIds?: string[]; units?: number; role?: '混合' | 'P' | 'D'; reason?: string },
): LineActionPreview {
  const line = findLine(state, lineId);
  const zero: LineActionPreview = {
    ok: false,
    action,
    lineId,
    errors: [],
    warnings: [],
    insufficientReasons: [],
    nodes: [],
    cards: 0,
    hourlyRentDelta: 0,
    hourlyRentAfter: 0,
    effectiveBefore: { ...ZERO_VEC },
    effectiveAfter: { ...ZERO_VEC },
    standardBefore: { ...ZERO_VEC },
    standardAfter: { ...ZERO_VEC },
    capacityDelta: { ...ZERO_VEC },
    guaranteeImpact: { blocked: false, affectedCustomers: [], note: '未变更' },
    notes: [],
  };
  if (!line) return { ...zero, errors: [`生产线不存在：${lineId}`] };
  const detBefore = lineCapacityDetailAt(state, line, state.clock);
  const rentBefore = lineHourlyRent(state, line);
  const errors: string[] = [];
  const warnings: string[] = [];
  const insufficient: string[] = [];
  const notes: string[] = [];
  let nodes: ComputeNode[] = [];
  let effectiveAfter: Vec = detBefore.effective;
  let standardAfter: Vec = detBefore.standard;
  let hourlyRentAfter = rentBefore;
  let guaranteeImpact: GapImpact = { blocked: false, affectedCustomers: [], note: '未变更' };
  const pl = boundProductLineOf(state, line);
  const plId = pl?.id || '';
  const unit = line.unitCapacity;
  const pending = line.pendingScale || 0;
  if (action === 'expand') {
    if (line.status !== '生产中') errors.push(`生产线当前状态不可扩容：${line.status}`);
    if (pending > 0) errors.push('生产线正在预热联验中，请先完成联验或回收增量');
    const units = Math.max(1, Math.trunc(params?.units || 1));
    const wantNodeIds = params?.nodeIds || (params?.nodeId ? [params.nodeId] : []);
    if (wantNodeIds.length > 0) {
      if (wantNodeIds.length !== units) errors.push(`已选 ${wantNodeIds.length} 台节点与扩容量 ${units} 不一致（整机独占）`);
      for (const nid of wantNodeIds) {
        const n = state.nodes.find((x) => x.id === nid || x.code === nid);
        if (!n) {
          errors.push(`节点不存在：${nid}`);
          continue;
        }
        if (!pl || !pl.id) {
          // 未绑定产品线也可扩容，但需满足产线约束
        }
        if (n.nodeModel !== line.nodeModel) errors.push(`节点 ${n.code} 机型不符：需要 ${line.nodeModel}`);
        else if (n.clusterId !== line.clusterId) errors.push(`节点 ${n.code} 不在同一集群`);
        else if (!n.groupId) insufficient.push(`节点 ${n.code} 未分组，不可调度`);
        else if (!line.groupIds.includes(n.groupId)) insufficient.push(`节点 ${n.code} 所属资源组不在生产线允许范围内`);
        else if (n.usage !== '空闲' || n.health !== '健康' || n.takeoverStatus !== '已接管' || occupiedNow(state, n.id) || line.nodeIds.includes(n.id)) {
          insufficient.push(`节点 ${n.code} 非空闲健康整机（${n.usage}/${n.health}/${n.takeoverStatus}），不能占用`);
        } else nodes.push(n);
      }
    } else {
      const free = freeNodesForLine(state, line);
      if (free.length < units) {
        insufficient.push(`无可用空闲节点：需要 ${units} 台 ${line.nodeModel}（同集群 ${line.clusterId} / 同组 ${line.groupIds.join('、')} / 空闲健康已接管整机），当前可用 ${free.length} 台`);
      }
      nodes = free.slice(0, units);
    }
    const add = vScale(unit, nodes.length || 0);
    effectiveAfter = vAdd(detBefore.effective, add);
    standardAfter = vAdd(detBefore.standard, add);
    hourlyRentAfter = rentBefore + nodes.reduce((a, n) => a + n.hourlyPrice, 0);
    notes.push('扩容先占用空闲节点并进入预热：预热期间原有效产能保持不变，联验通过后才计入有效产能');
    if (plId) {
      guaranteeImpact = gapImpactAfter(state, plId, (c) => {
        const l = findLine(c, line.id);
        if (l) l.scale += nodes.length;
      });
      if (!guaranteeImpact.blocked) {
        guaranteeImpact.note = `扩容联验后：${pl?.code || plId} 有效产能 ${fmtVec(plCapacityAt(state, plId, state.clock).effective)} → ${fmtVec(effectiveAfter)}；${guaranteeImpact.note}`;
      }
    }
  } else if (action === 'shrink') {
    if (line.status !== '生产中') errors.push(`生产线当前状态不可缩容：${line.status}`);
    if (pending > 0) errors.push('存在预热/待联验实例，请先完成联验或回收增量再缩容');
    const units = Math.max(1, Math.trunc(params?.units || 1));
    if (units > line.scale) errors.push(`缩容数量 ${units} 超过已验收规模 ${line.scale}`);
    const releaseIds = params?.nodeIds && params.nodeIds.length > 0 ? params.nodeIds : line.nodeIds.slice(Math.max(0, line.nodeIds.length - units));
    if (releaseIds.length !== units) errors.push(`缩容节点数 ${releaseIds.length} 与缩容规模 ${units} 不一致`);
    for (const nid of releaseIds) {
      const n = state.nodes.find((x) => x.id === nid);
      if (!n || !line.nodeIds.includes(nid)) errors.push(`节点 ${nid} 不属于该生产线`);
      else nodes.push(n);
    }
    const afterScale = Math.max(0, line.scale - units);
    effectiveAfter = vScale(unit, afterScale);
    standardAfter = vScale(unit, afterScale);
    hourlyRentAfter = rentBefore - nodes.reduce((a, n) => a + n.hourlyPrice, 0);
    notes.push('缩容先预览保障，不强制中断：需排空后释放；会新增/扩大已确认缺口时阻止');
    if (plId) {
      guaranteeImpact = gapImpactAfter(state, plId, (c) => {
        const l = findLine(c, line.id);
        if (!l) return;
        l.scale = afterScale;
        l.nodeIds = l.nodeIds.filter((id) => !releaseIds.includes(id));
      });
    }
  } else if (action === 'pause') {
    if (line.status !== '生产中') errors.push(`仅生产中生产线可暂停（当前：${line.status}）`);
    effectiveAfter = { ...ZERO_VEC };
    standardAfter = detBefore.standard;
    notes.push('暂停保留占用、有效产能归零、继续计租；恢复需复核节点/租期/配方并重新预热');
    if (plId) {
      guaranteeImpact = gapImpactAfter(state, plId, (c) => {
        const l = findLine(c, line.id);
        if (l) l.status = '已暂停';
      });
    }
  } else if (action === 'resume') {
    if (line.status !== '已暂停') errors.push(`仅已暂停生产线可恢复（当前：${line.status}）`);
    const missing = line.nodeIds.filter((nid) => {
      const n = state.nodes.find((x) => x.id === nid);
      return !n || n.health !== '健康' || (n.leaseEnd && parseTime(n.leaseEnd) <= parseTime(state.clock));
    });
    if (missing.length > 0) errors.push(`恢复复核失败：节点 ${missing.join('、')} 不存在/不健康/租期已到`);
    const recipe = state.recipes.find((r) => r.id === line.recipeVersionId);
    if (!recipe || recipe.status !== '已发布') errors.push('恢复复核失败：配方未发布或已停用');
    if (!recipe || unitCapacityForRecipe(state, recipe).baselineId == null) errors.push('恢复复核失败：缺少生效标准基线');
    effectiveAfter = { ...ZERO_VEC };
    standardAfter = detBefore.standard;
    notes.push('恢复先复核原节点、租期与配方，再重新预热并联验；预热期间有效产能为 0');
  } else if (action === 'release') {
    if (line.status !== '生产中' && line.status !== '已暂停') errors.push(`仅生产中/已暂停生产线可停产释放（当前：${line.status}）`);
    nodes = line.nodeIds.map((nid) => state.nodes.find((n) => n.id === nid)).filter((n): n is ComputeNode => !!n);
    effectiveAfter = { ...ZERO_VEC };
    standardAfter = { ...ZERO_VEC };
    hourlyRentAfter = 0;
    notes.push('停产释放：销毁实例、释放节点、保留配置；释放节点继续在租并改计闲置');
    if (plId) {
      guaranteeImpact = gapImpactAfter(state, plId, (c) => {
        const l = findLine(c, line.id);
        if (l) l.status = '已停产';
        c.lineBindings.forEach((b) => {
          if (b.status === 'active' && b.productionLineId === line.id) {
            b.status = 'ended';
            b.effectiveTo = state.clock;
            b.endedReason = '停产释放';
          }
        });
      });
    }
  } else if (action === 'archive') {
    if (line.status !== '已停产') errors.push('仅已停产生产线可归档（需先排空、解绑并释放）');
    if (state.lineBindings.some((b) => b.status === 'active' && b.productionLineId === line.id)) errors.push('存在有效产品线关联，需先解绑');
    if (occupiedNow(state, line.id)) errors.push('生产线仍有活动占用');
    for (const nid of line.nodeIds) {
      const n = state.nodes.find((x) => x.id === nid);
      if (n) nodes.push(n);
    }
    effectiveAfter = { ...ZERO_VEC };
    standardAfter = { ...ZERO_VEC };
    hourlyRentAfter = 0;
    notes.push('归档后只读保留配置与历史记录，禁止直接恢复');
  } else if (action === 'reject') {
    if (pending <= 0) errors.push('没有待联验/待回收的新增规模');
    const pendingNodeIds = line.nodeIds.slice(Math.max(0, line.nodeIds.length - pending));
    nodes = pendingNodeIds.map((nid) => state.nodes.find((n) => n.id === nid)).filter((n): n is ComputeNode => !!n);
    notes.push('预热/联验失败只回收本次新增占用并保留诊断，原有实例继续运行');
  }
  const ok = errors.length === 0 && insufficient.length === 0 && !guaranteeImpact.blocked;
  return {
    ok,
    action,
    lineId,
    errors,
    warnings: [...warnings, ...(guaranteeImpact.blocked ? [guaranteeImpact.note] : [])],
    insufficientReasons: insufficient,
    nodes: nodes.map(nodeBrief),
    cards: nodes.reduce((a, n) => a + n.cards, 0),
    hourlyRentDelta: hourlyRentAfter - rentBefore,
    hourlyRentAfter,
    effectiveBefore: detBefore.effective,
    effectiveAfter,
    standardBefore: detBefore.standard,
    standardAfter,
    capacityDelta: { in: effectiveAfter.in - detBefore.effective.in, out: effectiveAfter.out - detBefore.effective.out },
    guaranteeImpact,
    notes,
  };
}

/* ================================================================== */
/* 计算与视图：需求评估、扩产建议、产品线/产线/客户/台账                  */
/* ================================================================== */
import { activeReservationsAt, classifyNodeAt, costForWindow, ledgerAt } from './core';

export function suggestExpansion(state: V4State, plId: string, gap: Vec): ExpansionSuggestion | null {
  const pl = findProductLine(state, plId);
  const plKey = pl ? pl.id : plId;
  const bound = bindingsAt(state, plKey, state.clock);
  const candidates: ExpansionSuggestion[] = [];
  bound.forEach(({ line }) => {
    if (line.status !== '生产中' || line.health !== '健康') return;
    if ((line.pendingScale || 0) > 0) return;
    const free = freeNodesForLine(state, line);
    if (free.length === 0) return;
    const node = free[0];
    const add = cloneVec(line.unitCapacity);
    const resolves = add.in >= gap.in - 1e-9 && add.out >= gap.out - 1e-9;
    candidates.push({
      lineId: line.id,
      lineCode: line.code,
      nodeId: node.id,
      nodeCode: node.code,
      nodeModel: node.nodeModel,
      addCapacity: add,
      resolves,
      path: `/production/lines?productLine=${encodeURIComponent(plKey)}&line=${encodeURIComponent(line.id)}&expand=1&node=${encodeURIComponent(node.id)}`,
    });
  });
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => Number(b.resolves) - Number(a.resolves) || vecSum(b.addCapacity) - vecSum(a.addCapacity));
  return candidates[0];
}

export function demandEvalEntries(
  state: V4State,
  plId: string,
  demandId: string,
  detail: { resolved: boolean; worstGap: Vec },
  windows: Array<{ startIso: string; endIso: string }>,
): DemandEvalEntry[] {
  const entries: DemandEvalEntry[] = [];
  const from = windows[0]?.startIso;
  const to = windows[windows.length - 1]?.endIso;
  const ledgerPath = `/production/ledger?productLine=${encodeURIComponent(plId)}${from ? `&from=${encodeURIComponent(from)}` : ''}${to ? `&to=${encodeURIComponent(to)}` : ''}`;
  if (!detail.resolved) {
    const sug = suggestExpansion(state, plId, detail.worstGap);
    if (sug) {
      entries.push({
        kind: 'expand',
        label: `去扩产：${sug.lineCode} 增加节点 ${sug.nodeCode}（+${fmtVec(sug.addCapacity)} Token/s${sug.resolves ? '，可覆盖缺口' : '，仍可能不足'}）`,
        path: sug.path,
      });
    }
    entries.push({ kind: 'new_line', label: '新建生产线', path: `/production/lines?productLine=${encodeURIComponent(plId)}&new=1` });
    entries.push({ kind: 'ledger', label: '查看产能台账', path: ledgerPath });
    entries.push({ kind: 'reevaluate', label: '复评需求', demandId });
  } else {
    entries.push({ kind: 'confirm', label: '确认保障（已预留，网关未启用客户优先调度）', demandId });
    entries.push({ kind: 'ledger', label: '查看产能台账', path: ledgerPath });
  }
  return entries;
}

/** 针对单条需求（或表单草案）逐窗评估：有效产能、已保障、剩余、新增需求缺口、联合可行点、共享预算。 */
export function evaluateDemandAgainst(
  state: V4State,
  demand: Demand,
  requested: Vec,
  exclude?: { excludeIds?: Set<string>; excludeDemandId?: string },
  windowsOverride?: Array<{ startIso: string; endIso: string }>,
): DemandEvalDetail {
  const pl = findProductLine(state, demand.productLineId);
  const plKey = pl ? pl.id : demand.productLineId;
  const windows = windowsOverride || demandWindowList(state, demand);
  const plan = checkCapacityPlan(state, plKey, windows, requested, exclude);
  const suggested = plan.ok ? null : suggestExpansion(state, plKey, plan.worstGap);
  const entries = demandEvalEntries(state, plKey, demand.id, { resolved: plan.ok, worstGap: plan.worstGap }, windows);
  let reason: string;
  if (plan.ok) {
    reason = `全部 ${plan.windows.length} 个生效窗口满足：有效产能扣除已保障后剩余充足，联合可行点校验通过，可确认保障`;
  } else {
    reason = `${plan.reason}${suggested ? `；建议扩容 ${suggested.lineCode} 增加 ${suggested.nodeCode}（+${fmtVec(suggested.addCapacity)}）` : '；无可用空闲节点，可新建生产线'}`;
  }
  return {
    evaluatedAt: state.clock,
    demandId: demand.id,
    windows: plan.windows,
    earliestConflict: plan.earliestConflict,
    worstGap: plan.worstGap,
    worstWindow: plan.worstWindow,
    requested: cloneVec(requested),
    resolved: plan.ok,
    reason,
    jointOk: plan.windows.every((w) => w.jointOk),
    entries,
    suggested,
  };
}

function demandExcludeSet(state: V4State, demandId: string): Set<string> {
  return new Set(state.reservations.filter((r) => r.demandId === demandId && r.status !== '已释放' && r.status !== '已取消').map((r) => r.id));
}

function customerAuthOf(state: V4State, customerId: string): string[] {
  const ext = readProdExt(state);
  return ext.customerAuth?.[customerId] || ['*'];
}

export function isCustomerAuthorized(state: V4State, customerId: string, plId: string): boolean {
  const c = findCustomer(state, customerId);
  if (!c) return false;
  const auth = customerAuthOf(state, c.id);
  if (auth.includes('*')) return true;
  const pl = findProductLine(state, plId);
  return auth.includes(plId) || (pl ? auth.includes(pl.id) || auth.includes(pl.code) : false);
}

function effectiveScheduleText(state: V4State, demand: Demand): string {
  const wins = demandWindowList(state, demand);
  return wins.map((w) => `${fmtIsoShort(w.startIso)}–${fmtIsoShort(w.endIso)}`).join('、');
}

function pendingDemandsOverlapping(state: V4State, plId: string, startIso: string, endIso: string): Demand[] {
  const sMs = parseTime(startIso);
  const eMs = parseTime(endIso);
  return state.demands.filter((d) => {
    if (d.productLineId !== plId) return false;
    if (d.mode !== 'guaranteed') return false;
    if (!['待评估', '待满足', '可确认'].includes(d.status)) return false;
    return demandWindowList(state, d).some((w) => parseTime(w.startIso) < eMs && parseTime(w.endIso) > sMs);
  });
}

function sharedDemandsOverlapping(state: V4State, plId: string, startIso: string, endIso: string): Demand[] {
  const sMs = parseTime(startIso);
  const eMs = parseTime(endIso);
  return state.demands.filter((d) => {
    if (d.productLineId !== plId) return false;
    if (d.mode !== 'shared') return false;
    if (d.status === '已取消' || d.status === '已失效') return false;
    if (!d.evaluated && d.status === '草稿') return false;
    return demandWindowList(state, d).some((w) => parseTime(w.startIso) < eMs && parseTime(w.endIso) > sMs);
  });
}

function splitAtMidnight(startIso: string, endIso: string): Array<{ startIso: string; endIso: string }> {
  const out: Array<{ startIso: string; endIso: string }> = [];
  let cur = parseTime(startIso);
  const end = parseTime(endIso);
  let guard = 0;
  while (cur < end && guard < 2000) {
    const dateStr = beijingParts(cur).dateStr;
    const nextMid = dateStrToDayStartMs(dateStr) + 24 * HOUR_MS;
    const next = Math.min(end, nextMid);
    if (next <= cur) break;
    out.push({ startIso: toBeijingIso(cur), endIso: toBeijingIso(next) });
    cur = next;
    guard += 1;
  }
  return out;
}

export interface LedgerDetailWindow {
  startIso: string;
  endIso: string;
  productLineId: string;
  standard: Vec;
  effective: Vec;
  guaranteed: Vec;
  remaining: Vec;
  gap: Vec;
  pendingDemand: Vec;
  demandGap: Vec;
  sharedRef: Vec;
  realtimeRiskGap: Vec | null;
  realtimeNote: string;
  customers: LedgerCustomerRow[];
  pendingCustomers: Array<{ customerId: string; code: string; name: string; demandId: string; evaluated: Vec; status: string }>;
  lines: LedgerWindow['lines'];
  basis: { effective: string; guaranteed: string; pending: string; shared: string };
  risk: '正常' | '保障缺口' | '新增需求缺口' | '保障缺口 + 新增需求缺口';
  label: string;
}

export interface LedgerDetail {
  productLineId: string;
  productLine: ProductLine | null;
  fromIso: string;
  toIso: string;
  windows: LedgerDetailWindow[];
  summary: {
    atIso: string;
    effective: Vec;
    guaranteed: Vec;
    remaining: Vec;
    gap: Vec;
    pendingDemand: Vec;
    demandGap: Vec;
    sharedRef: Vec;
    realtimeRiskGap: Vec | null;
    realtimeNote: string;
  };
  minRemainingAt: { startIso: string; endIso: string; remaining: Vec } | null;
  maxGapAt: { startIso: string; endIso: string; gap: Vec } | null;
  maxDemandGapAt: { startIso: string; endIso: string; gap: Vec } | null;
  risks: Array<{ startIso: string; endIso: string; gap: Vec; demandGap: Vec; affectedCustomers: string[]; note: string }>;
  affectedCustomers: Array<{ customerId: string; code: string; name: string; guaranteed: Vec; window: string; reservationId: string }>;
  note: string;
}

export function ledgerDetail(state: V4State, productLineId: string, fromIso: string, toIso: string): LedgerDetail {
  const pl = findProductLine(state, productLineId);
  const plKey = pl ? pl.id : productLineId;
  const fromMs = parseTime(fromIso);
  const toMs = parseTime(toIso);
  const emptySummary = {
    atIso: toBeijingIso(fromMs),
    effective: { ...ZERO_VEC },
    guaranteed: { ...ZERO_VEC },
    remaining: { ...ZERO_VEC },
    gap: { ...ZERO_VEC },
    pendingDemand: { ...ZERO_VEC },
    demandGap: { ...ZERO_VEC },
    sharedRef: { ...ZERO_VEC },
    realtimeRiskGap: null,
    realtimeNote: '实时可持续产能 R 待评估（缺测/未建模）；实时风险缺口待评估',
  };
  if (!pl || toMs <= fromMs) {
    return {
      productLineId: plKey,
      productLine: pl,
      fromIso,
      toIso,
      windows: [],
      summary: emptySummary,
      minRemainingAt: null,
      maxGapAt: null,
      maxDemandGapAt: null,
      risks: [],
      affectedCustomers: [],
      note: !pl ? '产品线不存在' : '时间窗无效（需 from < to，左闭右开）',
    };
  }
  const raw = productLineLedger(state, pl.id, fromIso, toIso);
  const windows: LedgerDetailWindow[] = [];
  raw.forEach((row) => {
    splitAtMidnight(row.startIso, row.endIso).forEach((piece) => {
      const cap = plCapacityAt(state, pl.id, piece.startIso);
      const res = reservationsOverlapping(state, pl.id, piece.startIso, piece.endIso);
      let gVec: Vec = { ...ZERO_VEC };
      const customers: LedgerCustomerRow[] = res.map((r) => {
        gVec = vAdd(gVec, r.guaranteed);
        const c = findCustomer(state, r.customerId);
        return {
          customerId: r.customerId,
          code: c?.code || r.customerId,
          name: c?.name || r.customerId,
          guaranteed: cloneVec(r.guaranteed),
          reservationId: r.id,
          startIso: r.startIso,
          endIso: r.endIso,
        };
      });
      const remaining = vSubClampZero(cap.effective, gVec);
      const gap = vSubClampZero(gVec, cap.effective);
      const pend = pendingDemandsOverlapping(state, pl.id, piece.startIso, piece.endIso);
      let pVec: Vec = { ...ZERO_VEC };
      pend.forEach((d) => {
        pVec = vAdd(pVec, d.evaluated ?? d.requested);
      });
      const demandGap = vSubClampZero(pVec, remaining);
      const shared = sharedDemandsOverlapping(state, pl.id, piece.startIso, piece.endIso);
      let sharedRef: Vec = { ...ZERO_VEC };
      shared.forEach((d) => {
        sharedRef = vAdd(sharedRef, d.evaluated ?? d.requested);
      });
      const lineParts = cap.lines.map((l) => {
        const src = state.productionLines.find((x) => x.id === l.lineId);
        const detail = src ? lineCapacityDetailAt(state, src, piece.startIso) : null;
        const recipe = src ? state.recipes.find((r) => r.id === src.recipeVersionId) : null;
        const uc = recipe ? unitCapacityForRecipe(state, recipe) : null;
        return `${l.code} ${fmtVec(l.effective)}（${l.healthy ? '健康' : detail?.faulted ? '故障' : detail?.paused ? '暂停/停供' : '无效'}${uc?.baselineId ? `，${uc.baselineId} ${uc.method}` : ''}）`;
      });
      const basis = {
        effective: lineParts.length > 0 ? `${lineParts.join(' + ')} = ${fmtVec(cap.effective)}` : '无有效关联产线，有效产能 0',
        guaranteed: res.length > 0 ? res.map((r) => `${findCustomer(state, r.customerId)?.code || r.customerId} ${fmtVec(r.guaranteed)}（${r.id}）`).join(' + ') : '当前窗口无已确认保障',
        pending: pend.length > 0 ? `${pend.map((d) => `${findCustomer(state, d.customerId)?.code || d.customerId} ${fmtVec(d.evaluated ?? d.requested)}（${d.id}，${d.status}）`).join(' + ')}；剩余 ${fmtVec(remaining)}，新增缺口 max(D − 剩余, 0) = ${fmtVec(demandGap)}` : '无待满足保障需求',
        shared: shared.length > 0 ? `${shared.map((d) => `${findCustomer(state, d.customerId)?.code || d.customerId} ${fmtVec(d.evaluated ?? d.requested)}（${d.id}）`).join(' + ')}（仅参考，不扣减、不锁定）` : '无共享需求参考',
      };
      const pendingCustomers = pend.map((d) => {
        const c = findCustomer(state, d.customerId);
        return { customerId: d.customerId, code: c?.code || d.customerId, name: c?.name || d.customerId, demandId: d.id, evaluated: cloneVec(d.evaluated ?? d.requested), status: d.status };
      });
      const risk: LedgerDetailWindow['risk'] = !vIsZero(gap) && !vIsZero(demandGap)
        ? '保障缺口 + 新增需求缺口'
        : !vIsZero(gap)
          ? '保障缺口'
          : !vIsZero(demandGap)
            ? '新增需求缺口'
            : '正常';
      const hp = beijingParts(piece.startIso);
      const ht = beijingParts(piece.endIso);
      windows.push({
        startIso: piece.startIso,
        endIso: piece.endIso,
        productLineId: pl.id,
        standard: cap.standard,
        effective: cap.effective,
        guaranteed: gVec,
        remaining,
        gap,
        pendingDemand: pVec,
        demandGap,
        sharedRef,
        realtimeRiskGap: null,
        realtimeNote: '实时可持续产能 R 待评估（缺测/未建模）；实时风险缺口待评估',
        customers,
        pendingCustomers,
        lines: cap.lines,
        basis,
        risk,
        label: `[${hp.monthDay} ${hp.timeStr}, ${ht.monthDay} ${ht.timeStr})`,
      });
    });
  });
  const refWindow =
    windows.find((w) => parseTime(w.startIso) <= parseTime(state.clock) && parseTime(state.clock) < parseTime(w.endIso)) || windows[0] || null;
  const summary = refWindow
    ? {
        atIso: refWindow.startIso,
        effective: refWindow.effective,
        guaranteed: refWindow.guaranteed,
        remaining: refWindow.remaining,
        gap: refWindow.gap,
        pendingDemand: refWindow.pendingDemand,
        demandGap: refWindow.demandGap,
        sharedRef: refWindow.sharedRef,
        realtimeRiskGap: null,
        realtimeNote: refWindow.realtimeNote,
      }
    : emptySummary;
  let minRemainingAt: LedgerDetail['minRemainingAt'] = null;
  let maxGapAt: LedgerDetail['maxGapAt'] = null;
  let maxDemandGapAt: LedgerDetail['maxDemandGapAt'] = null;
  windows.forEach((w) => {
    if (!minRemainingAt || vecSum(w.remaining) < vecSum(minRemainingAt.remaining)) minRemainingAt = { startIso: w.startIso, endIso: w.endIso, remaining: w.remaining };
    if (!maxGapAt || vecSum(w.gap) > vecSum(maxGapAt.gap)) maxGapAt = { startIso: w.startIso, endIso: w.endIso, gap: w.gap };
    if (!maxDemandGapAt || vecSum(w.demandGap) > vecSum(maxDemandGapAt.gap)) maxDemandGapAt = { startIso: w.startIso, endIso: w.endIso, gap: w.demandGap };
  });
  const risks = windows
    .filter((w) => !vIsZero(w.gap) || !vIsZero(w.demandGap))
    .map((w) => ({
      startIso: w.startIso,
      endIso: w.endIso,
      gap: w.gap,
      demandGap: w.demandGap,
      affectedCustomers: Array.from(new Set([...w.customers.map((c) => c.name), ...w.pendingCustomers.map((c) => c.name)])),
      note: !vIsZero(w.gap)
        ? `已保障 ${fmtVec(w.guaranteed)} > 有效产能 ${fmtVec(w.effective)}，保障缺口 ${fmtVec(w.gap)}（受影响客户：${w.customers.map((c) => c.name).join('、')}）`
        : `新增需求缺口 ${fmtVec(w.demandGap)}（待满足需求 ${fmtVec(w.pendingDemand)}，剩余 ${fmtVec(w.remaining)}）`,
    }));
  const affectedCustomers: LedgerDetail['affectedCustomers'] = [];
  windows.forEach((w) => {
    if (vIsZero(w.gap)) return;
    w.customers.forEach((c) => affectedCustomers.push({ customerId: c.customerId, code: c.code, name: c.name, guaranteed: c.guaranteed, window: w.label, reservationId: c.reservationId }));
  });
  return {
    productLineId: pl.id,
    productLine: pl,
    fromIso,
    toIso,
    windows,
    summary,
    minRemainingAt,
    maxGapAt,
    maxDemandGapAt,
    risks,
    affectedCustomers,
    note: '逐窗按左闭右开切分并跨午夜拆段；相邻窗口不重叠；不同时段速率不相加；未知与零分开（实时可持续产能 R 待评估）',
  };
}

export interface PlantLedgerRow {
  productLineId: string;
  code: string;
  name: string;
  lifecycle: ProductLine['status'];
  delivery: string;
  windowLabel: string;
  effective: Vec;
  guaranteed: Vec;
  remaining: Vec;
  gap: Vec;
  pendingDemand: Vec;
  demandGap: Vec;
  sharedRef: Vec;
  realtimeRiskGap: Vec | null;
}

export interface PlantLedgerOverview {
  fromIso: string;
  toIso: string;
  referenceWindow: { startIso: string; endIso: string } | null;
  rows: PlantLedgerRow[];
  totals: {
    effective: Vec;
    guaranteed: Vec;
    remaining: Vec;
    gap: Vec;
    demandGap: Vec;
    pendingDemand: Vec;
    sharedRef: Vec;
  };
  note: string;
}

export function plantLedgerOverview(state: V4State, fromIso: string, toIso: string): PlantLedgerOverview {
  const rows: PlantLedgerRow[] = [];
  let refWin: { startIso: string; endIso: string } | null = null;
  let effective: Vec = { ...ZERO_VEC };
  let guaranteed: Vec = { ...ZERO_VEC };
  let remaining: Vec = { ...ZERO_VEC };
  let gap: Vec = { ...ZERO_VEC };
  let demandGap: Vec = { ...ZERO_VEC };
  let pendingDemand: Vec = { ...ZERO_VEC };
  let sharedRef: Vec = { ...ZERO_VEC };
  state.productLines.forEach((pl) => {
    if (pl.status === '已停产' && state.reservations.every((r) => r.productLineId !== pl.id)) {
      // include stopped lines as zero row for transparency
    }
    const det = ledgerDetail(state, pl.id, fromIso, toIso);
    const s = det.summary;
    const win = det.windows.find((w) => parseTime(w.startIso) <= parseTime(state.clock) && parseTime(state.clock) < parseTime(w.endIso)) || det.windows[0];
    if (win && !refWin) refWin = { startIso: win.startIso, endIso: win.endIso };
    const delivery =
      pl.status === '已停产'
        ? '已停产'
        : pl.status === '待投产'
          ? '待投产'
          : s.effective.in > 0 || s.effective.out > 0
            ? !vIsZero(s.gap)
              ? '降级/保供风险'
              : '正常'
            : '不可用';
    rows.push({
      productLineId: pl.id,
      code: pl.code,
      name: pl.name,
      lifecycle: pl.status,
      delivery,
      windowLabel: win?.label || '—',
      effective: s.effective,
      guaranteed: s.guaranteed,
      remaining: s.remaining,
      gap: s.gap,
      pendingDemand: s.pendingDemand,
      demandGap: s.demandGap,
      sharedRef: s.sharedRef,
      realtimeRiskGap: null,
    });
    effective = vAdd(effective, s.effective);
    guaranteed = vAdd(guaranteed, s.guaranteed);
    remaining = vAdd(remaining, s.remaining);
    gap = vAdd(gap, s.gap);
    demandGap = vAdd(demandGap, s.demandGap);
    pendingDemand = vAdd(pendingDemand, s.pendingDemand);
    sharedRef = vAdd(sharedRef, s.sharedRef);
  });
  return {
    fromIso,
    toIso,
    referenceWindow: refWin,
    rows,
    totals: { effective, guaranteed, remaining, gap, demandGap, pendingDemand, sharedRef },
    note: '各产品线分别计算剩余 max(E−G,0) 与缺口 max(G−E,0) 后再汇总，不相互抵消',
  };
}

/* ---------------- 产品线视图 ---------------- */

export interface ProductLineLineRow {
  line: ProductionLine;
  binding: LineBinding | null;
  admission: AdmissionResult;
  counts: ReturnType<typeof lineRoleCounts>;
  standard: Vec;
  effective: Vec;
  faulted: boolean;
  paused: boolean;
  healthy: boolean;
}

function lineRoleCounts(state: V4State, line: ProductionLine): {
  target: number;
  deployed: number;
  running: number;
  healthy: number;
  abnormal: number;
  warming: number;
  pendingDeploy: number;
  pendingAcceptance: number;
} {
  const insts = state.instances.filter((i) => i.lineId === line.id && i.status !== '已停止');
  const running = insts.filter((i) => i.status === '运行中').length;
  const abnormal = insts.filter((i) => i.status === '异常').length;
  const warming = insts.filter((i) => i.status === '预热中' || i.status === '部署中').length;
  const healthy = line.status === '生产中' && line.health === '健康' ? running : 0;
  const target = line.targetScale ?? line.targetInstances ?? line.scale ?? 0;
  const deployed = line.deployedInstances ?? line.scale ?? 0;
  const pendingAcceptance = line.pendingScale || 0;
  return {
    target,
    deployed,
    running: line.status === '已停产' || line.status === '已归档' ? 0 : running,
    healthy,
    abnormal: line.status === '已停产' || line.status === '已归档' ? 0 : Math.max(abnormal, line.health === '故障' && running === 0 ? insts.length : 0),
    warming,
    pendingDeploy: Math.max(0, target - deployed),
    pendingAcceptance,
  };
}

export interface ProductLineView {
  productLine: ProductLine;
  lifecycle: ProductLine['status'];
  deliveryLabel: '待投产' | '正常' | '降级' | '不可用' | '已停产';
  healthLabel: '健康' | '降级' | '不可用' | '未知';
  lines: ProductLineLineRow[];
  healthyLineCount: number;
  boundLineCount: number;
  standard: Vec;
  effective: Vec;
  load: { inputRate: number | null; outputRate: number | null; utilization: number | null; bucketStart?: string };
  risk: { gap: Vec; demandGap: Vec; remaining: Vec; guaranteed: Vec; label: string; pendingDemand: Vec };
  policy: SchedulingPolicy | null;
  customers: Array<{ customerId: string; code: string; name: string; guaranteed: Vec; status: string; startIso: string; endIso: string }>;
  demands: string[];
  candidates: Array<{ line: ProductionLine; admission: AdmissionResult }>;
  bindingsHistory: LineBinding[];
  modelVersionLabel: string;
}

export function productLineView(state: V4State, idOrCode: string): ProductLineView | null {
  const pl = findProductLine(state, idOrCode);
  if (!pl) return null;
  const now = state.clock;
  const activeBindings = bindingsAt(state, pl.id, now);
  const lines: ProductLineLineRow[] = activeBindings.map(({ line, binding }) => {
    const det = lineCapacityDetailAt(state, line, now);
    const counts = lineRoleCounts(state, line);
    const healthy = line.status === '生产中' && line.health === '健康' && !det.faulted && !det.paused && !vIsZero(det.effective);
    return { line, binding, admission: admissionChecksFor(state, pl, line), counts, standard: det.standard, effective: det.effective, faulted: det.faulted, paused: det.paused, healthy };
  });
  const cap = plCapacityAt(state, pl.id, now);
  const healthyLineCount = lines.filter((l) => l.healthy).length;
  const boundLineCount = lines.length;
  let deliveryLabel: ProductLineView['deliveryLabel'];
  let healthLabel: ProductLineView['healthLabel'];
  if (pl.status === '已停产') {
    deliveryLabel = '已停产';
    healthLabel = '未知';
  } else if (pl.status === '待投产' || boundLineCount === 0) {
    deliveryLabel = '待投产';
    healthLabel = '未知';
  } else if (healthyLineCount === boundLineCount) {
    deliveryLabel = '正常';
    healthLabel = '健康';
  } else if (healthyLineCount > 0) {
    deliveryLabel = '降级';
    healthLabel = '降级';
  } else {
    deliveryLabel = '不可用';
    healthLabel = '不可用';
  }
  // 当前小时用量速率（负载）
  const realizedBuckets = state.usage.filter((u) => u.productLineId === pl.id && usageBucketCounted(state, u as typeof u & { live?: boolean }));
  const latestBucketStart = realizedBuckets.reduce((best, u) => (u.bucketStart > best ? u.bucketStart : best), '');
  const hStart = latestBucketStart || toBeijingIso(Math.floor(parseTime(now) / HOUR_MS) * HOUR_MS);
  const bucket = realizedBuckets.filter((u) => u.bucketStart === latestBucketStart);
  const loadInput = bucket.reduce((a, u) => a + (u.input || 0), 0) / 3600;
  const loadOutput = bucket.reduce((a, u) => a + (u.output || 0), 0) / 3600;
  const hasLoad = bucket.length > 0;
  const chk = checkReservationsAtWindow(state, pl.id, now, addHours(now, 1), null);
  const pend = pendingDemandsOverlapping(state, pl.id, now, addHours(now, 1));
  let pVec: Vec = { ...ZERO_VEC };
  pend.forEach((d) => {
    pVec = vAdd(pVec, d.evaluated ?? d.requested);
  });
  const riskGap = chk.gap;
  const riskDemandGap = vSubClampZero(pVec, chk.remaining);
  const riskLabel = !vIsZero(riskGap) ? '保供风险' : !vIsZero(riskDemandGap) ? '需求缺口' : '正常';
  const policies = state.policies.filter((p) => p.productLineId === pl.id && p.status === '生效').sort((a, b) => b.version - a.version);
  const resNow = activeReservationsAt(state, pl.id, now);
  const upcoming = state.reservations.filter((r) => r.productLineId === pl.id && r.status !== '已释放' && r.status !== '已取消' && parseTime(r.endIso) > parseTime(now));
  const custMap = new Map<string, { customerId: string; code: string; name: string; guaranteed: Vec; status: string; startIso: string; endIso: string }>();
  upcoming.forEach((r) => {
    const c = findCustomer(state, r.customerId);
    const key = r.customerId + r.id;
    if (!custMap.has(key)) {
      custMap.set(key, {
        customerId: r.customerId,
        code: c?.code || r.customerId,
        name: c?.name || r.customerId,
        guaranteed: cloneVec(r.guaranteed),
        status: reservationStatusAt(r, now),
        startIso: r.startIso,
        endIso: r.endIso,
      });
    }
  });
  void resNow;
  const mv = state.modelVersions.find((v) => v.id === pl.modelVersionId);
  const model = mv ? state.models.find((m) => m.id === mv.modelId) : null;
  return {
    productLine: pl,
    lifecycle: pl.status,
    deliveryLabel,
    healthLabel,
    lines,
    healthyLineCount,
    boundLineCount,
    standard: cap.standard,
    effective: cap.effective,
    load: {
      inputRate: hasLoad ? loadInput : null,
      outputRate: hasLoad ? loadOutput : null,
      utilization: hasLoad && cap.effective.in > 0 ? loadInput / cap.effective.in : null,
      bucketStart: hasLoad ? hStart : undefined,
    },
    risk: { gap: riskGap, demandGap: riskDemandGap, remaining: chk.remaining, guaranteed: chk.guaranteed, label: riskLabel, pendingDemand: pVec },
    policy: policies[0] || null,
    customers: Array.from(custMap.values()),
    demands: state.demands.filter((d) => d.productLineId === pl.id).map((d) => d.id),
    candidates: state.productionLines
      .filter((l) => l.status !== '已归档')
      .filter((l) => !activeBindings.some((b) => b.line.id === l.id))
      .map((line) => ({ line, admission: admissionChecksFor(state, pl, line) })),
    bindingsHistory: state.lineBindings.filter((b) => b.productLineId === pl.id),
    modelVersionLabel: mv ? `${mv.version}${model ? ` · ${model.name}` : ''}` : pl.modelVersionId,
  };
}

/* ---------------- 生产线视图 ---------------- */

export interface DeploymentHistoryView {
  deployments: DeploymentEntry[];
  currentVersion: string;
  entries: Array<{ version: string; at: string; reason: string; nodeIds: string[]; instanceIds: string[]; status: '当前' | '历史' }>;
}

export function deploymentHistoryOf(state: V4State, line: ProductionLine): DeploymentHistoryView {
  const ext = readProdExt(state).lineExt?.[line.id];
  const insts = state.instances.filter((i) => i.lineId === line.id && i.status !== '已停止');
  const versions = new Map<string, { version: string; at: string; reason: string; nodeIds: string[]; instanceIds: string[] }>();
  ext?.deployments?.forEach((d) => {
    versions.set(d.version, { version: d.version, at: d.at, reason: d.reason, nodeIds: [...d.nodeIds], instanceIds: d.instanceIds ? [...d.instanceIds] : [] });
  });
  insts.forEach((i) => {
    const v = i.deploymentVersion || 'v1';
    if (!versions.has(v)) {
      versions.set(v, {
        version: v,
        at: i.readyAt || line.createdAt,
        reason: '初始部署',
        nodeIds: [i.nodeId],
        instanceIds: [i.id],
      });
    } else {
      const cur = versions.get(v)!;
      if (!cur.nodeIds.includes(i.nodeId)) cur.nodeIds.push(i.nodeId);
      if (!cur.instanceIds.includes(i.id)) cur.instanceIds.push(i.id);
    }
  });
  if (versions.size === 0) versions.set('v1', { version: 'v1', at: line.createdAt, reason: '初始部署（无运行实例）', nodeIds: [...line.nodeIds], instanceIds: [] });
  const sorted = Array.from(versions.values()).sort((a, b) => {
    const na = parseInt(a.version.replace(/\D/g, ''), 10) || 0;
    const nb = parseInt(b.version.replace(/\D/g, ''), 10) || 0;
    return na - nb;
  });
  const currentVersion = sorted[sorted.length - 1]?.version || 'v1';
  const entries = sorted.map((d) => ({
    ...d,
    status: d.version === currentVersion ? ('当前' as const) : ('历史' as const),
  }));
  return { deployments: ext?.deployments || [], currentVersion, entries };
}

export interface LineCostView {
  production: number;
  fault: number;
  idle: number;
  maintenance: number;
  qa: number;
  total: number;
  cardHours: number;
  cardHoursProduction: number;
  windowStart: string;
  windowEnd: string;
  hourlyRent: number;
  note: string;
}

export function lineCostOf(state: V4State, line: ProductionLine): LineCostView {
  const start = state.clock;
  const end = addHours(start, 1);
  const cost = costForWindow(state, start, end);
  const fil = cost.segments.filter((seg) => {
    const mid = (parseTime(seg.startIso) + parseTime(seg.endIso)) / 2;
    const occ = state.occupancies.find((o) => o.nodeId === seg.nodeId && parseTime(o.startedAt) <= mid && (!o.endedAt || mid < parseTime(o.endedAt)));
    if (occ) return occ.lineId === line.id;
    if (line.nodeIds.includes(seg.nodeId) && !['已停产', '已归档'].includes(line.status)) return true;
    return false;
  });
  const sum = (cat: string) => fil.filter((s) => s.category === cat).reduce((a, s) => a + s.amount, 0);
  const ch = (cat: string) => fil.filter((s) => s.category === cat).reduce((a, s) => a + s.cards * s.hours, 0);
  return {
    production: sum('production'),
    fault: sum('fault'),
    idle: sum('idle'),
    maintenance: sum('maintenance'),
    qa: sum('qa'),
    total: fil.reduce((a, s) => a + s.amount, 0),
    cardHours: fil.reduce((a, s) => a + s.cards * s.hours, 0),
    cardHoursProduction: ch('production'),
    windowStart: start,
    windowEnd: end,
    hourlyRent: lineHourlyRent(state, line),
    note: '按节点在租卡时归集：暂停保留占用仍计生产成本；故障按故障类别；释放后改计闲置',
  };
}

export interface ProductionLineView {
  line: ProductionLine;
  cluster: { id: string; code: string; name: string; nodeModel: string; status: string; health: string } | null;
  groups: Array<{ id: string; code: string; name: string; allowedRoles: string[] }>;
  recipe: RecipeVersion | null;
  productLine: ProductLine | null;
  binding: LineBinding | null;
  counts: ReturnType<typeof lineRoleCounts>;
  roleDetail: { topology: '混合' | '分离'; p?: { target: number; accepted: number; pending: number }; d?: { target: number; accepted: number; pending: number }; transportLimit?: number } | null;
  standard: Vec;
  effective: Vec;
  faulted: boolean;
  paused: boolean;
  derivedHealth: { label: '健康' | '降级' | '故障' | '待验收' | '已暂停' | '已停产' | '已归档'; tone: 'green' | 'amber' | 'red' | 'blue' | 'gray' };
  nodes: NodeBrief[];
  instances: Array<Instance & { roleLabel: string; nodeCode: string }>;
  deployment: DeploymentHistoryView;
  diagnostics: LineDiagnostic[];
  cost: LineCostView;
  canExpand: boolean;
  canShrink: boolean;
  canPause: boolean;
  canResume: boolean;
  canRelease: boolean;
  canArchive: boolean;
  canValidate: boolean;
  failureReason?: string;
  prePauseStatus?: string;
  archivedAt?: string;
  updatableNotes: string[];
}

export function productionLineView(state: V4State, idOrCode: string): ProductionLineView | null {
  const line = findLine(state, idOrCode);
  if (!line) return null;
  const det = lineCapacityDetailAt(state, line, state.clock);
  const ext = readProdExt(state).lineExt?.[line.id];
  const cluster = state.clusters.find((c) => c.id === line.clusterId);
  const groups = state.groups.filter((g) => line.groupIds.includes(g.id));
  const recipe = state.recipes.find((r) => r.id === line.recipeVersionId) || null;
  const pl = boundProductLineOf(state, line);
  const binding = state.lineBindings.find((b) => b.status === 'active' && b.productionLineId === line.id && (!b.effectiveTo || parseTime(b.effectiveTo) > parseTime(state.clock))) || null;
  const counts = lineRoleCounts(state, line);
  const instances = state.instances
    .filter((i) => i.lineId === line.id && i.status !== '已停止')
    .map((i) => ({
      ...i,
      nodeCode: state.nodes.find((n) => n.id === i.nodeId)?.code || i.nodeId,
      roleLabel: i.role === '混合' ? '混合' : `阶段 ${i.role}`,
    }));
  let derivedHealth: ProductionLineView['derivedHealth'];
  if (line.status === '已归档') derivedHealth = { label: '已归档', tone: 'gray' };
  else if (line.status === '已停产') derivedHealth = { label: '已停产', tone: 'gray' };
  else if (line.status === '已暂停') derivedHealth = { label: '已暂停', tone: 'amber' };
  else if (line.status === '预热中' || line.status === '部署中' || line.status === '待部署') derivedHealth = { label: '待验收', tone: 'amber' };
  else if (line.health === '故障' || det.faulted) derivedHealth = { label: '故障', tone: 'red' };
  else if (vIsZero(det.effective) || line.health !== '健康') derivedHealth = { label: '降级', tone: 'amber' };
  else derivedHealth = { label: '健康', tone: 'green' };
  const roleDetail = ext?.roles
    ? {
        topology: '分离' as const,
        p: { target: ext.roles.pTarget, accepted: ext.roles.pScale, pending: ext.roles.pPending },
        d: { target: ext.roles.dTarget, accepted: ext.roles.dScale, pending: ext.roles.dPending },
        transportLimit: ext.roles.transportLimit,
      }
    : recipe?.instanceSpec.topology === '分离'
      ? { topology: '分离' as const }
      : { topology: '混合' as const };
  const diagnostics: LineDiagnostic[] = [];
  if (line.status !== '已停产' && line.status !== '已归档') {
    diagnostics.push({ at: line.createdAt, step: '建线部署', status: '成功', message: `节点 ${line.nodeIds.slice(0, line.scale).join('、') || '—'}，集群 ${cluster?.code || line.clusterId}` });
    if ((line.pendingScale || 0) > 0) {
      diagnostics.push({ at: line.updatedAt, step: '预热/联验', status: '进行中', message: `新增 ${line.pendingScale} 台预热中，未通过联验前不贡献有效产能` });
    } else if (line.scale > 0) {
      diagnostics.push({ at: line.updatedAt, step: '预热/联验', status: '成功', message: `已验收规模 ${line.scale} 台，单位产能 ${fmtVec(line.unitCapacity)}` });
    }
  }
  (ext?.diagnostics || []).forEach((d) => diagnostics.push(d));
  return {
    line,
    cluster: cluster ? { id: cluster.id, code: cluster.code, name: cluster.name, nodeModel: cluster.nodeModel, status: cluster.status, health: cluster.health } : null,
    groups: groups.map((g) => ({ id: g.id, code: g.code, name: g.name, allowedRoles: g.allowedRoles })),
    recipe,
    productLine: pl,
    binding,
    counts,
    roleDetail,
    standard: det.standard,
    effective: det.effective,
    faulted: det.faulted,
    paused: det.paused,
    derivedHealth,
    nodes: line.nodeIds.map((nid) => state.nodes.find((n) => n.id === nid)).filter((n): n is ComputeNode => !!n).map(nodeBrief),
    instances,
    deployment: deploymentHistoryOf(state, line),
    diagnostics,
    cost: lineCostOf(state, line),
    canExpand: line.status === '生产中' && (line.pendingScale || 0) === 0,
    canShrink: line.status === '生产中' && (line.pendingScale || 0) === 0 && line.scale > 0,
    canPause: line.status === '生产中',
    canResume: line.status === '已暂停',
    canRelease: line.status === '生产中' || line.status === '已暂停',
    canArchive: line.status === '已停产',
    canValidate: line.status === '预热中' || (line.status === '生产中' && (line.pendingScale || 0) > 0),
    failureReason: ext?.failureReason,
    prePauseStatus: ext?.prePauseStatus,
    archivedAt: ext?.archivedAt,
    updatableNotes: [],
  };
}

/* ---------------- 客户视图 ---------------- */

export interface ReservationView extends Reservation {
  derivedStatus: Reservation['status'];
  customerCode: string;
  customerName: string;
  productLineCode: string;
  productLineName: string;
  canChange: boolean;
  canRelease: boolean;
  releasedFromIso?: string;
  changeCount: number;
}

export function reservationViewsOf(state: V4State, filter?: { customerId?: string; productLineId?: string; demandId?: string }): ReservationView[] {
  const ext = readProdExt(state);
  return state.reservations
    .filter((r) => (!filter?.customerId || r.customerId === filter.customerId || findCustomer(state, filter.customerId)?.id === r.customerId))
    .filter((r) => !filter?.productLineId || r.productLineId === findProductLine(state, filter.productLineId)?.id || r.productLineId === filter.productLineId)
    .filter((r) => !filter?.demandId || r.demandId === filter.demandId)
    .map((r) => {
      const c = findCustomer(state, r.customerId);
      const pl = findProductLine(state, r.productLineId);
      const rext = ext.reservationExt?.[r.id];
      let derived = reservationStatusAt(r, state.clock);
      if (
        rext?.release &&
        parseTime(state.clock) >= parseTime(rext.release.fromIso) &&
        parseTime(r.endIso) <= parseTime(rext.release.fromIso)
      ) {
        derived = rext.release.kind === 'cancel' ? '已取消' : '已释放';
      }
      const future = parseTime(r.endIso) > parseTime(state.clock) && r.status !== '已释放' && r.status !== '已取消';
      return {
        ...r,
        derivedStatus: derived,
        customerCode: c?.code || r.customerId,
        customerName: c?.name || r.customerId,
        productLineCode: pl?.code || r.productLineId,
        productLineName: pl?.name || r.productLineId,
        canChange: future,
        canRelease: future,
        releasedFromIso: rext?.release?.fromIso,
        changeCount: rext?.changes?.length || 0,
      };
    });
}

export interface CustomerView {
  customer: Customer;
  demands: DemandView[];
  reservations: ReservationView[];
  activeFutureGuarantees: ReservationView[];
  stats: {
    requests: number;
    processed: number;
    input: number;
    hit: number;
    missInput: number;
    output: number;
    success: number;
    failed: number;
    timeout: number;
    interrupted: number;
    successRate: number | null;
    avgTtftMs: number | null;
    avgTpotMs: number | null;
  };
  quality: {
    successRate: number | null;
    timeoutRate: number | null;
    interruptedRate: number | null;
    avgTtftMs: number | null;
    avgTpotMs: number | null;
    samples: number;
  };
  authorizedProductLines: string[];
  dedupeConflict: Customer | null;
  blockedDisableReasons: string[];
}

export function customerViewOf(state: V4State, idOrCode: string): CustomerView | null {
  const c = findCustomer(state, idOrCode);
  if (!c) return null;
  const demands = state.demands.filter((d) => d.customerId === c.id).map((d) => demandViewOf(state, d.id)).filter((v): v is DemandView => !!v);
  const reservations = reservationViewsOf(state, { customerId: c.id });
  const upcoming = reservations.filter((r) => r.canRelease);
  const reqs = state.requests.filter((r) => r.customerId === c.id);
  const usages = state.usage.filter((u) => u.customerId === c.id && usageBucketCounted(state, u as typeof u & { live?: boolean }));
  const input = usages.reduce((a, u) => a + (u.input || 0), 0);
  const hit = usages.reduce((a, u) => a + (u.hit || 0), 0);
  const output = usages.reduce((a, u) => a + (u.output || 0), 0);
  const reqCount = usages.reduce((a, u) => a + (u.requests || 0), 0) || reqs.length;
  const success = usages.reduce((a, u) => a + (u.success || 0), 0) + reqs.filter((r) => r.status === '成功').length;
  const failed = usages.reduce((a, u) => a + (u.failed || 0), 0) + reqs.filter((r) => r.status === '失败').length;
  const timeout = usages.reduce((a, u) => a + (u.timeout || 0), 0) + reqs.filter((r) => r.status === '超时').length;
  const interrupted = usages.reduce((a, u) => a + (u.interrupted || 0), 0) + reqs.filter((r) => r.status === '中断').length;
  const latReqs = reqs.filter((r) => r.ttftMs != null || r.tpotMs != null);
  const ttftReqs = latReqs.filter((r) => r.ttftMs != null);
  const tpotReqs = latReqs.filter((r) => r.tpotMs != null);
  const avgTtft = ttftReqs.length > 0 ? ttftReqs.reduce((a, r) => a + (r.ttftMs || 0), 0) / ttftReqs.length : null;
  const avgTpot = tpotReqs.length > 0 ? tpotReqs.reduce((a, r) => a + (r.tpotMs || 0), 0) / tpotReqs.length : null;
  const denom = success + failed;
  const successRate = denom > 0 ? success / denom : null;
  const blockedDisableReasons: string[] = [];
  upcoming.forEach((r) => {
    blockedDisableReasons.push(`保障 ${r.id}（${r.productLineCode}，${fmtIsoShort(r.startIso)}–${fmtIsoShort(r.endIso)}，${fmtVec(r.guaranteed)}）`);
  });
  const dedupeConflict = state.customers.find((x) => x.id !== c.id && x.source === c.source && !!c.externalId && x.externalId === c.externalId) || null;
  return {
    customer: c,
    demands,
    reservations,
    activeFutureGuarantees: upcoming,
    stats: {
      requests: reqCount,
      processed: input + output,
      input,
      hit,
      missInput: Math.max(0, input - hit),
      output,
      success,
      failed,
      timeout,
      interrupted,
      successRate,
      avgTtftMs: avgTtft,
      avgTpotMs: avgTpot,
    },
    quality: {
      successRate,
      timeoutRate: reqCount > 0 ? timeout / reqCount : null,
      interruptedRate: reqCount > 0 ? interrupted / reqCount : null,
      avgTtftMs: avgTtft,
      avgTpotMs: avgTpot,
      samples: reqCount,
    },
    authorizedProductLines: customerAuthOf(state, c.id),
    dedupeConflict,
    blockedDisableReasons,
  };
}

/* ---------------- 需求视图与评估 ---------------- */

export interface DemandView {
  demand: Demand;
  ext: DemandExtEntry;
  customerCode: string;
  customerName: string;
  productLineCode: string;
  productLineName: string;
  modeLabel: string;
  displayStatus: string;
  statusKey: string;
  statusTone: 'gray' | 'amber' | 'blue' | 'green' | 'red';
  validation: DemandSpecValidation;
  windows: Array<{ startIso: string; endIso: string }>;
  detail: DemandEvalDetail | null;
  effectiveSchedule: string;
  riskFlag?: string | null;
  riskNote?: string;
  reservations: ReservationView[];
  canConfirm: boolean;
  canReevaluate: boolean;
  canChange: boolean;
  canCancel: boolean;
  changeHistory: Array<{ at: string; before: string; after: string; reason?: string }>;
  notice: string;
}

export function demandStatusInfo(state: V4State, d: Demand, ext: DemandExtEntry): { key: string; label: string; tone: DemandView['statusTone'] } {
  const wins = demandWindowList(state, d);
  const lastEnd = wins.length > 0 ? wins[wins.length - 1].endIso : d.endIso;
  if (d.mode === 'shared') {
    if (d.status === '已取消') return { key: '已取消', label: '已取消', tone: 'gray' };
    if (d.status === '已失效') return { key: '已失效', label: '已失效', tone: 'gray' };
    if (d.evaluation && (ext ? true : true) && d.status !== '草稿') return { key: '共享参考', label: '共享参考（不扣减、不锁定）', tone: 'blue' };
    if (d.evaluation && d.status === '草稿' && ext) return { key: '草稿', label: '草稿', tone: 'gray' };
    return { key: '草稿', label: '草稿', tone: 'gray' };
  }
  if (d.status === '草稿') return { key: '草稿', label: '草稿', tone: 'gray' };
  if (d.status === '待评估') return { key: '待评估', label: '待评估', tone: 'amber' };
  if (d.status === '待满足') return { key: '待满足', label: '待满足', tone: 'amber' };
  if (d.status === '可确认') return { key: '可确认', label: '可确认', tone: 'amber' };
  if (d.status === '已取消') return { key: '已取消', label: '已取消', tone: 'gray' };
  if (d.status === '已失效') return { key: '已失效', label: '已失效', tone: 'gray' };
  if (d.status === '已确认') {
    if (parseTime(lastEnd) <= parseTime(state.clock)) return { key: '已到期', label: '已到期', tone: 'gray' };
    if (parseTime(wins[0]?.startIso || d.startIso) > parseTime(state.clock)) return { key: '已确认', label: '已确认 · 未生效', tone: 'green' };
    return { key: '已确认', label: '已确认 · 生效中', tone: 'green' };
  }
  return { key: d.status, label: d.status, tone: 'gray' };
}

export function demandViewOf(state: V4State, id: string): DemandView | null {
  const d = findDemand(state, id);
  if (!d) return null;
  const ext = readProdExt(state).demandExt?.[d.id] || {};
  const c = findCustomer(state, d.customerId);
  const pl = findProductLine(state, d.productLineId);
  const status = demandStatusInfo(state, d, ext);
  const validation = validateDemandSpec(d.rawSpec);
  const windows = demandWindowList(state, d);
  const exclude = demandExcludeSet(state, d.id);
  let detail: DemandEvalDetail | null = null;
  if (d.status === '已确认') {
    // 已确认需求保留确认时的评估记录；风险另标，不改变状态
    detail = {
      evaluatedAt: d.evaluation?.evaluatedAt || d.updatedAt,
      demandId: d.id,
      windows: [],
      earliestConflict: null,
      worstGap: { ...ZERO_VEC },
      requested: cloneVec(d.evaluated ?? d.requested),
      resolved: true,
      reason: d.evaluation?.note || '已确认保障',
      jointOk: true,
      entries: [],
    };
    if (d.mode === 'guaranteed') {
      const chk = checkReservationsAtWindow(state, pl?.id || d.productLineId, state.clock, addHours(state.clock, 1), null);
      if (!chk.ok && !vIsZero(chk.gap)) {
        detail.windows = [
          {
            startIso: state.clock,
            endIso: addHours(state.clock, 1),
            effective: chk.effective,
            guaranteed: chk.guaranteed,
            remaining: chk.remaining,
            requested: cloneVec(d.evaluated ?? d.requested),
            gap: chk.gap,
            jointOk: chk.jointOk,
            note: '已确认保障在运行中出现保障缺口（故障/暂停等实时风险另标）',
          },
        ];
      }
    }
  } else if (d.status !== '草稿' && d.status !== '已取消' && d.status !== '已失效') {
    const requested = d.evaluated ?? (validation.ok ? ceilVec(validation.vec) : { ...ZERO_VEC });
    if (!vIsZero(requested) && pl) {
      if (d.mode === 'shared') {
        const chk = checkReservationsAtWindow(state, pl.id, windows[0]?.startIso || d.startIso, addHours(windows[0]?.startIso || d.startIso, 1), requested, { excludeDemandId: d.id });
        const remaining = chk.remaining;
        const refGap = vSubClampZero(requested, remaining);
        detail = {
          evaluatedAt: state.clock,
          demandId: d.id,
          windows: windows.map((w) => {
            const c2 = checkReservationsAtWindow(state, pl.id, w.startIso, w.endIso, requested, { excludeDemandId: d.id });
            return { startIso: w.startIso, endIso: w.endIso, effective: c2.effective, guaranteed: c2.guaranteed, remaining: c2.remaining, requested: cloneVec(requested), gap: vSubClampZero(requested, c2.remaining), jointOk: true, note: '共享需求只参与流量分析，不扣减、不锁定' };
          }),
          earliestConflict: null,
          worstGap: refGap,
          requested: cloneVec(requested),
          resolved: true,
          reason: `共享需求只参与流量分析，不扣减、不锁定；当前参考剩余 ${fmtVec(remaining)}，参考占用 ${fmtVec(requested)}${vIsZero(refGap) ? '' : `，参考超额 ${fmtVec(refGap)}（不影响预留）`}`,
          jointOk: true,
          entries: [{ kind: 'ledger', label: '查看产能台账', path: `/production/ledger?productLine=${encodeURIComponent(pl.id)}&from=${encodeURIComponent(windows[0].startIso)}&to=${encodeURIComponent(windows[windows.length - 1].endIso)}` }],
        };
      } else {
        detail = evaluateDemandAgainst(state, d, requested, { excludeDemandId: d.id, excludeIds: exclude });
      }
    }
  }
  const reservations = reservationViewsOf(state, { demandId: d.id });
  const lastEnd = windows.length > 0 ? windows[windows.length - 1].endIso : d.endIso;
  const expired = parseTime(lastEnd) <= parseTime(state.clock);
  const riskFlag = d.status === '已确认' && d.mode === 'guaranteed' && detail?.windows && detail.windows.some((w) => !vIsZero(w.gap)) ? '保供风险' : null;
  const riskNote = riskFlag ? `当前窗口出现保障缺口 ${fmtVec(detail?.windows?.[0]?.gap || ZERO_VEC)}；原需求仍为已确认，风险另行标识` : '';
  const canConfirm = d.mode === 'guaranteed' && d.status === '可确认' && !expired && !!pl && (pl.status === '已启用' || pl.status === '降级');
  const canReevaluate = d.mode === 'guaranteed' && ['待评估', '待满足', '可确认'].includes(d.status) && !expired;
  const canChange = !['已取消', '已失效'].includes(d.status) && !expired;
  const canCancel = !['已取消', '已失效'].includes(d.status);
  const displayStatus = status.label;
  const statusTone = status.tone;
  return {
    demand: d,
    ext,
    customerCode: c?.code || d.customerId,
    customerName: c?.name || d.customerId,
    productLineCode: pl?.code || d.productLineId,
    productLineName: pl?.name || d.productLineId,
    modeLabel: d.mode === 'guaranteed' ? '保障' : '共享',
    displayStatus,
    statusKey: status.key,
    statusTone,
    validation,
    windows,
    detail,
    effectiveSchedule: d.status === '已确认' ? effectiveScheduleText(state, d) : '',
    riskFlag,
    riskNote,
    reservations,
    canConfirm,
    canReevaluate,
    canChange,
    canCancel,
    changeHistory: ext.changeHistory || [],
    notice: '已预留，网关未启用客户优先调度；基础网关不执行客户级抢占、优先调度或严格吞吐兜底',
  };
}

export function demandViewsOf(state: V4State): DemandView[] {
  return state.demands.map((d) => demandViewOf(state, d.id)).filter((v): v is DemandView => !!v);
}

export interface DemandDraftEvaluation {
  validation: DemandSpecValidation;
  errors: string[];
  times: { startIso: string; endIso: string; windows: Array<{ startIso: string; endIso: string }> } | null;
  detail: DemandEvalDetail | null;
  requested: Vec | null;
}

export function evaluateDemandDraft(
  state: V4State,
  input: {
    demandId?: string;
    customerId: string;
    productLineId: string;
    mode: DemandMode;
    date: string;
    endDate?: string;
    startTime: string;
    endTime: string;
    rawSpec?: DemandRawSpec | null;
  },
): DemandDraftEvaluation {
  const validation = validateDemandSpec(input.rawSpec);
  const errors: string[] = [...validation.errors];
  let times: DemandDraftEvaluation['times'] = null;
  try {
    times = computeDemandTimes(input.date, input.startTime, input.endTime, input.endDate);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  if (!findCustomer(state, input.customerId)) errors.push('请选择客户');
  const pl = findProductLine(state, input.productLineId);
  if (!pl) errors.push('请选择产品线');
  if (errors.length > 0 || !times || !validation.ok) return { validation, errors, times, detail: null, requested: null };
  const requested = ceilVec(validation.vec);
  const temp: Demand = {
    id: input.demandId || '__draft__',
    customerId: findCustomer(state, input.customerId)?.id || input.customerId,
    productLineId: pl?.id || input.productLineId,
    mode: input.mode,
    date: input.date,
    startTime: input.startTime,
    endTime: input.endTime,
    startIso: times.startIso,
    endIso: times.endIso,
    rawSpec: input.rawSpec as DemandRawSpec,
    conversion: { method: input.rawSpec?.type, formula: validation.basis, ruleVersion: 'v4-01' },
    requested,
    evaluated: requested,
    status: '待评估',
    createdAt: state.clock,
    updatedAt: state.clock,
  };
  const exclude = input.demandId ? { excludeIds: demandExcludeSet(state, input.demandId), excludeDemandId: input.demandId } : undefined;
  let detail: DemandEvalDetail;
  if (input.mode === 'shared') {
    const plKey = pl?.id || input.productLineId;
    const refRows = times.windows.map((w) => {
      const chk = checkReservationsAtWindow(state, plKey, w.startIso, w.endIso, requested, exclude ? { excludeIds: exclude?.excludeIds, excludeDemandId: exclude?.excludeDemandId || input.demandId } : undefined);
      return {
        startIso: w.startIso,
        endIso: w.endIso,
        effective: chk.effective,
        guaranteed: chk.guaranteed,
        remaining: chk.remaining,
        requested: cloneVec(requested),
        gap: vSubClampZero(requested, chk.remaining),
        jointOk: true,
        note: '共享需求只参与流量分析，不扣减、不锁定',
      };
    });
    const first = refRows[0];
    detail = {
      evaluatedAt: state.clock,
      demandId: temp.id,
      windows: refRows,
      earliestConflict: null,
      worstGap: first ? first.gap : { ...ZERO_VEC },
      requested,
      resolved: true,
      reason: `共享需求不扣减、不锁定；当前参考剩余 ${fmtVec(first?.remaining || ZERO_VEC)}，参考占用 ${fmtVec(requested)}`,
      jointOk: true,
      entries: [{ kind: 'ledger', label: '查看产能台账', path: `/production/ledger?productLine=${encodeURIComponent(plKey)}&from=${encodeURIComponent(times.startIso)}&to=${encodeURIComponent(times.endIso)}` }],
    };
  } else {
    detail = evaluateDemandAgainst(state, temp, requested, exclude, times.windows);
    if (input.demandId) {
      detail.entries = detail.entries.map((e) => (e.kind === 'confirm' || e.kind === 'reevaluate' ? { ...e, demandId: input.demandId } : e));
    }
  }
  return { validation, errors, times, detail, requested };
}

export function demandSampleForState(state: V4State): (typeof DEMAND_SAMPLE_C02 & { date: string; customerId: string; productLineId: string }) | null {
  const c = findCustomer(state, DEMAND_SAMPLE_C02.customerCode);
  const pl = findProductLine(state, DEMAND_SAMPLE_C02.productLineCode);
  if (!c || !pl) return null;
  return { ...DEMAND_SAMPLE_C02, date: beijingParts(state.clock).dateStr, customerId: c.id, productLineId: pl.id };
}

/* ================================================================== */
/* Actions                                                              */
/* ================================================================== */

function policyReadyForProductLine(state: V4State, plId: string): { ok: boolean; reason: string } {
  const policy = state.policies.filter((p) => p.productLineId === plId && p.status === '生效').sort((a, b) => b.version - a.version)[0];
  if (!policy) return { ok: false, reason: '缺少生效调度策略（请先在 P16 发布策略）' };
  if (!policy.targets || policy.targets.length === 0) return { ok: false, reason: '调度策略未配置目标生产线' };
  const bound = bindingsAt(state, plId, state.clock);
  const targetAvail = policy.targets.filter((t) => {
    const line = findLine(state, t.lineId);
    if (!line) return false;
    if (!bound.some((b) => b.line.id === line.id)) return false;
    if (line.status !== '生产中' || line.health !== '健康') return false;
    if (policy.strategy === 'weighted' && (t.weight ?? 0) <= 0) return false;
    const d = lineCapacityDetailAt(state, line, state.clock);
    return !d.faulted && !d.paused && !vIsZero(d.effective);
  });
  if (policy.strategy === 'pinned') {
    const wanted = policy.targets[0]?.lineId;
    const ok = targetAvail.length > 0 && targetAvail.some((t) => t.lineId === wanted);
    return ok ? { ok: true, reason: '指定生产线可选' } : { ok: false, reason: '指定生产线当前不可选（需至少一个可接流健康目标）' };
  }
  return targetAvail.length > 0 ? { ok: true, reason: `可接流目标 ${targetAvail.length} 条` } : { ok: false, reason: '至少需要一个可接流的健康目标' };
}

function currentVersionOfLine(state: V4State, line: ProductionLine): string {
  const insts = state.instances.filter((i) => i.lineId === line.id && i.status !== '已停止');
  const versions = insts.map((i) => i.deploymentVersion || 'v1');
  const ext = readProdExt(state).lineExt?.[line.id];
  (ext?.deployments || []).forEach((d) => versions.push(d.version));
  if (versions.length === 0) return 'v1';
  versions.sort((a, b) => (parseInt(a.replace(/\D/g, ''), 10) || 0) - (parseInt(b.replace(/\D/g, ''), 10) || 0));
  return versions[versions.length - 1];
}

function nextVersionOfLine(state: V4State, line: ProductionLine): string {
  const cur = currentVersionOfLine(state, line);
  const n = parseInt(cur.replace(/\D/g, ''), 10) || 1;
  return `v${n + 1}`;
}

function recordDeployment(state: V4State, line: ProductionLine, entry: { version: string; reason: string; nodeIds?: string[]; instanceIds?: string[] }): void {
  const ext = ensureProdExt(state);
  if (!ext.lineExt) ext.lineExt = {};
  const le = ext.lineExt[line.id] || {};
  const list: DeploymentEntry[] = (le.deployments || []).map((d) => ({ ...d, status: '历史' as const }));
  const existsIdx = list.findIndex((d) => d.version === entry.version);
  const prevHistory = existsIdx >= 0 ? list[existsIdx] : null;
  if (existsIdx >= 0) list.splice(existsIdx, 1);
  const record: DeploymentEntry = {
    version: entry.version,
    at: state.clock,
    reason: entry.reason,
    nodeIds: entry.nodeIds || (prevHistory?.nodeIds ?? [...line.nodeIds]),
    instanceIds: entry.instanceIds || prevHistory?.instanceIds || [],
    status: '当前',
  };
  list.push(record);
  le.deployments = list;
  ext.lineExt[line.id] = le;
}

function lineNextInstanceId(state: V4State, lineId: string): string {
  const used = new Set(state.instances.map((i) => i.id));
  let n = 1;
  let id = `I-${lineId}-${n}`;
  while (used.has(id)) {
    n += 1;
    id = `I-${lineId}-${n}`;
  }
  return id;
}

function allocateNodesToLine(state: V4State, line: ProductionLine, nodes: ComputeNode[], role: Instance['role'], reason: string): Instance[] {
  const created: Instance[] = [];
  const curVer = currentVersionOfLine(state, line);
  nodes.forEach((node) => {
    const occId = nextNumberId(new Set(state.occupancies.map((o) => o.id)), 'OCC-', state.occupancies.length + 1);
    const occ: Occupancy = { id: occId, nodeId: node.id, lineId: line.id, startedAt: state.clock, endedAt: null, reason };
    state.occupancies.push(occ);
    if (!line.nodeIds.includes(node.id)) line.nodeIds.push(node.id);
    node.factoryId = line.factoryId;
    node.lineId = line.id;
    node.usage = '已占用';
    node.status = '已占用';
    node.org = node.groupId ? '已分组' : node.org;
    if (node.groupId) {
      const grp = state.groups.find((g) => g.id === node.groupId);
      if (grp && !grp.nodeIds.includes(node.id)) grp.nodeIds.push(node.id);
    }
    if (!grpSafeLinked(state, line.id, node.id)) {
      const inst: Instance = {
        id: lineNextInstanceId(state, line.id),
        lineId: line.id,
        deploymentVersion: curVer,
        role,
        nodeId: node.id,
        cardIds: [...node.cardIds],
        status: '预热中',
        endpoint: `http://10.20.${line.id === 'L01' || line.nodeModel === 'H800' ? '1' : '2'}.${20 + state.instances.filter((i) => i.lineId === line.id).length}:8000`,
      };
      state.instances.push(inst);
      created.push(inst);
    }
  });
  return created;
}

function grpSafeLinked(_state: V4State, _lineId: string, _nodeId: string): boolean {
  return false;
}

function syncSeparatedRoles(draft: V4State, line: ProductionLine): void {
  const recipe = draft.recipes.find((r) => r.id === line.recipeVersionId);
  const ext = ensureProdExt(draft);
  if (!ext.lineExt) ext.lineExt = {};
  const le = ext.lineExt[line.id] || {};
  if (recipe?.instanceSpec.topology !== '分离' && !le.roles) return;
  const active = draft.instances.filter((i) => i.lineId === line.id && i.status !== '已停止');
  const pScale = active.filter((i) => i.role === 'P' && i.status === '运行中').length;
  const pPending = active.filter((i) => i.role === 'P' && (i.status === '预热中' || i.status === '部署中')).length;
  const dScale = active.filter((i) => i.role === 'D' && i.status === '运行中').length;
  const dPending = active.filter((i) => i.role === 'D' && (i.status === '预热中' || i.status === '部署中')).length;
  le.topology = '分离';
  le.roles = {
    pScale,
    pPending,
    pTarget: pScale + pPending,
    dScale,
    dPending,
    dTarget: dScale + dPending,
    transportLimit: le.roles?.transportLimit,
  };
  ext.lineExt[line.id] = le;
}

function acceptPendingLine(draft: V4State, line: ProductionLine, reason: string): ProductionLine {
  const pending = line.pendingScale || 0;
  if (pending <= 0) throw new Error('没有待联验的新增规模');
  if (line.health === '故障') throw new Error('生产线处于故障状态，需先恢复故障并复检');
  const wasOperating = line.scale > 0;
  const oldVersion = currentVersionOfLine(draft, line);
  const newVersion = wasOperating ? nextVersionOfLine(draft, line) : oldVersion;
  const validatedBefore = line.scale;
  line.scale = validatedBefore + pending;
  line.pendingScale = 0;
  line.targetScale = Math.max(line.targetScale, line.scale);
  line.targetInstances = line.targetScale;
  line.deployedInstances = line.scale;
  line.runningInstances = line.scale;
  line.healthyInstances = line.scale;
  line.pendingInstances = 0;
  line.status = '生产中';
  line.health = '健康';
  const newNodes = line.nodeIds.slice(validatedBefore);
  const touchedInstances: string[] = [];
  newNodes.forEach((nid) => {
    const node = draft.nodes.find((n) => n.id === nid);
    if (!node) return;
    node.usage = '已占用';
    node.status = '已占用';
    if (node.health !== '故障') node.health = '健康';
    let inst = draft.instances.find((i) => i.lineId === line.id && i.nodeId === nid && i.status !== '已停止');
    if (!inst) {
      inst = {
        id: lineNextInstanceId(draft, line.id),
        lineId: line.id,
        deploymentVersion: newVersion,
        role: '混合',
        nodeId: nid,
        cardIds: [...node.cardIds],
        status: '运行中',
        readyAt: draft.clock,
        endpoint: `http://10.20.${line.id === 'L01' || line.nodeModel === 'H800' ? '1' : '2'}.${20 + validatedBefore + touchedInstances.length}:8000`,
      };
      draft.instances.push(inst);
    } else {
      inst.status = '运行中';
      inst.readyAt = draft.clock;
      inst.deploymentVersion = newVersion;
      if (!inst.endpoint) inst.endpoint = `http://10.20.${line.id === 'L01' || line.nodeModel === 'H800' ? '1' : '2'}.${20 + validatedBefore}:8000`;
    }
    touchedInstances.push(inst.id);
  });
  if (wasOperating) {
    // 新部署版本覆盖该产线运行实例（历史请求保留当时版本）
    draft.instances.forEach((i) => {
      if (i.lineId === line.id && i.status === '运行中') i.deploymentVersion = newVersion;
    });
  }
  line.updatedAt = draft.clock;
  line.hourlyCost = lineHourlyRent(draft, line);
  recordDeployment(draft, line, { version: newVersion, reason, instanceIds: touchedInstances });
  const ext = ensureProdExt(draft);
  if (!ext.lineExt) ext.lineExt = {};
  const le = ext.lineExt[line.id] || {};
  le.diagnostics = [...(le.diagnostics || []), { at: draft.clock, step: '预热/联验', status: '成功', message: `${reason}；已验收规模 ${line.scale} 台，有效产能 ${fmtVec(vScale(line.unitCapacity, line.scale))}` }];
  le.failureReason = undefined;
  ext.lineExt[line.id] = le;
  syncSeparatedRoles(draft, line);
  return line;
}

export interface DemandInputPayload {
  customerId: string;
  productLineId: string;
  mode?: DemandMode;
  date?: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  rawSpec?: DemandRawSpec | null;
  qualityReq?: string;
  note?: string;
  draft?: boolean;
  supplyKey?: string;
}

interface BuiltDemandFields {
  id?: string;
  customerId: string;
  productLineId: string;
  mode: DemandMode;
  date: string;
  endDate?: string;
  startTime: string;
  endTime: string;
  startIso: string;
  endIso: string;
  windows: Array<{ startIso: string; endIso: string }>;
  rawSpec: DemandRawSpec;
  conversion: Demand['conversion'];
  requested: Vec;
  evaluated: Vec | null;
  qualityReq: string;
  ext: DemandExtEntry;
}

function buildDemandFields(draft: V4State, payload: DemandInputPayload, existing?: Demand): BuiltDemandFields {
  const customer = findCustomer(draft, payload.customerId || existing?.customerId || '');
  if (!customer) throw new Error(`客户不存在：${payload.customerId || ''}`);
  if (customer.status !== '正常') throw new Error(`客户已停用：${customer.name}，不能录入需求`);
  const pl = findProductLine(draft, payload.productLineId || existing?.productLineId || '');
  if (!pl) throw new Error(`产品线不存在：${payload.productLineId || ''}`);
  if (pl.status === '已停产') throw new Error(`产品线已停产：${pl.code}`);
  const extExisting = existing ? readProdExt(draft).demandExt?.[existing.id] : undefined;
  const date = payload.date || existing?.date || beijingParts(draft.clock).dateStr;
  const startTime = payload.startTime || extExisting?.startTime || existing?.startTime || '09:00';
  const endTime = payload.endTime || extExisting?.endTime || existing?.endTime || '18:00';
  const endDate = payload.endDate !== undefined ? payload.endDate : extExisting?.endDate;
  if (endDate && endDate < date) throw new Error('结束日期不能早于开始日期');
  const times = computeDemandTimes(date, startTime, endTime, endDate || undefined);
  const rawSpec = payload.rawSpec !== undefined && payload.rawSpec !== null ? payload.rawSpec : existing?.rawSpec;
  const validation = validateDemandSpec(rawSpec || null);
  if (!validation.ok && !(payload.draft && !rawSpec)) {
    if (!payload.draft) throw new Error(`需求参数不合法：${validation.errors.join('；')}`);
  }
  if (!rawSpec) {
    if (!payload.draft) throw new Error('缺少原始规格');
  }
  const mode = payload.mode || existing?.mode || 'guaranteed';
  const requested = rawSpec && validation.ok ? ceilVec(validation.vec) : { ...ZERO_VEC };
  const ext: DemandExtEntry = {
    ...extExisting,
    endDate,
    startTime,
    endTime,
    basis: validation.basis,
    assumptions: validation.assumptions,
    hitRate: validation.hitRate,
    hit: validation.hit,
    miss: validation.miss,
    supplyKey: payload.supplyKey !== undefined ? payload.supplyKey : extExisting?.supplyKey,
  };
  return {
    customerId: customer.id,
    productLineId: pl.id,
    mode,
    date,
    endDate,
    startTime,
    endTime,
    startIso: times.startIso,
    endIso: times.endIso,
    windows: times.windows,
    rawSpec: (rawSpec || { type: 'token_per_s', input: 0, output: 0 }) as DemandRawSpec,
    conversion: {
      method: rawSpec?.type,
      formula: validation.basis || (rawSpec ? `参数待补充：${validation.errors.join('；')}` : '草稿：缺少负载假设，尚未折算'),
      ruleVersion: 'v4-01',
      note: validation.assumptions.join('；'),
    },
    requested,
    evaluated: existing?.status === '已确认' ? existing.evaluated || null : null,
    qualityReq: payload.qualityReq || existing?.qualityReq || '效果评测通过；BF16；上下文 32K',
    ext,
  };
}

function evaluateDemandInDraft(draft: V4State, demandId: string): Demand {
  const demand = draft.demands.find((d) => d.id === demandId);
  if (!demand) throw new Error(`需求不存在：${demandId}`);
  if (demand.status === '已取消' || demand.status === '已失效') throw new Error(`需求${demand.status}，不可评估`);
  if (demand.status === '已确认') throw new Error('已确认需求不可重复评估；如需调整请使用变更');
  const ext = ensureProdExt(draft);
  const ded = ext.demandExt?.[demand.id] || {};
  const validation = validateDemandSpec(demand.rawSpec);
  if (!validation.ok) throw new Error(`需求参数不合法，不能评估/确认：${validation.errors.join('；')}`);
  const requested = ceilVec(validation.vec);
  demand.requested = requested;
  demand.evaluated = cloneVec(requested);
  demand.conversion = {
    method: demand.rawSpec.type,
    formula: validation.basis,
    ruleVersion: 'v4-01',
    note: validation.assumptions.join('；'),
  };
  const windows = demandWindowList(draft, demand);
  const lastEnd = windows.length > 0 ? windows[windows.length - 1].endIso : demand.endIso;
  if (parseTime(lastEnd) <= parseTime(draft.clock)) throw new Error('需求已到期，不能评估');
  const pl = findProductLine(draft, demand.productLineId);
  if (!pl) throw new Error('目标产品线不存在');
  if (demand.mode === 'shared') {
    const ws: DemandWindowEval[] = windows.map((w) => {
      const chk = checkReservationsAtWindow(draft, pl.id, w.startIso, w.endIso, requested, { excludeDemandId: demand.id });
      return { startIso: w.startIso, endIso: w.endIso, effective: chk.effective, guaranteed: chk.guaranteed, remaining: chk.remaining, requested: cloneVec(requested), gap: vSubClampZero(requested, chk.remaining), jointOk: true, note: '共享需求只参与流量分析，不扣减、不锁定' };
    });
    const first = ws[0];
    const detail: DemandEvalDetail = {
      evaluatedAt: draft.clock,
      demandId: demand.id,
      windows: ws,
      earliestConflict: null,
      worstGap: first ? first.gap : { ...ZERO_VEC },
      requested,
      resolved: true,
      reason: `共享需求只参与流量分析，不扣减、不锁定；当前参考剩余 ${fmtVec(first?.remaining || ZERO_VEC)}，参考占用 ${fmtVec(requested)}${first && !vIsZero(first.gap) ? `，参考超额 ${fmtVec(first.gap)}（不影响预留）` : ''}`,
      jointOk: true,
      entries: [{ kind: 'ledger', label: '查看产能台账', path: `/production/ledger?productLine=${encodeURIComponent(pl.id)}&from=${encodeURIComponent(windows[0].startIso)}&to=${encodeURIComponent(windows[windows.length - 1].endIso)}` }],
      checks: validation.errors,
    };
    if (!ext.demandEval) ext.demandEval = {};
    ext.demandEval[demand.id] = detail;
    if (!ext.demandExt) ext.demandExt = {};
    ext.demandExt[demand.id] = { ...ded, basis: validation.basis, assumptions: validation.assumptions, endDate: ded.endDate };
    demand.evaluation = { evaluatedAt: draft.clock, gap: detail.worstGap, earliestConflict: null, note: detail.reason };
    demand.status = '待评估';
    demand.updatedAt = draft.clock;
    return demand;
  }
  const detail = evaluateDemandAgainst(draft, demand, requested, { excludeDemandId: demand.id });
  detail.entries = detail.entries.map((e) => (e.kind === 'confirm' || e.kind === 'reevaluate' ? { ...e, demandId: demand.id } : e));
  if (!ext.demandEval) ext.demandEval = {};
  ext.demandEval[demand.id] = detail;
  if (!ext.demandExt) ext.demandExt = {};
  ext.demandExt[demand.id] = { ...ded, basis: validation.basis, assumptions: validation.assumptions, endDate: ded.endDate };
  demand.evaluation = {
    evaluatedAt: draft.clock,
    gap: detail.worstGap,
    earliestConflict: detail.earliestConflict,
    note: detail.reason,
  };
  demand.status = detail.resolved ? '可确认' : '待满足';
  demand.updatedAt = draft.clock;
  return demand;
}

function duplicateSupplyKeyConflict(draft: V4State, demandId: string, supplyKey: string | undefined, windows: Array<{ startIso: string; endIso: string }>): Reservation | null {
  if (!supplyKey) return null;
  const ext = readProdExt(draft);
  const keys = ext.demandExt || {};
  const winStart = parseTime(windows[0].startIso);
  const winEnd = parseTime(windows[windows.length - 1].endIso);
  for (const r of draft.reservations) {
    if (r.demandId === demandId) continue;
    if (r.status === '已释放' || r.status === '已取消') continue;
    if (keys[r.demandId]?.supplyKey !== supplyKey) continue;
    const rs = parseTime(r.startIso);
    const re = parseTime(r.endIso);
    if (rs < winEnd && re > winStart) return r;
  }
  return null;
}

export const productionActions = {
  /* ---------------- 客户 ---------------- */

  createCustomer(payload: { code?: string; name: string; type?: Customer['type']; source?: string; externalId?: string; note?: string; authorizedProductLines?: string[] }): Customer {
    return tx(
      (draft) => {
        if (!payload?.name) throw new Error('客户名称必填');
        const existingCodes = new Set(draft.customers.map((c) => c.code));
        const existingIds = new Set(draft.customers.map((c) => c.id));
        const code = (payload.code || nextNumberId(new Set([...existingCodes, ...existingIds]), 'C', draft.customers.length + 1)).toUpperCase();
        if (existingCodes.has(code) || existingIds.has(code)) throw new Error(`客户编码重复：${code}`);
        const source = (payload.source || '人工登记').trim() || '人工登记';
        const externalId = (payload.externalId || '').trim() || undefined;
        if (externalId) {
          const dup = draft.customers.find((c) => c.source === source && c.externalId === externalId);
          if (dup) throw new Error(`来源 + 外部 ID 重复：${source} / ${externalId} 已存在客户 ${dup.code} ${dup.name}`);
        }
        const type: Customer['type'] = payload.type === '内部客户' ? '内部客户' : '外部客户';
        const customer: Customer = {
          id: code,
          code,
          name: payload.name.trim(),
          type,
          source,
          externalId,
          status: '正常',
          note: payload.note,
          createdAt: draft.clock,
        };
        draft.customers.push(customer);
        if (payload.authorizedProductLines) {
          const ext = ensureProdExt(draft);
          if (!ext.customerAuth) ext.customerAuth = {};
          ext.customerAuth[customer.id] = payload.authorizedProductLines;
        }
        return customer;
      },
      { action: '创建客户', objectType: 'customer', objectId: payload?.code || '', objectName: payload?.name, after: `客户 ${payload?.name} 正常` },
    );
  },

  updateCustomer(customerId: string, patch: { name?: string; type?: Customer['type']; source?: string; externalId?: string; note?: string; authorizedProductLines?: string[] }): Customer {
    return tx(
      (draft) => {
        const c = draft.customers.find((x) => x.id === customerId || x.code === customerId);
        if (!c) throw new Error(`客户不存在：${customerId}`);
        const nextName = patch.name !== undefined ? patch.name.trim() : c.name;
        if (!nextName) throw new Error('客户名称必填');
        const nextSource = patch.source !== undefined ? patch.source.trim() || c.source : c.source;
        const nextExternalId = patch.externalId !== undefined ? patch.externalId.trim() || undefined : c.externalId;
        if (nextExternalId) {
          const dup = draft.customers.find((x) => x.id !== c.id && x.source === nextSource && x.externalId === nextExternalId);
          if (dup) throw new Error(`来源 + 外部 ID 重复：${nextSource} / ${nextExternalId} 已存在客户 ${dup.code} ${dup.name}`);
        }
        const before = `${c.name} · ${c.type} · ${c.source}${c.externalId ? ` / ${c.externalId}` : ''} · ${c.status}`;
        c.name = nextName;
        if (patch.type) c.type = patch.type === '内部客户' ? '内部客户' : '外部客户';
        c.source = nextSource;
        c.externalId = nextExternalId;
        if (patch.note !== undefined) c.note = patch.note;
        if (patch.authorizedProductLines) {
          const ext = ensureProdExt(draft);
          if (!ext.customerAuth) ext.customerAuth = {};
          ext.customerAuth[c.id] = patch.authorizedProductLines;
        }
        return c;
      },
      { action: '编辑客户', objectType: 'customer', objectId: customerId, objectName: patch?.name, after: '客户信息已更新' },
    );
  },

  disableCustomer(customerId: string, reason?: string): Customer {
    return tx(
      (draft) => {
        const c = draft.customers.find((x) => x.id === customerId || x.code === customerId);
        if (!c) throw new Error(`客户不存在：${customerId}`);
        if (c.status === '停用') return c;
        const upcoming = draft.reservations.filter(
          (r) =>
            r.customerId === c.id &&
            r.status !== '已释放' &&
            r.status !== '已取消' &&
            parseTime(r.endIso) > parseTime(draft.clock),
        );
        if (upcoming.length > 0) {
          throw new Error(
            `停用前需先处理生效/未来保障：${upcoming
              .map((r) => `${r.id}（${r.productLineId}，${fmtIsoShort(r.startIso)}–${fmtIsoShort(r.endIso)}，${fmtVec(r.guaranteed)}）`)
              .join('、')}；请先变更或释放后再停用`,
          );
        }
        c.status = '停用';
        return c;
      },
      { action: '停用客户', objectType: 'customer', objectId: customerId, reason: reason || '客户停用', before: '正常', after: '停用' },
    );
  },

  enableCustomer(customerId: string, reason?: string): Customer {
    return tx(
      (draft) => {
        const c = draft.customers.find((x) => x.id === customerId || x.code === customerId);
        if (!c) throw new Error(`客户不存在：${customerId}`);
        c.status = '正常';
        return c;
      },
      { action: '启用客户', objectType: 'customer', objectId: customerId, reason: reason || '重新启用', after: '正常' },
    );
  },

  /* ---------------- 产品线 ---------------- */

  createProductLine(payload: {
    code?: string;
    name: string;
    modelVersionId?: string;
    precision?: string;
    maxContext?: number;
    maxOutput?: number;
    capabilities?: string[];
    qualityThreshold?: string;
    notes?: string;
  }): ProductLine {
    return tx(
      (draft) => {
        if (!payload?.name) throw new Error('产品线名称必填');
        const used = new Set([...draft.productLines.map((p) => p.id), ...draft.productLines.map((p) => p.code)]);
        const code = (payload.code || nextNumberId(used, 'PL', draft.productLines.length + 1)).toUpperCase();
        if (used.has(code)) throw new Error(`产品线编码重复：${code}`);
        const mv = draft.modelVersions.find((v) => v.id === payload.modelVersionId);
        if (!mv) throw new Error('请选择模型版本');
        const model = draft.models.find((m) => m.id === mv.modelId);
        if (!model) throw new Error('模型版本所属模型不存在');
        if (model.category !== '文本生成') throw new Error(`非文本模型（${model.category}）当前不开放产品线投产`);
        const weight = draft.weights.find((w) => w.modelVersionId === mv.id && w.status === '已校验');
        const precision = (payload.precision || weight?.precision || 'BF16').trim();
        const pl: ProductLine = {
          id: code,
          code,
          name: payload.name.trim(),
          modelVersionId: mv.id,
          precision,
          maxContext: Number.isFinite(payload.maxContext) && (payload.maxContext as number) > 0 ? Math.trunc(payload.maxContext as number) : mv.maxContext || 32768,
          maxOutput: Number.isFinite(payload.maxOutput) && (payload.maxOutput as number) > 0 ? Math.trunc(payload.maxOutput as number) : mv.maxOutput || 8192,
          capabilities: payload.capabilities && payload.capabilities.length > 0 ? payload.capabilities : [...(mv.capabilities || [])],
          qualityThreshold: payload.qualityThreshold?.trim() || '效果评测通过；TTFT P95 ≤ 800ms；TPOT P95 ≤ 80ms',
          status: '待投产',
          health: '未知',
          standardCapacity: { ...ZERO_VEC },
          validCapacity: { ...ZERO_VEC },
          createdAt: draft.clock,
          updatedAt: draft.clock,
          notes: payload.notes,
        };
        draft.productLines.push(pl);
        return pl;
      },
      { action: '创建产品线', objectType: 'productLine', objectName: payload?.name, after: '产品线待投产' },
    );
  },

  bindLineToProductLine(productLineId: string, lineId: string, opts?: { reason?: string }): LineBinding {
    return tx(
      (draft) => {
        const pl = findProductLine(draft, productLineId);
        if (!pl) throw new Error(`产品线不存在：${productLineId}`);
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        const activeSame = draft.lineBindings.find(
          (b) => b.status === 'active' && b.productionLineId === line.id && b.productLineId === pl.id && (!b.effectiveTo || parseTime(b.effectiveTo) > parseTime(draft.clock)),
        );
        if (activeSame) return activeSame;
        if (pl.status === '已停产') throw new Error('产品线已停产，不能接入生产线');
        const adm = admissionChecksFor(draft, pl, line);
        if (!adm.ok) throw new Error(`准入不符：${adm.failures.join('；')}`);
        if (line.productLineId && line.productLineId !== pl.id) {
          throw new Error(`生产线已属于产品线 ${line.productLineId}，请先结束旧关联再建立新关联`);
        }
        const usedIds = new Set(draft.lineBindings.map((b) => b.id));
        const binding: LineBinding = {
          id: nextNumberId(usedIds, 'LB-', draft.lineBindings.length + 1),
          productionLineId: line.id,
          productLineId: pl.id,
          effectiveFrom: draft.clock,
          effectiveTo: null,
          basis: `准入通过：${adm.checks.filter((c) => c.pass).map((c) => `${c.label}✓`).join(' ')}${opts?.reason ? `；${opts.reason}` : ''}`,
          status: 'active',
        };
        draft.lineBindings.push(binding);
        line.productLineId = pl.id;
        const cap = productLineCapacityAt(draft, pl.id, draft.clock);
        pl.standardCapacity = cap.standard;
        pl.validCapacity = cap.effective;
        pl.updatedAt = draft.clock;
        return binding;
      },
      {
        action: '接入产品线',
        objectType: 'lineBinding',
        objectId: `${productLineId}/${lineId}`,
        reason: opts?.reason || '准入检查通过',
        after: '生产线已关联产品线',
      },
    );
  },

  unbindLine(productLineId: string, lineId: string, reason?: string): LineBinding {
    return tx(
      (draft) => {
        const pl = findProductLine(draft, productLineId);
        if (!pl) throw new Error(`产品线不存在：${productLineId}`);
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        const binding = draft.lineBindings.find(
          (b) => b.status === 'active' && b.productionLineId === line.id && b.productLineId === pl.id && (!b.effectiveTo || parseTime(b.effectiveTo) > parseTime(draft.clock)),
        );
        if (!binding) throw new Error('未找到有效关联');
        if (pl.status === '已启用' || pl.status === '降级') {
          const impact = gapImpactAfter(draft, pl.id, (clone) => {
            const b = clone.lineBindings.find((x) => x.id === binding.id);
            if (b) {
              b.status = 'ended';
              b.effectiveTo = draft.clock;
            }
            const l = findLine(clone, line.id);
            if (l) l.productLineId = null;
          });
          if (impact.blocked) throw new Error(`移出产线被阻止：${impact.note}`);
        }
        binding.status = 'ended';
        binding.effectiveTo = draft.clock;
        binding.endedReason = reason || '手动移出';
        line.productLineId = null;
        const cap = productLineCapacityAt(draft, pl.id, draft.clock);
        pl.standardCapacity = cap.standard;
        pl.validCapacity = cap.effective;
        pl.updatedAt = draft.clock;
        return binding;
      },
      { action: '移出产线', objectType: 'lineBinding', objectId: `${productLineId}/${lineId}`, reason: reason || '移出产品线', after: '关联已结束，历史时间段保留' },
    );
  },

  enableProductLine(productLineId: string, reason?: string): ProductLine {
    return tx(
      (draft) => {
        const pl = findProductLine(draft, productLineId);
        if (!pl) throw new Error(`产品线不存在：${productLineId}`);
        if (pl.status === '已启用') return pl;
        if (pl.status === '已停产' && !draft.lineBindings.some((b) => b.status === 'active' && b.productLineId === pl.id)) {
          throw new Error('产品线已停产且无有效关联产线；请先重新接入合格生产线');
        }
        const bound = bindingsAt(draft, pl.id, draft.clock);
        const qualified = bound.filter(({ line }) => admissionChecksFor(draft, pl, line).ok);
        if (qualified.length === 0) throw new Error('至少需要一条准入合格的生产线（请先在 P10 接入通过准入的生产线）');
        const ready = policyReadyForProductLine(draft, pl.id);
        if (!ready.ok) throw new Error(`不能启用：${ready.reason}`);
        pl.status = '已启用';
        const cap = productLineCapacityAt(draft, pl.id, draft.clock);
        pl.standardCapacity = cap.standard;
        pl.validCapacity = cap.effective;
        pl.health = qualified.length === bound.length ? '健康' : '降级';
        pl.updatedAt = draft.clock;
        return pl;
      },
      { action: '启用产品线', objectType: 'productLine', objectId: productLineId, reason: reason || '准入与调度策略就绪', before: '待投产', after: '已启用' },
    );
  },

  stopProductLine(productLineId: string, reason?: string): ProductLine {
    return tx(
      (draft) => {
        const pl = findProductLine(draft, productLineId);
        if (!pl) throw new Error(`产品线不存在：${productLineId}`);
        if (pl.status === '已停产') return pl;
        const impact = gapImpactAfter(draft, pl.id, (clone) => {
          const p = findProductLine(clone, pl.id);
          if (p) p.status = '已停产';
          clone.lineBindings.forEach((b) => {
            if (b.status === 'active' && b.productLineId === pl.id) {
              b.status = 'ended';
              b.effectiveTo = draft.clock;
              b.endedReason = reason || '产品线停止交付';
            }
          });
          clone.productionLines.forEach((l) => {
            if (l.productLineId === pl.id) l.productLineId = null;
          });
        });
        if (impact.blocked) throw new Error(`停止交付被阻止：${impact.note}`);
        draft.lineBindings.forEach((b) => {
          if (b.status === 'active' && b.productLineId === pl.id) {
            b.status = 'ended';
            b.effectiveTo = draft.clock;
            b.endedReason = reason || '产品线停止交付';
          }
        });
        draft.productionLines.forEach((l) => {
          if (l.productLineId === pl.id) l.productLineId = null;
        });
        pl.status = '已停产';
        pl.health = '未知';
        pl.standardCapacity = { ...ZERO_VEC };
        pl.validCapacity = { ...ZERO_VEC };
        pl.updatedAt = draft.clock;
        return pl;
      },
      { action: '停止产品线交付', objectType: 'productLine', objectId: productLineId, reason: reason || '主动停止交付', before: '已启用', after: '已停产' },
    );
  },

  /* ---------------- 生产线 ---------------- */

  createProductionLine(payload: {
    name?: string;
    clusterId: string;
    recipeVersionId: string;
    groupIds: string[];
    target: number;
    nodeIds?: string[];
    role?: '混合' | 'P' | 'D';
    autoAccept?: boolean;
    productLineId?: string;
    note?: string;
  }): ProductionLine {
    return tx(
      (draft) => {
        const preview = buildLinePreview(draft, {
          clusterId: payload.clusterId,
          recipeVersionId: payload.recipeVersionId,
          groupIds: payload.groupIds,
          target: payload.target,
          nodeIds: payload.nodeIds,
          role: payload.role,
        });
        if (!preview.ok) throw new Error(`建线不可执行：${[...preview.errors, ...preview.insufficientReasons].join('；') || '校验未通过'}`);
        const cluster = draft.clusters.find((c) => c.id === preview.clusterId);
        const recipe = draft.recipes.find((r) => r.id === preview.recipeVersionId);
        if (!cluster || !recipe) throw new Error('集群或配方不存在');
        const used = new Set([...draft.productionLines.map((l) => l.id), ...draft.productionLines.map((l) => l.code)]);
        const code = nextNumberId(used, 'L', draft.productionLines.length + 1);
        const selectedNodes = preview.selectedNodes.map((n) => draft.nodes.find((x) => x.id === n.id)).filter((n): n is ComputeNode => !!n);
        const target = preview.target;
        const line: ProductionLine = {
          id: code,
          code,
          name: payload.name?.trim() || `${recipe.name} · ${code}`,
          factoryId: draft.factory?.id || cluster.factoryId || 'F01',
          clusterId: cluster.id,
          groupIds: preview.groupIds,
          recipeVersionId: recipe.id,
          nodeModel: recipe.nodeModel,
          unitCapacity: cloneVec(preview.unitCapacity),
          scale: 0,
          targetScale: target,
          pendingScale: target,
          targetInstances: target,
          deployedInstances: 0,
          runningInstances: 0,
          healthyInstances: 0,
          pendingInstances: target,
          nodeIds: [],
          status: '预热中',
          health: '健康',
          hourlyCost: 0,
          productLineId: null,
          createdAt: draft.clock,
          updatedAt: draft.clock,
          note: payload.note,
        };
        draft.productionLines.push(line);
        allocateNodesToLine(draft, line, selectedNodes, payload.role || '混合', `${code} 建线部署`);
        line.hourlyCost = lineHourlyRent(draft, line);
        recordDeployment(draft, line, { version: 'v1', reason: '建线部署', nodeIds: [...line.nodeIds] });
        const ext = ensureProdExt(draft);
        if (!ext.lineExt) ext.lineExt = {};
        ext.lineExt[line.id] = {
          ...(ext.lineExt[line.id] || {}),
          diagnostics: [
            { at: draft.clock, step: '建线部署', status: '成功', message: `集群 ${cluster.code} · 配方 ${recipe.code} · 节点 ${selectedNodes.map((n) => n.code).join('、')}` },
            { at: draft.clock, step: '预热/联验', status: '进行中', message: payload.autoAccept ? '自动预热并联验' : '等待预热与联验通过' },
          ],
        };
        if (payload.autoAccept) {
          acceptPendingLine(draft, line, '建线自动预热并联验通过');
        }
        syncSeparatedRoles(draft, line);
        if (payload.productLineId) {
          const pl = findProductLine(draft, payload.productLineId);
          if (pl) {
            const adm = admissionChecksFor(draft, pl, line);
            if (!adm.ok) throw new Error(`产品线准入不符：${adm.failures.join('；')}`);
            const usedIds = new Set(draft.lineBindings.map((b) => b.id));
            draft.lineBindings.push({
              id: nextNumberId(usedIds, 'LB-', draft.lineBindings.length + 1),
              productionLineId: line.id,
              productLineId: pl.id,
              effectiveFrom: draft.clock,
              effectiveTo: null,
              basis: `建线自动关联：${adm.checks.filter((c) => c.pass).map((c) => c.label).join('✓')}`,
              status: 'active',
            });
            line.productLineId = pl.id;
            const cap = productLineCapacityAt(draft, pl.id, draft.clock);
            pl.standardCapacity = cap.standard;
            pl.validCapacity = cap.effective;
          }
        }
        return line;
      },
      {
        action: '新建生产线',
        objectType: 'productionLine',
        objectName: payload?.name || payload?.recipeVersionId,
        reason: '按向导建线部署',
        after: payload?.autoAccept ? '部署、预热与联验完成，生产中' : '节点已占用，等待预热与联验',
      },
    );
  },

  /**
   * 生产线扩容：占用同集群同机型空闲节点并进入预热（有效产能保持不变），
   * 通过 validateLine() 联验后才增加有效产能。
   */
  expandLine(lineId: string, opts?: { nodeId?: string; nodeIds?: string[]; units?: number; role?: '混合' | 'P' | 'D' }): ProductionLine {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (line.status !== '生产中') throw new Error(`生产线当前状态不可扩容：${line.status}`);
        if ((line.pendingScale || 0) > 0) throw new Error('生产线正在预热联验中，请先完成联验或回收增量');
        const units = opts?.nodeIds ? opts.nodeIds.length : Math.max(1, Math.trunc(opts?.units || 1));
        const wantIds = opts?.nodeIds || (opts?.nodeId ? [opts.nodeId] : []);
        let targetNodes: ComputeNode[] = [];
        if (wantIds.length > 0) {
          if (wantIds.length !== units) throw new Error(`已选 ${wantIds.length} 台节点与扩容量 ${units} 不一致`);
          for (const nid of wantIds) {
            const node = draft.nodes.find((n) => n.id === nid || n.code === nid);
            if (!node) throw new Error(`节点不存在：${nid}`);
            if (node.nodeModel !== line.nodeModel) throw new Error(`节点机型不符：需要 ${line.nodeModel}`);
            if (node.clusterId !== line.clusterId) throw new Error('节点不在同一集群');
            if (!node.groupId) throw new Error(`节点 ${node.code} 未分组，不可调度`);
            if (!line.groupIds.includes(node.groupId)) throw new Error(`节点 ${node.code} 所属资源组不在生产线允许范围内`);
            if (node.usage !== '空闲' || node.health !== '健康' || node.takeoverStatus !== '已接管' || occupiedNow(draft, node.id) || line.nodeIds.includes(node.id)) {
              throw new Error(`节点 ${node.code} 非空闲健康整机，不能占用`);
            }
            const reasons = computeSelectors.eligibility(draft, node, line.recipeVersionId, opts?.role || '混合');
            if (reasons.length > 0) throw new Error(`节点 ${node.code} 未通过域准入：${reasons.join('、')}`);
            targetNodes.push(node);
          }
        } else {
          const free = freeNodesForLine(draft, line, opts?.role || '混合');
          if (free.length < units) throw new Error(`无可用空闲节点：需要 ${units} 台 ${line.nodeModel}（同集群整机空闲、已分组且通过域准入）`);
          targetNodes = free.slice(0, units);
        }
        const role: Instance['role'] = opts?.role || '混合';
        const recipe = draft.recipes.find((r) => r.id === line.recipeVersionId);
        if (recipe?.instanceSpec.topology !== '分离' && role !== '混合') throw new Error('混合配方仅支持混合角色扩容');
        allocateNodesToLine(draft, line, targetNodes, role, `${line.code} 扩容（预热中）`);
        line.targetScale = line.scale + units;
        line.pendingScale = units;
        line.targetInstances = line.targetScale;
        line.pendingInstances = units;
        line.updatedAt = draft.clock;
        line.hourlyCost = lineHourlyRent(draft, line);
        const ext = ensureProdExt(draft);
        if (!ext.lineExt) ext.lineExt = {};
        const le = ext.lineExt[line.id] || {};
        le.diagnostics = [...(le.diagnostics || []), { at: draft.clock, step: '扩容预热', status: '进行中', message: `新增 ${units} 台节点 ${targetNodes.map((n) => n.code).join('、')}，预热期间有效产能保持不变` }];
        ext.lineExt[line.id] = le;
        syncSeparatedRoles(draft, line);
        return line;
      },
      {
        action: '扩产预热',
        objectType: 'productionLine',
        objectId: lineId,
        objectName: lineId,
        reason: '扩容占用空闲节点，预热期间原有效产能不变',
        after: '目标规模增加，等待联验',
      },
    );
  },

  /** 完成扩容/建线/恢复的预热联验：通过后计入有效产能并生成/更新运行实例。 */
  validateLine(lineId: string): ProductionLine {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (line.status === '预热中' && (line.pendingScale || 0) <= 0) {
          // 暂停后恢复的重新预热联验（规模不变）
          if (line.health === '故障') throw new Error('生产线处于故障状态，需先恢复故障并复检');
          line.status = '生产中';
          line.health = '健康';
          line.deployedInstances = line.scale;
          line.runningInstances = line.scale;
          line.healthyInstances = line.scale;
          line.updatedAt = draft.clock;
          draft.instances.forEach((i) => {
            if (i.lineId === line.id && i.status === '预热中') {
              i.status = '运行中';
              i.readyAt = draft.clock;
            }
          });
          const ext = ensureProdExt(draft);
          if (!ext.lineExt) ext.lineExt = {};
          const le = ext.lineExt[line.id] || {};
          le.diagnostics = [...(le.diagnostics || []), { at: draft.clock, step: '恢复预热/联验', status: '成功', message: `复核节点/租期/配方并重新预热通过，恢复有效产能 ${fmtVec(vScale(line.unitCapacity, line.scale))}` }];
          ext.lineExt[line.id] = le;
          recordDeployment(draft, line, { version: currentVersionOfLine(draft, line), reason: '恢复预热联验通过' });
          return line;
        }
        const pending = line.pendingScale || 0;
        if (pending <= 0) throw new Error('没有待联验的新增规模');
        const sepExt = ensureProdExt(draft).lineExt?.[line.id];
        if (sepExt?.roles?.transportLimit != null) {
          const limit = sepExt.roles.transportLimit;
          if (sepExt.roles.pTarget > limit || sepExt.roles.dTarget > limit) {
            throw new Error(
              `KV 传输瓶颈：目标规模（P ${sepExt.roles.pTarget} / D ${sepExt.roles.dTarget}）超过传输上限 ${limit} 单元；请先扩容传输或回收本次增量（原有实例不变）`,
            );
          }
        }
        return acceptPendingLine(draft, line, line.scale > 0 ? '扩容联验通过' : '建线预热联验通过');
      },
      { action: '联验通过', objectType: 'productionLine', objectId: lineId, objectName: lineId, reason: '完成部署、预热与联合验证', after: '新增规模计入标准与有效产能' },
    );
  },

  /** 预热/联验失败：只回收本次新增占用并保留诊断，原实例继续运行。 */
  rejectLinePending(lineId: string, reason?: string): ProductionLine {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        const pending = line.pendingScale || 0;
        if (pending <= 0) throw new Error('没有待联验/待回收的新增规模');
        const pendingNodeIds = line.nodeIds.slice(Math.max(0, line.nodeIds.length - pending));
        pendingNodeIds.forEach((nid) => {
          const occ = draft.occupancies.find((o) => o.nodeId === nid && o.lineId === line.id && (!o.endedAt || parseTime(o.endedAt) > parseTime(draft.clock)));
          if (occ) {
            occ.endedAt = draft.clock;
            occ.reason = `预热失败回收本次增量（${reason || '联验不通过'}）`;
          }
          draft.instances.forEach((i) => {
            if (i.lineId === line.id && i.nodeId === nid && (i.status === '预热中' || i.status === '部署中')) i.status = '已停止';
          });
          const node = draft.nodes.find((n) => n.id === nid);
          if (node) {
            node.usage = '空闲';
            node.status = '空闲';
            node.lineId = null;
          }
        });
        line.nodeIds = line.nodeIds.slice(0, Math.max(0, line.nodeIds.length - pending));
        line.pendingScale = 0;
        line.targetScale = line.scale;
        line.targetInstances = line.scale;
        line.deployedInstances = line.scale;
        line.runningInstances = line.scale;
        line.healthyInstances = line.scale;
        line.pendingInstances = 0;
        line.status = line.scale > 0 ? '生产中' : '待部署';
        line.updatedAt = draft.clock;
        line.hourlyCost = lineHourlyRent(draft, line);
        const ext = ensureProdExt(draft);
        if (!ext.lineExt) ext.lineExt = {};
        const le = ext.lineExt[line.id] || {};
        le.failureReason = reason || '预热/联验不通过';
        le.diagnostics = [...(le.diagnostics || []), { at: draft.clock, step: '预热/联验', status: '失败', message: `已回收本次新增占用 ${pendingNodeIds.join('、')}（${reason || '联验不通过'}）；原有实例继续运行` }];
        ext.lineExt[line.id] = le;
        if (!ext.failures) ext.failures = [];
        ext.failures.push({ at: draft.clock, lineId: line.id, reason: reason || '预热/联验不通过' });
        syncSeparatedRoles(draft, line);
        return line;
      },
      { action: '回收预热增量', objectType: 'productionLine', objectId: lineId, reason: reason || '预热/联验失败', after: '仅回收本次新增占用并保留诊断' },
    );
  },

  shrinkLine(lineId: string, opts?: { units?: number; nodeIds?: string[]; reason?: string }): ProductionLine {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (line.status !== '生产中') throw new Error(`生产线当前状态不可缩容：${line.status}`);
        if ((line.pendingScale || 0) > 0) throw new Error('存在预热/待联验实例，请先完成联验或回收增量再缩容');
        const units = opts?.nodeIds ? opts.nodeIds.length : Math.max(1, Math.trunc(opts?.units || 1));
        if (units > line.scale) throw new Error(`缩容数量 ${units} 超过已验收规模 ${line.scale}`);
        const releaseIds = opts?.nodeIds && opts.nodeIds.length > 0 ? opts.nodeIds : line.nodeIds.slice(Math.max(0, line.nodeIds.length - units));
        if (releaseIds.length !== units) throw new Error(`缩容节点数 ${releaseIds.length} 与缩容规模 ${units} 不一致`);
        releaseIds.forEach((nid) => {
          if (!line.nodeIds.includes(nid)) throw new Error(`节点 ${nid} 不属于该生产线`);
        });
        const pl = boundProductLineOf(draft, line);
        const afterScale = line.scale - units;
        if (pl) {
          const impact = gapImpactAfter(draft, pl.id, (clone) => {
            const l = findLine(clone, line.id);
            if (!l) return;
            l.scale = afterScale;
            l.nodeIds = l.nodeIds.filter((id) => !releaseIds.includes(id));
          });
          if (impact.blocked) throw new Error(`缩容被阻止：${impact.note}`);
        }
        releaseIds.forEach((nid) => {
          const occ = draft.occupancies.find((o) => o.nodeId === nid && o.lineId === line.id && (!o.endedAt || parseTime(o.endedAt) > parseTime(draft.clock)));
          if (occ) {
            occ.endedAt = draft.clock;
            occ.reason = opts?.reason || '缩容释放';
          }
          draft.instances.forEach((i) => {
            if (i.lineId === line.id && i.nodeId === nid && i.status !== '已停止') i.status = '已停止';
          });
          const node = draft.nodes.find((n) => n.id === nid);
          if (node) {
            node.usage = '空闲';
            node.status = '空闲';
            node.lineId = null;
          }
        });
        line.nodeIds = line.nodeIds.filter((id) => !releaseIds.includes(id));
        line.scale = afterScale;
        line.targetScale = Math.max(0, (line.targetScale ?? line.scale + units) - units);
        line.targetInstances = line.targetScale;
        line.deployedInstances = afterScale;
        line.runningInstances = afterScale;
        line.healthyInstances = afterScale;
        line.updatedAt = draft.clock;
        line.hourlyCost = lineHourlyRent(draft, line);
        const ext = ensureProdExt(draft);
        if (!ext.lineExt) ext.lineExt = {};
        const le = ext.lineExt[line.id] || {};
        le.diagnostics = [...(le.diagnostics || []), { at: draft.clock, step: '缩容释放', status: '成功', message: `排空后释放 ${releaseIds.join('、')} ${units} 台（保障预览通过，未强制中断）` }];
        ext.lineExt[line.id] = le;
        return line;
      },
      { action: '缩容', objectType: 'productionLine', objectId: lineId, reason: opts?.reason || '缩容（先预览保障）', after: `释放 ${opts?.units || opts?.nodeIds?.length || 1} 台节点` },
    );
  },

  pauseLine(lineId: string, reason?: string): ProductionLine {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (line.status !== '生产中') throw new Error(`仅生产中生产线可暂停（当前：${line.status}）`);
        const pl = boundProductLineOf(draft, line);
        if (pl) {
          const impact = gapImpactAfter(draft, pl.id, (clone) => {
            const l = findLine(clone, line.id);
            if (l) l.status = '已暂停';
          });
          if (impact.blocked) throw new Error(`暂停被阻止：${impact.note}`);
        }
        const ext = ensureProdExt(draft);
        if (!ext.lineExt) ext.lineExt = {};
        const le = ext.lineExt[line.id] || {};
        le.prePauseStatus = '生产中';
        le.diagnostics = [...(le.diagnostics || []), { at: draft.clock, step: '暂停生产', status: '成功', message: `保留占用，有效产能归零，继续计租（${reason || '计划暂停'}）` }];
        ext.lineExt[line.id] = le;
        line.status = '已暂停';
        line.pausedAt = draft.clock;
        line.updatedAt = draft.clock;
        draft.instances.forEach((i) => {
          if (i.lineId === line.id && i.status === '运行中') i.status = '已停止';
        });
        return line;
      },
      { action: '暂停生产', objectType: 'productionLine', objectId: lineId, reason: reason || 'pause', after: '已暂停：保留占用、有效产能 0、继续计租' },
    );
  },

  resumeLine(lineId: string, reason?: string): ProductionLine {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (line.status !== '已暂停') throw new Error(`仅已暂停生产线可恢复（当前：${line.status}）`);
        const problems: string[] = [];
        line.nodeIds.forEach((nid) => {
          const n = draft.nodes.find((x) => x.id === nid);
          if (!n) problems.push(`节点 ${nid} 不存在`);
          else if (n.health === '故障' || n.health === '未知') problems.push(`节点 ${n.code} 健康状态 ${n.health}`);
          else if (n.leaseEnd && parseTime(n.leaseEnd) <= parseTime(draft.clock)) problems.push(`节点 ${n.code} 租期已到（${n.leaseEnd}）`);
        });
        const recipe = draft.recipes.find((r) => r.id === line.recipeVersionId);
        if (!recipe || recipe.status !== '已发布') problems.push('配方未发布或已停用');
        else if (!unitCapacityForRecipe(draft, recipe).baselineId) problems.push('缺少生效标准基线');
        if (problems.length > 0) {
          const ext = ensureProdExt(draft);
          if (!ext.failures) ext.failures = [];
          ext.failures.push({ at: draft.clock, lineId: line.id, reason: `恢复复核失败：${problems.join('；')}` });
          throw new Error(`恢复复核失败：${problems.join('；')}`);
        }
        const ext = ensureProdExt(draft);
        if (!ext.lineExt) ext.lineExt = {};
        const le = ext.lineExt[line.id] || {};
        le.prePauseStatus = undefined;
        le.diagnostics = [...(le.diagnostics || []), { at: draft.clock, step: '恢复复核', status: '成功', message: '节点/租期/配方复核通过，进入重新预热；预热期间有效产能为 0' }];
        ext.lineExt[line.id] = le;
        line.status = '预热中';
        line.updatedAt = draft.clock;
        draft.instances.forEach((i) => {
          if (i.lineId === line.id && i.status === '已停止') i.status = '预热中';
        });
        void reason;
        return line;
      },
      { action: '恢复生产', objectType: 'productionLine', objectId: lineId, reason: reason || '恢复并重新预热', after: '复核通过，重新预热中' },
    );
  },

  releaseLine(lineId: string, reason?: string): ProductionLine {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (line.status !== '生产中' && line.status !== '已暂停') throw new Error(`仅生产中/已暂停生产线可停产释放（当前：${line.status}）`);
        const pl = boundProductLineOf(draft, line);
        if (pl) {
          const impact = gapImpactAfter(draft, pl.id, (clone) => {
            const l = findLine(clone, line.id);
            if (l) l.status = '已停产';
            clone.lineBindings.forEach((b) => {
              if (b.status === 'active' && b.productionLineId === line.id) {
                b.status = 'ended';
                b.effectiveTo = draft.clock;
                b.endedReason = reason || '停产释放';
              }
            });
          });
          if (impact.blocked) throw new Error(`停产释放被阻止：${impact.note}`);
        }
        const nodeIds = [...line.nodeIds];
        nodeIds.forEach((nid) => {
          const occ = draft.occupancies.find((o) => o.nodeId === nid && o.lineId === line.id && (!o.endedAt || parseTime(o.endedAt) > parseTime(draft.clock)));
          if (occ) {
            occ.endedAt = draft.clock;
            occ.reason = reason || '停产释放';
          }
          const node = draft.nodes.find((n) => n.id === nid);
          if (node) {
            node.usage = '空闲';
            node.status = '空闲';
            node.lineId = null;
          }
          draft.instances.forEach((i) => {
            if (i.lineId === line.id && i.nodeId === nid && i.status !== '已停止') i.status = '已停止';
          });
        });
        line.nodeIds = [];
        line.scale = 0;
        line.targetScale = 0;
        line.pendingScale = 0;
        line.targetInstances = 0;
        line.deployedInstances = 0;
        line.runningInstances = 0;
        line.healthyInstances = 0;
        line.pendingInstances = 0;
        line.status = '已停产';
        line.releasedAt = draft.clock;
        line.hourlyCost = 0;
        line.productLineId = null;
        line.updatedAt = draft.clock;
        draft.lineBindings.forEach((b) => {
          if (b.status === 'active' && b.productionLineId === line.id) {
            b.status = 'ended';
            b.effectiveTo = draft.clock;
            b.endedReason = reason || '停产释放';
          }
        });
        if (pl) {
          const cap = productLineCapacityAt(draft, pl.id, draft.clock);
          pl.standardCapacity = cap.standard;
          pl.validCapacity = cap.effective;
        }
        const ext = ensureProdExt(draft);
        if (!ext.lineExt) ext.lineExt = {};
        const le = ext.lineExt[line.id] || {};
        le.diagnostics = [...(le.diagnostics || []), { at: draft.clock, step: '停产释放', status: '成功', message: `销毁实例、释放节点 ${nodeIds.join('、')}、保留配置；节点继续在租并改计闲置` }];
        ext.lineExt[line.id] = le;
        return line;
      },
      { action: '停产释放', objectType: 'productionLine', objectId: lineId, reason: reason || '停产释放', after: '实例销毁、节点释放、配置保留，节点改计闲置' },
    );
  },

  archiveLine(lineId: string, reason?: string): ProductionLine {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (line.status !== '已停产') throw new Error('仅已停产生产线可归档（需先排空、解绑并释放）');
        if (draft.lineBindings.some((b) => b.status === 'active' && b.productionLineId === line.id)) throw new Error('存在有效产品线关联，需先解绑');
        if (occupiedNow(draft, line.id)) throw new Error('生产线仍有活动占用');
        const occupiedNode = line.nodeIds.find((nid) => draft.occupancies.some((o) => o.nodeId === nid && o.lineId === line.id && (!o.endedAt || parseTime(o.endedAt) > parseTime(draft.clock))));
        if (occupiedNode) throw new Error(`节点 ${occupiedNode} 仍有活动占用，不可归档`);
        line.status = '已归档';
        line.updatedAt = draft.clock;
        const ext = ensureProdExt(draft);
        if (!ext.lineExt) ext.lineExt = {};
        const le = ext.lineExt[line.id] || {};
        le.archivedAt = draft.clock;
        le.diagnostics = [...(le.diagnostics || []), { at: draft.clock, step: '归档', status: '成功', message: `归档后只读保留配置与历史记录（${reason || '永久下线'}）` }];
        ext.lineExt[line.id] = le;
        return line;
      },
      { action: '归档生产线', objectType: 'productionLine', objectId: lineId, reason: reason || '永久下线归档', after: '已归档，只读保留历史' },
    );
  },

  /** 已停产生产线重新部署（按目标规模选机；归档产线不可恢复）。 */
  redeployLine(lineId: string, opts?: { nodeIds?: string[]; units?: number; autoAccept?: boolean; reason?: string }): ProductionLine {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (line.status === '已归档') throw new Error('已归档生产线禁止直接恢复');
        if (line.status !== '已停产' && line.status !== '待部署') throw new Error(`当前状态不可重新部署：${line.status}`);
        const recipe = draft.recipes.find((r) => r.id === line.recipeVersionId);
        if (!recipe || recipe.status !== '已发布') throw new Error('配方未发布或已停用，不能重新部署');
        if (!unitCapacityForRecipe(draft, recipe).baselineId) throw new Error('缺少生效标准基线，不能重新部署');
        const units = Math.max(1, Math.trunc(opts?.units || opts?.nodeIds?.length || 1));
        let nodes: ComputeNode[] = [];
        if (opts?.nodeIds && opts.nodeIds.length > 0) {
          if (opts.nodeIds.length !== units) throw new Error(`已选 ${opts.nodeIds.length} 台节点与目标 ${units} 不一致`);
          for (const nid of opts.nodeIds) {
            const n = draft.nodes.find((x) => x.id === nid || x.code === nid);
            if (!n) throw new Error(`节点不存在：${nid}`);
            if (n.clusterId !== line.clusterId || n.nodeModel !== line.nodeModel) throw new Error(`节点 ${n.code} 集群或机型不符`);
            if (n.usage !== '空闲' || n.health !== '健康' || n.takeoverStatus !== '已接管' || occupiedNow(draft, n.id)) throw new Error(`节点 ${n.code} 非空闲健康整机`);
            if (!n.groupId || !line.groupIds.includes(n.groupId)) throw new Error(`节点 ${n.code} 不在生产线允许的资源组`);
            nodes.push(n);
          }
        } else {
          const free = freeNodesForLine(draft, line);
          if (free.length < units) throw new Error(`无可用空闲节点：需要 ${units} 台 ${line.nodeModel}`);
          nodes = free.slice(0, units);
        }
        line.scale = 0;
        line.targetScale = units;
        line.pendingScale = units;
        line.targetInstances = units;
        line.deployedInstances = 0;
        line.runningInstances = 0;
        line.healthyInstances = 0;
        line.pendingInstances = units;
        line.status = '预热中';
        line.health = '健康';
        line.releasedAt = null;
        line.nodeIds = [];
        allocateNodesToLine(draft, line, nodes, '混合', `${line.code} 重新部署`);
        line.hourlyCost = lineHourlyRent(draft, line);
        recordDeployment(draft, line, { version: nextVersionOfLine(draft, line), reason: '重新部署', nodeIds: [...line.nodeIds] });
        if (opts?.autoAccept) acceptPendingLine(draft, line, '重新部署预热联验通过');
        return line;
      },
      { action: '重新部署生产线', objectType: 'productionLine', objectId: lineId, reason: opts?.reason || '停产/待部署产线重新选机部署', after: '已选机并进入预热' },
    );
  },

  /** 测试/演示辅助：设置某产线可行点（null 恢复线性默认）。 */
  setLineFeasiblePoints(lineId: string, points: Vec[] | null): Vec[] | null {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        const ext = ensureProdExt(draft);
        if (!ext.lineFeasiblePoints) ext.lineFeasiblePoints = {};
        if (points && points.length > 0) ext.lineFeasiblePoints[line.id] = points.map(cloneVec);
        else delete ext.lineFeasiblePoints[line.id];
        return points;
      },
      { action: '配置产线可行点', objectType: 'productionLine', objectId: lineId, reason: 'QA/演示：联合可行点约束', after: points ? `可行点 ${points.length} 个` : '恢复默认线性可行点' },
    );
  },

  /** 测试/演示辅助：设置分离部署产线 KV 传输单元上限（用于 V4-07 仅扩 D 触发传输瓶颈与增量回收）。 */
  setLineTransportLimit(lineId: string, limit: number | null): number | null {
    return tx(
      (draft) => {
        const line = findLine(draft, lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (limit !== null && (!Number.isFinite(limit) || limit < 0)) throw new Error('传输上限必须为非负数');
        const ext = ensureProdExt(draft);
        if (!ext.lineExt) ext.lineExt = {};
        const le = ext.lineExt[line.id] || {};
        le.topology = '分离';
        le.roles = {
          pScale: le.roles?.pScale || 0,
          pPending: le.roles?.pPending || 0,
          pTarget: le.roles?.pTarget || 0,
          dScale: le.roles?.dScale || 0,
          dPending: le.roles?.dPending || 0,
          dTarget: le.roles?.dTarget || 0,
          transportLimit: limit === null ? undefined : Math.trunc(limit),
        };
        ext.lineExt[line.id] = le;
        syncSeparatedRoles(draft, line);
        return limit === null ? null : Math.trunc(limit);
      },
      { action: '配置 KV 传输上限', objectType: 'productionLine', objectId: lineId, reason: '分离部署 KV 传输瓶颈约束', after: limit === null ? '清除上限' : `上限 ${Math.trunc(limit)} 单元` },
    );
  },

  /** 测试/演示辅助：共享传输预算（null 清除；pending=true 表示共享瓶颈缺预算依据）。 */
  setSharedBudget(productLineId: string, budget: Vec | null | { pending: true }): Vec | null {
    return tx(
      (draft) => {
        const pl = findProductLine(draft, productLineId);
        if (!pl) throw new Error(`产品线不存在：${productLineId}`);
        const ext = ensureProdExt(draft);
        if (!ext.sharedBudget) ext.sharedBudget = {};
        if (!ext.sharedBudgetPending) ext.sharedBudgetPending = {};
        if (budget && 'pending' in budget) {
          ext.sharedBudgetPending[pl.id] = true;
          ext.sharedBudget[pl.id] = null;
          return null;
        }
        ext.sharedBudgetPending[pl.id] = false;
        ext.sharedBudget[pl.id] = budget ? cloneVec(budget) : null;
        return budget ? cloneVec(budget) : null;
      },
      { action: '配置共享传输预算', objectType: 'productLine', objectId: productLineId, reason: 'QA/演示：共享预算规则', after: budget ? `预算 ${fmtVec(budget as Vec)}` : '清除预算' },
    );
  },

  /* ---------------- 需求与保障 ---------------- */

  /** 创建需求（默认校验折算后保存为草稿；draft=true 时允许不完整参数保存草稿）。 */
  createDemand(payload: DemandInputPayload): Demand {
    return tx(
      (draft) => {
        const built = buildDemandFields(draft, { ...payload, draft: payload.draft === true });
        const customer = findCustomer(draft, built.customerId);
        if (!customer) throw new Error('客户不存在');
        const used = new Set(draft.demands.map((d) => d.id));
        const n = draft.demands.filter((d) => d.customerId === customer.id).length + 1;
        let seq = n;
        let id = `D-${customer.code}-${String(seq).padStart(2, '0')}`;
        while (used.has(id)) {
          seq += 1;
          id = `D-${customer.code}-${String(seq).padStart(2, '0')}`;
        }
        const demand: Demand = {
          id,
          customerId: built.customerId,
          productLineId: built.productLineId,
          mode: built.mode,
          date: built.date,
          startTime: built.startTime,
          endTime: built.endTime,
          startIso: built.startIso,
          endIso: built.endIso,
          rawSpec: built.rawSpec,
          conversion: built.conversion,
          qualityReq: built.qualityReq,
          requested: built.requested,
          evaluated: null,
          status: '草稿',
          createdAt: draft.clock,
          updatedAt: draft.clock,
          note: payload.note,
        };
        draft.demands.push(demand);
        const ext = ensureProdExt(draft);
        if (!ext.demandExt) ext.demandExt = {};
        ext.demandExt[demand.id] = built.ext;
        return demand;
      },
      { action: '创建生产需求', objectType: 'demand', objectName: '新建需求', after: '需求已保存为草稿' },
    );
  },

  /** 评估保障需求：按全部生效区间逐窗检查，写入最早冲突/最严重缺口/原因/入口。 */
  evaluateDemand(demandId: string): Demand {
    return tx(
      (draft) => evaluateDemandInDraft(draft, demandId),
      { action: '评估生产需求', objectType: 'demand', objectId: demandId, objectName: demandId, after: '完成逐窗评估' },
    );
  },

  /** 复评需求（扩产后回到原需求）。 */
  reevaluateDemand(demandId: string): Demand {
    return tx(
      (draft) => evaluateDemandInDraft(draft, demandId),
      { action: '复评生产需求', objectType: 'demand', objectId: demandId, objectName: demandId, reason: '供给变化后回原需求复评', after: '完成逐窗复评' },
    );
  },

  /**
   * 确认保障：提交时逐窗复核有效产能/联合可行点/共享预算/物理分配去重，
   * 任一失败不部分开通；重复确认不重复预留；记录生效日程与网关限制提示。
   */
  confirmDemand(demandId: string): Reservation {
    const state = getState();
    const existing = state.reservations.find((r) => r.demandId === demandId && r.status !== '已释放' && r.status !== '已取消');
    if (existing) return existing;
    return tx(
      (draft) => {
        const demand = draft.demands.find((d) => d.id === demandId);
        if (!demand) throw new Error(`需求不存在：${demandId}`);
        if (demand.mode !== 'guaranteed') throw new Error('共享需求只参与流量分析，不锁定预留');
        if (demand.status === '已取消' || demand.status === '已失效') throw new Error(`需求${demand.status}，不能确认`);
        if (demand.status === '已确认') {
          const res = draft.reservations.find((r) => r.demandId === demand.id && r.status !== '已释放' && r.status !== '已取消');
          if (res) return res;
          throw new Error('需求已确认但缺少保障记录');
        }
        if (demand.status === '待满足') throw new Error('需求存在缺口（待满足），请先扩产或新建产线后复评');
        if (demand.status !== '可确认' || !demand.evaluated) throw new Error('需求尚未评估，不能确认');
        const pl = findProductLine(draft, demand.productLineId);
        if (!pl) throw new Error('目标产品线不存在');
        if (pl.status !== '已启用' && pl.status !== '降级') throw new Error(`目标产品线未启用（当前：${pl.status}）`);
        const validation = validateDemandSpec(demand.rawSpec);
        if (!validation.ok) throw new Error(`需求参数不合法，不能确认：${validation.errors.join('；')}`);
        const requested = ceilVec(demand.evaluated || validation.vec);
        const windows = demandWindowList(draft, demand);
        if (windows.length === 0) throw new Error('需求缺少生效时间窗');
        const lastEnd = windows[windows.length - 1].endIso;
        if (parseTime(draft.clock) >= parseTime(lastEnd)) throw new Error('需求已到期，不能确认');
        const ext = ensureProdExt(draft);
        const ded = ext.demandExt?.[demand.id] || {};
        const dup = duplicateSupplyKeyConflict(draft, demand.id, ded.supplyKey, windows);
        if (dup) throw new Error(`重复端点/物理分配：与既有保障 ${dup.id} 共享同一供给（${ded.supplyKey}），不得新增产能；可复用既有保障`);
        const check = checkCapacityPlan(draft, pl.id, windows, requested, { excludeDemandId: demand.id, excludeIds: demandExcludeSet(draft, demand.id) });
        if (!check.ok) throw new Error(`确认失败（不部分开通）：${check.failure}`);
        const actor = currentActor(draft, getRole());
        const usedResIds = new Set(draft.reservations.map((r) => r.id));
        if (!ext.reservationExt) ext.reservationExt = {};
        const created: Reservation[] = [];
        windows.forEach((w) => {
          const resId = nextNumberId(usedResIds, 'RES-', draft.reservations.length + 1);
          usedResIds.add(resId);
          const cap = plCapacityAt(draft, pl.id, w.startIso);
          const basisLines = cap.lines.map((l) => `${l.code} ${fmtVec(l.effective)}`).join(' + ');
          const reservation: Reservation = {
            id: resId,
            demandId: demand.id,
            customerId: demand.customerId,
            productLineId: pl.id,
            guaranteed: cloneVec(requested),
            startIso: w.startIso,
            endIso: w.endIso,
            status: parseTime(draft.clock) < parseTime(w.startIso) ? '未来生效' : '生效',
            supplyBasis: `${pl.code} 有效产能经逐窗复核（${basisLines}）；联合可行点通过${ded.supplyKey ? `；供给 ${ded.supplyKey}` : ''}；已预留，网关未启用客户优先调度`,
            createdAt: draft.clock,
            confirmedBy: actor.name,
            note: '已预留，网关未启用客户优先调度',
          };
          draft.reservations.push(reservation);
          ext.reservationExt![resId] = { changes: [] };
          created.push(reservation);
        });
        const schedule = windows.map((w) => `${fmtIsoShort(w.startIso)}–${fmtIsoShort(w.endIso)}`).join('、');
        demand.status = '已确认';
        demand.evaluated = cloneVec(requested);
        demand.evaluation = {
          evaluatedAt: draft.clock,
          gap: { ...ZERO_VEC },
          earliestConflict: null,
          note: `已确认保障 ${fmtVec(requested)}；生效日程 ${schedule}；已预留，网关未启用客户优先调度`,
        };
        demand.updatedAt = draft.clock;
        if (!ext.demandEval) ext.demandEval = {};
        ext.demandEval[demand.id] = {
          evaluatedAt: draft.clock,
          demandId: demand.id,
          windows: check.windows,
          earliestConflict: null,
          worstGap: { ...ZERO_VEC },
          requested: cloneVec(requested),
          resolved: true,
          reason: demand.evaluation?.note || '',
          jointOk: true,
          entries: demandEvalEntries(draft, pl.id, demand.id, { resolved: true, worstGap: ZERO_VEC }, windows),
        };
        if (!ext.demandExt) ext.demandExt = {};
        ext.demandExt[demand.id] = { ...ded, basis: validation.basis, assumptions: validation.assumptions, endDate: ded.endDate };
        return created[0];
      },
      {
        action: '确认保障',
        objectType: 'demand',
        objectId: demandId,
        objectName: demandId,
        reason: '复评满足并确认保障',
        after: '生成保障预留记录（已预留，网关未启用客户优先调度）',
      },
    );
  },

  /** 变更需求：按替换后的净占用复核全部窗口；失败保留旧保障，成功替换并提供变更历史。 */
  changeDemand(demandId: string, patch: Partial<DemandInputPayload> & { reason?: string }): Demand {
    return tx(
      (draft) => {
        const demand = draft.demands.find((d) => d.id === demandId);
        if (!demand) throw new Error(`需求不存在：${demandId}`);
        if (demand.status === '已取消' || demand.status === '已失效') throw new Error(`需求${demand.status}，不可变更`);
        const oldWindows = demandWindowList(draft, demand);
        const oldLastEnd = oldWindows[oldWindows.length - 1]?.endIso || demand.endIso;
        if (demand.status === '已确认' && parseTime(draft.clock) >= parseTime(oldLastEnd)) throw new Error('需求已到期，不可变更');
        const built = buildDemandFields(
          draft,
          {
            customerId: demand.customerId,
            productLineId: demand.productLineId,
            mode: patch.mode ?? demand.mode,
            date: patch.date,
            endDate: patch.endDate,
            startTime: patch.startTime,
            endTime: patch.endTime,
            rawSpec: patch.rawSpec,
            qualityReq: patch.qualityReq,
            note: patch.note,
            supplyKey: patch.supplyKey,
            draft: false,
          },
          demand,
        );
        const validation = validateDemandSpec(built.rawSpec);
        if (!validation.ok) throw new Error(`变更参数不合法（保留旧保障）：${validation.errors.join('；')}`);
        const requested = ceilVec(validation.vec);
        const pl = findProductLine(draft, built.productLineId);
        if (!pl) throw new Error('目标产品线不存在');
        const oldReservations = draft.reservations.filter((r) => r.demandId === demand.id && r.status !== '已释放' && r.status !== '已取消');
        const futureOld = oldReservations.filter((r) => parseTime(r.endIso) > parseTime(draft.clock));
        const dupKey = duplicateSupplyKeyConflict(
          draft,
          demand.id,
          built.ext.supplyKey,
          built.windows,
        );
        if (dupKey) throw new Error(`变更复核失败（保留旧保障）：重复端点/物理分配（与 ${dupKey.id} 共享 ${built.ext.supplyKey}）`);
        let detail: DemandEvalDetail | null = null;
        if (built.mode === 'guaranteed') {
          const excludeIds = new Set(futureOld.map((r) => r.id));
          const check = checkCapacityPlan(draft, pl.id, built.windows, requested, { excludeDemandId: demand.id, excludeIds });
          if (!check.ok) throw new Error(`变更复核失败（保留旧保障）：${check.failure}`);
          detail = evaluateDemandAgainst(draft, { ...demand, rawSpec: built.rawSpec, startIso: built.startIso, endIso: built.endIso, productLineId: pl.id }, requested, { excludeDemandId: demand.id, excludeIds }, built.windows);
        } else {
          const ws: DemandWindowEval[] = built.windows.map((w) => {
            const chk = checkReservationsAtWindow(draft, pl.id, w.startIso, w.endIso, requested, { excludeDemandId: demand.id });
            return { startIso: w.startIso, endIso: w.endIso, effective: chk.effective, guaranteed: chk.guaranteed, remaining: chk.remaining, requested: cloneVec(requested), gap: vSubClampZero(requested, chk.remaining), jointOk: true, note: '共享需求只参与流量分析，不扣减、不锁定' };
          });
          const first = ws[0];
          detail = {
            evaluatedAt: draft.clock,
            demandId: demand.id,
            windows: ws,
            earliestConflict: null,
            worstGap: first ? first.gap : { ...ZERO_VEC },
            requested: cloneVec(requested),
            resolved: true,
            reason: `共享需求只参与流量分析，不扣减、不锁定；当前参考剩余 ${fmtVec(first?.remaining || ZERO_VEC)}`,
            jointOk: true,
            entries: [{ kind: 'ledger', label: '查看产能台账', path: `/production/ledger?productLine=${encodeURIComponent(pl.id)}&from=${encodeURIComponent(built.windows[0].startIso)}&to=${encodeURIComponent(built.windows[built.windows.length - 1].endIso)}` }],
          };
        }
        const ext = ensureProdExt(draft);
        const ded: DemandExtEntry = ext.demandExt?.[demand.id] || {};
        const beforeText = `${demand.mode === 'guaranteed' ? '保障' : '共享'} ${fmtVec(demand.evaluated ?? demand.requested)}，${demand.date} ${demand.startTime}–${demand.endTime}`;
        const afterText = `${built.mode === 'guaranteed' ? '保障' : '共享'} ${fmtVec(requested)}，${built.date} ${built.startTime}–${built.endTime}`;
        if (demand.status === '已确认' && built.mode === 'guaranteed') {
          // 仅替换未来保障：先扣自身原分配后校验新分配
          const usedResIds = new Set(draft.reservations.map((r) => r.id));
          if (!ext.reservationExt) ext.reservationExt = {};
          built.windows.forEach((w, idx) => {
            const targetRes = futureOld[idx];
            if (targetRes) {
              const before = `${fmtVec(targetRes.guaranteed)} ${fmtIsoShort(targetRes.startIso)}–${fmtIsoShort(targetRes.endIso)}`;
              const resext = ext.reservationExt![targetRes.id] || { changes: [] };
              resext.changes = [...(resext.changes || []), { at: draft.clock, before, after: `${fmtVec(requested)} ${fmtIsoShort(w.startIso)}–${fmtIsoShort(w.endIso)}`, reason: patch.reason || '需求变更' }];
              ext.reservationExt![targetRes.id] = resext;
              targetRes.guaranteed = cloneVec(requested);
              targetRes.startIso = w.startIso;
              targetRes.endIso = w.endIso;
              targetRes.status = parseTime(draft.clock) < parseTime(w.startIso) ? '未来生效' : '生效';
              targetRes.supplyBasis = `${pl.code} 有效产能经变更净占用复核通过；已预留，网关未启用客户优先调度`;
              targetRes.note = '已预留，网关未启用客户优先调度';
            } else {
              const resId = nextNumberId(usedResIds, 'RES-', draft.reservations.length + 1);
              usedResIds.add(resId);
              draft.reservations.push({
                id: resId,
                demandId: demand.id,
                customerId: demand.customerId,
                productLineId: pl.id,
                guaranteed: cloneVec(requested),
                startIso: w.startIso,
                endIso: w.endIso,
                status: parseTime(draft.clock) < parseTime(w.startIso) ? '未来生效' : '生效',
                supplyBasis: `${pl.code} 有效产能经变更净占用复核通过；已预留，网关未启用客户优先调度`,
                createdAt: draft.clock,
                confirmedBy: currentActor(draft, getRole()).name,
                note: '已预留，网关未启用客户优先调度',
              });
              ext.reservationExt![resId] = { changes: [] };
            }
          });
          // 超出新窗口数的旧未来保障：未开始则取消未来段；已开始则截断到当前时刻保留历史
          futureOld.slice(built.windows.length).forEach((r) => {
            if (parseTime(r.startIso) >= parseTime(draft.clock)) {
              r.status = '已释放';
              r.releasedAt = draft.clock;
              r.releaseReason = '变更后窗口缩减';
              ext.reservationExt![r.id] = { ...(ext.reservationExt![r.id] || { changes: [] }), release: { at: draft.clock, fromIso: r.startIso, reason: '变更后窗口缩减' } };
            } else {
              r.endIso = draft.clock;
              r.releaseReason = '变更后窗口缩减（仅释放未来时段）';
              ext.reservationExt![r.id] = { ...(ext.reservationExt![r.id] || { changes: [] }), release: { at: draft.clock, fromIso: draft.clock, reason: '变更后窗口缩减（仅释放未来时段）' } };
            }
          });
        }
        demand.mode = built.mode;
        demand.date = built.date;
        demand.startTime = built.startTime;
        demand.endTime = built.endTime;
        demand.startIso = built.startIso;
        demand.endIso = built.endIso;
        demand.rawSpec = built.rawSpec;
        demand.conversion = built.conversion;
        demand.requested = requested;
        demand.evaluated = cloneVec(requested);
        demand.updatedAt = draft.clock;
        if (patch.note !== undefined) demand.note = patch.note;
        if (patch.qualityReq) demand.qualityReq = patch.qualityReq;
        const changeHistory = [...(ded.changeHistory || []), { at: draft.clock, before: beforeText, after: afterText, reason: patch.reason }];
        if (!ext.demandExt) ext.demandExt = {};
        ext.demandExt[demand.id] = { ...built.ext, ...ded, endDate: built.endDate, startTime: built.startTime, endTime: built.endTime, basis: built.ext.basis, assumptions: built.ext.assumptions, hitRate: built.ext.hitRate, hit: built.ext.hit, miss: built.ext.miss, supplyKey: built.ext.supplyKey, changeHistory };
        if (!ext.demandEval) ext.demandEval = {};
        ext.demandEval[demand.id] = detail;
        if (demand.status === '已确认') {
          if (built.mode === 'guaranteed') {
            demand.status = '已确认';
            demand.evaluation = {
              evaluatedAt: draft.clock,
              gap: { ...ZERO_VEC },
              earliestConflict: null,
              note: `已按变更后净占用复核通过并替换保障 ${fmtVec(requested)}；已预留，网关未启用客户优先调度`,
            };
          } else {
            // 保障变更为共享：释放原未来保障，不追溯历史
            futureOld.forEach((r) => {
              if (parseTime(r.startIso) >= parseTime(draft.clock)) {
                r.status = '已释放';
                r.releasedAt = draft.clock;
                r.releaseReason = '变更为共享需求';
              } else {
                r.endIso = draft.clock;
                r.releaseReason = '变更为共享需求（仅释放未来时段）';
              }
            });
            demand.status = '待评估';
            demand.evaluation = { evaluatedAt: draft.clock, gap: detail.worstGap, earliestConflict: null, note: detail.reason };
          }
        } else if (built.mode === 'shared') {
          demand.status = '待评估';
          demand.evaluation = { evaluatedAt: draft.clock, gap: detail.worstGap, earliestConflict: null, note: detail.reason };
        } else {
          demand.status = detail.resolved ? '可确认' : '待满足';
          demand.evaluation = { evaluatedAt: draft.clock, gap: detail.worstGap, earliestConflict: detail.earliestConflict, note: detail.reason };
        }
        return demand;
      },
      { action: '变更需求', objectType: 'demand', objectId: demandId, reason: patch.reason || '需求变更（替换后净占用复核）', after: '已按净占用复核并更新' },
    );
  },

  /** 取消需求：仅释放对应未来时段，不追溯历史；失效/取消记录保留可查。 */
  cancelDemand(demandId: string, reason?: string): Demand {
    return tx(
      (draft) => {
        const demand = draft.demands.find((d) => d.id === demandId);
        if (!demand) throw new Error(`需求不存在：${demandId}`);
        if (demand.status === '已取消') return demand;
        if (demand.status === '已失效') throw new Error('需求已失效，不可取消');
        const ext = ensureProdExt(draft);
        if (!ext.reservationExt) ext.reservationExt = {};
        const nowMs = parseTime(draft.clock);
        const reasonText = reason || '操作员取消需求';
        draft.reservations.forEach((r) => {
          if (r.demandId !== demand.id) return;
          if (r.status === '已释放' || r.status === '已取消') return;
          if (parseTime(r.endIso) <= nowMs) return;
          if (nowMs <= parseTime(r.startIso)) {
            r.status = '已取消';
            r.releasedAt = draft.clock;
            r.releaseReason = reasonText;
            ext.reservationExt![r.id] = { ...(ext.reservationExt![r.id] || { changes: [] }), release: { at: draft.clock, fromIso: r.startIso, reason: reasonText, kind: 'cancel' } };
            r.note = `${r.note || ''}；已取消未来时段（${reasonText}）`;
          } else {
            // 已开始：仅截断释放未来时段，历史时间段保留
            const fromIso = draft.clock;
            r.endIso = draft.clock;
            r.releaseReason = reasonText;
            ext.reservationExt![r.id] = { ...(ext.reservationExt![r.id] || { changes: [] }), release: { at: draft.clock, fromIso, reason: reasonText, kind: 'cancel' } };
            r.note = `已释放 ${fmtIsoShort(fromIso)} 之后的未来时段（${reasonText}）；历史保障保留`;
          }
        });
        demand.status = '已取消';
        demand.updatedAt = draft.clock;
        const ded: DemandExtEntry = ext.demandExt?.[demand.id] || {};
        if (!ext.demandExt) ext.demandExt = {};
        ext.demandExt[demand.id] = { ...ded, cancelReason: reasonText, cancelledAt: draft.clock };
        if (demand.evaluation) {
          demand.evaluation = { ...demand.evaluation, note: `${demand.evaluation.note || ''}；已取消（${reasonText}），仅释放未来时段，不追溯历史` };
        }
        return demand;
      },
      { action: '取消需求', objectType: 'demand', objectId: demandId, reason: reason || '取消需求', after: '仅释放未来时段，历史保留' },
    );
  },

  /** 从保障记录释放未来时段（原因必填）；历史时段不追溯。 */
  releaseReservation(reservationId: string, payload?: string | { reason: string }): Reservation {
    const reasonArg = typeof payload === 'string' ? payload : payload?.reason;
    return tx(
      (draft) => {
        const reason = (reasonArg || '').trim();
        if (!reason) throw new Error('释放原因必填');
        const r = draft.reservations.find((x) => x.id === reservationId);
        if (!r) throw new Error(`保障记录不存在：${reservationId}`);
        if (r.status === '已释放' || r.status === '已取消') return r;
        const nowMs = parseTime(draft.clock);
        if (parseTime(r.endIso) <= nowMs) throw new Error('保障已到期，无可释放的未来时段');
        const ext = ensureProdExt(draft);
        if (!ext.reservationExt) ext.reservationExt = {};
        if (nowMs <= parseTime(r.startIso)) {
          r.status = '已释放';
          r.releasedAt = draft.clock;
          r.releaseReason = reason;
          ext.reservationExt[r.id] = { ...(ext.reservationExt[r.id] || { changes: [] }), release: { at: draft.clock, fromIso: r.startIso, reason, kind: 'release' } };
        } else {
          r.endIso = draft.clock;
          r.releaseReason = reason;
          ext.reservationExt[r.id] = { ...(ext.reservationExt[r.id] || { changes: [] }), release: { at: draft.clock, fromIso: draft.clock, reason, kind: 'release' } };
          r.note = `已释放 ${fmtIsoShort(draft.clock)} 之后未来时段（${reason}）；历史保留`;
        }
        const demand = draft.demands.find((d) => d.id === r.demandId);
        const remainingFuture = draft.reservations.some((x) => x.demandId === r.demandId && x.id !== r.id && x.status !== '已释放' && x.status !== '已取消' && parseTime(x.endIso) > parseTime(draft.clock));
        if (demand && !remainingFuture) {
          demand.status = '已取消';
          demand.updatedAt = draft.clock;
          if (demand.evaluation) demand.evaluation = { ...demand.evaluation, note: `保障 ${r.id} 已释放（${reason}），仅释放未来时段，历史保留` };
        }
        return r;
      },
      { action: '释放保障', objectType: 'reservation', objectId: reservationId, reason: reasonArg || '释放未来时段', after: '仅释放未来时段，历史保留' },
    );
  },
};

/* ================================================================== */
/* Selectors 导出                                                       */
/* ================================================================== */

export const productionSelectors = {
  productLines: (s: V4State) => s.productLines,
  productionLines: (s: V4State) => s.productionLines,
  customers: (s: V4State) => s.customers,
  demands: (s: V4State) => s.demands,
  reservations: (s: V4State) => s.reservations,
  lineById: (s: V4State, id: string) => s.productionLines.find((l) => l.id === id || l.code === id) || null,
  demandById: (s: V4State, id: string) => s.demands.find((d) => d.id === id) || null,
  customerById: (s: V4State, id: string) => s.customers.find((c) => c.id === id || c.code === id) || null,
  linesOfProductLine: (s: V4State, productLineId: string) => s.productionLines.filter((l) => l.productLineId === productLineId),

  productLineViews: (s: V4State) => s.productLines.map((p) => productLineView(s, p.id)).filter((v): v is ProductLineView => !!v),
  productLineView,
  admissionChecks: (s: V4State, productLineId: string, lineId: string) => {
    const pl = findProductLine(s, productLineId);
    const line = findLine(s, lineId);
    if (!pl || !line) return { ok: false, checks: [], failures: ['产品线或生产线不存在'] } as AdmissionResult;
    return admissionChecksFor(s, pl, line);
  },
  productLineCandidates: (s: V4State, productLineId: string) => {
    const pl = findProductLine(s, productLineId);
    if (!pl) return [];
    return productLineCandidateChecks(s, pl);
  },

  lineViews: (s: V4State) => s.productionLines.map((l) => productionLineView(s, l.id)).filter((v): v is ProductionLineView => !!v),
  lineView: productionLineView,
  lineRoleCounts: (s: V4State, lineId: string) => {
    const line = findLine(s, lineId);
    return line ? lineRoleCounts(s, line) : null;
  },
  linePreview: (s: V4State, params: Parameters<typeof buildLinePreview>[1]) => buildLinePreview(s, params),
  actionPreview: previewLineAction,
  lineDeployments: (s: V4State, lineId: string) => {
    const line = findLine(s, lineId);
    return line ? deploymentHistoryOf(s, line) : null;
  },
  lineDiagnostics: (s: V4State, lineId: string) => {
    const line = findLine(s, lineId);
    return line ? readProdExt(s).lineExt?.[line.id]?.diagnostics || [] : [];
  },
  lineCost: (s: V4State, lineId: string) => {
    const line = findLine(s, lineId);
    return line ? lineCostOf(s, line) : null;
  },
  candidateNodes: (s: V4State, lineId: string) => {
    const line = findLine(s, lineId);
    return line ? freeNodesForLine(s, line).map(nodeBrief) : [];
  },

  customerViews: (s: V4State) => s.customers.map((c) => customerViewOf(s, c.id)).filter((v): v is CustomerView => !!v),
  customerView: customerViewOf,
  customerDedupCheck: (s: V4State, source: string, externalId?: string, excludeId?: string) => {
    const ext = (externalId || '').trim();
    if (!ext) return null;
    return s.customers.find((c) => c.id !== excludeId && c.source === source && c.externalId === ext) || null;
  },
  isCustomerAuthorized,

  demandViews: demandViewsOf,
  demandView: demandViewOf,
  demandStatusView: (s: V4State, demandId: string) => {
    const d = findDemand(s, demandId);
    if (!d) return null;
    return demandStatusInfo(s, d, readProdExt(s).demandExt?.[d.id] || {});
  },
  demandEvaluation: evaluateDemandDraft,
  demandWindows: demandWindowList,
  demandSample: demandSampleForState,
  suggestExpansion: (s: V4State, productLineId: string, gap: Vec) => suggestExpansion(s, productLineId, gap),

  reservationViews: reservationViewsOf,

  ledgerDetail,
  plantLedgerOverview,
};
