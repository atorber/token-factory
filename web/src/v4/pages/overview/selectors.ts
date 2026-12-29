/**
 * P01 生产总览只读派生选择器（不修改 mock/**，不持有持久状态）。
 * 全部计算基于 web/src/v4/mock 的公开类型与纯函数选择器。
 */
import type { OverviewRange, RiskItem, V4State, Vec } from '../../mock/types';
import {
  activeFaultsAt,
  bindingsAt,
  classifyNodeAt,
  costForWindow,
  customerNameOf,
  ledgerAt,
  overviewSummary,
  plantCapacityAt,
  productLineCapacityAt,
  productLineLedger,
  riskItems,
  vIsZero,
} from '../../mock/core';
import {
  beijingParts,
  dateStrToDayStartMs,
  DAY_MS,
  dayEndMs,
  dayStartMs,
  HOUR_MS,
  hourStartMs,
  parseTime,
  toBeijingIso,
} from '../../mock/time';
import type { TrendPoint, BarTrendPoint } from '../../components/charts';

export type PeriodKind = OverviewRange['kind'];

export function periodQueryParam(kind: PeriodKind): string {
  if (kind === 'last7') return '7d';
  if (kind === 'last30') return '30d';
  return kind;
}

export function formatCapacityPair(v: Vec): { mainIn: string; mainOut: string; unit: string } {
  const maxDim = Math.max(v.in, v.out);
  if (maxDim >= 10_000) {
    const fmtW = (n: number) => {
      const w = n / 10_000;
      return w >= 10 ? (w % 1 === 0 ? w.toFixed(0) : w.toFixed(1)) : w.toFixed(2).replace(/\.?0+$/, '');
    };
    return { mainIn: fmtW(v.in), mainOut: fmtW(v.out), unit: '万 Token/s' };
  }
  return {
    mainIn: Math.round(v.in).toLocaleString('en-US'),
    mainOut: Math.round(v.out).toLocaleString('en-US'),
    unit: 'Token/s',
  };
}

export function formatNodeModelLabel(model: string): string {
  if (model === 'H800') return 'NVIDIA H800';
  if (model === '昇腾910B' || model === '910B') return '昇腾 910B';
  return model;
}

function hhmm(ms: number): string {
  const p = beijingParts(ms);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

function md(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

/* ------------------------------------------------------------------ */
/* 时间序列：输入/输出有效产能叠加吞吐 + 利用率 + 处理量分布              */
/* ------------------------------------------------------------------ */

export interface OverviewSeries {
  mode: 'hourly' | 'daily';
  inputPoints: TrendPoint[];
  outputPoints: TrendPoint[];
  utilInPoints: TrendPoint[];
  utilOutPoints: TrendPoint[];
  volumePoints: BarTrendPoint[];
  coveredCount: number;
  totalCount: number;
  totalProcessed: number;
  totalHit: number;
  totalInput: number;
  hitRate: number | null;
  coverageNote: string;
}

export function buildOverviewSeries(state: V4State, range: OverviewRange): OverviewSeries {
  const clockMs = parseTime(state.clock);
  const todayStart = dayStartMs(clockMs);
  const todayDateStr = beijingParts(clockMs).dateStr;
  const startMs = parseTime(range.startIso);
  const endMs = parseTime(range.endIso);
  const isSingleDayToday = range.kind === 'today' || (range.kind === 'custom' && endMs - startMs <= DAY_MS && startMs >= todayStart);
  const isYesterday = range.kind === 'yesterday';

  const inputPoints: TrendPoint[] = [];
  const outputPoints: TrendPoint[] = [];
  const utilInPoints: TrendPoint[] = [];
  const utilOutPoints: TrendPoint[] = [];
  const volumePoints: BarTrendPoint[] = [];
  let coveredCount = 0;
  let totalProcessed = 0;
  let totalHit = 0;
  let totalInput = 0;

  if (isSingleDayToday) {
    const startHour = hourStartMs(startMs);
    const curHour = hourStartMs(Math.max(startMs, Math.min(endMs, clockMs)));
    let maxHour = curHour;
    state.usage.forEach((u) => {
      const bs = parseTime(u.bucketStart);
      if (bs >= startHour && bs <= endMs + HOUR_MS && bs > maxHour && bs <= curHour) {
        maxHour = bs;
      }
    });
    const hours: number[] = [];
    for (let h = startHour; h <= maxHour; h += HOUR_MS) hours.push(h);

    hours.forEach((h) => {
      const hEnd = h + HOUR_MS;
      const label = hhmm(h);
      const interval = `${hhmm(h)}–${hhmm(hEnd)}`;
      const cap = plantCapacityAt(state, toBeijingIso(h)).effective;
      const matched = state.usage.filter((u) => {
        const bs = parseTime(u.bucketStart);
        return bs >= h && bs < hEnd;
      });

      if (matched.length === 0) {
        const reason = '缺测：该小时暂无用量桶记录';
        inputPoints.push({ label, interval, value: null, refValue: cap.in, missingReason: reason });
        outputPoints.push({ label, interval, value: null, refValue: cap.out, missingReason: reason });
        utilInPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
        utilOutPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
        volumePoints.push({ label, interval, value: null, missingReason: reason });
        return;
      }

      coveredCount += 1;
      const inp = matched.reduce((s, u) => s + (u.input || 0), 0);
      const hit = matched.reduce((s, u) => s + (u.hit || 0), 0);
      const out = matched.reduce((s, u) => s + (u.output || 0), 0);
      const proc = inp + out;
      const tIn = inp / 3600;
      const tOut = out / 3600;
      const uIn = cap.in > 0 ? (tIn / cap.in) * 100 : null;
      const uOut = cap.out > 0 ? (tOut / cap.out) * 100 : null;

      totalProcessed += proc;
      totalHit += hit;
      totalInput += inp;

      inputPoints.push({ label, interval, value: Math.round(tIn), refValue: cap.in });
      outputPoints.push({ label, interval, value: Math.round(tOut), refValue: cap.out });
      utilInPoints.push({
        label,
        interval,
        value: uIn == null ? null : Math.round(uIn * 10) / 10,
        refValue: 100,
        missingReason: uIn == null ? '缺测：有效输入产能为零' : undefined,
      });
      utilOutPoints.push({
        label,
        interval,
        value: uOut == null ? null : Math.round(uOut * 10) / 10,
        refValue: 100,
        missingReason: uOut == null ? '缺测：有效输出产能为零' : undefined,
      });
      volumePoints.push({ label, interval, value: proc, secondaryValue: hit });
    });

    const missing = hours.length - coveredCount;
    return {
      mode: 'hourly',
      inputPoints,
      outputPoints,
      utilInPoints,
      utilOutPoints,
      volumePoints,
      coveredCount,
      totalCount: hours.length,
      totalProcessed,
      totalHit,
      totalInput,
      hitRate: totalInput > 0 ? totalHit / totalInput : null,
      coverageNote:
        missing > 0
          ? `桶宽 1 小时 · 有效采样 ${coveredCount}/${hours.length} 小时（${missing} 小时缺测未补零）`
          : `桶宽 1 小时 · 覆盖 ${coveredCount}/${hours.length} 小时`,
    };
  }

  // 按日序列（昨日 / 近 7 日 / 近 30 日 / 跨日自定义）
  const startDay = dayStartMs(startMs);
  const lastDay = isYesterday ? startDay : dayStartMs(Math.max(startDay, endMs - 1));
  const dailyMap = new Map(state.history.daily.map((d) => [d.date, d]));
  const currentCap = plantCapacityAt(state, state.clock).effective;
  const days: number[] = [];
  for (let d = startDay; d <= lastDay; d += DAY_MS) days.push(d);

  days.forEach((d) => {
    const dateStr = beijingParts(d).dateStr;
    const label = md(dateStr);
    const interval = dateStr === todayDateStr ? `${dateStr}（今日进行中）` : dateStr;

    if (dateStr === todayDateStr) {
      const todayBuckets = state.usage.filter((u) => {
        const bs = parseTime(u.bucketStart);
        return bs >= todayStart && bs < todayStart + DAY_MS;
      });
      if (todayBuckets.length === 0) {
        const reason = '缺测：今日尚无用量桶记录';
        inputPoints.push({ label, interval, value: null, refValue: currentCap.in, missingReason: reason });
        outputPoints.push({ label, interval, value: null, refValue: currentCap.out, missingReason: reason });
        utilInPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
        utilOutPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
        volumePoints.push({ label, interval, value: null, missingReason: reason });
        return;
      }
      coveredCount += 1;
      const inp = todayBuckets.reduce((s, u) => s + (u.input || 0), 0);
      const hit = todayBuckets.reduce((s, u) => s + (u.hit || 0), 0);
      const out = todayBuckets.reduce((s, u) => s + (u.output || 0), 0);
      const proc = inp + out;
      const activeSec = Math.max(3600, todayBuckets.length * 3600);
      const tIn = inp / activeSec;
      const tOut = out / activeSec;
      totalProcessed += proc;
      totalHit += hit;
      totalInput += inp;
      inputPoints.push({ label, interval, value: Math.round(tIn), refValue: currentCap.in });
      outputPoints.push({ label, interval, value: Math.round(tOut), refValue: currentCap.out });
      utilInPoints.push({ label, interval, value: currentCap.in > 0 ? Math.round((tIn / currentCap.in) * 1000) / 10 : null, refValue: 100 });
      utilOutPoints.push({ label, interval, value: currentCap.out > 0 ? Math.round((tOut / currentCap.out) * 1000) / 10 : null, refValue: 100 });
      volumePoints.push({ label, interval, value: proc, secondaryValue: hit });
      return;
    }

    const row = dailyMap.get(dateStr);
    if (!row) {
      const reason = '缺测：当日无历史汇总记录';
      inputPoints.push({ label, interval, value: null, refValue: currentCap.in, missingReason: reason });
      outputPoints.push({ label, interval, value: null, refValue: currentCap.out, missingReason: reason });
      utilInPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
      utilOutPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
      volumePoints.push({ label, interval, value: null, missingReason: reason });
      return;
    }

    coveredCount += 1;
    const tIn = row.input / 86400;
    const tOut = row.output / 86400;
    const proc = row.processed || row.input + row.output;
    totalProcessed += proc;
    totalHit += row.hit;
    totalInput += row.input;
    inputPoints.push({ label, interval, value: Math.round(tIn), refValue: currentCap.in });
    outputPoints.push({ label, interval, value: Math.round(tOut), refValue: currentCap.out });
    utilInPoints.push({ label, interval, value: currentCap.in > 0 ? Math.round((tIn / currentCap.in) * 1000) / 10 : null, refValue: 100 });
    utilOutPoints.push({ label, interval, value: currentCap.out > 0 ? Math.round((tOut / currentCap.out) * 1000) / 10 : null, refValue: 100 });
    volumePoints.push({ label, interval, value: proc, secondaryValue: row.hit });
  });

  const missing = days.length - coveredCount;
  const baseNote = isYesterday ? '历史按日汇总（暂无昨日分时桶）' : `桶宽 1 日（日均吞吐） · 覆盖 ${coveredCount}/${days.length} 日`;
  return {
    mode: 'daily',
    inputPoints,
    outputPoints,
    utilInPoints,
    utilOutPoints,
    volumePoints,
    coveredCount,
    totalCount: days.length,
    totalProcessed,
    totalHit,
    totalInput,
    hitRate: totalInput > 0 ? totalHit / totalInput : null,
    coverageNote: missing > 0 ? `${baseNote}（${missing} 日缺测未补零）` : baseNote,
  };
}

/* ------------------------------------------------------------------ */
/* 算力资源分布（环形图 + 按机型统计）                                   */
/* ------------------------------------------------------------------ */

export interface CardDistribution {
  total: number;
  deployed: number;
  idle: number;
  fault: number;
  maintenance: number;
  other: number;
  deployRate: number | null;
}

export function buildCardDistribution(state: V4State): CardDistribution {
  let total = 0;
  let deployed = 0;
  let idle = 0;
  let fault = 0;
  let maintenance = 0;
  let other = 0;
  state.nodes.forEach((n) => {
    total += n.cards;
    const cat = classifyNodeAt(state, n, state.clock);
    if (cat === 'production') deployed += n.cards;
    else if (cat === 'idle') idle += n.cards;
    else if (cat === 'fault') fault += n.cards;
    else if (cat === 'maintenance') maintenance += n.cards;
    else other += n.cards;
  });
  return {
    total,
    deployed,
    idle,
    fault,
    maintenance,
    other,
    deployRate: total > 0 ? (deployed / total) * 100 : null,
  };
}

export interface ModelBreakdownRow {
  model: string;
  label: string;
  nodes: number;
  cards: number;
  deployedCards: number;
  idleCards: number;
  faultCards: number;
  maintenanceCards: number;
  deployRate: number | null;
  computeUtil: number | null;
  utilCoverage: number;
  color: string;
}

export function buildModelBreakdown(state: V4State): ModelBreakdownRow[] {
  // 每张卡取最新监控样本
  const latestByCard = new Map<string, { at: number; util: number }>();
  state.monitorSamples.forEach((s) => {
    if (s.kind !== 'card' || !s.cardId) return;
    const at = parseTime(s.at);
    const prev = latestByCard.get(s.cardId);
    if (!prev || at >= prev.at) {
      latestByCard.set(s.cardId, { at, util: s.computeUtil });
    }
  });

  const groups = new Map<string, ModelBreakdownRow>();
  state.nodes.forEach((n) => {
    let row = groups.get(n.nodeModel);
    if (!row) {
      const isNvidia = /h800|a100|h100|nvidia/i.test(n.nodeModel);
      row = {
        model: n.nodeModel,
        label: formatNodeModelLabel(n.nodeModel),
        nodes: 0,
        cards: 0,
        deployedCards: 0,
        idleCards: 0,
        faultCards: 0,
        maintenanceCards: 0,
        deployRate: null,
        computeUtil: null,
        utilCoverage: 0,
        color: isNvidia ? '#367dfa' : '#1ab59a',
      };
      groups.set(n.nodeModel, row);
    }
    row.nodes += 1;
    row.cards += n.cards;
    const cat = classifyNodeAt(state, n, state.clock);
    if (cat === 'production') row.deployedCards += n.cards;
    else if (cat === 'idle') row.idleCards += n.cards;
    else if (cat === 'fault') row.faultCards += n.cards;
    else if (cat === 'maintenance') row.maintenanceCards += n.cards;
  });

  const rows = Array.from(groups.values());
  rows.forEach((row) => {
    row.deployRate = row.cards > 0 ? (row.deployedCards / row.cards) * 100 : null;
    const healthyNodeIds = new Set(
      state.nodes
        .filter((n) => n.nodeModel === row.model && classifyNodeAt(state, n, state.clock) !== 'fault')
        .map((n) => n.id),
    );
    const modelCards = state.cards.filter((c) => healthyNodeIds.has(c.nodeId));
    let sum = 0;
    let cnt = 0;
    modelCards.forEach((c) => {
      const sample = latestByCard.get(c.id);
      if (sample != null && Number.isFinite(sample.util)) {
        sum += sample.util;
        cnt += 1;
      }
    });
    row.computeUtil = cnt > 0 ? (sum / cnt) * 100 : null;
    row.utilCoverage = row.cards > 0 ? (cnt / row.cards) * 100 : 0;
  });

  return rows.sort((a, b) => {
    const rank = (m: string) => (/h800|a100|h100|nvidia/i.test(m) ? 0 : 1);
    return rank(a.model) - rank(b.model) || b.cards - a.cards;
  });
}

/* ------------------------------------------------------------------ */
/* 产品线运营行（风险优先）                                              */
/* ------------------------------------------------------------------ */

export type ProductLineOpStatus = '保供风险' | '不可用' | '降级' | '需求缺口' | '正常' | '待投产' | '已停产';

export interface ProductLineOpRow {
  id: string;
  code: string;
  name: string;
  precision: string;
  status: ProductLineOpStatus;
  statusTone: 'green' | 'amber' | 'red' | 'gray';
  effective: Vec;
  standard: Vec;
  throughput: Vec;
  utilIn: number | null;
  guaranteed: Vec;
  remaining: Vec;
  gap: Vec;
  demandGap: Vec;
  processedTokens: number | null;
  prodCost: number | null;
  costUnitLabel: string;
  successRate: number | null;
  healthyLines: number;
  totalLines: number;
  affectedCustomers: string[];
  riskWindowStart?: string;
  riskWindowEnd?: string;
  hasMissingThroughput: boolean;
}

const OP_STATUS_RANK: Record<ProductLineOpStatus, number> = {
  保供风险: 0,
  不可用: 1,
  降级: 2,
  需求缺口: 3,
  正常: 4,
  待投产: 5,
  已停产: 6,
};

export function buildProductLineRows(state: V4State, range: OverviewRange): ProductLineOpRow[] {
  const hourStart = hourStartMs(state.clock);
  const hourStartIso = toBeijingIso(hourStart);
  const hourEndIso = toBeijingIso(hourStart + HOUR_MS);
  const dayEndIso = toBeijingIso(dayEndMs(state.clock));
  const summary = overviewSummary(state, range.kind, { startIso: range.startIso, endIso: range.endIso });
  const isToday = range.kind === 'today';
  const singleLine = state.productLines.length === 1;

  // 当前小时小时成本（按绑定产线归集）
  const hourCost = costForWindow(state, hourStartIso, hourEndIso);

  const rows: ProductLineOpRow[] = state.productLines.map((pl) => {
    const cap = productLineCapacityAt(state, pl.id, state.clock);
    const ledgerNow = ledgerAt(state, pl.id, state.clock);
    const windows = productLineLedger(state, pl.id, hourStartIso, dayEndIso);
    const sizeOf = (v: Vec) => v.in + v.out;
    const worstGap = windows.filter((w) => !vIsZero(w.gap)).sort((a, b) => sizeOf(b.gap) - sizeOf(a.gap))[0] || null;
    const worstDemand = windows.filter((w) => !vIsZero(w.demandGap)).sort((a, b) => sizeOf(b.demandGap) - sizeOf(a.demandGap))[0] || null;

    // 实时吞吐取当前小时桶
    const curBuckets = state.usage.filter((u) => {
      const bs = parseTime(u.bucketStart);
      return u.productLineId === pl.id && bs >= hourStart && bs < hourStart + HOUR_MS;
    });
    const hasMissingThroughput = curBuckets.length === 0;
    const curIn = curBuckets.reduce((s, u) => s + (u.input || 0), 0);
    const curOut = curBuckets.reduce((s, u) => s + (u.output || 0), 0);
    const throughput: Vec = { in: Math.round(curIn / 3600), out: Math.round(curOut / 3600) };
    const utilIn = !hasMissingThroughput && cap.effective.in > 0 ? Math.round((throughput.in / cap.effective.in) * 100) : null;

    // 周期处理量 / 成功率
    let processedTokens: number | null = null;
    let successRate: number | null = null;
    if (singleLine) {
      processedTokens = summary.processed;
      successRate = summary.successRate;
    } else if (isToday) {
      const todayStart = dayStartMs(state.clock);
      const plBuckets = state.usage.filter((u) => u.productLineId === pl.id && parseTime(u.bucketStart) >= todayStart);
      if (plBuckets.length > 0) {
        processedTokens = plBuckets.reduce((s, u) => s + (u.input || 0) + (u.output || 0), 0);
        const succ = plBuckets.reduce((s, u) => s + (u.success || 0), 0);
        const fail = plBuckets.reduce((s, u) => s + (u.failed || 0), 0);
        successRate = succ + fail > 0 ? succ / (succ + fail) : null;
      }
    }

    // 生产成本：今日展示当前小时生产成本速率（与 06 及顶部 KPI 口径对齐），历史周期单产品线展示周期成本
    let prodCost: number | null = null;
    let costUnitLabel = '';
    if (isToday) {
      const boundLineIds = new Set(bindingsAt(state, pl.id, state.clock).map((b) => b.line.id));
      const boundNodeIds = new Set<string>();
      state.productionLines.forEach((line) => {
        if (boundLineIds.has(line.id)) line.nodeIds.forEach((nid) => boundNodeIds.add(nid));
      });
      prodCost = hourCost.segments
        .filter((seg) => seg.category === 'production' && boundNodeIds.has(seg.nodeId))
        .reduce((s, seg) => s + seg.amount, 0);
      costUnitLabel = '/时';
    } else if (singleLine) {
      prodCost = summary.productionCost;
    }

    const healthyLines = cap.lines.filter((l) => l.healthy).length;
    const totalLines = cap.lines.length;
    const activeLineFault = activeFaultsAt(state, state.clock).some((f) => {
      if (f.targetType !== 'line') return false;
      return cap.lines.some((l) => l.lineId === f.targetId);
    });

    let status: ProductLineOpStatus = '正常';
    let statusTone: ProductLineOpRow['statusTone'] = 'green';
    if (pl.status === '已停产') {
      status = '已停产';
      statusTone = 'gray';
    } else if (pl.status === '待投产') {
      status = '待投产';
      statusTone = 'gray';
    } else if (!vIsZero(ledgerNow.gap) || worstGap) {
      status = '保供风险';
      statusTone = 'red';
    } else if (totalLines > 0 && healthyLines === 0) {
      status = '不可用';
      statusTone = 'red';
    } else if (activeLineFault || healthyLines < totalLines || pl.status === '降级') {
      status = '降级';
      statusTone = 'amber';
    } else if (worstDemand) {
      status = '需求缺口';
      statusTone = 'amber';
    }

    const affectedSet = new Set<string>();
    (worstGap?.customers || ledgerNow.customers).forEach((c) => affectedSet.add(c.name));
    if (worstDemand) worstDemand.demands.forEach((d) => affectedSet.add(customerNameOf(state, d.customerId)));

    return {
      id: pl.id,
      code: pl.code,
      name: pl.name,
      precision: pl.precision,
      status,
      statusTone,
      effective: cap.effective,
      standard: cap.standard,
      throughput,
      utilIn,
      guaranteed: worstGap ? worstGap.guaranteed : ledgerNow.guaranteed,
      remaining: ledgerNow.remaining,
      gap: worstGap ? worstGap.gap : ledgerNow.gap,
      demandGap: worstDemand ? worstDemand.demandGap : ledgerNow.demandGap,
      processedTokens,
      prodCost,
      costUnitLabel,
      successRate,
      healthyLines,
      totalLines,
      affectedCustomers: Array.from(affectedSet),
      riskWindowStart: worstGap?.startIso || worstDemand?.startIso,
      riskWindowEnd: worstGap?.endIso || worstDemand?.endIso,
      hasMissingThroughput,
    };
  });

  return rows.sort((a, b) => OP_STATUS_RANK[a.status] - OP_STATUS_RANK[b.status] || a.code.localeCompare(b.code));
}

/* ------------------------------------------------------------------ */
/* 异常与待办（按影响程度排序，路由对齐下钻约定）                         */
/* ------------------------------------------------------------------ */

export interface OverviewTaskItem {
  id: string;
  severity: RiskItem['severity'];
  tag: string;
  tone: 'red' | 'amber' | 'green' | 'blue' | 'gray';
  title: string;
  detail: string;
  affectedCount: number;
  targetUrl: string;
}

const KIND_META: Record<RiskItem['kind'], { tag: string; tone: OverviewTaskItem['tone'] }> = {
  guarantee_gap: { tag: '保供', tone: 'red' },
  demand_gap: { tag: '需求', tone: 'amber' },
  fault: { tag: '故障', tone: 'red' },
  alert: { tag: '告警', tone: 'red' },
  pending_demand: { tag: '待审', tone: 'blue' },
  idle: { tag: '闲置', tone: 'gray' },
  takeover: { tag: '接管', tone: 'amber' },
  pending_qa: { tag: '评测', tone: 'blue' },
  unbound_line: { tag: '待联', tone: 'amber' },
};

function normalizeTaskUrl(r: RiskItem): string {
  const raw = r.path || '/overview';
  if (r.kind === 'guarantee_gap' && r.productLineId) {
    const from = r.atIso || '';
    const to = from ? toBeijingIso(parseTime(from) + HOUR_MS) : '';
    const sp = new URLSearchParams({ productLine: r.productLineId });
    if (from) sp.set('from', from);
    if (to) sp.set('to', to);
    return `/production/ledger?${sp.toString()}`;
  }
  if ((r.kind === 'demand_gap' || r.kind === 'pending_demand') && raw.includes('focus=')) {
    const id = new URLSearchParams(raw.split('?')[1] || '').get('focus') || '';
    return `/production/demands?demand=${encodeURIComponent(id)}&status=${r.kind === 'demand_gap' ? 'unmet' : 'pending'}`;
  }
  if (r.kind === 'alert') {
    const id = new URLSearchParams(raw.split('?')[1] || '').get('focus') || '';
    const sp = new URLSearchParams();
    if (id) sp.set('alert', id);
    if (r.productLineId) sp.set('productLine', r.productLineId);
    return `/monitoring/alerts${sp.toString() ? `?${sp.toString()}` : ''}`;
  }
  if (r.kind === 'fault' && raw.startsWith('/production/lines')) {
    const id = new URLSearchParams(raw.split('?')[1] || '').get('focus') || '';
    return `/production/lines?line=${encodeURIComponent(id)}`;
  }
  if (r.kind === 'idle') {
    return '/compute/pool?status=idle';
  }
  return raw;
}

export function buildOverviewTasks(state: V4State): OverviewTaskItem[] {
  return riskItems(state).map((r) => {
    const meta = KIND_META[r.kind] || { tag: '待办', tone: 'gray' };
    return {
      id: r.id,
      severity: r.severity,
      tag: meta.tag,
      tone: meta.tone,
      title: r.title,
      detail: r.detail,
      affectedCount: r.customerIds?.length || 0,
      targetUrl: normalizeTaskUrl(r),
    };
  });
}

/* ------------------------------------------------------------------ */
/* fresh 空厂投建指引完成态                                              */
/* ------------------------------------------------------------------ */

export function buildFreshStepStatuses(state: V4State): Array<{
  step: number;
  title: string;
  desc: string;
  path: string;
  state: 'done' | 'current' | 'pending';
}> {
  const doneFlags = [
    state.centers.length > 0 && state.factory !== null && state.nodes.length >= 1,
    state.nodes.some((n) => n.takeoverStatus === '已接管') && state.clusters.length > 0 && state.groups.length > 0,
    state.models.length > 0 && state.weights.length > 0 && state.images.length > 0,
    state.recipes.length > 0,
    state.qaBaselines.some((b) => b.kind === 'standard' && b.status === '生效'),
    state.productionLines.some((l) => l.status === '生产中'),
    state.productLines.some((p) => p.status === '已启用'),
    state.customers.length > 0 && state.requests.length > 0,
    state.requests.length > 0,
  ];

  let foundCurrent = false;
  return state.catalog.freshSteps.map((s, idx) => {
    const isDone = Boolean(doneFlags[idx]);
    if (isDone) return { ...s, state: 'done' as const };
    if (!foundCurrent) {
      foundCurrent = true;
      return { ...s, state: 'current' as const };
    }
    return { ...s, state: 'pending' as const };
  });
}

/** 供自定义日期范围使用的默认起止日 YYYY-MM-DD。 */
export function defaultCustomDates(state: V4State): { startDate: string; endDate: string } {
  const endMs = parseTime(state.clock);
  const startMs = endMs - 6 * DAY_MS;
  return {
    startDate: beijingParts(startMs).dateStr,
    endDate: beijingParts(endMs).dateStr,
  };
}

export function dateStrRangeToIso(startDate: string, endDate: string): { startIso: string; endIso: string } {
  const s = dateStrToDayStartMs(startDate);
  const e = dateStrToDayStartMs(endDate) + DAY_MS;
  return { startIso: toBeijingIso(s), endIso: toBeijingIso(e) };
}
