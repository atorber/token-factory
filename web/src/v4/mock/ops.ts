/**
 * 运维/告警 + 监控 + 运营分析域 Mock（「监控分析与系统」Track 扩展实现）。
 * 基于冻结的 store/types/seed/core，提供：
 * - 监控时间窗与时间序列选择器（P18–P22）
 * - 告警规则/事件/生命周期与处置动作（P23，对接 store.injectFault / recoverFault 的 L02 主线）
 * - 生产/效率/质量/成本/客户分析选择器（P24–P28，与 core 成本与产能口径一致）
 * 所有写操作经 tx()，读取均为纯函数。
 */
import type {
  Alert,
  AlertLevel,
  AlertRule,
  AlertTimelineEntry,
  Card,
  CostBreakdown,
  CostCategory,
  FaultRecord,
  MonitorSample,
  ProductLine,
  ProductionLine,
  RequestRecord,
  Reservation,
  UsageRecord,
  UnitCostSummary,
  V4State,
  Vec,
} from './types';
import {
  activeOccupancyOfNode,
  activeReservationsAt,
  addUsageAggregate,
  aggregateUsageAndHistory,
  baselineMarkTimes,
  classifyNodeAt,
  cloneVec,
  costForWindow,
  costRateAt,
  currentActor,
  emptyUsageAggregate,
  faultActiveAt,
  formatInt,
  ledgerAt,
  lineCapacityDetailAt,
  nodeLineAt,
  plantCapacityAt,
  productLineCapacityAt,
  productLineLedger,
  riskItems,
  todoItems,
  unitCostsForWindow,
  usageInWindow,
  vAdd,
  vIsZero,
  vSubClampZero,
  vScale,
  ZERO_VEC,
  type UsageAggregate,
} from './core';
import {
  addHours,
  addMinutes,
  beijingParts,
  dayEndMs,
  dayStartMs,
  dateStrToDayStartMs,
  HOUR_MS,
  hourStartMs,
  hourlyBuckets,
  MINUTE_MS,
  parseTime,
  toBeijingIso,
  DAY_MS,
} from './time';
import { getRole, getState, injectFault, recoverFault, tx } from './store';

/* ================================================================== */
/* 通用工具                                                            */
/* ================================================================== */

function clampWindow(startMs: number, endMs: number): { startMs: number; endMs: number } {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { startMs: 0, endMs: 0 };
  }
  return endMs < startMs ? { startMs: endMs, endMs: startMs } : { startMs, endMs };
}

function safeParseTime(input: string | undefined | null, fallback: number): number {
  if (!input) return fallback;
  try {
    const raw = String(input).trim();
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(raw)) {
      return parseTime(`${raw.length === 16 ? raw + ':00' : raw}+08:00`);
    }
    return parseTime(raw);
  } catch {
    return fallback;
  }
}

function fmtVecPlain(v: Vec): string {
  return `${formatInt(v.in)} / ${formatInt(v.out)}`;
}

function activeCustomersForProductLine(state: V4State, productLineId: string | undefined, atIso: string): string[] {
  if (!productLineId) return [];
  const at = parseTime(atIso);
  return Array.from(
    new Set(
      state.reservations
        .filter((r) => r.productLineId === productLineId && r.status !== '已释放' && r.status !== '已取消' && parseTime(r.startIso) <= at && at < parseTime(r.endIso))
        .map((r) => r.customerId),
    ),
  );
}

function lineOfNode(state: V4State, nodeId: string, atIso: string): ProductionLine | undefined {
  const lineId = nodeLineAt(state, nodeId, parseTime(atIso));
  if (lineId) return state.productionLines.find((l) => l.id === lineId);
  return state.productionLines.find((l) => l.nodeIds.includes(nodeId));
}

function cardFaultsOf(state: V4State, cardId: string): FaultRecord[] {
  return state.faults.filter((f) => f.targetType === 'card' && f.targetId === cardId);
}

function nodeFaultsOf(state: V4State, nodeId: string): FaultRecord[] {
  return state.faults.filter((f) => f.targetType === 'node' && f.targetId === nodeId);
}

function nextFaultId(draft: V4State): string {
  const used = new Set(draft.faults.map((f) => f.id));
  let n = draft.faults.length + 1;
  let id = `FLT-${String(n).padStart(4, '0')}`;
  while (used.has(id)) {
    n += 1;
    id = `FLT-${String(n).padStart(4, '0')}`;
  }
  return id;
}

function nextAlertId(draft: V4State, prefix: string): string {
  const used = new Set(draft.alerts.map((a) => a.id));
  let n = draft.alerts.length + 1;
  let id = `${prefix}-${String(n).padStart(3, '0')}`;
  while (used.has(id)) {
    n += 1;
    id = `${prefix}-${String(n).padStart(3, '0')}`;
  }
  return id;
}

function refreshGatewayCounts(draft: V4State): void {
  const gw = draft.gateways[0];
  if (!gw) return;
  const healthy = draft.productionLines.filter((l) => l.status === '生产中' && l.health === '健康');
  gw.healthyTargets = healthy.length;
  gw.totalTargets = draft.productionLines.filter((l) => l.status !== '已归档' && l.status !== '已停产').length;
  if (gw.healthyTargets <= 0) gw.status = '停用';
  else if (gw.status === '停用' || gw.status === '降级') gw.status = '运行中';
}

/** 依据活动故障重新计算生产线健康、实例状态、节点健康与网关健康目标数。 */
function refreshLineHealth(draft: V4State, lineId: string | null | undefined): void {
  if (!lineId) {
    refreshGatewayCounts(draft);
    return;
  }
  const line = draft.productionLines.find((l) => l.id === lineId);
  if (!line) {
    refreshGatewayCounts(draft);
    return;
  }
  const activeFaults = draft.faults.filter((f) => f.status === 'active');
  let fullLine = false;
  const affectedNodes = new Set<string>();
  activeFaults.forEach((f) => {
    if (f.targetType === 'line' && f.targetId === line.id) fullLine = true;
    if (f.targetType === 'node' && line.nodeIds.includes(f.targetId)) affectedNodes.add(f.targetId);
    if (f.targetType === 'card') {
      const c = draft.cards.find((x) => x.id === f.targetId);
      if (c && line.nodeIds.includes(c.nodeId)) affectedNodes.add(c.nodeId);
    }
  });
  if (fullLine || affectedNodes.size >= line.scale) line.health = '故障';
  else if (affectedNodes.size > 0) line.health = '降级';
  else line.health = '健康';

  line.nodeIds.forEach((nid) => {
    const nodeFault = activeFaults.some((f) => {
      if (f.targetType === 'node' && f.targetId === nid) return true;
      if (f.targetType === 'card') {
        const c = draft.cards.find((x) => x.id === f.targetId);
        return c?.nodeId === nid;
      }
      return f.targetType === 'line' && f.targetId === line.id;
    });
    const node = draft.nodes.find((n) => n.id === nid);
    if (node) node.health = nodeFault ? '故障' : '健康';
    draft.instances.forEach((inst) => {
      if (inst.lineId !== line.id || inst.nodeId !== nid) return;
      if (nodeFault) {
        if (inst.status === '运行中' || inst.status === '异常') inst.status = '异常';
      } else if (inst.status === '异常') {
        inst.status = '运行中';
      }
    });
  });
  refreshGatewayCounts(draft);
}

/** 合并同一规则 + 对象的持续/再次事件，累计次数；已关闭或新事件创建新告警。 */
function pushMergedAlert(
  draft: V4State,
  params: {
    ruleId: string;
    level: AlertLevel;
    title: string;
    objectType: Alert['objectType'];
    objectId: string;
    objectName?: string;
    productLineId?: string;
    impactCustomers?: string[];
    impact?: string;
    note?: string;
    incrementOnExisting?: boolean;
  },
): Alert {
  const existing = [...draft.alerts]
    .filter((a) => a.ruleId === params.ruleId && a.objectId === params.objectId && a.status !== '已关闭')
    .sort((a, b) => parseTime(b.startedAt) - parseTime(a.startedAt))[0];
  if (existing) {
    const reopened = existing.recoveredAt != null;
    if (reopened || params.incrementOnExisting) {
      existing.count += 1;
      existing.timeline.push({
        at: draft.clock,
        action: reopened ? '再次触发' : '持续触发',
        note: `相同规则与对象事件合并，累计 ${existing.count} 次${params.note ? `；${params.note}` : ''}`,
      });
    }
    if (reopened) {
      existing.recoveredAt = null;
      existing.closedAt = null;
      existing.status = existing.assignee ? '处理中' : '待确认';
    }
    if (params.impactCustomers && params.impactCustomers.length > 0) {
      existing.impactCustomers = Array.from(new Set([...(existing.impactCustomers || []), ...params.impactCustomers]));
    }
    if (params.impact) existing.impact = params.impact;
    return existing;
  }
  const prefixBase = params.objectType === 'card' ? `AL-CARD-${params.objectId}` : params.ruleId;
  const alert: Alert = {
    id: nextAlertId(draft, prefixBase),
    ruleId: params.ruleId,
    level: params.level,
    status: '待确认',
    title: params.title,
    objectType: params.objectType,
    objectId: params.objectId,
    objectName: params.objectName,
    productLineId: params.productLineId,
    startedAt: draft.clock,
    recoveredAt: null,
    closedAt: null,
    count: 1,
    assignee: null,
    impactCustomers: params.impactCustomers || [],
    impact: params.impact,
    timeline: [{ at: draft.clock, action: '触发', note: params.note || params.title }],
  };
  draft.alerts.unshift(alert);
  return alert;
}

function recoverMatchingAlerts(draft: V4State, predicate: (a: Alert) => boolean, note: string): void {
  draft.alerts.forEach((a) => {
    if (a.status === '已关闭' || a.recoveredAt != null) return;
    if (!predicate(a)) return;
    a.status = '已恢复';
    a.recoveredAt = draft.clock;
    a.timeline.push({ at: draft.clock, action: '恢复', note });
  });
}

/* ================================================================== */
/* 监控时间窗                                                          */
/* ================================================================== */

export type MonitorRangeKind = '5m' | '15m' | '1h' | '6h' | '24h' | 'custom';

export const MONITOR_RANGE_OPTIONS: Array<{ key: MonitorRangeKind; label: string }> = [
  { key: '5m', label: '5 分钟' },
  { key: '15m', label: '15 分钟' },
  { key: '1h', label: '1 小时' },
  { key: '6h', label: '6 小时' },
  { key: '24h', label: '24 小时' },
  { key: 'custom', label: '自定义' },
];

export interface MonitorWindow {
  kind: MonitorRangeKind;
  label: string;
  startIso: string;
  endIso: string;
  seconds: number;
}

/** 监控时间范围：结束时刻为当前模拟时钟，5m/15m/1h/6h/24h 或自定义。 */
export function resolveMonitorWindow(state: V4State, kind: MonitorRangeKind = '5m', custom?: { startIso?: string; endIso?: string }): MonitorWindow {
  const endMs = state.clock ? parseTime(state.clock) : safeParseTime(undefined, Date.now());
  const durationMap: Record<Exclude<MonitorRangeKind, 'custom'>, number> = {
    '5m': 5 * MINUTE_MS,
    '15m': 15 * MINUTE_MS,
    '1h': HOUR_MS,
    '6h': 6 * HOUR_MS,
    '24h': 24 * HOUR_MS,
  };
  if (kind === 'custom') {
    const startMs = custom?.startIso ? safeParseTime(custom.startIso, endMs - HOUR_MS) : endMs - HOUR_MS;
    const customEndMs = custom?.endIso ? safeParseTime(custom.endIso, endMs) : endMs;
    const w = clampWindow(startMs, customEndMs);
    return {
      kind,
      label: `${beijingParts(w.startMs).monthDay} ${beijingParts(w.startMs).timeStr}–${beijingParts(w.endMs).monthDay} ${beijingParts(w.endMs).timeStr}`,
      startIso: toBeijingIso(w.startMs),
      endIso: toBeijingIso(w.endMs),
      seconds: Math.max(0, (w.endMs - w.startMs) / 1000),
    };
  }
  const dur = durationMap[kind];
  return {
    kind,
    label: MONITOR_RANGE_OPTIONS.find((o) => o.key === kind)?.label || kind,
    startIso: toBeijingIso(endMs - dur),
    endIso: toBeijingIso(endMs),
    seconds: dur / 1000,
  };
}

export function samplesInWindow(state: V4State, startIso: string, endIso: string): MonitorSample[] {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const s = Math.min(start, end);
  const e = Math.max(start, end);
  return state.monitorSamples.filter((x) => {
    const at = parseTime(x.at);
    return at >= s && at < e;
  });
}

export interface MonitorCoverage {
  sampleCount: number;
  expectedCards: number;
  expectedNodes: number;
  firstSampleAt: string | null;
  lastSampleAt: string | null;
  coveredSeconds: number;
  totalSeconds: number;
  coverageRatio: number | null;
  missing: boolean;
  missingReason: string;
}

export function monitorCoverage(state: V4State, startIso: string, endIso: string): MonitorCoverage {
  const samples = samplesInWindow(state, startIso, endIso);
  const activeCards = state.nodes.reduce((acc, n) => acc + n.cardIds.length, 0);
  const totalSeconds = Math.max(0, (parseTime(endIso) - parseTime(startIso)) / 1000);
  const times = samples.map((x) => parseTime(x.at)).sort((a, b) => a - b);
  const first = times.length ? times[0] : null;
  const last = times.length ? times[times.length - 1] : null;
  const coveredSeconds = first != null && last != null ? Math.min(totalSeconds, Math.max(1, (last - first) / 1000)) : 0;
  const allSamples = state.monitorSamples.map((x) => x.at).sort((a, b) => parseTime(a) - parseTime(b));
  const latestAt = allSamples.length ? allSamples[allSamples.length - 1] : null;
  return {
    sampleCount: samples.length,
    expectedCards: activeCards,
    expectedNodes: state.nodes.length,
    firstSampleAt: first != null ? toBeijingIso(first) : null,
    lastSampleAt: last != null ? toBeijingIso(last) : null,
    coveredSeconds,
    totalSeconds,
    coverageRatio: totalSeconds > 0 ? coveredSeconds / totalSeconds : null,
    missing: samples.length === 0,
    missingReason: samples.length === 0 ? `窗口内无监控样本${latestAt ? `（最近样本 ${beijingParts(latestAt).dateStr} ${beijingParts(latestAt).timeStr}）` : '（尚未采集）'}` : '',
  };
}

export interface CardMonitorRow {
  cardId: string;
  assetId: string;
  nodeId: string;
  nodeCode: string;
  nodeModel: string;
  slot: number;
  memoryGb: number;
  health: string;
  status: string;
  lineId: string | null;
  lineCode: string | null;
  productLineId: string | null;
  instanceIds: string[];
  computeUtil: number | null;
  memUtil: number | null;
  tempC: number | null;
  powerW: number | null;
  sampleCount: number;
  lastSampleAt: string | null;
  missing: boolean;
  missingReason: string;
  heartbeatAt: string;
  heartbeatOk: boolean;
  activeFault: FaultRecord | null;
  recentFaults: FaultRecord[];
}

function avgOrNull(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function cardMonitorRows(state: V4State, startIso: string, endIso: string): CardMonitorRow[] {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const samples = samplesInWindow(state, startIso, endIso);
  const rows: CardMonitorRow[] = [];
  state.nodes.forEach((node) => {
    node.cardIds.forEach((cardId) => {
      const card = state.cards.find((c) => c.id === cardId);
      if (!card) return;
      const cardSamples = samples.filter((x) => x.cardId === cardId || (x.kind === 'card' && x.nodeId === node.id && !x.cardId));
      const activeFault = cardFaultsOf(state, cardId).find((f) => f.status === 'active') || null;
      const recentFaults = cardFaultsOf(state, cardId).filter((f) => {
        const s = parseTime(f.startedAt);
        const e = f.recoveredAt ? parseTime(f.recoveredAt) : null;
        return s < end && (e === null || e > start || f.status === 'active');
      });
      const line = lineOfNode(state, node.id, state.clock);
      const instances = state.instances.filter((i) => i.nodeId === node.id && i.cardIds.includes(cardId));
      const health = activeFault ? '故障' : card.health;
      const lastSample = cardSamples.length ? cardSamples[cardSamples.length - 1] : null;
      const faulted = !!activeFault;
      rows.push({
        cardId,
        assetId: card.assetId || card.id,
        nodeId: node.id,
        nodeCode: node.code,
        nodeModel: node.nodeModel,
        slot: card.slot,
        memoryGb: card.memoryGb,
        health,
        status: activeFault ? '故障' : card.status,
        lineId: line?.id || null,
        lineCode: line?.code || null,
        productLineId: line?.productLineId || null,
        instanceIds: instances.map((i) => i.id),
        computeUtil: avgOrNull(cardSamples.map((x) => x.computeUtil)),
        memUtil: avgOrNull(cardSamples.map((x) => x.memUtil)),
        tempC: avgOrNull(cardSamples.map((x) => x.tempC)),
        powerW: avgOrNull(cardSamples.map((x) => x.powerW)),
        sampleCount: cardSamples.length,
        lastSampleAt: lastSample ? lastSample.at : null,
        missing: cardSamples.length === 0,
        missingReason: cardSamples.length === 0 ? '窗口内无该卡监控样本（缺测）' : '',
        heartbeatAt: faulted ? activeFault!.startedAt : state.clock,
        heartbeatOk: !faulted && node.takeoverStatus === '已接管',
        activeFault,
        recentFaults,
      });
    });
  });
  return rows;
}

export interface NodeMonitorRow {
  nodeId: string;
  code: string;
  name: string;
  nodeModel: string;
  vendor: string;
  cards: number;
  usage: string;
  health: string;
  lineId: string | null;
  lineCode: string | null;
  productLineId: string | null;
  instanceIds: string[];
  computeUtil: number | null;
  memUtil: number | null;
  tempMaxC: number | null;
  tempAvgC: number | null;
  powerW: number | null;
  sampleCount: number;
  lastSampleAt: string | null;
  missing: boolean;
  missingReason: string;
  heartbeatAt: string;
  heartbeatOk: boolean;
  agentStatus: string;
  activeFault: FaultRecord | null;
  recentFaults: FaultRecord[];
  cardFaults: number;
}

export function nodeMonitorRows(state: V4State, startIso: string, endIso: string): NodeMonitorRow[] {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const samples = samplesInWindow(state, startIso, endIso);
  const cardRows = cardMonitorRows(state, startIso, endIso);
  return state.nodes.map((node) => {
    const nodeSamples = samples.filter((x) => x.nodeId === node.id);
    const cards = node.cardIds.map((id) => cardRows.find((r) => r.cardId === id)).filter(Boolean) as CardMonitorRow[];
    const line = lineOfNode(state, node.id, state.clock);
    const agent = state.agents.find((a) => a.nodeId === node.id);
    const recentFaults = state.faults.filter((f) => {
      const matchTarget = (f.targetType === 'node' && f.targetId === node.id) || (f.targetType === 'card' && cardFaultsOf(state, f.targetId).some((cf) => cf.id === f.id) && state.cards.find((c) => c.id === f.targetId)?.nodeId === node.id) || (f.targetType === 'line' && line && f.targetId === line.id);
      if (!matchTarget) return false;
      const s = parseTime(f.startedAt);
      const e = f.recoveredAt ? parseTime(f.recoveredAt) : null;
      return s < end && (e === null || e > start || f.status === 'active');
    });
    const activeFault = recentFaults.find((f) => f.status === 'active') || null;
    const nodeCompute = nodeSamples.filter((x) => x.kind === 'node').map((x) => x.computeUtil);
    const computeVals = nodeCompute.length ? nodeCompute : cards.map((c) => c.computeUtil).filter((x): x is number => x != null);
    const memVals = nodeSamples.filter((x) => x.kind === 'node').map((x) => x.memUtil);
    const memAvg = memVals.length ? avgOrNull(memVals) : avgOrNull(cards.map((c) => c.memUtil).filter((x): x is number => x != null));
    const temps = nodeSamples.length ? nodeSamples.map((x) => x.tempC) : cards.map((c) => c.tempC).filter((x): x is number => x != null);
    const powerSum = cards.length ? cards.reduce((acc, c) => acc + (c.powerW || 0), 0) : nodeSamples.reduce((acc, x) => acc + x.powerW, 0);
    const sampleCount = cards.reduce((acc, c) => acc + c.sampleCount, 0) + nodeSamples.length;
    const cardFaultCount = cards.filter((c) => c.health === '故障').length;
    return {
      nodeId: node.id,
      code: node.code,
      name: node.name,
      nodeModel: node.nodeModel,
      vendor: node.vendor,
      cards: node.cards,
      usage: node.usage,
      health: activeFault ? '故障' : node.health,
      lineId: line?.id || null,
      lineCode: line?.code || null,
      productLineId: line?.productLineId || null,
      instanceIds: state.instances.filter((i) => i.nodeId === node.id).map((i) => i.id),
      computeUtil: avgOrNull(computeVals),
      memUtil: memAvg,
      tempMaxC: temps.length ? Math.max(...temps) : null,
      tempAvgC: avgOrNull(temps),
      powerW: powerSum > 0 ? powerSum : null,
      sampleCount,
      lastSampleAt: nodeSamples.length ? nodeSamples[nodeSamples.length - 1].at : cards.map((c) => c.lastSampleAt).filter(Boolean).sort().pop() || null,
      missing: sampleCount === 0,
      missingReason: sampleCount === 0 ? '窗口内无该节点监控样本（缺测）' : '',
      heartbeatAt: activeFault ? activeFault.startedAt : state.clock,
      heartbeatOk: !activeFault && node.takeoverStatus === '已接管',
      agentStatus: agent ? `${agent.status} · 心跳${activeFault ? '中断' : '正常'}` : '无 Agent',
      activeFault,
      recentFaults,
      cardFaults: cardFaultCount,
    };
  });
}

export interface DeviceDetail {
  card: CardMonitorRow | null;
  node: NodeMonitorRow | null;
  line: ProductionLine | null;
  productLine: ProductLine | null;
  instances: ReturnType<typeof instancesOfNode>;
  faults: FaultRecord[];
  samples: MonitorSample[];
  occupancy: { lineId: string; startedAt: string; reason?: string } | null;
}

function instancesOfNode(state: V4State, nodeId: string) {
  return state.instances.filter((i) => i.nodeId === nodeId);
}

export function deviceDetail(state: V4State, cardId: string, startIso: string, endIso: string): DeviceDetail {
  const cardRow = cardMonitorRows(state, startIso, endIso).find((r) => r.cardId === cardId) || null;
  const cardRaw = state.cards.find((c) => c.id === cardId);
  const nodeId = cardRow?.nodeId || cardRaw?.nodeId || '';
  const nodeRow = nodeMonitorRows(state, startIso, endIso).find((n) => n.nodeId === nodeId) || null;
  const line = nodeId ? lineOfNode(state, nodeId, state.clock) || null : null;
  const productLine = line?.productLineId ? state.productLines.find((p) => p.id === line.productLineId) || null : null;
  const samples = cardRaw ? samplesInWindow(state, startIso, endIso).filter((x) => x.cardId === cardRaw.id) : [];
  const occRaw = nodeId ? activeOccupancyOfNode(state, nodeId, parseTime(state.clock)) : null;
  const faults = state.faults.filter((f) => {
    if (f.targetType === 'card' && f.targetId === cardId) return true;
    if (f.targetType === 'node' && f.targetId === nodeId) return true;
    if (f.targetType === 'line' && line && f.targetId === line.id) return true;
    return false;
  });
  return {
    card: cardRow,
    node: nodeRow,
    line: line || null,
    productLine: productLine || null,
    instances: nodeId ? instancesOfNode(state, nodeId) : [],
    faults,
    samples,
    occupancy: occRaw ? { lineId: occRaw.lineId, startedAt: occRaw.startedAt, reason: occRaw.reason } : null,
  };
}

export interface FaultTimelineEntry {
  faultId: string;
  targetType: FaultRecord['targetType'];
  targetId: string;
  targetLabel: string;
  startedAt: string;
  recoveredAt: string | null;
  status: FaultRecord['status'];
  reason: string;
  durationSec: number | null;
  withinWindow: boolean;
}

export function faultTimeline(state: V4State, startIso: string, endIso: string): FaultTimelineEntry[] {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  return state.faults
    .map((f) => {
      const s = parseTime(f.startedAt);
      const e = f.recoveredAt ? parseTime(f.recoveredAt) : null;
      const overlaps = s < end && (e === null || e > start);
      const label =
        f.targetType === 'line'
          ? state.productionLines.find((l) => l.id === f.targetId)?.code || f.targetId
          : f.targetType === 'node'
            ? state.nodes.find((n) => n.id === f.targetId)?.code || f.targetId
            : f.targetId;
      return {
        faultId: f.id,
        targetType: f.targetType,
        targetId: f.targetId,
        targetLabel: label,
        startedAt: f.startedAt,
        recoveredAt: f.recoveredAt || null,
        status: f.status,
        reason: f.reason,
        durationSec: e != null ? Math.max(0, (e - s) / 1000) : null,
        withinWindow: overlaps,
      };
    })
    .sort((a, b) => parseTime(b.startedAt) - parseTime(a.startedAt));
}

export interface MonitorKpiSummary {
  nodeCount: number;
  nodeHealthy: number;
  nodeFault: number;
  cardCount: number;
  cardFault: number;
  cardHealthy: number;
  maxTempC: number | null;
  avgComputeUtil: number | null;
  avgMemUtil: number | null;
  totalPowerW: number | null;
  coverage: MonitorCoverage;
}

export function monitorKpis(state: V4State, startIso: string, endIso: string): MonitorKpiSummary {
  const cards = cardMonitorRows(state, startIso, endIso);
  const nodes = nodeMonitorRows(state, startIso, endIso);
  const temps = cards.map((c) => c.tempC).filter((x): x is number => x != null);
  const powers = cards.map((c) => c.powerW).filter((x): x is number => x != null);
  return {
    nodeCount: nodes.length,
    nodeHealthy: nodes.filter((n) => n.health === '健康').length,
    nodeFault: nodes.filter((n) => n.health === '故障' || n.health === '未知').length,
    cardCount: cards.length,
    cardFault: cards.filter((c) => c.health === '故障').length,
    cardHealthy: cards.filter((c) => c.health === '健康').length,
    maxTempC: temps.length ? Math.max(...temps) : null,
    avgComputeUtil: avgOrNull(cards.map((c) => c.computeUtil).filter((x): x is number => x != null)),
    avgMemUtil: avgOrNull(cards.map((c) => c.memUtil).filter((x): x is number => x != null)),
    totalPowerW: powers.length ? powers.reduce((a, b) => a + b, 0) : null,
    coverage: monitorCoverage(state, startIso, endIso),
  };
}

/* ---------------- P19 集群监控 ---------------- */

export interface ClusterMonitorRow {
  clusterId: string;
  code: string;
  name: string;
  nodeModel: string;
  status: string;
  health: string;
  nodeIds: string[];
  healthyNodes: number;
  faultNodes: string[];
  unknownNodes: string[];
  groupRows: Array<{ groupId: string; code: string; name: string; purpose: string; nodeCount: number; occupiedNodes: number; idleNodes: number; linkedLineIds: string[] }>;
  ungroupedNodes: string[];
  totalCards: number;
  occupiedCards: number;
  idleCards: number;
  freeNodes: number;
  remainingCapacity: Vec;
  schedulingFailures: Array<{ id: string; name: string; at: string; reason: string }>;
  lineIds: string[];
  instanceCount: number;
  abnormalMembers: Array<{ id: string; kind: 'node' | 'group' | 'task'; detail: string }>;
  activeFaults: FaultRecord[];
}

export function clusterMonitorRows(state: V4State, _startIso: string, _endIso: string): ClusterMonitorRow[] {
  const activeFaults = state.faults.filter((f) => f.status === 'active');
  return state.clusters.map((c) => {
    const clusterNodes = state.nodes.filter((n) => c.nodeIds.includes(n.id));
    const faultNodes = clusterNodes.filter((n) => n.health === '故障' || activeFaults.some((f) => f.targetType === 'node' && f.targetId === n.id)).map((n) => n.id);
    const unknownNodes = clusterNodes.filter((n) => n.health === '未知').map((n) => n.id);
    const groups = state.groups.filter((g) => g.clusterId === c.id);
    const groupRows = groups.map((g) => {
      const gn = clusterNodes.filter((n) => n.groupId === g.id);
      const occupiedNodes = gn.filter((n) => n.usage === '已占用' || activeOccupancyOfNode(state, n.id, parseTime(state.clock)) != null);
      return {
        groupId: g.id,
        code: g.code,
        name: g.name,
        purpose: g.purpose,
        nodeCount: gn.length,
        occupiedNodes: occupiedNodes.length,
        idleNodes: gn.length - occupiedNodes.length,
        linkedLineIds: g.linkedLineIds,
      };
    });
    const ungroupedNodes = clusterNodes.filter((n) => !n.groupId).map((n) => n.id);
    const totalCards = clusterNodes.reduce((a, n) => a + n.cards, 0);
    const occupiedCards = clusterNodes.reduce((a, n) => a + ((n.usage === '已占用' || activeOccupancyOfNode(state, n.id, parseTime(state.clock))) ? n.cards : 0), 0);
    const freeNodes = clusterNodes.filter((n) => n.usage === '空闲' && n.health === '健康' && !!n.groupId).length;
    const cap = clusterNodes.reduce((acc, n) => {
      const line = state.productionLines.find((l) => l.nodeIds.includes(n.id) && l.status === '生产中');
      if (line) {
        const detail = lineCapacityDetailAt(state, line, state.clock);
        if (!detail.faulted) return vAdd(acc, detail.unit);
      }
      return acc;
    }, ZERO_VEC);
    const lineIds = state.productionLines.filter((l) => l.clusterId === c.id).map((l) => l.id);
    const instances = state.instances.filter((i) => lineIds.includes(i.lineId));
    const failedTasks = (c.tasks || []).filter((t) => t.status === '失败').map((t) => ({ id: t.id, name: t.name, at: t.at, reason: '调度任务失败' }));
    // 资源组/产线约束问题作为调度失败候选
    const groupTasks = groups.flatMap((g) =>
      (g.linkedLineIds || [])
        .filter((lid) => !state.productionLines.some((l) => l.id === lid))
        .map((lid) => ({ id: `SCHED-${g.id}-${lid}`, name: `资源组 ${g.code} 关联产线 ${lid} 不存在`, at: state.clock, reason: '无效关联' })),
    );
    const schedulingFailures = [...failedTasks, ...groupTasks];
    const abnormalMembers: ClusterMonitorRow['abnormalMembers'] = [
      ...faultNodes.map((id) => ({ id, kind: 'node' as const, detail: `节点 ${state.nodes.find((n) => n.id === id)?.code || id} 健康异常` })),
      ...groupRows.filter((g) => g.nodeCount > 0 && g.linkedLineIds.length === 0).map((g) => ({ id: g.groupId, kind: 'group' as const, detail: `资源组 ${g.code} 未关联生产线` })),
      ...schedulingFailures.map((t) => ({ id: t.id, kind: 'task' as const, detail: t.name })),
    ];
    return {
      clusterId: c.id,
      code: c.code,
      name: c.name,
      nodeModel: c.nodeModel,
      status: c.status,
      health: faultNodes.length > 0 ? '降级' : c.health,
      nodeIds: c.nodeIds,
      healthyNodes: clusterNodes.filter((n) => n.health === '健康' && !faultNodes.includes(n.id)).length,
      faultNodes,
      unknownNodes,
      groupRows,
      ungroupedNodes,
      totalCards,
      occupiedCards,
      idleCards: totalCards - occupiedCards,
      freeNodes,
      remainingCapacity: cap,
      schedulingFailures,
      lineIds,
      instanceCount: instances.length,
      abnormalMembers,
      activeFaults: activeFaults.filter((f) => (f.targetType === 'node' && c.nodeIds.includes(f.targetId)) || (f.targetType === 'line' && lineIds.includes(f.targetId)) || (f.targetType === 'card' && state.cards.find((card) => card.id === f.targetId && c.nodeIds.includes(card.nodeId)))),
    };
  });
}

/* ---------------- P20 生产线监控 ---------------- */

export interface LineMonitorRow {
  lineId: string;
  code: string;
  name: string;
  clusterId: string;
  nodeModel: string;
  recipeId: string;
  recipeCode: string;
  topology: '混合' | '分离';
  productLineId: string | null;
  status: ProductionLine['status'];
  health: string;
  scale: number;
  targetScale: number;
  pendingScale: number;
  nodeCount: number;
  standard: Vec;
  effective: Vec;
  faulted: boolean;
  paused: boolean;
  preheatOrScale: boolean;
  faultNote: string;
  instances: Array<{ id: string; role: string; nodeId: string; status: string; deploymentVersion: string }>;
  roleCounts: Array<{ role: '混合' | 'P' | 'D'; target: number; deployed: number; healthy: number; abnormal: number; label: string }>;
  throughputIn: number | null;
  throughputOut: number | null;
  processed: number | null;
  hitRate: number | null;
  queue: number | null;
  queueNote: string;
  concurrency: number | null;
  concurrencyLimit: number | null;
  concurrencyNote: string;
  transportBottleneck: string;
  missingReason: string;
  usageCoverageNote: string;
}

export function lineMonitorRows(state: V4State, startIso: string, endIso: string): LineMonitorRow[] {
  const usageRecords = usageRecordsInWindow(state, startIso, endIso, true);
  const windowSec = Math.max(1, (parseTime(endIso) - parseTime(startIso)) / 1000);
  return state.productionLines.map((line) => {
    const detail = lineCapacityDetailAt(state, line, state.clock);
    const recipe = state.recipes.find((r) => r.id === line.recipeVersionId);
    const topology: '混合' | '分离' = recipe?.instanceSpec.topology === '分离' ? '分离' : '混合';
    const recs = usageRecords.filter((u) => u.lineId === line.id);
    const agg = recs.reduce((acc, r) => addUsageAggregate(acc, r), emptyUsageAggregate());
    const hasUsage = recs.length > 0;
    const instances = state.instances.filter((i) => i.lineId === line.id);
    const abnormalInstances = instances.filter((i) => i.status === '异常').length;
    const roleList: Array<'混合' | 'P' | 'D'> = topology === '分离' ? ['P', 'D'] : ['混合'];
    const roleCounts = roleList.map((role) => {
      const roleInsts = instances.filter((i) => i.role === role);
      const healthy = roleInsts.filter((i) => i.status === '运行中').length;
      return {
        role,
        target: Math.max(line.targetInstances || roleInsts.length, roleInsts.length),
        deployed: roleInsts.length,
        healthy,
        abnormal: roleInsts.filter((i) => i.status === '异常').length,
        label: role === '混合' ? '混合（联合）' : role,
      };
    });
    let faultNote = '';
    if (line.status === '预热中' || (line.pendingScale || 0) > 0) faultNote = '扩容预热中：新增节点尚未通过联验，有效产能保持原规模';
    if (detail.faulted) faultNote = `${faultNote ? faultNote + '；' : ''}故障影响节点 ${detail.affectedNodes.length ? detail.affectedNodes.join('、') : '整线'}，有效产能按健康单元折算`;
    if (line.status === '已暂停') faultNote = `${faultNote ? faultNote + '；' : ''}已暂停：保留占用、有效产能为零、继续计租`;
    if (line.status === '已停产') faultNote = `${faultNote ? faultNote + '；' : ''}已停产释放：不再贡献产能`;
    const maxConc = recipe ? recipe.inference.maxConcurrency * Math.max(line.scale, 1) : null;
    const transportBottleneck =
      topology === '分离'
        ? `KV 传输条件：${recipe?.instanceSpec.kvTransport || '未登记'}；P/D 联合上限取两项最小值，不重复分摊`
        : '不适用：混合部署无跨机 KV 传输';
    return {
      lineId: line.id,
      code: line.code,
      name: line.name,
      clusterId: line.clusterId,
      nodeModel: line.nodeModel,
      recipeId: line.recipeVersionId,
      recipeCode: recipe?.code || line.recipeVersionId,
      topology,
      productLineId: line.productLineId || null,
      status: line.status,
      health: detail.faulted ? '降级/故障' : line.health,
      scale: line.scale,
      targetScale: line.targetScale,
      pendingScale: line.pendingScale || 0,
      nodeCount: line.nodeIds.length,
      standard: detail.standard,
      effective: detail.effective,
      faulted: detail.faulted,
      paused: line.status === '已暂停' || line.status === '已停产' || line.status === '已归档',
      preheatOrScale: line.status === '预热中' || (line.pendingScale || 0) > 0,
      faultNote,
      instances: instances.map((i) => ({ id: i.id, role: i.role, nodeId: i.nodeId, status: i.status, deploymentVersion: i.deploymentVersion })),
      roleCounts,
      throughputIn: hasUsage ? agg.input / windowSec : null,
      throughputOut: hasUsage ? agg.output / windowSec : null,
      processed: hasUsage ? agg.processed : null,
      hitRate: hasUsage && agg.input > 0 ? agg.hit / agg.input : null,
      queue: null,
      queueNote: '待确认：首期模拟未采集逐秒排队样本',
      concurrency: null,
      concurrencyLimit: maxConc,
      concurrencyNote: maxConc != null ? '当前并发无实时采样；上限按配方最大并发 × 实例规模' : '无配方并发配置',
      transportBottleneck,
      missingReason: hasUsage ? '' : '窗口内无该生产线用量桶（缺测）',
      usageCoverageNote: hasUsage ? `${recs.length} 个用量桶` : '无用量样本',
    };
  });
}

export interface LineEventRow {
  at: string;
  kind: 'fault' | 'recover' | 'instance' | 'scale' | 'alert' | 'log';
  title: string;
  detail: string;
  masked: boolean;
}

export function lineEvents(state: V4State, lineId: string, startIso: string, endIso: string): LineEventRow[] {
  const line = state.productionLines.find((l) => l.id === lineId);
  if (!line) return [];
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const inWin = (t: string) => {
    const ms = parseTime(t);
    return ms >= start && ms <= end;
  };
  const rows: LineEventRow[] = [];
  state.faults.forEach((f) => {
    const impacts = f.targetType === 'line' ? f.targetId === line.id : f.targetType === 'node' ? line.nodeIds.includes(f.targetId) : (() => {
      const c = state.cards.find((x) => x.id === f.targetId);
      return c ? line.nodeIds.includes(c.nodeId) : false;
    })();
    if (!impacts) return;
    if (inWin(f.startedAt)) rows.push({ at: f.startedAt, kind: 'fault', title: `故障触发 ${f.targetType === 'line' ? '整线' : f.targetType === 'card' ? `单卡 ${f.targetId}` : `节点 ${f.targetId}`}`, detail: f.reason, masked: true });
    if (f.recoveredAt && inWin(f.recoveredAt)) rows.push({ at: f.recoveredAt, kind: 'recover', title: '故障恢复', detail: `${f.recoveredBy || '系统'} 完成复检/恢复；告警按恢复条件自动恢复`, masked: true });
  });
  line.nodeIds.forEach((nid) => {
    const insts = state.instances.filter((i) => i.lineId === line.id && i.nodeId === nid);
    insts.forEach((i) => {
      if (i.readyAt && inWin(i.readyAt)) rows.push({ at: i.readyAt, kind: 'instance', title: `实例 ${i.id} 就绪`, detail: `部署版本 ${i.deploymentVersion} · 节点 ${nid} · 角色 ${i.role}`, masked: true });
    });
  });
  if (inWin(line.createdAt)) rows.push({ at: line.createdAt, kind: 'scale', title: `生产线 ${line.code} 创建`, detail: `${line.nodeModel} · 配方 ${line.recipeVersionId}`, masked: true });
  if (inWin(line.updatedAt)) rows.push({ at: line.updatedAt, kind: 'scale', title: '规模/配置变更', detail: `规模 ${line.scale}/${line.targetScale} · 状态 ${line.status}`, masked: true });
  state.alerts.forEach((a) => {
    if (a.objectId !== line.id && a.productLineId !== line.productLineId) return;
    a.timeline.forEach((t) => {
      if (inWin(t.at)) rows.push({ at: t.at, kind: 'alert', title: `告警${t.action}：${a.title}`, detail: t.note || '—', masked: true });
    });
  });
  // 模拟脱敏日志：仅状态摘要，不含凭据、请求正文或敏感环境变量
  const samples = samplesInWindow(state, startIso, endIso);
  const nodeCards = new Set(line.nodeIds);
  const lineSamples = samples.filter((s) => nodeCards.has(s.nodeId));
  if (lineSamples.length > 0) {
    const lastAt = lineSamples.map((s) => s.at).sort()[lineSamples.length - 1];
    const avg = avgOrNull(lineSamples.map((s) => s.computeUtil));
    rows.push({
      at: lastAt,
      kind: 'log',
      title: '健康检查/采集摘要（脱敏）',
      detail: `样本 ${lineSamples.length} 条；最近计算利用率 ${avg != null ? `${(avg * 100).toFixed(1)}%` : '—'}；凭据、请求正文与敏感环境变量已脱敏`,
      masked: true,
    });
  } else {
    rows.push({ at: state.clock, kind: 'log', title: '日志缺测', detail: '窗口内无该生产线监控样本，日志与健康探测不可判定', masked: true });
  }
  return rows.sort((a, b) => parseTime(b.at) - parseTime(a.at));
}

/* ---------------- P21 产品线监控 ---------------- */

export interface ProductLineMonitorRow {
  productLineId: string;
  code: string;
  name: string;
  status: ProductLine['status'];
  health: string;
  standard: Vec;
  effective: Vec;
  realtime: Vec | null;
  realtimeNote: string;
  realtimeCoverage: string;
  guaranteed: Vec;
  remaining: Vec;
  gap: Vec;
  pendingDemand: Vec;
  demandGap: Vec;
  realtimeGapNote: string;
  utilizationEffectiveIn: number | null;
  utilizationEffectiveOut: number | null;
  loadRate: number | null;
  loadRateNote: string;
  actualThroughputIn: number | null;
  actualThroughputOut: number | null;
  hitRate: number | null;
  successRate: number | null;
  qualityNote: string;
  customers: Array<{ customerId: string; name: string; guaranteed: Vec; requestCount: number; processed: number; throughputIn: number; throughputOut: number; missing: boolean }>;
  lines: Array<{ lineId: string; code: string; name: string; standard: Vec; effective: Vec; healthy: boolean; faulted: boolean; paused: boolean; preheating: boolean }>;
  riskWindows: Array<{ startIso: string; endIso: string; gap: Vec; guaranteed: Vec; effective: Vec; customerIds: string[] }>;
  abnormal: boolean;
  abnormalReason: string;
}

export function productLineMonitorRows(state: V4State, startIso: string, endIso: string): ProductLineMonitorRow[] {
  const usageRecords = usageRecordsInWindow(state, startIso, endIso, true);
  const windowSec = Math.max(1, (parseTime(endIso) - parseTime(startIso)) / 1000);
  const horizonEnd = Math.max(parseTime(endIso), dayEndMs(state.clock));
  return state.productLines.map((pl) => {
    const cap = productLineCapacityAt(state, pl.id, state.clock);
    const ledger = ledgerAt(state, pl.id, state.clock);
    const recs = usageRecords.filter((u) => u.productLineId === pl.id);
    const agg = recs.reduce((acc, r) => addUsageAggregate(acc, r), emptyUsageAggregate());
    const hasUsage = recs.length > 0;
    const actualIn = hasUsage ? agg.input / windowSec : null;
    const actualOut = hasUsage ? agg.output / windowSec : null;
    const effIn = cap.effective.in;
    const effOut = cap.effective.out;
    const utilIn = hasUsage && effIn > 0 ? actualIn! / effIn : null;
    const utilOut = hasUsage && effOut > 0 ? actualOut! / effOut : null;
    const windows = productLineLedger(state, pl.id, toBeijingIso(Math.min(parseTime(startIso), parseTime(state.clock))), toBeijingIso(horizonEnd));
    const riskWindows = windows
      .filter((w) => !vIsZero(w.gap))
      .map((w) => ({ startIso: w.startIso, endIso: w.endIso, gap: cloneVec(w.gap), guaranteed: cloneVec(w.guaranteed), effective: cloneVec(w.effective), customerIds: w.customers.map((c) => c.customerId) }));
    const customers = state.customers
      .filter((c) => state.reservations.some((r) => r.customerId === c.id && r.productLineId === pl.id) || recs.some((u) => u.customerId === c.id))
      .map((c) => {
        const cRecs = recs.filter((u) => u.customerId === c.id);
        const cAgg = cRecs.reduce((acc, r) => addUsageAggregate(acc, r), emptyUsageAggregate());
        const activeRes = state.reservations.filter((r) => r.customerId === c.id && r.productLineId === pl.id && r.status !== '已释放' && r.status !== '已取消').sort((a, b) => parseTime(b.startIso) - parseTime(a.startIso))[0];
        return {
          customerId: c.id,
          name: c.name,
          guaranteed: activeRes ? cloneVec(activeRes.guaranteed) : ZERO_VEC,
          requestCount: cRecs.length ? cAgg.requests : 0,
          processed: cRecs.length ? cAgg.processed : 0,
          throughputIn: cRecs.length ? cAgg.input / windowSec : 0,
          throughputOut: cRecs.length ? cAgg.output / windowSec : 0,
          missing: cRecs.length === 0,
        };
      });
    const lines = cap.lines.map((l) => {
      const line = state.productionLines.find((x) => x.id === l.lineId);
      const detail = line ? lineCapacityDetailAt(state, line, state.clock) : null;
      return {
        lineId: l.lineId,
        code: l.code,
        name: l.name,
        standard: l.standard,
        effective: l.effective,
        healthy: l.healthy,
        faulted: detail?.faulted || false,
        paused: detail?.paused || false,
        preheating: line ? line.status === '预热中' || (line.pendingScale || 0) > 0 : false,
      };
    });
    let abnormalReason = '';
    if (!vIsZero(ledger.gap)) abnormalReason = `保障缺口 ${fmtVecPlain(ledger.gap)}（有效 ${fmtVecPlain(cap.effective)}，保障 ${fmtVecPlain(ledger.guaranteed)}）`;
    else if (lines.some((l) => l.faulted)) abnormalReason = `部分产线故障/降级：${lines.filter((l) => l.faulted).map((l) => l.code).join('、')}`;
    else if (lines.some((l) => l.paused)) abnormalReason = '存在已暂停/停产产线';
    else if (lines.some((l) => l.preheating)) abnormalReason = '扩容预热中（有效产能未增加）';
    else if (!vIsZero(ledger.demandGap)) abnormalReason = `新增需求缺口 ${fmtVecPlain(ledger.demandGap)}`;
    const warnOver100 = (utilIn != null && utilIn > 1) || (utilOut != null && utilOut > 1);
    return {
      productLineId: pl.id,
      code: pl.code,
      name: pl.name,
      status: pl.status,
      health: pl.health,
      standard: cap.standard,
      effective: cap.effective,
      realtime: null,
      realtimeNote: '实时可持续产能 R 待评估（首期仅标准条件有效产能口径，禁止用未知作零推导）',
      realtimeCoverage: `已评估 0 / ${state.productLines.length} 条产品线；覆盖不全，标注部分汇总`,
      guaranteed: ledger.guaranteed,
      remaining: ledger.remaining,
      gap: ledger.gap,
      pendingDemand: ledger.pendingDemand,
      demandGap: ledger.demandGap,
      realtimeGapNote: '实时风险缺口待评估（需 R 证据）；以下有效台账缺口单独列示，不与实时风险混同',
      utilizationEffectiveIn: utilIn,
      utilizationEffectiveOut: utilOut,
      loadRate: null,
      loadRateNote: '实时负载率 = 实际吞吐 ÷ 实时可持续产能：R 待评估，禁止以未知作零推导',
      actualThroughputIn: actualIn,
      actualThroughputOut: actualOut,
      hitRate: hasUsage && agg.input > 0 ? agg.hit / agg.input : null,
      successRate: hasUsage && agg.success + agg.failed > 0 ? agg.success / (agg.success + agg.failed) : null,
      qualityNote: hasUsage ? (warnOver100 ? '实际吞吐超过有效产能，请检查场景与基线' : '按同期用量桶计算') : '窗口内无用量样本，质量指标缺测',
      customers,
      lines,
      riskWindows,
      abnormal: abnormalReason !== '',
      abnormalReason,
    };
  });
}

export interface ProductLineMonitorDetail {
  row: ProductLineMonitorRow;
  ledgerWindows: ReturnType<typeof productLineLedger>;
  customersAll: Array<{ customerId: string; name: string; reservationId: string; guaranteed: Vec; startIso: string; endIso: string; status: string; note?: string }>;
  affectedCustomerIds: string[];
  alerts: Alert[];
  lines: ProductionLine[];
}

export function productLineMonitorDetail(state: V4State, plId: string, startIso: string, endIso: string): ProductLineMonitorDetail | null {
  const row = productLineMonitorRows(state, startIso, endIso).find((r) => r.productLineId === plId);
  if (!row) return null;
  const start = toBeijingIso(Math.min(parseTime(startIso), parseTime(state.clock)));
  const end = toBeijingIso(Math.max(parseTime(endIso), dayEndMs(state.clock)));
  const windows = productLineLedger(state, plId, start, end);
  const customersAll = state.reservations
    .filter((r) => r.productLineId === plId && r.status !== '已释放' && r.status !== '已取消')
    .map((r) => ({
      customerId: r.customerId,
      name: state.customers.find((c) => c.id === r.customerId)?.name || r.customerId,
      reservationId: r.id,
      guaranteed: cloneVec(r.guaranteed),
      startIso: r.startIso,
      endIso: r.endIso,
      status: r.status,
      note: r.note,
    }));
  const affectedCustomerIds = Array.from(new Set(row.riskWindows.flatMap((w) => w.customerIds)));
  const alerts = state.alerts.filter((a) => a.productLineId === plId || row.lines.some((l) => l.lineId === a.objectId));
  const lines = state.productionLines.filter((l) => row.lines.some((x) => x.lineId === l.id));
  return { row, ledgerWindows: windows, customersAll, affectedCustomerIds, alerts, lines };
}

/* ---------------- P22 网关监控 ---------------- */

export interface LatencyStats {
  mean: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  sampleCount: number;
  note: string;
}

export interface GatewayMonitorData {
  gatewayId: string | null;
  gatewayStatus: string;
  healthyTargets: number;
  totalTargets: number;
  availableTargets: string[];
  snapshot: { at: string; qps: number | null; rpm: number | null; tpm: number | null; errorRate: number | null; errorCount: number | null; note: string };
  usage: {
    hasData: boolean;
    qps: number | null;
    rpm: number | null;
    tpm: number | null;
    requests: number;
    accepted: number;
    success: number;
    failed: number;
    timeout: number;
    tokens: number;
    missingReason: string;
  };
  latency: {
    e2e: LatencyStats;
    ttft: LatencyStats;
    tpot: LatencyStats;
    usageTtftAvgMs: number | null;
    usageTpotAvgMs: number | null;
    usageSampleRequests: number;
  };
  errors: Array<{ key: string; label: string; count: number; rate: number | null; productLineId?: string; status?: string }>;
  byProductLine: Array<{ productLineId: string; code: string; name: string; requests: number; accepted: number; success: number; failed: number; timeout: number; tokens: number; qps: number | null; rpm: number | null; tpm: number | null; errors: number; errorRate: number | null; drivePath: string }>;
  coverageNote: string;
}

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function latencyStats(values: number[], noteIfEmpty: string): LatencyStats {
  if (values.length === 0) {
    return { mean: null, p50: null, p95: null, p99: null, sampleCount: 0, note: noteIfEmpty };
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    p50: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    p99: quantile(sorted, 0.99),
    sampleCount: sorted.length,
    note: `样本量 ${sorted.length}`,
  };
}

export function gatewayMonitorData(state: V4State, startIso: string, endIso: string): GatewayMonitorData {
  const gw = state.gateways[0] || null;
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const windowSec = Math.max(1, (end - start) / 1000);
  const usageRecords = usageRecordsInWindow(state, startIso, endIso, true);
  const agg = usageRecords.reduce((acc, r) => addUsageAggregate(acc, r), emptyUsageAggregate());
  const hasUsage = usageRecords.length > 0;
  const requests = state.requests.filter((r) => {
    const t = parseTime(r.createdAt);
    return t >= start && t < end;
  });
  const reqWithLatency = requests.filter((r) => r.latencyMs != null && Number.isFinite(r.latencyMs));
  const reqWithTtft = requests.filter((r) => r.ttftMs != null && Number.isFinite(r.ttftMs));
  const reqWithTpot = requests.filter((r) => r.tpotMs != null && Number.isFinite(r.tpotMs) && r.output >= 2);
  const usageWithLatency = usageRecords.filter((u) => (u.ttftAvgMs != null || u.tpotAvgMs != null) && (u.requests || 0) > 0);
  const weighted = (pick: (u: UsageRecord) => number | undefined) => {
    let w = 0;
    let sw = 0;
    usageWithLatency.forEach((u) => {
      const v = pick(u);
      if (v != null) {
        const n = u.requests || 0;
        w += v * n;
        sw += n;
      }
    });
    return sw > 0 ? w / sw : null;
  };
  const availableTargets = state.productionLines
    .filter((l) => l.status === '生产中' && l.health === '健康' && !lineCapacityDetailAt(state, l, state.clock).faulted)
    .map((l) => l.id);
  const healthyTargetsLive = availableTargets.length;
  const totalTargets = state.productionLines.filter((l) => l.status !== '已归档' && l.status !== '已停产').length;

  // 错误分布：请求状态 + 用量失败/超时，按错误类型聚合
  const errorMap = new Map<string, { key: string; label: string; count: number; productLineId?: string; status?: string }>();
  const addErr = (key: string, label: string, delta: number, productLineId?: string, status?: string) => {
    const k = `${key}::${productLineId || ''}::${status || ''}`;
    const cur = errorMap.get(k) || { key, label, count: 0, productLineId, status };
    cur.count += delta;
    errorMap.set(k, cur);
  };
  requests.forEach((r) => {
    if (r.status !== '成功') addErr(r.status, r.error || r.status, 1, r.productLineId, r.status);
    r.attempts.forEach((a) => {
      if (a.status !== '成功') addErr(a.status, a.error || a.status, 1, r.productLineId, a.status);
    });
  });
  usageRecords.forEach((u) => {
    if ((u.failed || 0) > 0) addErr('失败', '请求失败', u.failed || 0, u.productLineId, 'failed');
    if ((u.timeout || 0) > 0) addErr('超时', '超时', u.timeout || 0, u.productLineId, 'timeout');
  });
  const errors = Array.from(errorMap.values()).map((e) => ({
    key: e.key,
    label: e.label,
    count: e.count,
    rate: agg.requests > 0 ? e.count / agg.requests : null,
    productLineId: e.productLineId,
    status: e.status,
  })).sort((a, b) => b.count - a.count);

  const byProductLine = state.productLines.map((pl) => {
    const recs = usageRecords.filter((u) => u.productLineId === pl.id);
    const pAgg = recs.reduce((acc, r) => addUsageAggregate(acc, r), emptyUsageAggregate());
    const has = recs.length > 0;
    const plReqs = requests.filter((r) => r.productLineId === pl.id);
    const errCount = recs.reduce((a, u) => a + (u.failed || 0), 0) + plReqs.filter((r) => r.status !== '成功').length;
    return {
      productLineId: pl.id,
      code: pl.code,
      name: pl.name,
      requests: has ? pAgg.requests : 0,
      accepted: has ? pAgg.accepted : 0,
      success: has ? pAgg.success : 0,
      failed: has ? pAgg.failed : 0,
      timeout: has ? pAgg.timeout : 0,
      tokens: has ? pAgg.processed : 0,
      qps: has ? pAgg.requests / windowSec : null,
      rpm: has ? (pAgg.requests / windowSec) * 60 : null,
      tpm: has ? pAgg.processed / windowSec * 60 : null,
      errors: has ? errCount : 0,
      errorRate: has && pAgg.requests > 0 ? errCount / pAgg.requests : null,
      drivePath: `/scheduling/requests?productLine=${encodeURIComponent(pl.id)}&from=${encodeURIComponent(startIso)}&to=${encodeURIComponent(endIso)}`,
    };
  });

  const noUsageReason = `窗口内无用量桶（最近用量桶 08:00–09:00；当前窗口 ${beijingParts(startIso).timeStr}–${beijingParts(endIso).timeStr}）`;
  return {
    gatewayId: gw?.id || null,
    gatewayStatus: gw?.status || '未创建',
    healthyTargets: healthyTargetsLive,
    totalTargets,
    availableTargets,
    snapshot: {
      at: state.clock,
      qps: gw?.traffic?.qps ?? null,
      rpm: gw?.traffic?.rpm ?? null,
      tpm: gw?.traffic?.tpm ?? null,
      errorRate: gw?.errors?.rate ?? null,
      errorCount: gw?.errors?.count ?? null,
      note: '网关当前快照（来自网关配置/最近采样），与所选时间窗的桶聚合分列',
    },
    usage: {
      hasData: hasUsage,
      qps: hasUsage ? agg.requests / windowSec : null,
      rpm: hasUsage ? (agg.requests / windowSec) * 60 : null,
      tpm: hasUsage ? (agg.processed / windowSec) * 60 : null,
      requests: agg.requests,
      accepted: agg.accepted,
      success: agg.success,
      failed: agg.failed,
      timeout: agg.timeout,
      tokens: agg.processed,
      missingReason: hasUsage ? '' : noUsageReason,
    },
    latency: {
      e2e: latencyStats(reqWithLatency.map((r) => r.latencyMs as number), requests.length === 0 ? '窗口内无逐请求样本' : '无端到端时延样本'),
      ttft: latencyStats(reqWithTtft.map((r) => r.ttftMs as number), requests.length === 0 ? '窗口内无逐请求样本' : '首 Token 时间戳缺失'),
      tpot: latencyStats(reqWithTpot.map((r) => r.tpotMs as number), requests.length === 0 ? '窗口内无逐请求样本' : '输出 Token 少于 2 或时间戳缺失'),
      usageTtftAvgMs: weighted((u) => u.ttftAvgMs),
      usageTpotAvgMs: weighted((u) => u.tpotAvgMs),
      usageSampleRequests: usageWithLatency.reduce((a, u) => a + (u.requests || 0), 0),
    },
    errors,
    byProductLine,
    coverageNote: hasUsage ? `用量桶覆盖 ${usageRecords.length} 条；逐请求样本 ${requests.length} 条` : `无用量桶；逐请求样本 ${requests.length} 条`,
  };
}

/* ================================================================== */
/* P23 告警规则评估与数据状态                                           */
/* ================================================================== */

export interface RuleObjectHit {
  objectType: string;
  objectId: string;
  name: string;
  triggered: boolean;
  observed: string;
}

export interface RuleEvaluationRow {
  ruleId: string;
  ruleName: string;
  level: AlertLevel;
  enabled: boolean;
  metric: string;
  unit?: string;
  window?: string;
  condition: string;
  durationSec?: number;
  recoverCondition?: string;
  observed: string;
  triggered: boolean;
  missing: boolean;
  missingReason?: string;
  objects: RuleObjectHit[];
  autoRecoverSatisfied: boolean;
}

function recentCardSamples(state: V4State): MonitorSample[] {
  const clockMs = parseTime(state.clock);
  const inWindow = state.monitorSamples.filter((s) => parseTime(s.at) <= clockMs && parseTime(s.at) >= clockMs - 24 * HOUR_MS);
  if (inWindow.length > 0) return inWindow;
  return state.monitorSamples.slice();
}

function currentHourUsageAgg(state: V4State): { agg: UsageAggregate; hasData: boolean; label: string } {
  // 仅取已实现小时桶：最近完整小时 [hh-1, hh)，与 usageRecordsInWindow 的 realized 口径一致
  const hs = hourStartMs(state.clock);
  const startIso = toBeijingIso(hs - HOUR_MS);
  const endIso = toBeijingIso(hs);
  const records = usageRecordsInWindow(state, startIso, endIso, false);
  const agg = records.reduce((acc, r) => addUsageAggregate(acc, r), emptyUsageAggregate());
  return { agg, hasData: records.length > 0, label: `${startIso.slice(11, 16)}–${endIso.slice(11, 16)}` };
}

export function evaluateRuleState(state: V4State, rule: AlertRule): RuleEvaluationRow {
  const objects: RuleObjectHit[] = [];
  let triggered = false;
  let missing = false;
  let missingReason: string | undefined;
  let observed = '';
  let autoRecoverSatisfied = false;

  if (rule.id === 'R-GUARANTEE-GAP' || rule.metric === '保障缺口') {
    state.productLines.forEach((pl) => {
      if (pl.status !== '已启用' && pl.status !== '降级') return;
      const ledger = ledgerAt(state, pl.id, state.clock);
      const hit = !vIsZero(ledger.gap);
      objects.push({ objectType: 'productLine', objectId: pl.id, name: pl.name, triggered: hit, observed: hit ? `保障缺口 ${fmtVecPlain(ledger.gap)}` : `保障缺口 0（有效 ${fmtVecPlain(ledger.effective)} / 保障 ${fmtVecPlain(ledger.guaranteed)}）` });
      if (hit) triggered = true;
    });
    observed = triggered ? objects.filter((o) => o.triggered).map((o) => `${o.name}：${o.observed}`).join('；') : '全部产品线保障缺口为 0';
    autoRecoverSatisfied = !triggered && !missing;
  } else if (rule.id === 'R-INST-ABN' || rule.metric === '实例状态') {
    const activeLineFaults = state.faults.filter((f) => f.status === 'active' && f.targetType === 'line');
    state.productionLines.forEach((line) => {
      const abnormal = line.health === '故障' || activeLineFaults.some((f) => f.targetId === line.id) || state.instances.some((i) => i.lineId === line.id && i.status === '异常');
      if (!abnormal) return;
      objects.push({ objectType: 'productionLine', objectId: line.id, name: line.code, triggered: abnormal, observed: abnormal ? `状态 ${line.health} / 实例异常 ${state.instances.filter((i) => i.lineId === line.id && i.status === '异常').length}` : '实例运行正常' });
      if (abnormal) triggered = true;
    });
    observed = triggered ? objects.filter((o) => o.triggered).map((o) => `${o.name}：${o.observed}`).join('；') : '全部生产线实例运行正常';
    autoRecoverSatisfied = !triggered && !missing;
  } else if (rule.id === 'R-CARD-FAULT' || rule.metric === '健康状态') {
    const activeCardFaults = state.faults.filter((f) => f.status === 'active' && f.targetType === 'card');
    const targets = new Set(activeCardFaults.map((f) => f.targetId));
    state.cards.forEach((c) => {
      if (!targets.has(c.id) && c.health !== '故障') return;
      const node = state.nodes.find((n) => n.id === c.nodeId);
      objects.push({ objectType: 'card', objectId: c.id, name: `${node?.code || c.nodeId} · 槽位 ${c.slot}`, triggered: true, observed: '健康状态：故障' });
      triggered = true;
    });
    observed = triggered ? `故障卡 ${objects.length} 张` : '全部卡健康';
    autoRecoverSatisfied = !triggered && !missing;
  } else if (rule.id === 'R-NODE-OFFLINE' || rule.metric === '心跳') {
    const activeNodeFaults = state.faults.filter((f) => f.status === 'active' && f.targetType === 'node');
    const targets = new Set(activeNodeFaults.map((f) => f.targetId));
    state.nodes.forEach((n) => {
      if (!targets.has(n.id) && n.health !== '故障' && n.health !== '未知') return;
      objects.push({ objectType: 'node', objectId: n.id, name: n.code, triggered: true, observed: '心跳中断/过期 > 2 分钟' });
      triggered = true;
    });
    observed = triggered ? `失联节点 ${objects.length} 台` : '节点心跳正常';
    autoRecoverSatisfied = !triggered;
  } else if (rule.id === 'R-TEMP' || rule.metric === '温度') {
    const samples = recentCardSamples(state).filter((s) => s.kind === 'card' && s.cardId);
    if (samples.length === 0) {
      missing = true;
      missingReason = '窗口内无温度监控样本（缺测，按规则不得用零值清除告警）';
      observed = '—（缺测）';
    } else {
      const latestByCard = new Map<string, MonitorSample>();
      samples.forEach((s) => {
        if (s.cardId) latestByCard.set(s.cardId, s);
      });
      latestByCard.forEach((s, cardId) => {
        if (s.tempC > 85) {
          objects.push({ objectType: 'card', objectId: cardId, name: cardId, triggered: true, observed: `${s.tempC}℃ > 85℃` });
          triggered = true;
        }
      });
      const maxTemp = Math.max(...Array.from(latestByCard.values()).map((s) => s.tempC));
      observed = triggered ? `${objects.length} 张卡温度 > 85℃` : `最高 ${maxTemp}℃，未超过 85℃（恢复需连续 3 分钟 < 75℃）`;
      autoRecoverSatisfied = maxTemp < 75;
    }
  } else if (rule.id === 'R-MEM' || rule.metric === '显存利用率') {
    const samples = recentCardSamples(state).filter((s) => s.kind === 'card' && s.cardId);
    if (samples.length === 0) {
      missing = true;
      missingReason = '窗口内无显存监控样本（缺测）';
      observed = '—（缺测）';
    } else {
      const latestByCard = new Map<string, MonitorSample>();
      samples.forEach((s) => {
        if (s.cardId) latestByCard.set(s.cardId, s);
      });
      latestByCard.forEach((s, cardId) => {
        if (s.memUtil > 0.95) {
          objects.push({ objectType: 'card', objectId: cardId, name: cardId, triggered: true, observed: `${(s.memUtil * 100).toFixed(1)}% > 95%` });
          triggered = true;
        }
      });
      const maxMem = Math.max(...Array.from(latestByCard.values()).map((s) => s.memUtil));
      observed = triggered ? `${objects.length} 张卡显存利用率 > 95%` : `最高 ${(maxMem * 100).toFixed(1)}%，未超过 95%（恢复需连续 3 分钟 < 85%）`;
      autoRecoverSatisfied = maxMem < 0.85;
    }
  } else if (rule.id === 'R-GW-NO-TARGET' || rule.metric === '可选目标数') {
    const gw = state.gateways[0];
    if (!gw) {
      missing = true;
      missingReason = '尚未创建网关';
      observed = '—（无网关）';
    } else {
      const available = state.productionLines.filter((l) => l.status === '生产中' && l.health === '健康' && !lineCapacityDetailAt(state, l, state.clock).faulted).length;
      triggered = available === 0;
      observed = `可接流健康目标 ${available} / ${state.productionLines.filter((l) => l.status === '生产中').length}`;
      objects.push({ objectType: 'gateway', objectId: gw.id, name: gw.name, triggered, observed });
      autoRecoverSatisfied = !triggered;
    }
  } else if (rule.id === 'R-OUT-UTIL') {
    const { agg, hasData, label } = currentHourUsageAgg(state);
    if (!hasData) {
      missing = true;
      missingReason = '当前小时无用量桶样本（缺测，不以零值判定恢复）';
      observed = '—（缺测）';
    } else {
      const cap = plantCapacityAt(state, state.clock).effective;
      const outTps = agg.output / 3600;
      const ratio = cap.out > 0 ? outTps / cap.out : null;
      triggered = ratio != null && ratio > 0.9;
      observed = `最近完整小时桶 ${label} 输出吞吐 ${formatInt(outTps)} Token/s ÷ 有效输出产能 ${formatInt(cap.out)} = ${ratio != null ? (ratio * 100).toFixed(1) + '%' : '—'}`;
      if (ratio != null) objects.push({ objectType: 'productLine', objectId: 'PL', name: '全厂', triggered, observed });
      autoRecoverSatisfied = ratio != null && ratio < 0.8;
    }
  } else if (rule.id === 'R-CACHE-DEV' || rule.metric === '缓存命中率') {
    const { agg, hasData, label } = currentHourUsageAgg(state);
    if (!hasData || agg.input <= 0) {
      missing = true;
      missingReason = '最近完整小时无输入/命中样本（缺测）';
      observed = '—（缺测）';
    } else {
      const hitRatePct = (agg.hit / agg.input) * 100;
      const baseline = 60;
      triggered = Math.abs(hitRatePct - baseline) > 10;
      observed = `最近完整小时桶 ${label} 命中率 ${hitRatePct.toFixed(1)}% vs 基线 ${baseline}%`;
      autoRecoverSatisfied = Math.abs(hitRatePct - baseline) <= 10;
    }
  } else if (rule.id === 'R-SUCCESS' || rule.metric === '请求成功率') {
    const { agg, hasData, label } = currentHourUsageAgg(state);
    const denom = agg.success + agg.failed;
    if (!hasData || denom === 0) {
      missing = true;
      missingReason = '最近完整小时无已结束请求样本（缺测）';
      observed = '—（缺测）';
    } else {
      const rate = (agg.success / denom) * 100;
      triggered = rate < 99;
      observed = `最近完整小时桶 ${label} 成功率 ${rate.toFixed(2)}%（成功率分母：已受理且结束请求）`;
      autoRecoverSatisfied = rate >= 99.5;
    }
  } else if (rule.id === 'R-LATENCY' || rule.metric === 'TPOT P95') {
    const reqSamples = state.requests.filter((r) => {
      const t = parseTime(r.createdAt);
      return t >= parseTime(state.clock) - HOUR_MS && t <= parseTime(state.clock) && r.tpotMs != null && r.output >= 2;
    });
    const tpotVals = reqSamples.map((r) => r.tpotMs as number).sort((a, b) => a - b);
    const p95 = quantile(tpotVals, 0.95);
    if (p95 == null) {
      const { agg, hasData, label } = currentHourUsageAgg(state);
      missing = true;
      missingReason = hasData && agg.tpotWeight > 0
        ? `近 1 小时无逐请求 TPOT 样本（最近完整小时桶 ${label} 均值 ${(agg.tpotWeighted / agg.tpotWeight).toFixed(1)}ms，仅均值不可计算 P95）`
        : '近 1 小时无 TPOT 样本（缺测）';
      observed = '—（缺测）';
    } else {
      triggered = p95 > 80;
      observed = `TPOT P95 ${p95.toFixed(1)}ms（样本 ${tpotVals.length}）`;
      autoRecoverSatisfied = p95 <= 60;
    }
  } else if (rule.id === 'R-IDLE' || rule.metric === '连续空闲时长') {
    const idleNodes = state.nodes.filter((n) => classifyNodeAt(state, n, state.clock) === 'idle');
    if (idleNodes.length === 0) {
      observed = '无闲置节点';
      autoRecoverSatisfied = true;
    } else {
      missing = true;
      missingReason = `空闲节点 ${idleNodes.map((n) => n.code).join('、')} 缺少连续空闲起始时间观测（首期无连续空闲采样，按缺测标记，不自动清除）`;
      observed = `空闲节点 ${idleNodes.length} 台（时长待评估）`;
    }
  } else if (rule.id === 'R-SCHED-FAIL' || rule.metric === '调度结果') {
    const failedTasks = state.clusters.flatMap((c) => (c.tasks || []).filter((t) => t.status === '失败').map((t) => `${c.code}/${t.name}`));
    triggered = failedTasks.length > 0;
    observed = triggered ? `失败任务 ${failedTasks.join('、')}` : '无调度失败任务';
    autoRecoverSatisfied = !triggered;
  } else {
    missing = true;
    missingReason = '自定义/未建模指标无采样数据源（缺测）';
    observed = '—（待采样）';
  }

  return {
    ruleId: rule.id,
    ruleName: rule.name,
    level: rule.level,
    enabled: rule.enabled,
    metric: rule.metric,
    unit: rule.unit,
    window: rule.window,
    condition: rule.condition,
    durationSec: rule.durationSec,
    recoverCondition: rule.recoverCondition,
    observed,
    triggered,
    missing,
    missingReason,
    objects,
    autoRecoverSatisfied,
  };
}

export function alertMetricStatus(state: V4State, alert: Alert): { missing: boolean; note: string } {
  const rule = alert.ruleId ? state.alertRules.find((r) => r.id === alert.ruleId) : null;
  if (!rule) return { missing: false, note: '演示故障/手工事件' };
  if (rule.metric === '温度' || rule.metric === '显存利用率') {
    const samples = samplesInWindow(state, toBeijingIso(parseTime(state.clock) - 24 * HOUR_MS), state.clock).filter((s) => s.kind === 'card');
    if (samples.length === 0 && (alert.status === '待确认' || alert.status === '处理中')) return { missing: true, note: '监控样本缺测：未以零值清除告警，需人工确认恢复证据' };
    return { missing: false, note: `近 24 小时样本 ${samples.length} 条` };
  }
  if (alert.status === '待确认' || alert.status === '处理中') {
    const ev = evaluateRuleState(state, rule);
    if (ev.missing) return { missing: true, note: ev.missingReason || '指标缺测' };
  }
  return { missing: false, note: '' };
}

/* ================================================================== */
/* 生命周期辅助                                                        */
/* ================================================================== */

export function alertDurationSec(alert: Alert, nowIso: string): number | null {
  const start = parseTime(alert.startedAt);
  const endRef = alert.closedAt || alert.recoveredAt || nowIso;
  const end = parseTime(endRef);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, Math.round((end - start) / 1000));
}

export function alertStatusOrder(a: Alert): number {
  return a.status === '待确认' || a.status === '处理中' ? 0 : a.status === '已恢复' ? 1 : 2;
}

/* ================================================================== */
/* 运营分析通用窗口与用量                                               */
/* ================================================================== */

export type AnalyticsRangeKind = 'hour' | 'day' | 'week' | 'month' | 'custom';

export const ANALYTICS_RANGE_OPTIONS: Array<{ key: AnalyticsRangeKind; label: string }> = [
  { key: 'hour', label: '小时' },
  { key: 'day', label: '今日' },
  { key: 'week', label: '周' },
  { key: 'month', label: '月' },
  { key: 'custom', label: '自定义' },
];

export interface AnalyticsWindow {
  kind: AnalyticsRangeKind;
  label: string;
  startIso: string;
  endIso: string;
  seconds: number;
  includeCurrentHour: boolean;
}

export function resolveAnalyticsWindow(state: V4State, kind: AnalyticsRangeKind = 'day', custom?: { startIso?: string; endIso?: string }): AnalyticsWindow {
  const clockMs = parseTime(state.clock);
  const todayStart = dayStartMs(clockMs);
  if (kind === 'hour') {
    // 新口径：仅统计已实现小时桶（bucketEnd <= 时钟）；「小时」取最近完整小时 [hh-1, hh)
    const hs = hourStartMs(clockMs);
    const start = hs - HOUR_MS;
    return {
      kind,
      label: `最近完整小时 ${beijingParts(start).dateStr} ${beijingParts(start).timeStr}–${beijingParts(hs).timeStr}`,
      startIso: toBeijingIso(start),
      endIso: toBeijingIso(hs),
      seconds: 3600,
      includeCurrentHour: false,
    };
  }
  if (kind === 'week') {
    const start = todayStart - 6 * DAY_MS;
    return { kind, label: '近 7 日', startIso: toBeijingIso(start), endIso: toBeijingIso(clockMs), seconds: Math.max(1, (clockMs - start) / 1000), includeCurrentHour: true };
  }
  if (kind === 'month') {
    const start = todayStart - 29 * DAY_MS;
    return { kind, label: '近 30 日', startIso: toBeijingIso(start), endIso: toBeijingIso(clockMs), seconds: Math.max(1, (clockMs - start) / 1000), includeCurrentHour: true };
  }
  if (kind === 'custom') {
    const startMs = custom?.startIso ? safeParseTime(custom.startIso, todayStart) : todayStart;
    const endMs = custom?.endIso ? safeParseTime(custom.endIso, clockMs) : clockMs;
    const w = clampWindow(startMs, endMs);
    return {
      kind,
      label: `自定义 ${beijingParts(w.startMs).dateStr} ${beijingParts(w.startMs).timeStr}–${beijingParts(w.endMs).dateStr} ${beijingParts(w.endMs).timeStr}`,
      startIso: toBeijingIso(w.startMs),
      endIso: toBeijingIso(w.endMs),
      seconds: Math.max(0, (w.endMs - w.startMs) / 1000),
      includeCurrentHour: !custom?.endIso || w.endMs > clockMs,
    };
  }
  return {
    kind: 'day',
    label: '今日',
    startIso: toBeijingIso(todayStart),
    endIso: toBeijingIso(clockMs),
    seconds: Math.max(0, (clockMs - todayStart) / 1000),
    includeCurrentHour: true,
  };
}

/**
 * 时间窗内用量桶：仅统计已实现小时桶（bucketEnd <= 模拟时钟），缺测不零填充。
 * 与共享 core 的新口径一致：08:00 不提前计入 08:00–09:00 桶；09:00 该桶实现后才计入。
 */
export function usageRecordsInWindow(state: V4State, startIso: string, endIso: string, includeCurrentHour = true): UsageRecord[] {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const clockMs = parseTime(state.clock);
  return state.usage.filter((u) => {
    if (!u.bucketStart) return false;
    const bs = parseTime(u.bucketStart);
    if (bs < start) return false;
    // 与 shared core 的 live 口径对齐：live 增量桶（模拟调用）在 bs <= clock 时立即可计入，
    // 仅当 includeCurrentHour=true 时允许右端等于 end；非 live 种子整小时桶仅在 bucketEnd <= 时钟时计入（08:00 不提前计入 08–09）。
    const live = u.live === true;
    if (!(bs < end || (live && includeCurrentHour && bs <= end))) return false;
    if (live) return bs <= clockMs;
    if (!u.bucketEnd) return false;
    const be = parseTime(u.bucketEnd);
    if (be > clockMs) return false;
    return true;
  });
}

function aggRecords(records: UsageRecord[]): UsageAggregate {
  return records.reduce((acc, r) => addUsageAggregate(acc, r), emptyUsageAggregate());
}

export interface CapacityIntegral {
  windowStart: string;
  windowEnd: string;
  seconds: number;
  standardSeconds: Vec;
  effectiveSeconds: Vec;
  stdAvg: Vec;
  effAvg: Vec;
  segments: Array<{ startIso: string; endIso: string; seconds: number; standard: Vec; effective: Vec; faulted: boolean }>;
}

export type CapacityScope = { productLineId?: string; lineId?: string };

export function capacityIntegral(state: V4State, scope: CapacityScope, startIso: string, endIso: string): CapacityIntegral {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const empty: CapacityIntegral = {
    windowStart: startIso,
    windowEnd: endIso,
    seconds: Math.max(0, (end - start) / 1000),
    standardSeconds: ZERO_VEC,
    effectiveSeconds: ZERO_VEC,
    stdAvg: ZERO_VEC,
    effAvg: ZERO_VEC,
    segments: [],
  };
  if (end <= start) return empty;
  const marks = new Set<number>([start, end]);
  const addMark = (t: string | null | undefined) => {
    if (!t) return;
    const ms = parseTime(t);
    if (ms > start && ms < end) marks.add(ms);
  };
  state.faults.forEach((f) => {
    addMark(f.startedAt);
    addMark(f.recoveredAt || undefined);
  });
  state.occupancies.forEach((o) => {
    addMark(o.startedAt);
    addMark(o.endedAt || undefined);
  });
  state.lineBindings.forEach((b) => {
    addMark(b.effectiveFrom);
    addMark(b.effectiveTo || undefined);
  });
  const scopedLineIds = scope.lineId
    ? [scope.lineId]
    : scope.productLineId
      ? state.lineBindings.filter((b) => b.productLineId === scope.productLineId).map((b) => b.productionLineId)
      : state.productionLines.map((l) => l.id);
  baselineMarkTimes(state, scopedLineIds).forEach((t) => addMark(t));
  const sorted = Array.from(marks).sort((a, b) => a - b);
  let standardSeconds = ZERO_VEC;
  let effectiveSeconds = ZERO_VEC;
  const segments: CapacityIntegral['segments'] = [];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (b <= a) continue;
    const atIso = toBeijingIso(a);
    const sec = (b - a) / 1000;
    let standard = ZERO_VEC;
    let effective = ZERO_VEC;
    let faulted = false;
    if (scope.lineId) {
      const line = state.productionLines.find((l) => l.id === scope.lineId);
      if (line) {
        const d = lineCapacityDetailAt(state, line, atIso);
        standard = d.standard;
        effective = d.effective;
        faulted = d.faulted || d.paused;
      }
    } else if (scope.productLineId) {
      const c = productLineCapacityAt(state, scope.productLineId, atIso);
      standard = c.standard;
      effective = c.effective;
      faulted = c.lines.some((l) => !l.healthy) && !vIsZero(c.standard);
    } else {
      const c = plantCapacityAt(state, atIso);
      standard = c.standard;
      effective = c.effective;
      faulted = !vIsZero(c.standard) && vIsZero(c.effective);
    }
    standardSeconds = vAdd(standardSeconds, vScale(standard, sec));
    effectiveSeconds = vAdd(effectiveSeconds, vScale(effective, sec));
    segments.push({ startIso: atIso, endIso: toBeijingIso(b), seconds: sec, standard, effective, faulted });
  }
  const totalSec = (end - start) / 1000;
  return {
    windowStart: toBeijingIso(start),
    windowEnd: toBeijingIso(end),
    seconds: totalSec,
    standardSeconds,
    effectiveSeconds,
    stdAvg: totalSec > 0 ? vScale(standardSeconds, 1 / totalSec) : ZERO_VEC,
    effAvg: totalSec > 0 ? vScale(effectiveSeconds, 1 / totalSec) : ZERO_VEC,
    segments,
  };
}

/* ---------------- 分析成本窗口 ---------------- */

export interface AnalyticsCostSummary {
  windowStart: string;
  windowEnd: string;
  historyDays: number;
  totalCost: number;
  productionCost: number;
  idleCost: number;
  faultCost: number;
  maintenanceCost: number;
  qaCost: number;
  unverifiedCost: number;
  cardHoursTotal: number;
  cardHoursProduction: number;
  cardHoursIdle: number;
  cardHoursFault: number;
  cardHoursMaintenance: number;
  cardHoursQa: number;
  live: CostBreakdown;
  liveStartIso: string;
  liveEndIso: string;
  processedTokens: number;
  inputTokens: number;
  hitTokens: number;
  outputTokens: number;
  requests: number;
  success: number;
  failed: number;
  productionUnitCost: number | null;
  totalUnitCost: number | null;
  costKnown: boolean;
  knownRent: number;
  conservationOk: boolean;
  notes: string[];
}

export function analyticsCostSummary(state: V4State, startIso: string, endIso: string, includeCurrentHour = true): AnalyticsCostSummary {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const todayStart = dayStartMs(parseTime(state.clock));
  const liveStartMs = Math.max(start, todayStart);
  const liveEndMs = Math.max(liveStartMs, end);
  const live = costForWindow(state, toBeijingIso(liveStartMs), toBeijingIso(liveEndMs));
  let historyDays = 0;
  let histTotal = 0;
  let histProd = 0;
  let histIdle = 0;
  let histCardHours = 0;
  let histProdCardHours = 0;
  let histIdleCardHours = 0;
  const notes: string[] = [];
  state.history.daily.forEach((d) => {
    const ds = dateStrToDayStartMs(d.date);
    const de = ds + DAY_MS;
    if (de > todayStart) return;
    if (ds >= start && de <= end) {
      historyDays += 1;
      histTotal += d.totalCost;
      histProd += d.productionCost;
      histIdle += d.idleCardHours > 0 ? (d.totalCost - d.productionCost) : Math.max(0, d.totalCost - d.productionCost);
      histCardHours += d.cardHours;
      histProdCardHours += d.prodCardHours;
      histIdleCardHours += d.idleCardHours;
    }
  });
  if (historyDays > 0) {
    notes.push(`历史 ${historyDays} 日按 history.daily 汇总（仅生产/总租金/卡时，未细分故障/维护/评测；五类细分覆盖今日实时归集区间）`);
  }
  if (start < todayStart && liveEndMs <= liveStartMs) {
    notes.push('所选窗口仅覆盖历史日且不满整日时按整日近似或不可用');
  }
  const agg = aggregateUsageAndHistory(state, startIso, endIso, includeCurrentHour);
  const totalCost = live.total + histTotal;
  const productionCost = live.production + histProd;
  const idleCost = live.idle + histIdle;
  const faultCost = live.fault;
  const maintenanceCost = live.maintenance;
  const qaCost = live.qa;
  const unverifiedCost = live.unverified;
  const cardHoursTotal = live.cardHours.total + histCardHours;
  const cardHoursProduction = live.cardHours.production + histProdCardHours;
  const cardHoursIdle = live.cardHours.idle + histIdleCardHours;
  const cardHoursFault = live.cardHours.fault;
  const cardHoursMaintenance = live.cardHours.maintenance;
  const cardHoursQa = live.cardHours.qa;
  const processed = agg.processed || agg.input + agg.output;
  const knownRent = totalCost;
  const accounted = productionCost + idleCost + faultCost + maintenanceCost + qaCost + unverifiedCost;
  return {
    windowStart: toBeijingIso(start),
    windowEnd: toBeijingIso(end),
    historyDays,
    totalCost,
    productionCost,
    idleCost,
    faultCost,
    maintenanceCost,
    qaCost,
    unverifiedCost,
    cardHoursTotal,
    cardHoursProduction,
    cardHoursIdle,
    cardHoursFault,
    cardHoursMaintenance,
    cardHoursQa,
    live,
    liveStartIso: toBeijingIso(liveStartMs),
    liveEndIso: toBeijingIso(liveEndMs),
    processedTokens: processed,
    inputTokens: agg.input,
    hitTokens: agg.hit,
    outputTokens: agg.output,
    requests: agg.requests,
    success: agg.success,
    failed: agg.failed,
    productionUnitCost: processed > 0 ? (productionCost * 1_000_000) / processed : null,
    totalUnitCost: processed > 0 ? (totalCost * 1_000_000) / processed : null,
    costKnown: state.nodes.length > 0,
    knownRent,
    conservationOk: Math.abs(accounted - totalCost) < 1e-6,
    notes,
  };
}

/* ================================================================== */
/* P24 生产分析                                                        */
/* ================================================================== */

export interface AnalyticsFilter {
  productLineId?: string;
  lineId?: string;
  customerId?: string;
  nodeModel?: string;
  recipeId?: string;
}

export interface ProductionBucketRow {
  key: string;
  label: string;
  startIso: string;
  endIso: string;
  seconds: number;
  input: number;
  hit: number;
  output: number;
  processed: number;
  requests: number;
  success: number;
  failed: number;
  hitRate: number | null;
  throughputIn: number | null;
  throughputOut: number | null;
  standardAvg: Vec;
  effectiveAvg: Vec;
  source: 'usage' | 'history' | 'empty';
}

export interface ProductionDimensionRow {
  id: string;
  code: string;
  name: string;
  kind: 'factory' | 'productLine' | 'productionLine';
  nodeModel?: string;
  recipeId?: string;
  recipeCode?: string;
  standardNow: Vec;
  effectiveNow: Vec;
  standardAvg: Vec;
  effectiveAvg: Vec;
  input: number;
  hit: number;
  output: number;
  processed: number;
  hitRate: number | null;
  requests: number;
  success: number;
  failed: number;
  successRate: number | null;
  throughputIn: number | null;
  throughputOut: number | null;
  peakIn: number | null;
  peakOut: number | null;
  coverageNote: string;
  missingReason?: string;
}

export interface SupplyDemandRow {
  productLineId: string;
  code: string;
  name: string;
  standard: Vec;
  effective: Vec;
  guaranteed: Vec;
  remaining: Vec;
  gap: Vec;
  pendingDemand: Vec;
  demandGap: Vec;
  customers: string[];
  status: string;
  degraded: boolean;
  windows: Array<{ startIso: string; endIso: string; effective: Vec; guaranteed: Vec; gap: Vec; remaining: Vec; demandGap: Vec }>;
}

function bucketGrid(state: V4State, startIso: string, endIso: string, includeCurrentHour: boolean): Array<{ startIso: string; endIso: string; label: string; key: string; sourceHint: 'history' | 'usage' }> {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const todayStart = dayStartMs(parseTime(state.clock));
  const span = end - start;
  const out: Array<{ startIso: string; endIso: string; label: string; key: string; sourceHint: 'history' | 'usage' }> = [];
  if (span <= 2 * DAY_MS) {
    let cur = start;
    let guard = 0;
    while (cur < end && guard < 200) {
      const next = Math.min(cur + HOUR_MS, end);
      const p = beijingParts(cur);
      out.push({
        startIso: toBeijingIso(cur),
        endIso: toBeijingIso(next),
        label: `${p.timeStr}`,
        key: `H-${toBeijingIso(cur)}`,
        sourceHint: cur < todayStart ? 'history' : 'usage',
      });
      cur = next;
      guard += 1;
    }
    void includeCurrentHour;
    return out;
  }
  let curDay = dayStartMs(start);
  const endDay = dayEndMs(end);
  let guard = 0;
  while (curDay < endDay && guard < 400) {
    const nextDay = curDay + DAY_MS;
    out.push({
      startIso: toBeijingIso(curDay),
      endIso: toBeijingIso(nextDay),
      label: beijingParts(curDay).monthDay,
      key: `D-${beijingParts(curDay).dateStr}`,
      sourceHint: curDay < todayStart ? 'history' : 'usage',
    });
    curDay = nextDay;
    guard += 1;
  }
  return out;
}

function bucketSourceData(state: V4State, bucket: { startIso: string; endIso: string; sourceHint: 'history' | 'usage' }, scope: CapacityScope, filter?: AnalyticsFilter): {
  input: number;
  hit: number;
  output: number;
  requests: number;
  success: number;
  failed: number;
  source: 'usage' | 'history' | 'empty';
  seconds: number;
} {
  const todayStart = dayStartMs(parseTime(state.clock));
  const bStart = parseTime(bucket.startIso);
  const bEnd = parseTime(bucket.endIso);
  if (bStart < todayStart) {
    const hasDetailFilter = !!(scope.lineId || scope.productLineId || filter?.productLineId || filter?.lineId || filter?.customerId || filter?.nodeModel || filter?.recipeId);
    if (hasDetailFilter) {
      // 历史日仅有工厂级整日汇总；禁止用当前关系回填产线/客户级拆分
      return { input: 0, hit: 0, output: 0, requests: 0, success: 0, failed: 0, source: 'empty', seconds: (bEnd - bStart) / 1000 };
    }
    const dateStr = beijingParts(bStart).dateStr;
    const daily = state.history.daily.find((d) => d.date === dateStr);
    if (daily) {
      return { input: daily.input, hit: daily.hit, output: daily.output, requests: daily.requests, success: daily.success, failed: daily.failed, source: 'history', seconds: (bEnd - bStart) / 1000 };
    }
    return { input: 0, hit: 0, output: 0, requests: 0, success: 0, failed: 0, source: 'empty', seconds: (bEnd - bStart) / 1000 };
  }
  const includeCurrent = bEnd > parseTime(state.clock) || bStart === hourStartMs(parseTime(state.clock));
  const records = usageRecordsInWindow(state, bucket.startIso, bucket.endIso, includeCurrent).filter((u) => {
    if (filter?.productLineId && u.productLineId !== filter.productLineId) return false;
    if (filter?.lineId && u.lineId !== filter.lineId) return false;
    if (filter?.customerId && u.customerId !== filter.customerId) return false;
    if (scope.lineId && u.lineId !== scope.lineId) return false;
    if (scope.productLineId && u.productLineId !== scope.productLineId) return false;
    return true;
  });
  if (records.length === 0) {
    return { input: 0, hit: 0, output: 0, requests: 0, success: 0, failed: 0, source: 'empty', seconds: (bEnd - bStart) / 1000 };
  }
  const agg = aggRecords(records);
  const effectiveSpan = bStart >= todayStart && bEnd > parseTime(state.clock) ? Math.max(1, (parseTime(state.clock) - bStart) / 1000) : (bEnd - bStart) / 1000;
  void effectiveSpan;
  return { input: agg.input, hit: agg.hit, output: agg.output, requests: agg.requests, success: agg.success, failed: agg.failed, source: 'usage', seconds: (bEnd - bStart) / 1000 };
}

export function productionTrendBuckets(state: V4State, startIso: string, endIso: string, includeCurrentHour = true, scope: CapacityScope = {}): ProductionBucketRow[] {
  const grid = bucketGrid(state, startIso, endIso, includeCurrentHour);
  return grid.map((b) => {
    const data = bucketSourceData(state, b, scope);
    const cap = capacityIntegral(state, scope, b.startIso, b.endIso);
    const sec = data.seconds > 0 ? data.seconds : 1;
    const has = data.source !== 'empty';
    return {
      key: b.key,
      label: b.label,
      startIso: b.startIso,
      endIso: b.endIso,
      seconds: data.seconds,
      input: data.input,
      hit: data.hit,
      output: data.output,
      processed: data.input + data.output,
      requests: data.requests,
      success: data.success,
      failed: data.failed,
      hitRate: has && data.input > 0 ? data.hit / data.input : null,
      throughputIn: has ? data.input / sec : null,
      throughputOut: has ? data.output / sec : null,
      standardAvg: cap.stdAvg,
      effectiveAvg: cap.effAvg,
      source: data.source,
    };
  });
}

export function productionDimensionRows(state: V4State, window: AnalyticsWindow, dim: 'factory' | 'productLine' | 'productionLine', filter?: AnalyticsFilter): ProductionDimensionRow[] {
  const records = usageRecordsInWindow(state, window.startIso, window.endIso, window.includeCurrentHour);
  const filteredRecords = records.filter((u) => {
    if (filter?.productLineId && u.productLineId !== filter.productLineId) return false;
    if (filter?.lineId && u.lineId !== filter.lineId) return false;
    if (filter?.customerId && u.customerId !== filter.customerId) return false;
    return true;
  });
  const windowSec = Math.max(1, (parseTime(window.endIso) - parseTime(window.startIso)) / 1000);
  const buildPeak = (recs: UsageRecord[]): { peakIn: number | null; peakOut: number | null } => {
    const byBucket = new Map<string, { input: number; output: number; sec: number }>();
    recs.forEach((u) => {
      const key = u.bucketStart;
      const cur = byBucket.get(key) || { input: 0, output: 0, sec: Math.max(1, (parseTime(u.bucketEnd) - parseTime(u.bucketStart)) / 1000) };
      cur.input += u.input || 0;
      cur.output += u.output || 0;
      byBucket.set(key, cur);
    });
    if (byBucket.size === 0) return { peakIn: null, peakOut: null };
    let peakIn = 0;
    let peakOut = 0;
    byBucket.forEach((v) => {
      peakIn = Math.max(peakIn, v.input / v.sec);
      peakOut = Math.max(peakOut, v.output / v.sec);
    });
    return { peakIn, peakOut };
  };
  const rows: ProductionDimensionRow[] = [];
  if (dim === 'factory') {
    const capNow = plantCapacityAt(state, state.clock);
    const capInt = capacityIntegral(state, {}, window.startIso, window.endIso);
    const includeHistory = true;
    const agg = aggregateUsageAndHistory(state, window.startIso, window.endIso, includeHistory && window.includeCurrentHour);
    const buckets = productionTrendBuckets(state, window.startIso, window.endIso, window.includeCurrentHour, {});
    const hasHistory = state.history.daily.some((d) => {
      const ds = dateStrToDayStartMs(d.date);
      return ds >= parseTime(window.startIso) && ds + DAY_MS <= parseTime(window.endIso);
    });
    const peaks = hasHistory
      ? {
          peakIn: Math.max(...buckets.map((b) => b.throughputIn ?? 0), 0) || null,
          peakOut: Math.max(...buckets.map((b) => b.throughputOut ?? 0), 0) || null,
        }
      : buildPeak(filteredRecords);
    const hasUsage = filteredRecords.length > 0 || hasHistory;
    rows.push({
      id: 'factory',
      code: state.factory?.code || 'FACTORY',
      name: state.factory?.name || '尚未创建工厂',
      kind: 'factory',
      standardNow: capNow.standard,
      effectiveNow: capNow.effective,
      standardAvg: capInt.stdAvg,
      effectiveAvg: capInt.effAvg,
      input: agg.input,
      hit: agg.hit,
      output: agg.output,
      processed: agg.processed || agg.input + agg.output,
      hitRate: agg.input > 0 ? agg.hit / agg.input : null,
      requests: agg.requests,
      success: agg.success,
      failed: agg.failed,
      successRate: agg.success + agg.failed > 0 ? agg.success / (agg.success + agg.failed) : null,
      throughputIn: hasUsage ? agg.input / windowSec : null,
      throughputOut: hasUsage ? agg.output / windowSec : null,
      peakIn: peaks.peakIn,
      peakOut: peaks.peakOut,
      coverageNote: hasHistory ? `用量桶 ${filteredRecords.length} 条 + 历史日 ${state.history.daily.filter((d) => dateStrToDayStartMs(d.date) >= parseTime(window.startIso) && dateStrToDayStartMs(d.date) + DAY_MS <= parseTime(window.endIso)).length} 天` : `${filteredRecords.length} 个用量桶`,
      missingReason: hasUsage ? undefined : '窗口内无用数据',
    });
    return rows;
  }
  if (dim === 'productLine') {
    state.productLines.forEach((pl) => {
      if (filter?.productLineId && pl.id !== filter.productLineId) return;
      if (filter?.lineId) {
        const line = state.productionLines.find((l) => l.id === filter.lineId);
        const bound = state.lineBindings.some((b) => b.productLineId === pl.id && b.productionLineId === filter.lineId && b.status === 'active') || (line?.productLineId === pl.id);
        if (!bound) return;
      }
      const capNow = productLineCapacityAt(state, pl.id, state.clock);
      const capInt = capacityIntegral(state, { productLineId: pl.id }, window.startIso, window.endIso);
      const recs = filteredRecords.filter((u) => u.productLineId === pl.id && (!filter?.lineId || u.lineId === filter.lineId));
      const agg = aggRecords(recs);
      const has = recs.length > 0;
      const peaks = buildPeak(recs);
      rows.push({
        id: pl.id,
        code: pl.code,
        name: pl.name,
        kind: 'productLine',
        standardNow: capNow.standard,
        effectiveNow: capNow.effective,
        standardAvg: capInt.stdAvg,
        effectiveAvg: capInt.effAvg,
        input: agg.input,
        hit: agg.hit,
        output: agg.output,
        processed: agg.processed,
        hitRate: has && agg.input > 0 ? agg.hit / agg.input : null,
        requests: agg.requests,
        success: agg.success,
        failed: agg.failed,
        successRate: has && agg.success + agg.failed > 0 ? agg.success / (agg.success + agg.failed) : null,
        throughputIn: has ? agg.input / windowSec : null,
        throughputOut: has ? agg.output / windowSec : null,
        peakIn: peaks.peakIn,
        peakOut: peaks.peakOut,
        coverageNote: has ? `${recs.length} 个用量桶` : '窗口内无产线级用量桶（历史日无产线拆分，不回填）',
        missingReason: has ? undefined : '历史日仅有工厂级汇总或窗口内无用数据，产线级明细缺测',
      });
    });
    return rows;
  }
  // productionLine
  state.productionLines.forEach((line) => {
    if (filter?.lineId && line.id !== filter.lineId) return;
    if (filter?.nodeModel && line.nodeModel !== filter.nodeModel) return;
    if (filter?.recipeId && line.recipeVersionId !== filter.recipeId) return;
    if (filter?.productLineId) {
      const bound = state.lineBindings.some((b) => b.productLineId === filter.productLineId && b.productionLineId === line.id && b.status === 'active') || line.productLineId === filter.productLineId;
      if (!bound) return;
    }
    const detail = lineCapacityDetailAt(state, line, state.clock);
    const capInt = capacityIntegral(state, { lineId: line.id }, window.startIso, window.endIso);
    const recs = filteredRecords.filter((u) => u.lineId === line.id);
    const agg = aggRecords(recs);
    const has = recs.length > 0;
    const peaks = buildPeak(recs);
    const recipe = state.recipes.find((r) => r.id === line.recipeVersionId);
    rows.push({
      id: line.id,
      code: line.code,
      name: line.name,
      kind: 'productionLine',
      nodeModel: line.nodeModel,
      recipeId: line.recipeVersionId,
      recipeCode: recipe?.code,
      standardNow: detail.standard,
      effectiveNow: detail.effective,
      standardAvg: capInt.stdAvg,
      effectiveAvg: capInt.effAvg,
      input: agg.input,
      hit: agg.hit,
      output: agg.output,
      processed: agg.processed,
      hitRate: has && agg.input > 0 ? agg.hit / agg.input : null,
      requests: agg.requests,
      success: agg.success,
      failed: agg.failed,
      successRate: has && agg.success + agg.failed > 0 ? agg.success / (agg.success + agg.failed) : null,
      throughputIn: has ? agg.input / windowSec : null,
      throughputOut: has ? agg.output / windowSec : null,
      peakIn: peaks.peakIn,
      peakOut: peaks.peakOut,
      coverageNote: has ? `${recs.length} 个用量桶` : '窗口内无生产线级用量桶（历史日无产线拆分，不回填）',
      missingReason: has ? undefined : '窗口内无该生产线用量样本',
    });
  });
  return rows;
}

export function supplyDemandRows(state: V4State, window: AnalyticsWindow, filter?: AnalyticsFilter): SupplyDemandRow[] {
  const start = toBeijingIso(Math.min(parseTime(window.startIso), parseTime(state.clock)));
  const end = toBeijingIso(Math.max(parseTime(window.endIso), parseTime(state.clock)));
  return state.productLines
    .filter((pl) => !filter?.productLineId || pl.id === filter.productLineId)
    .map((pl) => {
      const ledger = ledgerAt(state, pl.id, state.clock);
      const wins = productLineLedger(state, pl.id, start, end).map((w) => ({
        startIso: w.startIso,
        endIso: w.endIso,
        effective: cloneVec(w.effective),
        guaranteed: cloneVec(w.guaranteed),
        gap: cloneVec(w.gap),
        remaining: cloneVec(w.remaining),
        demandGap: cloneVec(w.demandGap),
      }));
      const degraded = ledger.lines.some((l) => !l.healthy);
      return {
        productLineId: pl.id,
        code: pl.code,
        name: pl.name,
        standard: ledger.standard,
        effective: ledger.effective,
        guaranteed: ledger.guaranteed,
        remaining: ledger.remaining,
        gap: ledger.gap,
        pendingDemand: ledger.pendingDemand,
        demandGap: ledger.demandGap,
        customers: ledger.customers.map((c) => c.name),
        status: pl.status,
        degraded,
        windows: wins,
      };
    });
}

export interface ProductionAnalyticsResult {
  window: AnalyticsWindow;
  buckets: ProductionBucketRow[];
  factoryRow: ProductionDimensionRow;
  byProductLine: ProductionDimensionRow[];
  byLine: ProductionDimensionRow[];
  supplyDemand: SupplyDemandRow[];
  comparisonNote: string;
  notes: string[];
  coverage: string;
}

export function productionAnalytics(state: V4State, kind: AnalyticsRangeKind = 'day', custom?: { startIso?: string; endIso?: string }, filter?: AnalyticsFilter): ProductionAnalyticsResult {
  const window = resolveAnalyticsWindow(state, kind, custom);
  const buckets = productionTrendBuckets(state, window.startIso, window.endIso, window.includeCurrentHour, { lineId: filter?.lineId, productLineId: filter?.productLineId });
  const factoryRows = productionDimensionRows(state, window, 'factory', filter);
  const byProductLine = productionDimensionRows(state, window, 'productLine', filter);
  const byLine = productionDimensionRows(state, window, 'productionLine', filter);
  const supplyDemand = supplyDemandRows(state, window, filter);
  const notes: string[] = [];
  const historyInWindow = state.history.daily.filter((d) => {
    const ds = dateStrToDayStartMs(d.date);
    return ds >= parseTime(window.startIso) && ds + DAY_MS <= parseTime(window.endIso);
  }).length;
  if (historyInWindow > 0) notes.push(`窗口含 ${historyInWindow} 个历史日：工厂级处理量/请求/命中率取历史整日汇总；产线级明细仅今日用量桶，不对历史日回填`);
  if (supplyDemand.some((r) => r.degraded)) notes.push('存在故障/降级产线：有效产能与吞吐已按实际故障时段/单元降级计算');
  if (buckets.some((b) => b.source === 'empty')) notes.push('部分时间桶无量数据（显示 —，不以零值混同）');
  notes.push('耗时扩容与故障按时间加权：产能积分在每个工程变更/故障/关联边界切段；速率峰值取同桶聚合峰值，不累加各对象不同时刻峰值');
  notes.push('用量桶仅在 bucketEnd ≤ 模拟时钟时计入（已实现小时桶）；未实现桶缺测显示 —，不以零值填充');
  return {
    window,
    buckets,
    factoryRow: factoryRows[0],
    byProductLine,
    byLine,
    supplyDemand,
    comparisonNote: '跨场景/跨机型/跨配方比较提示：不同 QA 测试环境、负载场景（输入输出长度/命中率/并发）与时段会带来差异；仅同口径可直接比较，首期不做等效算力换算',
    notes,
    coverage: `用量桶 ${usageRecordsInWindow(state, window.startIso, window.endIso, window.includeCurrentHour).length} 条；历史日 ${historyInWindow} 天`,
  };
}

/* ================================================================== */
/* P25 效率分析                                                        */
/* ================================================================== */

export interface RoleEfficiencyRow {
  role: '混合' | 'P' | 'D';
  label: string;
  instances: number;
  healthy: number;
  inputEfficiency: number | null;
  outputEfficiency: number | null;
  jointCapacity: Vec | null;
  note: string;
}

export interface EfficiencyRow {
  id: string;
  code: string;
  name: string;
  kind: 'factory' | 'productLine' | 'productionLine' | 'card';
  nodeModel?: string;
  recipeId?: string;
  recipeCode?: string;
  status?: string;
  totalCards: number;
  occupiedCards: number;
  deploymentRate: number | null;
  computeUtil: number | null;
  memUtil: number | null;
  sampleCount: number;
  coverageNote: string;
  capacityUtilIn: number | null;
  capacityUtilOut: number | null;
  processedPerCardHour: number | null;
  stdPerCard: Vec;
  effPerCard: Vec;
  actualThroughputIn: number | null;
  actualThroughputOut: number | null;
  paused: boolean;
  missingReason?: string;
  roleBreakdown: RoleEfficiencyRow[];
  extra?: string;
}

function occupiedCardHours(state: V4State, lineIds: string[] | null, startIso: string, endIso: string): number {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  if (end <= start) return 0;
  const marks = new Set<number>([start, end]);
  state.occupancies.forEach((o) => {
    const ms = parseTime(o.startedAt);
    if (ms > start && ms < end) marks.add(ms);
    if (o.endedAt) {
      const me = parseTime(o.endedAt);
      if (me > start && me < end) marks.add(me);
    }
  });
  const sorted = Array.from(marks).sort((a, b) => a - b);
  let cardHours = 0;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (b <= a) continue;
    const at = toBeijingIso(a);
    state.nodes.forEach((node) => {
      if (lineIds && !lineIds.includes(lineOfNode(state, node.id, at)?.id || '')) return;
      if (activeOccupancyOfNode(state, node.id, a)) cardHours += node.cards * ((b - a) / HOUR_MS);
    });
  }
  return cardHours;
}

function roleBreakdownOfLine(state: V4State, line: ProductionLine, processedInput: number | null, processedOutput: number | null, windowSec: number): RoleEfficiencyRow[] {
  const recipe = state.recipes.find((r) => r.id === line.recipeVersionId);
  const topology: '混合' | '分离' = recipe?.instanceSpec.topology === '分离' ? '分离' : '混合';
  const detail = lineCapacityDetailAt(state, line, state.clock);
  const instances = state.instances.filter((i) => i.lineId === line.id);
  if (topology === '分离') {
    const roles: Array<'P' | 'D'> = ['P', 'D'];
    const rows = roles.map((role) => {
      const roleInsts = instances.filter((i) => i.role === role);
      const healthy = roleInsts.filter((i) => i.status === '运行中').length;
      const joint = detail.standard;
      const pInput = role === 'P' ? (detail.effective.in / Math.max(detail.scale, 1)) : null;
      const dOutput = role === 'D' ? (detail.effective.out / Math.max(detail.scale, 1)) : null;
      return {
        role,
        label: role === 'P' ? 'P 预填充' : 'D 解码',
        instances: roleInsts.length,
        healthy,
        inputEfficiency: role === 'P' && pInput != null && healthy > 0 ? pInput : null,
        outputEfficiency: role === 'D' && dOutput != null && healthy > 0 ? dOutput : null,
        jointCapacity: null,
        note: role === 'P'
          ? 'P 阶段输入效率按有效单元列示；D 输出效率另列；联合产能不重复分摊相加'
          : 'D 阶段输出效率按有效单元列示；与 P 共享同一请求单元上限，不重复相加',
      } as RoleEfficiencyRow;
    });
    const healthyRoleInsts = instances.filter((i) => i.status === '运行中').length;
    rows.push({
      role: '混合',
      label: '联合产线',
      instances: instances.length,
      healthy: healthyRoleInsts,
      inputEfficiency: processedInput != null && windowSec > 0 ? processedInput / windowSec : null,
      outputEfficiency: processedOutput != null && windowSec > 0 ? processedOutput / windowSec : null,
      jointCapacity: detail.effective,
      note: '联合产能按整线列示一次，不与 P/D 行相加',
    });
    return rows;
  }
  const healthy = instances.filter((i) => i.status === '运行中').length;
  return [
    {
      role: '混合',
      label: '混合（联合）',
      instances: instances.length,
      healthy,
      inputEfficiency: detail.effective.in > 0 ? detail.effective.in / Math.max(detail.scale, 1) : 0,
      outputEfficiency: detail.effective.out > 0 ? detail.effective.out / Math.max(detail.scale, 1) : 0,
      jointCapacity: detail.effective,
      note: '混合部署：输入/输出效率同列，联合产能只列示一次，不与 P/D 分摊相加',
    },
  ];
}

function monitorUtilForScope(state: V4State, cardIds: Set<string> | null, nodeIds: Set<string> | null, startIso: string, endIso: string): { compute: number | null; mem: number | null; sampleCount: number; note: string } {
  const samples = samplesInWindow(state, startIso, endIso).filter((s) => {
    if (cardIds && s.cardId && !cardIds.has(s.cardId)) return false;
    if (nodeIds && !nodeIds.has(s.nodeId)) return false;
    return true;
  });
  if (samples.length === 0) {
    return { compute: null, mem: null, sampleCount: 0, note: '窗口内无监控样本（缺测）' };
  }
  const compute = samples.reduce((a, s) => a + s.computeUtil, 0) / samples.length;
  const mem = samples.reduce((a, s) => a + s.memUtil, 0) / samples.length;
  const times = samples.map((s) => parseTime(s.at)).sort((a, b) => a - b);
  return {
    compute,
    mem,
    sampleCount: samples.length,
    note: `样本 ${samples.length} 条；覆盖 ${toBeijingIso(times[0]).slice(11, 16)}–${toBeijingIso(times[times.length - 1]).slice(11, 16)}`,
  };
}

export function efficiencyAnalytics(state: V4State, kind: AnalyticsRangeKind = 'day', custom?: { startIso?: string; endIso?: string }, filter?: AnalyticsFilter): {
  window: AnalyticsWindow;
  factoryRow: EfficiencyRow;
  byProductLine: EfficiencyRow[];
  byLine: EfficiencyRow[];
  byModel: EfficiencyRow[];
  byRecipe: EfficiencyRow[];
  byCard: EfficiencyRow[];
  notes: string[];
  comparisonNote: string;
  coverage: MonitorCoverage;
} {
  const window = resolveAnalyticsWindow(state, kind, custom);
  const windowSec = Math.max(1, (parseTime(window.endIso) - parseTime(window.startIso)) / 1000);
  const records = usageRecordsInWindow(state, window.startIso, window.endIso, window.includeCurrentHour).filter((u) => {
    if (filter?.productLineId && u.productLineId !== filter.productLineId) return false;
    if (filter?.lineId && u.lineId !== filter.lineId) return false;
    return true;
  });
  const agg = aggRecords(records);
  const coverage = monitorCoverage(state, window.startIso, window.endIso);
  const allCards = state.cards.filter((c) => state.nodes.some((n) => n.cardIds.includes(c.id)));
  const allNodeIds = new Set(state.nodes.map((n) => n.id));
  const totalCards = state.nodes.reduce((a, n) => a + n.cards, 0);
  const occupiedNodeIds = new Set<string>();
  state.nodes.forEach((n) => {
    if (activeOccupancyOfNode(state, n.id, parseTime(state.clock)) || (n.lineId && state.productionLines.some((l) => l.id === n.lineId && !['已停产', '已归档'].includes(l.status)))) occupiedNodeIds.add(n.id);
  });
  const occupiedCards = state.nodes.filter((n) => occupiedNodeIds.has(n.id)).reduce((a, n) => a + n.cards, 0);
  const capInt = capacityIntegral(state, {}, window.startIso, window.endIso);
  const capNow = plantCapacityAt(state, state.clock);
  const cardHours = occupiedCardHours(state, null, window.startIso, window.endIso);
  const mon = monitorUtilForScope(state, new Set(allCards.map((c) => c.id)), allNodeIds, window.startIso, window.endIso);
  const factoryRow: EfficiencyRow = {
    id: 'factory',
    code: state.factory?.code || 'FACTORY',
    name: state.factory?.name || '尚未创建工厂',
    kind: 'factory',
    totalCards,
    occupiedCards,
    deploymentRate: totalCards > 0 ? occupiedCards / totalCards : null,
    computeUtil: mon.compute,
    memUtil: mon.mem,
    sampleCount: mon.sampleCount,
    coverageNote: mon.note,
    capacityUtilIn: agg.input > 0 && capInt.effectiveSeconds.in > 0 ? agg.input / capInt.effectiveSeconds.in : (records.length === 0 ? null : 0),
    capacityUtilOut: agg.output > 0 && capInt.effectiveSeconds.out > 0 ? agg.output / capInt.effectiveSeconds.out : (records.length === 0 ? null : 0),
    processedPerCardHour: cardHours > 0 && records.length > 0 ? agg.processed / cardHours : null,
    stdPerCard: occupiedCards > 0 ? vScale(capNow.standard, 1 / occupiedCards) : ZERO_VEC,
    effPerCard: occupiedCards > 0 ? vScale(capNow.effective, 1 / occupiedCards) : ZERO_VEC,
    actualThroughputIn: records.length > 0 ? agg.input / windowSec : null,
    actualThroughputOut: records.length > 0 ? agg.output / windowSec : null,
    paused: state.productionLines.some((l) => l.status === '已暂停'),
    missingReason: records.length === 0 ? '窗口内无用量样本，产能利用率与单卡处理量缺测' : undefined,
    roleBreakdown: [],
    extra: `已入群/占用卡时 ${cardHours.toFixed(2)} 卡时`,
  };

  const byProductLine: EfficiencyRow[] = state.productLines
    .filter((pl) => !filter?.productLineId || pl.id === filter.productLineId)
    .map((pl) => {
      const lineIds = state.productionLines.filter((l) => l.productLineId === pl.id || state.lineBindings.some((b) => b.productLineId === pl.id && b.productionLineId === l.id && b.status === 'active')).map((l) => l.id);
      const nodes = state.nodes.filter((n) => lineIds.some((lid) => state.productionLines.find((l) => l.id === lid)?.nodeIds.includes(n.id)) || lineIds.includes(lineOfNode(state, n.id, state.clock)?.id || ''));
      const nodeIds = new Set(nodes.map((n) => n.id));
      const cardIds = new Set(allCards.filter((c) => nodeIds.has(c.nodeId)).map((c) => c.id));
      const plRecords = records.filter((u) => u.productLineId === pl.id);
      const plAgg = aggRecords(plRecords);
      const cap = productLineCapacityAt(state, pl.id, state.clock);
      const int = capacityIntegral(state, { productLineId: pl.id }, window.startIso, window.endIso);
      const occupied = nodes.filter((n) => occupiedNodeIds.has(n.id)).reduce((a, n) => a + n.cards, 0);
      const total = nodes.reduce((a, n) => a + n.cards, 0);
      const ch = occupiedCardHours(state, lineIds, window.startIso, window.endIso);
      const m = monitorUtilForScope(state, cardIds, nodeIds, window.startIso, window.endIso);
      return {
        id: pl.id,
        code: pl.code,
        name: pl.name,
        kind: 'productLine',
        totalCards: total,
        occupiedCards: occupied,
        deploymentRate: total > 0 ? occupied / total : null,
        computeUtil: m.compute,
        memUtil: m.mem,
        sampleCount: m.sampleCount,
        coverageNote: m.note,
        capacityUtilIn: plRecords.length > 0 ? (int.effectiveSeconds.in > 0 ? plAgg.input / int.effectiveSeconds.in : 0) : (plRecords.length === 0 ? null : 0),
        capacityUtilOut: plRecords.length > 0 ? (int.effectiveSeconds.out > 0 ? plAgg.output / int.effectiveSeconds.out : 0) : (plRecords.length === 0 ? null : 0),
        processedPerCardHour: ch > 0 && plRecords.length > 0 ? plAgg.processed / ch : null,
        stdPerCard: occupied > 0 ? vScale(cap.standard, 1 / occupied) : ZERO_VEC,
        effPerCard: occupied > 0 ? vScale(cap.effective, 1 / occupied) : ZERO_VEC,
        actualThroughputIn: plRecords.length > 0 ? plAgg.input / windowSec : null,
        actualThroughputOut: plRecords.length > 0 ? plAgg.output / windowSec : null,
        paused: state.productionLines.some((l) => lineIds.includes(l.id) && l.status === '已暂停'),
        missingReason: plRecords.length === 0 ? '窗口内无该产品线用量样本，利用率缺测' : undefined,
        roleBreakdown: [],
        extra: `产线 ${lineIds.join('、')}`,
      };
    });

  const byLine: EfficiencyRow[] = state.productionLines
    .filter((line) => {
      if (filter?.lineId && line.id !== filter.lineId) return false;
      if (filter?.nodeModel && line.nodeModel !== filter.nodeModel) return false;
      if (filter?.recipeId && line.recipeVersionId !== filter.recipeId) return false;
      if (filter?.productLineId) {
        const bound = state.lineBindings.some((b) => b.productLineId === filter.productLineId && b.productionLineId === line.id && b.status === 'active') || line.productLineId === filter.productLineId;
        if (!bound) return false;
      }
      return true;
    })
    .map((line) => {
      const detail = lineCapacityDetailAt(state, line, state.clock);
      const recipe = state.recipes.find((r) => r.id === line.recipeVersionId);
      const int = capacityIntegral(state, { lineId: line.id }, window.startIso, window.endIso);
      const lineRecords = records.filter((u) => u.lineId === line.id);
      const lineAgg = aggRecords(lineRecords);
      const nodes = state.nodes.filter((n) => line.nodeIds.includes(n.id));
      const nodeIds = new Set(nodes.map((n) => n.id));
      const cardIds = new Set(allCards.filter((c) => nodeIds.has(c.nodeId)).map((c) => c.id));
      const occupied = nodes.filter((n) => occupiedNodeIds.has(n.id) || line.nodeIds.includes(n.id)).reduce((a, n) => a + n.cards, 0);
      const total = nodes.reduce((a, n) => a + n.cards, 0);
      const ch = occupiedCardHours(state, [line.id], window.startIso, window.endIso);
      const m = monitorUtilForScope(state, cardIds, nodeIds, window.startIso, window.endIso);
      const deployedCards = line.nodeIds.reduce((a, nid) => a + (state.nodes.find((n) => n.id === nid)?.cards || 0), 0);
      return {
        id: line.id,
        code: line.code,
        name: line.name,
        kind: 'productionLine' as const,
        nodeModel: line.nodeModel,
        recipeId: line.recipeVersionId,
        recipeCode: recipe?.code,
        status: line.status,
        totalCards: total,
        occupiedCards: occupied,
        deploymentRate: total > 0 ? occupied / total : null,
        computeUtil: m.compute,
        memUtil: m.mem,
        sampleCount: m.sampleCount,
        coverageNote: m.note,
        capacityUtilIn: lineRecords.length > 0 ? (int.effectiveSeconds.in > 0 ? lineAgg.input / int.effectiveSeconds.in : 0) : null,
        capacityUtilOut: lineRecords.length > 0 ? (int.effectiveSeconds.out > 0 ? lineAgg.output / int.effectiveSeconds.out : 0) : null,
        processedPerCardHour: ch > 0 && lineRecords.length > 0 ? lineAgg.processed / ch : null,
        stdPerCard: deployedCards > 0 ? vScale(detail.standard, 1 / deployedCards) : ZERO_VEC,
        effPerCard: deployedCards > 0 ? vScale(detail.effective, 1 / deployedCards) : ZERO_VEC,
        actualThroughputIn: lineRecords.length > 0 ? lineAgg.input / windowSec : null,
        actualThroughputOut: lineRecords.length > 0 ? lineAgg.output / windowSec : null,
        paused: line.status === '已暂停',
        missingReason: lineRecords.length === 0 ? '窗口内无该生产线用量样本，利用率缺测' : undefined,
        roleBreakdown: roleBreakdownOfLine(state, line, lineRecords.length > 0 ? lineAgg.input : null, lineRecords.length > 0 ? lineAgg.output : null, windowSec),
        extra: `故障/暂停：${detail.faulted || detail.paused ? '是（暂停仍计入部署率与成本）' : '否'}`,
      };
    });

  const byModel: EfficiencyRow[] = [];
  const models = Array.from(new Set(state.productionLines.map((l) => l.nodeModel)));
  models.forEach((model) => {
    if (filter?.nodeModel && model !== filter.nodeModel) return;
    const lines = byLine.filter((r) => r.nodeModel === model);
    if (lines.length === 0) return;
    const sumVec = (pick: (r: EfficiencyRow) => Vec) => lines.reduce((acc, r) => vAdd(acc, pick(r)), ZERO_VEC);
    const totalCards = lines.reduce((a, r) => a + r.totalCards, 0);
    const occupiedCards = lines.reduce((a, r) => a + r.occupiedCards, 0);
    const processed = lines.reduce((a, r) => a + (r.processedPerCardHour != null && r.actualThroughputIn != null && r.actualThroughputOut != null ? (r.actualThroughputIn + r.actualThroughputOut) * windowSec : 0), 0);
    const utilities = lines.filter((r) => r.computeUtil != null);
    byModel.push({
      id: `model-${model}`,
      code: model,
      name: `机型 ${model}`,
      kind: 'productionLine',
      nodeModel: model,
      totalCards,
      occupiedCards,
      deploymentRate: totalCards > 0 ? occupiedCards / totalCards : null,
      computeUtil: utilities.length > 0 ? utilities.reduce((a, r) => a + (r.computeUtil || 0), 0) / utilities.length : null,
      memUtil: utilities.length > 0 ? lines.reduce((a, r) => a + (r.memUtil || 0), 0) / utilities.length : null,
      sampleCount: lines.reduce((a, r) => a + r.sampleCount, 0),
      coverageNote: `合并 ${lines.length} 条产线`,
      capacityUtilIn: lines.some((r) => r.capacityUtilIn != null) ? lines.reduce((a, r) => a + (r.capacityUtilIn || 0), 0) / lines.filter((r) => r.capacityUtilIn != null).length : null,
      capacityUtilOut: lines.some((r) => r.capacityUtilOut != null) ? lines.reduce((a, r) => a + (r.capacityUtilOut || 0), 0) / lines.filter((r) => r.capacityUtilOut != null).length : null,
      processedPerCardHour: null,
      stdPerCard: occupiedCards > 0 ? vScale(sumVec((r) => r.stdPerCard), occupiedCards > 0 ? 1 : 0) : ZERO_VEC,
      effPerCard: occupiedCards > 0 ? vScale(sumVec((r) => r.effPerCard), 1) : ZERO_VEC,
      actualThroughputIn: lines.some((r) => r.actualThroughputIn != null) ? lines.reduce((a, r) => a + (r.actualThroughputIn || 0), 0) : null,
      actualThroughputOut: lines.some((r) => r.actualThroughputOut != null) ? lines.reduce((a, r) => a + (r.actualThroughputOut || 0), 0) : null,
      paused: lines.some((r) => r.paused),
      roleBreakdown: [],
      extra: `处理量约 ${formatInt(processed)} Token（按可比产线用量汇总）`,
    });
  });

  const byRecipe: EfficiencyRow[] = [];
  const recipeIds = Array.from(new Set(state.productionLines.map((l) => l.recipeVersionId)));
  recipeIds.forEach((rid) => {
    if (filter?.recipeId && rid !== filter.recipeId) return;
    const lines = byLine.filter((r) => r.recipeId === rid);
    if (lines.length === 0) return;
    const recipe = state.recipes.find((r) => r.id === rid);
    const totalCards = lines.reduce((a, r) => a + r.totalCards, 0);
    const occupiedCards = lines.reduce((a, r) => a + r.occupiedCards, 0);
    const qa = state.qaRecords.find((q) => q.recipeVersionId === rid && q.conclusion === '通过');
    byRecipe.push({
      id: rid,
      code: recipe?.code || rid,
      name: recipe?.name || rid,
      kind: 'productionLine',
      recipeId: rid,
      recipeCode: recipe?.code,
      totalCards,
      occupiedCards,
      deploymentRate: totalCards > 0 ? occupiedCards / totalCards : null,
      computeUtil: lines.some((r) => r.computeUtil != null) ? lines.reduce((a, r) => a + (r.computeUtil || 0), 0) / lines.filter((r) => r.computeUtil != null).length : null,
      memUtil: lines.some((r) => r.memUtil != null) ? lines.reduce((a, r) => a + (r.memUtil || 0), 0) / lines.filter((r) => r.memUtil != null).length : null,
      sampleCount: lines.reduce((a, r) => a + r.sampleCount, 0),
      coverageNote: `QA 基线：${qa ? qa.id : '—'}（${recipe?.inference ? `并发 ${recipe.inference.maxConcurrency}` : '—'}）`,
      capacityUtilIn: lines.some((r) => r.capacityUtilIn != null) ? lines.reduce((a, r) => a + (r.capacityUtilIn || 0), 0) / lines.filter((r) => r.capacityUtilIn != null).length : null,
      capacityUtilOut: lines.some((r) => r.capacityUtilOut != null) ? lines.reduce((a, r) => a + (r.capacityUtilOut || 0), 0) / lines.filter((r) => r.capacityUtilOut != null).length : null,
      processedPerCardHour: null,
      stdPerCard: occupiedCards > 0 ? vScale(lines.reduce((acc, r) => vAdd(acc, r.stdPerCard), ZERO_VEC), 1) : ZERO_VEC,
      effPerCard: occupiedCards > 0 ? vScale(lines.reduce((acc, r) => vAdd(acc, r.effPerCard), ZERO_VEC), 1) : ZERO_VEC,
      actualThroughputIn: lines.some((r) => r.actualThroughputIn != null) ? lines.reduce((a, r) => a + (r.actualThroughputIn || 0), 0) : null,
      actualThroughputOut: lines.some((r) => r.actualThroughputOut != null) ? lines.reduce((a, r) => a + (r.actualThroughputOut || 0), 0) : null,
      paused: lines.some((r) => r.paused),
      roleBreakdown: [],
      extra: '不同配方/机型测试负载与并发不同，比较需以同 QA 场景为准',
    });
  });

  const byCard: EfficiencyRow[] = [];
  allCards.forEach((card) => {
    if (filter?.lineId || filter?.productLineId) {
      const line = lineOfNode(state, card.nodeId, state.clock);
      if (filter.lineId && line?.id !== filter.lineId) return;
      if (filter.productLineId && line?.productLineId !== filter.productLineId) return;
    }
    const line = lineOfNode(state, card.nodeId, state.clock);
    const node = state.nodes.find((n) => n.id === card.nodeId);
    const deployed = !!node && (!!activeOccupancyOfNode(state, node.id, parseTime(state.clock)) || !!line);
    const lineRecs = line ? records.filter((u) => u.lineId === line.id) : [];
    const lineAgg = aggRecords(lineRecs);
    const deployedCards = line ? line.nodeIds.reduce((a, nid) => a + (state.nodes.find((n) => n.id === nid)?.cards || 0), 0) : 0;
    const m = monitorUtilForScope(state, new Set([card.id]), new Set([card.nodeId]), window.startIso, window.endIso);
    byCard.push({
      id: card.id,
      code: card.id,
      name: `${node?.code || card.nodeId} · 槽位 ${card.slot}`,
      kind: 'card',
      nodeModel: node?.nodeModel,
      status: card.health === '故障' ? '故障' : card.status,
      totalCards: 1,
      occupiedCards: deployed ? 1 : 0,
      deploymentRate: deployed ? 1 : 0,
      computeUtil: m.compute,
      memUtil: m.mem,
      sampleCount: m.sampleCount,
      coverageNote: m.note,
      capacityUtilIn: deployedCards > 0 && lineRecs.length > 0 ? (lineAgg.input / deployedCards) / windowSec / (line ? Math.max(1, lineCapacityDetailAt(state, line, state.clock).effective.in / Math.max(deployedCards, 1)) : 1) : null,
      capacityUtilOut: deployedCards > 0 && lineRecs.length > 0 ? (lineAgg.output / deployedCards) / windowSec / (line ? Math.max(1, lineCapacityDetailAt(state, line, state.clock).effective.out / Math.max(deployedCards, 1)) : 1) : null,
      processedPerCardHour: deployedCards > 0 && lineRecs.length > 0 ? lineAgg.processed / Math.max(1, occupiedCardHours(state, line ? [line.id] : null, window.startIso, window.endIso)) : null,
      stdPerCard: line && deployedCards > 0 ? vScale(lineCapacityDetailAt(state, line, state.clock).standard, 1 / deployedCards) : ZERO_VEC,
      effPerCard: line && deployedCards > 0 ? vScale(lineCapacityDetailAt(state, line, state.clock).effective, 1 / deployedCards) : ZERO_VEC,
      actualThroughputIn: lineRecs.length > 0 && deployedCards > 0 ? lineAgg.input / windowSec / deployedCards : null,
      actualThroughputOut: lineRecs.length > 0 && deployedCards > 0 ? lineAgg.output / windowSec / deployedCards : null,
      paused: line?.status === '已暂停',
      missingReason: m.sampleCount === 0 ? '窗口内无该卡监控样本（缺测）' : undefined,
      roleBreakdown: [],
      extra: line?.code || '未占用',
    });
  });

  const notes: string[] = [];
  if (coverage.missing) notes.push(`监控样本缺测：${coverage.missingReason}；计算利用率/显存利用率显示 —`);
  else notes.push(`监控覆盖 ${coverage.firstSampleAt?.slice(11, 16)}–${coverage.lastSampleAt?.slice(11, 16)}（${coverage.sampleCount} 条样本），缺测仅取共同覆盖区间`);
  if (state.productionLines.some((l) => l.status === '已暂停')) notes.push('暂停生产线保留占用：计入部署率与生产成本，有效产能为零');
  notes.push('分离部署分别列示 P 输入效率、D 输出效率与联合产能；联合产能只计一次，避免重复分摊相加');
  return {
    window,
    factoryRow,
    byProductLine,
    byLine,
    byModel,
    byRecipe,
    byCard,
    notes,
    comparisonNote: '按机型/配方比较提示：不同 QA 基线测试环境、输入输出长度、命中率与并发不同（如 QA-01 vs QA-02），跨场景比较需标注测试与负载差异',
    coverage,
  };
}

/* ================================================================== */
/* P26 质量分析                                                        */
/* ================================================================== */

export interface QualitySuccessMetrics {
  requests: number;
  accepted: number;
  ended: number;
  success: number;
  failed: number;
  timeout: number;
  interrupted: number;
  canceled: number;
  rejected: number;
  successRate: number | null;
  timeoutRate: number | null;
  interruptRate: number | null;
  note: string;
}

export interface LatencySummary {
  sampleCount: number;
  mean: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  note: string;
}

export interface QualityRow {
  id: string;
  code: string;
  name: string;
  kind: 'factory' | 'productLine' | 'productionLine' | 'recipe' | 'customer' | 'model';
  extra?: string;
  requests: number;
  success: QualitySuccessMetrics;
  ttft: LatencySummary;
  tpot: LatencySummary;
  genSpeed: LatencySummary;
  e2eSuccess: LatencySummary;
  e2eFailed: LatencySummary;
  usageTtftAvgMs: number | null;
  usageTpotAvgMs: number | null;
  availability: number | null;
  missingCoverage: number | null;
  coverageNote: string;
  missingReason?: string;
}

function latencySummary(values: number[], emptyNote: string, label = '样本'): LatencySummary {
  if (values.length === 0) {
    return { sampleCount: 0, mean: null, p50: null, p95: null, p99: null, note: emptyNote };
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    sampleCount: sorted.length,
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    p50: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    p99: quantile(sorted, 0.99),
    note: `${label} ${sorted.length}`,
  };
}

function successFromRequests(requests: RequestRecord[]): QualitySuccessMetrics {
  let accepted = 0;
  let success = 0;
  let failed = 0;
  let timeout = 0;
  let interrupted = 0;
  let canceled = 0;
  let rejected = 0;
  requests.forEach((r) => {
    const st = String(r.status);
    if (st === '拒绝') {
      rejected += 1;
      return;
    }
    if (st === '取消' || st === '已取消') {
      canceled += 1;
      return;
    }
    accepted += 1;
    if (st === '成功') success += 1;
    else if (st === '超时') timeout += 1;
    else if (st === '中断') interrupted += 1;
    else failed += 1;
  });
  const ended = success + failed + timeout + interrupted;
  return {
    requests: requests.length,
    accepted,
    ended,
    success,
    failed,
    timeout,
    interrupted,
    canceled,
    rejected,
    successRate: ended > 0 ? success / ended : null,
    timeoutRate: ended > 0 ? timeout / ended : null,
    interruptRate: ended > 0 ? interrupted / ended : null,
    note: '成功率/超时率/异常中断率分母 = 已受理且结束的唯一业务请求；主动取消单列；鉴权拒绝不入分母',
  };
}

function successFromUsage(agg: UsageAggregate, recordCount: number): QualitySuccessMetrics {
  const canceled = 0;
  const rejected = 0;
  const ended = agg.success + agg.failed;
  return {
    requests: agg.requests,
    accepted: agg.accepted,
    ended,
    success: agg.success,
    failed: Math.max(0, agg.failed - (agg.timeout || 0)),
    timeout: agg.timeout,
    interrupted: 0,
    canceled,
    rejected,
    successRate: ended > 0 ? agg.success / ended : null,
    timeoutRate: ended > 0 ? agg.timeout / ended : null,
    interruptRate: recordCount > 0 ? 0 : null,
    note: '用量桶口径：成功率分母 = 已受理且结束请求（success + failed，failed 含超时）；主动取消未记录单列 0；鉴权拒绝不入分母',
  };
}

function datasetLatency(requests: RequestRecord[]): { ttft: LatencySummary; tpot: LatencySummary; genSpeed: LatencySummary; e2eSuccess: LatencySummary; e2eFailed: LatencySummary } {
  const ttftVals = requests.filter((r) => r.status !== '拒绝' && r.ttftMs != null && Number.isFinite(r.ttftMs)).map((r) => r.ttftMs as number);
  const tpotVals = requests
    .filter((r) => r.output >= 2 && r.tpotMs != null && Number.isFinite(r.tpotMs))
    .map((r) => r.tpotMs as number);
  const genSpeedVals = requests
    .filter((r) => r.output >= 2 && r.tpotMs != null && r.tpotMs > 0 && Number.isFinite(r.tpotMs))
    .map((r) => 1000 / (r.tpotMs as number));
  const successE2e = requests.filter((r) => r.status === '成功' && r.latencyMs != null).map((r) => r.latencyMs as number);
  const failedE2e = requests.filter((r) => r.status !== '成功' && r.status !== '拒绝' && r.latencyMs != null).map((r) => r.latencyMs as number);
  return {
    ttft: latencySummary(ttftVals, requests.length === 0 ? '窗口内无请求样本' : '首 Token 时间戳缺失', '请求'),
    tpot: latencySummary(tpotVals, requests.length === 0 ? '窗口内无请求样本' : '输出 Token < 2 或时间戳缺失', '请求'),
    genSpeed: latencySummary(genSpeedVals, requests.length === 0 ? '窗口内无请求样本' : '无完整时间戳（输出 Token < 2 或 TPOT 缺失）', '请求'),
    e2eSuccess: latencySummary(successE2e, '无成功请求端到端样本', '成功请求'),
    e2eFailed: latencySummary(failedE2e, requests.length === 0 ? '窗口内无请求样本' : '无失败/超时/中断端到端样本', '失败请求'),
  };
}

export function qualityAnalytics(state: V4State, kind: AnalyticsRangeKind = 'day', custom?: { startIso?: string; endIso?: string }, filter?: AnalyticsFilter): {
  window: AnalyticsWindow;
  overall: QualityRow;
  byProductLine: QualityRow[];
  byLine: QualityRow[];
  byRecipe: QualityRow[];
  byCustomer: QualityRow[];
  qaRecords: Array<{ id: string; recipeId: string; recipeCode: string; nodeModel: string; scale: string; scene: string; load: string; throughput: Vec; hitRate: number; quality: string; stability: string; conclusion: string; testedAt: string; reviewer: string; environment: string }>;
  baselines: Array<{ id: string; recipeVersionId: string; kind: string; name: string; status: string; points: Array<{ id: string; scaleNodes: number; cards: number; throughput: Vec; hitRate: number; method: string }> }>;
  availability: Array<{ lineId: string; code: string; availability: number | null; missingCoverage: number | null; note: string }>;
  productLineAvailability: Array<{ productLineId: string; code: string; availability: number | null; missingCoverage: number | null; note: string }>;
  monitorCoverage: MonitorCoverage;
  notes: string[];
  comparisonNote: string;
} {
  const window = resolveAnalyticsWindow(state, kind, custom);
  const start = parseTime(window.startIso);
  const end = parseTime(window.endIso);
  const windowSec = Math.max(1, (end - start) / 1000);
  const allRequests = state.requests.filter((r) => {
    const t = parseTime(r.createdAt);
    if (t < start || t >= end) return false;
    if (filter?.productLineId && r.productLineId !== filter.productLineId) return false;
    if (filter?.customerId && r.customerId !== filter.customerId) return false;
    if (filter?.lineId) {
      const attemptsOnLine = r.attempts.some((a) => a.lineId === filter.lineId);
      if (!attemptsOnLine && r.policyResult !== filter.lineId) return false;
    }
    if (filter?.recipeId) {
      const lineIds = state.productionLines.filter((l) => l.recipeVersionId === filter.recipeId).map((l) => l.id);
      if (!r.attempts.some((a) => a.lineId && lineIds.includes(a.lineId))) return false;
    }
    if (filter?.nodeModel) {
      const lineIds = state.productionLines.filter((l) => l.nodeModel === filter.nodeModel).map((l) => l.id);
      if (!r.attempts.some((a) => a.lineId && lineIds.includes(a.lineId))) return false;
    }
    return true;
  });
  const allUsageRecs = usageRecordsInWindow(state, window.startIso, window.endIso, window.includeCurrentHour).filter((u) => {
    if (filter?.productLineId && u.productLineId !== filter.productLineId) return false;
    if (filter?.lineId && u.lineId !== filter.lineId) return false;
    if (filter?.customerId && u.customerId !== filter.customerId) return false;
    return true;
  });
  const usageAgg = aggRecords(allUsageRecs);
  const hasUsage = allUsageRecs.length > 0;
  const reqOfLine = (lineId: string) => allRequests.filter((r) => r.attempts.some((a) => a.lineId === lineId) || r.policyResult === lineId);

  const buildRow = (
    meta: { id: string; code: string; name: string; kind: QualityRow['kind']; extra?: string },
    reqs: RequestRecord[],
    recs: UsageRecord[],
    availability?: number | null,
    missingCoverage?: number | null,
  ): QualityRow => {
    const hasReq = reqs.length > 0;
    const recAgg = aggRecords(recs);
    const hasRec = recs.length > 0;
    const lat = datasetLatency(reqs);
    const weighted = (pick: (u: UsageRecord) => number | undefined) => {
      let w = 0;
      let sw = 0;
      recs.forEach((u) => {
        const v = pick(u);
        if (v != null) {
          const n = u.requests || 0;
          w += v * n;
          sw += n;
        }
      });
      return sw > 0 ? w / sw : null;
    };
    const success = hasReq ? successFromRequests(reqs) : hasRec ? successFromUsage(recAgg, recs.length) : successFromRequests([]);
    const useUsageAvg = !hasReq;
    return {
      ...meta,
      requests: hasReq ? reqs.length : hasRec ? recAgg.requests : 0,
      success,
      ttft: hasReq ? lat.ttft : { sampleCount: weighted((u) => u.ttftAvgMs) != null ? recAgg.requests : 0, mean: weighted((u) => u.ttftAvgMs), p50: null, p95: null, p99: null, note: hasRec ? '用量桶仅均值（无逐请求分位样本）' : '窗口内无请求/用量样本' },
      tpot: hasReq ? lat.tpot : { sampleCount: weighted((u) => u.tpotAvgMs) != null ? recAgg.requests : 0, mean: weighted((u) => u.tpotAvgMs), p50: null, p95: null, p99: null, note: hasRec ? '用量桶仅均值；少于 2 个输出或时间戳缺失保持为空' : '窗口内无请求样本（TPOT 为空）' },
      genSpeed: hasReq ? lat.genSpeed : { sampleCount: 0, mean: null, p50: null, p95: null, p99: null, note: '无逐请求时间戳样本（单请求生成速度为空）' },
      e2eSuccess: hasReq ? lat.e2eSuccess : { sampleCount: 0, mean: null, p50: null, p95: null, p99: null, note: '无逐请求端到端样本（标的为空）' },
      e2eFailed: hasReq ? lat.e2eFailed : { sampleCount: 0, mean: null, p50: null, p95: null, p99: null, note: '无失败请求端到端样本' },
      usageTtftAvgMs: weighted((u) => u.ttftAvgMs),
      usageTpotAvgMs: weighted((u) => u.tpotAvgMs),
      availability: availability ?? null,
      missingCoverage: missingCoverage ?? null,
      coverageNote: hasReq ? `逐请求样本 ${reqs.length} 条${hasRec ? ` + 用量桶 ${recs.length} 条` : ''}` : hasRec ? `用量桶 ${recs.length} 条（${useUsageAvg ? '无逐请求分位样本' : ''}）` : '窗口内无请求/用量样本',
      missingReason: !hasReq && !hasRec ? '无请求/无样本，指标保持为空' : undefined,
    };
  };

  const lineAvailability = state.productionLines.map((line) => {
    const int = capacityIntegral(state, { lineId: line.id }, window.startIso, window.endIso);
    const planned = int.seconds;
    const healthySec = int.segments.filter((s) => s.seconds > 0 && (s.effective.in > 0 || s.effective.out > 0) && !s.faulted).reduce((a, s) => a + s.seconds, 0);
    const coverage = monitorCoverage(state, window.startIso, window.endIso);
    return {
      lineId: line.id,
      code: line.code,
      availability: planned > 0 ? healthySec / planned : null,
      missingCoverage: coverage.coverageRatio != null ? 1 - coverage.coverageRatio : null,
      note: `可用秒数 ${Math.round(healthySec)} / 计划 ${Math.round(planned)} 秒；无请求时以健康探测/有效产能判定`,
    };
  });

  const productLineAvailability = state.productLines.map((pl) => {
    const bound = state.lineBindings.filter((b) => b.productLineId === pl.id && b.status === 'active').map((b) => b.productionLineId);
    const lines = lineAvailability.filter((l) => bound.length > 0 ? bound.includes(l.lineId) : state.productionLines.some((x) => x.productLineId === pl.id && x.id === l.lineId));
    const valid = lines.filter((l) => l.availability != null);
    const availability = valid.length > 0 ? valid.reduce((a, l) => a + (l.availability as number), 0) / valid.length : null;
    const missing = valid.length > 0 ? Math.max(...valid.map((l) => l.missingCoverage ?? 0)) : null;
    return {
      productLineId: pl.id,
      code: pl.code,
      availability,
      missingCoverage: missing,
      note: `按绑定产线可用性平均（${valid.length} 条产线）；缺测占比单列；无请求时使用健康探测`,
    };
  });

  const factoryRow = buildRow({ id: 'factory', code: state.factory?.code || 'FACTORY', name: state.factory?.name || '尚未创建工厂', kind: 'factory' }, allRequests, allUsageRecs, null, null);
  const byProductLine = state.productLines
    .filter((pl) => !filter?.productLineId || pl.id === filter.productLineId)
    .map((pl) => {
      const plReqs = allRequests.filter((r) => r.productLineId === pl.id);
      const plRecs = allUsageRecs.filter((u) => u.productLineId === pl.id);
      const avail = productLineAvailability.find((p) => p.productLineId === pl.id);
      return buildRow({ id: pl.id, code: pl.code, name: pl.name, kind: 'productLine' }, plReqs, plRecs, avail?.availability ?? null, avail?.missingCoverage ?? null);
    });
  const byLine = state.productionLines
    .filter((line) => {
      if (filter?.lineId && line.id !== filter.lineId) return false;
      if (filter?.nodeModel && line.nodeModel !== filter.nodeModel) return false;
      if (filter?.recipeId && line.recipeVersionId !== filter.recipeId) return false;
      if (filter?.productLineId) {
        const bound = state.lineBindings.some((b) => b.productLineId === filter.productLineId && b.productionLineId === line.id && b.status === 'active') || line.productLineId === filter.productLineId;
        if (!bound) return false;
      }
      return true;
    })
    .map((line) => {
      const recipe = state.recipes.find((r) => r.id === line.recipeVersionId);
      const avail = lineAvailability.find((l) => l.lineId === line.id);
      return buildRow(
        { id: line.id, code: line.code, name: line.name, kind: 'productionLine', extra: `${line.nodeModel} · 配方 ${recipe?.code || line.recipeVersionId}` },
        reqOfLine(line.id),
        allUsageRecs.filter((u) => u.lineId === line.id),
        avail?.availability ?? null,
        avail?.missingCoverage ?? null,
      );
    });
  const byRecipe = state.recipes
    .filter((r) => r.status === '已发布' || r.status === '待评测')
    .filter((r) => !filter?.recipeId || r.id === filter.recipeId)
    .map((r) => {
      const lineIds = state.productionLines.filter((l) => l.recipeVersionId === r.id).map((l) => l.id);
      const reqs = allRequests.filter((req) => req.attempts.some((a) => a.lineId && lineIds.includes(a.lineId)) || (req.policyResult && lineIds.includes(req.policyResult)));
      const recs = allUsageRecs.filter((u) => u.lineId && lineIds.includes(u.lineId));
      return buildRow({ id: r.id, code: r.code, name: r.name, kind: 'recipe', extra: `${r.nodeModel} · ${r.version}` }, reqs, recs);
    });
  const byCustomer = state.customers
    .filter((c) => !filter?.customerId || c.id === filter.customerId)
    .map((c) => {
      const reqs = allRequests.filter((r) => r.customerId === c.id);
      const recs = allUsageRecs.filter((u) => u.customerId === c.id);
      return buildRow({ id: c.id, code: c.code, name: c.name, kind: 'customer', extra: c.type }, reqs, recs);
    });

  const qaRecords = state.qaRecords
    .filter((q) => {
      if (!filter?.recipeId) return true;
      return q.recipeVersionId === filter.recipeId;
    })
    .map((q) => {
      const recipe = state.recipes.find((r) => r.id === q.recipeVersionId);
      return {
        id: q.id,
        recipeId: q.recipeVersionId,
        recipeCode: recipe?.code || q.recipeVersionId,
        nodeModel: recipe?.nodeModel || '—',
        scale: q.scale,
        scene: q.scene,
        load: q.load,
        throughput: q.throughput,
        hitRate: q.hitRate,
        quality: q.quality,
        stability: q.stability,
        conclusion: q.conclusion,
        testedAt: q.testedAt,
        reviewer: q.reviewer,
        environment: q.environment,
      };
    });
  const baselines = state.qaBaselines.map((b) => ({
    id: b.id,
    recipeVersionId: b.recipeVersionId,
    kind: b.kind,
    name: b.name,
    status: b.status,
    points: b.points.map((p) => ({ id: p.id, scaleNodes: p.scaleNodes, cards: p.cards, throughput: p.throughput, hitRate: p.hitRate, method: p.method })),
  }));

  const monCov = monitorCoverage(state, window.startIso, window.endIso);
  const notes: string[] = [];
  notes.push('模型效果仅为投产前 QA 评测（不展示在线效果抽检）；同一数据集/方法下比较');
  notes.push('TPOT = 首末输出 Token 间隔 ÷ (已观测输出数 − 1)：少于 2 个输出或时间戳缺失为空；无请求/无样本显示空值');
  notes.push('成功率分母为已受理且结束的唯一业务请求；主动取消单列；鉴权拒绝不进入分母');
  if (monCov.missing) notes.push(`监控缺测：${monCov.missingReason}；可用率缺测占比 100%`);
  return {
    window,
    overall: factoryRow,
    byProductLine,
    byLine,
    byRecipe,
    byCustomer,
    qaRecords,
    baselines,
    availability: lineAvailability,
    productLineAvailability,
    monitorCoverage: monCov,
    notes,
    comparisonNote: '跨配方/机型/场景比较提示：QA 测试环境、输入输出长度、命中率与并发不同，仅在相同标准基线条件下可直接比较',
  };
}

/* ================================================================== */
/* P27 成本分析                                                        */
/* ================================================================== */

export type CostCategoryKey = 'maintenance' | 'fault' | 'qa' | 'production' | 'idle' | 'unverified';

export interface CostResourceRow {
  id: string;
  label: string;
  category: string;
  nodeModel?: string;
  clusterId?: string;
  clusterLabel: string;
  groupId?: string;
  groupLabel: string;
  nodeId?: string;
  cardId?: string;
  lineId?: string;
  productLineId?: string;
  recipeVersionId?: string;
  bindingBasis?: string;
  hours: number;
  cards: number;
  cardHours: number;
  amount: number;
  categoryLabel: string;
  basis: string;
}

export interface CostProductionRow {
  id: string;
  kind: 'productLine' | 'productionLine' | 'recipe' | 'instance' | 'unlinked' | 'nonProduction';
  label: string;
  productionCost: number;
  otherCost: number;
  totalCost: number;
  segments: number;
  note: string;
}

export interface CostAnalyticsResult {
  window: AnalyticsWindow;
  summary: AnalyticsCostSummary;
  currentHourRate: CostBreakdown;
  currentHourUnit: UnitCostSummary;
  comparisonWindow: { startIso: string; endIso: string; summary: AnalyticsCostSummary };
  resourceRows: CostResourceRow[];
  resourceByModel: Array<{ id: string; label: string; maintenance: number; fault: number; qa: number; production: number; idle: number; unverified: number; total: number }>;
  resourceByCluster: Array<{ id: string; label: string; maintenance: number; fault: number; qa: number; production: number; idle: number; unverified: number; total: number }>;
  resourceByGroup: Array<{ id: string; label: string; maintenance: number; fault: number; qa: number; production: number; idle: number; unverified: number; total: number }>;
  resourceByNode: Array<{ id: string; label: string; nodeModel: string; cluster: string; group: string; maintenance: number; fault: number; qa: number; production: number; idle: number; unverified: number; total: number }>;
  productionRows: CostProductionRow[];
  nonProductionTotal: number;
  unlinkedProductionCost: number;
  trend: Array<{ date: string; productionCost: number; totalCost: number; processed: number; productionUnitCost: number | null; totalUnitCost: number | null; cardHours: number; prodCardHours: number; idleCardHours: number }>;
  comparisons: {
    yesterday: { date: string; totalCost: number; productionCost: number; processed: number; productionUnitCost: number | null; totalUnitCost: number | null } | null;
    previousDay: { date: string; totalCost: number; productionCost: number; processed: number; productionUnitCost: number | null; totalUnitCost: number | null } | null;
    sameDayLastWeek: { date: string; totalCost: number; productionCost: number; processed: number; productionUnitCost: number | null; totalUnitCost: number | null } | null;
    MoM: { base: number | null; current: number; diff: number | null; ratio: number | null; note: string };
    YoY: { base: number | null; current: number; diff: number | null; ratio: number | null; note: string };
  };
  rentAnomalies: Array<{ nodeId: string; code: string; hourlyPrice: number; issue: string }>;
  notes: string[];
  categoryOrder: string[];
}

interface CostAttribution {
  nodeId: string;
  nodeCode: string;
  nodeModel: string;
  clusterId: string | null;
  clusterLabel: string;
  groupId: string | null;
  groupLabel: string;
  lineId: string | null;
  lineCode: string | null;
  productLineId: string | null;
  productLineCode: string | null;
  recipeVersionId: string | null;
  bindingBasis: string | null;
  instanceIds: string[];
  category: CostCategory;
  startIso: string;
  endIso: string;
  hours: number;
  cards: number;
  amount: number;
}

function attributeSegments(state: V4State, breakdown: CostBreakdown): CostAttribution[] {
  const out: CostAttribution[] = [];
  breakdown.segments.forEach((seg) => {
    const node = state.nodes.find((n) => n.id === seg.nodeId);
    if (!node) return;
    const at = seg.startIso;
    const atMs = parseTime(at);
    const cluster = node.clusterId ? state.clusters.find((c) => c.id === node.clusterId) : null;
    const group = node.groupId ? state.groups.find((g) => g.id === node.groupId) : null;
    let lineId: string | null = null;
    const occ = activeOccupancyOfNode(state, node.id, atMs);
    if (occ) lineId = occ.lineId;
    else if (state.occupancies.length === 0 && node.lineId) lineId = node.lineId;
    else {
      const lineByNode = state.productionLines.find((l) => l.nodeIds.includes(node.id));
      if (seg.category === 'fault' && lineByNode) lineId = lineByNode.id;
    }
    const line = lineId ? state.productionLines.find((l) => l.id === lineId) : null;
    let binding = state.lineBindings.find((b) => {
      if (!line) return false;
      if (b.productionLineId !== line.id) return false;
      if (b.status !== 'active') return false;
      return parseTime(b.effectiveFrom) <= atMs && (!b.effectiveTo || atMs < parseTime(b.effectiveTo));
    });
    if (!binding && line && line.productLineId) {
      const fallbackPl = state.productLines.find((p) => p.id === line.productLineId);
      if (fallbackPl && state.lineBindings.length === 0) binding = undefined;
    }
    let productLineId: string | null = binding?.productLineId || (line && state.lineBindings.length === 0 ? line.productLineId || null : null);
    if (seg.category !== 'production' && seg.category !== 'fault' && seg.category !== 'qa') {
      productLineId = binding?.productLineId || (line ? line.productLineId || null : null);
    }
    const pl = productLineId ? state.productLines.find((p) => p.id === productLineId) : null;
    const instances = line ? state.instances.filter((i) => i.lineId === line.id && (i.nodeId === node.id || seg.category !== 'production')).map((i) => i.id) : [];
    out.push({
      nodeId: node.id,
      nodeCode: node.code,
      nodeModel: node.nodeModel,
      clusterId: node.clusterId || null,
      clusterLabel: cluster ? `${cluster.code} ${cluster.name}` : '未入集群',
      groupId: node.groupId || null,
      groupLabel: group ? `${group.code} ${group.name}` : '未分组',
      lineId: line ? line.id : null,
      lineCode: line ? line.code : null,
      productLineId: pl ? pl.id : null,
      productLineCode: pl ? pl.code : null,
      recipeVersionId: line ? line.recipeVersionId : null,
      bindingBasis: binding ? binding.basis : line ? '隐式关联/未绑定' : null,
      instanceIds: instances,
      category: seg.category,
      startIso: seg.startIso,
      endIso: seg.endIso,
      hours: seg.hours,
      cards: seg.cards,
      amount: seg.amount,
    });
  });
  return out;
}

function emptyCategoryTotals(): { maintenance: number; fault: number; qa: number; production: number; idle: number; unverified: number; total: number } {
  return { maintenance: 0, fault: 0, qa: 0, production: 0, idle: 0, unverified: 0, total: 0 };
}

function addCat(acc: ReturnType<typeof emptyCategoryTotals>, category: CostCategory, amount: number): void {
  acc[category] += amount;
  acc.total += amount;
}

export function costAnalytics(state: V4State, kind: AnalyticsRangeKind = 'day', custom?: { startIso?: string; endIso?: string }): CostAnalyticsResult {
  const window = resolveAnalyticsWindow(state, kind, custom);
  const summary = analyticsCostSummary(state, window.startIso, window.endIso, window.includeCurrentHour);
  const hourStartIso = toBeijingIso(hourStartMs(parseTime(state.clock)));
  const hourEndIso = addHours(hourStartIso, 1);
  const currentHourRate = costRateAt(state, hourStartIso);
  const currentHourUnit = unitCostsForWindow(state, hourStartIso, hourEndIso);
  const c0800 = '2026-12-29T08:00:00+08:00';
  const c0900 = '2026-12-29T09:00:00+08:00';
  // 独立成本对照：固定 08:00–09:00（与 06 主线一致；扩容/故障从 09:00 起不影响该窗口）
  const compSummary = analyticsCostSummary(state, c0800, c0900, false);
  const attributions = attributeSegments(state, summary.live);

  const resourceRows: CostResourceRow[] = attributions.map((a, idx) => ({
    id: `SEG-${idx + 1}`,
    label: `${a.nodeCode}·${a.category === 'production' ? '生产' : a.category === 'idle' ? '闲置' : a.category === 'fault' ? '故障' : a.category === 'maintenance' ? '维护' : a.category === 'qa' ? '评测' : '待核对'}`,
    category: a.category,
    nodeModel: a.nodeModel,
    clusterId: a.clusterId || undefined,
    clusterLabel: a.clusterLabel,
    groupId: a.groupId || undefined,
    groupLabel: a.groupLabel,
    nodeId: a.nodeId,
    lineId: a.lineId || undefined,
    productLineId: a.productLineId || undefined,
    recipeVersionId: a.recipeVersionId || undefined,
    bindingBasis: a.bindingBasis || undefined,
    hours: a.hours,
    cards: a.cards,
    cardHours: a.cards * a.hours,
    amount: a.amount,
    categoryLabel: a.category === 'production' ? '生产' : a.category === 'idle' ? '闲置' : a.category === 'fault' ? '故障' : a.category === 'maintenance' ? '维护' : a.category === 'qa' ? '评测' : '待核对',
    basis: `${a.startIso.slice(11, 16)}–${a.endIso.slice(11, 16)} · ${a.hours.toFixed(2)}h × ${a.cards} 计租卡 × 节点小时租价 ÷ ${a.cards} = 卡时单价；整机计租、换卡不重复收租`,
  }));

  const groupBy = (keyFn: (a: CostAttribution) => { id: string; label: string }) => {
    const map = new Map<string, { id: string; label: string; cats: ReturnType<typeof emptyCategoryTotals> }>();
    attributions.forEach((a) => {
      const k = keyFn(a);
      const cur = map.get(k.id) || { id: k.id, label: k.label, cats: emptyCategoryTotals() };
      addCat(cur.cats, a.category, a.amount);
      map.set(k.id, cur);
    });
    return Array.from(map.values());
  };
  const byModel = groupBy((a) => ({ id: a.nodeModel, label: a.nodeModel }));
  const byCluster = groupBy((a) => ({ id: a.clusterId || 'NO_CLUSTER', label: a.clusterLabel }));
  const byGroup = groupBy((a) => ({ id: a.groupId || 'NO_GROUP', label: a.groupLabel }));
  const nodeMap = new Map<string, { id: string; label: string; nodeModel: string; cluster: string; group: string; cats: ReturnType<typeof emptyCategoryTotals> }>();
  attributions.forEach((a) => {
    const cur = nodeMap.get(a.nodeId) || { id: a.nodeId, label: a.nodeCode, nodeModel: a.nodeModel, cluster: a.clusterLabel, group: a.groupLabel, cats: emptyCategoryTotals() };
    addCat(cur.cats, a.category, a.amount);
    nodeMap.set(a.nodeId, cur);
  });
  const byNode = Array.from(nodeMap.values());

  // 生产视角（与资源视角引用同一明细，不可相加）
  const productionRows: CostProductionRow[] = [];
  const prodSegs = attributions.filter((a) => a.category === 'production');
  const byLineMap = new Map<string, { cost: number; segs: number; productLineId: string | null; recipeId: string | null }>();
  let unlinked = 0;
  let unlinkedSegs = 0;
  prodSegs.forEach((a) => {
    if (!a.lineId || !a.productLineId) {
      unlinked += a.amount;
      unlinkedSegs += 1;
      return;
    }
    const cur = byLineMap.get(a.lineId) || { cost: 0, segs: 0, productLineId: a.productLineId, recipeId: a.recipeVersionId };
    cur.cost += a.amount;
    cur.segs += 1;
    byLineMap.set(a.lineId, cur);
  });
  const byPlMap = new Map<string, { cost: number; segs: number }>();
  byLineMap.forEach((v, lineId) => {
    const line = state.productionLines.find((l) => l.id === lineId);
    const plId = v.productLineId || line?.productLineId || '';
    if (plId) {
      const cur = byPlMap.get(plId) || { cost: 0, segs: 0 };
      cur.cost += v.cost;
      cur.segs += v.segs;
      byPlMap.set(plId, cur);
    }
    productionRows.push({
      id: `LINE-${lineId}`,
      kind: 'productionLine',
      label: line ? `${line.code} ${line.name}` : lineId,
      productionCost: v.cost,
      otherCost: 0,
      totalCost: v.cost,
      segments: v.segs,
      note: `产品线 ${plId || '未关联'} · 配方 ${v.recipeId || '—'} · 引用资源视角同一明细段`,
    });
  });
  byPlMap.forEach((v, plId) => {
    const pl = state.productLines.find((p) => p.id === plId);
    productionRows.unshift({
      id: `PL-${plId}`,
      kind: 'productLine',
      label: pl ? `${pl.code} ${pl.name}` : plId,
      productionCost: v.cost,
      otherCost: 0,
      totalCost: v.cost,
      segments: v.segs,
      note: '产品线生产成本 = 关联期间生产线生产成本之和',
    });
  });
  if (unlinked > 0 || unlinkedSegs > 0) {
    productionRows.push({
      id: 'UNLINKED',
      kind: 'unlinked',
      label: '生产成本 · 未关联项',
      productionCost: unlinked,
      otherCost: 0,
      totalCost: unlinked,
      segments: unlinkedSegs,
      note: '未关联产品线/未绑定历史段计入生产成本未关联项；后续绑定不重写历史',
    });
  }
  const nonProd = attributions.filter((a) => a.category !== 'production');
  const nonProdCats = emptyCategoryTotals();
  nonProd.forEach((a) => addCat(nonProdCats, a.category, a.amount));
  const nonProductionTotal = nonProdCats.total;
  productionRows.push({
    id: 'NON-PROD',
    kind: 'nonProduction',
    label: '非生产费用（另列）',
    productionCost: 0,
    otherCost: nonProductionTotal,
    totalCost: nonProductionTotal,
    segments: nonProd.length,
    note: `故障 ${nonProdCats.fault.toFixed(2)} · 维护 ${nonProdCats.maintenance.toFixed(2)} · 评测 ${nonProdCats.qa.toFixed(2)} · 闲置 ${nonProdCats.idle.toFixed(2)} · 待核对 ${nonProdCats.unverified.toFixed(2)}；与生产视角合计不相加`,
  });

  // 趋势与同比环比（历史日）
  const daily = [...state.history.daily].sort((a, b) => a.date.localeCompare(b.date));
  const trend = daily.slice(-14).map((d) => ({
    date: d.date,
    productionCost: d.productionCost,
    totalCost: d.totalCost,
    processed: d.processed,
    productionUnitCost: d.processed > 0 ? (d.productionCost * 1_000_000) / d.processed : null,
    totalUnitCost: d.processed > 0 ? (d.totalCost * 1_000_000) / d.processed : null,
    cardHours: d.cardHours,
    prodCardHours: d.prodCardHours,
    idleCardHours: d.idleCardHours,
  }));
  const todayStr = beijingParts(state.clock).dateStr;
  const yestStr = beijingParts(parseTime(state.clock) - DAY_MS).dateStr;
  const prevStr = beijingParts(parseTime(state.clock) - 2 * DAY_MS).dateStr;
  const lastWeekStr = beijingParts(parseTime(state.clock) - 7 * DAY_MS).dateStr;
  const toCompare = (d: typeof daily[number] | undefined) => d ? {
    date: d.date,
    totalCost: d.totalCost,
    productionCost: d.productionCost,
    processed: d.processed,
    productionUnitCost: d.processed > 0 ? (d.productionCost * 1_000_000) / d.processed : null,
    totalUnitCost: d.processed > 0 ? (d.totalCost * 1_000_000) / d.processed : null,
  } : null;
  const yest = daily.find((d) => d.date === yestStr);
  const prev = daily.find((d) => d.date === prevStr);
  const lastWeek = daily.find((d) => d.date === lastWeekStr);
  const compareCalc = (base: number | null, current: number, label: string) => {
    if (base == null || base === 0) {
      return { base, current, diff: base == null ? null : current - base, ratio: null, note: base == null ? `${label}无历史基数` : `${label}零基数，展示绝对差额` };
    }
    return { base, current, diff: current - base, ratio: (current - base) / base, note: '' };
  };
  const currentCompare = summary.totalCost;
  const MoM = compareCalc(yest ? yest.totalCost : null, currentCompare, '环比');
  const YoY = compareCalc(lastWeek ? lastWeek.totalCost : null, currentCompare, '同比');

  const rentAnomalies = state.nodes
    .filter((n) => !n.hourlyPrice || n.hourlyPrice <= 0)
    .map((n) => ({ nodeId: n.id, code: n.code, hourlyPrice: n.hourlyPrice, issue: n.hourlyPrice === 0 ? '零租金需提供依据；状态证据冲突时列待核对' : '租价缺失：待核对' }));

  const notes: string[] = [];
  notes.push('唯一费用来源为在租节点租金：卡时单价 = 节点小时租金 ÷ 计租卡数；分段成本 = 卡时单价 × 占用秒数 ÷ 3600；整机计租，换卡不重复收租');
  notes.push('五类成本裁定顺序：维护 > 故障 > 评测 > 生产 > 闲置；已归集金额 + 待核对 = 已知租金。状态证据冲突列待核对，不静默填入闲置');
  notes.push('资源视角与生产视角引用同一明细段，可互查归属依据，两条路径不可相加；客户、应用、请求不分摊租金');
  notes.push('租价变更、换卡、重关联、故障、维护、暂停按发生边界分段；原卡与占用记录保留，后续变更不重写历史段');
  if (summary.historyDays > 0) notes.push('历史日仅有总租金/生产租金/卡时汇总；五类细分与资源/生产归属明细覆盖今日实时区间');
  return {
    window,
    summary,
    currentHourRate,
    currentHourUnit,
    comparisonWindow: { startIso: c0800, endIso: c0900, summary: compSummary },
    resourceRows,
    resourceByModel: byModel.map((m) => ({ id: m.id, label: m.label, ...m.cats })),
    resourceByCluster: byCluster.map((m) => ({ id: m.id, label: m.label, ...m.cats })),
    resourceByGroup: byGroup.map((m) => ({ id: m.id, label: m.label, ...m.cats })),
    resourceByNode: byNode.map((m) => ({ id: m.id, label: m.label, nodeModel: m.nodeModel, cluster: m.cluster, group: m.group, ...m.cats })),
    productionRows,
    nonProductionTotal,
    unlinkedProductionCost: unlinked,
    trend,
    comparisons: {
      yesterday: toCompare(yest),
      previousDay: toCompare(prev),
      sameDayLastWeek: toCompare(lastWeek),
      MoM,
      YoY,
    },
    rentAnomalies,
    notes,
    categoryOrder: ['maintenance', 'fault', 'qa', 'production', 'idle'],
  };
}

/* ================================================================== */
/* P28 客户分析                                                        */
/* ================================================================== */

export interface CustomerAnalyticsRow {
  customerId: string;
  code: string;
  name: string;
  type: string;
  status: string;
  demandPeak: Vec | null;
  demandDetail: Array<{ demandId: string; mode: string; status: string; requested: Vec; evaluated: Vec | null; startIso: string; endIso: string; note?: string }>;
  guaranteedNow: Vec;
  reservedTotal: Vec;
  reservations: Array<{ id: string; guaranteed: Vec; startIso: string; endIso: string; status: string; productLineId: string; note?: string }>;
  actualThroughputIn: number | null;
  actualThroughputOut: number | null;
  processed: number;
  input: number;
  hit: number;
  output: number;
  hitRate: number | null;
  usageRateIn: number | null;
  usageRateOut: number | null;
  excessTokens: number;
  excessThroughputIn: number | null;
  excessThroughputOut: number | null;
  quality: { successRate: number | null; timeoutRate: number | null; requests: number; ttftAvgMs: number | null; tpotAvgMs: number | null; sampleNote: string };
  riskDurationSec: number;
  riskWindows: Array<{ startIso: string; endIso: string; productLineId: string; gap: Vec }>;
  realtimeRiskNote: string;
  usageMissing: boolean;
  usageMissingReason: string;
  coverageNote: string;
}

export interface RiskUnionEntry {
  startIso: string;
  endIso: string;
  productLineId: string;
  gap: Vec;
  customerIds: string[];
}

export function customerRiskUnion(state: V4State, startIso: string, endIso: string): { entries: RiskUnionEntry[]; merged: Array<{ startIso: string; endIso: string; seconds: number; productLineIds: string[]; customerIds: string[]; maxGap: Vec }> } {
  const entries: RiskUnionEntry[] = [];
  state.productLines.forEach((pl) => {
    const wins = productLineLedger(state, pl.id, startIso, endIso);
    wins.filter((w) => !vIsZero(w.gap)).forEach((w) => {
      entries.push({
        startIso: w.startIso,
        endIso: w.endIso,
        productLineId: pl.id,
        gap: cloneVec(w.gap),
        customerIds: w.customers.map((c) => c.customerId),
      });
    });
  });
  // 多个事件交叠时间取并集
  const sorted = entries.map((e) => ({ ...e, s: parseTime(e.startIso), e: parseTime(e.endIso) })).sort((a, b) => a.s - b.s);
  const merged: Array<{ startIso: string; endIso: string; seconds: number; productLineIds: string[]; customerIds: string[]; maxGap: Vec }> = [];
  sorted.forEach((item) => {
    const last = merged[merged.length - 1];
    if (last && item.s <= parseTime(last.endIso)) {
      const lastEnd = parseTime(last.endIso);
      const newEnd = Math.max(lastEnd, item.e);
      last.endIso = toBeijingIso(newEnd);
      last.seconds = Math.max(0, (newEnd - parseTime(last.startIso)) / 1000);
      if (!last.productLineIds.includes(item.productLineId)) last.productLineIds.push(item.productLineId);
      item.customerIds.forEach((c) => { if (!last.customerIds.includes(c)) last.customerIds.push(c); });
      last.maxGap = { in: Math.max(last.maxGap.in, item.gap.in), out: Math.max(last.maxGap.out, item.gap.out) };
    } else {
      merged.push({
        startIso: item.startIso,
        endIso: item.endIso,
        seconds: Math.max(0, (item.e - item.s) / 1000),
        productLineIds: [item.productLineId],
        customerIds: [...item.customerIds],
        maxGap: cloneVec(item.gap),
      });
    }
  });
  return { entries, merged };
}

export function customerAnalytics(state: V4State, kind: AnalyticsRangeKind = 'day', custom?: { startIso?: string; endIso?: string }, filter?: AnalyticsFilter): {
  window: AnalyticsWindow;
  rows: CustomerAnalyticsRow[];
  riskUnion: ReturnType<typeof customerRiskUnion>;
  affectedCustomers: Array<{ customerId: string; name: string; riskDurationSec: number; activeReservation: boolean }>;
  notes: string[];
  comparisonNote: string;
  coverage: string;
  gatewayPriorityNote: string;
  historyCustomerNote: string;
} {
  const window = resolveAnalyticsWindow(state, kind, custom);
  const windowSec = Math.max(1, (parseTime(window.endIso) - parseTime(window.startIso)) / 1000);
  const usageRecs = usageRecordsInWindow(state, window.startIso, window.endIso, window.includeCurrentHour);
  const reqs = state.requests.filter((r) => {
    const t = parseTime(r.createdAt);
    return t >= parseTime(window.startIso) && t < parseTime(window.endIso);
  });
  // 当前/未来窗口包含时钟所在时刻：风险时窗延伸至当日结束，以反映仍在持续的有效台账缺口（如故障未恢复）
  const riskEndMs = parseTime(window.endIso) >= parseTime(state.clock) ? Math.max(parseTime(window.endIso), dayEndMs(state.clock)) : parseTime(window.endIso);
  const risk = customerRiskUnion(state, window.startIso, toBeijingIso(riskEndMs));
  const rows: CustomerAnalyticsRow[] = state.customers
    .filter((c) => !filter?.customerId || c.id === filter.customerId)
    .filter((c) => !filter?.productLineId || state.demands.some((d) => d.customerId === c.id && d.productLineId === filter.productLineId) || state.reservations.some((r) => r.customerId === c.id && r.productLineId === filter.productLineId) || usageRecs.some((u) => u.customerId === c.id && u.productLineId === filter.productLineId))
    .map((c) => {
      const demands = state.demands.filter((d) => d.customerId === c.id && (!filter?.productLineId || d.productLineId === filter.productLineId));
      let peak: Vec | null = null;
      demands.forEach((d) => {
        const v = d.evaluated || d.requested;
        if (!v) return;
        if (!peak || v.in + v.out > peak.in + peak.out) peak = cloneVec(v);
      });
      const reservations = state.reservations.filter((r) => r.customerId === c.id && r.status !== '已取消');
      const activeNow = reservations.filter((r) => r.status !== '已释放' && parseTime(r.startIso) <= parseTime(state.clock) && parseTime(state.clock) < parseTime(r.endIso));
      const guaranteedNow = activeNow.reduce((acc, r) => vAdd(acc, r.guaranteed), ZERO_VEC);
      const reservedTotal = reservations.filter((r) => r.status !== '已释放').reduce((acc, r) => vAdd(acc, r.guaranteed), ZERO_VEC);
      const cRecs = usageRecs.filter((u) => u.customerId === c.id && (!filter?.productLineId || u.productLineId === filter.productLineId));
      const cAgg = aggRecords(cRecs);
      const hasUsage = cRecs.length > 0;
      const actualIn = hasUsage ? cAgg.input / windowSec : null;
      const actualOut = hasUsage ? cAgg.output / windowSec : null;
      // 保障使用率：min(actual, guaranteed) 按时长累计 / 保障额时间积分
      // 同一客户同一时间桶可能有多条产线记录：先按桶聚合实际吞吐，再与保障额比对一次，避免重复计保障时间
      let usageRateIn: number | null = null;
      let usageRateOut: number | null = null;
      let excessTokens = 0;
      let excessIn: number | null = null;
      let excessOut: number | null = null;
      if (hasUsage && reservations.length > 0) {
        const bucketAgg = new Map<string, { bs: number; be: number; input: number; output: number; sec: number }>();
        cRecs.forEach((u) => {
          const bs = parseTime(u.bucketStart);
          const be = parseTime(u.bucketEnd);
          const key = u.bucketStart;
          const cur = bucketAgg.get(key) || { bs, be, input: 0, output: 0, sec: Math.max(1, (be - bs) / 1000) };
          cur.input += u.input || 0;
          cur.output += u.output || 0;
          bucketAgg.set(key, cur);
        });
        let guarInSec = 0;
        let guarOutSec = 0;
        let usedInSec = 0;
        let usedOutSec = 0;
        let excessInSec = 0;
        let excessOutSec = 0;
        bucketAgg.forEach((b) => {
          const G = reservations
            .filter((r) => r.status !== '已释放' && r.status !== '已取消' && parseTime(r.startIso) <= b.bs && b.bs < parseTime(r.endIso))
            .reduce((acc, r) => vAdd(acc, r.guaranteed), ZERO_VEC);
          if (G.in === 0 && G.out === 0) return;
          const actualBucketIn = b.input / b.sec;
          const actualBucketOut = b.output / b.sec;
          guarInSec += G.in * b.sec;
          guarOutSec += G.out * b.sec;
          usedInSec += Math.min(actualBucketIn, G.in) * b.sec;
          usedOutSec += Math.min(actualBucketOut, G.out) * b.sec;
          excessInSec += Math.max(actualBucketIn - G.in, 0) * b.sec;
          excessOutSec += Math.max(actualBucketOut - G.out, 0) * b.sec;
        });
        if (guarInSec > 0) usageRateIn = usedInSec / guarInSec;
        if (guarOutSec > 0) usageRateOut = usedOutSec / guarOutSec;
        excessTokens = Math.round(excessInSec + excessOutSec);
        const winSec = Math.max(1, (parseTime(window.endIso) - parseTime(window.startIso)) / 1000);
        if (guarInSec > 0) excessIn = excessInSec / winSec;
        if (guarOutSec > 0) excessOut = excessOutSec / winSec;
      }
      const cReqs = reqs.filter((r) => r.customerId === c.id);
      let quality: CustomerAnalyticsRow['quality'];
      if (cReqs.length > 0) {
        const sm = successFromRequests(cReqs);
        const ttfts = cReqs.filter((r) => r.ttftMs != null).map((r) => r.ttftMs as number);
        const tpots = cReqs.filter((r) => r.output >= 2 && r.tpotMs != null).map((r) => r.tpotMs as number);
        quality = {
          successRate: sm.successRate,
          timeoutRate: sm.timeoutRate,
          requests: cReqs.length,
          ttftAvgMs: ttfts.length ? ttfts.reduce((a, b) => a + b, 0) / ttfts.length : null,
          tpotAvgMs: tpots.length ? tpots.reduce((a, b) => a + b, 0) / tpots.length : null,
          sampleNote: `逐请求样本 ${cReqs.length} 条；成功率分母 = 已受理且结束请求`,
        };
      } else if (hasUsage && cAgg.success + cAgg.failed > 0) {
        const sm = successFromUsage(cAgg, cRecs.length);
        let wTtft = 0;
        let swTtft = 0;
        let wTpot = 0;
        let swTpot = 0;
        cRecs.forEach((u) => {
          const n = u.requests || 0;
          if (u.ttftAvgMs != null && n > 0) { wTtft += u.ttftAvgMs * n; swTtft += n; }
          if (u.tpotAvgMs != null && (u.output || 0) > 0) { wTpot += u.tpotAvgMs * (u.output || 0); swTpot += u.output || 0; }
        });
        quality = {
          successRate: sm.successRate,
          timeoutRate: sm.timeoutRate,
          requests: cAgg.requests,
          ttftAvgMs: swTtft > 0 ? wTtft / swTtft : null,
          tpotAvgMs: swTpot > 0 ? wTpot / swTpot : null,
          sampleNote: `用量桶 ${cRecs.length} 条；TTFT/TPOT 为桶内加权均值（无逐请求分位样本）`,
        };
      } else {
        quality = { successRate: null, timeoutRate: null, requests: 0, ttftAvgMs: null, tpotAvgMs: null, sampleNote: '无请求/无样本，质量指标为空' };
      }
      const custRiskWindows = risk.entries.filter((e) => e.customerIds.includes(c.id) && (!filter?.productLineId || e.productLineId === filter.productLineId));
      // 逐客户风险时长同样按事件并集（多个产品线/事件交叠不重复计）
      const sortedRisk = custRiskWindows.map((w) => ({ s: parseTime(w.startIso), e: parseTime(w.endIso) })).sort((a, b) => a.s - b.s);
      let riskDurationSec = 0;
      let curS: number | null = null;
      let curE: number | null = null;
      sortedRisk.forEach((w) => {
        if (curS == null || curE == null) { curS = w.s; curE = w.e; return; }
        if (w.s <= curE) { curE = Math.max(curE, w.e); } else { riskDurationSec += Math.max(0, (curE - curS) / 1000); curS = w.s; curE = w.e; }
      });
      if (curS != null && curE != null) riskDurationSec += Math.max(0, (curE - curS) / 1000);
      const coverageNote = hasUsage
        ? `用量桶 ${cRecs.length} 条（覆盖今日小时桶）`
        : '窗口内无客户级用量明细（历史日仅工厂汇总，不回填）';
      return {
        customerId: c.id,
        code: c.code,
        name: c.name,
        type: c.type,
        status: c.status,
        demandPeak: peak,
        demandDetail: demands.map((d) => ({
          demandId: d.id,
          mode: d.mode,
          status: d.status,
          requested: cloneVec(d.requested),
          evaluated: d.evaluated ? cloneVec(d.evaluated) : null,
          startIso: d.startIso,
          endIso: d.endIso,
          note: d.note,
        })),
        guaranteedNow,
        reservedTotal,
        reservations: reservations.map((r) => ({
          id: r.id,
          guaranteed: cloneVec(r.guaranteed),
          startIso: r.startIso,
          endIso: r.endIso,
          status: r.status,
          productLineId: r.productLineId,
          note: r.note,
        })),
        actualThroughputIn: actualIn,
        actualThroughputOut: actualOut,
        processed: hasUsage ? cAgg.processed : 0,
        input: hasUsage ? cAgg.input : 0,
        hit: hasUsage ? cAgg.hit : 0,
        output: hasUsage ? cAgg.output : 0,
        hitRate: hasUsage && cAgg.input > 0 ? cAgg.hit / cAgg.input : null,
        usageRateIn,
        usageRateOut,
        excessTokens,
        excessThroughputIn: excessIn,
        excessThroughputOut: excessOut,
        quality,
        riskDurationSec,
        riskWindows: custRiskWindows.map((w) => ({ startIso: w.startIso, endIso: w.endIso, productLineId: w.productLineId, gap: cloneVec(w.gap) })),
        realtimeRiskNote: '实时可持续产能 R 待评估；实时风险缺口与有效台账缺口分列，禁止以未知作零推导',
        usageMissing: !hasUsage,
        usageMissingReason: !hasUsage ? '窗口内无该客户用量桶（历史日仅工厂级汇总，客户级缺测）' : '',
        coverageNote,
      };
    });

  const affectedCustomers = rows
    .filter((r) => r.riskDurationSec > 0)
    .map((r) => ({ customerId: r.customerId, name: r.name, riskDurationSec: r.riskDurationSec, activeReservation: r.guaranteedNow.in > 0 || r.guaranteedNow.out > 0 }))
    .sort((a, b) => b.riskDurationSec - a.riskDurationSec);

  const notes: string[] = [];
  notes.push('首期不推断调度优先级或商业 SLA 履约；基础网关无运行时客户优先调度，确认保障仅标注“已预留，网关未启用客户优先调度”');
  notes.push('客户不分摊租金、不展示销售金额；已确认预留、实际使用与运行风险并列展示');
  notes.push('保障使用率 = Σ min(实际吞吐, 保障额) × 时长 ÷ Σ 保障额 × 时长；超额流量单列');
  notes.push('保障风险时长按已保障超过有效产能的时段并集统计；受影响客户列表不等于逐客户违约结论');
  notes.push('实时可持续产能 R 待评估：实时风险缺口单列，禁止用未知作零推导');
  return {
    window,
    rows,
    riskUnion: risk,
    affectedCustomers,
    notes,
    comparisonNote: '跨客户/跨产品线比较提示：客户流量、时段与负载场景不同，仅同口径可比',
    coverage: `用量桶 ${usageRecs.length} 条；逐请求样本 ${reqs.length} 条`,
    gatewayPriorityNote: '已预留，网关未启用客户优先调度（首期基础网关不做运行时客户优先或抢占）',
    historyCustomerNote: '历史 30 天仅有工厂级日汇总；客户级处理量/质量覆盖今日用量桶与请求样本',
  };
}

/* ================================================================== */
/* 选择器与动作                                                         */
/* ================================================================== */

export const opsSelectors = {
  alerts: (s: V4State) => s.alerts,
  alertRules: (s: V4State) => s.alertRules,
  activeAlerts: (s: V4State) => s.alerts.filter((a) => a.status === '待确认' || a.status === '处理中'),
  currentAlerts: (s: V4State) => s.alerts.filter((a) => a.status !== '已关闭'),
  historyAlerts: (s: V4State) => s.alerts.filter((a) => a.status === '已关闭'),
  alertById: (s: V4State, id: string) => s.alerts.find((a) => a.id === id) || null,
  ruleById: (s: V4State, id: string) => s.alertRules.find((r) => r.id === id) || null,
  activeFaults: (s: V4State) => s.faults.filter((f) => f.status === 'active'),
  monitorSamples: (s: V4State) => s.monitorSamples,
  riskItems: (s: V4State) => riskItems(s),
  todoItems: (s: V4State) => todoItems(s),
  // 监控
  resolveMonitorWindow,
  monitorCoverage,
  cardMonitorRows,
  nodeMonitorRows,
  deviceDetail,
  faultTimeline,
  monitorKpis,
  clusterMonitorRows,
  lineMonitorRows,
  lineEvents,
  productLineMonitorRows,
  productLineMonitorDetail,
  gatewayMonitorData,
  // 告警扩展
  evaluateRuleState,
  alertMetricStatus,
  alertDurationSec,
  alertStatusOrder,
  // 分析
  resolveAnalyticsWindow,
  usageRecordsInWindow,
  capacityIntegral,
  analyticsCostSummary,
  productionAnalytics,
  productionTrendBuckets,
  productionDimensionRows,
  supplyDemandRows,
  efficiencyAnalytics,
  qualityAnalytics,
  costAnalytics,
  customerAnalytics,
  customerRiskUnion,
};

function validateRulePayload(payload: Partial<AlertRule>): void {
  if (!payload.name || !payload.name.trim()) throw new Error('规则名称必填');
  if (!payload.metric || !payload.metric.trim()) throw new Error('指标必填');
  if (!payload.condition || !payload.condition.trim()) throw new Error('比较条件必填');
  if (payload.durationSec != null && payload.durationSec < 0) throw new Error('持续时间不能为负');
  const levels: AlertLevel[] = ['紧急', '严重', '警告', '提示'];
  if (!payload.level || !levels.includes(payload.level)) throw new Error('等级必须为 紧急/严重/警告/提示');
}

export const opsActions = {
  /** 领取告警：待确认 → 处理中。 */
  ackAlert(alertId: string): Alert {
    return tx(
      (draft) => {
        const a = draft.alerts.find((x) => x.id === alertId);
        if (!a) throw new Error(`告警不存在：${alertId}`);
        if (a.status !== '待确认') throw new Error(`当前状态不可领取：${a.status}`);
        const actor = currentActor(draft, getRole());
        a.status = '处理中';
        a.assignee = actor.name;
        a.timeline.push({ at: draft.clock, actor: actor.name, action: '领取', note: '开始处置' });
        return a;
      },
      {
        action: '领取告警',
        objectType: 'alert',
        objectId: alertId,
        objectName: alertId,
        before: '待确认',
        after: '处理中',
        dedupeKey: `ack-${alertId}`,
      },
    );
  },

  /** 关闭告警：恢复前不允许关闭；必须记录处置原因。 */
  closeAlert(alertId: string, reason: string): Alert {
    return tx(
      (draft) => {
        const a = draft.alerts.find((x) => x.id === alertId);
        if (!a) throw new Error(`告警不存在：${alertId}`);
        if (a.status === '已关闭') throw new Error('告警已关闭，不能重复关闭');
        if (a.status !== '已恢复') throw new Error('告警尚未恢复，不能以关闭隐藏异常');
        const trimmed = (reason || '').trim();
        if (!trimmed) throw new Error('关闭告警必须填写处置结论/原因');
        const actor = currentActor(draft, getRole());
        a.status = '已关闭';
        a.closedAt = draft.clock;
        a.resolution = trimmed;
        a.assignee = a.assignee || actor.name;
        a.timeline.push({ at: draft.clock, actor: actor.name, action: '关闭', note: trimmed });
        return a;
      },
      {
        action: '关闭告警',
        objectType: 'alert',
        objectId: alertId,
        objectName: alertId,
        reason,
        before: '已恢复',
        after: '已关闭',
        dedupeKey: `close-${alertId}`,
      },
    );
  },

  /** 启停告警规则。 */
  toggleAlertRule(ruleId: string, enabled: boolean): AlertRule {
    return tx(
      (draft) => {
        const rule = draft.alertRules.find((r) => r.id === ruleId);
        if (!rule) throw new Error(`告警规则不存在：${ruleId}`);
        if (rule.enabled === enabled) return rule;
        rule.enabled = enabled;
        rule.updatedAt = draft.clock;
        return rule;
      },
      { action: enabled ? '启用告警规则' : '停用告警规则', objectType: 'alertRule', objectId: ruleId, objectName: ruleId },
    );
  },

  /** 新建自定义告警规则（规则本身不执行重启/扩容）。 */
  createAlertRule(payload: {
    name: string;
    scope: string;
    objectType: string;
    metric: string;
    unit?: string;
    window?: string;
    condition: string;
    durationSec?: number;
    recoverCondition?: string;
    level: AlertLevel;
    enabled?: boolean;
  }): AlertRule {
    validateRulePayload(payload);
    return tx(
      (draft) => {
        const id = `RC-${String(draft.alertRules.length + 1).padStart(2, '0')}`;
        if (draft.alertRules.some((r) => r.id === id)) throw new Error('规则编号冲突，请重试');
        const rule: AlertRule = {
          id,
          name: payload.name.trim(),
          scope: payload.scope || '自定义',
          objectType: payload.objectType || 'productLine',
          metric: payload.metric.trim(),
          unit: payload.unit,
          window: payload.window,
          condition: payload.condition.trim(),
          durationSec: payload.durationSec ?? 0,
          recoverCondition: payload.recoverCondition,
          level: payload.level,
          enabled: payload.enabled ?? true,
          builtin: false,
          createdAt: draft.clock,
          updatedAt: draft.clock,
        };
        draft.alertRules.push(rule);
        return rule;
      },
      {
        action: '新建告警规则',
        objectType: 'alertRule',
        objectId: payload.metric,
        objectName: payload.name,
        after: `规则 ${payload.metric} ${payload.condition}（${payload.level}）`,
        dedupeKey: `rule-${payload.name}-${payload.metric}`,
      },
    );
  },

  /** 修改规则字段（启停、恢复条件、等级等）。 */
  updateAlertRule(ruleId: string, patch: Partial<Pick<AlertRule, 'name' | 'scope' | 'metric' | 'unit' | 'window' | 'condition' | 'durationSec' | 'recoverCondition' | 'level' | 'enabled'>>): AlertRule {
    return tx(
      (draft) => {
        const rule = draft.alertRules.find((r) => r.id === ruleId);
        if (!rule) throw new Error(`告警规则不存在：${ruleId}`);
        if (patch.level && !['紧急', '严重', '警告', '提示'].includes(patch.level)) throw new Error('无效等级');
        if (patch.durationSec != null && patch.durationSec < 0) throw new Error('持续时间不能为负');
        const before = `${rule.condition} / ${rule.level} / ${rule.enabled ? '开启' : '关闭'}`;
        Object.assign(rule, patch);
        rule.updatedAt = draft.clock;
        return rule;
      },
      { action: '修改告警规则', objectType: 'alertRule', objectId: ruleId, objectName: ruleId, after: '规则已更新' },
    );
  },

  /** 按启用规则评估当前指标：合并/创建告警，满足恢复条件且证据完整时自动恢复；缺测不清除告警。 */
  evaluateAlerts(): { created: number; recovered: number; missing: number; evaluated: number } {
    return tx(
      (draft) => {
        let created = 0;
        let recovered = 0;
        let missing = 0;
        let evaluated = 0;
        const prevClock = (draft.ext as Record<string, unknown>).opsLastEvalClock;
        draft.alertRules.filter((r) => r.enabled).forEach((rule) => {
          const ev = evaluateRuleState(draft, rule);
          evaluated += 1;
          if (ev.missing) missing += 1;
          if (ev.triggered) {
            const existingOpen = draft.alerts.find((a) => a.ruleId === rule.id && a.status !== '已关闭' && a.recoveredAt == null);
            ev.objects.filter((o) => o.triggered).forEach((o) => {
              if (!existingOpen || existingOpen.objectId !== o.objectId) {
                const before = draft.alerts.length;
                const plId = o.objectType === 'productLine' ? o.objectId : undefined;
                pushMergedAlert(draft, {
                  ruleId: rule.id,
                  level: rule.level,
                  title: `${rule.name}（${o.name}）`,
                  objectType: o.objectType as Alert['objectType'],
                  objectId: o.objectId,
                  objectName: o.name,
                  productLineId: plId,
                  impactCustomers: plId ? activeCustomersForProductLine(draft, plId, draft.clock) : [],
                  impact: o.observed,
                  note: `${rule.metric} ${rule.condition}；观测：${o.observed}`,
                });
                if (draft.alerts.length > before) created += 1;
              }
            });
          }
          // 自动恢复：仅当恢复条件满足且证据完整（未缺测）；缺测时绝不以零值清除告警
          if (!ev.missing) {
            draft.alerts.forEach((a) => {
              if (a.ruleId !== rule.id || a.status === '已关闭' || a.recoveredAt != null) return;
              const stillTriggered = ev.objects.some((o) => o.triggered && o.objectId === a.objectId);
              if (stillTriggered || !ev.autoRecoverSatisfied) return;
              const hasActiveFault = draft.faults.some((f) => {
                if (f.status !== 'active') return false;
                if (rule.id === 'R-CARD-FAULT') return f.targetType === 'card' && f.targetId === a.objectId;
                if (rule.id === 'R-NODE-OFFLINE') return f.targetType === 'node' && f.targetId === a.objectId;
                if (rule.id === 'R-INST-ABN') return f.targetType === 'line' && f.targetId === a.objectId;
                return false;
              });
              if (hasActiveFault) return;
              a.status = '已恢复';
              a.recoveredAt = draft.clock;
              a.timeline.push({ at: draft.clock, action: '恢复', note: `满足恢复条件：${rule.recoverCondition || '指标恢复'}（证据完整，未领取也可自动恢复）` });
              recovered += 1;
            });
          }
        });
        (draft.ext as Record<string, unknown>).opsLastEvalClock = draft.clock;
        void prevClock;
        return { created, recovered, missing, evaluated };
      },
      { action: '评估告警规则', objectType: 'alertRule', objectId: 'ALL', objectName: '全部启用规则', after: '按当前指标评估规则并处理合并/自动恢复', dedupeKey: `eval-${draftClockKey()}` },
    );
  },

  /** 演示：注入 L02 整线故障（等价 store.injectFault('L02')）。 */
  injectL02Fault: () => injectFault('L02'),
  /** 演示：恢复 L02 故障（等价 store.recoverFault('L02')）。 */
  recoverL02Fault: () => recoverFault('L02'),

  /** 单卡故障模拟：故障归原卡，联动节点/产线降级与实例异常，按规则+对象合并告警。 */
  injectCardFault(cardId: string, reason?: string): { alert: Alert; fault: FaultRecord } {
    return tx(
      (draft) => {
        const card = draft.cards.find((c) => c.id === cardId);
        if (!card) throw new Error(`加速卡不存在：${cardId}`);
        const existing = draft.faults.find((f) => f.status === 'active' && f.targetType === 'card' && f.targetId === cardId);
        if (existing) throw new Error(`该卡已有活动故障：${existing.id}`);
        const node = draft.nodes.find((n) => n.id === card.nodeId);
        if (!node) throw new Error(`卡所属节点不存在：${card.nodeId}`);
        if (!node.cardIds.includes(cardId)) throw new Error(`卡 ${cardId} 已不在节点 ${node.code} 槽位中（原卡历史不可重复注入）`);
        const line = lineOfNode(draft, node.id, draft.clock);
        const fault: FaultRecord = {
          id: nextFaultId(draft),
          targetType: 'card',
          targetId: cardId,
          startedAt: draft.clock,
          recoveredAt: null,
          status: 'active',
          reason: reason || '演示故障注入：单卡硬件故障（按配方最小完整单元判断整机资格）',
          impact: `影响节点 ${node.code} 对应实例；故障归原卡 ${cardId}`,
        };
        draft.faults.push(fault);
        card.health = '故障';
        card.status = '故障';
        card.faultSince = draft.clock;
        node.health = '故障';
        const alert = pushMergedAlert(draft, {
          ruleId: 'R-CARD-FAULT',
          level: '严重',
          title: `单卡故障 ${node.code} · 槽位 ${card.slot}`,
          objectType: 'card',
          objectId: cardId,
          objectName: `${node.code} · 槽位 ${card.slot}`,
          productLineId: line?.productLineId || undefined,
          impactCustomers: activeCustomersForProductLine(draft, line?.productLineId || undefined, draft.clock),
          impact: `节点 ${node.code} 最小完整 8 卡单元不可用；原卡历史保留，可按配方判断整机资格`,
          note: fault.reason,
        });
        refreshLineHealth(draft, line?.id);
        return { alert, fault };
      },
      {
        action: '模拟单卡故障',
        objectType: 'card',
        objectId: cardId,
        objectName: cardId,
        reason: reason || '演示：单卡故障',
        after: `故障归原卡 ${cardId}；节点/实例降级并生成告警`,
        dedupeKey: `card-fault-${cardId}`,
      },
    );
  },

  /** 换卡：原卡保留历史并移出槽位，同槽位登记替换卡；恢复节点与告警（恢复条件：换卡或复检通过）。 */
  replaceCard(cardId: string, note?: string): { card: Card; recoveredAlerts: string[] } {
    return tx(
      (draft) => {
        const oldCard = draft.cards.find((c) => c.id === cardId);
        if (!oldCard) throw new Error(`加速卡不存在：${cardId}`);
        const node = draft.nodes.find((n) => n.id === oldCard.nodeId);
        if (!node) throw new Error(`卡所属节点不存在：${oldCard.nodeId}`);
        if (!node.cardIds.includes(cardId)) throw new Error('该卡已更换/移出槽位，原卡历史不可改写');
        const activeFaults = draft.faults.filter((f) => f.status === 'active' && f.targetType === 'card' && f.targetId === cardId);
        const line = lineOfNode(draft, node.id, draft.clock);
        draft.faults.forEach((f) => {
          if (f.status === 'active' && f.targetType === 'card' && f.targetId === cardId) {
            f.status = 'recovered';
            f.recoveredAt = draft.clock;
            f.recoveredBy = currentActor(draft, getRole()).name;
          }
        });
        // 原卡保留历史
        oldCard.health = '故障';
        oldCard.status = '故障';
        oldCard.note = `${oldCard.note ? oldCard.note + '；' : ''}已于 ${draft.clock} 换卡，原卡历史保留`;
        const slotIdx = node.cardIds.indexOf(cardId);
        const newId = `${cardId}-R${draft.cards.filter((c) => c.replacedFrom === cardId).length + 1}`;
        const newNodeOccupied = node.usage === '已占用';
        const newCard: Card = {
          id: newId,
          assetId: `${oldCard.assetId || oldCard.id}-R`,
          nodeId: node.id,
          slot: oldCard.slot,
          model: oldCard.model,
          memoryGb: oldCard.memoryGb,
          health: '健康',
          status: newNodeOccupied ? '生产中' : '空闲',
          replacedFrom: oldCard.id,
          note: note || `替换原卡 ${oldCard.id}（换卡不重复收租）`,
        };
        draft.cards.push(newCard);
        node.cardIds[slotIdx] = newId;
        draft.instances.forEach((inst) => {
          const idx = inst.cardIds.indexOf(cardId);
          if (idx >= 0) inst.cardIds[idx] = newId;
        });
        const recoveredAlerts: string[] = [];
        recoverMatchingAlerts(draft, (a) => a.ruleId === 'R-CARD-FAULT' && a.objectId === cardId, '换卡完成并通过复检，告警自动恢复');
        draft.alerts.forEach((a) => {
          if (a.ruleId === 'R-CARD-FAULT' && a.objectId === cardId && a.status === '已恢复' && a.recoveredAt === draft.clock) recoveredAlerts.push(a.id);
        });
        void activeFaults;
        refreshLineHealth(draft, line?.id);
        return { card: newCard, recoveredAlerts };
      },
      {
        action: '换卡',
        objectType: 'card',
        objectId: cardId,
        objectName: cardId,
        reason: note || '换卡并复检通过；故障归原卡，原卡历史保留',
        after: `原卡 ${cardId} 保留历史并移出槽位；同槽位登记替换卡；相关告警自动恢复`,
        dedupeKey: `replace-card-${cardId}`,
      },
    );
  },

  /** 单卡复检通过（不换卡）：恢复原卡与节点/实例，自动恢复告警，保留故障记录时段。 */
  recheckCard(cardId: string, note?: string): { recoveredAlerts: string[] } {
    return tx(
      (draft) => {
        const card = draft.cards.find((c) => c.id === cardId);
        if (!card) throw new Error(`加速卡不存在：${cardId}`);
        const node = draft.nodes.find((n) => n.id === card.nodeId);
        const active = draft.faults.filter((f) => f.status === 'active' && f.targetType === 'card' && f.targetId === cardId);
        if (active.length === 0 && card.health === '健康') throw new Error('该卡当前无活动故障，无需复检');
        const line = node ? lineOfNode(draft, node.id, draft.clock) : undefined;
        draft.faults.forEach((f) => {
          if (f.status === 'active' && f.targetType === 'card' && f.targetId === cardId) {
            f.status = 'recovered';
            f.recoveredAt = draft.clock;
            f.recoveredBy = currentActor(draft, getRole()).name;
          }
        });
        card.health = '健康';
        card.status = node && node.usage === '已占用' ? '生产中' : '空闲';
        card.faultSince = undefined;
        recoverMatchingAlerts(draft, (a) => a.ruleId === 'R-CARD-FAULT' && a.objectId === cardId, note || '单卡复检通过，告警自动恢复');
        const recoveredAlerts: string[] = [];
        draft.alerts.forEach((a) => {
          if (a.ruleId === 'R-CARD-FAULT' && a.objectId === cardId && a.status === '已恢复' && a.recoveredAt === draft.clock) recoveredAlerts.push(a.id);
        });
        refreshLineHealth(draft, line?.id);
        return { recoveredAlerts };
      },
      { action: '单卡复检', objectType: 'card', objectId: cardId, objectName: cardId, reason: note || '复检通过', after: '单卡恢复健康，告警自动恢复', dedupeKey: `recheck-card-${cardId}` },
    );
  },

  /** 节点故障模拟（联动产线降级与实例异常）。 */
  injectNodeFault(nodeId: string, reason?: string): { alert: Alert; fault: FaultRecord } {
    return tx(
      (draft) => {
        const node = draft.nodes.find((n) => n.id === nodeId || n.code === nodeId);
        if (!node) throw new Error(`节点不存在：${nodeId}`);
        const existing = draft.faults.find((f) => f.status === 'active' && f.targetType === 'node' && f.targetId === node.id);
        if (existing) throw new Error(`该节点已有活动故障：${existing.id}`);
        const line = lineOfNode(draft, node.id, draft.clock);
        const fault: FaultRecord = {
          id: nextFaultId(draft),
          targetType: 'node',
          targetId: node.id,
          startedAt: draft.clock,
          recoveredAt: null,
          status: 'active',
          reason: reason || '演示故障注入：节点失联/心跳过期',
          impact: `影响节点 ${node.code} 上实例与所在生产线`,
        };
        draft.faults.push(fault);
        node.health = '故障';
        const alert = pushMergedAlert(draft, {
          ruleId: 'R-NODE-OFFLINE',
          level: '紧急',
          title: `节点 ${node.code} 失联`,
          objectType: 'node',
          objectId: node.id,
          objectName: node.code,
          productLineId: line?.productLineId || undefined,
          impactCustomers: activeCustomersForProductLine(draft, line?.productLineId || undefined, draft.clock),
          impact: `节点 ${node.code} 心跳过期 > 2 分钟；相关实例不可用`,
          note: fault.reason,
        });
        refreshLineHealth(draft, line?.id);
        return { alert, fault };
      },
      { action: '模拟节点故障', objectType: 'node', objectId: nodeId, objectName: nodeId, reason: reason || '演示：节点失联', after: '节点故障并生成告警', dedupeKey: `node-fault-${nodeId}` },
    );
  },

  /** 节点恢复（复检通过）：自动恢复告警，保留故障时段。 */
  recoverNodeFault(nodeId: string, note?: string): { recoveredAlerts: string[] } {
    return tx(
      (draft) => {
        const node = draft.nodes.find((n) => n.id === nodeId || n.code === nodeId);
        if (!node) throw new Error(`节点不存在：${nodeId}`);
        const active = draft.faults.filter((f) => f.status === 'active' && f.targetType === 'node' && f.targetId === node.id);
        if (active.length === 0) throw new Error('该节点无活动故障');
        const line = lineOfNode(draft, node.id, draft.clock);
        draft.faults.forEach((f) => {
          if (f.status === 'active' && f.targetType === 'node' && f.targetId === node.id) {
            f.status = 'recovered';
            f.recoveredAt = draft.clock;
            f.recoveredBy = currentActor(draft, getRole()).name;
          }
        });
        node.health = '健康';
        recoverMatchingAlerts(draft, (a) => a.ruleId === 'R-NODE-OFFLINE' && a.objectId === node.id, note || '节点心跳恢复且健康复检通过，告警自动恢复');
        const recoveredAlerts: string[] = [];
        draft.alerts.forEach((a) => {
          if (a.ruleId === 'R-NODE-OFFLINE' && a.objectId === node.id && a.status === '已恢复' && a.recoveredAt === draft.clock) recoveredAlerts.push(a.id);
        });
        refreshLineHealth(draft, line?.id);
        return { recoveredAlerts };
      },
      { action: '节点恢复', objectType: 'node', objectId: nodeId, objectName: nodeId, reason: note || '复检通过', after: '节点恢复健康，相关告警自动恢复', dedupeKey: `recover-node-${nodeId}` },
    );
  },
};

function draftClockKey(): string {
  return String(getState().seq);
}

export const opsStubsNote = 'ops.ts 已由「监控分析与系统」Track 扩展：监控时间序列、告警规则/生命周期、分析聚合、成本分类/归属与单位成本。';
void dayEndMs;
void hourlyBuckets;
void faultActiveAt;
void dayEndMs;
void lineCapacityDetailAt;
void toBeijingIso;
void vSubClampZero;
void injectFault;
void recoverFault;
void getState;