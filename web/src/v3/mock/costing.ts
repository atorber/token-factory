import type { NodeRecord, V3State } from './types';
import { parseMs, toShIso } from './time';
import { computeUsageForRange } from './usage';

export interface CostNodeSegment {
  nodeId: string;
  nodeName: string;
  lineId: string | null;
  serviceId: string | null;
  category: 'deployed' | 'pending_service' | 'idle' | 'unassigned';
  from: string;
  to: string;
  seconds: number;
  cards: number;
  hourlyRate: number;
  cardHours: number;
  cost: number;
  clusterId: string | null;
  groupId: string | null;
  model: string;
  chipLabel: string;
}

export interface CostLineAgg {
  lineId: string | null;
  serviceId: string | null;
  category: CostNodeSegment['category'];
  cardHours: number;
  cost: number;
}

export interface CostServiceAgg {
  serviceId: string;
  name: string;
  cardHours: number;
  cost: number;
  production: number;
  costPerMillion: number | null;
}

export interface CostBreakdown {
  from: string;
  to: string;
  total: number;
  deployed: number;
  idle: number;
  pendingService: number;
  unassigned: number;
  cardHours: {
    total: number;
    deployed: number;
    idle: number;
    pendingService: number;
    unassigned: number;
  };
  byService: CostServiceAgg[];
  byLine: CostLineAgg[];
  byNode: CostNodeSegment[];
  productionTotal: number;
  factoryCostPerMillion: number | null;
  serviceCostPerMillion: Record<string, number | null>;
}

function bindingAt(state: V3State, lineId: string, t: number): string | null {
  let found: string | null = null;
  for (const b of state.lineBindings) {
    if (b.lineId !== lineId) continue;
    const fs = parseMs(b.from);
    if (fs <= t && (b.to === null || t < parseMs(b.to))) found = b.serviceId;
  }
  return found;
}

function occupancyAt(state: V3State, nodeId: string, t: number) {
  for (const o of state.occupancy) {
    if (o.nodeId !== nodeId) continue;
    const s = parseMs(o.start);
    if (s <= t && (o.end === null || t < parseMs(o.end))) return o;
  }
  return null;
}

function nodeBoundaries(state: V3State, node: NodeRecord, from: number, to: number): number[] {
  const pts = new Set<number>([from, to]);
  const add = (v: number) => { if (v > from && v < to) pts.add(v); };
  add(parseMs(node.leaseStart));
  add(parseMs(node.leaseEnd));
  if (node.assignedAt) add(parseMs(node.assignedAt));
  const lineIds = new Set<string>();
  for (const o of state.occupancy) {
    if (o.nodeId !== node.id) continue;
    add(parseMs(o.start));
    if (o.end) add(parseMs(o.end));
    if (o.lineId) lineIds.add(o.lineId);
  }
  for (const b of state.lineBindings) {
    if (!lineIds.has(b.lineId)) continue;
    add(parseMs(b.from));
    if (b.to) add(parseMs(b.to));
  }
  return [...pts].sort((a, b) => a - b);
}

export function computeCostBreakdown(
  state: V3State,
  fromIsoOrMs: string | number,
  toIsoOrMs: string | number,
): CostBreakdown {
  const from = typeof fromIsoOrMs === 'number' ? fromIsoOrMs : parseMs(fromIsoOrMs);
  const to = typeof toIsoOrMs === 'number' ? toIsoOrMs : parseMs(toIsoOrMs);
  const empty: CostBreakdown = {
    from: toShIso(from), to: toShIso(to), total: 0, deployed: 0, idle: 0, pendingService: 0, unassigned: 0,
    cardHours: { total: 0, deployed: 0, idle: 0, pendingService: 0, unassigned: 0 },
    byService: [], byLine: [], byNode: [], productionTotal: 0, factoryCostPerMillion: null, serviceCostPerMillion: {},
  };
  if (!(to > from)) return empty;

  const segs: CostNodeSegment[] = [];
  for (const node of state.nodes) {
    if (node.factoryId === null) {
      // 中心未分配成本：已登记且在租、但未分配给工厂。
      const ls = parseMs(node.leaseStart);
      const le = parseMs(node.leaseEnd);
      const pts = new Set<number>([from, to]);
      if (ls > from && ls < to) pts.add(ls);
      if (le > from && le < to) pts.add(le);
      if (node.assignedAt) {
        const a = parseMs(node.assignedAt);
        if (a > from && a < to) pts.add(a);
      }
      const sorted = [...pts].sort((a, b) => a - b);
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (a < ls || b > le) continue;
        if (node.assignedAt && parseMs(node.assignedAt) <= a) continue;
        const hours = (b - a) / 3600000;
        const cost = hours * node.hourlyRate;
        const cardHours = hours * node.cards;
        if (cost <= 0) continue;
        segs.push({
          nodeId: node.id, nodeName: node.name, lineId: null, serviceId: null, category: 'unassigned',
          from: toShIso(a), to: toShIso(b), seconds: (b - a) / 1000, cards: node.cards,
          hourlyRate: node.hourlyRate, cardHours, cost, clusterId: node.clusterId, groupId: node.groupId,
          model: node.model, chipLabel: node.chipLabel,
        });
      }
      continue;
    }
    const ls = parseMs(node.leaseStart);
    const le = parseMs(node.leaseEnd);
    const assignedMs = node.assignedAt ? parseMs(node.assignedAt) : -Infinity;
    const sorted = nodeBoundaries(state, node, from, to);
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      if (b <= a) continue;
      if (a < ls || b > le) continue; // 工厂只承担在租区间
      if (assignedMs > a) continue; // 分配生效后承担
      const occ = occupancyAt(state, node.id, a);
      const hours = (b - a) / 3600000;
      const cost = hours * node.hourlyRate;
      const cardHours = hours * node.cards;
      if (cost <= 0) continue;
      if (!occ || !occ.lineId) {
        segs.push({
          nodeId: node.id, nodeName: node.name, lineId: null, serviceId: null, category: 'idle',
          from: toShIso(a), to: toShIso(b), seconds: (b - a) / 1000, cards: node.cards,
          hourlyRate: node.hourlyRate, cardHours, cost, clusterId: node.clusterId, groupId: node.groupId,
          model: node.model, chipLabel: node.chipLabel,
        });
      } else {
        const svc = bindingAt(state, occ.lineId, a);
        segs.push({
          nodeId: node.id, nodeName: node.name, lineId: occ.lineId, serviceId: svc,
          category: svc ? 'deployed' : 'pending_service',
          from: toShIso(a), to: toShIso(b), seconds: (b - a) / 1000, cards: node.cards,
          hourlyRate: node.hourlyRate, cardHours, cost, clusterId: node.clusterId, groupId: node.groupId,
          model: node.model, chipLabel: node.chipLabel,
        });
      }
    }
  }

  let deployed = 0, idle = 0, pendingService = 0, unassigned = 0;
  let chDeployed = 0, chIdle = 0, chPending = 0, chUnassigned = 0;
  const serviceMap = new Map<string, { cardHours: number; cost: number }>();
  const lineMap = new Map<string, { lineId: string | null; serviceId: string | null; category: CostNodeSegment['category']; cardHours: number; cost: number }>();
  for (const s of segs) {
    if (s.category === 'unassigned') { unassigned += s.cost; chUnassigned += s.cardHours; continue; }
    if (s.category === 'idle') { idle += s.cost; chIdle += s.cardHours; }
    else { deployed += s.cost; chDeployed += s.cardHours; }
    if (s.category === 'pending_service') { pendingService += s.cost; chPending += s.cardHours; }
    if (s.serviceId) {
      const cur = serviceMap.get(s.serviceId) || { cardHours: 0, cost: 0 };
      cur.cardHours += s.cardHours; cur.cost += s.cost; serviceMap.set(s.serviceId, cur);
    }
    if (s.lineId || s.category === 'idle') {
      const key = s.lineId || '__idle__';
      const cur = lineMap.get(key) || { lineId: s.lineId, serviceId: s.serviceId, category: s.category, cardHours: 0, cost: 0 };
      cur.cardHours += s.cardHours; cur.cost += s.cost;
      if (s.serviceId && !cur.serviceId) cur.serviceId = s.serviceId;
      lineMap.set(key, cur);
    }
  }
  const total = idle + deployed; // 工厂租金 = 闲置 + 部署（部署 = 已归属服务 + 待归属）

  const usage = computeUsageForRange(state, from, to);
  const productionTotal = usage.input + usage.output;
  const byService: CostServiceAgg[] = [];
  for (const [serviceId, agg] of serviceMap.entries()) {
    const svc = state.services.find((x) => x.id === serviceId);
    const prodRows = usage.rows.filter((r) => r.serviceId === serviceId);
    const production = prodRows.reduce((acc, r) => acc + r.input + r.output, 0);
    byService.push({
      serviceId,
      name: svc ? (svc.displayName || svc.name) : serviceId,
      cardHours: agg.cardHours,
      cost: agg.cost,
      production,
      costPerMillion: production > 0 ? (agg.cost * 1_000_000) / production : null,
    });
  }
  // 对已绑定但窗口内没有任何产量的服务也列一行（成本 0 时若存在产线绑定则补齐）
  for (const svc of state.services) {
    if (!byService.some((x) => x.serviceId === svc.id)) {
      const prod = usage.rows.filter((r) => r.serviceId === svc.id).reduce((acc, r) => acc + r.input + r.output, 0);
      if (prod > 0) byService.push({ serviceId: svc.id, name: svc.displayName || svc.name, cardHours: 0, cost: 0, production: prod, costPerMillion: 0 });
    }
  }
  byService.sort((a, b) => b.cost - a.cost || a.serviceId.localeCompare(b.serviceId));
  const serviceCostPerMillion: Record<string, number | null> = {};
  for (const s of byService) serviceCostPerMillion[s.serviceId] = s.costPerMillion;

  return {
    from: toShIso(from),
    to: toShIso(to),
    total,
    deployed,
    idle,
    pendingService,
    unassigned,
    cardHours: {
      total: chDeployed + chIdle,
      deployed: chDeployed,
      idle: chIdle,
      pendingService: chPending,
      unassigned: chUnassigned,
    },
    byService,
    byLine: [...lineMap.values()].sort((a, b) => b.cost - a.cost),
    byNode: segs.sort((a, b) => a.from.localeCompare(b.from) || a.nodeId.localeCompare(b.nodeId)),
    productionTotal,
    factoryCostPerMillion: productionTotal > 0 ? (total * 1_000_000) / productionTotal : null,
    serviceCostPerMillion,
  };
}