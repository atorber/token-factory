/**
 * P01 生产总览只读派生选择器（不修改 mock/**，不持有持久状态）。
 * 全部计算基于 web/src/v4/mock 的公开类型与纯函数选择器。
 * 口径原则：
 * - 小时桶仅消费已到时钟边界的已实现桶（bucketEnd <= clock），不提前计入未来或进行中小时桶
 * - 缺失采样桶的已实现时段诚实标为 null + 缺测原因，严禁零填充
 * - 成本主值与 Token 处理量严格同周期；当前小时费率单独作为辅助字段展示
 * - 保障缺口客户（已保障客户）与需求缺口客户（未满足需求客户）严格分列去重
 */
import type { OverviewRange, RiskItem, V4State, Vec } from '../../mock/types';
import {
  activeFaultsAt,
  bindingsAt,
  classifyNodeAt,
  costForWindow,
  customerNameOf,
  hourlyBucketsInRange,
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

function bucketEndMs(u: { bucketStart: string; bucketEnd?: string }): number {
  if (u.bucketEnd) return parseTime(u.bucketEnd);
  return parseTime(u.bucketStart) + HOUR_MS;
}

/* ------------------------------------------------------------------ */
/* 时间序列：仅消费已实现小时桶（bucketEnd <= clock）                    */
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
  latestBucketInterval: string | null;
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
  let latestBucketInterval: string | null = null;

  if (isSingleDayToday) {
    // 统一消费共享核心选择器 hourlyBucketsInRange（仅返回 bucketEnd <= clock 的已实现小时桶，缺测 covered=false 不补零）
    const slots = hourlyBucketsInRange(state, range.startIso, range.endIso);

    slots.forEach((slot) => {
      const h = parseTime(slot.hourStartIso);
      const label = hhmm(h);
      const interval = slot.label;
      const cap = plantCapacityAt(state, slot.hourStartIso).effective;

      if (!slot.covered || slot.input == null || slot.output == null || slot.processed == null) {
        const reason = slot.missingReason || '缺测：该已结束时段暂无用量桶记录';
        inputPoints.push({ label, interval, value: null, refValue: cap.in, missingReason: reason });
        outputPoints.push({ label, interval, value: null, refValue: cap.out, missingReason: reason });
        utilInPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
        utilOutPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
        volumePoints.push({ label, interval, value: null, missingReason: reason });
        return;
      }

      coveredCount += 1;
      latestBucketInterval = interval;
      const inp = slot.input;
      const hit = slot.hit ?? 0;
      const out = slot.output;
      const proc = slot.processed;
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

    const missing = slots.length - coveredCount;
    const coverageNote =
      slots.length === 0
        ? '今日尚无已结束小时桶（统计以整点边界为准）'
        : missing > 0
          ? `桶宽 1 小时（已结束时段）· 有效采样 ${coveredCount}/${slots.length} 小时（${missing} 小时缺测未补零）`
          : `桶宽 1 小时（已结束时段）· 覆盖 ${coveredCount}/${slots.length} 小时`;
    return {
      mode: 'hourly',
      inputPoints,
      outputPoints,
      utilInPoints,
      utilOutPoints,
      volumePoints,
      coveredCount,
      totalCount: slots.length,
      totalProcessed,
      totalHit,
      totalInput,
      hitRate: totalInput > 0 ? totalHit / totalInput : null,
      latestBucketInterval,
      coverageNote,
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
    const interval = dateStr === todayDateStr ? `${dateStr}（今日已实现小时）` : dateStr;

    if (dateStr === todayDateStr) {
      // 今日累计已实现小时桶（非 live 要求 bucketEnd <= clock；live 增量 bs <= clock 即时计入）
      const todayBuckets = state.usage.filter((u) => {
        const bs = parseTime(u.bucketStart);
        if (!(bs >= todayStart && bs < todayStart + DAY_MS)) return false;
        return u.live === true ? bs <= clockMs : bucketEndMs(u) <= clockMs;
      });
      if (todayBuckets.length === 0) {
        const reason = '缺测：今日尚无已实现小时桶记录';
        inputPoints.push({ label, interval, value: null, refValue: currentCap.in, missingReason: reason });
        outputPoints.push({ label, interval, value: null, refValue: currentCap.out, missingReason: reason });
        utilInPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
        utilOutPoints.push({ label, interval, value: null, refValue: 100, missingReason: reason });
        volumePoints.push({ label, interval, value: null, missingReason: reason });
        return;
      }
      coveredCount += 1;
      latestBucketInterval = interval;
      const inp = todayBuckets.reduce((s, u) => s + (u.input || 0), 0);
      const hit = todayBuckets.reduce((s, u) => s + (u.hit || 0), 0);
      const out = todayBuckets.reduce((s, u) => s + (u.output || 0), 0);
      const proc = inp + out;
      const elapsedHours = new Set(todayBuckets.map((u) => u.bucketStart)).size;
      const activeSec = Math.max(3600, elapsedHours * 3600);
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
    latestBucketInterval = interval;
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
    latestBucketInterval,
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
/* 产品线运营行（风险优先，成本与周期一致，缺口客户严格分列）              */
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
  throughputInterval: string | null;
  utilIn: number | null;
  guaranteed: Vec;
  remaining: Vec;
  gap: Vec;
  demandGap: Vec;
  processedTokens: number | null;
  /** 所选周期累计生产成本（与 Token 处理量同一周期口径）。 */
  prodCost: number | null;
  /** 当前小时费率（元/时），单独展示、不混入周期主值。 */
  hourlyProdRate: number | null;
  successRate: number | null;
  healthyLines: number;
  totalLines: number;
  /** 已保障客户（保障缺口场景展示）。 */
  guaranteedCustomers: string[];
  /** 未满足需求客户（需求缺口场景展示）。 */
  unmetDemandCustomers: string[];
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
  const clockMs = parseTime(state.clock);
  const hourStart = hourStartMs(clockMs);
  const hourStartIso = toBeijingIso(hourStart);
  const hourEndIso = toBeijingIso(hourStart + HOUR_MS);
  const dayStart = dayStartMs(clockMs);
  const dayEndIso = toBeijingIso(dayEndMs(clockMs));
  const summary = overviewSummary(state, range.kind, { startIso: range.startIso, endIso: range.endIso });
  const isToday = range.kind === 'today';
  const singleLine = state.productLines.length === 1;

  // 当前小时费率（单独副展示）
  const hourCost = costForWindow(state, hourStartIso, hourEndIso);
  // 所选周期累计成本（今日从 00:00 到 clock）
  const periodCost = isToday && parseTime(range.endIso) > parseTime(range.startIso)
    ? costForWindow(state, range.startIso, range.endIso)
    : null;

  const rows: ProductLineOpRow[] = state.productLines.map((pl) => {
    const cap = productLineCapacityAt(state, pl.id, state.clock);
    const ledgerNow = ledgerAt(state, pl.id, state.clock);
    const windows = productLineLedger(state, pl.id, hourStartIso, dayEndIso);
    const sizeOf = (v: Vec) => v.in + v.out;
    const worstGap = windows.filter((w) => !vIsZero(w.gap)).sort((a, b) => sizeOf(b.gap) - sizeOf(a.gap))[0] || null;
    const worstDemand = windows.filter((w) => !vIsZero(w.demandGap)).sort((a, b) => sizeOf(b.demandGap) - sizeOf(a.demandGap))[0] || null;

    // 实时吞吐：严格取最近一个已实现小时桶（bucketEnd <= clock）
    const realizedBuckets = state.usage
      .filter((u) => {
        if (u.productLineId !== pl.id) return false;
        const bs = parseTime(u.bucketStart);
        const be = bucketEndMs(u);
        return bs >= dayStart && be <= clockMs;
      })
      .sort((a, b) => parseTime(b.bucketStart) - parseTime(a.bucketStart));

    let hasMissingThroughput = true;
    let throughputInterval: string | null = null;
    let throughput: Vec = { in: 0, out: 0 };
    if (realizedBuckets.length > 0) {
      const latestStart = realizedBuckets[0].bucketStart;
      const latestGroup = realizedBuckets.filter((u) => u.bucketStart === latestStart);
      const ls = parseTime(latestStart);
      const le = bucketEndMs(latestGroup[0]);
      const curIn = latestGroup.reduce((s, u) => s + (u.input || 0), 0);
      const curOut = latestGroup.reduce((s, u) => s + (u.output || 0), 0);
      const durSec = Math.max(1, (le - ls) / 1000);
      throughput = { in: Math.round(curIn / durSec), out: Math.round(curOut / durSec) };
      throughputInterval = `${hhmm(ls)}–${hhmm(le)}`;
      hasMissingThroughput = false;
    }

    const utilIn = !hasMissingThroughput && cap.effective.in > 0 ? Math.round((throughput.in / cap.effective.in) * 100) : null;

    // 周期处理量 / 成功率
    let processedTokens: number | null = null;
    let successRate: number | null = null;
    if (singleLine) {
      processedTokens = summary.processed;
      successRate = summary.successRate;
    } else if (isToday) {
      const plBuckets = state.usage.filter((u) => {
        if (u.productLineId !== pl.id) return false;
        const bs = parseTime(u.bucketStart);
        if (bs < dayStart) return false;
        return u.live === true ? bs <= clockMs : bucketEndMs(u) <= clockMs;
      });
      if (plBuckets.length > 0) {
        processedTokens = plBuckets.reduce((s, u) => s + (u.input || 0) + (u.output || 0), 0);
        const succ = plBuckets.reduce((s, u) => s + (u.success || 0), 0);
        const fail = plBuckets.reduce((s, u) => s + (u.failed || 0), 0);
        successRate = succ + fail > 0 ? succ / (succ + fail) : null;
      }
    }

    // 绑定节点集合（用于归属生产成本与当前小时费率）
    const boundLineIds = new Set(bindingsAt(state, pl.id, state.clock).map((b) => b.line.id));
    const boundNodeIds = new Set<string>();
    state.productionLines.forEach((line) => {
      if (boundLineIds.has(line.id)) line.nodeIds.forEach((nid) => boundNodeIds.add(nid));
    });

    // 所选周期累计生产成本（主值，与 Token 处理量同一周期）
    let prodCost: number | null = null;
    if (singleLine) {
      prodCost = summary.productionCost;
    } else if (isToday && periodCost) {
      prodCost = periodCost.segments
        .filter((seg) => seg.category === 'production' && boundNodeIds.has(seg.nodeId))
        .reduce((s, seg) => s + seg.amount, 0);
    }

    // 当前小时生产费率（独立辅助）
    const hourlyProdRate = hourCost.segments
      .filter((seg) => seg.category === 'production' && boundNodeIds.has(seg.nodeId))
      .reduce((s, seg) => s + seg.amount, 0);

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

    // 严格分离去重：已保障客户 vs 未满足需求客户
    const guaranteedCustSet = new Set<string>();
    (worstGap?.customers || ledgerNow.customers).forEach((c) => guaranteedCustSet.add(c.name));

    const unmetDemandCustSet = new Set<string>();
    if (worstDemand) {
      worstDemand.demands.forEach((d) => unmetDemandCustSet.add(customerNameOf(state, d.customerId)));
    }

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
      throughputInterval,
      utilIn,
      guaranteed: worstGap ? worstGap.guaranteed : ledgerNow.guaranteed,
      remaining: ledgerNow.remaining,
      gap: worstGap ? worstGap.gap : ledgerNow.gap,
      demandGap: worstDemand ? worstDemand.demandGap : ledgerNow.demandGap,
      processedTokens,
      prodCost,
      hourlyProdRate: isToday ? hourlyProdRate : null,
      successRate,
      healthyLines,
      totalLines,
      guaranteedCustomers: Array.from(guaranteedCustSet),
      unmetDemandCustomers: Array.from(unmetDemandCustSet),
      riskWindowStart: worstGap?.startIso || worstDemand?.startIso,
      riskWindowEnd: worstGap?.endIso || worstDemand?.endIso,
      hasMissingThroughput,
    };
  });

  return rows.sort((a, b) => OP_STATUS_RANK[a.status] - OP_STATUS_RANK[b.status] || a.code.localeCompare(b.code));
}

/* ------------------------------------------------------------------ */
/* 异常与待办（按影响程度排序，客户口径与缺口条一致）                     */
/* ------------------------------------------------------------------ */

export interface OverviewTaskItem {
  id: string;
  severity: RiskItem['severity'];
  tag: string;
  tone: 'red' | 'amber' | 'green' | 'blue' | 'gray';
  title: string;
  detail: string;
  affectedCount: number;
  affectedLabel: string;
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
    const uniqueCusts = new Set(r.customerIds || []);
    const affectedLabel =
      r.kind === 'guarantee_gap'
        ? '已保障客户'
        : r.kind === 'demand_gap'
          ? '未满足需求客户'
          : '影响客户';
    return {
      id: r.id,
      severity: r.severity,
      tag: meta.tag,
      tone: meta.tone,
      title: r.title,
      detail: r.detail,
      affectedCount: uniqueCusts.size,
      affectedLabel,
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
