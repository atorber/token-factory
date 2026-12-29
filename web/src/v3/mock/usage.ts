import type { RequestRecord, UsageRow, V3State } from './types';
import { DAY_MS, addDays, dayEndMs, dayStartMs, parseMs, shParts, splitHourly, toShDay } from './time';
import { deptForAppId, deptOfRequest, deptOfUsageRow } from './depts';

export interface UsageFilter {
  /** 部门筛选（新口径主维度）。 */
  depts?: string[];
  /** 旧应用筛选（兼容；按 appId→部门映射后仍可命中新部门行）。 */
  appIds?: string[];
  serviceIds?: string[];
  lineId?: string;
}

export interface UsageSummary {
  from: string;
  to: string;
  accepted: number;
  success: number;
  failed: number;
  rejected: number;
  running: number;
  input: number;
  hit: number;
  output: number;
  total: number;
  successRate: number | null;
  hitRate: number | null;
  unknownUsageCount: number;
  rows: Array<UsageRow & { day: string; total: number; simulated: boolean; source: 'aggregate' | 'requests' | 'generated' }>;
}

export function clockDay(state: V3State): string {
  return toShDay(parseMs(state.clock));
}

function matchFilter(row: { appId?: string; dept?: string; serviceId: string }, f?: UsageFilter, apps?: V3State['apps']): boolean {
  if (!f) return true;
  if (f.depts) {
    const dept = (row.dept && row.dept.trim()) || deptForAppId(row.appId, apps);
    if (!f.depts.includes(dept)) return false;
  }
  if (f.appIds) {
    if (row.appId && f.appIds.includes(row.appId)) {
      // direct match on legacy appId
    } else {
      const dept = (row.dept && row.dept.trim()) || deptForAppId(row.appId, apps);
      const appDepts = f.appIds.map((a) => deptForAppId(a, apps));
      if (!appDepts.includes(dept)) return false;
    }
  }
  if (f.serviceIds && !f.serviceIds.includes(row.serviceId)) return false;
  return true;
}

function isRealRequest(r: RequestRecord): boolean {
  return !r.isSample && !r.inAggregate;
}

/** 确定性生成历史日用量（以昨日结构为底，按日期稳定缩放，标明模拟）。 */
function historicalRows(state: V3State, day: string): { rows: UsageRow[]; simulated: boolean } {
  const base = state.usageDays['2027-01-01'];
  if (!base) return { rows: [], simulated: true };
  const dayNum = Math.floor(dayStartMs(day) / DAY_MS);
  const factor = 0.8 + ((Math.abs(dayNum * 19 + 7) % 26) / 100); // 0.80 ~ 1.05
  const rows: UsageRow[] = base.rows.map((r) => {
    const accepted = Math.round(r.accepted * factor);
    const success = Math.round(r.success * factor);
    return {
      appId: r.appId || '', dept: r.dept || deptForAppId(r.appId, state.apps), serviceId: r.serviceId,
      accepted, success: Math.min(success, accepted),
      input: Math.round(r.input * factor),
      hit: Math.round(r.hit * factor),
      output: Math.round(r.output * factor),
    };
  });
  return { rows, simulated: true };
}

/** 某自然日的用量行：今日来自真实请求；昨日来自汇总底稿；更早日期来自确定性历史（标明模拟）。 */
export function computeDayUsage(state: V3State, day: string, filter?: UsageFilter): { rows: Array<UsageRow & { simulated: boolean; source: UsageSummary['rows'][number]['source'] }>; simulated: boolean } {
  const today = clockDay(state);
  const realOnDay = state.requests.filter((r) => isRealRequest(r) && toShDay(parseMs(r.timestamp)) === day);
  const agg = state.usageDays[day];
  if (day === today) {
    // 今日：按部门/服务汇总真实请求（拒绝单列，计入 accepted 的仅为已受理结束的请求）。
    const map = new Map<string, UsageRow & { simulated: boolean; source: 'requests' }>();
    for (const r of realOnDay) {
      if (r.status === 'rejected') continue;
      if (!matchFilter(r, filter, state.apps)) continue;
      const dept = deptOfRequest(r, state.apps);
      const key = `${dept}|${r.serviceId}`;
      const cur = map.get(key) || { appId: '', dept, serviceId: r.serviceId, accepted: 0, success: 0, input: 0, hit: 0, output: 0, simulated: false, source: 'requests' as const };
      if (r.status === 'success' || r.status === 'failed') cur.accepted += 1;
      if (r.status === 'success') cur.success += 1;
      if (r.usageKnown) { cur.input += r.inputTokens; cur.hit += r.hitTokens; cur.output += r.outputTokens; }
      map.set(key, cur);
    }
    return { rows: [...map.values()], simulated: false };
  }
  if (agg) {
    const norm = agg.rows.map((r) => ({ ...r, dept: r.dept || deptForAppId(r.appId, state.apps) }));
    return {
      rows: norm.filter((r) => matchFilter(r, filter, state.apps)).map((r) => ({ ...r, simulated: agg.simulated, source: 'aggregate' as const })),
      simulated: agg.simulated,
    };
  }
  if (realOnDay.length > 0) {
    const map = new Map<string, UsageRow & { simulated: boolean; source: 'requests' }>();
    for (const r of realOnDay) {
      if (r.status === 'rejected' || !matchFilter(r, filter, state.apps)) continue;
      const dept = deptOfRequest(r, state.apps);
      const key = `${dept}|${r.serviceId}`;
      const cur = map.get(key) || { appId: '', dept, serviceId: r.serviceId, accepted: 0, success: 0, input: 0, hit: 0, output: 0, simulated: false, source: 'requests' as const };
      if (r.status === 'success' || r.status === 'failed') cur.accepted += 1;
      if (r.status === 'success') cur.success += 1;
      if (r.usageKnown) { cur.input += r.inputTokens; cur.hit += r.hitTokens; cur.output += r.outputTokens; }
      map.set(key, cur);
    }
    return { rows: [...map.values()], simulated: false };
  }
  // 今天之后（未来）或早于任何历史底稿的无数据日。
  if (day > today) return { rows: [], simulated: false };
  const hist = historicalRows(state, day);
  return {
    rows: hist.rows.filter((r) => matchFilter(r, filter, state.apps)).map((r) => ({ ...r, simulated: true, source: 'generated' as const })),
    simulated: true,
  };
}

export function computeUsageForRange(
  state: V3State,
  fromIsoOrMs: string | number,
  toIsoOrMs: string | number,
  filter?: UsageFilter,
): UsageSummary {
  const from = typeof fromIsoOrMs === 'number' ? fromIsoOrMs : parseMs(fromIsoOrMs);
  const to = typeof toIsoOrMs === 'number' ? toIsoOrMs : parseMs(toIsoOrMs);
  const today = clockDay(state);
  const rowsOut: UsageSummary['rows'] = [];
  let accepted = 0, success = 0, failed = 0, rejected = 0, running = 0;
  let input = 0, hit = 0, output = 0, unknown = 0;

  if (to > from) {
    let cur = toShDay(from);
    const lastDay = toShDay(to - 1);
    let guard = 0;
    while (cur <= lastDay && guard < 400) {
      guard += 1;
      const isToday = cur === today;
      if (isToday) {
        // 今日按窗口精确筛请求。
        const reqs = state.requests.filter((r) => isRealRequest(r) && toShDay(parseMs(r.timestamp)) === cur && parseMs(r.timestamp) >= from && parseMs(r.timestamp) <= to && matchFilter(r, filter, state.apps));
        for (const r of reqs) {
          if (filter?.lineId && r.lineId !== filter.lineId) continue;
          if (r.status === 'rejected') continue;
          if (r.status === 'running' || r.status === 'accepted') { running += 1; continue; }
          const dept = deptOfRequest(r, state.apps);
          let row = rowsOut.find((x) => x.day === cur && (x.dept || deptForAppId(x.appId, state.apps)) === dept && x.serviceId === r.serviceId);
          if (!row) {
            row = { day: cur, appId: '', dept, serviceId: r.serviceId, accepted: 0, success: 0, input: 0, hit: 0, output: 0, total: 0, simulated: false, source: 'requests' };
            rowsOut.push(row);
          }
          row.accepted += 1;
          if (r.status === 'success') row.success += 1;
          if (r.usageKnown) { row.input += r.inputTokens; row.hit += r.hitTokens; row.output += r.outputTokens; }
          row.total = row.input + row.output;
          accepted += 1;
          if (r.status === 'success') success += 1;
          else failed += 1;
          if (r.usageKnown) { input += r.inputTokens; hit += r.hitTokens; output += r.outputTokens; }
          else unknown += 1;
        }
        // rejected in today's requests also respect lineId filter
      } else {
        const dayRes = computeDayUsage(state, cur, filter);
        for (const r of dayRes.rows) {
          if (filter?.lineId) continue; // 历史汇总粒度不含产线维度
          const row = { ...r, day: cur, total: r.input + r.output };
          rowsOut.push(row);
          accepted += r.accepted;
          success += r.success;
          failed += r.accepted - r.success;
          input += r.input; hit += r.hit; output += r.output;
        }
      }
      cur = addDays(cur, 1);
    }
  }
  // 今日拒绝计数（状态为 rejected 的请求，不受窗口外请求干扰）。
  for (const r of state.requests) {
    if (!isRealRequest(r)) continue;
    if (r.status !== 'rejected') continue;
    const ts = parseMs(r.timestamp);
    if (ts < from || ts > to) continue;
    if (!matchFilter(r, filter, state.apps)) continue;
    if (filter?.lineId && r.lineId !== filter.lineId) continue;
    rejected += 1;
  }
  return {
    from: typeof fromIsoOrMs === 'number' ? new Date(from).toISOString() : String(fromIsoOrMs),
    to: typeof toIsoOrMs === 'number' ? new Date(to).toISOString() : String(toIsoOrMs),
    accepted, success, failed, rejected, running,
    input, hit, output, total: input + output,
    successRate: accepted > 0 ? success / accepted : null,
    hitRate: input > 0 ? hit / input : null,
    unknownUsageCount: unknown,
    rows: rowsOut,
  };
}

export interface HourlyPoint {
  hour: number;
  input: number;
  hit: number;
  output: number;
  accepted: number;
  success: number;
  total: number;
  simulated: boolean;
}

/** 某日 24 小时趋势（昨日按 20/50/30 规则拆分，今日按真实请求小时聚合）。 */
export function computeHourlyUsage(state: V3State, day: string, filter?: UsageFilter): { points: HourlyPoint[]; simulated: boolean; hasData: boolean } {
  const today = clockDay(state);
  const points: HourlyPoint[] = Array.from({ length: 24 }, (_, hour) => ({ hour, input: 0, hit: 0, output: 0, accepted: 0, success: 0, total: 0, simulated: false }));
  if (day === today) {
    for (const r of state.requests) {
      if (!isRealRequest(r)) continue;
      if (toShDay(parseMs(r.timestamp)) !== day) continue;
      if (!matchFilter(r, filter, state.apps)) continue;
      if (r.status === 'rejected') continue;
      const h = shParts(parseMs(r.timestamp)).h;
      if (r.status === 'success' || r.status === 'failed') points[h].accepted += 1;
      if (r.status === 'success') points[h].success += 1;
      if (r.usageKnown) { points[h].input += r.inputTokens; points[h].hit += r.hitTokens; points[h].output += r.outputTokens; }
    }
    for (const p of points) p.total = p.input + p.output;
    return { points, simulated: false, hasData: points.some((p) => p.accepted > 0) };
  }
  const agg = state.usageDays[day];
  let rows: UsageRow[] = [];
  let simulated = false;
  if (agg) { rows = agg.rows.filter((r) => matchFilter(r, filter, state.apps)); simulated = agg.simulated; }
  else if (day < today) {
    const hist = historicalRows(state, day);
    rows = hist.rows.filter((r) => matchFilter(r, filter, state.apps));
    simulated = true;
  }
  for (const r of rows) {
    const inp = splitHourly(r.input);
    const hit = splitHourly(r.hit);
    const out = splitHourly(r.output);
    const acc = splitHourly(r.accepted);
    const suc = splitHourly(r.success);
    for (let h = 0; h < 24; h++) {
      points[h].input += inp[h]; points[h].hit += hit[h]; points[h].output += out[h];
      points[h].accepted += acc[h]; points[h].success += suc[h];
    }
  }
  for (const p of points) { p.total = p.input + p.output; p.simulated = simulated; }
  return { points, simulated, hasData: rows.length > 0 };
}

export interface RequestStats {
  from: string;
  to: string;
  windowSeconds: number;
  totalEvents: number;
  accepted: number;
  success: number;
  failed: number;
  rejected: number;
  running: number;
  successRate: number | null;
  hitRate: number | null;
  input: number;
  hit: number;
  output: number;
  total: number;
  peakConcurrency: number;
  firstTokenSamples: number;
  avgFirstTokenLatencyMs: number | null;
  throughputInput: number;
  throughputOutput: number;
  unknownUsageCount: number;
  byLine: Array<{ lineId: string; input: number; hit: number; output: number; accepted: number; success: number }>;
  byApp: Array<{ appId: string; input: number; hit: number; output: number; accepted: number; success: number }>;
  byDept: Array<{ dept: string; input: number; hit: number; output: number; accepted: number; success: number }>;
  byService: Array<{ serviceId: string; input: number; hit: number; output: number; accepted: number; success: number }>;
}

export function filterRequests(state: V3State, opts: {
  fromMs?: number; toMs?: number; depts?: string[]; appIds?: string[]; serviceIds?: string[];
  lineId?: string; status?: string; includeSamples?: boolean;
}): RequestRecord[] {
  return state.requests.filter((r) => {
    if (!opts.includeSamples && !isRealRequest(r)) return false;
    const ts = parseMs(r.timestamp);
    if (opts.fromMs !== undefined && ts < opts.fromMs) return false;
    if (opts.toMs !== undefined && ts > opts.toMs) return false;
    if (opts.depts && !opts.depts.includes(deptOfRequest(r, state.apps))) return false;
    if (opts.appIds && !opts.appIds.includes(r.appId)) {
      if (!opts.appIds.map((a) => deptForAppId(a, state.apps)).includes(deptOfRequest(r, state.apps))) return false;
    }
    if (opts.serviceIds && !opts.serviceIds.includes(r.serviceId)) return false;
    if (opts.lineId && r.lineId !== opts.lineId) return false;
    if (opts.status && r.status !== opts.status) return false;
    return true;
  });
}

export function computeRequestStats(
  state: V3State,
  fromIsoOrMs: string | number,
  toIsoOrMs: string | number,
  filter?: UsageFilter & { status?: string },
): RequestStats {
  const from = typeof fromIsoOrMs === 'number' ? fromIsoOrMs : parseMs(fromIsoOrMs);
  const to = typeof toIsoOrMs === 'number' ? toIsoOrMs : parseMs(toIsoOrMs);
  const windowSeconds = Math.max(0, (to - from) / 1000);
  const reqs = filterRequests(state, { fromMs: from, toMs: to, depts: filter?.depts, appIds: filter?.appIds, serviceIds: filter?.serviceIds, lineId: filter?.lineId }).filter((r) => matchFilter(r, filter, state.apps));
  let success = 0, failed = 0, rejected = 0, running = 0;
  let input = 0, hit = 0, output = 0, unknown = 0;
  let firstSum = 0, firstN = 0;
  const lineMap = new Map<string, { lineId: string; input: number; hit: number; output: number; accepted: number; success: number }>();
  const appMap = new Map<string, { appId: string; input: number; hit: number; output: number; accepted: number; success: number }>();
  const deptMap = new Map<string, { dept: string; input: number; hit: number; output: number; accepted: number; success: number }>();
  const svcMap = new Map<string, { serviceId: string; input: number; hit: number; output: number; accepted: number; success: number }>();
  const intervals: Array<[number, number]> = [];
  for (const r of reqs) {
    if (r.status === 'rejected') { rejected += 1; continue; }
    if (r.status === 'running' || r.status === 'accepted') { running += 1; continue; }
    if (r.status === 'success') success += 1; else failed += 1;
    if (r.usageKnown) { input += r.inputTokens; hit += r.hitTokens; output += r.outputTokens; } else unknown += 1;
    if (r.firstTokenLatencyMs !== null && r.firstTokenLatencyMs !== undefined) { firstSum += r.firstTokenLatencyMs; firstN += 1; }
    const ts = parseMs(r.timestamp);
    intervals.push([ts, ts + Math.max(1, r.durationMs)]);
    if (r.lineId) {
      const cur = lineMap.get(r.lineId) || { lineId: r.lineId, input: 0, hit: 0, output: 0, accepted: 0, success: 0 };
      cur.accepted += 1; if (r.status === 'success') cur.success += 1;
      if (r.usageKnown) { cur.input += r.inputTokens; cur.hit += r.hitTokens; cur.output += r.outputTokens; }
      lineMap.set(r.lineId, cur);
    }
    const dept = deptOfRequest(r, state.apps);
    const curA = appMap.get(r.appId || dept) || { appId: r.appId || dept, input: 0, hit: 0, output: 0, accepted: 0, success: 0 };
    curA.accepted += 1; if (r.status === 'success') curA.success += 1;
    if (r.usageKnown) { curA.input += r.inputTokens; curA.hit += r.hitTokens; curA.output += r.outputTokens; }
    appMap.set(r.appId || dept, curA);
    const curD = deptMap.get(dept) || { dept, input: 0, hit: 0, output: 0, accepted: 0, success: 0 };
    curD.accepted += 1; if (r.status === 'success') curD.success += 1;
    if (r.usageKnown) { curD.input += r.inputTokens; curD.hit += r.hitTokens; curD.output += r.outputTokens; }
    deptMap.set(dept, curD);
    const curS = svcMap.get(r.serviceId) || { serviceId: r.serviceId, input: 0, hit: 0, output: 0, accepted: 0, success: 0 };
    curS.accepted += 1; if (r.status === 'success') curS.success += 1;
    if (r.usageKnown) { curS.input += r.inputTokens; curS.hit += r.hitTokens; curS.output += r.outputTokens; }
    svcMap.set(r.serviceId, curS);
  }
  // 峰值并发（按请求起止区间扫描）
  const events: Array<[number, number]> = [];
  for (const [a, b] of intervals) { events.push([a, 1]); events.push([b, -1]); }
  events.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let curC = 0, peak = 0;
  for (const [, d] of events) { curC += d; if (curC > peak) peak = curC; }
  const accepted = success + failed;
  return {
    from: typeof fromIsoOrMs === 'string' ? fromIsoOrMs : new Date(from).toISOString(),
    to: typeof toIsoOrMs === 'string' ? toIsoOrMs : new Date(to).toISOString(),
    windowSeconds,
    totalEvents: reqs.length,
    accepted, success, failed, rejected, running,
    successRate: accepted > 0 ? success / accepted : null,
    hitRate: input > 0 ? hit / input : null,
    input, hit, output, total: input + output,
    peakConcurrency: peak,
    firstTokenSamples: firstN,
    avgFirstTokenLatencyMs: firstN > 0 ? firstSum / firstN : null,
    throughputInput: windowSeconds > 0 ? input / windowSeconds : 0,
    throughputOutput: windowSeconds > 0 ? output / windowSeconds : 0,
    unknownUsageCount: unknown,
    byLine: [...lineMap.values()],
    byApp: [...appMap.values()],
    byDept: [...deptMap.values()],
    byService: [...svcMap.values()],
  };
}

/** 昨日小时趋势便捷导出（00–08 20%、08–16 50%、16–24 30%，段内均分、段末补齐）。 */
export function yesterdayHourly(state: V3State, filter?: UsageFilter) {
  const today = clockDay(state);
  const yday = addDays(today, -1);
  return computeHourlyUsage(state, state.usageDays['2027-01-01'] ? '2027-01-01' : yday, filter);
}

export function rangeDays(fromMs: number, toMs: number): string[] {
  const out: string[] = [];
  if (toMs <= fromMs) return out;
  let cur = toShDay(fromMs);
  const last = toShDay(toMs - 1);
  let guard = 0;
  while (cur <= last && guard < 400) {
    out.push(cur);
    cur = addDays(cur, 1);
    guard += 1;
  }
  return out;
}

export { dayStartMs, dayEndMs };