/**
 * 生产域 Mock（基线 stub，由「生产与调度」Track 替换扩展）。
 * 当前最小实现支撑 06 运营主线：需求评估/确认保障、生产线扩容/联验，以及客户与需求基础创建。
 */
import type { Customer, Demand, DemandRawSpec, ProductionLine, Reservation, V4State, Vec } from './types';
import { activeReservationsAt, cloneVec, currentActor, formatInt, productLineCapacityAt, vAdd, vSubClampZero, vEq, ZERO_VEC } from './core';
import { addHours, atBeijingTime, beijingParts, hourlyBuckets, parseTime, toBeijingIso } from './time';
import { getRole, getState, tx } from './store';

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
};

/** 04 §3 五种需求规格折算为 (输入, 输出) Token/s（中间保留精度）。 */
export function convertDemandSpec(raw: DemandRawSpec): Vec {
  const inOut = (i: number, o: number): Vec => ({ in: i, out: o });
  switch (raw.type) {
    case 'token_per_s':
      return inOut(raw.input || 0, raw.output || 0);
    case 'rpm': {
      const rpm = raw.rpm || 0;
      return inOut((rpm / 60) * (raw.inputPerReq || 0), (rpm / 60) * (raw.outputPerReq || 0));
    }
    case 'tpm': {
      if (raw.input != null || raw.output != null) return inOut((raw.input || 0) / 60, (raw.output || 0) / 60);
      const tpm = raw.tpm || 0;
      const ir = raw.inputRatio ?? 1;
      const or = raw.outputRatio ?? 1;
      const sum = ir + or;
      if (sum <= 0) throw new Error('输入输出比例之和必须为正');
      return inOut((tpm / 60) * (ir / sum), (tpm / 60) * (or / sum));
    }
    case 'concurrency': {
      const dur = raw.avgDurationSec || 0;
      if (dur <= 0) throw new Error('平均请求持续秒数必须为正');
      return inOut(((raw.concurrency || 0) / dur) * (raw.inputPerReq || 0), ((raw.concurrency || 0) / dur) * (raw.outputPerReq || 0));
    }
    case 'daily_tokens': {
      const secs = raw.businessSecondsPerDay || 0;
      const peak = raw.peakFactor ?? 1;
      if (secs <= 0) throw new Error('每日业务秒数必须为正');
      if (peak < 1) throw new Error('峰值系数不小于 1');
      const ir = raw.inputRatio ?? 1;
      const or = raw.outputRatio ?? 1;
      const sum = ir + or;
      if (sum <= 0) throw new Error('输入输出比例之和必须为正');
      const base = ((raw.dailyTokens || 0) / secs) * peak;
      return inOut(base * (ir / sum), base * (or / sum));
    }
    default:
      throw new Error(`未知需求规格类型：${String(raw.type)}`);
  }
}

function ceilVec(v: Vec): Vec {
  if (v.in < 0 || v.out < 0 || (v.in === 0 && v.out === 0)) throw new Error('输入输出必须非负且不能同时为零');
  return { in: Math.ceil(v.in - 1e-9), out: Math.ceil(v.out - 1e-9) };
}

function judgeDemand(state: V4State, demand: Demand): { worstGap: Vec; earliestConflict: string | null; status: Demand['status'] } {
  const pl = state.productLines.find((p) => p.id === demand.productLineId || p.code === demand.productLineId);
  const plId = pl ? pl.id : demand.productLineId;
  const buckets = hourlyBuckets(demand.startIso, demand.endIso);
  let worstGap: Vec = { ...ZERO_VEC };
  let earliestConflict: string | null = null;
  const requested = demand.evaluated || demand.requested;
  buckets.forEach((b) => {
    const at = b.startIso;
    const cap = productLineCapacityAt(state, plId, at);
    const reserved = activeReservationsAt(state, plId, at).reduce((acc, r) => vAdd(acc, r.guaranteed), ZERO_VEC);
    const available = vSubClampZero(cap.effective, reserved);
    const gap = vSubClampZero(requested, available);
    if (!vEq(gap, ZERO_VEC)) {
      if (!earliestConflict) earliestConflict = at;
      if (gap.in + gap.out > worstGap.in + worstGap.out) worstGap = gap;
    }
  });
  return { worstGap, earliestConflict, status: earliestConflict ? '待满足' : '可确认' };
}

export const productionActions = {
  /** 创建客户（基础版本）。 */
  createCustomer(payload: { code?: string; name: string; type?: Customer['type']; source?: string; externalId?: string; note?: string }): Customer {
    return tx(
      (draft) => {
        if (!payload?.name) throw new Error('客户名称必填');
        const seq = draft.customers.length + 1;
        const code = (payload.code || `C${String(seq).padStart(2, '0')}`).toUpperCase();
        if (draft.customers.some((c) => c.code === code)) throw new Error(`客户编码重复：${code}`);
        const customer: Customer = {
          id: code,
          code,
          name: payload.name,
          type: payload.type || '外部客户',
          source: payload.source || '人工登记',
          externalId: payload.externalId,
          status: '正常',
          note: payload.note,
          createdAt: draft.clock,
        };
        draft.customers.push(customer);
        return customer;
      },
      { action: '创建客户', objectType: 'customer', objectId: payload?.code || '', objectName: payload?.name, after: `客户 ${payload?.name} 正常` },
    );
  },

  /** 创建需求（基础版本）：按 04 §3 折算并保存草稿/待评估。 */
  createDemand(payload: {
    customerId: string;
    productLineId: string;
    mode?: Demand['mode'];
    date?: string;
    startTime?: string;
    endTime?: string;
    rawSpec: DemandRawSpec;
    qualityReq?: string;
    note?: string;
  }): Demand {
    return tx(
      (draft) => {
        const customer = draft.customers.find((c) => c.id === payload.customerId || c.code === payload.customerId);
        if (!customer) throw new Error(`客户不存在：${payload.customerId}`);
        if (customer.status !== '正常') throw new Error('客户已停用');
        const pl = draft.productLines.find((p) => p.id === payload.productLineId || p.code === payload.productLineId);
        if (!pl) throw new Error(`产品线不存在：${payload.productLineId}`);
        const date = payload.date || beijingParts(draft.clock).dateStr;
        const startTime = payload.startTime || '09:00';
        const endTime = payload.endTime || '18:00';
        const conv = convertDemandSpec(payload.rawSpec);
        const requested = ceilVec(conv);
        const id = `D-${customer.code}-${String(draft.demands.length + 1).padStart(2, '0')}`;
        const demand: Demand = {
          id,
          customerId: customer.id,
          productLineId: pl.id,
          mode: payload.mode || 'guaranteed',
          date,
          startTime,
          endTime,
          startIso: atBeijingTime(date, startTime),
          endIso: atBeijingTime(date, endTime),
          rawSpec: payload.rawSpec,
          conversion: { method: payload.rawSpec.type, formula: `折算为 ${formatInt(conv.in)} / ${formatInt(conv.out)} Token/s`, ruleVersion: 'v4-01' },
          qualityReq: payload.qualityReq || '效果评测通过；BF16；上下文 32K',
          requested,
          evaluated: null,
          status: '草稿',
          createdAt: draft.clock,
          updatedAt: draft.clock,
          note: payload.note,
        };
        draft.demands.push(demand);
        return demand;
      },
      { action: '创建生产需求', objectType: 'demand', objectName: '新建需求', after: '需求已创建为草稿' },
    );
  },

  /** 评估保障需求：逐小时检查剩余共享能力，写入缺口与最早冲突时段。 */
  evaluateDemand(demandId: string): Demand {
    return tx(
      (draft) => {
        const demand = draft.demands.find((d) => d.id === demandId);
        if (!demand) throw new Error(`需求不存在：${demandId}`);
        if (demand.status === '已确认' || demand.status === '已取消' || demand.status === '已失效') {
          throw new Error(`当前状态不可评估：${demand.status}`);
        }
        const requested = demand.requested;
        if (!requested || (requested.in === 0 && requested.out === 0)) throw new Error('缺少负载假设，不能评估');
        demand.evaluated = cloneVec(requested);
        const judged = judgeDemand(draft, demand);
        demand.evaluation = {
          evaluatedAt: draft.clock,
          gap: judged.worstGap,
          earliestConflict: judged.earliestConflict,
          note: judged.earliestConflict
            ? `存在缺口 ${formatInt(judged.worstGap.in)} / ${formatInt(judged.worstGap.out)}，最早冲突 ${judged.earliestConflict}`
            : '剩余共享能力满足需求，可确认保障',
        };
        demand.status = judged.status;
        demand.updatedAt = draft.clock;
        return demand;
      },
      { action: '评估生产需求', objectType: 'demand', objectId: demandId, objectName: demandId, after: '完成逐窗评估' },
    );
  },

  /**
   * 确认保障：逐窗复核有效产能 − 已保障 ≥ 本次需求，通过后生成预留记录。
   * 失败不部分开通；重复确认不重复预留。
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
        if (demand.status === '草稿' || !demand.evaluated) throw new Error('需求尚未评估，不能确认');
        const pl = draft.productLines.find((p) => p.id === demand.productLineId);
        if (!pl || pl.status !== '已启用') throw new Error('目标产品线未启用');
        const requested = demand.evaluated;
        const buckets = hourlyBuckets(demand.startIso, demand.endIso);
        for (const b of buckets) {
          const cap = productLineCapacityAt(draft, pl.id, b.startIso);
          const reserved = activeReservationsAt(draft, pl.id, b.startIso).reduce((acc, r) => vAdd(acc, r.guaranteed), ZERO_VEC);
          const available = vSubClampZero(cap.effective, reserved);
          const short = vSubClampZero(requested, available);
          if (!vEq(short, ZERO_VEC)) {
            throw new Error(
              `${b.startIso} 时段容量不足：剩余 ${formatInt(available.in)} / ${formatInt(available.out)}，需求 ${formatInt(requested.in)} / ${formatInt(requested.out)}，缺口 ${formatInt(short.in)} / ${formatInt(short.out)}`,
            );
          }
        }
        const actor = currentActor(draft, getRole());
        const id = `RES-${String(draft.reservations.length + 1).padStart(2, '0')}`;
        const reservation: Reservation = {
          id,
          demandId: demand.id,
          customerId: demand.customerId,
          productLineId: pl.id,
          guaranteed: ceilVec(cloneVec(requested)),
          startIso: demand.startIso,
          endIso: demand.endIso,
          status: parseTime(draft.clock) < parseTime(demand.startIso) ? '未来生效' : '生效',
          supplyBasis: `${pl.code} 有效产能经逐窗复核；已预留，网关未启用客户优先调度`,
          createdAt: draft.clock,
          confirmedBy: actor.name,
          note: '已预留，网关未启用客户优先调度',
        };
        draft.reservations.push(reservation);
        demand.status = '已确认';
        demand.updatedAt = draft.clock;
        demand.evaluation = {
          ...(demand.evaluation || { evaluatedAt: draft.clock }),
          evaluatedAt: draft.clock,
          gap: { ...ZERO_VEC },
          note: `已确认保障 ${formatInt(reservation.guaranteed.in)} / ${formatInt(reservation.guaranteed.out)}，就绪后自动生效`,
        };
        return reservation;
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

  /**
   * 生产线扩容：占用同集群同机型空闲节点并进入预热（有效产能保持不变），
   * 通过 validateLine() 联验后才增加有效产能。
   */
  expandLine(lineId: string, opts?: { nodeId?: string }): ProductionLine {
    return tx(
      (draft) => {
        const line = draft.productionLines.find((l) => l.id === lineId || l.code === lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        if (line.status !== '生产中') throw new Error(`生产线当前状态不可扩容：${line.status}`);
        if ((line.pendingScale || 0) > 0) throw new Error('生产线正在预热联验中，请先完成联验');
        let node;
        if (opts?.nodeId) {
          node = draft.nodes.find((n) => n.id === opts.nodeId || n.code === opts.nodeId);
          if (!node) throw new Error(`节点不存在：${opts.nodeId}`);
          if (node.nodeModel !== line.nodeModel) throw new Error(`节点机型不符：需要 ${line.nodeModel}`);
          if (node.clusterId !== line.clusterId) throw new Error('节点不在同一集群');
          if (!node.groupId) throw new Error(`节点 ${node.code} 未分组，不可调度`);
          if (!line.groupIds.includes(node.groupId)) throw new Error(`节点 ${node.code} 所属资源组不在生产线允许范围内`);
          if (node.usage !== '空闲' || line.nodeIds.includes(node.id)) throw new Error(`节点 ${node.code} 非空闲，不能占用`);
        } else {
          node = draft.nodes.find(
            (n) =>
              n.factoryId === line.factoryId &&
              n.clusterId === line.clusterId &&
              n.nodeModel === line.nodeModel &&
              n.usage === '空闲' &&
              n.health === '健康' &&
              n.takeoverStatus === '已接管' &&
              !!n.groupId &&
              line.groupIds.includes(n.groupId) &&
              !line.nodeIds.includes(n.id) &&
              !draft.occupancies.some((o) => o.nodeId === n.id && (!o.endedAt || parseTime(o.endedAt) > parseTime(draft.clock))),
          );
          if (!node) throw new Error(`无可用空闲节点：需要 ${line.nodeModel}（同集群整机空闲）`);
        }
        const targetNode = node;
        draft.occupancies.push({
          id: `OCC-${String(draft.occupancies.length + 1).padStart(2, '0')}`,
          nodeId: targetNode.id,
          lineId: line.id,
          startedAt: draft.clock,
          endedAt: null,
          reason: `${line.code} 扩容（预热中）`,
        });
        line.nodeIds.push(targetNode.id);
        line.targetScale = line.scale + ((line.pendingScale || 0) + 1);
        line.pendingScale = (line.pendingScale || 0) + 1;
        line.targetInstances = line.targetScale;
        line.pendingInstances = (line.pendingInstances || 0) + 1;
        line.updatedAt = draft.clock;
        targetNode.factoryId = line.factoryId;
        targetNode.lineId = line.id;
        targetNode.usage = '已占用';
        targetNode.status = '已占用';
        targetNode.org = '已分组';
        if (!targetNode.groupId) targetNode.groupId = line.groupIds[0] || null;
        if (targetNode.groupId) {
          const grp = draft.groups.find((g) => g.id === targetNode.groupId);
          if (grp && !grp.nodeIds.includes(targetNode.id)) grp.nodeIds.push(targetNode.id);
        }
        line.hourlyCost = line.nodeIds.reduce((sum, nid) => sum + (draft.nodes.find((n) => n.id === nid)?.hourlyPrice || 0), 0);
        return line;
      },
      {
        action: '扩产预热',
        objectType: 'productionLine',
        objectId: lineId,
        objectName: lineId,
        reason: '扩容占用空闲节点，预热期间原有效产能不变',
        after: `目标规模 +1，等待联验`,
      },
    );
  },

  /** 完成扩容联验：新增节点计入有效产能并生成运行实例。 */
  validateLine(lineId: string): ProductionLine {
    return tx(
      (draft) => {
        const line = draft.productionLines.find((l) => l.id === lineId || l.code === lineId);
        if (!line) throw new Error(`生产线不存在：${lineId}`);
        const pending = line.pendingScale || 0;
        if (pending <= 0) throw new Error('没有待联验的新增规模');
        const validatedCount = line.scale;
        line.scale = validatedCount + pending;
        line.pendingScale = 0;
        line.deployedInstances = line.scale;
        line.runningInstances = line.scale;
        line.healthyInstances = line.scale;
        line.pendingInstances = 0;
        line.nodeIds.slice(validatedCount).forEach((nid, idx) => {
          const node = draft.nodes.find((n) => n.id === nid);
          if (!node) return;
          draft.instances.push({
            id: `I-${line.id}-${validatedCount + idx + 1}`,
            lineId: line.id,
            deploymentVersion: 'v1',
            role: '混合',
            nodeId: nid,
            cardIds: [...node.cardIds],
            status: '运行中',
            readyAt: draft.clock,
            endpoint: `http://10.20.${line.id === 'L01' ? '1' : '2'}.${20 + validatedCount + idx}:8000`,
          });
          node.usage = '已占用';
          node.status = '已占用';
          node.health = '健康';
        });
        line.updatedAt = draft.clock;
        return line;
      },
      {
        action: '联验通过',
        objectType: 'productionLine',
        objectId: lineId,
        objectName: lineId,
        reason: '扩容节点完成部署、预热与联合验证',
        after: '新增规模计入标准与有效产能',
      },
    );
  },
};

export const productionStubsNote = 'production.ts 为基线最小实现，后续由生产与调度 Track 扩展。';
void addHours;
void toBeijingIso;