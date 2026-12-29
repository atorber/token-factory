/**
 * V4 核心选择器（契约冻结）：
 * - 产能 / 有效产能 / 逐窗台账（04）
 * - 五类成本归集 / 小时成本速率 / 统一单位成本（05、06）
 * - 总览聚合（今日 / 昨日 / 近 7 日 / 近 30 日 / 自定义）
 * - 请求统计、风险与待办、全局搜索
 * 所有函数均为纯函数：(state, ...args) => result。
 */
import type {
  CostBreakdown,
  CostCategory,
  DailyHistoryStat,
  FaultRecord,
  LedgerCustomerRow,
  LedgerLineRow,
  LedgerWindow,
  Occupancy,
  OverviewRange,
  OverviewSummary,
  ProductionLine,
  Reservation,
  RequestStats,
  RiskItem,
  SearchResultItem,
  UnitCostSummary,
  UsageRecord,
  V4State,
  Vec,
} from './types';
import {
  addHours,
  beijingParts,
  dayEndMs,
  type TimeInput,
  dayStartMs,
  dateStrToDayStartMs,
  HOUR_MS,
  hourStartMs,
  parseTime,
  toBeijingIso,
} from './time';
import { NAV_GROUPS } from '../nav';
import { canAccessPage, ROLE_LABEL, type Role } from '../permissions';

/* ------------------------------------------------------------------ */
/* 向量工具                                                             */
/* ------------------------------------------------------------------ */

export const ZERO_VEC: Vec = { in: 0, out: 0 };

export function vAdd(a: Vec, b: Vec): Vec {
  return { in: a.in + b.in, out: a.out + b.out };
}

export function vSub(a: Vec, b: Vec): Vec {
  return { in: a.in - b.in, out: a.out - b.out };
}

export function vClampZero(a: Vec): Vec {
  return { in: Math.max(a.in, 0), out: Math.max(a.out, 0) };
}

export function vSubClampZero(a: Vec, b: Vec): Vec {
  return { in: Math.max(a.in - b.in, 0), out: Math.max(a.out - b.out, 0) };
}

export function vScale(a: Vec, n: number): Vec {
  return { in: a.in * n, out: a.out * n };
}

export function vIsZero(a: Vec): boolean {
  return a.in === 0 && a.out === 0;
}

/** 逐维 min(A, B)。 */
export function vMin(a: Vec, b: Vec): Vec {
  return { in: Math.min(a.in, b.in), out: Math.min(a.out, b.out) };
}

export function vMax(a: Vec, b: Vec): Vec {
  return { in: Math.max(a.in, b.in), out: Math.max(a.out, b.out) };
}

export function vEq(a: Vec, b: Vec): boolean {
  return a.in === b.in && a.out === b.out;
}

export function cloneVec(a: Vec): Vec {
  return { in: a.in, out: a.out };
}

/* ------------------------------------------------------------------ */
/* 通用对象查找                                                         */
/* ------------------------------------------------------------------ */

export function factoryDisplayName(state: V4State): string {
  return state.factory?.name || '尚未创建工厂';
}

/** 用户是否属于当前工厂/场景（fresh 未建厂时允许 factoryId=null，与系统域 inFactory 规则一致）。 */
export function userInFactory(state: V4State, user: { factoryId: string | null }): boolean {
  return user.factoryId === (state.factory?.id ?? null) || (state.scenario === 'fresh' && user.factoryId === null);
}

/** 当前演示角色对应的有效账号（同工厂/场景、status='正常' 且角色匹配）；无则返回 null。 */
export function findActiveAccount(state: V4State, role: Role): { id: string; name: string; account: string } | null {
  const u = state.users.find((x) => x.role === role && x.status === '正常' && userInFactory(state, x));
  if (!u) return null;
  return { id: u.id, name: u.name, account: u.account };
}

export function currentActor(state: V4State, role: Role): { id: string; name: string; account: string } {
  const active = findActiveAccount(state, role);
  if (active) return active;
  return { id: `ROLE-${role}`, name: ROLE_LABEL[role], account: role };
}

function findLine(state: V4State, lineId: string): ProductionLine | undefined {
  return state.productionLines.find((l) => l.id === lineId || l.code === lineId);
}

/* ------------------------------------------------------------------ */
/* 故障与占用                                                           */
/* ------------------------------------------------------------------ */

export function faultActiveAt(fault: FaultRecord, atMs: number): boolean {
  const start = parseTime(fault.startedAt);
  const end = fault.recoveredAt ? parseTime(fault.recoveredAt) : null;
  return start <= atMs && (end === null || atMs < end);
}

export function activeFaultsAt(state: V4State, atIso: TimeInput): FaultRecord[] {
  const at = parseTime(atIso);
  return state.faults.filter((f) => faultActiveAt(f, at));
}

export function activeOccupancyOfNode(state: V4State, nodeId: string, atMs: number): Occupancy | null {
  const occ = state.occupancies.find((o) => {
    if (o.nodeId !== nodeId) return false;
    const s = parseTime(o.startedAt);
    const e = o.endedAt ? parseTime(o.endedAt) : null;
    return s <= atMs && (e === null || atMs < e);
  });
  return occ || null;
}

/** 节点在指定时刻所属生产线 id（占用记录优先）。 */
export function nodeLineAt(state: V4State, nodeId: string, atMs: number): string | null {
  const occ = activeOccupancyOfNode(state, nodeId, atMs);
  if (occ) return occ.lineId;
  if (state.occupancies.length === 0) {
    const line = state.productionLines.find((l) => l.nodeIds.includes(nodeId) && l.status !== '已停产' && l.status !== '已归档');
    return line ? line.id : null;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 产能：标准 / 有效                                                     */
/* ------------------------------------------------------------------ */

export interface LineCapacityDetail {
  lineId: string;
  standard: Vec;
  effective: Vec;
  unit: Vec;
  scale: number;
  faulted: boolean;
  paused: boolean;
  affectedNodes: string[];
}

/**
 * 按时刻 t 解析生产线配方的生效标准基线（时间窗取值：effectiveFrom <= t 且点位未过期，取最新生效）。
 * - 与目标规模一致的实测点整组直接采用（整组值不再乘副本数）；
 * - 否则以单节点点位（或按节点数折算）线性外推；
 * - 无可用基线时回退到生产线建线时记录的 unitCapacity。
 */
export function lineBaselineAt(state: V4State, line: ProductionLine, atMs: number): { unit: Vec; exact: Vec | null; baselineId: string | null } {
  const candidates = state.qaBaselines
    .filter((b) => b.recipeVersionId === line.recipeVersionId && b.kind === 'standard' && parseTime(b.effectiveFrom) <= atMs)
    .filter((b) => b.points.some((p) => p.method !== '待评测' && parseTime(p.effectiveFrom) <= atMs && (!p.effectiveTo || parseTime(p.effectiveTo) > atMs)))
    .sort((a, b) => parseTime(b.effectiveFrom) - parseTime(a.effectiveFrom));
  const baseline = candidates[0];
  if (!baseline) return { unit: cloneVec(line.unitCapacity), exact: null, baselineId: null };
  const usable = baseline.points.filter(
    (p) => p.method !== '待评测' && parseTime(p.effectiveFrom) <= atMs && (!p.effectiveTo || parseTime(p.effectiveTo) > atMs),
  );
  const single = usable.find((p) => p.scaleNodes === 1);
  const exactPoint = line.scale > 1 ? usable.find((p) => p.scaleNodes === line.scale && p.method === '实测') : undefined;
  const base = single || usable[0];
  const unit = single ? cloneVec(single.throughput) : vScale(base.throughput, 1 / Math.max(1, base.scaleNodes));
  return { unit, exact: exactPoint ? cloneVec(exactPoint.throughput) : null, baselineId: baseline.id };
}

/** 节点上某生产线配方的最小完整单元：返回因卡故障损失的节点折算量（0=无损失，1=整机不可用）。 */
function nodeLossFraction(state: V4State, line: ProductionLine, nodeId: string, atMs: number, activeFaults: FaultRecord[]): number {
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) return 0;
  const deadCards = new Set<string>();
  activeFaults.forEach((f) => {
    if (f.targetType === 'card') {
      const card = state.cards.find((c) => c.id === f.targetId);
      if (card && card.nodeId === nodeId) deadCards.add(card.id);
    }
  });
  if (deadCards.size === 0) return 0;
  const recipe = state.recipes.find((r) => r.id === line.recipeVersionId);
  const cardsPerInstance = recipe ? recipe.instanceSpec.cardsPerNode : node.cards;
  const nodesPerInstance = recipe ? recipe.instanceSpec.nodesPerInstance : 1;
  // 多节点实例或整机实例：任一卡不可用则该整机不可用
  if (nodesPerInstance > 1 || cardsPerInstance >= node.cards || cardsPerInstance <= 0) return 1;
  const slots = Math.floor(node.cards / cardsPerInstance);
  const healthyCards = node.cards - deadCards.size;
  const alive = Math.min(slots, Math.floor(healthyCards / cardsPerInstance));
  return 1 - alive / slots;
}

/** 某条生产线的标准/有效产能（按时刻 t 的基线时间窗、故障、占用、验收状态计算）。 */
export function lineCapacityDetailAt(state: V4State, line: ProductionLine, atIso: TimeInput): LineCapacityDetail {
  const at = parseTime(atIso);
  const baseline = lineBaselineAt(state, line, at);
  const unit = baseline.unit;
  const scale = line.scale;
  const inactive = line.status === '已停产' || line.status === '已归档';
  const fullStandard = baseline.exact ?? vScale(unit, scale);
  const standard = inactive ? ZERO_VEC : fullStandard;
  const paused = line.status === '已暂停' || inactive;

  const activeFaults = activeFaultsAt(state, at);
  const lineActiveOccupants = new Set<string>(line.nodeIds);

  const loss = new Map<string, number>();
  const addLoss = (nodeId: string, v: number) => {
    if (v > (loss.get(nodeId) ?? 0)) loss.set(nodeId, v);
  };
  let lineFaulted = line.health === '故障';
  activeFaults.forEach((f) => {
    if (f.targetType === 'line' && f.targetId === line.id) {
      lineFaulted = true;
      lineActiveOccupants.forEach((n) => addLoss(n, 1));
    } else if (f.targetType === 'node') {
      if (line.nodeIds.includes(f.targetId)) addLoss(f.targetId, 1);
    } else if (f.targetType === 'card') {
      const card = state.cards.find((c) => c.id === f.targetId);
      if (card && line.nodeIds.includes(card.nodeId)) addLoss(card.nodeId, nodeLossFraction(state, line, card.nodeId, at, activeFaults));
    }
  });
  const totalLoss = Array.from(loss.values()).reduce((a, b) => a + b, 0);

  let effective = ZERO_VEC;
  if (line.status === '生产中' && !paused && !lineFaulted && loss.size === 0) {
    effective = fullStandard;
  } else if (line.status === '生产中' && !paused) {
    effective = vScale(unit, Math.max(scale - totalLoss, 0));
  }

  return {
    lineId: line.id,
    standard,
    effective,
    unit,
    scale,
    faulted: lineFaulted || loss.size > 0,
    paused,
    affectedNodes: Array.from(loss.keys()),
  };
}

export function bindingsAt(state: V4State, productLineId: string, atIso: TimeInput): Array<{ line: ProductionLine; binding: (typeof state.lineBindings)[number] }> {
  const at = parseTime(atIso);
  const rows: Array<{ line: ProductionLine; binding: (typeof state.lineBindings)[number] }> = [];
  state.lineBindings.forEach((b) => {
    if (b.productLineId !== productLineId) return;
    if (b.status !== 'active') return;
    const s = parseTime(b.effectiveFrom);
    const e = b.effectiveTo ? parseTime(b.effectiveTo) : null;
    if (s <= at && (e === null || at < e)) {
      const line = findLine(state, b.productionLineId);
      if (line) rows.push({ line, binding: b });
    }
  });
  if (rows.length === 0 && state.lineBindings.length === 0) {
    state.productionLines.forEach((line) => {
      if (line.productLineId === productLineId && line.status !== '已归档') {
        rows.push({
          line,
          binding: {
            id: `IMPLICIT-${line.id}`,
            productionLineId: line.id,
            productLineId,
            effectiveFrom: line.createdAt,
            effectiveTo: null,
            basis: '隐式关联',
            status: 'active',
          },
        });
      }
    });
  }
  return rows;
}

export function productLineLinesAt(state: V4State, productLineId: string, atIso: TimeInput): LedgerLineRow[] {
  return bindingsAt(state, productLineId, atIso).map(({ line }) => {
    const d = lineCapacityDetailAt(state, line, atIso);
    return {
      lineId: line.id,
      code: line.code,
      name: line.name,
      nodeModel: line.nodeModel,
      standard: d.standard,
      effective: d.effective,
      healthy: line.health === '健康' && !d.faulted && !d.paused,
    };
  });
}

export function productLineCapacityAt(state: V4State, productLineId: string, atIso: TimeInput): { standard: Vec; effective: Vec; lines: LedgerLineRow[] } {
  const lines = productLineLinesAt(state, productLineId, atIso);
  let standard = ZERO_VEC;
  let effective = ZERO_VEC;
  lines.forEach((l) => {
    standard = vAdd(standard, l.standard);
    effective = vAdd(effective, l.effective);
  });
  return { standard, effective, lines };
}

/** 全厂有效/标准产能（各产品线分别计算后汇总；不混淆未关联产线）。 */
export function plantCapacityAt(state: V4State, atIso: TimeInput): { standard: Vec; effective: Vec; byProductLine: Array<{ productLineId: string; code: string; name: string; standard: Vec; effective: Vec }> } {
  let standard = ZERO_VEC;
  let effective = ZERO_VEC;
  const byProductLine: Array<{ productLineId: string; code: string; name: string; standard: Vec; effective: Vec }> = [];
  state.productLines.forEach((pl) => {
    const cap = productLineCapacityAt(state, pl.id, atIso);
    const enabled = pl.status === '已启用' || pl.status === '降级';
    if (!enabled) return;
    standard = vAdd(standard, cap.standard);
    effective = vAdd(effective, cap.effective);
    byProductLine.push({ productLineId: pl.id, code: pl.code, name: pl.name, standard: cap.standard, effective: cap.effective });
  });
  return { standard, effective, byProductLine };
}

/* ------------------------------------------------------------------ */
/* 保障 / 需求 / 台账                                                    */
/* ------------------------------------------------------------------ */

export function reservationStatusAt(res: Reservation, atIso: TimeInput): Reservation['status'] {
  if (res.status === '已释放' || res.status === '已取消') return res.status;
  const at = parseTime(atIso);
  if (at < parseTime(res.startIso)) return '未来生效';
  if (at >= parseTime(res.endIso)) return '已到期';
  return '生效';
}

export function activeReservationsAt(state: V4State, productLineId: string, atIso: TimeInput): Reservation[] {
  const at = parseTime(atIso);
  return state.reservations.filter((r) => {
    if (r.productLineId !== productLineId) return false;
    if (r.status === '已释放' || r.status === '已取消') return false;
    return parseTime(r.startIso) <= at && at < parseTime(r.endIso);
  });
}

/** 需求每日生效窗口（多日需求按每日时段拆分；与 production.demandWindowList 同口径）。 */
function dailyDemandWindows(state: V4State, d: { id: string; date: string; startTime: string; endTime: string; startIso: string; endIso: string }): Array<{ s: number; e: number }> {
  const prod = (state.ext?.production || {}) as { demandExt?: Record<string, { endDate?: string; startTime?: string; endTime?: string }> };
  const ext = prod.demandExt?.[d.id];
  if (!ext?.endDate || !(ext.endDate > d.date)) return [{ s: parseTime(d.startIso), e: parseTime(d.endIso) }];
  const st = ext.startTime || d.startTime;
  const et = ext.endTime || d.endTime;
  const out: Array<{ s: number; e: number }> = [];
  let day = dateStrToDayStartMs(d.date);
  const last = dateStrToDayStartMs(ext.endDate);
  for (let guard = 0; day <= last && guard < 400; guard += 1, day += 24 * HOUR_MS) {
    const clock = (t: string) => (t === '24:00' ? day + 24 * HOUR_MS : day + (Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))) * 60000);
    const s0 = clock(st);
    let e0 = clock(et);
    if (et !== '24:00' && et < st) e0 += 24 * HOUR_MS;
    if (e0 > s0) out.push({ s: s0, e: e0 });
  }
  return out.length > 0 ? out : [{ s: parseTime(d.startIso), e: parseTime(d.endIso) }];
}

export function pendingGuaranteedDemandsAt(state: V4State, productLineId: string, atIso: TimeInput): Array<{ demandId: string; customerId: string; evaluated: Vec; status: string }> {
  const at = parseTime(atIso);
  const out: Array<{ demandId: string; customerId: string; evaluated: Vec; status: string }> = [];
  state.demands.forEach((d) => {
    if (d.productLineId !== productLineId) return;
    if (d.mode !== 'guaranteed') return;
    if (!['待评估', '待满足', '可确认'].includes(d.status)) return;
    if (!dailyDemandWindows(state, d).some((w) => w.s <= at && at < w.e)) return;
    out.push({ demandId: d.id, customerId: d.customerId, evaluated: cloneVec(d.evaluated ?? d.requested), status: d.status });
  });
  return out;
}

export function customerNameOf(state: V4State, customerId: string): string {
  const c = state.customers.find((x) => x.id === customerId || x.code === customerId);
  return c ? c.name : customerId;
}

/** 某产品线在时刻 t 的台账（有效、已保障、剩余、保障缺口、待满足需求、新增需求缺口）。 */
export function ledgerAt(state: V4State, productLineId: string, atIso: TimeInput): LedgerWindow {
  const pl = state.productLines.find((p) => p.id === productLineId || p.code === productLineId);
  const plId = pl ? pl.id : productLineId;
  const cap = productLineCapacityAt(state, plId, atIso);
  const reservations = activeReservationsAt(state, plId, atIso);
  let guaranteed = ZERO_VEC;
  const customers: LedgerCustomerRow[] = reservations.map((r) => {
    guaranteed = vAdd(guaranteed, r.guaranteed);
    return {
      customerId: r.customerId,
      code: state.customers.find((c) => c.id === r.customerId)?.code || r.customerId,
      name: customerNameOf(state, r.customerId),
      guaranteed: cloneVec(r.guaranteed),
      reservationId: r.id,
      startIso: r.startIso,
      endIso: r.endIso,
    };
  });
  const remaining = vSubClampZero(cap.effective, guaranteed);
  const gap = vSubClampZero(guaranteed, cap.effective);
  const pending = pendingGuaranteedDemandsAt(state, plId, atIso);
  let pendingDemand = ZERO_VEC;
  pending.forEach((d) => {
    pendingDemand = vAdd(pendingDemand, d.evaluated);
  });
  const demandGap = vSubClampZero(pendingDemand, remaining);
  return {
    startIso: toBeijingIso(parseTime(atIso)),
    endIso: toBeijingIso(parseTime(atIso)),
    productLineId: plId,
    standard: cap.standard,
    effective: cap.effective,
    guaranteed,
    remaining,
    gap,
    pendingDemand,
    demandGap,
    realtimeGapNote: '实时可持续产能待评估（首期台账按标准有效产能口径）',
    customers,
    lines: cap.lines,
    demands: pending,
  };
}

/**
 * 逐窗台账：按保障起止、需求起止、故障起止、占用起止、关联生效起止切窗（左闭右开）。
 */
/** 指定生产线配方的标准基线生效/过期时点（用于逐窗切分）。 */
export function baselineMarkTimes(state: V4State, lineIds: string[]): string[] {
  const recipes = new Set(
    state.productionLines.filter((l) => lineIds.includes(l.id) || lineIds.includes(l.code)).map((l) => l.recipeVersionId),
  );
  const out = new Set<string>();
  state.qaBaselines.forEach((b) => {
    if (b.kind !== 'standard' || !recipes.has(b.recipeVersionId)) return;
    out.add(b.effectiveFrom);
    b.points.forEach((p) => {
      out.add(p.effectiveFrom);
      if (p.effectiveTo) out.add(p.effectiveTo);
    });
  });
  return Array.from(out);
}

export function productLineLedger(state: V4State, productLineId: string, startIso: string, endIso: string): LedgerWindow[] {
  const pl = state.productLines.find((p) => p.id === productLineId || p.code === productLineId);
  const plId = pl ? pl.id : productLineId;
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  if (end <= start) return [];
  const marks = new Set<number>([start, end]);
  const addMark = (t: string | null | undefined) => {
    if (!t) return;
    const ms = parseTime(t);
    if (ms > start && ms < end) marks.add(ms);
  };
  const myLines = new Set(bindingsAt(state, plId, startIso).map((x) => x.line.id));
  state.reservations.forEach((r) => {
    if (r.productLineId !== plId) return;
    addMark(r.startIso);
    addMark(r.endIso);
  });
  state.demands.forEach((d) => {
    if (d.productLineId !== plId) return;
    addMark(d.startIso);
    addMark(d.endIso);
    dailyDemandWindows(state, d).forEach((w) => {
      addMark(toBeijingIso(w.s));
      addMark(toBeijingIso(w.e));
    });
  });
  state.faults.forEach((f) => {
    addMark(f.startedAt);
    addMark(f.recoveredAt || undefined);
  });
  state.occupancies.forEach((o) => {
    if (myLines.has(o.lineId) || state.lineBindings.some((b) => b.productionLineId === o.lineId && b.productLineId === plId)) {
      addMark(o.startedAt);
      addMark(o.endedAt || undefined);
    }
  });
  state.lineBindings.forEach((b) => {
    if (b.productLineId !== plId) return;
    addMark(b.effectiveFrom);
    addMark(b.effectiveTo || undefined);
  });
  baselineMarkTimes(state, Array.from(myLines)).forEach((t) => addMark(t));
  const sorted = Array.from(marks).sort((a, b) => a - b);
  const windows: LedgerWindow[] = [];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (b <= a) continue;
    const row = ledgerAt(state, plId, toBeijingIso(a));
    row.startIso = toBeijingIso(a);
    row.endIso = toBeijingIso(b);
    windows.push(row);
  }
  return windows;
}

/** 节点租价变更计划（ext.compute.priceChanges）：初始价取首条变更前价，历史段不被改写。 */
interface PriceChangeEntry {
  from: string;
  price: number;
  before: number;
  reason?: string;
  changedAt: string;
}
export function nodePriceChanges(state: V4State, nodeId: string): PriceChangeEntry[] {
  const ext = (state.ext?.compute || {}) as { priceChanges?: Record<string, PriceChangeEntry[]> };
  return [...(ext.priceChanges?.[nodeId] || [])].sort((a, b) => parseTime(a.from) - parseTime(b.from));
}
/** 指定时刻节点小时租价（含已登记的租价变更；未变更则为当前 hourlyPrice）。 */
export function hourlyPriceAt(state: V4State, node: { id: string; hourlyPrice: number }, atIso: TimeInput): number {
  const changes = nodePriceChanges(state, node.id);
  if (changes.length === 0) return node.hourlyPrice;
  const at = parseTime(atIso);
  let price = changes[0].before;
  for (const c of changes) {
    if (parseTime(c.from) <= at) price = c.price;
    else break;
  }
  return price;
}

/* ------------------------------------------------------------------ */
/* 成本：分类、卡时、窗口归集、单位成本                                  */
/* ------------------------------------------------------------------ */

/**
 * 节点在时刻 t 的成本类别（按 05 §5 裁定顺序）：
 * 1 维护 → 2 故障 → 3 评测 → 4 生产（含预热、暂停未释放）→ 5 闲置。
 * 返回 null 表示该时刻不在租。
 */
export function classifyNodeAt(state: V4State, nodeOrId: string | { id: string }, atIso: TimeInput): CostCategory | null {
  const nodeId = typeof nodeOrId === 'string' ? nodeOrId : nodeOrId.id;
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const at = parseTime(atIso);
  if (node.leaseStart && at < parseTime(node.leaseStart)) return null;
  if (node.leaseEnd && at >= parseTime(node.leaseEnd)) return null;
  if (node.maintenanceFrom && node.maintenanceTo) {
    if (parseTime(node.maintenanceFrom) <= at && at < parseTime(node.maintenanceTo)) return 'maintenance';
  }
  if (node.status === '维护') return 'maintenance';

  const faults = activeFaultsAt(state, at);
  for (const f of faults) {
    if (f.targetType === 'node' && f.targetId === nodeId) return 'fault';
    if (f.targetType === 'line') {
      const lineId = nodeLineAt(state, nodeId, at);
      if (lineId === f.targetId) return 'fault';
      const line = findLine(state, f.targetId);
      if (line && line.nodeIds.includes(nodeId) && activeOccupancyOfNode(state, nodeId, at)) return 'fault';
    }
    if (f.targetType === 'card') {
      const card = state.cards.find((c) => c.id === f.targetId);
      if (card && card.nodeId === nodeId) return 'fault';
    }
  }
  const qaNodes = state.flags.qaNodeIds;
  if (Array.isArray(qaNodes) && qaNodes.includes(nodeId)) return 'qa';
  if (activeOccupancyOfNode(state, nodeId, at)) return 'production';
  if (state.occupancies.length === 0) {
    const onLine = state.productionLines.some((l) => l.nodeIds.includes(nodeId) && !['已停产', '已归档', '待部署'].includes(l.status));
    if (onLine) return 'production';
  }
  return 'idle';
}

function emptyBreakdown(startIso: string, endIso: string): CostBreakdown {
  return {
    windowStart: startIso,
    windowEnd: endIso,
    seconds: Math.max(0, (parseTime(endIso) - parseTime(startIso)) / 1000),
    total: 0,
    production: 0,
    idle: 0,
    fault: 0,
    maintenance: 0,
    qa: 0,
    unverified: 0,
    cardHours: { total: 0, production: 0, idle: 0, fault: 0, maintenance: 0, qa: 0 },
    segments: [],
  };
}

/**
 * 窗口成本归集：按租约/占用/故障/维护边界切段，逐段按节点小时租金 × 时长累计。
 * 返回五类成本、卡时与最小明细段。
 */
export function costForWindow(state: V4State, startIso: string, endIso: string): CostBreakdown {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const out = emptyBreakdown(toBeijingIso(start), toBeijingIso(end));
  if (end <= start) return out;
  const marks = new Set<number>([start, end]);
  const addMark = (t: string | null | undefined) => {
    if (!t) return;
    const ms = parseTime(t);
    if (ms > start && ms < end) marks.add(ms);
  };
  state.occupancies.forEach((o) => {
    addMark(o.startedAt);
    addMark(o.endedAt || undefined);
  });
  state.faults.forEach((f) => {
    addMark(f.startedAt);
    addMark(f.recoveredAt || undefined);
  });
  state.nodes.forEach((n) => {
    addMark(n.leaseStart);
    addMark(n.leaseEnd);
    addMark(n.maintenanceFrom);
    addMark(n.maintenanceTo);
    nodePriceChanges(state, n.id).forEach((c) => addMark(c.from));
  });
  const sorted = Array.from(marks).sort((a, b) => a - b);
  const catKey: Record<CostCategory, 'production' | 'idle' | 'fault' | 'maintenance' | 'qa' | 'unverified'> = {
    production: 'production',
    idle: 'idle',
    fault: 'fault',
    maintenance: 'maintenance',
    qa: 'qa',
    unverified: 'unverified',
  };
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (b <= a) continue;
    const hours = (b - a) / HOUR_MS;
    const atIso = toBeijingIso(a);
    state.nodes.forEach((node) => {
      const cat = classifyNodeAt(state, node, atIso);
      if (!cat) return;
      const amount = hourlyPriceAt(state, node, atIso) * hours;
      const cardHours = node.cards * hours;
      const key = catKey[cat];
      out.total += amount;
      out[key] += amount;
      out.cardHours.total += cardHours;
      if (key !== 'unverified') out.cardHours[key] += cardHours;
      out.segments.push({
        startIso: toBeijingIso(a),
        endIso: toBeijingIso(b),
        nodeId: node.id,
        category: cat,
        hours,
        cards: node.cards,
        amount,
      });
    });
  }
  return out;
}

/** 指定时刻的小时成本速率（即 [t, t+1h) 窗口归集；06 使用整点变更）。 */
export function costRateAt(state: V4State, atIso: TimeInput): CostBreakdown {
  const at = typeof atIso === 'string' ? atIso : toBeijingIso(parseTime(atIso));
  return costForWindow(state, at, addHours(at, 1));
}

/* ------------------------------------------------------------------ */
/* 用量聚合                                                             */
/* ------------------------------------------------------------------ */

export interface UsageAggregate {
  requests: number;
  accepted: number;
  success: number;
  failed: number;
  timeout: number;
  input: number;
  hit: number;
  output: number;
  processed: number;
  missInput: number;
  ttftWeighted: number;
  ttftWeight: number;
  tpotWeighted: number;
  tpotWeight: number;
}

export function emptyUsageAggregate(): UsageAggregate {
  return { requests: 0, accepted: 0, success: 0, failed: 0, timeout: 0, input: 0, hit: 0, output: 0, processed: 0, missInput: 0, ttftWeighted: 0, ttftWeight: 0, tpotWeighted: 0, tpotWeight: 0 };
}

export function addUsageAggregate(agg: UsageAggregate, u: Partial<UsageRecord> & { requests?: number; success?: number; failed?: number }): UsageAggregate {
  agg.requests += u.requests || 0;
  agg.accepted += u.accepted ?? u.requests ?? 0;
  agg.success += u.success || 0;
  agg.failed += u.failed || 0;
  agg.timeout += u.timeout || 0;
  agg.input += u.input || 0;
  agg.hit += u.hit || 0;
  agg.output += u.output || 0;
  agg.processed += (u.input || 0) + (u.output || 0);
  agg.missInput += Math.max((u.input || 0) - (u.hit || 0), 0);
  if (u.ttftAvgMs != null && (u.requests || 0) > 0) {
    agg.ttftWeighted += u.ttftAvgMs * (u.requests || 0);
    agg.ttftWeight += u.requests || 0;
  }
  if (u.tpotAvgMs != null && (u.output || 0) > 0) {
    agg.tpotWeighted += u.tpotAvgMs * (u.output || 0);
    agg.tpotWeight += u.output || 0;
  }
  return agg;
}

/**
 * 桶是否已实现：
 * - live=true（实际发生的增量用量，如模拟调用）：立即可计入，不受 bucketEnd 限制；
 * - 非 live（种子预置整小时桶等）：仅当 bucketEnd <= 当前模拟时钟时才计入（不提前计入 08–09）。
 */
export function isUsageBucketRealized(state: V4State, u: UsageRecord): boolean {
  if (u.live === true) return true;
  if (!u.bucketStart || !u.bucketEnd) return false;
  return parseTime(u.bucketEnd) <= parseTime(state.clock);
}

/**
 * 窗口成员判定（左闭右开为主，live 记录在累计窗口右端可放宽）：
 * - start <= bucketStart；
 * - 非 live：bucketStart < end 且 bucketEnd <= clock；
 * - live：bucketStart <= clock；且 bucketStart < end，或当 includeCurrentHour=true 时允许 bucketStart <= end
 *   （例如 08:00 今日累计窗口 [00:00,08:00] 计入 bucketStart=08:00 的 live 增量；而 09:00 的已关闭窗口 [08:00,09:00)
 *   传 includeCurrentHour=false，避免 09:00 的 live 调用越界串入）。
 */
function includeUsageRecordInWindow(
  u: UsageRecord,
  startMs: number,
  endMs: number,
  clockMs: number,
  includeCurrentHour: boolean,
): boolean {
  if (!u.bucketStart) return false;
  const bs = parseTime(u.bucketStart);
  if (bs < startMs) return false;
  const live = u.live === true;
  if (!(bs < endMs || (live && includeCurrentHour && bs <= endMs))) return false;
  if (live) return bs <= clockMs;
  if (!u.bucketEnd) return false;
  return parseTime(u.bucketEnd) <= clockMs;
}

/**
 * 时间窗内已实现业务用量：非 live 桶要求 bucketEnd <= state.clock 且 bucketStart ∈ [start, end)；
 * live 桶立即可见（bs <= clock）；includeCurrentHour 控制是否允许 live 桶落在窗口右端整点（bs === end）。
 */
export function usageInWindow(state: V4State, startIso: string, endIso: string, includeCurrentHour = false): UsageAggregate {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const clockMs = parseTime(state.clock);
  const agg = emptyUsageAggregate();
  state.usage.forEach((u) => {
    if (!includeUsageRecordInWindow(u, start, end, clockMs, includeCurrentHour)) return;
    addUsageAggregate(agg, u);
  });
  return agg;
}

export const HOURLY_MISSING_REASON = '缺测：该小时暂无用量桶记录';

export interface HourlyBucketSlot {
  hourStartIso: string;
  hourEndIso: string;
  /** 例如 00:00–01:00 */
  label: string;
  input: number | null;
  hit: number | null;
  output: number | null;
  processed: number | null;
  requests: number | null;
  success: number | null;
  failed: number | null;
  timeout: number | null;
  ttftAvgMs: number | null;
  tpotAvgMs: number | null;
  covered: boolean;
  missingReason: string | null;
}

/**
 * 已到时钟整点边界的小时槽列表（用于今日/自定义趋势图）。
 * - 仅返回 hourEnd <= min(end, clock) 的小时；08:00 返回 00–08 共 8 槽，不返回未实现的 08–09
 *   （即使 08–09 存在 live 增量桶，趋势槽也不提前出现，仍只 8 个已完成槽；09:00 后出现第 9 槽并合并 live+种子）。
 * - 某小时无任何已实现用量桶时 covered=false、数值均为 null、missingReason=缺测原因（不得以 0 填充）。
 * - 昨日/近 7/近 30 日等历史日仍按 history.daily 汇总；无分时桶时各槽 covered=false、数值 null。
 */
export function hourlyBucketsInRange(state: V4State, startIso: string, endIso: string): HourlyBucketSlot[] {
  const start = parseTime(startIso);
  const endRaw = parseTime(endIso);
  const clockMs = parseTime(state.clock);
  const end = Math.min(endRaw, clockMs);
  const slots: HourlyBucketSlot[] = [];
  let cur = hourStartMs(start);
  let guard = 0;
  while (cur + HOUR_MS <= end && guard < 24 * 400) {
    const hourStartIso = toBeijingIso(cur);
    const hourEndIso = toBeijingIso(cur + HOUR_MS);
    const records = state.usage.filter((u) => {
      if (!u.bucketStart) return false;
      const bs = parseTime(u.bucketStart);
      if (!(bs >= cur && bs < cur + HOUR_MS)) return false;
      if (u.live === true) return true;
      if (!u.bucketEnd) return false;
      return parseTime(u.bucketEnd) <= clockMs;
    });
    const hourNum = beijingParts(cur).hour;
    const label = `${String(hourNum).padStart(2, '0')}:00–${String(hourNum + 1).padStart(2, '0')}:00`;
    if (records.length === 0) {
      slots.push({
        hourStartIso,
        hourEndIso,
        label,
        input: null,
        hit: null,
        output: null,
        processed: null,
        requests: null,
        success: null,
        failed: null,
        timeout: null,
        ttftAvgMs: null,
        tpotAvgMs: null,
        covered: false,
        missingReason: HOURLY_MISSING_REASON,
      });
    } else {
      const agg = emptyUsageAggregate();
      records.forEach((u) => addUsageAggregate(agg, u));
      slots.push({
        hourStartIso,
        hourEndIso,
        label,
        input: agg.input,
        hit: agg.hit,
        output: agg.output,
        processed: agg.processed || agg.input + agg.output,
        requests: agg.requests,
        success: agg.success,
        failed: agg.failed,
        timeout: agg.timeout,
        ttftAvgMs: agg.ttftWeight > 0 ? agg.ttftWeighted / agg.ttftWeight : null,
        tpotAvgMs: agg.tpotWeight > 0 ? agg.tpotWeighted / agg.tpotWeight : null,
        covered: true,
        missingReason: null,
      });
    }
    cur += HOUR_MS;
    guard += 1;
  }
  return slots;
}

function addDailyToAgg(agg: UsageAggregate, d: DailyHistoryStat): void {
  agg.requests += d.requests;
  agg.accepted += d.requests;
  agg.success += d.success;
  agg.failed += d.failed;
  agg.input += d.input;
  agg.hit += d.hit;
  agg.output += d.output;
  agg.processed += d.processed || d.input + d.output;
  agg.missInput += Math.max(d.input - d.hit, 0);
}

export function requestStatsInWindow(state: V4State, startIso: string, endIso: string, includeCurrentHour?: boolean): RequestStats {
  const startMs = parseTime(startIso);
  const endMs = parseTime(endIso);
  const clockMs = parseTime(state.clock);
  const inc = includeCurrentHour ?? (endMs === clockMs && startMs <= dayStartMs(clockMs));
  const agg = aggregateUsageAndHistory(state, startIso, endIso, inc);
  const denom = agg.success + agg.failed;
  return {
    requests: agg.requests,
    processed: agg.processed || agg.input + agg.output,
    accepted: agg.accepted,
    success: agg.success,
    failed: agg.failed,
    timeout: agg.timeout,
    successRate: denom > 0 ? agg.success / denom : null,
    avgTtftMs: agg.ttftWeight > 0 ? agg.ttftWeighted / agg.ttftWeight : null,
    avgTpotMs: agg.tpotWeight > 0 ? agg.tpotWeighted / agg.tpotWeight : null,
  };
}

/**
 * 合并过去日历史（history.daily 整日）与今日已实现用量桶的聚合（供总览/分析）。
 * 非 live 桶仅在 bucketEnd <= state.clock 时计入；live 增量桶立即可计入（bs <= clock）；
 * includeCurrentHour 控制是否允许 live 桶落在窗口右端整点（bs === end）。
 */
export function aggregateUsageAndHistory(state: V4State, startIso: string, endIso: string, includeCurrentHour = false): UsageAggregate {
  const start = parseTime(startIso);
  const end = parseTime(endIso);
  const todayStart = dayStartMs(state.clock);
  const clockMs = parseTime(state.clock);
  const agg = emptyUsageAggregate();
  state.usage.forEach((u) => {
    if (!includeUsageRecordInWindow(u, start, end, clockMs, includeCurrentHour)) return;
    addUsageAggregate(agg, u);
  });
  state.history.daily.forEach((d) => {
    const ds = dateStrToDayStartMs(d.date);
    const de = ds + 24 * HOUR_MS;
    if (de > todayStart) return; // 仅历史日；今日使用用量桶
    if (ds >= start && de <= end) addDailyToAgg(agg, d);
  });
  return agg;
}

/* ------------------------------------------------------------------ */
/* 总览                                                                 */
/* ------------------------------------------------------------------ */

export function resolveRange(
  state: V4State,
  kind: OverviewRange['kind'],
  custom?: { startIso?: string; endIso?: string },
): OverviewRange {
  const clockMs = parseTime(state.clock);
  const todayStart = dayStartMs(clockMs);
  if (kind === 'yesterday') {
    return { kind, startIso: toBeijingIso(todayStart - 24 * HOUR_MS), endIso: toBeijingIso(todayStart), label: '昨日' };
  }
  if (kind === 'last7') {
    return { kind, startIso: toBeijingIso(todayStart - 6 * 24 * HOUR_MS), endIso: toBeijingIso(clockMs), label: '近 7 日' };
  }
  if (kind === 'last30') {
    return { kind, startIso: toBeijingIso(todayStart - 29 * 24 * HOUR_MS), endIso: toBeijingIso(clockMs), label: '近 30 日' };
  }
  if (kind === 'custom') {
    return {
      kind,
      startIso: custom?.startIso ? toBeijingIso(parseTime(custom.startIso)) : toBeijingIso(todayStart),
      endIso: custom?.endIso ? toBeijingIso(parseTime(custom.endIso)) : toBeijingIso(clockMs),
      label: '自定义',
    };
  }
  return { kind: 'today', startIso: toBeijingIso(todayStart), endIso: toBeijingIso(clockMs), label: '今日' };
}

function aggCostForRange(state: V4State, startMs: number, endMs: number): { production: number; total: number; cardHours: number; prodCardHours: number; idleCardHours: number } {
  const todayStart = dayStartMs(state.clock);
  let production = 0;
  let total = 0;
  let cardHours = 0;
  let prodCardHours = 0;
  let idleCardHours = 0;
  // 历史日
  state.history.daily.forEach((d) => {
    const ds = dateStrToDayStartMs(d.date);
    const de = ds + 24 * HOUR_MS;
    if (de > todayStart) return;
    if (ds >= startMs && de <= endMs) {
      production += d.productionCost;
      total += d.totalCost;
      cardHours += d.cardHours;
      prodCardHours += d.prodCardHours;
      idleCardHours += d.idleCardHours;
    }
  });
  // 今日（含自定义窗口按所选范围）成本归集
  const s = Math.max(startMs, todayStart);
  const e = endMs;
  if (e > s && state.nodes.length > 0) {
    const cost = costForWindow(state, toBeijingIso(s), toBeijingIso(e));
    production += cost.production;
    total += cost.total;
    cardHours += cost.cardHours.total;
    prodCardHours += cost.cardHours.production;
    idleCardHours += cost.cardHours.idle;
  }
  return { production, total, cardHours, prodCardHours, idleCardHours };
}

export function overviewSummary(state: V4State, kind: OverviewRange['kind'] = 'today', custom?: { startIso?: string; endIso?: string }): OverviewSummary {
  const range = resolveRange(state, kind, custom);
  const startMs = parseTime(range.startIso);
  const endMs = parseTime(range.endIso);
  // 周期累计：非 live 仅聚合已实现小时桶（bucketEnd <= clock）；累计至当前时刻的周期含 bs === clock 的 live 增量，
  // 显式已关闭自定义子窗口不吸收右端整点的 live 增量；与 currentHour 费率快照分开。
  const clockMs = parseTime(state.clock);
  const includeNow =
    range.kind === 'today' ||
    range.kind === 'last7' ||
    range.kind === 'last30' ||
    (range.kind === 'custom' && endMs > clockMs);
  const agg = aggregateUsageAndHistory(state, range.startIso, range.endIso, includeNow);
  const cost = aggCostForRange(state, startMs, endMs);
  const cap = plantCapacityAt(state, state.clock);

  const totalCards = state.nodes.reduce((s, n) => s + n.cards, 0);
  let deployedCards = 0;
  let idleCards = 0;
  state.nodes.forEach((n) => {
    const cat = classifyNodeAt(state, n, state.clock);
    if (cat === 'production') deployedCards += n.cards;
    else if (cat === 'idle') idleCards += n.cards;
  });

  // 当前小时费率快照（独立于周期累计）：[clock 所在整点, +1h) 的费率归集与其中已实现用量。
  // 当前小时尚未到整点边界时，其中用量桶未实现，processedTokens=0、单位成本为 null。
  const hourStart = hourStartMs(state.clock);
  const hourStartIso = toBeijingIso(hourStart);
  const hourEndIso = toBeijingIso(hourStart + HOUR_MS);
  const hourUsage = usageInWindow(state, hourStartIso, hourEndIso, false);
  const hourCost = costForWindow(state, hourStartIso, hourEndIso);
  const hourProcessed = hourUsage.processed;
  const hourProdUnit = hourProcessed > 0 ? (hourCost.production * 1_000_000) / hourProcessed : null;
  const hourTotalUnit = hourProcessed > 0 ? (hourCost.total * 1_000_000) / hourProcessed : null;

  const denom = agg.success + agg.failed;
  const processed = agg.processed || agg.input + agg.output;
  return {
    range,
    processed,
    input: agg.input,
    hit: agg.hit,
    output: agg.output,
    missInput: Math.max(agg.input - agg.hit, 0),
    hitRate: agg.input > 0 ? agg.hit / agg.input : null,
    requests: agg.requests,
    success: agg.success,
    failed: agg.failed,
    successRate: denom > 0 ? agg.success / denom : null,
    productionCost: cost.production,
    totalCost: cost.total,
    productionUnitCost: processed > 0 ? (cost.production * 1_000_000) / processed : null,
    totalUnitCost: processed > 0 ? (cost.total * 1_000_000) / processed : null,
    effectiveCapacity: cap.effective,
    standardCapacity: cap.standard,
    cardCount: totalCards,
    idleCards,
    deployedCards,
    deploymentRate: totalCards > 0 ? deployedCards / totalCards : null,
    currentHour: {
      hourStartIso,
      hourEndIso,
      processedTokens: hourProcessed,
      productionCost: hourCost.production,
      totalCost: hourCost.total,
      idleCost: hourCost.idle,
      productionUnitCost: hourProdUnit,
      totalUnitCost: hourTotalUnit,
      cardHoursTotal: hourCost.cardHours.total,
      cardHoursProduction: hourCost.cardHours.production,
      cardHoursIdle: hourCost.cardHours.idle,
    },
    empty: state.nodes.length === 0 && state.productLines.length === 0 && state.factory === null,
  };
}

/** 单位成本（统一处理成本）：窗口费用 × 10⁶ ÷ 业务 Token 处理量；零处理量单位成本为空。 */
export function unitCostsForWindow(state: V4State, startIso: string, endIso: string): UnitCostSummary {
  const usage = usageInWindow(state, startIso, endIso, false);
  const cost = costForWindow(state, startIso, endIso);
  const processed = usage.processed;
  return {
    windowStart: toBeijingIso(parseTime(startIso)),
    windowEnd: toBeijingIso(parseTime(endIso)),
    processedTokens: processed,
    productionCost: cost.production,
    totalCost: cost.total,
    productionUnitCost: processed > 0 ? (cost.production * 1_000_000) / processed : null,
    totalUnitCost: processed > 0 ? (cost.total * 1_000_000) / processed : null,
  };
}

/* ------------------------------------------------------------------ */
/* 风险 / 待办                                                          */
/* ------------------------------------------------------------------ */

export function riskItems(state: V4State): RiskItem[] {
  const items: RiskItem[] = [];
  const nowHourStart = toBeijingIso(hourStartMs(state.clock));
  const nowHourEnd = toBeijingIso(dayEndMs(state.clock));
  // 1) 保障缺口 / 新增需求缺口 / 待评估需求（逐产品线、逐窗取最严重；覆盖当前时刻至当日结束）
  state.productLines.forEach((pl) => {
    if (pl.status !== '已启用' && pl.status !== '降级') return;
    const windows = productLineLedger(state, pl.id, nowHourStart, nowHourEnd);
    const sizeOf = (v: Vec) => v.in + v.out;
    const worstGapWin = windows.filter((w) => !vIsZero(w.gap)).sort((a, b) => sizeOf(b.gap) - sizeOf(a.gap))[0] || null;
    const worstDemandWin = windows.filter((w) => !vIsZero(w.demandGap)).sort((a, b) => sizeOf(b.demandGap) - sizeOf(a.demandGap))[0] || null;
    const pendingWin = windows.filter((w) => !vIsZero(w.pendingDemand)).sort((a, b) => sizeOf(b.pendingDemand) - sizeOf(a.pendingDemand))[0] || null;
    if (worstGapWin) {
      const w = worstGapWin;
      const gap = w.gap;
      items.push({
        id: `risk-gap-${pl.id}-${w.startIso}`,
        severity: 'high',
        kind: 'guarantee_gap',
        title: `${pl.name} 保障缺口`,
        detail: `${pl.code} 已保障 ${fmtVec(w.guaranteed)}，有效产能 ${fmtVec(w.effective)}，缺口 ${fmtVec(gap)}；受影响客户：${w.customers.map((c) => c.name).join('、') || '—'}`,
        productLineId: pl.id,
        customerIds: w.customers.map((c) => c.customerId),
        path: `/production/ledger?productLine=${pl.id}&window=${encodeURIComponent(w.startIso)}`,
        atIso: w.startIso,
        amount: gap,
      });
    }
    if (worstDemandWin) {
      const w = worstDemandWin;
      const custIds = w.demands.map((d) => d.customerId);
      items.push({
        id: `risk-demand-${pl.id}-${w.startIso}`,
        severity: 'high',
        kind: 'demand_gap',
        title: `${pl.name} 新增需求缺口`,
        detail: `待满足保障需求 ${fmtVec(w.pendingDemand)}，剩余共享能力 ${fmtVec(w.remaining)}，缺口 ${fmtVec(w.demandGap)}；客户：${custIds.map((c) => customerNameOf(state, c)).join('、')}`,
        productLineId: pl.id,
        customerIds: custIds,
        path: `/production/demands?focus=${w.demands[0]?.demandId || ''}`,
        atIso: w.startIso,
        amount: w.demandGap,
      });
    } else if (pendingWin) {
      const w = pendingWin;
      const custIds = w.demands.map((d) => d.customerId);
      items.push({
        id: `risk-pending-${pl.id}-${w.startIso}`,
        severity: 'medium',
        kind: 'pending_demand',
        title: `${pl.name} 有 ${w.demands.length} 条待确认保障需求`,
        detail: `待满足需求 ${fmtVec(w.pendingDemand)}，当前剩余 ${fmtVec(w.remaining)}，可复评确认；客户：${custIds.map((c) => customerNameOf(state, c)).join('、')}`,
        productLineId: pl.id,
        customerIds: custIds,
        path: `/production/demands?focus=${w.demands[0]?.demandId || ''}`,
        atIso: w.startIso,
        amount: w.pendingDemand,
      });
    }
  });
  // 2) 故障
  activeFaultsAt(state, state.clock).forEach((f) => {
    const line = f.targetType === 'line' ? findLine(state, f.targetId) : undefined;
    items.push({
      id: `risk-fault-${f.id}`,
      severity: 'high',
      kind: 'fault',
      title: `${f.targetType === 'line' ? '生产线' : f.targetType === 'node' ? '节点' : '加速卡'}故障：${line ? line.name : f.targetId}`,
      detail: `${f.reason}；开始时间 ${f.startedAt}；影响范围：${f.impact || '相关生产线与保障客户'}`,
      productLineId: line?.productLineId || undefined,
      path: f.targetType === 'line' ? `/production/lines?focus=${f.targetId}` : `/monitoring/alerts`,
      atIso: f.startedAt,
    });
  });
  // 3) 当前告警
  state.alerts
    .filter((a) => a.status === '待确认' || a.status === '处理中')
    .forEach((a) => {
      items.push({
        id: `risk-alert-${a.id}`,
        severity: a.level === '紧急' || a.level === '严重' ? 'high' : 'medium',
        kind: 'alert',
        title: `告警：${a.title}`,
        detail: `等级 ${a.level} · 状态 ${a.status} · 开始于 ${a.startedAt}`,
        productLineId: a.productLineId,
        customerIds: a.impactCustomers,
        path: `/monitoring/alerts?focus=${a.id}`,
        atIso: a.startedAt,
      });
    });
  // 4) 长期闲置节点
  state.nodes.forEach((n) => {
    if (classifyNodeAt(state, n, state.clock) === 'idle') {
      items.push({
        id: `risk-idle-${n.id}`,
        severity: 'low',
        kind: 'idle',
        title: `节点 ${n.code} 空闲计租`,
        detail: `${n.nodeModel} · ${n.cards} 卡 · 小时租金 ${n.hourlyPrice} 元；当前未占用，仍计入闲置成本`,
        path: `/compute/pool?focus=${n.id}`,
      });
    }
  });
  // 5) 待接管节点
  state.nodes.forEach((n) => {
    if (n.takeoverStatus === '待接管' || n.takeoverStatus === '失败') {
      items.push({
        id: `risk-takeover-${n.id}`,
        severity: 'medium',
        kind: 'takeover',
        title: `节点 ${n.code} 待接管`,
        detail: `${n.nodeModel} · ${n.cards} 卡；接管状态 ${n.takeoverStatus}`,
        path: `/compute/pool?focus=${n.id}`,
      });
    }
  });
  // 6) 待评测 / 草稿配方
  state.recipes.forEach((r) => {
    if (r.status === '待评测' || r.status === '草稿') {
      items.push({
        id: `risk-qa-${r.id}`,
        severity: 'low',
        kind: 'pending_qa',
        title: `配方 ${r.code} ${r.name} 待评测`,
        detail: `状态 ${r.status}；需完成 QA 并发布标准基线后才能投产`,
        path: `/models/recipes?focus=${r.id}`,
      });
    }
  });
  // 7) 未关联产线
  state.productionLines.forEach((l) => {
    const bound = state.lineBindings.some((b) => b.productionLineId === l.id && b.status === 'active');
    if (!bound && l.status !== '已停产' && l.status !== '已归档') {
      items.push({
        id: `risk-unbound-${l.id}`,
        severity: 'medium',
        kind: 'unbound_line',
        title: `生产线 ${l.code} 尚未关联产品线`,
        detail: `已占用 ${l.nodeIds.length} 台节点，不贡献产品线有效产能`,
        path: `/production/products?focus=${l.id}`,
      });
    }
  });
  const order: Record<RiskItem['severity'], number> = { high: 0, medium: 1, low: 2 };
  items.sort((a, b) => order[a.severity] - order[b.severity]);
  return items;
}

export function todoItems(state: V4State): RiskItem[] {
  return riskItems(state).filter((r) => ['pending_demand', 'alert', 'takeover', 'pending_qa', 'unbound_line', 'demand_gap'].includes(r.kind));
}

/* ------------------------------------------------------------------ */
/* 搜索                                                                 */
/* ------------------------------------------------------------------ */

export function searchObjects(state: V4State, rawQuery: string, role: Role): SearchResultItem[] {
  const q = rawQuery.trim().toLowerCase();
  const results: SearchResultItem[] = [];
  const match = (...vals: Array<string | undefined | null>): boolean => {
    if (!q) return true;
    return vals.some((v) => (v || '').toLowerCase().includes(q));
  };
  // 菜单/页面
  NAV_GROUPS.forEach((g) => {
    g.items.forEach((p) => {
      if (!canAccessPage(role, p.id)) return;
      if (match(p.title, p.code, p.description, p.path, g.label)) {
        results.push({ id: `page-${p.id}`, kind: 'page', label: `${p.title}`, sub: `${p.code} · ${g.label} · ${p.path}`, path: p.path });
      }
    });
  });
  if (!q) return results;
  // 对象
  state.nodes.forEach((n) => {
    if (match(n.id, n.code, n.name, n.nodeModel, n.status)) {
      results.push({ id: n.id, kind: 'node', label: `节点 ${n.code}`, sub: `${n.nodeModel} · ${n.cards} 卡 · ${n.usage}`, path: `/compute/pool?focus=${n.id}` });
    }
  });
  state.customers.forEach((c) => {
    if (match(c.id, c.code, c.name, c.externalId, c.type)) {
      results.push({ id: c.id, kind: 'customer', label: `${c.code} ${c.name}`, sub: `${c.type} · ${c.status}`, path: `/production/customers?focus=${c.id}` });
    }
  });
  state.productLines.forEach((p) => {
    if (match(p.id, p.code, p.name, p.modelVersionId, p.status)) {
      results.push({ id: p.id, kind: 'productLine', label: `${p.code} ${p.name}`, sub: `产品线 · ${p.status}`, path: `/production/products?focus=${p.id}` });
    }
  });
  state.productionLines.forEach((l) => {
    if (match(l.id, l.code, l.name, l.nodeModel, l.status)) {
      results.push({ id: l.id, kind: 'productionLine', label: `${l.code} ${l.name}`, sub: `生产线 · ${l.status} · ${l.nodeModel}`, path: `/production/lines?focus=${l.id}` });
    }
  });
  state.models.forEach((m) => {
    if (match(m.id, m.name, m.vendor, m.category)) {
      results.push({ id: m.id, kind: 'model', label: m.name, sub: `${m.category} · ${m.vendor} · ${m.paramScale}`, path: `/models/repository?focus=${m.id}` });
    }
  });
  state.demands.forEach((d) => {
    if (match(d.id, d.customerId, customerNameOf(state, d.customerId), d.status)) {
      results.push({ id: d.id, kind: 'demand', label: `需求 ${d.id} · ${customerNameOf(state, d.customerId)}`, sub: `${d.status} · ${d.startTime}–${d.endTime}`, path: `/production/demands?focus=${d.id}` });
    }
  });
  state.alerts.forEach((a) => {
    if (match(a.id, a.title, a.level, a.status, a.objectName)) {
      results.push({ id: a.id, kind: 'alert', label: a.title, sub: `告警 · ${a.level} · ${a.status}`, path: `/monitoring/alerts?focus=${a.id}` });
    }
  });
  state.requests.forEach((r) => {
    if (match(r.requestId, r.traceId, r.customerId, r.policyResult, r.status)) {
      results.push({ id: r.id, kind: 'request', label: `请求 ${r.requestId}`, sub: `${r.status} · ${r.policyResult || '—'} · 追踪 ${r.traceId}`, path: `/scheduling/requests?focus=${r.id}` });
    }
  });
  state.gateways.forEach((g) => {
    if (match(g.id, g.name, g.status)) {
      results.push({ id: g.id, kind: 'gateway', label: `${g.id} ${g.name}`, sub: `推理网关 · ${g.status}`, path: '/scheduling/gateway' });
    }
  });
  if (role === 'admin') {
    state.users.forEach((u) => {
      if (match(u.id, u.name, u.account, u.role)) {
        results.push({ id: u.id, kind: 'user', label: u.name, sub: `${ROLE_LABEL[u.role]} · ${u.account} · ${u.org}`, path: '/system/users' });
      }
    });
  }
  return results.slice(0, 60);
}

/* ------------------------------------------------------------------ */
/* 格式化辅助（占位用）                                                  */
/* ------------------------------------------------------------------ */

export function fmtVec(v: Vec): string {
  return `${formatInt(v.in)} / ${formatInt(v.out)}`;
}

export function formatInt(n: number): string {
  if (!Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}